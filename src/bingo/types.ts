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

export type BingoMode = 'lockout' | 'race';

export interface RoundSettings {
  mode: BingoMode;
  /** Mountain + card seed. */
  seed: number;
  /** Round length in minutes (2..10). In 'race' the first line wins earlier. */
  minutes: number;
  curses: boolean;
  /** Lines needed to win (1 or 2). */
  lines: 1 | 2;
}

export const DEFAULT_SETTINGS: RoundSettings = { mode: 'lockout', seed: 1, minutes: 5, curses: true, lines: 1 };

export interface SeatInfo {
  seat: number;
  name: string;
  kind: 'human' | 'bot';
  /** Palette index 0..5 (parka colour). */
  color: number;
  botLevel?: 'easy' | 'normal' | 'hard';
}

/** Seat -> host messages (the "actions"). */
export type MatchAction =
  | { a: 'done'; cell: number } // I completed this cell's challenge (my local tracker hit target)
  | { a: 'alt'; floor: number; best: number } // altitude report (send at most 4x/s, only when changed)
  | { a: 'curse'; kind: CurseKind } // I used a curse charge; host picks the target (the current leader, not me)
  | { a: 'emote'; e: number }; // 0..7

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
  /** Lockout: owner seat per cell (null = unclaimed). FREE_CELL is null and counts for everyone. */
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
  /** Last ~30 feed items (newest last). */
  feed: FeedItem[];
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
 */
export interface MatchHostApi {
  act(seat: number, action: MatchAction, nowMs: number): void;
  update(nowMs: number): void;
  view(nowMs: number): MatchView;
  /** True if the view changed since the last call to takeDirty() (claims, phase, feed). Altitude-only changes return 'alt'. */
  takeDirty(): 'none' | 'alt' | 'major';
}
