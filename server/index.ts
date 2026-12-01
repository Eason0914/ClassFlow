import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp, createCloudApp } from './app.ts';
import { AuthStore, backupCloudData, UserWorkspacePool } from './auth.ts';
import { cloudDefaultConfig, Store } from './store.ts';

function resolveBaseDir(): string {
  // Works both in ESM (`tsx server/index.ts`) and bundled CJS (`node server.cjs`).
  if (typeof __dirname !== 'undefined') return __dirname;
  return path.dirname(fileURLToPath(import.meta.url));
}

const here = resolveBaseDir();
const bundled = fs.existsSync(path.join(here, 'web', 'index.html'));
const root = bundled ? here : path.resolve(here, '..');
const dataDir = path.resolve(process.env.CLASSFLOW_DATA_DIR || path.join(root, 'data'));
const staticDir = path.resolve(process.env.CLASSFLOW_STATIC_DIR || (bundled ? path.join(here, 'web') : path.join(root, 'dist-web')));

// Built-in CLI utilities (so bundled single-file server.cjs handles backup & user admin with zero extra deps)
const args = process.argv.slice(2);
if (args[0] === '--backup') {
  const dest = path.resolve(args[1] || process.env.CLASSFLOW_BACKUP_DIR || path.join(root, 'backups'));
  const keepDays = Math.max(1, Number(args[2] || process.env.CLASSFLOW_BACKUP_KEEP_DAYS || 14));
  const r = backupCloudData(dataDir, dest, keepDays);
  console.log(`[backup] ${r.snapshotDir} (${r.files.length} files${r.pruned.length ? `, pruned ${r.pruned.join(',')}` : ''})`);
  process.exit(0);
}
if (args[0] === '--users') {
  const auth = new AuthStore(path.join(dataDir, 'auth.db'), process.env.CLASSFLOW_SESSION_SECRET);
  const users = auth.listUsers();
  if (!users.length) console.log('(no users registered)');
  for (const u of users) console.log(`${u.id}\t${u.username}\tcreated=${u.createdAt}`);
  process.exit(0);
}
if (args[0] === '--reset-password') {
  const [, username, newPassword] = args;
  if (!username || !newPassword) {
    console.error('Usage: node server.cjs --reset-password <username> <newPassword>');
    process.exit(1);
  }
  const auth = new AuthStore(path.join(dataDir, 'auth.db'), process.env.CLASSFLOW_SESSION_SECRET);
  const u = auth.resetPassword(username, newPassword);
  console.log(`Password reset for ${u.username} (${u.id}); old sessions revoked.`);
  process.exit(0);
}
if (args[0] === '--delete-user') {
  const [, username] = args;
  if (!username) {
    console.error('Usage: node server.cjs --delete-user <username>');
    process.exit(1);
  }
  const auth = new AuthStore(path.join(dataDir, 'auth.db'), process.env.CLASSFLOW_SESSION_SECRET);
  const u = auth.deleteUser(username);
  if (!u) {
    console.error(`User not found: ${username}`);
    process.exit(1);
  }
  console.log(`Deleted user ${u.username} (${u.id}) from auth.db. Their data file remains at ${path.join(dataDir, 'users', `${u.id}.db`)} until you remove it.`);
  process.exit(0);
}

const PORT = Number(process.env.PORT || 3460);
const HOST = process.env.HOST || '127.0.0.1';
const multiUser = process.env.CLASSFLOW_MULTIUSER === '1' || process.env.CLASSFLOW_MULTIUSER === 'true';

if (multiUser) {
  const inviteCode = (process.env.CLASSFLOW_INVITE_CODE || '').trim();
  const maxUsers = Math.max(1, Number(process.env.CLASSFLOW_MAX_USERS || 10));
  if (!inviteCode) console.warn('[warn] CLASSFLOW_INVITE_CODE is empty; new registrations are disabled.');
  const auth = new AuthStore(path.join(dataDir, 'auth.db'), process.env.CLASSFLOW_SESSION_SECRET);
  const pool = new UserWorkspacePool(dataDir, { defaultConfig: cloudDefaultConfig });
  const { app } = createCloudApp({ auth, pool, inviteCode, maxUsers, staticDir });

  app.listen(PORT, HOST, () => {
    console.log(`ClassFlow Cloud ▸ http://${HOST}:${PORT}  (multi-user, users=${auth.countUsers()}/${maxUsers})`);
    console.log(`  Data dir ▸ ${dataDir}`);
  });

  const syncMinutes = Math.max(5, Number(process.env.CLASSFLOW_SYNC_INTERVAL_MIN || 60));
  const tick = async () => {
    try {
      await pool.syncAllUsers(auth.listUsers());
    } catch (e) {
      console.warn('[sync] loop error', e);
    }
    setTimeout(tick, syncMinutes * 60_000);
  };
  setTimeout(tick, syncMinutes * 60_000);
} else {
  const store = new Store(process.env.CLASSFLOW_DB || path.join(dataDir, 'classflow.db'));

  // first-run convenience: let .env seed the WeChat secret / whitelist
  {
    const c = store.config();
    let changed = false;
    if (process.env.CLASSFLOW_WECHAT_SECRET && c.wechat.secret !== process.env.CLASSFLOW_WECHAT_SECRET) {
      c.wechat.secret = process.env.CLASSFLOW_WECHAT_SECRET;
      changed = true;
    }
    if (process.env.CLASSFLOW_WECHAT_WHITELIST) {
      c.wechat.whitelist = process.env.CLASSFLOW_WECHAT_WHITELIST.split(',').map((x) => x.trim()).filter(Boolean);
      changed = true;
    }
    if (changed) store.saveConfig(c);
  }

  const { app, svc } = createApp(store, { staticDir, port: () => PORT });
  svc.data(); // seed demo notebook on first run

  app.listen(PORT, HOST, () => {
    console.log(`ClassFlow ▸ http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`);
    console.log(`  WeChat webhook ▸ POST http://${HOST}:${PORT}/api/wechat/webhook  (header x-classflow-secret)`);
  });

  // scheduled subscription refresh
  const tick = async () => {
    try {
      const r = await svc.syncAll();
      if (r.error) console.warn('[sync]', r.error);
    } catch (e) {
      console.warn('[sync] failed', e);
    }
    setTimeout(tick, Math.max(5, store.config().syncIntervalMin) * 60_000);
  };
  setTimeout(tick, Math.max(5, store.config().syncIntervalMin) * 60_000);
}
