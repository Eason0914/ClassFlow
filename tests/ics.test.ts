import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import ical from 'node-ical';
import { buildExportIcs, parseIcs } from '../server/ics.ts';
import { demoTimetableIcs } from '../artifact/src/demo.ts';
import { parseIcsText } from '../artifact/src/icsb.ts';
import { DEFAULT_SUBJECTS } from '../server/subjects.ts';
import { newTask } from '../artifact/src/engine.ts';
import { MON } from './helpers.ts';

const ICAL = createRequire(import.meta.url)('ical.js');

describe('.ics import / export', () => {
  it('expands the RRULE timetable, honours EXDATE, and agrees between node-ical and ical.js', () => {
    const now = MON();
    const text = demoTimetableIcs(now);
    const from = new Date(2026, 10, 30);
    const to = new Date(2026, 11, 13, 23, 59);
    const a = parseIcs(text, { id: 'tt', kind: 'timetable' }, DEFAULT_SUBJECTS, { from, to });
    const b = parseIcsText(text, { id: 'tt', kind: 'timetable' }, DEFAULT_SUBJECTS, from, to, ICAL);
    // 23 periods a week × 2 weeks, minus one EXDATE (Physics, next Thursday P4)
    expect(a.length).toBe(23 * 2 - 1);
    expect(b.length).toBe(a.length);
    expect(a.map((e) => e.start).sort()).toEqual(b.map((e) => e.start).sort());
    const thu = a.filter((e) => new Date(e.start).toDateString() === new Date(2026, 11, 10).toDateString());
    expect(thu.some((e) => e.title === 'Physics HL')).toBe(false);
    const mon = a.find((e) => e.title === 'Math AA HL' && new Date(e.start).getDay() === 1)!;
    expect(new Date(mon.start).getHours()).toBe(8);
    expect(mon.subject).toBe('Math AA HL');
    expect(a.every((e) => e.kind === 'class')).toBe(true);
  });

  it('round-trips exported blocks (with VALARM) and weekly RRULE courses back through node-ical', () => {
    const now = MON();
    const t = newTask({ title: '背 SAT 单词', subject: 'SAT', estimateMin: 30, priority: 'P1', score: 60 });
    const start = new Date(2026, 11, 1, 19, 30);
    const out = buildExportIcs({
      tasks: [t],
      blocks: [{ id: 'b1', taskId: t.id, start: start.toISOString(), end: new Date(+start + 30 * 60000).toISOString(), locked: false, part: 1, parts: 1, reason: 'test' }],
      courses: [{ id: 'c1', title: 'SAT 数学', subject: 'SAT', weekday: 4, start: '19:00', end: '21:00', location: '星火', createdVia: 'settings' }],
      manualCourses: [],
      now,
    });
    expect(out).toContain('BEGIN:VALARM');
    expect(out).toContain('TRIGGER:-PT15M');
    expect(out).toMatch(/RRULE:FREQ=WEEKLY;BYDAY=TH/);
    const parsed = parseIcs(out, { id: 'x', kind: 'auto' }, DEFAULT_SUBJECTS, { from: new Date(2026, 10, 30), to: new Date(2026, 11, 27) });
    const sat = parsed.filter((e) => e.title.includes('SAT 数学'));
    expect(sat.length).toBe(4);
    for (const e of sat) {
      expect(new Date(e.start).getDay()).toBe(4);
      expect(new Date(e.start).getHours()).toBe(19);
    }
    const block = parsed.find((e) => e.title.includes('背 SAT 单词'))!;
    expect(new Date(block.start)).toEqual(start);
    const raw = Object.values(ical.sync.parseICS(out)).find((c: any) => c.type === 'VEVENT' && String(c.summary).includes('背 SAT')) as any;
    expect(raw.alarms?.length ?? Object.values(raw).filter((v: any) => v?.type === 'VALARM').length).toBeGreaterThan(0);
  });
});
