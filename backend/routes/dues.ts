import { Router } from 'express';
import prisma from '../db';
import { getTenantFilter, getTenantCompanyId } from '../middleware/auth';
import { receiveCustomerPayment, payVendor } from '../services/payments';
import { SaleError } from '../services/sales';

const router = Router();

function sendError(res: any, error: any, fallback: string) {
  if (error instanceof SaleError || (error?.status && error.status < 500)) {
    return res.status(error.status || 400).json({ error: error.message });
  }
  console.error(`[dues] ${fallback}:`, error);
  return res.status(500).json({ error: fallback });
}

// Helper to calculate Customer Live Balance
async function getCustomerLiveBalance(customerId: number) {
  const customer = await prisma.customerRec.findUnique({
    where: { id: customerId },
    include: { finHead: true }
  });

  if (!customer) return 0;
  const baseOpening = customer.openingBalance || 0;
  if (!customer.finHead) return baseOpening;

  const dtls = await prisma.cashFlowDTL.findMany({
    where: { finHeadId: customer.finHead.id }
  });

  const drSum = dtls.filter(d => d.transactionType === 'DR').reduce((acc, d) => acc + d.amount, 0);
  const crSum = dtls.filter(d => d.transactionType === 'CR').reduce((acc, d) => acc + d.amount, 0);

  return baseOpening + drSum - crSum;
}

// Helper to calculate Vendor Live Balance (Credit - Debit + Opening)
async function getVendorLiveBalance(vendorId: number) {
  const vendor = await prisma.sellerRec.findUnique({
    where: { id: vendorId },
    include: { finHead: true }
  });

  if (!vendor) return 0;
  const baseOpening = vendor.openingBalance || 0;
  if (!vendor.finHead) return baseOpening;

  const dtls = await prisma.cashFlowDTL.findMany({
    where: { finHeadId: vendor.finHead.id }
  });

  const drSum = dtls.filter(d => d.transactionType === 'DR').reduce((acc, d) => acc + d.amount, 0);
  const crSum = dtls.filter(d => d.transactionType === 'CR').reduce((acc, d) => acc + d.amount, 0);

  return baseOpening + crSum - drSum;
}

// ============================================================================
// CUSTOMER DUES ENDPOINTS
// ============================================================================

// GET /api/dues/customer/:id/history
router.get('/customer/:id/history', async (req, res) => {
  try {
    const customerId = Number(req.params.id);
    const customer = await prisma.customerRec.findFirst({
      where: { id: customerId, ...getTenantFilter(req) },
      include: { finHead: true }
    });

    if (!customer) return res.status(404).json({ error: 'Customer not found' });

    const liveBalance = await getCustomerLiveBalance(customerId);

    if (!customer.finHead) {
      return res.json({
        customer: { id: customer.id, name: customer.custName },
        liveBalance,
        history: []
      });
    }

    // Fetch payments received from customer (CR on customer FinHead)
    const dtls = await prisma.cashFlowDTL.findMany({
      where: {
        finHeadId: customer.finHead.id,
        transactionType: 'CR'
      },
      include: {
        cashFlowMain: true
      },
      orderBy: {
        id: 'desc'
      }
    });

    const history = dtls.map(d => ({
      id: d.id,
      date: d.cashFlowMain.date || (d as any).createdAt || new Date(),
      description: d.cashFlowMain.description || 'Payment Received',
      amount: d.amount,
      remarks: d.cashFlowMain.description
    }));

    res.json({
      customer: { id: customer.id, name: customer.custName },
      liveBalance,
      history
    });
  } catch (error: any) {
    console.error(error);
    res.status(500).json({ error: 'Failed to fetch customer dues history' });
  }
});

// POST /api/dues/customer/payment
router.post('/customer/payment', async (req, res) => {
  try {
    const result = await receiveCustomerPayment({ companyId: getTenantCompanyId(req) }, req.body);
    res.status(201).json({ message: 'Payment received successfully', ...result, newLiveBalance: await getCustomerLiveBalance(result.customerId) });
  } catch (error: any) {
    sendError(res, error, 'Failed to process customer payment');
  }
});

// ============================================================================
// VENDOR DUES ENDPOINTS
// ============================================================================

// GET /api/dues/vendor/:id/history
router.get('/vendor/:id/history', async (req, res) => {
  try {
    const vendorId = Number(req.params.id);
    const vendor = await prisma.sellerRec.findFirst({
      where: { id: vendorId, ...getTenantFilter(req) },
      include: { finHead: true }
    });

    if (!vendor) return res.status(404).json({ error: 'Vendor not found' });

    const liveBalance = await getVendorLiveBalance(vendorId);

    if (!vendor.finHead) {
      return res.json({
        vendor: { id: vendor.id, companyName: vendor.companyName },
        liveBalance,
        history: []
      });
    }

    // Fetch payments made to vendor (DR on vendor FinHead)
    const dtls = await prisma.cashFlowDTL.findMany({
      where: {
        finHeadId: vendor.finHead.id,
        transactionType: 'DR'
      },
      include: {
        cashFlowMain: true
      },
      orderBy: {
        id: 'desc'
      }
    });

    const history = dtls.map(d => ({
      id: d.id,
      date: d.cashFlowMain.date || (d as any).createdAt || new Date(),
      description: d.cashFlowMain.description || 'Payment Made to Vendor',
      amount: d.amount,
      remarks: d.cashFlowMain.description
    }));

    res.json({
      vendor: { id: vendor.id, companyName: vendor.companyName },
      liveBalance,
      history
    });
  } catch (error: any) {
    console.error(error);
    res.status(500).json({ error: 'Failed to fetch vendor dues history' });
  }
});

// POST /api/dues/vendor/payment
router.post('/vendor/payment', async (req, res) => {
  try {
    const result = await payVendor({ companyId: getTenantCompanyId(req) }, req.body);
    res.status(201).json({ message: 'Vendor payment processed successfully', ...result, newLiveBalance: await getVendorLiveBalance(result.vendorId) });
  } catch (error: any) {
    sendError(res, error, 'Failed to process vendor payment');
  }
});

export default router;
