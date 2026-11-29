import { Prisma } from '@prisma/client';
import { round2 } from '../utils/money';

/**
 * Double-entry ledger helpers. EVERY route that moves money posts through
 * here, so that:
 *   - each entry balances (total debits == total credits),
 *   - each entry is linked to the document that created it (refType/refId),
 *     so editing or cancelling that document removes exactly its entries,
 *   - system accounts are found by their exact name (never "any head whose
 *     name contains Cash"), and are created if missing instead of the posting
 *     being silently skipped.
 */

type Tx = Prisma.TransactionClient;

export const HEADS = {
  CASH: 'Cash in Till',
  SALES: 'Sales Revenue',
  DELIVERY_INCOME: 'Freight & Delivery Income',
  LABOUR_INCOME: 'Labour & Handling Income',
  OTHER_CHARGES_INCOME: 'Other Charges Income',
  INVENTORY: 'Inventory Asset',
  SALES_RETURNS: 'Sales Returns & Refunds',
  SALARY_EXPENSE: 'Salary Expense',
  EMPLOYEE_RECEIVABLE: 'Employee Receivable',
} as const;

export type LedgerLine = { finHeadId: number; amount: number; type: 'DR' | 'CR' };

export class LedgerError extends Error {
  status = 400;
}

/** Finds a system account by exact name, creating it if it does not exist. */
export async function systemHead(tx: Tx, name: string): Promise<number> {
  const existing = await tx.finHead.findFirst({ where: { name, customerRecId: null, sellerRecId: null }, orderBy: { id: 'asc' } });
  if (existing) return existing.id;
  const created = await tx.finHead.create({ data: { name } });
  return created.id;
}

/** Accounts that are never a place money can be paid into or out of. */
const NOT_CASH = /payable|receivable|inventory|fixed asset|revenue|income|expense|cogs|cost of goods|capital|earnings|loan|tax|salar|wages|return/i;

/**
 * True for an account money can physically sit in: Cash in Till, a bank, a
 * counter, a mobile wallet. Customer/vendor accounts, payables, receivables,
 * stock, income and expense accounts are not.
 */
export function isCashAccount(h: { name: string; customerRecId?: number | null; sellerRecId?: number | null; finHeadMainGroup?: { name: string } | null }) {
  if (h.customerRecId || h.sellerRecId) return false;
  if (NOT_CASH.test(h.name)) return false;
  if (/cash|bank|till|counter|wallet|easypaisa|jazzcash|account/i.test(h.name)) return true;
  return /^asset/i.test(h.finHeadMainGroup?.name || '');
}

/**
 * The cash/bank account money goes into or out of. Uses the account chosen on
 * screen only when it really is a cash/bank account; anything else (e.g.
 * "Accounts Payable" picked by mistake) falls back to "Cash in Till".
 */
export async function cashHead(tx: Tx, chosenFinHeadId?: number | null): Promise<number> {
  if (chosenFinHeadId) {
    const h = await tx.finHead.findUnique({ where: { id: Number(chosenFinHeadId) }, include: { finHeadMainGroup: true } });
    if (h && isCashAccount(h)) return h.id;
  }
  return systemHead(tx, HEADS.CASH);
}

/** The customer's receivable account (created on first use). */
export async function customerHead(tx: Tx, customerId: number): Promise<number> {
  const c = await tx.customerRec.findUnique({ where: { id: customerId }, include: { finHead: true } });
  if (!c) throw new LedgerError('Customer not found.');
  if (c.finHead) return c.finHead.id;
  const h = await tx.finHead.create({ data: { name: `Customer: ${c.custName}`, customerRecId: c.id } });
  return h.id;
}

/** The vendor's payable account (created on first use). */
export async function vendorHead(tx: Tx, vendorId: number): Promise<number> {
  const v = await tx.sellerRec.findUnique({ where: { id: vendorId }, include: { finHead: true } });
  if (!v) throw new LedgerError('Vendor not found.');
  if (v.finHead) return v.finHead.id;
  const h = await tx.finHead.create({ data: { name: `Vendor: ${v.companyName}`, sellerRecId: v.id } });
  return h.id;
}

/**
 * Posts one balanced journal entry. Zero lines are dropped; an entry with no
 * lines left is skipped. Throws if debits and credits differ.
 */
export async function post(tx: Tx, entry: {
  companyId?: number | null;
  description: string;
  refType?: string;
  refId?: number;
  date?: Date;
  lines: LedgerLine[];
}) {
  const lines = entry.lines
    .map(l => ({ ...l, amount: round2(Number(l.amount) || 0) }))
    .filter(l => l.amount !== 0);
  if (lines.length === 0) return null;
  for (const l of lines) {
    if (l.amount < 0) throw new LedgerError(`Ledger amounts cannot be negative (${entry.description}).`);
  }
  const dr = round2(lines.filter(l => l.type === 'DR').reduce((s, l) => s + l.amount, 0));
  const cr = round2(lines.filter(l => l.type === 'CR').reduce((s, l) => s + l.amount, 0));
  if (Math.abs(dr - cr) > 0.01) {
    throw new Error(`Unbalanced ledger entry "${entry.description}": debit ${dr} vs credit ${cr}.`);
  }
  return tx.cashFlowMAIN.create({
    data: {
      description: entry.description,
      refType: entry.refType ?? null,
      refId: entry.refId ?? null,
      companyId: entry.companyId ?? null,
      ...(entry.date ? { date: entry.date } : {}),
      details: { create: lines.map(l => ({ finHeadId: l.finHeadId, amount: l.amount, transactionType: l.type })) },
    },
  });
}

/** Removes every ledger entry created by one document. */
export async function unpost(tx: Tx, refType: string, refId: number) {
  const mains = await tx.cashFlowMAIN.findMany({ where: { refType, refId }, select: { id: true } });
  if (mains.length === 0) return 0;
  const ids = mains.map(m => m.id);
  await tx.cashFlowDTL.deleteMany({ where: { cashFlowMainId: { in: ids } } });
  await tx.cashFlowMAIN.deleteMany({ where: { id: { in: ids } } });
  return ids.length;
}

/**
 * Removes ledger entries written before entries were linked to documents
 * (matched by their exact old descriptions). Used when editing or cancelling
 * an older bill.
 */
export async function unpostLegacyByDescription(tx: Tx, descriptions: string[], startsWith: string[] = []) {
  const or: Prisma.CashFlowMAINWhereInput[] = [
    ...descriptions.map(d => ({ description: d })),
    ...startsWith.map(p => ({ description: { startsWith: p } })),
  ];
  if (or.length === 0) return 0;
  const mains = await tx.cashFlowMAIN.findMany({ where: { refType: null, OR: or }, select: { id: true } });
  if (mains.length === 0) return 0;
  const ids = mains.map(m => m.id);
  await tx.cashFlowDTL.deleteMany({ where: { cashFlowMainId: { in: ids } } });
  await tx.cashFlowMAIN.deleteMany({ where: { id: { in: ids } } });
  return ids.length;
}
