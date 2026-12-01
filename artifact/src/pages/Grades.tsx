import React, { useMemo, useState } from 'react';
import type { AppData, Grade, Target } from '../model.ts';
import { weakOf } from '../engine.ts';
import { calibration, fmtScore, scaleMax } from '../../../server/subjects.ts';
import { addDays, DAY, startOfDay, startOfWeek, WEEKDAY_ZH } from '../../../server/time.ts';
import { BoostStamp, CRAYON, Wax } from '../components/bits.tsx';

const SHORT: Record<string, string> = {
  'Math AA HL': '数学 AA HL',
  'Physics HL': '物理 HL',
  'Economics HL': '经济 HL',
  'English A SL': '英语 A SL',
  'Chinese B SL': '中文 B SL',
  TOK: 'TOK',
  'AP Calculus BC': 'AP 微积分 BC',
  'AP Calculus AB': 'AP 微积分 AB',
  'AP Physics C': 'AP 物理 C',
  'AP Physics 1': 'AP 物理 1',
  'AP Chemistry': 'AP 化学',
  'AP Biology': 'AP 生物',
  'AP CSA': 'AP 计算机 A',
  'AP Microeconomics': 'AP 微观经济',
  'AP Macroeconomics': 'AP 宏观经济',
  'AP Statistics': 'AP 统计',
  'AP Psychology': 'AP 心理',
  'AP US History': 'AP 美史',
  'AP World History': 'AP 世界史',
  'AP English Lang': 'AP 英语写作',
  'AP English Lit': 'AP 英语文学',
  'AP Chinese': 'AP 中文',
  TOEFL: '托福',
  SAT: 'SAT',
};
export const shortName = (s: string | null) => (s ? SHORT[s] ?? s : '其他');

function bySubject(grades: Grade[]) {
  const m = new Map<string, Grade[]>();
  for (const g of [...grades].sort((a, b) => a.date.localeCompare(b.date))) {
    if (!m.has(g.subject)) m.set(g.subject, []);
    m.get(g.subject)!.push(g);
  }
  return m;
}

export interface GradesLeftProps {
  data: AppData;
  now: Date;
  selected: string | null;
  onSelect: (s: string) => void;
  onTarget: (t: Target) => void;
  onAddGrade: (g: { subject: string; score: number; max: number; note: string }) => void;
}

export function GradesLeft({ data, now, selected, onSelect, onTarget, onAddGrade }: GradesLeftProps) {
  const groups = useMemo(() => bySubject(data.grades), [data.grades]);
  const weak = useMemo(() => new Map(weakOf(data).map((w) => [w.subject, w])), [data]);
  const subjects = [...groups.keys()].sort((a, b) => (a === 'SAT' ? -1 : b === 'SAT' ? 1 : a.localeCompare(b)));
  const sel = selected && groups.has(selected) ? selected : subjects[0];
  const [editing, setEditing] = useState<string | null>(null);
  const [form, setForm] = useState({ subject: 'Physics HL', score: '', max: '7', note: '测验' });

  return (
    <div className="pg">
      <div className="wk-head" style={{ height: 'auto' }}>
        <div>
          <h2 className="h-title">成绩与学情画册</h2>
          <div className="h-sub">近 6 周 · 低于目标的科目会被排程自动小幅提权</div>
        </div>
      </div>
      <div className="cards">
        {subjects.slice(0, 6).map((s) => {
          const list = groups.get(s)!;
          const last = list[list.length - 1];
          const prev = list[list.length - 2];
          const delta = prev ? last.score / last.max - prev.score / prev.max : 0;
          const dRaw = prev ? last.score - prev.score : 0;
          const t = data.targets.find((x) => x.subject === s);
          const w = weak.get(s);
          return (
            <button key={s} className={`gcard${s === sel ? ' sel' : ''}`} onClick={() => onSelect(s)} aria-pressed={s === sel}>
              <div className="nm">{shortName(s)}</div>
              <div>
                <span className="sc">{fmtScore(last.score, last.max)}</span>
                {prev && <span className={`dl ${delta > 0 ? 'up' : delta < 0 ? 'down' : ''}`}>{delta > 0 ? `↗ +${+dRaw.toFixed(1)}` : delta < 0 ? `↘ ${+dRaw.toFixed(1)}` : '→ 持平'}</span>}
              </div>
              <div className="tg" onClick={(e) => e.stopPropagation()}>
                目标{' '}
                {editing === s ? (
                  <input
                    className="inline-in"
                    autoFocus
                    type="number"
                    defaultValue={t?.target}
                    onBlur={(e) => {
                      const v = parseFloat(e.target.value);
                      if (isFinite(v) && t) onTarget({ ...t, target: v });
                      setEditing(null);
                    }}
                    onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
                    aria-label={`${s} 目标分`}
                  />
                ) : (
                  <button onClick={() => setEditing(s)} title="点一下改目标分">
                    {t ? fmtScore(t.target, scaleMax(t.scale)) : '未设'}
                  </button>
                )}
                {' · '}
                {list.length} 次
              </div>
              {w && <BoostStamp boost={w.boost} />}
            </button>
          );
        })}
      </div>
      {sel && <TrendChart grades={groups.get(sel) ?? []} target={data.targets.find((t) => t.subject === sel)} subject={sel} />}
      <form
        className="addgrade"
        onSubmit={(e) => {
          e.preventDefault();
          const score = parseFloat(form.score);
          const max = parseFloat(form.max);
          if (!isFinite(score) || !isFinite(max) || max <= 0) return;
          onAddGrade({ subject: form.subject, score, max, note: form.note });
          setForm({ ...form, score: '' });
        }}
      >
        <span className="label">记一笔</span>
        <select id="g-subj" className="inline-in" value={form.subject} onChange={(e) => { const s = e.target.value; setForm({ ...form, subject: s, max: s === 'SAT' ? '1600' : '7', note: s === 'SAT' ? '模考' : form.note }); }}>
          {data.settings.subjects.map((s) => (
            <option key={s.name} value={s.name}>
              {shortName(s.name)}
            </option>
          ))}
        </select>
        <input id="g-score" className="inline-in" style={{ width: 60 }} placeholder="分数" value={form.score} onChange={(e) => setForm({ ...form, score: e.target.value })} inputMode="decimal" aria-label="分数" />
        <span>/</span>
        <input id="g-max" className="inline-in" style={{ width: 52 }} value={form.max} onChange={(e) => setForm({ ...form, max: e.target.value })} inputMode="decimal" aria-label="满分" />
        <input id="g-note" className="inline-in" style={{ width: 60 }} value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} aria-label="类型" />
        <button className="btn-ink" type="submit">
          记入
        </button>
      </form>
      <span className="pgno">p.03</span>
    </div>
  );
}

/** Hand-drawn trend on blue-grey graph paper, red dashed target line labelled on the LEFT gutter. */
function TrendChart({ grades, target, subject }: { grades: Grade[]; target?: Target; subject: string }) {
  const W = 488;
  const H = 228;
  const padL = 46;
  const padR = 26;
  const padT = 24;
  const padB = 26;
  const isSat = grades[0]?.max === 1600 || target?.scale === 'sat';
  const vals = grades.map((g) => (isSat ? g.score : (g.score / g.max) * (target ? scaleMax(target.scale) : g.max)));
  const tVal = target?.target;
  let lo = Math.min(...vals, tVal ?? Infinity);
  let hi = Math.max(...vals, tVal ?? -Infinity);
  if (isSat) {
    lo = Math.floor((lo - 40) / 50) * 50;
    hi = Math.min(1600, Math.ceil((hi + 30) / 50) * 50);
  } else {
    lo = Math.max(0, Math.floor(lo) - 1);
    hi = Math.min(7, Math.ceil(hi) + (Math.ceil(hi) === hi ? 0.5 : 0));
    hi = Math.max(hi, lo + 2);
  }
  const x = (i: number) => padL + (grades.length <= 1 ? (W - padL - padR) / 2 : (i / (grades.length - 1)) * (W - padL - padR));
  const y = (v: number) => padT + (1 - (v - lo) / (hi - lo)) * (H - padT - padB);
  const ticks: number[] = [];
  const step = isSat ? 50 : 1;
  for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) ticks.push(+v.toFixed(2));
  const pts = vals.map((v, i) => [x(i), y(v)] as const);
  const path = pts.map(([px, py], i) => (i ? `L${px.toFixed(1)} ${py.toFixed(1)}` : `M${px.toFixed(1)} ${py.toFixed(1)}`)).join(' ');
  const fmt = (v: number) => (isSat ? String(Math.round(v)) : +v.toFixed(1) + '');
  return (
    <div className="chart-box">
      <div className="sec-h">
        {shortName(subject)} 趋势 <small>点上方卡片切换科目</small>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${subject} 成绩趋势`}>
        <defs>
          <pattern id="gp-minor" width="8" height="8" patternUnits="userSpaceOnUse">
            <path d="M8 0 L0 0 0 8" fill="none" stroke="rgba(120,150,175,.28)" strokeWidth="0.6" />
          </pattern>
          <pattern id="gp-major" width="40" height="40" patternUnits="userSpaceOnUse">
            <rect width="40" height="40" fill="url(#gp-minor)" />
            <path d="M40 0 L0 0 0 40" fill="none" stroke="rgba(110,140,165,.5)" strokeWidth="1" />
          </pattern>
        </defs>
        <rect x={padL - 8} y={4} width={W - padL + 8 - 4} height={H - 8} fill="#eef0ea" />
        <rect x={padL - 8} y={4} width={W - padL + 8 - 4} height={H - 8} fill="url(#gp-major)" />
        {ticks.map((t) => (
          <text key={t} x={padL - 14} y={y(t) + 4} textAnchor="end" fontSize="13" fontFamily="var(--f-hand)" fill="#6a5643">
            {fmt(t)}
          </text>
        ))}
        {tVal != null && (
          <g>
            <line x1={padL - 8} x2={W - 4} y1={y(tVal)} y2={y(tVal)} stroke="#c8402a" strokeWidth="1.6" strokeDasharray="6 4" style={{ filter: 'url(#rough)' }} />
            <rect x={padL - 6} y={y(tVal) - 17} width={64} height={14} fill="#eef0ea" opacity=".9" />
            <text x={padL - 3} y={y(tVal) - 6} fontSize="12.5" fontFamily="var(--f-hand)" fill="#b0391f" fontWeight="700">
              目标 {fmt(tVal)}
            </text>
          </g>
        )}
        <path d={path} fill="none" stroke="#3f5aa6" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" style={{ filter: 'url(#rough)' }} />
        <path d={path} fill="none" stroke="#6178c0" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" opacity=".18" />
        {pts.map(([px, py], i) => {
          const last = i === pts.length - 1;
          const nearTarget = tVal != null && Math.abs(py - y(tVal)) < 16 && px < padL + 70;
          const ly = nearTarget ? py + 18 : py - 9;
          return (
            <g key={i}>
              <circle cx={px} cy={py} r={last ? 5 : 3.6} fill={last ? '#c65b43' : '#3f5aa6'} stroke="#fdf8ec" strokeWidth="1.4" />
              <text x={last ? px - 4 : px} y={ly} textAnchor={last ? 'end' : 'middle'} fontSize="13" fontFamily="var(--f-hand)" fontWeight="700" fill="#2b1f16">
                {fmt(vals[i])}
              </text>
              <text x={px} y={H - 8} textAnchor="middle" fontSize="11.5" fontFamily="var(--f-hand)" fill="#6a5643">
                {new Date(grades[i].date).getMonth() + 1}/{new Date(grades[i].date).getDate()}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

// ---------------------------------------------------------------- right page: time spent
export function GradesRight({ data, now }: { data: AppData; now: Date }) {
  const logs = data.logs;
  const stats = useMemo(() => {
    const m = new Map<string, { a: number; e: number; n: number }>();
    for (const l of logs) {
      const k = l.subject ?? '其他';
      const v = m.get(k) ?? { a: 0, e: 0, n: 0 };
      v.a += l.actualMin;
      v.e += l.estimateMin || l.actualMin;
      v.n += 1;
      m.set(k, v);
    }
    return [...m.entries()].sort((a, b) => b[1].a - a[1].a);
  }, [logs]);
  const maxA = Math.max(60, ...stats.map(([, v]) => Math.max(v.a, v.e)));
  const today0 = startOfDay(now);
  const gridStart = addDays(startOfWeek(now), -28);
  const perDay = new Map<number, number>();
  for (const l of logs) {
    const k = startOfDay(new Date(l.date)).getTime();
    perDay.set(k, (perDay.get(k) ?? 0) + l.actualMin);
  }
  let streak = 0;
  for (let d = perDay.has(today0.getTime()) ? today0 : addDays(today0, -1); perDay.has(d.getTime()); d = addDays(d, -1)) streak++;
  const est = logs.filter((l) => l.estimateMin > 0);
  const totA = est.reduce((s, l) => s + l.actualMin, 0);
  const totE = est.reduce((s, l) => s + l.estimateMin, 0);
  const ratio = totE ? totA / totE : 1;
  const cal = calibration(logs);
  const subjRatios = stats
    .map(([k]) => [k, cal[k]] as const)
    .filter(([, r]) => r != null)
    .sort((a, b) => b[1] - a[1]);
  const over = subjRatios.filter(([, r]) => r >= 1.1);
  const under = subjRatios.filter(([, r]) => r <= 0.92);
  const advice: string[] = [];
  advice.push(`总体上你实际花的时间是预估的 ${ratio.toFixed(2)} 倍${ratio > 1.08 ? '，排程已经自动帮你多留出这部分' : ratio < 0.95 ? '，估得偏保守，可以少留一点缓冲' : '，估时挺准'}。`);
  if (over[0]) advice.push(`${shortName(over[0][0])}最容易超时（平均多 ${Math.round((over[0][1] - 1) * 100)}%），这类作业开始前先多留 ${Math.round((over[0][1] - 1) * 60)} 分钟。`);
  if (over[1]) advice.push(`${shortName(over[1][0])}也偏慢，长作文 / 实验整理别排在睡前最后一段。`);
  if (under[0]) advice.push(`${shortName(under[0][0])}通常比预估快 ${Math.round((1 - under[0][1]) * 100)}%，适合塞进碎片空档。`);
  const recent = [...logs].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 4);
  const MOOD: Record<string, string> = { fire: '🔥 状态拉满', steady: '☕ 稳扎稳打', grind: '😵 硬啃下来' };

  const rx = (r: number) => 14 + ((Math.max(0.6, Math.min(1.6, r)) - 0.6) / 1.0) * 456;
  return (
    <div className="pg">
      <div className="sec-h" style={{ marginTop: 0 }}>
        作业耗时 <small>实际总耗时 · 虚线 = 预估 · 右侧为偏差</small>
      </div>
      <div className="bars">
        {stats.slice(0, 6).map(([k, v], i) => {
          const dev = v.e ? (v.a - v.e) / v.e : 0;
          return (
            <div key={k} className="bar-row">
              <span>{shortName(k)}</span>
              <div className="track">
                <div className="fill" style={{ width: `${(v.a / maxA) * 100}%` }}>
                  <Wax color={[CRAYON.school, CRAYON.external, CRAYON.P2, CRAYON.ddl, CRAYON.P1, CRAYON.P0][i % 6]} opacity={0.78} />
                </div>
                <div className="est" style={{ left: `${(v.e / maxA) * 100}%` }} title={`预估 ${Math.round(v.e)} 分钟`} />
              </div>
              <span className={`dev ${dev > 0.05 ? 'over' : dev < -0.05 ? 'under' : ''}`}>
                {(v.a / 60).toFixed(1)}h {dev >= 0 ? '+' : ''}
                {Math.round(dev * 100)}%
              </span>
            </div>
          );
        })}
      </div>

      <div className="sec-h">
        近 35 天学习打卡 <small>每格 = 一天，颜色越深学得越久</small>
      </div>
      <div className="heat-row">
        <div className="heat" role="img" aria-label="近 35 天学习热力图">
          {[1, 2, 3, 4, 5, 6, 0].map((w) => (
            <div key={w} className="wd">
              {WEEKDAY_ZH[w].slice(1)}
            </div>
          ))}
          {Array.from({ length: 35 }, (_, i) => {
            const d = addDays(gridStart, i);
            const m = perDay.get(d.getTime()) ?? 0;
            const future = d > today0;
            const o = m === 0 ? 0 : m < 45 ? 0.32 : m < 90 ? 0.52 : m < 150 ? 0.72 : 0.92;
            return (
              <div key={i} className={`hc${d.getTime() === today0.getTime() ? ' today' : ''}`} title={`${d.getMonth() + 1}/${d.getDate()} · ${Math.round(m)} 分钟`} style={{ opacity: future ? 0.25 : 1 }}>
                {m > 0 ? <Wax color="#c65b43" opacity={o} /> : <i style={{ position: 'absolute', inset: 3, border: '1px dashed rgba(80,60,40,.3)', borderRadius: 2 }} />}
              </div>
            );
          })}
        </div>
        <div className="streak">
          连续学习
          <b>{streak}</b>天
          <div style={{ fontSize: 14, color: 'var(--ink-soft)', marginTop: 6 }}>
            35 天里 {[...perDay.keys()].filter((k) => k >= gridStart.getTime()).length} 天有记录
            <br />
            共 {(logs.filter((l) => +new Date(l.date) >= gridStart.getTime()).reduce((s, l) => s + l.actualMin, 0) / 60).toFixed(1)} 小时
          </div>
        </div>
      </div>

      <div className="sec-h">
        估时校准尺 <small>实际 ÷ 预估 = {ratio.toFixed(2)}×</small>
      </div>
      <div className="ruler-wrap">
        <svg viewBox="0 0 484 64" role="img" aria-label={`估时校准比 ${ratio.toFixed(2)}`}>
          <defs>
            <linearGradient id="rulerwood" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor="#e2c48c" />
              <stop offset="1" stopColor="#c9a467" />
            </linearGradient>
          </defs>
          <rect x="2" y="14" width="480" height="40" rx="3" fill="url(#rulerwood)" stroke="#8a6638" />
          {Array.from({ length: 51 }, (_, i) => {
            const r = 0.6 + i * 0.02;
            const major = i % 10 === 0;
            const mid = i % 5 === 0;
            return <line key={i} x1={rx(r)} x2={rx(r)} y1={14} y2={14 + (major ? 15 : mid ? 10 : 6)} stroke="#4a3520" strokeWidth={major ? 1.3 : 0.8} />;
          })}
          {[0.6, 0.8, 1.0, 1.2, 1.4, 1.6].map((r) => (
            <text key={r} x={rx(r)} y={46} textAnchor="middle" fontSize="12" fontFamily="var(--f-hand)" fill="#3a2715">
              {r.toFixed(1)}×
            </text>
          ))}
          <rect x={rx(0.95)} y={50} width={rx(1.05) - rx(0.95)} height="4" fill="#5f8a55" opacity=".8" />
          <path d={`M${rx(ratio)} 12 l-7 -10 h14 z`} fill="#c8402a" />
          <line x1={rx(ratio)} x2={rx(ratio)} y1={12} y2={34} stroke="#c8402a" strokeWidth="2" />
        </svg>
        <ul className="advice">
          {advice.map((a) => (
            <li key={a}>{a}</li>
          ))}
        </ul>
      </div>

      <div className="sec-h">最近的专注记录</div>
      <ul className="logs">
        {recent.map((l) => (
          <li key={l.id}>
            <span>{l.title}</span>
            <span className="m">
              {l.actualMin}′{l.estimateMin ? ` / 估 ${l.estimateMin}′` : ''}
            </span>
            {l.mood ? <span className={`mood ${l.mood}`}>{MOOD[l.mood]}</span> : <span />}
          </li>
        ))}
      </ul>
      <span className="pgno">p.04</span>
    </div>
  );
}

export function DividerPage({ side, title }: { side: 'left' | 'right'; title: string }) {
  return (
    <div className="pg" style={{ justifyContent: 'center', alignItems: 'center', textAlign: 'center' }}>
      {side === 'right' ? (
        <>
          <div className="label">— 篇章 —</div>
          <div className="h-title" style={{ fontSize: 44, margin: '14px 0' }}>
            {title}
          </div>
          <div className="h-sub">ClassFlow 手账</div>
        </>
      ) : (
        <div className="h-sub" style={{ opacity: 0.5 }}>
          （此页留白）
        </div>
      )}
    </div>
  );
}
