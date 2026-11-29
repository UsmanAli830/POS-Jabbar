import { Router } from 'express';
import prisma from '../db';
import { getTenantFilter, getTenantCompanyId } from '../middleware/auth';

const router = Router();

// GET all products
router.get('/', async (req, res) => {
  try {
    const tenantFilter = getTenantFilter(req);
    const products = await prisma.productRec.findMany({
      where: tenantFilter,
      include: {
        pCat: true,
        subCat: true,
        pType: true,
        weightUnit: true,
        formula: true,
        company: true,
        brand: true,
        color: true,
        activeType: true
      }
    });

    // Map to POS-compatible shape: add salePrice alias and UOM fields
    const mapped = products.map((p: any) => ({
      ...p,
      salePrice: p.retailPrice ?? 0,
      packSize: p.packSize ?? 1,
      baseUom: p.baseUom ?? 'PCS',
      bulkUom: p.bulkUom ?? 'CTN',
    }));

    res.json(mapped);
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch products' });
  }
});

// GET search product by barcode
router.get('/search', async (req, res) => {
  try {
    const { barcode } = req.query;
    if (!barcode) {
      return res.status(400).json({ error: 'Barcode parameter is required' });
    }

    const tenantFilter = getTenantFilter(req);
    const product = await prisma.productRec.findFirst({
      where: {
        barCode: String(barcode),
        ...tenantFilter
      },
      include: {
        pCat: true,
        subCat: true,
        pType: true,
        weightUnit: true,
        formula: true,
        company: true,
        brand: true,
        color: true,
        activeType: true
      }
    });

    if (product) {
      const p: any = product;
      const mapped = {
        ...p,
        salePrice: p.retailPrice ?? 0,
        packSize: p.packSize ?? 1,
        baseUom: p.baseUom ?? 'PCS',
        bulkUom: p.bulkUom ?? 'CTN',
      };
      res.json(mapped);
    } else {
      res.status(404).json({ error: 'Product not found' });
    }
  } catch (error: any) {
    res.status(500).json({ error: 'Failed to search product' });
  }
});

// GET next available product code
router.get('/next-code', async (req, res) => {
  try {
    // Codes are unique per store, so only this store's codes matter.
    const products = await prisma.productRec.findMany({
      where: getTenantFilter(req),
      select: { productCode: true }
    });

    const numericCodes = products
      .map(p => p.productCode ? Number(p.productCode) : NaN)
      .filter(code => !isNaN(code) && code > 0);

    // Agreed requirement ("reusable sequential codes"): the lowest unused
    // number starting from 1, so a deleted product's code is reused.
    const used = new Set(numericCodes);
    let nextCode = 1;
    while (used.has(nextCode)) {
      nextCode++;
    }
    res.json({ nextCode: String(nextCode) });
  } catch (error: any) {
    res.status(500).json({ error: 'Failed to fetch next product code' });
  }
});

// GET single product by ID
router.get('/:id', async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    const tenantFilter = getTenantFilter(req);
    const product = await prisma.productRec.findFirst({
      where: { id, ...tenantFilter },
      include: {
        pCat: true,
        subCat: true,
        pType: true,
        weightUnit: true,
        formula: true,
        company: true,
        brand: true,
        color: true,
        activeType: true
      }
    });
    if (product) {
      res.json(product);
    } else {
      res.status(404).json({ error: 'Product not found' });
    }
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch product' });
  }
});

// The store a product belongs to (companyId) is NEVER taken from the request
// body: it always comes from the logged-in user. Older clients sent the
// product's *brand* as companyId, which silently moved products into another
// store; that field is now read as the brand instead.
function parseProductData(body: any) {
  const data = { ...body };

  if ((data.brandId === undefined || data.brandId === '' || data.brandId === null) && data.companyId !== undefined) {
    data.brandId = data.companyId;
  }

  // Convert strings to numbers if they exist
  const numericFields = [
    'retailPrice', 'costPrice', 'wholeSalePrice', 'tradePrice', 'currentStock', 'minLevel', 'dangerLevel',
    'pCatId', 'subCatId', 'pTypeId', 'weightUnitId', 'formulaId', 'brandId', 'colorId', 'activeTypeId',
    'pcsPerCarton', 'cartonCostPrice', 'cartonRetailPrice', 'cartonWsPrice'
  ];

  numericFields.forEach(field => {
    if (data[field] !== undefined && data[field] !== null) {
      if (data[field] === '') {
        data[field] = null;
      } else {
        data[field] = Number(data[field]);
      }
    }
  });

  // String optional unique fields
  if (typeof data.barCode === 'string') data.barCode = data.barCode.trim();
  if (typeof data.productCode === 'string') data.productCode = data.productCode.trim();
  if (typeof data.productName === 'string') data.productName = data.productName.trim();
  if (data.barCode === '') data.barCode = null;
  if (data.productCode === '') data.productCode = null;

  // Strictly whitelist allowed fields for Prisma ProductRec model
  const allowedFields = [
    'productCode', 'barCode', 'productName',
    'retailPrice', 'costPrice', 'wholeSalePrice', 'tradePrice', 'currentStock', 'minLevel', 'dangerLevel',
    'pCatId', 'subCatId', 'pTypeId', 'weightUnitId', 'formulaId', 'brandId', 'colorId', 'activeTypeId',
    'pcsPerCarton', 'cartonCostPrice', 'cartonRetailPrice', 'cartonWsPrice'
  ];

  const filteredData: any = {};
  for (const key of allowedFields) {
    if (data[key] !== undefined) {
      filteredData[key] = data[key];
    }
  }

  return filteredData;
}

/** Returns an error message if the product data is invalid, else null. */
async function validateProductData(data: any, tenantCompanyId: number | null, isCreate: boolean): Promise<string | null> {
  if (isCreate && (!data.productName || !String(data.productName).trim())) {
    return 'Product name is required.';
  }
  if (data.productName !== undefined && !String(data.productName || '').trim()) {
    return 'Product name cannot be empty.';
  }
  const numeric = ['retailPrice', 'costPrice', 'wholeSalePrice', 'tradePrice', 'currentStock', 'minLevel', 'dangerLevel', 'pcsPerCarton', 'cartonCostPrice', 'cartonRetailPrice', 'cartonWsPrice'];
  for (const f of numeric) {
    if (data[f] !== undefined && data[f] !== null && !isFinite(data[f])) return `"${f}" must be a number.`;
  }
  // Lookup fields must exist (and, for store-owned lists, belong to this store).
  const scoped = tenantCompanyId ? { OR: [{ companyId: tenantCompanyId }, { companyId: null }] } : {};
  const checks: Array<[string, string, () => Promise<unknown>]> = [
    ['brandId', 'Brand', () => prisma.brand.findFirst({ where: { id: data.brandId, ...(tenantCompanyId ? { companyId: tenantCompanyId } : {}) } })],
    ['colorId', 'Colour', () => prisma.color.findFirst({ where: { id: data.colorId, ...(tenantCompanyId ? { companyId: tenantCompanyId } : {}) } })],
    ['pCatId', 'Category', () => prisma.pCat.findFirst({ where: { id: data.pCatId, ...scoped } })],
    ['subCatId', 'Sub-category', () => prisma.subCat.findFirst({ where: { id: data.subCatId, ...scoped } })],
    ['pTypeId', 'Product type', () => prisma.pType.findUnique({ where: { id: data.pTypeId } })],
    ['weightUnitId', 'Weight unit', () => prisma.weightUnit.findUnique({ where: { id: data.weightUnitId } })],
    ['formulaId', 'Formula', () => prisma.formula.findUnique({ where: { id: data.formulaId } })],
    ['activeTypeId', 'Active type', () => prisma.activeType.findUnique({ where: { id: data.activeTypeId } })],
  ];
  for (const [field, label, find] of checks) {
    if (data[field] === undefined || data[field] === null) continue;
    if (!Number.isInteger(data[field]) || !(await find())) {
      return `${label} not found. Please re-select it (it may have been deleted).`;
    }
  }
  return null;
}

/** Turns Prisma errors into a clear message instead of a generic failure. */
function sendProductError(res: any, error: any, fallback: string, data?: any) {
  if (error?.code === 'P2002') {
    const target = String(error?.meta?.target || '');
    if (target.includes('barCode')) {
      return res.status(409).json({ error: `Barcode "${data?.barCode}" is already used by another product. Use a different barcode or leave it empty.` });
    }
    if (target.includes('productCode')) {
      return res.status(409).json({ error: `Product code "${data?.productCode}" is already used by another product. Use a different code.` });
    }
    return res.status(409).json({ error: 'A product with the same code or barcode already exists.' });
  }
  if (error?.code === 'P2003') {
    return res.status(400).json({ error: 'One of the selected options (brand, colour, category, type, unit) no longer exists. Please re-select it.' });
  }
  console.error(`[products] ${fallback}:`, error);
  return res.status(500).json({ error: fallback });
}

// POST (Create a new product)
router.post('/', async (req, res) => {
  let parsedData: any;
  try {
    parsedData = parseProductData(req.body);
    const tenantCompanyId = getTenantCompanyId(req);
    const invalid = await validateProductData(parsedData, tenantCompanyId, true);
    if (invalid) return res.status(400).json({ error: invalid });

    parsedData.companyId = tenantCompanyId ?? null;
    const product = await prisma.productRec.create({
      data: parsedData
    });
    res.status(201).json(product);
  } catch (error: any) {
    sendProductError(res, error, 'Failed to create product', parsedData);
  }
});

// POST (Bulk generate new products with barcodes)
router.post('/bulk-generate', async (req, res) => {
  try {
    const { 
      quantityToGenerate, 
      productName, 
      pCatId, 
      companyId, 
      retailPrice, 
      costPrice 
    } = req.body;

    const qty = parseInt(quantityToGenerate);
    if (isNaN(qty) || qty <= 0 || qty > 1000) {
      return res.status(400).json({ error: 'quantityToGenerate must be between 1 and 1000' });
    }

    // The UI's "companyId" here is the brand; the store always comes from the login.
    const tenantCompanyId = getTenantCompanyId(req);
    const finalCompanyId = tenantCompanyId ?? null;
    const brandIdNum = req.body.brandId ?? companyId;
    let brandId: number | null = null;
    if (brandIdNum) {
      const brand = await prisma.brand.findFirst({ where: { id: Number(brandIdNum), ...(tenantCompanyId ? { companyId: tenantCompanyId } : {}) } });
      if (!brand) return res.status(400).json({ error: 'Brand not found. Please re-select it.' });
      brandId = brand.id;
    }

    const timestampBase = Date.now().toString().slice(-8);
    const baseCode = Math.floor(Math.random() * 90) + 10;

    const result = await prisma.$transaction(
      Array.from({ length: qty }).map((_, i) => {
        const sequence = i.toString().padStart(2, '0');
        const uniqueBarcode = `${timestampBase}${baseCode}${sequence}`;

        return prisma.productRec.create({
          data: {
            productCode: `BKG-${uniqueBarcode}`,
            barCode: uniqueBarcode,
            productName: `${productName} (${i + 1})`,
            costPrice: Number(costPrice) || 0,
            retailPrice: Number(retailPrice) || 0,
            currentStock: 0,
            minLevel: 0,
            pCatId: pCatId ? Number(pCatId) : null,
            brandId,
            companyId: finalCompanyId
          }
        });
      })
    );

    res.status(201).json(result);
  } catch (error: any) {
    sendProductError(res, error, 'Bulk generation failed');
  }
});

// PUT (Bulk update products)
router.put('/bulk', async (req, res) => {
  try {
    const { updates } = req.body;

    if (!Array.isArray(updates)) {
      return res.status(400).json({ error: 'Expected array of updates' });
    }

    // Only this store's products may be bulk-updated.
    const tenantFilter = getTenantFilter(req);
    const ids = updates.map((u: any) => Number(u.id));
    const owned = await prisma.productRec.count({ where: { id: { in: ids }, ...tenantFilter } });
    if (owned !== new Set(ids).size) {
      return res.status(404).json({ error: 'One or more products were not found.' });
    }

    const result = await prisma.$transaction(
      updates.map(update =>
        prisma.productRec.update({
          where: { id: Number(update.id) },
          data: {
            retailPrice: update.retailPrice !== undefined ? Number(update.retailPrice) : undefined,
            costPrice: update.costPrice !== undefined ? Number(update.costPrice) : undefined,
            barCode: update.barCode !== undefined ? update.barCode : undefined,
            pCatId: update.pCatId !== undefined ? (update.pCatId ? Number(update.pCatId) : null) : undefined,
          }
        })
      )
    );

    res.json({ success: true, updatedCount: result.length });
  } catch (error: any) {
    sendProductError(res, error, 'Bulk update failed');
  }
});

// PUT (Update a single product)
router.put('/:id', async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    const tenantFilter = getTenantFilter(req);
    const existing = await prisma.productRec.findFirst({ where: { id, ...tenantFilter } });
    if (!existing) {
      return res.status(404).json({ error: 'Product not found or unauthorized' });
    }

    const parsedData = parseProductData(req.body);
    const invalid = await validateProductData(parsedData, getTenantCompanyId(req), false);
    if (invalid) return res.status(400).json({ error: invalid });

    try {
      const product = await prisma.productRec.update({
        where: { id },
        data: parsedData
      });
      res.json(product);
    } catch (error: any) {
      sendProductError(res, error, 'Failed to update product', parsedData);
    }
  } catch (error: any) {
    sendProductError(res, error, 'Failed to update product');
  }
});

/**
 * Deletes products that have no history. A product that appears on any bill,
 * return, booking or damage record cannot be deleted (that history must stay
 * readable); the response names those products.
 */
async function deleteProducts(ids: number[], tenantFilter: any) {
  const products = await prisma.productRec.findMany({
    where: { id: { in: ids }, ...tenantFilter },
    include: {
      _count: {
        select: {
          saleInvDtls: true, purDtls: true, spotSaleDtls: true, manualSaleRtnDtls: true,
          PurRtnDtl: true, damagedStocks: true, bookingItems: true
        }
      }
    }
  });
  const deleted: number[] = [];
  const blocked: string[] = [];
  for (const p of products) {
    const used = Object.values(p._count).reduce((a: number, b: any) => a + Number(b || 0), 0);
    if (used > 0) {
      blocked.push(p.productName);
      continue;
    }
    await prisma.productRec.delete({ where: { id: p.id } });
    deleted.push(p.id);
  }
  return { deleted, blocked, found: products.length };
}

const blockedMessage = (names: string[]) =>
  `${names.length === 1 ? `"${names[0]}" is` : `${names.length} products are`} used on saved bills, so ${names.length === 1 ? 'it' : 'they'} cannot be deleted (the bills must stay correct). Set the stock to 0 instead.`
  + (names.length > 1 ? ` (${names.slice(0, 10).join(', ')}${names.length > 10 ? ', ...' : ''})` : '');

// DELETE (Bulk delete products)
router.delete('/bulk', async (req, res) => {
  try {
    const { ids } = req.body;
    if (!Array.isArray(ids) || ids.length === 0) {
      return res.status(400).json({ error: 'Expected a non-empty array of ids' });
    }
    const r = await deleteProducts(ids.map((id: any) => parseInt(id)), getTenantFilter(req));
    res.json({
      message: `${r.deleted.length} product(s) deleted.` + (r.blocked.length ? ' ' + blockedMessage(r.blocked) : ''),
      count: r.deleted.length,
      blocked: r.blocked
    });
  } catch (error: any) {
    console.error('[products] bulk delete failed:', error);
    res.status(500).json({ error: 'Failed to delete products' });
  }
});

// DELETE (Delete a product)
router.delete('/:id', async (req, res) => {
  try {
    const r = await deleteProducts([parseInt(req.params.id)], getTenantFilter(req));
    if (!r.found) return res.status(404).json({ error: 'Product not found or unauthorized' });
    if (r.blocked.length) return res.status(400).json({ error: blockedMessage(r.blocked) });
    res.json({ message: 'Product deleted successfully' });
  } catch (error: any) {
    console.error('[products] delete failed:', error);
    res.status(500).json({ error: 'Failed to delete product' });
  }
});

// POST (Bulk upload products from CSV/Excel)
router.post('/bulk-upload', async (req, res) => {
  try {
    const { products } = req.body;
    if (!Array.isArray(products)) return res.status(400).json({ error: 'Expected array of products' });

    const tenantCompanyId = getTenantCompanyId(req);
    let createdCount = 0;
    for (const p of products) {
      if (!p.productName) continue;
      
      const parsedData = parseProductData(p);
      parsedData.companyId = tenantCompanyId ?? null;
      // Spreadsheet rows may carry stale lookup ids; drop invalid ones rather than the row.
      if (parsedData.brandId && !(await prisma.brand.findFirst({ where: { id: parsedData.brandId, ...(tenantCompanyId ? { companyId: tenantCompanyId } : {}) } }))) {
        delete parsedData.brandId;
      }
      if (parsedData.colorId && !(await prisma.color.findFirst({ where: { id: parsedData.colorId, ...(tenantCompanyId ? { companyId: tenantCompanyId } : {}) } }))) {
        delete parsedData.colorId;
      }

      if (!parsedData.productCode || parsedData.productCode.trim() === '') {
        parsedData.productCode = `CSV-${Date.now().toString().slice(-6)}-${Math.floor(Math.random() * 10000)}`;
      }
      if (!parsedData.barCode || parsedData.barCode.trim() === '') {
        parsedData.barCode = `${Date.now().toString().slice(-8)}${Math.floor(Math.random() * 1000)}`;
      }

      try {
        await prisma.productRec.create({
          data: parsedData
        });
        createdCount++;
      } catch (err: any) {
        console.error(`Skipping row due to error: ${err.message}`);
      }
    }

    res.status(201).json({ success: true, createdCount });
  } catch (error: any) {
    res.status(500).json({ error: 'Bulk upload failed' });
  }
});

export default router;
