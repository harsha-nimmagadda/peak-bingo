/**
 * Anti-cheat worker (big rooms). Holds one ReplayVerifier per seat, replays their streamed input logs with a
 * time budget (round-robin, so 100 players keep up) and answers claim checks.
 *
 *   in:  { t:'init', seed, cells }
 *        { t:'log', seat, from, data, curses }
 *        { t:'check', seat, cell, tick }
 *   out: { t:'verdict', seat, cell, ok }
 * A check resolves once the replay covered tick+2 (or earlier as ok when the cell already completed in time),
 * and as not-ok if the seat's log is malformed/gapped.
 */
import { ReplayVerifier } from '../sim/replay';
import type { CurseKind } from '../sim/types';

export type VerifyIn =
  | { t: 'init'; seed: number; cells: string[] }
  | { t: 'log'; seat: number; from: number; data: string; curses: [number, CurseKind][] }
  | { t: 'check'; seat: number; cell: number; tick: number };
export type VerifyOut = { t: 'verdict'; seat: number; cell: number; ok: boolean };

interface Slot {
  v: ReplayVerifier;
  bad: boolean;
  checks: { cell: number; tick: number }[];
}

const ctx = self as unknown as { postMessage(m: VerifyOut): void; onmessage: ((e: MessageEvent<unknown>) => void) | null };
const BUDGET_MS = 10;
const CHUNK = 240;

let seed = 1;
let cells: string[] = [];
const slots = new Map<number, Slot>();
let order: number[] = [];
let rr = 0;
let scheduled = false;

function slotOf(seat: number): Slot {
  let s = slots.get(seat);
  if (!s) {
    s = { v: new ReplayVerifier(seed, cells), bad: false, checks: [] };
    slots.set(seat, s);
    order.push(seat);
  }
  return s;
}

function verdict(seat: number, cell: number, ok: boolean): void {
  ctx.postMessage({ t: 'verdict', seat, cell, ok });
}

/** Answer whatever checks can be answered now. */
function resolve(seat: number, s: Slot): void {
  if (!s.checks.length) return;
  const t = s.v.tick;
  s.checks = s.checks.filter((c) => {
    if (s.bad) return verdict(seat, c.cell, false), false;
    if (s.v.claimOk(c.cell, c.tick)) return verdict(seat, c.cell, true), false;
    if (t >= c.tick + 2) return verdict(seat, c.cell, false), false;
    return true;
  });
}

function busy(): boolean {
  for (const s of slots.values()) if (!s.bad && (s.v.pending > 0 || s.checks.length > 0)) return true;
  return false;
}

function pump(): void {
  scheduled = false;
  const t0 = performance.now();
  let moved = true;
  while (moved && performance.now() - t0 < BUDGET_MS) {
    moved = false;
    for (let n = 0; n < order.length; n++) {
      const seat = order[rr % order.length]!;
      rr++;
      const s = slots.get(seat)!;
      if (!s.bad && s.v.pending > 0) {
        s.v.advance(CHUNK);
        moved = true;
      }
      resolve(seat, s);
      if (performance.now() - t0 >= BUDGET_MS) break;
    }
  }
  if (busy()) schedule();
}

function schedule(): void {
  if (scheduled) return;
  scheduled = true;
  setTimeout(pump, 0);
}

const isInt = (x: unknown): x is number => typeof x === 'number' && Number.isInteger(x);

ctx.onmessage = (e) => {
  const m = e.data as Partial<VerifyIn> | null;
  if (!m || typeof m !== 'object') return;
  if (m.t === 'init') {
    if (typeof m.seed === 'number' && Array.isArray(m.cells)) {
      seed = m.seed;
      cells = m.cells.map(String);
      slots.clear();
      order = [];
      rr = 0;
    }
  } else if (m.t === 'log') {
    if (!isInt(m.seat) || !isInt(m.from) || typeof m.data !== 'string') return;
    const s = slotOf(m.seat);
    if (!s.bad && !s.v.addLog(m.from, m.data, Array.isArray(m.curses) ? m.curses : [])) {
      s.bad = true;
      resolve(m.seat, s);
    }
  } else if (m.t === 'check') {
    if (!isInt(m.seat) || !isInt(m.cell)) return;
    const s = slotOf(m.seat);
    if (!isInt(m.tick) || m.tick < 0 || m.cell < 0 || m.cell > 24) {
      verdict(m.seat, m.cell, false);
      return;
    }
    s.checks.push({ cell: m.cell, tick: m.tick });
    resolve(m.seat, s);
  }
  if (busy()) schedule();
};
