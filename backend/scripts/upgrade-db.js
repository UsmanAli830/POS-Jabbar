/**
 * Database upgrade for a CLIENT install. Called by Setup.bat on every run
 * (safe to run any number of times).
 *
 *   1. Backs up backend/prisma/dev.db to backend/backups/before-upgrade-*.db
 *   2. Brings the database structure up to date with prisma/schema.prisma
 *      ("prisma db push" WITHOUT --accept-data-loss: if an update would ever
 *      delete data it stops instead, and the backup is untouched).
 *   3. Repairs data written by older versions:
 *      - records saved with no store (e.g. entered from the Super Admin
 *        login) are given to the store when the install has exactly one store
 *      - old ledger entries are linked to their sale/purchase, so editing or
 *        cancelling an old bill reverses exactly its own entries
 *      - old purchases get their "amount paid" and line totals filled in
 *      - receipt store name defaults to the store's real name
 *
 * Usage: node backend/scripts/upgrade-db.js [path-to-db]
 */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const BACKEND = path.resolve(__dirname, '..');
// Optional argument: another database file (used for testing on a copy).
const DB_PATH = process.argv[2] ? path.resolve(process.argv[2]) : path.join(BACKEND, 'prisma', 'dev.db');
const SCHEMA = path.join(BACKEND, 'prisma', 'schema.prisma');
const BACKUPS = path.join(BACKEND, 'backups');
const DB_URL = `file:${DB_PATH.replace(/\\/g, '/')}`;

function fail(msg) {
  console.error(`  [ERROR] ${msg}`);
  process.exit(1);
}

if (!fs.existsSync(DB_PATH)) {
  console.log('  [OK] No database yet - nothing to upgrade.');
  process.exit(0);
}

// 1. Backup
const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
const backupDir = process.argv[2] ? path.dirname(DB_PATH) : BACKUPS;
fs.mkdirSync(backupDir, { recursive: true });
const backupFile = path.join(backupDir, `before-upgrade-${stamp}.db`);
const backupShown = path.relative(path.dirname(BACKEND), backupFile);
fs.copyFileSync(DB_PATH, backupFile);
console.log(`  [OK] Backup saved: ${backupShown}`);

// 2. Structure
let prismaCli;
try {
  prismaCli = require.resolve('prisma/build/index.js', { paths: [BACKEND] });
} catch {
  fail('The database update tool (prisma) is missing from this install.');
}
const push = spawnSync(process.execPath, [prismaCli, 'db', 'push', '--skip-generate', `--schema=${SCHEMA}`], {
  cwd: BACKEND,
  env: { ...process.env, DATABASE_URL: DB_URL, PRISMA_HIDE_UPDATE_MESSAGE: '1' },
  encoding: 'utf8',
});
if (push.status !== 0) {
  console.error(push.stdout || '');
  console.error(push.stderr || '');
  fail(`Database update stopped. Your data is safe; a backup is in ${backupShown}. Contact your software supplier.`);
}
console.log('  [OK] Database structure is up to date.');

// 3. Data repair
const { PrismaClient } = require(require.resolve('@prisma/client', { paths: [BACKEND] }));
const prisma = new PrismaClient({ datasources: { db: { url: DB_URL } } });

async function repair() {
  let changes = 0;

  // 3a. Records with no store -> the only store.
  // Real stores are the ones with staff logins (older versions also created a
  // "company" row for every product brand).
  const stores = await prisma.company.findMany({ where: { employees: { some: {} } }, select: { id: true, name: true } });
  if (stores.length === 1) {
    const storeId = stores[0].id;
    const tables = [
      'productRec', 'customerRec', 'sellerRec', 'saleMain', 'purMain', 'manualSaleRtnMain', 'purRtnMain',
      'recovery', 'expenceRecord', 'cashFlowMAIN', 'damagedStock', 'bookingSheet', 'brand', 'color',
      'estimate', 'assetRec', 'transactionHistoryLog', 'cancelledDocument',
    ];
    for (const t of tables) {
      if (!prisma[t]) continue;
      const r = await prisma[t].updateMany({ where: { companyId: null }, data: { companyId: storeId } });
      if (r.count) console.log(`  [FIX] ${r.count} ${t} record(s) moved into store "${stores[0].name}".`);
      changes += r.count;
    }
    const staff = await prisma.employeeRec.updateMany({ where: { companyId: null, role: { not: 'SUPER_ADMIN' } }, data: { companyId: storeId } });
    if (staff.count) console.log(`  [FIX] ${staff.count} staff login(s) moved into store "${stores[0].name}".`);
    changes += staff.count;
  } else if (stores.length > 1) {
    const orphans = await prisma.productRec.count({ where: { companyId: null } });
    if (orphans) console.log(`  [NOTE] ${orphans} product(s) have no store. With several stores they are left as they are.`);
  }

  // 3b. Link old ledger entries to their bills.
  const unlinked = await prisma.cashFlowMAIN.findMany({ where: { refType: null }, select: { id: true, description: true, companyId: true } });
  if (unlinked.length) {
    const sales = await prisma.saleMain.findMany({ select: { id: true, invoiceNumber: true, companyId: true } });
    const byRef = new Map(); // "INV-x|companyId" -> sale ids
    const add = (ref, s) => {
      const key = `${ref}|${s.companyId ?? ''}`;
      if (!byRef.has(key)) byRef.set(key, new Set());
      byRef.get(key).add(s.id);
    };
    for (const s of sales) {
      add(`INV-${s.id}`, s);
      if (s.invoiceNumber) add(`INV-${s.invoiceNumber}`, s);
    }
    const purchases = new Set((await prisma.purMain.findMany({ select: { id: true } })).map(p => p.id));
    for (const m of unlinked) {
      const d = m.description || '';
      let match = d.match(/^(?:Invoice|Payment Received): (INV-\d+) \(/) || d.match(/^Walk-in Sale: (INV-\d+)$/);
      if (match) {
        const candidates = byRef.get(`${match[1]}|${m.companyId ?? ''}`);
        if (candidates && candidates.size === 1) {
          await prisma.cashFlowMAIN.update({ where: { id: m.id }, data: { refType: 'SALE', refId: [...candidates][0] } });
          changes++;
        }
        continue;
      }
      match = d.match(/^Purchase Invoice ID (\d+) \(Paid: Rs\. ([\d.]+)/);
      if (match && purchases.has(Number(match[1]))) {
        const purId = Number(match[1]);
        await prisma.cashFlowMAIN.update({ where: { id: m.id }, data: { refType: 'PURCHASE', refId: purId } });
        const pur = await prisma.purMain.findUnique({ where: { id: purId } });
        if (pur && !pur.paidAmount && Number(match[2]) > 0) {
          await prisma.purMain.update({ where: { id: purId }, data: { paidAmount: Number(match[2]) } });
        }
        changes++;
      }
    }
  }

  // 3b-2. Older versions of the Sale screen pre-selected the FIRST account in
  // the list ("Accounts Payable") as the account receiving the cash, so sale
  // cash was booked against supplier dues instead of the till. Move the cash
  // side of sale/payment entries that landed on a non-cash account to Cash in
  // Till.
  const NOT_CASH = /payable|receivable|inventory|fixed asset|revenue|income|expense|cogs|cost of goods|capital|earnings|loan|tax|salar|wages|return/i;
  const isCash = (h) => !h.customerRecId && !h.sellerRecId && !NOT_CASH.test(h.name)
    && (/cash|bank|till|counter|wallet|easypaisa|jazzcash|account/i.test(h.name) || /^asset/i.test(h.finHeadMainGroup?.name || ''));
  let till = await prisma.finHead.findFirst({ where: { name: 'Cash in Till', customerRecId: null, sellerRecId: null }, orderBy: { id: 'asc' } });
  const saleCashEntries = await prisma.cashFlowMAIN.findMany({
    where: {
      OR: [
        { refType: 'SALE' },
        { description: { startsWith: 'Walk-in Sale:' } },
        { description: { startsWith: 'Payment Received:' } },
      ],
    },
    include: { details: { include: { finHead: { include: { finHeadMainGroup: true } } } } },
  });
  let movedCash = 0;
  for (const m of saleCashEntries) {
    for (const d of m.details) {
      // The cash side of a sale is a DEBIT that is not the customer's account.
      if (d.transactionType !== 'DR' || !d.finHead || d.finHead.customerRecId) continue;
      if (isCash(d.finHead)) continue;
      if (!till) till = await prisma.finHead.create({ data: { name: 'Cash in Till' } });
      await prisma.cashFlowDTL.update({ where: { id: d.id }, data: { finHeadId: till.id } });
      movedCash++;
    }
  }
  // Same mistake on the Customer Dues / Vendor Dues screens: a payment between
  // a customer/vendor and "Accounts Payable"/"Accounts Receivable" (a pairing
  // the app never makes on purpose) was meant to be cash.
  const twoLine = await prisma.cashFlowMAIN.findMany({
    include: { details: { include: { finHead: true } } },
  });
  for (const m of twoLine) {
    if (m.details.length !== 2) continue;
    const party = m.details.find(d => d.finHead && (d.finHead.customerRecId || d.finHead.sellerRecId));
    const other = m.details.find(d => d !== party);
    if (!party || !other || !other.finHead) continue;
    if (!/^accounts (payable|receivable)$/i.test(other.finHead.name.trim())) continue;
    if (!till) till = await prisma.finHead.create({ data: { name: 'Cash in Till' } });
    await prisma.cashFlowDTL.update({ where: { id: other.id }, data: { finHeadId: till.id } });
    movedCash++;
  }
  if (movedCash) {
    console.log(`  [FIX] ${movedCash} sale cash entr${movedCash === 1 ? 'y' : 'ies'} moved from a wrong account (e.g. Accounts Payable) to Cash in Till.`);
    changes += movedCash;
  }

  // 3c. Old purchase lines/totals.
  const oldLines = await prisma.purDtl.findMany({ where: { netAmount: 0, qty: { gt: 0 }, price: { gt: 0 } } });
  for (const l of oldLines) {
    const v = Math.round(l.qty * l.price * 100) / 100;
    await prisma.purDtl.update({ where: { id: l.id }, data: { grossAmount: v, netAmount: v } });
    changes++;
  }
  const oldHeads = await prisma.purMain.findMany({ where: { grossAmount: 0, totalAmount: { gt: 0 } } });
  for (const p of oldHeads) {
    await prisma.purMain.update({ where: { id: p.id }, data: { grossAmount: p.totalAmount } });
    changes++;
  }

  // 3d. Receipt header: the store's real name instead of the built-in sample name.
  const sample = ['Ali Sanitary Store', 'Ammad Sanitary'];
  for (const s of await prisma.storeSettings.findMany({ where: { companyId: { not: null }, storeName: { in: sample } }, include: { company: true } })) {
    if (s.company?.name) {
      await prisma.storeSettings.update({ where: { id: s.id }, data: { storeName: s.company.name } });
      console.log(`  [FIX] Receipt store name set to "${s.company.name}".`);
      changes++;
    }
  }

  console.log(changes ? `  [OK] Data repair finished (${changes} fix(es)).` : '  [OK] Data checked - nothing to repair.');
}

repair()
  .catch((e) => {
    console.error(e);
    fail(`Data repair failed. Your data is safe; a backup is in ${backupShown}.`);
  })
  .finally(() => prisma.$disconnect());
