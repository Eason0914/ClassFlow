// In-browser ClassFlow engine: the same deterministic scheduler + rules parser as the server build,
// operating on one AppData object. The LLM only ever returns intents, never block timestamps.
import type { ExternalCourse, Intent, Task, WeakSubject } from '../../shared/types.ts';
import { schedule, overlaps, type PlanTask } from '../../server/scheduler.ts';
import { parseRules, guessEstimate, guessLoad } from '../../server/nlp/rules.ts';
import { dueTime } from '../../server/due.ts';
import { calibration, defaultTarget, ensureSubjectsForNames, fmtScore, inferScale, matchSubject, scaleMax, subjectDef, weakSubjects } from '../../server/subjects.ts';
import { addDays, atTime, DAY, fmtDate, fmtDuration, fmtHM, fmtNice, hmToMin, MIN, parseLocal, startOfDay, uid, WEEKDAY_ZH } from '../../server/time.ts';
import { expandCourses } from '../../server/courses.ts';
import { monthKey, type AppData, type CalEvent, type Mood } from './model.ts';

export const HORIZON_DAYS = 21;

export function clone<T>(x: T): T {
  return JSON.parse(JSON.stringify(x));
}

// ---------------------------------------------------------------- calendar views
export function classesIn(d: AppData, from: Date, to: Date): CalEvent[] {
  const school = d.events.filter((e) => e.kind === 'class' && new Date(e.end) >= from && new Date(e.start) <= to);
  return [...school, ...expandCourses(d.courses, from, to)].sort((a, b) => a.start.localeCompare(b.start));
}

export function deadlinesIn(d: AppData, from: Date, to: Date): CalEvent[] {
  return d.events.filter((e) => e.kind === 'deadline' && new Date(e.end) >= from && new Date(e.start) <= to);
}

export function weakOf(d: AppData): WeakSubject[] {
  return weakSubjects(d.grades, d.targets);
}

// ---------------------------------------------------------------- planning
export function replan(d: AppData, now = new Date()): AppData {
  const from = addDays(startOfDay(now), -1);
  const to = addDays(startOfDay(now), HORIZON_DAYS + 1);
  const pending = d.tasks.filter((t) => t.status === 'pending');
  const pendingIds = new Set(pending.map((t) => t.id));
  const locked = d.blocks.filter((b) => b.locked && pendingIds.has(b.taskId));
  const result = schedule({
    now,
    horizonDays: HORIZON_DAYS,
    routine: d.settings,
    classes: classesIn(d, from, to),
    deadlines: deadlinesIn(d, from, to),
    tasks: pending.map<PlanTask>((t) => ({
      id: t.id,
      title: t.title,
      subject: t.subject,
      remainingMin: Math.max(0, t.estimateMin - t.progressMin),
      explicitDeadline: t.explicitDeadline ? new Date(t.explicitDeadline) : null,
      load: t.load,
      splittable: t.splittable,
      notBefore: t.notBefore ? new Date(t.notBefore) : null,
    })),
    locked: locked.map((b) => ({ taskId: b.taskId, start: +new Date(b.start), end: +new Date(b.end) })),
    weak: weakOf(d),
    calibration: calibration(d.logs),
  });
  // keep: locked blocks, and blocks of finished tasks (history); recompute the rest
  const keep = d.blocks.filter((b) => b.locked || !pendingIds.has(b.taskId));
  const fresh = result.blocks.map((b) => ({ id: uid('b_'), taskId: b.taskId, start: b.start.toISOString(), end: b.end.toISOString(), locked: false, part: b.part, parts: b.parts, reason: b.reason }));
  // stable ids: reuse an old id when a block kept exactly the same slot (so it doesn't re-animate)
  const old = new Map(d.blocks.filter((b) => !b.locked).map((b) => [`${b.taskId}|${b.start}|${b.end}`, b.id]));
  for (const f of fresh) f.id = old.get(`${f.taskId}|${f.start}|${f.end}`) ?? f.id;
  d.blocks = [...keep, ...fresh].sort((a, b) => a.start.localeCompare(b.start));
  d.tasks = d.tasks.map((t) => {
    const p = result.plans.get(t.id);
    if (!p) return t;
    return { ...t, deadline: p.deadline.toISOString(), deadlineSource: p.deadlineSource, deadlineNote: p.deadlineNote, score: p.score, priority: p.priority, reasons: p.reasons, unscheduledMin: p.unscheduledMin };
  });
  return d;
}

export function newTask(p: Partial<Task> & { title: string }): Task {
  return {
    id: uid('t_'),
    subject: null,
    estimateMin: 45,
    progressMin: 0,
    deadline: null,
    explicitDeadline: null,
    deadlineSource: 'default',
    deadlineNote: '',
    load: 'medium',
    splittable: true,
    status: 'pending',
    notBefore: null,
    createdAt: new Date().toISOString(),
    completedAt: null,
    actualMin: null,
    priority: 'P2',
    score: 0,
    reasons: [],
    unscheduledMin: 0,
    ...p,
  };
}

/** "今晚背 30 分钟单词" sent at 23:40 must not get a deadline in the past → next morning. */
export function fixDeadline(dl: Date | null, estMin: number, now: Date, s: AppData['settings'], tonight: boolean): { deadline: Date | null; note: string } {
  if (!dl) return { deadline: null, note: '' };
  const nowMin = now.getHours() * 60 + now.getMinutes();
  const earlyMorning = nowMin < hmToMin(s.wakeTime);
  let past = dl.getTime() < now.getTime() + (estMin + 10) * MIN;
  if (tonight && earlyMorning) past = true;
  if (tonight && !earlyMorning) {
    const sleep = atTime(startOfDay(now), s.sleepStart);
    if (now.getTime() + (estMin + 5) * MIN > sleep.getTime()) past = true;
  }
  if (!past) return { deadline: dl, note: '' };
  const day = earlyMorning ? startOfDay(now) : addDays(startOfDay(now), 1);
  const deadline = new Date(atTime(day, s.wakeTime).getTime() + Math.max(estMin + 60, 120) * MIN);
  return { deadline, note: `现在已 ${fmtHM(now)}，${tonight ? '今晚' : '原定时间'}来不及 → 顺延到${earlyMorning ? '今早' : '明早'} ${fmtHM(deadline)} 前` };
}

// ---------------------------------------------------------------- task matching
const grams = (s: string) => {
  const t = s.toLowerCase();
  const out = new Set<string>();
  for (const w of t.split(/[^a-z0-9一-龥]+/).filter(Boolean)) {
    if (/[一-龥]/.test(w)) for (let i = 0; i < w.length - 1; i++) out.add(w.slice(i, i + 2));
    else if (w.length >= 2) out.add(w);
  }
  return out;
};

function nextBlockStart(d: AppData, taskId: string, now: Date): number {
  const bs = d.blocks.filter((b) => b.taskId === taskId && +new Date(b.end) > now.getTime()).map((b) => +new Date(b.start));
  return bs.length ? Math.min(...bs) : Infinity;
}

export function findTask(d: AppData, target: string, now: Date): Task | null {
  const pending = d.tasks.filter((t) => t.status === 'pending');
  if (!pending.length) return null;
  const byId = pending.find((t) => t.id === target);
  if (byId) return byId;
  if (!target || target === 'first') return [...pending].sort((a, b) => nextBlockStart(d, a.id, now) - nextBlockStart(d, b.id, now) || b.score - a.score)[0];
  const tg = grams(target);
  const subj = matchSubject(target, d.settings.subjects);
  let best: { t: Task; s: number } | null = null;
  for (const t of pending) {
    const tt = grams(t.title);
    let s = 0;
    for (const g of tg) if (tt.has(g)) s += 1;
    if (subj && t.subject === subj) s += 1.5;
    if (s > 0 && (!best || s > best.s || (s === best.s && nextBlockStart(d, t.id, now) < nextBlockStart(d, best.t.id, now)))) best = { t, s };
  }
  return best?.t ?? null;
}

// ---------------------------------------------------------------- mutations used by UI + chat
export function completeTask(d: AppData, taskId: string, now: Date, actualMin: number | null, mood: Mood | null, source: 'timer' | 'chat' | 'manual'): AppData {
  const t = d.tasks.find((x) => x.id === taskId);
  if (!t || t.status === 'done') return d;
  const actual = Math.max(1, Math.round(actualMin ?? Math.max(5, t.estimateMin - t.progressMin)));
  t.status = 'done';
  t.completedAt = now.toISOString();
  t.actualMin = (t.actualMin ?? 0) + actual;
  d.logs.push({ id: uid('l_'), taskId: t.id, subject: t.subject, title: t.title, estimateMin: t.estimateMin, actualMin: t.progressMin + actual, date: now.toISOString(), mood, source });
  // release the future: blocks that haven't started yet disappear, so other tasks can move in
  d.blocks = d.blocks.filter((b) => b.taskId !== t.id || +new Date(b.start) <= now.getTime());
  if (!d.blocks.some((b) => b.taskId === t.id)) {
    const s = new Date(now.getTime() - actual * MIN);
    d.blocks.push({ id: uid('b_'), taskId: t.id, start: s.toISOString(), end: now.toISOString(), locked: true, part: 1, parts: 1, reason: '实际完成记录' });
  }
  return replan(d, now);
}

export function logPartial(d: AppData, taskId: string, now: Date, minutes: number, mood: Mood | null): AppData {
  const t = d.tasks.find((x) => x.id === taskId);
  if (!t) return d;
  t.progressMin = Math.min(t.estimateMin - 5, t.progressMin + minutes);
  d.logs.push({ id: uid('l_'), taskId: t.id, subject: t.subject, title: `${t.title}（部分）`, estimateMin: 0, actualMin: minutes, date: now.toISOString(), mood, source: 'timer' });
  return replan(d, now);
}

// ---------------------------------------------------------------- chat
export interface ChatDeps {
  now: Date;
  channel: 'app' | 'wechat';
  sender: string | null;
  ai?: (text: string, ctx: string) => Promise<{ intents: Intent[]; tokensIn: number; tokensOut: number; provider?: 'claude' | 'gemini' | 'openai' }>;
}

export interface ChatOutcome {
  data: AppData;
  reply: string;
  parser: 'claude' | 'gemini' | 'openai' | 'rules';
  intents: Intent[];
  note?: string;
}

export function aiContext(d: AppData, now: Date): string {
  const to = addDays(now, 7);
  const cls = classesIn(d, now, to);
  const bySubj = new Map<string, string[]>();
  for (const c of cls) {
    const k = c.subject ?? c.title;
    const s = new Date(c.start);
    const label = `${WEEKDAY_ZH[s.getDay()]}(${s.getMonth() + 1}/${s.getDate()})${fmtHM(s)}-${fmtHM(new Date(c.end))}`;
    const arr = bySubj.get(k) ?? [];
    if (!arr.includes(label)) arr.push(label);
    bySubj.set(k, arr);
  }
  const ddl = deadlinesIn(d, addDays(now, -2), addDays(now, 30))
    .slice(0, 30)
    .map((e) => {
      const dt = dueTime(e);
      return `[${e.id}] ${fmtDate(dt)} ${e.allDay ? '全天' : fmtHM(dt)} ${e.title} (${e.ddlType ?? 'ddl'}${e.subject ? `, subj=${e.subject}` : ''})`;
    });
  const tasks = d.tasks.filter((t) => t.status === 'pending').map((t) => `[${t.id}] ${t.title}${t.subject ? ` (${t.subject})` : ''}`);
  const subjects = d.settings.subjects.map((s) => `${s.name}=${s.aliases.slice(0, 3).join('/')}`);
  const wdOrder = (w: number) => (w === 0 ? 7 : w);
  const weekly = [...d.courses]
    .sort((a, b) => wdOrder(a.weekday) - wdOrder(b.weekday) || a.start.localeCompare(b.start))
    .slice(0, 60)
    .map((c) => `[${c.id}] ${WEEKDAY_ZH[c.weekday]} ${c.start}-${c.end} ${c.title} (subj=${c.subject}, ${c.kind === 'school' ? 'school' : 'external'}${c.location ? `, loc=${c.location}` : ''})`);
  return [
    `now: ${fmtNice(now)} ${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()} (${Intl.DateTimeFormat().resolvedOptions().timeZone}); sleep ${d.settings.sleepStart}-${d.settings.wakeTime}`,
    `subjects: ${subjects.join('; ')}`,
    ...(d.settings.periods?.length ? [`school periods: ${d.settings.periods.map((p, i) => `P${i + 1} ${p.start}-${p.end}`).join(', ')}`] : []),
    `weekly courses: ${weekly.join(' | ') || 'none'}`,
    `classes next 7d: ${[...bySubj].map(([k, v]) => `${k}: ${v.slice(0, 8).join(',')}`).join(' | ') || 'none'}`,
    `exams & DDLs: ${ddl.join(' | ') || 'none'}`,
    `pending tasks: ${tasks.slice(0, 15).join(' | ') || 'none'}`,
  ].join('\n');
}

export async function handleMessage(data: AppData, text: string, deps: ChatDeps): Promise<ChatOutcome> {
  const now = deps.now;
  let d = clone(data);
  d.messages.push({ id: uid('m_'), role: 'user', text, channel: deps.channel, sender: deps.sender, ts: now.toISOString(), parser: null });

  let intents: Intent[] = [];
  let parser: ChatOutcome['parser'] = 'rules';
  let note: string | undefined;
  if (d.usage.month !== monthKey(now)) d.usage = { month: monthKey(now), calls: 0, tokensIn: 0, tokensOut: 0 };
  const capHit = d.usage.calls >= d.settings.ai.monthlyCallCap;
  if (deps.ai && d.settings.ai.mode === 'claude' && !capHit) {
    try {
      const r = await deps.ai(text, aiContext(d, now));
      d.usage.calls += 1;
      d.usage.tokensIn += r.tokensIn;
      d.usage.tokensOut += r.tokensOut;
      intents = sanitizeIntents(r.intents);
      if (intents.length) parser = r.provider ?? 'claude';
      else note = 'AI 没解析出结构，已用本地规则';
    } catch (e: any) {
      note = `AI 暂不可用（${e?.code ?? 'error'}），已切到本地规则`;
    }
  } else if (capHit && d.settings.ai.mode === 'claude') note = '本月 AI 解析次数已到上限，使用本地规则';
  if (!intents.length) intents = parseRules(text, { now, settings: d.settings });

  const lines: string[] = [];
  const addedIds: { id: string; note: string }[] = [];
  for (const it of intents) {
    const r = applyIntent(d, it, now);
    d = r.data;
    if (r.line) lines.push(r.line);
    if (r.added) addedIds.push(r.added);
  }
  d = replan(d, now);
  for (const a of addedIds) lines.push(describeAdded(d, a.id, now, a.note));
  for (const it of intents) if (it.type === 'query') lines.push(answerQuery(d, it.scope, now));
  if (!lines.length) {
    const why = intents.find((i): i is Extract<Intent, { type: 'chat' }> => i.type === 'chat' && !!i.reply)?.reply;
    lines.push(why ? `${why}\n\n${HELP}` : HELP);
  }
  const reply = lines.join('\n');
  d.messages.push({ id: uid('m_'), role: 'assistant', text: reply, channel: deps.channel, sender: null, ts: new Date(now.getTime() + 1).toISOString(), parser });
  d.messages = d.messages.slice(-80);
  return { data: d, reply, parser, intents, note };
}

const HELP =
  '我能听懂这些：\n· 加任务「周五前写 AP 物理实验报告 2 小时」\n· 改课表「把周一上午的微积分改到 09:30-10:45」「删掉周五最后一节体育课」「这周三的化学课停课」\n· 加课「每周二 10:00-11:15 加一节 AP 化学校内课」「周六下午 2 点到 5 点加 SAT 模考课」\n· 完成 / 推迟「SAT 阅读刷完了，用了 70 分钟」「把最靠前的任务移到明天」\n· 报分 / 记考试「AP 物理测验拿了 94 分」「周五微积分月考」\n· 查询「今天有什么安排？」「什么最紧急？」';

export function sanitizeIntents(raw: unknown): Intent[] {
  if (!Array.isArray(raw)) return [];
  const out: Intent[] = [];
  for (const r of raw as any[]) {
    if (!r || typeof r !== 'object') continue;
    const s = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 120) : null);
    const sAllowEmpty = (v: unknown) => (typeof v === 'string' ? v.trim().slice(0, 120) : null);
    const n = (v: unknown) => (typeof v === 'number' && isFinite(v) ? v : typeof v === 'string' && v.trim() && isFinite(+v) ? +v : null);
    const wd = (v: unknown) => {
      const x = n(v);
      if (x == null || !Number.isInteger(x)) return null;
      if (x === 7) return 0;
      return x >= 0 && x <= 6 ? x : null;
    };
    const hm = (v: unknown) => {
      if (typeof v !== 'string') return null;
      const m = /^(\d{1,2})[:：](\d{2})$/.exec(v.trim());
      if (!m) return null;
      const hh = +m[1];
      const mm = +m[2];
      if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return null;
      return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
    };
    const kindOf = (v: unknown): 'school' | 'external' | null => (v === 'school' || v === 'external' ? v : null);
    switch (r.type) {
      case 'add_task':
        if (s(r.title)) out.push({ type: 'add_task', title: s(r.title)!, subject: s(r.subject), estimateMin: n(r.estimateMin), deadline: s(r.deadline), load: ['high', 'medium', 'low'].includes(r.load) ? r.load : null, splittable: typeof r.splittable === 'boolean' ? r.splittable : null, tonight: !!r.tonight });
        break;
      case 'complete':
        out.push({ type: 'complete', target: s(r.target) ?? 'first', actualMin: n(r.actualMin) });
        break;
      case 'postpone':
        out.push({ type: 'postpone', target: s(r.target) ?? 'first', until: s(r.until) });
        break;
      case 'add_course': {
        const st = hm(r.start);
        const en = hm(r.end);
        if (st && en)
          out.push({ type: 'add_course', title: s(r.title) ?? '校外课', subject: s(r.subject), recurring: !!r.recurring, weekday: wd(r.weekday), date: s(r.date), start: st, end: en, location: s(r.location), kind: kindOf(r.kind) });
        break;
      }
      case 'update_course': {
        const courseId = s(r.courseId);
        const matchTitle = s(r.matchTitle);
        const matchWeekday = wd(r.matchWeekday);
        const matchStart = hm(r.matchStart);
        if (courseId || matchTitle || matchWeekday != null || matchStart) {
          out.push({
            type: 'update_course',
            courseId,
            matchTitle,
            matchWeekday,
            matchStart,
            allMatching: !!r.allMatching,
            title: s(r.title),
            subject: s(r.subject),
            weekday: wd(r.weekday),
            start: hm(r.start),
            end: hm(r.end),
            location: sAllowEmpty(r.location),
            kind: kindOf(r.kind),
          });
        }
        break;
      }
      case 'delete_course': {
        const courseId = s(r.courseId);
        const matchTitle = s(r.matchTitle);
        const matchWeekday = wd(r.matchWeekday);
        const matchStart = hm(r.matchStart);
        const date = s(r.date);
        if (courseId || matchTitle || matchWeekday != null || matchStart || (date && /^\d{4}-\d{2}-\d{2}$/.test(date))) {
          out.push({
            type: 'delete_course',
            courseId,
            matchTitle,
            matchWeekday,
            matchStart,
            date: date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : null,
            allMatching: !!r.allMatching,
          });
        }
        break;
      }
      case 'delete_event': {
        const eventId = s(r.eventId);
        const matchTitle = s(r.matchTitle);
        const subject = s(r.subject);
        const date = s(r.date);
        const ddlType = r.ddlType === 'exam' || r.ddlType === 'assignment' ? r.ddlType : null;
        if (eventId || matchTitle || subject || ddlType || (date && /^\d{4}-\d{2}-\d{2}$/.test(date))) {
          out.push({
            type: 'delete_event',
            eventId,
            matchTitle,
            subject,
            date: date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : null,
            ddlType,
            allMatching: !!r.allMatching,
          });
        }
        break;
      }
      case 'delete_task':
        if (s(r.target)) out.push({ type: 'delete_task', target: s(r.target)! });
        break;
      case 'undo':
        out.push({ type: 'undo', steps: Math.max(1, Math.min(5, Math.round(n(r.steps) ?? 1))) });
        break;
      case 'query':
        out.push({ type: 'query', scope: ['today', 'tomorrow', 'urgent', 'week'].includes(r.scope) ? r.scope : 'today' });
        break;
      case 'grade':
        if (s(r.subject) && n(r.score) != null) out.push({ type: 'grade', subject: s(r.subject)!, score: n(r.score)!, max: n(r.max), note: s(r.note) });
        break;
      case 'add_exam': {
        const date = s(r.date);
        if (date && /^\d{4}-\d{2}-\d{2}$/.test(date)) out.push({ type: 'add_exam', title: s(r.title) ?? '考试', subject: s(r.subject), date, start: hm(r.start), end: hm(r.end) });
        break;
      }
      case 'chat':
        out.push({ type: 'chat', reply: s(r.reply) });
        break;
    }
  }
  return out;
}

export function resolveCourseSubject(rawSubj: string | null | undefined, title: string, subjects: AppData['settings']['subjects']): string | null {
  const explicit = rawSubj?.trim();
  if (explicit) {
    const exact = subjects.find((s) => s.name.toLowerCase() === explicit.toLowerCase());
    if (exact) return exact.name;
    // Keep distinct explicit AP/IB/Honors course names (e.g. "AP Art History") instead of collapsing via generic aliases like "history".
    if (/^(ap|ib|honors)\s+/i.test(explicit)) return explicit;
    return matchSubject(explicit, subjects) ?? explicit;
  }
  return matchSubject(title, subjects);
}

function findMatchingCourses(
  d: AppData,
  q: { courseId?: string | null; matchTitle?: string | null; matchWeekday?: number | null; matchStart?: string | null; allMatching?: boolean | null },
): ExternalCourse[] {
  if (q.courseId) {
    const exact = d.courses.find((c) => c.id === q.courseId);
    if (exact) return [exact];
  }
  const needle = q.matchTitle?.trim().toLowerCase() ?? '';
  const matchedSubj = needle ? matchSubject(needle, d.settings.subjects)?.toLowerCase() ?? null : null;
  let candidates = [...d.courses];
  if (q.matchWeekday != null) candidates = candidates.filter((c) => c.weekday === q.matchWeekday);
  if (q.matchStart) {
    const targetMin = hmToMin(q.matchStart);
    candidates = candidates.filter((c) => Math.abs(hmToMin(c.start) - targetMin) <= 10);
  }
  if (needle) {
    candidates = candidates.filter((c) => {
      const t = c.title.toLowerCase();
      const sb = c.subject.toLowerCase();
      return t.includes(needle) || sb.includes(needle) || needle.includes(t) || (matchedSubj && (sb === matchedSubj || t.includes(matchedSubj)));
    });
  }
  if (!candidates.length) return [];
  const wdOrder = (w: number) => (w === 0 ? 7 : w);
  candidates.sort((a, b) => wdOrder(a.weekday) - wdOrder(b.weekday) || a.start.localeCompare(b.start));
  return q.allMatching ? candidates : [candidates[0]];
}

function applyIntent(d: AppData, it: Intent, now: Date): { data: AppData; line?: string; added?: { id: string; note: string } } {
  const S = d.settings;
  switch (it.type) {
    case 'add_task': {
      const subject = (it.subject && (subjectDef(it.subject, S.subjects)?.name ?? matchSubject(it.subject, S.subjects))) || matchSubject(it.title, S.subjects);
      const est = Math.max(10, Math.min(600, Math.round(it.estimateMin ?? guessEstimate(it.title, subject))));
      const raw = it.deadline ? parseLocal(it.deadline) : null;
      const fx = fixDeadline(raw, est, now, S, !!it.tonight);
      const t = newTask({
        title: it.title,
        subject,
        estimateMin: est,
        explicitDeadline: fx.deadline?.toISOString() ?? null,
        load: it.load ?? guessLoad(it.title),
        splittable: it.splittable ?? !/(模考|一套|整套|mock|full test)/i.test(it.title),
        createdAt: now.toISOString(),
      });
      d.tasks.push(t);
      return { data: d, added: { id: t.id, note: fx.note } };
    }
    case 'complete': {
      const t = findTask(d, it.target, now);
      if (!t) return { data: d, line: `🤔 没找到要完成的任务「${it.target}」。` };
      const actual = it.actualMin ?? null;
      d = completeTask(d, t.id, now, actual, null, 'chat');
      const done = d.tasks.find((x) => x.id === t.id)!;
      const diff = done.actualMin! - t.estimateMin;
      const cmp = Math.abs(diff) < 5 ? '和预估差不多' : diff > 0 ? `比预估多 ${diff} 分钟` : `比预估少 ${-diff} 分钟`;
      return { data: d, line: `✔︎ 已划掉「${t.title}」· 记入耗时 ${fmtDuration(done.actualMin!)}（${cmp}）· 后面的空档已释放重排` };
    }
    case 'postpone': {
      let targets: Task[] = [];
      if (it.target === 'all_today') {
        const end = atTime(startOfDay(now), S.sleepStart).getTime() + 2 * 3600_000;
        const ids = new Set(d.blocks.filter((b) => +new Date(b.start) >= now.getTime() - 30 * MIN && +new Date(b.start) < end).map((b) => b.taskId));
        targets = d.tasks.filter((t) => t.status === 'pending' && ids.has(t.id));
      } else if (it.target === 'first') {
        // "最靠前的任务": prefer whatever is still planned for tonight
        const sleep = atTime(startOfDay(now), S.sleepStart).getTime();
        const tonight = d.blocks
          .filter((b) => !b.locked && +new Date(b.end) > now.getTime() && +new Date(b.start) < sleep)
          .sort((a, b) => a.start.localeCompare(b.start))
          .map((b) => d.tasks.find((t) => t.id === b.taskId && t.status === 'pending'))
          .find(Boolean);
        const t = tonight ?? findTask(d, 'first', now);
        if (t) targets = [t];
      } else {
        const t = findTask(d, it.target, now);
        if (t) targets = [t];
      }
      if (!targets.length) return { data: d, line: '🤔 现在没有可以推迟的任务。' };
      let until = it.until ? parseLocal(it.until) : null;
      if (until && it.until && it.until.length <= 10) until = atTime(until, S.wakeTime);
      if (!until || until.getTime() <= now.getTime()) until = atTime(addDays(startOfDay(now), 1), S.wakeTime);
      const already = targets.filter((t) => nextBlockStart(d, t.id, now) >= until!.getTime());
      if (already.length === targets.length) {
        return { data: d, line: `☕ ${targets.map((t) => `「${t.title}」`).join('、')} 本来就排在 ${fmtNice(new Date(nextBlockStart(d, targets[0].id, now)), now)}，今晚没有要做的了，早点睡。` };
      }
      for (const t of targets) {
        t.notBefore = until.toISOString();
        d.blocks = d.blocks.filter((b) => !(b.taskId === t.id && b.locked && +new Date(b.start) < until!.getTime()));
        if (t.explicitDeadline && +new Date(t.explicitDeadline) < until.getTime() + t.estimateMin * MIN) {
          t.explicitDeadline = atTime(startOfDay(until), '22:00').toISOString();
        }
      }
      return { data: d, line: `↷ 已把 ${targets.map((t) => `「${t.title}」`).join('、')} 推到 ${fmtNice(until, now)} 之后，空出来的时间先让你歇会儿。` };
    }
    case 'add_course': {
      const resolvedSubj = resolveCourseSubject(it.subject, it.title, S.subjects);
      const subject = resolvedSubj || (it.kind === 'school' ? it.title.trim() : 'SAT');
      if (hmToMin(it.end) <= hmToMin(it.start)) return { data: d, line: `🤔 课的结束时间 ${it.end} 早于开始 ${it.start}，没加上。` };
      if (!subjectDef(subject, d.settings.subjects)) {
        d.settings.subjects = ensureSubjectsForNames(d.settings.subjects, [subject], d.settings.curriculum ?? 'ap');
      }
      const kind = it.kind === 'school' ? 'school' : 'external';
      if (it.recurring) {
        const wd = it.weekday ?? now.getDay();
        d.courses.push({ id: uid('c_'), title: it.title, subject, weekday: wd, start: it.start, end: it.end, location: it.location ?? '', kind, createdVia: 'chat' });
        return { data: d, line: `📘 已加每周${kind === 'school' ? '校内' : '校外'}课「${it.title}」${WEEKDAY_ZH[wd]} ${it.start}–${it.end}${it.location ? `（${it.location}）` : ''}，排程已自动绕开它。` };
      }
      const day = it.date ? parseLocal(it.date)! : startOfDay(now);
      const s = atTime(day, it.start);
      const e = atTime(day, it.end);
      const clash = classesIn(d, s, e).filter((c) => overlaps({ start: +s, end: +e }, { start: +new Date(c.start), end: +new Date(c.end) }));
      d.events.push({ id: uid('ev_'), source: 'manual', kind: 'class', external: kind !== 'school', title: it.title, subject, start: s.toISOString(), end: e.toISOString(), allDay: false, location: it.location ?? null, ddlType: null });
      const moved = d.blocks.filter((b) => !b.locked && overlaps({ start: +s - S.bufferMin * MIN, end: +e + S.bufferMin * MIN }, { start: +new Date(b.start), end: +new Date(b.end) })).length;
      return { data: d, line: `📘 已加临时课「${it.title}」${fmtNice(s, now)}–${it.end}${clash.length ? `（⚠️ 和「${clash[0].title}」时间重叠）` : ''}${moved ? `，原来在这段的 ${moved} 个任务块已挪走` : ''}。` };
    }
    case 'update_course': {
      const targets = findMatchingCourses(d, it);
      if (!targets.length) return { data: d, line: `🤔 在课表里没找到要修改的课${it.matchTitle ? `「${it.matchTitle}」` : ''}，可以告诉我星期几几点或完整课名。` };
      const changed: string[] = [];
      for (const c of targets) {
        const nextStart = it.start ?? c.start;
        const nextEnd = it.end ?? c.end;
        if (hmToMin(nextEnd) <= hmToMin(nextStart)) {
          return { data: d, line: `🤔 「${c.title}」的新结束时间 ${nextEnd} 早于开始 ${nextStart}，没改上。` };
        }
        if (it.title) c.title = it.title;
        if (it.subject) {
          const subj = resolveCourseSubject(it.subject, it.title ?? c.title, d.settings.subjects) ?? it.subject;
          if (!subjectDef(subj, d.settings.subjects)) {
            d.settings.subjects = ensureSubjectsForNames(d.settings.subjects, [subj], d.settings.curriculum ?? 'ap');
          }
          c.subject = subj;
        }
        if (it.weekday != null) c.weekday = it.weekday;
        c.start = nextStart;
        c.end = nextEnd;
        if (it.location != null) c.location = it.location;
        if (it.kind) c.kind = it.kind;
        changed.push(`${WEEKDAY_ZH[c.weekday]} ${c.start}–${c.end}「${c.title}」${c.location ? `（${c.location}）` : ''}`);
      }
      return { data: d, line: `✏️ 已修改课表（${changed.length} 节）：${changed.slice(0, 6).join('、')}${changed.length > 6 ? '…' : ''}，待办已按新课表重排。` };
    }
    case 'delete_course': {
      if (it.date) {
        const day = parseLocal(it.date);
        if (!day) return { data: d, line: `🤔 没看懂要取消课的日期「${it.date}」。` };
        const dateKey = fmtDate(day);
        const removed: string[] = [];
        // 1. Check single-date events on that day
        const needle = it.matchTitle?.trim().toLowerCase() ?? '';
        const beforeLen = d.events.length;
        d.events = d.events.filter((e) => {
          if (e.kind !== 'class') return true;
          const es = new Date(e.start);
          if (fmtDate(es) !== dateKey) return true;
          if (it.matchStart && Math.abs(hmToMin(fmtHM(es)) - hmToMin(it.matchStart)) > 10) return true;
          if (needle && !e.title.toLowerCase().includes(needle) && !(e.subject?.toLowerCase().includes(needle))) return true;
          removed.push(`${fmtHM(es)}「${e.title}」`);
          return false;
        });
        // 2. Also add exdate to matching weekly course(s) on that weekday
        const weeklyHits = findMatchingCourses(d, { ...it, matchWeekday: it.matchWeekday ?? day.getDay() });
        for (const c of weeklyHits) {
          c.exdates = [...new Set([...(c.exdates ?? []), dateKey])];
          removed.push(`${c.start}–${c.end}「${c.title}」`);
        }
        if (!removed.length && d.events.length === beforeLen) {
          return { data: d, line: `🤔 ${dateKey} 没找到要取消的课${it.matchTitle ? `「${it.matchTitle}」` : ''}。` };
        }
        return { data: d, line: `🗑 已仅取消 ${dateKey} 的 ${removed.join('、')}（不影响其他周），空出的时间已自动重排。` };
      }
      const targets = findMatchingCourses(d, it);
      if (targets.length) {
        const ids = new Set(targets.map((c) => c.id));
        d.courses = d.courses.filter((c) => !ids.has(c.id));
        const desc = targets.slice(0, 6).map((c) => `${WEEKDAY_ZH[c.weekday]} ${c.start}–${c.end}「${c.title}」`).join('、');
        return { data: d, line: `🗑 已从每周课表删掉 ${targets.length} 节课：${desc}${targets.length > 6 ? '…' : ''}，待办已重新排程。` };
      }
      // Fallback: delete matching manual/imported class event in d.events
      const needle = it.matchTitle?.trim().toLowerCase() ?? '';
      const matchedEvs = d.events.filter((e) => {
        if (e.kind !== 'class') return false;
        const es = new Date(e.start);
        if (it.matchWeekday != null && es.getDay() !== it.matchWeekday) return false;
        if (it.matchStart && Math.abs(hmToMin(fmtHM(es)) - hmToMin(it.matchStart)) > 10) return false;
        if (needle && !e.title.toLowerCase().includes(needle) && !(e.subject?.toLowerCase().includes(needle))) return false;
        return true;
      });
      if (!matchedEvs.length) return { data: d, line: `🤔 课表里没找到要删除的课${it.matchTitle ? `「${it.matchTitle}」` : ''}。` };
      const rmIds = new Set((it.allMatching ? matchedEvs : [matchedEvs[0]]).map((e) => e.id));
      d.events = d.events.filter((e) => !rmIds.has(e.id));
      return { data: d, line: `🗑 已删除 ${rmIds.size} 条课程日程，待办已重新排程。` };
    }
    case 'add_exam':
      return addExam(d, it, now);
    case 'delete_event': {
      let targets: CalEvent[] = [];
      if (it.eventId) {
        const exact = d.events.find((e) => e.id === it.eventId);
        if (exact) targets = [exact];
      }
      if (!targets.length) {
        const needle = it.matchTitle?.trim().toLowerCase() ?? '';
        const subjNeedle = it.subject ? (resolveCourseSubject(it.subject, it.subject, S.subjects) ?? it.subject).toLowerCase() : null;
        const matched = d.events.filter((e) => {
          if (it.ddlType && e.ddlType !== it.ddlType) return false;
          if (!it.ddlType && e.kind !== 'deadline') return false;
          if (it.date && fmtDate(dueTime(e)) !== it.date && fmtDate(new Date(e.start)) !== it.date) return false;
          if (subjNeedle) {
            const es = (e.subject ?? '').toLowerCase();
            if (es !== subjNeedle && !e.title.toLowerCase().includes(subjNeedle)) return false;
          }
          if (needle) {
            const t = e.title.toLowerCase();
            const es = (e.subject ?? '').toLowerCase();
            if (!t.includes(needle) && !es.includes(needle)) return false;
          }
          return true;
        });
        matched.sort((a, b) => a.start.localeCompare(b.start));
        targets = it.allMatching ? matched : matched.slice(0, 1);
      }
      if (!targets.length) {
        return { data: d, line: `🤔 没找到要删掉的考试或 DDL${it.matchTitle ? `「${it.matchTitle}」` : ''}。` };
      }
      const ids = new Set(targets.map((e) => e.id));
      d.events = d.events.filter((e) => !ids.has(e.id));
      for (const removed of targets) {
        if (removed.ddlType === 'exam') {
          const suffix = ` · ${removed.title}`;
          for (const c of d.events) if (c.kind === 'class' && c.title.includes(suffix)) c.title = c.title.replace(suffix, '');
        }
      }
      const desc = targets
        .slice(0, 6)
        .map((e) => `${fmtDate(dueTime(e)).slice(5)}「${e.title}」`)
        .join('、');
      return { data: d, line: `🗑 已去掉 ${targets.length} 条考试/DDL：${desc}${targets.length > 6 ? '…' : ''}，课表和排程已更新。` };
    }
    case 'delete_task': {
      if (it.target === 'all') {
        const count = d.tasks.filter((t) => t.status === 'pending').length;
        const pendingIds = new Set(d.tasks.filter((t) => t.status === 'pending').map((t) => t.id));
        d.tasks = d.tasks.filter((t) => !pendingIds.has(t.id));
        d.blocks = d.blocks.filter((b) => !pendingIds.has(b.taskId));
        return { data: d, line: count ? `🗑 已删除全部 ${count} 个待办任务。` : '目前没有待办任务。' };
      }
      const t = findTask(d, it.target, now);
      if (!t) return { data: d, line: `🤔 没找到要删除的任务「${it.target}」。` };
      d.tasks = d.tasks.filter((x) => x.id !== t.id);
      d.blocks = d.blocks.filter((b) => b.taskId !== t.id);
      return { data: d, line: `🗑 已删除任务「${t.title}」，空出的时间已重新排程。` };
    }
    case 'grade': {
      const subject = subjectDef(it.subject, S.subjects)?.name ?? matchSubject(it.subject, S.subjects) ?? it.subject;
      const def = subjectDef(subject, S.subjects);
      const scale = inferScale(it.score, it.max, def);
      const max = it.max ?? scaleMax(scale);
      d.grades.push({ id: uid('g_'), subject, score: it.score, max, scale: max === 7 ? 'ib' : max === 1600 ? 'sat' : scale, date: now.toISOString(), note: it.note ?? '', source: 'chat' });
      let target = d.targets.find((t) => t.subject === subject);
      if (!target) {
        target = { subject, target: defaultTarget(scale), scale };
        d.targets.push(target); // only created when missing — an existing target is never overwritten
      }
      const tMax = scaleMax(target.scale);
      const below = it.score / max < target.target / tMax - 1e-9;
      const w = weakOf(d).find((x) => x.subject === subject);
      const gap = target.scale === 'sat' ? `还差 ${Math.round(target.target - it.score)} 分` : `目标 ${fmtScore(target.target, tMax)}`;
      return {
        data: d,
        line: `📝 已记入 ${subject} ${fmtScore(it.score, max)}${it.note ? `（${it.note}）` : ''} · 目标分 ${fmtScore(target.target, tMax)} 保持不变${below ? `，${gap} → 该科待办自动提权 +${w?.boost ?? 4}` : ' · 达标啦 🎉'}`,
      };
    }
    case 'undo':
    case 'query':
    case 'chat':
      return { data: d };
  }
}

/**
 * "周五 P5 物理月考": an exam is a ManageBac-style exam milestone (it pulls that subject's review tasks
 * earlier) and the school class it replaces is relabelled in the timetable. No start time → the
 * subject's class on that day.
 */
function addExam(d: AppData, it: Extract<Intent, { type: 'add_exam' }>, now: Date): { data: AppData; line: string } {
  const S = d.settings;
  const subject = (it.subject && (subjectDef(it.subject, S.subjects)?.name ?? matchSubject(it.subject, S.subjects))) || matchSubject(it.title, S.subjects);
  const day = parseLocal(it.date);
  if (!day) return { data: d, line: `🤔 没看懂「${it.title}」是哪天考，没记上。` };
  const dayCls = classesIn(d, startOfDay(day), addDays(startOfDay(day), 1)).filter((c) => !c.external && startOfDay(new Date(c.start)).getTime() === startOfDay(day).getTime());
  let s: Date | null = it.start ? atTime(day, it.start) : null;
  let e: Date | null = it.end ? atTime(day, it.end) : null;
  if (!s) {
    const own = dayCls.find((c) => subject && c.subject === subject);
    if (!own) return { data: d, line: `🤔 ${WEEKDAY_ZH[day.getDay()]}（${day.getMonth() + 1}/${day.getDate()}）课表里没有${subject ?? '这门'}课，「${it.title}」几点考？告诉我时间就能记上。` };
    s = new Date(own.start);
    e = e ?? new Date(own.end);
  }
  if (!e || e <= s) {
    const at = dayCls.find((c) => +new Date(c.start) <= +s! && +s! < +new Date(c.end));
    e = at ? new Date(at.end) : new Date(+s + 60 * MIN);
  }
  if (d.events.some((x) => x.kind === 'deadline' && x.ddlType === 'exam' && x.start === s!.toISOString() && x.subject === subject))
    return { data: d, line: `📌「${it.title}」${fmtNice(s, now)} 已经记过了。` };
  d.events.push({ id: uid('ev_exam_'), source: 'manual', kind: 'deadline', external: false, title: it.title, subject, start: s.toISOString(), end: e.toISOString(), allDay: false, location: null, ddlType: 'exam' });
  let marked = 0;
  for (const c of d.events)
    if (c.kind === 'class' && !c.external && overlaps({ start: +s, end: +e }, { start: +new Date(c.start), end: +new Date(c.end) }) && !c.title.includes(it.title)) {
      c.title = `${c.title} · ${it.title}`;
      marked++;
    }
  return { data: d, line: `🧪 已记下「${it.title}」${fmtNice(s, now)}–${fmtHM(e)}${marked ? '，课表里那节已标成考试' : ''}${subject ? `；${subject} 的复习任务会赶在考试前排完` : ''}。` };
}

function describeAdded(d: AppData, id: string, now: Date, note: string): string {
  const t = d.tasks.find((x) => x.id === id)!;
  const bs = d.blocks.filter((b) => b.taskId === id).sort((a, b) => a.start.localeCompare(b.start));
  const when = bs.length ? bs.map((b) => `${fmtNice(new Date(b.start), now)}–${fmtHM(new Date(b.end))}`).join('、') : '暂时找不到空档';
  const ddl = t.deadlineSource === 'explicit' ? `截止 ${fmtNice(new Date(t.deadline!), now)}` : t.deadlineNote;
  return `✅「${t.title}」${fmtDuration(t.estimateMin)} · ${t.priority} · 排在 ${when}\n   └ ${note || ddl}`;
}

export function answerQuery(d: AppData, scope: 'today' | 'tomorrow' | 'urgent' | 'week', now: Date): string {
  if (scope === 'urgent') {
    const top = d.tasks.filter((t) => t.status === 'pending').sort((a, b) => b.score - a.score).slice(0, 3);
    if (!top.length) return '🌤 目前没有待办，桌面很干净。';
    return ['🔥 最紧急的三件：', ...top.map((t, i) => {
      const nb = nextBlockStart(d, t.id, now);
      return `${i + 1}. [${t.priority}·${t.score}] ${t.title} — 截止 ${t.deadline ? fmtNice(new Date(t.deadline), now) : '未定'}${isFinite(nb) ? `，下一段 ${fmtNice(new Date(nb), now)}` : ''}`;
    })].join('\n');
  }
  const days = scope === 'week' ? 7 : 1;
  const day0 = scope === 'tomorrow' ? addDays(startOfDay(now), 1) : startOfDay(now);
  const out: string[] = [];
  for (let i = 0; i < days; i++) {
    const a = addDays(day0, i);
    const b = new Date(a.getTime() + DAY);
    const cls = classesIn(d, a, b).filter((c) => new Date(c.start) >= a && new Date(c.start) < b);
    const blocks = d.blocks.filter((x) => new Date(x.start) >= a && new Date(x.start) < b);
    const ddl = deadlinesIn(d, a, b).filter((e) => dueTime(e) >= a && dueTime(e) < b);
    const label = i === 0 && scope === 'today' ? '今天' : i === 0 && scope === 'tomorrow' ? '明天' : `${a.getMonth() + 1}/${a.getDate()} ${WEEKDAY_ZH[a.getDay()]}`;
    if (scope === 'week') {
      out.push(`${label}：${cls.length} 节课 · ${blocks.length} 段任务${ddl.length ? ` · 📌${ddl.length} 个 DDL` : ''}`);
      continue;
    }
    out.push(`📅 ${label}：${cls.length} 节课${cls.length ? `（${fmtHM(new Date(cls[0].start))} 开始，${fmtHM(new Date(cls[cls.length - 1].end))} 结束）` : ''}`);
    const ext = cls.filter((c) => c.external);
    for (const c of ext) out.push(`  📘 ${fmtHM(new Date(c.start))}–${fmtHM(new Date(c.end))} ${c.title}`);
    for (const x of blocks) {
      const t = d.tasks.find((y) => y.id === x.taskId);
      if (t) out.push(`  ${t.status === 'done' ? '✔︎' : '·'} ${fmtHM(new Date(x.start))}–${fmtHM(new Date(x.end))} [${t.priority}] ${t.title}${x.parts > 1 ? ` (${x.part}/${x.parts})` : ''}`);
    }
    for (const e of ddl) out.push(`  📌 ${fmtHM(dueTime(e))} 截止：${e.title}`);
    if (!blocks.length) out.push('  没有排任务，可以早点休息。');
  }
  return out.join('\n');
}

// ---------------------------------------------------------------- AI prompt
export const AI_INSTRUCTIONS = `You parse ONE chat message from an AP/IB + SAT student into scheduling intents for the ClassFlow planner.
Return ONLY JSON: {"intents":[...]} — one item per thing the message asks. Never invent block times; the planner schedules.
Intent shapes:
- {"type":"add_task","title":"short title in the user's language","subject":"one of the subject names or null","estimateMin":number|null,"deadline":"YYYY-MM-DDTHH:MM local or null","load":"high|medium|low","splittable":bool,"tonight":bool}
- {"type":"complete","target":"task id from the list, or keywords, or \\"first\\"","actualMin":number|null}
- {"type":"postpone","target":"task id | keywords | \\"first\\" | \\"all_today\\"","until":"YYYY-MM-DD or YYYY-MM-DDTHH:MM or null (=tomorrow)"}
- {"type":"add_course","title":"...","subject":"...","recurring":bool,"weekday":0-6|null (0=Sun),"date":"YYYY-MM-DD"|null,"start":"HH:MM","end":"HH:MM","location":string|null,"kind":"school"|"external"} — add a school class (kind="school") or tutoring/after-school class (kind="external").
- {"type":"update_course","courseId":"id from weekly courses or null","matchTitle":"keywords or null","matchWeekday":0-6|null,"matchStart":"HH:MM or null","allMatching":bool,"title":"new title or null","subject":"new subject or null","weekday":0-6|null,"start":"HH:MM or null","end":"HH:MM or null","location":"new room or null","kind":"school"|"external"|null} — permanently modify an existing weekly class (time, weekday, name, subject, room, or school/external). Always prefer exact courseId from "weekly courses" when editing specific slot(s); emit multiple update_course intents or set allMatching=true for batch edits.
- {"type":"delete_course","courseId":"id from weekly courses or null","matchTitle":"keywords or null","matchWeekday":0-6|null,"matchStart":"HH:MM or null","date":"YYYY-MM-DD or null","allMatching":bool} — remove class(es) from the weekly timetable (date=null), OR cancel ONLY one specific date's occurrence when date="YYYY-MM-DD" (e.g. "这周三的物理课停课"). To reschedule a class for ONE day only, emit delete_course(date=...) + add_course(recurring=false, date=..., kind="school").
- {"type":"query","scope":"today|tomorrow|urgent|week"}
- {"type":"grade","subject":"subject name","score":number,"max":number|null (5 for AP exam, 7 for IB, 1600 for SAT, 100 for school quiz/test unless stated),"note":"测验/模考/考试 or null"}
- {"type":"add_exam","title":"short name, e.g. 物理月考","subject":"one of the subject names or null","date":"YYYY-MM-DD","start":"HH:MM or null","end":"HH:MM or null"} — a test/exam/月考/quiz happening at a time (one item per subject). Use "school periods" for P1/P2…; with only a weekday, start=null (the planner uses that subject's class that day); with a weekday and no date, the nearest upcoming one.
- {"type":"delete_event","eventId":"id from exams & DDLs or null","matchTitle":"keywords like 月考 or null","subject":"subject name or null","date":"YYYY-MM-DD or null","ddlType":"exam"|"assignment"|null,"allMatching":bool} — remove/cancel existing exam(s), 月考, quiz, or DDL(s). Always prefer exact eventId(s) from "exams & DDLs"; to remove multiple exams (e.g. "把月考都去掉" / "删掉所有考试"), emit one delete_event per eventId or set allMatching=true with ddlType="exam".
- {"type":"delete_task","target":"task id from pending tasks, or keywords, or \\"all\\""} — permanently delete pending task(s) without marking complete.
- {"type":"undo","steps":1} — rollback the most recent timetable/exam/task change when the user asks to undo/revert/recover a deleted class or mistake (e.g. "撤销", "撤回", "恢复刚才删的课", "删错了帮我还原").
- {"type":"chat","reply":"one short sentence in the user's language saying what you could not do, or null"} for anything else.
Rules: deadline only when the user states one ("周五前", "明晚8点前"); "今晚" sets tonight=true and deadline today at the sleep time. "最靠前的任务" → target "first". Grade reports never change targets. Use 24h times.`;
