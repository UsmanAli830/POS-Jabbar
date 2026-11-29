// Screenshots of store screens. Usage:
//   node shots.js <frontendDir> <baseUrl> <outDir> "Menu>Module" ["Menu>Module" ...]
const path = require('path');
const fs = require('fs');
const [frontendDir, baseUrl, outDir, ...targets] = process.argv.slice(2);
const { chromium } = require(require.resolve('@playwright/test', { paths: [frontendDir] }));

(async () => {
  fs.mkdirSync(outDir, { recursive: true });
  const login = await fetch(baseUrl + '/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: process.env.UI_USER || 'storeadmin', password: 'admin123', loginGate: process.env.UI_GATE || 'ADMIN', gate: process.env.UI_GATE || 'ADMIN' }),
  });
  const data = await login.json();
  if (!login.ok) { console.error('login failed', data); process.exit(1); }
  const user = data.user || data.employee;

  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on('pageerror', e => errors.push(`pageerror: ${e.message}`));
  page.on('console', m => { if (m.type() === 'error') errors.push(`console: ${m.text().slice(0, 200)}`); });
  page.on('response', r => { if (r.url().includes('/api/') && r.status() >= 400) errors.push(`HTTP ${r.status()} ${r.url().replace(baseUrl, '')}`); });
  await page.addInitScript(([t, u]) => { localStorage.setItem('pos_token', t); localStorage.setItem('pos_user', u); }, [data.token, JSON.stringify(user)]);
  await page.goto(baseUrl + '/');
  await page.waitForTimeout(1500);

  for (const target of targets.length ? targets : ['home']) {
    if (target !== 'home') {
      const [menu, mod] = target.split('>');
      const item = page.locator('.sidebar, aside, nav').getByText(mod, { exact: true }).first();
      if (!(await item.isVisible().catch(() => false))) {
        await page.getByText(menu, { exact: true }).first().click();
        await page.waitForTimeout(300);
      }
      await page.getByText(mod, { exact: true }).first().click();
      await page.waitForTimeout(1800);
    }
    const file = path.join(outDir, target.replace(/[^a-z0-9]+/gi, '_') + '.png');
    await page.screenshot({ path: file });
    console.log('shot', file);
  }
  if (errors.length) console.log('ERRORS:\n' + [...new Set(errors)].join('\n'));
  await browser.close();
})();
