/**
 * FULL BUSINESS FLOW — end-to-end test of the whole back office, run through
 * the real API exactly as the screens call it.
 *
 * One store goes through a complete trading cycle: master data, products,
 * customers, vendors, purchases (create / edit / return / cancel), sales
 * (walk-in / credit / edit / return / cancel), payments, bookings, damaged
 * stock, payroll and expenses. After every step the test checks the
 * "checks and balances":
 *   - stock of every product (in pieces, carton-aware)
 *   - every customer and vendor balance
 *   - every ledger entry balances (debits == credits)
 *   - statements, reports and the balance sheet agree with the ledger
 * It also checks that a second store can never see or change this store's
 * data, and that the Super Admin cannot enter store data.
 */
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { PrismaClient } from '@prisma/client';
import app from '../app';

const prisma = new PrismaClient();
const JWT_SECRET = process.env.JWT_SECRET || 'wholesale_pos_super_secret_jwt_key_2026';

let storeId: number;
let otherStoreId: number;
let admin: string;       // store admin
let cashier: string;     // employee with bill-editing permission
let otherAdmin: string;  // admin of a different store
let superAdmin: string;

const ids: Record<string, number> = {};

const api = (token: string) => ({
  get: (url: string) => request(app).get(url).set('Authorization', `Bearer ${token}`),
  post: (url: string, body: any = {}) => request(app).post(url).set('Authorization', `Bearer ${token}`).send(body),
  put: (url: string, body: any = {}) => request(app).put(url).set('Authorization', `Bearer ${token}`).send(body),
  patch: (url: string, body: any = {}) => request(app).patch(url).set('Authorization', `Bearer ${token}`).send(body),
  del: (url: string, body: any = {}) => request(app).delete(url).set('Authorization', `Bearer ${token}`).send(body),
});

const money = (n: number) => Math.round(n * 100) / 100;

async function stock(productId: number) {
  return (await prisma.productRec.findUnique({ where: { id: productId } }))!.currentStock;
}
async function customerBalance(id: number) {
  const res = await api(admin).get('/api/customers');
  return money(res.body.find((c: any) => c.id === id).liveBalance);
}
async function vendorBalance(id: number) {
  const res = await api(admin).get('/api/vendors');
  return money(res.body.find((v: any) => v.id === id).liveBalance);
}
/** Balance of a system account (e.g. Cash in Till) from the ledger: debits - credits. */
async function headBalance(name: string) {
  const heads = await prisma.finHead.findMany({ where: { name, customerRecId: null, sellerRecId: null } });
  const dtls = await prisma.cashFlowDTL.findMany({
    where: { finHeadId: { in: heads.map(h => h.id) }, cashFlowMain: { companyId: storeId } }
  });
  return money(dtls.reduce((s, d) => s + (d.transactionType === 'DR' ? d.amount : -d.amount), 0));
}
/** Every journal entry of the store must balance. */
async function assertLedgerBalanced() {
  const mains = await prisma.cashFlowMAIN.findMany({ where: { companyId: storeId }, include: { details: true } });
  for (const m of mains) {
    const dr = m.details.filter(d => d.transactionType === 'DR').reduce((s, d) => s + d.amount, 0);
    const cr = m.details.filter(d => d.transactionType === 'CR').reduce((s, d) => s + d.amount, 0);
    if (Math.abs(dr - cr) > 0.01) throw new Error(`Unbalanced entry #${m.id} "${m.description}": DR ${dr} CR ${cr}`);
  }
}

beforeAll(async () => {
  const stamp = Date.now();
  const store = await prisma.company.create({ data: { name: `Flow Store ${stamp}` } });
  const other = await prisma.company.create({ data: { name: `Other Store ${stamp}` } });
  storeId = store.id;
  otherStoreId = other.id;

  const a = await prisma.employeeRec.create({ data: { name: 'Flow Admin', username: `flow_admin_${stamp}`, role: 'ADMIN', isAdmin: true, companyId: storeId } });
  const c = await prisma.employeeRec.create({ data: { name: 'Flow Cashier', username: `flow_cashier_${stamp}`, role: 'EMPLOYEE', companyId: storeId } });
  await prisma.userPermission.create({ data: { employeeRecId: c.id, userLoginId: c.id, pageRoute: 'allow-bill-editing', isAllowed: true } });
  const o = await prisma.employeeRec.create({ data: { name: 'Other Admin', username: `other_admin_${stamp}`, role: 'ADMIN', isAdmin: true, companyId: otherStoreId } });
  const s = await prisma.employeeRec.create({ data: { name: 'Supplier', username: `super_${stamp}`, role: 'SUPER_ADMIN' } });

  admin = jwt.sign({ id: a.id, name: a.name, username: a.username, role: 'ADMIN', isAdmin: true, companyId: storeId }, JWT_SECRET);
  cashier = jwt.sign({ id: c.id, name: c.name, username: c.username, role: 'EMPLOYEE', isAdmin: false, companyId: storeId }, JWT_SECRET);
  otherAdmin = jwt.sign({ id: o.id, name: o.name, username: o.username, role: 'ADMIN', isAdmin: true, companyId: otherStoreId }, JWT_SECRET);
  superAdmin = jwt.sign({ id: s.id, name: s.name, username: s.username, role: 'SUPER_ADMIN', isAdmin: true, companyId: null }, JWT_SECRET);
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe('1. Master data (brand, colour, category)', () => {
  it('creates, renames and deletes list items for this store only', async () => {
    const brand = await api(admin).post('/api/master-data-post', { type: 'brand', name: 'Master' });
    expect(brand.status).toBe(201);
    ids.brand = brand.body.id;

    const red = await api(admin).post('/api/master-data-post', { type: 'color', name: 'Red' });
    expect(red.status).toBe(201);
    ids.red = red.body.id;
    const again = await api(admin).post('/api/master-data-post', { type: 'color', name: 'Red' });
    expect(again.body.id).toBe(ids.red); // re-adding a colour reuses it

    const white = await api(admin).post('/api/master-data-post', { type: 'color', name: 'Whit' });
    ids.white = white.body.id;
    expect((await api(admin).put(`/api/master-data-post/color/${ids.white}`, { name: 'White' })).status).toBe(200);

    const cat = await api(admin).post('/api/master-data-post', { type: 'pCat', name: 'Taps' });
    expect(cat.status).toBe(201);
    ids.cat = cat.body.id;

    const md = await api(admin).get('/api/master-data');
    expect(md.body.colors.map((c: any) => c.name).sort()).toEqual(['Red', 'White']);
    expect(md.body.brands.map((b: any) => b.name)).toContain('Master');

    // Another store cannot see or rename this store's colour.
    const otherMd = await api(otherAdmin).get('/api/master-data');
    expect(otherMd.body.colors).toHaveLength(0);
    expect((await api(otherAdmin).put(`/api/master-data-post/color/${ids.red}`, { name: 'Hacked' })).status).toBe(404);
  });
});

describe('2. Products (with colour)', () => {
  it('validates and creates products; the list shows them straight away', async () => {
    expect((await api(admin).post('/api/products', { productName: '' })).status).toBe(400);

    const a = await api(admin).post('/api/products', {
      productName: 'Basin Mixer', productCode: 'BM-1', barCode: '111', colorId: ids.red, brandId: ids.brand, pCatId: ids.cat,
      pcsPerCarton: 12, costPrice: 90, retailPrice: 150, cartonRetailPrice: 1700, currentStock: 0
    });
    expect(a.status).toBe(201);
    ids.A = a.body.id;
    expect(a.body.colorId).toBe(ids.red);

    // Same item in another colour is its own product.
    const aWhite = await api(admin).post('/api/products', {
      productName: 'Basin Mixer', productCode: 'BM-2', barCode: '112', colorId: ids.white, pcsPerCarton: 12, costPrice: 90, retailPrice: 150
    });
    expect(aWhite.status).toBe(201);
    ids.Awhite = aWhite.body.id;

    const dup = await api(admin).post('/api/products', { productName: 'Dup', barCode: '111' });
    expect(dup.status).toBe(409);
    expect(dup.body.error).toMatch(/Barcode "111"/);

    const b = await api(admin).post('/api/products', { productName: 'Angle Valve', productCode: 'AV-1', costPrice: 40, retailPrice: 80 });
    ids.B = b.body.id;

    const list = await api(admin).get('/api/products');
    const names = list.body.map((p: any) => `${p.productName}|${p.color?.name || ''}`);
    expect(names).toEqual(expect.arrayContaining(['Basin Mixer|Red', 'Basin Mixer|White', 'Angle Valve|']));

    const edit = await api(admin).put(`/api/products/${ids.B}`, { productName: 'Angle Valve 1/2"' });
    expect(edit.status).toBe(200);

    // A product with no history can be deleted.
    expect((await api(admin).del(`/api/products/${ids.Awhite}`)).status).toBe(200);

    // Other store sees none of them.
    expect((await api(otherAdmin).get('/api/products')).body).toHaveLength(0);
  });
});

describe('3. Customers and vendors', () => {
  it('creates customers from every kind of form (including the quick-add box)', async () => {
    const quick = await api(cashier).post('/api/customers', { name: 'Walk Quick', phone: '0300', initialBalance: 0 });
    expect(quick.status).toBe(201);
    expect(quick.body.custName).toBe('Walk Quick');

    expect((await api(admin).post('/api/customers', { custName: '  ' })).status).toBe(400);

    const c1 = await api(admin).post('/api/customers', { custName: 'Ahmed Traders', openingBalance: 1000, creditLimit: 50000 });
    expect(c1.status).toBe(201);
    ids.C1 = c1.body.id;
    expect(await customerBalance(ids.C1)).toBe(1000);

    const edit = await api(admin).put(`/api/customers/${ids.C1}`, { custName: 'Ahmed Traders & Co', openingBalance: 1000, creditLimit: 50000 });
    expect(edit.status).toBe(200);
    expect(edit.body.custName).toBe('Ahmed Traders & Co');

    expect((await api(otherAdmin).put(`/api/customers/${ids.C1}`, { custName: 'x' })).status).toBe(404);
  });

  it('creates and edits a vendor', async () => {
    const v = await api(admin).post('/api/vendors', { companyName: 'Sonex Supplies', openingBalance: 0 });
    expect(v.status).toBe(201);
    ids.V = v.body.id;
    expect((await api(admin).post('/api/vendors', { companyName: '' })).status).toBe(400);
    expect((await api(admin).put(`/api/vendors/${ids.V}`, { companyName: 'Sonex Supplies Ltd' })).status).toBe(200);
  });
});

describe('4. Purchases', () => {
  it('buys cartons and pieces: stock in pieces, vendor owed the unpaid part, cost updated', async () => {
    const res = await api(admin).post('/api/purchases', {
      vendorId: ids.V,
      vendorInvoiceNo: 'SX-889',
      items: [
        { productId: ids.A, quantity: 5, unitType: 'CARTON', costPrice: 1200 },
        { productId: ids.B, quantity: 20, unitType: 'PIECE', costPrice: 50 },
      ],
      billDiscount: 100,
      expenseAmount: 200,
      cashPaid: 3000,
    });
    expect(res.status).toBe(201);
    ids.P1 = res.body.id;
    expect(res.body.invoiceNumber).toBe('PO-1');
    expect(res.body.totalAmount).toBe(7100); // 6000 + 1000 - 100 + 200
    expect(await stock(ids.A)).toBe(60);
    expect(await stock(ids.B)).toBe(20);
    expect(await vendorBalance(ids.V)).toBe(4100);
    const a = await prisma.productRec.findUnique({ where: { id: ids.A } });
    expect(a!.costPrice).toBe(100);        // 6000 / 60 pcs
    expect(a!.cartonCostPrice).toBe(1200);
    await assertLedgerBalanced();
  });

  it('edits the purchase: stock and vendor balance follow the new bill exactly', async () => {
    const res = await api(cashier).put(`/api/purchases/${ids.P1}`, {
      items: [
        { productId: ids.A, quantity: 5, unitType: 'CARTON', costPrice: 1200 },
        { productId: ids.B, quantity: 30, unitType: 'PIECE', costPrice: 50 },
      ],
      billDiscount: 100,
    });
    expect(res.status).toBe(200);
    expect(res.body.totalAmount).toBe(7600);
    expect(await stock(ids.A)).toBe(60);
    expect(await stock(ids.B)).toBe(30);
    expect(await vendorBalance(ids.V)).toBe(4600); // paid 3000 is kept
    await assertLedgerBalanced();
  });

  it('can be opened by its PO number', async () => {
    const res = await api(admin).get('/api/purchases/PO-1');
    expect(res.status).toBe(200);
    expect(res.body.details).toHaveLength(2);
    expect((await api(otherAdmin).get('/api/purchases/PO-1')).status).toBe(404);
  });
});

describe('5. Sales', () => {
  it('walk-in cash sale with change: only the bill amount goes into the till', async () => {
    const cashBefore = await headBalance('Cash in Till');
    const res = await api(cashier).post('/api/sales', {
      items: [
        { productId: ids.A, quantity: 2, unitType: 'PIECE', unitPrice: 150 },
        { productId: ids.A, quantity: 1, unitType: 'CARTON', unitPrice: 1700 },
      ],
      paymentMethod: 'Cash',
      paymentReceived: 2500,
    });
    expect(res.status).toBe(201);
    ids.S1 = res.body.id;
    expect(res.body.invoiceNumber).toBe('INV-1');
    expect(res.body.totalAmount).toBe(2000);
    expect(res.body.changeDue).toBe(500);
    expect(await stock(ids.A)).toBe(46); // 60 - 2 - 12
    expect(await headBalance('Cash in Till')).toBe(money(cashBefore + 2000));
    await assertLedgerBalanced();
  });

  it('refuses to oversell', async () => {
    const res = await api(cashier).post('/api/sales', { items: [{ productId: ids.B, quantity: 999, unitPrice: 80 }], paymentMethod: 'Cash' });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/Not enough stock/);
  });

  it('credit sale with discounts and charges: customer billed the full total, minus what was paid', async () => {
    const res = await api(cashier).post('/api/sales', {
      customerId: ids.C1,
      items: [{ productId: ids.B, quantity: 10, unitPrice: 80, discPercent: 10 }],
      billDiscount: 20,
      deliveryCharges: 100,
      labourCharges: 50,
      expenseAmount: 30,
      paymentMethod: 'Credit / Unpaid',
      paymentReceived: 300,
    });
    expect(res.status).toBe(201);
    ids.S2 = res.body.id;
    expect(res.body.totalAmount).toBe(880); // 720 - 20 + 100 + 50 + 30
    expect(res.body.balanceDue).toBe(580);
    expect(await stock(ids.B)).toBe(20);
    expect(await customerBalance(ids.C1)).toBe(1580); // 1000 opening + 880 - 300
    await assertLedgerBalanced();
  });

  it('edits the credit sale: stock, bill, customer balance and ledger all follow', async () => {
    const res = await api(cashier).put(`/api/sales/${ids.S2}`, {
      items: [{ productId: ids.B, quantity: 5, unitPrice: 80, discPercent: 10 }],
      billDiscount: 20,
    });
    expect(res.status).toBe(200);
    expect(res.body.totalAmount).toBe(520); // 360 - 20 + 180 charges kept
    expect(await stock(ids.B)).toBe(25);
    expect(await customerBalance(ids.C1)).toBe(1220);
    expect(res.body.historyLogs.length).toBe(1);
    await assertLedgerBalanced();
  });

  it('looks up an invoice by its number with carton info', async () => {
    const res = await api(admin).get('/api/sales/lookup/INV-1');
    expect(res.status).toBe(200);
    expect(res.body.details.map((d: any) => d.unitType).sort()).toEqual(['CARTON', 'PIECE']);
  });
});

describe('6. Customer payments', () => {
  it('receives payments on account and against an invoice', async () => {
    const r1 = await api(admin).post('/api/dues/customer/payment', { customerId: ids.C1, amount: 100, paymentMethod: 'Cash' });
    expect(r1.status).toBe(201);
    expect(await customerBalance(ids.C1)).toBe(1120);

    const r2 = await api(admin).post('/api/payments/receive', { saleId: ids.S2, amount: 20 });
    expect(r2.status).toBe(201);
    expect(await customerBalance(ids.C1)).toBe(1100);
    const sale = await prisma.saleMain.findUnique({ where: { id: ids.S2 } });
    expect(sale!.paymentReceived).toBe(320);

    expect((await api(admin).post('/api/dues/customer/payment', { customerId: ids.C1, amount: 0 })).status).toBe(400);
    expect((await api(otherAdmin).post('/api/dues/customer/payment', { customerId: ids.C1, amount: 10 })).status).toBe(400);
    await assertLedgerBalanced();
  });
});

describe('7. Returns', () => {
  it('sales return against a bill: refund priced from the bill, charges kept, stock back', async () => {
    const res = await api(cashier).post('/api/returns/sales', {
      saleMainId: ids.S2,
      items: [{ productRecId: ids.B, qty: 2 }],
      cashReturned: 0,
    });
    expect(res.status).toBe(201);
    expect(res.body.settlement.totalRefund).toBe(136); // 72/pc x 2, less its share of the bill discount
    expect(await stock(ids.B)).toBe(27);
    expect(await customerBalance(ids.C1)).toBe(964);
    const sale = await prisma.saleMain.findUnique({ where: { id: ids.S2 } });
    expect(sale!.totalAmount).toBe(384);
    expect(sale!.deliveryCharges).toBe(100);

    // Cannot return more than is left on the bill.
    const tooMany = await api(cashier).post('/api/returns/sales', { saleMainId: ids.S2, items: [{ productRecId: ids.B, qty: 50 }] });
    expect(tooMany.status).toBe(400);

    // A bill with returns can no longer be edited or cancelled.
    expect((await api(cashier).put(`/api/sales/${ids.S2}`, { items: [{ productId: ids.B, quantity: 1, unitPrice: 80 }] })).status).toBe(400);
    expect((await api(cashier).del(`/api/sales/${ids.S2}`)).status).toBe(400);
    await assertLedgerBalanced();
  });

  it('quick damaged return goes to quarantine; write-off, undo and restock work', async () => {
    const res = await api(admin).post('/api/returns', { productId: ids.A, quantity: 1, condition: 'DAMAGED', refundAmount: 150 });
    expect(res.status).toBe(201);
    expect(await stock(ids.A)).toBe(46); // damaged items do not go back on the shelf

    const list = await api(admin).get('/api/wastage');
    expect(list.status).toBe(200);
    const item = list.body.find((d: any) => d.productRecId === ids.A);
    expect(item.product.productName).toBe('Basin Mixer');

    expect((await api(admin).put(`/api/wastage/resolve/${item.id}`, { status: 'WRITTEN_OFF' })).status).toBe(200);
    expect((await api(admin).put(`/api/wastage/revert/${item.id}`)).status).toBe(200);
    expect((await api(admin).put(`/api/wastage/resolve/${item.id}`, { status: 'RESTOCKED' })).status).toBe(200);
    expect(await stock(ids.A)).toBe(47);
    expect((await api(otherAdmin).get('/api/wastage')).body).toHaveLength(0);
    await assertLedgerBalanced();
  });

  it('purchase return against a bill reduces stock and what we owe the vendor', async () => {
    const res = await api(cashier).post('/api/returns/purchases', {
      purMainId: ids.P1,
      items: [{ productRecId: ids.A, qty: 1, unitType: 'CARTON' }],
      cashReceivedFromVendor: 0,
    });
    expect(res.status).toBe(201);
    expect(res.body.settlement.totalRefund).toBe(1184); // 1200 less its share of the 100 bill discount
    expect(await stock(ids.A)).toBe(35);
    expect(await vendorBalance(ids.V)).toBe(3416);
    expect((await api(cashier).put(`/api/purchases/${ids.P1}`, { items: [{ productId: ids.B, quantity: 1, costPrice: 1 }] })).status).toBe(400);
    await assertLedgerBalanced();
  });
});

describe('8. Cancelling bills', () => {
  it('cancels a sale: stock back, cash entry removed, copy kept', async () => {
    const cashBefore = await headBalance('Cash in Till');
    const res = await api(cashier).del(`/api/sales/${ids.S1}`, { reason: 'Customer changed mind' });
    expect(res.status).toBe(200);
    expect(await stock(ids.A)).toBe(49);
    expect(await headBalance('Cash in Till')).toBe(money(cashBefore - 2000));
    expect(await prisma.saleMain.findUnique({ where: { id: ids.S1 } })).toBeNull();
    const copy = await prisma.cancelledDocument.findFirst({ where: { companyId: storeId, docType: 'SALE' } });
    expect(copy?.docNumber).toBe('INV-1');
    await assertLedgerBalanced();
  });

  it('cancels a purchase: stock out, vendor balance back', async () => {
    const p = await api(admin).post('/api/purchases', { vendorId: ids.V, items: [{ productId: ids.B, quantity: 10, costPrice: 50 }] });
    expect(p.status).toBe(201);
    expect(await vendorBalance(ids.V)).toBe(3916);
    expect(await stock(ids.B)).toBe(37);
    expect((await api(admin).del(`/api/purchases/${p.body.id}`)).status).toBe(200);
    expect(await vendorBalance(ids.V)).toBe(3416);
    expect(await stock(ids.B)).toBe(27);
    await assertLedgerBalanced();
  });

  it('a cashier without bill-editing permission cannot cancel', async () => {
    const plain = await prisma.employeeRec.create({ data: { name: 'Plain', companyId: storeId } });
    const t = jwt.sign({ id: plain.id, role: 'EMPLOYEE', isAdmin: false, companyId: storeId }, JWT_SECRET);
    expect((await api(t).del(`/api/purchases/${ids.P1}`)).status).toBe(403);
  });
});

describe('9. Vendor payments', () => {
  it('pays a vendor from the dues screen and the payments screen', async () => {
    expect((await api(admin).post('/api/dues/vendor/payment', { vendorId: ids.V, amount: 416 })).status).toBe(201);
    expect((await api(admin).post('/api/payments/pay', { vendorId: ids.V, amount: 1000 })).status).toBe(201);
    expect(await vendorBalance(ids.V)).toBe(2000);
    await assertLedgerBalanced();
  });
});

describe('10. Order booking', () => {
  it('books with an advance, then delivers it as a real sale', async () => {
    const res = await api(cashier).post('/api/bookings', {
      customerId: ids.C1,
      items: [{ productId: ids.A, quantity: 3, unitPrice: 150 }],
      advancePayment: 100,
    });
    expect(res.status).toBe(201);
    ids.BK = res.body.id;
    expect(res.body.total).toBe(450);
    expect(await customerBalance(ids.C1)).toBe(864); // advance credited at once
    expect(await stock(ids.A)).toBe(49);            // booking alone does not move stock

    const f = await api(cashier).post(`/api/bookings/${ids.BK}/fulfill`);
    expect(f.status).toBe(200);
    expect(f.body.totalAmount).toBe(450);
    expect(await stock(ids.A)).toBe(46);
    expect(await customerBalance(ids.C1)).toBe(1314);
    expect((await api(cashier).post(`/api/bookings/${ids.BK}/fulfill`)).status).toBe(400);
    await assertLedgerBalanced();
  });

  it('cancelling an open booking refunds its advance', async () => {
    const res = await api(cashier).post('/api/bookings', { customerId: ids.C1, items: [{ productId: ids.B, quantity: 1, unitPrice: 80 }], advancePayment: 50 });
    expect(await customerBalance(ids.C1)).toBe(1264);
    expect((await api(cashier).post(`/api/bookings/${res.body.id}/cancel`)).status).toBe(200);
    expect(await customerBalance(ids.C1)).toBe(1314);
  });
});

describe('11. Employees and payroll', () => {
  it('creates staff, pays an advance and a salary that clears it, then undoes both', async () => {
    const post = await api(admin).post('/api/hr/posts', { title: 'Salesman' });
    expect(post.status).toBe(201);
    expect((await api(admin).post('/api/hr/employees', { name: '', postRecId: post.body.id })).status).toBe(400);
    const emp = await api(admin).post('/api/hr/employees', { name: 'Bilal', postRecId: post.body.id, baseSalary: 30000 });
    expect(emp.status).toBe(201);
    ids.E = emp.body.id;

    const adv = await api(admin).post(`/api/hr/employees/${ids.E}/advance`, { amount: 1000 });
    expect(adv.status).toBe(201);
    expect(await headBalance('Employee Receivable')).toBe(1000);

    const sal = await api(admin).post(`/api/hr/employees/${ids.E}/salary`, { salaryAmount: 30000, deduction: 1500, month: 11, year: 2026 });
    expect(sal.status).toBe(201);
    expect(sal.body.netAmount).toBe(28500);
    expect(sal.body.expenseAmount).toBe(29500); // the 500 absence deduction lowers the cost; the advance does not
    expect(await headBalance('Employee Receivable')).toBe(0);
    await assertLedgerBalanced();

    const payroll = await api(admin).get('/api/reports/payroll?month=11&year=2026');
    expect(payroll.status).toBe(200);
    expect(payroll.body.employees.find((e: any) => e.id === ids.E).netSalary).toBe(28500);

    // Undo: the advance becomes pending again, then can be deleted.
    expect((await api(admin).del(`/api/hr/salary/${sal.body.id}`)).status).toBe(200);
    expect(await headBalance('Employee Receivable')).toBe(1000);
    expect((await api(admin).del(`/api/hr/advance/${adv.body.id}`)).status).toBe(200);
    expect(await headBalance('Employee Receivable')).toBe(0);
  });

  it('never deletes the store admin; staff with history are deactivated', async () => {
    const me = await prisma.employeeRec.findFirst({ where: { companyId: storeId, role: 'ADMIN' } });
    const res = await api(admin).del('/api/hr/employees/bulk', { ids: [me!.id] });
    expect(res.body.deletedCount).toBe(0);
    expect(await prisma.employeeRec.findUnique({ where: { id: me!.id } })).not.toBeNull();
  });
});

describe('12. Expenses', () => {
  it('logs an expense from the till and deletes it again', async () => {
    const head = await api(admin).post('/api/finance/heads', { name: `Utilities ${Date.now()}`, headType: 'Expense' });
    expect(head.status).toBe(201);
    const cashBefore = await headBalance('Cash in Till');
    const res = await api(admin).post('/api/reports/assets-expenses', { spentOn: 'Electricity bill', amount: 500, financialHeadId: head.body.id, type: 'EXPENSE' });
    expect(res.status).toBe(201);
    expect(await headBalance('Cash in Till')).toBe(money(cashBefore - 500));
    const list = await api(admin).get('/api/reports/assets-expenses');
    expect(list.body.records.some((r: any) => r.id === res.body.id)).toBe(true);
    expect((await api(admin).del(`/api/reports/assets-expenses/${res.body.id}`)).status).toBe(200);
    expect(await headBalance('Cash in Till')).toBe(cashBefore);
  });
});

describe('13. Checks and balances across the whole system', () => {
  it('final stock is exactly right', async () => {
    expect(await stock(ids.A)).toBe(46);
    expect(await stock(ids.B)).toBe(27);
  });

  it('every ledger entry balances and the books sum to zero', async () => {
    await assertLedgerBalanced();
    const all = await prisma.cashFlowDTL.findMany({ where: { cashFlowMain: { companyId: storeId } } });
    const net = all.reduce((s, d) => s + (d.transactionType === 'DR' ? d.amount : -d.amount), 0);
    expect(Math.abs(net)).toBeLessThan(0.01);
  });

  it('the till holds exactly the cash that moved', async () => {
    // P1 paid -3000, S2 paid +300, payments +100 +20, quick refund -150,
    // vendor payments -416 -1000, booking advance +100.
    // (S1 +2000 was cancelled; salary/advance/expense were undone.)
    expect(await headBalance('Cash in Till')).toBe(-4046);
  });

  it('customer balance agrees across customer list, statement and finance screen', async () => {
    const live = await customerBalance(ids.C1);
    expect(live).toBe(1314);
    const st = await api(admin).get(`/api/reports/statement?accountType=CUSTOMER&id=${ids.C1}`);
    expect(st.status).toBe(200);
    expect(money(st.body.closingBalance)).toBe(live);
    const fin = await api(admin).get('/api/finance/balances/customers');
    expect(money(fin.body.find((c: any) => c.id === ids.C1).balance)).toBe(live);
    const dues = await api(admin).get(`/api/dues/customer/${ids.C1}/history`);
    expect(dues.status).toBe(200);
  });

  it('vendor balance agrees across vendor list, statement and finance screen', async () => {
    const live = await vendorBalance(ids.V);
    const st = await api(admin).get(`/api/reports/statement?accountType=VENDOR&id=${ids.V}`);
    expect(money(st.body.closingBalance)).toBe(live);
    const fin = await api(admin).get('/api/finance/balances/vendors');
    expect(money(fin.body.find((v: any) => v.id === ids.V).balance)).toBe(live);
  });

  it('profit & loss uses real revenue and carton-aware cost', async () => {
    const pl = await api(admin).get('/api/reports/profit-loss');
    expect(pl.status).toBe(200);
    // Sales: S2 after return 384 + booking sale 450; minus the quick (no bill) return 150.
    expect(money(pl.body.summary.totalSalesRevenue)).toBe(684);
    // Cost: 3 pcs B @50 + 3 pcs A @100 (damaged quick return adds no stock back).
    expect(money(pl.body.summary.totalCOGS)).toBe(450);
  });

  it('balance sheet cash comes from the ledger (no made-up minimum)', async () => {
    const bs = await api(admin).get('/api/reports/balance-sheet');
    expect(bs.status).toBe(200);
    expect(money(bs.body.assets.cashAndBank)).toBe(-4046);
    expect(money(bs.body.assets.inventoryValuation)).toBe(46 * 100 + 27 * 50);
    expect(money(bs.body.liabilities.accountsPayable)).toBe(2000);
  });

  it('sales ledger (bill register) agrees with the customer balance', async () => {
    const res = await api(admin).get('/api/sales/master-ledger');
    expect(res.status).toBe(200);
    const rows = res.body.filter((r: any) => r.customerId === ids.C1);
    const bal = money(rows.reduce((s: number, r: any) => s + r.debit - r.credit, 0));
    expect(bal).toBe(await customerBalance(ids.C1));
  });

  it('balance sheet "as of today" (date only) includes today\'s cash', async () => {
    const d = new Date();
    const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const bs = await api(admin).get(`/api/reports/balance-sheet?asOfDate=${today}`);
    expect(money(bs.body.assets.cashAndBank)).toBe(-4046);
  });

  it('money can only be received into a cash/bank account', async () => {
    const list = await api(admin).get('/api/finance/cash-accounts');
    expect(list.status).toBe(200);
    expect(list.body[0].name).toBe('Cash in Till');
    expect(list.body.some((h: any) => /payable|receivable/i.test(h.name))).toBe(false);

    // A sale that names "Accounts Payable" as the cash account still books the cash in the till.
    await api(admin).get('/api/finance/heads'); // creates the default chart of accounts
    const ap = await prisma.finHead.findFirst({ where: { name: 'Accounts Payable' } });
    const before = await headBalance('Cash in Till');
    const sale = await api(cashier).post('/api/sales', { items: [{ productId: ids.B, quantity: 1, unitPrice: 80 }], paymentMethod: 'Cash', finHeadId: ap!.id });
    expect(sale.status).toBe(201);
    expect(await headBalance('Cash in Till')).toBe(money(before + 80));
    expect((await api(cashier).del(`/api/sales/${sale.body.id}`)).status).toBe(200);
    expect(await headBalance('Cash in Till')).toBe(before);
  });

  it('every report and dashboard screen loads', async () => {
    const urls = [
      '/api/reports/sales', '/api/reports/purchases', '/api/reports/inventory', '/api/reports/financials',
      '/api/reports/customers', '/api/reports/vendors', '/api/reports/returns', '/api/reports/profit-loss?groupBy=customer',
      '/api/reports/profit-loss?groupBy=vendor', '/api/dashboard/summary', '/api/analytics/kpis', '/api/analytics/top-products',
      '/api/analytics/sales-deep', '/api/analytics/revenue-expense-30d', '/api/receipts/search', '/api/sales', '/api/purchases',
      '/api/inventory', '/api/payments/pending', '/api/finance/heads', '/api/finance/ledger', `/api/ledger/customer/${ids.C1}`,
      `/api/ledger/vendor/${ids.V}`, '/api/bookings', '/api/hr/employees', '/api/estimates', '/api/settings',
    ];
    for (const url of urls) {
      const res = await api(admin).get(url);
      if (res.status !== 200) throw new Error(`${url} -> ${res.status} ${JSON.stringify(res.body).slice(0, 200)}`);
    }
  });
});

describe('14. Store isolation and Super Admin scope', () => {
  it('another store sees none of this store\'s records', async () => {
    for (const url of ['/api/customers', '/api/vendors', '/api/sales', '/api/purchases', '/api/bookings', '/api/hr/employees']) {
      const res = await api(otherAdmin).get(url);
      expect(res.status).toBe(200);
      // Nothing from the first store (the other store may have its own admin).
      expect(res.body.filter((r: any) => r.companyId === storeId)).toHaveLength(0);
    }
    const pl = await api(otherAdmin).get('/api/reports/profit-loss');
    expect(pl.body.summary.totalSalesRevenue).toBe(0);
    expect((await api(otherAdmin).del(`/api/sales/${ids.S2}`)).status).toBe(404);
  });

  it('backups: a store admin is refused when the installation holds several stores', async () => {
    // This test database holds many stores, so a store admin must not be able
    // to list or download the (whole-database) backups. The Super Admin can.
    expect((await api(admin).get('/api/backup/list')).status).toBe(403);
    expect((await api(superAdmin).get('/api/backup/list')).status).toBe(200);
  });

  it('the Super Admin cannot enter store data but can manage stores', async () => {
    expect((await api(superAdmin).post('/api/products', { productName: 'x' })).status).toBe(403);
    expect((await api(superAdmin).post('/api/customers', { custName: 'x' })).status).toBe(403);
    expect((await api(superAdmin).get('/api/sales')).status).toBe(403);
    expect((await api(superAdmin).get('/api/super-admin/companies')).status).toBe(200);
  });
});

describe('15. Print settings', () => {
  it('a cashier can switch Auto Print; only an admin can change the page size', async () => {
    const on = await api(cashier).patch('/api/settings', { autoPrint: true });
    expect(on.status).toBe(200);
    expect(on.body.autoPrint).toBe(true);
    expect((await api(cashier).patch('/api/settings', { receiptPageSize: 'A4' })).status).toBe(403);
    expect((await api(admin).patch('/api/settings', { receiptPageSize: 'Tabloid' })).status).toBe(400);
    const a5 = await api(admin).patch('/api/settings', { receiptPageSize: 'A5' });
    expect(a5.body.receiptPageSize).toBe('A5');
    // Other store's settings untouched.
    expect((await api(otherAdmin).get('/api/settings')).body.autoPrint).toBe(false);
  });
});
