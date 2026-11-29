import { Prisma } from '@prisma/client';
import prisma from '../db';
import { round2 } from '../utils/money';
import { HEADS, systemHead, cashHead, customerHead, vendorHead, post } from './ledger';
import { SaleError, lineNet, piecesFor } from './sales';

/**
 * Sales returns and purchase returns.
 *
 * A return made against a bill reduces that bill (its lines and total) and is
 * also saved as its own return document. The refund value is always taken
 * from the ORIGINAL bill line (its net price after line and bill discounts),
 * never from what the screen sends. Delivery/labour/other charges on the bill
 * are not refunded. A bill that has returns cannot be edited or cancelled.
 *
 * Ledger entries are tagged SALE_RETURN/<id> and PURCHASE_RETURN/<id>.
 */

type Tx = Prisma.TransactionClient;
export type ReturnContext = { companyId: number | null; userId?: number | null };

const num = (v: any, fallback = 0) => {
  const n = Number(v);
  return isFinite(n) ? n : fallback;
};

type ReturnItem = {
  productId: number;
  qty: number;
  unitType: 'PIECE' | 'CARTON' | null;
  price: number;
  discPercent: number;
  cashDiscount: number;
  discountOrder: string | null;
  isDamaged: boolean;
};

function readItems(items: any): ReturnItem[] {
  if (!Array.isArray(items) || items.length === 0) throw new SaleError('No return items specified.');
  const out = items.map((i: any) => {
    const productId = Number(i.productRecId ?? i.productId ?? i.id);
    const qty = Math.abs(num(i.qty ?? i.quantity, NaN));
    const price = num(i.price ?? i.unitPrice ?? i.rate, 0);
    if (!Number.isInteger(productId) || productId <= 0) throw new SaleError('A return item references an invalid product.');
    if (!isFinite(qty) || qty <= 0) throw new SaleError('Each returned item needs a quantity greater than zero.');
    if (price < 0) throw new SaleError('Return price cannot be negative.');
    return {
      productId,
      qty,
      unitType: (i.unitType === 'CARTON' ? 'CARTON' : i.unitType === 'PIECE' ? 'PIECE' : null) as ReturnItem['unitType'],
      price,
      discPercent: Math.min(100, Math.max(0, num(i.discPercent, 0))),
      cashDiscount: Math.max(0, num(i.cashDiscount, 0)),
      discountOrder: i.discountOrder === 'CASH_FIRST' || i.discountOrder === 'PERCENT_FIRST' ? i.discountOrder : null,
      isDamaged: Boolean(i.isDamaged),
    };
  }).filter(i => i.qty > 0);
  if (out.length === 0) throw new SaleError('No return items specified.');
  return out;
}

type BillLine = { id: number; productRecId: number; qty: number; price: number; unitType: string; netAmount: number; grossAmount: number; cashDiscount: number; costPrice?: number };

/**
 * Matches return items to bill lines and works out each item's value.
 * billRatio = share of the bill-level discount per rupee of line net.
 */
function matchToBill(items: ReturnItem[], lines: BillLine[], billRatio: number, billLabel: string, productNames: Map<number, string>) {
  const remaining = new Map(lines.map(l => [l.id, l.qty]));
  return items.map(item => {
    const candidates = lines.filter(l => l.productRecId === item.productId && (!item.unitType || l.unitType === item.unitType));
    const line = candidates.find(l => (remaining.get(l.id) || 0) >= item.qty - 1e-9);
    const name = productNames.get(item.productId) || `product #${item.productId}`;
    if (!candidates.length) throw new SaleError(`"${name}" is not on bill ${billLabel}.`);
    if (!line) {
      const left = candidates.reduce((s, l) => s + (remaining.get(l.id) || 0), 0);
      throw new SaleError(`Cannot return ${item.qty} of "${name}": only ${left} left on bill ${billLabel}.`);
    }
    remaining.set(line.id, (remaining.get(line.id) || 0) - item.qty);
    const unitNet = line.qty > 0 ? line.netAmount / line.qty : 0;
    const value = round2(unitNet * item.qty * (1 - billRatio));
    return { item, line, value, unitType: line.unitType as 'PIECE' | 'CARTON', unitPrice: line.price };
  });
}

/** Reduces bill lines by the returned quantities (keeping each line's discount proportional). */
async function shrinkLines(
  tx: Tx,
  matched: { item: ReturnItem; line: BillLine }[],
  update: (id: number, data: any) => Promise<any>,
  remove: (id: number) => Promise<any>,
) {
  const totals = new Map<number, number>();
  for (const m of matched) totals.set(m.line.id, (totals.get(m.line.id) || 0) + m.item.qty);
  for (const [lineId, returnedQty] of totals) {
    const line = matched.find(m => m.line.id === lineId)!.line;
    const newQty = round2(line.qty - returnedQty);
    if (newQty <= 0) {
      await remove(lineId);
    } else {
      const f = newQty / line.qty;
      await update(lineId, {
        qty: newQty,
        cartonQty: line.unitType === 'CARTON' ? newQty : 0,
        grossAmount: round2(line.price * newQty),
        netAmount: round2(line.netAmount * f),
        cashDiscount: round2((line.cashDiscount || 0) * f),
      });
    }
  }
}

async function productNamesFor(tx: Tx, ids: number[]) {
  const ps = await tx.productRec.findMany({ where: { id: { in: ids } }, select: { id: true, productName: true } });
  return new Map(ps.map(p => [p.id, p.productName]));
}

/* ------------------------------------------------------------------ SALES RETURN */

export async function createSalesReturn(ctx: ReturnContext, body: any) {
  const items = readItems(body.items);
  const effectiveDate = body.returnDate ? new Date(body.returnDate) : new Date();
  if (isNaN(effectiveDate.getTime())) throw new SaleError('Invalid return date.');
  const storeFilter = ctx.companyId ? { companyId: ctx.companyId } : {};

  return prisma.$transaction(async (tx) => {
    const names = await productNamesFor(tx, items.map(i => i.productId));
    const products = await tx.productRec.findMany({ where: { id: { in: items.map(i => i.productId) }, ...storeFilter } });
    const byId = new Map(products.map(p => [p.id, p]));
    for (const i of items) if (!byId.has(i.productId)) throw new SaleError('One or more returned items are not products of this store.');

    let customerId: number | null = body.customerRecId ? Number(body.customerRecId) : (body.customerId ? Number(body.customerId) : null);
    let saleId: number | null = null;
    let rows: { item: ReturnItem; value: number; unitType: 'PIECE' | 'CARTON'; unitPrice: number; costPrice: number }[];

    if (body.saleMainId) {
      const sale = await tx.saleMain.findFirst({ where: { id: Number(body.saleMainId), ...storeFilter }, include: { details: true } });
      if (!sale) throw new SaleError('The sale invoice was not found in this store.');
      saleId = sale.id;
      customerId = sale.customerRecId;
      const label = `INV-${sale.invoiceNumber || sale.id}`;

      const itemsNet = sale.details.reduce((s, d) => s + d.netAmount, 0);
      const charges = (sale.deliveryCharges || 0) + (sale.labourCharges || 0) + (sale.expenseAmount || 0);
      const billDisc = Math.max(0, itemsNet + charges - sale.totalAmount);
      const billRatio = itemsNet > 0 ? Math.min(1, billDisc / itemsNet) : 0;

      const matched = matchToBill(items, sale.details, billRatio, label, names);
      rows = matched.map(m => ({
        item: m.item, value: m.value, unitType: m.unitType, unitPrice: m.unitPrice,
        costPrice: (m.line as any).costPrice || 0,
      }));
      await shrinkLines(tx, matched,
        (id, data) => tx.saleInvDtl.update({ where: { id }, data }),
        (id) => tx.saleInvDtl.delete({ where: { id } }));

      const refund = round2(rows.reduce((s, r) => s + r.value, 0));
      const remaining = await tx.saleInvDtl.findMany({ where: { saleMainId: sale.id } });
      const grossSum = round2(remaining.reduce((s, d) => s + d.grossAmount, 0));
      const newTotal = round2(Math.max(0, sale.totalAmount - refund));
      await tx.saleMain.update({
        where: { id: sale.id },
        data: {
          totalAmount: newTotal,
          grossAmount: grossSum,
          discountAmount: round2(Math.max(0, grossSum + charges - newTotal)),
          returnAmount: round2((sale.returnAmount || 0) + refund),
          // A walk-in bill was paid in full; what was refunded is no longer "received".
          ...(sale.customerRecId ? {} : { paymentReceived: Math.min(sale.paymentReceived, newTotal) }),
        },
      });
    } else {
      if (customerId) {
        const c = await tx.customerRec.findFirst({ where: { id: customerId, ...storeFilter } });
        if (!c) throw new SaleError('Customer not found in this store.');
      }
      rows = items.map(i => {
        const gross = round2(i.qty * i.price);
        const p = byId.get(i.productId)!;
        const unitType = i.unitType || 'PIECE';
        const pcs = Math.max(1, Number(p.pcsPerCarton || 1));
        return {
          item: i, unitType, unitPrice: i.price,
          value: round2(lineNet(gross, i.discPercent, i.cashDiscount, i.discountOrder)),
          costPrice: unitType === 'CARTON' ? (Number(p.cartonCostPrice) || Number(p.costPrice || 0) * pcs) : Number(p.costPrice || 0),
        };
      });
    }

    const refund = round2(rows.reduce((s, r) => s + r.value, 0));
    // Walk-in: the whole refund is paid back in cash.
    const cashReturned = customerId ? round2(Math.min(refund, Math.max(0, num(body.cashReturned)))) : refund;
    const balanceAdjustment = round2(refund - cashReturned);
    const additionalCash = customerId ? round2(Math.max(0, num(body.additionalCashReceived))) : 0;

    const rtn = await tx.manualSaleRtnMain.create({
      data: {
        date: effectiveDate,
        customerRecId: customerId,
        saleMainId: saleId,
        totalAmount: refund,
        cashReturned,
        balanceAdjustment,
        additionalCashReceived: additionalCash,
        remarks: body.remarks ? String(body.remarks) : null,
        companyId: ctx.companyId ?? null,
        details: {
          create: rows.map(r => ({
            productRecId: r.item.productId,
            qty: r.item.qty,
            price: r.unitPrice,
            unitType: r.unitType,
            netAmount: r.value,
            isDamaged: r.item.isDamaged,
            costPrice: round2(r.costPrice),
          })),
        },
      },
      include: { details: true },
    });

    // Stock: good items back on the shelf, damaged items into quarantine.
    for (const r of rows) {
      const p = byId.get(r.item.productId)!;
      const pieces = piecesFor(r.unitType, r.item.qty, p.pcsPerCarton);
      if (r.item.isDamaged) {
        await tx.damagedStock.create({
          data: {
            productRecId: p.id, quantity: pieces, unitCost: Number(p.costPrice || 0),
            description: `Damaged sales return RET-${rtn.id}${body.remarks ? ` (${body.remarks})` : ''}`,
            status: 'QUARANTINED', dateReported: effectiveDate, companyId: ctx.companyId ?? null,
          },
        });
      } else {
        await tx.productRec.update({ where: { id: p.id }, data: { currentStock: { increment: pieces } } });
      }
    }

    // Ledger
    const ref = `RET-${rtn.id}`;
    const base = { companyId: ctx.companyId ?? null, refType: 'SALE_RETURN', refId: rtn.id, date: effectiveDate };
    const custHeadId = customerId ? await customerHead(tx, customerId) : null;
    await post(tx, {
      ...base,
      description: `Sales Return ${ref}${saleId ? ` against INV` : ''}: Rs. ${refund}`,
      lines: [
        { finHeadId: await systemHead(tx, HEADS.SALES_RETURNS), amount: refund, type: 'DR' },
        { finHeadId: await cashHead(tx), amount: cashReturned, type: 'CR' },
        ...(custHeadId ? [{ finHeadId: custHeadId, amount: balanceAdjustment, type: 'CR' as const }] : []),
      ],
    });
    if (additionalCash > 0 && custHeadId) {
      await post(tx, {
        ...base,
        description: `Sales Return ${ref}: additional cash received Rs. ${additionalCash}`,
        lines: [
          { finHeadId: await cashHead(tx), amount: additionalCash, type: 'DR' },
          { finHeadId: custHeadId, amount: additionalCash, type: 'CR' },
        ],
      });
    }

    return {
      ...rtn,
      returnNumber: ref,
      settlement: { totalRefund: refund, cashReturned, balanceAdjustment, additionalCashReceived: additionalCash },
    };
  });
}

/* --------------------------------------------------------------- PURCHASE RETURN */

export async function createPurchaseReturn(ctx: ReturnContext, body: any) {
  const items = readItems(body.items);
  const effectiveDate = body.returnDate ? new Date(body.returnDate) : new Date();
  if (isNaN(effectiveDate.getTime())) throw new SaleError('Invalid return date.');
  const storeFilter = ctx.companyId ? { companyId: ctx.companyId } : {};

  return prisma.$transaction(async (tx) => {
    const names = await productNamesFor(tx, items.map(i => i.productId));
    const products = await tx.productRec.findMany({ where: { id: { in: items.map(i => i.productId) }, ...storeFilter } });
    const byId = new Map(products.map(p => [p.id, p]));
    for (const i of items) if (!byId.has(i.productId)) throw new SaleError('One or more returned items are not products of this store.');

    let vendorId: number | null = body.sellerRecId ? Number(body.sellerRecId) : (body.vendorId ? Number(body.vendorId) : null);
    let purId: number | null = null;
    let rows: { item: ReturnItem; value: number; unitType: 'PIECE' | 'CARTON'; unitPrice: number }[];

    if (body.purMainId) {
      const pur = await tx.purMain.findFirst({ where: { id: Number(body.purMainId), ...storeFilter }, include: { details: true } });
      if (!pur) throw new SaleError('The purchase invoice was not found in this store.');
      purId = pur.id;
      vendorId = pur.sellerRecId;
      const label = `PO-${pur.invoiceNumber || pur.id}`;
      // Older purchases have no line net amounts: treat net = qty x price.
      const lines = pur.details.map(d => ({ ...d, netAmount: d.netAmount || round2(d.qty * d.price), grossAmount: d.grossAmount || round2(d.qty * d.price) }));
      const itemsNet = lines.reduce((s, d) => s + d.netAmount, 0);
      const billDisc = Math.max(0, itemsNet + (pur.expenseAmount || 0) - pur.totalAmount);
      const billRatio = itemsNet > 0 ? Math.min(1, billDisc / itemsNet) : 0;

      const matched = matchToBill(items, lines, billRatio, label, names);
      rows = matched.map(m => ({ item: m.item, value: m.value, unitType: m.unitType, unitPrice: m.unitPrice }));
      await shrinkLines(tx, matched,
        (id, data) => tx.purDtl.update({ where: { id }, data }),
        (id) => tx.purDtl.delete({ where: { id } }));

      const value = round2(rows.reduce((s, r) => s + r.value, 0));
      const remaining = await tx.purDtl.findMany({ where: { purMainId: pur.id } });
      const grossSum = round2(remaining.reduce((s, d) => s + (d.grossAmount || d.qty * d.price), 0));
      const newTotal = round2(Math.max(0, pur.totalAmount - value));
      await tx.purMain.update({
        where: { id: pur.id },
        data: {
          totalAmount: newTotal,
          grossAmount: grossSum,
          discountAmount: round2(Math.max(0, grossSum + (pur.expenseAmount || 0) - newTotal)),
          returnAmount: round2((pur.returnAmount || 0) + value),
        },
      });
    } else {
      if (vendorId) {
        const v = await tx.sellerRec.findFirst({ where: { id: vendorId, ...storeFilter } });
        if (!v) throw new SaleError('Vendor not found in this store.');
      }
      rows = items.map(i => ({
        item: i, unitType: i.unitType || 'PIECE', unitPrice: i.price,
        value: round2(lineNet(round2(i.qty * i.price), i.discPercent, i.cashDiscount, i.discountOrder)),
      }));
    }

    // Stock goes back out to the vendor.
    const settings = await tx.storeSettings.findFirst({ where: ctx.companyId ? { companyId: ctx.companyId } : { companyId: null } });
    for (const r of rows) {
      const p = byId.get(r.item.productId)!;
      const pieces = piecesFor(r.unitType, r.item.qty, p.pcsPerCarton);
      const fresh = await tx.productRec.findUnique({ where: { id: p.id } });
      if (!settings?.allowNegativeStock && Number(fresh?.currentStock || 0) < pieces - 1e-9) {
        throw new SaleError(`Not enough stock of "${p.productName}" to return: in stock ${fresh?.currentStock} pcs, returning ${pieces} pcs.`);
      }
      await tx.productRec.update({ where: { id: p.id }, data: { currentStock: { decrement: pieces } } });
    }

    const value = round2(rows.reduce((s, r) => s + r.value, 0));
    const cashReceived = vendorId ? round2(Math.min(value, Math.max(0, num(body.cashReceivedFromVendor ?? body.cashReceived)))) : value;
    const balanceAdjustment = round2(value - cashReceived);
    const additionalPaid = vendorId ? round2(Math.max(0, num(body.additionalCashPaid))) : 0;

    const rtn = await tx.purRtnMain.create({
      data: {
        date: effectiveDate,
        sellerRecId: vendorId,
        purMainId: purId,
        totalAmount: value,
        cashReceived,
        balanceAdjustment,
        additionalCashPaid: additionalPaid,
        remarks: body.remarks ? String(body.remarks) : null,
        companyId: ctx.companyId ?? null,
        details: {
          create: rows.map(r => ({
            productRecId: r.item.productId, qty: r.item.qty, price: r.unitPrice, unitType: r.unitType, netAmount: r.value,
          })),
        },
      },
      include: { details: true },
    });

    const ref = `PRTN-${rtn.id}`;
    const base = { companyId: ctx.companyId ?? null, refType: 'PURCHASE_RETURN', refId: rtn.id, date: effectiveDate };
    const venHeadId = vendorId ? await vendorHead(tx, vendorId) : null;
    await post(tx, {
      ...base,
      description: `Purchase Return ${ref}: Rs. ${value}`,
      lines: [
        { finHeadId: await systemHead(tx, HEADS.INVENTORY), amount: value, type: 'CR' },
        { finHeadId: await cashHead(tx), amount: cashReceived, type: 'DR' },
        ...(venHeadId ? [{ finHeadId: venHeadId, amount: balanceAdjustment, type: 'DR' as const }] : []),
      ],
    });
    if (additionalPaid > 0 && venHeadId) {
      await post(tx, {
        ...base,
        description: `Purchase Return ${ref}: additional cash paid Rs. ${additionalPaid}`,
        lines: [
          { finHeadId: venHeadId, amount: additionalPaid, type: 'DR' },
          { finHeadId: await cashHead(tx), amount: additionalPaid, type: 'CR' },
        ],
      });
    }

    return {
      ...rtn,
      returnNumber: ref,
      settlement: { totalRefund: value, cashReceived, balanceAdjustment, additionalCashPaid: additionalPaid },
    };
  });
}
