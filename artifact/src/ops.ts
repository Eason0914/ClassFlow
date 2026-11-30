// Every user-driven mutation of a notebook, as plain data. The artifact applies these in the page;
// the local server applies the very same functions behind POST /api/op, so both builds behave identically.
import type { AppData, CalEvent, ExternalCourse, Mood, Subscription, Target } from './model.ts';
import { emptyData } from './model.ts';
import { clone, completeTask, logPartial, replan } from './engine.ts';
import { defaultTarget } from '../../server/subjects.ts';
import { addDays, startOfDay, uid } from '../../server/time.ts';
import type { AppSettings } from './model.ts';
import type { SubjectDef } from '../../shared/types.ts';

export type Op =
  | { t: 'complete'; taskId: string; actualMin?: number | null; mood?: Mood | null; source?: 'timer' | 'manual' }
  | { t: 'partial'; taskId: string; minutes: number; mood: Mood | null }
  | { t: 'moveBlock'; blockId: string; start: string; end: string }
  | { t: 'lockBlock'; blockId: string; locked: boolean }
  | { t: 'deleteTask'; taskId: string }
  | { t: 'deleteEvent'; eventId: string }
  | { t: 'addCourse'; course: ExternalCourse }
  | { t: 'removeCourse'; id: string }
  | { t: 'settings'; settings: AppSettings }
  | { t: 'sound'; on: boolean }
  | { t: 'target'; target: Target }
  | { t: 'addGrade'; subject: string; score: number; max: number; note: string }
  | { t: 'removeSub'; id: string }
  | { t: 'importIcs'; name: string; kind: Subscription['kind']; text: string }
  | { t: 'resyncDemo' }
  | { t: 'resetDemo' }
  | { t: 'wipe' };

export type ParseFn = (text: string, sub: Pick<Subscription, 'id' | 'kind'>, subjects: SubjectDef[], from: Date, to: Date) => CalEvent[];

export interface OpEnv {
  now: Date;
  parse: ParseFn;
  demo: (now: Date) => AppData;
  demoText: (url: string, now: Date) => string | null;
}

export interface OpResult {
  data: AppData;
  error?: string;
  message?: string;
}

export const WINDOW_FROM = -56;
export const WINDOW_TO = 70;

export function windowOf(now: Date) {
  return { from: addDays(startOfDay(now), WINDOW_FROM), to: addDays(startOfDay(now), WINDOW_TO) };
}

/** Re-expand demo:// feeds relative to today (the demo's stand-in for a scheduled subscription refresh). */
export function resyncDemoSubs(d: AppData, env: OpEnv): AppData {
  const { from, to } = windowOf(env.now);
  for (const s of d.subscriptions) {
    if (!s.url.startsWith('demo://')) continue;
    const text = env.demoText(s.url, env.now);
    if (!text) continue;
    const evs = env.parse(text, s, d.settings.subjects, from, to);
    d.events = d.events.filter((e) => e.source !== s.id).concat(evs);
    s.eventCount = evs.length;
    s.lastSync = env.now.toISOString();
    s.lastError = null;
  }
  return d;
}

export function applyOp(cur: AppData, op: Op, env: OpEnv): OpResult {
  const now = env.now;
  const d = clone(cur);
  const re = (x: AppData) => replan(x, now);
  switch (op.t) {
    case 'complete':
      return { data: completeTask(d, op.taskId, now, op.actualMin ?? null, op.mood ?? null, op.source ?? 'manual') };
    case 'partial':
      return { data: logPartial(d, op.taskId, now, op.minutes, op.mood), message: `记了 ${op.minutes} 分钟，剩下的已重新排进日程` };
    case 'moveBlock': {
      const b = d.blocks.find((x) => x.id === op.blockId);
      if (!b) return { data: cur, error: '这个时间块已经不在了' };
      b.start = op.start;
      b.end = op.end;
      b.locked = true;
      b.reason = `你手动放在这里并锁定 · ${b.reason.split(' · ').slice(-1)[0]}`;
      return { data: re(d), message: '已改时间并锁定，其余任务已自动让开' };
    }
    case 'lockBlock': {
      const b = d.blocks.find((x) => x.id === op.blockId);
      if (!b) return { data: cur, error: '这个时间块已经不在了' };
      b.locked = op.locked;
      return { data: re(d), message: op.locked ? '已锁定，重排时不会动它' : '已解锁，交给排程重新安排' };
    }
    case 'deleteTask':
      d.tasks = d.tasks.filter((t) => t.id !== op.taskId);
      d.blocks = d.blocks.filter((b) => b.taskId !== op.taskId);
      return { data: re(d) };
    case 'deleteEvent':
      d.events = d.events.filter((e) => e.id !== op.eventId);
      return { data: re(d) };
    case 'addCourse':
      d.courses.push(op.course);
      return { data: re(d), message: `已加入每周固定课「${op.course.title}」` };
    case 'removeCourse':
      d.courses = d.courses.filter((c) => c.id !== op.id);
      return { data: re(d) };
    case 'settings':
      d.settings = op.settings;
      return { data: re(d) };
    case 'sound':
      d.settings.sound = op.on;
      return { data: d };
    case 'target':
      d.targets = d.targets.filter((x) => x.subject !== op.target.subject).concat(op.target);
      return { data: re(d), message: `${op.target.subject} 目标分改为 ${op.target.target}` };
    case 'addGrade': {
      const scale = op.max === 7 ? 'ib' : op.max === 1600 ? 'sat' : 'percent';
      d.grades.push({ id: uid('g_'), subject: op.subject, score: op.score, max: op.max, scale, date: now.toISOString(), note: op.note, source: 'manual' });
      if (!d.targets.some((t) => t.subject === op.subject)) d.targets.push({ subject: op.subject, target: defaultTarget(scale), scale });
      return { data: re(d) };
    }
    case 'removeSub':
      d.subscriptions = d.subscriptions.filter((s) => s.id !== op.id);
      d.events = d.events.filter((e) => e.source !== op.id);
      return { data: re(d) };
    case 'importIcs': {
      const sub: Subscription = { id: uid('sub_'), name: op.name, url: `upload://${op.name}`, kind: op.kind, lastSync: now.toISOString(), lastError: null, eventCount: 0 };
      try {
        const { from, to } = windowOf(now);
        const evs = env.parse(op.text, sub, d.settings.subjects, from, to);
        if (!evs.length) return { data: cur, error: '文件里没有落在近 8 周 ~ 未来 10 周之内的事件' };
        sub.eventCount = evs.length;
        d.subscriptions.push(sub);
        d.events.push(...evs);
        return { data: re(d), message: `已导入 ${evs.length} 个事件` };
      } catch (e: any) {
        return { data: cur, error: e?.message ?? '解析失败' };
      }
    }
    case 'resyncDemo':
      return { data: re(resyncDemoSubs(d, env)), message: '演示订阅已同步' };
    case 'resetDemo': {
      const fresh = env.demo(now);
      fresh.settings = { ...fresh.settings, wechat: cur.settings.wechat, sound: cur.settings.sound };
      return { data: fresh, message: '已换成一本新的演示周报' };
    }
    case 'wipe': {
      const e = emptyData();
      e.settings = { ...cur.settings };
      return { data: e, message: '已清空，去「课表订阅」接入你的 ManageBac 日历吧' };
    }
  }
}
