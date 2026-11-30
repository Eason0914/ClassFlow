import type { Grade, Scale, SubjectDef, Target, TimeLog, WeakSubject } from '../shared/types.ts';

export const DEFAULT_SUBJECTS: SubjectDef[] = [
  { name: 'Math AA HL', aliases: ['数学', 'math', 'maths', 'aa', '微积分', 'calculus'], scale: 'ib', kind: 'school' },
  { name: 'Physics HL', aliases: ['物理', 'physics', 'phys', '力学', '电学'], scale: 'ib', kind: 'school' },
  { name: 'Economics HL', aliases: ['经济', 'econ', 'economics', '经济学'], scale: 'ib', kind: 'school' },
  { name: 'English A SL', aliases: ['英语', '英文', 'english', 'lang lit', 'langlit', 'eng'], scale: 'ib', kind: 'school' },
  { name: 'Chinese B SL', aliases: ['中文', '语文', 'chinese', '汉语'], scale: 'ib', kind: 'school' },
  { name: 'TOK', aliases: ['tok', '知识论', 'theory of knowledge'], scale: 'ib', kind: 'school' },
  { name: 'SAT', aliases: ['sat', '单词', 'vocab', 'vocabulary', '阅读套题', '模考', 'digital sat'], scale: 'sat', kind: 'external' },
];

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, ' ');

/** Find which subject a free-text string refers to (longest alias wins). */
export function matchSubject(text: string, subjects: SubjectDef[]): string | null {
  const t = norm(text);
  let best: { name: string; len: number } | null = null;
  for (const s of subjects) {
    for (const a of [s.name, ...s.aliases]) {
      const al = norm(a);
      if (!al) continue;
      const isAscii = /^[a-z0-9 ]+$/.test(al);
      const hit = isAscii ? new RegExp(`(^|[^a-z])${al.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^a-z])`).test(t) : t.includes(al);
      if (hit && (!best || al.length > best.len)) best = { name: s.name, len: al.length };
    }
  }
  return best?.name ?? null;
}

export function subjectDef(name: string | null, subjects: SubjectDef[]): SubjectDef | undefined {
  return subjects.find((s) => s.name === name);
}

export function scaleMax(scale: Scale): number {
  return scale === 'ib' ? 7 : scale === 'sat' ? 1600 : 100;
}

export function inferScale(score: number, max: number | null | undefined, subj?: SubjectDef): Scale {
  if (max === 7) return 'ib';
  if (max === 1600) return 'sat';
  if (max && max !== 7 && max !== 1600) return 'percent';
  if (subj?.scale === 'sat' || score > 100) return 'sat';
  if (score <= 7 && subj?.scale !== 'percent') return 'ib';
  return 'percent';
}

export function defaultTarget(scale: Scale): number {
  return scale === 'ib' ? 6 : scale === 'sat' ? 1500 : 85;
}

/** Normalised 0..1 score; percent-type grades with arbitrary max (e.g. 18/25) are rescaled. */
export function normScore(score: number, max: number): number {
  return max > 0 ? score / max : 0;
}

/** Subjects whose most recent grade is below target → small scheduling boost. */
export function weakSubjects(grades: Grade[], targets: Target[]): WeakSubject[] {
  const out: WeakSubject[] = [];
  const bySubject = new Map<string, Grade[]>();
  for (const g of grades) {
    if (!bySubject.has(g.subject)) bySubject.set(g.subject, []);
    bySubject.get(g.subject)!.push(g);
  }
  for (const [subject, list] of bySubject) {
    const t = targets.find((x) => x.subject === subject);
    if (!t) continue;
    list.sort((a, b) => a.date.localeCompare(b.date));
    const latest = list[list.length - 1];
    const tMax = scaleMax(t.scale);
    const latestNorm = normScore(latest.score, latest.max);
    const targetNorm = t.target / tMax;
    if (latestNorm + 1e-9 < targetNorm) {
      const gap = targetNorm - latestNorm;
      const boost = Math.max(4, Math.min(10, Math.round(4 + gap * 30)));
      out.push({ subject, latest: latest.score, target: t.target, max: latest.max, boost });
    }
  }
  return out;
}

/** actual / estimate ratio per subject (needs ≥3 logs), clamped to a sane band. Key '*' = overall. */
export function calibration(logs: TimeLog[]): Record<string, number> {
  const agg = new Map<string, { a: number; e: number; n: number }>();
  const add = (k: string, l: TimeLog) => {
    const v = agg.get(k) ?? { a: 0, e: 0, n: 0 };
    v.a += l.actualMin;
    v.e += l.estimateMin;
    v.n += 1;
    agg.set(k, v);
  };
  for (const l of logs) {
    if (!l.estimateMin || !l.actualMin) continue;
    add('*', l);
    if (l.subject) add(l.subject, l);
  }
  const out: Record<string, number> = {};
  for (const [k, v] of agg) {
    if (v.n >= 3 && v.e > 0) out[k] = Math.round(Math.max(0.8, Math.min(1.5, v.a / v.e)) * 100) / 100;
  }
  return out;
}

export function fmtScore(score: number, max: number): string {
  if (max === 1600) return String(score);
  if (max === 7) return `${score}/7`;
  if (max === 100) return `${score}`;
  return `${score}/${max}`;
}
