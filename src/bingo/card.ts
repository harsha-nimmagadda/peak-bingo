import { makeRng, shuffle } from '../core/rng';
import { CATALOG, conflicts } from './catalog';
import { CARD_CELLS, CARD_SIZE, FREE_CELL, type Card, type ChallengeDef, type Difficulty } from './types';

function buildLines(): number[][] {
  const out: number[][] = [];
  for (let r = 0; r < CARD_SIZE; r++) out.push([0, 1, 2, 3, 4].map((c) => r * CARD_SIZE + c));
  for (let c = 0; c < CARD_SIZE; c++) out.push([0, 1, 2, 3, 4].map((r) => r * CARD_SIZE + c));
  out.push([0, 1, 2, 3, 4].map((i) => i * CARD_SIZE + i));
  out.push([0, 1, 2, 3, 4].map((i) => i * CARD_SIZE + (CARD_SIZE - 1 - i)));
  return out;
}

/** 5 rows, 5 columns, 2 diagonals. */
export const LINES: number[][] = buildLines();

const FREE_BIT = 1 << FREE_CELL;

/** Number of complete lines in a cell bitmask (FREE counts as set). */
export function countLines(mask: number): number {
  const m = mask | FREE_BIT;
  let n = 0;
  for (const line of LINES) {
    let full = true;
    for (const c of line) if (!(m & (1 << c))) full = false;
    if (full) n++;
  }
  return n;
}

/** Indices of cells set in the mask (bit i = cell i). */
export function cellsInMask(mask: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < CARD_CELLS; i++) if (mask & (1 << i)) out.push(i);
  return out;
}

/** Cells that would complete a line (exactly one cell missing, FREE counts as set) and are `available`. */
export function nearBingoCells(mask: number, available: (cell: number) => boolean): number[] {
  const m = mask | FREE_BIT;
  const set = new Set<number>();
  for (const line of LINES) {
    let missing = -1;
    let n = 0;
    for (const c of line) {
      if (!(m & (1 << c))) {
        missing = c;
        n++;
      }
    }
    if (n === 1 && available(missing)) set.add(missing);
  }
  return [...set].sort((a, b) => a - b);
}

const QUOTA: Record<Difficulty, number> = { 1: 8, 2: 10, 3: 6 };
const MAX_PER_CATEGORY = 6;

/**
 * Deterministic card from a seed: 24 challenges (~8 easy / 10 medium / 6 hard), max 6 per category, no excluded
 * pairs, shuffled positions, FREE in the centre. `curses=false` leaves out the curse-scroll challenge.
 */
export function makeCard(seed: number, curses = true): Card {
  const rng = makeRng((seed ^ 0x5eed1234) >>> 0);
  const pool = CATALOG.filter((d) => curses || d.id !== 'curse-scroll');
  const chosen: ChallengeDef[] = [];
  const catCount: Record<string, number> = {};
  const canTake = (d: ChallengeDef): boolean =>
    (catCount[d.category] ?? 0) < MAX_PER_CATEGORY && !chosen.some((c) => c.id === d.id || conflicts(c, d));
  const take = (d: ChallengeDef): void => {
    chosen.push(d);
    catCount[d.category] = (catCount[d.category] ?? 0) + 1;
  };

  for (const diff of [1, 3, 2] as Difficulty[]) {
    let have = 0;
    for (const d of shuffle(pool.filter((p) => p.difficulty === diff), rng)) {
      if (have >= QUOTA[diff]) break;
      if (canTake(d)) {
        take(d);
        have++;
      }
    }
  }
  // Fill any shortfall (strict constraints) from whatever is left, preferring medium.
  if (chosen.length < CARD_CELLS - 1) {
    for (const d of shuffle(pool, rng)) {
      if (chosen.length >= CARD_CELLS - 1) break;
      if (canTake(d)) take(d);
    }
  }
  const order = shuffle(chosen, rng);
  const cells: string[] = [];
  let k = 0;
  for (let i = 0; i < CARD_CELLS; i++) cells.push(i === FREE_CELL ? 'free' : order[k++]!.id);
  return { seed, cells };
}
