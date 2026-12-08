// Nostr-relay signaling transport. Ported from P2PCast signaling/nostr.js (nostr-tools is now a pinned npm dependency).
//
// Ephemeral events (kind 25050, not stored by relays) tagged ["t", roomHash], signed with a throwaway keypair.
// Content is JSON: {type:'hello', peerId, role} | {type:'offer'|'answer', from, to, sdp}.
// Glare avoidance: on hello from an unknown peer only the side with the lexicographically smaller peerId sends
// the offer; the larger side answers a hello with its own (rate limited) so newcomers are found immediately.
// Incoming event signatures are not verified (speed): everything security-relevant is verified by the mesh itself.

import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools/pure';
import { randomId, isObj } from './util';
import { RtcHandshake, backoffDelay, STABLE_SOCKET_MS, OPEN_TIMEOUT_MS } from './rtc';
import { errMsg, type Transport, type TransportCtx, type TransportStatus } from './transport';

const LOG = '[mesh:nostr]';
export const KIND = 25050;
const HELLO_INTERVAL_MS = 30000;
const HELLO_REPLY_GAP_MS = 5000;
const ANNOUNCE_GAP_MS = 3000;
const CONNECT_TIMEOUT_MS = 15000;
const SEEN_MAX = 4000;
const MAX_EVENT_AGE_S = 120;

interface NostrEvent { id: string; pubkey: string; created_at: number; kind: number; tags: string[][]; content: string; sig: string }

class RelayConn {
  ws: WebSocket | null = null;
  private attempt = 0;
  private openedAt = 0;
  private subId = `pb-${randomId(8)}`;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private connectTimer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;

  constructor(readonly url: string, private owner: NostrTransport) {}

  get isOpen(): boolean { return !!this.ws && this.ws.readyState === 1; }

  connect(): void {
    if (this.stopped) return;
    this.owner.relayStatus(this.url, 'connecting');
    let ws: WebSocket;
    try { ws = new WebSocket(this.url); }
    catch (err) {
      console.warn(LOG, this.url, 'socket creation failed', errMsg(err));
      this.owner.relayStatus(this.url, 'error');
      this.scheduleReconnect();
      return;
    }
    this.ws = ws;
    this.connectTimer = setTimeout(() => {
      if (this.ws === ws && ws.readyState === 0) this.gone(ws, 'error');
    }, CONNECT_TIMEOUT_MS);
    ws.onopen = () => {
      if (this.ws !== ws) return;
      if (this.connectTimer) clearTimeout(this.connectTimer);
      this.openedAt = Date.now();
      this.owner.relayStatus(this.url, 'open');
      this.send(['REQ', this.subId, { kinds: [KIND], '#t': [this.owner.roomHash], since: Math.floor(Date.now() / 1000) - 30 }]);
      this.owner.onRelayOpen(this);
    };
    ws.onmessage = (e) => {
      if (this.ws !== ws) return;
      try { this.onMessage(e.data); } catch (err) { console.warn(LOG, this.url, 'message handling failed', err); }
    };
    ws.onerror = () => { if (this.ws === ws) this.owner.relayStatus(this.url, 'error'); };
    ws.onclose = () => { if (this.ws === ws) this.gone(ws, 'closed'); };
  }

  private detach(ws: WebSocket): void { ws.onopen = ws.onmessage = ws.onerror = ws.onclose = null; }

  private gone(ws: WebSocket, state: TransportStatus['state']): void {
    this.detach(ws);
    try { ws.close(); } catch { /* ignore */ }
    if (this.ws === ws) this.ws = null;
    if (this.connectTimer) clearTimeout(this.connectTimer);
    if (this.openedAt && Date.now() - this.openedAt >= STABLE_SOCKET_MS) this.attempt = 0;
    this.openedAt = 0;
    this.owner.relayStatus(this.url, state);
    this.scheduleReconnect();
  }

  private scheduleReconnect(): void {
    if (this.stopped) return;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = setTimeout(() => this.connect(), backoffDelay(this.attempt++));
  }

  send(arr: unknown[]): boolean {
    if (!this.ws || !this.isOpen) return false;
    try { this.ws.send(JSON.stringify(arr)); return true; }
    catch (err) { console.debug(LOG, this.url, 'send failed', errMsg(err)); return false; }
  }

  private onMessage(data: unknown): void {
    if (typeof data !== 'string') return;
    let msg: unknown;
    try { msg = JSON.parse(data); } catch { return; }
    if (!Array.isArray(msg)) return;
    switch (msg[0]) {
      case 'EVENT':
        if (msg[1] === this.subId && isObj(msg[2])) this.owner.onEvent(msg[2] as unknown as NostrEvent);
        break;
      case 'CLOSED':
        if (msg[1] === this.subId) {
          console.warn(LOG, this.url, 'subscription closed by relay:', msg[2]);
          if (this.ws) this.gone(this.ws, 'error');
        }
        break;
      default:
        break;
    }
  }

  stop(): void {
    this.stopped = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    if (this.connectTimer) clearTimeout(this.connectTimer);
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      try { if (ws.readyState === 1) ws.send(JSON.stringify(['CLOSE', this.subId])); } catch { /* ignore */ }
      this.detach(ws);
      try { ws.close(); } catch { /* ignore */ }
    }
    this.owner.relayStatus(this.url, 'closed');
  }
}

export class NostrTransport implements Transport {
  private relays: RelayConn[] = [];
  private sk: Uint8Array | null = null;
  private pk: string | null = null;
  private stopped = true;
  private helloTimer: ReturnType<typeof setInterval> | null = null;
  private deferredHelloTimer: ReturnType<typeof setTimeout> | null = null;
  private lastHelloAt = 0;
  private lastHelloEvent: NostrEvent | null = null;
  private seen = new Set<string>();
  private pendingOffers = new Map<string, { hs: RtcHandshake; timer: ReturnType<typeof setTimeout> }>();
  private handshakes = new Set<RtcHandshake>();

  constructor(private relayUrls: string[], private ctx: TransportCtx) {}

  get roomHash(): string { return this.ctx.roomHash; }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.sk = generateSecretKey();
    this.pk = getPublicKey(this.sk);
    this.relays = this.relayUrls.map((url) => new RelayConn(url, this));
    for (const r of this.relays) {
      try { r.connect(); } catch (err) { console.warn(LOG, r.url, 'connect failed', err); }
    }
    this.helloTimer = setInterval(() => this.sendHello(), HELLO_INTERVAL_MS);
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    if (this.helloTimer) clearInterval(this.helloTimer);
    if (this.deferredHelloTimer) clearTimeout(this.deferredHelloTimer);
    this.helloTimer = this.deferredHelloTimer = null;
    for (const r of this.relays) { try { r.stop(); } catch { /* ignore */ } }
    this.relays = [];
    for (const { timer } of this.pendingOffers.values()) clearTimeout(timer);
    this.pendingOffers.clear();
    for (const hs of this.handshakes) hs.close();
    this.handshakes.clear();
    this.seen.clear();
    this.lastHelloEvent = null;
  }

  announce(): void {
    if (this.stopped || !this.sk) return;
    const since = Date.now() - this.lastHelloAt;
    if (since >= ANNOUNCE_GAP_MS) { this.sendHello(); return; }
    if (!this.deferredHelloTimer) {
      this.deferredHelloTimer = setTimeout(() => { this.deferredHelloTimer = null; this.sendHello(); }, ANNOUNCE_GAP_MS - since);
    }
  }

  // ---- helpers

  relayStatus(url: string, state: TransportStatus['state']): void {
    try { this.ctx.status({ transport: 'nostr', url, state }); }
    catch (err) { console.warn(LOG, 'status handler failed', err); }
  }

  private publish(content: Record<string, unknown>): number {
    if (this.stopped || !this.sk) return 0;
    let ev: NostrEvent;
    try {
      ev = finalizeEvent({
        kind: KIND, created_at: Math.floor(Date.now() / 1000),
        tags: [['t', this.ctx.roomHash]], content: JSON.stringify(content),
      }, this.sk) as unknown as NostrEvent;
    } catch (err) { console.warn(LOG, 'signing failed', err); return 0; }
    this.markSeen(ev.id);
    let n = 0;
    for (const r of this.relays) if (r.send(['EVENT', ev])) n++;
    if (content.type === 'hello') this.lastHelloEvent = ev;
    return n;
  }

  private sendHello(): void {
    if (this.stopped) return;
    this.lastHelloAt = Date.now();
    this.publish({ type: 'hello', peerId: this.ctx.peerId, role: this.ctx.role });
  }

  onRelayOpen(relay: RelayConn): void {
    const fresh = this.lastHelloEvent && (Date.now() / 1000 - this.lastHelloEvent.created_at) < 20;
    if (fresh) relay.send(['EVENT', this.lastHelloEvent]);
    else this.sendHello();
  }

  private markSeen(id: string): void {
    this.seen.add(id);
    if (this.seen.size > SEEN_MAX) {
      const drop = this.seen.size - SEEN_MAX / 2;
      let i = 0;
      for (const k of this.seen) { if (i++ >= drop) break; this.seen.delete(k); }
    }
  }

  // ---- incoming

  onEvent(ev: NostrEvent): void {
    if (this.stopped) return;
    if (typeof ev.id !== 'string' || this.seen.has(ev.id)) return;
    this.markSeen(ev.id);
    if (ev.kind !== KIND || ev.pubkey === this.pk || typeof ev.content !== 'string') return;
    if (!Array.isArray(ev.tags) || !ev.tags.some((t) => Array.isArray(t) && t[0] === 't' && t[1] === this.ctx.roomHash)) return;
    if (typeof ev.created_at === 'number' && Math.abs(Date.now() / 1000 - ev.created_at) > MAX_EVENT_AGE_S) return;
    let msg: unknown;
    try { msg = JSON.parse(ev.content); } catch { return; }
    if (!isObj(msg)) return;
    const self = this.ctx.peerId;

    if (msg.type === 'hello') {
      if (typeof msg.peerId !== 'string' || msg.peerId.length !== 20 || msg.peerId === self) return;
      this.onHello(msg.peerId);
      return;
    }
    if (msg.type !== 'offer' && msg.type !== 'answer') return;
    if (msg.to !== self || typeof msg.from !== 'string' || msg.from.length !== 20 || msg.from === self) return;
    if (typeof msg.sdp !== 'string' || !msg.sdp) return;
    if (msg.type === 'offer') void this.onOffer(msg.from, msg.sdp);
    else void this.onAnswer(msg.from, msg.sdp);
  }

  private onHello(remoteId: string): void {
    const self = this.ctx.peerId;
    if (this.pendingOffers.has(remoteId)) return;
    if (!this.ctx.canInitiate(remoteId)) return;
    if (self < remoteId) void this.sendOffer(remoteId);
    else if (Date.now() - this.lastHelloAt >= HELLO_REPLY_GAP_MS) this.sendHello();
  }

  private async sendOffer(remoteId: string): Promise<void> {
    let hs: RtcHandshake;
    try { hs = new RtcHandshake(this.ctx.rtcConfig, { initiator: true, transport: 'nostr' }); }
    catch (err) { console.warn(LOG, 'RTCPeerConnection creation failed', err); return; }
    const timer = setTimeout(() => {
      if (this.pendingOffers.get(remoteId)?.hs === hs) {
        this.pendingOffers.delete(remoteId);
        this.handshakes.delete(hs);
        hs.close();
      }
    }, OPEN_TIMEOUT_MS);
    this.pendingOffers.set(remoteId, { hs, timer });
    this.handshakes.add(hs);
    try {
      const offer = await hs.createOffer();
      if (this.stopped || this.pendingOffers.get(remoteId)?.hs !== hs) throw new Error('aborted');
      if (!this.publish({ type: 'offer', from: this.ctx.peerId, to: remoteId, sdp: offer.sdp })) throw new Error('no open relay');
    } catch (err) {
      console.debug(LOG, `offer to ${remoteId} failed:`, errMsg(err));
      if (this.pendingOffers.get(remoteId)?.hs === hs) { clearTimeout(timer); this.pendingOffers.delete(remoteId); }
      this.handshakes.delete(hs);
      hs.close();
    }
  }

  private async onOffer(remoteId: string, sdp: string): Promise<void> {
    if (this.ctx.wantPeers() <= 0) return;
    let hs: RtcHandshake;
    try { hs = new RtcHandshake(this.ctx.rtcConfig, { initiator: false, transport: 'nostr' }); }
    catch (err) { console.warn(LOG, 'RTCPeerConnection creation failed', err); return; }
    if (!this.ctx.claim(remoteId, remoteId, hs)) { hs.close(); return; }
    this.handshakes.add(hs);
    const opened = hs.waitOpen();
    try {
      const answer = await hs.acceptOffer({ type: 'offer', sdp });
      if (this.stopped) throw new Error('stopped');
      if (!this.publish({ type: 'answer', from: this.ctx.peerId, to: remoteId, sdp: answer.sdp })) throw new Error('no open relay');
      await opened;
      this.handshakes.delete(hs);
      this.ctx.opened(remoteId, hs);
    } catch (err) {
      console.debug(LOG, `handshake (answerer) with ${remoteId} failed:`, errMsg(err));
      this.handshakes.delete(hs);
      this.ctx.failed(remoteId, hs);
      hs.close();
    }
  }

  private async onAnswer(remoteId: string, sdp: string): Promise<void> {
    const pending = this.pendingOffers.get(remoteId);
    if (!pending) return;
    this.pendingOffers.delete(remoteId);
    clearTimeout(pending.timer);
    const { hs } = pending;
    if (!this.ctx.claim(remoteId, this.ctx.peerId, hs)) {
      this.handshakes.delete(hs);
      hs.close();
      return;
    }
    const opened = hs.waitOpen();
    try {
      await hs.acceptAnswer({ type: 'answer', sdp });
      await opened;
      this.handshakes.delete(hs);
      this.ctx.opened(remoteId, hs);
    } catch (err) {
      console.debug(LOG, `handshake (offerer) with ${remoteId} failed:`, errMsg(err));
      this.handshakes.delete(hs);
      this.ctx.failed(remoteId, hs);
      hs.close();
    }
  }
}
