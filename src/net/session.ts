import { MAX_SLOTS, type BotLevel, type ChatLine, type GuestSession, type HostSession, type Lobby, type LobbySlot, type MatchStart, type SlotId } from './api';
import { NetError } from './errors';
import type { PeerAccess } from './peer';
import {
  MAX_CHAT_LENGTH,
  PROTOCOL_VERSION,
  type ToGuest,
  type ToHost,
  parseToGuest,
  parseToHost,
  sanitizeChat,
  sanitizeName,
} from './protocol';
import type { Transport } from './transport';

/** No message for this long means the link is dead (pings go out every couple of seconds). */
export const DEAD_LINK_MS = 25_000;
export const PING_INTERVAL_MS = 2_000;
const HELLO_TIMEOUT_MS = 8_000;
const JOIN_TIMEOUT_MS = 12_000;
const CLOSE_DELAY_MS = 250;

export interface NetOptions {
  /** Ping interval (tests lower it). */
  pingMs?: number;
}

/** What the voice layer needs from a session. */
export interface VoiceEndpoint {
  getPeer(): import('peerjs').default | null;
  setOnCall(fn: ((call: import('peerjs').MediaConnection) => void) | null): void;
  /** Announce (or withdraw) my voice peer id in the lobby. */
  setActive(on: boolean): void;
  myId(): SlotId;
  lobby(): Lobby;
  /** Called on every lobby update. Returns an unsubscribe function. */
  subscribe(fn: (lobby: Lobby) => void): () => void;
}

function send(t: Transport | null, msg: ToHost | ToGuest): void {
  try {
    t?.send(msg);
  } catch {
    /* closing; the close handler takes over */
  }
}

const emptySlot = (id: SlotId): LobbySlot => ({ id, kind: 'empty', name: '', ready: false });

interface GuestConn {
  id: SlotId;
  t: Transport;
  lastRx: number;
  lastSeq: number;
  pid?: string;
  voice: boolean;
}

// ---------------------------------------------------------------------------------------------
// Host
// ---------------------------------------------------------------------------------------------

export class HostCore implements HostSession {
  readonly code: string;
  onLobby: HostSession['onLobby'] = null;
  onAction: HostSession['onAction'] = null;
  onChat: HostSession['onChat'] = null;
  onGuestLeft: HostSession['onGuestLeft'] = null;
  readonly voiceEndpoint: VoiceEndpoint;

  private _lobby: Lobby;
  private conns = new Map<SlotId, GuestConn>();
  private pending = new Set<Transport>();
  private inMatch = false;
  private match = 0;
  private closed = false;
  private timer: ReturnType<typeof setInterval> | null = null;
  private lastTimer = Date.now();
  private hostVoice = false;
  private voiceSubs = new Set<(l: Lobby) => void>();

  constructor(
    code: string,
    hostName: string,
    game: string,
    settings: Record<string, unknown>,
    opts: NetOptions,
    private access: PeerAccess | null,
    private destroyRoom: () => void,
  ) {
    this.code = code;
    this._lobby = {
      code,
      slots: [
        { id: 0, kind: 'host', name: sanitizeName(hostName, 'Host'), ready: true },
        ...Array.from({ length: MAX_SLOTS - 1 }, (_, i) => emptySlot(i + 1)),
      ],
      game,
      settings: { ...settings },
    };
    this.voiceEndpoint = {
      getPeer: () => this.access?.getPeer() ?? null,
      setOnCall: (fn) => this.access?.setOnCall(fn),
      setActive: (on) => {
        this.hostVoice = on && !!this.hostPid();
        this.publish();
      },
      myId: () => 0,
      lobby: () => this._lobby,
      subscribe: (fn) => {
        this.voiceSubs.add(fn);
        return () => this.voiceSubs.delete(fn);
      },
    };
    const ms = opts.pingMs ?? PING_INTERVAL_MS;
    this.timer = setInterval(() => this.tick(), ms);
  }

  get lobby(): Lobby {
    return this._lobby;
  }

  private hostPid(): string | undefined {
    return this.access?.getPeer()?.id ?? undefined;
  }

  // ---- connections ----

  /** A new guest transport (PeerJS connection or in-memory pipe). */
  accept(t: Transport): void {
    if (this.closed) {
      t.close();
      return;
    }
    this.pending.add(t);
    const timeout = setTimeout(() => {
      if (this.pending.delete(t)) t.close();
    }, HELLO_TIMEOUT_MS);
    t.onMessage = (raw) => {
      const msg = parseToHost(raw);
      if (!msg) return;
      if (this.pending.has(t)) {
        if (msg.t !== 'hello') return;
        clearTimeout(timeout);
        this.pending.delete(t);
        this.handleHello(t, msg);
        return;
      }
      const c = this.connOf(t);
      if (c) this.handle(c, msg);
    };
    t.onClose = () => {
      clearTimeout(timeout);
      this.pending.delete(t);
      const c = this.connOf(t);
      if (c) this.drop(c, 'left');
    };
  }

  private connOf(t: Transport): GuestConn | undefined {
    for (const c of this.conns.values()) if (c.t === t) return c;
    return undefined;
  }

  private reject(t: Transport, reason: string): void {
    send(t, { t: 'reject', reason });
    t.onMessage = null;
    t.onClose = null;
    setTimeout(() => t.close(), CLOSE_DELAY_MS);
  }

  private handleHello(t: Transport, msg: Extract<ToHost, { t: 'hello' }>): void {
    if (msg.v !== PROTOCOL_VERSION) return this.reject(t, 'You and the host are running different versions of the game. Refresh the page and try again.');
    if (this.inMatch) return this.reject(t, 'A match is already in progress. Try again when it ends.');
    const free = this._lobby.slots.find((s) => s.kind === 'empty');
    if (!free) return this.reject(t, `This room is full (${MAX_SLOTS} players).`);
    const id = free.id;
    const name = sanitizeName(msg.name, `Player ${id + 1}`);
    const c: GuestConn = { id, t, lastRx: Date.now(), lastSeq: -1, pid: msg.pid, voice: false };
    this.conns.set(id, c);
    this._lobby.slots[id] = { id, kind: 'guest', name, ready: false };
    send(t, { t: 'welcome', v: PROTOCOL_VERSION, id, lobby: this.snapshotLobby() });
    this.publish();
    this.systemChat(`${name} joined.`);
  }

  private handle(c: GuestConn, msg: ToHost): void {
    c.lastRx = Date.now();
    switch (msg.t) {
      case 'hello':
        return;
      case 'ready':
        if (this.inMatch) return;
        this.slot(c.id).ready = msg.ready;
        this.publish();
        return;
      case 'act':
        if (!this.inMatch || msg.seq <= c.lastSeq) return;
        c.lastSeq = msg.seq;
        this.onAction?.(c.id, msg.a);
        return;
      case 'chat':
        this.relayChat({ from: c.id, name: this.slot(c.id).name, text: msg.text });
        return;
      case 'voice':
        c.voice = msg.on && !!c.pid;
        this.publish();
        return;
      case 'bye':
        this.drop(c, 'left');
        return;
      case 'ping':
        send(c.t, { t: 'pong', ts: msg.ts });
        return;
      case 'pong': {
        const rtt = Math.max(0, Date.now() - msg.ts);
        const s = this.slot(c.id);
        const prev = s.rtt;
        s.rtt = prev === undefined ? rtt : Math.round(prev * 0.5 + rtt * 0.5);
        if (prev === undefined || Math.abs(s.rtt - prev) >= 10) this.publish();
        return;
      }
    }
  }

  private drop(c: GuestConn, why: 'left' | 'kicked' | 'timeout'): void {
    if (this.conns.get(c.id) !== c) return;
    this.conns.delete(c.id);
    c.t.onMessage = null;
    c.t.onClose = null;
    const name = this.slot(c.id).name;
    this._lobby.slots[c.id] = emptySlot(c.id);
    if (why !== 'left') setTimeout(() => c.t.close(), CLOSE_DELAY_MS);
    else c.t.close();
    this.publish();
    this.systemChat(`${name} ${why === 'kicked' ? 'was kicked' : 'left'}.`);
    if (this.inMatch) this.onGuestLeft?.(c.id);
  }

  private tick(): void {
    const now = Date.now();
    const skipped = now - this.lastTimer > 30_000; // our own timers were suspended: cannot judge links
    this.lastTimer = now;
    for (const c of [...this.conns.values()]) {
      if (skipped) c.lastRx = now;
      if (now - c.lastRx > DEAD_LINK_MS) {
        this.drop(c, 'timeout');
        continue;
      }
      send(c.t, { t: 'ping', ts: now });
    }
  }

  // ---- lobby ----

  private slot(id: SlotId): LobbySlot {
    return this._lobby.slots[id];
  }

  private snapshotLobby(): Lobby {
    const slots = this._lobby.slots.map((s) => ({ ...s }));
    for (const s of slots) delete s.voiceId;
    const hp = this.hostPid();
    if (this.hostVoice && hp) slots[0].voiceId = hp;
    for (const c of this.conns.values()) if (c.voice && c.pid) slots[c.id].voiceId = c.pid;
    return { code: this.code, game: this._lobby.game, slots, settings: { ...this._lobby.settings } };
  }

  private publish(): void {
    if (this.closed) return;
    this._lobby = this.snapshotLobby();
    const msg: ToGuest = { t: 'lobby', lobby: this._lobby };
    for (const c of this.conns.values()) send(c.t, msg);
    this.onLobby?.(this._lobby);
    for (const fn of [...this.voiceSubs]) fn(this._lobby);
  }

  setGame(game: string, settings: Record<string, unknown>): void {
    if (this.inMatch || this.closed) return;
    this._lobby.game = game;
    this._lobby.settings = { ...settings };
    for (const s of this._lobby.slots) if (s.kind === 'guest') s.ready = false;
    this.publish();
  }

  setSettings(settings: Record<string, unknown>): void {
    if (this.inMatch || this.closed) return;
    this._lobby.settings = { ...settings };
    this.publish();
  }

  setSlot(id: SlotId, kind: 'bot' | 'empty', botLevel?: BotLevel): void {
    if (this.inMatch || this.closed || !(id >= 1 && id < MAX_SLOTS)) return;
    const cur = this.slot(id);
    if (cur.kind === 'guest') {
      if (kind === 'empty') this.kick(id);
      return;
    }
    if (kind === 'bot') {
      const level = botLevel === 'easy' || botLevel === 'hard' ? botLevel : 'normal';
      this._lobby.slots[id] = { id, kind: 'bot', name: `Bot ${id + 1}`, botLevel: level, ready: true };
    } else {
      this._lobby.slots[id] = emptySlot(id);
    }
    this.publish();
  }

  kick(id: SlotId): void {
    const c = this.conns.get(id);
    if (!c) return;
    send(c.t, { t: 'closed', reason: 'You were removed from the room by the host.' });
    this.drop(c, 'kicked');
  }

  // ---- match ----

  startMatch(forSlot: (slot: SlotId) => MatchStart | null): void {
    if (this.closed) return;
    this.inMatch = true;
    this.match++;
    for (const c of this.conns.values()) {
      c.lastSeq = -1;
      const start = forSlot(c.id);
      if (start) send(c.t, { t: 'start', start: { ...start, match: this.match } });
    }
  }

  sendViews(viewFor: (slot: SlotId) => unknown): void {
    if (this.closed || !this.inMatch) return;
    for (const c of this.conns.values()) {
      const view = viewFor(c.id);
      if (view !== undefined) send(c.t, { t: 'view', view, match: this.match });
    }
  }

  returnToLobby(): void {
    if (this.closed) return;
    this.inMatch = false;
    for (const s of this._lobby.slots) if (s.kind === 'guest') s.ready = false;
    for (const c of this.conns.values()) send(c.t, { t: 'toLobby' });
    this.publish();
  }

  // ---- chat ----

  private relayChat(line: ChatLine): void {
    const msg: ToGuest = { t: 'chat', line };
    for (const c of this.conns.values()) send(c.t, msg);
    this.onChat?.(line);
  }

  private systemChat(text: string): void {
    this.relayChat({ from: null, name: '', text });
  }

  sendChat(text: string): void {
    const t = sanitizeChat(text);
    if (!t || this.closed) return;
    this.relayChat({ from: 0, name: this.slot(0).name, text: t });
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    for (const c of this.conns.values()) {
      send(c.t, { t: 'closed', reason: 'The host closed the game.' });
      c.t.onMessage = null;
      c.t.onClose = null;
    }
    for (const t of this.pending) {
      t.onMessage = null;
      t.onClose = null;
      t.close();
    }
    this.pending.clear();
    const ts = [...this.conns.values()].map((c) => c.t);
    this.conns.clear();
    this.voiceSubs.clear();
    // Give the 'closed' message time to flush before tearing the connections down.
    setTimeout(() => {
      for (const t of ts) t.close();
      this.destroyRoom();
    }, CLOSE_DELAY_MS);
  }
}

// ---------------------------------------------------------------------------------------------
// Guest
// ---------------------------------------------------------------------------------------------

export class GuestCore implements GuestSession {
  onLobby: GuestSession['onLobby'] = null;
  onMatchStart: GuestSession['onMatchStart'] = null;
  onView: GuestSession['onView'] = null;
  onReturnToLobby: GuestSession['onReturnToLobby'] = null;
  onChat: GuestSession['onChat'] = null;
  onClosed: GuestSession['onClosed'] = null;
  readonly voiceEndpoint: VoiceEndpoint;

  private _lobby!: Lobby;
  private _myId: SlotId = 0;
  private inMatch = false;
  private match = -1;
  private seq = 0;
  private closed = false;
  private lastRx = Date.now();
  private lastTimer = Date.now();
  private timer: ReturnType<typeof setInterval> | null = null;
  private voiceSubs = new Set<(l: Lobby) => void>();

  private constructor(
    readonly code: string,
    private t: Transport,
    _opts: NetOptions,
    private access: PeerAccess | null,
    private destroyRoom: () => void,
  ) {
    this.voiceEndpoint = {
      getPeer: () => this.access?.getPeer() ?? null,
      setOnCall: (fn) => this.access?.setOnCall(fn),
      setActive: (on) => send(this.t, { t: 'voice', on }),
      myId: () => this._myId,
      lobby: () => this._lobby,
      subscribe: (fn) => {
        this.voiceSubs.add(fn);
        return () => this.voiceSubs.delete(fn);
      },
    };
  }

  get lobby(): Lobby {
    return this._lobby;
  }
  get myId(): SlotId {
    return this._myId;
  }

  /**
   * Run the hello/welcome handshake over `t`. Rejects with a NetError (reason in the message) if the
   * host refuses or does not answer. `pid` is this client's PeerJS id (for voice).
   */
  static connect(
    code: string,
    t: Transport,
    name: string,
    opts: NetOptions,
    access: PeerAccess | null,
    destroyRoom: () => void,
    pid?: string,
  ): Promise<GuestCore> {
    const g = new GuestCore(code, t, opts, access, destroyRoom);
    return new Promise<GuestCore>((resolve, reject) => {
      let settled = false;
      const fail = (e: NetError) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        t.onMessage = null;
        t.onClose = null;
        t.close();
        destroyRoom();
        reject(e);
      };
      const timeout = setTimeout(() => fail(new NetError('failed')), JOIN_TIMEOUT_MS);
      t.onClose = () => fail(new NetError('failed'));
      t.onMessage = (raw) => {
        const msg = parseToGuest(raw);
        if (!msg) return;
        if (settled) return g.receive(msg);
        if (msg.t === 'reject') return fail(new NetError('rejected', msg.reason));
        if (msg.t === 'welcome') {
          if (msg.v !== PROTOCOL_VERSION) return fail(new NetError('version'));
          settled = true;
          clearTimeout(timeout);
          g._lobby = msg.lobby;
          g._myId = msg.id;
          g.lastRx = Date.now();
          t.onMessage = (r) => {
            const m = parseToGuest(r);
            if (m) g.receive(m);
          };
          t.onClose = () => g.shutdown('Connection to the host was lost.');
          g.timer = setInterval(() => g.tick(), opts.pingMs ?? PING_INTERVAL_MS);
          resolve(g);
        }
      };
      send(t, { t: 'hello', v: PROTOCOL_VERSION, name, pid });
    });
  }

  private receive(msg: ToGuest): void {
    if (this.closed) return;
    this.lastRx = Date.now();
    switch (msg.t) {
      case 'welcome':
      case 'reject':
        return;
      case 'lobby':
        this._lobby = msg.lobby;
        this.onLobby?.(msg.lobby);
        for (const fn of [...this.voiceSubs]) fn(msg.lobby);
        return;
      case 'start':
        this.inMatch = true;
        this.match = msg.start.match;
        this.onMatchStart?.(msg.start);
        return;
      case 'view':
        if (!this.inMatch || msg.match !== this.match) return;
        this.onView?.(msg.view);
        return;
      case 'toLobby':
        this.inMatch = false;
        this.match = -1;
        this.onReturnToLobby?.();
        return;
      case 'chat':
        this.onChat?.(msg.line);
        return;
      case 'closed':
        this.shutdown(msg.reason);
        return;
      case 'ping':
        send(this.t, { t: 'pong', ts: msg.ts });
        return;
      case 'pong':
        return;
    }
  }

  private tick(): void {
    const now = Date.now();
    if (now - this.lastTimer > 30_000) this.lastRx = now;
    this.lastTimer = now;
    if (now - this.lastRx > DEAD_LINK_MS) this.shutdown('Lost contact with the host.');
  }

  /** Tear down; reports `reason` via onClosed. */
  private shutdown(reason: string): void {
    if (this.closed) return;
    this.closed = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.t.onMessage = null;
    this.t.onClose = null;
    this.t.close();
    this.voiceSubs.clear();
    this.destroyRoom();
    this.onClosed?.(reason);
  }

  sendAction(action: unknown): void {
    if (this.closed || action === undefined) return;
    send(this.t, { t: 'act', a: action, seq: this.seq++ });
  }

  setReady(ready: boolean): void {
    send(this.t, { t: 'ready', ready });
  }

  sendChat(text: string): void {
    const s = sanitizeChat(text);
    if (s && s.length <= MAX_CHAT_LENGTH) send(this.t, { t: 'chat', text: s });
  }

  leave(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    send(this.t, { t: 'bye' });
    const t = this.t;
    t.onMessage = null;
    t.onClose = null;
    this.voiceSubs.clear();
    setTimeout(() => {
      t.close();
      this.destroyRoom();
    }, CLOSE_DELAY_MS);
  }
}
