// Lightweight single-process multi-user authentication & per-user SQLite workspace isolation.
import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Request, Response } from 'express';
import { NotebookService } from './service.ts';
import { Store, type ServerConfig } from './store.ts';

export const SESSION_COOKIE = 'cf_session';
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

export interface UserRecord {
  id: string;
  username: string;
  tokenVersion: number;
  createdAt: string;
}

interface UserRow {
  id: string;
  username: string;
  password_hash: string;
  token_version: number;
  created_at: string;
}

export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

function verifyPassword(password: string, stored: string): boolean {
  const parts = stored.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, hex] = parts;
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(hex, 'hex');
  return derived.length === expected.length && crypto.timingSafeEqual(derived, expected);
}

export function validateUsername(raw: string): { ok: true; username: string } | { ok: false; error: string } {
  const username = raw.trim();
  if (username.length < 2 || username.length > 24) return { ok: false, error: '用户名长度需在 2–24 个字符之间' };
  if (/[\r\n\t\0/\\]/.test(username)) return { ok: false, error: '用户名不能包含斜杠或控制字符' };
  return { ok: true, username };
}

export function validatePassword(raw: string): { ok: true; password: string } | { ok: false; error: string } {
  if (typeof raw !== 'string' || raw.length < 6) return { ok: false, error: '密码至少需要 6 位' };
  if (raw.length > 128) return { ok: false, error: '密码过长（最多 128 位）' };
  return { ok: true, password: raw };
}

export class AuthStore {
  db: DatabaseSync;
  private secret: string;

  constructor(file: string, sessionSecret?: string) {
    if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    if (file !== ':memory:') this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        username TEXT NOT NULL,
        username_key TEXT UNIQUE NOT NULL,
        password_hash TEXT NOT NULL,
        token_version INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `);
    this.secret = sessionSecret?.trim() || this.loadOrCreateSecret();
  }

  private loadOrCreateSecret(): string {
    const row = this.db.prepare('SELECT value FROM meta WHERE key = ?').get('session_secret') as { value: string } | undefined;
    if (row?.value) return row.value;
    const generated = crypto.randomBytes(32).toString('hex');
    this.db.prepare('INSERT INTO meta(key, value) VALUES (?, ?)').run('session_secret', generated);
    return generated;
  }

  countUsers(): number {
    const row = this.db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number };
    return Number(row.n);
  }

  listUsers(): UserRecord[] {
    const rows = this.db.prepare('SELECT id, username, token_version, created_at FROM users ORDER BY created_at ASC').all() as Omit<UserRow, 'password_hash'>[];
    return rows.map((r) => ({ id: r.id, username: r.username, tokenVersion: Number(r.token_version), createdAt: r.created_at }));
  }

  findById(id: string): UserRecord | null {
    const r = this.db.prepare('SELECT id, username, token_version, created_at FROM users WHERE id = ?').get(id) as Omit<UserRow, 'password_hash'> | undefined;
    return r ? { id: r.id, username: r.username, tokenVersion: Number(r.token_version), createdAt: r.created_at } : null;
  }

  findByUsername(username: string): UserRecord | null {
    const r = this.db.prepare('SELECT id, username, token_version, created_at FROM users WHERE username_key = ?').get(username.trim().toLowerCase()) as Omit<UserRow, 'password_hash'> | undefined;
    return r ? { id: r.id, username: r.username, tokenVersion: Number(r.token_version), createdAt: r.created_at } : null;
  }

  register(rawUsername: string, rawPassword: string): UserRecord {
    const u = validateUsername(rawUsername);
    if (!u.ok) throw new Error(u.error);
    const p = validatePassword(rawPassword);
    if (!p.ok) throw new Error(p.error);
    const key = u.username.toLowerCase();
    if (this.findByUsername(key)) throw new Error('该用户名已被注册');
    const id = `u_${crypto.randomBytes(6).toString('hex')}`;
    const createdAt = new Date().toISOString();
    this.db
      .prepare('INSERT INTO users(id, username, username_key, password_hash, token_version, created_at) VALUES (?, ?, ?, ?, 1, ?)')
      .run(id, u.username, key, hashPassword(p.password), createdAt);
    return { id, username: u.username, tokenVersion: 1, createdAt };
  }

  verify(rawUsername: string, rawPassword: string): UserRecord | null {
    const key = rawUsername.trim().toLowerCase();
    const r = this.db.prepare('SELECT id, username, password_hash, token_version, created_at FROM users WHERE username_key = ?').get(key) as UserRow | undefined;
    if (!r) return null;
    if (!verifyPassword(rawPassword, r.password_hash)) return null;
    return { id: r.id, username: r.username, tokenVersion: Number(r.token_version), createdAt: r.created_at };
  }

  changePassword(userId: string, oldPassword: string, newPassword: string): UserRecord {
    const p = validatePassword(newPassword);
    if (!p.ok) throw new Error(p.error);
    const r = this.db.prepare('SELECT id, username, password_hash, token_version, created_at FROM users WHERE id = ?').get(userId) as UserRow | undefined;
    if (!r) throw new Error('账号不存在');
    if (!verifyPassword(oldPassword, r.password_hash)) throw new Error('原密码不正确');
    const nextVersion = Number(r.token_version) + 1;
    this.db.prepare('UPDATE users SET password_hash = ?, token_version = ? WHERE id = ?').run(hashPassword(p.password), nextVersion, userId);
    return { id: r.id, username: r.username, tokenVersion: nextVersion, createdAt: r.created_at };
  }

  resetPassword(rawUsername: string, newPassword: string): UserRecord {
    const p = validatePassword(newPassword);
    if (!p.ok) throw new Error(p.error);
    const key = rawUsername.trim().toLowerCase();
    const r = this.db.prepare('SELECT id, username, token_version, created_at FROM users WHERE username_key = ?').get(key) as Omit<UserRow, 'password_hash'> | undefined;
    if (!r) throw new Error(`找不到用户：${rawUsername}`);
    const nextVersion = Number(r.token_version) + 1;
    this.db.prepare('UPDATE users SET password_hash = ?, token_version = ? WHERE id = ?').run(hashPassword(p.password), nextVersion, r.id);
    return { id: r.id, username: r.username, tokenVersion: nextVersion, createdAt: r.created_at };
  }

  deleteUser(rawUsername: string): UserRecord | null {
    const user = this.findByUsername(rawUsername);
    if (!user) return null;
    this.db.prepare('DELETE FROM users WHERE id = ?').run(user.id);
    return user;
  }

  signSession(user: UserRecord, now = Date.now()): string {
    const payload = Buffer.from(JSON.stringify({ uid: user.id, v: user.tokenVersion, exp: now + SESSION_TTL_MS })).toString('base64url');
    const sig = crypto.createHmac('sha256', this.secret).update(payload).digest('base64url');
    return `${payload}.${sig}`;
  }

  verifySession(token: string | undefined, now = Date.now()): UserRecord | null {
    if (!token || !token.includes('.')) return null;
    const [payload, sig] = token.split('.', 2);
    if (!payload || !sig) return null;
    const expected = crypto.createHmac('sha256', this.secret).update(payload).digest('base64url');
    if (!safeEqual(sig, expected)) return null;
    try {
      const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { uid?: string; v?: number; exp?: number };
      if (!data.uid || typeof data.v !== 'number' || typeof data.exp !== 'number' || data.exp < now) return null;
      const user = this.findById(data.uid);
      if (!user || user.tokenVersion !== data.v) return null;
      return user;
    } catch {
      return null;
    }
  }
}

export function readCookie(req: Request, name: string): string | undefined {
  const header = req.headers.cookie;
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    const k = part.slice(0, eq).trim();
    if (k === name) return decodeURIComponent(part.slice(eq + 1).trim());
  }
  return undefined;
}

export function setSessionCookie(req: Request, res: Response, token: string) {
  const isSecure = req.secure || req.get('x-forwarded-proto') === 'https';
  const attrs = [
    `${SESSION_COOKIE}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`,
  ];
  if (isSecure) attrs.push('Secure');
  res.setHeader('Set-Cookie', attrs.join('; '));
}

export function clearSessionCookie(req: Request, res: Response) {
  const isSecure = req.secure || req.get('x-forwarded-proto') === 'https';
  const attrs = [`${SESSION_COOKIE}=`, 'Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=0'];
  if (isSecure) attrs.push('Secure');
  res.setHeader('Set-Cookie', attrs.join('; '));
}

/** Simple bounded per-IP fixed-window rate limiter for auth endpoints. */
export class RateLimiter {
  private hits = new Map<string, { count: number; resetAt: number }>();
  constructor(private maxHits = 15, private windowMs = 15 * 60_000) {}

  allow(key: string, now = Date.now()): boolean {
    if (this.hits.size > 2000) {
      for (const [k, v] of this.hits) if (v.resetAt <= now) this.hits.delete(k);
    }
    const cur = this.hits.get(key);
    if (!cur || cur.resetAt <= now) {
      this.hits.set(key, { count: 1, resetAt: now + this.windowMs });
      return true;
    }
    if (cur.count >= this.maxHits) return false;
    cur.count += 1;
    return true;
  }
}

export interface UserWorkspace {
  store: Store;
  svc: NotebookService;
}

export class UserWorkspacePool {
  private pool = new Map<string, UserWorkspace>();
  constructor(
    private dataDir: string | ':memory:',
    private opts: { clock?: () => Date; defaultConfig?: () => ServerConfig } = {},
  ) {}

  get(userId: string): UserWorkspace {
    if (!/^u_[a-f0-9]{8,24}$/.test(userId)) throw new Error('无效用户 ID');
    const existing = this.pool.get(userId);
    if (existing) return existing;
    const dbPath = this.dataDir === ':memory:' ? ':memory:' : path.join(this.dataDir, 'users', `${userId}.db`);
    const store = new Store(dbPath, this.opts.defaultConfig);
    const svc = new NotebookService(store, this.opts.clock, { seedDemo: false });
    svc.data();
    const ws = { store, svc };
    this.pool.set(userId, ws);
    return ws;
  }

  /** Sequentially refresh ManageBac subscriptions for all users (keeps 1GiB RAM & 5Mbps bandwidth calm). */
  async syncAllUsers(users: UserRecord[]): Promise<void> {
    for (const u of users) {
      try {
        const { svc } = this.get(u.id);
        const r = await svc.syncAll();
        if (r.error) console.warn(`[sync:${u.username}]`, r.error);
      } catch (e) {
        console.warn(`[sync:${u.username}] failed`, e);
      }
    }
  }
}

/** Atomically hot-backup auth.db + every user SQLite file using VACUUM INTO, pruning snapshots older than keepDays. */
export function backupCloudData(dataDir: string, backupRoot: string, keepDays = 14): { snapshotDir: string; files: string[]; pruned: string[] } {
  const stamp = new Date().toISOString().slice(0, 10);
  const snapshotDir = path.join(backupRoot, stamp);
  fs.mkdirSync(snapshotDir, { recursive: true });

  const targets: { src: string; dst: string }[] = [];
  const authDb = path.join(dataDir, 'auth.db');
  if (fs.existsSync(authDb)) targets.push({ src: authDb, dst: path.join(snapshotDir, 'auth.db') });

  const usersDir = path.join(dataDir, 'users');
  if (fs.existsSync(usersDir)) {
    fs.mkdirSync(path.join(snapshotDir, 'users'), { recursive: true });
    for (const name of fs.readdirSync(usersDir)) {
      if (name.endsWith('.db')) targets.push({ src: path.join(usersDir, name), dst: path.join(snapshotDir, 'users', name) });
    }
  }

  // Fallback for single-user db if present
  const singleDb = path.join(dataDir, 'classflow.db');
  if (fs.existsSync(singleDb)) targets.push({ src: singleDb, dst: path.join(snapshotDir, 'classflow.db') });

  const files: string[] = [];
  for (const t of targets) {
    if (fs.existsSync(t.dst)) fs.rmSync(t.dst, { force: true });
    const db = new DatabaseSync(t.src);
    try {
      const escaped = t.dst.replace(/'/g, "''");
      db.exec(`VACUUM INTO '${escaped}'`);
    } finally {
      db.close();
    }
    files.push(path.relative(snapshotDir, t.dst));
  }

  // Prune snapshots older than keepDays
  const cutoff = Date.now() - Math.max(1, keepDays) * 24 * 60 * 60 * 1000;
  const pruned: string[] = [];
  if (fs.existsSync(backupRoot)) {
    for (const entry of fs.readdirSync(backupRoot)) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(entry)) continue;
      const ts = Date.parse(`${entry}T00:00:00Z`);
      if (Number.isFinite(ts) && ts < cutoff) {
        fs.rmSync(path.join(backupRoot, entry), { recursive: true, force: true });
        pruned.push(entry);
      }
    }
  }
  return { snapshotDir, files, pruned };
}
