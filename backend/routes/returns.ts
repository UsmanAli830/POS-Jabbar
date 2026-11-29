import { Router } from 'express';
import { getTenantCompanyId, requirePermission, AuthenticatedRequest } from '../middleware/auth';
import { createSalesReturn, createPurchaseReturn, ReturnContext } from '../services/returns';
import { SaleError } from '../services/sales';

const router = Router();

const ctx = (req: AuthenticatedRequest): ReturnContext => ({ companyId: getTenantCompanyId(req), userId: req.user?.id ?? null });

function sendError(res: any, error: any, fallback: string) {
  if (error instanceof SaleError || (error?.status && error.status < 500)) {
    return res.status(error.status || 400).json({ error: error.message });
  }
  console.error(`[returns] ${fallback}:`, error);
  return res.status(500).json({ error: fallback });
}

// POST /api/returns — quick customer return of one item without a bill
// (Returns & Damages screen). GOOD goes back to stock, DAMAGED to quarantine,
// and the refund is paid in cash.
router.post('/', async (req: AuthenticatedRequest, res) => {
  try {
    const { productId, quantity, condition, refundAmount, customerId } = req.body;
    const qty = Number(quantity);
    const refund = Math.max(0, Number(refundAmount) || 0);
    if (!productId || !isFinite(qty) || qty <= 0) {
      return res.status(400).json({ error: 'Valid product and quantity are required.' });
    }
    const result = await createSalesReturn(ctx(req), {
      customerId: customerId || null,
      items: [{ productId, qty, price: qty > 0 ? refund / qty : 0, isDamaged: condition === 'DAMAGED' }],
      cashReturned: refund,
      remarks: 'Quick return (Returns & Damages)',
    });
    res.status(201).json(result);
  } catch (error: any) {
    sendError(res, error, 'Failed to process return');
  }
});

// POST /api/returns/sales — return against a sale invoice (or without one)
router.post('/sales', requirePermission('allow-bill-editing'), async (req: AuthenticatedRequest, res) => {
  try {
    res.status(201).json(await createSalesReturn(ctx(req), req.body));
  } catch (error: any) {
    sendError(res, error, 'Failed to process sales return');
  }
});

// POST /api/returns/purchases — return goods to a vendor
router.post('/purchases', requirePermission('allow-bill-editing'), async (req: AuthenticatedRequest, res) => {
  try {
    res.status(201).json(await createPurchaseReturn(ctx(req), req.body));
  } catch (error: any) {
    sendError(res, error, 'Failed to process purchase return');
  }
});

export default router;
