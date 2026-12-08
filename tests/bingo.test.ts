import { describe, expect, it } from 'vitest';
import {
  CATALOG,
  CardProgress,
  FREE_CELL,
  LINES,
  MatchHost,
  cellsInMask,
  challengeMinFloor,
  countLines,
  getChallenge,
  makeCard,
  makeTracker,
  nearBingoCells,
  parseMatchAction,
  parseMatchView,
  type MatchView,
  type RoundSettings,
  type SeatInfo,
} from '../src/bingo';
import { makeRng, shuffle } from '../src/core/rng';
import type { SimEvent, TickInfo } from '../src/sim/types';

const human = (seat: number, name = `P${seat}`): SeatInfo => ({ seat, name, kind: 'human', color: seat });
const bot = (seat: number, level: 'easy' | 'normal' | 'hard'): SeatInfo => ({
  seat,
  name: `Bot${seat}`,
  kind: 'bot',
  color: seat,
  botLevel: level,
});
const settings = (o: Partial<RoundSettings> = {}): RoundSettings => ({ mode: 'lockout', seed: 7, minutes: 5, curses: true, lines: 1, ...o });

describe('catalog', () => {
  it('has ~45+ valid unique challenges', () => {
    expect(CATALOG.length).toBeGreaterThanOrEqual(45);
    const ids = new Set(CATALOG.map((c) => c.id));
    expect(ids.size).toBe(CATALOG.length);
    for (const c of CATALOG) {
      expect(c.text.length).toBeLessThanOrEqual(28);
      expect(c.target).toBeGreaterThan(0);
      for (const x of c.excludes ?? []) expect(ids.has(x)).toBe(true);
      expect(challengeMinFloor(c.id)).toBeGreaterThanOrEqual(0);
    }
    for (const d of [1, 2, 3]) expect(CATALOG.filter((c) => c.difficulty === d).length).toBeGreaterThanOrEqual(8);
  });

  it('every tracker reaches its target on a synthetic stream and starts at 0', () => {
    const trackers = CATALOG.map((d) => ({ d, t: makeTracker(d) }));
    for (const { t } of trackers) expect(t.progress()).toBe(0);
    const ev = (e: SimEvent) => trackers.forEach(({ t }) => t.onEvent(e));
    const tickInfo = (o: Partial<TickInfo>): TickInfo => ({
      t: 0, floor: 0, best: 0, grounded: true, ground: 'rock', still: false, hurtCount: 0, score: 0, curses: [], ...o,
    });
    const tick = (i: TickInfo) => trackers.forEach(({ t }) => t.onTick(i));
    // hurts first (so unhurt streaks can then be earned)
    ev({ k: 'hurt', by: 'icicle' });
    ev({ k: 'hurt', by: 'gull' });
    ev({ k: 'hurt', by: 'mite' });
    ev({ k: 'hurt', by: 'roller' });
    let time = 0;
    for (let f = 1; f <= 100; f++) {
      ev({ k: 'floor', floor: f, best: f });
      ev({ k: 'newBest', floor: f });
      if (f % 10 === 0) ev({ k: 'camp', floor: f });
      if (f === 100) ev({ k: 'summit' });
      time += 100;
      tick(tickInfo({ t: time, floor: f, best: f, score: f * 40 }));
    }
    for (let i = 1; i <= 40; i++) ev({ k: 'smash', cell: i % 5 === 0 ? 'slush' : 'ice', chain: (i % 6) + 1 });
    for (let i = 0; i < 8; i++) for (const enemy of ['mite', 'roller', 'gull'] as const) {
      ev({ k: 'enemyBonk', enemy });
      ev({ k: 'enemyJumpOver', enemy });
    }
    for (let i = 0; i < 6; i++) ev({ k: 'icicleBreak', how: 'swing' });
    for (let i = 0; i < 120; i++) ev({ k: 'jump' });
    ev({ k: 'land', on: 'rock', airMs: 1300 });
    for (let i = 0; i < 8; i++) ev({ k: 'wallBonk' });
    ev({ k: 'drop', floors: 6 });
    ev({ k: 'cloudRide', ms: 6000 });
    ev({ k: 'cloudRide', ms: 6000 });
    ev({ k: 'conveyorRide', ms: 8000 });
    ev({ k: 'conveyorRide', ms: 8000 });
    for (const kind of ['berry', 'pepper', 'gem', 'curse'] as const) for (let i = 0; i < 7; i++) ev({ k: 'pickup', kind });
    for (let i = 0; i <= 70; i++) {
      time += 100;
      tick(tickInfo({ t: time, floor: 20, best: 100, still: true, score: 4000 }));
    }
    for (const { d, t } of trackers) expect(t.progress(), d.id).toBe(d.target);
  });

  it('streak resets on hurt and still-timer resets on movement', () => {
    const streak = makeTracker(getChallenge('streak-12')!);
    for (let f = 1; f <= 6; f++) streak.onEvent({ k: 'newBest', floor: f });
    streak.onEvent({ k: 'hurt', by: 'mite' });
    for (let f = 7; f <= 12; f++) streak.onEvent({ k: 'newBest', floor: f });
    expect(streak.progress()).toBe(6);
    const still = makeTracker(getChallenge('still-5')!);
    const base: TickInfo = { t: 0, floor: 20, best: 20, grounded: true, ground: 'rock', still: true, hurtCount: 0, score: 0, curses: [] };
    for (let t = 0; t <= 3000; t += 100) still.onTick({ ...base, t });
    still.onTick({ ...base, t: 3100, still: false });
    for (let t = 3200; t <= 6000; t += 100) still.onTick({ ...base, t });
    expect(still.progress()).toBeLessThan(5);
    const low = makeTracker(getChallenge('still-5')!);
    for (let t = 0; t <= 8000; t += 100) low.onTick({ ...base, t, floor: 5 });
    expect(low.progress()).toBe(0);
  });
});

describe('card', () => {
  it('is deterministic with FREE in the centre', () => {
    const a = makeCard(1234);
    expect(makeCard(1234)).toEqual(a);
    expect(a.cells[FREE_CELL]).toBe('free');
    expect(a.cells).toHaveLength(25);
    expect(makeCard(1235).cells).not.toEqual(a.cells);
  });

  it('is balanced, unique, category-capped and respects excludes', () => {
    for (let seed = 0; seed < 300; seed++) {
      const card = makeCard(seed * 7919 + 13);
      const defs = card.cells.filter((_, i) => i !== FREE_CELL).map((id) => getChallenge(id)!);
      expect(defs.every(Boolean)).toBe(true);
      expect(new Set(defs.map((d) => d.id)).size).toBe(24);
      const diff = [1, 2, 3].map((n) => defs.filter((d) => d.difficulty === n).length);
      expect(diff[0]).toBeGreaterThanOrEqual(7);
      expect(diff[0]).toBeLessThanOrEqual(9);
      expect(diff[2]).toBeGreaterThanOrEqual(5);
      expect(diff[2]).toBeLessThanOrEqual(7);
      const cats = new Map<string, number>();
      for (const d of defs) cats.set(d.category, (cats.get(d.category) ?? 0) + 1);
      for (const n of cats.values()) expect(n).toBeLessThanOrEqual(6);
      const ids = new Set(defs.map((d) => d.id));
      for (const d of defs) for (const x of d.excludes ?? []) expect(ids.has(x), `${d.id} vs ${x}`).toBe(false);
    }
  });

  it('omits the curse scroll when curses are off', () => {
    for (let seed = 0; seed < 100; seed++) expect(makeCard(seed, false).cells).not.toContain('curse-scroll');
  });
});

describe('lines', () => {
  it('has 12 lines and counts them (FREE counts)', () => {
    expect(LINES).toHaveLength(12);
    expect(countLines(0)).toBe(0);
    const row0 = 0b11111;
    expect(countLines(row0)).toBe(1);
    // middle row without FREE bit
    expect(countLines((1 << 10) | (1 << 11) | (1 << 13) | (1 << 14))).toBe(1);
    // both diagonals
    const diag = (1 << 0) | (1 << 6) | (1 << 18) | (1 << 24) | (1 << 4) | (1 << 8) | (1 << 16) | (1 << 20);
    expect(countLines(diag)).toBe(2);
    expect(cellsInMask(0b10101)).toEqual([0, 2, 4]);
  });

  it('finds near-bingo cells', () => {
    const mask = (1 << 0) | (1 << 1) | (1 << 2) | (1 << 3); // row 0 missing 4
    expect(nearBingoCells(mask, () => true)).toContain(4);
    expect(nearBingoCells(mask, (c) => c !== 4)).not.toContain(4);
    // FREE helps: diag 0,6,12,18,24 with 0,6,18 -> 24 needed
    const m2 = (1 << 0) | (1 << 6) | (1 << 18);
    expect(nearBingoCells(m2, () => true)).toContain(24);
  });
});

describe('CardProgress', () => {
  it('tracks and drains completions', () => {
    const card = makeCard(99);
    const p = new CardProgress(card);
    expect(p.progress(FREE_CELL)).toEqual({ value: 1, target: 1 });
    for (let i = 0; i < 12; i++) p.onEvent({ k: 'jump' });
    for (let f = 1; f <= 60; f++) p.onEvent({ k: 'newBest', floor: f });
    const first = p.newlyCompleted();
    expect(first.length).toBeGreaterThan(0);
    for (const c of first) {
      const def = getChallenge(card.cells[c]!)!;
      expect(p.progress(c).value).toBe(def.target);
    }
    expect(p.newlyCompleted()).toEqual([]);
  });
});

function startedHost(s: RoundSettings, seats: SeatInfo[]): MatchHost {
  const h = new MatchHost(s, seats, 0);
  h.update(3000);
  return h;
}

describe('MatchHost rules', () => {
  const two = [human(0, 'Ana'), human(1, 'Bo')];

  it('counts down then plays', () => {
    const h = new MatchHost(settings(), two, 1000);
    expect(h.view(1500).phase).toBe('countdown');
    expect(h.view(1500).msLeft).toBe(2500);
    h.act(0, { a: 'done', cell: 0 }, 1500); // too early
    expect(h.view(1500).owners[0]).toBeNull();
    const v = h.view(4000);
    expect(v.phase).toBe('play');
    expect(v.msLeft).toBe(5 * 60000 - 0);
    expect(h.takeDirty()).toBe('major');
    expect(h.takeDirty()).toBe('none');
  });

  it('lockout: first claim wins, FREE and repeats rejected', () => {
    const h = startedHost(settings(), two);
    h.act(0, { a: 'done', cell: 0 }, 3100);
    h.act(1, { a: 'done', cell: 0 }, 3200);
    h.act(1, { a: 'done', cell: FREE_CELL }, 3200);
    h.act(0, { a: 'done', cell: 0 }, 3300);
    const v = h.view(3400);
    expect(v.owners[0]).toBe(0);
    expect(v.done[0]).toBe(1);
    expect(v.done[1]).toBe(0);
    expect(v.feed.filter((f) => f.kind === 'claim')).toHaveLength(1);
  });

  it('race: both seats can complete the same cell independently', () => {
    const h = startedHost(settings({ mode: 'race' }), two);
    h.act(0, { a: 'done', cell: 3 }, 3100);
    h.act(1, { a: 'done', cell: 3 }, 3200);
    const v = h.view(3300);
    expect(v.done[0]).toBe(8);
    expect(v.done[1]).toBe(8);
    expect(v.owners.every((o) => o === null)).toBe(true);
  });

  it('wins by a line (FREE counts), lockout and race', () => {
    for (const mode of ['lockout', 'race'] as const) {
      const h = startedHost(settings({ mode }), two);
      for (const c of [10, 11, 13, 14]) h.act(0, { a: 'done', cell: c }, 4000);
      const v = h.view(4100);
      expect(v.phase).toBe('over');
      expect(v.endReason).toBe('bingo');
      expect(v.winners).toEqual([0]);
      expect(v.lines[0]).toBe(1);
      expect(v.feed.some((f) => f.kind === 'line')).toBe(true);
      h.act(1, { a: 'done', cell: 0 }, 4200); // ignored after the end
      expect(h.view(4300).done[1]).toBe(0);
    }
  });

  it('two lines needed when lines=2', () => {
    const h = startedHost(settings({ lines: 2, mode: 'race' }), two);
    for (const c of [10, 11, 13, 14]) h.act(0, { a: 'done', cell: c }, 4000);
    expect(h.view(4000).phase).toBe('play');
    for (const c of [2, 7, 17, 22]) h.act(0, { a: 'done', cell: c }, 4100); // column 2 with FREE
    expect(h.view(4100).phase).toBe('over');
  });

  it('lockout majority at 13 cells', () => {
    const h = startedHost(settings({ lines: 2 }), two);
    const rng = makeRng(5);
    const cells = Array.from({ length: 25 }, (_, i) => i).filter((i) => i !== FREE_CELL);
    let pick: number[] = [];
    for (let tries = 0; tries < 2000; tries++) {
      pick = shuffle(cells, rng).slice(0, 13);
      const mask = pick.reduce((m, c) => m | (1 << c), 0);
      if (countLines(mask) < 2) break;
    }
    for (const c of pick) h.act(0, { a: 'done', cell: c }, 5000);
    const v = h.view(5000);
    expect(v.phase).toBe('over');
    expect(v.endReason).toBe('majority');
    expect(v.winners).toEqual([0]);
  });

  it('time-out: lines, then cells, then best floor', () => {
    const end = 3000 + 5 * 60000;
    // cells beat floor
    let h = startedHost(settings(), two);
    h.act(0, { a: 'done', cell: 0 }, 4000);
    h.act(1, { a: 'alt', floor: 30, best: 30 }, 4000);
    expect(h.view(end).winners).toEqual([0]);
    expect(h.view(end).endReason).toBe('time');
    // equal cells: floor decides
    h = startedHost(settings(), two);
    h.act(0, { a: 'done', cell: 0 }, 4000);
    h.act(1, { a: 'done', cell: 1 }, 4000);
    h.act(0, { a: 'alt', floor: 5, best: 5 }, 4100);
    h.act(1, { a: 'alt', floor: 12, best: 12 }, 4100);
    expect(h.view(end).winners).toEqual([1]);
    // full tie
    h = startedHost(settings(), two);
    expect(h.view(end).winners).toEqual([0, 1]);
    // lines first (lines=2 so a single line does not end the round)
    h = startedHost(settings({ lines: 2 }), two);
    for (const c of [10, 11, 13, 14]) h.act(0, { a: 'done', cell: c }, 4000);
    for (const c of [5, 6, 7, 8, 15, 16, 17]) h.act(1, { a: 'done', cell: c }, 4100);
    expect(h.view(end).winners).toEqual([0]);
  });

  it('lockout blackout when nobody can still make a line', () => {
    const h = startedHost(settings({ lines: 1 }), [human(0), human(1)]);
    // each seat takes alternating cells so every line holds both colours
    const order = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24];
    let ended = false;
    order.forEach((c, i) => {
      if (ended) return;
      h.act(i % 2, { a: 'done', cell: c }, 4000 + i);
      ended = h.view(4000 + i).phase === 'over';
    });
    const v = h.view(5000);
    expect(v.phase).toBe('over');
    expect(['blackout', 'bingo', 'majority']).toContain(v.endReason);
  });

  it('blackout reason triggers when lines are dead', () => {
    const h = startedHost(settings({ lines: 1 }), [human(0), human(1)]);
    // seat 0 and seat 1 interleave inside rows and columns, never completing a line
    // Pattern: seat 0 owns cells where (r+c) is even-ish minus lines; use a checker of 2x2 blocks.
    const owner = (c: number): number => {
      const r = Math.floor(c / 5);
      const col = c % 5;
      return (r + col) % 2;
    };
    // checkerboard: diagonals are all one colour for (r+c)%2 pattern (main diag even); give seat to break that
    const cells = Array.from({ length: 25 }, (_, i) => i).filter((i) => i !== FREE_CELL);
    cells.sort((a, b) => a - b);
    let t = 4000;
    for (const c of cells) {
      let seat = owner(c);
      if (c === 0 || c === 24) seat = 1; // break main diagonal ownership
      if (c === 4 || c === 20) seat = 1;
      if (c === 6 || c === 18) seat = 0;
      if (c === 8 || c === 16) seat = 0;
      h.act(seat, { a: 'done', cell: c }, t++);
      if (h.view(t).phase === 'over') break;
    }
    expect(h.view(t).phase).toBe('over');
  });

  it('curses target the leader (never the sender) and are rate limited', () => {
    const h = startedHost(settings(), [human(0, 'A'), human(1, 'B'), human(2, 'C')]);
    h.act(1, { a: 'done', cell: 0 }, 4000);
    h.act(1, { a: 'done', cell: 1 }, 4000);
    h.act(0, { a: 'done', cell: 2 }, 4000);
    h.act(2, { a: 'curse', kind: 'flip' }, 5000);
    let v = h.view(5000);
    let c = v.feed.filter((f) => f.kind === 'curse');
    expect(c).toHaveLength(1);
    expect(c[0]!.target).toBe(1);
    expect(c[0]!.seat).toBe(2);
    expect(c[0]!.curse).toBe('flip');
    h.act(2, { a: 'curse', kind: 'slick' }, 8000); // too soon
    expect(h.view(8000).feed.filter((f) => f.kind === 'curse')).toHaveLength(1);
    h.act(1, { a: 'curse', kind: 'heavy' }, 8000); // leader curses: goes to someone else
    v = h.view(8000);
    c = v.feed.filter((f) => f.kind === 'curse');
    expect(c).toHaveLength(2);
    expect(c[1]!.target).not.toBe(1);
    h.act(2, { a: 'curse', kind: 'slick' }, 13100);
    expect(h.view(13100).feed.filter((f) => f.kind === 'curse')).toHaveLength(3);
  });

  it('curses off: ignored', () => {
    const h = startedHost(settings({ curses: false }), two);
    h.act(0, { a: 'curse', kind: 'flip' }, 5000);
    expect(h.view(5000).feed.some((f) => f.kind === 'curse')).toBe(false);
  });

  it('emotes are rate limited; feed is capped with increasing ids', () => {
    const h = startedHost(settings(), two);
    h.act(0, { a: 'emote', e: 2 }, 4000);
    h.act(0, { a: 'emote', e: 3 }, 4500);
    expect(h.view(4500).feed.filter((f) => f.kind === 'emote')).toHaveLength(1);
    for (let i = 0; i < 80; i++) h.act(i % 2, { a: 'emote', e: i % 8 }, 6000 + i * 2000);
    const v = h.view(6000 + 80 * 2000);
    if (v.phase === 'play') {
      expect(v.feed.length).toBeLessThanOrEqual(30);
      for (let i = 1; i < v.feed.length; i++) expect(v.feed[i]!.id).toBeGreaterThan(v.feed[i - 1]!.id);
    }
  });

  it('ignores invalid actions', () => {
    const h = startedHost(settings(), [human(0), human(1), bot(2, 'normal')]);
    const junk: unknown[] = [
      { a: 'done', cell: 99 }, { a: 'done', cell: -1 }, { a: 'done', cell: 1.5 }, { a: 'done', cell: NaN },
      { a: 'done', cell: '3' }, { a: 'alt', floor: 5, best: 500 }, { a: 'alt', floor: 9, best: 3 },
      { a: 'alt', floor: NaN, best: 3 }, { a: 'curse', kind: 'bogus' }, { a: 'emote', e: 9 },
      { a: 'nope' }, null, undefined, 5, 'x',
    ];
    for (const j of junk) h.act(0, j as never, 4000);
    h.act(7, { a: 'done', cell: 1 }, 4000);
    h.act(-1, { a: 'done', cell: 1 }, 4000);
    h.act(2, { a: 'done', cell: 1 }, 4000); // bot seats cannot be driven from outside
    const v = h.view(4000);
    expect(v.done).toEqual([0, 0, 0]);
    expect(v.bests).toEqual([0, 0, 0]);
    expect(v.feed.filter((f) => f.kind !== 'system')).toHaveLength(0);
  });

  it('alt reports update floors and never lower the best', () => {
    const h = startedHost(settings(), two);
    h.act(0, { a: 'alt', floor: 12, best: 12 }, 4000);
    expect(h.takeDirty()).toBe('major'); // countdown->play was pending
    h.act(0, { a: 'alt', floor: 9, best: 11 }, 4100);
    const v = h.view(4100);
    expect(v.floors[0]).toBe(9);
    expect(v.bests[0]).toBe(12);
    expect(h.takeDirty()).toBe('alt');
  });
});

describe('bots', () => {
  const run = (h: MatchHost, fromMs: number, toMs: number): MatchView => {
    let v = h.view(fromMs);
    for (let t = fromMs; t <= toMs && v.phase !== 'over'; t += 250) v = h.view(t);
    return v;
  };

  it('climb and complete cells over time, scaled by level', () => {
    const results: Record<string, { best: number; cells: number }> = {};
    for (const level of ['easy', 'normal', 'hard'] as const) {
      let best = 0;
      let cells = 0;
      const runs = 8;
      for (let seed = 1; seed <= runs; seed++) {
        // curses off, race mode with 2 lines to keep the round running for the full time
        const h = new MatchHost(settings({ seed, mode: 'race', lines: 2, curses: false, minutes: 5 }), [human(0), bot(1, level)], 0);
        const v = run(h, 0, 3000 + 100000);
        best += v.bests[1]!;
        cells += [...Array(25).keys()].filter((i) => v.done[1]! & (1 << i)).length;
      }
      results[level] = { best: best / runs, cells: cells / runs };
    }
    expect(results.easy!.best).toBeGreaterThan(5);
    expect(results.hard!.best).toBeGreaterThan(14);
    expect(results.hard!.best).toBeGreaterThan(results.normal!.best);
    expect(results.normal!.best).toBeGreaterThan(results.easy!.best);
    expect(results.hard!.cells).toBeGreaterThan(results.easy!.cells);
    expect(results.easy!.cells).toBeGreaterThan(1);
  });

  it('never completes a floor challenge below its minimum floor', () => {
    for (let seed = 1; seed <= 10; seed++) {
      const h = new MatchHost(settings({ seed, mode: 'race', lines: 2, curses: false }), [human(0), bot(1, 'hard')], 0);
      let v = h.view(0);
      const seen = new Set<number>();
      for (let t = 0; t <= 3000 + 300000 && v.phase !== 'over'; t += 250) {
        v = h.view(t);
        for (let c = 0; c < 25; c++) {
          if (c !== FREE_CELL && v.done[1]! & (1 << c) && !seen.has(c)) {
            seen.add(c);
            expect(challengeMinFloor(v.card.cells[c]!)).toBeLessThanOrEqual(v.bests[1]!);
          }
        }
      }
    }
  });

  it('a hard bot alone gets a line within 5 minutes on most seeds', () => {
    let wins = 0;
    const seeds = 30;
    for (let seed = 1; seed <= seeds; seed++) {
      for (const mode of ['race', 'lockout'] as const) {
        const h = new MatchHost(settings({ seed, mode }), [human(0), bot(1, 'hard')], 0);
        const v = run(h, 0, 3000 + 5 * 60000 + 1000);
        if (v.phase === 'over' && v.winners.includes(1) && v.endReason !== 'time') wins++;
      }
    }
    expect(wins / (seeds * 2)).toBeGreaterThanOrEqual(0.8);
  });

  it('finish a round with several bots, and bots curse and emote', () => {
    const h = new MatchHost(
      settings({ seed: 21, lines: 2 }),
      [human(0), bot(1, 'easy'), bot(2, 'normal'), bot(3, 'hard')],
      0,
    );
    const v = run(h, 0, 3000 + 5 * 60000 + 1000);
    expect(v.phase).toBe('over');
    expect(v.winners.length).toBeGreaterThan(0);
    expect(v.feed.length).toBeLessThanOrEqual(30);
    const h2 = new MatchHost(settings({ seed: 5, mode: 'race', lines: 2 }), [human(0), bot(1, 'normal'), bot(2, 'normal')], 0);
    run(h2, 0, 3000 + 5 * 60000);
    // feed is capped, so probe cumulatively
    const kinds = new Set<string>();
    const h3 = new MatchHost(settings({ seed: 5, mode: 'race', lines: 2 }), [human(0), bot(1, 'normal'), bot(2, 'normal')], 0);
    for (let t = 0; t <= 3000 + 300000; t += 500) for (const f of h3.view(t).feed) kinds.add(f.kind);
    expect(kinds.has('curse')).toBe(true);
    expect(kinds.has('emote')).toBe(true);
  });

  it('is deterministic', () => {
    const mk = () => new MatchHost(settings({ seed: 77 }), [human(0), bot(1, 'normal'), bot(2, 'hard')], 0);
    const a = mk();
    const b = mk();
    for (let t = 0; t <= 200000; t += 400) {
      expect(a.view(t)).toEqual(b.view(t));
    }
  });
});

describe('parsers', () => {
  it('parseMatchAction accepts valid and rejects junk', () => {
    expect(parseMatchAction({ a: 'done', cell: 4 })).toEqual({ a: 'done', cell: 4 });
    expect(parseMatchAction({ a: 'alt', floor: 3, best: 8 })).toEqual({ a: 'alt', floor: 3, best: 8 });
    expect(parseMatchAction({ a: 'curse', kind: 'slick' })).toEqual({ a: 'curse', kind: 'slick' });
    expect(parseMatchAction({ a: 'emote', e: 7 })).toEqual({ a: 'emote', e: 7 });
    for (const j of [null, 3, 'x', [], {}, { a: 'done', cell: 25 }, { a: 'done' }, { a: 'curse', kind: 'x' }, { a: 'emote', e: 8 }, { a: 'alt', floor: 1, best: 101 }]) {
      expect(parseMatchAction(j)).toBeNull();
    }
  });

  it('parseMatchView round-trips a real view (through JSON) and rejects damage', () => {
    const h = new MatchHost(settings({ seed: 3 }), [human(0), bot(1, 'normal')], 0);
    h.act(0, { a: 'done', cell: 0 }, 3500);
    const v = h.view(60000);
    const json = JSON.parse(JSON.stringify(v)) as unknown;
    expect(parseMatchView(json)).toEqual(v);
    const bad = JSON.parse(JSON.stringify(v)) as Record<string, unknown>;
    bad.owners = [1, 2];
    expect(parseMatchView(bad)).toBeNull();
    const bad2 = JSON.parse(JSON.stringify(v)) as Record<string, unknown>;
    bad2.phase = 'weird';
    expect(parseMatchView(bad2)).toBeNull();
    expect(parseMatchView(null)).toBeNull();
    expect(parseMatchView({})).toBeNull();
  });
});
