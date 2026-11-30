// Zero-dependency Web Audio foley: cotton-paper page rustle, crayon scratch, rubber stamp thump.
let ctx: AudioContext | null = null;
let enabled = true;
let noise: AudioBuffer | null = null;

export function setSound(on: boolean) {
  enabled = on;
}

function ac(): AudioContext | null {
  if (!enabled) return null;
  try {
    if (!ctx) ctx = new (window.AudioContext || (window as any).webkitAudioContext)();
    if (ctx.state === 'suspended') void ctx.resume();
    if (!noise) {
      noise = ctx.createBuffer(1, ctx.sampleRate * 1.5, ctx.sampleRate);
      const d = noise.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    }
    return ctx;
  } catch {
    return null;
  }
}

function burst(c: AudioContext, t: number, dur: number, f: { type: BiquadFilterType; freq: number; q: number; to?: number }, gain: number, shape: 'swell' | 'hit' = 'swell') {
  const src = c.createBufferSource();
  src.buffer = noise;
  src.playbackRate.value = 0.8 + Math.random() * 0.4;
  const bq = c.createBiquadFilter();
  bq.type = f.type;
  bq.frequency.setValueAtTime(f.freq, t);
  if (f.to) bq.frequency.exponentialRampToValueAtTime(f.to, t + dur);
  bq.Q.value = f.q;
  const g = c.createGain();
  g.gain.setValueAtTime(0.0001, t);
  if (shape === 'swell') {
    g.gain.exponentialRampToValueAtTime(gain, t + dur * 0.35);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  } else {
    g.gain.exponentialRampToValueAtTime(gain, t + 0.006);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  }
  src.connect(bq).connect(g).connect(c.destination);
  src.start(t, Math.random() * 0.5, dur + 0.05);
}

/** Soft rustle of a cotton-paper leaf turning. */
export function pageTurn(double = false) {
  const c = ac();
  if (!c) return;
  const t = c.currentTime;
  const one = (at: number) => {
    burst(c, at, 0.55, { type: 'bandpass', freq: 900, q: 0.7, to: 3200 }, 0.09);
    burst(c, at + 0.32, 0.22, { type: 'highpass', freq: 2500, q: 0.5 }, 0.05, 'hit');
    for (let i = 0; i < 5; i++) burst(c, at + 0.05 + Math.random() * 0.45, 0.03, { type: 'highpass', freq: 4000, q: 1 }, 0.02, 'hit');
  };
  one(t);
  if (double) one(t + 0.32);
}

/** Dry wax dragging over paper. */
export function crayon(len = 0.25) {
  const c = ac();
  if (!c) return;
  const t = c.currentTime;
  const strokes = Math.max(2, Math.round(len / 0.09));
  for (let i = 0; i < strokes; i++) burst(c, t + i * 0.085, 0.08, { type: 'bandpass', freq: 1800 + Math.random() * 900, q: 2.2 }, 0.05);
}

/** Rubber stamp: low thump + paper slap. */
export function stamp() {
  const c = ac();
  if (!c) return;
  const t = c.currentTime;
  const o = c.createOscillator();
  o.type = 'sine';
  o.frequency.setValueAtTime(140, t);
  o.frequency.exponentialRampToValueAtTime(48, t + 0.16);
  const g = c.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(0.35, t + 0.008);
  g.gain.exponentialRampToValueAtTime(0.0001, t + 0.22);
  o.connect(g).connect(c.destination);
  o.start(t);
  o.stop(t + 0.25);
  burst(c, t, 0.09, { type: 'lowpass', freq: 1400, q: 0.6 }, 0.12, 'hit');
}

/** Little pencil tick for check marks. */
export function tick() {
  const c = ac();
  if (!c) return;
  const t = c.currentTime;
  burst(c, t, 0.07, { type: 'bandpass', freq: 2600, q: 3 }, 0.06, 'hit');
  burst(c, t + 0.08, 0.12, { type: 'bandpass', freq: 2100, q: 3, to: 3000 }, 0.05);
}
