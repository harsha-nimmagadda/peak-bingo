import { makeRng, type SeededRng } from '../core/rng';
import { CURSE_MS, type CurseKind } from '../sim/types';
import { LINES, countLines, makeCard, nearBingoCells } from './card';
import { challengeMinFloor, getChallenge } from './catalog';
import {
  CARD_CELLS,
  FREE_CELL,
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

export class MatchHost implements MatchHostApi {
  readonly settings: RoundSettings;
  readonly seats: SeatInfo[];
  readonly card: Card;
  private seatSet = new Set<number>();
  private n: number; // array length (max seat + 1)
  private phase: 'countdown' | 'play' | 'over' = 'countdown';
  private countdownEnd: number;
  private playEnd: number;
  private owners: (number | null)[] = new Array(CARD_CELLS).fill(null);
  private done: number[];
  private floors: number[];
  private bests: number[];
  private lines: number[];
  private winners: number[] = [];
  private endReason: MatchView['endReason'];
  private feed: FeedItem[] = [];
  private nextFeedId = 1;
  private lastCurse: number[];
  private lastEmote: number[];
  private bots: Bot[] = [];
  private botT: number;
  private dirty: 0 | 1 | 2 = 0;
  private summitSeen = new Set<number>();

  constructor(settings: RoundSettings, seats: SeatInfo[], nowMs: number) {
    this.settings = { ...settings };
    this.seats = seats.map((s) => ({ ...s }));
    this.card = makeCard(settings.seed, settings.curses);
    this.n = Math.max(1, ...seats.map((s) => s.seat + 1));
    for (const s of seats) this.seatSet.add(s.seat);
    const zeros = (): number[] => new Array(this.n).fill(0);
    this.done = zeros();
    this.floors = zeros();
    this.bests = zeros();
    this.lines = zeros();
    this.lastCurse = new Array(this.n).fill(-Infinity);
    this.lastEmote = new Array(this.n).fill(-Infinity);
    this.countdownEnd = nowMs + COUNTDOWN_MS;
    const minutes = Number.isFinite(settings.minutes) ? Math.max(0.05, settings.minutes) : 5;
    this.playEnd = this.countdownEnd + minutes * 60000;
    this.botT = this.countdownEnd;
    for (const s of seats) {
      if (s.kind !== 'bot') continue;
      const level: Level = s.botLevel ?? 'normal';
      const rng = makeRng((settings.seed ^ s.seat) >>> 0);
      const jitter = 0.85 + 0.3 * rng.next();
      this.bots.push({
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
      });
    }
    this.dirty = 2;
  }

  // ---- public API --------------------------------------------------------------------------

  act(seat: number, action: MatchAction, nowMs: number): void {
    this.update(nowMs);
    if (!Number.isInteger(seat) || !this.seatSet.has(seat)) return;
    if (this.seatInfo(seat).kind === 'bot') return;
    if (!action || typeof action !== 'object') return;
    switch (action.a) {
      case 'done': {
        const cell = action.cell;
        if (this.phase !== 'play') return;
        if (!Number.isInteger(cell) || cell < 0 || cell >= CARD_CELLS || cell === FREE_CELL) return;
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
        return;
    }
  }

  update(nowMs: number): void {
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

  private seatInfo(seat: number): SeatInfo {
    return this.seats.find((s) => s.seat === seat)!;
  }

  private name(seat: number): string {
    return this.seatInfo(seat).name;
  }

  private addFeed(kind: FeedItem['kind'], seat: number | null, text: string, tMs: number, extra?: Partial<FeedItem>): void {
    this.feed.push({ id: this.nextFeedId++, tMs, kind, seat, text, ...extra });
    if (this.feed.length > FEED_MAX) this.feed.splice(0, this.feed.length - FEED_MAX);
    this.mark(2);
  }

  private cellCount(seat: number): number {
    let c = 0;
    for (let i = 0; i < CARD_CELLS; i++) if (this.done[seat]! & (1 << i)) c++;
    return c;
  }

  private claim(seat: number, cell: number, ts: number): boolean {
    const bit = 1 << cell;
    if (this.done[seat]! & bit) return false;
    if (this.settings.mode === 'lockout') {
      if (this.owners[cell] !== null) return false;
      this.owners[cell] = seat;
    }
    this.done[seat]! |= bit;
    const def = getChallenge(this.card.cells[cell]!);
    const label = def ? def.text : 'a cell';
    const verb = this.settings.mode === 'lockout' ? 'claimed' : 'completed';
    this.addFeed('claim', seat, `${this.name(seat)} ${verb} ${label}`, ts, { target: cell });
    const lines = countLines(this.done[seat]!);
    if (lines > this.lines[seat]!) {
      this.lines[seat] = lines;
      this.addFeed('line', seat, `${this.name(seat)} has ${lines === 1 ? 'a line' : `${lines} lines`}!`, ts);
    }
    this.checkEnd(seat, ts);
    return true;
  }

  private checkEnd(seat: number, ts: number): void {
    if (this.phase !== 'play') return;
    if (this.lines[seat]! >= this.settings.lines) {
      this.finish([seat], 'bingo', ts);
      return;
    }
    if (this.settings.mode !== 'lockout') return;
    if (this.cellCount(seat) >= MAJORITY) {
      this.finish([seat], 'majority', ts);
      return;
    }
    if (!this.anyoneCanLine()) {
      let top = -1;
      let w: number[] = [];
      for (const s of this.seats) {
        const c = this.cellCount(s.seat);
        if (c > top) {
          top = c;
          w = [s.seat];
        } else if (c === top) w.push(s.seat);
      }
      this.finish(w, 'blackout', ts);
    }
  }

  /** Lockout: can any seat still reach settings.lines lines using its own + unclaimed cells? */
  private anyoneCanLine(): boolean {
    for (const s of this.seats) {
      let live = 0;
      for (const line of LINES) {
        let ok = true;
        for (const c of line) {
          if (c === FREE_CELL) continue;
          const o = this.owners[c];
          if (o !== null && o !== s.seat) {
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

  private finish(winners: number[], reason: NonNullable<MatchView['endReason']>, ts: number): void {
    this.phase = 'over';
    this.winners = winners.slice();
    this.endReason = reason;
    const names = winners.map((w) => this.name(w)).join(' & ');
    this.addFeed('system', winners.length === 1 ? winners[0]! : null, winners.length ? `${names} wins!` : 'Round over', ts);
    this.mark(2);
  }

  private timeUp(ts: number): void {
    let best: number[] = [];
    let bestKey: number[] | null = null;
    for (const s of this.seats) {
      const key = [this.lines[s.seat]!, this.cellCount(s.seat), this.bests[s.seat]!];
      if (!bestKey) {
        bestKey = key;
        best = [s.seat];
        continue;
      }
      let cmp = 0;
      for (let i = 0; i < 3 && cmp === 0; i++) cmp = key[i]! - bestKey[i]!;
      if (cmp > 0) {
        bestKey = key;
        best = [s.seat];
      } else if (cmp === 0) best.push(s.seat);
    }
    this.finish(best, 'time', ts);
  }

  private curseTarget(sender: number): number | null {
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

  private doCurse(seat: number, kind: CurseKind, ts: number): boolean {
    if (!this.settings.curses) return false;
    if (ts - this.lastCurse[seat]! < CURSE_COOLDOWN_MS) return false;
    const target = this.curseTarget(seat);
    if (target === null) return false;
    this.lastCurse[seat] = ts;
    this.addFeed('curse', seat, `${this.name(seat)} cursed ${this.name(target)} with ${CURSE_NAMES[kind]}`, ts, {
      target,
      curse: kind,
    });
    const bot = this.bots.find((b) => b.seat === target);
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
    this.addFeed('summit', seat, `${this.name(seat)} reached the summit!`, ts);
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
    if (this.settings.mode === 'lockout' && this.owners[cell] !== null) return false;
    return true;
  }

  private botComplete(b: Bot, ts: number): void {
    const floor = Math.floor(b.best);
    const mask = this.done[b.seat]!;
    const lockout = this.settings.mode === 'lockout';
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
          else if (lockout && this.owners[c] !== null) live = false;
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
      for (const s of this.seats) {
        if (s.kind !== 'human') continue;
        for (const c of nearBingoCells(this.done[s.seat]!, (x) => x !== FREE_CELL && this.owners[x] === null)) block.add(c);
      }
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
    case 'done':
      return isInt(x.cell) && x.cell >= 0 && x.cell < CARD_CELLS ? { a: 'done', cell: x.cell } : null;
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
  if ((st.mode !== 'lockout' && st.mode !== 'race') || !isNum(st.seed) || !isNum(st.minutes)) return null;
  if (typeof st.curses !== 'boolean' || (st.lines !== 1 && st.lines !== 2)) return null;
  if (st.minutes < 0 || st.minutes > 60) return null;
  const settings: RoundSettings = { mode: st.mode, seed: st.seed, minutes: st.minutes, curses: st.curses, lines: st.lines };

  const card = x.card;
  if (!isObj(card) || !isNum(card.seed) || !Array.isArray(card.cells) || card.cells.length !== CARD_CELLS) return null;
  for (const c of card.cells) if (typeof c !== 'string' || c.length > 40) return null;

  if (!Array.isArray(x.seats) || x.seats.length < 1 || x.seats.length > 8) return null;
  const seats: SeatInfo[] = [];
  let n = 0;
  for (const s of x.seats) {
    if (!isObj(s) || !isInt(s.seat) || s.seat < 0 || s.seat > 7) return null;
    if (typeof s.name !== 'string' || s.name.length > 40) return null;
    if (s.kind !== 'human' && s.kind !== 'bot') return null;
    if (!isInt(s.color) || s.color < 0 || s.color > 15) return null;
    const info: SeatInfo = { seat: s.seat, name: s.name, kind: s.kind, color: s.color };
    if (s.botLevel === 'easy' || s.botLevel === 'normal' || s.botLevel === 'hard') info.botLevel = s.botLevel;
    seats.push(info);
    n = Math.max(n, s.seat + 1);
  }

  if (x.phase !== 'countdown' && x.phase !== 'play' && x.phase !== 'over') return null;
  if (!isNum(x.msLeft)) return null;
  if (!Array.isArray(x.owners) || x.owners.length !== CARD_CELLS) return null;
  for (const o of x.owners) if (o !== null && !(isInt(o) && o >= 0 && o < 8)) return null;
  const done = numArray(x.done, n, 0x7fffffff);
  const floors = numArray(x.floors, n, 100);
  const bests = numArray(x.bests, n, 100);
  const lines = numArray(x.lines, n, 12);
  if (!done || !floors || !bests || !lines) return null;
  if (!Array.isArray(x.winners) || x.winners.length > 8) return null;
  for (const w of x.winners) if (!isInt(w) || w < 0 || w > 7) return null;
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
    if (f.seat !== null && !(isInt(f.seat) && f.seat >= 0 && f.seat < 8)) return null;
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
  return view;
}
