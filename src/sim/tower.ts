import { makeRng, type Rng } from '../core/rng';
import { crossHold } from './jumpsim';
import {
  CAMP_EVERY,
  COLS,
  FLOOR_SPACING,
  TILE,
  TOTAL_FLOORS,
  type CellKind,
  type EnemyKind,
  type FloorInfo,
  type PickupKind,
} from './types';

/** Grid storage encoding (index into KINDS). */
export const KINDS: CellKind[] = ['empty', 'ice', 'rock', 'conveyorL', 'conveyorR', 'slush', 'wall'];
export const K = { empty: 0, ice: 1, rock: 2, convL: 3, convR: 4, slush: 5, wall: 6 } as const;
/** Rows in the grid: floor TOTAL_FLOORS's block row plus headroom. */
export const ROWS = TOTAL_FLOORS * FLOOR_SPACING + 1 + FLOOR_SPACING;

export interface EnemySpawn {
  id: number;
  kind: EnemyKind;
  floor: number;
  x: number;
  /** Feet / bottom y. */
  y: number;
  dir: -1 | 1;
  speed: number;
  phase: number;
  /** Seconds before first appearance / between respawns. */
  delay: number;
}
export interface IcicleSpawn {
  id: number;
  floor: number;
  col: number;
  /** Row of the block it hangs from. */
  row: number;
  x: number;
  tipY: number;
  groundY: number;
}
export interface CloudSpawn {
  id: number;
  floor: number;
  x0: number;
  x1: number;
  w: number;
  y: number;
  speed: number;
  phase: number;
}
export interface PickupSpawn {
  id: number;
  kind: PickupKind;
  floor: number;
  x: number;
  y: number;
}
export interface Tower {
  seed: number;
  grid: Uint8Array;
  floors: FloorInfo[];
  enemies: EnemySpawn[];
  icicles: IcicleSpawn[];
  clouds: CloudSpawn[];
  pickups: PickupSpawn[];
}

export function biomeOf(n: number): 0 | 1 | 2 | 3 | 4 {
  return Math.max(0, Math.min(4, Math.floor(n / 20))) as 0 | 1 | 2 | 3 | 4;
}
export function floorInfo(n: number): FloorInfo {
  const f = Math.max(0, Math.min(TOTAL_FLOORS, Math.floor(n)));
  return { n: f, biome: biomeOf(f), camp: f > 0 && f < TOTAL_FLOORS && f % CAMP_EVERY === 0 };
}
/** y of the walkable surface of floor n. */
export const floorTop = (n: number): number => (n * FLOOR_SPACING + 1) * TILE;

const isBreakable = (k: number): boolean => k === K.ice || k === K.slush;

/** Columns (1..COLS-2) that belong to an opening in the given row. */
export function openingCols(row: ArrayLike<number>): number[] {
  const out: number[] = [];
  let c = 1;
  while (c < COLS - 1) {
    const k = row[c]!;
    if (k === K.empty) {
      const s = c;
      while (c < COLS - 1 && row[c] === K.empty) c++;
      if (c - s >= 2) for (let j = s; j < c; j++) out.push(j);
    } else if (isBreakable(k)) {
      const s = c;
      while (c < COLS - 1 && isBreakable(row[c]!)) c++;
      if (c - s >= 2) for (let j = s; j < c; j++) out.push(j);
    } else c++;
  }
  return out;
}


/** Can the player jump over the gap [g0, g1] (columns) in floor f's row, in both directions? */
export function gapCrossable(grid: Uint8Array, f: number, g0: number, g1: number): boolean {
  const cell = (c: number, r: number): CellKind => {
    if (c < 0 || c >= COLS) return 'wall';
    if (r < 0 || r >= ROWS) return 'empty';
    return KINDS[grid[r * COLS + c]!]!;
  };
  const y = (f * FLOOR_SPACING + 1) * TILE;
  return (
    crossHold(cell, g0 * TILE + 2, y, 1, 95, (g1 + 1) * TILE) >= 0 &&
    crossHold(cell, (g1 + 1) * TILE - 2, y, -1, -95, g0 * TILE) >= 0
  );
}

/**
 * Make every gap in floor f's row crossable by a jump, given the (final) row above it, which limits the jump height
 * (a rock ceiling leaves only ~28 px of rise). Too-wide gaps are narrowed from the end that has the least ground
 * below it. Returns how many cells were filled.
 */
export function repairGaps(grid: Uint8Array, f: number): number {
  const base = f * FLOOR_SPACING * COLS;
  const below = f > 0 ? (f - 1) * FLOOR_SPACING * COLS : -1;
  let fixes = 0;
  let c = 1;
  while (c < COLS - 1) {
    if (grid[base + c] !== K.empty) { c++; continue; }
    let g0 = c;
    while (c < COLS - 1 && grid[base + c] === K.empty) c++;
    let g1 = c - 1;
    if (g0 === 1 || g1 === COLS - 2) continue; // a hole against the wall: nothing to cross
    while (g1 - g0 >= 1 && !gapCrossable(grid, f, g0, g1)) {
      const sl = below >= 0 && grid[below + g0] !== K.empty ? 1 : 0;
      const sr = below >= 0 && grid[below + g1] !== K.empty ? 1 : 0;
      if (sl <= sr) grid[base + g0++] = K.rock;
      else grid[base + g1--] = K.rock;
      fixes++;
    }
  }
  return fixes;
}

function floorRng(seed: number, n: number): Rng {
  let h = (seed >>> 0) ^ Math.imul(n + 1, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  h ^= h >>> 16;
  return makeRng(h >>> 0);
}

function weighted(rng: Rng, w: number[]): number {
  let sum = 0;
  for (const x of w) sum += x;
  let r = rng.next() * sum;
  for (let i = 0; i < w.length; i++) {
    r -= w[i]!;
    if (r < 0) return i;
  }
  return w.length - 1;
}

// [ice, slush, rock, conveyor]
const KIND_W: number[][] = [
  [50, 10, 40, 8],
  [40, 20, 30, 14],
  [30, 25, 25, 22],
  [25, 20, 30, 28],
  [20, 20, 35, 28],
];
const CLOUD_P = [0.1, 0.18, 0.22, 0.26, 0.3];
const ICE_ONLY_P = [0.25, 0.22, 0.18, 0.12, 0.1];
const MAX_GAP = [4, 4, 3, 3, 3];
const ENEMY_EXP = [0.5, 0.7, 0.9, 1.1, 1.3];
const ENEMY_W: number[][] = [
  [60, 20, 20], // mite, roller, gull
  [55, 22, 23],
  [50, 24, 26],
  [45, 25, 30],
  [40, 25, 35],
];
const ICICLE_MAX = [2, 2, 3, 3, 4];

function fillSolid(rng: Rng, row: Uint8Array, c0: number, c1: number, b: number): void {
  let c = c0;
  while (c <= c1) {
    const rem = c1 - c + 1;
    let len = Math.min(2 + rng.int(4), rem);
    if (rem - len === 1) len = rem;
    let k = weighted(rng, KIND_W[b]!);
    if (k === 3 && len < 2) k = 2;
    const conv = rng.next() < 0.5 ? K.convL : K.convR;
    const kind = k === 0 ? K.ice : k === 1 ? K.slush : k === 2 ? K.rock : conv;
    for (let j = 0; j < len; j++) row[c + j] = kind;
    c += len;
  }
}

interface RowGen {
  row: Uint8Array;
  cloud?: { c0: number; c1: number };
}

function newRow(): Uint8Array {
  const row = new Uint8Array(COLS);
  row[0] = K.wall;
  row[COLS - 1] = K.wall;
  return row;
}

function tryBuild(rng: Rng, b: number): RowGen {
  const W = COLS - 2;
  const row = newRow();
  if (rng.next() < CLOUD_P[b]!) {
    const rw = 6 + rng.int(3);
    const c0 = 1 + rng.int(W - rw + 1);
    const c1 = c0 + rw - 1;
    if (c0 > 1) fillSolid(rng, row, 1, c0 - 1, b);
    if (c1 < W) fillSolid(rng, row, c1 + 1, W, b);
    return { row, cloud: { c0, c1 } };
  }
  if (rng.next() < ICE_ONLY_P[b]!) {
    fillSolid(rng, row, 1, W, b);
    const len = 2 + rng.int(3);
    const s = 1 + rng.int(W - len + 1);
    const kind = rng.next() < 0.7 ? K.ice : K.slush;
    for (let j = 0; j < len; j++) row[s + j] = kind;
    return { row };
  }
  const g = b >= 3 || rng.next() < 0.5 ? 1 : 2;
  const maxW = MAX_GAP[b]!;
  const widths: number[] = [];
  let total = 0;
  for (let i = 0; i < g; i++) {
    const w = 2 + (maxW > 2 && rng.next() < 0.4 ? rng.int(maxW - 1) : 0);
    widths.push(w);
    total += w;
  }
  const extra = W - total - (g - 1);
  let remaining = extra;
  let c = 1;
  for (let i = 0; i <= g; i++) {
    const take = i === g ? remaining : rng.int(remaining + 1);
    remaining -= take;
    const len = (i > 0 && i < g ? 1 : 0) + take;
    if (len > 0) fillSolid(rng, row, c, c + len - 1, b);
    c += len;
    if (i < g) c += widths[i]!;
  }
  return { row };
}

function buildRow(rng: Rng, b: number, prev: Uint8Array): RowGen {
  let gen = tryBuild(rng, b);
  for (let attempt = 0; attempt < 8; attempt++) {
    const open = openingCols(gen.row);
    if (open.some((c) => prev[c] !== K.empty)) break;
    gen = tryBuild(rng, b);
  }
  if (openingCols(gen.row).length === 0) {
    gen.row[8] = K.empty;
    gen.row[9] = K.empty;
  }
  return gen;
}

export function generateTower(seed: number): Tower {
  const grid = new Uint8Array(ROWS * COLS);
  for (let r = 0; r < ROWS; r++) {
    grid[r * COLS] = K.wall;
    grid[r * COLS + COLS - 1] = K.wall;
  }
  const tower: Tower = { seed, grid, floors: [], enemies: [], icicles: [], clouds: [], pickups: [] };
  let eid = 0;
  let iid = 0;
  let cid = 0;
  let pid = 0;
  const cloudFloors = new Set<number>();
  for (let c = 1; c < COLS - 1; c++) grid[c] = K.rock;
  tower.floors.push(floorInfo(0));
  let prev: Uint8Array = grid.slice(0, COLS);

  for (let n = 1; n <= TOTAL_FLOORS; n++) {
    const info = floorInfo(n);
    tower.floors.push(info);
    const rng = floorRng(seed, n);
    const b = info.biome;
    let row: Uint8Array;
    let cloud: RowGen['cloud'];
    if (n === TOTAL_FLOORS || info.camp) {
      // camps and the summit ledge: solid rock with one 3-wide hole against a wall (so every floor can be climbed)
      row = newRow();
      for (let c = 1; c < COLS - 1; c++) row[c] = K.rock;
      const left = [1, 2, 3];
      const right = [16, 17, 18];
      const ls = left.some((c) => prev[c] !== K.empty);
      const rs = right.some((c) => prev[c] !== K.empty);
      const useLeft = ls && !rs ? true : rs && !ls ? false : rng.int(2) === 0;
      for (const c of useLeft ? left : right) row[c] = K.empty;
    } else {
      const gen = buildRow(rng, b, prev);
      row = gen.row;
      cloud = gen.cloud;
    }
    grid.set(row, n * FLOOR_SPACING * COLS);
    if (cloud) cloudFloors.add(n);
    const top = floorTop(n);

    if (cloud) {
      const x0 = cloud.c0 * TILE;
      const x1 = (cloud.c1 + 1) * TILE;
      const w = (3 + rng.int(2)) * TILE;
      const L = x1 - x0 - w;
      tower.clouds.push({
        id: cid++,
        floor: n,
        x0,
        x1,
        w,
        y: top,
        speed: 22 + rng.int(20) + b * 4,
        phase: rng.next() * 2 * L,
      });
    }
    if (n === TOTAL_FLOORS) {
      prev = row;
      continue;
    }

    const solid: number[] = [];
    for (let c = 1; c < COLS - 1; c++) if (row[c] !== K.empty) solid.push(c);
    const used = new Set<number>();
    const place = (kind: PickupKind): void => {
      const free = solid.filter((c) => !used.has(c));
      if (free.length === 0) return;
      const c = free[rng.int(free.length)]!;
      used.add(c);
      tower.pickups.push({ id: pid++, kind, floor: n, x: c * TILE + TILE / 2, y: top });
    };

    if (info.camp) {
      place('berry');
      place('berry');
      place('curse');
      if (rng.next() < 0.5) place('pepper');
    } else {
      if (rng.next() < 0.5) place('berry');
      if (rng.next() < 0.12) place('pepper');
      if (rng.next() < 0.08) place('gem');
      if (rng.next() < 0.04) place('curse');
    }

    if (n >= 3 && !info.camp) {
      // enemies
      const exp = ENEMY_EXP[b]!;
      const cnt = Math.floor(exp) + (rng.next() < exp - Math.floor(exp) ? 1 : 0);
      const cands: number[] = [];
      for (let c = 2; c < COLS - 2; c++) {
        if (row[c - 1] !== K.empty && row[c] !== K.empty && row[c + 1] !== K.empty) cands.push(c);
      }
      for (let i = 0; i < cnt; i++) {
        let kind: EnemyKind = (['mite', 'roller', 'gull'] as const)[weighted(rng, ENEMY_W[b]!)]!;
        if (kind !== 'gull' && cands.length === 0) kind = 'gull';
        const dir: -1 | 1 = rng.next() < 0.5 ? -1 : 1;
        const phase = rng.next() * Math.PI * 2;
        const delay = kind === 'roller' ? 1 + rng.next() * 9 : rng.next() * 3;
        if (kind === 'gull') {
          tower.enemies.push({
            id: eid++, kind, floor: n, x: dir > 0 ? -12 : COLS * TILE + 12, y: top + 30, dir,
            speed: 40 + b * 12, phase, delay,
          });
        } else {
          const c = cands[rng.int(cands.length)]!;
          tower.enemies.push({
            id: eid++, kind, floor: n, x: c * TILE + TILE / 2, y: top, dir,
            speed: kind === 'mite' ? 24 + b * 5 : 45, phase, delay,
          });
        }
      }
      // icicles
      const ic: number[] = [];
      for (let c = 1; c < COLS - 1; c++) {
        if ((row[c] === K.ice || row[c] === K.rock) && prev[c] !== K.empty) ic.push(c);
      }
      const icn = rng.int(ICICLE_MAX[b]! + 1);
      for (let i = 0; i < icn && ic.length > 0; i++) {
        const c = ic.splice(rng.int(ic.length), 1)[0]!;
        const bottom = n * FLOOR_SPACING * TILE;
        tower.icicles.push({
          id: iid++, floor: n, col: c, row: n * FLOOR_SPACING, x: c * TILE + TILE / 2,
          tipY: bottom - 10, groundY: floorTop(n - 1),
        });
      }
    }
    prev = row;
  }
  // Make every gap jumpable. Top-down, so each row is checked against its final ceiling (a low ceiling cuts the jump).
  for (let f = TOTAL_FLOORS - 1; f >= 1; f--) {
    if (!tower.floors[f]!.camp && !cloudFloors.has(f)) repairGaps(grid, f);
  }
  return tower;
}
