// Checks the upgraded client database through the NEW code's API, then edits
// and cancels the bills the OLD version made.
const [base, backendDir, dbFile] = process.argv.slice(2);
const { PrismaClient } = require(require.resolve('@prisma/client', { paths: [backendDir] }));
const prisma = new PrismaClient({ datasources: { db: { url: 'file:' + dbFile } } });
const j = async (method, url, token, body) => {
  const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const d = await r.json().catch(() => ({}));
  return { status: r.status, body: d };
};
const results = [];
const check = (name, ok, detail) => { results.push(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail !== undefined ? `  (${detail})` : ''}`); };
const r2 = n => Math.round(n * 100) / 100;

(async () => {
  const t = (await j('POST', '/api/auth/login', null, { username: 'client', password: 'client123', loginGate: 'ADMIN' })).body.token;
  const head = async (name) => {
    const hs = await prisma.finHead.findMany({ where: { name, customerRecId: null, sellerRecId: null } });
    const d = await prisma.cashFlowDTL.findMany({ where: { finHeadId: { in: hs.map(h => h.id) } } });
    return r2(d.reduce((s, x) => s + (x.transactionType === 'DR' ? x.amount : -x.amount), 0));
  };
  const balanced = async () => {
    const mains = await prisma.cashFlowMAIN.findMany({ include: { details: true } });
    return mains.every(m => Math.abs(m.details.reduce((s, d) => s + (d.transactionType === 'DR' ? d.amount : -d.amount), 0)) < 0.01);
  };
  const cust = async () => (await j('GET', '/api/customers', t)).body[0].liveBalance;
  const vend = async () => (await j('GET', '/api/vendors', t)).body[0].liveBalance;
  const stock = async (id) => (await prisma.productRec.findUnique({ where: { id } })).currentStock;

  check('every ledger entry balances', await balanced());
  check('Accounts Payable no longer holds sale cash', (await head('Accounts Payable')) === 0, await head('Accounts Payable'));
  check('Cash in Till = 900 + 600 + 500 - 10000', (await head('Cash in Till')) === -8000, await head('Cash in Till'));
  check('customer balance = 2000 + 1600 - 600 - 500', r2(await cust()) === 2500, await cust());
  check('vendor balance = 25000 - 10000', r2(await vend()) === 15000, await vend());
  check('stock A = 50 - 2', (await stock(1)) === 48, await stock(1));
  check('stock B = 100 - 10', (await stock(2)) === 90, await stock(2));
  const st = await j('GET', '/api/reports/statement?accountType=CUSTOMER&id=1', t);
  check('customer statement closing = live balance', r2(st.body.closingBalance) === 2500, st.body.closingBalance);
  const bs = await j('GET', '/api/reports/balance-sheet', t);
  check('balance sheet cash = till', r2(bs.body.assets.cashAndBank) === -8000, bs.body.assets.cashAndBank);

  // Edit the OLD credit sale (made by the old version): 10 -> 5 pipes.
  const sales = (await j('GET', '/api/sales', t)).body;
  const credit = sales.find(s => s.customerRecId === 1);
  const walkin = sales.find(s => !s.customerRecId);
  const e = await j('PUT', `/api/sales/${credit.id}`, t, { items: [{ productId: 2, quantity: 5, unitPrice: 160 }] });
  check('edit old credit sale', e.status === 200, e.status);
  check('  customer balance after edit = 2000 + 800 - 600 - 500', r2(await cust()) === 1700, await cust());
  check('  stock B back to 95', (await stock(2)) === 95, await stock(2));
  check('  ledger still balances', await balanced());

  // Cancel the OLD walk-in sale.
  const c = await j('DELETE', `/api/sales/${walkin.id}`, t, { reason: 'upgrade test' });
  check('cancel old walk-in sale', c.status === 200, c.status);
  check('  cash back to -8900', (await head('Cash in Till')) === -8900, await head('Cash in Till'));
  check('  stock A back to 50', (await stock(1)) === 50, await stock(1));

  // Edit the OLD purchase: 100 -> 80 pipes.
  const pur = (await j('GET', '/api/purchases', t)).body[0];
  const pe = await j('PUT', `/api/purchases/${pur.id}`, t, { items: [{ productId: 1, quantity: 50, costPrice: 300 }, { productId: 2, quantity: 80, costPrice: 100 }] });
  check('edit old purchase', pe.status === 200, pe.status);
  check('  vendor balance = 23000 - 10000 paid', r2(await vend()) === 13000, await vend());
  check('  stock B = 95 - 20', (await stock(2)) === 75, await stock(2));
  check('  ledger still balances', await balanced());

  console.log(results.join('\n'));
  await prisma.$disconnect();
  process.exit(results.some(r => r.startsWith('FAIL')) ? 1 : 0);
})().catch(async e => { console.error(e); await prisma.$disconnect(); process.exit(1); });
