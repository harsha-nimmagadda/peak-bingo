// The mesh node: one class for host and player, transport-agnostic (real WebRTC or the in-memory test hub).
//
// Wire format: JSON text frames on a data channel, {t: 'hello'|'dist'|'state'|'act'|'g', ...}.
//   hello  {v, role, authorId, pk, hops|null, nick, now}   first frame each way; pk binds authorId (= hash(pk))
//   dist   {h|null}                                        my hop distance to the host changed
//   state  {rev, hops, pk, bans[], body, sig}              host-signed over rev+bans+body; flooded outward
//   act    {id, ttl, pk, asig, body}                       author-signed, routed toward the host
//   g      {k:'chat'|'hb', id, ttl, pk, asig, hsig?, body} author-signed gossip, flooded (hsig = host co-signature)
// Misbehaviour scoring, ban threshold, rate limits and the key-rotation limit follow P2PCast swarm A1/A6.

import { AUTHOR_ID_RE, RoomCrypto, authorIdOf, createAuthorIdentity, gossipSigningBytes, importPublicKey, roomIdFromPublicKey,
  sign, stateSigningBytes, verify, type Identity } from './crypto';
import { Peer, type ChannelLike } from './peer';
import { fromBase64Url, isNum, isObj, isStr, randomId, textEncoder, toBase64Url, type Json } from './util';
import type { MeshChat, MeshStats } from './api';

export const PROTOCOL_VERSION = 1;
export const MAX_STATE_BYTES = 48 * 1024;
export const MAX_ACTION_BYTES = 8 * 1024;
export const MAX_CHAT_LEN = 500;
export const MAX_NICK_LEN = 32;
export const ACT_TTL = 12;
export const GOSSIP_TTL = 10;
const MAX_BANS = 500;
const MAX_HOPS = 32;
const ACT_ID_RE = /^([A-Za-z0-9_-]{12})\.[A-Za-z0-9]{4,32}$/;

/** Misbehaviour points (P2PCast PTS, minus the media ones). */
export const PTS = { badSig: 5, spoof: 5, malformed: 2, unknown: 2, oversize: 5, skew: 2, flood: 2 } as const;

export interface MeshTuning {
  minPeers: number;
  maxPeers: number;
  banScore: number;
  scoreDecayMs: number;
  heartbeatMs: number;
  publishGapMs: number;
  helloTimeoutMs: number;
  needPeersIntervalMs: number;
  maxClockSkewMs: number;
  chatRatePerSec: number; chatBurst: number;
  actRatePerSec: number; actBurst: number;
  newHeartbeatAuthorsPerMin: number;
  newActionAuthorsPerMin: number;
  newMessageAuthorsPerMin: number;
  /** frames per second per neighbour; excess dropped, points at 2x. */
  framesPerPeerPerSec: number;
}

export const DEFAULTS = {
  player: { minPeers: 4, maxPeers: 8 },
  host: { minPeers: 8, maxPeers: 16 },
  banScore: 10,
  scoreDecayMs: 60000,
  heartbeatMs: 5000,
  publishGapMs: 500,
  helloTimeoutMs: 15000,
  needPeersIntervalMs: 15000,
  maxClockSkewMs: 120000,
  chatRatePerSec: 1, chatBurst: 3,
  actRatePerSec: 8, actBurst: 8,
  // a room holds <= 100 players and relays near the host legitimately carry all of them within seconds
  newHeartbeatAuthorsPerMin: 150,
  newActionAuthorsPerMin: 150,
  newMessageAuthorsPerMin: 60,
  framesPerPeerPerSec: 400,
} as const;

export function makeTuning(role: 'host' | 'player', over: Partial<MeshTuning> = {}): MeshTuning {
  const { player, host, ...rest } = DEFAULTS;
  return { ...rest, ...(role === 'host' ? host : player), ...over };
}

/** How a node finds neighbours: the real signaling stack or the in-memory hub. */
export interface Network {
  start(node: MeshNode): void;
  stop(): void;
  /** Ask for (more) neighbours now. */
  announce(): void;
  transports(): Record<string, number>;
}

interface Bucket { tokens: number; at: number }
interface AuthorState { chat?: Bucket; hb?: Bucket; act?: Bucket }
interface Ident { key: CryptoKey; authorId: string }
interface StateEnv { rev: number; pk: string; bans: string[]; body: string; sig: string }

function take(b: Bucket | undefined, ratePerSec: number, burst: number, now: number): Bucket | null {
  const x = b ?? { tokens: burst, at: now };
  x.tokens = Math.min(burst, x.tokens + ((now - x.at) / 1000) * ratePerSec);
  x.at = now;
  if (x.tokens < 1) return null;
  x.tokens -= 1;
  return x;
}

export class MeshNode {
  readonly roomId: string;
  readonly authorId: string;
  readonly role: 'host' | 'player';
  readonly cfg: MeshTuning;

  onAction: ((authorId: string, action: unknown) => void) | null = null;
  onState: ((state: unknown) => void) | null = null;
  onChat: ((c: MeshChat) => void) | null = null;
  onStats: ((s: MeshStats) => void) | null = null;
  onLost: ((reason: string) => void) | null = null;

  /** Debug / test counters. */
  readonly debug = { statesAccepted: 0, statesRejected: 0, actsRelayed: 0, actsDelivered: 0, chatsDropped: 0, undecryptable: 0 };

  private peers = new Map<string, Peer>();
  private bannedPeers = new Set<string>();
  private bans = new Set<string>();
  private seen = new Map<string, number>();
  private authors = new Map<string, AuthorState>();
  private idents = new Map<string, Promise<Ident | null>>();
  private heartbeats = new Map<string, { ts: number; role: string }>();
  private closed = false;

  // state
  private rev = 0;                  // newest verified (player) or published (host) rev
  private inflightRev = new Set<number>();
  private lastEnv: StateEnv | null = null;
  private lastJson: string | null = null;
  private delivered = 0;
  private haveState = false;
  hops: number;
  private lastHostSeen = Date.now();
  private lostFired = false;
  // host publishing
  private pendingPub: { rev: number; json: string } | null = null;
  private pubTimer: ReturnType<typeof setTimeout> | null = null;
  private lastPubAt = 0;
  private pubChain: Promise<void> = Promise.resolve();
  // local limits
  private chatBucket: Bucket | undefined;
  private actBucket: Bucket | undefined;

  private timer: ReturnType<typeof setInterval>;
  private lastHb = 0;
  private lastNeed = 0;
  private lastStats = 0;

  constructor(readonly opts: {
    role: 'host' | 'player'; nick: string; crypto: RoomCrypto; author: Identity; network: Network; tuning?: Partial<MeshTuning>;
  }) {
    this.role = opts.role;
    this.roomId = opts.crypto.roomId;
    this.authorId = opts.author.id;
    this.cfg = makeTuning(opts.role, opts.tuning);
    this.hops = opts.role === 'host' ? 0 : Infinity;
    this.haveState = opts.role === 'host';
    this.timer = setInterval(() => this.tick(), 1000);
  }

  static async create(role: 'host' | 'player', nick: string, crypto: RoomCrypto, network: Network, tuning?: Partial<MeshTuning>): Promise<MeshNode> {
    const author = await createAuthorIdentity();
    return new MeshNode({ role, nick: nick.slice(0, MAX_NICK_LEN), crypto, author, network, tuning });
  }

  /** Start discovery. Separate from the constructor so tests/hub can finish wiring first. */
  start(): void {
    this.opts.network.start(this);
    this.lastNeed = Date.now();
    this.lastHb = Date.now() - this.cfg.heartbeatMs + 600 + Math.random() * 600; // first heartbeat ~1 s in
  }

  // ================================================================ peers / limits

  get peerCount(): number { return this.peers.size; }
  wantPeers(): number {
    const n = this.peers.size;
    const { minPeers, maxPeers } = this.cfg;
    if (this.closed) return 0;
    if (n < minPeers) return maxPeers - n;
    return n < maxPeers ? 1 : 0;
  }
  /** True if connected, or banned, so signaling never reconnects a peer that misbehaved. */
  hasPeer(peerId: string): boolean { return this.peers.has(peerId) || this.bannedPeers.has(peerId); }
  get freeSlots(): number { return Math.max(0, this.cfg.maxPeers - this.peers.size); }

  /** Debug view of neighbours. */
  neighbours(): Array<{ peerId: string; authorId: string | null; hops: number; score: number; role: string | null }> {
    return [...this.peers.values()].map((p) => ({ peerId: p.peerId, authorId: p.authorId, hops: p.hops, score: p.score, role: p.role }));
  }
  peerHandle(peerId: string): Peer | undefined { return this.peers.get(peerId); }
  get bannedPeerCount(): number { return this.bannedPeers.size; }
  banList(): string[] { return [...this.bans]; }

  attach(peerId: string, channel: ChannelLike, pc: RTCPeerConnection | null, transport: string): boolean {
    const reject = (): false => {
      try { channel.close(); } catch { /* ignore */ }
      try { pc?.close(); } catch { /* ignore */ }
      return false;
    };
    if (this.closed || !peerId || this.peers.has(peerId) || this.bannedPeers.has(peerId)) return reject();
    if (this.peers.size >= this.cfg.maxPeers) return reject();
    const peer = new Peer(peerId, channel, pc, transport);
    this.peers.set(peerId, peer);
    peer.onFrame = (m) => {
      if (!this.volumeOk(peer)) return;
      peer.chain = peer.chain.then(() => this.handle(peer, m)).catch((err) => console.warn('[mesh] handler failed', err));
    };
    peer.onMisbehave = (kind, reason, fatal) => {
      this.penalize(peer, PTS[kind], `${kind}: ${reason}`);
      if (fatal) peer.close(`protocol error: ${reason}`);
    };
    peer.onClose = (reason) => this.onPeerClose(peer, reason);
    peer.send({
      t: 'hello', v: PROTOCOL_VERSION, role: this.role, authorId: this.authorId, pk: toBase64Url(this.opts.author.publicKeyRaw),
      hops: Number.isFinite(this.hops) ? this.hops : null, nick: this.opts.nick, now: Date.now(),
    });
    return true;
  }

  private onPeerClose(peer: Peer, _reason: string): void {
    if (this.peers.get(peer.peerId) !== peer) return;
    this.peers.delete(peer.peerId);
    this.recomputeHops();
    if (!this.closed && this.peers.size < this.cfg.minPeers) this.needPeers(true);
  }

  private needPeers(force: boolean): void {
    const t = Date.now();
    if (!force && t - this.lastNeed < this.cfg.needPeersIntervalMs) return;
    this.lastNeed = t;
    this.opts.network.announce();
  }

  private penalize(peer: Peer, points: number, reason: string): void {
    if (!points || peer.closed || this.closed) return;
    peer.score += points;
    if (peer.score >= this.cfg.banScore) this.banPeer(peer, `misbehaviour (${peer.score} pts): ${reason}`);
  }

  private banPeer(peer: Peer, reason: string): void {
    this.bannedPeers.add(peer.peerId);
    peer.close(reason);
  }

  /** Per-neighbour frames/sec cap; excess dropped, a flood point per second past 2x. */
  private volumeOk(peer: Peer): boolean {
    const sec = Math.floor(Date.now() / 1000);
    const v = peer.vol;
    if (v.sec !== sec) { v.sec = sec; v.n = 0; v.fined = false; }
    v.n++;
    const cap = this.cfg.framesPerPeerPerSec;
    if (v.n <= cap) return true;
    if (v.n > cap * 2 && !v.fined) { v.fined = true; this.penalize(peer, PTS.flood, 'frame flood'); }
    return false;
  }

  /** Per-neighbour budget of authorIds it may introduce per minute (key-rotation sybil limit). */
  private introduce(peer: Peer, key: string, perMin: number): boolean {
    const t = Date.now();
    const arr = peer.introduced[key] ?? (peer.introduced[key] = []);
    while (arr.length && t - (arr[0] as number) > 60000) arr.shift();
    if (arr.length >= perMin) return false;
    arr.push(t);
    return true;
  }

  // ================================================================ dispatch

  private async handle(peer: Peer, m: Json): Promise<void> {
    if (peer.closed || this.closed) return;
    const t = m.t as string;
    if (!peer.helloOk && t !== 'hello') { this.penalize(peer, PTS.malformed, 'frame before hello'); return; }
    switch (t) {
      case 'hello': return this.onHello(peer, m);
      case 'dist': return this.onDist(peer, m);
      case 'state': return this.onStateFrame(peer, m);
      case 'act': return this.onSigned(peer, m, 'act');
      case 'g': return this.onSigned(peer, m, m.k === 'chat' ? 'chat' : m.k === 'hb' ? 'hb' : 'bad');
      default: this.penalize(peer, PTS.unknown, `unknown frame ${String(t).slice(0, 16)}`);
    }
  }

  private async onHello(peer: Peer, m: Json): Promise<void> {
    if (peer.helloOk) { this.penalize(peer, PTS.malformed, 'second hello'); return; }
    if (!isNum(m.v) || !(m.role === 'host' || m.role === 'player') || !isStr(m.authorId, 12) || !AUTHOR_ID_RE.test(m.authorId)
      || !isStr(m.pk, 120) || !isStr(m.nick, 200) || !(m.hops === null || (Number.isInteger(m.hops) && (m.hops as number) >= 0 && (m.hops as number) <= 64))) {
      this.penalize(peer, PTS.malformed, 'bad hello'); return;
    }
    if (m.v !== PROTOCOL_VERSION) { peer.close('protocol version mismatch'); return; }
    let raw: Uint8Array;
    try { raw = fromBase64Url(m.pk); } catch { this.penalize(peer, PTS.malformed, 'bad hello key'); return; }
    if ((await authorIdOf(raw)) !== m.authorId) { this.penalize(peer, PTS.spoof, 'hello authorId not bound to key'); return; }
    if (this.bans.has(m.authorId)) { this.banPeer(peer, 'banned author'); return; }
    peer.role = m.role;
    peer.authorId = m.authorId;
    peer.nick = m.nick.slice(0, MAX_NICK_LEN);
    peer.hops = m.hops === null ? Infinity : (m.hops as number);
    peer.helloOk = true;
    this.recomputeHops();
    this.sendState(peer);
  }

  private onDist(peer: Peer, m: Json): void {
    if (!(m.h === null || (Number.isInteger(m.h) && (m.h as number) >= 0 && (m.h as number) <= 64))) { this.penalize(peer, PTS.malformed, 'bad dist'); return; }
    peer.hops = m.h === null ? Infinity : (m.h as number);
    this.recomputeHops();
  }

  /** My distance = 1 + the nearest neighbour's. Broadcast on change. */
  private recomputeHops(): void {
    if (this.role === 'host') return;
    let best = Infinity;
    for (const p of this.peers.values()) if (p.helloOk && p.hops < best) best = p.hops;
    let h = best + 1;
    if (!(h <= MAX_HOPS)) h = Infinity;
    if (h === this.hops) return;
    this.hops = h;
    const frame = JSON.stringify({ t: 'dist', h: Number.isFinite(h) ? h : null });
    for (const p of this.peers.values()) if (p.helloOk) p.sendRaw(frame);
  }

  // ================================================================ STATE (host -> everyone)

  private envFrame(env: StateEnv): string {
    return JSON.stringify({ t: 'state', rev: env.rev, hops: this.hops, pk: env.pk, bans: env.bans, body: env.body, sig: env.sig });
  }

  private sendState(peer: Peer): void {
    const env = this.lastEnv;
    if (!env || !peer.helloOk || peer.rev >= env.rev || !Number.isFinite(this.hops)) return;
    peer.rev = env.rev;
    peer.sendRaw(this.envFrame(env));
  }

  private floodState(except: Peer | null): void {
    const env = this.lastEnv;
    if (!env || !Number.isFinite(this.hops)) return;
    const frame = this.envFrame(env);
    for (const p of this.peers.values()) {
      if (p === except || !p.helloOk || p.rev >= env.rev) continue;
      p.rev = env.rev;
      p.sendRaw(frame);
    }
  }

  private async onStateFrame(peer: Peer, m: Json): Promise<void> {
    if (!Number.isInteger(m.rev) || (m.rev as number) < 1 || !Number.isInteger(m.hops) || (m.hops as number) < 0 || (m.hops as number) > 64
      || !isStr(m.pk, 120) || !Array.isArray(m.bans) || m.bans.length > MAX_BANS || !isStr(m.body, 112 * 1024) || !isStr(m.sig, 120)) {
      this.penalize(peer, PTS.malformed, 'bad state'); return;
    }
    const rev = m.rev as number;
    const bans = m.bans as unknown[];
    if (!bans.every((b) => typeof b === 'string' && AUTHOR_ID_RE.test(b))) { this.penalize(peer, PTS.malformed, 'bad ban list'); return; }
    if (rev <= this.rev || this.inflightRev.has(rev)) { peer.rev = Math.max(peer.rev, rev); return; }
    this.inflightRev.add(rev);
    try {
      const c = this.opts.crypto;
      let raw: Uint8Array;
      try { raw = fromBase64Url(m.pk as string); } catch { this.penalize(peer, PTS.malformed, 'bad host key'); return; }
      if (!c.hostKey && !(await c.adoptHostKey(raw))) { this.debug.statesRejected++; this.penalize(peer, PTS.spoof, 'host key does not match room'); return; }
      if (c.hostKeyRaw && toBase64Url(c.hostKeyRaw) !== m.pk) { this.debug.statesRejected++; this.penalize(peer, PTS.spoof, 'host key mismatch'); return; }
      let sig: Uint8Array;
      try { sig = fromBase64Url(m.sig as string); } catch { this.penalize(peer, PTS.malformed, 'bad state sig encoding'); return; }
      if (!c.hostKey || !(await verify(c.hostKey, sig, stateSigningBytes(rev, bans as string[], m.body as string)))) {
        this.debug.statesRejected++;
        this.penalize(peer, PTS.badSig, 'forged state'); return;
      }
      if (rev <= this.rev) { peer.rev = Math.max(peer.rev, rev); return; }
      // accepted
      this.rev = rev;
      this.haveState = true;
      this.debug.statesAccepted++;
      this.markHostSeen();
      peer.rev = rev;
      peer.hops = m.hops as number;
      this.lastEnv = { rev, pk: m.pk as string, bans: bans as string[], body: m.body as string, sig: m.sig as string };
      this.addBans(bans as string[]);
      this.recomputeHops();
      this.floodState(peer);
      this.dropBannedNeighbours(); // after the flood, so the banned neighbour still learns it was banned
      void this.deliverState(this.lastEnv);
    } finally {
      this.inflightRev.delete(rev);
    }
  }

  private async deliverState(env: StateEnv): Promise<void> {
    let value: unknown;
    try { value = JSON.parse(await this.opts.crypto.open(env.body)); }
    catch { this.debug.undecryptable++; return; }
    if (env.rev <= this.delivered || this.closed) return;
    this.delivered = env.rev;
    try { this.onState?.(value); } catch (err) { console.error('[mesh] onState handler failed', err); }
  }

  private addBans(list: string[]): void {
    for (const a of list) if (!this.bans.has(a)) { this.bans.add(a); this.heartbeats.delete(a); }
    if (this.bans.has(this.authorId) && this.role === 'player') this.fireLost('banned');
  }

  /** Drop neighbours whose author is banned (after the state that announces the ban has been sent on). */
  private dropBannedNeighbours(): void {
    for (const p of [...this.peers.values()]) if (p.authorId && this.bans.has(p.authorId)) this.banPeer(p, 'banned author');
  }

  // ================================================================ signed messages (act / chat / hb)

  private lookup(pkB64: string): Promise<Ident | null> {
    let p = this.idents.get(pkB64);
    if (!p) {
      p = (async () => {
        try {
          const raw = fromBase64Url(pkB64);
          if (raw.length !== 65) return null;
          return { key: await importPublicKey(raw), authorId: await authorIdOf(raw) };
        } catch { return null; }
      })();
      this.idents.set(pkB64, p);
      if (this.idents.size > 600) this.idents.delete(this.idents.keys().next().value as string);
    }
    return p;
  }

  private markSeen(id: string): void {
    this.seen.set(id, Date.now());
    if (this.seen.size > 8000) {
      let n = 4000;
      for (const k of this.seen.keys()) { this.seen.delete(k); if (--n <= 0) break; }
    }
  }

  private authorState(id: string): AuthorState {
    let a = this.authors.get(id);
    if (!a) { a = {}; this.authors.set(id, a); if (this.authors.size > 2000) this.authors.delete(this.authors.keys().next().value as string); }
    return a;
  }

  private async onSigned(from: Peer, m: Json, kind: 'act' | 'chat' | 'hb' | 'bad'): Promise<void> {
    const ttlMax = kind === 'act' ? ACT_TTL : GOSSIP_TTL;
    const maxBody = kind === 'act' ? 12 * 1024 : 4 * 1024;
    if (kind === 'bad' || !isStr(m.id, 48) || !ACT_ID_RE.test(m.id) || !Number.isInteger(m.ttl) || (m.ttl as number) < 0 || (m.ttl as number) > ttlMax
      || !isStr(m.pk, 120) || !isStr(m.asig, 120) || !isStr(m.body, maxBody) || (m.hsig !== undefined && !isStr(m.hsig, 120))) {
      this.penalize(from, PTS.malformed, `bad ${kind}`); return;
    }
    const id = m.id; const ttl = m.ttl as number; const body = m.body;
    if (this.seen.has(id)) return;
    this.markSeen(id);
    const fail = (pts: number, why: string): void => { this.seen.delete(id); this.penalize(from, pts, why); };

    const ident = await this.lookup(m.pk);
    if (!ident) { fail(PTS.badSig, 'bad author key'); return; }
    const authorId = ident.authorId;
    if ((ACT_ID_RE.exec(id) as RegExpExecArray)[1] !== authorId) { fail(PTS.spoof, 'id not bound to key'); return; }
    if (authorId === this.authorId) return; // replay of our own
    if (this.bans.has(authorId)) return;
    const direct = ttl === ttlMax;
    if (direct && from.authorId !== authorId) { fail(PTS.spoof, 'originated as another author'); return; }
    const known = this.authors.has(authorId);
    if (!known) {
      const key = kind === 'hb' ? 'hb' : kind === 'act' ? 'act' : 'msg';
      const cap = kind === 'hb' ? this.cfg.newHeartbeatAuthorsPerMin : kind === 'act' ? this.cfg.newActionAuthorsPerMin : this.cfg.newMessageAuthorsPerMin;
      if (!this.introduce(from, key, cap)) { this.seen.delete(id); return; }
    }
    let sig: Uint8Array;
    try { sig = fromBase64Url(m.asig); } catch { fail(PTS.malformed, 'bad sig encoding'); return; }
    if (!(await verify(ident.key, sig, gossipSigningBytes(kind, id, body)))) { fail(PTS.badSig, `forged ${kind} signature`); return; }

    let fromHost = false;
    if (typeof m.hsig === 'string') {
      const hk = this.opts.crypto.hostKey;
      if (hk) {
        let hs: Uint8Array | null = null;
        try { hs = fromBase64Url(m.hsig); } catch { /* handled below */ }
        if (!hs || !(await verify(hk, hs, gossipSigningBytes(kind, id, body)))) { fail(PTS.badSig, 'bad host co-signature'); return; }
        fromHost = true;
      }
    }

    // per-author rate limits (relays tolerate one extra burst token; only the origin's neighbour is fined)
    const a = this.authorState(authorId);
    const now = Date.now();
    const c = this.cfg;
    const bucket = kind === 'act' ? take(a.act, c.actRatePerSec * 1.5, c.actBurst * 2, now)
      : kind === 'chat' ? take(a.chat, c.chatRatePerSec, c.chatBurst + 1, now)
        : take(a.hb, 1, 3, now);
    if (!bucket) {
      this.debug.chatsDropped++;
      if (direct) this.penalize(from, PTS.flood, `${kind} rate limit`);
      return;
    }
    if (kind === 'act') a.act = bucket; else if (kind === 'chat') a.chat = bucket; else a.hb = bucket;
    this.authors.delete(authorId); this.authors.set(authorId, a); // LRU refresh

    if (kind === 'act') { await this.routeAct(from, m, id, ttl, authorId, body); return; }
    if (ttl > 1) {
      const frame = JSON.stringify({ ...m, ttl: ttl - 1 });
      for (const p of this.peers.values()) if (p !== from && p.helloOk) p.sendRaw(frame);
    }
    let parsed: unknown;
    try { parsed = JSON.parse(await this.opts.crypto.open(body)); } catch { this.debug.undecryptable++; return; }
    if (!isObj(parsed)) return;
    if (kind === 'hb') {
      const role = parsed.role === 'host' ? 'host' : 'player';
      if (role === 'host' && !fromHost) return; // unprovable host claims are ignored
      this.heartbeats.set(authorId, { ts: now, role });
      if (role === 'host') this.markHostSeen();
      return;
    }
    const text = parsed.text; const nick = parsed.nick; const ts = parsed.ts;
    if (!isStr(text, MAX_CHAT_LEN) || !isStr(nick, MAX_NICK_LEN) || !text.trim() || !isNum(ts)) { this.penalize(from, PTS.malformed, 'bad chat body'); return; }
    if (Math.abs(now - ts) > c.maxClockSkewMs) { if (direct) this.penalize(from, PTS.skew, 'chat clock skew'); return; }
    try { this.onChat?.({ id, authorId, nick, text, ts, fromHost, self: false }); } catch (err) { console.error('[mesh] onChat failed', err); }
  }

  // ================================================================ routing of actions

  /** Neighbours to hand an action to: the 2 with the lowest known hops that are closer than us, else everyone. */
  private actTargets(from: Peer | null): Peer[] {
    const cands = [...this.peers.values()].filter((p) => p !== from && p.helloOk && !p.closed);
    const closer = cands.filter((p) => p.hops < this.hops).sort((x, y) => x.hops - y.hops);
    return closer.length ? closer.slice(0, 2) : cands;
  }

  private async routeAct(from: Peer | null, m: Json, id: string, ttl: number, authorId: string, body: string): Promise<void> {
    if (this.role === 'host') {
      let action: unknown;
      try { action = JSON.parse(await this.opts.crypto.open(body)); } catch { this.debug.undecryptable++; return; }
      this.debug.actsDelivered++;
      try { this.onAction?.(authorId, action); } catch (err) { console.error('[mesh] onAction failed', err); }
      return;
    }
    if (ttl <= 1) return;
    const frame = JSON.stringify({ t: 'act', id, ttl: ttl - 1, pk: m.pk, asig: m.asig, body });
    this.debug.actsRelayed++;
    for (const p of this.actTargets(from)) p.sendRaw(frame);
  }

  // ================================================================ public API (host + player)

  /** Player: sign and route an action toward the host. */
  send(action: unknown): boolean {
    if (this.closed || this.role !== 'player') return false;
    let json: string;
    try { json = JSON.stringify(action); } catch { return false; }
    if (json === undefined || textEncoder.encode(json).length > MAX_ACTION_BYTES) return false;
    const b = take(this.actBucket, this.cfg.actRatePerSec, this.cfg.actBurst, Date.now());
    if (!b) return false;
    this.actBucket = b;
    void this.originateAct(json);
    return true;
  }

  private async originateAct(json: string): Promise<void> {
    try {
      const id = `${this.authorId}.${randomId(10)}`;
      const body = await this.opts.crypto.seal(json);
      const asig = toBase64Url(await sign(this.opts.author.privateKey, gossipSigningBytes('act', id, body)));
      this.markSeen(id);
      const frame = JSON.stringify({ t: 'act', id, ttl: ACT_TTL, pk: toBase64Url(this.opts.author.publicKeyRaw), asig, body });
      for (const p of this.actTargets(null)) p.sendRaw(frame);
    } catch (err) { console.warn('[mesh] send failed', err); }
  }

  sendChat(text: string, bypassLimit = false): void {
    text = String(text).trim().slice(0, MAX_CHAT_LEN);
    if (!text || this.closed) return;
    if (!bypassLimit) {
      const b = take(this.chatBucket, this.cfg.chatRatePerSec, this.cfg.chatBurst, Date.now());
      if (!b) return;
      this.chatBucket = b;
    }
    void this.originate('chat', { nick: this.opts.nick, text, ts: Date.now() }, true);
  }

  private async originate(kind: 'chat' | 'hb', bodyObj: Json, emitSelf: boolean): Promise<void> {
    try {
      const id = `${this.authorId}.${randomId(10)}`;
      const body = await this.opts.crypto.seal(JSON.stringify(bodyObj));
      const bytes = gossipSigningBytes(kind, id, body);
      const asig = toBase64Url(await sign(this.opts.author.privateKey, bytes));
      const hid = this.opts.crypto.hostIdentity;
      const hsig = hid ? toBase64Url(await sign(hid.privateKey, bytes)) : undefined;
      this.markSeen(id);
      const frame = JSON.stringify({ t: 'g', k: kind, id, ttl: GOSSIP_TTL, pk: toBase64Url(this.opts.author.publicKeyRaw), asig, ...(hsig ? { hsig } : {}), body });
      for (const p of this.peers.values()) if (p.helloOk) p.sendRaw(frame);
      if (emitSelf && kind === 'chat') {
        this.onChat?.({ id, authorId: this.authorId, nick: this.opts.nick, text: String(bodyObj.text), ts: Number(bodyObj.ts), fromHost: this.role === 'host', self: true });
      }
    } catch (err) { console.warn('[mesh] gossip failed', err); }
  }

  // ---- host

  publish(state: unknown, urgent: boolean): void {
    if (this.role !== 'host' || this.closed) return;
    const json = JSON.stringify(state);
    if (json === undefined) throw new Error('mesh: state is not JSON-serializable');
    if (textEncoder.encode(json).length > MAX_STATE_BYTES) throw new Error('mesh: state exceeds 48 KB');
    this.pendingPub = { rev: ++this.rev, json };
    this.flushSoon(urgent);
  }

  private flushSoon(urgent: boolean): void {
    const wait = this.cfg.publishGapMs - (Date.now() - this.lastPubAt);
    if (urgent || wait <= 0) { void this.flushNow(); return; }
    if (!this.pubTimer) this.pubTimer = setTimeout(() => { this.pubTimer = null; void this.flushNow(); }, wait);
  }

  private flushNow(): Promise<void> {
    if (this.pubTimer) { clearTimeout(this.pubTimer); this.pubTimer = null; }
    const p = this.pendingPub;
    if (!p) return this.pubChain;
    this.pendingPub = null;
    this.lastPubAt = Date.now();
    this.pubChain = this.pubChain.then(async () => {
      const c = this.opts.crypto;
      const hid = c.hostIdentity as Identity;
      const bans = [...this.bans];
      const body = await c.seal(p.json);
      const sig = toBase64Url(await sign(hid.privateKey, stateSigningBytes(p.rev, bans, body)));
      if (this.closed) return;
      this.lastJson = p.json;
      this.lastEnv = { rev: p.rev, pk: toBase64Url(hid.publicKeyRaw), bans, body, sig };
      this.haveState = true;
      this.floodState(null);
    }).catch((err) => console.warn('[mesh] publish failed', err));
    return this.pubChain;
  }

  ban(authorId: string): void {
    if (this.role !== 'host' || !AUTHOR_ID_RE.test(authorId) || authorId === this.authorId || this.bans.size >= MAX_BANS) return;
    if (this.bans.has(authorId)) return;
    this.addBans([authorId]);
    if (this.lastJson === null) { this.dropBannedNeighbours(); return; }
    this.pendingPub = { rev: ++this.rev, json: this.lastJson };
    void this.flushNow().then(() => this.dropBannedNeighbours());
  }

  // ================================================================ timers / stats / lifecycle

  private markHostSeen(): void { this.lastHostSeen = Date.now(); this.lostFired = false; }

  private fireLost(reason: string): void {
    if (this.lostFired || this.closed) return;
    this.lostFired = true;
    try { this.onLost?.(reason); } catch (err) { console.error('[mesh] onLost failed', err); }
  }

  private playerCount(now: number): number {
    let n = 0;
    for (const [a, h] of this.heartbeats) {
      if (now - h.ts > 10000) { this.heartbeats.delete(a); continue; }
      if (h.role === 'player') n++;
    }
    return n;
  }

  private tick(): void {
    if (this.closed) return;
    const now = Date.now();
    for (const p of [...this.peers.values()]) {
      p.tick();
      if (p.score > 0 && now - p.scoreAt > this.cfg.scoreDecayMs) { p.score -= 1; p.scoreAt = now; } else if (p.score <= 0) p.scoreAt = now;
      if (!p.helloOk && now - p.connectedAt > this.cfg.helloTimeoutMs) p.close('hello timeout');
    }
    if (now - this.lastHb >= this.cfg.heartbeatMs) {
      this.lastHb = now;
      this.heartbeats.set(this.authorId, { ts: now, role: this.role });
      void this.originate('hb', { role: this.role, ts: now }, false);
    }
    if (this.peers.size < this.cfg.minPeers) this.needPeers(false);
    else if (this.peers.size < this.cfg.maxPeers && now - this.lastNeed >= 60000) this.needPeers(false); // slow discovery
    if (this.role === 'player') {
      const silent = now - this.lastHostSeen;
      if (silent > 15000 && this.peers.size === 0) this.fireLost('no neighbours and no state from the host');
      else if (silent > 30000) this.fireLost('host silent');
    }
    if (this.onStats && now - this.lastStats >= 1000) {
      this.lastStats = now;
      let up = 0, down = 0;
      for (const p of this.peers.values()) { up += p.upBps; down += p.downBps; }
      this.playerCount(now);
      try {
        this.onStats({
          neighbours: this.peers.size, hops: this.haveState ? this.hops : Infinity, players: this.playerCount(now),
          upBps: up, downBps: down, transports: this.opts.network.transports(),
        });
      } catch (err) { console.error('[mesh] onStats failed', err); }
    }
  }

  /** Newest accepted rev (tests). */
  get currentRev(): number { return this.rev; }
  get knownPlayers(): number { return this.playerCount(Date.now()); }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.timer);
    if (this.pubTimer) clearTimeout(this.pubTimer);
    this.opts.network.stop();
    for (const p of [...this.peers.values()]) p.close('mesh closed');
    this.peers.clear();
  }
}

export { roomIdFromPublicKey };
