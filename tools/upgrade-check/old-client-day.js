// Plays a client's day on the OLD (2026-11-28) release, the way its screens
// sent requests - including its bugs (e.g. the Sale screen sent the FIRST
// financial head, "Accounts Payable", as the cash account).
// Used by tools/upgrade-check/run.js
const base = process.argv[2];
const j = async (method, url, token, body) => {
  const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text();
  let d; try { d = JSON.parse(t); } catch { d = t; }
  if (!r.ok) throw new Error(`${method} ${url} -> ${r.status} ${t.slice(0, 200)}`);
  return d;
};
const login = async (u, p, gate) => (await j('POST', '/api/auth/login', null, { username: u, password: p, loginGate: gate, gate })).token;

(async () => {
  const sa = await login('superadmin', 'superadmin123!', 'SUPER_ADMIN');
  await j('POST', '/api/super-admin/companies', sa, { companyName: 'Client Sanitary Store', adminUsername: 'client', adminPassword: 'client123', address: 'Shop 4, Main Road' });
  const t = await login('client', 'client123', 'ADMIN');

  const heads = await j('GET', '/api/finance/heads', t); // old screens defaulted to heads[0]
  const firstHead = heads[0];
  const brand = await j('POST', '/api/master-data-post', t, { type: 'brand', name: 'Master' });
  const cat = await j('POST', '/api/master-data-post', t, { type: 'pCat', name: 'Taps' });
  const a = await j('POST', '/api/products', t, { productName: 'Bib Cock', productCode: '1', brandId: brand.id, pCatId: cat.id, costPrice: 300, retailPrice: 450, pcsPerCarton: 10 });
  const b = await j('POST', '/api/products', t, { productName: 'Waste Pipe', productCode: '2', costPrice: 100, retailPrice: 160 });
  const c = await j('POST', '/api/customers', t, { custName: 'Rafiq Contractor', openingBalance: 2000 });
  const v = await j('POST', '/api/vendors', t, { companyName: 'Master Factory', openingBalance: 0 });

  // Old purchase screen: quantity in pieces, cash paid part.
  await j('POST', '/api/purchases', t, { vendorId: v.id, items: [{ productId: a.id, quantity: 50, costPrice: 300 }, { productId: b.id, quantity: 100, costPrice: 100 }], cashPaid: 10000 });
  // Old Sale screen: cash sale, finHeadId = first head ("Accounts Payable").
  await j('POST', '/api/sales', t, { items: [{ productId: a.id, quantity: 2, unitPrice: 450, netAmount: 900 }], subtotal: 900, discountAmount: 0, total: 900, paymentMethod: 'Cash', paymentReceived: 900, finHeadId: firstHead.id });
  // Credit sale to the customer, part paid, same wrong cash account.
  await j('POST', '/api/sales', t, { customerId: c.id, items: [{ productId: b.id, quantity: 10, unitPrice: 160, netAmount: 1600 }], subtotal: 1600, discountAmount: 0, total: 1600, paymentMethod: 'Credit / Unpaid', paymentReceived: 600, finHeadId: firstHead.id });
  // Customer pays on the dues screen with its default (first) head.
  await j('POST', '/api/dues/customer/payment', t, { customerId: c.id, amount: 500, paymentMethod: 'Cash', finHeadId: firstHead.id });
  console.log(JSON.stringify({ firstHead: firstHead.name, productA: a.id, productB: b.id, customer: c.id, vendor: v.id }));
})().catch(e => { console.error(e.message); process.exit(1); });
