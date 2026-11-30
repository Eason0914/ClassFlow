// Local wall-clock helpers. The server runs in the student's timezone (TZ env, default system).

export const MIN = 60_000;
export const HOUR = 60 * MIN;
export const DAY = 24 * HOUR;

export const WEEKDAY_ZH = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

export function parseHM(hm: string): { h: number; m: number } {
  const [h, m] = hm.split(':').map((x) => parseInt(x, 10));
  return { h: h || 0, m: m || 0 };
}

export function hmToMin(hm: string): number {
  const { h, m } = parseHM(hm);
  return h * 60 + m;
}

export function pad(n: number): string {
  return String(n).padStart(2, '0');
}

export function fmtHM(d: Date): string {
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function fmtDate(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function fmtMD(d: Date): string {
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

/** "12/04 周五 19:30" */
export function fmtNice(d: Date, now?: Date): string {
  if (now) {
    const diff = Math.round((startOfDay(d).getTime() - startOfDay(now).getTime()) / DAY);
    const label = diff === 0 ? '今天' : diff === 1 ? '明天' : diff === 2 ? '后天' : `${fmtMD(d)} ${WEEKDAY_ZH[d.getDay()]}`;
    return `${label} ${fmtHM(d)}`;
  }
  return `${fmtMD(d)} ${WEEKDAY_ZH[d.getDay()]} ${fmtHM(d)}`;
}

export function startOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

export function addDays(d: Date, n: number): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n, d.getHours(), d.getMinutes(), d.getSeconds(), d.getMilliseconds());
}

export function atTime(day: Date, hm: string): Date {
  const { h, m } = parseHM(hm);
  return new Date(day.getFullYear(), day.getMonth(), day.getDate(), h, m);
}

/** Monday 00:00 of the week containing d. */
export function startOfWeek(d: Date): Date {
  const s = startOfDay(d);
  const dow = (s.getDay() + 6) % 7;
  return addDays(s, -dow);
}

export function ceilTo(d: Date, minutes: number): Date {
  const step = minutes * MIN;
  return new Date(Math.ceil(d.getTime() / step) * step);
}

export function sameDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

/** Parse "YYYY-MM-DDTHH:MM" (local) or full ISO. */
export function parseLocal(s: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?$/.exec(s.trim());
  if (m) return new Date(+m[1], +m[2] - 1, +m[3], m[4] ? +m[4] : 0, m[5] ? +m[5] : 0);
  const d = new Date(s);
  return isNaN(d.getTime()) ? null : d;
}

export function toLocalInput(d: Date): string {
  return `${fmtDate(d)}T${fmtHM(d)}`;
}

export function fmtDuration(min: number): string {
  if (min < 60) return `${Math.round(min)} 分钟`;
  const h = Math.floor(min / 60);
  const m = Math.round(min % 60);
  return m ? `${h} 小时 ${m} 分` : `${h} 小时`;
}

export function uid(prefix = ''): string {
  return prefix + Math.random().toString(36).slice(2, 8) + Date.now().toString(36).slice(-4);
}

export function timezone(): string {
  return (typeof process !== 'undefined' && process.env?.TZ) || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
}
