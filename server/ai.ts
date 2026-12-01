// One compact structured-JSON call per chat message (Gemini by default, or any OpenAI-compatible API),
// with a per-month dollar budget. The model only returns intents; block times come from the scheduler.
import { GoogleGenAI } from '@google/genai';
import type { Intent } from '../shared/types.ts';
import { AI_INSTRUCTIONS } from '../artifact/src/engine.ts';
import type { GeminiThinking, ServerConfig, Store } from './store.ts';

export interface AiCall {
  intents: Intent[];
  tokensIn: number;
  tokensOut: number;
  provider: 'gemini' | 'openai';
}

export interface ResolvedAi {
  provider: 'gemini' | 'openai' | 'none';
  key: string;
  usingSharedKey: boolean;
  baseUrl: string;
  model: string;
  effectiveBudgetUsd: number;
  sharedBudgetCapUsd: number | null;
}

export function sharedOpenAiBase(): string {
  return (process.env.OPENAI_BASE_URL || 'https://api.deepseek.com/v1').trim().replace(/\/$/, '');
}

export function sharedOpenAiModel(): string {
  return (process.env.OPENAI_MODEL || 'deepseek-flash').trim();
}

export function sharedBudgetCap(): number | null {
  const raw = process.env.CLASSFLOW_SHARED_BUDGET_USD;
  if (raw == null || raw.trim() === '') return null;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

export function resolveAiTarget(cfg: ServerConfig): ResolvedAi {
  const cap = sharedBudgetCap();
  if (cfg.provider === 'none') {
    return { provider: 'none', key: '', usingSharedKey: false, baseUrl: '', model: '', effectiveBudgetUsd: cfg.budgetUsd, sharedBudgetCapUsd: cap };
  }
  if (cfg.provider === 'gemini') {
    if (cfg.geminiKey) {
      return { provider: 'gemini', key: cfg.geminiKey, usingSharedKey: false, baseUrl: '', model: cfg.geminiModel, effectiveBudgetUsd: cfg.budgetUsd, sharedBudgetCapUsd: cap };
    }
    const shared = (process.env.GEMINI_API_KEY || '').trim();
    if (shared) {
      const effectiveBudgetUsd = cap != null ? Math.min(cfg.budgetUsd, cap) : cfg.budgetUsd;
      return { provider: 'gemini', key: shared, usingSharedKey: true, baseUrl: '', model: cfg.geminiModel, effectiveBudgetUsd, sharedBudgetCapUsd: cap };
    }
    return { provider: 'gemini', key: '', usingSharedKey: false, baseUrl: '', model: cfg.geminiModel, effectiveBudgetUsd: cfg.budgetUsd, sharedBudgetCapUsd: cap };
  }
  // OpenAI-compatible provider
  if (cfg.openaiKey) {
    return { provider: 'openai', key: cfg.openaiKey, usingSharedKey: false, baseUrl: cfg.openaiBaseUrl, model: cfg.openaiModel, effectiveBudgetUsd: cfg.budgetUsd, sharedBudgetCapUsd: cap };
  }
  const shared = (process.env.OPENAI_API_KEY || '').trim();
  const allowedBase = sharedOpenAiBase();
  const userBase = cfg.openaiBaseUrl.trim().replace(/\/$/, '');
  // Security: never send the server's shared API key to an arbitrary user-supplied base URL.
  if (shared && userBase === allowedBase) {
    const effectiveBudgetUsd = cap != null ? Math.min(cfg.budgetUsd, cap) : cfg.budgetUsd;
    const lockModel = process.env.CLASSFLOW_MULTIUSER === '1' || process.env.CLASSFLOW_MULTIUSER === 'true';
    const model = lockModel ? sharedOpenAiModel() : cfg.openaiModel;
    return { provider: 'openai', key: shared, usingSharedKey: true, baseUrl: allowedBase, model, effectiveBudgetUsd, sharedBudgetCapUsd: cap };
  }
  return { provider: 'openai', key: '', usingSharedKey: false, baseUrl: cfg.openaiBaseUrl, model: cfg.openaiModel, effectiveBudgetUsd: cfg.budgetUsd, sharedBudgetCapUsd: cap };
}

export function apiKeyFor(cfg: ServerConfig): string {
  return resolveAiTarget(cfg).key;
}

export function modelFor(cfg: ServerConfig): string {
  const r = resolveAiTarget(cfg);
  return r.model || (cfg.provider === 'openai' ? cfg.openaiModel : cfg.geminiModel);
}

export function costOf(cfg: ServerConfig, model: string, tin: number, tout: number): number {
  const p = cfg.prices[model] ?? { in: 0.5, out: 3 };
  return (tin * p.in + tout * p.out) / 1_000_000;
}

/** Returns an `ai` function for the chat engine, or a reason why AI is off for this message. */
export function makeAi(store: Store): { ai?: (text: string, ctx: string) => Promise<AiCall>; off?: string } {
  const cfg = store.config();
  if (cfg.provider === 'none') return { off: 'AI 已关闭，使用本地规则' };
  const target = resolveAiTarget(cfg);
  if (!target.key) return { off: undefined }; // silently use rules until a key is configured
  const spent = store.monthUsage().costUsd;
  if (spent >= target.effectiveBudgetUsd) {
    return { off: `本月 AI 预算 $${target.effectiveBudgetUsd.toFixed(2)} 已用完（$${spent.toFixed(2)}），本条使用本地规则` };
  }
  const model = target.model;
  return {
    ai: async (text, ctx) => {
      const prompt = `${AI_INSTRUCTIONS}\n\nContext (deduplicated, next 7 days):\n${ctx}\n\nMessage: ${JSON.stringify(text)}\nJSON:`;
      const r = target.provider === 'gemini' ? await callGemini(target.key, model, prompt, cfg.geminiThinking) : await callOpenAI(target.baseUrl, target.key, model, prompt);
      store.addUsage(target.provider, model, r.tokensIn, r.tokensOut, costOf(cfg, model, r.tokensIn, r.tokensOut));
      return { ...r, provider: target.provider as 'gemini' | 'openai' };
    },
  };
}

function parseJson(text: string): Intent[] {
  const t = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  const s = t.indexOf('{') >= 0 && (t.indexOf('[') < 0 || t.indexOf('{') < t.indexOf('[')) ? t.slice(t.indexOf('{'), t.lastIndexOf('}') + 1) : t.slice(t.indexOf('['), t.lastIndexOf(']') + 1);
  const v = JSON.parse(s);
  return Array.isArray(v) ? v : (v?.intents ?? []);
}

/**
 * Thinking models count their thoughts against maxOutputTokens, so a fixed 900-token cap let
 * gemini-4-hydrogen think until it was cut off with no answer. The cap now scales with the effort;
 * only tokens actually used are billed, and the monthly budget still applies.
 */
const OUTPUT_CAP: Record<GeminiThinking, number> = { low: 2048, medium: 8192, high: 16384, auto: 16384 };

export function geminiGenConfig(thinking: GeminiThinking, withThinking = true) {
  return {
    responseMimeType: 'application/json',
    temperature: 0.1,
    maxOutputTokens: OUTPUT_CAP[thinking] ?? OUTPUT_CAP.low,
    ...(withThinking && thinking !== 'auto' ? { thinkingConfig: { thinkingLevel: thinking.toUpperCase() as any } } : {}),
  };
}

const aiError = (code: string, message: string) => Object.assign(new Error(message), { code });

async function callGemini(apiKey: string, model: string, prompt: string, thinking: GeminiThinking = 'low') {
  const client = new GoogleGenAI({ apiKey });
  const run = (withThinking: boolean) => client.models.generateContent({ model, contents: prompt, config: geminiGenConfig(thinking, withThinking) });
  let res;
  try {
    res = await run(true);
  } catch (e: any) {
    // Models without thinking levels (or without this level) reject the request: retry once letting the model decide.
    if (thinking !== 'auto' && /thinking/i.test(String(e?.message ?? ''))) res = await run(false).catch((e2: any) => Promise.reject(sdkError(e2)));
    else throw sdkError(e);
  }
  const u = res.usageMetadata ?? {};
  const text = res.text ?? '';
  const finish = String(res.candidates?.[0]?.finishReason ?? '');
  if (!text.trim()) {
    if (finish === 'MAX_TOKENS') throw aiError('思考用完了输出上限，可在设置里调低思考强度', 'Gemini hit MAX_TOKENS before answering');
    throw aiError(finish ? `模型没有返回内容：${finish}` : '模型没有返回内容', 'empty Gemini response');
  }
  let intents: Intent[];
  try {
    intents = parseJson(text);
  } catch {
    throw aiError(finish === 'MAX_TOKENS' ? '回答被截断，可在设置里调低思考强度' : '模型返回的不是 JSON', 'unparseable Gemini response');
  }
  return {
    intents,
    tokensIn: u.promptTokenCount ?? 0,
    tokensOut: (u.candidatesTokenCount ?? 0) + ((u as any).thoughtsTokenCount ?? 0),
  };
}

function sdkError(e: any) {
  const status = e?.status ?? e?.code;
  if (typeof status === 'number') return aiError(status === 429 ? '请求太频繁或额度用完（429）' : status === 400 && /api key/i.test(String(e?.message)) ? 'API Key 无效' : `Gemini HTTP ${status}`, String(e?.message ?? e));
  if (e?.name === 'TimeoutError' || e?.name === 'AbortError') return aiError('连接 Gemini 超时', String(e?.message ?? e));
  if (/fetch failed|ENOTFOUND|ECONNRE|ETIMEDOUT/i.test(String(e?.message ?? '') + String(e?.cause?.code ?? ''))) return aiError('连不上 Gemini，检查网络或代理', String(e?.message ?? e));
  return e;
}

async function callOpenAI(base: string, apiKey: string, model: string, prompt: string) {
  const send = (withJsonFormat: boolean) => {
    const body: Record<string, unknown> = {
      model,
      temperature: 0.1,
      max_tokens: 4096,
      messages: [{ role: 'user', content: prompt }],
    };
    if (withJsonFormat) body.response_format = { type: 'json_object' };
    return fetch(`${base.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(45_000),
    });
  };
  let res = await send(true);
  if (res.status === 400) {
    const txt = await res.text().catch(() => '');
    if (/response_format|json_object/i.test(txt)) res = await send(false);
    else throw Object.assign(new Error(`OpenAI 兼容接口 HTTP 400`), { code: 'http_400' });
  }
  if (!res.ok) throw Object.assign(new Error(`OpenAI 兼容接口 HTTP ${res.status}`), { code: `http_${res.status}` });
  const j: any = await res.json();
  return { intents: parseJson(j.choices?.[0]?.message?.content ?? ''), tokensIn: j.usage?.prompt_tokens ?? 0, tokensOut: j.usage?.completion_tokens ?? 0 };
}

// ---------------------------------------------------------------- Vision / PDF / Text Timetable Import
export interface ParsedTimetableItem {
  title: string;
  subject: string;
  weekday: number; // 0=Sun .. 6=Sat
  start: string; // HH:MM
  end: string; // HH:MM
  location: string;
  kind: 'school' | 'external';
}

function normHM(v: unknown): string | null {
  const s = String(v ?? '').trim();
  const m = /^(\d{1,2})[:：.](\d{2})(?:\s*(am|pm))?$/i.exec(s);
  if (!m) return null;
  let hh = parseInt(m[1], 10);
  const mm = parseInt(m[2], 10);
  const ap = m[3]?.toLowerCase();
  if (ap === 'pm' && hh < 12) hh += 12;
  if (ap === 'am' && hh === 12) hh = 0;
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return null;
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

function parseWeekdayKey(v: unknown): number | null {
  if (typeof v === 'number' && Number.isInteger(v)) return v === 7 ? 0 : v >= 0 && v <= 6 ? v : null;
  const s = String(v ?? '').trim().toLowerCase();
  if (/^[0-7]$/.test(s)) return s === '7' ? 0 : Number(s);
  if (/^(?:星期|周)?一$|^mon(?:day)?$/i.test(s)) return 1;
  if (/^(?:星期|周)?二$|^tue(?:s|sday)?$/i.test(s)) return 2;
  if (/^(?:星期|周)?三$|^wed(?:nesday)?$/i.test(s)) return 3;
  if (/^(?:星期|周)?四$|^thu(?:r|rs|rsday)?$/i.test(s)) return 4;
  if (/^(?:星期|周)?五$|^fri(?:day)?$/i.test(s)) return 5;
  if (/^(?:星期|周)?六$|^sat(?:urday)?$/i.test(s)) return 6;
  if (/^(?:星期|周)?[日天]$|^sun(?:day)?$/i.test(s)) return 0;
  return null;
}

export function normalizeParsedTimetable(raw: unknown): ParsedTimetableItem[] {
  const periods = new Map<string, { start: string; end: string }>();
  const rawPeriods = Array.isArray((raw as any)?.periods) ? (raw as any).periods : [];
  for (let idx = 0; idx < rawPeriods.length; idx++) {
    const p = rawPeriods[idx];
    if (!p || typeof p !== 'object') continue;
    const s = normHM(p.s ?? p.start ?? p.startTime);
    const e = normHM(p.e ?? p.end ?? p.endTime);
    if (!s || !e || e <= s) continue;
    const id = String(p.p ?? p.id ?? p.label ?? idx + 1).trim();
    const keys = [id, id.toLowerCase(), id.replace(/^p/i, ''), `p${id.replace(/^p/i, '')}`, String(idx + 1)];
    for (const k of keys) if (k) periods.set(k, { start: s, end: e });
  }

  const resolvePeriodRange = (pVal: unknown): { start: string; end: string } | null => {
    if (pVal == null) return null;
    if (Array.isArray(pVal) && pVal.length >= 1) {
      const first = periods.get(String(pVal[0]).trim().toLowerCase());
      const last = periods.get(String(pVal[pVal.length - 1]).trim().toLowerCase());
      if (first && last && last.end > first.start) return { start: first.start, end: last.end };
      return first ?? null;
    }
    const rawKey = String(pVal).trim();
    const direct = periods.get(rawKey) ?? periods.get(rawKey.toLowerCase());
    if (direct) return direct;
    const range = /^p?(\d+)\s*[-–~]\s*p?(\d+)$/i.exec(rawKey);
    if (range) {
      const a = periods.get(range[1]);
      const b = periods.get(range[2]);
      if (a && b && b.end > a.start) return { start: a.start, end: b.end };
    }
    return null;
  };

  const expanded: any[] = [];
  if (Array.isArray(raw)) expanded.push(...raw);
  if (Array.isArray((raw as any)?.courses)) expanded.push(...(raw as any).courses);

  const grid = (raw as any)?.grid ?? (raw as any)?.days;
  if (grid && typeof grid === 'object' && !Array.isArray(grid)) {
    for (const [dayKey, cells] of Object.entries(grid)) {
      const weekday = parseWeekdayKey(dayKey);
      if (weekday == null || !Array.isArray(cells)) continue;
      for (const cell of cells) {
        if (!cell || typeof cell !== 'object') continue;
        const pr = resolvePeriodRange((cell as any).p ?? (cell as any).period);
        expanded.push({
          weekday,
          title: (cell as any).t ?? (cell as any).title ?? (cell as any).name ?? (cell as any).course,
          subject: (cell as any).subj ?? (cell as any).subject,
          start: (cell as any).s ?? (cell as any).start ?? (cell as any).startTime ?? pr?.start,
          end: (cell as any).e ?? (cell as any).end ?? (cell as any).endTime ?? pr?.end,
          location: (cell as any).r ?? (cell as any).room ?? (cell as any).location ?? '',
          kind: (cell as any).k ?? (cell as any).kind,
        });
      }
    }
  }

  const seen = new Set<string>();
  const out: ParsedTimetableItem[] = [];
  for (const item of expanded) {
    if (!item || typeof item !== 'object') continue;
    const title = String((item as any).title ?? (item as any).name ?? (item as any).course ?? '').trim();
    const subject = String((item as any).subject ?? title).trim() || title;
    const weekday = parseWeekdayKey((item as any).weekday);
    const pr = resolvePeriodRange((item as any).p ?? (item as any).period);
    const start = normHM((item as any).start ?? (item as any).startTime ?? (item as any).s) ?? pr?.start ?? null;
    const end = normHM((item as any).end ?? (item as any).endTime ?? (item as any).e) ?? pr?.end ?? null;
    const location = String((item as any).location ?? (item as any).room ?? (item as any).r ?? '').trim();
    const kind: 'school' | 'external' = (item as any).kind === 'external' || (item as any).k === 'external' ? 'external' : 'school';
    if (!title || weekday == null || !start || !end || end <= start) continue;
    const key = `${weekday}|${start}|${end}|${title.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ title, subject, weekday, start, end, location, kind });
  }
  const order = (w: number) => (w === 0 ? 7 : w);
  out.sort((a, b) => order(a.weekday) - order(b.weekday) || a.start.localeCompare(b.start));
  return out;
}

/** Deterministic fallback parser for plain pipe-separated lines: `周一 | 08:00-09:15 | AP Calculus BC | Room 204` */
export function parsePipeTimetable(text: string): ParsedTimetableItem[] {
  const rows: any[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim().replace(/^[-*•\d.)\s]+/, '');
    if (!line || !line.includes('|')) continue;
    const parts = line.split('|').map((x) => x.trim());
    if (parts.length < 3) continue;
    const weekday = parseWeekdayKey(parts[0]);
    if (weekday == null) continue;
    const tm = /(\d{1,2}[:：.]\d{2}(?:\s*(?:am|pm))?)\s*[-–~至到]+\s*(\d{1,2}[:：.]\d{2}(?:\s*(?:am|pm))?)/i.exec(parts[1]);
    if (!tm) continue;
    const title = parts[2];
    if (!title) continue;
    const location = parts[3] && !/^(school|external|校内|校外)$/i.test(parts[3]) ? parts[3] : '';
    const kindHint = parts[4] || parts[3] || '';
    const kind = /^(external|校外)$/i.test(kindHint) ? 'external' : 'school';
    rows.push({ weekday, start: tm[1], end: tm[2], title, subject: title, location, kind });
  }
  return normalizeParsedTimetable(rows);
}

function repairJsonText(s: string): string {
  // Replace raw newlines/tabs inside quoted strings, fix missing commas between objects, drop trailing commas.
  let out = '';
  let inStr = false;
  let esc = false;
  for (let idx = 0; idx < s.length; idx++) {
    const ch = s[idx];
    if (inStr) {
      if (esc) {
        out += ch;
        esc = false;
      } else if (ch === '\\') {
        out += ch;
        esc = true;
      } else if (ch === '"') {
        out += ch;
        inStr = false;
      } else if (ch === '\n' || ch === '\r' || ch === '\t') {
        out += ' ';
      } else {
        out += ch;
      }
    } else {
      if (ch === '"') inStr = true;
      out += ch;
    }
  }
  return out.replace(/\}\s*\{/g, '},{').replace(/,(\s*[}\]])/g, '$1');
}

function salvageCourseObjects(text: string): any[] {
  const items: any[] = [];
  let depth = 0;
  let start = -1;
  let inStr = false;
  let esc = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') {
      inStr = true;
      continue;
    }
    if (ch === '{') {
      if (depth === 0) start = i;
      depth++;
    } else if (ch === '}') {
      if (depth > 0) depth--;
      if (depth === 0 && start >= 0) {
        const slice = text.slice(start, i + 1);
        start = -1;
        // Skip the outer wrapper object if it contains "courses":[
        if (/"courses"\s*:\s*\[/.test(slice)) continue;
        try {
          const obj = JSON.parse(repairJsonText(slice));
          if (obj && typeof obj === 'object' && ('weekday' in obj || 'start' in obj || 'startTime' in obj)) {
            items.push(obj);
          }
        } catch {
          /* skip individual malformed item */
        }
      }
    }
  }
  // If outer wrapper swallowed depth=0, scan strictly inside the courses array
  if (!items.length) {
    const m = /"courses"\s*:\s*\[/.exec(text);
    if (m) return salvageCourseObjects(text.slice(m.index + m[0].length));
  }
  return items;
}

export function parseTimetableJson(text: string): { data: any; recovered: boolean } {
  const t = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  const i = t.indexOf('{');
  const j = t.lastIndexOf('}');
  const a = t.indexOf('[');
  const b = t.lastIndexOf(']');
  const slice = i >= 0 && (a < 0 || i < a) && j > i ? t.slice(i, j + 1) : a >= 0 && b > a ? t.slice(a, b + 1) : t;

  // 1. Strict parse
  try {
    return { data: JSON.parse(slice), recovered: false };
  } catch {
    /* fall through to repair */
  }

  // 2. Repaired parse (missing commas between objects, trailing commas, raw newlines inside strings)
  const repaired = repairJsonText(slice);
  try {
    return { data: JSON.parse(repaired), recovered: true };
  } catch {
    /* fall through to truncation/object salvage */
  }

  // 3. Salvage every valid course object individually (handles truncation or 1 broken line out of 35)
  const salvaged = salvageCourseObjects(repaired);
  if (salvaged.length) {
    return { data: { courses: salvaged, notes: [] }, recovered: true };
  }
  throw new Error('模型返回的课表 JSON 格式异常，请重试一次或换一张更清晰的截图');
}

export function visionModelFor(target: ResolvedAi): string {
  const envVision = (process.env.OPENAI_VISION_MODEL || '').trim();
  if (target.provider !== 'openai') return target.model;
  const isDeepSeek = /deepseek\.com/i.test(target.baseUrl);
  if (isDeepSeek && (target.usingSharedKey || target.model === 'deepseek-chat' || target.model === 'deepseek-reasoner')) {
    return envVision || 'deepseek-flash';
  }
  if (target.usingSharedKey && envVision) return envVision;
  return target.model;
}

const DATA_URL_RE = /^data:(image\/(?:png|jpeg|jpg|webp|gif));base64,([A-Za-z0-9+/=\s]+)$/i;

function validateMediaAndBudget(store: Store, images: string[], rawText: string, maxImages: number, emptyMsg: string) {
  if (!images.length && !rawText) throw new Error(emptyMsg);
  if (images.length > maxImages) throw new Error(`一次最多上传 ${maxImages} 张图片/页面`);
  for (const img of images) {
    if (!DATA_URL_RE.test(img)) throw new Error('图片格式不支持，请使用 PNG / JPG / WebP');
    if (img.length > 12_000_000) throw new Error('单张图片过大，请压缩后再试');
  }
  const cfg = store.config();
  if (cfg.provider === 'none') throw new Error('AI 解析已关闭，请先在「设置 → AI 解析与额度」开启');
  const target = resolveAiTarget(cfg);
  if (!target.key) throw new Error('尚未配置 AI API Key，请先在服务器 .env 或「设置 → AI 解析与额度」中填入 Key');
  const spent = store.monthUsage().costUsd;
  if (spent >= target.effectiveBudgetUsd) {
    throw new Error(`本月 AI 预算 $${target.effectiveBudgetUsd.toFixed(2)} 已用完（已用 $${spent.toFixed(2)}）`);
  }
  const model = images.length ? visionModelFor(target) : target.model;
  return { cfg, target, model };
}

/** Split arbitrarily long pasted ManageBac text into clean newline-aligned chunks (carrying page header context). */
export function splitTextIntoChunks(text: string, maxChunkChars = 65_000): string[] {
  if (text.length <= maxChunkChars) return [text];
  const header = text.slice(0, 1200).trim();
  const lines = text.split('\n');
  const chunks: string[] = [];
  let cur = '';
  for (const line of lines) {
    const piece = line.length > maxChunkChars ? line.slice(0, maxChunkChars) : line;
    const prefix = chunks.length > 0 && !cur ? `[Page Header Context]\n${header}\n---\n` : '';
    if (cur && cur.length + piece.length + 1 > maxChunkChars) {
      chunks.push(cur);
      cur = `[Page Header Context]\n${header}\n---\n${piece}`;
    } else {
      cur = cur ? `${cur}\n${piece}` : `${prefix}${piece}`;
    }
  }
  if (cur.trim()) chunks.push(cur);
  return chunks.length ? chunks : [text];
}

function inferDefaultSubjectFromText(text: string, knownSubjects: string[]): string {
  const head = text.slice(0, 3000);
  const headLow = head.toLowerCase();
  for (const s of knownSubjects) {
    if (s.length >= 3 && headLow.includes(s.toLowerCase())) return s;
  }
  const m = /\b((?:Pre-)?AP\s+[A-Za-z0-9 &/-]{2,32}|IB\s+[A-Za-z0-9 &/-]{2,32})\b/.exec(head);
  return m ? m[1].trim() : '';
}

async function callMultimodalAi(
  store: Store,
  cfg: ServerConfig,
  target: ResolvedAi,
  model: string,
  images: string[],
  prompt: string,
  jsonMode: boolean,
): Promise<{ contentText: string; finishReason: string }> {
  let contentText = '';
  let finishReason = '';
  let tokensIn = 0;
  let tokensOut = 0;

  if (target.provider === 'gemini') {
    const client = new GoogleGenAI({ apiKey: target.key });
    const parts: any[] = [{ text: prompt }];
    for (const img of images) {
      const m = DATA_URL_RE.exec(img)!;
      parts.push({ inlineData: { mimeType: m[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : m[1].toLowerCase(), data: m[2].replace(/\s+/g, '') } });
    }
    const res = await client.models.generateContent({
      model,
      contents: [{ role: 'user', parts }],
      config: { ...(jsonMode ? { responseMimeType: 'application/json' } : {}), temperature: 0.05, maxOutputTokens: 16384 },
    });
    const u = res.usageMetadata ?? {};
    contentText = res.text ?? '';
    finishReason = String(res.candidates?.[0]?.finishReason ?? '');
    tokensIn = u.promptTokenCount ?? 0;
    tokensOut = (u.candidatesTokenCount ?? 0) + ((u as any).thoughtsTokenCount ?? 0);
  } else {
    const msgContent: any = images.length
      ? [{ type: 'text', text: prompt }, ...images.map((url) => ({ type: 'image_url', image_url: { url } }))]
      : prompt;
    const call = async (withJsonFormat: boolean, maxTokens: number) => {
      const body: Record<string, unknown> = {
        model,
        temperature: 0.05,
        max_tokens: maxTokens,
        messages: [{ role: 'user', content: msgContent }],
      };
      if (withJsonFormat) body.response_format = { type: 'json_object' };
      return fetch(`${target.baseUrl.replace(/\/$/, '')}/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${target.key}` },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(120_000),
      });
    };
    let useJson = jsonMode;
    let maxTok = 16384;
    let res = await call(useJson, maxTok);
    if (res.status === 400) {
      const errText = await res.text().catch(() => '');
      if (/max_tokens/i.test(errText)) {
        maxTok = 8192;
        res = await call(useJson, maxTok);
      } else if (useJson && /response_format|json_object/i.test(errText)) {
        useJson = false;
        res = await call(false, maxTok);
      } else {
        throw new Error(`AI 解析接口返回 HTTP 400：${errText.slice(0, 200) || '请检查输入或模型配置'}`);
      }
    }
    if (res.status === 400 && useJson) {
      const errText = await res.text().catch(() => '');
      if (/response_format|json_object/i.test(errText)) {
        res = await call(false, maxTok);
      } else {
        throw new Error(`AI 解析接口返回 HTTP 400：${errText.slice(0, 200) || '请检查输入或模型配置'}`);
      }
    }
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`AI 解析接口返回 HTTP ${res.status}${errText ? `：${errText.slice(0, 180)}` : ''}`);
    }
    const j: any = await res.json();
    contentText = String(j.choices?.[0]?.message?.content ?? '');
    finishReason = String(j.choices?.[0]?.finish_reason ?? '');
    tokensIn = j.usage?.prompt_tokens ?? 0;
    tokensOut = j.usage?.completion_tokens ?? 0;
  }

  store.addUsage(target.provider, model, tokensIn, tokensOut, costOf(cfg, model, tokensIn, tokensOut));
  return { contentText, finishReason };
}

export async function parseTimetableWithAi(
  store: Store,
  input: { images?: string[]; text?: string; subjects?: string[]; curriculum?: string; selectedCourses?: string },
): Promise<{ courses: ParsedTimetableItem[]; notes: string[]; model: string }> {
  const images = (input.images ?? []).map((x) => String(x).trim()).filter(Boolean);
  const rawText = String(input.text ?? '').trim();
  const selectedCourses = String(input.selectedCourses ?? '').trim();
  const { cfg, target, model } = validateMediaAndBudget(store, images, rawText, 12, '请上传课表截图/PDF 或粘贴课表文本');

  const curriculumLabel = (input.curriculum || 'ap').toUpperCase();
  const knownSubjects = (input.subjects ?? []).slice(0, 30).join(', ');
  const invokeModel = (prompt: string, jsonMode: boolean) => callMultimodalAi(store, cfg, target, model, images, prompt, jsonMode);

  const selectionRules = selectedCourses
    ? [
        `- IMPORTANT (MASTER GRADE / ELECTIVE TIMETABLE): This timetable may contain multiple parallel tracks/electives stacked inside one cell (e.g. AP Phy1 / AP PhyC-M / Phy C3 / Phy C4, or Boys PE / Girls PE, or 8+ electives in one slot).`,
        `- The student ONLY takes these selected courses/tracks: [${selectedCourses}].`,
        `- For ANY cell with multiple parallel options/tracks: ONLY output the option(s) matching the student's selected courses above, and OMIT all other parallel tracks!`,
        `- For cells with only ONE shared/mandatory class (e.g. Class Meeting, Chinese, Assembly, Homeroom, Activities, House Time, Sports, PD, PH, Native History), KEEP it unless it conflicts with one of the student's selected courses.`,
      ]
    : [
        `- If a single time cell contains multiple parallel elective/track options stacked together (e.g. AP Phy1 / AP PhyC-M / Phy C3 / Phy C4, or Girls PE / Boys PE), list each clearly readable option with the same period/time so the student can pick theirs in the UI.`,
      ];

  // Attempt 1: Compact 2D grid schema (periods + day columns) — handles BOTH orientations (weekdays as columns OR weekdays as rows like aSc Timetables)
  const gridPrompt = [
    `You extract a student's weekly school timetable (${curriculumLabel} curriculum) from the provided timetable image(s) and/or text.`,
    `First check the grid orientation: weekdays (Mon/Mo/周一 .. Fri/Fr/周五) can be EITHER columns across the top OR rows down the left side (like aSc Timetables where Mo/Tu/We/Th/Fr are rows and Period 1..10 are columns!). Read the axis headers carefully before mapping!`,
    `Step 1: Read ALL period bell times into "periods": [{"p":"1","s":"08:00","e":"08:40"}, ...].`,
    `Step 2: For each weekday ("1"=Mon/Mo, "2"=Tue/Tu, "3"=Wed/We, "4"=Thu/Th, "5"=Fri/Fr, "6"=Sat/Sa, "0"=Sun/Su), output that day's classes in "grid".`,
    `Return ONLY compact valid JSON (no markdown fences, no commentary):`,
    `{"periods":[{"p":"1","s":"08:00","e":"08:40"}],"grid":{"1":[{"p":"1-2","t":"AP PhyC-M C2","subj":"AP Physics C","r":"413"}]},"courses":[],"notes":[]}`,
    `Rules:`,
    `- When a class spans two adjacent periods (e.g. Period 1 and Period 2 merged into one wide cell), use "p":"1-2" so its time runs from P1 start to P2 end. If a class has custom times not in "periods", put "s":"HH:MM","e":"HH:MM" directly.`,
    `- Use 24-hour "HH:MM" times (e.g. 1:25 -> 13:25, 2:20 -> 14:20).`,
    `- Keep titles concise (course name + section/class code like "AP PhyC-M C2", "preAP ENG1 C3", "PBL AI"); omit teacher names from "t" and put room numbers in "r". Never put unescaped quotes or newlines in JSON strings.`,
    `- Map "subj" to one of [${knownSubjects || 'AP Calculus BC, AP Physics C, AP Chemistry, AP Biology, AP CSA, AP Microeconomics, AP Macroeconomics, AP Statistics, AP Psychology, AP US History, AP English Lang, SAT'}] when clearly matching; otherwise use a clean concise subject name.`,
    `- Skip empty cells, Free Period, Lunch, Lunch Time, Break, Recess, 午休, 课间. Set "k":"external" only for weekend/after-school tutoring (default school).`,
    ...selectionRules,
    ...(rawText ? [`\nExtracted / pasted timetable text (use exact names & times from this when aligned with the image):\n${rawText}`] : []),
  ].join('\n');

  const attempt1 = await invokeModel(gridPrompt, true);
  let courses: ParsedTimetableItem[] = [];
  let notes: string[] = [];
  let recovered = false;

  try {
    const parsed1 = parseTimetableJson(attempt1.contentText);
    recovered = parsed1.recovered;
    courses = normalizeParsedTimetable(parsed1.data);
    if (Array.isArray(parsed1.data?.notes)) {
      notes = parsed1.data.notes.map((x: unknown) => String(x)).filter(Boolean).slice(0, 5);
    }
  } catch {
    courses = parsePipeTimetable(attempt1.contentText);
  }

  // Attempt 2 (Automatic fallback): Plain pipe-separated lines — immune to complex JSON syntax/truncation failures
  if (!courses.length) {
    const fallbackPrompt = [
      `Extract classes from this weekly timetable (${curriculumLabel}) as plain lines, ONE class per line, with EXACT format:`,
      `周一 | 08:00-09:25 | Course Name | Room`,
      `Note: Weekdays may be EITHER columns across the top OR rows down the left (Mo/Tu/We/Th/Fr rows × Period columns). Merge double-period cells into one start-end range.`,
      `Rules:`,
      `- First column must be one of: 周一, 周二, 周三, 周四, 周五, 周六, 周日.`,
      `- Second column must be 24-hour start-end time like 08:00-09:25.`,
      `- Third column: concise course name (omit teacher name). Fourth column: room/location (blank if none).`,
      ...(selectedCourses ? [`- ONLY keep the student's selected tracks [${selectedCourses}] from multi-option cells, plus mandatory single-option classes.`] : []),
      `- Skip Lunch, Break, Free Period, 午休, 课间, empty cells. Output ONLY the lines, no markdown header or explanation.`,
      ...(rawText ? [`\nReference text:\n${rawText}`] : []),
    ].join('\n');
    const attempt2 = await invokeModel(fallbackPrompt, false);
    courses = parsePipeTimetable(attempt2.contentText);
    if (!courses.length) {
      try {
        courses = normalizeParsedTimetable(parseTimetableJson(attempt2.contentText).data);
      } catch {
        /* still empty */
      }
    }
    if (courses.length) notes.push('复杂课表已自动切换逐行文本模式识别完成，请在预览表核对时间与科目');
  } else if (recovered || attempt1.finishReason === 'length' || attempt1.finishReason === 'MAX_TOKENS') {
    notes.push('已自动修复部分输出格式并提取完整课程，请在下方预览表核对一遍是否有遗漏');
  }

  if (!courses.length) {
    throw new Error('没能从课表里读出带时间段的课程：如果是全年级走班总表，建议先在「我选的课」里填一下自己选的几门课再识别，或把大图拆成 2 张局部截图上传');
  }
  return { courses, notes, model };
}

// ---------------------------------------------------------------- ManageBac / Report Card Grade Import
export interface ParsedGradeItem {
  subject: string;
  score: number;
  max: number;
  date: string; // YYYY-MM-DD
  note: string;
}

const LETTER_GRADE_MAP: Record<string, number> = {
  'A+': 98,
  A: 95,
  'A-': 91,
  'B+': 88,
  B: 85,
  'B-': 81,
  'C+': 78,
  C: 75,
  'C-': 71,
  'D+': 68,
  D: 65,
  'D-': 61,
  F: 50,
};

const MONTH_NAME_MAP: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

function fmtYMD(y: number, m: number, d: number): string | null {
  if (y < 2015 || y > 2035 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

export function normGradeDate(raw: unknown, defaultDate: string): string {
  const s = String(raw ?? '').trim();
  if (!s) return defaultDate;
  const fallbackYear = /^\d{4}/.test(defaultDate) ? Number(defaultDate.slice(0, 4)) : new Date().getFullYear();

  const ymd = /(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})/.exec(s);
  if (ymd) return fmtYMD(+ymd[1], +ymd[2], +ymd[3]) ?? defaultDate;

  const monFirst = /\b([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?\b/.exec(s);
  if (monFirst) {
    const mon = MONTH_NAME_MAP[monFirst[1].toLowerCase()];
    if (mon) return fmtYMD(monFirst[3] ? +monFirst[3] : fallbackYear, mon, +monFirst[2]) ?? defaultDate;
  }

  const dayFirst = /\b(\d{1,2})(?:st|nd|rd|th)?\s+([A-Za-z]{3,9})\.?(?:,?\s+(\d{4}))?\b/.exec(s);
  if (dayFirst) {
    const mon = MONTH_NAME_MAP[dayFirst[2].toLowerCase()];
    if (mon) return fmtYMD(dayFirst[3] ? +dayFirst[3] : fallbackYear, mon, +dayFirst[1]) ?? defaultDate;
  }

  const zhMd = /(\d{1,2})月(\d{1,2})[日号]?/.exec(s);
  if (zhMd) return fmtYMD(fallbackYear, +zhMd[1], +zhMd[2]) ?? defaultDate;

  const mdy = /^(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?$/.exec(s);
  if (mdy) {
    const yr = mdy[3] ? (mdy[3].length === 2 ? 2000 + +mdy[3] : +mdy[3]) : fallbackYear;
    return fmtYMD(yr, +mdy[1], +mdy[2]) ?? defaultDate;
  }

  return defaultDate;
}

function parseScorePair(rawScore: unknown, rawMax: unknown): { score: number; max: number; letterNote?: string } | null {
  const toNum = (v: unknown): number | null => {
    if (typeof v === 'number' && Number.isFinite(v)) return v;
    if (typeof v === 'string') {
      const m = /^-?\d+(?:\.\d+)?$/.exec(v.trim());
      if (m) return Number(m[0]);
    }
    return null;
  };
  let score = toNum(rawScore);
  let max = toNum(rawMax);
  let letterNote: string | undefined;

  if (score == null && typeof rawScore === 'string') {
    const t = rawScore.trim();
    const frac = /(\d+(?:\.\d+)?)\s*(?:\/|out\s+of)\s*(\d+(?:\.\d+)?)/i.exec(t);
    if (frac) {
      score = Number(frac[1]);
      if (max == null) max = Number(frac[2]);
    } else {
      const pct = /(\d+(?:\.\d+)?)\s*%/.exec(t);
      if (pct) {
        score = Number(pct[1]);
        if (max == null) max = 100;
      } else {
        const lvl = /^(?:level|ib|grade)\s*(\d+(?:\.\d+)?)$/i.exec(t);
        if (lvl) {
          score = Number(lvl[1]);
          if (max == null) max = score <= 7 ? 7 : 100;
        } else {
          const lg = /^([A-DF][+-]?)(?:\s|\(|$)/i.exec(t);
          if (lg) {
            const mapped = LETTER_GRADE_MAP[lg[1].toUpperCase()];
            if (mapped != null) {
              score = mapped;
              max = 100;
              letterNote = lg[1].toUpperCase();
            }
          }
        }
      }
    }
  }

  if (score == null || !Number.isFinite(score) || score < 0) return null;
  if (max == null || !Number.isFinite(max) || max <= 0) {
    max = score > 100 && score <= 1600 ? 1600 : 100;
  }
  if (score > max * 1.25) return null;
  return {
    score: Math.round(score * 100) / 100,
    max: Math.round(max * 100) / 100,
    letterNote,
  };
}

export function normalizeParsedGrades(
  raw: unknown,
  opts: { defaultDate: string; defaultSubject?: string },
): ParsedGradeItem[] {
  const arr: any[] = Array.isArray(raw)
    ? raw
    : Array.isArray((raw as any)?.grades)
      ? (raw as any).grades
      : Array.isArray((raw as any)?.items)
        ? (raw as any).items
        : [];
  const defSubj = opts.defaultSubject?.trim() || '';
  const seen = new Set<string>();
  const out: ParsedGradeItem[] = [];

  for (const item of arr) {
    if (!item || typeof item !== 'object') continue;
    const rawSubj = String((item as any).subject ?? (item as any).subj ?? (item as any).course ?? '').trim();
    const isGenericSubj = !rawSubj || /^(?:unknown|n\/a|none|course|class|subject|未指定|未知)$/i.test(rawSubj);
    const subject = (isGenericSubj ? defSubj || '未分类课程' : rawSubj).slice(0, 80);

    const pair = parseScorePair(
      (item as any).score ?? (item as any).s ?? (item as any).grade ?? (item as any).mark,
      (item as any).max ?? (item as any).m ?? (item as any).outOf ?? (item as any).total,
    );
    if (!pair) continue;

    const date = normGradeDate((item as any).date ?? (item as any).d ?? (item as any).dueDate, opts.defaultDate);
    let note = String((item as any).note ?? (item as any).n ?? (item as any).title ?? (item as any).task ?? (item as any).name ?? '').trim().slice(0, 80);
    if (!note) note = pair.letterNote ? `等级 ${pair.letterNote}` : 'ManageBac 成绩';
    else if (pair.letterNote && !note.toUpperCase().includes(pair.letterNote)) note = `${note} (${pair.letterNote})`.slice(0, 80);

    const key = `${date}|${subject.toLowerCase()}|${pair.score}|${pair.max}|${note.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ subject, score: pair.score, max: pair.max, date, note });
  }

  out.sort((a, b) => a.date.localeCompare(b.date) || a.subject.localeCompare(b.subject));
  return out;
}

/** Fallback parser for pipe lines: `2026-10-18 | AP Calculus BC | 46/50 | Unit 3 Test` */
export function parsePipeGrades(
  text: string,
  opts: { defaultDate: string; defaultSubject?: string },
): ParsedGradeItem[] {
  const rows: any[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim().replace(/^(?:[-*•]|\d+[.)])\s+/, '');
    if (!line || !line.includes('|')) continue;
    const parts = line.split('|').map((x) => x.trim());
    if (parts.length < 3) continue;
    // Detect whether col 0 is a date or a subject
    const looksLikeDate = /\d{4}[-/.年]\d{1,2}|\d{1,2}月\d{1,2}|[A-Za-z]{3,9}\s+\d{1,2}|\d{1,2}\/\d{1,2}/.test(parts[0]);
    if (looksLikeDate && parts.length >= 3) {
      rows.push({
        date: parts[0],
        subject: parts[1],
        score: parts[2],
        note: parts.slice(3).join(' · ') || 'ManageBac 成绩',
      });
    } else {
      rows.push({
        date: opts.defaultDate,
        subject: parts[0],
        score: parts[1],
        note: parts.slice(2).join(' · ') || 'ManageBac 成绩',
      });
    }
  }
  return normalizeParsedGrades(rows, opts);
}

function salvageGradeObjects(text: string): any[] {
  const items: any[] = [];
  let depth = 0;
  let start = -1;
  let inStr = false;
  let esc = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') {
      inStr = true;
      continue;
    }
    if (ch === '{') {
      if (depth === 0) start = i;
      depth++;
    } else if (ch === '}') {
      if (depth > 0) depth--;
      if (depth === 0 && start >= 0) {
        const slice = text.slice(start, i + 1);
        start = -1;
        if (/"grades"\s*:\s*\[/.test(slice)) continue;
        try {
          const obj = JSON.parse(repairJsonText(slice));
          if (obj && typeof obj === 'object' && ('score' in obj || 's' in obj || 'grade' in obj)) items.push(obj);
        } catch {
          /* skip individual malformed object */
        }
      }
    }
  }
  if (!items.length) {
    const m = /"(?:grades|items)"\s*:\s*\[/.exec(text);
    if (m) return salvageGradeObjects(text.slice(m.index + m[0].length));
  }
  return items;
}

export function parseGradeJson(text: string): { data: any; recovered: boolean } {
  const t = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  const i = t.indexOf('{');
  const j = t.lastIndexOf('}');
  const a = t.indexOf('[');
  const b = t.lastIndexOf(']');
  const slice = i >= 0 && (a < 0 || i < a) && j > i ? t.slice(i, j + 1) : a >= 0 && b > a ? t.slice(a, b + 1) : t;

  try {
    return { data: JSON.parse(slice), recovered: false };
  } catch {
    /* repair */
  }
  const repaired = repairJsonText(slice);
  try {
    return { data: JSON.parse(repaired), recovered: true };
  } catch {
    /* salvage */
  }
  const salvaged = salvageGradeObjects(repaired);
  if (salvaged.length) return { data: { grades: salvaged, notes: [] }, recovered: true };
  throw new Error('模型返回的成绩 JSON 格式异常，请重试或换一种粘贴/上传方式');
}

export async function parseGradesWithAi(
  store: Store,
  input: { images?: string[]; text?: string; subjects?: string[]; curriculum?: string; defaultSubject?: string; today?: string },
): Promise<{ grades: ParsedGradeItem[]; notes: string[]; model: string }> {
  const images = (input.images ?? []).map((x) => String(x).trim()).filter(Boolean);
  const cleanedText = String(input.text ?? '')
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  const { cfg, target, model } = validateMediaAndBudget(store, images, cleanedText, 20, '请粘贴 ManageBac 页面文字，或上传成绩单 PDF / 截图');

  const today = input.today || new Date().toISOString().slice(0, 10);
  const curriculumLabel = (input.curriculum || 'ap').toUpperCase();
  const subjectList = input.subjects ?? [];
  const knownSubjects = subjectList.slice(0, 30).join(', ');
  const defSubj = input.defaultSubject?.trim() || inferDefaultSubjectFromText(cleanedText, subjectList);

  const textChunks = cleanedText ? splitTextIntoChunks(cleanedText, 65_000) : [''];
  const allGrades: ParsedGradeItem[] = [];
  const notes: string[] = [];

  for (let ci = 0; ci < textChunks.length; ci++) {
    const chunkText = textChunks[ci];
    const chunkImages = ci === 0 ? images : [];
    const chunkModel = chunkImages.length ? visionModelFor(target) : target.model;
    const invokeModel = (prompt: string, jsonMode: boolean) => callMultimodalAi(store, cfg, target, chunkModel, chunkImages, prompt, jsonMode);

    const jsonPrompt = [
      `You extract a student's historical grades from ManageBac pages (Tasks & Units / Gradebook / Term Reports), Report Card PDFs, CSV tables, or screenshots (${curriculumLabel} curriculum).`,
      `Today's date is ${today}.`,
      `Return ONLY compact valid JSON (no markdown fences, no commentary):`,
      `{"grades":[{"d":"2026-10-18","subj":"AP Calculus BC","s":46,"m":50,"n":"Unit 3 Test"}],"notes":[]}`,
      `Rules:`,
      `- Extract EVERY graded assignment, quiz, test, lab, essay, mock exam, or term grade.`,
      `- SKIP ungraded / N/A / Not Submitted / Pending / Future items without an actual score, and ignore page navigation chrome, sidebar menus, or teacher comments.`,
      `- Score formats: "46/50" -> s:46,m:50; "94%" -> s:94,m:100; "6/7" -> s:6,m:7; "5/5" -> s:5,m:5; SAT "1510" -> s:1510,m:1600; TOEFL "108/120" -> s:108,m:120.`,
      `- If ONLY a letter grade exists (no numeric score/percentage), map A+->98, A->95, A-->91, B+->88, B->85, B-->81, C+->78, C->75, C-->71, D->65, F->50 with m:100 and include the letter in "n" (e.g. "Term 1 (A-)").`,
      `- Keep historical date "d" in "YYYY-MM-DD" (if only month/day is shown, infer the most likely academic year relative to ${today}; if no date at all, use "${today}").`,
      `- Keep "n" concise (task/exam title, max 40 chars). Never put unescaped quotes or newlines in JSON strings.`,
      `- Map "subj" to one of [${knownSubjects || 'AP Calculus BC, AP Physics C, AP Chemistry, AP Biology, AP CSA, AP Microeconomics, AP Macroeconomics, AP Statistics, AP Psychology, AP US History, AP English Lang, SAT, TOEFL'}] when clearly matching; otherwise keep the distinct clean course name (e.g. "AP Art History").`,
      ...(defSubj ? [`- Default subject when rows do not explicitly show a subject name: "${defSubj}".`] : []),
      ...(chunkText ? [`\nManageBac / Report text:\n${chunkText}`] : []),
    ].join('\n');

    const attempt1 = await invokeModel(jsonPrompt, true);
    let grades: ParsedGradeItem[] = [];
    let recovered = false;

    try {
      const parsed1 = parseGradeJson(attempt1.contentText);
      recovered = parsed1.recovered;
      grades = normalizeParsedGrades(parsed1.data, { defaultDate: today, defaultSubject: defSubj });
      if (Array.isArray(parsed1.data?.notes)) {
        notes.push(...parsed1.data.notes.map((x: unknown) => String(x)).filter(Boolean).slice(0, 3));
      }
    } catch {
      grades = parsePipeGrades(attempt1.contentText, { defaultDate: today, defaultSubject: defSubj });
    }

    if (!grades.length) {
      const fallbackPrompt = [
        `Extract EVERY graded item from this ManageBac / grade report as plain lines, ONE grade per line, EXACT format:`,
        `2026-10-18 | Subject Name | 46/50 | Task Title`,
        `Rules:`,
        `- Column 1: date YYYY-MM-DD (use ${today} if unknown).`,
        `- Column 2: subject name${defSubj ? ` (use "${defSubj}" if not shown)` : ''}.`,
        `- Column 3: score/max (e.g. 46/50, 94/100, 6/7, 5/5, 1510/1600).`,
        `- Column 4: concise assignment/exam title.`,
        `- Skip ungraded / N/A / pending tasks. Output ONLY the lines, no markdown header or commentary.`,
        ...(chunkText ? [`\nText:\n${chunkText}`] : []),
      ].join('\n');
      const attempt2 = await invokeModel(fallbackPrompt, false);
      grades = parsePipeGrades(attempt2.contentText, { defaultDate: today, defaultSubject: defSubj });
      if (!grades.length) {
        try {
          grades = normalizeParsedGrades(parseGradeJson(attempt2.contentText).data, { defaultDate: today, defaultSubject: defSubj });
        } catch {
          /* still empty */
        }
      }
      if (grades.length) notes.push('成绩列表较长，已自动切换逐行文本模式提取完成');
    } else if (recovered || attempt1.finishReason === 'length' || attempt1.finishReason === 'MAX_TOKENS') {
      notes.push('内容较长，已自动修复并提取出以上成绩');
    }
    allGrades.push(...grades);
  }

  const merged = normalizeParsedGrades(allGrades, { defaultDate: today, defaultSubject: defSubj });
  if (textChunks.length > 1 && merged.length) notes.unshift(`粘贴内容较长，已自动分 ${textChunks.length} 段完整识别并合并去重`);
  if (!merged.length) {
    throw new Error('没能从中识别出带分数的成绩：请确认粘贴的 ManageBac 页面里包含已出分的分数（如 92%、18/20、A-），或在单科页选一下「默认科目」再试');
  }
  return { grades: merged, notes: [...new Set(notes)].slice(0, 5), model };
}

// ---------------------------------------------------------------- Unified ManageBac Bundle Import (Grades + Tasks/Exams)
export interface ParsedTaskItem {
  title: string;
  subject: string;
  deadline: string; // YYYY-MM-DD or YYYY-MM-DD HH:MM
  estimateMin: number;
  kind: 'assignment' | 'exam';
}

const EXAM_TITLE_RE = /\b(exam|test|quiz|midterm|final|assessment|summative test|mock)\b|考试|月考|期中|期末|小测|测验|模考/i;
const TAKEHOME_RE = /\b(homework|hw|worksheet|problem set|essay|lab report|project|presentation|reading|draft|paper|ia)\b|作业|报告|论文|练习|预习/i;

export function normTaskDeadline(raw: unknown, defaultDate: string): string {
  const s = String(raw ?? '').trim();
  if (!s) return defaultDate;
  const datePart = normGradeDate(s, defaultDate);
  const tm = /(\d{1,2})[:：](\d{2})(?:\s*(am|pm))?/i.exec(s);
  if (tm) {
    const hm = normHM(`${tm[1]}:${tm[2]}${tm[3] ?? ''}`);
    if (hm) return `${datePart} ${hm}`;
  }
  return datePart;
}

export function normalizeParsedTasks(
  raw: unknown,
  opts: { defaultDate: string; defaultSubject?: string },
): ParsedTaskItem[] {
  const arr: any[] = Array.isArray(raw)
    ? raw
    : Array.isArray((raw as any)?.tasks)
      ? (raw as any).tasks
      : Array.isArray((raw as any)?.assignments)
        ? (raw as any).assignments
        : [];
  const defSubj = opts.defaultSubject?.trim() || '';
  const seen = new Set<string>();
  const out: ParsedTaskItem[] = [];

  for (const item of arr) {
    if (!item || typeof item !== 'object') continue;
    const title = String((item as any).title ?? (item as any).t ?? (item as any).name ?? (item as any).task ?? '').trim().slice(0, 80);
    if (!title) continue;
    const rawSubj = String((item as any).subject ?? (item as any).subj ?? (item as any).course ?? '').trim();
    const isGeneric = !rawSubj || /^(?:unknown|n\/a|none|course|class|subject|未指定|未知)$/i.test(rawSubj);
    const subject = (isGeneric ? defSubj : rawSubj).slice(0, 80);
    const deadline = normTaskDeadline((item as any).deadline ?? (item as any).dl ?? (item as any).due ?? (item as any).dueDate ?? (item as any).date, opts.defaultDate);
    const rawKind = String((item as any).kind ?? (item as any).k ?? (item as any).type ?? '').trim().toLowerCase();
    const kind: 'assignment' | 'exam' =
      rawKind === 'exam' || rawKind === 'test' || rawKind === 'quiz'
        ? 'exam'
        : rawKind === 'assignment' || rawKind === 'task' || rawKind === 'homework'
          ? 'assignment'
          : EXAM_TITLE_RE.test(title) && !TAKEHOME_RE.test(title)
            ? 'exam'
            : 'assignment';
    const rawMin = Number((item as any).estimateMin ?? (item as any).min ?? (item as any).minutes ?? (item as any).duration);
    const defaultMin = kind === 'exam' ? 60 : /essay|lab|report|project|paper|ia|论文|报告/i.test(title) ? 90 : 45;
    const estimateMin = Number.isFinite(rawMin) && rawMin >= 15 && rawMin <= 360 ? Math.round(rawMin / 5) * 5 : defaultMin;

    const key = `${deadline.slice(0, 10)}|${subject.toLowerCase()}|${title.toLowerCase()}|${kind}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ title, subject, deadline, estimateMin, kind });
  }

  out.sort((a, b) => a.deadline.localeCompare(b.deadline) || a.title.localeCompare(b.title));
  return out;
}

/** Fallback pipe parser for combined bundle lines:
 *  GRADE | 2026-10-18 | Subject | 46/50 | Note
 *  TASK  | 2026-12-05 23:59 | Subject | 60 | assignment | Title
 */
export function parsePipeBundle(
  text: string,
  opts: { defaultDate: string; defaultSubject?: string },
): { grades: ParsedGradeItem[]; tasks: ParsedTaskItem[] } {
  const gradeRows: any[] = [];
  const taskRows: any[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim().replace(/^(?:[-*•]|\d+[.)])\s+/, '');
    if (!line || !line.includes('|')) continue;
    const parts = line.split('|').map((x) => x.trim());
    const tag = parts[0].toUpperCase();
    if (tag === 'GRADE' && parts.length >= 4) {
      gradeRows.push({ date: parts[1], subject: parts[2], score: parts[3], note: parts.slice(4).join(' · ') || 'ManageBac 成绩' });
    } else if ((tag === 'TASK' || tag === 'EXAM' || tag === 'DDL') && parts.length >= 4) {
      if (parts.length >= 6) {
        taskRows.push({ deadline: parts[1], subject: parts[2], min: parts[3], kind: tag === 'EXAM' ? 'exam' : parts[4], title: parts.slice(5).join(' · ') });
      } else {
        taskRows.push({ deadline: parts[1], subject: parts[2], kind: tag === 'EXAM' ? 'exam' : 'assignment', title: parts.slice(3).join(' · ') });
      }
    }
  }
  return {
    grades: normalizeParsedGrades(gradeRows, opts),
    tasks: normalizeParsedTasks(taskRows, opts),
  };
}

function parseBundleJson(text: string): { data: any; recovered: boolean } {
  const t = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  const i = t.indexOf('{');
  const j = t.lastIndexOf('}');
  const a = t.indexOf('[');
  const b = t.lastIndexOf(']');
  const slice = i >= 0 && (a < 0 || i < a) && j > i ? t.slice(i, j + 1) : a >= 0 && b > a ? t.slice(a, b + 1) : t;
  const wrapIfArray = (v: any) => (Array.isArray(v) ? { grades: v, tasks: v, notes: [] } : v);
  try {
    return { data: wrapIfArray(JSON.parse(slice)), recovered: false };
  } catch {
    /* repair */
  }
  const repaired = repairJsonText(slice);
  try {
    return { data: wrapIfArray(JSON.parse(repaired)), recovered: true };
  } catch {
    /* salvage both grades and tasks */
  }
  const grades = salvageGradeObjects(repaired);
  const tasks: any[] = [];
  const m = /"(?:tasks|assignments)"\s*:\s*\[/.exec(repaired);
  if (m) {
    const sub = repaired.slice(m.index + m[0].length);
    let depth = 0;
    let start = -1;
    let inStr = false;
    let esc = false;
    for (let k = 0; k < sub.length; k++) {
      const ch = sub[k];
      if (inStr) {
        if (esc) esc = false;
        else if (ch === '\\') esc = true;
        else if (ch === '"') inStr = false;
        continue;
      }
      if (ch === '"') {
        inStr = true;
        continue;
      }
      if (ch === '{') {
        if (depth === 0) start = k;
        depth++;
      } else if (ch === '}') {
        if (depth > 0) depth--;
        if (depth === 0 && start >= 0) {
          try {
            const obj = JSON.parse(repairJsonText(sub.slice(start, k + 1)));
            if (obj && typeof obj === 'object' && ('t' in obj || 'title' in obj)) tasks.push(obj);
          } catch {
            /* skip */
          }
          start = -1;
        }
      }
    }
  }
  if (grades.length || tasks.length) return { data: { grades, tasks, notes: [] }, recovered: true };
  throw new Error('模型返回的 JSON 格式异常，请重试一次');
}

export async function parseManageBacBundleWithAi(
  store: Store,
  input: { images?: string[]; text?: string; subjects?: string[]; curriculum?: string; defaultSubject?: string; today?: string },
): Promise<{ grades: ParsedGradeItem[]; tasks: ParsedTaskItem[]; notes: string[]; model: string }> {
  const images = (input.images ?? []).map((x) => String(x).trim()).filter(Boolean);
  const cleanedText = String(input.text ?? '')
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  const { cfg, target, model } = validateMediaAndBudget(
    store,
    images,
    cleanedText,
    20,
    '请粘贴 ManageBac 页面文字，或上传成绩单 / 作业截图、PDF 或 CSV',
  );

  const today = input.today || new Date().toISOString().slice(0, 10);
  const curriculumLabel = (input.curriculum || 'ap').toUpperCase();
  const subjectList = input.subjects ?? [];
  const knownSubjects = subjectList.slice(0, 30).join(', ');
  const defSubj = input.defaultSubject?.trim() || inferDefaultSubjectFromText(cleanedText, subjectList);

  const textChunks = cleanedText ? splitTextIntoChunks(cleanedText, 65_000) : [''];
  const allGrades: ParsedGradeItem[] = [];
  const allTasks: ParsedTaskItem[] = [];
  const notes: string[] = [];

  for (let ci = 0; ci < textChunks.length; ci++) {
    const chunkText = textChunks[ci];
    const chunkImages = ci === 0 ? images : [];
    const chunkModel = chunkImages.length ? visionModelFor(target) : target.model;
    const invokeModel = (prompt: string, jsonMode: boolean) => callMultimodalAi(store, cfg, target, chunkModel, chunkImages, prompt, jsonMode);

    const jsonPrompt = [
      `You extract BOTH (1) graded historical scores AND (2) upcoming/pending assignments, homework tasks, and exams from a ManageBac page (Tasks & Units / Upcoming / Calendar / Gradebook), Report Card PDF, CSV, or screenshot (${curriculumLabel} curriculum).`,
      `Today's date is ${today}.`,
      `Return ONLY compact valid JSON (no markdown fences, no commentary):`,
      `{"grades":[{"d":"2026-10-18","subj":"AP Calculus BC","s":46,"m":50,"n":"Unit 3 Test"}],"tasks":[{"t":"Unit 4 Problem Set","subj":"AP Calculus BC","dl":"2026-12-05 23:59","min":60,"k":"assignment"}],"notes":[]}`,
      `Rules for "grades" (items that ALREADY have an actual score/grade):`,
      `- Score formats: "46/50"->s:46,m:50; "94%"->s:94,m:100; "6/7"->s:6,m:7; "5/5"->s:5,m:5; SAT "1510"->s:1510,m:1600; TOEFL "108/120"->s:108,m:120.`,
      `- Letter-only grades: A+->98, A->95, A-->91, B+->88, B->85, B-->81, C+->78, C->75, C-->71, D->65, F->50 (m:100, keep letter in "n").`,
      `- Keep historical date "d" as "YYYY-MM-DD".`,
      `Rules for "tasks" (UNGRADED / UPCOMING / NOT-SUBMITTED / DUE-SOON assignments, labs, essays, quizzes, exams):`,
      `- Include upcoming/pending items whose due date is on or after ${today}, OR clearly marked "Not Submitted / Missing / To Do / Overdue / 未提交" without a score. Do NOT put already-graded old assignments into "tasks".`,
      `- "dl": due date "YYYY-MM-DD" or "YYYY-MM-DD HH:MM" (24h).`,
      `- "min": realistic study/work estimate in minutes (30/45/60/90/120).`,
      `- "k": "exam" for in-class tests/quizzes/midterms/finals/exams; "assignment" for homework/problem sets/essays/labs/projects.`,
      `Common rules:`,
      `- Map "subj" to [${knownSubjects || 'AP Calculus BC, AP Physics C, AP Chemistry, AP Biology, AP CSA, AP Microeconomics, AP Macroeconomics, AP Statistics, AP Psychology, AP US History, AP English Lang, SAT, TOEFL'}] when clearly matching; otherwise keep distinct clean course name.`,
      ...(defSubj ? [`- Default subject when rows do not explicitly show a subject name: "${defSubj}".`] : []),
      `- Ignore navigation menus, sidebars, and long teacher rubrics. Never put unescaped quotes or newlines in JSON strings.`,
      ...(chunkText ? [`\nManageBac / Report content:\n${chunkText}`] : []),
    ].join('\n');

    const attempt1 = await invokeModel(jsonPrompt, true);
    let grades: ParsedGradeItem[] = [];
    let tasks: ParsedTaskItem[] = [];
    let recovered = false;

    try {
      const parsed1 = parseBundleJson(attempt1.contentText);
      recovered = parsed1.recovered;
      grades = normalizeParsedGrades(parsed1.data, { defaultDate: today, defaultSubject: defSubj });
      tasks = normalizeParsedTasks(parsed1.data, { defaultDate: today, defaultSubject: defSubj });
      if (Array.isArray(parsed1.data?.notes)) {
        notes.push(...parsed1.data.notes.map((x: unknown) => String(x)).filter(Boolean).slice(0, 3));
      }
    } catch {
      const b = parsePipeBundle(attempt1.contentText, { defaultDate: today, defaultSubject: defSubj });
      grades = b.grades;
      tasks = b.tasks;
    }

    if (!grades.length && !tasks.length) {
      const fallbackPrompt = [
        `Extract EVERY graded score and EVERY upcoming/unsubmitted assignment or exam as plain lines (ONE per line):`,
        `For grades: GRADE | 2026-10-18 | Subject | 46/50 | Task Title`,
        `For assignments/exams: TASK | 2026-12-05 23:59 | Subject | 60 | assignment | Task Title`,
        `(use "exam" instead of "assignment" for in-class tests/quizzes/exams; today is ${today}${defSubj ? `; default subject: "${defSubj}"` : ''}).`,
        `Output ONLY those lines, no commentary.`,
        ...(chunkText ? [`\nText:\n${chunkText}`] : []),
      ].join('\n');
      const attempt2 = await invokeModel(fallbackPrompt, false);
      const b = parsePipeBundle(attempt2.contentText, { defaultDate: today, defaultSubject: defSubj });
      grades = b.grades;
      tasks = b.tasks;
      if (!grades.length && !tasks.length) grades = parsePipeGrades(attempt2.contentText, { defaultDate: today, defaultSubject: defSubj });
      if (grades.length || tasks.length) notes.push('内容较长，已自动切换逐行文本模式识别完成');
    } else if (recovered || attempt1.finishReason === 'length' || attempt1.finishReason === 'MAX_TOKENS') {
      notes.push('内容较长，已自动修复并提取出以上条目');
    }
    allGrades.push(...grades);
    allTasks.push(...tasks);
  }

  const mergedGrades = normalizeParsedGrades(allGrades, { defaultDate: today, defaultSubject: defSubj });
  const mergedTasks = normalizeParsedTasks(allTasks, { defaultDate: today, defaultSubject: defSubj });
  if (textChunks.length > 1 && (mergedGrades.length || mergedTasks.length)) {
    notes.unshift(`粘贴内容较长，已自动分 ${textChunks.length} 段完整提取并合并去重`);
  }
  if (!mergedGrades.length && !mergedTasks.length) {
    throw new Error('没能从中识别出成绩或待办作业：请确认粘贴的 ManageBac 页面里包含作业列表或已出分成绩，或在单科页选一下「默认科目」再试');
  }
  return { grades: mergedGrades, tasks: mergedTasks, notes: [...new Set(notes)].slice(0, 5), model };
}
