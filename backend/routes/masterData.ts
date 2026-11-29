import { Router } from 'express';
import prisma from '../db';
import { getTenantCompanyId } from '../middleware/auth';

const router = Router();

// Lists owned by one store. Renaming/deleting one requires it to belong to the
// caller's store (or be a shared row with no store).
const STORE_OWNED: Record<string, string> = {
  pCat: 'pCat', subCat: 'subCat', location: 'location', zone: 'zone',
  route: 'route', area: 'areaRecord', areaRecord: 'areaRecord',
};

async function ownedByCaller(req: any, type: string, id: number): Promise<boolean> {
  const model = STORE_OWNED[type];
  if (!model) return true;
  const tenantCompanyId = getTenantCompanyId(req);
  if (!tenantCompanyId) return true;
  const row = await (prisma as any)[model].findFirst({
    where: { id, OR: [{ companyId: tenantCompanyId }, { companyId: null }] },
  });
  return Boolean(row);
}

// POST /api/master-data-post - Create master data record
router.post('/', async (req, res) => {
  try {
    const { type, name } = req.body;
    const tenantCompanyId = getTenantCompanyId(req);

    if (!type || !name || !name.trim()) {
      return res.status(400).json({ error: 'Type and name are required' });
    }

    const trimmedName = name.trim();
    let createdRecord;

    switch (type) {
      case 'category':
        createdRecord = await prisma.category.create({ data: { name: trimmedName } });
        break;
      // 'company' is the legacy name the UI uses for a product BRAND. It must
      // never create a Company row: Company is the store/tenant table, and doing
      // so created a new store per brand and hid products saved under it.
      case 'brand':
      case 'company': {
        const existing = await prisma.brand.findFirst({ where: { name: trimmedName, companyId: tenantCompanyId ?? null } });
        createdRecord = existing || await prisma.brand.create({ data: { name: trimmedName, companyId: tenantCompanyId ?? null } });
        break;
      }
      case 'color': {
        // Product colour, one list per store. Re-adding an existing name reuses it.
        const existing = await prisma.color.findFirst({ where: { name: trimmedName, companyId: tenantCompanyId ?? null } });
        createdRecord = existing || await prisma.color.create({ data: { name: trimmedName, companyId: tenantCompanyId ?? null } });
        break;
      }
      case 'location':
        createdRecord = await prisma.location.create({ data: { name: trimmedName, companyId: tenantCompanyId || null } });
        break;
      case 'subCategory':
        createdRecord = await prisma.subCategory.create({ data: { name: trimmedName } });
        break;
      case 'mainGroup':
        createdRecord = await prisma.mainGroup.create({ data: { name: trimmedName } });
        break;
      case 'subGroup01':
        createdRecord = await prisma.subGroup01.create({ data: { name: trimmedName } });
        break;
      case 'subGroup02':
        createdRecord = await prisma.subGroup02.create({ data: { name: trimmedName } });
        break;
      case 'city':
        createdRecord = await prisma.cityRecord.create({ data: { name: trimmedName } });
        break;
      case 'customerType':
        createdRecord = await prisma.customerType.create({ data: { name: trimmedName } });
        break;
      case 'supplierType':
        createdRecord = await prisma.supplierType.create({ data: { name: trimmedName } });
        break;
      case 'pCat':
        createdRecord = await prisma.pCat.create({ data: { name: trimmedName, companyId: tenantCompanyId || null } });
        break;
      case 'subCat':
        createdRecord = await prisma.subCat.create({ data: { name: trimmedName, companyId: tenantCompanyId || null } });
        break;
      case 'pType':
        createdRecord = await prisma.pType.create({ data: { name: trimmedName } });
        break;
      case 'weightUnit':
        createdRecord = await prisma.weightUnit.create({ data: { name: trimmedName } });
        break;
      case 'zone':
        createdRecord = await prisma.zone.create({ data: { name: trimmedName, companyId: tenantCompanyId || null } });
        break;
      case 'area':
      case 'areaRecord':
        createdRecord = await prisma.areaRecord.create({ data: { name: trimmedName, companyId: tenantCompanyId || null } });
        break;
      case 'route':
        createdRecord = await prisma.route.create({ data: { name: trimmedName, companyId: tenantCompanyId || null } });
        break;
      case 'loadType':
        createdRecord = await prisma.loadType.create({ data: { name: trimmedName } });
        break;
      case 'vanRec':
        createdRecord = await prisma.vanRec.create({ data: { name: trimmedName } });
        break;
      default:
        return res.status(400).json({ error: 'Invalid master data type' });
    }

    res.status(201).json(createdRecord);
  } catch (error: any) {
    console.error('Create master data failed:', error);
    res.status(500).json({ error: 'Failed to create master data record' });
  }
});

// PUT /api/master-data-post/:type/:id - Update/Rename master data record
router.put('/:type/:id', async (req, res) => {
  try {
    const { type, id } = req.params;
    const { name } = req.body;
    const recordId = parseInt(id);

    if (isNaN(recordId)) {
      return res.status(400).json({ error: 'Invalid ID format' });
    }

    if (!name || !name.trim()) {
      return res.status(400).json({ error: 'Name is required' });
    }

    const trimmedName = name.trim();
    if (!(await ownedByCaller(req, type, recordId))) {
      return res.status(404).json({ error: 'Record not found.' });
    }
    let updatedRecord;

    switch (type) {
      case 'pCat':
        updatedRecord = await prisma.pCat.update({ where: { id: recordId }, data: { name: trimmedName } });
        break;
      case 'subCat':
        updatedRecord = await prisma.subCat.update({ where: { id: recordId }, data: { name: trimmedName } });
        break;
      case 'pType':
        updatedRecord = await prisma.pType.update({ where: { id: recordId }, data: { name: trimmedName } });
        break;
      case 'weightUnit':
        updatedRecord = await prisma.weightUnit.update({ where: { id: recordId }, data: { name: trimmedName } });
        break;
      case 'brand':
      case 'company': {
        // Brand rename, limited to the caller's own store's brands.
        const tenantCompanyId = getTenantCompanyId(req);
        const brand = await prisma.brand.findFirst({ where: { id: recordId, ...(tenantCompanyId ? { companyId: tenantCompanyId } : {}) } });
        if (!brand) return res.status(404).json({ error: 'Brand not found.' });
        updatedRecord = await prisma.brand.update({ where: { id: recordId }, data: { name: trimmedName } });
        break;
      }
      case 'color': {
        const tenantCompanyId = getTenantCompanyId(req);
        const color = await prisma.color.findFirst({ where: { id: recordId, ...(tenantCompanyId ? { companyId: tenantCompanyId } : {}) } });
        if (!color) return res.status(404).json({ error: 'Colour not found.' });
        const clash = await prisma.color.findFirst({ where: { name: trimmedName, companyId: color.companyId, NOT: { id: recordId } } });
        if (clash) return res.status(409).json({ error: `Colour "${trimmedName}" already exists.` });
        updatedRecord = await prisma.color.update({ where: { id: recordId }, data: { name: trimmedName } });
        break;
      }
      case 'location':
        updatedRecord = await prisma.location.update({ where: { id: recordId }, data: { name: trimmedName } });
        break;
      case 'category':
        updatedRecord = await prisma.category.update({ where: { id: recordId }, data: { name: trimmedName } });
        break;
      case 'zone':
        updatedRecord = await prisma.zone.update({ where: { id: recordId }, data: { name: trimmedName } });
        break;
      case 'route':
        updatedRecord = await prisma.route.update({ where: { id: recordId }, data: { name: trimmedName } });
        break;
      case 'vanRec':
        updatedRecord = await prisma.vanRec.update({ where: { id: recordId }, data: { name: trimmedName } });
        break;
      case 'area':
      case 'areaRecord':
        updatedRecord = await prisma.areaRecord.update({ where: { id: recordId }, data: { name: trimmedName } });
        break;
      case 'loadType':
        updatedRecord = await prisma.loadType.update({ where: { id: recordId }, data: { name: trimmedName } });
        break;
      default:
        return res.status(400).json({ error: 'Invalid master data type' });
    }

    res.json({ message: 'Record updated successfully', updatedRecord });
  } catch (error: any) {
    console.error('Update master data failed:', error);
    res.status(500).json({ error: 'Failed to update master data record' });
  }
});

// DELETE /api/master-data-post/:type/:id - Delete master data record (with safe reference detaching)
router.delete('/:type/:id', async (req, res) => {
  try {
    const { type, id } = req.params;
    const recordId = parseInt(id);

    if (isNaN(recordId)) {
      return res.status(400).json({ error: 'Invalid ID format' });
    }

    if (!(await ownedByCaller(req, type, recordId))) {
      return res.status(404).json({ error: 'Record not found.' });
    }

    let deletedRecord;
    switch (type) {
      case 'pCat':
        // Detach referencing products and subcategories
        await prisma.productRec.updateMany({ where: { pCatId: recordId }, data: { pCatId: null } });
        await prisma.subCat.updateMany({ where: { pCatId: recordId }, data: { pCatId: null } });
        deletedRecord = await prisma.pCat.delete({ where: { id: recordId } });
        break;
      case 'subCat':
        await prisma.productRec.updateMany({ where: { subCatId: recordId }, data: { subCatId: null } });
        deletedRecord = await prisma.subCat.delete({ where: { id: recordId } });
        break;
      case 'pType':
        // Detach referencing products
        await prisma.productRec.updateMany({ where: { pTypeId: recordId }, data: { pTypeId: null } });
        deletedRecord = await prisma.pType.delete({ where: { id: recordId } });
        break;
      case 'weightUnit':
        await prisma.productRec.updateMany({ where: { weightUnitId: recordId }, data: { weightUnitId: null } });
        deletedRecord = await prisma.weightUnit.delete({ where: { id: recordId } });
        break;
      case 'brand':
      case 'company': {
        // Brand delete, limited to the caller's own store. Products keep
        // existing with no brand. (Stores themselves are only managed by the
        // Super Admin console, never from here.)
        const tenantCompanyId = getTenantCompanyId(req);
        const brand = await prisma.brand.findFirst({ where: { id: recordId, ...(tenantCompanyId ? { companyId: tenantCompanyId } : {}) } });
        if (!brand) return res.status(404).json({ error: 'Brand not found.' });
        await prisma.productRec.updateMany({ where: { brandId: recordId }, data: { brandId: null } });
        deletedRecord = await prisma.brand.delete({ where: { id: recordId } });
        break;
      }
      case 'color': {
        // Products keep existing with no colour.
        const tenantCompanyId = getTenantCompanyId(req);
        const color = await prisma.color.findFirst({ where: { id: recordId, ...(tenantCompanyId ? { companyId: tenantCompanyId } : {}) } });
        if (!color) return res.status(404).json({ error: 'Colour not found.' });
        await prisma.productRec.updateMany({ where: { colorId: recordId }, data: { colorId: null } });
        deletedRecord = await prisma.color.delete({ where: { id: recordId } });
        break;
      }
      case 'zone':
        await prisma.customerRec.updateMany({ where: { zoneId: recordId }, data: { zoneId: null } });
        deletedRecord = await prisma.zone.delete({ where: { id: recordId } });
        break;
      case 'route':
        await prisma.customerRec.updateMany({ where: { routeId: recordId }, data: { routeId: null } });
        deletedRecord = await prisma.route.delete({ where: { id: recordId } });
        break;
      case 'vanRec':
        await prisma.customerRec.updateMany({ where: { vanRecId: recordId }, data: { vanRecId: null } });
        deletedRecord = await prisma.vanRec.delete({ where: { id: recordId } });
        break;
      case 'area':
      case 'areaRecord':
        await prisma.customerRec.updateMany({ where: { areaRecordId: recordId }, data: { areaRecordId: null } });
        deletedRecord = await prisma.areaRecord.delete({ where: { id: recordId } });
        break;
      case 'loadType':
        await prisma.customerRec.updateMany({ where: { loadTypeId: recordId }, data: { loadTypeId: null } });
        deletedRecord = await prisma.loadType.delete({ where: { id: recordId } });
        break;
      default:
        return res.status(400).json({ error: 'Invalid master data type' });
    }

    res.json({ message: 'Record deleted successfully', deletedRecord });
  } catch (error: any) {
    console.error('Delete master data failed:', error);
    // Prisma Foreign Key Constraint error code is P2003
    if (error.code === 'P2003') {
      return res.status(400).json({
        error: 'Cannot delete record: it is actively referenced by other critical ledger or system records.'
      });
    }
    res.status(500).json({ error: 'Failed to delete master data record' });
  }
});

export default router;

