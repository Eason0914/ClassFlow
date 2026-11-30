// Browser-side iCalendar: parse + RRULE expansion through ical.js (loaded from the CDN as a global),
// and plain-text builders for the demo feeds and the export file.
import type { Block, CalEvent, ExternalCourse, SubjectDef, Subscription, Task } from '../../shared/types.ts';
import { classify } from '../../server/classify.ts';
import { matchSubject } from '../../server/subjects.ts';
import { addDays, atTime, pad, startOfWeek } from '../../server/time.ts';

const EXAM_RE = /\b(exam|test|quiz|mock|assessment)\b|考试|测验|小测|模考/i;

export function getICAL(): any {
  return (globalThis as any).ICAL;
}

/** Expand every VEVENT (RRULE, EXDATE, RECURRENCE-ID overrides) into concrete events in [from, to]. */
export function parseIcsText(text: string, sub: Pick<Subscription, 'id' | 'kind'>, subjects: SubjectDef[], from: Date, to: Date, ICAL = getICAL()): CalEvent[] {
  if (!ICAL) throw new Error('日历解析库还没加载好，请稍后再试');
  if (!/BEGIN:VCALENDAR/.test(text)) throw new Error('这不是 .ics 日历内容（缺少 BEGIN:VCALENDAR）');
  const comp = new ICAL.Component(ICAL.parse(text));
  for (const tz of comp.getAllSubcomponents('vtimezone')) {
    try {
      ICAL.TimezoneService.register(tz);
    } catch {
      /* duplicate tz */
    }
  }
  const vevents = comp.getAllSubcomponents('vevent').map((v: any) => new ICAL.Event(v));
  const masters = new Map<string, any>();
  for (const ev of vevents) if (!ev.isRecurrenceException()) masters.set(ev.uid, ev);
  for (const ev of vevents) if (ev.isRecurrenceException()) masters.get(ev.uid)?.relateException(ev);
  const out: CalEvent[] = [];
  const push = (ev: any, s: Date, e: Date, allDay: boolean, item: any) => {
    if (e < from || s > to) return;
    if (String(item.component.getFirstPropertyValue('status') ?? '').toUpperCase() === 'CANCELLED') return;
    const summary = String(item.summary ?? ev.summary ?? '(无标题)').trim();
    const dur = (e.getTime() - s.getTime()) / 60000;
    const kind = classify(summary, dur, allDay, sub.kind);
    out.push({
      id: `${sub.id}:${ev.uid}:${s.toISOString()}`,
      source: sub.id,
      kind,
      external: false,
      title: summary,
      subject: matchSubject(`${summary} ${item.component.getFirstPropertyValue('categories') ?? ''}`, subjects),
      start: s.toISOString(),
      end: e.toISOString(),
      allDay,
      location: item.location ? String(item.location) : null,
      ddlType: kind === 'deadline' ? (EXAM_RE.test(summary) ? 'exam' : 'assignment') : null,
    });
  };
  for (const ev of masters.values()) {
    const allDay = !!ev.startDate?.isDate;
    if (ev.isRecurring()) {
      const it = ev.iterator();
      let next: any;
      let guard = 0;
      while ((next = it.next()) && guard++ < 3000) {
        const det = ev.getOccurrenceDetails(next);
        const s: Date = det.startDate.toJSDate();
        if (s > to) break;
        const e: Date = det.endDate ? det.endDate.toJSDate() : new Date(s.getTime() + (allDay ? 86400000 : 3600000));
        push(ev, s, e, allDay, det.item);
      }
    } else {
      const s: Date = ev.startDate.toJSDate();
      const e: Date = ev.endDate ? ev.endDate.toJSDate() : new Date(s.getTime() + (allDay ? 86400000 : 0));
      push(ev, s, e, allDay, ev);
    }
  }
  return out.sort((a, b) => a.start.localeCompare(b.start));
}

// ---------------------------------------------------------------- text builders
const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/([,;])/g, '\\$1');
const utc = (d: Date) => `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}00Z`;
const floating = (d: Date) => `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}T${pad(d.getHours())}${pad(d.getMinutes())}00`;
const dateOnly = (d: Date) => `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`;
const BYDAY = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];

function fold(line: string): string {
  const out: string[] = [];
  let cur = '';
  for (const ch of line) {
    if (new TextEncoder().encode(cur + ch).length > 74) {
      out.push(cur);
      cur = ' ' + ch;
    } else cur += ch;
  }
  out.push(cur);
  return out.join('\r\n');
}

export function vcalendar(name: string, events: string[][]): string {
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//ClassFlow//Notebook//ZH', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', `X-WR-CALNAME:${esc(name)}`];
  for (const e of events) lines.push('BEGIN:VEVENT', ...e, 'END:VEVENT');
  lines.push('END:VCALENDAR');
  return lines.map(fold).join('\r\n') + '\r\n';
}

export interface WeeklyTemplate {
  uid: string;
  title: string;
  weekday: number;
  start: string;
  end: string;
  location?: string;
  exdates?: Date[];
}

/** A weekly RRULE event, floating local time (like a ManageBac timetable feed). */
export function weeklyEvent(t: WeeklyTemplate, firstWeekMonday: Date, until: Date): string[] {
  const day = addDays(firstWeekMonday, (t.weekday + 6) % 7);
  const lines = [
    `UID:${t.uid}`,
    `DTSTAMP:${utc(new Date())}`,
    `DTSTART:${floating(atTime(day, t.start))}`,
    `DTEND:${floating(atTime(day, t.end))}`,
    `RRULE:FREQ=WEEKLY;BYDAY=${BYDAY[t.weekday]};UNTIL=${utc(until)}`,
    `SUMMARY:${esc(t.title)}`,
  ];
  if (t.location) lines.push(`LOCATION:${esc(t.location)}`);
  for (const x of t.exdates ?? []) lines.push(`EXDATE:${floating(atTime(x, t.start))}`);
  return lines;
}

export function singleEvent(uid: string, title: string, start: Date, end: Date | null, opts: { allDay?: boolean; location?: string; description?: string; alarmMin?: number } = {}): string[] {
  const lines = [`UID:${uid}`, `DTSTAMP:${utc(new Date())}`];
  if (opts.allDay) lines.push(`DTSTART;VALUE=DATE:${dateOnly(start)}`, `DTEND;VALUE=DATE:${dateOnly(addDays(start, 1))}`);
  else lines.push(`DTSTART:${utc(start)}`, `DTEND:${utc(end ?? start)}`);
  lines.push(`SUMMARY:${esc(title)}`);
  if (opts.location) lines.push(`LOCATION:${esc(opts.location)}`);
  if (opts.description) lines.push(`DESCRIPTION:${esc(opts.description)}`);
  if (opts.alarmMin) lines.push('BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${esc(title)}`, `TRIGGER:-PT${opts.alarmMin}M`, 'END:VALARM');
  return lines;
}

const PRI: Record<string, string> = { P0: '🔴', P1: '🟡', P2: '🟢', P3: '⚪️' };

/** Export AI-planned blocks + external courses; every block carries a 15-minute VALARM. */
export function buildExport(tasks: Task[], blocks: Block[], courses: ExternalCourse[], manual: CalEvent[], now: Date): string {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const events: string[][] = [];
  const since = addDays(now, -14).getTime();
  for (const b of blocks) {
    const t = byId.get(b.taskId);
    if (!t || new Date(b.end).getTime() < since) continue;
    const part = b.parts > 1 ? ` (${b.part}/${b.parts})` : '';
    const desc = [`优先级 ${t.priority}（${t.score} 分）`, t.deadline ? `截止 ${new Date(t.deadline).toLocaleString('zh-CN', { hour12: false })}` : '', b.reason].filter(Boolean).join('\n');
    events.push(singleEvent(`classflow-block-${b.id}`, `${t.status === 'done' ? '✓' : PRI[t.priority] ?? ''} ${t.title}${part}`, new Date(b.start), new Date(b.end), { description: desc, alarmMin: 15 }));
  }
  const monday = startOfWeek(now);
  for (const c of courses) {
    const ev = weeklyEvent({ uid: `classflow-course-${c.id}`, title: `📘 ${c.title}`, weekday: c.weekday, start: c.start, end: c.end, location: c.location }, monday, addDays(monday, 7 * 26));
    ev.push('BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${esc(c.title)}`, 'TRIGGER:-PT15M', 'END:VALARM');
    events.push(ev);
  }
  for (const e of manual) events.push(singleEvent(`classflow-event-${e.id}`, `📘 ${e.title}`, new Date(e.start), new Date(e.end), { location: e.location ?? undefined, alarmMin: 15 }));
  return vcalendar('ClassFlow · AI 排程', events);
}
