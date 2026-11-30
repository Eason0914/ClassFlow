// Realistic demo notebook: IB timetable + ManageBac DDL feed (generated as real .ics with RRULE/EXDATE
// and parsed back through the same importer), SAT weekly classes, 6 weeks of grades, 3 weeks of focus logs.
import { addDays, atTime, startOfDay, startOfWeek, uid } from '../../server/time.ts';
import { parseIcsText, singleEvent, vcalendar, weeklyEvent, type WeeklyTemplate } from './icsb.ts';
import { emptyData, type AppData, type Mood } from './model.ts';
import { newTask, replan } from './engine.ts';

const P = [
  ['08:00', '09:20'],
  ['09:40', '11:00'],
  ['11:10', '12:30'],
  ['13:30', '14:50'],
  ['15:00', '16:20'],
];
const ROOM: Record<string, string> = {
  'Math AA HL': 'Room 204',
  'Physics HL': 'Lab 2',
  'Economics HL': 'Room 311',
  'English A SL': 'Room 108',
  'Chinese B SL': 'Room 115',
  TOK: 'Library Seminar',
  'CAS / Advisory': 'Hall B',
};
// Mon..Fri, five periods each ('' = free period)
const GRID: string[][] = [
  ['Math AA HL', 'Physics HL', 'English A SL', 'Economics HL', 'TOK'],
  ['Physics HL', 'Chinese B SL', 'Math AA HL', 'English A SL', ''],
  ['Economics HL', 'Math AA HL', 'Physics HL', 'Chinese B SL', 'CAS / Advisory'],
  ['English A SL', 'Economics HL', 'Math AA HL', 'Physics HL', 'Chinese B SL'],
  ['Chinese B SL', 'Physics HL', 'Economics HL', 'Math AA HL', ''],
];

export const DEMO_TIMETABLE = 'demo://managebac/timetable';
export const DEMO_DEADLINES = 'demo://managebac/deadlines';

export function demoTimetableIcs(now: Date): string {
  const monday = startOfWeek(now);
  const termStart = addDays(monday, -7 * 8);
  const until = addDays(monday, 7 * 10);
  const events: string[][] = [];
  GRID.forEach((day, di) =>
    day.forEach((subj, pi) => {
      if (!subj) return;
      const t: WeeklyTemplate = { uid: `mb-tt-${di}-${pi}@demo.managebac`, title: subj, weekday: di + 1, start: P[pi][0], end: P[pi][1], location: ROOM[subj] };
      // teacher-training day next Thursday afternoon: Physics P4 cancelled → EXDATE
      if (di === 3 && pi === 3) t.exdates = [addDays(monday, 7 + 3)];
      events.push(weeklyEvent(t, termStart, until));
    }),
  );
  return vcalendar('ManageBac Timetable', events);
}

export function demoDeadlinesIcs(now: Date): string {
  const today = startOfDay(now);
  const at = (d: number, hm: string) => atTime(addDays(today, d), hm);
  const list: [string, Date, boolean][] = [
    ['Economics HL: Quiz — Unit 2.3 Elasticity', at(-3, '09:40'), false],
    ['Math AA HL: Problem Set 7C (Integration by parts)', at(1, '08:00'), false],
    ['Chinese B SL: Individual Oral 准备提纲', at(2, '23:59'), false],
    ['English A SL: Paper 1 Practice Essay', at(3, '15:00'), false],
    ['Physics HL: IA Draft — Data Processing & Uncertainty', at(4, '23:59'), false],
    ['Economics HL: IA Commentary 1 — article selection', at(6, '00:00'), true],
    ['Math AA HL: Unit Test — Integration', at(8, '08:00'), false],
    ['TOK: Exhibition Commentary Draft', at(9, '23:59'), false],
  ];
  return vcalendar(
    'ManageBac Tasks',
    list.map(([title, d, allDay], i) => singleEvent(`mb-ddl-${i}@demo.managebac`, title, d, allDay ? null : d, { allDay })),
  );
}

export function demoProvider(url: string, now: Date): string | null {
  if (url === DEMO_TIMETABLE) return demoTimetableIcs(now);
  if (url === DEMO_DEADLINES) return demoDeadlinesIcs(now);
  return null;
}

function rng(seed: number) {
  return () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
}

export function buildDemo(now: Date, parseOrICAL?: any): AppData {
  const parse = typeof parseOrICAL === 'function' && !parseOrICAL.Component ? parseOrICAL : (t: string, sub: any, subj: any, f: Date, to2: Date) => parseIcsText(t, sub, subj, f, to2, parseOrICAL);
  const d = emptyData();
  d.demo = true;
  const S = d.settings;
  const from = addDays(startOfDay(now), -56);
  const to = addDays(startOfDay(now), 70);
  d.subscriptions = [
    { id: 'mb-timetable', name: 'ManageBac · Timetable（演示）', url: DEMO_TIMETABLE, kind: 'timetable', lastSync: now.toISOString(), lastError: null, eventCount: 0 },
    { id: 'mb-deadlines', name: 'ManageBac · Tasks & DDL（演示）', url: DEMO_DEADLINES, kind: 'deadlines', lastSync: now.toISOString(), lastError: null, eventCount: 0 },
  ];
  for (const sub of d.subscriptions) {
    const evs = parse(demoProvider(sub.url, now)!, sub, S.subjects, from, to);
    sub.eventCount = evs.length;
    d.events.push(...evs);
  }
  d.courses = [
    { id: 'c_sat_wed', title: 'SAT 阅读 & 文法', subject: 'SAT', weekday: 3, start: '18:50', end: '20:50', location: '星火 SAT 学习中心', createdVia: 'demo' },
    { id: 'c_sat_sat', title: 'SAT 数学 + 模考讲评', subject: 'SAT', weekday: 6, start: '09:00', end: '12:00', location: '星火 SAT 学习中心', createdVia: 'demo' },
  ];

  // grades — 6 weeks
  const G: [string, number, number, [number, number][], number][] = [
    ['SAT', 1600, 1540, [[-40, 1430], [-33, 1460], [-26, 1450], [-19, 1490], [-12, 1480], [-5, 1510]], 0],
    ['Physics HL', 7, 6, [[-38, 5], [-30, 5], [-21, 6], [-14, 5], [-6, 5]], 0],
    ['Math AA HL', 7, 7, [[-36, 6], [-27, 6], [-18, 7], [-9, 6]], 0],
    ['Economics HL', 7, 6, [[-34, 6], [-20, 7], [-3, 6]], 0],
    ['English A SL', 7, 6, [[-31, 5], [-17, 6], [-4, 6]], 0],
    ['Chinese B SL', 7, 7, [[-29, 7], [-11, 7]], 0],
  ];
  const notes = ['测验', '小测', '单元测', '模考'];
  for (const [subject, max, target, pts] of G) {
    d.targets.push({ subject, target, scale: max === 1600 ? 'sat' : 'ib' });
    pts.forEach(([off, score], i) =>
      d.grades.push({ id: uid('g_'), subject, score, max, scale: max === 1600 ? 'sat' : 'ib', date: atTime(addDays(startOfDay(now), off), '16:30').toISOString(), note: max === 1600 ? '模考' : notes[i % 3], source: 'demo' }),
    );
  }

  // focus logs — 3 weeks; physics/english tend to overrun, vocab under-runs
  const r = rng(7);
  const kinds: [string, string, number, number][] = [
    ['Physics HL', '物理 IB 真题 Paper 2', 60, 1.32],
    ['Physics HL', '物理 IA 数据整理', 90, 1.28],
    ['Math AA HL', '数学 Ex 6B 习题', 60, 1.15],
    ['Math AA HL', '数学错题复盘', 45, 1.05],
    ['SAT', 'SAT 阅读套题', 65, 1.06],
    ['SAT', 'SAT 单词 List', 30, 0.82],
    ['English A SL', 'English 作文提纲', 50, 1.24],
    ['Economics HL', 'Econ 图表练习', 40, 0.98],
    ['Chinese B SL', '中文口语素材', 30, 0.95],
  ];
  const moods: Mood[] = ['fire', 'steady', 'grind'];
  for (let day = -23; day <= -1; day++) {
    if (r() < 0.14) continue; // a few rest days break the streak further back
    const n = 1 + Math.floor(r() * 2.4);
    for (let k = 0; k < n; k++) {
      const [subject, title, est, bias] = kinds[Math.floor(r() * kinds.length)];
      const actual = Math.round((est * (bias + (r() - 0.5) * 0.2)) / 5) * 5;
      const hour = 19 + Math.floor(r() * 3);
      d.logs.push({ id: uid('l_'), taskId: null, subject, title, estimateMin: est, actualMin: actual, date: atTime(addDays(startOfDay(now), day), `${hour}:${r() < 0.5 ? '00' : '30'}`).toISOString(), mood: moods[Math.floor(r() * 3)], source: 'demo' });
    }
  }
  d.logs.sort((a, b) => a.date.localeCompare(b.date));

  // a few finished tasks from the last days (shown struck-through on the calendar)
  const done: [string, string, number, number, string][] = [
    ['Econ 弹性小测复习', 'Economics HL', 40, -4, '20:00'],
    ['物理 IB 真题 Paper 2（2023 May）', 'Physics HL', 60, -2, '19:40'],
    ['SAT 单词 List 11', 'SAT', 30, -1, '21:10'],
  ];
  for (const [title, subject, est, off, hm] of done) {
    const t = newTask({ title, subject, estimateMin: est, status: 'done', actualMin: est + 5, completedAt: atTime(addDays(startOfDay(now), off), hm).toISOString(), priority: 'P2', score: 40, createdAt: addDays(now, off - 2).toISOString() });
    d.tasks.push(t);
    const s = atTime(addDays(startOfDay(now), off), hm);
    d.blocks.push({ id: uid('b_'), taskId: t.id, start: s.toISOString(), end: new Date(s.getTime() + est * 60000).toISOString(), locked: true, part: 1, parts: 1, reason: '已完成' });
  }

  const pending: Parameters<typeof newTask>[0][] = [
    { title: 'Physics IA 初稿：数据处理与误差分析', subject: 'Physics HL', estimateMin: 240, load: 'high', splittable: true },
    { title: 'Math AA 作业 Problem Set 7C', subject: 'Math AA HL', estimateMin: 75, load: 'high', splittable: false },
    { title: 'SAT 阅读套题 #7', subject: 'SAT', estimateMin: 65, load: 'high', splittable: false },
    { title: '背 SAT 单词 List 12', subject: 'SAT', estimateMin: 30, load: 'low', splittable: false },
    { title: 'English Paper 1 练习作文', subject: 'English A SL', estimateMin: 90, load: 'high', splittable: true },
    { title: 'Econ IA 评论选材 + 找新闻', subject: 'Economics HL', estimateMin: 60, load: 'medium', splittable: true },
    { title: 'TOK 展览物件说明', subject: 'TOK', estimateMin: 45, load: 'medium', splittable: true },
    { title: '中文口语提纲', subject: 'Chinese B SL', estimateMin: 40, load: 'medium', splittable: false },
  ];
  for (const p of pending) d.tasks.push(newTask({ ...p, createdAt: addDays(now, -1).toISOString() }));

  d.messages.push({
    id: uid('m_'),
    role: 'assistant',
    text: '嗨，我是你的 ClassFlow 口袋便签 ✏️\n这本是演示手账：已经接好 ManageBac 课表与 DDL、每周三晚和周六上午的 SAT 课。\n随便写一句试试，比如「今晚背 30 分钟单词」「物理测验拿了 6/7」。',
    channel: 'app',
    sender: null,
    ts: now.toISOString(),
    parser: null,
  });
  return replan(d, now);
}
