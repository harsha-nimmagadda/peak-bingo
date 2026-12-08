import { describe, expect, it } from 'vitest';
import { World } from '../src/sim';
import { Autopilot } from '../src/sim/autopilot';
import { InputRecorder } from '../src/sim/replay';
import type { CurseKind } from '../src/sim/types';
import { makeCard } from '../src/bingo/card';
import { CardProgress } from '../src/bingo/progress';
import { VerifierPool } from '../src/app/verifier';
import { makeRng } from '../src/core/rng';

const KINDS: CurseKind[] = ['slick', 'heavy', 'flip', 'whiteout'];

describe('replay verification with curses and messy delivery', () => {
  for (const seed of [11, 42, 777]) {
    it(`confirms every honest claim (seed ${seed})`, () => {
      const card = makeCard(seed, true);
      const w = new World({ seed });
      const ap = new Autopilot(0.8);
      const rec = new InputRecorder();
      const prog = new CardProgress(card);
      const rng = makeRng(seed ^ 0x5eed);
      const verdicts = new Map<number, boolean>();
      const pool = new VerifierPool(seed, card.cells, (_s, cell, ok) => verdicts.set(cell, ok));
      const segs: { from: number; data: string; curses: [number, CurseKind][] }[] = [];
      const claims: [number, number][] = [];
      for (let i = 0; i < 60 * 150; i++) {
        if (rng.next() < 1 / 400) { const k = KINDS[rng.int(4)]!; w.applyCurse(k); rec.curse(k); }
        const inp = ap.next(w);
        rec.record(inp);
        for (const e of w.step(inp)) prog.onEvent(e);
        prog.onTick(w.tick());
        for (const cell of prog.newlyCompleted()) claims.push([cell, rec.tick]);
        if (i % 120 === 119) { const s = rec.flush(); if (s) segs.push(s); }
      }
      const last = rec.flush(); if (last) segs.push(last);
      const totalCurses = segs.reduce((n, s) => n + s.curses.length, 0);
      expect(totalCurses).toBeGreaterThan(5);
      expect(claims.length).toBeGreaterThan(3);
      // Messy delivery: out of order (in pairs), duplicates, and a re-send of everything merged into overlapping chunks.
      for (let i = 0; i < segs.length; i += 2) {
        if (segs[i + 1]) pool.log(0, segs[i + 1]!.from, segs[i + 1]!.data, segs[i + 1]!.curses);
        pool.log(0, segs[i]!.from, segs[i]!.data, segs[i]!.curses);
        if (rng.next() < 0.3) pool.log(0, segs[i]!.from, segs[i]!.data, segs[i]!.curses);
      }
      for (const [cell, tick] of claims) pool.check(0, cell, tick);
      for (let k = 0; k < 2000 && verdicts.size < claims.length; k++) pool.work(50, 2000);
      expect(verdicts.size).toBe(claims.length);
      for (const [cell] of claims) expect(verdicts.get(cell), `cell ${cell}`).toBe(true);
    }, 30000);
  }
});
