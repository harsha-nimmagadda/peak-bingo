import type { BigViewWire, MatchView, SeatInfo } from './types';

/** Pack a MatchView for the mesh: seats only ship when `includeSeats` (lobby changes), otherwise just their revision. */
export function packView(v: MatchView, seatsRev: number, includeSeats: boolean): BigViewWire {
  const { seats, ...rest } = v;
  const w: BigViewWire = { v: 1, seatsRev, rest: rest as BigViewWire['rest'] };
  if (includeSeats) w.seats = seats;
  return w;
}

/** Rebuild a MatchView. Returns null if the seat list is needed (none shipped and none cached) or the wire is malformed. */
export function unpackView(w: BigViewWire, prevSeats: SeatInfo[] | null): MatchView | null {
  if (!w || typeof w !== 'object' || w.v !== 1 || !w.rest || typeof w.rest !== 'object') return null;
  const seats = w.seats ?? prevSeats;
  if (!seats) return null;
  return { ...w.rest, seats } as MatchView;
}
