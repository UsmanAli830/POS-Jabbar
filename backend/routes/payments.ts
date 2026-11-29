import { Router } from 'express';
import prisma from '../db';
import { getTenantFilter, getTenantCompanyId } from '../middleware/auth';
import { receiveCustomerPayment, payVendor } from '../services/payments';
import { SaleError } from '../services/sales';

const router = Router();

// GET /api/payments/pending - Fetch all sales with outstanding balances
router.get('/pending', async (req, res) => {
  try {
    const tenantFilter = getTenantFilter(req);
    const sales = await prisma.saleMain.findMany({
      where: {
        ...(tenantFilter.companyId ? { companyId: tenantFilter.companyId } : {}),
        totalAmount: { gt: 0 }
      },
      include: {
        customerRec: true
      },
      orderBy: { date: 'desc' }
    });

    const pendingSales = sales
      .filter(s => (s.paymentReceived || 0) < (s.totalAmount || 0))
      .map(s => {
        const total = s.totalAmount || 0;
        const paid = s.paymentReceived || 0;
        return {
          id: s.id,
          invoiceNumber: s.invoiceNumber ? `INV-${s.invoiceNumber}` : `INV-${s.id}`,
          date: s.date,
          customer: s.customerRec ? { id: s.customerRec.id, name: s.customerRec.custName } : { name: 'Walk-In Customer' },
          total,
          amountPaid: paid,
          paymentStatus: paid > 0 ? 'PARTIAL' : 'UNPAID'
        };
      });

    res.json(pendingSales);
  } catch (error: any) {
    res.status(500).json({ error: 'Failed to fetch pending payments' });
  }
});

function sendError(res: any, error: any, fallback: string) {
  if (error instanceof SaleError || (error?.status && error.status < 500)) {
    return res.status(error.status || 400).json({ error: error.message });
  }
  console.error(`[payments] ${fallback}:`, error);
  return res.status(500).json({ error: fallback });
}

// POST receive payment from customer (against an invoice or their account)
router.post('/receive', async (req, res) => {
  try {
    res.status(201).json(await receiveCustomerPayment({ companyId: getTenantCompanyId(req) }, req.body));
  } catch (error: any) {
    sendError(res, error, 'Failed to process payment');
  }
});

// POST pay a vendor
router.post('/pay', async (req, res) => {
  try {
    res.status(201).json(await payVendor({ companyId: getTenantCompanyId(req) }, req.body));
  } catch (error: any) {
    sendError(res, error, 'Failed to process vendor payment');
  }
});

export default router;
