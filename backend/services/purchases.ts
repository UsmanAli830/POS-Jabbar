import { Prisma } from '@prisma/client';
import prisma from '../db';
import { round2 } from '../utils/money';
import { HEADS, systemHead, cashHead, vendorHead, post, unpost, unpostLegacyByDescription } from './ledger';
import { SaleError, lineNet, piecesFor } from './sales';

/**
 * Purchase engine (mirror of the sale engine): create, edit and cancel a
 * vendor purchase. Stock goes IN (in pieces, carton-aware), the vendor is
 * credited for the bill and debited for anything paid, and every ledger
 * entry is tagged PURCHASE/<id> so edits and cancels reverse it exactly.
 */

type Tx = Prisma.TransactionClient;
export type PurchaseContext = { companyId: number | null; userId?: number | null; userName?: string | null };

const num = (v: any, fallback = 0) => {
  const n = Number(v);
  return isFinite(n) ? n : fallback;
};
const str = (v: any) => (v === undefined || v === null || String(v).trim() === '' ? null : String(v).trim());

export const purchaseLabel = (p: { invoiceNumber: number | null; id: number }) => `PO-${p.invoiceNumber || p.id}`;

type PurchaseInput = {
  vendorId: number | null;
  vendorLocationId: number | null;
  vendorInvoiceNo: string | null;
  lines: { productId: number; qty: number; price: number; unitType: 'PIECE' | 'CARTON'; discPercent: number; cashDiscount: number; discountOrder: string | null }[];
  billDiscount: number;
  expenseAmount: number;
  paidAmount: number;
  paymentMethod: string | null;
  cashFinHeadId: number | null;
  remarks: string | null;
  updateCostPrice: boolean;
  date: Date | null;
};

export function readPurchaseBody(body: any): PurchaseInput {
  const items = body.items;
  if (!Array.isArray(items) || items.length === 0) throw new SaleError('Add at least one item to the purchase.');
  const lines = items.map((it: any) => {
    const productId = Number(it.productId ?? it.productRecId ?? it.id);
    const qty = num(it.quantity ?? it.qty, NaN);
    const price = num(it.costPrice ?? it.unitPrice ?? it.price ?? it.rate, NaN);
    const discPercent = num(it.discPercent ?? it.discountPercent, 0);
    const cashDiscount = num(it.cashDiscount, 0);
    if (!Number.isInteger(productId) || productId <= 0) throw new SaleError('A purchase item references an invalid product.');
    if (!isFinite(qty) || qty <= 0) throw new SaleError('Each item must have a quantity greater than zero.');
    if (!isFinite(price) || price < 0) throw new SaleError('Each item needs a cost price (0 or more).');
    if (discPercent < 0 || discPercent > 100) throw new SaleError('Item discount % must be between 0 and 100.');
    if (cashDiscount < 0) throw new SaleError('Item discount cannot be negative.');
    return {
      productId, qty, price, discPercent, cashDiscount,
      unitType: (it.unitType === 'CARTON' ? 'CARTON' : 'PIECE') as 'PIECE' | 'CARTON',
      discountOrder: it.discountOrder === 'CASH_FIRST' || it.discountOrder === 'PERCENT_FIRST' ? it.discountOrder : null,
    };
  });
  const nonNeg = (v: any, label: string) => {
    const n = num(v, 0);
    if (n < 0) throw new SaleError(`${label} cannot be negative.`);
    return n;
  };
  const vendorId = body.vendorId ?? body.sellerRecId;
  return {
    vendorId: vendorId ? Number(vendorId) : null,
    vendorLocationId: body.locationId || body.vendorLocationId ? Number(body.locationId || body.vendorLocationId) : null,
    vendorInvoiceNo: str(body.vendorInvoiceNo ?? body.invoiceNumber),
    lines,
    billDiscount: nonNeg(body.billDiscount, 'Bill discount'),
    expenseAmount: nonNeg(body.expenseAmount ?? body.freightCharges, 'Freight / other charges'),
    paidAmount: nonNeg(body.cashPaid ?? body.paidAmount, 'Amount paid'),
    paymentMethod: str(body.paymentMethod),
    cashFinHeadId: body.finHeadId ? Number(body.finHeadId) : null,
    remarks: str(body.remarks),
    updateCostPrice: body.updateCostPrice !== false,
    date: (() => {
      if (!body.date) return null;
      const d = new Date(body.date);
      if (isNaN(d.getTime())) throw new SaleError('Invalid purchase date.');
      // A date-only value means "that day, now" so the bill sorts sensibly.
      if (/^\d{4}-\d{2}-\d{2}$/.test(String(body.date))) {
        const now = new Date();
        d.setHours(now.getHours(), now.getMinutes(), now.getSeconds());
      }
      return d;
    })(),
  };
}

async function buildPurchase(tx: Tx, ctx: PurchaseContext, input: PurchaseInput) {
  const storeFilter = ctx.companyId ? { companyId: ctx.companyId } : {};
  if (!input.vendorId) throw new SaleError('Vendor is required for purchase.');
  const vendor = await tx.sellerRec.findFirst({ where: { id: input.vendorId, ...storeFilter }, select: { id: true, companyName: true } });
  if (!vendor) throw new SaleError('The selected vendor was not found in this store. Please re-select the vendor.');

  let vendorLocationId: number | null = null;
  if (input.vendorLocationId) {
    const loc = await tx.vendorLocation.findFirst({ where: { id: input.vendorLocationId, sellerRecId: vendor.id } });
    vendorLocationId = loc?.id ?? null;
  }

  const ids = [...new Set(input.lines.map(l => l.productId))];
  const products = await tx.productRec.findMany({ where: { id: { in: ids }, ...storeFilter } });
  const byId = new Map(products.map(p => [p.id, p]));
  for (const id of ids) {
    if (!byId.has(id)) throw new SaleError('One or more items are not products of this store. Please remove them and add them again.');
  }

  const details = input.lines.map(l => {
    const gross = round2(l.qty * l.price);
    const net = round2(lineNet(gross, l.discPercent, l.cashDiscount, l.discountOrder));
    return {
      productRecId: l.productId,
      qty: l.qty,
      price: l.price,
      unitType: l.unitType,
      cartonQty: l.unitType === 'CARTON' ? l.qty : 0,
      discPercent: l.discPercent,
      cashDiscount: l.cashDiscount,
      discountOrder: l.discountOrder,
      grossAmount: gross,
      netAmount: net,
    };
  });
  const grossSum = round2(details.reduce((s, d) => s + d.grossAmount, 0));
  const netSum = round2(details.reduce((s, d) => s + d.netAmount, 0));
  const billDiscount = round2(Math.min(netSum, input.billDiscount));
  const total = round2(netSum - billDiscount + input.expenseAmount);
  // Paying more than the bill leaves an advance with the vendor.
  const paid = round2(input.paidAmount);

  return {
    vendor,
    vendorLocationId,
    details,
    byId,
    amounts: {
      grossAmount: grossSum,
      discountAmount: round2(grossSum - netSum + billDiscount),
      expenseAmount: input.expenseAmount,
      totalAmount: total,
      paidAmount: paid,
    },
  };
}

/** Adds the purchased stock (pieces) and, optionally, records the latest cost. */
async function addStock(tx: Tx, details: { productRecId: number; qty: number; unitType: string; netAmount: number }[], byId: Map<number, any>, updateCost: boolean) {
  for (const d of details) {
    const p = byId.get(d.productRecId);
    if (!p) continue;
    const pieces = piecesFor(d.unitType, d.qty, p.pcsPerCarton);
    const data: Prisma.ProductRecUpdateInput = { currentStock: { increment: pieces } };
    if (updateCost && pieces > 0 && d.netAmount > 0) {
      const pcs = Math.max(1, Number(p.pcsPerCarton || 1));
      const unitCost = round2(d.netAmount / pieces);
      data.costPrice = unitCost;
      data.cartonCostPrice = round2(unitCost * pcs);
    }
    await tx.productRec.update({ where: { id: p.id }, data });
  }
}

/** Takes a purchase's stock back out (when editing or cancelling it). */
async function removeStock(tx: Tx, details: { productRecId: number; qty: number; unitType: string }[]) {
  const prods = await tx.productRec.findMany({ where: { id: { in: [...new Set(details.map(d => d.productRecId))] } } });
  const byId = new Map(prods.map(p => [p.id, p]));
  for (const d of details) {
    const p = byId.get(d.productRecId);
    if (!p) continue;
    await tx.productRec.update({ where: { id: p.id }, data: { currentStock: { decrement: piecesFor(d.unitType, d.qty, p.pcsPerCarton) } } });
  }
}

export async function postPurchaseLedger(tx: Tx, purId: number) {
  const pur = await tx.purMain.findUnique({ where: { id: purId } });
  if (!pur || !pur.sellerRecId) return;
  const ref = purchaseLabel(pur);
  const vendorId = await vendorHead(tx, pur.sellerRecId);
  const base = { companyId: pur.companyId, refType: 'PURCHASE', refId: pur.id, date: pur.date };
  await post(tx, {
    ...base,
    description: `Purchase Invoice: ${ref} (Total: Rs. ${round2(pur.totalAmount)})`,
    lines: [
      { finHeadId: await systemHead(tx, HEADS.INVENTORY), amount: pur.totalAmount, type: 'DR' },
      { finHeadId: vendorId, amount: pur.totalAmount, type: 'CR' },
    ],
  });
  if (pur.paidAmount > 0) {
    await post(tx, {
      ...base,
      description: `Payment to Vendor: ${ref} (Paid: Rs. ${round2(pur.paidAmount)})`,
      lines: [
        { finHeadId: vendorId, amount: pur.paidAmount, type: 'DR' },
        { finHeadId: await cashHead(tx, pur.cashFinHeadId), amount: pur.paidAmount, type: 'CR' },
      ],
    });
  }
}

async function unpostPurchaseLedger(tx: Tx, pur: { id: number }) {
  await unpost(tx, 'PURCHASE', pur.id);
  // Entries from older versions: "Purchase Invoice ID <id> (Paid: ..."
  await unpostLegacyByDescription(tx, [], [`Purchase Invoice ID ${pur.id} (`]);
}

async function historyLog(tx: Tx, ctx: PurchaseContext, purMainId: number, changeDetails: string) {
  let modifiedById: number | null = null;
  if (ctx.userId) {
    const emp = await tx.employeeRec.findUnique({ where: { id: ctx.userId }, select: { id: true } });
    if (emp) modifiedById = emp.id;
  }
  await tx.transactionHistoryLog.create({ data: { purMainId, modifiedById, changeDetails, companyId: ctx.companyId ?? null } });
}

const purInclude = {
  sellerRec: true,
  vendorLocation: true,
  details: { include: { productRec: { include: { color: true } } } },
  historyLogs: { include: { modifiedBy: true }, orderBy: { modifiedAt: 'desc' as const } },
};

async function vendorBalance(tx: Tx, vendorId: number) {
  const v = await tx.sellerRec.findUnique({ where: { id: vendorId }, include: { finHead: { include: { cashFlowDtls: true } } } });
  let bal = v?.openingBalance || 0;
  for (const d of v?.finHead?.cashFlowDtls || []) bal += d.transactionType === 'CR' ? d.amount : -d.amount;
  return round2(bal);
}

async function present(tx: Tx, purId: number) {
  const p: any = await tx.purMain.findUnique({ where: { id: purId }, include: purInclude });
  return {
    ...p,
    invoiceNumber: purchaseLabel(p),
    rawInvoiceNumber: p.invoiceNumber || p.id,
    seqNumber: p.invoiceNumber || p.id,
    cashPaid: p.paidAmount,
    balanceAdjusted: round2(Math.max(0, p.totalAmount - p.paidAmount)),
    vendorBalance: p.sellerRecId ? await vendorBalance(tx, p.sellerRecId) : 0,
  };
}

export async function createPurchase(ctx: PurchaseContext, body: any) {
  const input = readPurchaseBody(body);
  for (let attempt = 0; ; attempt++) {
    try {
      return await prisma.$transaction(async (tx) => {
        const built = await buildPurchase(tx, ctx, input);
        const last = await tx.purMain.findFirst({
          where: ctx.companyId ? { companyId: ctx.companyId } : { companyId: null },
          orderBy: { invoiceNumber: 'desc' },
          select: { invoiceNumber: true },
        });
        const pur = await tx.purMain.create({
          data: {
            invoiceNumber: (last?.invoiceNumber || 0) + 1,
            companyId: ctx.companyId ?? null,
            ...(input.date ? { date: input.date } : {}),
            sellerRecId: built.vendor.id,
            vendorLocationId: built.vendorLocationId,
            vendorInvoiceNo: input.vendorInvoiceNo,
            ...built.amounts,
            paymentMethod: input.paymentMethod,
            cashFinHeadId: input.cashFinHeadId,
            remarks: input.remarks,
            details: { create: built.details },
          },
        });
        await addStock(tx, built.details, built.byId, input.updateCostPrice);
        await postPurchaseLedger(tx, pur.id);
        return present(tx, pur.id);
      });
    } catch (e: any) {
      if (e?.code === 'P2002' && attempt < 2) continue;
      throw e;
    }
  }
}

async function findPurchase(tx: Tx, ctx: PurchaseContext, purId: number) {
  const pur = await tx.purMain.findFirst({
    where: { id: purId, ...(ctx.companyId ? { companyId: ctx.companyId } : {}) },
    include: { details: true, sellerRec: true },
  });
  if (!pur) throw new SaleError('Purchase invoice not found.', 404);
  return pur;
}

/** A bill with returns against it cannot be edited or cancelled (the return
 *  already changed it; changing it again would double-count). */
function assertNoReturns(doc: { returnAmount: number | null; invoiceNumber: number | null; id: number }) {
  if ((doc.returnAmount || 0) > 0) {
    throw new SaleError(`Bill ${purchaseLabel(doc)} has returns against it, so it cannot be edited or cancelled. Make a return instead.`);
  }
}

export async function editPurchase(ctx: PurchaseContext, purId: number, body: any) {
  const input = readPurchaseBody({
    ...body,
    vendorId: body.vendorId ?? body.sellerRecId,
  });
  return prisma.$transaction(async (tx) => {
    const old = await findPurchase(tx, ctx, purId);
    assertNoReturns(old);
    if (!input.vendorId) input.vendorId = old.sellerRecId;
    if (body.cashPaid === undefined && body.paidAmount === undefined) input.paidAmount = old.paidAmount;
    if (body.expenseAmount === undefined && body.freightCharges === undefined) input.expenseAmount = old.expenseAmount;
    if (body.finHeadId === undefined) input.cashFinHeadId = old.cashFinHeadId;
    if (body.vendorInvoiceNo === undefined) input.vendorInvoiceNo = old.vendorInvoiceNo;
    if (body.locationId === undefined && body.vendorLocationId === undefined) input.vendorLocationId = old.vendorLocationId;

    await removeStock(tx, old.details);
    await unpostPurchaseLedger(tx, old);

    const built = await buildPurchase(tx, ctx, input);
    await tx.purDtl.deleteMany({ where: { purMainId: old.id } });
    await tx.purMain.update({
      where: { id: old.id },
      data: {
        sellerRecId: built.vendor.id,
        vendorLocationId: built.vendorLocationId,
        vendorInvoiceNo: input.vendorInvoiceNo,
        ...(input.date ? { date: input.date } : {}),
        ...built.amounts,
        paymentMethod: input.paymentMethod ?? old.paymentMethod,
        cashFinHeadId: input.cashFinHeadId,
        ...(input.remarks !== null ? { remarks: input.remarks } : {}),
        details: { create: built.details },
      },
    });
    await addStock(tx, built.details, built.byId, input.updateCostPrice);
    await postPurchaseLedger(tx, old.id);

    const diff = round2(built.amounts.totalAmount - old.totalAmount);
    await historyLog(tx, ctx, old.id,
      `Bill ${purchaseLabel(old)} edited: total Rs. ${old.totalAmount.toLocaleString()} -> Rs. ${built.amounts.totalAmount.toLocaleString()}`
      + (diff !== 0 ? ` (${diff > 0 ? '+' : '-'}Rs. ${Math.abs(diff).toLocaleString()})` : '')
      + `. Items: ${old.details.length} -> ${built.details.length}.`);
    return present(tx, old.id);
  });
}

export async function cancelPurchase(ctx: PurchaseContext, purId: number, reason?: string | null) {
  return prisma.$transaction(async (tx) => {
    const pur = await findPurchase(tx, ctx, purId);
    assertNoReturns(pur);
    const full = await tx.purMain.findUnique({ where: { id: pur.id }, include: { details: { include: { productRec: true } }, sellerRec: true } });

    await removeStock(tx, pur.details);
    await unpostPurchaseLedger(tx, pur);
    await tx.cancelledDocument.create({
      data: {
        docType: 'PURCHASE',
        docNumber: purchaseLabel(pur),
        partyName: pur.sellerRec?.companyName || null,
        totalAmount: pur.totalAmount,
        reason: reason || null,
        snapshot: JSON.stringify(full),
        cancelledById: ctx.userId ?? null,
        cancelledBy: ctx.userName ?? null,
        companyId: ctx.companyId ?? null,
      },
    });
    await tx.transactionHistoryLog.deleteMany({ where: { purMainId: pur.id } });
    await tx.purDtl.deleteMany({ where: { purMainId: pur.id } });
    await tx.purMain.delete({ where: { id: pur.id } });
    return { success: true, cancelled: purchaseLabel(pur) };
  });
}
