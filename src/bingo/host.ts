import { makeRng, type SeededRng } from '../core/rng';
import { CURSE_MS, type CurseKind } from '../sim/types';
import { LINES, countLines, makeCard, nearBingoCells } from './card';
import { challengeMinFloor, getChallenge } from './catalog';
import {
  CARD_CELLS,
  FREE_CELL,
  MAX_SEATS,
  type Card,
  type FeedItem,
  type MatchAction,
  type MatchHostApi,
  type MatchView,
  type RoundSettings,
  type SeatInfo,
} from './types';

export const COUNTDOWN_MS = 3000;
export const MAJORITY = 13;
export const CURSE_COOLDOWN_MS = 8000;
export const EMOTE_COOLDOWN_MS = 1500;
const FEED_MAX = 30;
const BOT_STEP_MS = 500;

export const CURSE_KINDS: CurseKind[] = ['whiteout', 'slick', 'flip', 'heavy'];
export const CURSE_NAMES: Record<CurseKind, string> = {
  whiteout: 'Whiteout',
  slick: 'Slick boots',
  flip: 'Flipped controls',
  heavy: 'Heavy legs',
};
export const EMOTE_NAMES = ['Wave', 'Cheer', 'Laugh', 'Sweat', 'Oops', 'GG', 'Wow', 'Brr'];

type Level = 'easy' | 'normal' | 'hard';
// floors / min. Measured with the sim autopilot (tests/balance.test.ts): a strong player (skill 1) climbs ~10.5 floors/min
// over 5 minutes (floor ~52), a moderate one (skill 0.6) ~6 floors/min (floor ~30). Normal bot = moderate human.
const CLIMB_RATE: Record<Level, number> = { easy: 3.5, normal: 6.5, hard: 10 };
const DONE_INTERVAL_MS: Record<Level, number> = { easy: 40000, normal: 25000, hard: 16000 };
// How willing a bot is to go for a cell of each difficulty.
const DIFF_WEIGHT: Record<Level, [number, number, number]> = {
  easy: [1, 0.35, 0.08],
  normal: [1, 0.8, 0.3],
  hard: [1, 1, 0.65],
};
const DIFF_TIME_MULT = [0.75, 1, 1.5]; // harder cells take longer to finish

interface Bot {
  seat: number;
  level: Level;
  rng: SeededRng;
  rate: number;
  best: number; // fractional
  dip: number;
  dipEnd: number;
  cursedUntil: number;
  nextDone: number;
  nextCurse: number;
  nextEmote: number;
  summit: boolean;
}

const cmpKeys = (a: number[], b: number[]): number => {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i]! - b[i]!;
  return 0;
};

export const TEAM_NAMES = ['Red', 'Blue', 'Green', 'Yellow', 'Purple', 'Pink'];
export const BIG_CURSE_COOLDOWN_MS = 6000; // per receiving seat, big rooms
export const BIG_CURSE_RANGE = 4; // floors
export const VERIFY_TIMEOUT_MS = 30000;
export const FEED_MERGE_MS = 3000;
const MAX_TICK = 60 * 60 * 15;

const popcount = (m: number): number => {
  let c = 0;
  for (let i = 0; i < CARD_CELLS; i++) if (m & (1 << i)) c++;
  return c;
};

/**
 * Assign seats to `teams` teams (2..6) as evenly as possible: humans are dealt out first (round-robin), then bots
 * fill the smallest teams. Parka colour = team index. Pass `shuffleSeed` to reshuffle (host's "shuffle" button).
 */
export function balanceTeams(seats: readonly SeatInfo[], teams: number, shuffleSeed?: number): SeatInfo[] {
  const t = Math.max(2, Math.min(6, Math.floor(teams) || 2));
  const rng = makeRng((shuffleSeed ?? 0) >>> 0);
  const order = seats.map((_, i) => i);
  if (shuffleSeed !== undefined) {
    for (let i = order.length - 1; i > 0; i--) {
      const j = rng.int(i + 1);
      [order[i], order[j]] = [order[j]!, order[i]!];
    }
  }
  const humans = order.filter((i) => seats[i]!.kind === 'human');
  const bots = order.filter((i) => seats[i]!.kind !== 'human');
  const size = new Array(t).fill(0) as number[];
  const team = new Array(seats.length).fill(0) as number[];
  const smallest = (): number => {
    let b = 0;
    for (let k = 1; k < t; k++) if (size[k]! < size[b]!) b = k;
    return b;
  };
  for (const i of humans) {
    const k = smallest();
    team[i] = k;
    size[k]!++;
  }
  for (const i of bots) {
    const k = smallest();
    team[i] = k;
    size[k]!++;
  }
  return seats.map((s, i) => ({ ...s, team: team[i]!, color: team[i]! }));
}

interface PendingClaim {
  seat: number;
  cell: number;
  tick: number;
  at: number;
}

export class MatchHost implements MatchHostApi {
  readonly settings: RoundSettings;
  readonly seats: SeatInfo[];
  readonly card: Card;
  /** Called when a verify-mode claim becomes pending (the app can use it to prioritise that seat's verifier). */
  onVerifyNeeded?: (seat: number, kind: 'log' | 'claim', payload: unknown) => void;
  private seatMap = new Map<number, SeatInfo>();
  private n: number; // array length (max seat + 1)
  private phase: 'countdown' | 'play' | 'over' = 'countdown';
  private countdownEnd: number;
  private playEnd: number;
  private owners: (number | null)[] = new Array(CARD_CELLS).fill(null);
  private claimedBy: (number | null)[] = new Array(CARD_CELLS).fill(null);
  private done: number[];
  private floors: number[];
  private bests: number[];
  private lines: number[];
  private winners: number[] = [];
  private winTeam: number | undefined;
  private endReason: MatchView['endReason'];
  private feed: FeedItem[] = [];
  private merged = new Map<number, number>();
  private nextFeedId = 1;
  private lastCurse: number[];
  private lastCursed: number[];
  private lastEmote: number[];
  private bots: Bot[] = [];
  private botBySeat = new Map<number, Bot>();
  private botT: number;
  private dirty: 0 | 1 | 2 = 0;
  private summitSeen = new Set<number>();
  private rng: SeededRng;
  private teams: boolean;
  private teamList: number[] = [];
  private teamDone: number[] = [];
  private teamLines: number[] = [];
  private dq: number[] = [];
  private pending: PendingClaim[] = [];

  constructor(settings: RoundSettings, seats: SeatInfo[], nowMs: number) {
    this.settings = { ...settings };
    this.teams = settings.mode === 'teams';
    let list = seats.slice(0, MAX_SEATS).map((s) => ({ ...s }));
    if (this.teams) {
      const nt = Math.max(2, Math.min(6, Math.floor(settings.teams ?? 2) || 2));
      this.settings.teams = nt;
      if (list.some((s) => !Number.isInteger(s.team) || s.team! < 0 || s.team! >= nt)) list = balanceTeams(list, nt);
      else list = list.map((s) => ({ ...s, color: s.team! }));
      this.teamList = [...new Set(list.map((s) => s.team!))].sort((a, b) => a - b);
      this.teamDone = new Array(nt).fill(0);
      this.teamLines = new Array(nt).fill(0);
    }
    this.seats = list;
    this.card = makeCard(settings.seed, settings.curses);
    this.n = Math.max(1, ...list.map((s) => s.seat + 1));
    for (const s of list) this.seatMap.set(s.seat, s);
    const zeros = (): number[] => new Array(this.n).fill(0);
    this.done = zeros();
    this.floors = zeros();
    this.bests = zeros();
    this.lines = zeros();
    this.lastCurse = new Array(this.n).fill(-Infinity);
    this.lastCursed = new Array(this.n).fill(-Infinity);
    this.lastEmote = new Array(this.n).fill(-Infinity);
    this.rng = makeRng((settings.seed ^ 0x5eed1234) >>> 0);
    this.countdownEnd = nowMs + COUNTDOWN_MS;
    const minutes = Number.isFinite(settings.minutes) ? Math.max(0.05, settings.minutes) : 5;
    this.playEnd = this.countdownEnd + minutes * 60000;
    this.botT = this.countdownEnd;
    for (const s of list) {
      if (s.kind !== 'bot') continue;
      const level: Level = s.botLevel ?? 'normal';
      const rng = makeRng((settings.seed ^ s.seat) >>> 0);
      const jitter = 0.85 + 0.3 * rng.next();
      const bot: Bot = {
        seat: s.seat,
        level,
        rng,
        rate: CLIMB_RATE[level] * jitter,
        best: 0,
        dip: 0,
        dipEnd: this.countdownEnd + 8000,
        cursedUntil: 0,
        nextDone: this.countdownEnd + DONE_INTERVAL_MS[level] * (0.35 + 0.5 * rng.next()),
        nextCurse: this.countdownEnd + 60000 + rng.int(30001),
        nextEmote: this.countdownEnd + 25000 + rng.int(60000),
        summit: false,
      };
      this.bots.push(bot);
      this.botBySeat.set(s.seat, bot);
    }
    this.dirty = 2;
  }

  private get big(): boolean {
    return this.seats.length > 6;
  }

  // ---- public API --------------------------------------------------------------------------

  act(seat: number, action: MatchAction, nowMs: number): void {
    this.update(nowMs);
    if (!Number.isInteger(seat)) return;
    const info = this.seatMap.get(seat);
    if (!info || info.kind === 'bot') return;
    if (!action || typeof action !== 'object') return;
    switch (action.a) {
      case 'done': {
        const cell = action.cell;
        if (this.phase !== 'play') return;
        if (!Number.isInteger(cell) || cell < 0 || cell >= CARD_CELLS || cell === FREE_CELL) return;
        if (this.dq.includes(seat)) return;
        if (this.settings.verify) {
          const tick = action.tick;
          if (!Number.isInteger(tick) || tick! < 0 || tick! > MAX_TICK) return;
          // a claim cannot be from the future
          if (tick! > ((nowMs - this.countdownEnd) * 60) / 1000 + 300) return;
          if (!this.claim(seat, cell, nowMs)) return;
          this.pending.push({ seat, cell, tick: tick!, at: nowMs });
          this.onVerifyNeeded?.(seat, 'claim', { cell, tick });
          return;
        }
        this.claim(seat, cell, nowMs);
        return;
      }
      case 'alt': {
        if (this.phase !== 'play') return;
        const { floor, best } = action;
        if (!Number.isInteger(floor) || !Number.isInteger(best)) return;
        if (floor < 0 || best < 0 || best > 100 || floor > best) return;
        const nb = Math.max(this.bests[seat]!, best);
        if (nb === this.bests[seat] && floor === this.floors[seat]) return;
        this.bests[seat] = nb;
        this.floors[seat] = floor;
        this.mark(1);
        if (nb >= 100) this.summitFeed(seat, nowMs);
        return;
      }
      case 'curse': {
        if (this.phase !== 'play') return;
        if (!CURSE_KINDS.includes(action.kind)) return;
        if (this.dq.includes(seat)) return;
        this.doCurse(seat, action.kind, nowMs);
        return;
      }
      case 'emote': {
        if (this.phase === 'over') return;
        const e = action.e;
        if (!Number.isInteger(e) || e < 0 || e > 7) return;
        this.doEmote(seat, e, nowMs);
        return;
      }
      default:
        // 'log' (and anything unknown) is routed to the verifiers by the app, not handled here
        return;
    }
  }

  /** Verify mode: claims waiting for a verdict. */
  pendingClaims(): { seat: number; cell: number; tick: number }[] {
    return this.pending.map((p) => ({ seat: p.seat, cell: p.cell, tick: p.tick }));
  }

  /** Verifier result for a claim. ok=false revokes ALL of that seat's claims and disqualifies it. */
  verdict(seat: number, cell: number, ok: boolean, nowMs: number): void {
    this.update(nowMs);
    if (!this.seatMap.has(seat)) return;
    if (ok) {
      const i = this.pending.findIndex((p) => p.seat === seat && p.cell === cell);
      if (i >= 0) this.pending.splice(i, 1);
      return;
    }
    this.disqualify(seat, nowMs);
  }

  update(nowMs: number): void {
    if (this.pending.length) {
      for (const p of this.pending.slice()) if (nowMs - p.at >= VERIFY_TIMEOUT_MS) this.disqualify(p.seat, nowMs);
    }
    if (this.phase === 'over') return;
    if (this.phase === 'countdown') {
      if (nowMs < this.countdownEnd) return;
      this.phase = 'play';
      this.botT = this.countdownEnd;
      this.addFeed('system', null, 'Go! Climb!', this.countdownEnd);
      this.mark(2);
    }
    this.stepBots(Math.min(nowMs, this.playEnd));
    if (this.phase === 'play' && nowMs >= this.playEnd) this.timeUp(this.playEnd);
  }

  view(nowMs: number): MatchView {
    this.update(nowMs);
    let msLeft = 0;
    if (this.phase === 'countdown') msLeft = Math.max(0, this.countdownEnd - nowMs);
    else if (this.phase === 'play') msLeft = Math.max(0, this.playEnd - nowMs);
    const v: MatchView = {
      settings: { ...this.settings },
      card: { seed: this.card.seed, cells: this.card.cells.slice() },
      seats: this.seats.map((s) => ({ ...s })),
      phase: this.phase,
      msLeft,
      owners: this.owners.slice(),
      done: this.done.slice(),
      floors: this.floors.slice(),
      bests: this.bests.slice(),
      lines: this.lines.slice(),
      winners: this.winners.slice(),
      feed: this.feed.map((f) => ({ ...f })),
    };
    if (this.endReason) v.endReason = this.endReason;
    if (this.teams) {
      v.teamDone = this.teamDone.slice();
      v.teamLines = this.teamLines.slice();
      if (this.winTeam !== undefined) v.winTeam = this.winTeam;
    }
    if (this.dq.length) v.dq = this.dq.slice();
    return v;
  }

  takeDirty(): 'none' | 'alt' | 'major' {
    const d = this.dirty;
    this.dirty = 0;
    return d === 2 ? 'major' : d === 1 ? 'alt' : 'none';
  }

  // ---- rules -------------------------------------------------------------------------------

  private mark(level: 1 | 2): void {
    if (level > this.dirty) this.dirty = level;
  }

  private name(seat: number): string {
    return this.seatMap.get(seat)!.name;
  }

  private teamOf(seat: number): number {
    return this.seatMap.get(seat)!.team ?? 0;
  }

  private addFeed(kind: FeedItem['kind'], seat: number | null, text: string, tMs: number, extra?: Partial<FeedItem>): void {
    this.feed.push({ id: this.nextFeedId++, tMs, kind, seat, text, ...extra });
    if (this.feed.length > FEED_MAX) {
      this.feed.splice(0, this.feed.length - FEED_MAX);
      if (this.merged.size > 64) {
        const first = this.feed[0]!.id;
        for (const k of this.merged.keys()) if (k < first) this.merged.delete(k);
      }
    }
    this.mark(2);
  }

  /** Big rooms: fold identical items arriving within FEED_MERGE_MS into one with a count. Returns true if merged. */
  private tryMerge(kind: 'claim' | 'summit', target: number | undefined, label: string, ts: number): boolean {
    if (this.seats.length <= 8) return false;
    for (let i = this.feed.length - 1; i >= 0 && i >= this.feed.length - 12; i--) {
      const f = this.feed[i]!;
      if (f.kind !== kind || f.target !== target || ts - f.tMs > FEED_MERGE_MS) continue;
      const c = (this.merged.get(f.id) ?? 1) + 1;
      this.merged.set(f.id, c);
      f.text = kind === 'claim' ? `${c} climbers completed ${label}` : `${c} climbers reached the summit!`;
      f.tMs = ts;
      f.seat = null;
      this.mark(2);
      return true;
    }
    return false;
  }

  private cellCount(seat: number): number {
    return popcount(this.done[seat]!);
  }

  /** Cells counted for the seat's side: the seat's own (race/lockout) or its team's (teams). */
  private sideMask(seat: number): number {
    return this.teams ? this.teamDone[this.teamOf(seat)]! : this.done[seat]!;
  }

  private claim(seat: number, cell: number, ts: number): boolean {
    const bit = 1 << cell;
    if (this.done[seat]! & bit) return false;
    const mode = this.settings.mode;
    if (mode !== 'race') {
      if (this.owners[cell] !== null) return false;
      this.owners[cell] = this.teams ? this.teamOf(seat) : seat;
      this.claimedBy[cell] = seat;
    }
    this.done[seat]! |= bit;
    const def = getChallenge(this.card.cells[cell]!);
    const label = def ? def.text : 'a cell';
    const verb = mode === 'race' ? 'completed' : 'claimed';
    if (!this.tryMerge('claim', cell, label, ts)) this.addFeed('claim', seat, `${this.name(seat)} ${verb} ${label}`, ts, { target: cell });
    if (this.teams) {
      const t = this.teamOf(seat);
      this.teamDone[t]! |= bit;
      const lines = countLines(this.teamDone[t]!);
      if (lines > this.teamLines[t]!) {
        this.teamLines[t] = lines;
        this.addFeed('line', seat, `${TEAM_NAMES[t] ?? 'Team ' + (t + 1)} has ${lines === 1 ? 'a line' : `${lines} lines`}!`, ts);
      }
      this.syncTeamLines();
    } else {
      const lines = countLines(this.done[seat]!);
      if (lines > this.lines[seat]!) {
        this.lines[seat] = lines;
        this.addFeed('line', seat, `${this.name(seat)} has ${lines === 1 ? 'a line' : `${lines} lines`}!`, ts);
      }
    }
    this.checkEnd(seat, ts);
    return true;
  }

  /** Teams: per-seat `lines` mirrors the seat's team. */
  private syncTeamLines(): void {
    for (const s of this.seats) this.lines[s.seat] = this.teamLines[s.team ?? 0]!;
  }

  private checkEnd(seat: number, ts: number): void {
    if (this.phase !== 'play') return;
    if (this.teams) {
      const t = this.teamOf(seat);
      if (this.teamLines[t]! >= this.settings.lines) return this.finishTeam(t, 'bingo', ts);
      if (popcount(this.teamDone[t]!) >= MAJORITY) return this.finishTeam(t, 'majority', ts);
      if (!this.anyoneCanLine()) this.decide('blackout', ts);
      return;
    }
    if (this.lines[seat]! >= this.settings.lines) {
      this.finish([seat], 'bingo', ts);
      return;
    }
    if (this.settings.mode !== 'lockout') return;
    if (this.cellCount(seat) >= MAJORITY) {
      this.finish([seat], 'majority', ts);
      return;
    }
    if (!this.anyoneCanLine()) this.decide('blackout', ts);
  }

  /** Lockout/teams: can any side still reach settings.lines lines using its own + unclaimed cells? */
  private anyoneCanLine(): boolean {
    const sides = this.teams ? this.teamList : this.seats.map((s) => s.seat);
    for (const side of sides) {
      let live = 0;
      for (const line of LINES) {
        let ok = true;
        for (const c of line) {
          if (c === FREE_CELL) continue;
          const o = this.owners[c];
          if (o !== null && o !== side) {
            ok = false;
            break;
          }
        }
        if (ok) live++;
      }
      if (live >= this.settings.lines) return true;
    }
    return false;
  }

  private finish(winners: number[], reason: NonNullable<MatchView['endReason']>, ts: number, winTeam?: number): void {
    this.phase = 'over';
    this.winners = winners.slice();
    this.winTeam = winTeam;
    this.endReason = reason;
    let text: string;
    if (!winners.length) text = 'Round over';
    else if (winTeam !== undefined) text = `${TEAM_NAMES[winTeam] ?? 'Team ' + (winTeam + 1)} team wins!`;
    else if (winners.length > 4) text = `${winners.length} climbers tie!`;
    else text = `${winners.map((w) => this.name(w)).join(' & ')} wins!`;
    this.addFeed('system', winners.length === 1 ? winners[0]! : null, text, ts);
    this.mark(2);
  }

  private finishTeam(team: number, reason: NonNullable<MatchView['endReason']>, ts: number): void {
    this.finish(
      this.seats.filter((s) => s.team === team && !this.dq.includes(s.seat)).map((s) => s.seat),
      reason,
      ts,
      team,
    );
  }

  /** Winners by (lines, cells, best floor) among non-disqualified seats / teams. */
  private ranking(blackout = false): { winners: number[]; winTeam?: number } {
    if (this.teams) {
      let bestKey: number[] | null = null;
      let tops: number[] = [];
      for (const t of this.teamList) {
        const members = this.seats.filter((s) => s.team === t && !this.dq.includes(s.seat));
        if (!members.length) continue;
        let sum = 0;
        for (const m of members) sum += this.bests[m.seat]!;
        const key = blackout ? [popcount(this.teamDone[t]!)] : [this.teamLines[t]!, popcount(this.teamDone[t]!), sum];
        const cmp = bestKey ? cmpKeys(key, bestKey) : 1;
        if (cmp > 0) {
          bestKey = key;
          tops = [t];
        } else if (cmp === 0) tops.push(t);
      }
      const winners = this.seats.filter((s) => tops.includes(s.team!) && !this.dq.includes(s.seat)).map((s) => s.seat);
      return tops.length === 1 ? { winners, winTeam: tops[0]! } : { winners };
    }
    let best: number[] = [];
    let bestKey: number[] | null = null;
    for (const s of this.seats) {
      if (this.dq.includes(s.seat)) continue;
      const key = blackout ? [this.cellCount(s.seat)] : [this.lines[s.seat]!, this.cellCount(s.seat), this.bests[s.seat]!];
      const cmp = bestKey ? cmpKeys(key, bestKey) : 1;
      if (cmp > 0) {
        bestKey = key;
        best = [s.seat];
      } else if (cmp === 0) best.push(s.seat);
    }
    return { winners: best };
  }

  private decide(reason: NonNullable<MatchView['endReason']>, ts: number): void {
    const r = this.ranking(reason === 'blackout');
    this.finish(r.winners, reason, ts, r.winTeam);
  }

  private timeUp(ts: number): void {
    this.decide('time', ts);
  }

  // ---- verification --------------------------------------------------------------------------

  private disqualify(seat: number, ts: number): void {
    this.pending = this.pending.filter((p) => p.seat !== seat);
    if (this.dq.includes(seat)) return;
    this.dq.push(seat);
    for (let c = 0; c < CARD_CELLS; c++) {
      if (this.claimedBy[c] === seat) {
        this.owners[c] = null;
        this.claimedBy[c] = null;
      }
    }
    this.done[seat] = 0;
    if (this.teams) {
      this.teamDone.fill(0);
      for (let c = 0; c < CARD_CELLS; c++) if (this.owners[c] !== null) this.teamDone[this.owners[c]!]! |= 1 << c;
      for (let t = 0; t < this.teamDone.length; t++) this.teamLines[t] = countLines(this.teamDone[t]!);
      this.syncTeamLines();
    } else this.lines[seat] = 0;
    this.addFeed('system', seat, `${this.name(seat)} was disqualified (replay mismatch)`, ts);
    if (this.phase === 'over' && (this.winners.includes(seat) || (this.winTeam !== undefined && this.winTeam === this.teamOf(seat)))) {
      const r = this.ranking();
      this.winners = r.winners;
      this.winTeam = r.winTeam;
      this.endReason = 'time';
      this.addFeed('system', null, 'Result revised', ts);
    }
    this.mark(2);
  }

  // ---- curses / emotes ----------------------------------------------------------------------

  private curseTarget(sender: number, ts: number): number | null {
    if (!this.big) {
      let target: number | null = null;
      for (const s of this.seats) {
        if (s.seat === sender) continue;
        if (target === null) {
          target = s.seat;
          continue;
        }
        const a = this.cellCount(s.seat) - this.cellCount(target);
        if (a > 0 || (a === 0 && this.bests[s.seat]! > this.bests[target]!)) target = s.seat;
      }
      return target;
    }
    // big rooms: random rival human within +-4 floors (else the closest by floor); one curse per target per 6 s
    const me = this.seatMap.get(sender)!;
    const myFloor = this.floors[sender]!;
    const pick = (humansOnly: boolean): number | null => {
      const inRange: number[] = [];
      let closest: number | null = null;
      let cd = Infinity;
      for (const s of this.seats) {
        if (s.seat === sender || (humansOnly && s.kind !== 'human')) continue;
        if (this.teams && s.team === me.team) continue;
        if (this.dq.includes(s.seat) || ts - this.lastCursed[s.seat]! < BIG_CURSE_COOLDOWN_MS) continue;
        const d = Math.abs(this.floors[s.seat]! - myFloor);
        if (d <= BIG_CURSE_RANGE) inRange.push(s.seat);
        else if (d < cd) {
          cd = d;
          closest = s.seat;
        }
      }
      return inRange.length ? inRange[this.rng.int(inRange.length)]! : closest;
    };
    return pick(true) ?? pick(false);
  }

  private doCurse(seat: number, kind: CurseKind, ts: number): boolean {
    if (!this.settings.curses) return false;
    if (ts - this.lastCurse[seat]! < CURSE_COOLDOWN_MS) return false;
    const target = this.curseTarget(seat, ts);
    if (target === null) return false;
    this.lastCurse[seat] = ts;
    this.lastCursed[target] = ts;
    this.addFeed('curse', seat, `${this.name(seat)} cursed ${this.name(target)} with ${CURSE_NAMES[kind]}`, ts, {
      target,
      curse: kind,
    });
    const bot = this.botBySeat.get(target);
    if (bot) bot.cursedUntil = ts + CURSE_MS[kind];
    return true;
  }

  private doEmote(seat: number, e: number, ts: number): boolean {
    if (ts - this.lastEmote[seat]! < EMOTE_COOLDOWN_MS) return false;
    this.lastEmote[seat] = ts;
    this.addFeed('emote', seat, `${this.name(seat)}: ${EMOTE_NAMES[e]}`, ts, { emote: e });
    return true;
  }

  private summitFeed(seat: number, ts: number): void {
    if (this.summitSeen.has(seat)) return;
    this.summitSeen.add(seat);
    if (!this.tryMerge('summit', undefined, '', ts)) this.addFeed('summit', seat, `${this.name(seat)} reached the summit!`, ts);
  }

  // ---- bots --------------------------------------------------------------------------------

  private stepBots(until: number): void {
    while (this.phase === 'play' && this.botT < until) {
      const next = Math.min(this.botT + BOT_STEP_MS, until);
      const dt = next - this.botT;
      this.botT = next;
      for (const b of this.bots) {
        if (this.phase !== 'play') break;
        this.tickBot(b, next, dt);
      }
    }
  }

  private tickBot(b: Bot, ts: number, dt: number): void {
    const slow = ts < b.cursedUntil ? 0.35 : 1;
    b.best = Math.min(100, b.best + (b.rate * slow * dt) / 60000);
    if (ts >= b.dipEnd) {
      b.dip = b.rng.next() < 0.25 ? 1 + b.rng.int(3) : 0;
      b.dipEnd = ts + 8000 + b.rng.int(12000);
    }
    const bf = Math.floor(b.best);
    const fl = Math.max(0, bf - b.dip);
    if (bf !== this.bests[b.seat] || fl !== this.floors[b.seat]) {
      this.bests[b.seat] = bf;
      this.floors[b.seat] = fl;
      this.mark(1);
    }
    if (bf >= 100 && !b.summit) {
      b.summit = true;
      this.summitFeed(b.seat, ts);
    }
    if (ts >= b.nextDone) this.botComplete(b, ts);
    if (this.phase !== 'play') return;
    if (this.settings.curses && ts >= b.nextCurse) {
      b.nextCurse = ts + 60000 + b.rng.int(30001);
      this.doCurse(b.seat, CURSE_KINDS[b.rng.int(CURSE_KINDS.length)]!, ts);
    }
    if (ts >= b.nextEmote) {
      b.nextEmote = ts + 40000 + b.rng.int(80000);
      this.doEmote(b.seat, b.rng.int(8), ts);
    }
  }

  /** Is this cell still open for the seat? */
  private open(seat: number, cell: number): boolean {
    if (cell === FREE_CELL) return false;
    if (this.done[seat]! & (1 << cell)) return false;
    if (this.settings.mode !== 'race' && this.owners[cell] !== null) return false;
    return true;
  }

  private botComplete(b: Bot, ts: number): void {
    const floor = Math.floor(b.best);
    const mask = this.sideMask(b.seat);
    const lockout = this.settings.mode !== 'race';
    const me = this.teams ? this.teamOf(b.seat) : b.seat;
    const cand: { cell: number; w: number }[] = [];
    for (let cell = 0; cell < CARD_CELLS; cell++) {
      if (!this.open(b.seat, cell)) continue;
      const def = getChallenge(this.card.cells[cell]!);
      if (!def || challengeMinFloor(def.id) > floor) continue;
      let w = DIFF_WEIGHT[b.level][def.difficulty - 1]!;
      // prefer cells that extend the bot's best still-possible line
      let bestCnt = -1;
      for (const line of LINES) {
        if (!line.includes(cell)) continue;
        let cnt = 0;
        let live = true;
        for (const c of line) {
          if (c === cell) continue;
          if (c === FREE_CELL || mask & (1 << c)) cnt++;
          else if (lockout && this.owners[c] !== null && this.owners[c] !== me) live = false;
        }
        if (live && cnt > bestCnt) bestCnt = cnt;
      }
      w *= bestCnt < 0 ? 0.25 : 1 + (bestCnt * bestCnt) / 2;
      cand.push({ cell, w });
    }
    if (!cand.length) {
      b.nextDone = ts + 3000;
      return;
    }
    let pick: number | null = null;
    if (lockout && b.level === 'hard' && b.rng.next() < 0.7) {
      const block = new Set<number>();
      const rivals: number[] = this.teams
        ? this.teamList.filter((t) => t !== me).map((t) => this.teamDone[t]!)
        : this.seats.filter((s) => s.kind === 'human' && s.seat !== b.seat).map((s) => this.done[s.seat]!);
      for (const m of rivals) for (const c of nearBingoCells(m, (x) => x !== FREE_CELL && this.owners[x] === null)) block.add(c);
      const opts = cand.filter((c) => block.has(c.cell));
      if (opts.length) pick = opts[b.rng.int(opts.length)]!.cell;
    }
    if (pick === null) {
      let total = 0;
      for (const c of cand) total += c.w;
      let r = b.rng.next() * total;
      pick = cand[cand.length - 1]!.cell;
      for (const c of cand) {
        r -= c.w;
        if (r <= 0) {
          pick = c.cell;
          break;
        }
      }
    }
    const def = getChallenge(this.card.cells[pick]!)!;
    b.nextDone = ts + DONE_INTERVAL_MS[b.level] * (0.6 + 0.8 * b.rng.next()) * DIFF_TIME_MULT[def.difficulty - 1]!;
    this.claim(b.seat, pick, ts);
  }
}

// ---- untrusted input validation ----------------------------------------------------------------

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const isInt = (x: unknown): x is number => typeof x === 'number' && Number.isInteger(x);
const isNum = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);

export function parseMatchAction(x: unknown): MatchAction | null {
  if (!isObj(x)) return null;
  switch (x.a) {
    case 'done': {
      if (!(isInt(x.cell) && x.cell >= 0 && x.cell < CARD_CELLS)) return null;
      if (x.tick !== undefined) {
        if (!isInt(x.tick) || x.tick < 0 || x.tick > MAX_TICK) return null;
        return { a: 'done', cell: x.cell, tick: x.tick };
      }
      return { a: 'done', cell: x.cell };
    }
    case 'alt':
      return isInt(x.floor) && isInt(x.best) && x.floor >= 0 && x.best >= 0 && x.best <= 100
        ? { a: 'alt', floor: x.floor, best: x.best }
        : null;
    case 'curse':
      return typeof x.kind === 'string' && (CURSE_KINDS as string[]).includes(x.kind)
        ? { a: 'curse', kind: x.kind as CurseKind }
        : null;
    case 'emote':
      return isInt(x.e) && x.e >= 0 && x.e <= 7 ? { a: 'emote', e: x.e } : null;
    case 'log': {
      if (!isInt(x.from) || x.from < 0 || x.from > MAX_TICK) return null;
      if (typeof x.data !== 'string' || x.data.length > 4096 || !/^[A-Za-z0-9_-]*$/.test(x.data)) return null;
      if (!Array.isArray(x.curses) || x.curses.length > 64) return null;
      const curses: [number, CurseKind][] = [];
      for (const c of x.curses) {
        if (!Array.isArray(c) || c.length !== 2 || !isInt(c[0]) || c[0] < 0 || c[0] > MAX_TICK) return null;
        if (typeof c[1] !== 'string' || !(CURSE_KINDS as string[]).includes(c[1])) return null;
        curses.push([c[0], c[1] as CurseKind]);
      }
      return { a: 'log', from: x.from, data: x.data, curses };
    }
    default:
      return null;
  }
}

function numArray(x: unknown, len: number, max = 1e9): number[] | null {
  if (!Array.isArray(x) || x.length !== len) return null;
  for (const v of x) if (!isNum(v) || v < -1 || v > max) return null;
  return x as number[];
}

export function parseMatchView(x: unknown): MatchView | null {
  if (!isObj(x)) return null;
  const st = x.settings;
  if (!isObj(st)) return null;
  if ((st.mode !== 'lockout' && st.mode !== 'race' && st.mode !== 'teams') || !isNum(st.seed) || !isNum(st.minutes)) return null;
  if (typeof st.curses !== 'boolean' || (st.lines !== 1 && st.lines !== 2)) return null;
  if (st.minutes < 0 || st.minutes > 60) return null;
  const settings: RoundSettings = { mode: st.mode, seed: st.seed, minutes: st.minutes, curses: st.curses, lines: st.lines };
  if (st.teams !== undefined) {
    if (!isInt(st.teams) || st.teams < 2 || st.teams > 6) return null;
    settings.teams = st.teams;
  }
  if (st.verify !== undefined) {
    if (typeof st.verify !== 'boolean') return null;
    settings.verify = st.verify;
  }

  const card = x.card;
  if (!isObj(card) || !isNum(card.seed) || !Array.isArray(card.cells) || card.cells.length !== CARD_CELLS) return null;
  for (const c of card.cells) if (typeof c !== 'string' || c.length > 40) return null;

  if (!Array.isArray(x.seats) || x.seats.length < 1 || x.seats.length > MAX_SEATS) return null;
  const seats: SeatInfo[] = [];
  let n = 0;
  for (const s of x.seats) {
    if (!isObj(s) || !isInt(s.seat) || s.seat < 0 || s.seat >= MAX_SEATS) return null;
    if (typeof s.name !== 'string' || s.name.length > 40) return null;
    if (s.kind !== 'human' && s.kind !== 'bot') return null;
    if (!isInt(s.color) || s.color < 0 || s.color > 15) return null;
    const info: SeatInfo = { seat: s.seat, name: s.name, kind: s.kind, color: s.color };
    if (s.team !== undefined) {
      if (!isInt(s.team) || s.team < 0 || s.team > 5) return null;
      info.team = s.team;
    }
    if (s.botLevel === 'easy' || s.botLevel === 'normal' || s.botLevel === 'hard') info.botLevel = s.botLevel;
    seats.push(info);
    n = Math.max(n, s.seat + 1);
  }

  if (x.phase !== 'countdown' && x.phase !== 'play' && x.phase !== 'over') return null;
  if (!isNum(x.msLeft)) return null;
  if (!Array.isArray(x.owners) || x.owners.length !== CARD_CELLS) return null;
  for (const o of x.owners) if (o !== null && !(isInt(o) && o >= 0 && o < MAX_SEATS)) return null;
  const done = numArray(x.done, n, 0x7fffffff);
  const floors = numArray(x.floors, n, 100);
  const bests = numArray(x.bests, n, 100);
  const lines = numArray(x.lines, n, 12);
  if (!done || !floors || !bests || !lines) return null;
  if (!Array.isArray(x.winners) || x.winners.length > MAX_SEATS) return null;
  for (const w of x.winners) if (!isInt(w) || w < 0 || w >= MAX_SEATS) return null;
  let endReason: MatchView['endReason'];
  if (x.endReason !== undefined) {
    if (x.endReason !== 'bingo' && x.endReason !== 'majority' && x.endReason !== 'time' && x.endReason !== 'blackout') return null;
    endReason = x.endReason;
  }
  if (!Array.isArray(x.feed) || x.feed.length > 60) return null;
  const feed: FeedItem[] = [];
  for (const f of x.feed) {
    if (!isObj(f) || !isInt(f.id) || !isNum(f.tMs) || typeof f.text !== 'string' || f.text.length > 200) return null;
    if (!['claim', 'curse', 'emote', 'line', 'summit', 'system'].includes(f.kind as string)) return null;
    if (f.seat !== null && !(isInt(f.seat) && f.seat >= 0 && f.seat < MAX_SEATS)) return null;
    const item: FeedItem = { id: f.id, tMs: f.tMs, kind: f.kind as FeedItem['kind'], seat: f.seat as number | null, text: f.text };
    if (f.target !== undefined) {
      if (!isInt(f.target) || f.target < 0 || f.target > 24) return null;
      item.target = f.target;
    }
    if (f.curse !== undefined) {
      if (typeof f.curse !== 'string' || !(CURSE_KINDS as string[]).includes(f.curse)) return null;
      item.curse = f.curse as CurseKind;
    }
    if (f.emote !== undefined) {
      if (!isInt(f.emote) || f.emote < 0 || f.emote > 7) return null;
      item.emote = f.emote;
    }
    feed.push(item);
  }
  const view: MatchView = {
    settings,
    card: { seed: card.seed, cells: card.cells as string[] },
    seats,
    phase: x.phase,
    msLeft: x.msLeft,
    owners: x.owners as (number | null)[],
    done,
    floors,
    bests,
    lines,
    winners: x.winners as number[],
    feed,
  };
  if (endReason) view.endReason = endReason;
  if (x.teamDone !== undefined || x.teamLines !== undefined) {
    if (!Array.isArray(x.teamDone) || !Array.isArray(x.teamLines) || x.teamDone.length > 6 || x.teamLines.length !== x.teamDone.length) return null;
    const td = numArray(x.teamDone, x.teamDone.length, 0x7fffffff);
    const tl = numArray(x.teamLines, x.teamLines.length, 12);
    if (!td || !tl) return null;
    view.teamDone = td;
    view.teamLines = tl;
  }
  if (x.winTeam !== undefined) {
    if (!isInt(x.winTeam) || x.winTeam < 0 || x.winTeam > 5) return null;
    view.winTeam = x.winTeam;
  }
  if (x.dq !== undefined) {
    if (!Array.isArray(x.dq) || x.dq.length > MAX_SEATS) return null;
    for (const d of x.dq) if (!isInt(d) || d < 0 || d >= MAX_SEATS) return null;
    view.dq = x.dq as number[];
  }
  return view;
}
