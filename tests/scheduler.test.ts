import { describe, expect, it } from 'vitest';
import { demo, MON, overlapsWithClasses } from './helpers.ts';
import { fixDeadline, newTask, replan } from '../artifact/src/engine.ts';
import { splitChunks, schedule, buildBusy, freeSlots } from '../server/scheduler.ts';
import { hmToMin } from '../server/time.ts';

describe('deterministic scheduler', () => {
  it('never places a block on a class (incl. 15-min buffer), on sleep, or on another block', () => {
    const d = demo();
    expect(d.blocks.filter((b) => !b.locked).length).toBeGreaterThan(8);
    expect(overlapsWithClasses(d)).toEqual([]);
    const sorted = [...d.blocks].sort((a, b) => a.start.localeCompare(b.start));
    for (let i = 1; i < sorted.length; i++) expect(+new Date(sorted[i].start)).toBeGreaterThanOrEqual(+new Date(sorted[i - 1].end));
    for (const b of d.blocks.filter((x) => !x.locked)) {
      const s = new Date(b.start);
      const e = new Date(b.end);
      const sm = s.getHours() * 60 + s.getMinutes();
      const em = e.getHours() * 60 + e.getMinutes() || 24 * 60;
      expect(sm).toBeGreaterThanOrEqual(hmToMin(d.settings.wakeTime));
      expect(em).toBeLessThanOrEqual(hmToMin(d.settings.sleepStart));
    }
  });

  it('hooks a task without a deadline to 15 minutes before the next SAT class', () => {
    const d = demo();
    const t = d.tasks.find((x) => x.title.startsWith('SAT 阅读套题'))!;
    expect(t.deadlineSource).toBe('next-class');
    // next SAT class after Mon 12:40 is Wed 18:50 → deadline Wed 18:35
    expect(new Date(t.deadline!)).toEqual(new Date(2026, 11, 2, 18, 35));
    const bs = d.blocks.filter((b) => b.taskId === t.id);
    expect(bs.length).toBe(1);
    expect(+new Date(bs[0].end)).toBeLessThanOrEqual(+new Date(t.deadline!));
  });

  it('matches a ManageBac DDL of the same subject before falling back to classes', () => {
    const d = demo();
    const t = d.tasks.find((x) => x.title.startsWith('Physics IA'))!;
    expect(t.deadlineSource).toBe('managebac');
    expect(t.deadlineNote).toContain('IA Draft');
  });

  it('splits tasks longer than 90 minutes into chunks spread across days', () => {
    expect(splitChunks(240, true)).toEqual([80, 80, 80]);
    expect(splitChunks(240, false)).toEqual([240]);
    expect(splitChunks(60, true)).toEqual([60]);
    const d = demo();
    const t = d.tasks.find((x) => x.title.startsWith('Physics IA'))!;
    const bs = d.blocks.filter((b) => b.taskId === t.id);
    expect(bs.length).toBeGreaterThanOrEqual(3);
    for (const b of bs) expect((+new Date(b.end) - +new Date(b.start)) / 60000).toBeLessThanOrEqual(90);
    expect(new Set(bs.map((b) => new Date(b.start).toDateString())).size).toBeGreaterThanOrEqual(3);
    expect(bs.every((b) => b.parts === bs.length)).toBe(true);
  });

  it('puts high-load work into golden hours when there is room', () => {
    const now = MON();
    const d = demo(now);
    d.tasks = d.tasks.filter((t) => t.status === 'done');
    d.blocks = d.blocks.filter((b) => b.locked);
    d.tasks.push(newTask({ title: 'Math 证明题', subject: 'Math AA HL', estimateMin: 60, load: 'high', splittable: false, explicitDeadline: new Date(2026, 11, 3, 22, 0).toISOString() }));
    const out = replan(d, now);
    const b = out.blocks.find((x) => !x.locked)!;
    const s = new Date(b.start);
    expect(s.getHours() * 60 + s.getMinutes()).toBeGreaterThanOrEqual(19 * 60 + 30);
    expect(b.reason).toContain('黄金专注时段');
  });

  it('moves a "tonight" deadline that has already passed to the next morning', () => {
    const s = demo().settings;
    const late = new Date(2026, 10, 30, 23, 40);
    const r = fixDeadline(new Date(2026, 10, 30, 23, 0), 30, late, s, true);
    expect(r.deadline!.getDate()).toBe(1);
    expect(r.deadline!.getHours()).toBeLessThan(12);
    expect(r.note).toContain('明早');
    // still early evening → keep tonight
    const ok = fixDeadline(new Date(2026, 10, 30, 23, 0), 30, new Date(2026, 10, 30, 20, 0), s, true);
    expect(ok.deadline!.getDate()).toBe(30);
  });

  it('builds busy time from classes, meals and sleep', () => {
    const d = demo();
    const now = MON();
    const busy = buildBusy({ now, horizonDays: 2, routine: d.settings, classes: [], locked: [] });
    const free = freeSlots(busy, now, new Date(2026, 11, 1, 23, 59));
    for (const f of free) expect(new Date(f.start).getHours()).toBeGreaterThanOrEqual(7);
    expect(schedule).toBeTypeOf('function');
  });
});
