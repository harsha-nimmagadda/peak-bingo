// Real network: WebTorrent trackers + Nostr relays -> WebRTC data channels. P2PCast defaults for trackers, relays, STUN.

import { Signaling } from './signaling';
import type { MeshNode, Network } from './node';
import type { MeshOptions } from './api';
import { randomId } from './util';

export const DEFAULT_TRACKERS = [
  'wss://tracker.openwebtorrent.com',
  'wss://tracker.webtorrent.dev',
  'wss://tracker.novage.com.ua',
];

export const DEFAULT_RELAYS = [
  'wss://nos.lol',
  'wss://nostr.mom',
  'wss://relay.primal.net',
  'wss://relay.nostr.net',
  'wss://offchain.pub',
];

export const DEFAULT_STUN = [
  'stun:stun.l.google.com:19302',
  'stun:stun1.l.google.com:19302',
  'stun:stun.cloudflare.com:3478',
];

export class RtcNetwork implements Network {
  private signaling: Signaling | null = null;
  private readonly peerId = randomId(20);

  constructor(private roomHash: string, private role: 'host' | 'player', private opts: MeshOptions) {}

  start(node: MeshNode): void {
    const uniq = (a: string[]): string[] => [...new Set(a)];
    // opts.iceServers are added to the default STUN list (that's where TURN goes).
    const iceServers: RTCIceServer[] = [{ urls: DEFAULT_STUN }, ...(this.opts.iceServers ?? [])];
    this.signaling = new Signaling({
      roomHash: this.roomHash,
      peerId: this.peerId,
      role: this.role,
      rtcConfig: { iceServers },
      trackers: uniq([...DEFAULT_TRACKERS, ...(this.opts.trackers ?? [])]),
      relays: uniq([...DEFAULT_RELAYS, ...(this.opts.relays ?? [])]),
      wantPeers: () => node.wantPeers(),
      hasPeer: (id) => node.hasPeer(id),
      onPeer: (p) => { node.attach(p.peerId, p.channel, p.pc, p.transport); },
    });
    this.signaling.start();
  }

  stop(): void { this.signaling?.stop(); this.signaling = null; }
  announce(): void { this.signaling?.announce(); }
  transports(): Record<string, number> { return this.signaling?.transportCounts() ?? {}; }
}
