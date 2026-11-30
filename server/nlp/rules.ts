// Local zh/en rule-based parser. Fallback when no API key / budget is exhausted / the LLM errors.
import type { Intent, Load, Settings } from '../../shared/types.ts';
import { matchSubject } from '../subjects.ts';
import { addDays, fmtDate, pad, startOfDay, startOfWeek } from '../time.ts';

export interface ParseCtx {
  now: Date;
  settings: Pick<Settings, 'subjects' | 'sleepStart' | 'wakeTime'>;
}

// ---------------------------------------------------------------- numbers
const CN: Record<string, number> = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
export function cnToNum(s: string): number {
  if (/^\d+$/.test(s)) return parseInt(s, 10);
  if (s === '十') return 10;
  const m = /^([一二两三四五六七八九])?十([一二三四五六七八九])?$/.exec(s);
  if (m) return (m[1] ? CN[m[1]] : 1) * 10 + (m[2] ? CN[m[2]] : 0);
  return s.split('').reduce((a, c) => a * 10 + (CN[c] ?? 0), 0);
}

export function normalizeText(raw: string): string {
  let s = raw
    .replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/：/g, ':')
    .replace(/／/g, '/')
    .replace(/[～〜]/g, '~')
    .replace(/ /g, ' ');
  // 一个半小时 / 两个半小时
  s = s.replace(/([一二两三四五六七八九十\d]+)\s*个半\s*(小时|钟头)/g, (_, n) => `${cnToNum(n) + 0.5}小时`);
  s = s.replace(/(^|[^\d一二两三四五六七八九十])半\s*(个)?\s*(小时|钟头)/g, '$130分钟');
  // Chinese numerals before time units (not before 套/节 so titles stay natural)
  s = s.replace(/([零一二两三四五六七八九十]+)(?=\s*(个)?\s*(小时|钟头|分钟|点|号|日|月))/g, (m) => String(cnToNum(m)));
  return s;
}

// ---------------------------------------------------------------- durations
export function parseDuration(s: string): { min: number; span: string } | null {
  const hm = /(\d+(?:\.\d+)?)\s*(?:个)?\s*(?:小时|钟头|hours?|hrs?|h)\s*(?:(\d+)\s*(?:分钟|分|min(?:ute)?s?|m)\b)?/i.exec(s);
  if (hm) return { min: Math.round(parseFloat(hm[1]) * 60 + (hm[2] ? parseInt(hm[2], 10) : 0)), span: hm[0] };
  const m = /(\d+)\s*(?:分钟|min(?:ute)?s?\b|mins?\b|m\b)/i.exec(s);
  if (m) return { min: parseInt(m[1], 10), span: m[0] };
  return null;
}

// ---------------------------------------------------------------- days & times
const WD_CN: Record<string, number> = { 日: 0, 天: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6 };
const WD_EN = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

export interface DayRef {
  day: Date;
  weekday: number | null;
  tonight: boolean;
  span: string;
}

export function parseDay(s: string, now: Date): DayRef | null {
  const today = startOfDay(now);
  const t = s.toLowerCase();
  let m: RegExpExecArray | null;
  if ((m = /(大后天)/.exec(s))) return { day: addDays(today, 3), weekday: null, tonight: false, span: m[0] };
  if ((m = /(后天)/.exec(s))) return { day: addDays(today, 2), weekday: null, tonight: false, span: m[0] };
  if ((m = /(明天|明早|明晚|明日|tomorrow)/i.exec(s))) return { day: addDays(today, 1), weekday: null, tonight: false, span: m[0] };
  if ((m = /(今晚|今天晚上|tonight)/i.exec(s))) return { day: today, weekday: null, tonight: true, span: m[0] };
  if ((m = /(今天|今日|today)/i.exec(s))) return { day: today, weekday: null, tonight: false, span: m[0] };
  if ((m = /(下下|下个?|这个?|本)?\s*(周|星期|礼拜)\s*([一二三四五六日天])/.exec(s))) {
    const wd = WD_CN[m[3]];
    return { day: weekdayDate(now, wd, m[1]?.startsWith('下下') ? 2 : m[1]?.startsWith('下') ? 1 : m[1] ? 0 : -1), weekday: wd, tonight: false, span: m[0] };
  }
  if ((m = /\b(next\s+|this\s+)?(sunday|monday|tuesday|wednesday|thursday|friday|saturday|sun|mon|tues?|wed|thu|thur|thurs|fri)\b/i.exec(t))) {
    const wd = WD_EN.indexOf(m[2].toLowerCase().slice(0, 3));
    return { day: weekdayDate(now, wd, m[1]?.trim() === 'next' ? 1 : m[1] ? 0 : -1), weekday: wd, tonight: false, span: m[0] };
  }
  if ((m = /(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]?/.exec(s))) {
    let d = new Date(now.getFullYear(), +m[1] - 1, +m[2]);
    if (d < addDays(today, -30)) d = new Date(now.getFullYear() + 1, +m[1] - 1, +m[2]);
    return { day: d, weekday: null, tonight: false, span: m[0] };
  }
  if ((m = /(\d{1,2})\s*[号日](?!本)/.exec(s))) {
    let d = new Date(now.getFullYear(), now.getMonth(), +m[1]);
    if (d < today) d = new Date(now.getFullYear(), now.getMonth() + 1, +m[1]);
    return { day: d, weekday: null, tonight: false, span: m[0] };
  }
  if ((m = /\b(\d{1,2})\/(\d{1,2})\b(?!\s*\d)/.exec(s)) && !/(拿|得|考|score|got)/i.test(s)) {
    let d = new Date(now.getFullYear(), +m[1] - 1, +m[2]);
    if (d < addDays(today, -30)) d = new Date(now.getFullYear() + 1, +m[1] - 1, +m[2]);
    return { day: d, weekday: null, tonight: false, span: m[0] };
  }
  return null;
}

/** weekOffset: -1 = next occurrence (today counts), 0 = this week, 1 = next week … */
function weekdayDate(now: Date, wd: number, weekOffset: number): Date {
  const today = startOfDay(now);
  if (weekOffset < 0) {
    const diff = (wd - today.getDay() + 7) % 7;
    return addDays(today, diff);
  }
  const monday = startOfWeek(now);
  return addDays(monday, ((wd + 6) % 7) + weekOffset * 7);
}

export interface TimeRef {
  h: number;
  m: number;
  span: string;
}

const PERIOD_RE = '(凌晨|早上|早晨|上午|中午|下午|傍晚|晚上|今晚|明晚|明早|夜里|晚)?';

function applyPeriod(h: number, period: string | undefined, ampm?: string): number {
  if (ampm) {
    const p = ampm.toLowerCase();
    if (p === 'pm' && h < 12) return h + 12;
    if (p === 'am' && h === 12) return 0;
    return h;
  }
  if (!period) return h;
  if (/下午|傍晚|晚上|今晚|明晚|夜里|晚/.test(period) && h < 12) return h + 12;
  if (/中午/.test(period) && h < 6) return h + 12;
  return h;
}

export function parseTimes(s: string): { start?: TimeRef; end?: TimeRef; period?: string } {
  const one = `${PERIOD_RE}\\s*(\\d{1,2})\\s*(?:(?:点|:|：|時)\\s*(半|\\d{1,2})?\\s*(?:分)?|\\s*(am|pm))`;
  const range = new RegExp(`${one}\\s*(?:到|至|-|~|—|–|to)\\s*${PERIOD_RE}\\s*(\\d{1,2})\\s*(?:(?:点|:|：)\\s*(半|\\d{1,2})?\\s*(?:分)?|\\s*(am|pm))?`, 'i');
  const r = range.exec(s);
  const mm = (x?: string) => (x === '半' ? 30 : x ? parseInt(x, 10) : 0);
  if (r) {
    const p1 = r[1];
    const h1 = applyPeriod(parseInt(r[2], 10), p1, r[4]);
    const p2 = r[5] ?? p1;
    let h2 = applyPeriod(parseInt(r[6], 10), p2, r[8] ?? (r[4] && !r[8] ? r[4] : undefined));
    if (h2 < h1 && h2 + 12 <= 24) h2 += 12;
    return { start: { h: h1, m: mm(r[3]), span: r[0] }, end: { h: h2, m: mm(r[7]), span: '' }, period: p1 };
  }
  const single = new RegExp(one, 'i').exec(s);
  if (single) {
    const h = applyPeriod(parseInt(single[2], 10), single[1], single[4]);
    return { start: { h, m: mm(single[3]), span: single[0] }, period: single[1] };
  }
  const en = /\b(?:at|by)\s+(\d{1,2}):(\d{2})\b/i.exec(s);
  if (en) return { start: { h: parseInt(en[1], 10), m: parseInt(en[2], 10), span: en[0] } };
  return {};
}

const toLocal = (d: Date, h: number, m: number) => `${fmtDate(d)}T${pad(h)}:${pad(m)}`;

// ---------------------------------------------------------------- intent detection
const RE = {
  complete: /(完成了|做完|写完|弄完|搞定|背完|刷完|看完|读完|改完|交了|已完成|finished|done with|completed|i'?m done|done\b)/i,
  postpone: /(推迟|延后|延期|往后|改到|挪到|移到|推到|放到|顺延|改天|明天再|postpone|push|move|delay|reschedule)/i,
  gradeKw: /(考了|拿了|得了|成绩|分数|测验|测试|小测|考试|模考|quiz|test|exam|score|scored|got|mock)/i,
  course: /(加(一)?(节|堂|门)?.{0,12}课|补课|上课|课程|lesson|class\b|tutoring|[^\s预复]课(?!前|后|本|件|题|业|文))/i,
  courseVeto: /(预习|复习|作业|笔记|homework)/,
  query: /(有什么安排|什么安排|安排是|日程|行程|要做什么|干什么|做什么|计划|最紧急|最急|先做什么|优先|what'?s (on|up|next)|agenda|schedule\??$|urgent|priority|todo)/i,
  taskVerb: /(写|做|背|刷|复习|预习|读|看|整理|准备|练|改|订正|查|算|学|画|录|背诵|研究|过一遍|总结|完成|提交|review|write|read|finish|study|prepare|practice|draft|revise|memori[sz]e|do\b|work on)/i,
};

function hasSignal(c: string): boolean {
  return Object.values(RE).some((r) => r !== RE.courseVeto && r.test(c)) || !!parseDuration(c) || /\d+\s*\/\s*\d+/.test(c);
}

export function splitClauses(text: string): string[] {
  const hard = text
    .split(/[。；;！!？?\n]+|(?:，|,)?\s*(?:还有|另外|然后|顺便|以及|并且|also|and then|plus)\s*(?=\S)/i)
    .map((x) => x.trim())
    .filter(Boolean);
  const out: string[] = [];
  for (const h of hard) {
    const soft = h.split(/[，,、]/).map((x) => x.trim()).filter(Boolean);
    let carry = '';
    const parts: string[] = [];
    for (const s of soft) {
      if (/^(用了|花了|耗时|大概|大约|一共|took|spent)/i.test(s) && parts.length && !carry) {
        parts[parts.length - 1] += `，${s}`;
        continue;
      }
      const c = carry ? `${carry}，${s}` : s;
      if (hasSignal(s)) {
        parts.push(c);
        carry = '';
      } else carry = c;
    }
    if (carry) {
      if (parts.length) parts[parts.length - 1] += `，${carry}`;
      else parts.push(carry);
    }
    out.push(...parts);
  }
  return out;
}

// ---------------------------------------------------------------- task heuristics
export function guessEstimate(title: string, subject: string | null): number {
  const t = title.toLowerCase();
  if (/模考|mock|full test|整套/.test(t)) return 180;
  if (/单词|vocab|word list/.test(t)) return 30;
  if (subject === 'SAT' && /阅读|reading|r&w|文法|语法/.test(t)) return 65;
  if (subject === 'SAT' && /数学|math/.test(t)) return 70;
  if (/\bia\b|\bee\b|论文|essay|初稿|draft|paper/.test(t)) return 120;
  if (/作业|homework|problem set|练习|习题|ex\s*\d/.test(t)) return 60;
  if (/复习|review|预习/.test(t)) return 45;
  return 45;
}

export function guessLoad(title: string): Load {
  const t = title.toLowerCase();
  if (/轻松|简单|easy|light/.test(t)) return 'low';
  if (/难|烧脑|高强度|hard|tough/.test(t)) return 'high';
  if (/单词|vocab|整理|打印|抄|回顾|看视频|笔记|背/.test(t)) return 'low';
  if (/\bia\b|\bee\b|论文|essay|初稿|draft|模考|mock|证明|problem|数学|物理|计算|math|physics|套题|一套/.test(t)) return 'high';
  return 'medium';
}

const FILLER = /(帮我|给我|麻烦|请|我要|我得|我想|我需要|需要|记得|要去|要|得|一下|吧|呢|啊|哦|嘛|please|i need to|i have to|i want to|remind me to|remember to)/gi;

function cleanTitle(clause: string, spans: string[]): string {
  let t = clause;
  for (const s of spans) if (s) t = t.replace(new RegExp(s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*(之前|以前|前|截止)?'), ' ');
  t = t
    .replace(/(之前|以前|前|截止|due|by|before)(?=\s|$|[，,])/gi, ' ')
    .replace(/(今晚|今天|明天|明早|明晚|后天|tonight|today|tomorrow)/gi, ' ')
    .replace(FILLER, ' ')
    .replace(/[，,。]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  t = t.replace(/^(把|去|先|再|还要|也要)/, '').trim();
  t = t.replace(/([\u4e00-\u9fa5])\s+(?=[\u4e00-\u9fa5])/g, '$1');
  return t || clause.trim();
}

// ---------------------------------------------------------------- main
export function parseRules(text: string, ctx: ParseCtx): Intent[] {
  const norm = normalizeText(text);
  const clauses = splitClauses(norm);
  const intents: Intent[] = [];
  for (const c of clauses) {
    const it = parseClause(c, ctx);
    if (it) intents.push(it);
  }
  return intents.length ? intents : [{ type: 'chat', text }];
}

function parseClause(c: string, ctx: ParseCtx): Intent | null {
  const { now, settings } = ctx;
  const subject = matchSubject(c, settings.subjects);

  // ---- grade report
  const frac = /(\d+(?:\.\d+)?)\s*\/\s*(\d+)/.exec(c);
  const scoreNum = /(?:考了|拿了|得了|考到|score[d]?|got|成绩是?|分数是?)\s*(\d+(?:\.\d+)?)/i.exec(c) ?? /(\d{2,4}(?:\.\d+)?)\s*分(?!钟)/.exec(c);
  if (RE.gradeKw.test(c) && (frac || scoreNum) && !RE.course.test(c.replace(/模考/g, '')) && subject) {
    const score = frac ? parseFloat(frac[1]) : parseFloat(scoreNum![1]);
    const max = frac ? parseFloat(frac[2]) : null;
    const note = /(模考|mock)/i.test(c) ? '模考' : /(测验|小测|quiz)/i.test(c) ? '测验' : /(考试|exam)/i.test(c) ? '考试' : /(test|测试)/i.test(c) ? '测试' : '';
    return { type: 'grade', subject, score, max, note };
  }

  // ---- completion
  if (RE.complete.test(c) && !/(之前|以前|前)\s*(要|得)?\s*(完成|做完|写完)/.test(c) && !/(要|得|需要)\s*(完成|做完|写完)/.test(c)) {
    const used = /(?:用了|花了|耗时|took|spent)\s*([^，,。]*)/i.exec(c);
    const dur = used ? parseDuration(used[1]) : parseDuration(c);
    const target = c
      .replace(RE.complete, ' ')
      .replace(/(?:用了|花了|耗时|took|spent)\s*[^，,。]*/i, ' ')
      .replace(dur?.span ?? '##', ' ')
      .replace(/(了|已经|终于|刚刚|刚|把|\bi\b|\bhave\b|\bjust\b|[，,。.!！])/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    return { type: 'complete', target: /(最靠前|第一个|最近的|当前|这个|first|current)/.test(c) || !target ? 'first' : target, actualMin: dur?.min ?? null };
  }

  // ---- postpone
  if (RE.postpone.test(c)) {
    const after = /(?:推迟|延后|延期|改到|挪到|移到|推到|放到|顺延|到|至|to)\s*(.*)$/i.exec(c);
    const whenText = after ? after[1] : c;
    let day = parseDay(whenText, now);
    if (day?.tonight && !after) day = null;
    const tm = parseTimes(whenText).start;
    let until: string | null = null;
    if (day) until = toLocal(day.day, tm?.h ?? -1, tm?.m ?? 0);
    else if (/明天再|改天|postpone|push|delay/i.test(c)) until = toLocal(addDays(startOfDay(now), 1), -1, 0);
    if (until?.includes('T-1')) until = until.slice(0, 10); // day only
    let target = 'first';
    if (/(所有|全部|都|all)/i.test(c)) target = 'all_today';
    else if (!/(最靠前|第一个|下一个|最近的|最早|next|first|任务|事情|todo)/i.test(c)) {
      const t = c.replace(RE.postpone, ' ').replace(after?.[0] ?? '##', ' ').replace(/(今晚|太累了|累了|今天|把|先|吧|i'?m tired)/gi, ' ').trim();
      if (t.length >= 2) target = t;
    }
    return { type: 'postpone', target, until: until ?? null };
  }

  // ---- add course (single or weekly)
  const times = parseTimes(c);
  if (RE.course.test(c) && !RE.courseVeto.test(c) && times.start) {
    const recurring = /(每周|每个?星期|每礼拜|每逢|every|weekly)/i.test(c);
    const day = parseDay(c, now);
    const dur = parseDuration(c);
    const st = times.start;
    let en = times.end;
    if (!en) {
      const total = st.h * 60 + st.m + (dur?.min ?? 120);
      en = { h: Math.floor(total / 60), m: total % 60, span: '' };
    }
    const spans = [st.span, day?.span ?? '', dur?.span ?? ''];
    let title = c;
    for (const s of spans) if (s) title = title.replace(s, ' ');
    title = title
      .replace(/(每周|每个?星期|每礼拜|每逢|每|every\s*\w*|weekly)/gi, ' ')
      .replace(/(这|本|下)\s*(周|星期)?/g, ' ')
      .replace(/(加一节|加一堂|加一门|加节|加个|加课|添加|新增|安排|固定|都有|有一节|有|上)/g, ' ')
      .replace(FILLER, ' ')
      .replace(/[，,]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!/课|class|lesson/i.test(title)) title = `${title} 课`.trim();
    const loc = /(?:在|@|地点[:：]?)\s*([^\s，,。]+(?:中心|教室|校区|机构|楼|室|馆|线上|online))/.exec(c);
    const wd = day?.weekday ?? (day ? day.day.getDay() : null);
    return {
      type: 'add_course',
      title: title.replace(/^课$/, `${subject ?? ''} 课`.trim()),
      subject: subject ?? null,
      recurring,
      weekday: recurring ? (wd ?? now.getDay()) : null,
      date: recurring ? null : fmtDate(day?.day ?? startOfDay(now)),
      start: `${pad(st.h)}:${pad(st.m)}`,
      end: `${pad(Math.min(23, en.h))}:${pad(en.h >= 24 ? 59 : en.m)}`,
      location: loc ? loc[1] : null,
    };
  }

  // ---- query
  if (RE.query.test(c) && !RE.taskVerb.test(c.replace(/(做什么|干什么|要做什么|先做什么)/g, ''))) {
    const scope = /(最紧急|最急|先做什么|优先|urgent|priority)/i.test(c) ? 'urgent' : /(明天|tomorrow)/i.test(c) ? 'tomorrow' : /(这周|本周|一周|week)/i.test(c) ? 'week' : 'today';
    return { type: 'query', scope };
  }

  // ---- add task
  if (RE.taskVerb.test(c) || parseDuration(c) || subject) {
    const dur = parseDuration(c);
    const day = parseDay(c, now);
    const tm = times.start;
    const spans = [dur?.span ?? '', day?.span ?? '', tm?.span ?? ''];
    const title = cleanTitle(c, spans);
    const subj = subject ?? matchSubject(title, settings.subjects);
    const est = dur?.min ?? guessEstimate(title, subj);
    let deadline: string | null = null;
    if (day) {
      if (tm) deadline = toLocal(day.day, tm.h, tm.m);
      else if (day.tonight) deadline = toLocal(day.day, ...hm(settings.sleepStart));
      else deadline = toLocal(day.day, 22, 0);
    } else if (tm) {
      deadline = toLocal(startOfDay(now), tm.h, tm.m);
    }
    const nonSplit = /(模考|一套|整套|full test|mock)/i.test(c);
    return {
      type: 'add_task',
      title,
      subject: subj,
      estimateMin: est,
      deadline,
      load: guessLoad(c),
      splittable: !nonSplit,
      tonight: !!day?.tonight,
    };
  }
  return null;
}

function hm(s: string): [number, number] {
  const [h, m] = s.split(':').map((x) => parseInt(x, 10));
  return [h, m];
}
