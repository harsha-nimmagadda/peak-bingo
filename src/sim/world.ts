import {
  COLS,
  CURSE_MS,
  DT,
  FLOOR_SPACING,
  NO_INPUT,
  STEP_HZ,
  TILE,
  TOTAL_FLOORS,
  WORLD_W,
  type CellKind,
  type CloudView,
  type CurseKind,
  type EnemyKind,
  type EnemyView,
  type FloorInfo,
  type IcicleView,
  type InputState,
  type PickupKind,
  type PickupView,
  type PlayerView,
  type SimEvent,
  type TickInfo,
  type WorldApi,
  type WorldOptions,
} from './types';
import {
  K,
  KINDS,
  ROWS,
  floorInfo as towerFloorInfo,
  generateTower,
  type CloudSpawn,
  type EnemySpawn,
  type IcicleSpawn,
  type PickupSpawn,
  type Tower,
} from './tower';

// ---- tuned constants ----
export const RUN = 95;
const ACCEL = 1100;
const DECEL = 1400;
const AIR_CTRL = 0.7;
const JUMP_V = 400; // apex = v^2 / (2 g) ~ 84 px
const CORNER_SLIP = 6; // px of head overlap forgiven when jumping past a block edge
const G_UP = 950;
const G_DOWN = 1200;
const MAX_FALL = 440;
const JUMP_CUT_V = 130;
const COYOTE_MS = 80;
const BUFFER_MS = 100;
const PW = 12;
const PH = 20;
const HALF = PW / 2;
const CONVEYOR_V = 40;
const SLUSH_MUL = 0.55;
const SWING_MS = 250;
const SWING_REACH = 14;
const HURT_STUN_MS = 600;
const HURT_INVULN_MS = 1500;
const CHAIN_MS = 1500;
const DT_MS = 1000 / STEP_HZ;

const solidIdx = (k: number): boolean => k !== K.empty;
const sgn = (v: number): number => (v > 0 ? 1 : v < 0 ? -1 : 0);
function approach(v: number, target: number, step: number): number {
  if (v < target) return Math.min(target, v + step);
  return Math.max(target, v - step);
}

class Enemy implements EnemyView {
  id: number;
  kind: EnemyKind;
  x: number;
  y: number;
  w = 12;
  h = 10;
  facing: -1 | 1;
  alive = true;
  animT = 0;
  scale = 1;
  active = false;
  dead = false;
  vx = 0;
  vy = 0;
  age = 0;
  timer: number;
  koT = 0;
  side = 0;
  sideCool = 0;
  constructor(readonly sp: EnemySpawn) {
    this.id = sp.id;
    this.kind = sp.kind;
    this.x = sp.x;
    this.y = sp.y;
    this.facing = sp.dir;
    this.timer = sp.delay;
    if (sp.kind === 'mite') {
      this.active = true;
    } else {
      this.w = sp.kind === 'gull' ? 16 : 14;
    }
    if (sp.kind === 'roller') this.h = 14;
  }
  reset(): void {
    this.active = true;
    this.alive = true;
    this.age = 0;
    this.koT = 0;
    this.vx = this.vy = 0;
    this.scale = 1;
    this.side = 0;
    if (this.kind === 'gull') {
      this.x = this.facing > 0 ? -12 : WORLD_W + 12;
      this.y = this.sp.y;
    } else {
      this.x = this.sp.x;
      this.y = this.sp.y;
      this.facing = this.sp.dir;
      this.w = this.h = 14;
    }
  }
}

class Icicle implements IcicleView {
  id: number;
  x: number;
  y: number;
  state: IcicleView['state'] = 'hang';
  stateT = 0;
  hidden = false;
  vy = 0;
  respawnT = 0;
  constructor(readonly sp: IcicleSpawn) {
    this.id = sp.id;
    this.x = sp.x;
    this.y = sp.tipY;
  }
}

class Cloud implements CloudView {
  id: number;
  x: number;
  y: number;
  w: number;
  dx = 0;
  constructor(readonly sp: CloudSpawn) {
    this.id = sp.id;
    this.y = sp.y;
    this.w = sp.w;
    this.x = this.pos(0);
  }
  pos(tSec: number): number {
    const L = this.sp.x1 - this.sp.x0 - this.sp.w;
    let s = (this.sp.phase + this.sp.speed * tSec) % (2 * L);
    if (s > L) s = 2 * L - s;
    return this.sp.x0 + s;
  }
}

class Pickup implements PickupView {
  id: number;
  kind: PickupKind;
  x: number;
  y: number;
  taken = false;
  constructor(sp: PickupSpawn) {
    this.id = sp.id;
    this.kind = sp.kind;
    this.x = sp.x;
    this.y = sp.y;
  }
}

/** Deterministic sine (parabola + correction, max error ~0.001): only + - * / floor abs, identical on every JS engine. */
function dsin(x: number): number {
  const TWO_PI = 6.283185307179586;
  x -= TWO_PI * Math.floor((x + Math.PI) / TWO_PI);
  let y = 1.2732395447351628 * x - 0.4052847345693511 * x * Math.abs(x);
  y = 0.225 * (y * Math.abs(y) - y) + y;
  return y;
}

export class World implements WorldApi {
  readonly seed: number;
  tMs = 0;
  score = 0;
  hasCurseCharge = false;
  cameraY = 120;
  readonly player: PlayerView;

  private tower: Tower;
  private grid: Uint8Array;
  private ticks = 0;
  private enemies: Enemy[];
  private icicles: Icicle[][] = [];
  private clouds: Cloud[][] = [];
  private pickups: Pickup[][] = [];
  private broken: [number, number, CellKind][] = [];

  private grounded = true;
  private groundKind: CellKind | 'cloud' | null = 'rock';
  private rideCloud: Cloud | null = null;
  private curFloor = 0;
  private best = 0;
  private takeoffFloor = 0;
  private airMs = 0;
  private coyote = 0;
  private jumpBuf = 0;
  private jumping = false;
  private prevJump = false;
  private prevSwing = false;
  private swingMs = 0;
  private swingHit = new Set<unknown>();
  private stunMs = 0;
  private invulnMs = 0;
  private dropMs = 0;
  private wallCd = 0;
  private hurtCount = 0;
  private airHurt = false;
  private chain = 0;
  private lastSmashMs = -1e9;
  private cheering = false;
  private curses: { kind: CurseKind; msLeft: number }[] = [];
  private rideKind: 'cloud' | 'conv' | null = null;
  private rideMs = 0;
  private camps = new Set<number>();
  private summited = false;
  private still = true;
  private lastAnim: PlayerView['anim'] = 'idle';

  constructor(opts: WorldOptions) {
    this.seed = opts.seed;
    this.tower = generateTower(opts.seed);
    this.grid = this.tower.grid.slice();
    for (let i = 0; i <= TOTAL_FLOORS; i++) {
      this.icicles.push([]);
      this.clouds.push([]);
      this.pickups.push([]);
    }
    for (const s of this.tower.icicles) this.icicles[s.floor]!.push(new Icicle(s));
    for (const s of this.tower.clouds) this.clouds[s.floor]!.push(new Cloud(s));
    for (const s of this.tower.pickups) this.pickups[s.floor]!.push(new Pickup(s));
    this.enemies = this.tower.enemies.map((s) => new Enemy(s));
    this.player = {
      x: WORLD_W / 2, y: TILE, vx: 0, vy: 0, w: PW, h: PH, facing: 1, grounded: true,
      anim: 'idle', animT: 0, invulnMs: 0, curses: this.curses,
    };
    this.cameraY = Math.max(120, this.player.y + 40);
  }

  // ---------- WorldView ----------
  cell(col: number, row: number): CellKind {
    if (col < 0 || col >= COLS) return 'wall';
    if (row < 0 || row >= ROWS) return 'empty';
    return KINDS[this.grid[row * COLS + col]!]!;
  }
  floorInfo(n: number): FloorInfo {
    return towerFloorInfo(n);
  }
  private idx(col: number, row: number): number {
    if (col < 0 || col >= COLS) return K.wall;
    if (row < 0 || row >= ROWS) return K.empty;
    return this.grid[row * COLS + col]!;
  }
  private frange(yMin: number, yMax: number): [number, number] {
    return [
      Math.max(0, Math.floor(yMin / (TILE * FLOOR_SPACING)) - 1),
      Math.min(TOTAL_FLOORS, Math.floor(yMax / (TILE * FLOOR_SPACING)) + 1),
    ];
  }
  enemiesIn(yMin: number, yMax: number): readonly EnemyView[] {
    const out: EnemyView[] = [];
    for (const e of this.enemies) if (e.active && e.y + e.h >= yMin && e.y <= yMax) out.push(e);
    return out;
  }
  iciclesIn(yMin: number, yMax: number): readonly IcicleView[] {
    const out: IcicleView[] = [];
    const [a, b] = this.frange(yMin, yMax);
    for (let f = a; f <= b; f++) for (const i of this.icicles[f]!) if (!i.hidden && i.y >= yMin - 10 && i.y <= yMax) out.push(i);
    return out;
  }
  cloudsIn(yMin: number, yMax: number): readonly CloudView[] {
    const out: CloudView[] = [];
    const [a, b] = this.frange(yMin, yMax);
    for (let f = a; f <= b; f++) for (const c of this.clouds[f]!) if (c.y >= yMin - 8 && c.y <= yMax) out.push(c);
    return out;
  }
  pickupsIn(yMin: number, yMax: number): readonly PickupView[] {
    const out: PickupView[] = [];
    const [a, b] = this.frange(yMin, yMax);
    for (let f = a; f <= b; f++) for (const p of this.pickups[f]!) if (p.y + 12 >= yMin && p.y <= yMax) out.push(p);
    return out;
  }
  takeBroken(): [number, number, CellKind][] {
    const b = this.broken;
    this.broken = [];
    return b;
  }

  // ---------- WorldApi ----------
  tick(): TickInfo {
    return {
      t: this.tMs,
      floor: this.curFloor,
      best: this.best,
      grounded: this.grounded,
      ground: this.grounded ? this.groundKind : null,
      still: this.still,
      hurtCount: this.hurtCount,
      score: this.score,
      curses: this.curses.map((c) => c.kind),
    };
  }
  applyCurse(kind: CurseKind): void {
    const c = this.curses.find((x) => x.kind === kind);
    if (c) c.msLeft = CURSE_MS[kind];
    else this.curses.push({ kind, msLeft: CURSE_MS[kind] });
  }
  useCurseCharge(): boolean {
    if (!this.hasCurseCharge) return false;
    this.hasCurseCharge = false;
    return true;
  }
  setCheer(on: boolean): void {
    this.cheering = on;
  }
  private hasCurse(k: CurseKind): boolean {
    return this.curses.some((c) => c.kind === k);
  }

  // ---------- step ----------
  step(raw: InputState): SimEvent[] {
    const ev: SimEvent[] = [];
    const p = this.player;
    this.ticks++;
    this.tMs = this.ticks * DT_MS;

    for (const f of this.clouds) {
      for (const c of f) {
        const nx = c.pos(this.ticks * DT);
        c.dx = nx - c.x;
        c.x = nx;
      }
    }

    const inp = this.cheering ? NO_INPUT : raw;
    this.still = Math.abs(p.vx) < 1 && !raw.left && !raw.right && !raw.jump;
    const flip = this.hasCurse('flip');
    const L = flip ? inp.right : inp.left;
    const R = flip ? inp.left : inp.right;

    // timers
    this.invulnMs = Math.max(0, this.invulnMs - DT_MS);
    this.stunMs = Math.max(0, this.stunMs - DT_MS);
    this.swingMs = Math.max(0, this.swingMs - DT_MS);
    this.dropMs = Math.max(0, this.dropMs - DT_MS);
    this.wallCd = Math.max(0, this.wallCd - DT_MS);
    this.jumpBuf = Math.max(0, this.jumpBuf - DT_MS);
    if (!this.grounded) this.coyote = Math.max(0, this.coyote - DT_MS);
    for (const c of this.curses) c.msLeft -= DT_MS;
    if (this.curses.some((c) => c.msLeft <= 0)) {
      const keep = this.curses.filter((c) => c.msLeft > 0);
      this.curses.length = 0;
      for (const c of keep) this.curses.push(c);
    }
    const stunned = this.stunMs > 0;

    const jumpPressed = inp.jump && !this.prevJump;
    const swingPressed = inp.swing && !this.prevSwing;
    this.prevJump = inp.jump;
    this.prevSwing = inp.swing;
    if (jumpPressed) this.jumpBuf = BUFFER_MS;
    if (swingPressed && !stunned && this.swingMs <= 0) {
      this.swingMs = SWING_MS;
      this.swingHit.clear();
    }

    // horizontal control
    const dir = stunned ? 0 : (R ? 1 : 0) - (L ? 1 : 0);
    if (dir !== 0) p.facing = dir as 1 | -1;
    const slow = this.grounded && this.groundKind === 'slush' ? SLUSH_MUL : 1;
    const target = dir * RUN * slow;
    let rate: number;
    if (stunned) rate = DECEL * 0.3;
    else if (dir !== 0) rate = sgn(p.vx) === -dir ? ACCEL * 1.6 : ACCEL;
    else rate = DECEL;
    if (!this.grounded) rate *= AIR_CTRL;
    else if (this.hasCurse('slick')) rate *= 0.15;
    p.vx = approach(p.vx, target, rate * DT);

    // jump
    if (!stunned && this.jumpBuf > 0 && (this.grounded || this.coyote > 0)) {
      p.vy = JUMP_V * (this.hasCurse('heavy') ? 0.8 : 1);
      this.leaveGround(ev);
      this.coyote = 0;
      this.jumpBuf = 0;
      this.jumping = true;
      ev.push({ k: 'jump' });
    } else if (this.grounded && !stunned && inp.down && this.groundKind === 'cloud') {
      this.dropMs = 250;
      this.leaveGround(ev);
      this.coyote = 0;
      p.vy = -30;
    }
    // gravity / variable jump
    if (this.jumping && (!inp.jump || stunned) && p.vy > JUMP_CUT_V) {
      p.vy = JUMP_CUT_V;
      this.jumping = false;
    }
    p.vy -= (p.vy > 0 ? G_UP : G_DOWN) * DT;
    if (p.vy < -MAX_FALL) p.vy = -MAX_FALL;
    if (p.vy <= 0) this.jumping = false;

    // carry
    let carry = 0;
    if (this.grounded) {
      if (this.groundKind === 'conveyorL') carry = -CONVEYOR_V * DT;
      else if (this.groundKind === 'conveyorR') carry = CONVEYOR_V * DT;
      else if (this.groundKind === 'cloud' && this.rideCloud) carry = this.rideCloud.dx;
    }
    this.moveX(p.vx * DT, dir, ev);
    // belts and clouds carry us without cancelling our own speed (so you can still walk off a belt that pushes you into a wall)
    if (carry !== 0) this.moveX(carry, 0, ev, true);
    this.moveY(ev);
    p.grounded = this.grounded;

    // ride tracking
    const rk: 'cloud' | 'conv' | null = !this.grounded
      ? null
      : this.groundKind === 'cloud'
        ? 'cloud'
        : this.groundKind === 'conveyorL' || this.groundKind === 'conveyorR'
          ? 'conv'
          : null;
    if (rk !== this.rideKind) {
      if (this.rideKind && this.rideMs > 0) {
        ev.push(this.rideKind === 'cloud' ? { k: 'cloudRide', ms: this.rideMs } : { k: 'conveyorRide', ms: this.rideMs });
      }
      this.rideKind = rk;
      this.rideMs = 0;
    }
    if (rk) this.rideMs += DT_MS;
    if (!this.grounded) this.airMs += DT_MS;

    // swing
    if (this.swingMs > 0) this.doSwing(ev);

    this.updateEnemies(ev);
    this.updateIcicles(ev);
    this.collectPickups(ev);

    // anim
    let anim: PlayerView['anim'];
    if (this.cheering) anim = 'cheer';
    else if (this.stunMs > 0) anim = 'hurt';
    else if (this.swingMs > 0) anim = 'swing';
    else if (!this.grounded) anim = p.vy > 0 ? 'jump' : 'fall';
    else if (Math.abs(p.vx) > 10) anim = 'run';
    else anim = 'idle';
    if (anim !== this.lastAnim) {
      this.lastAnim = anim;
      p.animT = 0;
    } else p.animT += DT;
    p.anim = anim;
    p.invulnMs = this.invulnMs;

    const camT = Math.max(120, p.y + 40);
    this.cameraY += (camT - this.cameraY) * 0.12;
    return ev;
  }

  private leaveGround(_ev: SimEvent[]): void {
    if (!this.grounded) return;
    this.grounded = false;
    this.takeoffFloor = this.curFloor;
    this.airMs = 0;
    this.airHurt = false;
    this.rideCloud = null;
  }

  private moveX(dx: number, dir: number, _ev: SimEvent[], carried = false): void {
    const p = this.player;
    if (dx === 0) return;
    const rMin = Math.floor(p.y / TILE);
    const rMax = Math.ceil((p.y + PH) / TILE) - 1;
    let nx = p.x + dx;
    let hit = -1;
    if (dx > 0) {
      const c = Math.ceil((nx + HALF) / TILE) - 1;
      if (c * TILE >= p.x + HALF - 1e-4) {
        for (let r = rMin; r <= rMax; r++) {
          const k = this.idx(c, r);
          if (solidIdx(k)) { hit = k; break; }
        }
        if (hit >= 0) nx = c * TILE - HALF;
      }
    } else {
      const c = Math.floor((nx - HALF) / TILE);
      if ((c + 1) * TILE <= p.x - HALF + 1e-4) {
        for (let r = rMin; r <= rMax; r++) {
          const k = this.idx(c, r);
          if (solidIdx(k)) { hit = k; break; }
        }
        if (hit >= 0) nx = (c + 1) * TILE + HALF;
      }
    }
    p.x = nx;
    if (hit >= 0 && !carried) {
      if (hit === K.wall && dir === sgn(dx) && Math.abs(p.vx) >= RUN * 0.9 && this.wallCd <= 0) {
        this.wallCd = 500;
        this.pendingWallBonk = true;
      }
      p.vx = 0;
    }
  }
  private pendingWallBonk = false;

  private moveY(ev: SimEvent[]): void {
    const p = this.player;
    if (this.pendingWallBonk) {
      this.pendingWallBonk = false;
      ev.push({ k: 'wallBonk' });
    }
    const oldY = p.y;
    const ny = oldY + p.vy * DT;
    const cMin = Math.floor((p.x - HALF) / TILE);
    const cMax = Math.ceil((p.x + HALF) / TILE) - 1;
    if (p.vy > 0) {
      const oldTop = oldY + PH;
      const newTop = ny + PH;
      let hit = -1;
      for (let r = Math.ceil((oldTop - 1e-6) / TILE); r * TILE < newTop && hit < 0; r++) {
        for (let c = cMin; c <= cMax; c++) if (solidIdx(this.idx(c, r))) { hit = r; break; }
      }
      this.leaveGround(ev);
      if (hit >= 0 && cMax > cMin) {
        // Corner correction: if only an edge of the head clips a block, slide past it instead of bonking.
        const lSolid = solidIdx(this.idx(cMin, hit));
        const rSolid = solidIdx(this.idx(cMax, hit));
        if (lSolid !== rSolid) {
          const overlap = lSolid ? (cMin + 1) * TILE - (p.x - HALF) : p.x + HALF - cMax * TILE;
          if (overlap <= CORNER_SLIP) {
            p.x += lSolid ? overlap + 1e-3 : -overlap - 1e-3;
            p.y = ny;
            return;
          }
        }
      }
      if (hit >= 0) {
        p.y = hit * TILE - PH;
        p.vy = 0;
        this.jumping = false;
        for (let c = cMin; c <= cMax; c++) {
          const k = this.idx(c, hit);
          if (k === K.ice || k === K.slush) this.smash(c, hit, k, ev);
        }
      } else p.y = ny;
      return;
    }
    // falling / standing
    let surf = -Infinity;
    for (let r = Math.floor((oldY + 1e-4) / TILE) - 1; r >= 0 && (r + 1) * TILE > ny; r--) {
      let found = false;
      for (let c = cMin; c <= cMax; c++) if (solidIdx(this.idx(c, r))) { found = true; break; }
      if (found) { surf = (r + 1) * TILE; break; }
    }
    let cloud: Cloud | null = null;
    if (this.dropMs <= 0) {
      const f0 = Math.max(0, Math.floor((oldY - TILE) / (TILE * FLOOR_SPACING)));
      for (let f = f0; f <= Math.min(TOTAL_FLOORS, f0 + 1); f++) {
        for (const c of this.clouds[f]!) {
          if (c.x < p.x + HALF && c.x + c.w > p.x - HALF && oldY >= c.y - 1e-4 && ny <= c.y && c.y > surf) {
            cloud = c;
            surf = c.y;
          }
        }
      }
    }
    if (surf > -Infinity) {
      p.y = surf;
      p.vy = 0;
      this.jumping = false;
      this.coyote = COYOTE_MS;
      this.rideCloud = cloud;
      this.groundKind = cloud ? 'cloud' : this.kindUnder(surf);
      const wasAir = !this.grounded;
      this.grounded = true;
      if (wasAir) this.onLanded(surf, cloud, ev);
    } else {
      p.y = ny;
      this.leaveGround(ev);
    }
  }

  private kindUnder(surf: number): CellKind {
    const r = Math.round(surf / TILE) - 1;
    const p = this.player;
    const cc = Math.floor(p.x / TILE);
    let k = this.idx(cc, r);
    if (k === K.empty) {
      const a = this.idx(Math.floor((p.x - HALF) / TILE), r);
      k = a !== K.empty ? a : this.idx(Math.ceil((p.x + HALF) / TILE) - 1, r);
    }
    return KINDS[k]!;
  }

  private onLanded(surf: number, cloud: Cloud | null, ev: SimEvent[]): void {
    const row = Math.round(surf / TILE) - 1;
    const f = cloud ? cloud.sp.floor : Math.floor(row / FLOOR_SPACING);
    ev.push({ k: 'land', on: this.groundKind as CellKind | 'cloud', airMs: this.airMs });
    if (f !== this.curFloor) {
      this.curFloor = f;
      const isNew = f > this.best;
      if (isNew) this.best = f;
      ev.push({ k: 'floor', floor: f, best: this.best });
      if (isNew) {
        ev.push({ k: 'newBest', floor: f });
        this.score += 20;
      }
      if (f > 0 && f < TOTAL_FLOORS && f % 10 === 0 && !this.camps.has(f)) {
        this.camps.add(f);
        ev.push({ k: 'camp', floor: f });
      }
      if (f === TOTAL_FLOORS && !this.summited) {
        this.summited = true;
        ev.push({ k: 'summit' });
      }
    }
    const d = this.takeoffFloor - f;
    if (d >= 1) ev.push({ k: 'drop', floors: d });
  }

  private smash(col: number, row: number, k: number, ev: SimEvent[]): void {
    this.grid[row * COLS + col] = K.empty;
    this.broken.push([col, row, KINDS[k]!]);
    this.chain = this.tMs - this.lastSmashMs <= CHAIN_MS && this.chain > 0 ? this.chain + 1 : 1;
    this.lastSmashMs = this.tMs;
    this.score += 10 * this.chain;
    ev.push({ k: 'smash', cell: k === K.ice ? 'ice' : 'slush', chain: this.chain });
  }

  // ---------- combat ----------
  private doSwing(ev: SimEvent[]): void {
    const p = this.player;
    const x0 = p.facing > 0 ? p.x + HALF - 2 : p.x - HALF - SWING_REACH;
    const x1 = x0 + SWING_REACH + 2;
    const y0 = p.y + 2;
    const y1 = p.y + PH - 2;
    for (const e of this.enemies) {
      if (!e.active || !e.alive || this.swingHit.has(e)) continue;
      if (e.x + e.w / 2 > x0 && e.x - e.w / 2 < x1 && e.y + e.h > y0 && e.y < y1) {
        this.swingHit.add(e);
        e.alive = false;
        e.vx = p.facing * 90;
        e.vy = 220;
        e.koT = 0;
        this.score += 50;
        ev.push({ k: 'enemyBonk', enemy: e.kind });
      }
    }
    const f = this.curFloor;
    for (let ff = Math.max(0, f - 1); ff <= Math.min(TOTAL_FLOORS, f + 2); ff++) {
      for (const i of this.icicles[ff]!) {
        if (i.hidden || i.state === 'shatter') continue;
        if (i.x + 3 > x0 && i.x - 3 < x1 && i.y + 10 > y0 && i.y < y1) {
          this.shatter(i, 'swing', ev);
        }
      }
    }
  }

  private shatter(i: Icicle, how: 'swing' | 'ground', ev: SimEvent[]): void {
    i.state = 'shatter';
    i.stateT = 0;
    ev.push({ k: 'icicleBreak', how });
  }

  private hurt(by: EnemyKind | 'icicle', srcX: number, ev: SimEvent[]): void {
    if (this.invulnMs > 0 || this.cheering) return;
    const p = this.player;
    p.vx = (p.x >= srcX ? 1 : -1) * 130;
    p.vy = 170;
    this.leaveGround(ev);
    this.stunMs = HURT_STUN_MS;
    this.invulnMs = HURT_INVULN_MS;
    this.hurtCount++;
    this.chain = 0;
    this.swingMs = 0;
    this.airHurt = true;
    this.jumping = false;
    ev.push({ k: 'hurt', by });
  }

  // ---------- entities ----------
  private solidAtPoint(x: number, y: number): boolean {
    return solidIdx(this.idx(Math.floor(x / TILE), Math.floor(y / TILE)));
  }
  private fall(e: Enemy, dt: number): void {
    e.vy -= G_DOWN * dt;
    if (e.vy < -MAX_FALL) e.vy = -MAX_FALL;
    const ny = e.y + e.vy * dt;
    const c = Math.floor(e.x / TILE);
    for (let r = Math.floor((e.y + 1e-4) / TILE) - 1; r >= 0 && (r + 1) * TILE > ny; r--) {
      if (solidIdx(this.idx(c, r))) {
        e.y = (r + 1) * TILE;
        e.vy = 0;
        return;
      }
    }
    e.y = ny;
  }

  private updateEnemies(ev: SimEvent[]): void {
    const p = this.player;
    for (const e of this.enemies) {
      if (!e.active) {
        if (e.dead) continue;
        e.timer -= DT;
        if (e.timer <= 0) e.reset();
        continue;
      }
      e.animT += DT;
      if (!e.alive) {
        e.vy -= G_DOWN * DT;
        e.x += e.vx * DT;
        e.y += e.vy * DT;
        e.koT += DT;
        if (e.koT > 1.2) {
          e.active = false;
          if (e.kind === 'mite') e.dead = true;
          else e.timer = e.kind === 'roller' ? 6 : 8;
        }
        continue;
      }
      if (e.kind === 'mite') this.updateMite(e);
      else if (e.kind === 'roller') this.updateRoller(e);
      else this.updateGull(e);
      if (!e.active) continue;

      // player interaction
      if (Math.abs(e.y - p.y) > 70) { e.side = 0; continue; }
      const hw = e.w / 2;
      const overlap =
        p.x + HALF - 1 > e.x - hw && p.x - HALF + 1 < e.x + hw && p.y + PH - 1 > e.y && p.y + 1 < e.y + e.h;
      if (overlap) this.hurt(e.kind, e.x, ev);
      e.sideCool = Math.max(0, e.sideCool - DT);
      if (Math.abs(p.x - e.x) < 40) {
        const s = Math.abs(p.x - e.x) < 0.01 ? e.side : sgn(p.x - e.x);
        if (e.side !== 0 && s !== e.side && !this.grounded && !this.airHurt && p.y >= e.y + e.h - 2 && e.sideCool <= 0 && !overlap) {
          ev.push({ k: 'enemyJumpOver', enemy: e.kind });
          e.sideCool = 1;
        }
        e.side = s;
      } else e.side = 0;
    }
  }

  private updateMite(e: Enemy): void {
    const supported = this.solidAtPoint(e.x, e.y - 0.01);
    if (!supported) {
      this.fall(e, DT);
      return;
    }
    e.vy = 0;
    const nx = e.x + e.facing * e.sp.speed * DT;
    const lead = nx + e.facing * (e.w / 2);
    if (this.solidAtPoint(lead, e.y + 1) || !this.solidAtPoint(lead, e.y - 0.01)) {
      e.facing = (-e.facing) as 1 | -1;
    } else e.x = nx;
  }

  private updateRoller(e: Enemy): void {
    e.age += DT;
    if (e.age >= 30 || e.y < 0) {
      e.active = false;
      e.timer = 6;
      return;
    }
    e.scale = 1 + e.age / 30;
    e.w = e.h = 14 * e.scale;
    const supported = this.solidAtPoint(e.x, e.y - 0.01);
    if (!supported) this.fall(e, DT);
    else e.vy = 0;
    const nx = e.x + e.facing * e.sp.speed * DT * (supported ? 1 : 0.4);
    const lead = nx + e.facing * (e.w / 2);
    if (this.solidAtPoint(lead, e.y + 1)) e.facing = (-e.facing) as 1 | -1;
    else e.x = nx;
  }

  private updateGull(e: Enemy): void {
    e.age += DT;
    e.x += e.facing * e.sp.speed * DT;
    e.y = e.sp.y + dsin(e.age * 2.8 + e.sp.phase) * 10;
    if (e.x < -14 || e.x > WORLD_W + 14) {
      e.active = false;
      e.timer = 1.5 + (e.sp.delay % 2);
      e.facing = (-e.facing) as 1 | -1;
    }
  }

  private updateIcicles(ev: SimEvent[]): void {
    const p = this.player;
    const f0 = Math.max(0, this.curFloor - 3);
    const f1 = Math.min(TOTAL_FLOORS, this.curFloor + 4);
    // hidden / shattering icicles anywhere keep ticking; only the near ones are scanned for triggers
    for (let f = 0; f <= TOTAL_FLOORS; f++) {
      const near = f >= f0 && f <= f1;
      for (const i of this.icicles[f]!) {
        if (i.hidden) {
          i.respawnT -= DT;
          if (i.respawnT <= 0 && solidIdx(this.idx(i.sp.col, i.sp.row))) {
            i.hidden = false;
            i.state = 'hang';
            i.y = i.sp.tipY;
            i.stateT = 0;
            i.vy = 0;
          }
          continue;
        }
        if (i.state === 'hang') {
          if (!near) continue;
          if (!solidIdx(this.idx(i.sp.col, i.sp.row))) {
            this.shatter(i, 'ground', ev);
            continue;
          }
          if (Math.abs(p.x - i.x) <= 24 && p.y < i.y && p.y > i.y - 100) {
            i.state = 'shake';
            i.stateT = 0;
          }
        } else if (i.state === 'shake') {
          i.stateT += DT;
          if (i.stateT >= 0.6) {
            i.state = 'fall';
            i.stateT = 0;
            i.vy = 0;
            ev.push({ k: 'icicleFall' });
          }
        } else if (i.state === 'fall') {
          i.stateT += DT;
          i.vy -= G_UP * DT;
          i.y += i.vy * DT;
          if (
            Math.abs(p.x - i.x) < HALF + 3 && p.y < i.y + 10 && p.y + PH > i.y &&
            this.invulnMs <= 0
          ) {
            this.hurt('icicle', i.x, ev);
            this.shatter(i, 'ground', ev);
          } else if (i.y <= i.sp.groundY) {
            i.y = i.sp.groundY;
            this.shatter(i, 'ground', ev);
          }
        } else if (i.state === 'shatter') {
          i.stateT += DT;
          if (i.stateT >= 0.35) {
            i.hidden = true;
            i.respawnT = 8;
          }
        }
      }
    }
  }

  private collectPickups(ev: SimEvent[]): void {
    const p = this.player;
    const f0 = Math.max(0, this.curFloor - 1);
    const f1 = Math.min(TOTAL_FLOORS, this.curFloor + 2);
    for (let f = f0; f <= f1; f++) {
      for (const k of this.pickups[f]!) {
        if (k.taken) continue;
        if (Math.abs(p.x - k.x) < HALF + 6 && p.y < k.y + 12 && p.y + PH > k.y) {
          k.taken = true;
          if (k.kind === 'berry') this.score += 30;
          else if (k.kind === 'pepper') this.score += 50;
          else if (k.kind === 'gem') this.score += 200;
          else this.hasCurseCharge = true;
          ev.push({ k: 'pickup', kind: k.kind });
        }
      }
    }
  }
}
