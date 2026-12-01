import type { Curriculum, Grade, Scale, SubjectDef, Target, TimeLog, WeakSubject } from '../shared/types.ts';

export const DEFAULT_SUBJECTS: SubjectDef[] = [
  { name: 'Math AA HL', aliases: ['数学', 'math', 'maths', 'aa', '微积分', 'calculus'], scale: 'ib', kind: 'school' },
  { name: 'Physics HL', aliases: ['物理', 'physics', 'phys', '力学', '电学'], scale: 'ib', kind: 'school' },
  { name: 'Economics HL', aliases: ['经济', 'econ', 'economics', '经济学'], scale: 'ib', kind: 'school' },
  { name: 'English A SL', aliases: ['英语', '英文', 'english', 'lang lit', 'langlit', 'eng'], scale: 'ib', kind: 'school' },
  { name: 'Chinese B SL', aliases: ['中文', '语文', 'chinese', '汉语'], scale: 'ib', kind: 'school' },
  { name: 'TOK', aliases: ['tok', '知识论', 'theory of knowledge'], scale: 'ib', kind: 'school' },
  { name: 'SAT', aliases: ['sat', '单词', 'vocab', 'vocabulary', '阅读套题', '模考', 'digital sat'], scale: 'sat', kind: 'external' },
];

export const AP_SUBJECTS: SubjectDef[] = [
  { name: 'AP Calculus BC', aliases: ['微积分', '微积分bc', 'calc bc', 'calculus bc', 'calculus', 'calc', '数学', 'math'], scale: 'percent', kind: 'school' },
  { name: 'AP Calculus AB', aliases: ['微积分ab', 'calc ab', 'calculus ab'], scale: 'percent', kind: 'school' },
  { name: 'AP Physics C', aliases: ['物理', '物理c', 'physics c', 'physics', 'phys', '力学', '电磁学'], scale: 'percent', kind: 'school' },
  { name: 'AP Physics 1', aliases: ['物理1', 'physics 1', 'phys 1'], scale: 'percent', kind: 'school' },
  { name: 'AP Chemistry', aliases: ['化学', 'chem', 'chemistry', 'ap chem'], scale: 'percent', kind: 'school' },
  { name: 'AP Biology', aliases: ['生物', 'bio', 'biology', 'ap bio'], scale: 'percent', kind: 'school' },
  { name: 'AP CSA', aliases: ['csa', 'ap cs', '计算机', 'computer science', 'java', 'cs'], scale: 'percent', kind: 'school' },
  { name: 'AP Microeconomics', aliases: ['微观经济', '微观', 'micro', 'microecon', '经济', 'econ', 'economics'], scale: 'percent', kind: 'school' },
  { name: 'AP Macroeconomics', aliases: ['宏观经济', '宏观', 'macro', 'macroecon'], scale: 'percent', kind: 'school' },
  { name: 'AP Statistics', aliases: ['统计', '统计学', 'stats', 'statistics', 'ap stat'], scale: 'percent', kind: 'school' },
  { name: 'AP Psychology', aliases: ['心理', '心理学', 'psych', 'psychology'], scale: 'percent', kind: 'school' },
  { name: 'AP US History', aliases: ['美史', '美国史', 'apush', 'us history', '历史', 'history'], scale: 'percent', kind: 'school' },
  { name: 'AP World History', aliases: ['世界史', 'whap', 'world history'], scale: 'percent', kind: 'school' },
  { name: 'AP English Lang', aliases: ['英语', '英文', 'english', 'ap lang', 'lang', '英文写作'], scale: 'percent', kind: 'school' },
  { name: 'AP English Lit', aliases: ['ap lit', 'lit', '英文文学'], scale: 'percent', kind: 'school' },
  { name: 'AP Chinese', aliases: ['中文', '语文', 'chinese', '汉语'], scale: 'percent', kind: 'school' },
  { name: 'SAT', aliases: ['sat', '单词', 'vocab', 'vocabulary', '阅读套题', '模考', 'digital sat'], scale: 'sat', kind: 'external' },
  { name: 'TOEFL', aliases: ['托福', 'toefl', '听力', '口语'], scale: 'percent', kind: 'external' },
];

export function subjectsForCurriculum(curriculum: Curriculum = 'ap'): SubjectDef[] {
  return (curriculum === 'ib' ? DEFAULT_SUBJECTS : AP_SUBJECTS).map((s) => ({ ...s, aliases: [...s.aliases] }));
}

export function ensureSubjectsForNames(existing: SubjectDef[], names: string[], curriculum: Curriculum = 'ap'): SubjectDef[] {
  const out = existing.map((s) => ({ ...s, aliases: [...s.aliases] }));
  for (const raw of names) {
    const name = raw.trim();
    if (!name) continue;
    if (out.some((s) => s.name.toLowerCase() === name.toLowerCase())) continue;
    const preset = AP_SUBJECTS.find((s) => s.name.toLowerCase() === name.toLowerCase()) ?? DEFAULT_SUBJECTS.find((s) => s.name.toLowerCase() === name.toLowerCase());
    if (preset) {
      out.push({ ...preset, aliases: [...preset.aliases] });
      continue;
    }
    const isSat = /\bsat\b/i.test(name);
    const scale: Scale = isSat ? 'sat' : curriculum === 'ib' ? 'ib' : 'percent';
    const shortAlias = name.replace(/^AP\s+/i, '').trim().toLowerCase();
    const aliases = [...new Set([name.toLowerCase(), ...(shortAlias && shortAlias !== name.toLowerCase() ? [shortAlias] : [])])];
    out.push({ name, aliases, scale, kind: isSat ? 'external' : 'school' });
  }
  return out;
}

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
  return scale === 'ap' ? 5 : scale === 'ib' ? 7 : scale === 'sat' ? 1600 : 100;
}

export function inferScale(score: number, max: number | null | undefined, subj?: SubjectDef): Scale {
  if (max === 5) return 'ap';
  if (max === 7) return 'ib';
  if (max === 1600) return 'sat';
  if (max && max !== 5 && max !== 7 && max !== 1600) return 'percent';
  if (subj?.scale === 'sat' || score > 100) return 'sat';
  if (score <= 5 && subj?.scale === 'ap') return 'ap';
  if (score <= 7 && subj?.scale !== 'percent') return 'ib';
  return 'percent';
}

export function defaultTarget(scale: Scale): number {
  return scale === 'ap' ? 5 : scale === 'ib' ? 6 : scale === 'sat' ? 1500 : 90;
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
  if (max === 5) return `${score}/5`;
  if (max === 7) return `${score}/7`;
  if (max === 100) return `${score}`;
  return `${score}/${max}`;
}
