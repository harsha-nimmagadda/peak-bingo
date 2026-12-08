import { MatchHost, parseMatchAction, parseMatchView } from '../bingo';
import type { MatchAction, MatchView, RoundSettings, SeatInfo } from '../bingo/types';
import type { GuestSession, HostSession, Lobby, MatchStart, SlotId } from '../net';
import { GAME_ID } from './consts';

/**
 * A round link hides where the authoritative MatchHost lives: here (solo / daily / online host) or on the
 * room host (online guest). The game loop only talks to this interface.
 */
export interface RoundLink {
  /** My seat. */
  readonly seat: number;
  /** Latest view (null until the first one arrives). */
  view: MatchView | null;
  /** performance.now() when `view` was received/built (for interpolating the clock between views). */
  viewAt: number;
  /** Called after `view` changes. */
  onView(cb: (v: MatchView) => void): void;
  /** Called every frame by the game loop (local links step their MatchHost). */
  update(now: number): void;
  send(a: MatchAction): void;
  close(): void;
  /** Big rooms: the player must stream an input log and tick-stamp its claims (see sim/replay.ts). */
  readonly verify?: boolean;
}

export abstract class BaseLink implements RoundLink {
  view: MatchView | null = null;
  viewAt = 0;
  protected cb: ((v: MatchView) => void) | null = null;
  constructor(readonly seat: number) {}
  onView(cb: (v: MatchView) => void): void {
    this.cb = cb;
    if (this.view) cb(this.view);
  }
  protected setView(v: MatchView, now: number): void {
    this.view = v;
    this.viewAt = now;
    this.cb?.(v);
  }
  abstract update(now: number): void;
  abstract send(a: MatchAction): void;
  abstract close(): void;
}

/** Owns a MatchHost and steps it every frame. Used for Solo and Daily. */
export class LocalLink extends BaseLink {
  private readonly host: MatchHost;
  constructor(settings: RoundSettings, seats: SeatInfo[], seat: number) {
    super(seat);
    const now = performance.now();
    this.host = new MatchHost(settings, seats, now);
    this.setView(this.host.view(now), now);
  }
  update(now: number): void {
    this.host.update(now);
    this.host.takeDirty();
    this.setView(this.host.view(now), now);
  }
  send(a: MatchAction): void {
    this.host.act(this.seat, a, performance.now());
  }
  close(): void {
    this.cb = null;
  }
}

/** Seats for the lobby: filled slots in slot order. Online colour = seat index. */
export function seatsFromLobby(lobby: Lobby): { seats: SeatInfo[]; seatOfSlot: Map<SlotId, number> } {
  const seats: SeatInfo[] = [];
  const seatOfSlot = new Map<SlotId, number>();
  for (const s of lobby.slots) {
    if (s.kind === 'empty') continue;
    const seat = seats.length;
    seatOfSlot.set(s.id, seat);
    seats.push({
      seat,
      name: s.name || `Player ${seat + 1}`,
      kind: s.kind === 'bot' ? 'bot' : 'human',
      color: seat % 6,
      ...(s.kind === 'bot' ? { botLevel: s.botLevel ?? 'normal' } : {}),
    });
  }
  return { seats, seatOfSlot };
}

/** Online host: runs the MatchHost, broadcasts views (major immediately, altitude-only at most every 200 ms). */
export class HostLink extends BaseLink {
  private readonly host: MatchHost;
  private readonly seatOfSlot: Map<SlotId, number>;
  private lastSend = 0;
  private pendingAlt = false;

  constructor(
    private readonly session: HostSession,
    settings: RoundSettings,
    seats: SeatInfo[],
    seatOfSlot: Map<SlotId, number>,
  ) {
    super(0);
    this.seatOfSlot = seatOfSlot;
    const now = performance.now();
    this.host = new MatchHost(settings, seats, now);
    this.setView(this.host.view(now), now);
    session.onAction = (slot, raw) => {
      const seat = this.seatOfSlot.get(slot);
      const act = parseMatchAction(raw);
      if (seat === undefined || !act) return;
      this.host.act(seat, act, performance.now());
    };
    session.startMatch((slot) => this.startFor(slot, settings, seats));
    this.lastSend = now;
  }

  private startFor(slot: SlotId, settings: RoundSettings, seats: SeatInfo[]): MatchStart | null {
    const seat = this.seatOfSlot.get(slot);
    if (seat === undefined || !this.view) return null;
    return {
      game: GAME_ID,
      settings: { ...settings },
      seat,
      players: seats.map((s) => ({ seat: s.seat, name: s.name, kind: s.kind })),
      view: this.view,
      match: 0,
    };
  }

  private broadcast(): void {
    const v = this.view;
    if (!v) return;
    this.session.sendViews((slot) => (this.seatOfSlot.has(slot) ? v : undefined));
  }

  update(now: number): void {
    this.host.update(now);
    const dirty = this.host.takeDirty();
    this.setView(this.host.view(now), now);
    if (dirty === 'major') {
      this.broadcast();
      this.lastSend = now;
      this.pendingAlt = false;
    } else {
      if (dirty === 'alt') this.pendingAlt = true;
      // Heartbeat every second keeps guest clocks honest even when nothing happened.
      if ((this.pendingAlt && now - this.lastSend >= 200) || now - this.lastSend >= 1000) {
        this.broadcast();
        this.lastSend = now;
        this.pendingAlt = false;
      }
    }
  }
  send(a: MatchAction): void {
    this.host.act(0, a, performance.now());
  }
  close(): void {
    this.cb = null;
    this.session.onAction = null;
  }
}

/** Online guest: sends actions, receives validated views. */
export class GuestLink extends BaseLink {
  constructor(
    private readonly session: GuestSession,
    seat: number,
    first: MatchView,
  ) {
    super(seat);
    this.setView(first, performance.now());
    session.onView = (raw) => {
      const v = parseMatchView(raw);
      if (v) this.setView(v, performance.now());
    };
  }
  update(): void {
    /* views arrive from the network */
  }
  send(a: MatchAction): void {
    this.session.sendAction(a);
  }
  close(): void {
    this.cb = null;
    this.session.onView = null;
  }
}

export { parseMatchView };
