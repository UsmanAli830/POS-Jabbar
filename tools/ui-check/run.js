/**
 * UI CHECK — opens every screen of the app in a real (headless) browser and
 * runs the main flows, reporting any screen error or failed API call.
 * Run this before every client release:
 *
 *     node tools/ui-check/run.js
 *
 * It builds the frontend, creates a TEMPORARY database (your real data is
 * never touched), starts the app on a spare port, fills it with a realistic
 * store (products in colours, customers, vendors, purchases, sales) and then:
 *   - opens every store screen and saves a screenshot of each
 *   - makes a purchase (cartons + discount) and a sale through the screens
 *   - checks Auto Print on/off and drag-to-resize table columns
 * Screenshots go to tools/ui-check/out/. Exit code 1 means something failed.
 */
const { spawn, execSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

const ROOT = path.resolve(__dirname, '../..');
const BACKEND = path.join(ROOT, 'backend');
const FRONTEND = path.join(ROOT, 'frontend');
const OUT = path.join(__dirname, 'out');
const PORT = 3900 + Math.floor(Math.random() * 90);
const BASE = `http://127.0.0.1:${PORT}`;
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'pos-ui-check-'));
const DB = path.join(TMP, 'ui.db').split(path.sep).join('/');

const SCREENS = [
  'home', 'Sales>Cash Register', 'Sales>Sales Return', 'Sales>Orders (Booking)', 'Sales>Promotions',
  'Inventory>Product Catalog', 'Inventory>Inventory Control', 'Inventory>Inventory Settings', 'Inventory>Purchase Management',
  'Inventory>Purchase Return', 'Inventory>Returns & Damages', 'Inventory>Barcode Studio', 'Inventory>Bulk Update', 'Inventory>Formulas',
  'Reports>Sales & Profitability Analysis', 'Reports>Assets & Expenses Management', 'Reports>Balance Sheet',
  'Reports>Unified Ledger & Profit Statement', 'Reports>Profit & Loss Statement', 'Reports>Reports & Analytics',
  'Reports>Sales Ledger (Bill Register)', 'Reports>Receipt Center',
  'Accounts>Customer Dues Management', 'Accounts>Vendor Dues Management', 'Accounts>Master General Ledger',
  'Accounts>Cash Recovery (Customers)', 'Accounts>Vendor Payments', 'Accounts>Pending Payments', 'Accounts>Advance Salary Logger',
  'Accounts>Employee Attendance', 'Accounts>Payroll Dashboard',
  'Manage>Customers', 'Manage>Fixed Assets', 'Manage>Vendors', 'Manage>Employee Master', 'Manage>Employee Portal', 'Manage>Store Settings',
];

const run = (cmd, cwd, env = {}) => execSync(cmd, { cwd, stdio: 'pipe', env: { ...process.env, ...env } }).toString();
const node = (script, args, env = {}) => run(`node "${path.join(__dirname, script)}" ${args.map(a => `"${a}"`).join(' ')}`, FRONTEND, env);

let server;
let failed = false;
const startedAt = Date.now();
const step = (m) => console.log(`\n=== ${m}`);

(async () => {
  try {
    step('Building frontend');
    run('npx vite build', FRONTEND);

    step(`Creating temporary database in ${TMP}`);
    run('npx prisma db push --skip-generate', BACKEND, { DATABASE_URL: `file:${DB}` });

    step(`Starting app on port ${PORT}`);
    const log = fs.openSync(path.join(TMP, 'server.log'), 'w');
    server = spawn(process.execPath, ['node_modules/ts-node/dist/bin.js', '--transpile-only', 'index.ts'], {
      cwd: BACKEND, env: { ...process.env, PORT: String(PORT), DATABASE_URL: `file:${DB}`, JWT_SECRET: 'uitest' }, stdio: ['ignore', log, log],
    });
    for (let i = 0; i < 90; i++) {
      try { if ((await fetch(`${BASE}/api/health`)).ok) break; } catch { /* not up yet */ }
      await new Promise(r => setTimeout(r, 1000));
    }

    step('Seeding a realistic store');
    console.log(node('seed-ui.js', [BACKEND, BASE, DB]).trim());

    fs.rmSync(OUT, { recursive: true, force: true });
    step('Opening every screen');
    const shots = node('shots.js', [FRONTEND, BASE, OUT, ...SCREENS]);
    const errors = shots.split('\n').filter(l => /pageerror|HTTP [45]\d\d/.test(l));
    console.log(`${SCREENS.length} screens opened, screenshots in ${OUT}`);
    if (errors.length) { failed = true; console.log('PROBLEMS:\n' + errors.join('\n')); }

    step('Purchase + sale through the screens');
    const flow = node('flow-purchase.js', [FRONTEND, BASE, OUT]).trim();
    console.log(flow);
    if (!/no errors/.test(flow)) failed = true;

    step('Auto Print on/off');
    const ap = JSON.parse(node('flow-autoprint.js', [FRONTEND, BASE]).trim().split('\n').pop());
    console.log(ap);
    if (!(ap.autoPrintOn === 'true' && ap.printsWithAutoPrint === 1 && ap.receiptClosedAfterPrint && ap.printsWithAutoPrintOff === 0 && ap.receiptShownWhenOff)) failed = true;

    step('Backup from Store Settings (one-store install)');
    const bk = JSON.parse(node('flow-backup.js', [FRONTEND, BASE]).trim().split('\n').pop());
    console.log({ ...bk, created: undefined });
    // Remove the backup files this check made (they are copies of the temporary test database).
    for (const f of bk.created || []) {
      const file = path.join(BACKEND, 'backups', path.basename(f));
      if (/^backup-/.test(path.basename(f)) && fs.existsSync(file) && fs.statSync(file).mtimeMs > startedAt) fs.rmSync(file);
    }
    if (!(bk.listStatus === 200 && bk.backups >= 1 && bk.downloaded && bk.errors.length === 0)) failed = true;

    step('Receipt paper sizes (printed to PDF with Chrome\'s print engine)');
    const sizes = JSON.parse(node('flow-print-sizes.js', [FRONTEND, BASE, OUT]).trim().split('\n').pop());
    for (const r of sizes) console.log(`  ${r.size.padEnd(7)} page ${r.pageWidthMm} x ${r.pageHeightMm} mm, ${r.pages} page(s)${r.widthOk && r.contentOverflowPx === 0 ? '' : '  <-- WRONG'}`);
    if (sizes.some(r => r.error || !r.widthOk || r.contentOverflowPx !== 0 || r.pages !== 1)) failed = true;

    step('Drag-to-resize columns');
    const rz = JSON.parse(node('flow-resize.js', [FRONTEND, BASE, OUT]).trim().split('\n').pop());
    console.log(rz);
    if (!(rz.after > rz.before + 50 && Math.abs(rz.remembered - rz.after) < 3)) failed = true;

    step('Browser tests (frontend/e2e)');
    try {
      console.log(run('npx playwright test', FRONTEND, { PW_BASE_URL: BASE }).split('\n').filter(l => /✓|✘|passed|failed|Error/.test(l)).join('\n'));
    } catch (e) {
      failed = true;
      console.log((e.stdout || '').toString().split('\n').slice(-60).join('\n'));
    }
  } catch (e) {
    failed = true;
    console.error(e.stdout ? e.stdout.toString() : '', e.stderr ? e.stderr.toString() : '', e.message);
  } finally {
    if (server) server.kill();
    console.log(failed ? '\nUI CHECK FAILED' : '\nUI CHECK PASSED');
    process.exit(failed ? 1 : 0);
  }
})();
