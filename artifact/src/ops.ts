// Every user-driven mutation of a notebook, as plain data. The artifact applies these in the page;
// the local server applies the very same functions behind POST /api/op, so both builds behave identically.
import type { AppData, CalEvent, ExternalCourse, Mood, Subscription, Target } from './model.ts';
import { emptyData } from './model.ts';
import { clone, completeTask, logPartial, newTask, replan, resolveCourseSubject } from './engine.ts';
import { guessLoad } from '../../server/nlp/rules.ts';
import { defaultTarget, ensureSubjectsForNames, inferScale, subjectDef, subjectsForCurriculum } from '../../server/subjects.ts';
import { addDays, atTime, fmtDate, parseLocal, startOfDay, uid } from '../../server/time.ts';
import type { AppSettings } from './model.ts';
import type { Curriculum, Scale, SubjectDef } from '../../shared/types.ts';

export interface ImportedCourseItem {
  title: string;
  subject: string;
  weekday: number;
  start: string;
  end: string;
  location: string;
  kind: 'school' | 'external';
}

export interface ImportedGradeItem {
  subject: string;
  score: number;
  max: number;
  date: string; // YYYY-MM-DD
  note: string;
}

export interface ImportedTaskItem {
  title: string;
  subject: string;
  deadline: string; // YYYY-MM-DD or YYYY-MM-DD HH:MM
  estimateMin: number;
  kind: 'assignment' | 'exam';
}

export type Op =
  | { t: 'complete'; taskId: string; actualMin?: number | null; mood?: Mood | null; source?: 'timer' | 'manual' }
  | { t: 'partial'; taskId: string; minutes: number; mood: Mood | null }
  | { t: 'moveBlock'; blockId: string; start: string; end: string }
  | { t: 'lockBlock'; blockId: string; locked: boolean }
  | { t: 'deleteTask'; taskId: string }
  | { t: 'deleteEvent'; eventId: string }
  | { t: 'addCourse'; course: ExternalCourse }
  | { t: 'removeCourse'; id: string }
  | { t: 'importTimetable'; replaceSchool: boolean; courses: ImportedCourseItem[] }
  | { t: 'importGrades'; replace?: boolean; dedupe?: boolean; grades: ImportedGradeItem[] }
  | { t: 'importBundle'; replaceGrades?: boolean; dedupe?: boolean; grades: ImportedGradeItem[]; tasks: ImportedTaskItem[] }
  | { t: 'deleteGrade'; gradeId: string }
  | { t: 'wipeSchoolClasses' }
  | { t: 'wipeTasks' }
  | { t: 'setCurriculum'; curriculum: Curriculum }
  | { t: 'completeOnboarding'; curriculum?: Curriculum; sleepStart?: string; wakeTime?: string }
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
    case 'deleteEvent': {
      const doomed = d.events.find((e) => e.id === op.eventId);
      d.events = d.events.filter((e) => e.id !== op.eventId);
      if (doomed?.ddlType === 'exam') {
        const suffix = ` · ${doomed.title}`;
        for (const c of d.events) if (c.kind === 'class' && c.title.includes(suffix)) c.title = c.title.replace(suffix, '');
      }
      return { data: re(d) };
    }
    case 'addCourse':
      d.courses.push(op.course);
      return { data: re(d), message: `已加入每周固定课「${op.course.title}」` };
    case 'removeCourse':
      d.courses = d.courses.filter((c) => c.id !== op.id);
      return { data: re(d) };
    case 'importTimetable': {
      const valid = op.courses.filter((c) => c.title.trim() && c.weekday >= 0 && c.weekday <= 6 && /^\d{2}:\d{2}$/.test(c.start) && /^\d{2}:\d{2}$/.test(c.end) && c.end > c.start);
      if (!valid.length) return { data: cur, error: '没有可导入的有效课程' };
      if (op.replaceSchool) {
        d.courses = d.courses.filter((c) => c.kind !== 'school');
        const removedSubIds = new Set(d.subscriptions.filter((s) => s.kind === 'timetable' || s.url.startsWith('demo://')).map((s) => s.id));
        d.subscriptions = d.subscriptions.filter((s) => !removedSubIds.has(s.id));
        d.events = d.events.filter((e) => !(removedSubIds.has(e.source) || (e.kind === 'class' && !e.external)));
      }
      const curriculum = d.settings.curriculum ?? 'ap';
      d.settings.subjects = ensureSubjectsForNames(
        d.settings.subjects,
        valid.map((c) => c.subject || c.title),
        curriculum,
      );
      for (const item of valid) {
        d.courses.push({
          id: uid('c_'),
          title: item.title.trim(),
          subject: (item.subject || item.title).trim(),
          weekday: item.weekday,
          start: item.start,
          end: item.end,
          location: (item.location || '').trim(),
          kind: item.kind === 'external' ? 'external' : 'school',
          createdVia: 'import',
        });
      }
      d.demo = false;
      return { data: re(d), message: `已导入 ${valid.length} 节每周课程，日程已重新排程` };
    }
    case 'wipeSchoolClasses': {
      d.courses = d.courses.filter((c) => c.kind !== 'school');
      const removedSubIds = new Set(d.subscriptions.filter((s) => s.kind === 'timetable' || s.url.startsWith('demo://')).map((s) => s.id));
      d.subscriptions = d.subscriptions.filter((s) => !removedSubIds.has(s.id));
      d.events = d.events.filter((e) => !(removedSubIds.has(e.source) || (e.kind === 'class' && !e.external)));
      return { data: re(d), message: '已清空全部校内课表' };
    }
    case 'wipeTasks': {
      d.tasks = [];
      d.blocks = [];
      return { data: re(d), message: '已清空全部任务（含已完成和待办）' };
    }
    case 'setCurriculum': {
      d.settings.curriculum = op.curriculum;
      d.settings.subjects = subjectsForCurriculum(op.curriculum);
      return { data: re(d), message: `已切换为 ${op.curriculum.toUpperCase()} × SAT 课程体系` };
    }
    case 'completeOnboarding': {
      d.settings.needsOnboarding = false;
      if (op.curriculum && op.curriculum !== d.settings.curriculum) {
        d.settings.curriculum = op.curriculum;
        d.settings.subjects = subjectsForCurriculum(op.curriculum);
      }
      if (op.sleepStart && /^\d{2}:\d{2}$/.test(op.sleepStart)) d.settings.sleepStart = op.sleepStart;
      if (op.wakeTime && /^\d{2}:\d{2}$/.test(op.wakeTime)) d.settings.wakeTime = op.wakeTime;
      return { data: re(d) };
    }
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
      const subj = subjectDef(op.subject, d.settings.subjects);
      const scale = inferScale(op.score, op.max, subj);
      d.grades.push({ id: uid('g_'), subject: op.subject, score: op.score, max: op.max, scale, date: now.toISOString(), note: op.note, source: 'manual' });
      if (!d.targets.some((t) => t.subject === op.subject)) {
        const targetScale: Scale = subj?.scale ?? scale;
        d.targets.push({ subject: op.subject, target: defaultTarget(targetScale), scale: targetScale });
      }
      return { data: re(d) };
    }
    case 'importGrades': {
      const valid = (op.grades ?? []).filter(
        (g) =>
          g &&
          typeof g.subject === 'string' &&
          g.subject.trim() &&
          typeof g.score === 'number' &&
          isFinite(g.score) &&
          g.score >= 0 &&
          typeof g.max === 'number' &&
          isFinite(g.max) &&
          g.max > 0 &&
          g.score <= g.max * 1.25,
      );
      if (!valid.length) return { data: cur, error: '没有可导入的有效成绩' };
      if (op.replace) d.grades = [];

      const curriculum = d.settings.curriculum ?? 'ap';
      const todayKey = fmtDate(now);
      const normalized = valid.map((g) => {
        const resolvedSubj = resolveCourseSubject(g.subject, g.note || g.subject, d.settings.subjects) || g.subject.trim();
        const dateKey = /^\d{4}-\d{2}-\d{2}$/.test(String(g.date ?? '').trim()) ? String(g.date).trim() : todayKey;
        return {
          subject: resolvedSubj,
          score: Math.round(g.score * 100) / 100,
          max: Math.round(g.max * 100) / 100,
          dateKey,
          note: String(g.note ?? '').trim() || 'ManageBac 成绩',
        };
      });

      d.settings.subjects = ensureSubjectsForNames(
        d.settings.subjects,
        normalized.map((g) => g.subject),
        curriculum,
      );

      const dedupeOn = op.dedupe !== false;
      const existingKeys = new Set(
        d.grades.map((g) => `${g.date.slice(0, 10)}|${g.subject.toLowerCase()}|${g.score}|${g.max}|${g.note.trim().toLowerCase()}`),
      );

      let added = 0;
      let skipped = 0;
      const touchedSubjects = new Map<string, { all5: boolean; all7: boolean; allSat: boolean }>();

      for (const item of normalized) {
        const key = `${item.dateKey}|${item.subject.toLowerCase()}|${item.score}|${item.max}|${item.note.toLowerCase()}`;
        if (dedupeOn && existingKeys.has(key)) {
          skipped++;
          continue;
        }
        existingKeys.add(key);
        const subj = subjectDef(item.subject, d.settings.subjects);
        const scale = inferScale(item.score, item.max, subj);
        d.grades.push({
          id: uid('g_'),
          subject: item.subject,
          score: item.score,
          max: item.max,
          scale,
          date: `${item.dateKey}T12:00:00.000Z`,
          note: item.note,
          source: 'import',
        });
        added++;
        const st = touchedSubjects.get(item.subject) ?? { all5: true, all7: true, allSat: true };
        if (item.max !== 5) st.all5 = false;
        if (item.max !== 7) st.all7 = false;
        if (item.max !== 1600) st.allSat = false;
        touchedSubjects.set(item.subject, st);
      }

      if (!added) {
        return { data: cur, message: `这 ${skipped} 条成绩已经在学情版里了，无需重复导入` };
      }

      for (const [subjName, st] of touchedSubjects) {
        if (d.targets.some((t) => t.subject === subjName)) continue;
        const subj = subjectDef(subjName, d.settings.subjects);
        const targetScale: Scale = st.allSat ? 'sat' : st.all7 ? 'ib' : st.all5 && curriculum === 'ap' ? 'ap' : subj?.scale ?? 'percent';
        d.targets.push({ subject: subjName, target: defaultTarget(targetScale), scale: targetScale });
      }

      d.grades.sort((a, b) => a.date.localeCompare(b.date));
      d.demo = false;
      return {
        data: re(d),
        message: `已导入 ${added} 条成绩（${touchedSubjects.size} 门科目）${skipped ? `，自动跳过 ${skipped} 条重复` : ''}，薄弱科目排程提权已更新`,
      };
    }
    case 'deleteGrade': {
      d.grades = d.grades.filter((g) => g.id !== op.gradeId);
      return { data: re(d), message: '已删除这条成绩记录' };
    }
    case 'importBundle': {
      const rawGrades = (op.grades ?? []).filter(
        (g) =>
          g &&
          typeof g.subject === 'string' &&
          g.subject.trim() &&
          typeof g.score === 'number' &&
          isFinite(g.score) &&
          g.score >= 0 &&
          typeof g.max === 'number' &&
          isFinite(g.max) &&
          g.max > 0 &&
          g.score <= g.max * 1.25,
      );
      const rawTasks = (op.tasks ?? []).filter((t) => t && typeof t.title === 'string' && t.title.trim());
      if (!rawGrades.length && !rawTasks.length) return { data: cur, error: '没有可导入的有效成绩或作业' };

      const curriculum = d.settings.curriculum ?? 'ap';
      const todayKey = fmtDate(now);
      const dedupeOn = op.dedupe !== false;

      if (op.replaceGrades && rawGrades.length) d.grades = [];

      const normGrades = rawGrades.map((g) => ({
        subject: resolveCourseSubject(g.subject, g.note || g.subject, d.settings.subjects) || g.subject.trim(),
        score: Math.round(g.score * 100) / 100,
        max: Math.round(g.max * 100) / 100,
        dateKey: /^\d{4}-\d{2}-\d{2}$/.test(String(g.date ?? '').trim()) ? String(g.date).trim() : todayKey,
        note: String(g.note ?? '').trim() || 'ManageBac 成绩',
      }));
      const normTasks = rawTasks.map((t) => ({
        title: t.title.trim().slice(0, 80),
        subject: t.subject?.trim() ? resolveCourseSubject(t.subject, t.title, d.settings.subjects) || t.subject.trim() : resolveCourseSubject(null, t.title, d.settings.subjects),
        deadlineRaw: String(t.deadline ?? '').trim() || todayKey,
        estimateMin: Math.max(15, Math.min(360, Math.round((Number(t.estimateMin) || 45) / 5) * 5)),
        kind: t.kind === 'exam' ? ('exam' as const) : ('assignment' as const),
      }));

      const allSubjNames = [
        ...normGrades.map((g) => g.subject),
        ...normTasks.map((t) => t.subject).filter((x): x is string => !!x),
      ];
      if (allSubjNames.length) {
        d.settings.subjects = ensureSubjectsForNames(d.settings.subjects, allSubjNames, curriculum);
      }

      // 1. Grades
      const existingGradeKeys = new Set(
        d.grades.map((g) => `${g.date.slice(0, 10)}|${g.subject.toLowerCase()}|${g.score}|${g.max}|${g.note.trim().toLowerCase()}`),
      );
      let addedGrades = 0;
      let skipped = 0;
      const touchedSubjects = new Map<string, { all5: boolean; all7: boolean; allSat: boolean }>();

      for (const item of normGrades) {
        const key = `${item.dateKey}|${item.subject.toLowerCase()}|${item.score}|${item.max}|${item.note.toLowerCase()}`;
        if (dedupeOn && existingGradeKeys.has(key)) {
          skipped++;
          continue;
        }
        existingGradeKeys.add(key);
        const subj = subjectDef(item.subject, d.settings.subjects);
        const scale = inferScale(item.score, item.max, subj);
        d.grades.push({
          id: uid('g_'),
          subject: item.subject,
          score: item.score,
          max: item.max,
          scale,
          date: `${item.dateKey}T12:00:00.000Z`,
          note: item.note,
          source: 'import',
        });
        addedGrades++;
        const st = touchedSubjects.get(item.subject) ?? { all5: true, all7: true, allSat: true };
        if (item.max !== 5) st.all5 = false;
        if (item.max !== 7) st.all7 = false;
        if (item.max !== 1600) st.allSat = false;
        touchedSubjects.set(item.subject, st);
      }

      for (const [subjName, st] of touchedSubjects) {
        if (d.targets.some((t) => t.subject === subjName)) continue;
        const subj = subjectDef(subjName, d.settings.subjects);
        const targetScale: Scale = st.allSat ? 'sat' : st.all7 ? 'ib' : st.all5 && curriculum === 'ap' ? 'ap' : subj?.scale ?? 'percent';
        d.targets.push({ subject: subjName, target: defaultTarget(targetScale), scale: targetScale });
      }
      if (addedGrades) d.grades.sort((a, b) => a.date.localeCompare(b.date));

      // 2. Tasks & Exams
      const existingTaskKeys = new Set(
        d.tasks
          .filter((t) => t.status === 'pending')
          .map((t) => `${(t.subject ?? '').toLowerCase()}|${t.title.trim().toLowerCase()}`),
      );
      const existingExamKeys = new Set(
        d.events
          .filter((e) => e.kind === 'deadline' && e.ddlType === 'exam')
          .map((e) => `${fmtDate(new Date(e.start))}|${(e.subject ?? '').toLowerCase()}|${e.title.trim().toLowerCase()}`),
      );

      let addedTasks = 0;
      let addedExams = 0;

      for (const item of normTasks) {
        const hasTime = /\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}/.test(item.deadlineRaw);
        const parsedDay = parseLocal(item.deadlineRaw.slice(0, 10)) ?? startOfDay(addDays(now, 3));
        const hm = hasTime ? item.deadlineRaw.slice(11, 16) : '22:00';
        const dlDate = atTime(parsedDay, hm);

        if (item.kind === 'exam') {
          const examKey = `${fmtDate(parsedDay)}|${(item.subject ?? '').toLowerCase()}|${item.title.toLowerCase()}`;
          if (dedupeOn && existingExamKeys.has(examKey)) {
            skipped++;
            continue;
          }
          existingExamKeys.add(examKey);
          const evStart = hasTime ? dlDate : parsedDay;
          const evEnd = hasTime ? new Date(dlDate.getTime() + 60 * 60_000) : addDays(parsedDay, 1);
          d.events.push({
            id: uid('ev_'),
            source: 'manual',
            kind: 'deadline',
            external: false,
            title: item.title,
            subject: item.subject,
            start: evStart.toISOString(),
            end: evEnd.toISOString(),
            allDay: !hasTime,
            location: null,
            ddlType: 'exam',
          });
          addedExams++;
        } else {
          const taskKey = `${(item.subject ?? '').toLowerCase()}|${item.title.toLowerCase()}`;
          if (dedupeOn && existingTaskKeys.has(taskKey)) {
            skipped++;
            continue;
          }
          existingTaskKeys.add(taskKey);
          d.tasks.push(
            newTask({
              title: item.title,
              subject: item.subject,
              estimateMin: item.estimateMin,
              explicitDeadline: dlDate.toISOString(),
              deadlineSource: 'managebac',
              deadlineNote: 'ManageBac 导入',
              load: guessLoad(item.title),
              splittable: item.estimateMin >= 60,
              createdAt: now.toISOString(),
            }),
          );
          addedTasks++;
        }
      }

      if (!addedGrades && !addedTasks && !addedExams) {
        return { data: cur, message: `这 ${skipped} 条内容都已经存在，无需重复导入` };
      }

      d.demo = false;
      const parts: string[] = [];
      if (addedTasks) parts.push(`${addedTasks} 个作业待办`);
      if (addedExams) parts.push(`${addedExams} 场考试`);
      if (addedGrades) parts.push(`${addedGrades} 条成绩`);
      return {
        data: re(d),
        message: `✓ 已一键导入 ${parts.join('、')}${skipped ? `（跳过 ${skipped} 条重复）` : ''}，已自动排进日程`,
      };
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
      const nextCurriculum = cur.settings.curriculum ?? (cur.demo ? 'ap' : 'ib');
      const e = emptyData(nextCurriculum);
      e.settings = {
        ...cur.settings,
        curriculum: nextCurriculum,
        subjects: cur.demo && !cur.settings.curriculum ? subjectsForCurriculum(nextCurriculum) : cur.settings.subjects,
      };
      return { data: e, message: '已彻底清空所有演示/旧数据，可以点顶部「导入课表」开始了' };
    }
  }
}
