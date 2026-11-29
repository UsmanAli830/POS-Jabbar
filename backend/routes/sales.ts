import { Router } from 'express';
import prisma from '../db';
import { authenticate, AuthenticatedRequest, getTenantFilter, getTenantCompanyId, requirePermission } from '../middleware/auth';
import { createSale, editSale, cancelSale, SaleError, SaleContext } from '../services/sales';

// Phase 47: Sales route with multi-location support
const router = Router();

// GET /api/sales/next-invoice-number
router.get('/next-invoice-number', authenticate, async (req: AuthenticatedRequest, res) => {
  try {
    const tenantCompanyId = getTenantCompanyId(req);
    const lastSale = await prisma.saleMain.findFirst({
      where: tenantCompanyId ? { companyId: tenantCompanyId } : {},
      orderBy: { invoiceNumber: 'desc' },
      select: { invoiceNumber: true }
    });
    const nextSeq = (lastSale && lastSale.invoiceNumber) ? lastSale.invoiceNumber + 1 : 1;
    res.json({
      nextId: nextSeq,
      nextInvoiceNumber: `INV-${nextSeq}`
    });
  } catch (error: any) {
    res.status(500).json({ error: 'Internal server error' });
  }
});

function saleCtx(req: AuthenticatedRequest): SaleContext {
  return { companyId: getTenantCompanyId(req), userId: req.user?.id ?? null, userName: req.user?.name || req.user?.username || null };
}

function sendSaleError(res: any, error: any, fallback: string) {
  if (error instanceof SaleError || (error?.status && error.status < 500)) {
    return res.status(error.status || 400).json({ error: error.message });
  }
  console.error(`[sales] ${fallback}:`, error);
  return res.status(500).json({ error: fallback });
}

// POST process new sale / checkout. The server computes every amount; the
// response carries the saved totals, which the receipt should print.
router.post('/', authenticate, async (req: AuthenticatedRequest, res) => {
  try {
    res.status(201).json(await createSale(saleCtx(req), req.body));
  } catch (error: any) {
    sendSaleError(res, error, 'Failed to process sale');
  }
});

// GET /api/sales/master-ledger — every customer transaction of this store in
// date order (Sales Ledger / Bill Register screen). Customer rows come from
// the ledger, so they always agree with the customers' balances. Walk-in
// bills are listed too (billed and paid on the spot, so they net to zero).
router.get('/master-ledger', async (req, res) => {
  try {
    const store = getTenantFilter(req);
    const customers = await prisma.customerRec.findMany({
      where: store,
      select: { id: true, custName: true, openingBalance: true, finHead: { select: { id: true } } }
    });
    const headToCustomer = new Map(customers.filter(c => c.finHead).map(c => [c.finHead!.id, c]));
    const rows: any[] = [];

    for (const c of customers) {
      if (c.openingBalance) {
        rows.push({
          date: new Date(0), customerId: c.id, customerName: c.custName, referenceId: 'OPENING',
          remarks: 'Opening balance', debit: c.openingBalance > 0 ? c.openingBalance : 0, credit: c.openingBalance < 0 ? -c.openingBalance : 0
        });
      }
    }

    const dtls = headToCustomer.size ? await prisma.cashFlowDTL.findMany({
      where: { finHeadId: { in: [...headToCustomer.keys()] } },
      include: { cashFlowMain: true }
    }) : [];
    for (const d of dtls) {
      const c = headToCustomer.get(d.finHeadId!)!;
      const desc = d.cashFlowMain.description || '';
      rows.push({
        date: d.cashFlowMain.date,
        customerId: c.id,
        customerName: c.custName,
        referenceId: (desc.match(/\b(INV|RET|BKG)-[\w-]+/) || [])[0] || `JV-${d.cashFlowMainId}`,
        remarks: desc,
        debit: d.transactionType === 'DR' ? d.amount : 0,
        credit: d.transactionType === 'CR' ? d.amount : 0
      });
    }

    const walkIns = await prisma.saleMain.findMany({ where: { ...store, customerRecId: null }, select: { id: true, invoiceNumber: true, date: true, totalAmount: true } });
    for (const s of walkIns) {
      const ref = `INV-${s.invoiceNumber || s.id}`;
      rows.push({ date: s.date, customerId: null, customerName: 'Walk-in Customer', referenceId: ref, remarks: `Walk-in sale ${ref}`, debit: s.totalAmount, credit: 0 });
      rows.push({ date: s.date, customerId: null, customerName: 'Walk-in Customer', referenceId: ref, remarks: `Paid in cash (${ref})`, debit: 0, credit: s.totalAmount });
    }

    rows.sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());
    res.json(rows);
  } catch (error: any) {
    console.error('[sales] master ledger failed:', error);
    res.status(500).json({ error: 'Failed to load the sales ledger' });
  }
});

// GET all sales history
router.get('/', async (req, res) => {
  try {
    const tenantFilter = getTenantFilter(req);
    const standardSales = await prisma.saleMain.findMany({ 
      where: tenantFilter,
      include: { 
        details: { include: { productRec: true } },
        customerRec: true,
        customerLocation: true,
        saleLocations: {
          include: {
            customerLocation: true
          }
        }
      },
      orderBy: { date: 'desc' },
      take: Math.min(5000, Math.max(1, Number((req.query as any).limit) || 500))
    });

    const spotSales = await prisma.spotSaleMain.findMany({
      where: tenantFilter,
      include: { 
        details: { include: { productRec: true } },
        customerRec: true,
        vanRec: true
      },
      orderBy: { date: 'desc' },
      take: 50
    });

    const combined = [...standardSales.map(s => ({ ...s, type: 'STANDARD' })), ...spotSales.map(s => ({ ...s, type: 'SPOT' }))]
      .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());

    res.json(combined);
  } catch (error: any) {
    res.status(500).json({ error: 'Internal server error' });
  }
});

// GET customer past purchase history for POS Register bottom tab
router.get('/customer-history/:customerId', async (req, res) => {
  try {
    const customerId = Number(req.params.customerId);
    const sales = await prisma.saleMain.findMany({
      where: { customerRecId: customerId },
      include: {
        details: {
          include: {
            productRec: true
          }
        }
      },
      orderBy: { date: 'desc' },
      take: 50
    });

    const history = [];
    for (const sale of sales) {
      for (const d of sale.details) {
        history.push({
          id: d.id,
          date: sale.date,
          invoiceNumber: `INV-${sale.invoiceNumber || sale.id}`,
          productName: d.productRec ? d.productRec.productName : 'Product',
          quantity: d.qty,
          rate: d.price,
          totalPrice: d.qty * d.price
        });
      }
    }

    res.json(history);
  } catch (error: any) {
    console.error('Failed to fetch customer sales history', error);
    res.status(500).json({ error: 'Failed to fetch customer history' });
  }
});

// GET customer past purchase history filtered by customerId AND optional productId (Phase 30)
router.get('/customer-product-history', async (req, res) => {
  try {
    const { customerId, productId } = req.query;
    if (!customerId) {
      return res.json([]);
    }

    const detailWhereClause: any = {};
    if (productId && Number(productId) > 0) {
      detailWhereClause.productRecId = Number(productId);
    }

    const sales = await prisma.saleMain.findMany({
      where: { customerRecId: Number(customerId) },
      include: {
        details: {
          where: Object.keys(detailWhereClause).length > 0 ? detailWhereClause : undefined,
          include: {
            productRec: true
          }
        }
      },
      orderBy: { date: 'desc' },
      take: 50
    });

    const history = [];
    for (const sale of sales) {
      for (const d of sale.details) {
        history.push({
          id: d.id,
          date: sale.date,
          invoiceNumber: `INV-${sale.invoiceNumber || sale.id}`,
          productId: d.productRecId,
          productName: d.productRec ? d.productRec.productName : 'Product',
          quantity: d.qty,
          rate: d.price,
          totalPrice: d.qty * d.price
        });
      }
    }

    res.json(history);
  } catch (error: any) {
    console.error('Failed to fetch customer product history', error);
    res.status(500).json({ error: 'Failed to fetch customer product history' });
  }
});

// GET lookup invoice details by query string OR path parameter (Phase 32)
const handleInvoiceLookup = async (rawParam: string, companyId?: number | null, res?: any) => {
  const cleanIdStr = rawParam.replace(/\D/g, '');
  const numericId = cleanIdStr ? parseInt(cleanIdStr, 10) : NaN;

  if (isNaN(numericId)) {
    return res.status(404).json({ error: `Invoice '${rawParam}' not found.` });
  }
  const storeWhere = companyId ? { companyId } : {};
  // The invoice number the customer sees comes first; the internal id is only
  // a fallback for very old bills that had no invoice number.
  const byNumber = await prisma.saleMain.findFirst({ where: { ...storeWhere, invoiceNumber: numericId }, select: { id: true } });
  const byId = byNumber ? null : await prisma.saleMain.findFirst({ where: { ...storeWhere, id: numericId, invoiceNumber: null }, select: { id: true } });
  const foundId = byNumber?.id ?? byId?.id;
  const sale = foundId === undefined ? null : await prisma.saleMain.findFirst({
    where: { id: foundId },
    include: {
      customerRec: true,
      salesman: true,
      details: {
        include: {
          productRec: { include: { color: true } }
        }
      },
      historyLogs: {
        include: {
          modifiedBy: true
        },
        orderBy: { modifiedAt: 'desc' }
      }
    }
  });

  if (!sale) {
    return res.status(404).json({ error: `Invoice '${rawParam}' not found.` });
  }

  const custAny = sale.customerRec as any;
  const mappedDetails = sale.details.map(d => {
    const qty = Number(d.qty || 0);
    const price = Number(d.price || 0);
    const gross = Number((d as any).grossAmount || (qty * price));
    const discPct = Number((d as any).discPercent || 0);
    const cashDisc = Number((d as any).cashDiscount || 0);
    const order = (d as any).discountOrder || null;
    let lineNet = Number((d as any).netAmount || 0);
    if (lineNet <= 0 && qty > 0) {
      if (order === 'CASH_FIRST') {
        const sub = Math.max(0, gross - cashDisc);
        lineNet = Math.max(0, sub - (sub * (discPct / 100)));
      } else if (order === 'PERCENT_FIRST') {
        const sub = Math.max(0, gross - (gross * (discPct / 100)));
        lineNet = Math.max(0, sub - cashDisc);
      } else {
        if (discPct > 0) lineNet = Math.max(0, gross - (gross * (discPct / 100)));
        else if (cashDisc > 0) lineNet = Math.max(0, gross - cashDisc);
        else lineNet = gross;
      }
    }

    return {
      id: d.productRecId,
      productRecId: d.productRecId,
      productName: d.productRec ? (d.productRec.color ? `${d.productRec.productName} (${d.productRec.color.name})` : d.productRec.productName) : 'Unknown Product',
      productCode: d.productRec?.productCode || '',
      barCode: d.productRec?.barCode || '',
      unitType: (d as any).unitType || 'PIECE',
      cartonQty: (d as any).cartonQty || 0,
      pcsPerCarton: d.productRec?.pcsPerCarton || 1,
      currentStock: d.productRec?.currentStock ?? 0,
      qty,
      price,
      discPercent: discPct,
      cashDiscount: cashDisc,
      grossAmount: gross,
      netAmount: lineNet,
      discountOrder: order,
      totalPrice: lineNet
    };
  });

  const sumGross = mappedDetails.reduce((sum, item) => sum + item.grossAmount, 0);
  const sumNet = mappedDetails.reduce((sum, item) => sum + item.netAmount, 0);
  const sumItemDiscounts = mappedDetails.reduce((sum, item) => sum + Math.max(0, item.grossAmount - item.netAmount), 0);

  const dbGross = Number((sale as any).grossAmount || 0);
  const dbDiscount = Number((sale as any).discountAmount || 0);
  const dbNet = Number(sale.totalAmount || 0);

  const grossAmount = dbGross > 0 ? dbGross : (sumGross > 0 ? sumGross : dbNet + dbDiscount);
  const totalAmount = dbNet > 0 ? dbNet : sumNet;
  const totalDiscount = dbDiscount > 0 
    ? dbDiscount 
    : (grossAmount - totalAmount > 0 ? (grossAmount - totalAmount) : sumItemDiscounts);

  const displayInvNumber = `INV-${sale.invoiceNumber || sale.id}`;

  res.json({
    id: sale.id,
    invoiceNumber: displayInvNumber,
    rawInvoiceNumber: sale.invoiceNumber || sale.id,
    date: sale.date,
    customerRecId: sale.customerRecId,
    customerRec: sale.customerRec,
    customerName: custAny?.custName || custAny?.name || 'Walk-in Customer',
    customerPhone: custAny?.phone || custAny?.custMobile || custAny?.custPhone || '',
    salesman: sale.salesman?.name || 'System Admin',
    booker: 'Counter Staff',
    paymentMode: sale.customerRecId ? 'Customer Account (Credit)' : 'Cash',
    grossAmount,
    totalDiscount,
    expenseAmount: (sale as any).expenseAmount || 0,
    totalAmount,
    paymentReceived: (sale as any).paymentReceived || 0,
    remainingDues: sale.customerRecId ? (custAny?.CurrentBalance || totalAmount) : 0,
    details: mappedDetails,
    historyLogs: sale.historyLogs || []
  });
};

router.get('/lookup', async (req: any, res) => {
  try {
    const queryVal = (req.query.refNo || req.query.invNo || req.query.query || '').toString().trim();
    if (!queryVal) {
      return res.status(400).json({ error: 'Ref # / Invoice # parameter is required' });
    }
    const tenantCompanyId = getTenantCompanyId(req);
    await handleInvoiceLookup(queryVal, tenantCompanyId, res);
  } catch (error: any) {
    console.error('Invoice Lookup Query Error:', error);
    res.status(500).json({ error: 'Failed to lookup invoice' });
  }
});

router.get('/lookup/:invoiceNumber', async (req: any, res) => {
  try {
    const rawParam = req.params.invoiceNumber.trim();
    const tenantCompanyId = getTenantCompanyId(req);
    await handleInvoiceLookup(rawParam, tenantCompanyId, res);
  } catch (error: any) {
    console.error('Invoice Lookup Param Error:', error);
    res.status(500).json({ error: 'Failed to lookup invoice' });
  }
});

// GET list of recent invoices for a customer (Phase 32)
router.get('/customer-invoices/:customerId', async (req, res) => {
  try {
    const custId = parseInt(req.params.customerId, 10);
    if (isNaN(custId)) return res.json([]);

    const invoices = await prisma.saleMain.findMany({
      where: { customerRecId: custId },
      select: {
        id: true,
        date: true,
        totalAmount: true,
        customerLocationId: true
      },
      orderBy: { date: 'desc' },
      take: 20
    });

    res.json(invoices.map(inv => ({
      id: inv.id,
      invoiceNumber: `INV-${inv.id}`,
      date: inv.date,
      totalAmount: inv.totalAmount,
      customerLocationId: inv.customerLocationId
    })));
  } catch (error: any) {
    console.error('Failed to fetch customer invoices:', error);
    res.status(500).json({ error: 'Failed to fetch customer invoices' });
  }
});

// PUT /api/sales/:id — edit a saved bill. The old bill's stock and ledger
// effects are fully reversed and the new contents applied (carton-aware).
router.put('/:id', requirePermission('allow-bill-editing'), async (req: AuthenticatedRequest, res) => {
  try {
    const saleId = Number(req.params.id);
    if (!Number.isInteger(saleId)) return res.status(400).json({ error: 'Invalid sale invoice ID' });
    res.json(await editSale(saleCtx(req), saleId, req.body));
  } catch (error: any) {
    sendSaleError(res, error, 'Failed to edit sale invoice');
  }
});

// DELETE /api/sales/:id — cancel a bill: stock returns, ledger entries are
// removed, and a copy is kept in Cancelled Documents.
router.delete('/:id', requirePermission('allow-bill-editing'), async (req: AuthenticatedRequest, res) => {
  try {
    const saleId = Number(req.params.id);
    if (!Number.isInteger(saleId)) return res.status(400).json({ error: 'Invalid sale invoice ID' });
    res.json(await cancelSale(saleCtx(req), saleId, (req.body && req.body.reason) || (req.query as any).reason || null));
  } catch (error: any) {
    sendSaleError(res, error, 'Failed to cancel sale invoice');
  }
});

export default router;
