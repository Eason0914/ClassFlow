import React, { useMemo } from 'react';
import type { AppData, Block, CalEvent, Task } from '../../artifact/src/model.ts';
import { classesIn, deadlinesIn } from '../../artifact/src/engine.ts';
import { dueTime } from '../../server/due.ts';
import { addDays, DAY, fmtHM, sameDay, startOfDay, WEEKDAY_ZH } from '../../server/time.ts';
import { INK, Ink, PRIO_ZH, taskHt, taskInk } from './ink.tsx';

const START_H = 7;
const END_H = 23;
const EN = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
const MONTH_ZH = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十', '十一', '十二'];

export function isoWeek(d: Date): number {
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day);
  const y0 = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
  return Math.ceil(((t.getTime() - y0.getTime()) / DAY + 1) / 7);
}

const minsOf = (a: string, b: string) => (+new Date(b) - +new Date(a)) / 60000;

export type Weather = 'sunny' | 'steady' | 'storm';
export function weatherOf(d: AppData, day: Date): Weather {
  const a = startOfDay(day);
  const b = new Date(a.getTime() + DAY);
  const classMin = classesIn(d, a, b).filter((c) => new Date(c.start) >= a && new Date(c.start) < b).reduce((s, c) => s + minsOf(c.start, c.end), 0);
  const taskMin = d.blocks.filter((x) => new Date(x.start) >= a && new Date(x.start) < b).reduce((s, x) => s + minsOf(x.start, x.end), 0);
  const p0 = d.tasks.filter((t) => t.status === 'pending' && t.priority === 'P0').length;
  const load = classMin + taskMin;
  if (p0 >= 2 || load >= 9.5 * 60) return 'storm';
  if (p0 === 1 || load >= 6.5 * 60) return 'steady';
  return 'sunny';
}

const WX: Record<Weather, [string, string]> = { sunny: ['晴朗从容', 'CLEAR'], steady: ['稳步推进', 'STEADY'], storm: ['暴风赶稿日', 'STORM'] };

function WeatherBadge({ kind }: { kind: Weather }) {
  const [zh, en] = WX[kind];
  const fill = kind === 'storm' ? 'var(--pink)' : kind === 'steady' ? 'var(--yellow)' : 'var(--green)';
  return (
    <div className="weather wx-in" role="img" aria-label={`今日画室天气：${zh}`} title={`今日画室天气：${zh}`}>
      <svg viewBox="0 0 120 120">
        <circle cx="62" cy="58" r="54" fill={fill} style={{ mixBlendMode: 'multiply' }} />
        <circle cx="60" cy="60" r="54" fill="none" stroke="var(--k)" strokeWidth="2.5" />
        <circle cx="60" cy="60" r="47" fill="none" stroke="var(--k)" strokeWidth="1" strokeDasharray="2 3" />
        <g transform="translate(60 50)" fill="none" stroke="var(--k)" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
          {kind === 'sunny' && (
            <>
              <circle r="10" fill="var(--k)" />
              {Array.from({ length: 8 }, (_, i) => {
                const a = (i * Math.PI) / 4;
                return <line key={i} x1={Math.cos(a) * 15} y1={Math.sin(a) * 15} x2={Math.cos(a) * 21} y2={Math.sin(a) * 21} />;
              })}
            </>
          )}
          {kind === 'steady' && (
            <>
              <circle cx="-6" cy="-5" r="8" />
              <path d="M-15 12 C -21 12, -21 2, -12 2 C -11 -5, 3 -6, 6 1 C 14 -1, 19 7, 14 12 Z" fill="var(--k)" />
            </>
          )}
          {kind === 'storm' && (
            <>
              <path d="M-17 2 C -24 2, -24 -8, -15 -8 C -14 -17, 2 -18, 6 -10 C 15 -12, 21 -3, 15 2 Z" fill="var(--k)" />
              <path d="M-2 6 L -8 15 L -1 15 L -6 24" />
            </>
          )}
        </g>
        <text x="60" y="90" textAnchor="middle" fontSize="15" fill="var(--k)" fontFamily="var(--f-cjk)">{zh}</text>
        <text x="60" y="103" textAnchor="middle" fontSize="8" fill="var(--k)" fontFamily="var(--f-mono)" letterSpacing="2">今日画室天气 · {en}</text>
      </svg>
    </div>
  );
}

export interface DayProps {
  day: Date;
  data: AppData;
  now: Date;
  justDone: Set<string>;
  onBlock: (b: Block) => void;
  onEvent: (e: CalEvent) => void;
  onToggle: (taskId: string) => void;
}

/** The cover poster: one day, big type, big blocks. */
/** A school class "has an exam" when an exam DDL (ManageBac or one you told the chat) starts inside it. */
export function hasExam(c: CalEvent, exams: CalEvent[]): boolean {
  if (c.external) return false;
  const s = +new Date(c.start);
  const e = +new Date(c.end);
  return exams.some((x) => {
    const t = +new Date(x.start);
    return t >= s && t < e;
  });
}

const classInk = (c: CalEvent, exam: boolean) => (c.external ? INK.external : exam ? INK.exam : INK.school);

export interface LayoutSpan {
  col: number;
  cols: number;
  span: number;
}

/**
 * Side-by-side column packing (Apple/Google Calendar style) for overlapping timeline items.
 * Connected overlapping clusters split horizontally into equal columns; items expand into
 * adjacent unused columns whenever free during their own interval.
 */
export function layoutOverlaps(items: { id: string; start: number; end: number }[]): Map<string, LayoutSpan> {
  const out = new Map<string, LayoutSpan>();
  if (!items.length) return out;
  const MIN_SPAN = 15 * 60_000;
  const sorted = items
    .map((x) => ({ id: x.id, start: x.start, end: Math.max(x.end, x.start + MIN_SPAN) }))
    .sort((a, b) => a.start - b.start || b.end - a.end || a.id.localeCompare(b.id));

  let cluster: typeof sorted = [];
  let clusterEnd = -Infinity;

  const flush = () => {
    if (!cluster.length) return;
    const colEnds: number[] = [];
    const colItems: (typeof sorted)[] = [];
    const placed: { item: (typeof sorted)[number]; col: number }[] = [];

    for (const item of cluster) {
      let col = colEnds.findIndex((e) => e <= item.start);
      if (col < 0) {
        col = colEnds.length;
        colEnds.push(item.end);
        colItems.push([item]);
      } else {
        colEnds[col] = item.end;
        colItems[col].push(item);
      }
      placed.push({ item, col });
    }
    const cols = colEnds.length;
    for (const p of placed) {
      let span = 1;
      for (let c = p.col + 1; c < cols; c++) {
        const collides = colItems[c].some((o) => o.start < p.item.end && o.end > p.item.start);
        if (collides) break;
        span++;
      }
      out.set(p.item.id, { col: p.col, cols, span });
    }
    cluster = [];
    clusterEnd = -Infinity;
  };

  for (const item of sorted) {
    if (cluster.length && item.start >= clusterEnd) flush();
    cluster.push(item);
    if (item.end > clusterEnd) clusterEnd = item.end;
  }
  flush();
  return out;
}

export function DayPoster({ day, data, now, justDone, onBlock, onEvent, onToggle }: DayProps) {
  const HOUR = 46;
  const H = (END_H - START_H) * HOUR;
  const a = startOfDay(day);
  const b = new Date(a.getTime() + DAY);
  const y = (d: Date) => Math.max(0, Math.min(H, ((d.getHours() - START_H) * 60 + d.getMinutes()) / 60 * HOUR));
  const taskById = useMemo(() => new Map(data.tasks.map((t) => [t.id, t])), [data.tasks]);
  const cls = classesIn(data, a, b).filter((c) => !c.allDay && new Date(c.start) < b && new Date(c.end) > a);
  const blocks = data.blocks.filter((x) => new Date(x.start) < b && new Date(x.end) > a);
  const ddls = deadlinesIn(data, a, b).filter((e) => dueTime(e) >= a && dueTime(e) < b);
  const exams = ddls.filter((e) => e.ddlType === 'exam' && !e.allDay);
  const allDay = ddls.filter((e) => e.allDay);
  const timed = ddls.filter((e) => !e.allDay).sort((x, y2) => +dueTime(x) - +dueTime(y2));
  const isToday = sameDay(day, now);
  const taskMin = blocks.reduce((s, x) => s + minsOf(x.start, x.end), 0);
  const dd = String(day.getDate()).padStart(2, '0');

  const layout = useMemo(() => {
    const items = [
      ...cls.map((c) => ({ id: `c:${c.id}`, start: +new Date(c.start), end: +new Date(c.end) })),
      ...blocks
        .filter((bk) => taskById.has(bk.taskId))
        .map((bk) => ({ id: `b:${bk.id}`, start: +new Date(bk.start), end: +new Date(bk.end) })),
    ];
    return layoutOverlaps(items);
  }, [cls, blocks, taskById]);

  const colStyle = (key: string) => {
    const l = layout.get(key) ?? { col: 0, cols: 1, span: 1 };
    if (l.cols <= 1) return { left: 0, width: '100%' };
    const pctLeft = (l.col / l.cols) * 100;
    const pctWidth = (l.span / l.cols) * 100;
    return {
      left: `calc(${pctLeft}% + ${l.col > 0 ? 2 : 0}px)`,
      width: `calc(${pctWidth}% - ${l.col > 0 ? 2 : 0}px - ${l.col + l.span < l.cols ? 2 : 0}px)`,
    };
  };

  // De-overlap DUE tags if multiple deadlines share similar timestamps
  const timedOffsets = useMemo(() => {
    const out: number[] = [];
    let prevTop = -Infinity;
    for (const e of timed) {
      const raw = y(dueTime(e));
      const tagTop = Math.max(raw, prevTop + 24);
      out.push(tagTop - raw);
      prevTop = tagTop;
    }
    return out;
  }, [timed]);

  return (
    <section className="poster print" aria-label={`${day.getMonth() + 1}月${day.getDate()}日 日程`}>
      <div className="poster-head">
        <div className="bignum" aria-hidden="true">
          <span className="a">{dd}</span>
          <span className="b">{dd}</span>
        </div>
        <div className="daymeta">
          <div className="en">
            {EN[day.getDay()]} · {isToday ? 'TODAY' : day < now ? 'ARCHIVE' : 'AHEAD'}
          </div>
          <div className="wd">
            {WEEKDAY_ZH[day.getDay()]} · {MONTH_ZH[day.getMonth()]}月
          </div>
          <div className="sum">
            {cls.length} 节课 · {blocks.length} 段任务 · {(taskMin / 60).toFixed(1)}h 自习
            <br />
            {ddls.length ? `${ddls.length} 个 DDL 在今天` : '今天没有 DDL'}
          </div>
        </div>
        <WeatherBadge kind={weatherOf(data, day)} />
      </div>
      {allDay.length > 0 && (
        <div className="allday">
          {allDay.map((e) => (
            <button key={e.id} onClick={() => onEvent(e)}>
              全天 DDL · {e.title}
            </button>
          ))}
        </div>
      )}
      <div className="timeline" style={{ height: H }}>
        <div className="hours" aria-hidden="true">
          {Array.from({ length: END_H - START_H + 1 }, (_, i) => (
            <span key={i} style={{ top: i * HOUR }}>
              {String(START_H + i).padStart(2, '0')}
            </span>
          ))}
        </div>
        <div className="lane" style={{ ['--lane-w' as any]: '100%' }}>
          {Array.from({ length: END_H - START_H }, (_, i) => (
            <React.Fragment key={i}>
              <i className="rule" style={{ top: i * HOUR }} />
              <i className="rule half" style={{ top: i * HOUR + HOUR / 2 }} />
            </React.Fragment>
          ))}
          {isToday && <div className="past" style={{ height: y(now) }} />}
          {day < a && null}
          <div className="blk-area" style={{ position: 'absolute', top: 0, bottom: 0, left: 6, right: timed.length ? 'var(--blk-r, 124px)' : 8 }}>
            {cls.map((c) => {
              const s = new Date(c.start);
              const e = new Date(c.end);
              const top = y(s);
              const h = Math.max(16, y(e) - top);
              const exam = hasExam(c, exams);
              const l = layout.get(`c:${c.id}`);
              const narrow = (l?.cols ?? 1) > 1;
              return (
                <div
                  key={c.id}
                  className={`blk${h < 40 ? ' sm' : ''}${narrow ? ' col' : ''}${exam ? ' exam' : ''}`}
                  style={{ top, height: h - 3, ...colStyle(`c:${c.id}`) }}
                  onClick={() => onEvent(c)}
                  role="button"
                  tabIndex={0}
                  title={`${c.title} ${fmtHM(s)}–${fmtHM(e)}${c.location ? ` · ${c.location}` : ''}`}
                  onKeyDown={(k) => k.key === 'Enter' && onEvent(c)}
                >
                  <Ink ink={classInk(c, exam)} />
                  <span className="key" />
                  <div className="txt">
                    <span className="t1">{c.title}</span>
                    {h >= 36 && (
                      <span className="t2">
                        {fmtHM(s)}–{fmtHM(e)}
                        {c.location ? ` · ${c.location}` : ''}
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
            {blocks.map((bk) => {
              const t = taskById.get(bk.taskId) as Task | undefined;
              if (!t) return null;
              const s = new Date(bk.start);
              const e = new Date(bk.end);
              const top = y(s);
              const h = Math.max(18, y(e) - top);
              const done = t.status === 'done';
              const l = layout.get(`b:${bk.id}`);
              const narrow = (l?.cols ?? 1) > 1;
              return (
                <div
                  key={bk.id}
                  className={`blk${h < 40 ? ' sm' : ''}${narrow ? ' col' : ''}${done ? ' done' : ''}`}
                  style={{ top, height: h - 3, ...colStyle(`b:${bk.id}`) }}
                  onClick={() => onBlock(bk)}
                  role="button"
                  tabIndex={0}
                  title={`${t.title} ${fmtHM(s)}–${fmtHM(e)}`}
                  onKeyDown={(k) => k.key === 'Enter' && onBlock(bk)}
                >
                  <Ink ink={done ? INK.k : taskInk(t.priority)} ht={done ? 1 : taskHt(t.priority)} />
                  <span className="key" />
                  <div className="txt" style={{ paddingRight: narrow ? 28 : 34 }}>
                    <span className="t1">
                      {!done && <span className="pri">{t.priority}</span>}
                      {t.title}
                      {bk.parts > 1 ? `  ${bk.part}/${bk.parts}` : ''}
                      {bk.locked && !done && <span className="lock">LOCK</span>}
                    </span>
                    {h >= 36 && (
                      <span className="t2">
                        {fmtHM(s)}–{fmtHM(e)} · {done ? '已完成' : PRIO_ZH[t.priority]}
                      </span>
                    )}
                  </div>
                  <button
                    className={`tick${done ? ' on' : ''}`}
                    onClick={(ev) => {
                      ev.stopPropagation();
                      if (!done) onToggle(t.id);
                    }}
                    aria-label={done ? `${t.title} 已完成` : `完成 ${t.title}`}
                    aria-pressed={done}
                    disabled={done}
                  >
                    <svg viewBox="0 0 16 16">
                      <path d="M2.5 8.5 L6.5 12.5 L14 3" />
                    </svg>
                  </button>
                  {done && h >= 30 && <span className={`donestamp${justDone.has(t.id) ? ' anim' : ''}`}>DONE</span>}
                </div>
              );
            })}
          </div>
          {timed.map((e, idx) => {
            const due = dueTime(e);
            const dy = timedOffsets[idx] ?? 0;
            return (
              <div key={e.id} className="due" style={{ top: y(due), left: 0 }} onClick={() => onEvent(e)} role="button" tabIndex={0} title={e.title}>
                <span className="tag" style={dy ? { top: -12 + dy } : undefined}>
                  <b>DUE {fmtHM(due)}</b>
                  <span>{e.title.replace(/^[^:：]+[:：]\s*/, '')}</span>
                </span>
              </div>
            );
          })}
          {isToday && (
            <div className="now" style={{ top: y(now) }}>
              <span>NOW {fmtHM(now)}</span>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

/** Seven narrow printed columns; click one to put it on the cover. */
export function WeekStrip({ weekStart, data, now, selected, onSelect, onPrev, onNext, canPrev, canNext }: { weekStart: Date; data: AppData; now: Date; selected: Date; onSelect: (d: Date) => void; onPrev: () => void; onNext: () => void; canPrev: boolean; canNext: boolean }) {
  const MH = 224;
  const weekEnd = addDays(weekStart, 7);
  const cls = useMemo(() => classesIn(data, weekStart, weekEnd), [data, weekStart.getTime()]);
  const ddl = useMemo(() => deadlinesIn(data, weekStart, weekEnd), [data, weekStart.getTime()]);
  const weekExams = useMemo(() => ddl.filter((e) => e.ddlType === 'exam' && !e.allDay), [ddl]);
  const taskById = new Map(data.tasks.map((t) => [t.id, t]));
  const yy = (d: Date) => Math.max(0, Math.min(1, ((d.getHours() - START_H) * 60 + d.getMinutes()) / ((END_H - START_H) * 60)));
  const wb = data.blocks.filter((b) => new Date(b.start) >= weekStart && new Date(b.start) < weekEnd);
  const mins = wb.reduce((s, b) => s + minsOf(b.start, b.end), 0);
  const doneMin = wb.filter((b) => taskById.get(b.taskId)?.status === 'done').reduce((s, b) => s + minsOf(b.start, b.end), 0);
  const unsched = data.tasks.filter((t) => t.status === 'pending' && t.unscheduledMin > 0).length;
  return (
    <section className="print" aria-label="本周">
      <div className="panel-h">
        <h3>第 {isoWeek(weekStart)} 期 · 一周</h3>
        <div className="weeknav">
          <button className="tool" onClick={onPrev} disabled={!canPrev} aria-label="上一周">
            ◀ 上期
          </button>
          <button className="tool" onClick={onNext} disabled={!canNext} aria-label="下一周">
            下期 ▶
          </button>
        </div>
      </div>
      <div className="strip">
        {Array.from({ length: 7 }, (_, i) => {
          const d = addDays(weekStart, i);
          const e = addDays(d, 1);
          const dc = cls.filter((c) => !c.allDay && new Date(c.start) >= d && new Date(c.start) < e);
          const db = wb.filter((b) => new Date(b.start) >= d && new Date(b.start) < e);
          const dd = ddl.filter((x) => dueTime(x) >= d && dueTime(x) < e);
          const p0 = db.some((b) => taskById.get(b.taskId)?.priority === 'P0' && taskById.get(b.taskId)?.status === 'pending');
          const miniLayout = layoutOverlaps([
            ...dc.map((c) => ({ id: `c:${c.id}`, start: +new Date(c.start), end: +new Date(c.end) })),
            ...db.filter((b) => taskById.has(b.taskId)).map((b) => ({ id: `b:${b.id}`, start: +new Date(b.start), end: +new Date(b.end) })),
          ]);
          const miniCol = (key: string) => {
            const l = miniLayout.get(key) ?? { col: 0, cols: 1, span: 1 };
            if (l.cols <= 1) return { left: 2, right: 2 };
            return {
              left: `calc(${(l.col / l.cols) * 100}% + 1px)`,
              width: `calc(${(l.span / l.cols) * 100}% - 2px)`,
              right: 'auto' as const,
            };
          };
          return (
            <button key={i} className={`dcol${sameDay(d, now) ? ' today' : ''}${sameDay(d, selected) ? ' sel' : ''}${e <= now ? ' pastday' : ''}`} onClick={() => onSelect(d)} aria-pressed={sameDay(d, selected)} aria-label={`${d.getMonth() + 1}月${d.getDate()}日`}>
              <div className="dh">
                <span className="dn">{d.getDate()}</span>
                <span className="dw">{WEEKDAY_ZH[d.getDay()].slice(1)}</span>
              </div>
              <div className="mini">
                {dc.map((c) => (
                  <i key={c.id} className="bar" style={{ top: yy(new Date(c.start)) * MH, height: Math.max(3, (yy(new Date(c.end)) - yy(new Date(c.start))) * MH - 1.5), ...miniCol(`c:${c.id}`) }}>
                    <Ink ink={classInk(c, hasExam(c, weekExams))} />
                  </i>
                ))}
                {db.map((b) => {
                  const t = taskById.get(b.taskId);
                  if (!t) return null;
                  return (
                    <i key={b.id} className="bar" style={{ top: yy(new Date(b.start)) * MH, height: Math.max(3, (yy(new Date(b.end)) - yy(new Date(b.start))) * MH - 1.5), ...miniCol(`b:${b.id}`) }}>
                      <Ink ink={t.status === 'done' ? INK.k : taskInk(t.priority)} ht={t.status === 'done' || t.priority === 'P3' ? 1 : undefined} />
                    </i>
                  );
                })}
                {dd.map((x) => (
                  <i key={x.id} className="dd" style={{ top: (x.allDay ? 0.02 : yy(dueTime(x))) * MH }} />
                ))}
              </div>
              <div className="cnt">
                {db.length} 段{dd.length ? ` · ${dd.length} DDL` : ''}
                {p0 ? ' · P0' : ''}
              </div>
            </button>
          );
        })}
      </div>
      <div className="weekstats">
        <span>
          <b>{wb.length}</b>段任务
        </span>
        <span>
          <b>{(mins / 60).toFixed(1)}</b>小时
        </span>
        <span>
          <b>{(doneMin / 60).toFixed(1)}</b>已完成
        </span>
        <span>
          <b>{unsched ? unsched : 0}</b>
          {unsched ? '项排不下' : '撞课'}
        </span>
      </div>
    </section>
  );
}

export function Legend() {
  const items: [string, string, 1 | undefined][] = [
    ['校内课', INK.school, undefined],
    ['SAT / 校外课', INK.external, undefined],
    ['有考试的课', INK.exam, undefined],
    ['P0 紧急', INK.P0, undefined],
    ['P1 重要', INK.P1, undefined],
    ['P2 常规', INK.P2, undefined],
    ['P3 / 已完成', INK.k, 1],
  ];
  return (
    <div className="legend" aria-label="油墨图例">
      {items.map(([l, c, ht]) => (
        <span key={l}>
          <i>
            <Ink ink={c} ht={ht} style={{ translate: '1.5px -1px' }} />
            <span className="key" />
          </i>
          {l}
        </span>
      ))}
    </div>
  );
}

export function SidePanel({ data, now, onBlock, onEvent, focusCard }: { data: AppData; now: Date; onBlock: (b: Block) => void; onEvent: (e: CalEvent) => void; focusCard: React.ReactNode }) {
  const p0 = data.tasks.filter((t) => t.status === 'pending' && t.priority === 'P0').sort((x, y) => (x.deadline ?? '').localeCompare(y.deadline ?? ''));
  const radar = deadlinesIn(data, now, new Date(now.getTime() + 8 * DAY))
    .filter((e) => dueTime(e) >= now)
    .sort((x, y) => +dueTime(x) - +dueTime(y))
    .slice(0, 5);
  const top = data.tasks.filter((t) => t.status === 'pending').sort((a, b) => b.score - a.score)[0];
  return (
    <div className="col-stack print">
      <div className="p0box">
        <Ink ink={INK.P0} />
        <span className="key" />
        <h4>
          P0<small>最紧急</small>
        </h4>
        {p0.length ? (
          <ul>
            {p0.slice(0, 3).map((t) => (
              <li
                key={t.id}
                onClick={() => {
                  const bk = data.blocks.find((x) => x.taskId === t.id && +new Date(x.end) > now.getTime());
                  if (bk) onBlock(bk);
                }}
              >
                {t.title}
                <small>
                  {t.deadline ? `截止 ${WEEKDAY_ZH[new Date(t.deadline).getDay()]} ${fmtHM(new Date(t.deadline))}` : ''} · 紧急度 {t.score}
                </small>
              </li>
            ))}
          </ul>
        ) : (
          <div className="calm">
            没有 P0。
            {top && (
              <span style={{ display: 'block', fontFamily: 'var(--f-mono)', fontSize: 11, marginTop: 4 }}>
                排在最前：{top.title}（{top.priority}·{top.score}）
              </span>
            )}
          </div>
        )}
      </div>
      {focusCard}
      <section>
        <div className="panel-h">
          <h3>截止雷达</h3>
          <small>8 天内 · 作业 / 考试</small>
        </div>
        <ul className="radar">
          {radar.map((e) => (
            <li key={e.id} onClick={() => onEvent(e)}>
              <span className="when">
                {WEEKDAY_ZH[dueTime(e).getDay()]} {fmtHM(dueTime(e))}
              </span>
              <span className="what">{e.title}</span>
            </li>
          ))}
          {!radar.length && <li style={{ cursor: 'default' }}>8 天内没有 DDL</li>}
        </ul>
      </section>
      <section>
        <div className="panel-h">
          <h3>油墨对照</h3>
          <small>每种颜色是一只印鼓</small>
        </div>
        <Legend />
      </section>
    </div>
  );
}
