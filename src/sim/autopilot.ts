/**
 * Autopilot: a deterministic, reasonably competent climber. It only reads a WorldView, so it can drive the
 * title-screen backdrop and the balance tests. `skill` 1 = clean play; lower values add reaction delay,
 * sloppy take-offs, noisy route choice and short hesitations (all derived from the world seed + tick count).
 */
import {
  COLS,
  FLOOR_SPACING,
  TILE,
  TOTAL_FLOORS,
  type CellKind,
  type InputState,
  type WorldView,
} from './types';
import { crossHold } from './jumpsim';

// Mirrors of the constants in world.ts that the planner needs (the sim does not export them).
const RUN = 95;
const DECEL = 1400;
const AIR = 0.7;
const HALF = 6;
const PH = 20;
const SLUSH_MUL = 0.55;
const LAST_COL = COLS - 2;
const WORLD_MAX_X = (COLS - 1) * TILE - HALF; // rightmost centre x (wall at column COLS-1)
/** Seconds a player spends reading a new floor before moving: base (skill 1) + slope per skill point lost. */
const LOOK_BASE = 5.0;
const LOOK_SLOPE = 6;
/** Alignment error (px, uniform +-): base at skill 1 + extra per skill point lost. */
const AIM_BASE = 2;
const AIM_SLOPE = 16;

const solid = (k: CellKind): boolean => k !== 'empty';
const breakable = (k: CellKind): boolean => k === 'ice' || k === 'slush';
const topY = (f: number): number => (f * FLOOR_SPACING + 1) * TILE;
const sgn = (v: number): -1 | 0 | 1 => (v > 0 ? 1 : v < 0 ? -1 : 0);

interface Seg {
  a: number; // first solid column (inclusive)
  b: number; // last solid column (inclusive)
}

interface Zone {
  f: number;
  lo: number; // x range in which jumping up is right
  hi: number;
  col: number; // column to smash (if smash)
  smash: boolean;
  aim: number; // x to walk to (inside the zone, standable)
}

type AirMode = 'none' | 'gap' | 'pass' | 'fall';

export class Autopilot {
  private seed = -1;
  private n = 0;
  private lastT = 0;
  private f = 0;
  private zone: Zone | null = null;
  private air: AirMode = 'none';
  private airDir: -1 | 1 = 1;
  private airHold = Infinity;
  private airTicks = 0;
  private airZone: Zone | null = null;
  private pause = 0; // ticks of hesitation left
  private prevSwing = false;
  private firstSeen = new Map<string, number>();
  private jumpOkCache = new Map<string, number>();
  private stuckSince = 0;
  private bestF = 0;
  private dropDir: -1 | 1 = 1;
  private pickupSkip = new Set<number>();
  private lastJump = false;
  private lookedAt = -1;
  private aimErr = 0;
  private maxLooked = -1;
  private escape = 0;

  private readonly skill: number;
  private readonly lookScale: number;

  /**
   * @param skill 0..1. 1 is a strong, tidy player; lower adds slower route reading, sloppier alignment and slower reactions.
   * @param lookScale scales the "reading time" spent on each new floor (0 = a flawless machine, used by the title backdrop).
   */
  constructor(skill: number, lookScale = 1) {
    this.skill = Math.max(0, Math.min(1, skill));
    this.lookScale = lookScale;
  }

  private rnd(k: number): number {
    let h = (this.seed ^ Math.imul(this.n + 1, 0x9e3779b1) ^ Math.imul(k + 7, 0x85ebca6b)) >>> 0;
    h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
    h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
  }

  private reset(seed: number): void {
    this.seed = seed;
    this.n = 0;
    this.f = 0;
    this.zone = null;
    this.air = 'none';
    this.pause = 0;
    this.firstSeen.clear();
    this.jumpOkCache.clear();
    this.stuckSince = 0;
    this.bestF = 0;
    this.pickupSkip.clear();
    this.lookedAt = -1;
    this.maxLooked = -1;
    this.escape = 0;
  }

  // ---- geometry helpers -------------------------------------------------------------------

  private segments(w: WorldView, f: number): Seg[] {
    const r0 = f * FLOOR_SPACING;
    const out: Seg[] = [];
    let c = 1;
    while (c <= LAST_COL) {
      if (solid(w.cell(c, r0))) {
        const a = c;
        while (c <= LAST_COL && solid(w.cell(c, r0))) c++;
        out.push({ a, b: c - 1 });
      } else c++;
    }
    return out;
  }

  private segAt(segs: Seg[], x: number, margin = 5.9): number {
    for (let i = 0; i < segs.length; i++) {
      const s = segs[i]!;
      if (x > s.a * TILE - margin && x < (s.b + 1) * TILE + margin) return i;
    }
    return -1;
  }

  private cloudOn(w: WorldView, f: number): { x: number; w: number }[] {
    const y = topY(f);
    const out: { x: number; w: number }[] = [];
    for (const c of w.cloudsIn(y - 1, y + 1)) if (Math.abs(c.y - y) < 1) out.push({ x: c.x, w: c.w });
    return out;
  }

  /** Jump-key hold time (ticks) that crosses from segment i toward dir, or -1. */
  private edgeHold(w: WorldView, f: number, segs: Seg[], i: number, dir: 1 | -1): number {
    const j = i + dir;
    if (j < 0 || j >= segs.length) return -1;
    const s = segs[i]!;
    const key = `${f}:${s.a}:${s.b}:${dir}`;
    const cached = this.jumpOkCache.get(key);
    if (cached !== undefined) return cached;
    const edgeCol = dir > 0 ? s.b : s.a;
    const mul = w.cell(edgeCol, f * FLOOR_SPACING) === 'slush' ? SLUSH_MUL : 1;
    const E = dir > 0 ? (s.b + 1) * TILE : s.a * TILE;
    const t = segs[j]!;
    const far = dir > 0 ? t.a * TILE : (t.b + 1) * TILE;
    const hold = crossHold((c, r) => w.cell(c, r), E + dir * 2, topY(f), dir, dir * RUN * mul, far);
    this.jumpOkCache.set(key, hold);
    return hold;
  }

  private cloudBridge(w: WorldView, f: number, segs: Seg[], i: number, dir: 1 | -1): boolean {
    const j = i + dir;
    if (j < 0 || j >= segs.length) return false;
    const lo = dir > 0 ? (segs[i]!.b + 1) * TILE : (segs[j]!.b + 1) * TILE;
    const hi = dir > 0 ? segs[j]!.a * TILE : segs[i]!.a * TILE;
    return this.cloudOn(w, f).some((c) => c.x + c.w > lo - 1 && c.x < hi + 1);
  }

  private edgeKind(w: WorldView, f: number, segs: Seg[], i: number, dir: 1 | -1): 'jump' | 'cloud' | null {
    if (this.edgeHold(w, f, segs, i, dir) >= 0) return 'jump';
    if (this.cloudBridge(w, f, segs, i, dir)) return 'cloud';
    return null;
  }

  // ---- planning ---------------------------------------------------------------------------

  /** Cost (px-equivalents) to walk/jump from x on segment m to x2 on segment t; Infinity if impossible. */
  private pathCost(w: WorldView, f: number, segs: Seg[], m: number, x: number, t: number, x2: number): number {
    if (m === t) return Math.abs(x - x2);
    const dir: 1 | -1 = t > m ? 1 : -1;
    let cost = 0;
    let cx = x;
    for (let i = m; i !== t; i += dir) {
      const k = this.edgeKind(w, f, segs, i, dir);
      if (!k) return Infinity;
      const s = segs[i]!;
      const E = dir > 0 ? (s.b + 1) * TILE : s.a * TILE;
      cost += Math.abs(E - cx) + (k === 'jump' ? 60 : 170);
      const nx = segs[i + dir]!;
      cx = dir > 0 ? nx.a * TILE + 8 : (nx.b + 1) * TILE - 8;
    }
    return cost + Math.abs(x2 - cx);
  }

  private makeZone(w: WorldView, f: number, px: number, noise: number, lookahead = true): Zone | null {
    if (f >= TOTAL_FLOORS) return null;
    const R = (f + 1) * FLOOR_SPACING;
    const segs = this.segments(w, f);
    const m = this.segAt(segs, px);
    const cloudsAbove = this.cloudOn(w, f + 1);
    const cloudHere = this.cloudOn(w, f);
    const onC = m < 0 && cloudHere.some((c) => px + HALF > c.x && px - HALF < c.x + c.w);
    const cands: { z: Zone; cost: number }[] = [];
    const consider = (lo: number, hi: number, col: number, smash: boolean, extra: number): void => {
      // pick the standable sample closest (by path cost) to me
      let bz: Zone | null = null;
      let bc = Infinity;
      for (let x = Math.max(lo, 22); x <= Math.min(hi, WORLD_MAX_X) + 0.01; x += 2) {
        const t = this.segAt(segs, x, 3.5);
        let cost: number;
        if (t < 0) {
          // over a hole that a cloud floats in: we can stand there only while the cloud is under us
          const h = this.holeIndex(segs, x);
          if (h < 0 || !cloudHere.length) continue;
          const lEdge = (segs[h]!.b + 1) * TILE;
          const rEdge = segs[h + 1]!.a * TILE;
          if (x < lEdge + 6 || x > rEdge - 6) continue;
          if (onC) cost = Math.abs(x - px) + 20;
          else {
            cost = Infinity;
            for (const nb of [h, h + 1]) {
              const ex = nb === h ? lEdge - 4 : rEdge + 4;
              const from0 = m < 0 ? this.nearestSeg(segs, px) : m;
              if (from0 < 0) continue;
              const pc = this.pathCost(w, f, segs, from0, m < 0 ? segs[from0]!.a * TILE : px, nb, ex);
              cost = Math.min(cost, pc + 170 + Math.abs(x - (nb === h ? lEdge : rEdge)) * 0.4);
            }
          }
          cost += noise * (this.rnd(col + Math.floor(x)) - 0.5);
        } else {
          const from = m < 0 ? this.nearestSeg(segs, px) : m;
          if (from < 0) continue;
          cost = this.pathCost(w, f, segs, from, m < 0 ? segs[from]!.a * TILE : px, t, x) + extra + noise * (this.rnd(col + Math.floor(x)) - 0.5);
        }
        if (cost < bc) {
          bc = cost;
          bz = { f, lo, hi, col, smash, aim: x };
        }
      }
      if (bz && bc < Infinity) cands.push({ z: bz, cost: bc });
    };
    let c = 1;
    while (c <= LAST_COL) {
      const k = w.cell(c, R);
      if (k === 'empty') {
        const c0 = c;
        while (c <= LAST_COL && w.cell(c, R) === 'empty') c++;
        const c1 = c - 1;
        const wd = c1 - c0 + 1;
        const ledgeL = c0 - 1 >= 1 && solid(w.cell(c0 - 1, R));
        const ledgeR = c1 + 1 <= LAST_COL && solid(w.cell(c1 + 1, R));
        if (wd === 1) {
          consider(c0 * TILE + 1, c0 * TILE + 15, c0, false, 0);
        } else {
          const cloudy = cloudsAbove.length > 0;
          for (let x = c0 * TILE + 1; x <= (c1 + 1) * TILE - 1; x += 3) {
            // how far we must drift sideways after rising past the row to land on a ledge
            let drift = Infinity;
            if (ledgeL) drift = Math.min(drift, x - (c0 * TILE + 5));
            if (ledgeR) drift = Math.min(drift, (c1 + 1) * TILE - 5 - x);
            let extra = 0;
            if (drift === Infinity) {
              if (!cloudy) continue;
              extra = 40;
            } else if (drift > 48) continue;
            else extra = 3 * Math.max(0, drift - 12);
            consider(Math.max(c0 * TILE + 1, x - 3), Math.min((c1 + 1) * TILE - 1, x + 3), c0, false, extra);
          }
        }
      } else if (breakable(k)) {
        const c0 = c;
        while (c <= LAST_COL && breakable(w.cell(c, R))) c++;
        for (let cc = c0; cc < c; cc++) consider(cc * TILE - 1, cc * TILE + 17, cc, true, 45);
      } else c++;
    }
    cands.sort((a, b) => a.cost - b.cost);
    if (!lookahead || this.escape > 0) {
      if (!cands.length) return null;
      return cands[(lookahead ? this.escape : 0) % Math.min(cands.length, 6)]!.z;
    }
    // prefer an opening whose landing spot on the next floor can still reach the one above it
    for (let i = 0; i < Math.min(cands.length, 8); i++) {
      const z = cands[i]!.z;
      const landX = this.ledgeTarget(w, R, f + 1, (z.lo + z.hi) / 2);
      if (landX === null || f + 1 >= TOTAL_FLOORS - 1) return z;
      const segs2 = this.segments(w, f + 1);
      if (this.segAt(segs2, landX, 0) < 0) return z; // lands on a cloud: can't tell
      if (this.makeZone(w, f + 1, landX, 0, false)) return z;
    }
    return cands.length ? cands[0]!.z : null;
  }

  /** Index i of the gap between segs[i] and segs[i+1] that contains x, or -1. */
  private holeIndex(segs: Seg[], x: number): number {
    for (let i = 0; i + 1 < segs.length; i++) {
      if (x >= (segs[i]!.b + 1) * TILE - 6 && x <= segs[i + 1]!.a * TILE + 6) return i;
    }
    return -1;
  }

  private nearestSeg(segs: Seg[], x: number): number {
    let bi = -1;
    let bd = Infinity;
    for (let i = 0; i < segs.length; i++) {
      const s = segs[i]!;
      const d = Math.max(s.a * TILE - x, x - (s.b + 1) * TILE, 0);
      if (d < bd) { bd = d; bi = i; }
    }
    return bi;
  }

  // ---- control helpers --------------------------------------------------------------------

  /** Left/right to come to rest at `target` (predicts the stopping distance). */
  private steer(x: number, vx: number, target: number, grounded: boolean, tol = 1.2): -1 | 0 | 1 {
    const a = DECEL * (grounded ? 1 : AIR);
    const xr = x + (vx * Math.abs(vx)) / (2 * a);
    const err = target - xr;
    if (err > tol) return 1;
    if (err < -tol) return -1;
    return 0;
  }

  private seen(id: string, tMs: number): number {
    let t = this.firstSeen.get(id);
    if (t === undefined) {
      t = tMs;
      this.firstSeen.set(id, t);
      if (this.firstSeen.size > 400) {
        for (const k of this.firstSeen.keys()) { this.firstSeen.delete(k); break; }
      }
    }
    return tMs - t;
  }

  private reaction(): number {
    return (1 - this.skill) * 450;
  }

  // ---- main -------------------------------------------------------------------------------

  next(w: WorldView): InputState {
    const out = this.decide(w);
    // jumping is edge-triggered by the sim: release for one tick on the ground
    if (out.jump && this.lastJump && w.player.grounded) out.jump = false;
    this.lastJump = out.jump;
    return out;
  }

  private decide(w: WorldView): InputState {
    if (w.seed !== this.seed || w.tMs < this.lastT) this.reset(w.seed);
    this.lastT = w.tMs;
    this.n++;
    const p = w.player;
    const inp: InputState = { left: false, right: false, jump: false, swing: false, down: false };
    let dirIn: -1 | 0 | 1 = 0;

    const stunned = p.anim === 'hurt';
    if (p.grounded) {
      const row = Math.round(p.y / TILE) - 1;
      if (row >= 0 && row % FLOOR_SPACING === 0) {
        const nf = row / FLOOR_SPACING;
        if (nf !== this.f) { this.f = nf; this.zone = null; }
      }
      if (this.air !== 'none') {
        this.air = 'none';
        this.aimErr = (this.rnd(77) * 2 - 1) * (AIM_BASE + AIM_SLOPE * (1 - this.skill));
      }
    }
    const f = this.f;
    if (f > this.bestF) { this.bestF = f; this.stuckSince = this.n; this.escape = 0; }

    // ---- hazards (shared by ground and air) ----
    let dodge: -1 | 0 | 1 = 0;
    let swing = false;
    const react = this.reaction();
    for (const ic of w.iciclesIn(p.y - 20, p.y + 120)) {
      if (ic.state !== 'fall' && ic.state !== 'shake') continue;
      const dx = ic.x - p.x;
      if (ic.y < p.y + 6) continue;
      const age = this.seen(`i${ic.id}${ic.state}`, w.tMs);
      if (age < react) continue;
      if (ic.state === 'fall' && Math.abs(dx) < 22 && ic.y < p.y + 90) {
        if (Math.abs(dx) < 14 && dx * p.facing > 0 && dx * p.facing < 16 && ic.y < p.y + 55) swing = true;
        else if (Math.abs(dx) < 12) dodge = dx > 0 ? -1 : 1;
      } else if (ic.state === 'shake' && Math.abs(dx) < 10 && p.grounded && ic.stateT > 0.35) {
        dodge = dx > 0 ? -1 : 1;
      }
    }
    let gullDanger = false;
    for (const e of w.enemiesIn(p.y - 40, p.y + 120)) {
      if (!e.alive) continue;
      const dx = e.x - p.x;
      const ahead = dx * p.facing;
      const sameLevel = e.y + e.h > p.y + 2 && e.y < p.y + PH - 2;
      if (e.kind === 'gull') {
        // gulls fly ~30px above the floor: they hurt only when we jump into them
        if (Math.abs(e.y - (p.y + 30)) < 40 && Math.abs(dx) < 70 && Math.abs(dx + e.facing * 20) < 40) gullDanger = true;
        if (!p.grounded && sameLevel && ahead > 0 && ahead < 28) swing = true;
        continue;
      }
      if (!sameLevel && !(Math.abs(e.y - p.y) < 14)) continue;
      if (ahead > 0 && ahead < 32 && this.seen(`e${e.id}`, w.tMs) >= react) swing = true;
    }
    if (swing && !this.prevSwing && !stunned) inp.swing = true;
    this.prevSwing = inp.swing;

    if (this.pause > 0 && p.grounded) {
      // never stand around on a belt: it would carry us off the ledge
      const under = w.cell(Math.floor(p.x / TILE), Math.round(p.y / TILE) - 1);
      if (under === 'conveyorL' || under === 'conveyorR') this.pause = 0;
    }
    if (this.pause > 0) {
      this.pause--;
      if (p.grounded && dodge === 0) return inp;
    }

    // ---- airborne ----
    if (!p.grounded) {
      this.airControl(w, inp, dodge);
      return inp;
    }

    // ---- grounded ----
    const segs = this.segments(w, f);
    let m = this.segAt(segs, p.x);
    const clouds = this.cloudOn(w, f);
    const onCloud = m < 0 && clouds.some((c) => p.x + HALF > c.x && p.x - HALF < c.x + c.w);

    if (!this.zone || this.zone.f !== f) {
      const noise = (1 - this.skill) * 180;
      this.zone = this.makeZone(w, f, p.x, noise);
      // a person needs a moment to read each new screen before committing to a route
      if (this.zone && this.lookedAt !== f) {
        const fresh = f > this.maxLooked ? 1 : 0.25; // known ground needs less reading
        this.pause = Math.floor(60 * fresh * this.lookScale * (LOOK_BASE + LOOK_SLOPE * (1 - this.skill)) * (0.5 + this.rnd(1)));
        this.maxLooked = Math.max(this.maxLooked, f);
        this.lookedAt = f;
      }
    }
    const z = this.zone;
    if (z && z.smash && w.cell(z.col, (f + 1) * FLOOR_SPACING) === 'empty') z.smash = false;

    // no new height for a long while: try a different opening next time (rotates through the candidates)
    if (this.n - this.stuckSince > 60 * 22) {
      this.escape++;
      this.stuckSince = this.n;
      this.zone = null;
    }

    if (!z || (m < 0 && !onCloud)) {
      this.fallbackWalk(w, segs, m, p, inp);
      return inp;
    }

    // pickups on this floor, if cheap to get
    let pickupX: number | null = null;
    if (!onCloud && m >= 0 && this.skill > 0.3) {
      const y = topY(f);
      for (const k of w.pickupsIn(y - 2, y + 14)) {
        if (k.taken || this.pickupSkip.has(k.id)) continue;
        if (this.rnd(k.id + 1000) > 0.35 + 0.65 * this.skill) { this.pickupSkip.add(k.id); continue; }
        const near = Math.abs(k.x - p.x) < 52 && this.segAt(segs, k.x) === m;
        if (near && (pickupX === null || Math.abs(k.x - p.x) < Math.abs(pickupX - p.x))) pickupX = k.x;
      }
    }

    const tSeg = this.segAt(segs, z.aim, 3.5);
    const hIdx = tSeg < 0 ? this.holeIndex(segs, z.aim) : -1;
    const viaCloud = tSeg < 0 && hIdx >= 0;
    let tEff = tSeg;
    if (viaCloud) {
      const lEdge = (segs[hIdx]!.b + 1) * TILE;
      const rEdge = segs[hIdx + 1]!.a * TILE;
      tEff = z.aim - lEdge < rEdge - z.aim ? hIdx : hIdx + 1;
    }
    const inZone = p.x >= z.lo - 1 && p.x <= z.hi + 1;
    const target = Math.min(z.hi - 1.5, Math.max(z.lo + 1.5, z.aim));
    const seg0 = m >= 0 ? segs[m]! : null;
    const aimed = Math.min(WORLD_MAX_X, Math.max(HALF + TILE, seg0 ? Math.min((seg0.b + 1) * TILE + 3.6, Math.max(seg0.a * TILE - 3.6, target + this.aimErr)) : target));
    if (onCloud) {
      const c = clouds.find((cl) => p.x + HALF > cl.x && p.x - HALF < cl.x + cl.w)!;
      if (viaCloud && c.x + c.w > (segs[hIdx]!.b + 1) * TILE && c.x < segs[hIdx + 1]!.a * TILE) {
        // the goal is above this cloud's hole: stand under it and jump
        if (inZone && !gullDanger) {
          this.startPass(inp, z);
          return inp;
        }
        const want = Math.min(c.x + c.w - 5, Math.max(c.x + 5, target));
        dirIn = this.steer(p.x, p.vx, want, true, 1.5);
      } else {
        dirIn = this.cloudRide(segs, clouds, p.x, z.aim);
      }
    } else if (pickupX !== null && this.pause <= 0) {
      dirIn = this.steer(p.x, p.vx, pickupX, true, 2);
      if (dirIn === 0 && Math.abs(p.x - pickupX) > 8) dirIn = sgn(pickupX - p.x);
    } else if (tEff === m && !viaCloud) {
      // same segment: walk to where we believe the opening is, and jump
      const sure = Math.abs(p.x - aimed) < 2.5;
      if (sure && !gullDanger && (z.smash ? Math.abs(p.vx) < 35 : Math.abs(p.vx) < 80 || z.hi - z.lo > 8)) {
        this.startPass(inp, z);
        return inp;
      }
      dirIn = this.steer(p.x, p.vx, aimed, true, 1.5);
      if (dirIn === 0 && !sure) dirIn = sgn(aimed - p.x);
      if (gullDanger && sure) dirIn = 0;
    } else if (tEff === m && viaCloud) {
      // right next to the hole the goal floats over: step onto the cloud when it arrives
      const dir: 1 | -1 = m === hIdx ? 1 : -1;
      const s = segs[m]!;
      const E = dir > 0 ? (s.b + 1) * TILE : s.a * TILE;
      const near = clouds.some((c) =>
        dir > 0 ? c.x <= E + 5 && c.x + c.w > E + 8 : c.x + c.w >= E - 5 && c.x < E - 8);
      if (near) dirIn = dir;
      else dirIn = this.steer(p.x, p.vx, E - dir * 3, true, 1);
    } else if (tEff >= 0) {
      const dir: 1 | -1 = tEff > m ? 1 : -1;
      const kind = this.edgeKind(w, f, segs, m, dir);
      const s = segs[m]!;
      const E = dir > 0 ? (s.b + 1) * TILE : s.a * TILE;
      if (kind === 'cloud') {
        const near = clouds.some((c) =>
          dir > 0 ? c.x <= E + 5 && c.x + c.w > E + 8 : c.x + c.w >= E - 5 && c.x < E - 8);
        const stopAt = E - dir * 3;
        if (near) dirIn = dir;
        else dirIn = this.steer(p.x, p.vx, stopAt, true, 1) as -1 | 0 | 1;
      } else if (kind === 'jump') {
        const jitter = (this.rnd(5) - 0.5) * (1 - this.skill) * 16;
        const off = 2 + jitter;
        const reach = dir > 0 ? p.x >= E + off : p.x <= E - off;
        dirIn = dir;
        if (reach && !gullDanger) {
          inp.jump = true;
          this.air = 'gap';
          this.airDir = dir;
          this.airHold = this.edgeHold(w, f, segs, m, dir);
          this.airTicks = 1;
        }
      } else {
        // can't get across: drop through the nearest gap and try again lower
        this.fallbackWalk(w, segs, m, p, inp);
        return inp;
      }
    } else {
      this.fallbackWalk(w, segs, m, p, inp);
      return inp;
    }

    if (dodge !== 0 && p.grounded) dirIn = dodge;
    inp.left = dirIn < 0;
    inp.right = dirIn > 0;
    return inp;
  }

  private cloudRide(segs: Seg[], clouds: { x: number; w: number }[], x: number, aim: number): -1 | 0 | 1 {
    const c = clouds.find((cl) => x + HALF > cl.x && x - HALF < cl.x + cl.w);
    if (!c) return 0;
    const dir: 1 | -1 = aim >= x ? 1 : -1;
    // find the gap this cloud floats in
    let g0 = 0;
    let g1 = COLS * TILE;
    for (let i = 0; i < segs.length; i++) {
      const s = segs[i]!;
      if ((s.b + 1) * TILE <= x) g0 = Math.max(g0, (s.b + 1) * TILE);
      if (s.a * TILE >= x) g1 = Math.min(g1, s.a * TILE);
    }
    const far = dir > 0 ? g1 : g0;
    const cedge = dir > 0 ? c.x + c.w : c.x;
    if (Math.abs(far - cedge) <= 8) return dir;
    // stand on the far side of the cloud and wait
    const want = dir > 0 ? c.x + c.w - 7 : c.x + 7;
    return this.steer(x, 0, want, true, 2);
  }

  private startPass(inp: InputState, z: Zone): void {
    inp.jump = true;
    this.air = 'pass';
    this.airZone = z;
  }

  private fallbackWalk(w: WorldView, segs: Seg[], m: number, p: WorldView['player'], inp: InputState): void {
    // walk off the nearest edge of the current segment (drops one floor), or nudge along if floor 0
    if (this.f === 0 && m >= 0) {
      const s = segs[m]!;
      const mid = ((s.a + s.b + 1) / 2) * TILE;
      inp.right = p.x < mid;
      inp.left = !inp.right;
      inp.jump = this.n % 50 < 25;
      this.air = 'gap';
      this.airHold = Infinity;
      this.airTicks = 0;
      return;
    }
    let dir: -1 | 1 = this.dropDir;
    if (m >= 0) {
      const s = segs[m]!;
      const dl = p.x - s.a * TILE;
      const dr = (s.b + 1) * TILE - p.x;
      dir = dl < dr ? -1 : 1;
      if (s.a <= 1 && dl < dr) dir = 1;
      if (s.b >= LAST_COL && dr <= dl) dir = -1;
      if (s.a <= 1 && s.b >= LAST_COL) dir = this.dropDir;
    }
    inp.left = dir < 0;
    inp.right = dir > 0;
    this.air = 'fall';
    void w;
  }

  private airControl(w: WorldView, inp: InputState, dodge: -1 | 0 | 1): void {
    const p = w.player;
    const z = this.airZone;
    if (this.air === 'gap') {
      // hold the direction and the jump key until the apex
      inp.jump = p.vy > 0 && this.airTicks++ < this.airHold;
      inp.left = this.airDir < 0;
      inp.right = this.airDir > 0;
      return;
    }
    if (this.air === 'pass' && z) {
      const R = (z.f + 1) * FLOOR_SPACING;
      const rowTop = (R + 1) * TILE;
      inp.jump = p.vy > 0 || p.y < rowTop - 24;
      if (p.y < rowTop - 1) {
        // still in the shaft: lean toward the ledge we will land on, staying inside the hole
        const [sl, sh] = this.shaftBounds(w, R, p.x, z);
        const tgt = this.ledgeTarget(w, R, z.f + 1, p.x);
        let want = (sl + sh) / 2;
        if (tgt !== null && Math.abs(tgt - p.x) > 4) want = tgt > p.x ? sh : sl;
        const d = this.steer(p.x, p.vx, want, false, 1.5);
        inp.left = d < 0;
        inp.right = d > 0;
      } else {
        // above the row: drift onto the nearest ledge or cloud
        const tgt = this.ledgeTarget(w, R, z.f + 1, p.x);
        if (tgt !== null && Math.abs(tgt - p.x) > 1) {
          inp.left = tgt < p.x;
          inp.right = tgt > p.x;
        }
      }
      return;
    }
    // falling / knocked about: try to land on something sensible
    if (dodge !== 0) {
      inp.left = dodge < 0;
      inp.right = dodge > 0;
    }
  }

  /** x bounds (player centre) of the open run in row R that contains x. */
  private shaftBounds(w: WorldView, R: number, x: number, z: Zone): [number, number] {
    let c = Math.floor(x / TILE);
    if (w.cell(c, R) !== 'empty') c = Math.floor((z.lo + z.hi) / 2 / TILE);
    if (w.cell(c, R) !== 'empty') return [z.lo, z.hi];
    let c0 = c;
    let c1 = c;
    while (c0 - 1 >= 1 && w.cell(c0 - 1, R) === 'empty') c0--;
    while (c1 + 1 <= LAST_COL && w.cell(c1 + 1, R) === 'empty') c1++;
    return [c0 * TILE + 6.5, (c1 + 1) * TILE - 6.5];
  }

  /** x of the nearest landing spot on floor `nf` (row R): a solid cell edge or a cloud. */
  private ledgeTarget(w: WorldView, R: number, nf: number, x: number): number | null {
    let best: number | null = null;
    let bd = Infinity;
    for (let c = 1; c <= LAST_COL; c++) {
      if (!solid(w.cell(c, R))) continue;
      const lo = c * TILE;
      const hi = lo + TILE;
      // aim for a point just inside this cell
      const kind = w.cell(c, R);
      // a belt that carries us back into the hole is a bad place to land
      const toward = (kind === 'conveyorR' && lo + TILE / 2 < x) || (kind === 'conveyorL' && lo + TILE / 2 > x);
      const px = Math.min(hi - 5, Math.max(lo + 5, x));
      const d = Math.abs(px - x) + (toward ? 40 : 0);
      if (d < bd) { bd = d; best = px; }
    }
    for (const c of this.cloudOn(w, nf)) {
      const px = Math.min(c.x + c.w - 4, Math.max(c.x + 4, x));
      const d = Math.abs(px - x) * 1.2;
      if (d < bd) { bd = d; best = px; }
    }
    return best;
  }
}
