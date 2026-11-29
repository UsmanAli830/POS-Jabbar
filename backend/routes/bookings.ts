import { Router } from 'express';
import prisma from '../db';
import { getTenantFilter, getTenantCompanyId, AuthenticatedRequest } from '../middleware/auth';
import { round2 } from '../utils/money';
import { cashHead, customerHead, post, unpost } from '../services/ledger';
import { createSaleInTx, SaleError, CREDIT_METHOD, lineNet, readLines } from '../services/sales';

/**
 * Order bookings (on the current product and customer tables).
 *
 *  - Booking an order saves it; it does not move stock.
 *  - An advance taken at booking is cash in, credited to the customer's
 *    account (ledger BOOKING/<id>), so it shows on their statement at once.
 *  - Delivering ("fulfil") creates a real sale through the sale engine: stock
 *    goes out, the customer is billed, and the advance already on their
 *    account reduces what they owe.
 *  - Cancelling an open booking removes the advance entry (refund).
 */

const router = Router();

const present = (b: any) => ({
  ...b,
  // The screen reads b.customer / item.product.
  customer: b.customerRec ? { ...b.customerRec, name: b.customerRec.custName } : null,
  bookingItems: (b.bookingItems || []).map((i: any) => ({ ...i, product: i.productRec || i.product || null })),
});

const include = {
  bookingItems: { include: { productRec: true } },
  customerRec: true,
  salesman: true,
  booker: true,
};

// GET all bookings of this store
router.get('/', async (req, res) => {
  try {
    const bookings = await prisma.bookingSheet.findMany({
      where: getTenantFilter(req),
      include,
      orderBy: { date: 'desc' }
    });
    res.json(bookings.map(present));
  } catch (error) {
    console.error('[bookings] list failed:', error);
    res.status(500).json({ error: 'Failed to fetch booking sheets' });
  }
});

function sendError(res: any, error: any, fallback: string) {
  if (error instanceof SaleError || (error?.status && error.status < 500)) {
    return res.status(error.status || 400).json({ error: error.message });
  }
  console.error(`[bookings] ${fallback}:`, error);
  return res.status(500).json({ error: fallback });
}

// CREATE a booking
router.post('/', async (req: AuthenticatedRequest, res) => {
  try {
    const companyId = getTenantCompanyId(req);
    const storeFilter = companyId ? { companyId } : {};
    const lines = readLines(req.body.items);
    const customerId = req.body.customerId ? Number(req.body.customerId) : null;
    const advance = Math.max(0, Number(req.body.advancePayment ?? req.body.amountPaid) || 0);
    const expense = Math.max(0, Number(req.body.expenseAmount ?? req.body.expense) || 0);
    if (advance > 0 && !customerId) {
      return res.status(400).json({ error: 'Select a customer to take an advance payment.' });
    }

    const result = await prisma.$transaction(async (tx) => {
      if (customerId) {
        const c = await tx.customerRec.findFirst({ where: { id: customerId, ...storeFilter } });
        if (!c) throw new SaleError('Customer not found in this store.');
      }
      const products = await tx.productRec.findMany({ where: { id: { in: lines.map(l => l.productId) }, ...storeFilter } });
      if (products.length !== new Set(lines.map(l => l.productId)).size) {
        throw new SaleError('One or more items are not products of this store.');
      }

      const items = lines.map(l => {
        const gross = round2(l.qty * l.price);
        return { ...l, gross, net: round2(lineNet(gross, l.discPercent, l.cashDiscount, l.discountOrder)) };
      });
      const gross = round2(items.reduce((s, i) => s + i.gross, 0));
      const itemsNet = round2(items.reduce((s, i) => s + i.net, 0));
      const billDiscount = round2(Math.min(itemsNet, Math.max(0, Number(req.body.billDiscount ?? (Number(req.body.discountAmount || 0) - (gross - itemsNet))) || 0)));
      const total = round2(itemsNet - billDiscount + expense);

      // Unique booking number per store.
      let number = String(req.body.invoiceNumber || '').trim();
      if (!number || await tx.bookingSheet.findUnique({ where: { invoiceNumber: number } })) {
        const count = await tx.bookingSheet.count();
        number = `BKG-${companyId || 0}-${count + 1}-${Date.now().toString().slice(-4)}`;
      }

      let salesmanId: number | null = null;
      const wanted = req.body.salesmanId ? Number(req.body.salesmanId) : req.user?.id;
      if (wanted) {
        const emp = await tx.employeeRec.findFirst({ where: { id: wanted } });
        if (emp) salesmanId = emp.id;
      }

      const booking = await tx.bookingSheet.create({
        data: {
          invoiceNumber: number,
          subtotal: gross,
          taxAmount: 0,
          discountAmount: round2(gross - itemsNet + billDiscount),
          expenseAmount: expense,
          total,
          amountPaid: advance,
          paymentMethod: String(req.body.paymentMethod || 'Cash'),
          paymentStatus: advance >= total ? 'PAID' : advance > 0 ? 'PARTIAL' : 'PENDING',
          dueDate: req.body.dueDate || req.body.expectedDeliveryDate ? new Date(req.body.dueDate || req.body.expectedDeliveryDate) : null,
          remarks: req.body.remarks ? String(req.body.remarks) : null,
          customerRecId: customerId,
          salesmanId,
          status: 'OPEN',
          companyId: companyId ?? null,
          bookingItems: {
            create: items.map(i => ({
              productRecId: i.productId,
              unitType: i.unitType,
              quantity: i.qty,
              unitPrice: i.price,
              discPercent: i.discPercent,
              totalPrice: i.net,
            }))
          }
        },
        include,
      });

      if (advance > 0 && customerId) {
        await post(tx, {
          companyId,
          refType: 'BOOKING',
          refId: booking.id,
          description: `Booking ${booking.invoiceNumber}: advance received Rs. ${advance}`,
          lines: [
            { finHeadId: await cashHead(tx, req.body.finHeadId ? Number(req.body.finHeadId) : null), amount: advance, type: 'DR' },
            { finHeadId: await customerHead(tx, customerId), amount: advance, type: 'CR' },
          ],
        });
      }
      return booking;
    });

    res.status(201).json(present(result));
  } catch (error) {
    sendError(res, error, 'Failed to create booking');
  }
});

// FULFIL (deliver) a booking -> creates a real sale
router.post('/:id/fulfill', async (req: AuthenticatedRequest, res) => {
  try {
    const companyId = getTenantCompanyId(req);
    const booking = await prisma.bookingSheet.findFirst({
      where: { id: Number(req.params.id), ...getTenantFilter(req) },
      include: { bookingItems: true }
    });
    if (!booking) return res.status(404).json({ error: 'Booking not found' });
    if (booking.status !== 'OPEN') return res.status(400).json({ error: 'Booking is already fulfilled or cancelled' });
    if (booking.bookingItems.some(i => !i.productRecId)) {
      return res.status(400).json({ error: 'This is an old booking from before the upgrade and cannot be delivered automatically. Please make the sale from the Sale screen and cancel the booking.' });
    }

    const result = await prisma.$transaction(async (tx) => {
      const itemsNet = booking.bookingItems.reduce((s, i) => s + i.totalPrice, 0);
      const sale = await createSaleInTx(tx, { companyId, userId: req.user?.id ?? null }, {
        customerId: booking.customerRecId,
        items: booking.bookingItems.map(i => ({
          productId: i.productRecId, quantity: i.quantity, unitPrice: i.unitPrice, unitType: i.unitType, discPercent: i.discPercent,
        })),
        billDiscount: round2(Math.max(0, itemsNet + booking.expenseAmount - booking.total)),
        expenseAmount: booking.expenseAmount,
        // Customer: billed on account (the advance is already credited there).
        // Walk-in: paid in cash on delivery.
        paymentMethod: booking.customerRecId ? CREDIT_METHOD : 'Cash',
        paymentReceived: booking.customerRecId ? 0 : booking.total,
        remarks: `Delivered from booking ${booking.invoiceNumber}`,
      });
      await tx.bookingSheet.update({
        where: { id: booking.id },
        data: { status: 'FULFILLED', saleMainId: sale.id }
      });
      return sale;
    });

    res.status(200).json(result);
  } catch (error) {
    sendError(res, error, 'Failed to fulfill booking');
  }
});

// CANCEL an open booking (any advance is refunded: its ledger entry is removed)
router.post('/:id/cancel', async (req, res) => {
  try {
    const booking = await prisma.bookingSheet.findFirst({ where: { id: Number(req.params.id), ...getTenantFilter(req) } });
    if (!booking) return res.status(404).json({ error: 'Booking not found' });
    if (booking.status !== 'OPEN') return res.status(400).json({ error: 'Cannot cancel fulfilled or already cancelled booking' });

    await prisma.$transaction(async (tx) => {
      await unpost(tx, 'BOOKING', booking.id);
      await tx.bookingSheet.update({ where: { id: booking.id }, data: { status: 'CANCELLED' } });
      await tx.inventoryTransaction.deleteMany({ where: { bookingSheetId: booking.id } });
    });
    res.json({ success: true });
  } catch (error) {
    sendError(res, error, 'Failed to cancel booking');
  }
});

export default router;
