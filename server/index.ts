import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.ts';
import { Store } from './store.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT || 3460);
const HOST = process.env.HOST || '127.0.0.1';
const store = new Store(process.env.CLASSFLOW_DB || path.join(root, 'data', 'classflow.db'));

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

const { app, svc } = createApp(store, { staticDir: path.join(root, 'dist-web'), port: () => PORT });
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
