// One compact structured call per chat message, through the artifact's built-in Claude (`sample`).
import type { Intent } from '../../../shared/types.ts';
import { AI_INSTRUCTIONS } from '../engine.ts';

let samplePromise: Promise<any> | null = null;
export function getSample(): Promise<any> {
  const claude = (window as any).claude;
  if (!claude?.use) return Promise.resolve(null);
  samplePromise ??= claude.use('sample').catch(() => null) as Promise<any>;
  return samplePromise!;
}

export async function aiParse(text: string, ctx: string): Promise<{ intents: Intent[]; tokensIn: number; tokensOut: number; provider: 'claude' }> {
  const sample = await getSample();
  if (!sample) throw { code: 'unavailable' };
  const prompt = `${AI_INSTRUCTIONS}\n\nContext (deduplicated, next 7 days):\n${ctx}\n\nMessage: ${JSON.stringify(text)}\nJSON:`;
  const out = await sample.json(prompt, { modelTier: 'quick', cache: false });
  const intents = Array.isArray(out) ? out : (out?.intents ?? []);
  const est = (s: string) => Math.ceil(s.length / 2.2);
  return { intents, tokensIn: est(prompt), tokensOut: est(JSON.stringify(out ?? '')), provider: 'claude' as const };
}
