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
  return (process.env.OPENAI_MODEL || 'deepseek-chat').trim();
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
  const res = await fetch(`${base.replace(/\/$/, '')}/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ model, temperature: 0.1, max_tokens: 900, response_format: { type: 'json_object' }, messages: [{ role: 'user', content: prompt }] }),
    signal: AbortSignal.timeout(25_000),
  });
  if (!res.ok) throw Object.assign(new Error(`OpenAI 兼容接口 HTTP ${res.status}`), { code: `http_${res.status}` });
  const j: any = await res.json();
  return { intents: parseJson(j.choices?.[0]?.message?.content ?? ''), tokensIn: j.usage?.prompt_tokens ?? 0, tokensOut: j.usage?.completion_tokens ?? 0 };
}
