/**
 * Mini physics model of a full-height jump (mirrors world.ts moveX/moveY for static cells only). Used by the
 * autopilot to plan gap crossings and by the tower generator to guarantee that every gap can be crossed.
 */
import { DT, TILE, type CellKind } from './types';

const RUN = 95;
const ACCEL = 1100;
const AIR = 0.7;
const JUMP_V = 400;
const G_UP = 950;
const G_DOWN = 1200;
const MAX_FALL = 440;
const JUMP_CUT_V = 130;
const HALF = 6;
const PH = 20;
const CORNER_SLIP = 6;

const solid = (k: CellKind): boolean => k !== 'empty';
const sgn = (v: number): -1 | 0 | 1 => (v > 0 ? 1 : v < 0 ? -1 : 0);
function approach(v: number, target: number, step: number): number {
  return v < target ? Math.min(target, v + step) : Math.max(target, v - step);
}

/** Where a jump from (x, y) ends. Static cells only. */
export function simJump(cell: (col: number, row: number) => CellKind, x0: number, y0: number, dir: number, vx0: number, hold = Infinity): { x: number; y: number; landed: boolean } {
  let x = x0;
  let y = y0;
  let vx = vx0;
  let vy = JUMP_V;
  for (let t = 0; t < 160; t++) {
    // releasing the jump key early cuts the rise
    if (t >= hold && vy > JUMP_CUT_V) vy = JUMP_CUT_V;
    const rate = (sgn(vx) === -dir ? ACCEL * 1.6 : ACCEL) * AIR;
    vx = approach(vx, dir * RUN, rate * DT);
    vy -= (vy > 0 ? G_UP : G_DOWN) * DT;
    if (vy < -MAX_FALL) vy = -MAX_FALL;
    // x
    {
      const rMin = Math.floor(y / TILE);
      const rMax = Math.ceil((y + PH) / TILE) - 1;
      let nx = x + vx * DT;
      if (vx > 0) {
        const c = Math.ceil((nx + HALF) / TILE) - 1;
        if (c * TILE >= x + HALF - 1e-4) {
          for (let r = rMin; r <= rMax; r++) if (solid(cell(c, r))) { nx = c * TILE - HALF; vx = 0; break; }
        }
      } else if (vx < 0) {
        const c = Math.floor((nx - HALF) / TILE);
        if ((c + 1) * TILE <= x - HALF + 1e-4) {
          for (let r = rMin; r <= rMax; r++) if (solid(cell(c, r))) { nx = (c + 1) * TILE + HALF; vx = 0; break; }
        }
      }
      x = nx;
    }
    // y
    const ny = y + vy * DT;
    const cMin = Math.floor((x - HALF) / TILE);
    const cMax = Math.ceil((x + HALF) / TILE) - 1;
    if (vy > 0) {
      let hit = -1;
      for (let r = Math.ceil((y + PH - 1e-6) / TILE); r * TILE < ny + PH && hit < 0; r++) {
        for (let c = cMin; c <= cMax; c++) if (solid(cell(c, r))) { hit = r; break; }
      }
      if (hit >= 0 && cMax > cMin) {
        const l = solid(cell(cMin, hit));
        const rr = solid(cell(cMax, hit));
        if (l !== rr) {
          const overlap = l ? (cMin + 1) * TILE - (x - HALF) : x + HALF - cMax * TILE;
          if (overlap <= CORNER_SLIP) {
            x += l ? overlap + 1e-3 : -overlap - 1e-3;
            y = ny;
            continue;
          }
        }
      }
      if (hit >= 0) {
        y = hit * TILE - PH;
        vy = 0;
      } else y = ny;
    } else {
      let surf = -Infinity;
      for (let r = Math.floor((y + 1e-4) / TILE) - 1; r >= 0 && (r + 1) * TILE > ny; r--) {
        let found = false;
        for (let c = cMin; c <= cMax; c++) if (solid(cell(c, r))) { found = true; break; }
        if (found) { surf = (r + 1) * TILE; break; }
      }
      if (surf > -Infinity) return { x, y: surf, landed: true };
      y = ny;
    }
  }
  return { x, y, landed: false };
}


/** Jump-key hold times (in ticks) worth trying, longest first: a full jump, then shorter hops for low ceilings / short landings. */
export const HOLDS = [Infinity, 14, 9, 5, 2];

/**
 * Find a jump from (x0, y0) toward `dir` that lands back at the same height on the far side of a gap whose far edge
 * is at x = `farX` (centre must end up past farX - 5.9 going right, or before farX + 5.9 going left).
 * Returns the hold time in ticks, or -1 if no jump works.
 */
export function crossHold(cell: (col: number, row: number) => CellKind, x0: number, y0: number, dir: 1 | -1, vx0: number, farX: number): number {
  for (const hold of HOLDS) {
    const r = simJump(cell, x0, y0, dir, vx0, hold);
    if (!r.landed || Math.abs(r.y - y0) > 0.5) continue;
    if (dir > 0 ? r.x > farX - 5.9 : r.x < farX + 5.9) return hold;
  }
  return -1;
}
