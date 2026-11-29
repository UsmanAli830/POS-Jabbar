import { Router } from 'express';
import fs from 'fs';
import path from 'path';
import { runDatabaseBackup } from '../scripts/backup';
import { authenticate, requireSuperAdmin, AuthenticatedRequest } from '../middleware/auth';
import { BACKUPS_DIR } from '../utils/paths';
import prisma from '../db';

const router = Router();

// Backups contain the WHOLE database (every tenant). The software supplier
// (Super Admin) may always use them. A store's own admin may use them only
// when this installation holds that one store and no other (the normal
// client install), because then the whole database is that store's own data.
// With two or more stores, store admins are refused, so no store can ever
// download another store's data.
router.use(authenticate);
router.use(async (req: AuthenticatedRequest, res, next) => {
  try {
    if (req.user?.role === 'SUPER_ADMIN') return next();
    const isStoreAdmin = req.user?.role === 'ADMIN' || req.user?.isAdmin === true;
    if (isStoreAdmin && req.user?.companyId) {
      const stores = await prisma.company.findMany({ where: { employees: { some: {} } }, select: { id: true } });
      if (stores.length === 1 && stores[0].id === req.user.companyId) return next();
    }
    return requireSuperAdmin(req, res, next);
  } catch (e) {
    return res.status(500).json({ error: 'Failed to check backup permission' });
  }
});

// GET /api/backup/list - List all local backup files
router.get('/list', async (req: AuthenticatedRequest, res) => {
  try {
    if (!fs.existsSync(BACKUPS_DIR)) {
      fs.mkdirSync(BACKUPS_DIR, { recursive: true });
    }

    const files = fs.readdirSync(BACKUPS_DIR)
      .filter(f => f.endsWith('.db'))
      .map(f => {
        const fullPath = path.join(BACKUPS_DIR, f);
        const stats = fs.statSync(fullPath);
        return {
          filename: f,
          sizeBytes: stats.size,
          sizeFormatted: `${(stats.size / 1024 / 1024).toFixed(2)} MB`,
          createdAt: stats.mtime.toISOString(),
          time: stats.mtime.getTime()
        };
      })
      .sort((a, b) => b.time - a.time);

    res.json({
      backups: files,
      totalCount: files.length,
      storageDirectory: BACKUPS_DIR,
      scheduleInterval: 'Every 6 hours (00:00, 06:00, 12:00, 18:00)'
    });
  } catch (error: any) {
    console.error('List backups error:', error);
    res.status(500).json({ error: 'Failed to list database backups' });
  }
});

// POST /api/backup/create - Trigger an instant manual backup snapshot
router.post('/create', async (req: AuthenticatedRequest, res) => {
  try {
    const backupPath = await runDatabaseBackup();
    const filename = path.basename(backupPath);
    const stats = fs.statSync(backupPath);

    res.json({
      message: 'Database backup snapshot created successfully!',
      filename,
      sizeFormatted: `${(stats.size / 1024 / 1024).toFixed(2)} MB`,
      createdAt: stats.mtime.toISOString()
    });
  } catch (error: any) {
    console.error('Manual backup error:', error);
    res.status(500).json({ error: 'Failed to create database backup' });
  }
});

// GET /api/backup/download/:filename - Download a specific backup snapshot
router.get('/download/:filename', async (req: AuthenticatedRequest, res) => {
  try {
    const filename = String(req.params.filename || '');
    // Security check: prevent directory traversal
    if (!filename || filename.includes('..') || !filename.endsWith('.db')) {
      return res.status(400).json({ error: 'Invalid backup filename requested' });
    }

    const filePath = path.join(BACKUPS_DIR, filename);
    if (!fs.existsSync(filePath)) {
      return res.status(404).json({ error: 'Backup file not found on disk' });
    }

    res.download(filePath, filename);
  } catch (error: any) {
    console.error('Download backup error:', error);
    res.status(500).json({ error: 'Failed to download backup' });
  }
});

export default router;
