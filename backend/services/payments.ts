import prisma from '../db';
import { round2 } from '../utils/money';
import { cashHead, customerHead, vendorHead, post } from './ledger';
import { SaleError } from './sales';

/**
 * Customer receipts and vendor payments. Every screen that takes money from a
 * customer (Receive Payment, Customer Dues, Cash Recovery) or pays a vendor
 * (Vendor Payments, Vendor Dues) goes through these two functions, so a
 * payment always reaches the ledger and the party's balance.
 */

export type PaymentContext = { companyId: number | null };

function readAmount(v: any) {
  const n = round2(Number(v));
  if (!isFinite(n) || n <= 0) throw new SaleError('Enter a payment amount greater than zero.');
  return n;
}

function readDate(v: any) {
  if (!v) return new Date();
  const d = new Date(v);
  if (isNaN(d.getTime())) throw new SaleError('Invalid payment date.');
  return d;
}

export async function receiveCustomerPayment(ctx: PaymentContext, body: any) {
  const amount = readAmount(body.amount);
  const date = readDate(body.paymentDate ?? body.date);
  const storeFilter = ctx.companyId ? { companyId: ctx.companyId } : {};

  return prisma.$transaction(async (tx) => {
    let customerId = body.customerId ? Number(body.customerId) : null;

    // Optional: payment against one invoice (Pending Payments screen).
    let saleLabel = '';
    if (body.saleId) {
      const sale = await tx.saleMain.findFirst({ where: { id: Number(body.saleId), ...storeFilter } });
      if (!sale) throw new SaleError('Invoice not found in this store.');
      if (!sale.customerRecId) throw new SaleError('This invoice has no customer account to receive a payment against.');
      customerId = customerId || sale.customerRecId;
      saleLabel = `INV-${sale.invoiceNumber || sale.id}`;
      await tx.saleMain.update({ where: { id: sale.id }, data: { paymentReceived: round2((sale.paymentReceived || 0) + amount) } });
    }
    if (!customerId) throw new SaleError('Select the customer who is paying.');
    const customer = await tx.customerRec.findFirst({ where: { id: customerId, ...storeFilter } });
    if (!customer) throw new SaleError('Customer not found in this store.');

    const method = body.paymentMethod || 'Cash';
    const remarks = body.remarks ? String(body.remarks).trim() : '';
    const recovery = await tx.recovery.create({
      data: {
        customerRecId: customer.id,
        amount,
        date,
        remarks: remarks || `Payment received (${method})${saleLabel ? ` for ${saleLabel}` : ''}`,
        companyId: ctx.companyId ?? null,
      },
    });
    await post(tx, {
      companyId: ctx.companyId,
      refType: 'CUSTOMER_PAYMENT',
      refId: recovery.id,
      date,
      description: `Payment Received from ${customer.custName} (${method})${saleLabel ? ` for ${saleLabel}` : ''}${remarks ? `: ${remarks}` : ''}`,
      lines: [
        { finHeadId: await cashHead(tx, body.finHeadId ? Number(body.finHeadId) : null), amount, type: 'DR' },
        { finHeadId: await customerHead(tx, customer.id), amount, type: 'CR' },
      ],
    });
    return { success: true, recoveryId: recovery.id, customerId: customer.id, amount };
  });
}

export async function payVendor(ctx: PaymentContext, body: any) {
  const amount = readAmount(body.amount);
  const date = readDate(body.paymentDate ?? body.date);
  const storeFilter = ctx.companyId ? { companyId: ctx.companyId } : {};

  return prisma.$transaction(async (tx) => {
    const vendor = await tx.sellerRec.findFirst({ where: { id: Number(body.vendorId), ...storeFilter } });
    if (!vendor) throw new SaleError('Vendor not found in this store.');
    const method = body.paymentMethod || 'Cash';
    const remarks = body.remarks ? String(body.remarks).trim() : '';
    const entry = await post(tx, {
      companyId: ctx.companyId,
      refType: 'VENDOR_PAYMENT',
      date,
      description: `Payment Made to ${vendor.companyName} (${method})${remarks ? `: ${remarks}` : ''}`,
      lines: [
        { finHeadId: await vendorHead(tx, vendor.id), amount, type: 'DR' },
        { finHeadId: await cashHead(tx, body.finHeadId ? Number(body.finHeadId) : null), amount, type: 'CR' },
      ],
    });
    if (entry) await tx.cashFlowMAIN.update({ where: { id: entry.id }, data: { refId: entry.id } });
    return { success: true, vendorId: vendor.id, amount, cashFlowMainId: entry?.id };
  });
}
