import { describe, expect, it } from 'vitest';
import { World } from '../src/sim';
import { Autopilot } from '../src/sim/autopilot';
import { CardProgress } from '../src/bingo/progress';
import { CATALOG } from '../src/bingo/catalog';
import { FREE_CELL } from '../src/bingo/types';
import { COLS, DT, FLOOR_SPACING, TOTAL_FLOORS } from '../src/sim/types';
import { gapCrossable, generateTower, openingCols } from '../src/sim/tower';

export interface RunStats {
  seed: number;
  best1: number;
  best3: number;
  best5: number;
  smashes: number;
  hurts: number;
  score: number;
  cloudSec: number;
  convSec: number;
  jumps: number;
  maxAir: number;
  drop2: number;
  drop3: number;
  maxChain: number;
  done: Map<string, number>; // challenge id -> seconds when completed
  doneFloor: Map<string, number>; // challenge id -> best floor at that moment
}

export function runAutopilot(seed: number, skill: number, minutes = 5): RunStats {
  const w = new World({ seed });
  const ap = new Autopilot(skill);
  const ids = CATALOG.map((c) => c.id);
  const cells = ids.slice();
  cells.splice(FREE_CELL, 0, 'free');
  const cp = new CardProgress({ seed, cells });
  const st: RunStats = { seed, best1: 0, best3: 0, best5: 0, smashes: 0, hurts: 0, score: 0, cloudSec: 0, convSec: 0, jumps: 0, maxAir: 0, drop2: 0, drop3: 0, maxChain: 0, done: new Map(), doneFloor: new Map() };
  const steps = Math.round(minutes * 60 * 60);
  for (let i = 1; i <= steps; i++) {
    const evs = w.step(ap.next(w));
    for (const e of evs) {
      cp.onEvent(e);
      if (e.k === 'smash') { st.smashes++; st.maxChain = Math.max(st.maxChain, e.chain); }
      else if (e.k === 'hurt') st.hurts++;
      else if (e.k === 'cloudRide') st.cloudSec += e.ms / 1000;
      else if (e.k === 'conveyorRide') st.convSec += e.ms / 1000;
      else if (e.k === 'jump') st.jumps++;
      else if (e.k === 'land') st.maxAir = Math.max(st.maxAir, e.airMs);
      else if (e.k === 'drop') { if (e.floors >= 2) st.drop2++; if (e.floors >= 3) st.drop3++; }
    }
    const info = w.tick();
    cp.onTick(info);
    for (const c of cp.newlyCompleted()) {
      const idx = c > FREE_CELL ? c - 1 : c;
      st.done.set(ids[idx]!, Math.round(i * DT));
      st.doneFloor.set(ids[idx]!, info.best);
    }
    if (i === 3600) st.best1 = info.best;
    if (i === 10800) st.best3 = info.best;
    if (i === steps) { st.best5 = info.best; st.score = info.score; }
  }
  return st;
}

export const SEEDS = [1, 2, 3, 7, 42, 99, 1234, 20240607];

const mean = (xs: number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length;

function report(skill: number, rows: RunStats[]): string {
  const lines = CATALOG.map((c) => {
    const ts = rows.map((r) => r.done.get(c.id)).filter((t): t is number => t !== undefined).sort((a, b) => a - b);
    const fl = rows.map((r) => r.doneFloor.get(c.id)).filter((t): t is number => t !== undefined).sort((a, b) => a - b);
    const med = ts.length ? `${ts[Math.floor(ts.length / 2)]}s` : '-';
    return `${c.id.padEnd(14)} d${c.difficulty} ${ts.length}/${rows.length} median ${med.padEnd(5)} floors ${fl.length ? fl[0] + '..' + fl[fl.length - 1] : '-'}`;
  });
  const t = rows.map((r) => `seed ${r.seed}: f1=${r.best1} f3=${r.best3} f5=${r.best5} smash=${r.smashes} hurt=${r.hurts} score=${r.score} cloud=${r.cloudSec.toFixed(0)}s conv=${r.convSec.toFixed(0)}s jumps=${r.jumps} maxAir=${Math.round(r.maxAir)} drop2=${r.drop2} drop3=${r.drop3} maxChain=${r.maxChain}`);
  return `skill ${skill}\n${t.join('\n')}\nmean floors 1/3/5 min: ${mean(rows.map((r) => r.best1)).toFixed(1)} / ${mean(rows.map((r) => r.best3)).toFixed(1)} / ${mean(rows.map((r) => r.best5)).toFixed(1)}\n${lines.join('\n')}`;
}

describe('balance (autopilot)', () => {
  const runs = new Map<number, RunStats[]>();
  const get = (skill: number): RunStats[] => {
    if (!runs.has(skill)) runs.set(skill, SEEDS.map((s) => runAutopilot(s, skill)));
    return runs.get(skill)!;
  };

  it('a clean climber gets at least floor 25 in 5 minutes on every seed (every mountain is climbable)', () => {
    const rows = get(1);
    if (process.env.BALANCE_REPORT) console.log(report(1, rows));
    for (const r of rows) expect(r.best5, `seed ${r.seed}`).toBeGreaterThanOrEqual(25);
  }, 120000);

  it('pace: strong ~floor 40-55 and moderate ~floor 25-35 after 5 minutes', () => {
    const strong = get(1);
    const mod = get(0.6);
    if (process.env.BALANCE_REPORT) console.log(report(0.6, mod));
    expect(mean(strong.map((r) => r.best5))).toBeGreaterThan(40);
    expect(mean(strong.map((r) => r.best5))).toBeLessThan(58);
    expect(mean(mod.map((r) => r.best5))).toBeGreaterThan(24);
    expect(mean(mod.map((r) => r.best5))).toBeLessThan(38);
    expect(mean(strong.map((r) => r.best5))).toBeGreaterThan(mean(mod.map((r) => r.best5)) * 1.25);
  }, 120000);

  it('easy challenges fall to a moderate player early, and nothing in the catalog is out of reach for a strong one', () => {
    const mod = get(0.6);
    const strong = get(1);
    for (const id of ['floor-10', 'camp-1', 'smash-8', 'jumps-30']) {
      const early = mod.filter((r) => (r.done.get(id) ?? Infinity) <= 150).length;
      expect(early, id).toBeGreaterThanOrEqual(6);
    }
    // climbing / counting goals that the autopilot plays passively must be reachable at least once by a strong climber
    for (const id of ['floor-35', 'floor-45', 'smash-30', 'bonk-any-6', 'streak-20', 'score-2500', 'cloud-8']) {
      expect(strong.some((r) => r.done.has(id)), id).toBe(true);
    }
  }, 120000);
});

describe('autopilot', () => {
  it('is deterministic and restarts cleanly on a new world', () => {
    const a = runAutopilot(7, 0.6, 1);
    const b = runAutopilot(7, 0.6, 1);
    expect([a.best1, a.smashes, a.hurts, a.score, a.jumps]).toEqual([b.best1, b.smashes, b.hurts, b.score, b.jumps]);
    const ap = new Autopilot(1, 0);
    const w1 = new World({ seed: 1 });
    for (let i = 0; i < 600; i++) w1.step(ap.next(w1));
    const w2 = new World({ seed: 2 });
    for (let i = 0; i < 600; i++) w2.step(ap.next(w2)); // same instance, new seed: must reset itself
    expect(w2.tick().best).toBeGreaterThan(0);
  });
});

describe('tower (no dead ends)', () => {
  it('every floor has an opening, every gap can be jumped, and camps/summit have a way up', () => {
    for (let seed = 1; seed <= 40; seed++) {
      const t = generateTower(seed * 2654435761 >>> 0);
      const cloudFloors = new Set(t.clouds.map((c) => c.floor));
      for (let n = 1; n <= TOTAL_FLOORS; n++) {
        const row = t.grid.slice(n * FLOOR_SPACING * COLS, n * FLOOR_SPACING * COLS + COLS);
        expect(openingCols(row).length, `seed ${seed} floor ${n} opening`).toBeGreaterThanOrEqual(n === TOTAL_FLOORS ? 3 : 2);
        if (n === TOTAL_FLOORS || t.floors[n]!.camp || cloudFloors.has(n)) continue;
        let c = 1;
        while (c < COLS - 1) {
          if (row[c] !== 0) { c++; continue; }
          const g0 = c;
          while (c < COLS - 1 && row[c] === 0) c++;
          const g1 = c - 1;
          if (g0 === 1 || g1 === COLS - 2) continue;
          expect(gapCrossable(t.grid, n, g0, g1), `seed ${seed} floor ${n} gap ${g0}-${g1}`).toBe(true);
        }
      }
    }
  });
});
