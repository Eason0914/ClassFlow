import { describe, expect, it } from 'vitest';
import { geminiGenConfig } from '../server/ai.ts';
import { defaultConfig } from '../server/store.ts';

describe('Gemini thinking effort', () => {
  it('defaults to low effort so thinking cannot eat the whole answer', () => {
    expect(defaultConfig().geminiThinking).toBe('low');
    const c = geminiGenConfig('low');
    expect(c.thinkingConfig).toEqual({ thinkingLevel: 'LOW' });
    expect(c.maxOutputTokens).toBeGreaterThan(900);
  });

  it('gives higher effort more output room', () => {
    expect(geminiGenConfig('medium').maxOutputTokens).toBeGreaterThan(geminiGenConfig('low').maxOutputTokens);
    expect(geminiGenConfig('high').maxOutputTokens).toBeGreaterThan(geminiGenConfig('medium').maxOutputTokens);
  });

  it('sends no thinkingConfig for auto, or when retrying without it', () => {
    expect(geminiGenConfig('auto')).not.toHaveProperty('thinkingConfig');
    expect(geminiGenConfig('high', false)).not.toHaveProperty('thinkingConfig');
    expect(geminiGenConfig('high', false).maxOutputTokens).toBe(geminiGenConfig('high').maxOutputTokens);
  });
});
