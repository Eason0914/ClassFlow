// Deterministic constraint scheduler. The LLM never produces timestamps for blocks —
// everything here is computed from busy intervals, so blocks can never overlap classes.
import type { CalEvent, DeadlineSource, Load, Priority, Settings, WeakSubject } from '../shared/types.ts';
import { addDays, atTime, ceilTo, DAY, fmtHM, fmtNice, hmToMin, MIN, startOfDay, WEEKDAY_ZH } from './time.ts';
import { dueTime } from './due.ts';

export interface Interval {
  start: number; // epoch ms
  end: number;
  label?: string;
}

export type Routine = Pick<Settings, 'sleepStart' | 'wakeTime' | 'lunch' | 'dinner' | 'bufferMin' | 'golden'>;

export interface PlanTask {
  id: string;
  title: string;
  subject: string | null;
  remainingMin: number; // estimate − progress (before calibration)
  explicitDeadline: Date | null;
  load: Load;
  splittable: boolean;
  notBefore: Date | null;
}

export interface LockedBlock {
  taskId: string;
  start: number;
  end: number;
}

export interface PlanInput {
  now: Date;
  horizonDays: number;
  routine: Routine;
  classes: CalEvent[]; // school timetable + external courses + one-off courses
  deadlines: CalEvent[]; // ManageBac DDL milestones
  tasks: PlanTask[];
  locked: LockedBlock[];
  weak: WeakSubject[];
  calibration: Record<string, number>;
}

export interface PlannedBlock {
  taskId: string;
  start: Date;
  end: Date;
  part: number;
  parts: number;
  reason: string;
}

export interface TaskPlan {
  deadline: Date;
  deadlineSource: DeadlineSource;
  deadlineNote: string;
  score: number;
  priority: Priority;
  reasons: string[];
  plannedMin: number;
  unscheduledMin: number;
}

export interface PlanResult {
  blocks: PlannedBlock[];
  plans: Map<string, TaskPlan>;
  busy: Interval[];
}

export const MAX_CHUNK = 90;
export const MIN_CHUNK = 25;
const REST_AFTER = 10; // breathing room after each block
const STEP = 5 * MIN;

// ---------------------------------------------------------------- intervals
export function mergeIntervals(list: Interval[]): Interval[] {
  const s = [...list].filter((i) => i.end > i.start).sort((a, b) => a.start - b.start);
  const out: Interval[] = [];
  for (const i of s) {
    const last = out[out.length - 1];
    if (last && i.start <= last.end) last.end = Math.max(last.end, i.end);
    else out.push({ ...i });
  }
  return out;
}

export function subtract(free: Interval[], cut: Interval): Interval[] {
  const out: Interval[] = [];
  for (const f of free) {
    if (cut.end <= f.start || cut.start >= f.end) {
      out.push(f);
      continue;
    }
    if (cut.start > f.start) out.push({ start: f.start, end: cut.start });
    if (cut.end < f.end) out.push({ start: cut.end, end: f.end });
  }
  return out;
}

export function overlaps(a: { start: number; end: number }, b: { start: number; end: number }): boolean {
  return a.start < b.end && b.start < a.end;
}

/** All time the student can NOT use: classes ± buffer, sleep, meals, locked blocks. */
export function buildBusy(input: Pick<PlanInput, 'now' | 'horizonDays' | 'routine' | 'classes' | 'locked'>): Interval[] {
  const { routine } = input;
  const busy: Interval[] = [];
  const buf = routine.bufferMin * MIN;
  for (const c of input.classes) {
    if (c.allDay) continue;
    busy.push({ start: new Date(c.start).getTime() - buf, end: new Date(c.end).getTime() + buf, label: c.title });
  }
  const day0 = startOfDay(addDays(input.now, -1));
  const sleepCrossesMidnight = hmToMin(routine.sleepStart) > hmToMin(routine.wakeTime);
  for (let i = 0; i <= input.horizonDays + 1; i++) {
    const d = addDays(day0, i);
    if (sleepCrossesMidnight) {
      busy.push({ start: atTime(d, routine.sleepStart).getTime(), end: atTime(addDays(d, 1), routine.wakeTime).getTime(), label: '睡眠' });
    } else {
      busy.push({ start: atTime(d, routine.sleepStart).getTime(), end: atTime(d, routine.wakeTime).getTime(), label: '睡眠' });
    }
    busy.push({ start: atTime(d, routine.lunch.start).getTime(), end: atTime(d, routine.lunch.end).getTime(), label: '午饭' });
    busy.push({ start: atTime(d, routine.dinner.start).getTime(), end: atTime(d, routine.dinner.end).getTime(), label: '晚饭' });
  }
  for (const l of input.locked) busy.push({ start: l.start, end: l.end, label: '锁定' });
  return busy;
}

export function freeSlots(busy: Interval[], from: Date, to: Date, minLen = MIN_CHUNK): Interval[] {
  let free: Interval[] = [{ start: ceilTo(from, 5).getTime(), end: to.getTime() }];
  for (const b of mergeIntervals(busy)) free = subtract(free, b);
  return free.filter((f) => f.end - f.start >= minLen * MIN);
}

function goldenWindows(routine: Routine, from: Date, days: number): Interval[] {
  const out: Interval[] = [];
  for (let i = -1; i <= days + 1; i++) {
    const d = addDays(startOfDay(from), i);
    const wk = d.getDay() === 0 || d.getDay() === 6;
    for (const g of wk ? routine.golden.weekend : routine.golden.weekday) out.push({ start: atTime(d, g.start).getTime(), end: atTime(d, g.end).getTime() });
  }
  return out;
}

// ---------------------------------------------------------------- deadlines
const tokenize = (s: string) =>
  s
    .toLowerCase()
    .split(/[^a-z0-9一-龥]+/)
    .flatMap((w) => (/[一-龥]/.test(w) ? (w.match(/[一-龥]{2}/g) ?? []) : [w]))
    .filter((w) => w.length >= 2);

export function resolveDeadline(
  task: Pick<PlanTask, 'title' | 'subject' | 'explicitDeadline' | 'remainingMin'>,
  deadlines: CalEvent[],
  classes: CalEvent[],
  now: Date,
): { deadline: Date; source: DeadlineSource; note: string; ddlType?: 'assignment' | 'exam' | null } {
  if (task.explicitDeadline) return { deadline: task.explicitDeadline, source: 'explicit', note: `你指定的截止 ${fmtNice(task.explicitDeadline, now)}` };
  const soon = now.getTime() + 30 * MIN;
  if (task.subject) {
    // 1) ManageBac DDL of the same subject (keyword overlap wins, else the soonest within 10 days)
    const words = new Set(tokenize(task.title));
    const cands = deadlines
      .filter((d) => d.subject === task.subject && dueTime(d).getTime() > soon && dueTime(d).getTime() < now.getTime() + 10 * DAY)
      .map((d) => ({ d, overlap: tokenize(d.title).filter((w) => words.has(w)).length }))
      .sort((a, b) => b.overlap - a.overlap || dueTime(a.d).getTime() - dueTime(b.d).getTime());
    if (cands.length) {
      const d = cands[0].d;
      const due = dueTime(d);
      return { deadline: due, source: 'managebac', note: `匹配 ManageBac DDL「${d.title}」${fmtNice(due, now)}`, ddlType: d.ddlType };
    }
    // 2) 15 min before the next class of that subject that leaves enough room
    const need = now.getTime() + task.remainingMin * 1.2 * MIN + 30 * MIN;
    const next = classes
      .filter((c) => c.subject === task.subject && !c.allDay && new Date(c.start).getTime() - 15 * MIN >= need)
      .sort((a, b) => a.start.localeCompare(b.start))[0];
    if (next) {
      const s = new Date(next.start);
      return { deadline: new Date(s.getTime() - 15 * MIN), source: 'next-class', note: `没写截止 → 挂钩下一节「${next.title}」${WEEKDAY_ZH[s.getDay()]} ${fmtHM(s)} 开课前 15 分钟` };
    }
  }
  const d = atTime(addDays(now, 7), '21:00');
  return { deadline: d, source: 'default', note: '没写截止也无对应课程 → 默认一周内完成' };
}

// ---------------------------------------------------------------- scoring
export function priorityOf(score: number): Priority {
  return score >= 70 ? 'P0' : score >= 50 ? 'P1' : score >= 30 ? 'P2' : 'P3';
}

export function scoreTask(args: {
  now: Date;
  deadline: Date;
  source: DeadlineSource;
  ddlType?: 'assignment' | 'exam' | null;
  plannedMin: number;
  freeBeforeMin: number;
  weak?: WeakSubject;
}): { score: number; parts: { label: string; value: number }[]; slackMin: number } {
  const slackMin = args.freeBeforeMin - args.plannedMin;
  const urgency = slackMin <= 0 ? 55 : 55 * Math.exp(-slackMin / 480);
  const hoursLeft = (args.deadline.getTime() - args.now.getTime()) / 3_600_000;
  const nearness = hoursLeft < 24 ? 12 : hoursLeft < 72 ? 6 : 0;
  const sourceW = args.source === 'managebac' ? (args.ddlType === 'exam' ? 16 : 12) : args.source === 'next-class' ? 10 : args.source === 'explicit' ? 8 : 0;
  const workload = Math.min(10, args.plannedMin / 24);
  const weak = args.weak?.boost ?? 0;
  const parts = [
    { label: '余裕', value: urgency },
    { label: '临近', value: nearness },
    { label: '来源', value: sourceW },
    { label: '工时', value: workload },
    { label: '弱科', value: weak },
  ];
  const score = Math.max(0, Math.min(100, Math.round(parts.reduce((s, p) => s + p.value, 0))));
  return { score, parts, slackMin };
}

export function splitChunks(total: number, splittable: boolean): number[] {
  const t = Math.max(5, Math.round(total / 5) * 5);
  if (!splittable || t <= MAX_CHUNK) return [t];
  const n = Math.ceil(t / MAX_CHUNK);
  const base = Math.floor(t / n / 5) * 5;
  const chunks = Array(n).fill(base);
  let rest = t - base * n;
  for (let i = 0; rest > 0; i = (i + 1) % n, rest -= 5) chunks[i] += 5;
  return chunks;
}

function minutesIn(slots: Interval[], from: number, to: number): number {
  let m = 0;
  for (const s of slots) {
    const a = Math.max(s.start, from);
    const b = Math.min(s.end, to);
    if (b > a) m += (b - a) / MIN;
  }
  return m;
}

const fmtRange = (s: Date, e: Date, now: Date) => `${fmtNice(s, now)}–${fmtHM(e)}`;

// ---------------------------------------------------------------- main
export function schedule(input: PlanInput): PlanResult {
  const now = input.now;
  const horizonEnd = addDays(startOfDay(now), input.horizonDays);
  const busy = buildBusy(input);
  let free = freeSlots(busy, now, horizonEnd, 15);
  const golden = goldenWindows(input.routine, now, input.horizonDays);
  const weakMap = new Map(input.weak.map((w) => [w.subject, w]));

  // ---- resolve + score
  const prepared = input.tasks.map((t) => {
    const cal = (t.subject && input.calibration[t.subject]) || input.calibration['*'] || 1;
    const lockedMin = input.locked.filter((l) => l.taskId === t.id && l.end > now.getTime()).reduce((s, l) => s + (l.end - l.start) / MIN, 0);
    const plannedMin = Math.max(0, Math.round((t.remainingMin * cal - lockedMin) / 5) * 5);
    const dl = resolveDeadline({ ...t, remainingMin: plannedMin }, input.deadlines, input.classes, now);
    const start = Math.max(now.getTime(), t.notBefore?.getTime() ?? 0);
    const freeBeforeMin = minutesIn(free, start, dl.deadline.getTime());
    const ddlType = dl.ddlType ?? null;
    const weak = t.subject ? weakMap.get(t.subject) : undefined;
    const sc = scoreTask({ now, deadline: dl.deadline, source: dl.source, ddlType, plannedMin, freeBeforeMin, weak });
    const reasons: string[] = [dl.note];
    reasons.push(sc.slackMin <= 0 ? `⚠️ 截止前空闲只有 ${Math.round(freeBeforeMin)} 分钟，不够用` : `截止前约 ${(freeBeforeMin / 60).toFixed(1)}h 空闲，余裕 ${(sc.slackMin / 60).toFixed(1)}h`);
    if (weak) reasons.push(`${t.subject} 最近 ${weak.latest}${weak.max === 1600 ? '' : '/' + weak.max} 低于目标 ${weak.target} → 弱科提权 +${weak.boost}`);
    if (Math.abs(cal - 1) >= 0.05) reasons.push(`按你过往实际耗时校准 ×${cal.toFixed(2)}（预估 ${Math.round(t.remainingMin)}→${plannedMin} 分钟）`);
    if (t.load === 'high') reasons.push('高认知负荷 → 优先放进黄金专注时段');
    if (t.load === 'low') reasons.push('轻量任务 → 用碎片空档填补，把黄金时段留给难题');
    if (t.splittable && plannedMin > MAX_CHUNK) reasons.push(`超过 ${MAX_CHUNK} 分钟 → 拆成 ${splitChunks(plannedMin, true).length} 段跨天推进`);
    if (t.notBefore && t.notBefore > now) reasons.push(`你要求 ${fmtNice(t.notBefore, now)} 之后再做`);
    const score = sc.score;
    return { t, plannedMin, dl, score, priority: priorityOf(score), reasons, startAfter: start };
  });

  prepared.sort((a, b) => b.score - a.score || a.dl.deadline.getTime() - b.dl.deadline.getTime());

  const blocks: PlannedBlock[] = [];
  const plans = new Map<string, TaskPlan>();
  const earlyWeight: Record<Priority, number> = { P0: 3, P1: 1.5, P2: 0.8, P3: 0.4 };

  for (const p of prepared) {
    const { t } = p;
    const chunks = splitChunks(p.plannedMin, t.splittable);
    const usedDays = new Set(input.locked.filter((l) => l.taskId === t.id).map((l) => startOfDay(new Date(l.start)).getTime()));
    let cursor = p.startAfter;
    let unscheduled = 0;
    const placed: PlannedBlock[] = [];
    const queue = p.plannedMin > 0 ? [...chunks] : [];
    while (queue.length) {
      const len = queue.shift()!;
      const best = pickSlot({ free, len, cursor, deadline: p.dl.deadline.getTime(), load: t.load, golden, usedDays, multi: chunks.length > 1, w: earlyWeight[p.priority], now: now.getTime() });
      if (!best) {
        if (t.splittable && len >= MIN_CHUNK * 2) {
          const half = Math.round(len / 2 / 5) * 5;
          queue.unshift(half, len - half);
          continue;
        }
        unscheduled += len;
        continue;
      }
      const s = new Date(best.start);
      const e = new Date(best.start + len * MIN);
      placed.push({ taskId: t.id, start: s, end: e, part: 0, parts: 0, reason: best.why });
      free = subtract(free, { start: best.start, end: best.start + (len + REST_AFTER) * MIN }).filter((f) => f.end - f.start >= 15 * MIN);
      usedDays.add(startOfDay(s).getTime());
      cursor = e.getTime() + REST_AFTER * MIN;
    }
    placed.sort((a, b) => a.start.getTime() - b.start.getTime());
    placed.forEach((b, i) => {
      b.part = i + 1;
      b.parts = placed.length;
      const head = placed.length > 1 ? `第 ${i + 1}/${placed.length} 段 · ` : '';
      const late = b.end.getTime() > p.dl.deadline.getTime() ? ' · ⚠️ 截止前已排不下，只能先排在截止后' : '';
      b.reason = `${head}${fmtRange(b.start, b.end, now)} · ${b.reason}${late}`;
    });
    blocks.push(...placed);
    if (unscheduled > 0) p.reasons.push(`⚠️ 还有 ${unscheduled} 分钟在 ${input.horizonDays} 天内找不到空档`);
    plans.set(t.id, {
      deadline: p.dl.deadline,
      deadlineSource: p.dl.source,
      deadlineNote: p.dl.note,
      score: p.score,
      priority: p.priority,
      reasons: p.reasons,
      plannedMin: p.plannedMin,
      unscheduledMin: unscheduled,
    });
  }
  return { blocks, plans, busy };
}

function pickSlot(a: {
  free: Interval[];
  len: number;
  cursor: number;
  deadline: number;
  load: Load;
  golden: Interval[];
  usedDays: Set<number>;
  multi: boolean;
  w: number;
  now: number;
}): { start: number; why: string } | null {
  const need = a.len * MIN;
  let best: { start: number; score: number; why: string } | null = null;
  for (const f of a.free) {
    const lo = Math.max(f.start, a.cursor);
    if (f.end - lo < need) continue;
    const latest = f.end - need;
    const cands = new Set<number>([lo]);
    for (let x = lo + 60 * MIN; x <= latest && cands.size < 8; x += 60 * MIN) cands.add(x);
    for (const g of a.golden) if (g.end > lo && g.start < f.end) cands.add(Math.min(latest, Math.max(lo, g.start)));
    if (a.deadline > lo && a.deadline - need <= latest) cands.add(Math.max(lo, a.deadline - need));
    for (const raw of cands) {
      const start = Math.ceil(raw / STEP) * STEP;
      if (start + need > f.end) continue;
      const end = start + need;
      const gOverlap = a.golden.reduce((s, g) => s + Math.max(0, Math.min(g.end, end) - Math.max(g.start, start)), 0) / need;
      const hrs = (start - a.now) / 3_600_000;
      const d = new Date(start);
      const hour = d.getHours() + d.getMinutes() / 60;
      let score = end <= a.deadline ? 1000 : -hrs; // must finish before the deadline whenever possible
      score -= hrs * a.w;
      const whys: string[] = [];
      if (a.load === 'high') {
        score += gOverlap * 14;
        if (gOverlap > 0.5) whys.push('落在黄金专注时段');
        if (hour >= 22) score -= 8;
      } else if (a.load === 'low') {
        score -= gOverlap * 6;
        if (f.end - f.start - need < 40 * MIN) {
          score += 5;
          whys.push('刚好填满一段碎片空档');
        }
      } else {
        score += gOverlap * 4;
        if (f.end - f.start - need < 40 * MIN) score += 2;
      }
      if (a.multi && a.usedDays.has(startOfDay(d).getTime())) score -= 25;
      if (!whys.length) whys.push(hrs < 6 ? '最早可用的空闲时段' : '避开课程/作息后的空档');
      if (!best || score > best.score) best = { start, score, why: whys.join('，') };
    }
  }
  return best ? { start: best.start, why: best.why } : null;
}
