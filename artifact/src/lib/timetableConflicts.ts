import type { ImportedCourseItem } from '../ops.ts';
import { hmToMin } from '../../../server/time.ts';

export interface ElectiveOption {
  title: string;
  count: number;
  indices: number[];
}

export interface ElectiveConflictGroup {
  id: string;
  weekdays: number[];
  sampleTime: string;
  rowIndices: number[];
  options: ElectiveOption[];
}

const normTitle = (t: string) => t.trim().toLowerCase().replace(/\s+/g, ' ');

function validTime(c: ImportedCourseItem): boolean {
  return /^\d{2}:\d{2}$/.test(c.start) && /^\d{2}:\d{2}$/.test(c.end) && hmToMin(c.end) > hmToMin(c.start);
}

/** Compute indices of currently selected courses that overlap in time on the same weekday. */
export function activeOverlapIndices(courses: ImportedCourseItem[], selected: boolean[]): Set<number> {
  const bad = new Set<number>();
  for (let i = 0; i < courses.length; i++) {
    if (!selected[i] || !validTime(courses[i])) continue;
    for (let j = i + 1; j < courses.length; j++) {
      if (!selected[j] || courses[i].weekday !== courses[j].weekday || !validTime(courses[j])) continue;
      if (hmToMin(courses[i].start) < hmToMin(courses[j].end) && hmToMin(courses[i].end) > hmToMin(courses[j].start)) {
        bad.add(i);
        bad.add(j);
      }
    }
  }
  return bad;
}

/**
 * Detect parallel elective/track slots in a school master timetable (like aSc Timetables) and merge
 * identical track sets across Mon–Fri so picking one track (e.g. "AP PhyC-M C2") updates the whole week in 1 click.
 */
export function buildConflictGroups(courses: ImportedCourseItem[]): ElectiveConflictGroup[] {
  // 1. Find connected overlapping clusters per weekday
  interface RawCluster {
    weekday: number;
    sampleTime: string;
    indices: number[];
    titleSet: Set<string>;
  }
  const rawClusters: RawCluster[] = [];
  const byDay = new Map<number, number[]>();
  courses.forEach((c, idx) => {
    if (!validTime(c)) return;
    const arr = byDay.get(c.weekday) ?? [];
    arr.push(idx);
    byDay.set(c.weekday, arr);
  });

  for (const [weekday, indices] of byDay) {
    const sorted = [...indices].sort((a, b) => hmToMin(courses[a].start) - hmToMin(courses[b].start) || hmToMin(courses[b].end) - hmToMin(courses[a].end));
    let cur: number[] = [];
    let curEnd = -1;
    const flush = () => {
      if (cur.length >= 2) {
        const titleSet = new Set(cur.map((i) => normTitle(courses[i].title)));
        if (titleSet.size >= 2) {
          const minS = Math.min(...cur.map((i) => hmToMin(courses[i].start)));
          const maxE = Math.max(...cur.map((i) => hmToMin(courses[i].end)));
          const fmt = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
          rawClusters.push({ weekday, sampleTime: `${fmt(minS)}–${fmt(maxE)}`, indices: [...cur], titleSet });
        }
      }
      cur = [];
      curEnd = -1;
    };
    for (const idx of sorted) {
      const s = hmToMin(courses[idx].start);
      const e = hmToMin(courses[idx].end);
      if (cur.length && s >= curEnd) flush();
      cur.push(idx);
      if (e > curEnd) curEnd = e;
    }
    flush();
  }

  // 2. Merge clusters across weekdays when competing option sets overlap >= 50%
  const merged: { weekdays: Set<number>; sampleTime: string; indices: Set<number>; titleSet: Set<string> }[] = [];
  for (const rc of rawClusters) {
    let target: (typeof merged)[number] | null = null;
    for (const m of merged) {
      let common = 0;
      for (const t of rc.titleSet) if (m.titleSet.has(t)) common++;
      const denom = Math.min(rc.titleSet.size, m.titleSet.size);
      if (denom > 0 && common / denom >= 0.5) {
        target = m;
        break;
      }
    }
    if (!target) {
      merged.push({
        weekdays: new Set([rc.weekday]),
        sampleTime: rc.sampleTime,
        indices: new Set(rc.indices),
        titleSet: new Set(rc.titleSet),
      });
    } else {
      target.weekdays.add(rc.weekday);
      for (const idx of rc.indices) target.indices.add(idx);
      for (const t of rc.titleSet) target.titleSet.add(t);
    }
  }

  const wdOrder = (w: number) => (w === 0 ? 7 : w);
  return merged.map((m, idx) => {
    const rowIndices = [...m.indices].sort((a, b) => a - b);
    const byOpt = new Map<string, { title: string; indices: number[] }>();
    for (const i of rowIndices) {
      const k = normTitle(courses[i].title);
      const cur = byOpt.get(k) ?? { title: courses[i].title.trim(), indices: [] };
      cur.indices.push(i);
      byOpt.set(k, cur);
    }
    const options: ElectiveOption[] = [...byOpt.values()]
      .map((o) => ({ title: o.title, count: o.indices.length, indices: o.indices }))
      .sort((a, b) => b.count - a.count || a.title.localeCompare(b.title));
    return {
      id: `grp-${idx}`,
      weekdays: [...m.weekdays].sort((a, b) => wdOrder(a) - wdOrder(b)),
      sampleTime: m.sampleTime,
      rowIndices,
      options,
    };
  });
}

/** Pick one option in an elective conflict group (or null for "skip this slot"), syncing across all days in that group. */
export function applyElectiveChoice(
  courses: ImportedCourseItem[],
  selected: boolean[],
  group: ElectiveConflictGroup,
  chosenTitle: string | null,
): boolean[] {
  const next = [...selected];
  const want = chosenTitle == null ? null : normTitle(chosenTitle);
  for (const idx of group.rowIndices) {
    next[idx] = want != null && normTitle(courses[idx].title) === want;
  }
  return next;
}
