import fs from 'fs';
import path from 'path';
import dotenv from 'dotenv';

// DB_PATH below reads DATABASE_URL at import time; make sure .env is loaded
// regardless of import order (dotenv never overrides already-set variables).
dotenv.config();

/**
 * The backend folder (the one holding prisma/schema.prisma), whether this code
 * runs from source (backend/utils) or compiled (backend/dist/utils).
 *
 * Paths must not be built from a module's own __dirname: compiled code lives
 * one level deeper under dist/, so "../prisma/dev.db" pointed at
 * dist/prisma/dev.db (which never exists) and production backups silently
 * backed up nothing.
 */
function findBackendRoot(): string {
  const candidates = [path.resolve(__dirname, '..'), path.resolve(__dirname, '../..'), process.cwd()];
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'prisma', 'schema.prisma'))) return dir;
  }
  return candidates[0];
}

export const BACKEND_ROOT = findBackendRoot();

/**
 * The SQLite file Prisma actually uses. Prisma resolves a relative
 * "file:./x.db" against the prisma/ folder (where schema.prisma lives).
 */
function resolveDbPath(): string {
  const url = process.env.DATABASE_URL || 'file:./dev.db';
  const raw = url.replace(/^file:/, '').split('?')[0];
  return path.isAbsolute(raw) ? raw : path.resolve(BACKEND_ROOT, 'prisma', raw);
}

export const DB_PATH = resolveDbPath();
export const BACKUPS_DIR = path.join(BACKEND_ROOT, 'backups');
