import { describe, expect, it } from 'vitest';
import { aiContext, classesIn, handleMessage } from '../artifact/src/engine.ts';
import { addDays } from '../server/time.ts';
import type { Intent } from '../shared/types.ts';
import { demo, MON } from './helpers.ts';

const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const fakeAi = (intents: Intent[]) => async () => ({ intents, tokensIn: 1, tokensOut: 1, provider: 'gemini' as const });
const say = (d: any, intents: Intent[], now = MON()) => handleMessage(d, 'x', { now, channel: 'app', sender: null, ai: fakeAi(intents) });

describe('chat: exams', () => {
  it('records an exam at that subject\'s class and marks the class in the timetable', async () => {
    const d = demo();
    const cls = classesIn(d, addDays(MON(), 1), addDays(MON(), 8)).find((c) => c.subject === 'Physics HL' && !c.external)!;
    const r = await say(d, [{ type: 'add_exam', title: '物理月考', subject: '物理', date: ymd(new Date(cls.start)), start: null, end: null }]);
    const ex = r.data.events.find((e) => e.ddlType === 'exam' && e.title === '物理月考')!;
    expect(ex).toMatchObject({ kind: 'deadline', source: 'manual', subject: 'Physics HL', start: cls.start, end: cls.end });
    expect(r.data.events.find((e) => e.id === cls.id)!.title).toContain('物理月考');
    expect(r.reply).toContain('🧪');
    expect(r.parser).toBe('gemini');

    // saying it again does not add a second exam
    const again = await say(r.data, [{ type: 'add_exam', title: '物理月考', subject: '物理', date: ymd(new Date(cls.start)), start: null, end: null }]);
    expect(again.data.events.filter((e) => e.title === '物理月考').length).toBe(1);
  });

  it('uses an explicit period time and asks when there is no class to anchor to', async () => {
    const d = demo();
    const sun = ymd(addDays(MON(), 6));
    const r = await say(d, [{ type: 'add_exam', title: '数学考试', subject: '数学', date: sun, start: null, end: null }]);
    expect(r.data.events.some((e) => e.title === '数学考试')).toBe(false);
    expect(r.reply).toMatch(/几点考/);
    const r2 = await say(d, [{ type: 'add_exam', title: '数学考试', subject: '数学', date: sun, start: '11:55', end: null }]);
    const ex = r2.data.events.find((e) => e.title === '数学考试')!;
    expect((+new Date(ex.end) - +new Date(ex.start)) / 60000).toBe(60);
  });

  it('explains instead of only listing commands when the AI says it cannot help', async () => {
    const r = await say(demo(), [{ type: 'chat', reply: '我还不能直接改学校课表。' }]);
    expect(r.reply.startsWith('我还不能直接改学校课表。')).toBe(true);
    expect(r.reply).toContain('我能听懂这些');
  });

  it('gives the AI the school periods and dated class times', () => {
    const d = demo();
    d.settings.periods = [{ start: '08:00', end: '08:40' }, { start: '08:45', end: '09:25' }];
    const ctx = aiContext(d, MON());
    expect(ctx).toContain('school periods: P1 08:00-08:40, P2 08:45-09:25');
    expect(ctx).toMatch(/\(\d{1,2}\/\d{1,2}\)\d{2}:\d{2}-\d{2}:\d{2}/);
  });
});
