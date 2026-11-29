import { Router } from 'express';
import prisma from '../db';
import { getTenantFilter, getTenantCompanyId, requirePermission, AuthenticatedRequest } from '../middleware/auth';
import { createPurchase, editPurchase, cancelPurchase, PurchaseContext } from '../services/purchases';
import { SaleError } from '../services/sales';

const router = Router();

function purCtx(req: AuthenticatedRequest): PurchaseContext {
  return { companyId: getTenantCompanyId(req), userId: req.user?.id ?? null, userName: req.user?.name || req.user?.username || null };
}

function sendError(res: any, error: any, fallback: string) {
  if (error instanceof SaleError || (error?.status && error.status < 500)) {
    return res.status(error.status || 400).json({ error: error.message });
  }
  console.error(`[purchases] ${fallback}:`, error);
  return res.status(500).json({ error: fallback });
}

/** "PO-12", "PUR-12" or "12" -> 12 */
const parseNumber = (raw: string) => {
  const digits = String(raw || '').replace(/\D/g, '');
  return digits ? parseInt(digits, 10) : NaN;
};

// POST a new vendor purchase: bill + stock in + vendor ledger, one transaction.
router.post('/', async (req, res) => {
  try {
    res.status(201).json(await createPurchase(purCtx(req as AuthenticatedRequest), req.body));
  } catch (error: any) {
    sendError(res, error, 'Failed to process purchase');
  }
});

// GET purchases (newest first)
router.get('/', async (req, res) => {
  try {
    const purchases = await prisma.purMain.findMany({
      where: getTenantFilter(req),
      include: {
        sellerRec: true,
        details: { include: { productRec: true } }
      },
      orderBy: { date: 'desc' },
      take: Math.min(5000, Math.max(1, Number((req.query as any).limit) || 500))
    });
    res.json(purchases.map(p => ({ ...p, displayNumber: `PO-${p.invoiceNumber || p.id}` })));
  } catch (error: any) {
    res.status(500).json({ error: 'Internal server error' });
  }
});

// GET one purchase by its PO number (PO-12) — the number shown on the bill.
router.get('/:id', async (req, res) => {
  try {
    const n = parseNumber(req.params.id);
    if (isNaN(n)) return res.status(404).json({ error: 'Purchase not found' });
    const store = getTenantFilter(req);
    const byNumber = await prisma.purMain.findFirst({ where: { ...store, invoiceNumber: n }, select: { id: true } });
    const byId = byNumber ? null : await prisma.purMain.findFirst({ where: { ...store, id: n, invoiceNumber: null }, select: { id: true } });
    const foundId = byNumber?.id ?? byId?.id;
    if (foundId === undefined) return res.status(404).json({ error: 'Purchase not found' });

    const purchase = await prisma.purMain.findUnique({
      where: { id: foundId },
      include: {
        sellerRec: true,
        vendorLocation: true,
        details: { include: { productRec: { include: { color: true } } } },
        historyLogs: { include: { modifiedBy: true }, orderBy: { modifiedAt: 'desc' } }
      }
    });
    if (!purchase) return res.status(404).json({ error: 'Purchase not found' });
    res.json({
      ...purchase,
      invoiceNumber: `PO-${purchase.invoiceNumber || purchase.id}`,
      rawInvoiceNumber: purchase.invoiceNumber || purchase.id
    });
  } catch (error: any) {
    res.status(500).json({ error: 'Internal server error' });
  }
});

// PUT edit a saved purchase. :id is the internal id (as returned by GET).
// The old bill's stock and ledger effects are fully reversed, then re-applied.
router.put('/:id', requirePermission('allow-bill-editing'), async (req: AuthenticatedRequest, res) => {
  try {
    const purId = parseNumber(String(req.params.id));
    if (isNaN(purId)) return res.status(400).json({ error: 'Invalid purchase invoice ID' });
    res.json(await editPurchase(purCtx(req), purId, req.body));
  } catch (error: any) {
    sendError(res, error, 'Failed to edit purchase invoice');
  }
});

// DELETE cancel a purchase: stock goes back out, ledger entries are removed,
// and a copy is kept in Cancelled Documents.
router.delete('/:id', requirePermission('allow-bill-editing'), async (req: AuthenticatedRequest, res) => {
  try {
    const purId = parseNumber(String(req.params.id));
    if (isNaN(purId)) return res.status(400).json({ error: 'Invalid purchase invoice ID' });
    res.json(await cancelPurchase(purCtx(req), purId, (req.body && req.body.reason) || (req.query as any).reason || null));
  } catch (error: any) {
    sendError(res, error, 'Failed to cancel purchase invoice');
  }
});

export default router;
