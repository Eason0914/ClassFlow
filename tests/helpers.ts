import { buildDemo } from '../artifact/src/demo.ts';
import { classesIn } from '../artifact/src/engine.ts';
import type { AppData } from '../artifact/src/model.ts';
import { nodeParse } from '../server/service.ts';

/** Monday 2026-11-30 12:40 (Asia/Shanghai) — a school day with classes before and after. */
export const MON = () => new Date(2026, 10, 30, 12, 40);

export function demo(now = MON()): AppData {
  return buildDemo(now, nodeParse);
}

/** Every block that overlaps a class (+ the configured buffer), sleep is checked separately. */
export function overlapsWithClasses(d: AppData, bufferMin = d.settings.bufferMin) {
  const from = new Date(2026, 10, 20);
  const to = new Date(2026, 11, 31);
  const cls = classesIn(d, from, to);
  const hits: string[] = [];
  for (const b of d.blocks.filter((x) => !x.locked)) {
    const bs = +new Date(b.start);
    const be = +new Date(b.end);
    for (const c of cls) {
      const cs = +new Date(c.start) - bufferMin * 60000;
      const ce = +new Date(c.end) + bufferMin * 60000;
      if (bs < ce && cs < be) hits.push(`${b.taskId} ${b.start} × ${c.title} ${c.start}`);
    }
  }
  return hits;
}
