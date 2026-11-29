/**
 * Builds a FRESH client release: compiled + obfuscated code, production
 * dependencies only, and an empty database that holds nothing but the
 * Super Admin login. Run from the repo root via Make_Release.bat, or:
 *
 *   node backend/scripts/make-release.js [outputParentDir]
 *
 * Output (default: <folder above the repo>/releases):
 *   POS-Jabbar-Client-YYYY-MM-DD/      ready-to-copy install folder
 *   POS-Jabbar-Client-YYYY-MM-DD.zip   the same, zipped
 *
 * Super Admin credentials baked into the empty database come from the
 * environment (SUPER_ADMIN_USERNAME / SUPER_ADMIN_PASSWORD / SUPER_ADMIN_NAME),
 * defaulting to superadmin / superadmin123!.
 */
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const ROOT = path.resolve(__dirname, '../..');
const BACKEND = path.join(ROOT, 'backend');
const FRONTEND = path.join(ROOT, 'frontend');

const today = new Date();
const stamp = [today.getFullYear(), String(today.getMonth() + 1).padStart(2, '0'), String(today.getDate()).padStart(2, '0')].join('-');
const NAME = `POS-Jabbar-Client-${stamp}`;
const OUT_PARENT = path.resolve(process.argv[2] || path.join(ROOT, '..', 'releases'));
const OUT = path.join(OUT_PARENT, NAME);
const ZIP = `${OUT}.zip`;
const MARKER = 'RELEASE_INFO.txt';

const step = (msg) => console.log(`\n=== ${msg}`);
const run = (cmd, cwd, env) => execSync(cmd, { cwd, stdio: 'inherit', env: { ...process.env, ...(env || {}) } });
const fail = (msg) => { console.error(`\n[RELEASE FAILED] ${msg}`); process.exit(1); };
const copy = (rel, destRel = rel) => {
  const src = path.join(ROOT, rel);
  if (!fs.existsSync(src)) fail(`Missing ${rel}`);
  fs.cpSync(src, path.join(OUT, destRel), { recursive: true });
};

// ---------------------------------------------------------------- preflight
step('Preflight');
if (!fs.existsSync(path.join(BACKEND, 'license', 'public_key.pem'))) {
  fail('backend/license/public_key.pem is missing. Client licences could not be verified.');
}
for (const dir of [path.join(BACKEND, 'node_modules'), path.join(FRONTEND, 'node_modules')]) {
  if (!fs.existsSync(dir)) fail(`${path.relative(ROOT, dir)} is missing. Run "npm install" in that folder first.`);
}
if (fs.existsSync(OUT)) {
  // Only ever delete a folder this script created earlier.
  if (!fs.existsSync(path.join(OUT, MARKER))) fail(`${OUT} exists and is not a previous release. Move it away first.`);
  console.log(`Removing previous build of today's release: ${OUT}`);
  fs.rmSync(OUT, { recursive: true, force: true });
}
if (fs.existsSync(ZIP)) fs.rmSync(ZIP);

// ---------------------------------------------------------------- build
step('Building frontend (production)');
run('npm run build', FRONTEND);

step('Building backend (compiled + obfuscated)');
fs.rmSync(path.join(BACKEND, 'dist'), { recursive: true, force: true });
run('npm run build:prod', BACKEND);
if (!fs.existsSync(path.join(BACKEND, 'dist', 'index.js'))) fail('backend/dist/index.js was not produced.');

// ---------------------------------------------------------------- assemble
step(`Assembling ${OUT}`);
fs.mkdirSync(path.join(OUT, 'backend', 'prisma'), { recursive: true });
fs.mkdirSync(path.join(OUT, 'backend', 'scripts'), { recursive: true });
copy('backend/dist');
copy('backend/package.json');
copy('backend/package-lock.json');
copy('backend/prisma/schema.prisma');
copy('backend/scripts/first-run.js');
copy('backend/scripts/upgrade-db.js');
copy('frontend/dist');
// Batch files must have CRLF line endings: cmd.exe mis-handles goto/labels in
// LF-only files, and the repo stores them with LF.
for (const bat of ['Setup.bat', 'Start_POS_Production.bat', 'Stop_POS.bat']) {
  const text = fs.readFileSync(path.join(ROOT, bat), 'utf8').replace(/\r?\n/g, '\r\n');
  fs.writeFileSync(path.join(OUT, bat), text);
}

step('Installing production-only dependencies');
run('npm ci --omit=dev --ignore-scripts --no-audit --no-fund', path.join(OUT, 'backend'));
// The generated Prisma client (incl. the Windows query engine) comes from the
// build machine.
fs.cpSync(path.join(BACKEND, 'node_modules', '.prisma'), path.join(OUT, 'backend', 'node_modules', '.prisma'), { recursive: true });
// The database update tool (prisma db push, run by Setup.bat when upgrading)
// needs its engine binaries, which npm only downloads in install scripts.
for (const dir of [path.join('node_modules', '@prisma', 'engines'), path.join('node_modules', 'prisma')]) {
  for (const f of fs.readdirSync(path.join(BACKEND, dir))) {
    if (/\.(exe|node)$/.test(f)) fs.copyFileSync(path.join(BACKEND, dir, f), path.join(OUT, 'backend', dir, f));
  }
}

// ---------------------------------------------------------------- empty database
step('Creating empty database template (Super Admin login only)');
const freshDb = path.join(OUT, 'backend', 'prisma', 'fresh.db');
const dbEnv = {
  DATABASE_URL: `file:${freshDb.replace(/\\/g, '/')}`,
  SUPER_ADMIN_USERNAME: process.env.SUPER_ADMIN_USERNAME || 'superadmin',
  SUPER_ADMIN_PASSWORD: process.env.SUPER_ADMIN_PASSWORD || 'superadmin123!',
  SUPER_ADMIN_NAME: process.env.SUPER_ADMIN_NAME || 'System Super Administrator',
};
run('npx prisma db push --skip-generate', BACKEND, dbEnv);
run('npx ts-node prisma/seed.ts', BACKEND, dbEnv);

// ---------------------------------------------------------------- verify
step('Verifying release contents');
const { PrismaClient } = require(path.join(BACKEND, 'node_modules', '@prisma/client'));
const verifyDb = async () => {
  const prisma = new PrismaClient({ datasources: { db: { url: dbEnv.DATABASE_URL } } });
  try {
    const counts = {
      users: await prisma.employeeRec.count(),
      companies: await prisma.company.count(),
      licences: await prisma.softwareLicense.count(),
      products: await prisma.productRec.count(),
      customers: await prisma.customerRec.count(),
      vendors: await prisma.sellerRec.count(),
      sales: await prisma.saleMain.count(),
      purchases: await prisma.purMain.count(),
      estimates: await prisma.estimate.count(),
      bookings: await prisma.bookingSheet.count(),
    };
    console.log('Record counts:', JSON.stringify(counts));
    const { users, ...rest } = counts;
    if (users !== 1) fail(`Expected exactly 1 user (Super Admin), found ${users}.`);
    const nonEmpty = Object.entries(rest).filter(([, n]) => n !== 0);
    if (nonEmpty.length) fail(`Database is not empty: ${JSON.stringify(nonEmpty)}`);
    const admin = await prisma.employeeRec.findFirst();
    if (admin.role !== 'SUPER_ADMIN' || admin.companyId !== null) fail('The only user is not an unscoped Super Admin.');
  } finally {
    await prisma.$disconnect();
  }
};

const forbidden = [];
const walk = (dir) => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    const rel = path.relative(OUT, p);
    if (e.isDirectory()) {
      if (rel === path.join('backend', 'node_modules')) continue;
      if (['.git', 'backups', 'tests', 'routes', 'middleware'].includes(e.name) && !rel.startsWith(path.join('backend', 'dist'))) forbidden.push(rel);
      walk(p);
    } else if (/\.(ts|tsx|map)$/.test(e.name) || ['private_key.pem', 'license.key', '.env', 'dev.db'].includes(e.name)) {
      forbidden.push(rel);
    }
  }
};

verifyDb().then(() => {
  step('Verifying the database update tool inside the release');
  const probe = path.join(OUT, 'backend', 'prisma', 'upgrade-probe.db');
  fs.copyFileSync(freshDb, probe);
  run(`node scripts/upgrade-db.js "${probe}"`, path.join(OUT, 'backend'));
  for (const f of fs.readdirSync(path.dirname(probe))) {
    if (f.startsWith('upgrade-probe') || f.startsWith('before-upgrade-')) fs.rmSync(path.join(path.dirname(probe), f));
  }
  walk(OUT);
  if (forbidden.length) fail(`Files that must not ship were found:\n  ${forbidden.join('\n  ')}`);
  console.log('No source code, source maps, secrets, licences or live databases in the release.');

  fs.writeFileSync(path.join(OUT, MARKER), [
    `POS Jabbar - client release ${NAME}`,
    `Built: ${today.toISOString()}`,
    '',
    'Contains an EMPTY database (Super Admin login only).',
    'See INSTALL.txt for installation steps.',
    '',
  ].join('\r\n'));
  fs.writeFileSync(path.join(OUT, 'INSTALL.txt'), [
    'POS JABBAR - INSTALLING ON A CLIENT PC',
    '======================================',
    '',
    '1. Copy this whole folder to the client PC, e.g. C:\\POS-Jabbar',
    '   (a local drive, NOT the Desktop, Downloads or a USB stick).',
    '',
    '2. Double-click  Setup.bat',
    '   - Installs Node.js if needed (then close the window and run Setup.bat again).',
    '   - Creates the empty database and a "POS Jabbar" Desktop shortcut.',
    '   - Shows this PC\'s MACHINE ID and saves it to MachineID.txt.',
    '',
    '3. On the supplier PC, run  make-license.bat  with that Machine ID.',
    '   Copy the resulting  license.key  into this folder\'s  backend  folder.',
    '',
    '4. Double-click  Setup.bat  again. The app opens at http://localhost:3000',
    '',
    '5. Log in as the Super Admin and create the client\'s store and its admin',
    `   login on the Super Admin screen. (Super Admin user: ${dbEnv.SUPER_ADMIN_USERNAME})`,
    '',
    'Everyday use: the "POS Jabbar" Desktop shortcut.  To stop: Stop_POS.bat',
    'Backups: automatic every 6 hours into backend\\backups',
    '',
    'UPGRADING an existing client: stop the app (Stop_POS.bat), copy the new release',
    'over the old folder, then run Setup.bat. It first backs up the database to',
    'backend\\backups, then updates it to the new version and repairs old data.',
    'The existing database, settings and licence are kept.',
    '',
  ].join('\r\n'));

  step('Zipping');
  run(`powershell -NoProfile -Command "Compress-Archive -Path '${OUT}' -DestinationPath '${ZIP}' -CompressionLevel Optimal"`, OUT_PARENT);
  const mb = (fs.statSync(ZIP).size / 1024 / 1024).toFixed(1);
  console.log(`\nRELEASE READY\n  Folder: ${OUT}\n  Zip:    ${ZIP} (${mb} MB)`);
}).catch((e) => fail(e.stack || e.message));
