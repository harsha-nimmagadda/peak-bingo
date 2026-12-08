import { describe, expect, it } from 'vitest';
import { World, generateTower } from '../src/sim';
import { COLS, CURSE_MS, NO_INPUT, TOTAL_FLOORS, TILE, type InputState, type SimEvent } from '../src/sim/types';
import { openingCols } from '../src/sim/tower';

const inp = (o: Partial<InputState>): InputState => ({ ...NO_INPUT, ...o });

function hash(w: World): string {
  const p = w.player;
  const es = w.enemiesIn(-1e9, 1e9).map((e) => `${e.id}:${e.x.toFixed(3)},${e.y.toFixed(3)}`).join('|');
  return `${p.x.toFixed(4)},${p.y.toFixed(4)},${p.vx.toFixed(3)},${p.vy.toFixed(3)},${w.score},${w.tMs.toFixed(2)},${es}`;
}

function scripted(seed: number, steps: number): string {
  const w = new World({ seed });
  for (let i = 0; i < steps; i++) {
    const ph = Math.floor(i / 45) % 6;
    w.step(inp({ right: ph < 3, left: ph >= 4, jump: i % 70 < 30, swing: i % 90 === 0, down: i % 400 > 380 }));
  }
  return hash(w);
}

describe('sim', () => {
  it('is deterministic', () => {
    expect(scripted(1234, 3000)).toBe(scripted(1234, 3000));
    expect(scripted(1234, 3000)).not.toBe(scripted(99, 3000));
  });

  it('every floor 1..99 has an opening', () => {
    for (const seed of [1, 7, 42, 123456]) {
      const t = generateTower(seed);
      for (let n = 1; n < TOTAL_FLOORS; n++) {
        const row = t.grid.slice(n * 4 * COLS, n * 4 * COLS + COLS);
        expect(openingCols(row).length, `seed ${seed} floor ${n}`).toBeGreaterThanOrEqual(2);
      }
      // floor 0 is solid; the summit ledge is solid rock with a 3-wide way up, like a camp (it must be reachable)
      for (let c = 1; c < COLS - 1; c++) expect(t.grid[c]).not.toBe(0);
      const top = t.grid.slice(TOTAL_FLOORS * 4 * COLS, TOTAL_FLOORS * 4 * COLS + COLS);
      expect(openingCols(top).length, `seed ${seed} summit`).toBe(3);
    }
  });

  it('player stands on floor 0', () => {
    const w = new World({ seed: 5 });
    for (let i = 0; i < 60; i++) w.step(NO_INPUT);
    expect(w.tick().grounded).toBe(true);
    expect(w.player.y).toBe(16);
    expect(w.tick().floor).toBe(0);
  });

  it('jumping under ice breaks it and emits smash', () => {
    const w = new World({ seed: 5 });
    // place ice directly above the player on floor 1's row
    const col = Math.floor(w.player.x / TILE);
    (w as any).grid[4 * COLS + col] = 1;
    const evs: SimEvent[] = [];
    for (let i = 0; i < 6; i++) evs.push(...w.step(inp({ jump: true })));
    for (let i = 0; i < 40; i++) evs.push(...w.step(inp({ jump: true })));
    expect(evs.some((e) => e.k === 'smash' && e.cell === 'ice' && e.chain === 1)).toBe(true);
    expect(w.cell(col, 4)).toBe('empty');
    expect(w.takeBroken().length).toBeGreaterThan(0);
  });

  it('a scripted climb through a gap reaches floor 1', () => {
    const w = new World({ seed: 11 });
    const row = (c: number) => w.cell(c, 4);
    let gap = -1;
    for (let c = 1; c < COLS - 2; c++) if (row(c) === 'empty' && row(c + 1) === 'empty') { gap = c; break; }
    expect(gap).toBeGreaterThan(0);
    const side = row(gap + 2) !== 'empty' ? 1 : -1;
    const tx = gap * TILE + TILE + side * 8; // inside the 2-wide gap, toward the solid side
    let reached = false;
    for (let i = 0; i < 900 && !reached; i++) {
      const p = w.player;
      if (p.y > 84) {
        w.step(inp({ right: side > 0, left: side < 0, jump: true }));
      } else {
        const dx = tx - p.x;
        const near = Math.abs(dx) < 3;
        w.step(inp({ left: dx < -2 && !near, right: dx > 2 && !near, jump: (near && p.grounded) || (!p.grounded && p.vy > 0) }));
      }
      if (w.tick().floor >= 1) reached = true;
    }
    expect(reached).toBe(true);
    expect(w.tick().best).toBe(1);
  });

  it('camps have a curse pickup', () => {
    const w = new World({ seed: 77 });
    for (let n = 10; n < TOTAL_FLOORS; n += 10) {
      expect(w.floorInfo(n).camp).toBe(true);
      const ps = w.pickupsIn(n * 64 - 5, n * 64 + 40).filter((p) => p.kind === 'curse');
      expect(ps.length, `camp ${n}`).toBeGreaterThanOrEqual(1);
    }
    expect(w.floorInfo(100).camp).toBe(false);
  });

  it('curses apply, refresh and expire', () => {
    const w = new World({ seed: 3 });
    w.applyCurse('flip');
    expect(w.tick().curses).toEqual(['flip']);
    for (let i = 0; i < 120; i++) w.step(NO_INPUT);
    w.applyCurse('flip');
    expect(w.player.curses[0]!.msLeft).toBe(CURSE_MS.flip);
    // flip swaps controls
    const x0 = w.player.x;
    for (let i = 0; i < 20; i++) w.step(inp({ right: true }));
    expect(w.player.x).toBeLessThan(x0);
    for (let i = 0; i < 300; i++) w.step(NO_INPUT);
    expect(w.tick().curses).toEqual([]);
    expect(w.useCurseCharge()).toBe(false);
  });
});
