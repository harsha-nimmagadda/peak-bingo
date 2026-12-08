/**
 * BINGO CONTRACT (owned by src/bingo). Pure TypeScript, no DOM.
 * - Challenge catalog + card generation from a seed.
 * - Local progress tracking: feeds on SimEvents/TickInfo from the player's own World.
 * - MatchHost: the authoritative round state (run by the room host, or locally for solo/daily).
 */
import type { CurseKind, SimEvent, TickInfo } from '../sim/types';

export const CARD_SIZE = 5;
export const CARD_CELLS = 25;
export const FREE_CELL = 12;

export type Difficulty = 1 | 2 | 3; // easy / medium / hard
export type ChallengeCategory = 'climb' | 'smash' | 'combat' | 'move' | 'risk' | 'collect';

export interface ChallengeDef {
  id: string; // stable id, e.g. 'smash-8'
  /** Short card text, <= 28 chars, e.g. "Smash 8 ice blocks". */
  text: string;
  /** Longer hint shown on hover/tap. */
  hint: string;
  /** Single emoji-free icon key the renderer/UI maps to a pixel icon: 'axe','boot','ice','berry','bird','cloud','flag','heart','clock','skull','arrow-up','arrow-down','star','gem','pepper','snow'. */
  icon: string;
  category: ChallengeCategory;
  difficulty: Difficulty;
  /** Progress target (1 for yes/no challenges). */
  target: number;
  /** Ids of challenges that cannot share a card with this one (near-duplicates). */
  excludes?: string[];
}

/** Per-player, per-challenge progress tracker. Created fresh for each round. */
export interface Tracker {
  onEvent(e: SimEvent): void;
  onTick(info: TickInfo): void;
  /** 0..target. Once it reaches target it stays there. */
  progress(): number;
}

export interface Card {
  seed: number;
  /** 25 challenge ids, index = row*5+col; FREE_CELL is 'free'. */
  cells: string[];
}

/**
 * lockout: one shared card, first seat to complete a cell owns it.
 * race: everyone fills their own copy.
 * teams: lockout between TEAMS (2..6): any teammate's completion claims the cell for the team; lines are per team.
 */
export type BingoMode = 'lockout' | 'race' | 'teams';

/** Small rooms (PeerJS star) allow up to 6 seats; big rooms (mesh) up to 100. Lockout is only offered for <= 8 seats. */
export const MAX_SEATS = 100;

export interface RoundSettings {
  mode: BingoMode;
  /** Mountain + card seed. */
  seed: number;
  /** Round length in minutes (2..10). In 'race' the first line wins earlier. */
  minutes: number;
  curses: boolean;
  /** Lines needed to win (1 or 2). */
  lines: 1 | 2;
  /** Team count for mode 'teams' (2..6). Ignored otherwise. */
  teams?: number;
  /** Big rooms: claims are provisional until the host replays the player's input log (src/sim/replay.ts). */
  verify?: boolean;
}

export const DEFAULT_SETTINGS: RoundSettings = { mode: 'lockout', seed: 1, minutes: 5, curses: true, lines: 1 };

export interface SeatInfo {
  seat: number;
  name: string;
  kind: 'human' | 'bot';
  /** Palette index 0..5 (parka colour). */
  color: number;
  botLevel?: 'easy' | 'normal' | 'hard';
  /** Team index (mode 'teams'); the parka colour is then the team colour. */
  team?: number;
}

/** Seat -> host messages (the "actions"). */
export type MatchAction =
  | { a: 'done'; cell: number; tick?: number } // I completed this cell's challenge (my local tracker hit target at sim tick `tick`)
  | { a: 'alt'; floor: number; best: number } // altitude report (send at most 4x/s, only when changed)
  | { a: 'curse'; kind: CurseKind } // I used a curse charge; host picks the target (the current leader, not me)
  | { a: 'emote'; e: number } // 0..7
  /** Input log segment for replay verification (big rooms): ticks [from, from + n) — see src/sim/replay.ts. */
  | { a: 'log'; from: number; data: string; curses: [number, CurseKind][] };

export interface FeedItem {
  id: number;
  tMs: number;
  /** e.g. claim: "Ana claimed Smash 8 ice blocks", curse: "Bo cursed Ana with Whiteout". */
  kind: 'claim' | 'curse' | 'emote' | 'line' | 'summit' | 'system';
  seat: number | null;
  target?: number; // curse target / claim cell
  text: string;
  /** For curse items: the curse; the targeted client applies it once (dedupe by id). */
  curse?: CurseKind;
  emote?: number;
}

/** Everything a client needs to draw the round. Same for everyone (each client knows its own seat). */
export interface MatchView {
  settings: RoundSettings;
  card: Card;
  seats: SeatInfo[];
  /** 'countdown' (3 s), 'play', 'over'. */
  phase: 'countdown' | 'play' | 'over';
  /** ms left in the current phase. */
  msLeft: number;
  /** Lockout: owner seat per cell; teams: owner TEAM per cell (null = unclaimed). FREE_CELL is null and counts for everyone. */
  owners: (number | null)[];
  /** Race: per seat, which cells that seat has completed (bitmask of 25 bits). Lockout: same, derived from owners. */
  done: number[];
  floors: number[]; // current floor per seat
  bests: number[]; // best floor per seat
  /** Completed lines per seat (count). */
  lines: number[];
  /** Winning seat(s) when phase === 'over' (ties possible on time-out). */
  winners: number[];
  /** Why the round ended: 'bingo', 'majority' (lockout: >= 13 cells), 'time', 'blackout'. */
  endReason?: 'bingo' | 'majority' | 'time' | 'blackout';
  /** Last ~30 feed items (newest last). In big rooms similar items are merged ("12 climbers completed X"). */
  feed: FeedItem[];
  /** Teams mode: per team, cell bitmask owned and line count. */
  teamDone?: number[];
  teamLines?: number[];
  /** Winning team (teams mode, phase 'over'). */
  winTeam?: number;
  /** Seats disqualified by replay verification (their claims were revoked). */
  dq?: number[];
}

/**
 * Compact view for big rooms (> 8 seats), sent instead of MatchView through the mesh. `seats` ships only on
 * changes (seatsRev); per-seat numbers are packed arrays. src/bingo/bigview.ts provides pack/unpack:
 *   packView(v: MatchView, seatsRev: number, includeSeats: boolean): BigViewWire
 *   unpackView(w: BigViewWire, prevSeats: SeatInfo[] | null): MatchView | null   (null if seats are needed but missing)
 */
export interface BigViewWire {
  v: 1;
  seatsRev: number;
  seats?: SeatInfo[];
  /** Everything in MatchView except seats, with per-seat arrays kept as is (numbers compress fine). */
  rest: Omit<MatchView, 'seats'>;
}

/**
 * MatchHost (src/bingo/host.ts). Authoritative. Time is passed in explicitly (no Date.now inside).
 *   const host = new MatchHost(settings, seats, nowMs);
 *   host.act(seat, action, nowMs); host.update(nowMs); host.view(nowMs) -> MatchView
 * Runs the bots itself (bots don't run a World; they simulate climbing + completing cells over time by level).
 * Rules:
 *  - countdown 3000 ms, then play for settings.minutes.
 *  - 'done' is accepted only in 'play', only for a valid cell, once per seat per cell; in lockout only if unclaimed.
 *  - Lines: 5 rows, 5 cols, 2 diagonals; FREE_CELL counts for everyone. Win when a seat reaches settings.lines lines.
 *    Lockout also ends when a seat owns >= 13 cells (majority), or when no seat can still win a line (decide by most cells).
 *  - On time-out: most lines, then most cells, then highest best floor -> winners (ties allowed).
 *  - 'curse': ignored if !settings.curses. Target = the seat with most cells (then highest best floor), not the sender;
 *    adds a FeedItem with kind 'curse', target, curse. Rate limit: one curse per seat per 8 s.
 *  - 'emote': rate limit 1 per seat per 1.5 s.
 *  - Validate everything (untrusted input from the network).
 * Big rooms / teams (additions):
 *  - Up to MAX_SEATS seats. Mode 'teams': cells are owned by teams; win = first team to settings.lines lines,
 *    or team majority (>= 13 cells); timeout: most team lines, then cells, then summed best floors.
 *  - Curse targeting when seats > 6: a random non-teammate human within ±4 floors of the sender (else the closest
 *    one by floor); each seat can receive at most one curse per 6 s (others are dropped).
 *  - Feed merging when seats > 8: identical claim/completion texts within 3 s merge into one item with a count.
 *  - Verification (settings.verify): 'done' claims are applied immediately (order matters for lockout/teams),
 *    then confirmed by a ReplayVerifier (src/sim/replay.ts) fed by that seat's 'log' actions. A claim not
 *    confirmed within 20 s of its tick being covered, or contradicted by the replay, is revoked and the seat
 *    is disqualified (dq), its owned cells released. The host owns one verifier per human seat; it may run
 *    them in a worker — MatchHost exposes hooks instead of running the sim itself:
 *      onVerifyNeeded?: (seat, kind: 'log' | 'claim', payload) => void   and   verdict(seat, cell, ok: boolean, nowMs)
 */
export interface MatchHostApi {
  act(seat: number, action: MatchAction, nowMs: number): void;
  update(nowMs: number): void;
  view(nowMs: number): MatchView;
  /** True if the view changed since the last call to takeDirty() (claims, phase, feed). Altitude-only changes return 'alt'. */
  takeDirty(): 'none' | 'alt' | 'major';
}
