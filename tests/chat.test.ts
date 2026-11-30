import { describe, expect, it } from 'vitest';
import { handleMessage } from '../artifact/src/engine.ts';
import { parseRules } from '../server/nlp/rules.ts';
import { demo, MON } from './helpers.ts';

const say = (d: any, text: string, now = MON()) => handleMessage(d, text, { now, channel: 'wechat', sender: '我的大号' });

describe('chat: grades, weak-subject boost, multi-intent', () => {
  it('records "SAT 模考考了 1520 分" without touching the 1540 target', async () => {
    const d = demo();
    const r = await say(d, '今天 SAT 模考考了 1520 分');
    const sat = r.data.grades.filter((g) => g.subject === 'SAT');
    expect(sat[sat.length - 1]).toMatchObject({ score: 1520, max: 1600 });
    expect(r.data.targets.find((t) => t.subject === 'SAT')!.target).toBe(1540);
    expect(r.reply).toContain('1540');
    expect(r.data.messages.at(-2)!.channel).toBe('wechat');
  });

  it('parses "物理测验拿了 6/7" as an IB grade', () => {
    expect(parseRules('物理测验拿了 6/7', { now: MON(), settings: demo().settings })).toEqual([{ type: 'grade', subject: 'Physics HL', score: 6, max: 7, note: '测验' }]);
  });

  it('boosts weak subjects and writes the reason into the plan', async () => {
    const d = demo();
    const phys = d.tasks.find((t) => t.title.startsWith('Physics IA'))!;
    expect(phys.reasons.join(' ')).toMatch(/弱科提权 \+\d+/);
    // a good grade lifts the subject above target → the boost disappears on the next plan
    const r = await say(d, '物理测验拿了 7/7');
    const after = r.data.tasks.find((t) => t.id === phys.id)!;
    expect(after.reasons.join(' ')).not.toMatch(/弱科提权/);
    expect(after.score).toBeLessThan(phys.score);
  });

  it('handles several things in one message', async () => {
    const d = demo();
    const r = await say(d, '周三前写 Econ IA 评论初稿 3 小时，物理测验拿了 6/7，然后背单词半小时');
    expect(r.intents.map((i) => i.type)).toEqual(['add_task', 'grade', 'add_task']);
    const econ = r.data.tasks.find((t) => t.title.includes('Econ IA 评论初稿'))!;
    expect(econ.estimateMin).toBe(180);
    expect(r.data.blocks.filter((b) => b.taskId === econ.id).length).toBeGreaterThanOrEqual(2);
  });

  it('completes a task, logs the time, and frees the slot', async () => {
    const d = demo();
    const r = await say(d, 'SAT 阅读刷完了，用了 70 分钟');
    const t = r.data.tasks.find((x) => x.title.startsWith('SAT 阅读套题'))!;
    expect(t.status).toBe('done');
    expect(r.data.logs.at(-1)).toMatchObject({ actualMin: 70, taskId: t.id });
  });

  it('adds a one-off SAT mock class and reschedules around it', async () => {
    const d = demo();
    const r = await say(d, '这周六下午 2 点到 5 点加一节 SAT 模考课');
    const ev = r.data.events.find((e) => e.source === 'manual')!;
    expect(new Date(ev.start)).toEqual(new Date(2026, 11, 5, 14, 0));
    expect(ev.external).toBe(true);
    for (const b of r.data.blocks.filter((x) => !x.locked)) {
      const ok = +new Date(b.end) <= +new Date(ev.start) - 15 * 60000 || +new Date(b.start) >= +new Date(ev.end) + 15 * 60000;
      expect(ok).toBe(true);
    }
  });
});
