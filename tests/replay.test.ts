import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { World } from '../src/sim';
import { Autopilot } from '../src/sim/autopilot';
import { InputRecorder, ReplayVerifier, decodeInputs, encodeInputs } from '../src/sim/replay';
import { CardProgress } from '../src/bingo/progress';
import { makeCard } from '../src/bingo/card';
import type { InputState } from '../src/sim/types';

const hashWorld = (w: World): string => {
  const p = w.player;
  const es = w.enemiesIn(0, 1e7).map((e) => `${e.id}:${e.x.toFixed(6)},${e.y.toFixed(6)}`).join(';');
  return [w.tMs, w.score, p.x, p.y, p.vx, p.vy, w.cameraY, p.curses.map((c) => c.kind + c.msLeft).join(','), es].join('|');
};

interface Live {
  world: World;
  completed: Map<number, number>;
  segments: { from: number; data: string; curses: [number, any][] }[];
  inputs: InputState[];
  cells: string[];
}

function liveRun(seed: number, seconds: number, segSeconds = 2): Live {
  const card = makeCard(seed);
  const world = new World({ seed });
  const ap = new Autopilot(0.9);
  const cp = new CardProgress(card);
  const rec = new InputRecorder();
  const completed = new Map<number, number>();
  const segments: Live['segments'] = [];
  const inputs: InputState[] = [];
  const total = seconds * 60;
  for (let i = 0; i < total; i++) {
    if (i === Math.floor(total / 2)) {
      world.applyCurse('slick');
      rec.curse('slick');
    }
    const inp = ap.next(world);
    inputs.push({ ...inp });
    rec.record(inp);
    for (const e of world.step(inp)) cp.onEvent(e);
    cp.onTick(world.tick());
    for (const c of cp.newlyCompleted()) completed.set(c, i + 1);
    if ((i + 1) % (segSeconds * 60) === 0) segments.push(rec.flush()!);
  }
  const last = rec.flush();
  if (last) segments.push(last);
  return { world, completed, segments, inputs, cells: card.cells };
}

describe('determinism source scan', () => {
  it('uses no engine-dependent Math functions in the sim', () => {
    const bad = /Math\.(sin|cos|tan|asin|acos|atan|atan2|sinh|cosh|tanh|pow|exp|expm1|log|log2|log10|log1p|cbrt|hypot|random)\b|\*\*/;
    for (const f of ['world', 'tower', 'replay', 'jumpsim']) {
      const src = readFileSync(new URL(`../src/sim/${f}.ts`, import.meta.url), 'utf8');
      const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
      expect(bad.test(code), f).toBe(false);
    }
  });
});

describe('input encoding', () => {
  it('round-trips and is compact', () => {
    const inputs: InputState[] = [];
    let s = 7;
    for (let i = 0; i < 5000; i++) {
      s = (s * 1103515245 + 12345) >>> 0;
      if (i % 40 === 0 || (s >>> 28) === 0) inputs.push({ left: !!(s & 1), right: !!(s & 2), jump: !!(s & 4), swing: !!(s & 8), down: !!(s & 16) });
      else inputs.push({ ...inputs[i - 1]! });
    }
    const back = decodeInputs(encodeInputs(inputs))!;
    expect(back).toEqual(inputs);
    expect(decodeInputs('')).toEqual([]);
    const long = Array.from({ length: 15000 }, () => ({ left: true, right: false, jump: false, swing: false, down: false }));
    expect(decodeInputs(encodeInputs(long))).toEqual(long);
  });

  it('rejects garbage without throwing', () => {
    const junk = ['!!!!', 'A', 'AAAAA', '////', '-_-_-_', 'ünï', '\u0000', 'x'.repeat(5000), '_'.repeat(4096), 'f___', '9999999999'];
    for (const j of junk) expect(() => decodeInputs(j)).not.toThrow();
    expect(decodeInputs('!!!!')).toBeNull();
    expect(decodeInputs('x'.repeat(5000))).toBeNull();
    expect(decodeInputs(123 as any)).toBeNull();
    // a huge run length is capped
    expect(decodeInputs('_____w')).toBeNull();
    let s = 99;
    for (let n = 0; n < 300; n++) {
      let str = '';
      for (let i = 0; i < 1 + (n % 60); i++) {
        s = (s * 1664525 + 1013904223) >>> 0;
        str += 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_+/'[s >>> 26];
      }
      expect(() => decodeInputs(str)).not.toThrow();
    }
  });
});

describe('replay verification', () => {
  const seed = 4242;
  const live = liveRun(seed, 120);

  it('reproduces the live run exactly (state hash and completion ticks)', () => {
    const v = new ReplayVerifier(seed, live.cells);
    for (const s of live.segments) expect(v.addLog(s.from, s.data, s.curses)).toBe(true);
    expect(live.segments.some((s) => s.curses.length > 0)).toBe(true);
    while (v.tick < v.covered) v.advance(500);
    expect(v.tick).toBe(7200);
    expect(hashWorld(v.world)).toBe(hashWorld(live.world));
    expect(live.completed.size).toBeGreaterThan(0);
    for (const [cell, t] of live.completed) {
      expect(v.completedAt(cell)).toBe(t);
      expect(v.claimOk(cell, t)).toBe(true);
    }
    for (let c = 0; c < 25; c++) if (!live.completed.has(c)) expect(v.completedAt(c)).toBeNull();
  });

  it('budgeted advance does only what it is told', () => {
    const v = new ReplayVerifier(seed, live.cells);
    for (const s of live.segments) v.addLog(s.from, s.data, s.curses);
    v.advance(100);
    expect(v.tick).toBe(100);
    v.advance(0);
    expect(v.tick).toBe(100);
  });

  it('a tampered log fails the live run\'s claims', () => {
    const cells = [...live.completed.entries()].sort((a, b) => b[1] - a[1]);
    expect(cells.length).toBeGreaterThan(0);
    const tampered = live.inputs.map((i) => ({ ...i }));
    // wipe the movement of a 20 s stretch early in the run
    for (let i = 600; i < 1800; i++) { tampered[i]!.left = !tampered[i]!.left; tampered[i]!.jump = !tampered[i]!.jump; }
    const v = new ReplayVerifier(seed, live.cells);
    let from = 0;
    for (let i = 0; i < tampered.length; i += 120) {
      const part = tampered.slice(i, i + 120);
      expect(v.addLog(from, encodeInputs(part), i <= 3600 && 3600 < i + 120 ? [[3600, 'slick']] : [])).toBe(true);
      from += part.length;
    }
    while (v.tick < v.covered) v.advance(1000);
    const failed = cells.filter(([c, t]) => !v.claimOk(c, t));
    expect(failed.length).toBeGreaterThan(0);
    // the latest claim of the run is among the ones that fail
    expect(v.claimOk(cells[0]![0], cells[0]![1])).toBe(false);
  });

  it('rejects gaps, overlaps and malformed segments', () => {
    const v = new ReplayVerifier(seed, live.cells);
    const [a, b, c] = live.segments;
    expect(v.addLog(b!.from, b!.data, b!.curses)).toBe(false); // gap
    expect(v.addLog(a!.from, a!.data, a!.curses)).toBe(true);
    expect(v.addLog(a!.from, a!.data, a!.curses)).toBe(false); // overlap
    expect(v.addLog(c!.from, c!.data, c!.curses)).toBe(false); // gap
    expect(v.addLog(b!.from, '!!!', [])).toBe(false);
    expect(v.addLog(b!.from, b!.data, [[0, 'slick']])).toBe(false); // curse outside the segment
    expect(v.addLog(b!.from, b!.data, [[b!.from, 'nope' as any]])).toBe(false);
    expect(v.addLog(1.5, b!.data, [])).toBe(false);
    expect(v.addLog(b!.from, b!.data, 5 as any)).toBe(false);
    expect(v.addLog(b!.from, b!.data, b!.curses)).toBe(true);
    expect(() => v.addLog(NaN, null as any, null as any)).not.toThrow();
    expect(v.addLog(NaN, null as any, null as any)).toBe(false);
    v.advance(1e9);
    expect(v.tick).toBe(240);
  });

  it('measures replay speed and log size', () => {
    const v = new ReplayVerifier(seed, live.cells);
    for (const s of live.segments) v.addLog(s.from, s.data, s.curses);
    const t0 = performance.now();
    while (v.tick < v.covered) v.advance(1000);
    const dt = performance.now() - t0;
    const bytes = live.segments.reduce((n, s) => n + s.data.length + JSON.stringify(s.curses).length, 0);
    console.log(`replay: ${Math.round(v.tick / (dt / 1000))} steps/s (${v.tick} steps in ${dt.toFixed(0)} ms); log ${bytes} chars for 2 min = ${(bytes / 2).toFixed(0)} per minute`);
    expect(v.tick).toBe(7200);
  });
});
