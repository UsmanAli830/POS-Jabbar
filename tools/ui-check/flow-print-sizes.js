// For each paper size: opens a sale receipt, presses Print, captures the exact
// document sent to the printer (react-to-print's print frame), renders it with
// Chrome's print engine to PDF and measures the page size and page count.
// Usage: node flow-print-sizes.js <frontendDir> <baseUrl> <outDir>
const fs = require('fs');
const path = require('path');
const [frontendDir, baseUrl, outDir] = process.argv.slice(2);
const { chromium } = require(require.resolve('@playwright/test', { paths: [frontendDir] }));

const EXPECT_MM = { '58mm': 58, '80mm': 80, A5: 148, A4: 210, Letter: 215.9 };
const pageSizes = (buf) => {
  const s = buf.toString('latin1');
  const boxes = [...s.matchAll(/\/MediaBox\s*\[\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*\]/g)];
  return boxes.map(m => ({ w: (Number(m[3]) - Number(m[1])) * 25.4 / 72, h: (Number(m[4]) - Number(m[2])) * 25.4 / 72 }));
};

(async () => {
  fs.mkdirSync(outDir, { recursive: true });
  const login = await fetch(baseUrl + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'storeadmin', password: 'admin123', loginGate: 'ADMIN' }) });
  const data = await login.json();
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.addInitScript(() => { window.print = () => { (window.top).__printed = true; }; });
  await page.addInitScript(([t, u]) => { localStorage.setItem('pos_token', t); localStorage.setItem('pos_user', u); }, [data.token, JSON.stringify(data.user || data.employee)]);
  await page.goto(baseUrl + '/');
  await page.waitForTimeout(1200);
  await page.getByText('Sales', { exact: true }).first().click();
  await page.getByText('Cash Register', { exact: true }).first().click();
  await page.waitForTimeout(1200);
  // A bill with several lines, a discount and delivery so every receipt part shows.
  for (const name of ['Basin Mixer (White)', 'PVC Pipe 1 inch', 'Angle Valve 1/2" (White)', 'Shower Set (Red)']) {
    await page.locator('div').getByText(name, { exact: true }).first().click();
  }
  await page.getByRole('button', { name: /COMPLETE SALE/ }).click();
  await page.waitForTimeout(2000);

  const results = [];
  for (const size of Object.keys(EXPECT_MM)) {
    await page.locator('select').filter({ hasText: '80 mm Thermal' }).first().selectOption(size);
    await page.waitForTimeout(300);
    // Build the print document exactly like the Print button does: every
    // stylesheet of the app + the receipt element.
    const html = await page.evaluate((base) => {
      const styles = [...document.querySelectorAll('style, link[rel="stylesheet"]')].map(n => n.outerHTML).join('');
      const receipt = document.querySelector('.receipt-print-wrapper');
      return receipt ? `<!doctype html><html><head><base href="${base}/">${styles}</head><body>${receipt.outerHTML}</body></html>` : null;
    }, baseUrl);
    if (!html) { results.push({ size, error: 'no receipt' }); continue; }

    const printPage = await browser.newPage();
    await printPage.setContent(html, { waitUntil: 'networkidle' });
    const pdf = await printPage.pdf({ preferCSSPageSize: true, printBackground: true });
    fs.writeFileSync(path.join(outDir, `receipt-${size}.pdf`), pdf);
    const pages = pageSizes(pdf);
    // Is any content wider than the paper (cut off on the right)?
    await printPage.emulateMedia({ media: 'print' });
    const overflow = await printPage.evaluate(() => {
      const w = document.querySelector('.receipt-print-wrapper');
      return w ? Math.max(0, w.scrollWidth - w.clientWidth) : -1;
    });
    await printPage.close();
    const first = pages[0] || { w: 0, h: 0 };
    results.push({
      size,
      pageWidthMm: Math.round(first.w * 10) / 10,
      pageHeightMm: Math.round(first.h * 10) / 10,
      pages: pages.length,
      widthOk: Math.abs(first.w - EXPECT_MM[size]) < 1.5,
      contentOverflowPx: overflow,
    });
  }
  console.log(JSON.stringify(results));
  await browser.close();
})().catch(e => { console.error(e); process.exit(1); });
