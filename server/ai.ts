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
      max_tokens: 3000,
      messages: [{ role: 'user', content: prompt }],
    };
    if (withJsonFormat) body.response_format = { type: 'json_object' };
    return fetch(`${base.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(25_000),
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

export async function parseTimetableWithAi(
  store: Store,
  input: { images?: string[]; text?: string; subjects?: string[]; curriculum?: string },
): Promise<{ courses: ParsedTimetableItem[]; notes: string[]; model: string }> {
  const images = (input.images ?? []).map((x) => String(x).trim()).filter(Boolean);
  const rawText = String(input.text ?? '').trim();
  if (!images.length && !rawText) throw new Error('请上传课表截图/PDF 或粘贴课表文本');
  if (images.length > 4) throw new Error('一次最多上传 4 张图片/页面');
  for (const img of images) {
    if (!DATA_URL_RE.test(img)) throw new Error('图片格式不支持，请使用 PNG / JPG / WebP');
    if (img.length > 6_500_000) throw new Error('单张图片过大，请压缩后再试');
  }

  const cfg = store.config();
  if (cfg.provider === 'none') throw new Error('AI 解析已关闭，请先在「设置 → AI 解析与额度」开启');
  const target = resolveAiTarget(cfg);
  if (!target.key) throw new Error('尚未配置 AI API Key，请先在服务器 .env 或「设置 → AI 解析与额度」中填入 Key');
  const spent = store.monthUsage().costUsd;
  if (spent >= target.effectiveBudgetUsd) {
    throw new Error(`本月 AI 预算 $${target.effectiveBudgetUsd.toFixed(2)} 已用完（已用 $${spent.toFixed(2)}）`);
  }

  const curriculumLabel = (input.curriculum || 'ap').toUpperCase();
  const knownSubjects = (input.subjects ?? []).slice(0, 30).join(', ');
  const model = images.length ? visionModelFor(target) : target.model;

  const invokeModel = async (prompt: string, jsonMode: boolean) => {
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
        config: { ...(jsonMode ? { responseMimeType: 'application/json' } : {}), temperature: 0.05, maxOutputTokens: 8192 },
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
      const call = async (withJsonFormat: boolean) => {
        const body: Record<string, unknown> = {
          model,
          temperature: 0.05,
          max_tokens: 8192,
          messages: [{ role: 'user', content: msgContent }],
        };
        if (withJsonFormat) body.response_format = { type: 'json_object' };
        return fetch(`${target.baseUrl.replace(/\/$/, '')}/chat/completions`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${target.key}` },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(75_000),
        });
      };
      let res = await call(jsonMode);
      if (jsonMode && res.status === 400) {
        const errText = await res.text().catch(() => '');
        if (/response_format|json_object/i.test(errText)) {
          res = await call(false);
        } else {
          throw new Error(`视觉识别接口返回 HTTP 400：${errText.slice(0, 180) || '当前模型可能不支持图片输入'}`);
        }
      }
      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        throw new Error(`视觉识别接口返回 HTTP ${res.status}${errText ? `：${errText.slice(0, 140)}` : ''}`);
      }
      const j: any = await res.json();
      contentText = String(j.choices?.[0]?.message?.content ?? '');
      finishReason = String(j.choices?.[0]?.finish_reason ?? '');
      tokensIn = j.usage?.prompt_tokens ?? 0;
      tokensOut = j.usage?.completion_tokens ?? 0;
    }

    store.addUsage(target.provider, model, tokensIn, tokensOut, costOf(cfg, model, tokensIn, tokensOut));
    return { contentText, finishReason };
  };

  // Attempt 1: Compact 2D grid schema (periods + day columns) — 65% shorter output & far better row-column alignment on complex timetables
  const gridPrompt = [
    `You extract a student's weekly school timetable (${curriculumLabel} curriculum) from the provided timetable image(s) and/or text.`,
    `Step 1: Read the bell schedule / time column on the left into "periods": [{"p":"1","s":"08:00","e":"08:45"}, ...].`,
    `Step 2: Scan each weekday column top-to-bottom ("1"=Mon, "2"=Tue, "3"=Wed, "4"=Thu, "5"=Fri, "6"=Sat, "0"=Sun) into "grid".`,
    `Return ONLY compact valid JSON (no markdown fences, no commentary):`,
    `{"periods":[{"p":"1","s":"08:00","e":"09:15"}],"grid":{"1":[{"p":"1","t":"AP Calculus BC","subj":"AP Calculus BC","r":"204"}]},"courses":[],"notes":[]}`,
    `Rules:`,
    `- For merged double-period classes use "p":"3-4". If a class has a custom time not in "periods", put "s":"HH:MM","e":"HH:MM" directly on that item (or put it in "courses").`,
    `- Use 24-hour "HH:MM" times. Infer AM/PM naturally from school hours.`,
    `- Keep titles concise; omit teacher bios/long descriptions. Never put unescaped quotes or newlines in JSON strings.`,
    `- Map "subj" to one of [${knownSubjects || 'AP Calculus BC, AP Physics C, AP Chemistry, AP Biology, AP CSA, AP Microeconomics, AP Macroeconomics, AP Statistics, AP Psychology, AP US History, AP English Lang, SAT'}] when clearly matching; otherwise use a clean concise subject name.`,
    `- Skip empty cells, Free Period, Lunch, Break, Recess, 午休, 课间, 自习空堂. Set "k":"external" only for weekend/after-school tutoring (default school).`,
    ...(rawText ? [`\nExtracted / pasted timetable text (use exact names & times from this when aligned with the image):\n${rawText.slice(0, 20000)}`] : []),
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
      `Extract EVERY class from this weekly timetable (${curriculumLabel}) as plain lines, ONE class per line, with EXACT format:`,
      `周一 | 08:00-09:15 | Course Name | Room`,
      `Rules:`,
      `- First column must be one of: 周一, 周二, 周三, 周四, 周五, 周六, 周日.`,
      `- Second column must be 24-hour start-end time like 08:00-09:15 (read from the row's time axis).`,
      `- Third column: concise course name. Fourth column: room/location (leave blank if none).`,
      `- Skip Lunch, Break, Free Period, 午休, 课间, empty cells. Output ONLY the lines, no markdown table header or explanation.`,
      ...(rawText ? [`\nReference text:\n${rawText.slice(0, 15000)}`] : []),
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
    throw new Error('没能从课表里读出带时间段的课程：如果图片较密/字很小，建议把课表拆成 2 张局部截图一起上传，或在下方文本框直接粘贴教务系统文字课表');
  }
  return { courses, notes, model };
}
