import { MatchHost, parseMatchAction } from '../bingo';
import { packView, unpackView } from '../bingo/bigview';
import type { MatchAction, MatchView, RoundSettings, SeatInfo } from '../bingo/types';
import type { MeshHost, MeshPlayer } from '../mesh/api';
import type { CurseKind } from '../sim/types';
import { BaseLink } from './link';
import { cellSettled } from './stats';
import { parseJoin, type BigRound } from './big/proto';
import type { VerifyIn, VerifyOut } from './verify.worker';

/** Thin client for the anti-cheat Web Worker. Without Worker support claims are accepted unverified. */
export class VerifierClient {
  private w: Worker | null = null;

  constructor(
    seed: number,
    cells: string[],
    private readonly onVerdict: (seat: number, cell: number, ok: boolean) => void,
  ) {
    try {
      if (typeof Worker === 'undefined') throw new Error('no worker');
      this.w = new Worker(new URL('./verify.worker.ts', import.meta.url), { type: 'module' });
      this.w.onmessage = (e: MessageEvent<VerifyOut>) => {
        const m = e.data;
        if (m && m.t === 'verdict') this.onVerdict(m.seat, m.cell, m.ok);
      };
      this.w.onerror = () => {
        this.w?.terminate();
        this.w = null;
      };
      this.post({ t: 'init', seed, cells });
    } catch {
      this.w = null;
    }
  }

  get active(): boolean {
    return this.w !== null;
  }
  private post(m: VerifyIn): void {
    this.w?.postMessage(m);
  }
  log(seat: number, from: number, data: string, curses: [number, CurseKind][]): void {
    this.post({ t: 'log', seat, from, data, curses });
  }
  check(seat: number, cell: number, tick: number): void {
    if (this.w) this.post({ t: 'check', seat, cell, tick });
    else queueMicrotask(() => this.onVerdict(seat, cell, true));
  }
  close(): void {
    this.w?.terminate();
    this.w = null;
  }
}

export interface BigHostLinkOpts {
  mesh: MeshHost;
  settings: RoundSettings;
  seats: SeatInfo[];
  /** authorId per seat ('' = bot). */
  ids: string[];
  round: number;
  /** A presence message arrived during the round (spectators / lobby regulars). */
  onJoin(authorId: string, name: string): void;
}

/** Big-room host: owns the MatchHost, routes actions by authorId -> seat, verifies logs, publishes packed views. */
export class BigHostLink extends BaseLink {
  readonly verify = false; // the host's own claims are not replayed
  private readonly host: MatchHost;
  private readonly seatOf = new Map<string, number>();
  private readonly checked = new Set<number>();
  private readonly banned = new Set<number>();
  private readonly ver: VerifierClient;
  private lastPub = 0;
  private lastSeats = -1e9;
  private pendingAlt = false;

  constructor(private readonly o: BigHostLinkOpts) {
    super(Math.max(0, o.ids.indexOf(o.mesh.authorId)));
    const now = performance.now();
    this.host = new MatchHost(o.settings, o.seats, now);
    o.ids.forEach((id, seat) => id && this.seatOf.set(id, seat));
    this.ver = new VerifierClient(o.settings.seed, this.host.view(now).card.cells, (seat, cell, ok) => this.host.verdict(seat, cell, ok, performance.now()));
    this.setView(this.host.view(now), now);
    o.mesh.onAction = (id, raw) => this.onAction(id, raw);
    this.publish(now, true);
  }

  private onAction(authorId: string, raw: unknown): void {
    const name = parseJoin(raw);
    if (name !== null) {
      this.o.onJoin(authorId, name);
      return;
    }
    const seat = this.seatOf.get(authorId);
    if (seat === undefined || seat === this.seat) return;
    const act = parseMatchAction(raw);
    if (!act) return;
    if (act.a === 'log') {
      this.ver.log(seat, act.from, act.data, act.curses);
      return;
    }
    if (act.a === 'done' && this.o.settings.verify) {
      const key = seat * 32 + act.cell;
      if (!this.checked.has(key)) {
        this.checked.add(key);
        this.ver.check(seat, act.cell, act.tick ?? -1);
      }
    }
    this.host.act(seat, act, performance.now());
  }

  private publish(now: number, urgent: boolean): void {
    const v = this.view;
    if (!v) return;
    const withSeats = now - this.lastSeats > 4000;
    if (withSeats) this.lastSeats = now;
    const state: BigRound = { t: 'round', round: this.o.round, ...(withSeats ? { ids: this.o.ids } : {}), wire: packView(v, 1, withSeats) };
    this.o.mesh.publish(state, urgent);
    this.lastPub = now;
    this.pendingAlt = false;
  }

  update(now: number): void {
    this.host.update(now);
    const dirty = this.host.takeDirty();
    const v = this.host.view(now);
    this.setView(v, now);
    for (const s of v.dq ?? []) {
      if (this.banned.has(s)) continue;
      this.banned.add(s);
      const id = this.o.ids[s];
      if (id) this.o.mesh.ban(id);
    }
    if (dirty === 'major') this.publish(now, true);
    else {
      if (dirty === 'alt') this.pendingAlt = true;
      if ((this.pendingAlt && now - this.lastPub >= 500) || now - this.lastPub >= 1000) this.publish(now, false);
    }
  }

  send(a: MatchAction): void {
    this.host.act(this.seat, a, performance.now());
  }

  close(): void {
    this.cb = null;
    this.o.mesh.onAction = null;
    this.ver.close();
  }
}

/** Big-room player: unpacked host views in, signed actions out (done claims are re-sent until the host shows them). */
export class BigGuestLink extends BaseLink {
  readonly verify: boolean;
  private outbox: MatchAction[] = [];
  private readonly claims = new Map<number, { act: MatchAction; at: number }>();

  constructor(
    private readonly mesh: MeshPlayer,
    seat: number,
    first: MatchView,
    readonly round: number,
  ) {
    super(seat);
    this.verify = !!first.settings.verify;
    this.setView(first, performance.now());
  }

  ingest(v: MatchView): void {
    const now = performance.now();
    this.setView(v, now);
    for (const cell of [...this.claims.keys()]) if (cellSettled(v, this.seat, cell)) this.claims.delete(cell);
  }

  update(now: number): void {
    while (this.outbox.length && this.mesh.send(this.outbox[0])) this.outbox.shift();
    if (this.view?.phase !== 'play') return;
    for (const c of this.claims.values()) {
      if (now - c.at < 3000) continue;
      c.at = now;
      this.outbox.push(c.act);
    }
  }

  send(a: MatchAction): void {
    if (a.a === 'done') this.claims.set(a.cell, { act: a, at: performance.now() });
    if (this.outbox.length || !this.mesh.send(a)) {
      // Rate-limited locally: keep what must not be lost (claims, logs, curses), drop the rest.
      if (a.a === 'done' || a.a === 'log' || a.a === 'curse') this.outbox.push(a);
    }
  }

  close(): void {
    this.cb = null;
    this.outbox = [];
  }
}

/** Unpack a BigRound with the cached seats; returns the view or null if it can't be built yet. */
export function viewOfRound(r: BigRound, prevSeats: SeatInfo[] | null): MatchView | null {
  try {
    return unpackView(r.wire, prevSeats);
  } catch {
    return null;
  }
}
