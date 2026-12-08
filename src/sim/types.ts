/**
 * SIM CONTRACT (owned by src/sim). Deterministic, fixed-step (60 Hz) vertical platformer.
 * Pure TypeScript: no DOM, no Date.now(), no Math.random() — only the seed and the inputs decide what happens,
 * so every player who uses the same seed climbs the identical mountain.
 *
 * Coordinates: logical pixels, x grows right, y grows UP (y = 0 is the base of the mountain).
 * The renderer flips y when drawing.
 */

export const TILE = 16;
/** Mountain width in tiles, including the 1-tile rock wall on each side. */
export const COLS = 20;
export const WORLD_W = COLS * TILE; // 320
/** A floor's block row sits every FLOOR_SPACING tiles. Floor n's walkable top is at y = (n * FLOOR_SPACING + 1) * TILE. */
export const FLOOR_SPACING = 4;
export const FLOOR_H = FLOOR_SPACING * TILE; // 64
/** Floors in a full mountain. Floor TOTAL_FLOORS is the summit. */
export const TOTAL_FLOORS = 100;
/** Every Nth floor is a camp: a solid ledge with a flag (checkpoint, safe, no enemies), and fruit. */
export const CAMP_EVERY = 10;
export const STEP_HZ = 60;
export const DT = 1 / STEP_HZ;

/** What a single cell of the tile grid holds. Floor 0 is a solid ground row. */
export type CellKind =
  | 'empty'
  | 'ice' // breakable from below with a head-bump, 1 hit; can be stood on
  | 'rock' // unbreakable; can be stood on
  | 'conveyorL' // unbreakable; can be stood on; carries the player left
  | 'conveyorR'
  | 'slush' // breakable like ice, but the player walks slowly on it
  | 'wall'; // side walls (column 0 and COLS-1), never breakable

export type EnemyKind =
  | 'mite' // "Frostmite": walks back and forth on a floor, turns at edges/gaps
  | 'gull' // "Gale gull": flies horizontally across the screen in a sine wave, ignores blocks
  | 'roller'; // "Snowroller": snowball that rolls along a floor and falls through gaps, growing

export type PickupKind = 'berry' | 'pepper' | 'gem' | 'curse'; // 'curse' = a sealed scroll that grants one curse charge

export type CurseKind = 'whiteout' | 'slick' | 'flip' | 'heavy';
/** How long each curse lasts, in ms. */
export const CURSE_MS: Record<CurseKind, number> = { whiteout: 5000, slick: 5000, flip: 3500, heavy: 4500 };

export interface InputState {
  left: boolean;
  right: boolean;
  /** Held this tick (variable jump height: releasing early cuts the jump). */
  jump: boolean;
  /** Swing the pick axe (hits enemies and icicles in front). Edge-triggered by the sim. */
  swing: boolean;
  /** Hold down to drop through a cloud platform. */
  down: boolean;
}

export const NO_INPUT: InputState = { left: false, right: false, jump: false, swing: false, down: false };

/** Things that happened during one step(). The bingo trackers count these. */
export type SimEvent =
  | { k: 'floor'; floor: number; best: number } // landed on floor `floor` (any landing that changes the current floor)
  | { k: 'newBest'; floor: number } // first time ever landing on this floor (the mountain's progress)
  | { k: 'jump' }
  | { k: 'land'; on: CellKind | 'cloud'; airMs: number }
  | { k: 'smash'; cell: 'ice' | 'slush'; chain: number } // chain = smash streak: 1 + number of smashes before it, each within 1.5 s of the previous one, with no hurt in between
  | { k: 'icicleFall' } // an icicle started to fall
  | { k: 'icicleBreak'; how: 'swing' | 'ground' } // swing = player shattered it with the axe
  | { k: 'enemyBonk'; enemy: EnemyKind } // knocked out an enemy with the axe
  | { k: 'enemyJumpOver'; enemy: EnemyKind } // cleared an enemy with a jump (passed directly over it, no contact)
  | { k: 'hurt'; by: EnemyKind | 'icicle' | 'whiteout' }
  | { k: 'pickup'; kind: PickupKind }
  | { k: 'camp'; floor: number } // reached a camp floor (first time)
  | { k: 'summit' } // reached floor TOTAL_FLOORS
  | { k: 'drop'; floors: number } // landed `floors` floors lower than where the fall started (>= 1)
  | { k: 'cloudRide'; ms: number } // emitted when leaving a cloud: how long the player stood on it
  | { k: 'conveyorRide'; ms: number } // emitted when leaving a conveyor
  | { k: 'wallBonk' }; // ran into a side wall at full speed

/** Per-step snapshot that bingo trackers may read (cheap, plain data). */
export interface TickInfo {
  /** Sim time in ms since the start. */
  t: number;
  floor: number;
  best: number;
  grounded: boolean;
  ground: CellKind | 'cloud' | null;
  /** |vx| < 1 px/s and no input held. */
  still: boolean;
  hurtCount: number;
  score: number;
  curses: CurseKind[]; // active curses on this player
}

export interface PlayerView {
  x: number; // centre x
  y: number; // feet y
  vx: number;
  vy: number;
  w: number; // hitbox width (12)
  h: number; // hitbox height (20)
  facing: -1 | 1;
  grounded: boolean;
  /** 'idle' | 'run' | 'jump' | 'fall' | 'swing' | 'hurt' | 'cheer' */
  anim: 'idle' | 'run' | 'jump' | 'fall' | 'swing' | 'hurt' | 'cheer';
  /** Seconds in the current anim (for frame selection). */
  animT: number;
  /** > 0 while invulnerable after a hit (blink). */
  invulnMs: number;
  curses: { kind: CurseKind; msLeft: number }[];
}

export interface EnemyView {
  id: number;
  kind: EnemyKind;
  x: number;
  y: number;
  w: number;
  h: number;
  facing: -1 | 1;
  /** 0..1, alive=1; >0 && <1 = knocked out / dying animation. */
  alive: boolean;
  animT: number;
  /** Rollers grow: 1..2 */
  scale: number;
}

export interface IcicleView {
  id: number;
  x: number;
  y: number; // tip y
  state: 'hang' | 'shake' | 'fall' | 'shatter';
  stateT: number;
}

export interface CloudView {
  id: number;
  x: number; // left
  y: number; // top surface
  w: number;
}

export interface PickupView {
  id: number;
  kind: PickupKind;
  x: number;
  y: number;
  taken: boolean;
}

export interface FloorInfo {
  n: number;
  /** Visual biome band for the renderer: 0 foothills, 1 pine, 2 glacier, 3 crystal caves, 4 summit storm. */
  biome: 0 | 1 | 2 | 3 | 4;
  camp: boolean;
}

/** Read-only view of the world for the renderer and HUD. Everything is in logical pixels, y up. */
export interface WorldView {
  readonly seed: number;
  readonly tMs: number;
  readonly player: PlayerView;
  /** Score: smashes, bonks, pickups, floors. */
  readonly score: number;
  readonly hasCurseCharge: boolean;
  /** Camera centre y the renderer should use (the sim smooths it; it never shows below y = 0). */
  readonly cameraY: number;
  /** Grid lookup. Out of range rows return 'empty', out of range cols return 'wall'. */
  cell(col: number, row: number): CellKind;
  /** Floor metadata for floor n (0..TOTAL_FLOORS). */
  floorInfo(n: number): FloorInfo;
  /** Only entities within [yMin, yMax] (pass the visible range plus a margin). */
  enemiesIn(yMin: number, yMax: number): readonly EnemyView[];
  iciclesIn(yMin: number, yMax: number): readonly IcicleView[];
  cloudsIn(yMin: number, yMax: number): readonly CloudView[];
  pickupsIn(yMin: number, yMax: number): readonly PickupView[];
  /** Cells broken since the last call (for debris particles): [col, row, kind]. Draining read. */
  takeBroken(): [number, number, CellKind][];
}

export interface WorldOptions {
  seed: number;
}

/**
 * The world. Implemented in src/sim/world.ts:
 *   export class World implements WorldView { constructor(opts: WorldOptions); step(input: InputState): SimEvent[]; tick(): TickInfo;
 *     applyCurse(kind: CurseKind): void; useCurseCharge(): boolean; }
 */
export interface WorldApi extends WorldView {
  step(input: InputState): SimEvent[];
  tick(): TickInfo;
  /** Another player cursed us. */
  applyCurse(kind: CurseKind): void;
  /** Spend the curse charge (picked up from a 'curse' pickup). Returns false if none. */
  useCurseCharge(): boolean;
  /** Celebrate (round over): freeze input, play 'cheer'. */
  setCheer(on: boolean): void;
}

/**
 * REPLAY (src/sim/replay.ts) — anti-cheat for big rooms. The sim is deterministic, so the host can re-run a
 * player's climb from their inputs and check their claims. Requirements on the sim: no Math.sin/cos/pow/exp
 * or anything else whose result may differ between JS engines (use tables / polynomials); only + - * / and
 * Math.floor/ceil/round/abs/min/max/sqrt (sqrt is IEEE-exact).
 *
 *   encodeInputs(inputs: InputState[]): string      // 5 bits per tick, run-length encoded, base64url. ~1-3 bytes/s typical.
 *   decodeInputs(data: string): InputState[] | null // null on malformed input (untrusted)
 *
 *   class InputRecorder { record(input: InputState): void; curse(kind: CurseKind): void /* applied at the current tick *\/;
 *     readonly tick: number; flush(): { from: number; data: string; curses: [number, CurseKind][] } | null }
 *
 *   class ReplayVerifier {
 *     constructor(seed: number, cardCells: string[]);           // cardCells = Card.cells (uses bingo trackers)
 *     addLog(from: number, data: string, curses: [number, CurseKind][]): boolean;  // false = gap/overlap/malformed
 *     advance(maxSteps: number): void;                          // run queued ticks (budgeted; call from a loop/worker)
 *     readonly tick: number;                                    // ticks replayed so far
 *     completedAt(cell: number): number | null;                 // tick at which the replayed tracker hit target
 *   }
 * Curses are applied in the replay at exactly the logged tick, before that tick's step. The player applies a
 * received curse by calling world.applyCurse AND recorder.curse at the same point in its loop.
 * A claim for `cell` at tick T is valid iff completedAt(cell) !== null && completedAt(cell) <= T + 2.
 */
