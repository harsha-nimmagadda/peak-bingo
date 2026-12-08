// Combines the WebTorrent-tracker and Nostr transports, deduplicates remote peers across transports and emits
// ready-to-use (OPEN) data channels. Ported from P2PCast signaling/index.js; the dedup / glare rule is unchanged:
//   * every in-flight handshake is "claimed" in `connecting` the moment it becomes bidirectional;
//   * a claim is refused if remoteId is ourselves or hasPeer(remoteId) is true;
//   * between competing handshakes with one remote the PREFERRED is the one initiated by the lexicographically
//     smaller peerId; same initiator twice: the answerer keeps the first, the offerer accepts any answer;
//   * when a channel opens and hasPeer(remoteId) is already true it is closed (first-opened wins), otherwise
//     it is emitted as 'peer' and every other in-flight handshake with that remote is aborted.

import { TrackerTransport } from './tracker';
import { NostrTransport } from './nostr';
import type { RtcHandshake } from './rtc';
import type { Transport, TransportCtx, TransportStatus } from './transport';

const LOG = '[mesh:signaling]';

export interface SignalingPeer { peerId: string; pc: RTCPeerConnection; channel: RTCDataChannel; transport: string }

export interface SignalingOptions {
  roomHash: string;
  peerId: string;
  role: 'host' | 'player';
  rtcConfig: RTCConfiguration;
  trackers: string[];
  relays: string[];
  wantPeers: () => number;
  hasPeer: (id: string) => boolean;
  onPeer: (p: SignalingPeer) => void;
}

export class Signaling {
  private connecting = new Map<string, Set<RtcHandshake>>();
  private transports: Transport[] = [];
  private statuses = new Map<string, TransportStatus>();
  private running = false;
  private ctx: TransportCtx;

  constructor(private o: SignalingOptions) {
    if (!/^[0-9a-f]{40}$/i.test(o.roomHash)) throw new Error('Signaling: roomHash must be 40-char hex');
    if (o.peerId.length !== 20) throw new Error('Signaling: peerId must be 20 chars');
    const self = this;
    this.ctx = {
      get peerId() { return self.o.peerId; },
      get role() { return self.o.role; },
      get roomHash() { return self.o.roomHash.toLowerCase(); },
      get rtcConfig() { return self.o.rtcConfig; },
      get running() { return self.running; },
      wantPeers: () => self.safeWant(),
      hasPeer: (id) => self.safeHas(id),
      canInitiate: (id) => self.running && self.safeWant() > 0 && id !== self.o.peerId && !self.safeHas(id) && !self.connecting.has(id),
      claim: (remoteId, initiatorId, hs) => self.claim(remoteId, initiatorId, hs),
      opened: (remoteId, hs) => self.opened(remoteId, hs),
      failed: (remoteId, hs) => self.unclaim(remoteId, hs),
      status: (s) => { self.statuses.set(`${s.transport} ${s.url}`, s); },
    };
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    for (const url of [...new Set(this.o.trackers)]) {
      try { this.transports.push(new TrackerTransport(url, this.ctx)); } catch (err) { console.warn(LOG, 'tracker init failed', url, err); }
    }
    if (this.o.relays.length) {
      try { this.transports.push(new NostrTransport([...new Set(this.o.relays)], this.ctx)); } catch (err) { console.warn(LOG, 'nostr init failed', err); }
    }
    for (const t of this.transports) { try { t.start(); } catch (err) { console.warn(LOG, 'transport start failed', err); } }
  }

  stop(): void {
    if (!this.running) return;
    this.running = false;
    for (const t of this.transports) { try { t.stop(); } catch { /* ignore */ } }
    this.transports = [];
    for (const set of this.connecting.values()) for (const hs of set) hs.close();
    this.connecting.clear();
  }

  announce(): void {
    if (!this.running) return;
    for (const t of this.transports) { try { t.announce(); } catch (err) { console.warn(LOG, 'announce failed', err); } }
  }

  /** Number of transports (per kind) whose socket is currently open. */
  transportCounts(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const s of this.statuses.values()) if (s.state === 'open') out[s.transport] = (out[s.transport] ?? 0) + 1;
    return out;
  }

  private safeWant(): number {
    try { return Number(this.o.wantPeers()) || 0; } catch { return 0; }
  }
  private safeHas(id: string): boolean {
    try { return !!this.o.hasPeer(id); } catch { return false; }
  }

  private claim(remoteId: string, initiatorId: string, hs: RtcHandshake): boolean {
    if (!this.running || !remoteId || remoteId === this.o.peerId) return false;
    if (this.safeHas(remoteId)) return false;
    hs.remoteId = remoteId;
    hs.initiatorId = initiatorId;
    const set = this.connecting.get(remoteId);
    if (set && set.size) {
      const preferred = this.o.peerId < remoteId ? this.o.peerId : remoteId;
      const existing = [...set];
      const newIsPreferred = initiatorId === preferred;
      const preferredInFlight = existing.some((h) => h.initiatorId === preferred);
      if (newIsPreferred) {
        if (preferredInFlight && initiatorId !== this.o.peerId) return false;
        for (const h of existing) if (h.initiatorId !== preferred) { h.close(); set.delete(h); }
      } else {
        if (preferredInFlight) return false;
        if (initiatorId !== this.o.peerId) return false;
      }
    }
    let s = this.connecting.get(remoteId);
    if (!s) { s = new Set(); this.connecting.set(remoteId, s); }
    s.add(hs);
    return true;
  }

  private unclaim(remoteId: string, hs: RtcHandshake): void {
    const set = this.connecting.get(remoteId);
    if (!set) return;
    set.delete(hs);
    if (!set.size) this.connecting.delete(remoteId);
  }

  private opened(remoteId: string, hs: RtcHandshake): void {
    this.unclaim(remoteId, hs);
    if (!this.running || remoteId === this.o.peerId || this.safeHas(remoteId)) { hs.close(); return; }
    const conn = hs.release();
    if (!conn) return;
    const others = this.connecting.get(remoteId);
    if (others) { for (const h of others) h.close(); this.connecting.delete(remoteId); }
    this.o.onPeer({ peerId: remoteId, pc: conn.pc, channel: conn.channel, transport: hs.transport });
  }
}
