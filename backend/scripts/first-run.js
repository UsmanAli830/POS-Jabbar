/**
 * First-run initialiser for a CLIENT install. Called by Setup.bat.
 *
 *   1. Creates backend/.env with a JWT_SECRET unique to this PC (the server
 *      refuses to start in production without one).
 *   2. Creates backend/prisma/dev.db from the empty template fresh.db.
 *
 * It NEVER overwrites anything: if .env or dev.db already exist they are kept,
 * so re-running Setup.bat, or unzipping a newer release over an existing
 * install, cannot wipe the client's records.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const BACKEND = path.resolve(__dirname, '..');
const ENV_PATH = path.join(BACKEND, '.env');
const DB_PATH = path.join(BACKEND, 'prisma', 'dev.db');
const TEMPLATE_DB = path.join(BACKEND, 'prisma', 'fresh.db');

if (fs.existsSync(ENV_PATH)) {
  console.log('  [OK] Settings file found - kept as is.');
} else {
  const secret = crypto.randomBytes(48).toString('hex');
  const lines = [
    'DATABASE_URL="file:./dev.db"',
    'PORT=3000',
    `JWT_SECRET="${secret}"`,
    '',
  ];
  fs.writeFileSync(ENV_PATH, lines.join('\r\n'), { flag: 'wx' });
  console.log('  [OK] Created settings file with a unique security key for this PC.');
}

if (fs.existsSync(DB_PATH)) {
  console.log('  [OK] Existing database found - all records are kept.');
} else if (fs.existsSync(TEMPLATE_DB)) {
  fs.copyFileSync(TEMPLATE_DB, DB_PATH, fs.constants.COPYFILE_EXCL);
  console.log('  [OK] Created a new, empty database.');
} else {
  console.error('  [ERROR] Database template (backend\\prisma\\fresh.db) is missing. This install is incomplete.');
  process.exit(1);
}
