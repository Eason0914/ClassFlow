import React, { useEffect, useRef, useState } from 'react';
import { pageTurn } from '../lib/sfx.ts';
import { DividerPage } from '../pages/Grades.tsx';

export type Chapter = 'schedule' | 'grades';
export interface View {
  chapter: Chapter;
  week: number; // offset from the current week (schedule only)
}
export const CHAPTER_TITLE: Record<Chapter, string> = { schedule: '日程画页', grades: '成绩与学情画册' };
const order = (v: View) => (v.chapter === 'schedule' ? 0 : 10000) + (v.chapter === 'schedule' ? v.week : 0);
export const sameView = (a: View, b: View) => a.chapter === b.chapter && (a.chapter === 'grades' || a.week === b.week);

interface Flip {
  from: View;
  to: View;
  dir: 'fwd' | 'bwd';
  double: boolean;
}

const SINGLE = 900;
const STAGGER = 320;

function Face({ side, children, cls }: { side: 'left' | 'right'; children: React.ReactNode; cls: 'front' | 'back' }) {
  return (
    <div className={`face ${cls}`}>
      <div className={`page ${side}`}>
        {children}
        <div className="gutter-shade" />
      </div>
      <div className="shade" />
    </div>
  );
}

export function Notebook(props: {
  view: View;
  mobile: boolean;
  render: (v: View, side: 'left' | 'right') => React.ReactNode;
  onView: (v: View) => void;
  overlay?: React.ReactNode; // doodle canvas
  canPrev: boolean;
  canNext: boolean;
}) {
  const { view, mobile, render } = props;
  const [shown, setShown] = useState<View>(view);
  const [flip, setFlip] = useState<Flip | null>(null);
  const [turning, setTurning] = useState(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (sameView(view, shown) && !flip) return;
    if (flip && sameView(view, flip.to)) return;
    const from = flip ? flip.to : shown;
    if (sameView(view, from)) return;
    const dir = order(view) > order(from) ? 'fwd' : 'bwd';
    const double = view.chapter !== from.chapter;
    pageTurn(double);
    if (mobile) {
      setShown(view);
      setTurning((n) => n + 1);
      return;
    }
    if (timer.current) clearTimeout(timer.current);
    setFlip({ from, to: view, dir, double });
    timer.current = setTimeout(() => {
      setShown(view);
      setFlip(null);
    }, SINGLE + (double ? STAGGER : 0) + 30);
  }, [view.chapter, view.week, mobile]);

  const tabs = (
    <div className="tabs" role="tablist" aria-label="篇章">
      <button role="tab" aria-selected={view.chapter === 'schedule'} className={`chapter-tab sched${view.chapter === 'schedule' ? ' active' : ''}`} onClick={() => props.onView({ chapter: 'schedule', week: 0 })}>
        日程画页<small>p.01–02</small>
      </button>
      <button role="tab" aria-selected={view.chapter === 'grades'} className={`chapter-tab grade${view.chapter === 'grades' ? ' active' : ''}`} onClick={() => props.onView({ chapter: 'grades', week: 0 })}>
        成绩与学情<small>p.03–04</small>
      </button>
    </div>
  );

  const corners = shown.chapter === 'schedule' && !flip && (
    <>
      {props.canPrev && (
        <button className="corner prev" onClick={() => props.onView({ chapter: 'schedule', week: shown.week - 1 })} aria-label="翻到上一周">
          <span className="curl" />
          <span className="hint">← 上一周</span>
        </button>
      )}
      {props.canNext && (
        <button className="corner next" onClick={() => props.onView({ chapter: 'schedule', week: shown.week + 1 })} aria-label="翻到下一周">
          <span className="curl" />
          <span className="hint">下一周 →</span>
        </button>
      )}
    </>
  );

  if (mobile) {
    return (
      <div className="book">
        {tabs}
        <div className="cover">
          <div key={turning} className={`spread${turning ? ' turning' : ''}`} style={{ position: 'relative' }}>
            <div className="page left">{render(shown, 'left')}</div>
            <div className="page right" style={{ position: 'relative' }}>
              {render(shown, 'right')}
              {corners}
            </div>
            {props.overlay}
          </div>
        </div>
      </div>
    );
  }

  // underlying pages while a leaf is in the air
  let leftView: View = shown;
  let rightView: View = shown;
  if (flip) {
    leftView = flip.dir === 'fwd' ? flip.from : flip.to;
    rightView = flip.dir === 'fwd' ? flip.to : flip.from;
  }
  const dur = { ['--dur' as any]: `${SINGLE}ms` };
  return (
    <div className="book">
      {tabs}
      <div className="cover">
        <div className="spread">
          <div className="page left">
            {render(leftView, 'left')}
            <div className="gutter-shade" />
          </div>
          <div className="page right">
            {render(rightView, 'right')}
            <div className="gutter-shade" />
          </div>
          <div className="spine-thread" />
          {!flip && props.overlay}
          {corners}
          {flip && (
            <div className="flip-layer">
              {flip.dir === 'fwd' ? (
                <>
                  <div className="under-shade reveal" style={{ left: 540, ...dur, ['--delay' as any]: flip.double ? `${STAGGER}ms` : '0ms' }} />
                  <div className="under-shade cast-l" style={{ ...dur, ['--delay' as any]: flip.double ? `${STAGGER}ms` : '0ms' }} />
                  {flip.double ? (
                    <>
                      <div className="leaf fwd" style={{ ...dur, ['--delay' as any]: `${STAGGER}ms`, zIndex: 2 }}>
                        <Face side="right" cls="front">
                          <DividerPage side="right" title={CHAPTER_TITLE[flip.to.chapter]} />
                        </Face>
                        <Face side="left" cls="back">
                          {render(flip.to, 'left')}
                        </Face>
                      </div>
                      <div className="leaf fwd first" style={dur}>
                        <Face side="right" cls="front">
                          {render(flip.from, 'right')}
                        </Face>
                        <Face side="left" cls="back">
                          <DividerPage side="left" title="" />
                        </Face>
                      </div>
                    </>
                  ) : (
                    <div className="leaf fwd" style={dur}>
                      <Face side="right" cls="front">
                        {render(flip.from, 'right')}
                      </Face>
                      <Face side="left" cls="back">
                        {render(flip.to, 'left')}
                      </Face>
                    </div>
                  )}
                </>
              ) : (
                <>
                  <div className="under-shade reveal" style={{ left: 0, ...dur, ['--delay' as any]: flip.double ? `${STAGGER}ms` : '0ms' }} />
                  <div className="under-shade cast-r" style={{ ...dur, ['--delay' as any]: flip.double ? `${STAGGER}ms` : '0ms' }} />
                  {flip.double ? (
                    <>
                      <div className="leaf bwd" style={{ ...dur, ['--delay' as any]: `${STAGGER}ms`, zIndex: 2 }}>
                        <Face side="left" cls="front">
                          <DividerPage side="left" title="" />
                        </Face>
                        <Face side="right" cls="back">
                          {render(flip.to, 'right')}
                        </Face>
                      </div>
                      <div className="leaf bwd firstB" style={dur}>
                        <Face side="left" cls="front">
                          {render(flip.from, 'left')}
                        </Face>
                        <Face side="right" cls="back">
                          <DividerPage side="right" title={CHAPTER_TITLE[flip.to.chapter]} />
                        </Face>
                      </div>
                    </>
                  ) : (
                    <div className="leaf bwd" style={dur}>
                      <Face side="left" cls="front">
                        {render(flip.from, 'left')}
                      </Face>
                      <Face side="right" cls="back">
                        {render(flip.to, 'right')}
                      </Face>
                    </div>
                  )}
                </>
              )}
            </div>
          )}
        </div>
        <div className="ribbon" />
      </div>
    </div>
  );
}
