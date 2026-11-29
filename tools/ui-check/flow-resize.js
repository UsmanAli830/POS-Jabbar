// Drags the Sale grid's "Item Name" column wider, then re-opens the screen to check the width is remembered.
const path = require('path');
const [frontendDir, baseUrl, outDir] = process.argv.slice(2);
const { chromium } = require(require.resolve('@playwright/test', { paths: [frontendDir] }));

(async () => {
  const login = await fetch(baseUrl + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'storeadmin', password: 'admin123', loginGate: 'ADMIN' }) });
  const data = await login.json();
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.addInitScript(([t, u]) => { localStorage.setItem('pos_token', t); localStorage.setItem('pos_user', u); }, [data.token, JSON.stringify(data.user || data.employee)]);
  await page.goto(baseUrl + '/');
  await page.waitForTimeout(1200);
  await page.getByText('Sales', { exact: true }).first().click();
  await page.getByText('Cash Register', { exact: true }).first().click();
  await page.waitForTimeout(1500);
  await page.locator('div').getByText('Basin Mixer (White)', { exact: true }).first().click();

  const th = page.locator('th', { hasText: 'Item Name' }).first();
  const before = (await th.boundingBox()).width;
  const handle = th.locator('.col-resize-handle');
  const hb = await handle.boundingBox();
  await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
  await page.mouse.down();
  await page.mouse.move(hb.x + 150, hb.y + hb.height / 2, { steps: 8 });
  await page.mouse.up();
  const after = (await th.boundingBox()).width;
  await page.screenshot({ path: path.join(outDir, 'sale_resized.png') });

  // Re-open the screen: the width should be remembered.
  await page.reload();
  await page.waitForTimeout(1200);
  await page.getByText('Sales', { exact: true }).first().click().catch(() => {});
  await page.getByText('Cash Register', { exact: true }).first().click();
  await page.waitForTimeout(1500);
  const remembered = (await page.locator('th', { hasText: 'Item Name' }).first().boundingBox()).width;
  console.log(JSON.stringify({ before: Math.round(before), after: Math.round(after), remembered: Math.round(remembered) }));
  await browser.close();
})().catch(e => { console.error(e); process.exit(1); });
