// Store Settings > "Backup Data Now": the store admin of a one-store install
// can create a backup, it appears in the list and it can be downloaded.
// Prints JSON; the created file names are returned so run.js can remove them.
const [frontendDir, baseUrl] = process.argv.slice(2);
const { chromium } = require(require.resolve('@playwright/test', { paths: [frontendDir] }));

(async () => {
  const login = await fetch(baseUrl + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'storeadmin', password: 'admin123', loginGate: 'ADMIN' }) });
  const data = await login.json();
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
  const errors = [];
  page.on('response', r => { if (r.url().includes('/api/') && r.status() >= 400) errors.push(`HTTP ${r.status()} ${r.url().replace(baseUrl, '')}`); });
  page.on('dialog', d => { errors.push(`dialog: ${d.message()}`); d.accept(); });
  await page.addInitScript(([t, u]) => { localStorage.setItem('pos_token', t); localStorage.setItem('pos_user', u); }, [data.token, JSON.stringify(data.user || data.employee)]);
  await page.goto(baseUrl + '/');
  await page.waitForTimeout(1200);
  await page.getByText('Manage', { exact: true }).first().click();
  await page.getByText('Store Settings', { exact: true }).first().click();
  await page.waitForTimeout(1200);

  await page.getByRole('button', { name: /Backup Data Now/ }).click();
  await page.waitForTimeout(2500);
  const listRes = await fetch(baseUrl + '/api/backup/list', { headers: { Authorization: `Bearer ${data.token}` } });
  const list = (await listRes.json()).backups || [];
  const created = list.map(b => b.filename || b.name).filter(Boolean);

  let downloaded = false;
  const dl = page.getByRole('button', { name: /Download/i }).first();
  if (await dl.isVisible().catch(() => false)) {
    const [download] = await Promise.all([page.waitForEvent('download', { timeout: 10000 }).catch(() => null), dl.click()]);
    downloaded = Boolean(download);
  }
  console.log(JSON.stringify({ listStatus: listRes.status, backups: created.length, downloaded, created, errors }));
  await browser.close();
})().catch(e => { console.error(e); process.exit(1); });
