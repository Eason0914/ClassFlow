import React, { useMemo, useState } from 'react';
import type { AppData, Grade, Target } from '../../artifact/src/model.ts';
import { weakOf } from '../../artifact/src/engine.ts';
import { calibration, fmtScore, scaleMax } from '../../server/subjects.ts';
import { addDays, startOfDay, startOfWeek, WEEKDAY_ZH } from '../../server/time.ts';
import { INK, Ink } from './ink.tsx';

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
const TILE_INK = [INK.school, INK.external, INK.P2, INK.P1, INK.ddl, INK.P0];

function defaultMaxFor(name: string, subjects: AppData['settings']['subjects']): string {
  if (name === 'SAT') return '1600';
  if (name === 'TOEFL') return '120';
  const def = subjects.find((x) => x.name === name);
  if (def?.scale === 'ib') return '7';
  if (def?.scale === 'ap') return '5';
  if (def?.scale === 'sat') return '1600';
  return '100';
}

function groupBy(grades: Grade[]) {
  const m = new Map<string, Grade[]>();
  for (const g of [...grades].sort((a, b) => a.date.localeCompare(b.date))) {
    if (!m.has(g.subject)) m.set(g.subject, []);
    m.get(g.subject)!.push(g);
  }
  return m;
}

export function GradeTiles({
  data,
  selected,
  onSelect,
  onTarget,
  onAddGrade,
  onDeleteGrade,
  onOpenImport,
}: {
  data: AppData;
  selected: string | null;
  onSelect: (s: string) => void;
  onTarget: (t: Target) => void;
  onAddGrade: (g: { subject: string; score: number; max: number; note: string }) => void;
  onDeleteGrade?: (gradeId: string) => void;
  onOpenImport?: () => void;
}) {
  const groups = useMemo(() => groupBy(data.grades), [data.grades]);
  const weak = useMemo(() => new Map(weakOf(data).map((w) => [w.subject, w])), [data]);
  const subjects = [...groups.keys()].sort((a, b) => (a === 'SAT' ? -1 : b === 'SAT' ? 1 : a.localeCompare(b)));
  const sel = selected && groups.has(selected) ? selected : subjects[0];
  const [editing, setEditing] = useState<string | null>(null);
  const firstSubj = data.settings.subjects[0]?.name ?? 'AP Calculus BC';
  const [form, setForm] = useState({ subject: firstSubj, score: '', max: defaultMaxFor(firstSubj, data.settings.subjects), note: '测验' });
  const activeSubject = data.settings.subjects.some((s) => s.name === form.subject) ? form.subject : firstSubj;
  return (
    <div className="col-stack print">
      <section>
        <div className="panel-h" style={{ flexWrap: 'wrap', gap: 8 }}>
          <div>
            <h3>成绩单</h3>
            <small>低于目标的科目，排程自动小幅提权</small>
          </div>
          {onOpenImport && (
            <button className="btn-ink solid" type="button" onClick={onOpenImport} style={{ padding: '4px 10px', fontSize: 12 }}>
              ⚡ 导入 ManageBac 成绩 / 作业
            </button>
          )}
        </div>
        {subjects.length === 0 ? (
          <div style={{ border: '1.6px dashed var(--k)', padding: '14px 16px', background: 'rgba(255,252,244,.65)', fontSize: 12.5, lineHeight: 1.65 }}>
            还没有成绩记录。{onOpenImport ? '点右上角「一键导入 ManageBac 成绩」，可直接复制粘贴 MB 成绩页、上传 Report Card PDF 或截图批量导入；也可以在下方手动记一笔。' : '可以在下方手动记一笔，或在对话框里直接报分。'}
          </div>
        ) : (
          <div className="tiles">
            {subjects.map((s, i) => {
              const list = groups.get(s)!;
              const last = list[list.length - 1];
              const prev = list[list.length - 2];
              const sameDenom = !!prev && prev.max === last.max;
              const dRaw = prev ? last.score - prev.score : 0;
              const dPct = prev && prev.max > 0 && last.max > 0 ? (last.score / last.max - prev.score / prev.max) * 100 : 0;
              const deltaLabel = !prev
                ? '首次记录'
                : sameDenom
                  ? dRaw > 0
                    ? `▲ +${+dRaw.toFixed(1)}`
                    : dRaw < 0
                      ? `▼ ${+dRaw.toFixed(1)}`
                      : '— 持平'
                  : dPct > 0.05
                    ? `▲ +${+dPct.toFixed(1)}%`
                    : dPct < -0.05
                      ? `▼ ${+dPct.toFixed(1)}%`
                      : '— 持平';
              const t = data.targets.find((x) => x.subject === s);
              const w = weak.get(s);
              const isSat = last.max === 1600;
              return (
                <button key={s} className={`tile${s === sel ? ' sel' : ''}`} onClick={() => onSelect(s)} aria-pressed={s === sel}>
                  <Ink ink={TILE_INK[i % TILE_INK.length]} ht={s === sel ? undefined : 2} />
                  <span className="key" />
                  <div className="nm">{shortName(s)}</div>
                  <div className="sc">
                    {last.score}
                    {!isSat && <small>/{last.max}</small>}
                  </div>
                  <div className="dl">{deltaLabel}</div>
                  <div className="tg" onClick={(e) => e.stopPropagation()}>
                    目标{' '}
                    {editing === s ? (
                      <input
                        autoFocus
                        type="number"
                        defaultValue={t?.target}
                        aria-label={`${s} 目标分`}
                        onBlur={(e) => {
                          const v = parseFloat(e.target.value);
                          if (isFinite(v) && t) onTarget({ ...t, target: v });
                          setEditing(null);
                        }}
                        onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
                      />
                    ) : (
                      <button onClick={() => setEditing(s)} title="改目标分">
                        {t ? fmtScore(t.target, scaleMax(t.scale)) : '未设'}
                      </button>
                    )}{' '}
                    · {list.length} 次
                  </div>
                  {w && (
                    <span className="sticker">
                      排程已提权
                      <small>+{w.boost}</small>
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        )}
        <form
          className="addgrade"
          onSubmit={(e) => {
            e.preventDefault();
            const score = parseFloat(form.score);
            const max = parseFloat(form.max);
            if (!isFinite(score) || !isFinite(max) || max <= 0) return;
            onAddGrade({ subject: activeSubject, score, max, note: form.note });
            setForm({ ...form, subject: activeSubject, score: '' });
          }}
        >
          <span className="kicker">记一笔</span>
          <select id="rg-subj" className="inline-in" value={activeSubject} onChange={(e) => { const s = e.target.value; setForm({ ...form, subject: s, max: defaultMaxFor(s, data.settings.subjects), note: s === 'SAT' || s === 'TOEFL' ? '模考' : form.note }); }}>
            {data.settings.subjects.map((s) => (
              <option key={s.name} value={s.name}>
                {shortName(s.name)}
              </option>
            ))}
          </select>
          <input id="rg-score" className="inline-in" style={{ width: 64 }} placeholder="分数" inputMode="decimal" value={form.score} onChange={(e) => setForm({ ...form, score: e.target.value })} aria-label="分数" />
          <span>/</span>
          <input id="rg-max" className="inline-in" style={{ width: 56 }} inputMode="decimal" value={form.max} onChange={(e) => setForm({ ...form, max: e.target.value })} aria-label="满分" />
          <input id="rg-note" className="inline-in" style={{ width: 64 }} value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} aria-label="类型" />
          <button className="btn-ink solid" type="submit">
            记入
          </button>
        </form>
      </section>
      {sel && <Trend grades={groups.get(sel) ?? []} target={data.targets.find((t) => t.subject === sel)} subject={sel} onDeleteGrade={onDeleteGrade} />}
    </div>
  );
}

function Trend({ grades, target, subject, onDeleteGrade }: { grades: Grade[]; target?: Target; subject: string; onDeleteGrade?: (gradeId: string) => void }) {
  const W = 560;
  const H = 260;
  const L = 56;
  const R = 22;
  const T = 26;
  const B = 30;
  const isSat = target?.scale === 'sat' || (grades.length > 0 && grades.every((g) => g.max === 1600));
  const isToefl = !isSat && subject === 'TOEFL' && grades.length > 0 && grades.every((g) => g.max === 120);
  const isAp5 = !isSat && !isToefl && (target?.scale === 'ap' || (!target && grades.length > 0 && grades.every((g) => g.max === 5)));
  const isIb7 = !isSat && !isToefl && !isAp5 && (target?.scale === 'ib' || (!target && grades.length > 0 && grades.every((g) => g.max === 7)));
  const isPercent = !isSat && !isToefl && !isAp5 && !isIb7;

  const vals = grades.map((g) => {
    if (isSat || isToefl) return g.score;
    const base = isAp5 ? 5 : isIb7 ? 7 : 100;
    return g.max > 0 ? (g.score / g.max) * base : g.score;
  });
  const tv =
    target == null
      ? undefined
      : isToefl && target.scale === 'percent' && target.target <= 100
        ? Math.round((target.target / 100) * 120)
        : target.target;

  let lo = Math.min(...vals, tv ?? Infinity);
  let hi = Math.max(...vals, tv ?? -Infinity);
  let step = 1;

  if (isSat) {
    lo = Math.max(400, Math.floor((lo - 40) / 50) * 50);
    hi = Math.min(1600, Math.max(Math.ceil((hi + 30) / 50) * 50, lo + 100));
    step = hi - lo > 400 ? 100 : 50;
  } else if (isToefl) {
    lo = Math.max(0, Math.floor((lo - 8) / 10) * 10);
    hi = Math.min(120, Math.max(Math.ceil((hi + 5) / 10) * 10, lo + 20));
    step = hi - lo > 60 ? 20 : 10;
  } else if (isAp5) {
    lo = Math.max(0, Math.floor(lo) - 1);
    hi = Math.max(Math.min(5, Math.ceil(hi) + 0.5), lo + 2);
    step = 1;
  } else if (isIb7) {
    lo = Math.max(0, Math.floor(lo) - 1);
    hi = Math.max(Math.min(7, Math.ceil(hi) + 0.5), lo + 2);
    step = 1;
  } else {
    const cap = Math.max(100, Math.ceil(hi / 5) * 5);
    lo = Math.max(0, Math.floor((lo - 6) / 5) * 5);
    hi = Math.min(cap, Math.max(Math.ceil((hi + 4) / 5) * 5, lo + 10));
    if (hi - lo < 10) lo = Math.max(0, hi - 10);
    step = hi - lo <= 20 ? 5 : hi - lo <= 60 ? 10 : 20;
  }

  const x = (i: number) => L + (grades.length <= 1 ? (W - L - R) / 2 : (i / (grades.length - 1)) * (W - L - R));
  const y = (v: number) => T + (1 - (v - lo) / Math.max(1e-6, hi - lo)) * (H - T - B);
  const ticks: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) ticks.push(+v.toFixed(2));
  const pts = vals.map((v, i) => [x(i), y(v)] as const);
  const line = pts.map(([px, py], i) => `${i ? 'L' : 'M'}${px.toFixed(1)} ${py.toFixed(1)}`).join(' ');
  const area = pts.length ? `${line} L${pts[pts.length - 1][0]} ${H - B} L${pts[0][0]} ${H - B} Z` : '';
  const fmt = (v: number) => (isSat || isToefl ? String(Math.round(v)) : isPercent ? `${+v.toFixed(1)}%` : String(+v.toFixed(1)));
  const fmtTick = (v: number) => (isSat || isToefl || isPercent ? String(Math.round(v)) : String(+v.toFixed(1)));
  const labelStride = pts.length > 8 ? Math.ceil(pts.length / 7) : 1;
  const showLabel = (i: number) => i === 0 || i === pts.length - 1 || (i % labelStride === 0 && pts.length - 1 - i >= Math.ceil(labelStride / 2));

  return (
    <section className="chart">
      <div className="panel-h">
        <h3>{shortName(subject)} · 走势</h3>
        <small>{isPercent ? '不同满分已自动折算为百分制走势 · 点卡片切科目' : '点上面的成绩卡切换科目'}</small>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${subject} 成绩走势`}>
        <defs>
          <pattern id="rz-dots" width="5" height="5" patternUnits="userSpaceOnUse">
            <circle cx="2.5" cy="2.5" r="1.25" fill="#3255a4" />
          </pattern>
        </defs>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={L - 6} x2={W - R + 8} y1={y(t)} y2={y(t)} stroke="#1d1a19" strokeOpacity=".18" />
            <text x={L - 12} y={y(t) + 5} textAnchor="end" fontSize="15" fontFamily="var(--f-display)" fill="#1d1a19">
              {fmtTick(t)}
            </text>
          </g>
        ))}
        {area && <path d={area} fill="url(#rz-dots)" style={{ mixBlendMode: 'multiply' }} opacity=".75" />}
        {tv != null && (
          <g>
            <line x1={L - 6} x2={W - R + 8} y1={y(tv)} y2={y(tv)} stroke="#ff48b0" strokeWidth="3" strokeDasharray="9 6" style={{ mixBlendMode: 'multiply' }} />
            <rect x={L - 2} y={y(tv) - 22} width={96} height={17} fill="#ff48b0" style={{ mixBlendMode: 'multiply' }} />
            <text x={L + 4} y={y(tv) - 9} fontSize="11" fontFamily="var(--f-mono)" fontWeight="700" fill="#1d1a19">
              目标 {fmt(tv)}
            </text>
          </g>
        )}
        {line && <path d={line} fill="none" stroke="#1d1a19" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />}
        {line && <path d={line} fill="none" stroke="#3255a4" strokeWidth="3" strokeLinejoin="round" transform="translate(2 -1.5)" style={{ mixBlendMode: 'multiply' }} />}
        {pts.map(([px, py], i) => {
          const last = i === pts.length - 1;
          const nearT = tv != null && Math.abs(py - y(tv)) < 20 && px < L + 110;
          const dt = new Date(grades[i].date);
          const md = `${dt.getMonth() + 1}/${dt.getDate()}`;
          const visible = showLabel(i);
          return (
            <g key={grades[i].id ?? i}>
              <title>{`${md} · ${grades[i].note} · ${grades[i].score}/${grades[i].max}`}</title>
              <circle cx={px} cy={py} r={last ? 8 : pts.length > 14 ? 4 : 5} fill={last ? '#ff48b0' : '#f3efe4'} stroke="#1d1a19" strokeWidth="2" style={last ? { mixBlendMode: 'multiply' } : undefined} />
              {visible && (
                <text x={last ? px - 12 : i === 0 ? px + 8 : px} y={nearT ? py + 24 : py - 13} textAnchor={last ? 'end' : i === 0 ? 'start' : 'middle'} fontSize={last ? 19 : 14} fontFamily="var(--f-display)" fill="#1d1a19">
                  {fmt(vals[i])}
                </text>
              )}
              {visible && (
                <text x={px} y={H - 8} textAnchor="middle" fontSize="10.5" fontFamily="var(--f-mono)" fill="#4d4845">
                  {md}
                </text>
              )}
            </g>
          );
        })}
      </svg>
      {grades.length > 0 && (
        <ul className="logs" style={{ marginTop: 10, maxHeight: 200, overflowY: 'auto' }}>
          {[...grades].reverse().map((g) => {
            const dt = new Date(g.date);
            const md = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
            const pctStr = isPercent && g.max !== 100 && g.max > 0 ? ` (${Math.round((g.score / g.max) * 1000) / 10}%)` : '';
            return (
              <li key={g.id} style={{ gridTemplateColumns: onDeleteGrade ? '78px minmax(0, 1fr) auto auto' : '78px minmax(0, 1fr) auto' }}>
                <span className="m">{md}</span>
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={g.note}>
                  {g.note || '测验'}
                </span>
                <span className="m" style={{ fontWeight: 700 }}>
                  {g.score}/{g.max}
                  {pctStr}
                </span>
                {onDeleteGrade && (
                  <button
                    type="button"
                    aria-label={`删除 ${g.note}`}
                    title="删除这条成绩"
                    onClick={() => onDeleteGrade(g.id)}
                    style={{ border: '1px solid var(--k)', background: 'transparent', fontSize: 11, lineHeight: '14px', padding: '1px 5px', cursor: 'pointer' }}
                  >
                    ×
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

export function TimeReport({ data, now }: { data: AppData; now: Date }) {
  const logs = data.logs;
  const stats = useMemo(() => {
    const m = new Map<string, { a: number; e: number }>();
    for (const l of logs) {
      const k = l.subject ?? '其他';
      const v = m.get(k) ?? { a: 0, e: 0 };
      v.a += l.actualMin;
      v.e += l.estimateMin || l.actualMin;
      m.set(k, v);
    }
    return [...m.entries()].sort((a, b) => b[1].a - a[1].a);
  }, [logs]);
  const maxV = Math.max(60, ...stats.map(([, v]) => Math.max(v.a, v.e)));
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
  const ratio = est.reduce((s, l) => s + l.estimateMin, 0) ? est.reduce((s, l) => s + l.actualMin, 0) / est.reduce((s, l) => s + l.estimateMin, 0) : 1;
  const cal = calibration(logs);
  const sr = stats.map(([k]) => [k, cal[k]] as const).filter(([, r]) => r != null).sort((a, b) => b[1] - a[1]);
  const over = sr.filter(([, r]) => r >= 1.1);
  const under = sr.filter(([, r]) => r <= 0.92);
  const advice: string[] = [`你实际花的时间是预估的 ${ratio.toFixed(2)} 倍${ratio > 1.08 ? '，排程已经自动按这个比例多留时间' : ratio < 0.95 ? '，估得偏保守，可以少留一点缓冲' : '，估时挺准'}。`];
  if (over[0]) advice.push(`${shortName(over[0][0])}最容易超时（平均多 ${Math.round((over[0][1] - 1) * 100)}%），开工前先多留 ${Math.round((over[0][1] - 1) * 60)} 分钟。`);
  if (over[1]) advice.push(`${shortName(over[1][0])}也偏慢，长作文 / 实验整理别排在睡前最后一段。`);
  if (under[0]) advice.push(`${shortName(under[0][0])}通常比预估快 ${Math.round((1 - under[0][1]) * 100)}%，适合塞进碎片时间。`);
  const recent = [...logs].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 5);
  const MOOD: Record<string, string> = { fire: '🔥 状态拉满', steady: '☕ 稳扎稳打', grind: '😵 硬啃下来' };
  const rx = (r: number) => 16 + ((Math.max(0.6, Math.min(1.6, r)) - 0.6) / 1.0) * 528;
  return (
    <div className="col-stack print">
      <section>
        <div className="panel-h">
          <h3>作业耗时</h3>
          <small>黄 = 预估 · 蓝 = 实际 · 叠印处变绿</small>
        </div>
        <div className="bars">
          {stats.slice(0, 7).map(([k, v]) => {
            const dev = v.e ? (v.a - v.e) / v.e : 0;
            return (
              <div key={k} className="bar-row">
                <span>{shortName(k)}</span>
                <div className="track" title={`实际 ${Math.round(v.a)} 分钟 / 预估 ${Math.round(v.e)} 分钟`}>
                  <i className="b est" style={{ width: `${(v.e / maxV) * 100}%` }} />
                  <i className="b act" style={{ width: `${(v.a / maxV) * 100}%` }} />
                </div>
                <span className={`dev ${dev > 0.05 ? 'over' : dev < -0.05 ? 'under' : ''}`}>
                  {(v.a / 60).toFixed(1)}h {dev >= 0 ? '+' : ''}
                  {Math.round(dev * 100)}%
                </span>
              </div>
            );
          })}
        </div>
      </section>
      <section>
        <div className="panel-h">
          <h3>35 天打卡</h3>
          <small>网点越大，那天学得越久</small>
        </div>
        <div className="heatwrap">
          <div className="heat" role="img" aria-label="近 35 天学习打卡">
            {[1, 2, 3, 4, 5, 6, 0].map((w) => (
              <div key={w} className="wd">
                {WEEKDAY_ZH[w].slice(1)}
              </div>
            ))}
            {Array.from({ length: 35 }, (_, i) => {
              const d = addDays(gridStart, i);
              const m = perDay.get(d.getTime()) ?? 0;
              const size = m === 0 ? 0 : Math.min(26, 8 + Math.sqrt(m) * 1.45);
              return (
                <div key={i} className={`hc${d.getTime() === today0.getTime() ? ' today' : ''}`} title={`${d.getMonth() + 1}/${d.getDate()} · ${Math.round(m)} 分钟`} style={{ opacity: d > today0 ? 0.3 : 1 }}>
                  {size > 0 && <i style={{ width: size, height: size }} />}
                </div>
              );
            })}
          </div>
          <div className="streak">
            连续学习
            <b>{streak}</b>天 · 35 天里 {[...perDay.keys()].filter((k) => k >= gridStart.getTime()).length} 天有记录
          </div>
        </div>
      </section>
      <section className="ruler">
        <div className="panel-h">
          <h3>估时校准尺</h3>
          <small>实际 ÷ 预估 = {ratio.toFixed(2)}×</small>
        </div>
        <svg viewBox="0 0 560 70" role="img" aria-label={`估时校准比 ${ratio.toFixed(2)}`}>
          <rect x="2" y="16" width="556" height="44" fill="#ffe800" style={{ mixBlendMode: 'multiply' }} transform="translate(3 -2)" />
          <rect x="2" y="16" width="556" height="44" fill="none" stroke="#1d1a19" strokeWidth="2" />
          <rect x={rx(0.95)} y="16" width={rx(1.05) - rx(0.95)} height="44" fill="#00a95c" opacity=".55" style={{ mixBlendMode: 'multiply' }} />
          {Array.from({ length: 51 }, (_, i) => {
            const r = 0.6 + i * 0.02;
            const major = i % 10 === 0;
            const mid = i % 5 === 0;
            return <line key={i} x1={rx(r)} x2={rx(r)} y1="16" y2={16 + (major ? 16 : mid ? 10 : 6)} stroke="#1d1a19" strokeWidth={major ? 1.6 : 0.9} />;
          })}
          {[0.6, 0.8, 1.0, 1.2, 1.4, 1.6].map((r) => (
            <text key={r} x={rx(r)} y="52" textAnchor="middle" fontSize="14" fontFamily="var(--f-display)" fill="#1d1a19">
              {r.toFixed(1)}×
            </text>
          ))}
          <path d={`M${rx(ratio)} 14 l-8 -12 h16 z`} fill="#ff48b0" stroke="#1d1a19" strokeWidth="1.5" />
          <line x1={rx(ratio)} x2={rx(ratio)} y1="14" y2="38" stroke="#1d1a19" strokeWidth="2.5" />
        </svg>
        <ul className="advice">
          {advice.map((a) => (
            <li key={a}>{a}</li>
          ))}
        </ul>
      </section>
      <section>
        <div className="panel-h">
          <h3>专注记录</h3>
          <small>结束计时时盖的体感印章</small>
        </div>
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
      </section>
    </div>
  );
}
