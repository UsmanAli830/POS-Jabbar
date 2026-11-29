import { Router } from 'express';
import prisma from '../db';
import { getTenantFilter, getTenantCompanyId } from '../middleware/auth';

const router = Router();

// GET next available vendor code / ID
router.get('/next-code', async (req, res) => {
  try {
    const tenantFilter = getTenantFilter(req);
    const vendors = await prisma.sellerRec.findMany({
      where: tenantFilter,
      select: { id: true }
    });

    const existingCodes = vendors
      .map(v => Number(v.id))
      .filter(v => !isNaN(v) && v > 0);

    let nextCode = 1;
    while (existingCodes.includes(nextCode)) {
      nextCode++;
    }
    res.json({ nextCode: String(nextCode) });
  } catch (error: any) {
    res.status(500).json({ error: 'Failed to fetch next vendor code' });
  }
});

// GET all vendors (SellerRec)
router.get('/', async (req, res) => {
  try {
    const tenantFilter = getTenantFilter(req);
    const vendors = await prisma.sellerRec.findMany({
      where: tenantFilter,
      include: {
        locations: true,
        finHead: {
          include: {
            cashFlowDtls: true
          }
        }
      },
      orderBy: { id: 'desc' }
    });

    const vendorsWithBalance = vendors.map((vendor: any) => {
      let liveBalance = vendor.openingBalance || 0;
      if (vendor.finHead && vendor.finHead.cashFlowDtls) {
        const cr = vendor.finHead.cashFlowDtls.filter((d: any) => d.transactionType === 'CR').reduce((sum: number, d: any) => sum + d.amount, 0);
        const dr = vendor.finHead.cashFlowDtls.filter((d: any) => d.transactionType === 'DR').reduce((sum: number, d: any) => sum + d.amount, 0);
        liveBalance = liveBalance + cr - dr; // Liability account: +CR, -DR
      }
      return { ...vendor, liveBalance };
    });

    res.json(vendorsWithBalance);
  } catch (error: any) {
    res.status(500).json({ error: 'Failed to fetch vendors' });
  }
});

/** Reads a vendor form body (accepts `name` / `vendorName` / `initialBalance` too). */
function readVendorBody(body: any) {
  const str = (v: any) => (v === undefined || v === null || String(v).trim() === '' ? null : String(v).trim());
  const ob = body.openingBalance ?? body.initialBalance;
  return {
    companyName: String(body.companyName ?? body.vendorName ?? body.name ?? '').trim(),
    contactPerson: str(body.contactPerson),
    sellerCNIC: str(body.sellerCNIC),
    phone: str(body.phone),
    email: str(body.email),
    address: str(body.address),
    isActive: body.isActive !== undefined ? Boolean(body.isActive) : true,
    openingBalance: ob === undefined || ob === null || ob === '' ? 0 : Number(ob),
  };
}

function validateVendor(data: ReturnType<typeof readVendorBody>): string | null {
  if (!data.companyName) return 'Vendor name is required.';
  if (!isFinite(data.openingBalance)) return 'Opening balance must be a number.';
  return null;
}

/** Vendor balance (what we owe) = opening + credits - debits on the vendor account. */
async function vendorLiveBalance(vendorId: number): Promise<number> {
  const v = await prisma.sellerRec.findUnique({
    where: { id: vendorId },
    include: { finHead: { include: { cashFlowDtls: true } } }
  });
  if (!v) return 0;
  let bal = v.openingBalance || 0;
  for (const d of v.finHead?.cashFlowDtls || []) bal += d.transactionType === 'CR' ? d.amount : -d.amount;
  return bal;
}

/** The vendor, if it belongs to the caller's store. */
async function ownVendor(req: any, id: number) {
  return prisma.sellerRec.findFirst({ where: { id, ...getTenantFilter(req) } });
}

// POST create a vendor
router.post('/', async (req, res) => {
  try {
    const data = readVendorBody(req.body);
    const invalid = validateVendor(data);
    if (invalid) return res.status(400).json({ error: invalid });

    const vendor = await prisma.sellerRec.create({
      data: { ...data, companyId: getTenantCompanyId(req) ?? null }
    });
    res.status(201).json({ ...vendor, liveBalance: vendor.openingBalance });
  } catch (error: any) {
    console.error('[vendors] create failed:', error);
    res.status(500).json({ error: 'Failed to create vendor' });
  }
});

// PUT update a vendor
router.put('/:id', async (req, res) => {
  try {
    const id = Number(req.params.id);
    // Tenant guard: a store can only edit its own vendors.
    if (!(await ownVendor(req, id))) {
      return res.status(404).json({ error: 'Vendor not found or unauthorized' });
    }
    const data = readVendorBody(req.body);
    const invalid = validateVendor(data);
    if (invalid) return res.status(400).json({ error: invalid });

    const vendor = await prisma.sellerRec.update({ where: { id }, data });
    res.json({ ...vendor, liveBalance: await vendorLiveBalance(id) });
  } catch (error: any) {
    console.error('[vendors] update failed:', error);
    res.status(500).json({ error: 'Failed to update vendor' });
  }
});

// DELETE bulk delete vendors. A vendor with purchases, returns or payments is
// DEACTIVATED instead, so purchase history and the amount owed are kept.
router.delete('/bulk', async (req, res) => {
  try {
    const { ids } = req.body;
    if (!ids || !Array.isArray(ids)) {
      return res.status(400).json({ error: 'Invalid vendor IDs provided.' });
    }

    const vendors = await prisma.sellerRec.findMany({
      where: { id: { in: ids.map((id: any) => Number(id)) }, ...getTenantFilter(req) },
      include: {
        _count: { select: { purMains: true, settlementMains: true, PurRtnMain: true } },
        finHead: { include: { _count: { select: { cashFlowDtls: true } } } }
      }
    });

    let deletedCount = 0;
    let deactivatedCount = 0;
    for (const v of vendors) {
      const historyCount = v._count.purMains + v._count.settlementMains + v._count.PurRtnMain
        + (v.finHead?._count.cashFlowDtls || 0);
      if (historyCount > 0) {
        await prisma.sellerRec.update({ where: { id: v.id }, data: { isActive: false } });
        deactivatedCount++;
      } else {
        await prisma.$transaction([
          prisma.vendorLocation.deleteMany({ where: { sellerRecId: v.id } }),
          prisma.finHead.deleteMany({ where: { sellerRecId: v.id } }),
          prisma.sellerRec.delete({ where: { id: v.id } }),
        ]);
        deletedCount++;
      }
    }

    const parts = [`${deletedCount} deleted`];
    if (deactivatedCount) parts.push(`${deactivatedCount} deactivated (they have purchases or payments, so their history is kept)`);
    res.json({ message: `Done: ${parts.join(', ')}.`, deletedCount, deactivatedCount });
  } catch (error: any) {
    console.error('[vendors] bulk delete failed:', error);
    res.status(500).json({ error: 'Failed to perform bulk delete' });
  }
});

// GET vendor balance
router.get('/:id/balance', async (req, res) => {
  try {
    const vendor = await prisma.sellerRec.findFirst({
      where: { id: Number(req.params.id), ...getTenantFilter(req) },
      include: {
        finHead: {
          include: { cashFlowDtls: true }
        }
      }
    });

    if (!vendor) return res.status(404).json({ error: 'Vendor not found' });

    let balance = vendor.openingBalance || 0;
    if (vendor.finHead && vendor.finHead.cashFlowDtls) {
      const cr = vendor.finHead.cashFlowDtls.filter((d: any) => d.transactionType === 'CR').reduce((sum: number, d: any) => sum + d.amount, 0);
      const dr = vendor.finHead.cashFlowDtls.filter((d: any) => d.transactionType === 'DR').reduce((sum: number, d: any) => sum + d.amount, 0);
      balance = balance + cr - dr; 
    }

    res.json({ balance });
  } catch (error: any) {
    res.status(500).json({ error: 'Internal server error' });
  }
});

// GET vendor locations
router.get('/:id/locations', async (req, res) => {
  try {
    if (!(await ownVendor(req, Number(req.params.id)))) return res.status(404).json({ error: 'Vendor not found' });
    const locations = await prisma.vendorLocation.findMany({
      where: { sellerRecId: Number(req.params.id) }
    });
    res.json(locations);
  } catch (error: any) {
    res.status(500).json({ error: 'Internal server error' });
  }
});

// POST new vendor location
router.post('/:id/locations', async (req, res) => {
  try {
    const { locationName } = req.body;
    if (!(await ownVendor(req, Number(req.params.id)))) return res.status(404).json({ error: 'Vendor not found' });
    if (!locationName || !String(locationName).trim()) return res.status(400).json({ error: 'Location name is required.' });
    const location = await prisma.vendorLocation.create({
      data: {
        sellerRecId: Number(req.params.id),
        locationName
      }
    });
    res.status(201).json(location);
  } catch (error: any) {
    res.status(500).json({ error: 'Internal server error' });
  }
});

// DELETE vendor location
router.delete('/:id/locations/:locId', async (req, res) => {
  try {
    if (!(await ownVendor(req, Number(req.params.id)))) return res.status(404).json({ error: 'Vendor not found' });
    const loc = await prisma.vendorLocation.findFirst({ where: { id: Number(req.params.locId), sellerRecId: Number(req.params.id) } });
    if (!loc) return res.status(404).json({ error: 'Location not found' });
    try {
      await prisma.vendorLocation.delete({ where: { id: loc.id } });
    } catch (e: any) {
      if (e?.code === 'P2003') return res.status(400).json({ error: 'This location is used on saved purchases and cannot be deleted.' });
      throw e;
    }
    res.json({ success: true });
  } catch (error: any) {
    res.status(500).json({ error: 'Internal server error' });
  }
});

export default router;
