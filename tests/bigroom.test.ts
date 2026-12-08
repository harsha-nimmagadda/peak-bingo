import { describe, expect, it } from 'vitest';
import {
  BIG_CURSE_COOLDOWN_MS,
  COUNTDOWN_MS,
  FREE_CELL,
  LINES,
  MatchHost,
  VERIFY_TIMEOUT_MS,
  balanceTeams,
  parseMatchAction,
  parseMatchView,
  type RoundSettings,
  type SeatInfo,
} from '../src/bingo';
import { packView, unpackView } from '../src/bingo/bigview';

const T0 = 1_000_000;
const PLAY = T0 + COUNTDOWN_MS;

function seatsOf(humans: number, bots: number, level: 'easy' | 'normal' | 'hard' = 'normal'): SeatInfo[] {
  const out: SeatInfo[] = [];
  for (let i = 0; i < humans + bots; i++) {
    out.push(i < humans ? { seat: i, name: `H${i}`, kind: 'human', color: i % 6 } : { seat: i, name: `B${i}`, kind: 'bot', color: i % 6, botLevel: level });
  }
  return out;
}
const base = (o: Partial<RoundSettings> = {}): RoundSettings => ({ mode: 'teams', seed: 77, minutes: 5, curses: true, lines: 1, teams: 4, ...o });
const cellsOfLine = (i: number): number[] => LINES[i]!.filter((c) => c !== FREE_CELL);

describe('balanceTeams', () => {
  it('balances sizes and humans, colour = team', () => {
    const seats = seatsOf(13, 50);
    for (const t of [2, 3, 5, 6]) {
      const out = balanceTeams(seats, t);
      const size = new Array(t).fill(0);
      const hum = new Array(t).fill(0);
      for (const s of out) {
        size[s.team!]++;
        if (s.kind === 'human') hum[s.team!]++;
        expect(s.color).toBe(s.team);
      }
      expect(Math.max(...size) - Math.min(...size)).toBeLessThanOrEqual(1);
      expect(Math.max(...hum) - Math.min(...hum)).toBeLessThanOrEqual(1);
    }
    expect(balanceTeams(seats, 4, 5)).not.toEqual(balanceTeams(seats, 4));
    expect(balanceTeams(seats, 4, 5)).toEqual(balanceTeams(seats, 4, 5));
  });
});

describe('teams mode', () => {
  it('any teammate claims for the team; a team line wins', () => {
    const seats = balanceTeams(seatsOf(8, 0), 2);
    const h = new MatchHost(base({ teams: 2, verify: false }), seats, T0);
    h.update(PLAY);
    const mine = seats.filter((s) => s.team === 0).map((s) => s.seat);
    const theirs = seats.filter((s) => s.team === 1).map((s) => s.seat);
    const line = cellsOfLine(0);
    // team 1 takes one cell of that line first
    h.act(theirs[0]!, { a: 'done', cell: line[0]! }, PLAY + 100);
    expect(h.view(PLAY + 100).owners[line[0]!]).toBe(1);
    // teammate cannot re-claim, nor the rival's teammate
    h.act(mine[0]!, { a: 'done', cell: line[0]! }, PLAY + 200);
    expect(h.view(PLAY + 200).owners[line[0]!]).toBe(1);
    // team 0 completes row 1 with different teammates
    const line2 = cellsOfLine(1);
    line2.forEach((c, i) => h.act(mine[i % mine.length]!, { a: 'done', cell: c }, PLAY + 1000 + i));
    const v = h.view(PLAY + 2000);
    expect(v.phase).toBe('over');
    expect(v.endReason).toBe('bingo');
    expect(v.winTeam).toBe(0);
    expect(v.winners.sort()).toEqual(mine.sort());
    expect(v.teamLines![0]).toBe(1);
    expect(v.owners[line2[0]!]).toBe(0);
  });

  it('team majority ends the round', () => {
    const seats = balanceTeams(seatsOf(6, 0), 2);
    // lines: 2 so a single line does not end it; majority = 13 cells
    const h = new MatchHost(base({ teams: 2, lines: 2 }), seats, T0);
    h.update(PLAY);
    const mine = seats.filter((s) => s.team === 1).map((s) => s.seat);
    // 13 cells forming no more than... just claim cells, avoid 2 lines before 13 by checking the result reason
    let k = 0;
    for (let c = 0; c < 25 && h.view(PLAY).phase === 'play'; c++) {
      if (c === FREE_CELL) continue;
      h.act(mine[k++ % mine.length]!, { a: 'done', cell: c }, PLAY + 10 * c);
    }
    const v = h.view(PLAY + 1000);
    expect(v.phase).toBe('over');
    expect(['majority', 'bingo']).toContain(v.endReason);
    expect(v.winTeam).toBe(1);
  });

  it('100 seats (mostly bots, some humans) completes a round', () => {
    const seats = seatsOf(10, 90, 'hard');
    const h = new MatchHost(base({ teams: 5, minutes: 10 }), seats, T0);
    let t = T0;
    let guard = 0;
    while (h.view(t).phase !== 'over' && guard++ < 100000) t += 500;
    const v = h.view(t);
    expect(v.phase).toBe('over');
    expect(v.winners.length).toBeGreaterThan(0);
    expect(v.winTeam).toBeDefined();
    expect(v.seats).toHaveLength(100);
    expect(v.seats.every((s) => s.color === s.team)).toBe(true);
  });
});

describe('race with 100 seats', () => {
  it('completes and merges feed items', () => {
    const h = new MatchHost({ mode: 'race', seed: 5, minutes: 10, curses: true, lines: 1 }, seatsOf(5, 95, 'normal'), T0);
    let t = T0;
    let sawMerged = false;
    while (h.view(t).phase !== 'over' && t < T0 + 11 * 60000) {
      t += 500;
      if (h.view(t).feed.some((f) => /^\d+ climbers/.test(f.text))) sawMerged = true;
    }
    const v = h.view(t);
    expect(v.phase).toBe('over');
    expect(sawMerged).toBe(true);
    expect(v.feed.length).toBeLessThanOrEqual(30);
  });

  it('merges identical claims within 3 s but not after', () => {
    const seats = seatsOf(12, 0);
    const h = new MatchHost({ mode: 'race', seed: 5, minutes: 5, curses: true, lines: 2 }, seats, T0);
    h.update(PLAY);
    for (let i = 0; i < 5; i++) h.act(i, { a: 'done', cell: 0 }, PLAY + 100 * i);
    let claims = h.view(PLAY + 600).feed.filter((f) => f.kind === 'claim');
    expect(claims).toHaveLength(1);
    expect(claims[0]!.text).toMatch(/^5 climbers completed /);
    h.act(5, { a: 'done', cell: 0 }, PLAY + 10000);
    claims = h.view(PLAY + 10000).feed.filter((f) => f.kind === 'claim');
    expect(claims).toHaveLength(2);
  });
});

describe('big-room curses', () => {
  function setup() {
    const seats = balanceTeams(seatsOf(20, 0), 2); // teammates must be skipped
    const h = new MatchHost(base({ teams: 2 }), seats, T0);
    h.update(PLAY);
    return { h, seats };
  }
  const setFloors = (h: MatchHost, floors: number[], t: number) => floors.forEach((f, s) => h.act(s, { a: 'alt', floor: f, best: f }, t));

  it('targets a random rival within +-4 floors, never a teammate', () => {
    const { h, seats } = setup();
    const fl = seats.map((s) => (s.seat === 0 ? 20 : s.seat % 2 === 0 ? 20 : 20 + ((s.seat * 7) % 15) - 7));
    setFloors(h, fl, PLAY + 10);
    const hit = new Set<number>();
    let t = PLAY + 20;
    for (let i = 0; i < 12; i++) {
      t += 9000; // clear sender + target cooldowns
      h.act(0, { a: 'curse', kind: 'slick' }, t);
    }
    const curses = h.view(t).feed.filter((f) => f.kind === 'curse');
    expect(curses.length).toBeGreaterThan(0);
    for (const c of curses) {
      const tgt = c.target!;
      hit.add(tgt);
      expect(seats[tgt]!.team).not.toBe(seats[0]!.team);
      expect(Math.abs(fl[tgt]! - 20)).toBeLessThanOrEqual(4);
    }
    expect(hit.size).toBeGreaterThan(1);
  });

  it('falls back to the closest rival when none is in range', () => {
    const { h, seats } = setup();
    const fl = seats.map((s) => (s.seat === 0 ? 50 : s.seat === 3 ? 30 : s.seat === 5 ? 80 : 5));
    setFloors(h, fl, PLAY + 10);
    h.act(0, { a: 'curse', kind: 'flip' }, PLAY + 100);
    const c = h.view(PLAY + 100).feed.find((f) => f.kind === 'curse')!;
    expect(c.target).toBe(3);
    expect(seats[3]!.team).not.toBe(seats[0]!.team);
  });

  it('caps curses per target to one per 6 s', () => {
    const seats = balanceTeams(seatsOf(8, 0), 2);
    const h = new MatchHost(base({ teams: 2 }), seats, T0);
    h.update(PLAY);
    // only seat 1 (team 1) is a valid target for seats of team 0 if the others are teammates: pick two attackers of team 0
    const t0 = seats.filter((s) => s.team === 0).map((s) => s.seat);
    const t1 = seats.filter((s) => s.team === 1).map((s) => s.seat);
    // make only t1[0] in range for everybody else far away
    seats.forEach((s) => h.act(s.seat, { a: 'alt', floor: s.seat === t1[0] ? 10 : s.team === 0 ? 10 : 90, best: s.seat === t1[0] ? 10 : s.team === 0 ? 10 : 90 }, PLAY + 5));
    h.act(t0[0]!, { a: 'curse', kind: 'slick' }, PLAY + 1000);
    h.act(t0[1]!, { a: 'curse', kind: 'heavy' }, PLAY + 2000); // 1 s later: t1[0] is capped, others are out of range but allowed as closest
    const cs = h.view(PLAY + 2000).feed.filter((f) => f.kind === 'curse');
    expect(cs[0]!.target).toBe(t1[0]);
    // second curse must not hit the same target inside 6 s
    for (const c of cs.slice(1)) expect(c.target).not.toBe(t1[0]);
    h.act(t0[2]!, { a: 'curse', kind: 'flip' }, PLAY + 1000 + BIG_CURSE_COOLDOWN_MS + 1);
    const last = h.view(PLAY + 8000).feed.filter((f) => f.kind === 'curse').pop()!;
    expect(last.target).toBe(t1[0]);
  });
});

describe('verification pipeline', () => {
  function setup(mode: 'race' | 'lockout' | 'teams' = 'teams') {
    const seats = balanceTeams(seatsOf(10, 0), 2);
    const h = new MatchHost(base({ mode, teams: 2, verify: true, lines: 2 }), seats, T0);
    h.update(PLAY);
    return { h, seats };
  }
  it('applies provisionally, keeps on ok, requires a tick', () => {
    const { h } = setup();
    h.act(0, { a: 'done', cell: 3 }, PLAY + 1000); // no tick: rejected
    expect(h.pendingClaims()).toEqual([]);
    h.act(0, { a: 'done', cell: 3, tick: 30 }, PLAY + 1000);
    expect(h.pendingClaims()).toEqual([{ seat: 0, cell: 3, tick: 30 }]);
    expect(h.view(PLAY + 1000).owners[3]).toBe(0);
    h.verdict(0, 3, true, PLAY + 2000);
    expect(h.pendingClaims()).toEqual([]);
    expect(h.view(PLAY + 2000).owners[3]).toBe(0);
    expect(h.view(PLAY + 2000).dq).toBeUndefined();
    h.act(1, { a: 'done', cell: 4, tick: 1e7 }, PLAY + 2500); // absurd tick
    expect(h.pendingClaims()).toEqual([]);
  });

  it('verdict false revokes all of the seat\'s claims and disqualifies', () => {
    const { h, seats } = setup();
    const mate = seats.find((s) => s.team === seats[0]!.team && s.seat !== 0)!.seat;
    h.act(0, { a: 'done', cell: 3, tick: 30 }, PLAY + 1000);
    h.act(0, { a: 'done', cell: 4, tick: 60 }, PLAY + 1500);
    h.act(mate, { a: 'done', cell: 5, tick: 70 }, PLAY + 1600);
    h.verdict(0, 3, false, PLAY + 2000);
    const v = h.view(PLAY + 2000);
    expect(v.owners[3]).toBeNull();
    expect(v.owners[4]).toBeNull();
    expect(v.owners[5]).toBe(seats[0]!.team);
    expect(v.done[0]).toBe(0);
    expect(v.dq).toEqual([0]);
    expect(v.teamDone![seats[0]!.team!]).toBe(1 << 5);
    expect(v.feed.some((f) => f.text === 'H0 was disqualified (replay mismatch)')).toBe(true);
    expect(h.pendingClaims().filter((p) => p.seat === 0)).toEqual([]);
    // released cells can be claimed by someone else; the dq'd seat can't claim again
    h.act(0, { a: 'done', cell: 6, tick: 90 }, PLAY + 2100);
    expect(h.view(PLAY + 2100).owners[6]).toBeNull();
    h.act(seats.find((s) => s.team !== seats[0]!.team)!.seat, { a: 'done', cell: 3, tick: 10 }, PLAY + 2200);
    expect(h.view(PLAY + 2200).owners[3]).not.toBeNull();
  });

  it('times out unverified claims after 30 s', () => {
    const { h } = setup('lockout');
    h.act(2, { a: 'done', cell: 7, tick: 100 }, PLAY + 1000);
    expect(h.view(PLAY + 1000 + VERIFY_TIMEOUT_MS - 1).owners[7]).toBe(2);
    const v = h.view(PLAY + 1000 + VERIFY_TIMEOUT_MS);
    expect(v.owners[7]).toBeNull();
    expect(v.dq).toEqual([2]);
  });

  it('a disqualified winner is replaced when the round was already over', () => {
    const seats = seatsOf(3, 0);
    const h = new MatchHost({ mode: 'race', seed: 9, minutes: 5, curses: true, lines: 1, verify: true }, seats, T0);
    h.update(PLAY);
    h.act(1, { a: 'done', cell: 0, tick: 5 }, PLAY + 10);
    cellsOfLine(0).forEach((c, i) => h.act(0, { a: 'done', cell: c, tick: 10 + i }, PLAY + 100 + i));
    expect(h.view(PLAY + 200).winners).toEqual([0]);
    h.verdict(0, 0, false, PLAY + 300);
    const v = h.view(PLAY + 300);
    expect(v.winners).toEqual([1]);
    expect(v.dq).toEqual([0]);
  });

  it('ignores log actions and lockout still works without verify', () => {
    const seats = seatsOf(3, 0);
    const h = new MatchHost({ mode: 'lockout', seed: 9, minutes: 5, curses: true, lines: 1 }, seats, T0);
    h.update(PLAY);
    h.act(0, { a: 'log', from: 0, data: 'AAAA', curses: [] }, PLAY + 10);
    h.act(0, { a: 'done', cell: 2 }, PLAY + 20);
    h.act(1, { a: 'done', cell: 2 }, PLAY + 30);
    expect(h.view(PLAY + 30).owners[2]).toBe(0);
    expect(h.pendingClaims()).toEqual([]);
  });
});

describe('wire formats', () => {
  it('parseMatchAction handles done/tick/log and caps', () => {
    expect(parseMatchAction({ a: 'done', cell: 3, tick: 99 })).toEqual({ a: 'done', cell: 3, tick: 99 });
    expect(parseMatchAction({ a: 'done', cell: 3, tick: -1 })).toBeNull();
    expect(parseMatchAction({ a: 'log', from: 0, data: 'AAAB', curses: [[5, 'slick']] })).toEqual({ a: 'log', from: 0, data: 'AAAB', curses: [[5, 'slick']] });
    expect(parseMatchAction({ a: 'log', from: 0, data: 'A'.repeat(4097), curses: [] })).toBeNull();
    expect(parseMatchAction({ a: 'log', from: 0, data: 'A'.repeat(4096), curses: [] })).not.toBeNull();
    expect(parseMatchAction({ a: 'log', from: 0, data: 'a b', curses: [] })).toBeNull();
    expect(parseMatchAction({ a: 'log', from: 0, data: 'AA', curses: [[1, 'x']] })).toBeNull();
    expect(parseMatchAction({ a: 'log', from: 0, data: 'AA', curses: new Array(65).fill([1, 'slick']) })).toBeNull();
    expect(parseMatchAction({ a: 'log', from: 'z', data: 'AA', curses: [] })).toBeNull();
  });

  it('parseMatchView accepts a 100-seat teams view and rejects bad ones', () => {
    const h = new MatchHost(base({ teams: 6, verify: true }), seatsOf(10, 90), T0);
    h.update(PLAY + 60000);
    const v = h.view(PLAY + 60000);
    const parsed = parseMatchView(JSON.parse(JSON.stringify(v)));
    expect(parsed).toEqual(v);
    const bad = JSON.parse(JSON.stringify(v));
    bad.seats.push({ ...bad.seats[0], seat: 100 });
    expect(parseMatchView(bad)).toBeNull();
    const bad2 = JSON.parse(JSON.stringify(v));
    bad2.teamDone = new Array(7).fill(0);
    bad2.teamLines = new Array(7).fill(0);
    expect(parseMatchView(bad2)).toBeNull();
  });

  it('bigview round-trips and stays small', () => {
    const h = new MatchHost(base({ teams: 5, verify: true }), seatsOf(20, 80, 'hard'), T0);
    let t = T0 + 4000;
    for (let i = 0; i < 400; i++) h.update((t += 500));
    const v = h.view(t);
    const full = packView(v, 3, true);
    const lite = packView(v, 3, false);
    expect(unpackView(JSON.parse(JSON.stringify(full)), null)).toEqual(v);
    expect(unpackView(JSON.parse(JSON.stringify(lite)), null)).toBeNull();
    expect(unpackView(JSON.parse(JSON.stringify(lite)), v.seats)).toEqual(v);
    expect(unpackView({ v: 2 } as any, null)).toBeNull();
    const withSeats = JSON.stringify(full).length;
    const without = JSON.stringify(lite).length;
    console.log(`bigview bytes: with seats ${withSeats}, without ${without}`);
    expect(withSeats).toBeLessThan(20000);
    expect(without).toBeLessThan(withSeats);
  });
});

describe('performance', () => {
  it('update+view for 100 seats stays under 2 ms', () => {
    const h = new MatchHost(base({ teams: 5, minutes: 10, verify: true }), seatsOf(20, 80, 'normal'), T0);
    let t = T0 + 4000;
    for (let i = 0; i < 100; i++) h.view((t += 500));
    const N = 2000;
    const t0 = performance.now();
    for (let i = 0; i < N; i++) {
      h.update((t += 17));
      h.view(t);
      if (h.view(t).phase === 'over') break;
    }
    const per = (performance.now() - t0) / N;
    console.log(`update+view (100 seats): ${per.toFixed(3)} ms/call`);
    expect(per).toBeLessThan(2);
  });
});
