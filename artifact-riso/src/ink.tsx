import React from 'react';
import type { Priority } from '../../shared/types.ts';

export const INK = {
  school: 'var(--blue)',
  external: 'var(--orange)',
  exam: 'var(--navy)', // a school class that has an exam in it
  P0: 'var(--pink)',
  P1: 'var(--yellow)',
  P2: 'var(--green)',
  P3: 'var(--k)',
  ddl: 'var(--violet)',
  k: 'var(--k)',
} as const;
// drum order on the press: lightest ink first, black last
const DRUM: Record<string, number> = { 'var(--yellow)': 0, 'var(--orange)': 1, 'var(--green)': 1, 'var(--blue)': 2, 'var(--navy)': 2, 'var(--violet)': 2, 'var(--pink)': 3, 'var(--k)': 4 };

// screen density per drum, so black type stays readable on the darker inks
// each drum sits a hair off true — the misregistration that makes riso look printed
const ROT: Record<string, string> = { 'var(--yellow)': '-.2deg', 'var(--orange)': '.15deg', 'var(--green)': '-.12deg', 'var(--blue)': '.22deg', 'var(--navy)': '.22deg', 'var(--violet)': '.18deg', 'var(--pink)': '-.25deg', 'var(--k)': '0deg' };
const TINT: Record<string, number> = { 'var(--yellow)': 1, 'var(--orange)': 0.82, 'var(--green)': 0.62, 'var(--blue)': 0.5, 'var(--navy)': 0.92, 'var(--violet)': 0.5, 'var(--pink)': 0.88, 'var(--k)': 1 };

export function Ink({ ink, ht, style }: { ink: string; ht?: 1 | 2; style?: React.CSSProperties }) {
  return <i className={`fill ink${ht === 1 ? ' ht' : ht === 2 ? ' ht2' : ''}`} style={{ ['--ink' as any]: ink, ['--drum' as any]: DRUM[ink] ?? 2, ['--tint' as any]: ht ? 1 : TINT[ink] ?? 1, ['--rot' as any]: ROT[ink] ?? '0deg', ...style }} aria-hidden="true" />;
}

export const PRIO_ZH: Record<Priority, string> = { P0: '紧急', P1: '重要', P2: '常规', P3: '从容' };
export const taskInk = (p: Priority) => INK[p];
export const taskHt = (p: Priority): 1 | undefined => (p === 'P3' ? 1 : undefined);
