import React, { useState } from 'react';
import type { AppData, Block, CalEvent, Mood, Task } from '../model.ts';
import { buildBusy, overlaps } from '../../../server/scheduler.ts';
import { classesIn } from '../engine.ts';
import { dueTime } from '../../../server/due.ts';
import { addDays, fmtDuration, fmtHM, fmtNice, MIN, parseLocal, startOfDay, toLocalInput, WEEKDAY_ZH } from '../../../server/time.ts';
import { CRAYON, Hourglass, PRIO_LABEL, Tape } from './bits.tsx';
import { shortName } from '../pages/Grades.tsx';

const PRIO_INK: Record<string, string> = { P0: '#9c3520', P1: '#8a6512', P2: '#4f6e43', P3: '#6b5c45' };

export function Card({ title, onClose, children, wide }: { title: string; onClose: () => void; children: React.ReactNode; wide?: boolean }) {
  React.useEffect(() => {
    const on = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, [onClose]);
  return (
    <div className="veil" onMouseDown={(e) => e.target === e.currentTarget && onClose()} role="dialog" aria-modal="true" aria-label={title}>
      <div className="card" style={wide ? { width: 'min(760px, 100%)' } : undefined}>
        <Tape className="l" />
        <Tape className="r" warm />
        <h2>{title}</h2>
        <button className="x" onClick={onClose} aria-label="关闭">
          合上 ×
        </button>
        {children}
      </div>
    </div>
  );
}

/** Where a block would collide with classes (+buffer) / sleep / meals / other locked blocks. */
export function conflictsFor(d: AppData, block: Block, start: Date, end: Date): string[] {
  const classes = classesIn(d, addDays(start, -1), addDays(end, 1));
  const others = d.blocks.filter((b) => b.id !== block.id && b.locked).map((b) => ({ taskId: b.taskId, start: +new Date(b.start), end: +new Date(b.end) }));
  const busy = buildBusy({ now: addDays(start, -1), horizonDays: 3, routine: d.settings, classes, locked: others });
  const iv = { start: +start, end: +end };
  return [...new Set(busy.filter((b) => overlaps(b, iv)).map((b) => b.label ?? '占用'))];
}

export function BlockModal(props: {
  data: AppData;
  block: Block;
  onClose: () => void;
  onMove: (start: Date, end: Date) => void;
  onLock: (locked: boolean) => void;
  onComplete: () => void;
  onFocus: () => void;
  onDelete: () => void;
}) {
  const { data, block } = props;
  const t = data.tasks.find((x) => x.id === block.taskId) as Task | undefined;
  const now = new Date();
  const dur = (+new Date(block.end) - +new Date(block.start)) / MIN;
  const [start, setStart] = useState(toLocalInput(new Date(block.start)));
  const [len, setLen] = useState(String(Math.round(dur)));
  const [confirmDel, setConfirmDel] = useState(false);
  const [force, setForce] = useState(false);
  if (!t) return null;
  const s = parseLocal(start);
  const e = s ? new Date(+s + (parseInt(len, 10) || dur) * MIN) : null;
  const hard = s && e ? conflictsFor(data, block, s, e) : [];
  const changed = s && (+s !== +new Date(block.start) || (parseInt(len, 10) || dur) !== Math.round(dur));
  const done = t.status === 'done';
  return (
    <Card title={t.title} onClose={props.onClose}>
      <div className="note" style={{ marginTop: 0 }}>
        <span style={{ color: PRIO_INK[t.priority], fontWeight: 700 }}>
          {done ? '✓ 已完成' : `${t.priority} · ${PRIO_LABEL[t.priority]} · 紧急度 ${t.score}/100`}
        </span>
        {' · '}
        {shortName(t.subject)} · {block.parts > 1 ? `第 ${block.part}/${block.parts} 段 · ` : ''}
        {fmtNice(new Date(block.start), now)}–{fmtHM(new Date(block.end))}
        {block.locked && !done ? ' · 🔒 已锁定' : ''}
      </div>
      <section>
        <h5>AI 排程理由</h5>
        <ul className="reasons">
          <li>{block.reason}</li>
          {t.reasons.map((r) => (
            <li key={r}>{r}</li>
          ))}
        </ul>
        <dl className="kv" style={{ marginTop: 8 }}>
          <dt>预估</dt>
          <dd>
            {fmtDuration(t.estimateMin)}
            {t.progressMin ? `（已做 ${t.progressMin} 分钟）` : ''}
          </dd>
          <dt>认知负荷</dt>
          <dd>{t.load === 'high' ? '高 · 适合黄金时段' : t.load === 'low' ? '低 · 碎片时间即可' : '中'}</dd>
          <dt>截止</dt>
          <dd>{t.deadline ? fmtNice(new Date(t.deadline), now) : '—'}</dd>
        </dl>
      </section>
      {!done && (
        <section>
          <h5>手动改时间（改完自动锁定）</h5>
          <div className="frow">
            <label className="field">
              开始
              <input id="blk-start" type="datetime-local" value={start} onChange={(ev) => { setStart(ev.target.value); setForce(false); }} />
            </label>
            <label className="field" style={{ flex: '0 1 100px' }}>
              时长（分钟）
              <input id="blk-len" type="number" min={10} step={5} value={len} onChange={(ev) => { setLen(ev.target.value); setForce(false); }} />
            </label>
          </div>
          {changed && hard.length > 0 && (
            <div className="warn">
              ⚠️ 这段时间和「{hard.join('、')}」冲突。
              {!force && (
                <button className="btn-ink red" style={{ marginLeft: 8 }} onClick={() => setForce(true)}>
                  我知道，仍然放这里
                </button>
              )}
            </div>
          )}
        </section>
      )}
      <div className="actions">
        {!done && changed && s && e && (
          <button className="btn-ink solid" disabled={hard.length > 0 && !force} onClick={() => props.onMove(s, e)}>
            改到这里并锁定
          </button>
        )}
        {!done && !changed && (
          <button className="btn-ink" onClick={() => props.onLock(!block.locked)}>
            {block.locked ? '🔓 解锁（交给 AI 重排）' : '🔒 锁定在这个时间'}
          </button>
        )}
        {!done && (
          <button className="btn-ink" onClick={props.onFocus}>
            ⏳ 开始专注计时
          </button>
        )}
        {!done && (
          <button className="btn-ink" onClick={props.onComplete}>
            ✓ 标记完成
          </button>
        )}
        {!confirmDel ? (
          <button className="btn-ink red" onClick={() => setConfirmDel(true)}>
            删除任务
          </button>
        ) : (
          <>
            <span className="warn" style={{ marginTop: 0, alignSelf: 'center' }}>
              删掉整个任务和它的 {data.blocks.filter((b) => b.taskId === t.id).length} 个时间块？
            </span>
            <button className="btn-ink red" onClick={props.onDelete}>
              确认删除
            </button>
            <button className="btn-ink" onClick={() => setConfirmDel(false)}>
              算了
            </button>
          </>
        )}
      </div>
    </Card>
  );
}

export function EventModal({ ev, data, onClose, onDelete }: { ev: CalEvent; data: AppData; onClose: () => void; onDelete?: () => void }) {
  const now = new Date();
  const s = new Date(ev.start);
  const isDdl = ev.kind === 'deadline';
  const linked = isDdl ? data.tasks.filter((t) => t.status === 'pending' && t.deadlineNote.includes(ev.title)) : [];
  const isCourse = ev.source.startsWith('course:');
  const src = isCourse ? (ev.external ? '校外课（每周固定）' : '校内周课表（每周固定）') : ev.source === 'manual' ? (isDdl ? '聊天 / 手动记录' : '临时加课（聊天 / 手动）') : data.subscriptions.find((x) => x.id === ev.source)?.name ?? ev.source;
  return (
    <Card title={ev.title} onClose={onClose}>
      <dl className="kv">
        <dt>类型</dt>
        <dd>{isDdl ? `${ev.source === 'manual' ? '自己记的' : '日历订阅'} ${ev.ddlType === 'exam' ? '考试' : '作业'} DDL · 里程碑（不占用时间）` : ev.external ? '校外课 · 不可占用' : '校内课 · 不可占用'}</dd>
        <dt>时间</dt>
        <dd>{isDdl ? `${fmtNice(dueTime(ev), now)} 截止${ev.allDay ? '（全天，按当天 08:00 前处理）' : ''}` : `${fmtNice(s, now)}–${fmtHM(new Date(ev.end))}`}</dd>
        {ev.location && (
          <>
            <dt>地点</dt>
            <dd>{ev.location}</dd>
          </>
        )}
        <dt>学科</dt>
        <dd>{shortName(ev.subject)}</dd>
        <dt>来源</dt>
        <dd>{src}</dd>
        {!isDdl && (
          <>
            <dt>缓冲</dt>
            <dd>课前课后各留 {data.settings.bufferMin} 分钟，不排任务</dd>
          </>
        )}
      </dl>
      {isDdl && (
        <section>
          <h5>挂在这个 DDL 上的待办</h5>
          {linked.length ? (
            <ul className="reasons">
              {linked.map((t) => (
                <li key={t.id}>
                  [{t.priority}] {t.title} · {fmtDuration(t.estimateMin)}
                </li>
              ))}
            </ul>
          ) : (
            <div className="note">还没有。在便签里写一句「{shortName(ev.subject)} 的 {ev.title.split(/[:：]/).pop()?.trim().slice(0, 12)} 要 2 小时」就会自动挂上来。</div>
          )}
        </section>
      )}
      {onDelete && (
        <div className="actions">
          <button className="btn-ink red" onClick={onDelete}>
            {isCourse ? '删除这门每周固定课' : isDdl ? '删除这条 DDL' : '删除这节课'}
          </button>
        </div>
      )}
    </Card>
  );
}

export interface FocusState {
  taskId: string;
  startedAt: number;
  accMs: number;
  running: boolean;
}

export const elapsedMin = (f: FocusState, now = Date.now()) => (f.accMs + (f.running ? now - f.startedAt : 0)) / 60000;

export function FocusCard({ focus, task, now, onPause, onStop }: { focus: FocusState; task?: Task; now: number; onPause: () => void; onStop: () => void }) {
  const ms = focus.accMs + (focus.running ? now - focus.startedAt : 0);
  const mm = Math.floor(ms / 60000);
  const ss = Math.floor((ms % 60000) / 1000);
  return (
    <div className={`focus${focus.running ? '' : ' paused'}`} aria-live="off">
      <Tape warm />
      <h4>专注沙漏</h4>
      <div className="row">
        <Hourglass />
        <div>
          <div className="clock">
            {String(mm).padStart(2, '0')}:{String(ss).padStart(2, '0')}
          </div>
          <div className="tname">{task?.title ?? '…'}</div>
        </div>
      </div>
      <div className="row" style={{ marginTop: 4 }}>
        <button className="btn-ink" onClick={onPause}>
          {focus.running ? '暂停' : '继续'}
        </button>
        <button className="btn-ink solid" onClick={onStop}>
          结束
        </button>
      </div>
    </div>
  );
}

export function MoodModal({ task, minutes, onClose, onSave }: { task?: Task; minutes: number; onClose: () => void; onSave: (min: number, mood: Mood | null, finish: boolean) => void }) {
  const [min, setMin] = useState(String(Math.max(1, Math.round(minutes))));
  const [mood, setMood] = useState<Mood | null>(null);
  const moods: [Mood, string][] = [
    ['fire', '🔥 状态拉满'],
    ['steady', '☕ 稳扎稳打'],
    ['grind', '😵 硬啃下来'],
  ];
  const m = Math.max(1, parseInt(min, 10) || 1);
  return (
    <Card title="这一段专注结束啦" onClose={onClose}>
      <div className="note">{task?.title}{task ? ` · 预估 ${task.estimateMin} 分钟` : ''}</div>
      <div className="frow">
        <label className="field" style={{ flex: '0 1 140px' }}>
          实际用了（分钟）
          <input id="mood-min" type="number" min={1} value={min} onChange={(e) => setMin(e.target.value)} />
        </label>
      </div>
      <section>
        <h5>盖一个体感印章</h5>
        <div className="moods">
          {moods.map(([k, l]) => (
            <button key={k} className={`moodbtn ${k}${mood === k ? ' on' : ''}`} onClick={() => setMood(mood === k ? null : k)} aria-pressed={mood === k}>
              {l}
            </button>
          ))}
        </div>
      </section>
      <div className="actions">
        <button className="btn-ink solid" onClick={() => onSave(m, mood, true)}>
          记录并完成任务
        </button>
        <button className="btn-ink" onClick={() => onSave(m, mood, false)}>
          只记录时长（还没做完）
        </button>
      </div>
      <div className="note">记录会更新「作业耗时」与「估时校准尺」，之后同科目的排程会按你的真实节奏自动校准。</div>
    </Card>
  );
}

export function Toast({ text }: { text: string }) {
  return (
    <div className="toast" role="status">
      {text}
    </div>
  );
}

export const weekdayName = (i: number) => WEEKDAY_ZH[i];
export const todayStart = () => startOfDay(new Date());
