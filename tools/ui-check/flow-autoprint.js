// Turns Auto Print on, completes a sale, and checks the print dialog was opened automatically.
const [frontendDir, baseUrl] = process.argv.slice(2);
const { chromium } = require(require.resolve('@playwright/test', { paths: [frontendDir] }));

(async () => {
  const login = await fetch(baseUrl + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'cashier1', password: 'admin123', loginGate: 'EMPLOYEE' }) });
  const data = await login.json();
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  // Count print() calls in any frame instead of opening the real dialog.
  await page.addInitScript(() => {
    window.print = () => {
      try { (window.top).__prints = ((window.top).__prints || 0) + 1; } catch { /* cross-origin */ }
    };
  });
  await page.addInitScript(([t, u]) => { localStorage.setItem('pos_token', t); localStorage.setItem('pos_user', u); }, [data.token, JSON.stringify(data.user || data.employee)]);
  await page.goto(baseUrl + '/');
  await page.waitForTimeout(1500);

  const toggle = page.getByRole('switch', { name: /Auto Print/ });
  if ((await toggle.getAttribute('aria-checked')) !== 'true') await toggle.click();
  await page.waitForTimeout(500);
  const on = await toggle.getAttribute('aria-checked');

  await page.locator('div').getByText('Angle Valve 1/2" (White)', { exact: true }).first().click();
  await page.getByRole('button', { name: /COMPLETE SALE/ }).click();
  await page.waitForTimeout(3000);
  const prints = await page.evaluate(() => (window).__prints || 0);
  const modalOpen = await page.getByText(/^Receipt —/).isVisible().catch(() => false);

  // Turn it off again, sell once more: no automatic print, receipt stays open.
  await toggle.click();
  await page.waitForTimeout(500);
  await page.locator('div').getByText('Angle Valve 1/2" (White)', { exact: true }).first().click();
  await page.getByRole('button', { name: /COMPLETE SALE/ }).click();
  await page.waitForTimeout(2500);
  const printsAfter = await page.evaluate(() => (window).__prints || 0);
  const modalOpen2 = await page.getByText(/^Receipt —/).isVisible().catch(() => false);

  console.log(JSON.stringify({ autoPrintOn: on, printsWithAutoPrint: prints, receiptClosedAfterPrint: !modalOpen, printsWithAutoPrintOff: printsAfter - prints, receiptShownWhenOff: modalOpen2 }));
  await browser.close();
})().catch(e => { console.error(e); process.exit(1); });
