/**
 * Challenge catalog. Every challenge is measurable from SimEvents / TickInfo only.
 * Time-based targets are expressed in SECONDS (progress is fractional seconds).
 */
import type { SimEvent, TickInfo } from '../sim/types';
import type { ChallengeCategory, ChallengeDef, Difficulty, Tracker } from './types';

interface State {
  v: number; // monotonically non-decreasing progress
  aux: number;
  aux2: number;
}
interface Handlers {
  e?: (e: SimEvent, s: State) => void;
  t?: (i: TickInfo, s: State) => void;
}

function build(target: number, h: Handlers): Tracker {
  const s: State = { v: 0, aux: 0, aux2: 0 };
  return {
    onEvent(e) {
      if (s.v < target && h.e) h.e(e, s);
    },
    onTick(i) {
      if (s.v < target && h.t) h.t(i, s);
    },
    progress: () => Math.min(target, s.v),
  };
}

const up = (s: State, v: number): void => {
  if (v > s.v) s.v = v;
};

/** Highest floor reached. */
const reachFloor = (n: number): Tracker =>
  build(n, {
    e: (e, s) => {
      if (e.k === 'floor') up(s, e.best);
      else if (e.k === 'newBest') up(s, e.floor);
      else if (e.k === 'summit') up(s, 100);
    },
    t: (i, s) => up(s, i.best),
  });

const reachCamps = (n: number): Tracker =>
  build(n, {
    e: (e, s) => {
      if (e.k === 'camp') up(s, Math.floor(e.floor / 10));
    },
    t: (i, s) => up(s, Math.floor(i.best / 10)),
  });

const countEvents = (target: number, match: (e: SimEvent) => boolean): Tracker =>
  build(target, {
    e: (e, s) => {
      if (match(e)) s.v += 1;
    },
  });

const smashCount = (target: number, slushOnly: boolean): Tracker =>
  countEvents(target, (e) => e.k === 'smash' && (!slushOnly || e.cell === 'slush'));

const chain = (n: number): Tracker =>
  build(n, {
    e: (e, s) => {
      if (e.k === 'smash') up(s, e.chain);
    },
  });

const rideSeconds = (target: number, kind: 'cloudRide' | 'conveyorRide'): Tracker =>
  build(target, {
    e: (e, s) => {
      if (e.k === kind) s.v += e.ms / 1000;
    },
  });

/** Floors of best-floor gain since the last time the player got hurt. */
const unhurtStreak = (n: number): Tracker =>
  build(n, {
    e: (e, s) => {
      // aux = current best, aux2 = best at last hurt
      if (e.k === 'hurt') s.aux2 = s.aux;
      else if (e.k === 'newBest') {
        if (e.floor > s.aux) s.aux = e.floor;
        up(s, s.aux - s.aux2);
      } else if (e.k === 'floor') {
        if (e.best > s.aux) s.aux = e.best;
        up(s, s.aux - s.aux2);
      }
    },
    t: (i, s) => {
      if (i.best > s.aux) s.aux = i.best;
      up(s, s.aux - s.aux2);
    },
  });

const stillOnHigh = (seconds: number, minFloor: number): Tracker =>
  build(seconds, {
    t: (i, s) => {
      // aux = last t (-1 = none), aux2 = accumulated ms
      const last = s.aux;
      s.aux = i.t + 1; // +1 so 0 means "unset"
      const ok = i.still && i.grounded && i.floor >= minFloor;
      if (!ok || last === 0) {
        s.aux2 = 0;
        return;
      }
      s.aux2 += Math.max(0, Math.min(200, i.t + 1 - last));
      up(s, s.aux2 / 1000);
    },
  });

const scoreAtLeast = (n: number): Tracker =>
  build(n, {
    t: (i, s) => up(s, i.score),
  });

interface Spec {
  def: ChallengeDef;
  make: () => Tracker;
  /** Lowest floor at which a simulated rival may plausibly complete this. */
  minFloor: number;
}

const SPECS: Spec[] = [];

function add(
  id: string,
  text: string,
  hint: string,
  icon: string,
  category: ChallengeCategory,
  difficulty: Difficulty,
  target: number,
  minFloor: number,
  make: () => Tracker,
  excludes?: string[],
): void {
  const def: ChallengeDef = { id, text, hint, icon, category, difficulty, target };
  if (excludes && excludes.length) def.excludes = excludes;
  SPECS.push({ def, make, minFloor });
}

// ---- climb -----------------------------------------------------------------------------------
add('floor-10', 'Reach floor 10', 'Climb to floor 10.', 'arrow-up', 'climb', 1, 10, 10, () => reachFloor(10), ['camp-1', 'floor-15']);
add('camp-1', 'Reach the first camp', 'Reach the camp flag on floor 10.', 'flag', 'climb', 1, 1, 10, () => reachCamps(1), ['floor-15']);
add('floor-15', 'Reach floor 15', 'Climb to floor 15.', 'arrow-up', 'climb', 1, 15, 15, () => reachFloor(15), ['floor-20', 'camp-2']);
add('floor-20', 'Reach floor 20', 'Climb to floor 20.', 'arrow-up', 'climb', 2, 20, 20, () => reachFloor(20), ['camp-2', 'floor-25']);
add('camp-2', 'Reach the second camp', 'Reach the camp flag on floor 20.', 'flag', 'climb', 2, 2, 20, () => reachCamps(2), ['floor-25']);
add('floor-25', 'Reach floor 25', 'Climb to floor 25.', 'arrow-up', 'climb', 2, 25, 25, () => reachFloor(25), ['floor-35']);
add('floor-35', 'Reach floor 35', 'Climb to floor 35. Strong climbers only.', 'arrow-up', 'climb', 3, 35, 35, () => reachFloor(35), ['floor-50']);
add('floor-50', 'Reach floor 50', 'Climb to floor 50: halfway up the mountain.', 'star', 'climb', 3, 50, 50, () => reachFloor(50), ['summit']);
add('summit', 'Reach the summit!', 'Climb all 100 floors.', 'flag', 'climb', 3, 100, 100, () => reachFloor(100));

// ---- smash -----------------------------------------------------------------------------------
add('smash-8', 'Smash 8 ice blocks', 'Bump ice or slush from below 8 times.', 'ice', 'smash', 1, 8, 5, () => smashCount(8, false), ['smash-20', 'smash-35']);
add('smash-20', 'Smash 20 ice blocks', 'Bump ice or slush from below 20 times.', 'ice', 'smash', 2, 20, 12, () => smashCount(20, false), ['smash-35']);
add('smash-35', 'Smash 35 ice blocks', 'Bump ice or slush from below 35 times.', 'ice', 'smash', 3, 35, 25, () => smashCount(35, false));
add('chain-3', 'Smash chain of 3', 'Smash 3 blocks, each within 1.5 s of the last, without getting hurt.', 'ice', 'smash', 2, 3, 8, () => chain(3), ['chain-5']);
add('chain-5', 'Smash chain of 5', 'Smash 5 blocks, each within 1.5 s of the last, without getting hurt.', 'snow', 'smash', 3, 5, 20, () => chain(5));
add('slush-5', 'Smash 5 slush', 'Break 5 slush blocks from below.', 'snow', 'smash', 2, 5, 10, () => smashCount(5, true));

// ---- combat ----------------------------------------------------------------------------------
add('bonk-mite-1', 'Bonk a Frostmite', 'Knock out a Frostmite with your axe.', 'axe', 'combat', 1, 1, 4, () => countEvents(1, (e) => e.k === 'enemyBonk' && e.enemy === 'mite'), ['bonk-mite-3']);
add('bonk-mite-3', 'Bonk 3 Frostmites', 'Knock out 3 Frostmites with your axe.', 'axe', 'combat', 2, 3, 12, () => countEvents(3, (e) => e.k === 'enemyBonk' && e.enemy === 'mite'));
add('bonk-roller-1', 'Bonk a Snowroller', 'Knock out a Snowroller with your axe.', 'axe', 'combat', 2, 1, 15, () => countEvents(1, (e) => e.k === 'enemyBonk' && e.enemy === 'roller'));
add('bonk-gull-1', 'Bonk a Gale gull', 'Swat a flying Gale gull with your axe.', 'bird', 'combat', 3, 1, 25, () => countEvents(1, (e) => e.k === 'enemyBonk' && e.enemy === 'gull'));
add('bonk-any-6', 'Bonk 6 enemies', 'Knock out any 6 enemies with your axe.', 'axe', 'combat', 3, 6, 20, () => countEvents(6, (e) => e.k === 'enemyBonk'), ['bonk-mite-3']);
add('jumpover-1', 'Hop over an enemy', 'Jump clean over any enemy.', 'boot', 'combat', 1, 1, 4, () => countEvents(1, (e) => e.k === 'enemyJumpOver'), ['jumpover-3']);
add('jumpover-3', 'Jump over 3 enemies', 'Jump clean over 3 enemies.', 'boot', 'combat', 2, 3, 12, () => countEvents(3, (e) => e.k === 'enemyJumpOver'));
add('jumpover-gull', 'Leap over a Gale gull', 'Jump clean over a Gale gull.', 'bird', 'combat', 2, 1, 20, () => countEvents(1, (e) => e.k === 'enemyJumpOver' && e.enemy === 'gull'));
add('icicle-2', 'Shatter 2 icicles (axe)', 'Break 2 icicles with your axe before they land.', 'axe', 'combat', 2, 2, 8, () => countEvents(2, (e) => e.k === 'icicleBreak' && e.how === 'swing'), ['icicle-4']);
add('icicle-4', 'Shatter 4 icicles (axe)', 'Break 4 icicles with your axe before they land.', 'axe', 'combat', 3, 4, 20, () => countEvents(4, (e) => e.k === 'icicleBreak' && e.how === 'swing'));

// ---- move ------------------------------------------------------------------------------------
add('jumps-30', 'Jump 30 times', 'Jump 30 times.', 'boot', 'move', 1, 30, 5, () => countEvents(30, (e) => e.k === 'jump'), ['jumps-60']);
add('jumps-60', 'Jump 60 times', 'Jump 60 times.', 'boot', 'move', 2, 60, 12, () => countEvents(60, (e) => e.k === 'jump'));
add('wall-3', 'Bonk a wall 3 times', 'Run into the side wall at full speed 3 times.', 'skull', 'move', 1, 3, 3, () => countEvents(3, (e) => e.k === 'wallBonk'), ['wall-6']);
add('wall-6', 'Bonk a wall 6 times', 'Run into the side wall at full speed 6 times.', 'skull', 'move', 2, 6, 10, () => countEvents(6, (e) => e.k === 'wallBonk'));
add('airtime', 'Stay airborne 1.2 s', 'Land after being in the air for at least 1.2 seconds.', 'arrow-down', 'move', 2, 1, 8, () => countEvents(1, (e) => e.k === 'land' && e.airMs >= 1200));
add('still-5', 'Stand still 5 s (fl 15+)', 'Stand perfectly still for 5 seconds on floor 15 or higher.', 'clock', 'move', 2, 5, 15, () => stillOnHigh(5, 15));
add('drop-3', 'Fall 3+ floors at once', 'Land 3 or more floors below where you fell from.', 'arrow-down', 'move', 1, 1, 6, () => countEvents(1, (e) => e.k === 'drop' && e.floors >= 3), ['drop-5']);
add('drop-5', 'Fall 5+ floors at once', 'Land 5 or more floors below where you fell from.', 'arrow-down', 'move', 3, 1, 20, () => countEvents(1, (e) => e.k === 'drop' && e.floors >= 5));
add('cloud-4', 'Ride clouds for 4 s', 'Stand on moving clouds for 4 seconds in total.', 'cloud', 'move', 2, 4, 12, () => rideSeconds(4, 'cloudRide'), ['cloud-10']);
add('cloud-10', 'Ride clouds for 10 s', 'Stand on moving clouds for 10 seconds in total.', 'cloud', 'move', 3, 10, 25, () => rideSeconds(10, 'cloudRide'));
add('conveyor-3', 'Ride conveyors for 3 s', 'Stand on conveyor belts for 3 seconds in total.', 'arrow-up', 'move', 1, 3, 6, () => rideSeconds(3, 'conveyorRide'), ['conveyor-8', 'conveyor-15']);
add('conveyor-8', 'Ride conveyors for 8 s', 'Stand on conveyor belts for 8 seconds in total.', 'arrow-up', 'move', 2, 8, 14, () => rideSeconds(8, 'conveyorRide'), ['conveyor-15']);
add('conveyor-15', 'Ride conveyors for 15 s', 'Stand on conveyor belts for 15 seconds in total.', 'arrow-up', 'move', 3, 15, 28, () => rideSeconds(15, 'conveyorRide'));

// ---- risk ------------------------------------------------------------------------------------
add('streak-10', 'Climb 10 floors unhurt', 'Gain 10 new best floors without getting hurt.', 'heart', 'risk', 2, 10, 10, () => unhurtStreak(10), ['streak-20', 'hurt-3']);
add('streak-20', 'Climb 20 floors unhurt', 'Gain 20 new best floors without getting hurt.', 'heart', 'risk', 3, 20, 20, () => unhurtStreak(20), ['hurt-3']);
add('hurt-3', 'Get hurt 3 times', 'A silly one: get hit 3 times.', 'skull', 'risk', 1, 3, 6, () => countEvents(3, (e) => e.k === 'hurt'));
add('hurt-icicle', 'Get hit by an icicle', 'A silly one: let an icicle land on you.', 'ice', 'risk', 2, 1, 8, () => countEvents(1, (e) => e.k === 'hurt' && e.by === 'icicle'));
add('hurt-gull', 'Get hit by a Gale gull', 'A silly one: let a gull knock you about.', 'bird', 'risk', 2, 1, 20, () => countEvents(1, (e) => e.k === 'hurt' && e.by === 'gull'));

// ---- collect ---------------------------------------------------------------------------------
add('berry-3', 'Eat 3 berries', 'Pick up 3 berries.', 'berry', 'collect', 1, 3, 4, () => countEvents(3, (e) => e.k === 'pickup' && e.kind === 'berry'), ['berry-6']);
add('berry-6', 'Eat 6 berries', 'Pick up 6 berries.', 'berry', 'collect', 2, 6, 10, () => countEvents(6, (e) => e.k === 'pickup' && e.kind === 'berry'));
add('pepper', 'Eat a fire pepper', 'Find and eat a pepper.', 'pepper', 'collect', 2, 1, 10, () => countEvents(1, (e) => e.k === 'pickup' && e.kind === 'pepper'));
add('gem', 'Grab a gem', 'Find and grab a gem.', 'gem', 'collect', 2, 1, 12, () => countEvents(1, (e) => e.k === 'pickup' && e.kind === 'gem'));
add('curse-scroll', 'Grab a curse scroll', 'Pick up a sealed curse scroll (camps have one).', 'skull', 'collect', 1, 1, 10, () => countEvents(1, (e) => e.k === 'pickup' && e.kind === 'curse'));
add('score-1500', 'Score 1500 points', 'Reach a score of 1500.', 'star', 'collect', 2, 1500, 20, () => scoreAtLeast(1500), ['score-3000']);
add('score-3000', 'Score 3000 points', 'Reach a score of 3000.', 'star', 'collect', 3, 3000, 35, () => scoreAtLeast(3000));

export const CATALOG: readonly ChallengeDef[] = SPECS.map((s) => s.def);

const BY_ID = new Map<string, Spec>(SPECS.map((s) => [s.def.id, s]));

export function getChallenge(id: string): ChallengeDef | undefined {
  return BY_ID.get(id)?.def;
}

/** Create a fresh tracker for a challenge. */
export function makeTracker(def: ChallengeDef): Tracker {
  const s = BY_ID.get(def.id);
  if (!s) throw new Error(`unknown challenge ${def.id}`);
  return s.make();
}

/** Lowest floor a simulated bot must have reached before it may complete this challenge. */
export function challengeMinFloor(id: string): number {
  return BY_ID.get(id)?.minFloor ?? 0;
}

/** True if a and b may not share a card (either direction). */
export function conflicts(a: ChallengeDef, b: ChallengeDef): boolean {
  return !!(a.excludes?.includes(b.id) || b.excludes?.includes(a.id));
}
