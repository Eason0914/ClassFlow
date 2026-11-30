import React from 'react';
import type { Priority } from '../../../shared/types.ts';

export const CRAYON = {
  school: '#6178c0', // 群青蓝 ManageBac 课表
  external: '#d6923f', // 暖赭橙 SAT / 校外课
  P0: '#c65b43', // 赤陶红
  P1: '#e9c24f', // 鹅黄
  P2: '#8eab80', // 鼠尾草绿
  P3: '#b9a887', // 灰麦
  ddl: '#9580bd', // 鸢尾紫
  done: '#a59c8e',
} as const;

export const PRIO_LABEL: Record<Priority, string> = { P0: '紧急', P1: '重要', P2: '常规', P3: '从容' };

export function Wax({ color, opacity, enter, delay, style }: { color: string; opacity?: number; enter?: boolean; delay?: number; style?: React.CSSProperties }) {
  // The scribble-in animation runs on a wrapper: Chrome drops SVG-filtered content on an element whose own
  // clip-path is being animated. Once the stroke has landed the wrapper is removed entirely.
  const [anim, setAnim] = React.useState(!!enter);
  const wax = <i className="wax" style={{ ['--c' as any]: color, ['--o' as any]: opacity, ...(anim ? { inset: 0 } : null), ...style }} />;
  if (!anim) return wax;
  return (
    <i className="wax-wrap" style={{ ['--d' as any]: `${delay ?? 0}ms` }} onAnimationEnd={() => setAnim(false)}>
      {wax}
    </i>
  );
}

export function Tape({ warm, className = '', style }: { warm?: boolean; className?: string; style?: React.CSSProperties }) {
  return <span className={`tape${warm ? ' warm' : ''} ${className}`} style={style} aria-hidden="true" />;
}

/** Hand-drawn ellipse that circles today's date. */
export function TodayRing() {
  return (
    <svg className="today-ring" viewBox="0 0 64 44" aria-hidden="true">
      <path d="M50 7 C 40 1, 14 2, 7 13 C 0 24, 10 39, 31 40 C 52 41, 62 30, 58 17 C 55 9, 44 4, 33 5" />
    </svg>
  );
}

export function StrikeLine({ anim }: { anim?: boolean }) {
  return (
    <svg className={`strike${anim ? ' anim' : ''}`} viewBox="0 0 100 6" preserveAspectRatio="none" aria-hidden="true">
      <path d="M1 4 C 20 2, 35 5, 55 3 S 85 2, 99 3.5" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

export function CheckBox({ on, onClick, label }: { on: boolean; onClick?: () => void; label: string }) {
  return (
    <button className={`check${on ? ' on' : ''}`} onClick={onClick} aria-pressed={on} aria-label={label} disabled={on}>
      <svg viewBox="0 0 16 16" width="16" height="16">
        <path className="box" d="M2 2.6 L13.6 2 L14 13.8 L2.3 14 Z" />
        <path className="tick" d="M3.5 8.5 L7 12 L15.5 1.5" />
      </svg>
    </button>
  );
}

export type Weather = 'sunny' | 'steady' | 'storm';
const W_TEXT: Record<Weather, [string, string]> = {
  sunny: ['晴朗从容', 'CLEAR'],
  steady: ['稳步推进', 'STEADY'],
  storm: ['暴风赶稿日', 'STORM'],
};

/** 今日画室天气印章 */
export function WeatherStamp({ kind, date }: { kind: Weather; date: string }) {
  const [zh, en] = W_TEXT[kind];
  return (
    <div className="stamp" title={`今日画室天气：${zh}`} role="img" aria-label={`今日画室天气：${zh}`}>
      <svg viewBox="0 0 120 120">
        <circle cx="60" cy="60" r="55" fill="none" stroke="currentColor" strokeWidth="3.2" />
        <circle cx="60" cy="60" r="48" fill="none" stroke="currentColor" strokeWidth="1.2" strokeDasharray="3 3" />
        <path id="arcTop" d="M 22 60 A 38 38 0 0 1 98 60" fill="none" />
        <text fontSize="10" letterSpacing="2.5" fill="currentColor" fontFamily="var(--f-body)">
          <textPath href="#arcTop" startOffset="50%" textAnchor="middle">今日画室天气 · {en}</textPath>
        </text>
        <g transform="translate(60 58)" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
          {kind === 'sunny' && (
            <>
              <circle r="9" />
              {Array.from({ length: 8 }, (_, i) => {
                const a = (i * Math.PI) / 4;
                return <line key={i} x1={Math.cos(a) * 13} y1={Math.sin(a) * 13} x2={Math.cos(a) * 18} y2={Math.sin(a) * 18} />;
              })}
            </>
          )}
          {kind === 'steady' && (
            <>
              <circle cx="-5" cy="-4" r="7" />
              <line x1="-5" y1="-15" x2="-5" y2="-18" />
              <line x1="-15" y1="-6" x2="-18" y2="-7" />
              <path d="M-12 10 C -17 10, -17 2, -10 2 C -9 -4, 3 -5, 5 1 C 12 -1, 16 6, 12 10 Z" fill="var(--paper)" />
            </>
          )}
          {kind === 'storm' && (
            <>
              <path d="M-15 2 C -21 2, -21 -7, -13 -7 C -12 -15, 2 -16, 5 -9 C 13 -11, 18 -3, 13 2 Z" />
              <path d="M-3 5 L -8 13 L -2 13 L -6 21" />
              <path d="M7 6 L 4 11" />
              <path d="M-14 7 L -16 11" />
            </>
          )}
        </g>
        <text x="60" y="96" textAnchor="middle" fontSize="15" fill="currentColor" fontFamily="var(--f-display)">{zh}</text>
        <text x="60" y="108" textAnchor="middle" fontSize="7.5" fill="currentColor" fontFamily="var(--f-body)" letterSpacing="1">{date}</text>
      </svg>
    </div>
  );
}

/** "排程已提权" red stamp on a weak subject card. */
export function BoostStamp({ boost }: { boost: number }) {
  return (
    <span className="boost" aria-label={`排程已提权 +${boost}`}>
      <svg viewBox="0 0 80 40">
        <rect x="2" y="3" width="76" height="34" rx="4" fill="none" stroke="currentColor" strokeWidth="2.4" />
        <rect x="6" y="7" width="68" height="26" rx="2" fill="none" stroke="currentColor" strokeWidth="0.9" />
        <text x="40" y="22" textAnchor="middle" fontSize="13" fill="currentColor" fontFamily="var(--f-display)">排程已提权</text>
        <text x="40" y="31" textAnchor="middle" fontSize="7.5" fill="currentColor" fontFamily="var(--f-body)">PRIORITY +{boost}</text>
      </svg>
    </span>
  );
}

export function Hourglass() {
  return (
    <svg className="hourglass" viewBox="0 0 30 44" aria-hidden="true">
      <rect x="2" y="1" width="26" height="3" rx="1" fill="#7a5530" />
      <rect x="2" y="40" width="26" height="3" rx="1" fill="#7a5530" />
      <path d="M5 4 C 5 15, 13 18, 13.5 22 C 13 26, 5 29, 5 40 L 25 40 C 25 29, 17 26, 16.5 22 C 17 18, 25 15, 25 4 Z" fill="rgba(255,255,255,.35)" stroke="#5b3f22" strokeWidth="1.2" />
      <path className="sand-top" d="M7.5 9 C 9 15, 14 17, 15 21 C 16 17, 21 15, 22.5 9 Z" fill="#d6a45c" />
      <line className="stream" x1="15" y1="21" x2="15" y2="37" stroke="#d6a45c" strokeWidth="1.2" strokeDasharray="2 1" />
      <path d="M8 39 C 10 34, 13 33, 15 32 C 17 33, 20 34, 22 39 Z" fill="#d6a45c" />
    </svg>
  );
}

/** Brass binder clip holding the WeChat memo pad. */
export function BinderClip() {
  return (
    <svg className="clip" viewBox="0 0 118 78" aria-hidden="true">
      <defs>
        <linearGradient id="brass" x1="0" x2="1">
          <stop offset="0" stopColor="#8a6a26" />
          <stop offset=".25" stopColor="#e3c56e" />
          <stop offset=".5" stopColor="#c9a24a" />
          <stop offset=".75" stopColor="#f0d98e" />
          <stop offset="1" stopColor="#8a6a26" />
        </linearGradient>
        <linearGradient id="wire" x1="0" x2="1">
          <stop offset="0" stopColor="#6f5520" />
          <stop offset=".5" stopColor="#e9d38c" />
          <stop offset="1" stopColor="#6f5520" />
        </linearGradient>
      </defs>
      <path d="M34 34 C 28 18, 30 4, 40 3 C 50 2, 50 18, 46 34" fill="none" stroke="url(#wire)" strokeWidth="3.4" strokeLinecap="round" />
      <path d="M84 34 C 90 18, 88 4, 78 3 C 68 2, 68 18, 72 34" fill="none" stroke="url(#wire)" strokeWidth="3.4" strokeLinecap="round" />
      <path d="M14 34 L104 34 L96 70 L22 70 Z" fill="url(#brass)" stroke="#6f5520" strokeWidth="1" />
      <path d="M18 38 L100 38" stroke="rgba(255,255,255,.55)" strokeWidth="1.5" />
      <path d="M22 70 L96 70 L98 76 L20 76 Z" fill="#7d5f22" />
      <circle cx="40" cy="36" r="2.6" fill="#6f5520" />
      <circle cx="78" cy="36" r="2.6" fill="#6f5520" />
    </svg>
  );
}
