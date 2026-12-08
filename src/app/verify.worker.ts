/**
 * Anti-cheat worker (big rooms): a thin shell around VerifierPool (src/app/verifier.ts).
 *   in:  { t:'init', seed, cells } | { t:'log', seat, from, data, curses } | { t:'check', seat, cell, tick } | { t:'acks', count }
 *   out: { t:'verdict', seat, cell, ok } | { t:'acks', acks: number[] }   (acks = contiguous ticks received per seat)
 */
import type { CurseKind } from '../sim/types';
import { VerifierPool } from './verifier';

export type VerifyIn =
  | { t: 'init'; seed: number; cells: string[] }
  | { t: 'log'; seat: number; from: number; data: string; curses: [number, CurseKind][] }
  | { t: 'check'; seat: number; cell: number; tick: number }
  | { t: 'acks'; count: number };
export type VerifyOut = { t: 'verdict'; seat: number; cell: number; ok: boolean } | { t: 'acks'; acks: number[] };

const ctx = self as unknown as { postMessage(m: VerifyOut): void; onmessage: ((e: MessageEvent<unknown>) => void) | null };
let pool: VerifierPool | null = null;
let scheduled = false;

function pump(): void {
  scheduled = false;
  if (pool?.work(10)) schedule();
}
function schedule(): void {
  if (scheduled) return;
  scheduled = true;
  setTimeout(pump, 0);
}

ctx.onmessage = (e) => {
  const m = e.data as Partial<VerifyIn> | null;
  if (!m || typeof m !== 'object') return;
  if (m.t === 'init') {
    if (typeof m.seed === 'number' && Array.isArray(m.cells)) pool = new VerifierPool(m.seed, m.cells.map(String), (seat, cell, ok) => ctx.postMessage({ t: 'verdict', seat, cell, ok }));
    return;
  }
  if (!pool) return;
  if (m.t === 'log') pool.log(m.seat as number, m.from as number, m.data as string, m.curses as [number, CurseKind][]);
  else if (m.t === 'check') pool.check(m.seat as number, m.cell as number, m.tick as number);
  else if (m.t === 'acks') {
    ctx.postMessage({ t: 'acks', acks: pool.acks(Math.min(100, Math.max(0, Math.floor(Number(m.count)) || 0))) });
    return;
  }
  if (pool.busy()) schedule();
};
