import type { Subscription } from '../shared/types.ts';

const DDL_RE = /\b(due|deadline|assignment|assessment|homework|submit|submission|draft|exam|test|quiz|mock|IA|EE)\b|截止|提交|作业|测验|考试|小测|模考|交/i;

export function classify(summary: string, durationMin: number, allDay: boolean, kind: Subscription['kind']): 'class' | 'deadline' {
  if (kind === 'timetable') return 'class';
  if (kind === 'deadlines') return 'deadline';
  if (allDay || durationMin <= 5) return 'deadline';
  return DDL_RE.test(summary) ? 'deadline' : 'class';
}

