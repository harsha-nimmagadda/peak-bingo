import { CARD_CELLS, FREE_CELL, type MatchView } from '../bingo/types';

export const LINES: readonly (readonly number[])[] = (() => {
  const l: number[][] = [];
  for (let r = 0; r < 5; r++) l.push([0, 1, 2, 3, 4].map((c) => r * 5 + c));
  for (let c = 0; c < 5; c++) l.push([0, 1, 2, 3, 4].map((r) => r * 5 + c));
  l.push([0, 6, 12, 18, 24], [4, 8, 12, 16, 20]);
  return l;
})();

/** Which cells a seat has completed (FREE counts). */
export function doneCells(view: MatchView, seat: number): boolean[] {
  const out: boolean[] = [];
  const mask = view.done[seat] ?? 0;
  for (let i = 0; i < CARD_CELLS; i++) {
    if (i === FREE_CELL) out.push(true);
    else if (view.settings.mode === 'lockout') out.push(view.owners[i] === seat);
    else out.push((mask & (1 << i)) !== 0);
  }
  return out;
}

export function cellsOf(view: MatchView, seat: number): number {
  return doneCells(view, seat).filter((d, i) => d && i !== FREE_CELL).length;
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
