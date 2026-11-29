import { Prisma } from '@prisma/client';
import prisma from '../db';
import { round2 } from '../utils/money';
import { HEADS, systemHead, cashHead, customerHead, post, unpost, unpostLegacyByDescription } from './ledger';

/**
 * Sale engine: create, edit and cancel a sale. The server is the single
 * source of truth for every amount: totals are computed here from the lines,
 * and the same numbers are written to the bill, the stock and the ledger.
 *
 *   applySaleEffects   - take stock out + post the ledger for a saved sale
 *   reverseSaleEffects - put stock back + remove that sale's ledger entries
 *
 * Edit  = reverse old effects, rewrite the bill, apply new effects.
 * Cancel = reverse effects, keep an audit copy, delete the bill.
 */

type Tx = Prisma.TransactionClient;

export class SaleError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}

export type SaleContext = { companyId: number | null; userId?: number | null; userName?: string | null };

export const CREDIT_METHOD = 'Credit / Unpaid';

type InLine = {
  productId: number;
  qty: number;
  price: number;
  unitType: 'PIECE' | 'CARTON';
  discPercent: number;
  cashDiscount: number;
  discountOrder: string | null;
};

/** Net of one line after its % and cash discounts (same rules as the Sale screen). */
export function lineNet(gross: number, discPct: number, cashDisc: number, order: string | null): number {
  if (order === 'CASH_FIRST') {
    const sub = Math.max(0, gross - cashDisc);
    return Math.max(0, sub - sub * (discPct / 100));
  }
  if (order === 'PERCENT_FIRST') {
    const sub = Math.max(0, gross - gross * (discPct / 100));
    return Math.max(0, sub - cashDisc);
  }
  if (discPct > 0) return Math.max(0, gross - gross * (discPct / 100));
  if (cashDisc > 0) return Math.max(0, gross - cashDisc);
  return gross;
}

const num = (v: any, fallback = 0) => {
  const n = Number(v);
  return isFinite(n) ? n : fallback;
};

/** Reads and validates the cart lines sent by the screen. */
export function readLines(items: any[]): InLine[] {
  if (!Array.isArray(items) || items.length === 0) throw new SaleError('Cart is empty.');
  return items.map((it: any) => {
    const productId = Number(it.productId ?? it.productRecId ?? it.id);
    const qty = num(it.quantity ?? it.qty, NaN);
    const price = num(it.unitPrice ?? it.price ?? it.rate, 0);
    const discPercent = num(it.discPercent ?? it.discountPercent, 0);
    const cashDiscount = num(it.cashDiscount, 0);
    if (!Number.isInteger(productId) || productId <= 0) throw new SaleError('A cart item references an invalid product.');
    if (!isFinite(qty) || qty <= 0) throw new SaleError('Each item must have a quantity greater than zero.');
    if (price < 0) throw new SaleError('Item price cannot be negative.');
    if (discPercent < 0 || discPercent > 100) throw new SaleError('Item discount % must be between 0 and 100.');
    if (cashDiscount < 0) throw new SaleError('Item discount cannot be negative.');
    return {
      productId,
      qty,
      price,
      unitType: it.unitType === 'CARTON' ? 'CARTON' : 'PIECE',
      discPercent,
      cashDiscount,
      discountOrder: it.discountOrder === 'CASH_FIRST' || it.discountOrder === 'PERCENT_FIRST' ? it.discountOrder : null,
    };
  });
}

/** Pieces of stock a line moves (cartons x pieces per carton). */
export function piecesFor(unitType: string, qty: number, pcsPerCarton: number | null | undefined) {
  return unitType === 'CARTON' ? round2(qty * Math.max(1, Number(pcsPerCarton || 1))) : qty;
}

/** Promotions (percentage and buy-X-get-Y) that apply automatically at checkout. */
async function applyPromotions(tx: Tx, lines: InLine[], products: Map<number, any>, customerId: number | null) {
  const schemes = await tx.discountScheme.findMany({ where: { isActive: true } });
  let promoDiscount = 0;
  const bonusLines: InLine[] = [];
  for (const scheme of schemes) {
    let rule: any;
    try { rule = JSON.parse(scheme.rulePayload); } catch { continue; }
    for (const line of lines) {
      const prod = products.get(line.productId);
      const matchesProduct = (scheme.targetType === 'PRODUCT' && scheme.targetId === prod?.id)
        || (scheme.targetType === 'CATEGORY' && scheme.targetId === prod?.pCatId);
      if (rule.type === 'percentage') {
        const matches = scheme.targetType === 'GLOBAL'
          || (scheme.targetType === 'CUSTOMER' && customerId && scheme.targetId === customerId)
          || matchesProduct;
        if (matches) promoDiscount += (line.qty * line.price * Number(rule.value || 0)) / 100;
      }
      if (rule.type === 'bogo' && matchesProduct && Number(rule.buy) > 0 && line.qty >= Number(rule.buy)) {
        const bonusQty = Math.floor(line.qty / Number(rule.buy)) * Number(rule.get || 0);
        if (bonusQty > 0) {
          bonusLines.push({ ...line, qty: bonusQty, price: 0, discPercent: 0, cashDiscount: 0, discountOrder: null });
        }
      }
    }
  }
  return { promoDiscount: round2(promoDiscount), bonusLines };
}

type SaleInput = {
  lines: InLine[];
  customerId: number | null;
  customerLocationIds: number[];
  billDiscount: number | null; // bill-level discount; null = derive from discountAmount
  discountAmount: number;      // legacy: item + bill discounts together
  taxAmount: number;
  expenseAmount: number;
  deliveryCharges: number;
  labourCharges: number;
  paymentMethod: string;
  paymentReceived: number;
  cashFinHeadId: number | null;
  remarks: string | null;
  delivery: Record<string, any>;
};

/** Parses the request body into a validated SaleInput. */
export function readSaleBody(body: any): SaleInput {
  const lines = readLines(body.items);
  const locIds: number[] = (Array.isArray(body.locationIds) ? body.locationIds
    : Array.isArray(body.customerLocationIds) ? body.customerLocationIds
    : body.customerLocationId ? [body.customerLocationId] : [])
    .map((x: any) => Number(x)).filter((x: number) => Number.isInteger(x) && x > 0);
  const nonNeg = (v: any, label: string) => {
    const n = num(v, 0);
    if (n < 0) throw new SaleError(`${label} cannot be negative.`);
    return n;
  };
  const str = (v: any) => (v === undefined || v === null || String(v).trim() === '' ? null : String(v).trim());
  return {
    lines,
    customerId: body.customerId ? Number(body.customerId) : (body.customerRecId ? Number(body.customerRecId) : null),
    customerLocationIds: locIds,
    billDiscount: body.billDiscount !== undefined && body.billDiscount !== null && body.billDiscount !== '' ? nonNeg(body.billDiscount, 'Bill discount') : null,
    discountAmount: nonNeg(body.discountAmount, 'Discount'),
    taxAmount: nonNeg(body.taxAmount, 'Tax'),
    expenseAmount: nonNeg(body.expenseAmount ?? body.expense, 'Other charges'),
    deliveryCharges: nonNeg(body.deliveryCharges, 'Delivery charges'),
    labourCharges: nonNeg(body.labourCharges, 'Labour charges'),
    paymentMethod: String(body.paymentMethod || 'Cash'),
    paymentReceived: nonNeg(body.paymentReceived, 'Payment received'),
    cashFinHeadId: body.finHeadId ? Number(body.finHeadId) : null,
    remarks: str(body.remarks),
    delivery: {
      isDelivery: Boolean(body.isDelivery || body.vehicleNo || body.driverName || num(body.deliveryCharges) > 0),
      driverName: str(body.driverName),
      driverPhone: str(body.driverPhone),
      driverCnic: str(body.driverCnic),
      driverAddress: str(body.driverAddress),
      driverLicenseNo: str(body.driverLicenseNo),
      vehicleNo: str(body.vehicleNo),
      vehicleType: str(body.vehicleType),
      vehicleCharges: num(body.vehicleCharges ?? body.deliveryCharges, 0),
      deliveryAddress: str(body.deliveryAddress),
      deliveryRemarks: str(body.deliveryRemarks),
      deliveryStatus: body.deliveryStatus || 'DELIVERED',
    },
  };
}

/**
 * Validates the parties/products against the store and computes every amount.
 * Returns the data to write to SaleMain and its lines.
 */
async function buildSale(tx: Tx, ctx: SaleContext, input: SaleInput) {
  const storeFilter = ctx.companyId ? { companyId: ctx.companyId } : {};

  let customer: { id: number; custName: string } | null = null;
  if (input.customerId) {
    customer = await tx.customerRec.findFirst({ where: { id: input.customerId, ...storeFilter }, select: { id: true, custName: true } });
    if (!customer) throw new SaleError('The selected customer was not found in this store. Please re-select the customer.');
  }
  const isCredit = input.paymentMethod === CREDIT_METHOD;
  if (isCredit && !customer) throw new SaleError('Customer is required for credit sales.');

  let locationIds: number[] = [];
  if (input.customerLocationIds.length) {
    if (!customer) throw new SaleError('Delivery locations need a customer.');
    const locs = await tx.customerLocation.findMany({ where: { id: { in: input.customerLocationIds }, customerRecId: customer.id }, select: { id: true } });
    locationIds = locs.map(l => l.id);
  }

  const ids = [...new Set(input.lines.map(l => l.productId))];
  const products = await tx.productRec.findMany({ where: { id: { in: ids }, ...storeFilter } });
  const byId = new Map(products.map(p => [p.id, p]));
  for (const id of ids) {
    if (!byId.has(id)) throw new SaleError('One or more cart items are not products of this store. Please remove them and add them again.');
  }

  const { promoDiscount, bonusLines } = await applyPromotions(tx, input.lines, byId, customer?.id ?? null);
  const allLines = [...input.lines, ...bonusLines];

  const details = allLines.map(l => {
    const p = byId.get(l.productId)!;
    const gross = round2(l.qty * l.price);
    const net = round2(lineNet(gross, l.discPercent, l.cashDiscount, l.discountOrder));
    const pcs = Math.max(1, Number(p.pcsPerCarton || 1));
    const unitCost = l.unitType === 'CARTON' ? (Number(p.cartonCostPrice) || Number(p.costPrice || 0) * pcs) : Number(p.costPrice || 0);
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
      costPrice: round2(unitCost),
    };
  });

  const grossSum = round2(details.reduce((s, d) => s + d.grossAmount, 0));
  const netSum = round2(details.reduce((s, d) => s + d.netAmount, 0));
  const itemDiscounts = round2(grossSum - netSum);
  // Bill-level discount: sent explicitly by newer screens; older screens send
  // item + bill discounts together in discountAmount.
  const billDiscount = round2(Math.min(netSum, input.billDiscount ?? Math.max(0, input.discountAmount - itemDiscounts)));
  const itemsTotal = round2(Math.max(0, netSum - billDiscount - promoDiscount) + input.taxAmount);
  const total = round2(itemsTotal + input.expenseAmount + input.deliveryCharges + input.labourCharges);

  // A walk-in / cash sale is paid in full (any extra cash handed over is
  // change, not income). A credit sale records what was actually paid; paying
  // more than the bill leaves an advance on the customer's account.
  const paid = isCredit ? round2(input.paymentReceived) : total;

  return {
    customer,
    locationIds,
    details,
    byId,
    amounts: {
      grossAmount: grossSum,
      discountAmount: round2(itemDiscounts + billDiscount + promoDiscount),
      itemsTotal,
      expenseAmount: input.expenseAmount,
      deliveryCharges: input.deliveryCharges,
      labourCharges: input.labourCharges,
      totalAmount: total,
      paymentReceived: paid,
    },
  };
}

/** Takes the sale's stock out (in pieces) and blocks overselling when not allowed. */
async function deductStock(tx: Tx, ctx: SaleContext, details: { productRecId: number; qty: number; unitType: string }[]) {
  const settings = await tx.storeSettings.findFirst({ where: ctx.companyId ? { companyId: ctx.companyId } : { companyId: null } });
  const allowNegative = Boolean(settings?.allowNegativeStock);
  const need = new Map<number, number>();
  const prods = await tx.productRec.findMany({ where: { id: { in: [...new Set(details.map(d => d.productRecId))] } } });
  const byId = new Map(prods.map(p => [p.id, p]));
  for (const d of details) {
    const p = byId.get(d.productRecId);
    if (!p) continue;
    need.set(p.id, (need.get(p.id) || 0) + piecesFor(d.unitType, d.qty, p.pcsPerCarton));
  }
  for (const [id, pieces] of need) {
    const p = byId.get(id)!;
    if (!allowNegative && Number(p.currentStock || 0) < pieces - 1e-9) {
      throw new SaleError(`Not enough stock for "${p.productName}". In stock: ${p.currentStock} pcs, needed: ${pieces} pcs.`);
    }
    await tx.productRec.update({ where: { id }, data: { currentStock: { decrement: pieces } } });
  }
}

/** Puts a sale's stock back. */
async function restoreStock(tx: Tx, details: { productRecId: number; qty: number; unitType: string }[]) {
  const prods = await tx.productRec.findMany({ where: { id: { in: [...new Set(details.map(d => d.productRecId))] } } });
  const byId = new Map(prods.map(p => [p.id, p]));
  for (const d of details) {
    const p = byId.get(d.productRecId);
    if (!p) continue;
    await tx.productRec.update({ where: { id: p.id }, data: { currentStock: { increment: piecesFor(d.unitType, d.qty, p.pcsPerCarton) } } });
  }
}

export const saleLabel = (s: { invoiceNumber: number | null; id: number }) => `INV-${s.invoiceNumber || s.id}`;

/** Posts the ledger entries for a saved sale (all tagged SALE/<id>). */
export async function postSaleLedger(tx: Tx, saleId: number) {
  const sale = await tx.saleMain.findUnique({ where: { id: saleId } });
  if (!sale) return;
  const ref = saleLabel(sale);
  const total = round2(sale.totalAmount);
  const charges = round2((sale.deliveryCharges || 0) + (sale.labourCharges || 0) + (sale.expenseAmount || 0));
  const itemsTotal = round2(total - charges);

  const credits = [
    { finHeadId: await systemHead(tx, HEADS.SALES), amount: itemsTotal, type: 'CR' as const },
  ];
  if (sale.deliveryCharges > 0) credits.push({ finHeadId: await systemHead(tx, HEADS.DELIVERY_INCOME), amount: sale.deliveryCharges, type: 'CR' });
  if (sale.labourCharges > 0) credits.push({ finHeadId: await systemHead(tx, HEADS.LABOUR_INCOME), amount: sale.labourCharges, type: 'CR' });
  if (sale.expenseAmount > 0) credits.push({ finHeadId: await systemHead(tx, HEADS.OTHER_CHARGES_INCOME), amount: sale.expenseAmount, type: 'CR' });

  const cashId = await cashHead(tx, sale.cashFinHeadId);
  const base = { companyId: sale.companyId, refType: 'SALE', refId: sale.id, date: sale.date };

  if (sale.customerRecId) {
    const custId = await customerHead(tx, sale.customerRecId);
    await post(tx, {
      ...base,
      description: `Invoice: ${ref} (Total: Rs. ${total})`,
      lines: [{ finHeadId: custId, amount: total, type: 'DR' }, ...credits],
    });
    if (sale.paymentReceived > 0) {
      await post(tx, {
        ...base,
        description: `Payment Received: ${ref} (Received: Rs. ${round2(sale.paymentReceived)})`,
        lines: [
          { finHeadId: cashId, amount: sale.paymentReceived, type: 'DR' },
          { finHeadId: custId, amount: sale.paymentReceived, type: 'CR' },
        ],
      });
    }
  } else {
    await post(tx, {
      ...base,
      description: `Walk-in Sale: ${ref}`,
      lines: [{ finHeadId: cashId, amount: total, type: 'DR' }, ...credits],
    });
  }
}

/** Removes the sale's ledger entries, including ones written by older versions. */
async function unpostSaleLedger(tx: Tx, sale: { id: number; invoiceNumber: number | null }) {
  await unpost(tx, 'SALE', sale.id);
  // Older versions tagged entries only by text, using INV-<id> or INV-<invoice no>.
  const refs = [...new Set([`INV-${sale.id}`, `INV-${sale.invoiceNumber || sale.id}`])];
  await unpostLegacyByDescription(
    tx,
    refs.map(r => `Walk-in Sale: ${r}`),
    refs.flatMap(r => [`Invoice: ${r} (`, `Payment Received: ${r} (`]),
  );
}

async function historyLog(tx: Tx, ctx: SaleContext, data: { saleMainId?: number; purMainId?: number; changeDetails: string }) {
  let modifiedById: number | null = null;
  if (ctx.userId) {
    const emp = await tx.employeeRec.findUnique({ where: { id: ctx.userId }, select: { id: true } });
    if (emp) modifiedById = emp.id;
  }
  await tx.transactionHistoryLog.create({ data: { ...data, modifiedById, companyId: ctx.companyId ?? null } });
}

/** Runs fn in a transaction, retrying if two tills took the same invoice number. */
async function withInvoiceRetry<T>(fn: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (e: any) {
      if (e?.code === 'P2002' && attempt < 2) continue;
      throw e;
    }
  }
}

const saleInclude = {
  details: { include: { productRec: true } },
  customerRec: true,
  saleLocations: { include: { customerLocation: true } },
  historyLogs: { include: { modifiedBy: true }, orderBy: { modifiedAt: 'desc' as const } },
};

function present(sale: any, extra: Record<string, any> = {}) {
  return {
    ...sale,
    invoiceNumber: saleLabel(sale),
    seqNumber: sale.invoiceNumber || sale.id,
    balanceDue: round2(Math.max(0, sale.totalAmount - sale.paymentReceived)),
    ...extra,
  };
}

/** Creates a sale: bill + stock + ledger, all in one transaction. */
export async function createSale(ctx: SaleContext, body: any) {
  return withInvoiceRetry(() => prisma.$transaction((tx) => createSaleInTx(tx, ctx, body)));
}

/** Same as createSale, inside a caller's transaction (e.g. delivering a booking). */
export async function createSaleInTx(tx: Tx, ctx: SaleContext, body: any) {
  const input = readSaleBody(body);
  {
    const built = await buildSale(tx, ctx, input);
    const last = await tx.saleMain.findFirst({
      where: ctx.companyId ? { companyId: ctx.companyId } : { companyId: null },
      orderBy: { invoiceNumber: 'desc' },
      select: { invoiceNumber: true },
    });
    const invoiceNumber = (last?.invoiceNumber || 0) + 1;

    let salesmanId: number | null = null;
    if (ctx.userId) {
      const emp = await tx.employeeRec.findUnique({ where: { id: ctx.userId }, select: { id: true } });
      if (emp) salesmanId = emp.id;
    }

    const sale = await tx.saleMain.create({
      data: {
        invoiceNumber,
        companyId: ctx.companyId ?? null,
        customerRecId: built.customer?.id ?? null,
        customerLocationId: built.locationIds[0] ?? null,
        salesmanId,
        grossAmount: built.amounts.grossAmount,
        discountAmount: built.amounts.discountAmount,
        expenseAmount: built.amounts.expenseAmount,
        deliveryCharges: built.amounts.deliveryCharges,
        labourCharges: built.amounts.labourCharges,
        totalAmount: built.amounts.totalAmount,
        paymentReceived: built.amounts.paymentReceived,
        paymentMethod: input.paymentMethod,
        cashFinHeadId: input.cashFinHeadId,
        remarks: input.remarks,
        ...input.delivery,
        details: { create: built.details },
        saleLocations: built.locationIds.length ? { create: built.locationIds.map(id => ({ customerLocationId: id })) } : undefined,
      },
    });

    await deductStock(tx, ctx, built.details);
    await postSaleLedger(tx, sale.id);

    const full = await tx.saleMain.findUnique({ where: { id: sale.id }, include: saleInclude });
    return present(full, {
      changeDue: input.paymentMethod === CREDIT_METHOD ? 0 : round2(Math.max(0, input.paymentReceived - built.amounts.totalAmount)),
      amountTendered: input.paymentReceived,
    });
  }
}

async function findSale(tx: Tx, ctx: SaleContext, saleId: number) {
  const sale = await tx.saleMain.findFirst({
    where: { id: saleId, ...(ctx.companyId ? { companyId: ctx.companyId } : {}) },
    include: { details: true },
  });
  if (!sale) throw new SaleError('Sale invoice not found.', 404);
  return sale;
}

/** A bill with returns against it cannot be edited or cancelled (the return
 *  already changed it; changing it again would double-count). */
function assertNoReturns(doc: { returnAmount: number | null; invoiceNumber: number | null; id: number }) {
  if ((doc.returnAmount || 0) > 0) {
    throw new SaleError(`Bill ${saleLabel(doc)} has returns against it, so it cannot be edited or cancelled. Make a return instead.`);
  }
}

/** Reverses the old sale completely and re-applies it with the new contents. */
export async function editSale(ctx: SaleContext, saleId: number, body: any) {
  const input = readSaleBody(body);
  return prisma.$transaction(async (tx) => {
    const old = await findSale(tx, ctx, saleId);
    assertNoReturns(old);

    // 1. Undo the old bill's stock and ledger effects.
    await restoreStock(tx, old.details);
    await unpostSaleLedger(tx, old);

    // 2. Rebuild the bill with the new contents. A field the edit screen did
    //    not send (e.g. the customer) keeps its old value.
    if (!body.customerId && !body.customerRecId) input.customerId = old.customerRecId;
    if (body.paymentMethod === undefined) input.paymentMethod = old.paymentMethod || (old.paymentReceived < old.totalAmount ? CREDIT_METHOD : 'Cash');
    if (body.paymentReceived === undefined) input.paymentReceived = old.paymentReceived;
    if (body.finHeadId === undefined) input.cashFinHeadId = old.cashFinHeadId;
    if (body.deliveryCharges === undefined) input.deliveryCharges = old.deliveryCharges;
    if (body.labourCharges === undefined) input.labourCharges = old.labourCharges;
    if (body.expenseAmount === undefined && body.expense === undefined) input.expenseAmount = old.expenseAmount;
    const built = await buildSale(tx, ctx, input);

    await tx.saleInvDtl.deleteMany({ where: { saleMainId: old.id } });
    await tx.saleLocation.deleteMany({ where: { saleMainId: old.id } });
    await tx.saleMain.update({
      where: { id: old.id },
      data: {
        customerRecId: built.customer?.id ?? null,
        customerLocationId: built.locationIds[0] ?? null,
        grossAmount: built.amounts.grossAmount,
        discountAmount: built.amounts.discountAmount,
        expenseAmount: built.amounts.expenseAmount,
        deliveryCharges: built.amounts.deliveryCharges,
        labourCharges: built.amounts.labourCharges,
        totalAmount: built.amounts.totalAmount,
        paymentReceived: built.amounts.paymentReceived,
        paymentMethod: input.paymentMethod,
        cashFinHeadId: input.cashFinHeadId,
        ...(input.remarks !== null ? { remarks: input.remarks } : {}),
        details: { create: built.details },
        saleLocations: built.locationIds.length ? { create: built.locationIds.map(id => ({ customerLocationId: id })) } : undefined,
      },
    });

    // 3. Apply the new bill's stock and ledger effects.
    await deductStock(tx, ctx, built.details);
    await postSaleLedger(tx, old.id);

    const diff = round2(built.amounts.totalAmount - old.totalAmount);
    await historyLog(tx, ctx, {
      saleMainId: old.id,
      changeDetails: `Bill ${saleLabel(old)} edited: total Rs. ${old.totalAmount.toLocaleString()} -> Rs. ${built.amounts.totalAmount.toLocaleString()}`
        + (diff !== 0 ? ` (${diff > 0 ? '+' : '-'}Rs. ${Math.abs(diff).toLocaleString()})` : '')
        + `. Items: ${old.details.length} -> ${built.details.length}.`,
    });

    const full = await tx.saleMain.findUnique({ where: { id: old.id }, include: saleInclude });
    return present(full);
  });
}

/** Cancels a sale: stock back, ledger entries removed, audit copy kept, bill deleted. */
export async function cancelSale(ctx: SaleContext, saleId: number, reason?: string | null) {
  return prisma.$transaction(async (tx) => {
    const sale = await findSale(tx, ctx, saleId);
    assertNoReturns(sale);
    const full = await tx.saleMain.findUnique({ where: { id: sale.id }, include: { details: { include: { productRec: true } }, customerRec: true } });

    await restoreStock(tx, sale.details);
    await unpostSaleLedger(tx, sale);

    await tx.cancelledDocument.create({
      data: {
        docType: 'SALE',
        docNumber: saleLabel(sale),
        partyName: full?.customerRec?.custName || 'Walk-in Customer',
        totalAmount: sale.totalAmount,
        reason: reason || null,
        snapshot: JSON.stringify(full),
        cancelledById: ctx.userId ?? null,
        cancelledBy: ctx.userName ?? null,
        companyId: ctx.companyId ?? null,
      },
    });

    await tx.transactionHistoryLog.deleteMany({ where: { saleMainId: sale.id } });
    await tx.saleLocation.deleteMany({ where: { saleMainId: sale.id } });
    await tx.saleInvDtl.deleteMany({ where: { saleMainId: sale.id } });
    await tx.saleMain.delete({ where: { id: sale.id } });
    return { success: true, cancelled: saleLabel(sale) };
  });
}
