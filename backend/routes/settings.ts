import { Router } from 'express';
import prisma from '../db';
import { getTenantCompanyId, requireAdmin, AuthenticatedRequest } from '../middleware/auth';

const router = Router();

export const RECEIPT_PAGE_SIZES = ['58mm', '80mm', 'A5', 'A4', 'Letter'] as const;

// Resolve (or lazily create) the StoreSettings row for the caller's company.
// Each tenant has its own settings row so one store can never read or overwrite
// another store's name, logo or negative-stock policy.
async function getOrCreateSettings(companyId: number | null) {
  let settings = await prisma.storeSettings.findFirst({
    where: companyId ? { companyId } : { companyId: null }
  });
  if (!settings) {
    settings = await prisma.storeSettings.create({
      data: companyId ? { companyId } : {}
    });
  }
  return settings;
}

/**
 * Picks the settings fields present in `body`, validated. Returns an error
 * message for bad values. `adminOnly` fields are only accepted from admins.
 */
function pickSettings(body: any, isAdmin: boolean): { data?: Record<string, unknown>; error?: string } {
  const data: Record<string, unknown> = {};
  const has = (k: string) => body && Object.prototype.hasOwnProperty.call(body, k) && body[k] !== undefined;

  // Any store user (e.g. a cashier at the till) may switch Auto Print on/off.
  if (has('autoPrint')) data.autoPrint = Boolean(body.autoPrint);

  const adminFields = ['storeName', 'storeAddress', 'receiptFooter', 'primaryColor', 'logoUrl', 'allowNegativeStock', 'receiptPageSize'];
  const sentAdminField = adminFields.some(has);
  if (sentAdminField && !isAdmin) return { error: 'Only a store admin can change these settings.' };

  if (has('storeName')) {
    const v = String(body.storeName || '').trim();
    if (!v) return { error: 'Store name cannot be empty.' };
    data.storeName = v;
  }
  if (has('storeAddress')) data.storeAddress = String(body.storeAddress || '').trim();
  if (has('receiptFooter')) data.receiptFooter = body.receiptFooter === null ? null : String(body.receiptFooter);
  if (has('primaryColor')) {
    const v = String(body.primaryColor || '').trim();
    if (!/^#[0-9a-fA-F]{3,8}$/.test(v)) return { error: 'Brand colour must be a hex value like #0ea5e9.' };
    data.primaryColor = v;
  }
  if (has('logoUrl')) data.logoUrl = body.logoUrl ? String(body.logoUrl).trim() : null;
  if (has('allowNegativeStock')) data.allowNegativeStock = Boolean(body.allowNegativeStock);
  if (has('receiptPageSize')) {
    if (!RECEIPT_PAGE_SIZES.includes(body.receiptPageSize)) {
      return { error: `Page size must be one of: ${RECEIPT_PAGE_SIZES.join(', ')}.` };
    }
    data.receiptPageSize = body.receiptPageSize;
  }
  return { data };
}

const isAdminUser = (req: AuthenticatedRequest) =>
  req.user?.role === 'SUPER_ADMIN' || req.user?.role === 'ADMIN' || req.user?.isAdmin === true;

// GET settings (any authenticated user of the store — used for receipts/branding)
router.get('/', async (req, res) => {
  try {
    const companyId = getTenantCompanyId(req);
    const settings = await getOrCreateSettings(companyId);
    res.json(settings);
  } catch (error: any) {
    res.status(500).json({ error: 'Failed to fetch settings' });
  }
});

async function saveSettings(req: AuthenticatedRequest, res: any) {
  try {
    const { data, error } = pickSettings(req.body, isAdminUser(req));
    if (error) return res.status(error.startsWith('Only') ? 403 : 400).json({ error });
    const companyId = getTenantCompanyId(req);
    const settings = await getOrCreateSettings(companyId);
    const updated = await prisma.storeSettings.update({ where: { id: settings.id }, data: data! });
    res.json(updated);
  } catch (error: any) {
    console.error('[settings] update failed:', error);
    res.status(500).json({ error: 'Failed to update settings' });
  }
}

// PUT: the full Settings page save (store admins only, own store only)
router.put('/', requireAdmin, (req, res) => saveSettings(req as AuthenticatedRequest, res));

// PATCH: partial save, e.g. the Auto Print switch on the Sale/Purchase screens.
router.patch('/', (req, res) => saveSettings(req as AuthenticatedRequest, res));

export default router;
