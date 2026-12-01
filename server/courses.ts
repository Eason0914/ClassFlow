import type { CalEvent, ExternalCourse } from '../shared/types.ts';
import { addDays, atTime, fmtDate } from './time.ts';

/** Concrete occurrences of weekly recurring courses (school timetable + external courses) inside [from, to]. */
export function expandCourses(courses: ExternalCourse[], from: Date, to: Date): CalEvent[] {
  const out: CalEvent[] = [];
  let day = new Date(from.getFullYear(), from.getMonth(), from.getDate());
  while (day <= to) {
    const dateKey = fmtDate(day);
    for (const c of courses) {
      if (c.weekday !== day.getDay()) continue;
      if (c.exdates?.includes(dateKey)) continue;
      const s = atTime(day, c.start);
      const e = atTime(day, c.end);
      if (e <= s) continue;
      out.push({
        id: `course:${c.id}:${s.toISOString()}`,
        source: `course:${c.id}`,
        kind: 'class',
        external: c.kind !== 'school',
        title: c.title,
        subject: c.subject,
        start: s.toISOString(),
        end: e.toISOString(),
        allDay: false,
        location: c.location || null,
        ddlType: null,
      });
    }
    day = addDays(day, 1);
  }
  return out;
}

