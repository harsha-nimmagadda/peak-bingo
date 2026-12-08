import { MatchHost, parseMatchAction } from '../bingo';
import { packView, unpackView } from '../bingo/bigview';
import type { MatchAction, MatchView, RoundSettings, SeatInfo } from '../bingo/types';
import type { MeshHost, MeshPlayer } from '../mesh/api';
import { decodeCodes } from '../sim/replay';
import type { CurseKind } from '../sim/types';
import { BaseLink } from './link';
import { cellSettled } from './stats';
import { parseJoin, type BigRound } from './big/proto';
import type { VerifyIn, VerifyOut } from './verify.worker';
import { VerifierPool } from './verifier';

/** Client for the anti-cheat Web Worker; without Worker support it runs the same VerifierPool inline (budgeted). */
export class VerifierClient {
  private w: Worker | null = null;
  private pool: VerifierPool | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private ackCache: number[] = [];
  private ackAt = 0;

  constructor(
    seed: number,
    private readonly cells: string[],
    private readonly count: number,
    private readonly onVerdict: (seat: number, cell: number, ok: boolean) => void,
  ) {
    try {
      if (typeof Worker === 'undefined') throw new Error('no worker');
      this.w = new Worker(new URL('./verify.worker.ts', import.meta.url), { type: 'module' });
      this.w.onmessage = (e: MessageEvent<VerifyOut>) => {
        const m = e.data;
        if (m && m.t === 'verdict') this.onVerdict(m.seat, m.cell, m.ok);
        else if (m && m.t === 'acks' && Array.isArray(m.acks)) this.ackCache = m.acks;
      };
      this.w.onerror = () => this.inline(seed);
      this.post({ t: 'init', seed, cells });
    } catch {
      this.inline(seed);
    }
  }

  private inline(seed: number): void {
    this.w?.terminate();
    this.w = null;
    this.pool = new VerifierPool(seed, this.cells, this.onVerdict);
  }

  private post(m: VerifyIn): void {
    this.w?.postMessage(m);
  }
  private kick(): void {
    if (this.timer || !this.pool) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      if (this.pool?.work(8)) this.kick();
    }, 0);
  }

  log(seat: number, from: number, data: string, curses: [number, CurseKind][]): void {
    if (this.w) this.post({ t: 'log', seat, from, data, curses });
    else if (this.pool) (this.pool.log(seat, from, data, curses), this.kick());
  }
  check(seat: number, cell: number, tick: number): void {
    if (this.w) this.post({ t: 'check', seat, cell, tick });
    else if (this.pool) (this.pool.check(seat, cell, tick), this.kick());
  }
  /** Contiguous ticks received per seat (refreshed from the worker about once a second). */
  acks(now: number): number[] {
    if (this.pool) return this.pool.acks(this.count);
    if (this.w && now - this.ackAt > 500) {
      this.ackAt = now;
      this.post({ t: 'acks', count: this.count });
    }
    return this.ackCache.length ? this.ackCache : new Array<number>(this.count).fill(0);
  }
  close(): void {
    this.w?.terminate();
    this.w = null;
    this.pool = null;
    clearTimeout(this.timer);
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
  private lastReissue = 0;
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
    this.ver = new VerifierClient(o.settings.seed, this.host.view(now).card.cells, o.seats.length, (seat, cell, ok) => this.host.verdict(seat, cell, ok, performance.now()));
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
    this.host.act(seat, act, performance.now());
    // Duplicate claims are no-ops in MatchHost; only claims it actually holds as pending get a check (idempotent).
    if (act.a === 'done' && this.o.settings.verify) this.issueChecks(seat);
  }

  private issueChecks(only?: number): void {
    for (const c of this.host.pendingClaims()) if (only === undefined || c.seat === only) this.ver.check(c.seat, c.cell, c.tick);
  }

  get match(): MatchHost {
    return this.host;
  }

  private publish(now: number, urgent: boolean): void {
    const v = this.view;
    if (!v) return;
    const withSeats = now - this.lastSeats > 4000;
    if (withSeats) this.lastSeats = now;
    const state: BigRound = { t: 'round', round: this.o.round, ...(withSeats ? { ids: this.o.ids } : {}), logAck: this.ver.acks(now), wire: packView(v, 1, withSeats) };
    this.o.mesh.publish(state, urgent);
    this.lastPub = now;
    this.pendingAlt = false;
  }

  update(now: number): void {
    this.host.update(now);
    if (this.o.settings.verify && now - this.lastReissue >= 1000) {
      this.lastReissue = now;
      this.issueChecks();
    }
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
  /** Log segments the host has not acknowledged yet. */
  private segs: { from: number; to: number; act: MatchAction }[] = [];
  private ack = -1; // -1: host does not report acks
  private ackAt = 0;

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

  /** `ack` = contiguous log ticks the host holds for me (from the round message), if reported. */
  ingest(v: MatchView, ack?: number): void {
    const now = performance.now();
    this.setView(v, now);
    for (const cell of [...this.claims.keys()]) if (cellSettled(v, this.seat, cell)) this.claims.delete(cell);
    if (ack !== undefined) {
      if (ack > this.ack) this.ackAt = now;
      this.ack = Math.max(this.ack, ack);
      this.segs = this.segs.filter((s) => s.to > this.ack);
    }
  }

  update(now: number): void {
    while (this.outbox.length && this.mesh.send(this.outbox[0])) this.outbox.shift();
    if (this.view?.phase === 'over') return;
    if (this.view?.phase === 'play') {
      for (const c of this.claims.values()) {
        if (now - c.at < 3000) continue;
        c.at = now;
        this.outbox.push(c.act);
      }
    }
    // Log acks stalled for 3 s: re-send everything after the ack (the worker de-duplicates overlaps).
    if (this.segs.length && this.ack >= 0 && now - this.ackAt >= 3000) {
      this.ackAt = now;
      for (const s of this.segs.slice(0, 12)) this.outbox.push(s.act);
    }
  }

  send(a: MatchAction): void {
    if (a.a === 'done') this.claims.set(a.cell, { act: a, at: performance.now() });
    if (a.a === 'log') {
      if (this.segs.length === 0) this.ackAt = performance.now();
      this.segs.push({ from: a.from, to: a.from + (decodeCodes(a.data)?.length ?? 0), act: a });
      if (this.segs.length > 60) this.segs.shift();
    }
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
