// The riso UI talks to a Backend. In the claude.ai artifact everything runs in the page; in the local
// build the server owns the data (so the WeChat webhook and the page always see the same notebook).
import type { AppData, Stroke, Subscription } from '../../artifact/src/model.ts';
import type { Intent } from '../../shared/types.ts';
import { applyOp, resyncDemoSubs, type ImportedCourseItem, type ImportedGradeItem, type ImportedTaskItem, type Op, type OpEnv } from '../../artifact/src/ops.ts';
import { buildDemo, demoProvider } from '../../artifact/src/demo.ts';
import { clone, handleMessage, replan } from '../../artifact/src/engine.ts';
import { buildExport, parseIcsText } from '../../artifact/src/icsb.ts';
import { openPersist, type Persist } from '../../artifact/src/lib/persist.ts';
import { aiParse, getSample } from '../../artifact/src/lib/ai.ts';

export interface ChatReply {
  data: AppData;
  reply: string;
  parser: string;
  intents: Intent[];
  note?: string;
  server?: ServerInfo;
}

export interface ServerInfo {
  desktop: boolean;
  cloud?: boolean;
  wechatEnabled: boolean;
  calendarSubscribe?: boolean;
  username?: string;
  provider: 'gemini' | 'openai' | 'none';
  geminiModel: string;
  geminiThinking?: 'auto' | 'low' | 'medium' | 'high';
  openaiBaseUrl: string;
  openaiModel: string;
  keySet: { gemini: boolean; openai: boolean };
  personalKeySet?: { gemini: boolean; openai: boolean };
  sharedAi?: { available: boolean; active: boolean; baseUrl: string; model: string; budgetCapUsd: number | null };
  budgetUsd: number;
  effectiveBudgetUsd?: number;
  month: { calls: number; tokensIn: number; tokensOut: number; costUsd: number };
  prices: Record<string, { in: number; out: number }>;
  exportPath: string;
  syncIntervalMin: number;
  history?: { id: string; ts: string; label: string }[];
  wechat: { secret: string; whitelist: string[]; webhookPath: string };
}

export interface ServerPatch {
  provider?: ServerInfo['provider'];
  geminiModel?: string;
  geminiThinking?: 'auto' | 'low' | 'medium' | 'high';
  geminiKey?: string;
  clearGeminiKey?: boolean;
  openaiBaseUrl?: string;
  openaiModel?: string;
  openaiKey?: string;
  clearOpenaiKey?: boolean;
  useSharedAi?: boolean;
  budgetUsd?: number;
  syncIntervalMin?: number;
  whitelist?: string[];
  rotateSecret?: boolean;
  rotateExportToken?: boolean;
}

export interface Backend {
  mode: 'artifact' | 'server';
  initial(): AppData;
  load(): Promise<{ data: AppData | null; doodles: Record<string, Stroke[]>; persistMode: string; server?: ServerInfo }>;
  op(cur: AppData, op: Op): Promise<{ data: AppData; error?: string; message?: string; server?: ServerInfo }>;
  chat(cur: AppData, text: string, channel: 'app' | 'wechat', sender: string | null): Promise<ChatReply>;
  saveDoodle(key: string, strokes: Stroke[]): void;
  aiAvailable(): Promise<boolean>;
  exportIcs(cur: AppData): Promise<string>;
  /** Whole-notebook backup as JSON text, and restore from one. */
  backup(cur: AppData, doodles: Record<string, Stroke[]>): Promise<string>;
  restore(json: string): Promise<{ data: AppData; doodles: Record<string, Stroke[]>; message?: string }>;
  /** server only: live updates (e.g. a WeChat message arrived through the webhook) */
  watch?(onData: (d: AppData, info: ServerInfo) => void): () => void;
  server?: {
    addSubscription(name: string, kind: Subscription['kind'], url: string): Promise<{ data: AppData; error?: string; message?: string }>;
    syncAll(): Promise<{ data: AppData; message?: string; error?: string }>;
    saveSettings(p: ServerPatch): Promise<ServerInfo>;
    testWebhook(sender: string, secret: string, text: string): Promise<{ status: number; body: unknown }>;
    parseTimetable(input: { images?: string[]; text?: string; selectedCourses?: string }): Promise<{ courses: ImportedCourseItem[]; notes: string[]; model: string }>;
    parseGrades(input: { images?: string[]; text?: string; defaultSubject?: string }): Promise<{ grades: ImportedGradeItem[]; notes: string[]; model: string }>;
    parseManageBacBundle(input: { images?: string[]; text?: string; defaultSubject?: string }): Promise<{ grades: ImportedGradeItem[]; tasks: ImportedTaskItem[]; notes: string[]; model: string }>;
    undo(id?: string): Promise<{ data: AppData; error?: string; message?: string; server?: ServerInfo }>;
  };
}

// ---------------------------------------------------------------- artifact (all in the page)
export function artifactBackend(): Backend {
  let persist: Persist | null = null;
  const env = (): OpEnv => ({ now: new Date(), parse: (t, s, subj, f, to) => parseIcsText(t, s, subj, f, to), demo: (n) => buildDemo(n), demoText: demoProvider });
  return {
    mode: 'artifact',
    initial: () => buildDemo(new Date()),
    async load() {
      persist = await openPersist();
      const { data, doodles } = await persist.load();
      let d = data && data.version === 1 ? clone(data) : null;
      if (d) {
        const e = env();
        if (d.subscriptions.some((s) => s.url.startsWith('demo://') && (!s.lastSync || +e.now - +new Date(s.lastSync) > 12 * 3600_000))) d = resyncDemoSubs(d, e);
        d = replan(d, e.now);
      }
      return { data: d, doodles, persistMode: persist.mode };
    },
    async op(cur, op) {
      const r = applyOp(cur, op, env());
      if (!r.error) persist?.save(r.data);
      return r;
    },
    async chat(cur, text, channel, sender) {
      const avail = !!(await getSample());
      const r = await handleMessage(cur, text, { now: new Date(), channel, sender, ai: avail ? aiParse : undefined });
      persist?.save(r.data);
      return r;
    },
    saveDoodle: (k, s) => persist?.saveDoodle(k, s),
    aiAvailable: async () => !!(await getSample()),
    exportIcs: async (cur) => buildExport(cur.tasks, cur.blocks, cur.courses, cur.events.filter((e) => e.source === 'manual'), new Date()),
    backup: async (cur, doodles) => JSON.stringify({ format: 'classflow-backup', version: 1, exportedAt: new Date().toISOString(), data: cur, doodles }),
    async restore(json) {
      const b = parseBackup(json);
      const data = replan(b.data, new Date());
      persist?.save(data);
      for (const [k, v] of Object.entries(b.doodles)) persist?.saveDoodle(k, v);
      return { data, doodles: b.doodles, message: `已恢复备份：${data.tasks.length} 个任务、${data.grades.length} 条成绩` };
    },
  };
}

export function parseBackup(json: string): { data: AppData; doodles: Record<string, Stroke[]> } {
  let b: any;
  try {
    b = JSON.parse(json);
  } catch {
    throw new Error('文件不是有效的 JSON');
  }
  const d = b?.data;
  if (b?.format !== 'classflow-backup' || !d || d.version !== 1 || !Array.isArray(d.tasks) || !Array.isArray(d.events)) throw new Error('这不是 ClassFlow 备份文件');
  return { data: d as AppData, doodles: b.doodles && typeof b.doodles === 'object' ? b.doodles : {} };
}

// ---------------------------------------------------------------- local / cloud server (Express + SQLite)
export function serverBackend(opts?: { onUnauthorized?: () => void }): Backend {
  async function api<T>(path: string, init?: RequestInit): Promise<T> {
    const res = await fetch(path, { ...init, credentials: 'same-origin', headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) } });
    const body = await res.json().catch(() => ({}));
    if (res.status === 401 && opts?.onUnauthorized) opts.onUnauthorized();
    if (!res.ok) throw new Error((body as any)?.error ?? `HTTP ${res.status}`);
    return body as T;
  }
  let rev = 0;
  const track = <T extends { rev?: number }>(r: T) => {
    if (typeof r.rev === 'number') rev = r.rev;
    return r;
  };
  return {
    mode: 'server',
    initial: () => {
      // a blank page until the server answers (first paint is the masthead + an empty board)
      const d = buildDemoShell();
      return d;
    },
    async load() {
      const r = track(await api<{ data: AppData; doodles: Record<string, Stroke[]>; server: ServerInfo; rev: number }>('/api/state'));
      return { data: r.data, doodles: r.doodles, persistMode: 'server', server: r.server };
    },
    async op(_cur, op) {
      return track(await api<{ data: AppData; error?: string; message?: string; server?: ServerInfo; rev: number }>('/api/op', { method: 'POST', body: JSON.stringify(op) }));
    },
    async chat(_cur, text) {
      return track(await api<ChatReply & { rev: number }>('/api/chat', { method: 'POST', body: JSON.stringify({ text }) }));
    },
    saveDoodle(key, strokes) {
      void api('/api/doodles', { method: 'PUT', body: JSON.stringify({ key, strokes }) }).catch(() => undefined);
    },
    aiAvailable: async () => {
      const r = await api<{ server: ServerInfo }>('/api/server');
      const s = r.server;
      return s.provider !== 'none' && (s.provider === 'gemini' ? s.keySet.gemini : s.keySet.openai);
    },
    exportIcs: async () => {
      const r = await api<{ server: ServerInfo }>('/api/server');
      const res = await fetch(r.server.exportPath, { credentials: 'same-origin' });
      if (res.status === 401 && opts?.onUnauthorized) opts.onUnauthorized();
      return res.text();
    },
    backup: async () => {
      const res = await fetch('/api/backup', { credentials: 'same-origin' });
      if (res.status === 401 && opts?.onUnauthorized) opts.onUnauthorized();
      return res.text();
    },
    async restore(json) {
      parseBackup(json);
      const r = track(await api<{ data: AppData; message?: string; rev: number }>('/api/restore', { method: 'POST', body: json }));
      const st = await api<{ doodles: Record<string, Stroke[]> }>('/api/state');
      return { data: r.data, doodles: st.doodles, message: r.message };
    },
    watch(onData) {
      let alive = true;
      const tick = async () => {
        if (!alive) return;
        try {
          const r = await api<{ rev: number }>('/api/rev');
          if (r.rev !== rev) {
            const s = await api<{ data: AppData; server: ServerInfo; rev: number }>('/api/state');
            rev = s.rev;
            onData(s.data, s.server);
          }
        } catch {
          /* server restarting */
        }
        if (alive) setTimeout(tick, 4000);
      };
      setTimeout(tick, 4000);
      return () => {
        alive = false;
      };
    },
    server: {
      addSubscription: (name, kind, url) => api('/api/subscriptions', { method: 'POST', body: JSON.stringify({ name, kind, url }) }).then((r: any) => track(r)),
      syncAll: () => api('/api/sync', { method: 'POST' }).then((r: any) => track(r)),
      saveSettings: (p) => api<{ server: ServerInfo }>('/api/server', { method: 'PUT', body: JSON.stringify(p) }).then((r) => r.server),
      testWebhook: (sender, secret, text) => api('/api/wechat/test', { method: 'POST', body: JSON.stringify({ sender, secret, text }) }),
      parseTimetable: (input) => api('/api/timetable/parse', { method: 'POST', body: JSON.stringify(input) }),
      parseGrades: (input) => api('/api/grades/parse', { method: 'POST', body: JSON.stringify(input) }),
      parseManageBacBundle: (input) => api('/api/mb/parse', { method: 'POST', body: JSON.stringify(input) }),
      undo: (id) => api<{ data: AppData; error?: string; message?: string; server?: ServerInfo; rev: number }>('/api/undo', { method: 'POST', body: JSON.stringify(id ? { id } : {}) }).then((r) => track(r)),
    },
  };
}

import { emptyData } from '../../artifact/src/model.ts';
function buildDemoShell(): AppData {
  const d = emptyData();
  d.messages = [];
  return d;
}
