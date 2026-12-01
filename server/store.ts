// Single-file SQLite (node:sqlite, no native build step). The notebook is stored as a few JSON documents —
// the same split the artifact uses — plus a usage ledger for the AI dollar budget.
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { AppData, Stroke } from '../artifact/src/model.ts';

type Part = 'planner' | 'calendar' | 'records' | 'chat';
const PARTS: Record<Part, (keyof AppData)[]> = {
  planner: ['version', 'demo', 'settings', 'tasks', 'blocks', 'usage'],
  calendar: ['subscriptions', 'events', 'courses'],
  records: ['grades', 'targets', 'logs'],
  chat: ['messages'],
};

export interface ModelPrice {
  in: number;
  out: number;
}

/** Gemini thinking effort. 'auto' sends no thinkingConfig and lets the model decide. */
export type GeminiThinking = 'auto' | 'low' | 'medium' | 'high';
export const GEMINI_THINKING: GeminiThinking[] = ['auto', 'low', 'medium', 'high'];

export interface ServerConfig {
  provider: 'gemini' | 'openai' | 'none';
  geminiModel: string;
  geminiThinking: GeminiThinking;
  geminiKey: string;
  openaiBaseUrl: string;
  openaiModel: string;
  openaiKey: string;
  budgetUsd: number;
  prices: Record<string, ModelPrice>; // USD per 1M tokens — estimates, edit to match your bill
  exportToken: string;
  syncIntervalMin: number;
  wechat: { secret: string; whitelist: string[] };
}

export function defaultConfig(): ServerConfig {
  return {
    provider: 'gemini',
    geminiModel: 'gemini-4-hydrogen',
    geminiThinking: 'low',
    geminiKey: '',
    openaiBaseUrl: 'https://api.openai.com/v1',
    openaiModel: 'gpt-4.1-mini',
    openaiKey: '',
    budgetUsd: 10,
    prices: {
      'gemini-4-hydrogen': { in: 0.5, out: 3.0 },
      'gemini-3.5-flash-lite': { in: 0.1, out: 0.4 },
      'gpt-4.1-mini': { in: 0.4, out: 1.6 },
      'deepseek-chat': { in: 0.28, out: 0.42 },
      'deepseek-flash': { in: 0.3, out: 1.2 },
      'deepseek-v4-flash': { in: 0.3, out: 1.2 },
      'deepseek-reasoner': { in: 0.55, out: 2.19 },
    },
    exportToken: crypto.randomBytes(18).toString('base64url'),
    syncIntervalMin: 60,
    wechat: { secret: crypto.randomBytes(12).toString('hex'), whitelist: ['我的大号'] },
  };
}

export function cloudDefaultConfig(): ServerConfig {
  const d = defaultConfig();
  const providerEnv = process.env.CLASSFLOW_DEFAULT_PROVIDER;
  const provider = providerEnv === 'gemini' || providerEnv === 'openai' || providerEnv === 'none' ? providerEnv : 'openai';
  const baseUrl = (process.env.OPENAI_BASE_URL || 'https://api.deepseek.com/v1').trim();
  const model = (process.env.OPENAI_MODEL || 'deepseek-flash').trim();
  const budgetCap = Number(process.env.CLASSFLOW_SHARED_BUDGET_USD);
  return {
    ...d,
    provider,
    openaiBaseUrl: baseUrl,
    openaiModel: model,
    budgetUsd: Number.isFinite(budgetCap) && budgetCap >= 0 ? budgetCap : 2,
  };
}

export interface HistoryMeta {
  id: string;
  ts: string;
  label: string;
}

export interface HistoryEntry extends HistoryMeta {
  data: Omit<AppData, 'messages'>;
}

const MAX_HISTORY = 15;

export class Store {
  db: DatabaseSync;
  rev = 0;
  private makeDefaultConfig: () => ServerConfig;

  constructor(file: string, makeDefaultConfig: () => ServerConfig = defaultConfig) {
    this.makeDefaultConfig = makeDefaultConfig;
    if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    if (file !== ':memory:') this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS docs (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS usage (id INTEGER PRIMARY KEY AUTOINCREMENT, month TEXT, provider TEXT, model TEXT, tokens_in INTEGER, tokens_out INTEGER, cost REAL, ts TEXT);
    `);
    this.rev = Number(this.get<number>('rev') ?? 0);
  }

  private get<T>(key: string): T | null {
    const r = this.db.prepare('SELECT value FROM docs WHERE key = ?').get(key) as { value: string } | undefined;
    return r ? (JSON.parse(r.value) as T) : null;
  }
  private put(key: string, value: unknown) {
    this.db.prepare('INSERT INTO docs(key, value, updated) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated = excluded.updated').run(key, JSON.stringify(value), new Date().toISOString());
  }

  loadData(): AppData | null {
    const parts = (Object.keys(PARTS) as Part[]).map((p) => this.get<Record<string, unknown>>(`data.${p}`));
    if (parts.some((p) => !p)) return null;
    return Object.assign({}, ...parts) as AppData;
  }

  saveData(d: AppData) {
    this.db.exec('BEGIN');
    try {
      for (const p of Object.keys(PARTS) as Part[]) {
        const o: Record<string, unknown> = {};
        for (const k of PARTS[p]) o[k] = d[k];
        this.put(`data.${p}`, o);
      }
      this.rev += 1;
      this.put('rev', this.rev);
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  doodles(): Record<string, Stroke[]> {
    return this.get<Record<string, Stroke[]>>('doodles') ?? {};
  }
  saveDoodle(key: string, strokes: Stroke[]) {
    const all = this.doodles();
    if (strokes.length) all[key] = strokes;
    else delete all[key];
    this.put('doodles', all);
  }

  config(): ServerConfig {
    const d = this.makeDefaultConfig();
    const c = this.get<Partial<ServerConfig>>('config');
    if (!c) {
      this.put('config', d);
      return d;
    }
    return { ...d, ...c, prices: { ...d.prices, ...c.prices }, wechat: { ...d.wechat, ...c.wechat } };
  }
  saveConfig(c: ServerConfig) {
    this.put('config', c);
  }

  private loadHistory(): HistoryEntry[] {
    const h = this.get<HistoryEntry[]>('history');
    return Array.isArray(h) ? h : [];
  }

  historyList(): HistoryMeta[] {
    return this.loadHistory().map(({ id, ts, label }) => ({ id, ts, label }));
  }

  pushHistory(label: string, before: AppData, now = new Date()): void {
    const { messages: _ignored, ...rest } = before;
    const entry: HistoryEntry = {
      id: `h_${crypto.randomBytes(5).toString('hex')}`,
      ts: now.toISOString(),
      label: label.slice(0, 60),
      data: JSON.parse(JSON.stringify(rest)),
    };
    const next = [entry, ...this.loadHistory()].slice(0, MAX_HISTORY);
    this.put('history', next);
  }

  popHistory(targetId?: string): HistoryEntry | null {
    const list = this.loadHistory();
    if (!list.length) return null;
    const idx = targetId ? list.findIndex((x) => x.id === targetId) : 0;
    if (idx < 0) return null;
    const target = list[idx];
    this.put('history', list.slice(idx + 1));
    return target;
  }

  addUsage(provider: string, model: string, tin: number, tout: number, cost: number, now = new Date()) {
    this.db.prepare('INSERT INTO usage(month, provider, model, tokens_in, tokens_out, cost, ts) VALUES (?,?,?,?,?,?,?)').run(monthOf(now), provider, model, tin, tout, cost, now.toISOString());
  }
  monthUsage(now = new Date()) {
    const r = this.db.prepare('SELECT COUNT(*) AS calls, COALESCE(SUM(tokens_in),0) AS tin, COALESCE(SUM(tokens_out),0) AS tout, COALESCE(SUM(cost),0) AS cost FROM usage WHERE month = ?').get(monthOf(now)) as any;
    return { calls: Number(r.calls), tokensIn: Number(r.tin), tokensOut: Number(r.tout), costUsd: Number(r.cost) };
  }
}

export const monthOf = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
