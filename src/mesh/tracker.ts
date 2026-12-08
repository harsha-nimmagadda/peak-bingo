// WebTorrent-tracker signaling transport (one instance per tracker URL). Ported from P2PCast signaling/tracker.js.
//
// JSON over WebSocket as spoken by bittorrent-tracker / WebTorrent:
//   -> {action:'announce', info_hash, peer_id, numwant, uploaded, downloaded, left, event?, offers:[{offer, offer_id}]}
//   <- {action:'announce', info_hash, peer_id, offer, offer_id}              (someone's offer, forwarded to us)
//   -> {action:'announce', info_hash, peer_id, to_peer_id, answer, offer_id} (our answer to it)
//   <- {action:'announce', info_hash, peer_id, answer, offer_id}             (answer to one of our offers)
// info_hash / peer_id are 20-char "binary strings".

import { hexToBinaryString, randomId, isObj } from './util';
import { RtcHandshake, backoffDelay, STABLE_SOCKET_MS } from './rtc';
import { errMsg, type Transport, type TransportCtx, type TransportStatus } from './transport';

const LOG = '[mesh:tracker]';
const MAX_OFFERS_PER_ANNOUNCE = 5;
const MAX_PENDING_OFFERS = 10;
const OFFER_EXPIRY_MS = 50000;
const DEFAULT_INTERVAL_MS = 60000;
const MIN_INTERVAL_MS = 30000;
const MAX_INTERVAL_MS = 120000;
const MIN_ANNOUNCE_GAP_MS = 5000;
const CONNECT_TIMEOUT_MS = 15000;

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
const toDesc = (d: unknown, type: RTCSdpType): RTCSessionDescriptionInit | null => {
  if (typeof d === 'string') return { type, sdp: d };
  if (isObj(d) && typeof d.sdp === 'string') return { type: (d.type as RTCSdpType) || type, sdp: d.sdp };
  return null;
};

interface PendingOffer { hs: RtcHandshake; timer: ReturnType<typeof setTimeout> }

export class TrackerTransport implements Transport {
  private infoHash: string;
  private ws: WebSocket | null = null;
  private stopped = true;
  private attempt = 0;
  private openedAt = 0;
  private intervalMs = DEFAULT_INTERVAL_MS;
  private lastAnnounceAt = 0;
  private sentStarted = false;
  private announcing = false;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private connectTimer: ReturnType<typeof setTimeout> | null = null;
  private announceTimer: ReturnType<typeof setTimeout> | null = null;
  private deferredAnnounceTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingOffers = new Map<string, PendingOffer>();
  private handshakes = new Set<RtcHandshake>();
  private counts: Record<string, number> = {};

  constructor(readonly url: string, private ctx: TransportCtx) {
    this.infoHash = hexToBinaryString(ctx.roomHash);
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.connect();
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    for (const t of [this.reconnectTimer, this.connectTimer, this.announceTimer, this.deferredAnnounceTimer]) if (t) clearTimeout(t);
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      try {
        if (ws.readyState === 1 && this.sentStarted) {
          ws.send(JSON.stringify({
            action: 'announce', info_hash: this.infoHash, peer_id: this.ctx.peerId,
            numwant: 0, uploaded: 0, downloaded: 0, left: this.left(), event: 'stopped',
          }));
        }
      } catch { /* ignore */ }
      this.detachSocket(ws);
      try { ws.close(); } catch { /* ignore */ }
    }
    for (const { timer } of this.pendingOffers.values()) clearTimeout(timer);
    this.pendingOffers.clear();
    for (const hs of this.handshakes) hs.close();
    this.handshakes.clear();
    this.status('closed');
  }

  announce(): void {
    if (this.stopped || !this.isOpen()) return;
    const since = Date.now() - this.lastAnnounceAt;
    if (since >= MIN_ANNOUNCE_GAP_MS) { void this.doAnnounce(); return; }
    if (!this.deferredAnnounceTimer) {
      this.deferredAnnounceTimer = setTimeout(() => {
        this.deferredAnnounceTimer = null;
        if (!this.stopped) void this.doAnnounce();
      }, MIN_ANNOUNCE_GAP_MS - since);
    }
  }

  // ---- socket

  private status(state: TransportStatus['state'], extra: Record<string, unknown> = {}): void {
    try { this.ctx.status({ transport: 'tracker', url: this.url, state, ...this.counts, ...extra }); }
    catch (err) { console.warn(LOG, 'status handler failed', err); }
  }

  private isOpen(): boolean { return !!this.ws && this.ws.readyState === 1; }
  private left(): number { return this.ctx.role === 'host' ? 0 : 1; } // host = seeder ("complete")

  private connect(): void {
    if (this.stopped) return;
    this.status('connecting');
    let ws: WebSocket;
    try { ws = new WebSocket(this.url); }
    catch (err) {
      console.warn(LOG, this.url, 'socket creation failed', errMsg(err));
      this.status('error');
      this.scheduleReconnect();
      return;
    }
    this.ws = ws;
    this.sentStarted = false;
    this.connectTimer = setTimeout(() => {
      if (this.ws === ws && ws.readyState === 0) this.onSocketGone(ws, 'error');
    }, CONNECT_TIMEOUT_MS);
    ws.onopen = () => {
      if (this.ws !== ws) return;
      if (this.connectTimer) clearTimeout(this.connectTimer);
      this.openedAt = Date.now();
      this.status('open');
      void this.doAnnounce();
    };
    ws.onmessage = (e) => {
      if (this.ws !== ws) return;
      try { this.onMessage(e.data); } catch (err) { console.warn(LOG, this.url, 'message handling failed', err); }
    };
    ws.onerror = () => { if (this.ws === ws) this.status('error'); };
    ws.onclose = () => { if (this.ws === ws) this.onSocketGone(ws, 'closed'); };
  }

  private detachSocket(ws: WebSocket): void {
    ws.onopen = ws.onmessage = ws.onerror = ws.onclose = null;
  }

  private onSocketGone(ws: WebSocket, state: TransportStatus['state']): void {
    this.detachSocket(ws);
    try { ws.close(); } catch { /* ignore */ }
    if (this.ws === ws) this.ws = null;
    for (const t of [this.connectTimer, this.announceTimer, this.deferredAnnounceTimer]) if (t) clearTimeout(t);
    this.deferredAnnounceTimer = null;
    // Offers we sent through this socket can no longer be answered.
    for (const [id, { hs, timer }] of this.pendingOffers) { clearTimeout(timer); hs.close(); this.handshakes.delete(hs); this.pendingOffers.delete(id); }
    if (this.openedAt && Date.now() - this.openedAt >= STABLE_SOCKET_MS) this.attempt = 0;
    this.openedAt = 0;
    this.status(state);
    this.scheduleReconnect();
  }

  private scheduleReconnect(): void {
    if (this.stopped) return;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = setTimeout(() => this.connect(), backoffDelay(this.attempt++));
  }

  private send(obj: unknown): boolean {
    if (!this.ws || !this.isOpen()) return false;
    try { this.ws.send(JSON.stringify(obj)); return true; }
    catch (err) { console.debug(LOG, this.url, 'send failed', errMsg(err)); return false; }
  }

  // ---- announce

  private scheduleAnnounce(): void {
    if (this.announceTimer) clearTimeout(this.announceTimer);
    if (this.stopped) return;
    this.announceTimer = setTimeout(() => { void this.doAnnounce(); }, this.intervalMs);
  }

  private async doAnnounce(): Promise<void> {
    if (this.stopped || !this.isOpen() || this.announcing) return;
    this.announcing = true;
    this.lastAnnounceAt = Date.now();
    const ws = this.ws;
    try {
      const want = this.ctx.wantPeers();
      const n = Math.max(0, Math.min(want, MAX_OFFERS_PER_ANNOUNCE, MAX_PENDING_OFFERS - this.pendingOffers.size));
      const offers = await this.makeOffers(n);
      if (this.stopped || this.ws !== ws || !this.isOpen()) {
        for (const o of offers) { o.hs.close(); this.handshakes.delete(o.hs); }
        return;
      }
      const msg: Record<string, unknown> = {
        action: 'announce', info_hash: this.infoHash, peer_id: this.ctx.peerId,
        numwant: Math.max(0, Math.min(want, MAX_OFFERS_PER_ANNOUNCE)),
        uploaded: 0, downloaded: 0, left: this.left(),
        offers: offers.map((o) => ({ offer: o.offer, offer_id: o.offerId })),
      };
      if (!this.sentStarted) msg.event = 'started';
      if (!this.send(msg)) {
        for (const o of offers) { o.hs.close(); this.handshakes.delete(o.hs); }
        return;
      }
      this.sentStarted = true;
      for (const o of offers) {
        const timer = setTimeout(() => {
          if (this.pendingOffers.get(o.offerId)?.hs === o.hs) {
            this.pendingOffers.delete(o.offerId);
            o.hs.close();
            this.handshakes.delete(o.hs);
          }
        }, OFFER_EXPIRY_MS);
        this.pendingOffers.set(o.offerId, { hs: o.hs, timer });
      }
    } catch (err) {
      console.warn(LOG, this.url, 'announce failed', err);
    } finally {
      this.announcing = false;
      if (!this.stopped && this.ws === ws && this.isOpen()) this.scheduleAnnounce();
    }
  }

  private async makeOffers(n: number): Promise<Array<{ hs: RtcHandshake; offer: RTCSessionDescriptionInit; offerId: string }>> {
    if (n <= 0) return [];
    const results = await Promise.allSettled(Array.from({ length: n }, async () => {
      const hs = new RtcHandshake(this.ctx.rtcConfig, { initiator: true, transport: 'tracker' });
      this.handshakes.add(hs);
      if (this.stopped) { hs.close(); throw new Error('stopped'); }
      try {
        const offer = await hs.createOffer();
        return { hs, offer, offerId: randomId(20) };
      } catch (err) {
        hs.close();
        this.handshakes.delete(hs);
        throw err;
      }
    }));
    const ok: Array<{ hs: RtcHandshake; offer: RTCSessionDescriptionInit; offerId: string }> = [];
    for (const r of results) if (r.status === 'fulfilled') ok.push(r.value);
    return ok;
  }

  // ---- incoming

  private onMessage(data: unknown): void {
    if (typeof data !== 'string') return;
    let msg: unknown;
    try { msg = JSON.parse(data); } catch { return; }
    if (!isObj(msg)) return;

    if (msg['failure reason']) {
      console.warn(LOG, this.url, 'failure:', msg['failure reason']);
      this.status('error', { reason: String(msg['failure reason']) });
      return;
    }
    if (msg.action !== 'announce') return;
    if (msg.info_hash !== undefined && msg.info_hash !== this.infoHash) return;

    const interval = Number(msg.interval);
    if (interval > 0) this.intervalMs = clamp(interval * 1000, MIN_INTERVAL_MS, MAX_INTERVAL_MS);
    if (typeof msg.complete === 'number' || typeof msg.incomplete === 'number') {
      this.counts = {};
      if (typeof msg.complete === 'number') this.counts.seeders = msg.complete;
      if (typeof msg.incomplete === 'number') this.counts.leechers = msg.incomplete;
      this.status('open');
    }

    const remoteId = msg.peer_id;
    if (typeof remoteId !== 'string' || remoteId.length !== 20 || remoteId === this.ctx.peerId) return;
    if (typeof msg.offer_id !== 'string') return;
    if (msg.offer) void this.onOffer(remoteId, msg.offer_id, toDesc(msg.offer, 'offer'));
    else if (msg.answer) void this.onAnswer(remoteId, msg.offer_id, toDesc(msg.answer, 'answer'));
  }

  private async onOffer(remoteId: string, offerId: string, offer: RTCSessionDescriptionInit | null): Promise<void> {
    if (!offer || this.ctx.wantPeers() <= 0) return;
    let hs: RtcHandshake;
    try { hs = new RtcHandshake(this.ctx.rtcConfig, { initiator: false, transport: 'tracker' }); }
    catch (err) { console.warn(LOG, 'RTCPeerConnection creation failed', err); return; }
    if (!this.ctx.claim(remoteId, remoteId, hs)) { hs.close(); return; }
    this.handshakes.add(hs);
    const opened = hs.waitOpen();
    try {
      const answer = await hs.acceptOffer(offer);
      const sent = this.send({
        action: 'announce', info_hash: this.infoHash, peer_id: this.ctx.peerId,
        to_peer_id: remoteId, answer, offer_id: offerId,
      });
      if (!sent) throw new Error('socket not open');
      await opened;
      this.handshakes.delete(hs);
      this.ctx.opened(remoteId, hs);
    } catch (err) {
      console.debug(LOG, this.url, `handshake (answerer) with ${remoteId} failed:`, errMsg(err));
      this.handshakes.delete(hs);
      this.ctx.failed(remoteId, hs);
      hs.close();
    }
  }

  private async onAnswer(remoteId: string, offerId: string, answer: RTCSessionDescriptionInit | null): Promise<void> {
    const pending = this.pendingOffers.get(offerId);
    if (!pending || !answer) return;
    this.pendingOffers.delete(offerId);
    clearTimeout(pending.timer);
    const { hs } = pending;
    if (!this.ctx.claim(remoteId, this.ctx.peerId, hs)) {
      hs.close();
      this.handshakes.delete(hs);
      return;
    }
    const opened = hs.waitOpen();
    try {
      await hs.acceptAnswer(answer);
      await opened;
      this.handshakes.delete(hs);
      this.ctx.opened(remoteId, hs);
    } catch (err) {
      console.debug(LOG, this.url, `handshake (offerer) with ${remoteId} failed:`, errMsg(err));
      this.handshakes.delete(hs);
      this.ctx.failed(remoteId, hs);
      hs.close();
    }
  }
}
