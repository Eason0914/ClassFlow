import express, { type Request, type Response } from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Op } from '../artifact/src/ops.ts';
import type { Stroke } from '../artifact/src/model.ts';
import { apiKeyFor } from './ai.ts';
import { NotebookService } from './service.ts';
import type { ServerConfig, Store } from './store.ts';
import { GEMINI_THINKING } from './store.ts';

export const WEBHOOK_PATH = '/api/wechat/webhook';

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

/** Field names used by common personal-WeChat bridges (wechaty, itchat-style scripts, iPad-protocol relays…). */
export function readBridgeMessage(body: any): { sender: string; text: string } {
  const pick = (...keys: string[]) => {
    for (const k of keys) {
      const v = k.split('.').reduce((o: any, p) => (o == null ? o : o[p]), body);
      if (typeof v === 'string' && v.trim()) return v.trim();
    }
    return '';
  };
  return {
    sender: pick('sender', 'from', 'talker', 'fromName', 'alias', 'remark', 'name', 'contact.name', 'data.sender'),
    text: pick('text', 'content', 'message', 'msg', 'Content', 'data.content', 'data.text'),
  };
}

export function publicServerInfo(store: Store, cfg: ServerConfig = store.config(), feat: Features = { wechat: true, desktop: false }) {
  return {
    desktop: feat.desktop,
    wechatEnabled: feat.wechat,
    provider: cfg.provider,
    geminiModel: cfg.geminiModel,
    geminiThinking: cfg.geminiThinking,
    openaiBaseUrl: cfg.openaiBaseUrl,
    openaiModel: cfg.openaiModel,
    keySet: { gemini: !!(cfg.geminiKey || process.env.GEMINI_API_KEY), openai: !!(cfg.openaiKey || process.env.OPENAI_API_KEY) },
    budgetUsd: cfg.budgetUsd,
    month: store.monthUsage(),
    prices: cfg.prices,
    exportPath: `/api/calendar/export.ics?token=${encodeURIComponent(cfg.exportToken)}`,
    syncIntervalMin: cfg.syncIntervalMin,
    wechat: { secret: cfg.wechat.secret, whitelist: cfg.wechat.whitelist, webhookPath: WEBHOOK_PATH },
  };
}

export interface Features {
  wechat: boolean;
  desktop: boolean;
}

export function createApp(store: Store, opts: { clock?: () => Date; staticDir?: string; port?: () => number; features?: Features } = {}) {
  const svc = new NotebookService(store, opts.clock);
  const feat: Features = opts.features ?? { wechat: true, desktop: false };
  const info = (c?: ServerConfig) => publicServerInfo(store, c ?? store.config(), feat);
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '20mb' }));

  const fail = (res: Response, e: unknown, code = 500) => res.status(code).json({ error: (e as any)?.message ?? String(e) });

  // ---------------------------------------------------------------- notebook
  app.get('/api/state', (_req, res) => {
    const s = svc.snapshot();
    res.json({ ...s, doodles: store.doodles(), server: info() });
  });
  app.get('/api/rev', (_req, res) => res.json({ rev: store.rev }));
  app.post('/api/op', async (req, res) => {
    try {
      const op = req.body as Op;
      if (!op || typeof op.t !== 'string') return fail(res, new Error('缺少 op'), 400);
      const r = await svc.op(op);
      res.status(r.error ? 422 : 200).json(r);
    } catch (e) {
      fail(res, e);
    }
  });
  app.post('/api/chat', async (req, res) => {
    const text = String(req.body?.text ?? '').trim();
    if (!text) return fail(res, new Error('消息是空的'), 400);
    try {
      res.json(await svc.chat(text.slice(0, 1000), 'app', null));
    } catch (e) {
      fail(res, e);
    }
  });
  app.put('/api/doodles', (req, res) => {
    const key = String(req.body?.key ?? '');
    const strokes = req.body?.strokes as Stroke[];
    if (!/^[\w.:-]{1,80}$/.test(key) || !Array.isArray(strokes)) return fail(res, new Error('涂鸦数据格式不对'), 400);
    store.saveDoodle(key, strokes);
    res.json({ ok: true });
  });

  // ---------------------------------------------------------------- backup (move a notebook between Mac / Windows / artifact)
  app.get('/api/backup', (_req, res) => {
    const name = `classflow-backup-${new Date().toISOString().slice(0, 10)}.json`;
    res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
    res.json({ format: 'classflow-backup', version: 1, exportedAt: new Date().toISOString(), data: svc.data(), doodles: store.doodles() });
  });
  app.post('/api/restore', async (req, res) => {
    try {
      const r = await svc.restore(req.body);
      res.json(r);
    } catch (e) {
      fail(res, e, 422);
    }
  });

  // ---------------------------------------------------------------- subscriptions
  app.post('/api/subscriptions', async (req, res) => {
    const { name, kind, url } = req.body ?? {};
    if (!['timetable', 'deadlines', 'auto'].includes(kind)) return fail(res, new Error('类型不对'), 400);
    const r = await svc.addSubscription(String(name || 'ManageBac'), kind, String(url ?? ''));
    res.status(r.error ? 422 : 200).json(r);
  });
  app.post('/api/sync', async (_req, res) => {
    try {
      res.json(await svc.syncAll());
    } catch (e) {
      fail(res, e);
    }
  });

  // ---------------------------------------------------------------- server settings (keys never leave the server)
  app.get('/api/server', (_req, res) => res.json({ server: info() }));
  app.put('/api/server', (req, res) => {
    const p = req.body ?? {};
    const c = store.config();
    if (['gemini', 'openai', 'none'].includes(p.provider)) c.provider = p.provider;
    if (typeof p.geminiModel === 'string' && p.geminiModel.trim()) c.geminiModel = p.geminiModel.trim();
    if (GEMINI_THINKING.includes(p.geminiThinking)) c.geminiThinking = p.geminiThinking;
    if (typeof p.geminiKey === 'string') c.geminiKey = p.geminiKey.trim();
    if (typeof p.openaiBaseUrl === 'string' && /^https?:\/\//.test(p.openaiBaseUrl)) c.openaiBaseUrl = p.openaiBaseUrl.trim();
    if (typeof p.openaiModel === 'string' && p.openaiModel.trim()) c.openaiModel = p.openaiModel.trim();
    if (typeof p.openaiKey === 'string') c.openaiKey = p.openaiKey.trim();
    if (typeof p.budgetUsd === 'number' && p.budgetUsd >= 0) c.budgetUsd = p.budgetUsd;
    if (typeof p.syncIntervalMin === 'number' && p.syncIntervalMin >= 5) c.syncIntervalMin = Math.round(p.syncIntervalMin);
    if (Array.isArray(p.whitelist)) c.wechat.whitelist = p.whitelist.map((x: unknown) => String(x).trim()).filter(Boolean).slice(0, 20);
    if (p.rotateSecret) c.wechat.secret = crypto.randomBytes(12).toString('hex');
    if (p.rotateExportToken) c.exportToken = crypto.randomBytes(18).toString('base64url');
    store.saveConfig(c);
    res.json({ server: info(c), aiReady: c.provider !== 'none' && !!apiKeyFor(c) });
  });

  // ---------------------------------------------------------------- reverse calendar subscription
  app.get('/api/calendar/export.ics', (req, res) => {
    const token = String(req.query.token ?? '');
    if (!token || !safeEqual(token, store.config().exportToken)) return res.status(403).type('text/plain').send('invalid token');
    res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
    res.setHeader('Content-Disposition', 'inline; filename="classflow.ics"');
    res.setHeader('Cache-Control', 'no-cache');
    res.send(svc.exportIcs());
  });

  // ---------------------------------------------------------------- WeChat bridge (decoupled; same chat path as the page)
  if (feat.wechat) app.post(WEBHOOK_PATH, async (req: Request, res: Response) => {
    const cfg = store.config();
    const secret = String(req.get('x-classflow-secret') ?? '');
    if (!secret || !safeEqual(secret, cfg.wechat.secret)) return res.status(401).json({ ok: false, error: 'bad secret' });
    const { sender, text } = readBridgeMessage(req.body);
    if (!cfg.wechat.whitelist.includes(sender)) return res.status(403).json({ ok: false, error: 'sender not in whitelist' });
    if (!text) return res.status(400).json({ ok: false, error: 'empty message' });
    try {
      const r = await svc.chat(text.slice(0, 1000), 'wechat', sender);
      res.json({ ok: true, reply: r.reply, parser: r.parser, intents: r.intents.map((i) => i.type), note: r.note });
    } catch (e) {
      res.status(500).json({ ok: false, error: (e as any)?.message ?? String(e) });
    }
  });
  /** Settings-page button: the server POSTs to its own webhook over real HTTP. */
  if (feat.wechat) app.post('/api/wechat/test', async (req, res) => {
    const port = opts.port?.();
    if (!port) return fail(res, new Error('服务器端口未知'), 500);
    const { sender, secret, text } = req.body ?? {};
    try {
      const r = await fetch(`http://127.0.0.1:${port}${WEBHOOK_PATH}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-classflow-secret': String(secret ?? '') },
        body: JSON.stringify({ sender: String(sender ?? ''), text: String(text ?? '') }),
      });
      res.json({ status: r.status, body: await r.json().catch(() => null) });
    } catch (e) {
      fail(res, e);
    }
  });

  app.use('/api', (_req, res) => res.status(404).json({ error: 'not found' }));

  // ---------------------------------------------------------------- built web app (PWA)
  if (opts.staticDir && fs.existsSync(opts.staticDir)) {
    app.use(express.static(opts.staticDir, { index: false, maxAge: '1h', setHeaders: (r, p) => p.endsWith('sw.js') && r.setHeader('Cache-Control', 'no-cache') }));
    app.get(/^\/(?!api\/).*/, (_req, res) => res.sendFile(path.join(opts.staticDir!, 'index.html')));
  }
  return { app, svc };
}
