import ical from 'node-ical';
import icalGen, { ICalAlarmType, ICalEventRepeatingFreq, ICalWeekday } from 'ical-generator';
import type { Block, CalEvent, ExternalCourse, SubjectDef, Subscription, Task } from '../shared/types.ts';
import { matchSubject } from './subjects.ts';
import { classify } from './classify.ts';
export { classify };
import { addDays, atTime, DAY, startOfWeek, timezone } from './time.ts';

const EXAM_RE = /\b(exam|test|quiz|mock|assessment)\b|考试|测验|小测|模考/i;

function str(v: unknown): string {
  if (v == null) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'object' && 'val' in (v as any)) return String((v as any).val ?? '');
  return String(v);
}

export function normalizeIcsUrl(url: string): string {
  const u = url.trim();
  if (/^webcals?:\/\//i.test(u)) return u.replace(/^webcals?:\/\//i, 'https://');
  return u;
}

function isPrivateHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '');
  if (h === 'localhost' || h === '::1' || h === '0.0.0.0' || h.endsWith('.local') || h.endsWith('.internal')) return true;
  if (/^(127\.|10\.|169\.254\.|192\.168\.|0\.)/.test(h)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(h)) return true;
  if (/^(fc|fd|fe80)/i.test(h)) return true;
  return false;
}

export function isValidSubscriptionUrl(url: string): boolean {
  const u = url.trim();
  if (/^demo:\/\//.test(u)) return true;
  if (!/^(https?|webcals?):\/\/[^\s]+$/i.test(u)) return false;
  try {
    const parsed = new URL(normalizeIcsUrl(u));
    const multi = process.env.CLASSFLOW_MULTIUSER === '1' || process.env.CLASSFLOW_MULTIUSER === 'true';
    if (multi && isPrivateHost(parsed.hostname)) return false;
    return true;
  } catch {
    return false;
  }
}

export async function fetchIcsText(url: string, demoProvider?: (url: string) => string | null): Promise<string> {
  if (url.startsWith('demo://')) {
    const text = demoProvider?.(url);
    if (!text) throw new Error('未知的演示订阅');
    return text;
  }
  const target = normalizeIcsUrl(url);
  let res: Response;
  try {
    res = await fetch(target, { headers: { 'user-agent': 'ClassFlow/1.0 (+ics sync)' }, signal: AbortSignal.timeout(20_000) });
  } catch (e: any) {
    const host = (() => {
      try {
        return new URL(target).host;
      } catch {
        return target;
      }
    })();
    throw new Error(e?.name === 'TimeoutError' ? `连接 ${host} 超时（20 秒），稍后再试` : `连不上 ${host}，检查链接或网络`);
  }
  if (!res.ok) throw new Error(`订阅拉取失败 HTTP ${res.status}`);
  const text = await res.text();
  if (!text.includes('BEGIN:VCALENDAR')) throw new Error('返回内容不是 iCalendar (.ics) 格式');
  return text;
}

/** Parse an .ics body and fully expand RRULEs into concrete CalEvents within [from, to]. */
export function parseIcs(
  text: string,
  sub: Pick<Subscription, 'id' | 'kind'>,
  subjects: SubjectDef[],
  window: { from: Date; to: Date },
  opts: { external?: boolean } = {},
): CalEvent[] {
  const data = ical.sync.parseICS(text);
  const out: CalEvent[] = [];
  for (const comp of Object.values(data)) {
    if (!comp || (comp as any).type !== 'VEVENT') continue;
    const ev = comp as any;
    if (ev.recurrenceid) continue; // overrides are applied through the parent's expansion
    if (String(ev.status ?? '').toUpperCase() === 'CANCELLED') continue;
    const instances = ical.expandRecurringEvent(ev, { from: window.from, to: window.to, expandOngoing: true });
    for (const inst of instances) {
      const summary = str(inst.summary) || str(inst.event.summary) || '(无标题)';
      const start = new Date(inst.start);
      let end = inst.end ? new Date(inst.end) : new Date(start);
      if (inst.isFullDay && end.getTime() <= start.getTime()) end = new Date(start.getTime() + DAY);
      const durMin = (end.getTime() - start.getTime()) / 60000;
      const kind = classify(summary, durMin, inst.isFullDay, sub.kind);
      const location = str(inst.event.location) || null;
      const subject = matchSubject(`${summary} ${str(inst.event.categories ?? '')}`, subjects);
      out.push({
        id: `${sub.id}:${ev.uid}:${start.toISOString()}`,
        source: sub.id,
        kind,
        external: !!opts.external,
        title: summary.trim(),
        subject,
        start: start.toISOString(),
        end: end.toISOString(),
        allDay: inst.isFullDay,
        location,
        ddlType: kind === 'deadline' ? (EXAM_RE.test(summary) ? 'exam' : 'assignment') : null,
      });
    }
  }
  out.sort((a, b) => a.start.localeCompare(b.start));
  return out;
}

export { dueTime } from './due.ts';

// ---------------- recurring external courses ----------------
const WD: ICalWeekday[] = [ICalWeekday.SU, ICalWeekday.MO, ICalWeekday.TU, ICalWeekday.WE, ICalWeekday.TH, ICalWeekday.FR, ICalWeekday.SA];

export { expandCourses } from './courses.ts';

// ---------------- export ----------------
const PRIORITY_EMOJI: Record<string, string> = { P0: '🔴', P1: '🟡', P2: '🟢', P3: '⚪️' };

export function buildExportIcs(input: {
  tasks: Task[];
  blocks: Block[];
  courses: ExternalCourse[];
  manualCourses: CalEvent[];
  now: Date;
}): string {
  const tz = timezone();
  const cal = icalGen({ name: 'ClassFlow · AI 排程', prodId: { company: 'classflow', product: 'classflow', language: 'ZH' }, ttl: 60 * 30 });
  cal.timezone(tz);
  const taskById = new Map(input.tasks.map((t) => [t.id, t]));
  const since = addDays(input.now, -14).getTime();
  for (const b of input.blocks) {
    const t = taskById.get(b.taskId);
    if (!t || new Date(b.end).getTime() < since) continue;
    const part = b.parts > 1 ? ` (${b.part}/${b.parts})` : '';
    const ev = cal.createEvent({
      id: `classflow-block-${b.id}`,
      start: new Date(b.start),
      end: new Date(b.end),
      timezone: tz,
      summary: `${t.status === 'done' ? '✓ ' : PRIORITY_EMOJI[t.priority] ?? ''} ${t.title}${part}`.trim(),
      description: [`优先级 ${t.priority}（${t.score} 分）`, t.deadline ? `截止：${new Date(t.deadline).toLocaleString('zh-CN', { hour12: false })}` : '', b.reason].filter(Boolean).join('\n'),
      categories: t.subject ? [{ name: t.subject }] : [],
    });
    ev.createAlarm({ type: ICalAlarmType.display, trigger: 15 * 60, description: `15 分钟后开始：${t.title}` });
  }
  const weekStart = startOfWeek(input.now);
  for (const c of input.courses) {
    const first = addDays(weekStart, (c.weekday + 6) % 7);
    const ev = cal.createEvent({
      id: `classflow-course-${c.id}`,
      start: atTime(first, c.start),
      end: atTime(first, c.end),
      timezone: tz,
      summary: `📘 ${c.title}`,
      location: c.location || undefined,
      repeating: { freq: ICalEventRepeatingFreq.WEEKLY, byDay: [WD[c.weekday]] },
    });
    ev.createAlarm({ type: ICalAlarmType.display, trigger: 15 * 60 });
  }
  for (const e of input.manualCourses) {
    const ev = cal.createEvent({ id: `classflow-event-${e.id}`, start: new Date(e.start), end: new Date(e.end), timezone: tz, summary: `📘 ${e.title}`, location: e.location || undefined });
    ev.createAlarm({ type: ICalAlarmType.display, trigger: 15 * 60 });
  }
  return cal.toString();
}
