import { Router } from 'express';
import prisma from '../db';
import { getTenantFilter, getTenantCompanyId, requirePermission } from '../middleware/auth';

const router = Router();

// GET next available customer code / ID
router.get('/next-code', async (req, res) => {
  try {
    const tenantFilter = getTenantFilter(req);
    const customers = await prisma.customerRec.findMany({
      where: tenantFilter,
      select: { id: true }
    });

    const existingCodes = customers
      .map(c => Number(c.id))
      .filter(c => !isNaN(c) && c > 0);

    let nextCode = 1;
    while (existingCodes.includes(nextCode)) {
      nextCode++;
    }
    res.json({ nextCode: String(nextCode) });
  } catch (error: any) {
    res.status(500).json({ error: 'Failed to fetch next customer code' });
  }
});

// GET all customer records
router.get('/', async (req, res) => {
  try {
    const tenantFilter = getTenantFilter(req);
    const customers = await prisma.customerRec.findMany({
      where: tenantFilter,
      include: {
        zone: true,
        areaRecord: true,
        route: true,
        loadType: true,
        vanRec: true,
        locations: true,
        finHead: {
          include: {
            cashFlowDtls: true
          }
        }
      },
      orderBy: { id: 'desc' }
    });

    const customersWithBalance = customers.map((c: any) => {
      let liveBalance = c.openingBalance || 0;
      if (c.finHead && c.finHead.cashFlowDtls) {
        const cr = c.finHead.cashFlowDtls.filter((d: any) => d.transactionType === 'CR').reduce((sum: number, d: any) => sum + d.amount, 0);
        const dr = c.finHead.cashFlowDtls.filter((d: any) => d.transactionType === 'DR').reduce((sum: number, d: any) => sum + d.amount, 0);
        liveBalance = liveBalance + dr - cr; // Asset account: +DR, -CR
      }
      return { ...c, name: c.custName, liveBalance, CurrentBalance: liveBalance };
    });

    res.json(customersWithBalance);
  } catch (error: any) {
    res.status(500).json({ error: 'Failed to fetch customers' });
  }
});

// GET customer balance by ID
router.get('/:id/balance', async (req, res) => {
  try {
    const { id } = req.params;
    const customer = await prisma.customerRec.findFirst({
      where: { id: Number(id), ...getTenantFilter(req) },
      include: {
        finHead: {
          include: {
            cashFlowDtls: true
          }
        }
      }
    });

    if (!customer) {
      return res.status(404).json({ error: 'Customer not found' });
    }

    let liveBalance = customer.openingBalance || 0;
    if (customer.finHead && customer.finHead.cashFlowDtls) {
      const cr = customer.finHead.cashFlowDtls.filter((d: any) => d.transactionType === 'CR').reduce((sum: number, d: any) => sum + d.amount, 0);
      const dr = customer.finHead.cashFlowDtls.filter((d: any) => d.transactionType === 'DR').reduce((sum: number, d: any) => sum + d.amount, 0);
      liveBalance = liveBalance + dr - cr;
    }

    res.json({ balance: liveBalance });
  } catch (error: any) {
    res.status(500).json({ error: 'Failed to fetch balance' });
  }
});

/** Reads a customer form body. Accepts the older field names some screens send
 *  (`name`, `initialBalance`) so every "add customer" box saves correctly. */
function readCustomerBody(body: any) {
  const num = (v: any) => (v === undefined || v === null || v === '' ? 0 : Number(v));
  const optId = (v: any) => (v ? Number(v) : null);
  const str = (v: any) => (v === undefined || v === null || String(v).trim() === '' ? null : String(v).trim());
  return {
    custName: String(body.custName ?? body.name ?? '').trim(),
    businessName: str(body.businessName),
    custCNIC: str(body.custCNIC),
    creditLimit: num(body.creditLimit),
    openingBalance: num(body.openingBalance ?? body.initialBalance),
    phone: str(body.phone),
    email: str(body.email),
    address: str(body.address),
    isActive: body.isActive !== undefined ? Boolean(body.isActive) : true,
    zoneId: optId(body.zoneId),
    areaRecordId: optId(body.areaRecordId),
    routeId: optId(body.routeId),
    loadTypeId: optId(body.loadTypeId),
    vanRecId: optId(body.vanRecId),
  };
}

function validateCustomer(data: ReturnType<typeof readCustomerBody>): string | null {
  if (!data.custName) return 'Customer name is required.';
  if (!isFinite(data.creditLimit)) return 'Credit limit must be a number.';
  if (!isFinite(data.openingBalance)) return 'Opening balance must be a number.';
  if (data.creditLimit < 0) return 'Credit limit cannot be negative.';
  return null;
}

/** Live balance = opening balance + all debits - all credits on the customer's account. */
async function customerLiveBalance(customerId: number): Promise<number> {
  const c = await prisma.customerRec.findUnique({
    where: { id: customerId },
    include: { finHead: { include: { cashFlowDtls: true } } }
  });
  if (!c) return 0;
  let bal = c.openingBalance || 0;
  for (const d of c.finHead?.cashFlowDtls || []) bal += d.transactionType === 'DR' ? d.amount : -d.amount;
  return bal;
}

const CUSTOMER_INCLUDE = { zone: true, areaRecord: true, route: true, loadType: true, vanRec: true } as const;

// POST create a customer record
router.post('/', async (req, res) => {
  try {
    const data = readCustomerBody(req.body);
    const invalid = validateCustomer(data);
    if (invalid) return res.status(400).json({ error: invalid });

    const customer = await prisma.customerRec.create({
      data: { ...data, companyId: getTenantCompanyId(req) ?? null },
      include: CUSTOMER_INCLUDE
    });

    res.status(201).json({
      ...customer,
      name: customer.custName,
      liveBalance: customer.openingBalance,
      CurrentBalance: customer.openingBalance
    });
  } catch (error: any) {
    console.error('[customers] create failed:', error);
    if (error?.code === 'P2003') return res.status(400).json({ error: 'One of the selected options (zone, area, route...) no longer exists. Please re-select it.' });
    res.status(500).json({ error: 'Failed to create customer' });
  }
});

// PUT update a customer record
router.put('/:id', requirePermission('customer:edit'), async (req, res) => {
  try {
    const id = Number(req.params.id);
    // Tenant guard: a store can only edit its own customers.
    const existingCustomer = await prisma.customerRec.findFirst({ where: { id, ...getTenantFilter(req) } });
    if (!existingCustomer) {
      return res.status(404).json({ error: 'Customer not found or unauthorized' });
    }

    const data = readCustomerBody(req.body);
    const invalid = validateCustomer(data);
    if (invalid) return res.status(400).json({ error: invalid });

    const customer = await prisma.customerRec.update({ where: { id }, data, include: CUSTOMER_INCLUDE });
    const liveBalance = await customerLiveBalance(id);

    res.json({ ...customer, name: customer.custName, liveBalance, CurrentBalance: liveBalance });
  } catch (error: any) {
    console.error('[customers] update failed:', error);
    if (error?.code === 'P2003') return res.status(400).json({ error: 'One of the selected options (zone, area, route...) no longer exists. Please re-select it.' });
    res.status(500).json({ error: 'Failed to update customer' });
  }
});

// DELETE bulk delete customers.
// A customer with any history (sales, estimates, payments, returns) is
// DEACTIVATED instead of deleted: deleting would silently detach their
// invoices and wipe their account balance from the books.
router.delete('/bulk', async (req, res) => {
  try {
    const { ids } = req.body;
    if (!ids || !Array.isArray(ids)) {
      return res.status(400).json({ error: 'Invalid customer IDs provided.' });
    }

    const customers = await prisma.customerRec.findMany({
      where: { id: { in: ids.map((id: any) => Number(id)) }, ...getTenantFilter(req) },
      include: {
        _count: { select: { saleMains: true, spotSaleMains: true, manualSaleRtnMains: true, settlementMains: true, estimates: true, recoveries: true, manualCredits: true } },
        finHead: { include: { _count: { select: { cashFlowDtls: true } } } }
      }
    });

    let deletedCount = 0;
    let deactivatedCount = 0;
    for (const c of customers) {
      const historyCount = Object.values(c._count).reduce((a: number, b: any) => a + Number(b || 0), 0)
        + (c.finHead?._count.cashFlowDtls || 0);
      if (historyCount > 0) {
        await prisma.customerRec.update({ where: { id: c.id }, data: { isActive: false } });
        deactivatedCount++;
      } else {
        await prisma.$transaction([
          prisma.customerLocation.deleteMany({ where: { customerRecId: c.id } }),
          prisma.finHead.deleteMany({ where: { customerRecId: c.id } }),
          prisma.customerRec.delete({ where: { id: c.id } }),
        ]);
        deletedCount++;
      }
    }

    const parts = [`${deletedCount} deleted`];
    if (deactivatedCount) parts.push(`${deactivatedCount} deactivated (they have sales or payments, so their history is kept)`);
    res.json({ message: `Done: ${parts.join(', ')}.`, deletedCount, deactivatedCount });
  } catch (error: any) {
    console.error('[customers] bulk delete failed:', error);
    res.status(500).json({ error: 'Failed to perform bulk delete' });
  }
});

/** The customer, if it belongs to the caller's store. */
async function ownCustomer(req: any, id: number) {
  return prisma.customerRec.findFirst({ where: { id, ...getTenantFilter(req) } });
}

// GET customer locations
router.get('/:id/locations', async (req, res) => {
  try {
    if (!(await ownCustomer(req, Number(req.params.id)))) return res.status(404).json({ error: 'Customer not found' });
    const locations = await prisma.customerLocation.findMany({
      where: { customerRecId: Number(req.params.id) },
      orderBy: { id: 'asc' }
    });
    res.json(locations);
  } catch (error: any) {
    res.status(500).json({ error: 'Internal server error' });
  }
});

// POST new customer location
router.post('/:id/locations', async (req, res) => {
  try {
    const { locationName, address, contactPerson, phone } = req.body;
    if (!(await ownCustomer(req, Number(req.params.id)))) return res.status(404).json({ error: 'Customer not found' });
    if (!locationName || !String(locationName).trim()) return res.status(400).json({ error: 'Location name is required.' });
    const location = await prisma.customerLocation.create({
      data: {
        customerRecId: Number(req.params.id),
        locationName,
        address,
        contactPerson,
        phone
      }
    });
    res.status(201).json(location);
  } catch (error: any) {
    res.status(500).json({ error: 'Internal server error' });
  }
});

// PUT update customer location
router.put('/:id/locations/:locId', async (req, res) => {
  try {
    const { locationName, address, contactPerson, phone } = req.body;
    if (!(await ownCustomer(req, Number(req.params.id)))) return res.status(404).json({ error: 'Customer not found' });
    if (!locationName || !String(locationName).trim()) return res.status(400).json({ error: 'Location name is required.' });
    const existingLoc = await prisma.customerLocation.findFirst({ where: { id: Number(req.params.locId), customerRecId: Number(req.params.id) } });
    if (!existingLoc) return res.status(404).json({ error: 'Location not found' });
    const location = await prisma.customerLocation.update({
      where: { id: Number(req.params.locId) },
      data: {
        locationName,
        address,
        contactPerson,
        phone
      }
    });
    res.json(location);
  } catch (error: any) {
    res.status(500).json({ error: 'Internal server error' });
  }
});

// DELETE customer location
router.delete('/:id/locations/:locId', async (req, res) => {
  try {
    if (!(await ownCustomer(req, Number(req.params.id)))) return res.status(404).json({ error: 'Customer not found' });
    const loc = await prisma.customerLocation.findFirst({ where: { id: Number(req.params.locId), customerRecId: Number(req.params.id) } });
    if (!loc) return res.status(404).json({ error: 'Location not found' });
    try {
      await prisma.customerLocation.delete({ where: { id: loc.id } });
    } catch (e: any) {
      if (e?.code === 'P2003') return res.status(400).json({ error: 'This location is used on saved sales and cannot be deleted.' });
      throw e;
    }
    res.json({ success: true });
  } catch (error: any) {
    res.status(500).json({ error: 'Internal server error' });
  }
});

export default router;
