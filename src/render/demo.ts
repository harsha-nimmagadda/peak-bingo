import {
  CAMP_EVERY,
  COLS,
  FLOOR_SPACING,
  TILE,
  TOTAL_FLOORS,
  type CellKind,
  type CloudView,
  type EnemyView,
  type FloorInfo,
  type IcicleView,
  type PickupView,
  type WorldView,
} from '../sim/types';

function floorTop(n: number): number {
  return (n * FLOOR_SPACING + 1) * TILE;
}

export function makeDemoWorld(): WorldView {
  // Static floor rows mapped by grid row index (row = floor * FLOOR_SPACING)
  const floorRows = new Map<number, readonly CellKind[]>();

  const solid: CellKind[] = new Array(COLS).fill('rock');
  solid[0] = 'wall';
  solid[COLS - 1] = 'wall';
  floorRows.set(0, solid);

  // Floor 1 (row 4): rock, ice, slush, 3-tile gap
  floorRows.set(4, [
    'wall', 'rock', 'rock', 'ice', 'ice', 'ice', 'slush', 'slush', 'rock', 'rock',
    'empty', 'empty', 'empty', 'rock', 'ice', 'ice', 'rock', 'rock', 'rock', 'wall',
  ]);

  // Floor 2 (row 8): player floor with conveyorR, rock, ice
  floorRows.set(8, [
    'wall', 'rock', 'rock', 'rock', 'empty', 'empty', 'rock', 'rock', 'rock', 'ice',
    'ice', 'conveyorR', 'conveyorR', 'conveyorR', 'rock', 'rock', 'slush', 'slush', 'rock', 'wall',
  ]);

  // Floor 3 (row 12): conveyorL, ice, slush, gap
  floorRows.set(12, [
    'wall', 'rock', 'ice', 'ice', 'rock', 'conveyorL', 'conveyorL', 'conveyorL', 'empty', 'empty',
    'empty', 'rock', 'slush', 'slush', 'rock', 'ice', 'ice', 'rock', 'rock', 'wall',
  ]);

  // Floor 4 (row 16): mixed rock & ice
  floorRows.set(16, [
    'wall', 'rock', 'rock', 'empty', 'empty', 'ice', 'ice', 'rock', 'rock', 'rock',
    'slush', 'slush', 'rock', 'empty', 'empty', 'rock', 'ice', 'ice', 'rock', 'wall',
  ]);

  // Floor 10 (row 40): camp ledge
  floorRows.set(40, solid);

  const enemies: readonly EnemyView[] = [
    { id: 1, kind: 'mite', x: 112, y: floorTop(1), w: 12, h: 10, facing: 1, alive: true, animT: 0.4, scale: 1 },
    { id: 2, kind: 'gull', x: 192, y: floorTop(2) + 34, w: 16, h: 12, facing: -1, alive: true, animT: 0.25, scale: 1 },
    { id: 3, kind: 'roller', x: 224, y: floorTop(3), w: 14, h: 14, facing: -1, alive: true, animT: 0.6, scale: 1.35 },
  ];

  const icicles: readonly IcicleView[] = [
    { id: 1, x: 5 * TILE + 8, y: 8 * TILE - 15, state: 'hang', stateT: 0 },
    { id: 2, x: 15 * TILE + 8, y: 12 * TILE - 15, state: 'shake', stateT: 0.2 },
  ];

  const clouds: readonly CloudView[] = [
    { id: 1, x: 4 * TILE, y: floorTop(2) + 28, w: 40 },
    { id: 2, x: 10 * TILE + 8, y: floorTop(1) + 28, w: 44 },
  ];

  const pickups: readonly PickupView[] = [
    { id: 1, kind: 'berry', x: 56, y: floorTop(1) + 4, taken: false },
    { id: 2, kind: 'gem', x: 168, y: floorTop(2) + 4, taken: false },
    { id: 3, kind: 'pepper', x: 256, y: floorTop(2) + 4, taken: false },
    { id: 4, kind: 'curse', x: 64, y: floorTop(3) + 4, taken: false },
  ];

  const inRange = <T extends { y: number }>(items: readonly T[], yMin: number, yMax: number): T[] =>
    items.filter((it) => it.y >= yMin - 24 && it.y <= yMax + 24);

  return {
    seed: 42,
    tMs: 12500,
    score: 450,
    hasCurseCharge: true,
    cameraY: floorTop(2) + 12,
    player: {
      x: 120,
      y: floorTop(2),
      vx: 0,
      vy: 0,
      w: 12,
      h: 20,
      facing: 1,
      grounded: true,
      anim: 'idle',
      animT: 0,
      invulnMs: 0,
      curses: [],
    },
    cell(col: number, row: number): CellKind {
      if (col < 0 || col >= COLS) return 'wall';
      if (row < 0 || row > TOTAL_FLOORS * FLOOR_SPACING + 8) return 'empty';
      if (col === 0 || col === COLS - 1) return 'wall';
      const r = floorRows.get(row);
      return r ? r[col] : 'empty';
    },
    floorInfo(n: number): FloorInfo {
      const clamped = Math.max(0, Math.min(TOTAL_FLOORS, Math.floor(n)));
      const biome =
        clamped < 20 ? 0 : clamped < 40 ? 1 : clamped < 60 ? 2 : clamped < 80 ? 3 : 4;
      return {
        n: clamped,
        biome,
        camp: clamped > 0 && clamped % CAMP_EVERY === 0,
      };
    },
    enemiesIn: (yMin, yMax) => inRange(enemies, yMin, yMax),
    iciclesIn: (yMin, yMax) => inRange(icicles, yMin, yMax),
    cloudsIn: (yMin, yMax) => inRange(clouds, yMin, yMax),
    pickupsIn: (yMin, yMax) => inRange(pickups, yMin, yMax),
    takeBroken: () => [],
  };
}
