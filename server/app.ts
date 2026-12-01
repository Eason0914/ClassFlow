import express, { type Request, type Response } from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Op } from '../artifact/src/ops.ts';
import type { Stroke } from '../artifact/src/model.ts';
import {
  apiKeyFor,
  parseGradesWithAi,
  parseManageBacBundleWithAi,
  parseTimetableWithAi,
  resolveAiTarget,
  sharedBudgetCap,
  sharedOpenAiBase,
  sharedOpenAiModel,
} from './ai.ts';
import { fmtDate } from './time.ts';
import {
  AuthStore,
  clearSessionCookie,
  RateLimiter,
  readCookie,
  safeEqual,
  SESSION_COOKIE,
  setSessionCookie,
  UserWorkspacePool,
  type UserRecord,
} from './auth.ts';
import { NotebookService } from './service.ts';
import type { ServerConfig, Store } from './store.ts';
import { GEMINI_THINKING } from './store.ts';

export const WEBHOOK_PATH = '/api/wechat/webhook';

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

export interface Features {
  wechat: boolean;
  desktop: boolean;
  cloud?: boolean;
  calendarSubscribe?: boolean;
}

export function publicServerInfo(
  store: Store,
  cfg: ServerConfig = store.config(),
  feat: Features = { wechat: true, desktop: false },
  user?: UserRecord,
) {
  const resolved = resolveAiTarget(cfg);
  const sharedBase = sharedOpenAiBase();
  const sharedOpenaiReady = !!process.env.OPENAI_API_KEY && cfg.openaiBaseUrl.trim().replace(/\/$/, '') === sharedBase;
  const calendarSubscribe = feat.calendarSubscribe !== false;
  return {
    desktop: feat.desktop,
    cloud: !!feat.cloud,
    wechatEnabled: feat.wechat,
    calendarSubscribe,
    username: user?.username,
    provider: cfg.provider,
    geminiModel: cfg.geminiModel,
    geminiThinking: cfg.geminiThinking,
    openaiBaseUrl: cfg.openaiBaseUrl,
    openaiModel: resolved.usingSharedKey && resolved.provider === 'openai' ? resolved.model : cfg.openaiModel,
    keySet: {
      gemini: !!(cfg.geminiKey || process.env.GEMINI_API_KEY),
      openai: !!(cfg.openaiKey || sharedOpenaiReady),
    },
    personalKeySet: {
      gemini: !!cfg.geminiKey,
      openai: !!cfg.openaiKey,
    },
    sharedAi: {
      available: !!process.env.OPENAI_API_KEY,
      active: resolved.usingSharedKey,
      baseUrl: sharedBase,
      model: sharedOpenAiModel(),
      budgetCapUsd: resolved.sharedBudgetCapUsd,
    },
    budgetUsd: cfg.budgetUsd,
    effectiveBudgetUsd: resolved.effectiveBudgetUsd,
    month: store.monthUsage(),
    prices: cfg.prices,
    exportPath: calendarSubscribe ? `/api/calendar/export.ics?token=${encodeURIComponent(cfg.exportToken)}` : '/api/calendar/export.ics',
    syncIntervalMin: cfg.syncIntervalMin,
    history: store.historyList(),
    wechat: feat.wechat ? { secret: cfg.wechat.secret, whitelist: cfg.wechat.whitelist, webhookPath: WEBHOOK_PATH } : { secret: '', whitelist: [], webhookPath: '' },
  };
}

type CtxResolver = (req: Request) => { store: Store; svc: NotebookService; user?: UserRecord };

function mountNotebookRoutes(
  app: express.Express,
  resolve: CtxResolver,
  feat: Features,
  opts: { port?: () => number } = {},
) {
  const fail = (res: Response, e: unknown, code = 500) => res.status(code).json({ error: (e as any)?.message ?? String(e) });
  const info = (req: Request, c?: ServerConfig) => {
    const { store, user } = resolve(req);
    return publicServerInfo(store, c ?? store.config(), feat, user);
  };

  // ---------------------------------------------------------------- notebook
  app.get('/api/state', (req, res) => {
    const { store, svc } = resolve(req);
    const s = svc.snapshot();
    res.json({ ...s, doodles: store.doodles(), server: info(req) });
  });
  app.get('/api/rev', (req, res) => res.json({ rev: resolve(req).store.rev }));
  app.post('/api/op', async (req, res) => {
    try {
      const op = req.body as Op;
      if (!op || typeof op.t !== 'string') return fail(res, new Error('缺少 op'), 400);
      const r = await resolve(req).svc.op(op);
      res.status(r.error ? 422 : 200).json({ ...r, server: info(req) });
    } catch (e) {
      fail(res, e);
    }
  });
  app.post('/api/undo', async (req, res) => {
    try {
      const id = typeof req.body?.id === 'string' && req.body.id.trim() ? req.body.id.trim() : undefined;
      const r = await resolve(req).svc.undo(id);
      res.status(r.error ? 422 : 200).json({ ...r, server: info(req) });
    } catch (e) {
      fail(res, e);
    }
  });
  app.post('/api/chat', async (req, res) => {
    const text = String(req.body?.text ?? '').trim();
    if (!text) return fail(res, new Error('消息是空的'), 400);
    try {
      const r = await resolve(req).svc.chat(text.slice(0, 1000), 'app', null);
      res.json({ ...r, server: info(req) });
    } catch (e) {
      fail(res, e);
    }
  });
  app.put('/api/doodles', (req, res) => {
    const key = String(req.body?.key ?? '');
    const strokes = req.body?.strokes as Stroke[];
    if (!/^[\w.:-]{1,80}$/.test(key) || !Array.isArray(strokes)) return fail(res, new Error('涂鸦数据格式不对'), 400);
    resolve(req).store.saveDoodle(key, strokes);
    res.json({ ok: true });
  });

  // ---------------------------------------------------------------- backup (move a notebook between Mac / Windows / artifact / cloud)
  app.get('/api/backup', (req, res) => {
    const { store, svc } = resolve(req);
    const name = `classflow-backup-${new Date().toISOString().slice(0, 10)}.json`;
    res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
    res.json({ format: 'classflow-backup', version: 1, exportedAt: new Date().toISOString(), data: svc.data(), doodles: store.doodles() });
  });
  app.post('/api/restore', async (req, res) => {
    try {
      const r = await resolve(req).svc.restore(req.body);
      res.json(r);
    } catch (e) {
      fail(res, e, 422);
    }
  });

  // ---------------------------------------------------------------- subscriptions
  app.post('/api/subscriptions', async (req, res) => {
    const { name, kind, url } = req.body ?? {};
    if (!['timetable', 'deadlines', 'auto'].includes(kind)) return fail(res, new Error('类型不对'), 400);
    const r = await resolve(req).svc.addSubscription(String(name || 'ManageBac'), kind, String(url ?? ''));
    res.status(r.error ? 422 : 200).json(r);
  });
  app.post('/api/sync', async (req, res) => {
    try {
      res.json(await resolve(req).svc.syncAll());
    } catch (e) {
      fail(res, e);
    }
  });
  app.post('/api/timetable/parse', async (req, res) => {
    try {
      const { store, svc } = resolve(req);
      const d = svc.data();
      const images = Array.isArray(req.body?.images) ? req.body.images : [];
      const text = typeof req.body?.text === 'string' ? req.body.text : '';
      const selectedCourses = typeof req.body?.selectedCourses === 'string' ? req.body.selectedCourses.trim() : '';
      const result = await parseTimetableWithAi(store, {
        images,
        text,
        selectedCourses: selectedCourses || undefined,
        subjects: d.settings.subjects.map((s) => s.name),
        curriculum: d.settings.curriculum ?? 'ap',
      });
      res.json(result);
    } catch (e) {
      fail(res, e, 422);
    }
  });
  app.post('/api/mb/parse', async (req, res) => {
    try {
      const { store, svc } = resolve(req);
      const d = svc.data();
      const images = Array.isArray(req.body?.images) ? req.body.images : [];
      const text = typeof req.body?.text === 'string' ? req.body.text : '';
      const defaultSubject = typeof req.body?.defaultSubject === 'string' ? req.body.defaultSubject.trim() : '';
      const result = await parseManageBacBundleWithAi(store, {
        images,
        text,
        subjects: d.settings.subjects.map((s) => s.name),
        curriculum: d.settings.curriculum ?? 'ap',
        defaultSubject: defaultSubject || undefined,
        today: fmtDate(new Date()),
      });
      res.json(result);
    } catch (e) {
      fail(res, e, 422);
    }
  });
  app.post('/api/grades/parse', async (req, res) => {
    try {
      const { store, svc } = resolve(req);
      const d = svc.data();
      const images = Array.isArray(req.body?.images) ? req.body.images : [];
      const text = typeof req.body?.text === 'string' ? req.body.text : '';
      const defaultSubject = typeof req.body?.defaultSubject === 'string' ? req.body.defaultSubject.trim() : '';
      const result = await parseGradesWithAi(store, {
        images,
        text,
        subjects: d.settings.subjects.map((s) => s.name),
        curriculum: d.settings.curriculum ?? 'ap',
        defaultSubject: defaultSubject || undefined,
        today: fmtDate(new Date()),
      });
      res.json(result);
    } catch (e) {
      fail(res, e, 422);
    }
  });

  // ---------------------------------------------------------------- server settings (keys never leave the server)
  app.get('/api/server', (req, res) => res.json({ server: info(req) }));
  app.put('/api/server', (req, res) => {
    const { store } = resolve(req);
    const p = req.body ?? {};
    const c = store.config();
    if (p.useSharedAi) {
      c.provider = 'openai';
      c.openaiBaseUrl = sharedOpenAiBase();
      c.openaiModel = sharedOpenAiModel();
      c.openaiKey = '';
      c.budgetUsd = sharedBudgetCap() ?? 2;
    } else {
      if (['gemini', 'openai', 'none'].includes(p.provider)) c.provider = p.provider;
      if (typeof p.geminiModel === 'string' && p.geminiModel.trim()) c.geminiModel = p.geminiModel.trim();
      if (GEMINI_THINKING.includes(p.geminiThinking)) c.geminiThinking = p.geminiThinking;
      if (p.clearGeminiKey) c.geminiKey = '';
      else if (typeof p.geminiKey === 'string') c.geminiKey = p.geminiKey.trim();
      if (typeof p.openaiBaseUrl === 'string' && /^https?:\/\//.test(p.openaiBaseUrl)) c.openaiBaseUrl = p.openaiBaseUrl.trim();
      if (typeof p.openaiModel === 'string' && p.openaiModel.trim()) c.openaiModel = p.openaiModel.trim();
      if (p.clearOpenaiKey) c.openaiKey = '';
      else if (typeof p.openaiKey === 'string') c.openaiKey = p.openaiKey.trim();
      if (typeof p.budgetUsd === 'number' && p.budgetUsd >= 0) c.budgetUsd = p.budgetUsd;
    }
    if (typeof p.syncIntervalMin === 'number' && p.syncIntervalMin >= 5) c.syncIntervalMin = Math.round(p.syncIntervalMin);
    if (feat.wechat) {
      if (Array.isArray(p.whitelist)) c.wechat.whitelist = p.whitelist.map((x: unknown) => String(x).trim()).filter(Boolean).slice(0, 20);
      if (p.rotateSecret) c.wechat.secret = crypto.randomBytes(12).toString('hex');
    }
    if (feat.calendarSubscribe !== false && p.rotateExportToken) c.exportToken = crypto.randomBytes(18).toString('base64url');
    store.saveConfig(c);
    res.json({ server: info(req, c), aiReady: c.provider !== 'none' && !!apiKeyFor(c) });
  });

  // ---------------------------------------------------------------- calendar export
  app.get('/api/calendar/export.ics', (req, res) => {
    const { store, svc } = resolve(req);
    if (feat.calendarSubscribe !== false) {
      const token = String(req.query.token ?? '');
      if (!token || !safeEqual(token, store.config().exportToken)) return res.status(403).type('text/plain').send('invalid token');
    }
    res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
    res.setHeader('Content-Disposition', feat.calendarSubscribe === false ? 'attachment; filename="classflow.ics"' : 'inline; filename="classflow.ics"');
    res.setHeader('Cache-Control', 'no-cache');
    res.send(svc.exportIcs());
  });

  // ---------------------------------------------------------------- WeChat bridge (single-user only)
  if (feat.wechat) {
    app.post(WEBHOOK_PATH, async (req: Request, res: Response) => {
      const { store, svc } = resolve(req);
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
    app.post('/api/wechat/test', async (req, res) => {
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
  }
}

function mountStatic(app: express.Express, staticDir?: string) {
  app.use('/api', (_req, res) => res.status(404).json({ error: 'not found' }));
  if (staticDir && fs.existsSync(staticDir)) {
    app.use(
      express.static(staticDir, {
        index: false,
        maxAge: '1h',
        setHeaders: (r, p) => {
          if (p.endsWith('sw.js') || p.endsWith('index.html')) r.setHeader('Cache-Control', 'no-cache');
          else if (p.endsWith('.woff2') || p.includes(`${path.sep}assets${path.sep}`)) r.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        },
      }),
    );
    app.get(/^\/(?!api\/).*/, (_req, res) => {
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(path.join(staticDir, 'index.html'));
    });
  }
}

export function createApp(store: Store, opts: { clock?: () => Date; staticDir?: string; port?: () => number; features?: Features } = {}) {
  const svc = new NotebookService(store, opts.clock);
  const feat: Features = opts.features ?? { wechat: true, desktop: false, cloud: false, calendarSubscribe: true };
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '20mb' }));

  app.get('/api/health', (_req, res) => res.json({ ok: true, mode: feat.desktop ? 'desktop' : 'local' }));
  app.get('/api/auth/me', (_req, res) => res.json({ authRequired: false, user: null }));

  mountNotebookRoutes(app, () => ({ store, svc }), feat, opts);
  mountStatic(app, opts.staticDir);
  return { app, svc };
}

export interface CloudAppOptions {
  auth: AuthStore;
  pool: UserWorkspacePool;
  inviteCode: string;
  maxUsers?: number;
  staticDir?: string;
  rateLimiter?: RateLimiter;
}

export function createCloudApp(opts: CloudAppOptions) {
  const { auth, pool } = opts;
  const maxUsers = opts.maxUsers ?? 10;
  const limiter = opts.rateLimiter ?? new RateLimiter(15, 15 * 60_000);
  const feat: Features = { wechat: false, desktop: false, cloud: true, calendarSubscribe: false };

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '20mb' }));

  const fail = (res: Response, msg: string, code = 400) => res.status(code).json({ error: msg });
  const ipOf = (req: Request) => String(req.ip || req.socket.remoteAddress || 'unknown');
  const currentUser = (req: Request) => auth.verifySession(readCookie(req, SESSION_COOKIE));

  // Public healthcheck & auth endpoints
  app.get('/api/health', (_req, res) => res.json({ ok: true, mode: 'cloud', users: auth.countUsers() }));
  app.get('/api/auth/me', (req, res) => {
    const user = currentUser(req);
    res.setHeader('Cache-Control', 'no-store');
    res.json({ authRequired: true, user: user ? { id: user.id, username: user.username } : null });
  });

  app.post('/api/auth/register', (req, res) => {
    if (!limiter.allow(`reg:${ipOf(req)}`)) return fail(res, '操作太频繁，请 15 分钟后再试', 429);
    const invite = String(req.body?.inviteCode ?? '').trim();
    if (!opts.inviteCode || !invite || !safeEqual(invite, opts.inviteCode)) {
      return fail(res, '邀请码不正确', 403);
    }
    if (auth.countUsers() >= maxUsers) {
      return fail(res, `注册人数已达上限（${maxUsers} 人），请联系管理员`, 403);
    }
    const username = String(req.body?.username ?? '');
    const password = String(req.body?.password ?? '');
    try {
      const user = auth.register(username, password);
      pool.get(user.id); // initialize isolated SQLite notebook
      setSessionCookie(req, res, auth.signSession(user));
      res.status(201).json({ user: { id: user.id, username: user.username } });
    } catch (e: any) {
      fail(res, e?.message ?? '注册失败', 400);
    }
  });

  app.post('/api/auth/login', (req, res) => {
    if (!limiter.allow(`login:${ipOf(req)}`)) return fail(res, '尝试次数过多，请 15 分钟后再试', 429);
    const username = String(req.body?.username ?? '');
    const password = String(req.body?.password ?? '');
    const user = auth.verify(username, password);
    if (!user) return fail(res, '用户名或密码错误', 401);
    setSessionCookie(req, res, auth.signSession(user));
    res.json({ user: { id: user.id, username: user.username } });
  });

  app.post('/api/auth/logout', (req, res) => {
    clearSessionCookie(req, res);
    res.json({ ok: true });
  });

  // Require login for all remaining /api/* routes (including /api/auth/password)
  app.use('/api', (req, res, next) => {
    const user = currentUser(req);
    if (!user) return res.status(401).json({ error: '请先登录', code: 'UNAUTHENTICATED' });
    (req as any).cfUser = user;
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  app.post('/api/auth/password', (req, res) => {
    const user = (req as any).cfUser as UserRecord;
    const oldPassword = String(req.body?.oldPassword ?? '');
    const newPassword = String(req.body?.newPassword ?? '');
    try {
      const updated = auth.changePassword(user.id, oldPassword, newPassword);
      setSessionCookie(req, res, auth.signSession(updated));
      res.json({ ok: true });
    } catch (e: any) {
      fail(res, e?.message ?? '修改密码失败', 400);
    }
  });

  mountNotebookRoutes(
    app,
    (req) => {
      const user = (req as any).cfUser as UserRecord;
      const ws = pool.get(user.id);
      return { store: ws.store, svc: ws.svc, user };
    },
    feat,
  );

  mountStatic(app, opts.staticDir);
  return { app, auth, pool };
}
