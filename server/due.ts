import type { CalEvent } from '../shared/types.ts';
import { atTime } from './time.ts';

/** The moment a deadline event is "due". All-day DDLs are treated as due before school (08:00). */
export function dueTime(e: CalEvent): Date {
  if (e.allDay) {
    const d = new Date(e.start);
    return atTime(new Date(d.getFullYear(), d.getMonth(), d.getDate()), '08:00');
  }
  return new Date(e.start);
}
