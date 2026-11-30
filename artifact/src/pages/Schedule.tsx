import React, { useMemo } from 'react';
import type { AppData, Block, CalEvent, Task } from '../model.ts';
import { classesIn, deadlinesIn } from '../engine.ts';
import { dueTime } from '../../../server/due.ts';
import { addDays, DAY, fmtHM, sameDay, startOfDay, WEEKDAY_ZH } from '../../../server/time.ts';
import { CheckBox, CRAYON, PRIO_LABEL, StrikeLine, Tape, TodayRing, Wax, WeatherStamp, type Weather } from '../components/bits.tsx';

export const START_H = 7;
export const END_H = 23;
export const HOUR_PX = 34;
const GRID_H = (END_H - START_H) * HOUR_PX;

export interface ScheduleProps {
  side: 'left' | 'right';
  weekStart: Date;
  data: AppData;
  now: Date;
  fresh: Set<string>;
  justDone: Set<string>;
  onBlock: (b: Block) => void;
  onEvent: (e: CalEvent) => void;
  onToggle: (taskId: string) => void;
  focusCard?: React.ReactNode;
}

function isoWeek(d: Date): number {
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day);
  const y0 = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
  return Math.ceil(((t.getTime() - y0.getTime()) / DAY + 1) / 7);
}

const yOf = (d: Date) => {
  const m = (d.getHours() - START_H) * 60 + d.getMinutes();
  return Math.max(0, Math.min(GRID_H, (m / 60) * HOUR_PX));
};

export function weatherOf(d: AppData, now: Date): Weather {
  const a = startOfDay(now);
  const b = new Date(a.getTime() + DAY);
  const classMin = classesIn(d, a, b)
    .filter((c) => new Date(c.start) >= a && new Date(c.start) < b)
    .reduce((s, c) => s + (+new Date(c.end) - +new Date(c.start)) / 60000, 0);
  const taskMin = d.blocks.filter((x) => new Date(x.start) >= a && new Date(x.start) < b).reduce((s, x) => s + (+new Date(x.end) - +new Date(x.start)) / 60000, 0);
  const p0 = d.tasks.filter((t) => t.status === 'pending' && t.priority === 'P0').length;
  const load = classMin + taskMin;
  if (p0 >= 2 || load >= 9.5 * 60) return 'storm';
  if (p0 === 1 || load >= 6.5 * 60) return 'steady';
  return 'sunny';
}

// deterministic wobble so pencil lines look hand-ruled but never jitter between renders
function wob(i: number, k: number) {
  const x = Math.sin(i * 12.9898 + k * 78.233) * 43758.5453;
  return (x - Math.floor(x) - 0.5) * 2;
}

function GridLines({ cols }: { cols: number }) {
  const hs: string[] = [];
  for (let h = 0; h <= END_H - START_H; h++) {
    const y = h * HOUR_PX;
    hs.push(`M0 ${y + wob(h, 1) * 0.6} C 300 ${y + wob(h, 2) * 1.1}, 650 ${y + wob(h, 3) * 1.1}, 1000 ${y + wob(h, 4) * 0.6}`);
  }
  const halves: string[] = [];
  for (let h = 0; h < END_H - START_H; h++) {
    const y = h * HOUR_PX + HOUR_PX / 2;
    halves.push(`M0 ${y} L1000 ${y + wob(h, 9) * 0.5}`);
  }
  const vs: string[] = [];
  for (let c = 0; c <= cols; c++) {
    const x = (c / cols) * 1000;
    vs.push(`M${x + wob(c, 5) * 2} 0 C ${x + wob(c, 6) * 3} ${GRID_H * 0.35}, ${x + wob(c, 7) * 3} ${GRID_H * 0.7}, ${x + wob(c, 8) * 2} ${GRID_H}`);
  }
  return (
    <svg className="grid-svg" viewBox={`0 0 1000 ${GRID_H}`} preserveAspectRatio="none" aria-hidden="true" style={{ filter: 'url(#rough)' }}>
      <path d={halves.join(' ')} strokeWidth="0.6" strokeDasharray="2 4" vectorEffect="non-scaling-stroke" opacity="0.55" />
      <path d={hs.join(' ')} strokeWidth="0.9" vectorEffect="non-scaling-stroke" />
      <path d={vs.join(' ')} strokeWidth="1.4" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

function taskColor(t: Task | undefined): string {
  if (!t) return CRAYON.P3;
  if (t.status === 'done') return CRAYON.done;
  return CRAYON[t.priority];
}

export function SchedulePage(p: ScheduleProps) {
  const { data, now, weekStart, side } = p;
  const dayIdx = side === 'left' ? [0, 1, 2, 3] : [4, 5, 6];
  const weekEnd = addDays(weekStart, 7);
  const taskById = useMemo(() => new Map(data.tasks.map((t) => [t.id, t])), [data.tasks]);
  const cls = useMemo(() => classesIn(data, weekStart, weekEnd), [data, weekStart.getTime()]);
  const ddls = useMemo(() => deadlinesIn(data, addDays(weekStart, -1), addDays(weekEnd, 1)), [data, weekStart.getTime()]);
  const inWeek = now >= weekStart && now < weekEnd;
  const days = dayIdx.map((i) => addDays(weekStart, i));
  const cols = days.length;
  const today0 = startOfDay(now);

  const header =
    side === 'left' ? (
      <div className="wk-head">
        <div>
          <h2 className="h-title">第 {isoWeek(weekStart)} 周 · 日程画页</h2>
          <div className="h-sub">
            {weekStart.getMonth() + 1}/{weekStart.getDate()} – {addDays(weekStart, 6).getMonth() + 1}/{addDays(weekStart, 6).getDate()}
            {!inWeek && <span> · {weekStart > now ? '下周预排' : '往期回看'}</span>}
          </div>
          <div className="legend" aria-label="颜色图例">
            {(
              [
                ['ManageBac 课表', CRAYON.school],
                ['SAT / 校外课', CRAYON.external],
                ['P0 紧急', CRAYON.P0],
                ['P1 重要', CRAYON.P1],
                ['P2 常规', CRAYON.P2],
                ['ManageBac DDL', CRAYON.ddl],
              ] as const
            ).map(([l, c]) => (
              <span key={l}>
                <i>
                  <Wax color={c} />
                </i>
                {l}
              </span>
            ))}
          </div>
        </div>
        {inWeek && <WeatherStamp kind={weatherOf(data, now)} date={`${now.getFullYear()}.${now.getMonth() + 1}.${now.getDate()}`} />}
      </div>
    ) : (
      <RightHeader data={data} weekStart={weekStart} now={now} />
    );

  const gridCols = side === 'left' ? `30px repeat(${cols}, 1fr)` : `repeat(${cols}, 1fr) 146px`;

  return (
    <div className="pg">
      {header}
      <div className="days-head" style={{ gridTemplateColumns: gridCols }}>
        {side === 'left' && <div />}
        {days.map((d) => {
          const allDay = ddls.filter((e) => e.allDay && sameDay(new Date(e.start), d));
          return (
            <div key={d.getTime()} className={`day-h${d < today0 ? ' past' : ''}`}>
              <div className="wd">{WEEKDAY_ZH[d.getDay()]}</div>
              <div className="dn" style={{ position: 'relative' }}>
                {d.getMonth() + 1}/{d.getDate()}
                {sameDay(d, now) && <TodayRing />}
              </div>
              {allDay.length > 0 && (
                <button className="allday" style={{ border: 0, background: 'none', padding: 0, cursor: 'pointer' }} onClick={() => p.onEvent(allDay[0])} title={allDay.map((e) => e.title).join('\n')}>
                  ⚑ 全天 DDL · {allDay[0].title}
                </button>
              )}
            </div>
          );
        })}
        {side === 'right' && <div />}
      </div>
      <div className="grid-wrap" style={{ gridTemplateColumns: gridCols, height: GRID_H }}>
        {side === 'left' && (
          <div className="hours" aria-hidden="true">
            {Array.from({ length: END_H - START_H + 1 }, (_, i) => (
              <span key={i} style={{ top: i * HOUR_PX }}>
                {START_H + i}
              </span>
            ))}
          </div>
        )}
        <div style={{ gridColumn: side === 'left' ? `2 / span ${cols}` : `1 / span ${cols}`, gridRow: 1, position: 'relative', height: GRID_H }}>
          <GridLines cols={cols} />
          <div style={{ position: 'absolute', inset: 0, display: 'grid', gridTemplateColumns: `repeat(${cols}, 1fr)` }}>
            {days.map((d) => (
              <DayColumn key={d.getTime()} day={d} {...p} cls={cls} ddls={ddls} taskById={taskById} />
            ))}
          </div>
        </div>
        {side === 'right' && <SideColumn {...p} taskById={taskById} />}
      </div>
      <span className="pgno">p.{side === 'left' ? '01' : '02'}</span>
    </div>
  );
}

function RightHeader({ data, weekStart, now }: { data: AppData; weekStart: Date; now: Date }) {
  const we = addDays(weekStart, 7);
  const bs = data.blocks.filter((b) => new Date(b.start) >= weekStart && new Date(b.start) < we);
  const mins = bs.reduce((s, b) => s + (+new Date(b.end) - +new Date(b.start)) / 60000, 0);
  const doneMin = bs.filter((b) => data.tasks.find((t) => t.id === b.taskId)?.status === 'done').reduce((s, b) => s + (+new Date(b.end) - +new Date(b.start)) / 60000, 0);
  const unsched = data.tasks.filter((t) => t.status === 'pending' && t.unscheduledMin > 0);
  return (
    <div className="wk-head">
      <div>
        <div className="label">本周任务块</div>
        <div className="h-title" style={{ fontSize: 26 }}>
          {bs.length} 段 · {(mins / 60).toFixed(1)} 小时
        </div>
        <div className="h-sub">
          已完成 {(doneMin / 60).toFixed(1)}h{unsched.length ? ` · ⚠️ ${unsched.length} 项排不下` : ' · 零撞课'}
        </div>
      </div>
      <div className="hand" style={{ fontSize: 15, color: 'var(--ink-soft)', textAlign: 'right', maxWidth: 170, lineHeight: 1.2 }}>
        右下角纸角翻到下一周 ↘
        <br />
        点任何色块看排程理由
      </div>
    </div>
  );
}

function DayColumn(p: ScheduleProps & { day: Date; cls: CalEvent[]; ddls: CalEvent[]; taskById: Map<string, Task> }) {
  const { day, now, data } = p;
  const end = new Date(day.getTime() + DAY);
  const classes = p.cls.filter((c) => !c.allDay && new Date(c.start) < end && new Date(c.end) > day);
  const blocks = data.blocks.filter((b) => new Date(b.start) < end && new Date(b.end) > day);
  const ddls = p.ddls.filter((e) => !e.allDay && dueTime(e) >= day && dueTime(e) < end);
  const today = sameDay(day, now);
  const past = end <= now;
  let delay = 0;
  return (
    <div className={`col${past ? ' past-day' : ''}`}>
      {today && <div className="past-shade" style={{ height: yOf(now) }} />}
      {classes.map((c) => {
        const s = new Date(c.start);
        const e = new Date(c.end);
        const top = yOf(s);
        const h = Math.max(12, yOf(e) - top);
        return (
          <div key={c.id} className="cb" style={{ top, height: h, left: 2, right: 2 }} onClick={() => p.onEvent(c)} role="button" tabIndex={0} onKeyDown={(k) => k.key === 'Enter' && p.onEvent(c)} title={`${c.title} ${fmtHM(s)}–${fmtHM(e)}`}>
            <Wax color={c.external ? CRAYON.external : CRAYON.school} opacity={c.external ? 0.72 : 0.6} />
            <div className="cb-txt">
              <span className="cb-title">{c.title}</span>
              {h >= 30 && (
                <span className="cb-meta">
                  <span className="t">{fmtHM(s)}</span> {c.location ?? ''}
                </span>
              )}
            </div>
          </div>
        );
      })}
      {blocks.map((b) => {
        const t = p.taskById.get(b.taskId);
        const s = new Date(b.start);
        const e = new Date(b.end);
        const top = yOf(s);
        const h = Math.max(12, yOf(e) - top);
        const enter = p.fresh.has(b.id);
        if (enter) delay += 90;
        const done = t?.status === 'done';
        return (
          <div
            key={b.id}
            className={`cb${done ? ' done' : ''}${b.locked && !done ? ' locked' : ''}`}
            style={{ top, height: h, left: 3, right: 3 }}
            onClick={() => p.onBlock(b)}
            role="button"
            tabIndex={0}
            onKeyDown={(k) => k.key === 'Enter' && p.onBlock(b)}
            title={`${t?.title ?? ''} ${fmtHM(s)}–${fmtHM(e)}`}
          >
            <Wax color={taskColor(t)} opacity={done ? 0.45 : t?.priority === 'P1' ? 0.82 : 0.72} enter={enter} delay={delay} />
            <div className="cb-txt">
              <span className="cb-title">
                {!done && t && <span className="prio">{t.priority}</span>}
                {done && <span className="prio">✓</span>}
                {t?.title}
                {b.parts > 1 ? ` ${b.part}/${b.parts}` : ''}
              </span>
              {h >= 30 && (
                <span className="cb-meta">
                  <span className="t">
                    {fmtHM(s)}–{fmtHM(e)}
                  </span>
                </span>
              )}
            </div>
            {done && <StrikeLine anim={p.justDone.has(b.taskId)} />}
          </div>
        );
      })}
      {ddls.map((e) => {
        const due = dueTime(e);
        return (
          <div key={e.id} className="ddl" style={{ top: yOf(due) }} onClick={() => p.onEvent(e)} role="button" tabIndex={0} title={`DDL ${e.title} ${fmtHM(due)}`}>
            <span className="line">
              <Wax color={CRAYON.ddl} />
            </span>
            <span className="flag">
              <b>{fmtHM(due)}</b> {e.title.replace(/^[^:：]+[:：]\s*/, '')}
            </span>
          </div>
        );
      })}
      {today && <div className="now-line" style={{ top: yOf(now) }} aria-label={`现在 ${fmtHM(now)}`} />}
    </div>
  );
}

function SideColumn(p: ScheduleProps & { taskById: Map<string, Task> }) {
  const { data, now } = p;
  const a = startOfDay(now);
  const b = new Date(a.getTime() + DAY);
  const p0 = data.tasks.filter((t) => t.status === 'pending' && t.priority === 'P0').sort((x, y) => (x.deadline ?? '').localeCompare(y.deadline ?? ''));
  const today = data.blocks
    .filter((x) => new Date(x.start) >= a && new Date(x.start) < b)
    .sort((x, y) => x.start.localeCompare(y.start))
    .map((x) => ({ b: x, t: p.taskById.get(x.taskId) }))
    .filter((x) => x.t);
  const radar = deadlinesIn(data, now, new Date(now.getTime() + 7 * DAY))
    .filter((e) => dueTime(e) >= now)
    .sort((x, y) => +dueTime(x) - +dueTime(y))
    .slice(0, 4);
  return (
    <div className="side" style={{ gridRow: 1, gridColumn: 4 }}>
      <div className="sticky p0">
        <Tape />
        <h4>P0 便签</h4>
        {p0.length ? (
          <ul>
            {p0.slice(0, 3).map((t) => (
              <li key={t.id} onClick={() => { const bk = data.blocks.find((x) => x.taskId === t.id && +new Date(x.end) > now.getTime()); if (bk) p.onBlock(bk); }}>
                {t.title}
                <small>
                  {t.deadline ? `截止 ${WEEKDAY_ZH[new Date(t.deadline).getDay()]} ${fmtHM(new Date(t.deadline))}` : ''} · {t.score} 分
                </small>
              </li>
            ))}
          </ul>
        ) : (
          <div className="empty-note">没有 P0，呼——</div>
        )}
      </div>
      <div className="todo">
        <h4>今日清单</h4>
        {today.length ? (
          <ul>
            {today.slice(0, 7).map(({ b: bk, t }) => (
              <li key={bk.id} className={t!.status === 'done' ? 'done' : ''}>
                <CheckBox on={t!.status === 'done'} onClick={() => p.onToggle(t!.id)} label={`完成 ${t!.title}`} />
                <span className="tt" onClick={() => p.onBlock(bk)}>
                  <span>{t!.title}</span>
                  <small>
                    {fmtHM(new Date(bk.start))} · {PRIO_LABEL[t!.priority]}
                  </small>
                  {t!.status === 'done' && <StrikeLine anim={p.justDone.has(t!.id)} />}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <div className="empty-note">今天没有排任务</div>
        )}
      </div>
      <div className="radar">
        <h4>截止雷达</h4>
        <ul>
          {radar.map((e) => (
            <li key={e.id} onClick={() => p.onEvent(e)} style={{ cursor: 'pointer' }}>
              <b>{WEEKDAY_ZH[dueTime(e).getDay()]}</b>
              <span>{e.title.replace(/^[^:：]+[:：]\s*/, '').slice(0, 26)}</span>
            </li>
          ))}
          {!radar.length && <li className="empty-note">7 天内没有 DDL</li>}
        </ul>
      </div>
      {p.focusCard}
    </div>
  );
}
