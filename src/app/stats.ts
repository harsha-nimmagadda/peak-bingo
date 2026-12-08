import { CARD_CELLS, FREE_CELL, type MatchView } from '../bingo/types';
import { COLOR_NAMES } from './consts';

export const LINES: readonly (readonly number[])[] = (() => {
  const l: number[][] = [];
  for (let r = 0; r < 5; r++) l.push([0, 1, 2, 3, 4].map((c) => r * 5 + c));
  for (let c = 0; c < 5; c++) l.push([0, 1, 2, 3, 4].map((r) => r * 5 + c));
  l.push([0, 6, 12, 18, 24], [4, 8, 12, 16, 20]);
  return l;
})();

const popcount = (m: number): number => {
  let n = 0;
  for (let x = m >>> 0; x; x &= x - 1) n++;
  return n;
};
const NO_FREE = ~(1 << FREE_CELL);

/** Big rooms (mesh) switch the HUD to leaderboards. */
export const isBig = (view: MatchView): boolean => view.seats.length > 8;

/** Team index of a seat in teams mode, else null. */
export function teamOf(view: MatchView, seat: number): number | null {
  if (view.settings.mode !== 'teams') return null;
  const t = view.seats[seat]?.team;
  return t === undefined ? null : t;
}

export const teamName = (t: number): string => `${COLOR_NAMES[t] ?? 'Team'} team`;

/** Which cells a seat has completed (FREE counts). Teams: the seat's team. */
export function doneCells(view: MatchView, seat: number): boolean[] {
  const out: boolean[] = [];
  const team = teamOf(view, seat);
  const mask = team !== null ? (view.teamDone?.[team] ?? 0) : (view.done[seat] ?? 0);
  for (let i = 0; i < CARD_CELLS; i++) {
    if (i === FREE_CELL) out.push(true);
    else if (view.settings.mode === 'lockout') out.push(view.owners[i] === seat);
    else out.push((mask & (1 << i)) !== 0);
  }
  return out;
}

/** Cells done by this seat (teams: by its team). */
export function cellsOf(view: MatchView, seat: number): number {
  const team = teamOf(view, seat);
  if (team !== null) return popcount((view.teamDone?.[team] ?? 0) & NO_FREE & 0x1ffffff);
  if (view.settings.mode === 'lockout') return doneCells(view, seat).filter((d, i) => d && i !== FREE_CELL).length;
  return popcount((view.done[seat] ?? 0) & NO_FREE & 0x1ffffff);
}

/** Cells this seat personally completed (teams: its own contribution, for MVPs). */
export function ownCells(view: MatchView, seat: number): number {
  return popcount((view.done[seat] ?? 0) & NO_FREE & 0x1ffffff);
}

export function linesOf(view: MatchView, seat: number): number {
  const team = teamOf(view, seat);
  return team !== null ? (view.teamLines?.[team] ?? 0) : (view.lines[seat] ?? 0);
}

export const isDq = (view: MatchView, seat: number): boolean => !!view.dq?.includes(seat);

/** Seats best-first: race = cells, lines, best floor (teams: own contribution first). Disqualified seats last. */
export function rankSeats(view: MatchView, seats?: number[]): number[] {
  const list = seats ?? view.seats.map((_, i) => i);
  const key = (i: number) => (view.settings.mode === 'teams' ? ownCells(view, i) : cellsOf(view, i));
  const dq = new Set(view.dq ?? []);
  return list.slice().sort((a, b) => Number(dq.has(a)) - Number(dq.has(b)) || key(b) - key(a) || (view.settings.mode === 'teams' ? 0 : linesOf(view, b) - linesOf(view, a)) || (view.bests[b] ?? 0) - (view.bests[a] ?? 0) || a - b);
}

/** Team indices best-first: lines, cells, summed best floors. */
export function rankTeams(view: MatchView): number[] {
  const n = view.settings.teams ?? 0;
  const sum = new Array<number>(n).fill(0);
  view.seats.forEach((s, i) => {
    if (s.team !== undefined && s.team < n) sum[s.team] = sum[s.team]! + (view.bests[i] ?? 0);
  });
  const cells = (t: number) => popcount((view.teamDone?.[t] ?? 0) & NO_FREE & 0x1ffffff);
  return Array.from({ length: n }, (_, i) => i).sort((a, b) => (view.teamLines?.[b] ?? 0) - (view.teamLines?.[a] ?? 0) || cells(b) - cells(a) || sum[b]! - sum[a]! || a - b);
}

export function didWin(view: MatchView, seat: number): boolean {
  if (view.settings.mode === 'teams') {
    const t = teamOf(view, seat);
    return t !== null && view.winTeam === t;
  }
  return view.winners.includes(seat);
}

/** Has this cell been resolved for the seat (done in race, owned in lockout/teams)? */
export function cellSettled(view: MatchView, seat: number, cell: number): boolean {
  if (view.settings.mode === 'race') return ((view.done[seat] ?? 0) & (1 << cell)) !== 0;
  return view.owners[cell] !== null && view.owners[cell] !== undefined;
}

/** Cells that would complete a line for this seat (one away). */
export function nearCells(view: MatchView, seat: number): Set<number> {
  const done = doneCells(view, seat);
  const near = new Set<number>();
  for (const line of LINES) {
    const missing = line.filter((i) => !done[i]);
    if (missing.length !== 1) continue;
    const m = missing[0];
    if (view.settings.mode === 'lockout' && view.owners[m] !== null && view.owners[m] !== undefined) continue;
    near.add(m);
  }
  return near;
}

export function winnerNames(view: MatchView): string {
  if (view.settings.mode === 'teams') return view.winTeam !== undefined ? teamName(view.winTeam) : 'Nobody';
  const names = view.winners.map((s) => view.seats[s]?.name ?? '?');
  return names.length ? names.join(' & ') : 'Nobody';
}

export function fmtTime(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export const REASONS: Record<string, string> = {
  bingo: 'Completed a line',
  majority: 'Claimed most of the card',
  time: 'Time ran out',
  blackout: 'No lines left to make',
};
