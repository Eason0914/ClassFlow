import React, { useEffect, useRef } from 'react';
import type { Stroke } from '../model.ts';
import { crayon } from '../lib/sfx.ts';

function rng(seed: number) {
  let s = seed >>> 0 || 1;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/** Dry-wax brush: many tiny translucent grains scattered along the path, with gaps where wax skips. */
export function drawStroke(ctx: CanvasRenderingContext2D, st: Stroke, W: number, H: number, scale: number) {
  const r = rng(st.s);
  const w = st.w * scale;
  ctx.fillStyle = st.c;
  const p = st.p;
  for (let i = 0; i + 3 < p.length; i += 2) {
    const x0 = p[i] * W, y0 = p[i + 1] * H, x1 = p[i + 2] * W, y1 = p[i + 3] * H;
    const len = Math.hypot(x1 - x0, y1 - y0);
    const n = Math.max(1, Math.ceil(len / 1.2));
    for (let k = 0; k < n; k++) {
      const t = k / n;
      const cx = x0 + (x1 - x0) * t, cy = y0 + (y1 - y0) * t;
      const grains = Math.ceil(w * 1.6);
      for (let g = 0; g < grains; g++) {
        if (r() < 0.22) continue;
        const a = r() * Math.PI * 2;
        const d = Math.sqrt(r()) * w * 0.55;
        ctx.globalAlpha = 0.35 + r() * 0.5;
        const sz = 0.5 + r() * 1.3 * scale;
        ctx.fillRect(cx + Math.cos(a) * d, cy + Math.sin(a) * d, sz, sz);
      }
    }
  }
  ctx.globalAlpha = 1;
}

export function DoodleLayer({ strokes, tool, color, onChange }: { strokes: Stroke[]; tool: 'crayon' | 'eraser' | null; color: string; onChange: (s: Stroke[]) => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const cur = useRef<Stroke | null>(null);
  const list = useRef<Stroke[]>(strokes);
  const lastSound = useRef(0);
  list.current = strokes;

  const redraw = () => {
    const c = ref.current;
    if (!c) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const W = c.offsetWidth, H = c.offsetHeight;
    if (c.width !== Math.round(W * dpr)) { c.width = Math.round(W * dpr); c.height = Math.round(H * dpr); }
    const ctx = c.getContext('2d')!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    ctx.globalCompositeOperation = 'multiply';
    for (const s of list.current) drawStroke(ctx, s, W, H, 1);
    if (cur.current) drawStroke(ctx, cur.current, W, H, 1);
  };
  useEffect(() => {
    redraw();
    const ro = new ResizeObserver(redraw);
    if (ref.current) ro.observe(ref.current);
    return () => ro.disconnect();
  });

  const pos = (e: React.PointerEvent) => {
    const r = ref.current!.getBoundingClientRect();
    return [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height] as const;
  };
  const eraseAt = (x: number, y: number) => {
    const c = ref.current!;
    const rad = 16 / c.offsetWidth;
    const next = list.current.filter((s) => {
      for (let i = 0; i < s.p.length; i += 2) if (Math.hypot(s.p[i] - x, (s.p[i + 1] - y) * (c.offsetHeight / c.offsetWidth)) < rad) return false;
      return true;
    });
    if (next.length !== list.current.length) onChange(next);
  };

  return (
    <canvas
      ref={ref}
      className={`doodle${tool ? ' active' : ''}`}
      style={{ pointerEvents: tool ? 'auto' : 'none', width: '100%', height: '100%' }}
      aria-hidden={!tool}
      onPointerDown={(e) => {
        if (!tool) return;
        (e.target as Element).setPointerCapture(e.pointerId);
        const [x, y] = pos(e);
        if (tool === 'eraser') return eraseAt(x, y);
        cur.current = { c: color, w: 5, s: Math.floor(Math.random() * 1e9), p: [x, y, x + 0.0005, y + 0.0005] };
        redraw();
      }}
      onPointerMove={(e) => {
        if (!tool || !(e.buttons & 1)) return;
        const [x, y] = pos(e);
        if (tool === 'eraser') return eraseAt(x, y);
        if (!cur.current) return;
        cur.current.p.push(x, y);
        const now = performance.now();
        if (now - lastSound.current > 160) { crayon(0.16); lastSound.current = now; }
        redraw();
      }}
      onPointerUp={() => {
        if (cur.current && cur.current.p.length >= 4) onChange([...list.current, cur.current]);
        cur.current = null;
      }}
    />
  );
}
