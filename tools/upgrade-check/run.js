/**
 * UPGRADE CHECK — proves a client on the PREVIOUS release can upgrade safely.
 *
 *     node tools/upgrade-check/run.js "E:\POS_estimate addition\releases\POS-Jabbar-Client-2026-11-28"
 *
 * 1. Runs the previous release (on a COPY of its empty database - the release
 *    folder is not changed) and enters a day of trading the way its screens
 *    did, including its old bugs (sale cash booked to "Accounts Payable").
 * 2. Upgrades that database with this version's backend/scripts/upgrade-db.js.
 * 3. Starts this version on it and checks balances, stock and cash, then edits
 *    and cancels the bills the old version made.
 * Exit code 1 means the upgrade is not safe.
 */
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const OLD = path.resolve(process.argv[2] || '');
const BACKEND = path.resolve(__dirname, '../../backend');
if (!fs.existsSync(path.join(OLD, 'backend', 'dist', 'index.js'))) {
  console.error('Give the folder of the previous client release, e.g. ...\\releases\\POS-Jabbar-Client-2026-11-28');
  process.exit(1);
}
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'pos-upgrade-check-'));
const DB = path.join(TMP, 'client.db');
fs.copyFileSync(path.join(OLD, 'backend', 'prisma', 'fresh.db'), DB);
const url = `file:${DB.split(path.sep).join('/')}`;

async function start(cmdArgs, cwd, port, extraEnv = {}) {
  // Old releases write automatic backups next to themselves: point the work
  // directory at a temp copy of nothing so the release folder stays untouched.
  const proc = spawn(process.execPath, cmdArgs, {
    cwd, stdio: 'ignore',
    env: { ...process.env, PORT: String(port), DATABASE_URL: url, JWT_SECRET: 'upgradecheck', ...extraEnv },
  });
  for (let i = 0; i < 90; i++) {
    try { if ((await fetch(`http://127.0.0.1:${port}/api/health`)).ok) return proc; } catch { /* starting */ }
    await new Promise(r => setTimeout(r, 1000));
  }
  proc.kill();
  throw new Error(`server on port ${port} did not start`);
}

(async () => {
  let ok = false;
  const oldBackups = path.join(OLD, 'backend', 'backups');
  const hadBackupsDir = fs.existsSync(oldBackups);
  const before = hadBackupsDir ? new Set(fs.readdirSync(oldBackups)) : new Set();
  try {
    console.log('=== 1. Previous release: a day of trading');
    const oldPort = 3800 + Math.floor(Math.random() * 90);
    const old = await start(['dist/index.js'], path.join(OLD, 'backend'), oldPort);
    try {
      console.log(execFileSync(process.execPath, [path.join(__dirname, 'old-client-day.js'), `http://127.0.0.1:${oldPort}`]).toString().trim());
    } finally { old.kill(); }
    await new Promise(r => setTimeout(r, 800));

    console.log('=== 2. Upgrade with this version');
    console.log(execFileSync(process.execPath, [path.join(BACKEND, 'scripts', 'upgrade-db.js'), DB]).toString().trim());

    console.log('=== 3. This version on the upgraded database');
    const newPort = 3700 + Math.floor(Math.random() * 90);
    const neu = await start([path.join(BACKEND, 'node_modules/ts-node/dist/bin.js'), '--transpile-only', 'index.ts'], BACKEND, newPort);
    try {
      console.log(execFileSync(process.execPath, [path.join(__dirname, 'verify-upgraded.js'), `http://127.0.0.1:${newPort}`, BACKEND, DB.split(path.sep).join('/')]).toString().trim());
      ok = true;
    } catch (e) {
      console.log((e.stdout || '').toString());
    } finally { neu.kill(); }
  } catch (e) {
    console.error(e.message);
  } finally {
    // Leave the previous release folder exactly as it was.
    if (fs.existsSync(oldBackups)) {
      for (const f of fs.readdirSync(oldBackups)) if (!before.has(f)) fs.rmSync(path.join(oldBackups, f));
      if (!hadBackupsDir && fs.readdirSync(oldBackups).length === 0) fs.rmdirSync(oldBackups);
    }
    console.log(ok ? '\nUPGRADE CHECK PASSED' : '\nUPGRADE CHECK FAILED');
    process.exit(ok ? 0 : 1);
  }
})();
