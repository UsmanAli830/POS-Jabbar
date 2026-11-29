import { Router } from 'express';
import prisma from '../db';
import { getTenantFilter, getTenantCompanyId } from '../middleware/auth';
import { round2 } from '../utils/money';
import { systemHead, cashHead, vendorHead, post, unpost, HEADS } from '../services/ledger';

/**
 * Damaged / quarantined stock (on the current product table).
 *
 *   quarantine  - moves pieces out of sellable stock into quarantine
 *   resolve     - RETURNED to the vendor (vendor owes us the cost),
 *                 WRITTEN_OFF (cost becomes an Inventory Loss expense),
 *                 SCRAP_SALE (cash received, cost written off),
 *                 RESTOCKED (pieces go back into sellable stock)
 *   revert      - undoes a resolution (ledger entries removed, stock fixed)
 *
 * Every ledger entry is tagged DAMAGE/<record id>.
 */

const router = Router();
const INVENTORY_LOSS = 'Inventory Loss';
const SCRAP_INCOME = 'Scrap Sales Income';

const present = (r: any) => ({
  ...r,
  // The screen reads item.product / item.vendor.
  product: r.productRec || r.product || null,
  vendor: r.sellerRec ? { ...r.sellerRec, name: r.sellerRec.companyName } : (r.vendor || null),
});

// GET all damaged stock of this store
router.get('/', async (req, res) => {
  try {
    const stock = await prisma.damagedStock.findMany({
      where: getTenantFilter(req),
      include: { productRec: true, sellerRec: true },
      orderBy: { dateReported: 'desc' }
    });
    res.json(stock.map(present));
  } catch (error: any) {
    console.error('[wastage] list failed:', error);
    res.status(500).json({ error: 'Failed to fetch damaged stock' });
  }
});

// POST quarantine: take pieces out of sellable stock
router.post('/quarantine', async (req, res) => {
  try {
    const { productId, vendorId, quantity, description } = req.body;
    const qty = Number(quantity);
    if (!productId || !isFinite(qty) || qty <= 0) {
      return res.status(400).json({ error: 'Product and a quantity greater than zero are required.' });
    }
    const storeFilter = getTenantFilter(req);
    const product = await prisma.productRec.findFirst({ where: { id: Number(productId), ...storeFilter } });
    if (!product) return res.status(404).json({ error: 'Product not found in this store.' });
    let sellerRecId: number | null = null;
    if (vendorId) {
      const vendor = await prisma.sellerRec.findFirst({ where: { id: Number(vendorId), ...storeFilter } });
      if (!vendor) return res.status(404).json({ error: 'Vendor not found in this store.' });
      sellerRecId = vendor.id;
    }
    if (Number(product.currentStock || 0) < qty) {
      return res.status(400).json({ error: `Only ${product.currentStock} pcs of "${product.productName}" are in stock.` });
    }

    const record = await prisma.$transaction(async (tx) => {
      await tx.productRec.update({ where: { id: product.id }, data: { currentStock: { decrement: qty } } });
      return tx.damagedStock.create({
        data: {
          productRecId: product.id,
          sellerRecId,
          quantity: qty,
          unitCost: Number(product.costPrice || 0),
          description: String(description || 'Damaged stock').trim(),
          status: 'QUARANTINED',
          companyId: getTenantCompanyId(req) ?? null,
        },
        include: { productRec: true, sellerRec: true }
      });
    });
    res.status(201).json(present(record));
  } catch (error: any) {
    console.error('[wastage] quarantine failed:', error);
    res.status(500).json({ error: 'Failed to quarantine stock' });
  }
});

const RESOLUTIONS = ['RETURNED', 'WRITTEN_OFF', 'SCRAP_SALE', 'RESTOCKED'];

// PUT resolve quarantined stock (optionally only part of it)
router.put('/resolve/:id', async (req, res) => {
  try {
    const { status, scrapSaleAmount, quantity, vendorId } = req.body;
    if (!RESOLUTIONS.includes(status)) {
      return res.status(400).json({ error: 'Invalid resolution status' });
    }
    const item = await prisma.damagedStock.findFirst({ where: { id: Number(req.params.id), ...getTenantFilter(req) } });
    if (!item || item.status !== 'QUARANTINED') {
      return res.status(400).json({ error: 'Item not found or already resolved' });
    }
    const resolveQty = quantity ? Number(quantity) : item.quantity;
    if (!isFinite(resolveQty) || resolveQty <= 0 || resolveQty > item.quantity) {
      return res.status(400).json({ error: `Quantity must be between 1 and ${item.quantity}.` });
    }
    const scrapAmount = Number(scrapSaleAmount) || 0;
    if (status === 'SCRAP_SALE' && scrapAmount < 0) return res.status(400).json({ error: 'Scrap amount cannot be negative.' });

    const result = await prisma.$transaction(async (tx) => {
      let target = item;
      if (resolveQty < item.quantity) {
        // Split: the resolved part becomes its own record.
        await tx.damagedStock.update({ where: { id: item.id }, data: { quantity: item.quantity - resolveQty } });
        target = await tx.damagedStock.create({
          data: {
            productRecId: item.productRecId, sellerRecId: item.sellerRecId, quantity: resolveQty,
            unitCost: item.unitCost, description: item.description, status: 'QUARANTINED', companyId: item.companyId,
          }
        });
      }

      const value = round2(resolveQty * (item.unitCost || 0));
      const base = { companyId: item.companyId, refType: 'DAMAGE', refId: target.id };
      let sellerRecId = target.sellerRecId;

      if (status === 'RETURNED') {
        if (vendorId) sellerRecId = Number(vendorId);
        if (!sellerRecId) throw Object.assign(new Error('Choose the vendor the goods are returned to.'), { status: 400 });
        await post(tx, {
          ...base,
          description: `Damaged goods returned to vendor (#${target.id}, ${resolveQty} pcs)`,
          lines: [
            { finHeadId: await vendorHead(tx, sellerRecId), amount: value, type: 'DR' },
            { finHeadId: await systemHead(tx, HEADS.INVENTORY), amount: value, type: 'CR' },
          ],
        });
      } else if (status === 'WRITTEN_OFF') {
        await post(tx, {
          ...base,
          description: `Damaged goods written off (#${target.id}, ${resolveQty} pcs)`,
          lines: [
            { finHeadId: await systemHead(tx, INVENTORY_LOSS), amount: value, type: 'DR' },
            { finHeadId: await systemHead(tx, HEADS.INVENTORY), amount: value, type: 'CR' },
          ],
        });
      } else if (status === 'SCRAP_SALE') {
        await post(tx, {
          ...base,
          description: `Scrap sale of damaged goods (#${target.id}, ${resolveQty} pcs)`,
          lines: [
            { finHeadId: await cashHead(tx), amount: scrapAmount, type: 'DR' },
            { finHeadId: await systemHead(tx, SCRAP_INCOME), amount: scrapAmount, type: 'CR' },
          ],
        });
        await post(tx, {
          ...base,
          description: `Cost of scrapped goods (#${target.id})`,
          lines: [
            { finHeadId: await systemHead(tx, INVENTORY_LOSS), amount: value, type: 'DR' },
            { finHeadId: await systemHead(tx, HEADS.INVENTORY), amount: value, type: 'CR' },
          ],
        });
      } else if (status === 'RESTOCKED') {
        if (target.productRecId) {
          await tx.productRec.update({ where: { id: target.productRecId }, data: { currentStock: { increment: resolveQty } } });
        }
      }

      return tx.damagedStock.update({
        where: { id: target.id },
        data: { status, sellerRecId, resolvedAmount: status === 'SCRAP_SALE' ? scrapAmount : 0 },
        include: { productRec: true, sellerRec: true }
      });
    });

    res.json(present(result));
  } catch (error: any) {
    if (error?.status === 400) return res.status(400).json({ error: error.message });
    console.error('[wastage] resolve failed:', error);
    res.status(500).json({ error: 'Failed to resolve damaged stock' });
  }
});

// PUT revert a resolution back to QUARANTINED
router.put('/revert/:id', async (req, res) => {
  try {
    const item = await prisma.damagedStock.findFirst({ where: { id: Number(req.params.id), ...getTenantFilter(req) } });
    if (!item || item.status === 'QUARANTINED') {
      return res.status(400).json({ error: 'Item not found or not resolved' });
    }
    if (item.status === 'RESTOCKED' && item.productRecId) {
      const p = await prisma.productRec.findUnique({ where: { id: item.productRecId } });
      if (p && Number(p.currentStock || 0) < item.quantity) {
        return res.status(400).json({ error: `Cannot undo: only ${p.currentStock} pcs of "${p.productName}" are left in stock.` });
      }
    }
    const result = await prisma.$transaction(async (tx) => {
      await unpost(tx, 'DAMAGE', item.id);
      if (item.status === 'RESTOCKED' && item.productRecId) {
        await tx.productRec.update({ where: { id: item.productRecId }, data: { currentStock: { decrement: item.quantity } } });
      }
      return tx.damagedStock.update({
        where: { id: item.id },
        data: { status: 'QUARANTINED', resolvedAmount: 0 },
        include: { productRec: true, sellerRec: true }
      });
    });
    res.json(present(result));
  } catch (error: any) {
    console.error('[wastage] revert failed:', error);
    res.status(500).json({ error: 'Failed to revert damaged stock resolution' });
  }
});

export default router;
