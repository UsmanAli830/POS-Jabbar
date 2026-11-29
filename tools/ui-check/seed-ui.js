// Seeds the UI test database with a store, logins and realistic data, using
// the real API (so the data is exactly what the screens would create).
// Usage: node seed-ui.js <backendDir> <baseUrl> <dbFile>
const path = require('path');
const [backendDir, baseUrl, dbFile] = process.argv.slice(2);
const req = (m) => require(require.resolve(m, { paths: [backendDir] }));
const { PrismaClient } = req('@prisma/client');
const bcrypt = req('bcryptjs');
const jwt = req('jsonwebtoken');
const prisma = new PrismaClient({ datasources: { db: { url: 'file:' + dbFile.replace(/\\/g, '/') } } });

async function main() {
  // Start from an empty test database (child tables first).
  const order = ['cashFlowDTL', 'cashFlowMAIN', 'transactionHistoryLog', 'saleLocation', 'saleInvDtl', 'saleMain', 'purDtl', 'purMain',
    'manualSaleRtnDtl', 'manualSaleRtnMain', 'purRtnDtl', 'purRtnMain', 'recovery', 'damagedStock', 'bookingItem', 'bookingSheet',
    'estimateItem', 'estimate', 'cancelledDocument', 'expenceRecord', 'empSalary', 'empAdvanceSalary', 'userPermission',
    'customerLocation', 'vendorLocation', 'finHead', 'customerRec', 'sellerRec', 'productRec', 'brand', 'color', 'subCat', 'pCat',
    'postRec', 'softwareLicense', 'storeSettings', 'employeeRec', 'company'];
  for (const t of order) { if (prisma[t]) await prisma[t].deleteMany({}).catch(e => console.log('skip', t, e.code)); }
  const store = await prisma.company.create({ data: { name: 'Jabbar Sanitary Store', address: 'Main Bazaar, Lahore', phone: '0300-1234567' } });
  const pass = await bcrypt.hash('admin123', 10);
  const admin = await prisma.employeeRec.create({ data: { name: 'Store Admin', username: 'storeadmin', password: pass, role: 'ADMIN', isAdmin: true, companyId: store.id } });
  await prisma.employeeRec.create({ data: { name: 'Supplier', username: 'superadmin', password: pass, role: 'SUPER_ADMIN', isAdmin: true } });
  await prisma.softwareLicense.create({ data: { companyId: store.id, expiresAt: new Date(Date.now() + 365 * 864e5), isLocked: false } }).catch(() => {});

  const token = jwt.sign({ id: admin.id, name: admin.name, username: admin.username, role: 'ADMIN', isAdmin: true, companyId: store.id }, 'uitest');
  const call = async (method, url, body) => {
    const r = await fetch(baseUrl + url, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: body ? JSON.stringify(body) : undefined });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`${method} ${url} -> ${r.status} ${JSON.stringify(j)}`);
    return j;
  };

  const red = await call('POST', '/api/master-data-post', { type: 'color', name: 'Red' });
  const white = await call('POST', '/api/master-data-post', { type: 'color', name: 'White' });
  const black = await call('POST', '/api/master-data-post', { type: 'color', name: 'Black' });
  const brand = await call('POST', '/api/master-data-post', { type: 'brand', name: 'Master' });
  const sonex = await call('POST', '/api/master-data-post', { type: 'brand', name: 'Sonex' });
  const taps = await call('POST', '/api/master-data-post', { type: 'pCat', name: 'Taps & Mixers' });
  const pipes = await call('POST', '/api/master-data-post', { type: 'pCat', name: 'Pipes' });

  const P = [];
  const mk = async (b) => { const p = await call('POST', '/api/products', b); P.push(p); return p; };
  await mk({ productName: 'Basin Mixer', productCode: '1001', barCode: '890100', colorId: white.id, brandId: brand.id, pCatId: taps.id, pcsPerCarton: 12, costPrice: 1800, retailPrice: 2500, wholeSalePrice: 2300, cartonRetailPrice: 29000 });
  await mk({ productName: 'Basin Mixer', productCode: '1002', barCode: '890101', colorId: black.id, brandId: brand.id, pCatId: taps.id, pcsPerCarton: 12, costPrice: 1900, retailPrice: 2700, wholeSalePrice: 2450, cartonRetailPrice: 31000 });
  await mk({ productName: 'Shower Set', productCode: '1003', barCode: '890102', colorId: red.id, brandId: sonex.id, pCatId: taps.id, pcsPerCarton: 6, costPrice: 3500, retailPrice: 4800 });
  await mk({ productName: 'PVC Pipe 1 inch', productCode: '1004', barCode: '890103', brandId: sonex.id, pCatId: pipes.id, pcsPerCarton: 20, costPrice: 220, retailPrice: 320 });
  await mk({ productName: 'Angle Valve 1/2"', productCode: '1005', barCode: '890104', colorId: white.id, pCatId: taps.id, costPrice: 350, retailPrice: 550 });

  const c1 = await call('POST', '/api/customers', { custName: 'Ahmed Builders', phone: '0321-5551234', address: 'DHA Phase 5', openingBalance: 15000, creditLimit: 200000 });
  const c2 = await call('POST', '/api/customers', { custName: 'Bilal Plumbing Works', phone: '0333-7778899', openingBalance: 0 });
  const v1 = await call('POST', '/api/vendors', { companyName: 'Master Sanitary Factory', phone: '042-3555000', openingBalance: 50000 });
  await call('POST', '/api/vendors', { companyName: 'Sonex Distributors', phone: '042-3666111' });

  await call('POST', '/api/purchases', {
    vendorId: v1.id, vendorInvoiceNo: 'MSF-2231',
    items: [
      { productId: P[0].id, quantity: 4, unitType: 'CARTON', costPrice: 21600 },
      { productId: P[1].id, quantity: 2, unitType: 'CARTON', costPrice: 22800 },
      { productId: P[2].id, quantity: 12, costPrice: 3500 },
      { productId: P[3].id, quantity: 5, unitType: 'CARTON', costPrice: 4400 },
      { productId: P[4].id, quantity: 60, costPrice: 350 },
    ],
    billDiscount: 1000, expenseAmount: 1500, cashPaid: 100000,
  });
  await call('POST', '/api/sales', { items: [{ productId: P[0].id, quantity: 2, unitPrice: 2500 }, { productId: P[4].id, quantity: 4, unitPrice: 550 }], paymentMethod: 'Cash', paymentReceived: 8000 });
  await call('POST', '/api/sales', {
    customerId: c1.id,
    items: [{ productId: P[1].id, quantity: 1, unitType: 'CARTON', unitPrice: 31000 }, { productId: P[2].id, quantity: 2, unitPrice: 4800, discPercent: 5 }],
    billDiscount: 500, deliveryCharges: 800, paymentMethod: 'Credit / Unpaid', paymentReceived: 20000,
  });
  await call('POST', '/api/sales', { customerId: c2.id, items: [{ productId: P[3].id, quantity: 10, unitPrice: 320 }], paymentMethod: 'Cash', paymentReceived: 3200 });
  const post = await call('POST', '/api/hr/posts', { title: 'Salesman' });
  await call('POST', '/api/hr/employees', { name: 'Cashier One', postRecId: post.id, username: 'cashier1', password: 'admin123', permissions: ['pos', 'sales'] });
  console.log('seeded store', store.id);
}
main().catch(e => { console.error(e); process.exit(1); }).finally(() => prisma.$disconnect());
