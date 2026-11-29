import { Router } from 'express';
import prisma from '../db';
import { AuthenticatedRequest, getTenantCompanyId, getTenantFilter } from '../middleware/auth';
import { round2 } from '../utils/money';

// Estimates / Quotations.
// An estimate is a priced quote only: nothing here touches stock, inventory
// transactions, ledgers, customer balances or the sales invoice sequence.
// Converting to a sale happens through the normal POST /api/sales checkout;
// the POS then calls /:id/mark-converted to link the two.
const router = Router();

const STATUSES = new Set(['OPEN', 'CONVERTED', 'CANCELLED']);

type ParsedItem = {
  productRecId: number;
  productCode: string | null;
  productName: string;
  unitType: string;
  qty: number;
  rate: number;
  discPercent: number;
  cashDiscount: number;
  discountOrder: string | null;
  grossAmount: number;
  netAmount: number;
};

function parseItems(items: any): { error?: string; parsed?: ParsedItem[] } {
  if (!Array.isArray(items) || items.length === 0) {
    return { error: 'Estimate must contain at least one item.' };
  }
  const parsed: ParsedItem[] = [];
  for (const it of items) {
    const productRecId = Number(it.productRecId ?? it.productId ?? it.id);
    const qty = Number(it.qty ?? it.quantity);
    const rate = Number(it.rate ?? it.unitPrice ?? it.price ?? 0);
    if (!Number.isInteger(productRecId) || productRecId <= 0) {
      return { error: 'Each item must reference a valid product.' };
    }
    if (!isFinite(qty) || qty <= 0) {
      return { error: 'Each item must have a quantity greater than zero.' };
    }
    if (!isFinite(rate) || rate < 0) {
      return { error: 'Item rate cannot be negative.' };
    }
    const discPercent = Math.min(100, Math.max(0, Number(it.discPercent ?? it.discountPercent ?? 0) || 0));
    const cashDiscount = Math.max(0, Number(it.cashDiscount ?? 0) || 0);
    const grossAmount = round2(qty * rate);
    // Recompute the line net server-side, honouring the discount order the
    // POS uses, so a tampered payload cannot print an inconsistent quote.
    // (Mirrors addProductToCart in POSRegister.tsx: with no explicit order,
    // only one discount applies — percent if set, otherwise cash.)
    let net = grossAmount;
    if (it.discountOrder === 'CASH_FIRST') {
      const sub = Math.max(0, grossAmount - cashDiscount);
      net = sub - sub * (discPercent / 100);
    } else if (it.discountOrder === 'PERCENT_FIRST') {
      const sub = Math.max(0, grossAmount - grossAmount * (discPercent / 100));
      net = sub - cashDiscount;
    } else if (discPercent > 0) {
      net = grossAmount - grossAmount * (discPercent / 100);
    } else if (cashDiscount > 0) {
      net = grossAmount - cashDiscount;
    }
    parsed.push({
      productRecId,
      productCode: it.productCode ? String(it.productCode) : null,
      productName: String(it.productName || it.name || `Product #${productRecId}`),
      unitType: it.unitType === 'CARTON' ? 'CARTON' : 'PIECE',
      qty,
      rate,
      discPercent,
      cashDiscount,
      discountOrder: it.discountOrder === 'CASH_FIRST' || it.discountOrder === 'PERCENT_FIRST' ? it.discountOrder : null,
      grossAmount,
      netAmount: round2(Math.max(0, net)),
    });
  }
  return { parsed };
}

function computeTotals(parsed: ParsedItem[], body: any) {
  const grossAmount = round2(parsed.reduce((s, i) => s + i.grossAmount, 0));
  const itemsNet = parsed.reduce((s, i) => s + i.netAmount, 0);
  // Bill-level discount is whatever the POS applied on top of line nets.
  const billDiscount = Math.max(0, Number(body.billDiscount ?? 0) || 0);
  const deliveryCharges = Math.max(0, Number(body.deliveryCharges ?? 0) || 0);
  const labourCharges = Math.max(0, Number(body.labourCharges ?? 0) || 0);
  const miscCharges = Math.max(0, Number(body.miscCharges ?? 0) || 0);
  const netItems = Math.max(0, itemsNet - billDiscount);
  const totalAmount = round2(netItems + deliveryCharges + labourCharges + miscCharges);
  const discountAmount = round2(Math.max(0, grossAmount - netItems));
  return {
    grossAmount,
    discountAmount,
    deliveryCharges: round2(deliveryCharges),
    labourCharges: round2(labourCharges),
    miscCharges: round2(miscCharges),
    totalAmount,
  };
}

async function resolveCustomer(customerId: any, tenantCompanyId: number | null) {
  if (!customerId) return { customerRecId: null as number | null, customerName: null as string | null };
  const cust = await prisma.customerRec.findFirst({
    where: { id: Number(customerId), ...(tenantCompanyId ? { companyId: tenantCompanyId } : {}) },
    select: { id: true, custName: true },
  });
  if (!cust) return { customerRecId: null, customerName: null };
  return { customerRecId: cust.id, customerName: cust.custName };
}

function parseDate(v: any): Date | null {
  if (!v) return null;
  const d = new Date(v);
  return isNaN(d.getTime()) ? null : d;
}

const include = { details: true, customerRec: { select: { id: true, custName: true } } } as const;

async function findScoped(req: AuthenticatedRequest, id: number) {
  const tenantFilter = getTenantFilter(req);
  return prisma.estimate.findFirst({ where: { id, ...tenantFilter }, include });
}

// GET /api/estimates/next-number
router.get('/next-number', async (req: AuthenticatedRequest, res) => {
  try {
    const tenantCompanyId = getTenantCompanyId(req);
    const last = await prisma.estimate.findFirst({
      where: { companyId: tenantCompanyId ?? null },
      orderBy: { estimateNumber: 'desc' },
      select: { estimateNumber: true },
    });
    const next = (last?.estimateNumber || 0) + 1;
    res.json({ next, label: `EST-${next}` });
  } catch (e) {
    res.status(500).json({ error: 'Internal server error' });
  }
});

// GET /api/estimates?status=OPEN&q=ali
router.get('/', async (req: AuthenticatedRequest, res) => {
  try {
    const tenantFilter = getTenantFilter(req);
    const status = String(req.query.status || '').toUpperCase();
    const q = String(req.query.q || '').trim();
    const where: any = { ...tenantFilter };
    if (STATUSES.has(status)) where.status = status;
    if (q) {
      const num = Number(q.replace(/^EST-/i, ''));
      where.OR = [
        { customerName: { contains: q } },
        { remarks: { contains: q } },
        ...(Number.isInteger(num) && num > 0 ? [{ estimateNumber: num }] : []),
      ];
    }
    const list = await prisma.estimate.findMany({
      where,
      include: { _count: { select: { details: true } } },
      orderBy: { id: 'desc' },
      take: 200,
    });
    res.json(list);
  } catch (e) {
    res.status(500).json({ error: 'Internal server error' });
  }
});

// GET /api/estimates/:id
router.get('/:id', async (req: AuthenticatedRequest, res) => {
  try {
    const est = await findScoped(req, Number(req.params.id));
    if (!est) return res.status(404).json({ error: 'Estimate not found.' });
    res.json(est);
  } catch (e) {
    res.status(500).json({ error: 'Internal server error' });
  }
});

// POST /api/estimates
router.post('/', async (req: AuthenticatedRequest, res) => {
  try {
    const { error, parsed } = parseItems(req.body.items);
    if (error || !parsed) return res.status(400).json({ error });

    const tenantCompanyId = getTenantCompanyId(req);
    const totals = computeTotals(parsed, req.body);
    const customer = await resolveCustomer(req.body.customerId, tenantCompanyId);

    // Number is max()+1 under a unique constraint; retry on a concurrent clash.
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        const last = await prisma.estimate.findFirst({
          where: { companyId: tenantCompanyId ?? null },
          orderBy: { estimateNumber: 'desc' },
          select: { estimateNumber: true },
        });
        const created = await prisma.estimate.create({
          data: {
            estimateNumber: (last?.estimateNumber || 0) + 1,
            date: parseDate(req.body.date) || new Date(),
            validUntil: parseDate(req.body.validUntil),
            ...customer,
            preparedById: req.user?.id ?? null,
            preparedByName: req.user?.name || req.user?.username || null,
            ...totals,
            remarks: req.body.remarks ? String(req.body.remarks) : null,
            companyId: tenantCompanyId ?? null,
            details: { create: parsed },
          },
          include,
        });
        return res.status(201).json(created);
      } catch (e: any) {
        if (e?.code === 'P2002' && attempt < 4) continue;
        throw e;
      }
    }
  } catch (e) {
    console.error('[estimates] create failed', e);
    res.status(500).json({ error: 'Failed to save estimate.' });
  }
});

// PUT /api/estimates/:id  — replace items/totals of an OPEN estimate
router.put('/:id', async (req: AuthenticatedRequest, res) => {
  try {
    const id = Number(req.params.id);
    const existing = await findScoped(req, id);
    if (!existing) return res.status(404).json({ error: 'Estimate not found.' });
    if (existing.status !== 'OPEN') {
      return res.status(409).json({ error: `Estimate is ${existing.status.toLowerCase()} and can no longer be edited.` });
    }

    const { error, parsed } = parseItems(req.body.items);
    if (error || !parsed) return res.status(400).json({ error });

    const totals = computeTotals(parsed, req.body);
    const customer = await resolveCustomer(req.body.customerId, getTenantCompanyId(req));

    const updated = await prisma.$transaction(async (tx) => {
      await tx.estimateItem.deleteMany({ where: { estimateId: id } });
      return tx.estimate.update({
        where: { id },
        data: {
          date: parseDate(req.body.date) || existing.date,
          validUntil: parseDate(req.body.validUntil),
          ...customer,
          ...totals,
          remarks: req.body.remarks ? String(req.body.remarks) : null,
          details: { create: parsed },
        },
        include,
      });
    });
    res.json(updated);
  } catch (e) {
    console.error('[estimates] update failed', e);
    res.status(500).json({ error: 'Failed to update estimate.' });
  }
});

// POST /api/estimates/:id/mark-converted  { saleId }
router.post('/:id/mark-converted', async (req: AuthenticatedRequest, res) => {
  try {
    const id = Number(req.params.id);
    const existing = await findScoped(req, id);
    if (!existing) return res.status(404).json({ error: 'Estimate not found.' });
    if (existing.status !== 'OPEN') {
      return res.status(409).json({ error: `Estimate is already ${existing.status.toLowerCase()}.` });
    }
    const saleId = Number(req.body.saleId);
    const updated = await prisma.estimate.update({
      where: { id },
      data: {
        status: 'CONVERTED',
        convertedSaleId: Number.isInteger(saleId) && saleId > 0 ? saleId : null,
        convertedAt: new Date(),
      },
      include,
    });
    res.json(updated);
  } catch (e) {
    res.status(500).json({ error: 'Internal server error' });
  }
});

// POST /api/estimates/:id/cancel
router.post('/:id/cancel', async (req: AuthenticatedRequest, res) => {
  try {
    const id = Number(req.params.id);
    const existing = await findScoped(req, id);
    if (!existing) return res.status(404).json({ error: 'Estimate not found.' });
    if (existing.status !== 'OPEN') {
      return res.status(409).json({ error: `Estimate is already ${existing.status.toLowerCase()}.` });
    }
    const updated = await prisma.estimate.update({ where: { id }, data: { status: 'CANCELLED' }, include });
    res.json(updated);
  } catch (e) {
    res.status(500).json({ error: 'Internal server error' });
  }
});

export default router;
