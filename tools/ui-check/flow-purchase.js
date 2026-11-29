// Drives a real purchase and a real sale through the UI and screenshots the receipts.
const path = require('path');
const [frontendDir, baseUrl, outDir] = process.argv.slice(2);
const { chromium } = require(require.resolve('@playwright/test', { paths: [frontendDir] }));

(async () => {
  const login = await fetch(baseUrl + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'storeadmin', password: 'admin123', loginGate: 'ADMIN' }) });
  const data = await login.json();
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on('pageerror', e => errors.push(`pageerror: ${e.message}`));
  page.on('response', r => { if (r.url().includes('/api/') && r.status() >= 400) errors.push(`HTTP ${r.status()} ${r.url().replace(baseUrl, '')}`); });
  page.on('dialog', d => { errors.push(`dialog: ${d.message()}`); d.accept(); });
  await page.addInitScript(([t, u]) => { localStorage.setItem('pos_token', t); localStorage.setItem('pos_user', u); }, [data.token, JSON.stringify(data.user || data.employee)]);
  await page.goto(baseUrl + '/');
  await page.waitForTimeout(1200);

  // ---- PURCHASE
  await page.getByText('Inventory', { exact: true }).first().click();
  await page.getByText('Purchase Management', { exact: true }).first().click();
  await page.waitForTimeout(1200);
  await page.locator('select').first().selectOption({ label: /Master Sanitary Factory/ }).catch(async () => {
    const opts = await page.locator('select').first().locator('option').allTextContents();
    const hit = opts.find(o => o.includes('Master Sanitary'));
    await page.locator('select').first().selectOption({ label: hit });
  });
  await page.getByPlaceholder('e.g. MSF-2231').fill('MSF-3001');
  await page.locator('div').getByText('Basin Mixer (White)', { exact: true }).first().click();
  await page.locator('div').getByText('Angle Valve 1/2" (White)', { exact: true }).first().click();
  await page.locator('div').getByText('Angle Valve 1/2" (White)', { exact: true }).first().click();
  // first line: carton x 2
  const rows = page.locator('tbody tr');
  await rows.nth(0).locator('select').selectOption('CARTON');
  await rows.nth(0).locator('input').nth(0).fill('2');
  await rows.nth(1).locator('input').nth(2).fill('5'); // disc %
  await page.getByPlaceholder('0').nth(0).fill(''); // noop safety
  await page.getByText('Pay full').click();
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(outDir, 'purchase_filled.png') });
  await page.getByRole('button', { name: /SAVE PURCHASE/ }).click();
  await page.waitForTimeout(2000);
  await page.screenshot({ path: path.join(outDir, 'purchase_receipt.png') });
  await page.getByRole('button', { name: 'Close', exact: true }).first().click();
  await page.waitForTimeout(500);

  // ---- SALE
  await page.getByText('Sales', { exact: true }).first().click();
  await page.getByText('Cash Register', { exact: true }).first().click();
  await page.waitForTimeout(1500);
  await page.getByText('Basin Mixer (Black)', { exact: true }).first().click();
  await page.getByText('PVC Pipe 1 inch', { exact: true }).first().click();
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(outDir, 'sale_filled.png') });
  await page.getByRole('button', { name: /COMPLETE SALE/ }).click();
  await page.waitForTimeout(2500);
  await page.screenshot({ path: path.join(outDir, 'sale_receipt.png') });

  console.log(errors.length ? 'EVENTS:\n' + [...new Set(errors)].join('\n') : 'no errors');
  await browser.close();
})().catch(e => { console.error(e); process.exit(1); });
