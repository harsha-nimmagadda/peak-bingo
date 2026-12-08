// In-process test hub: same MeshNode classes, no WebRTC and no signaling. Nodes of one room id are wired into a
// random sparse graph that honours the same peer limits (players 4..8, host 8..16, host preferred as a target).

import { RoomCrypto, createHostIdentity, signalingHash } from './crypto';
import { MeshNode, type MeshTuning, type Network } from './node';
import type { ChannelLike } from './peer';
import type { MeshOptions } from './api';
import { randomId } from './util';

class MemChannel extends EventTarget implements ChannelLike {
  readyState = 'open';
  bufferedAmount = 0;
  bufferedAmountLowThreshold = 0;
  other!: MemChannel;
  constructor(private hub: MemoryMesh) { super(); }
  send(data: string): void {
    if (this.readyState !== 'open') return;
    this.hub.deliver(this.other, data);
  }
  close(): void {
    if (this.readyState === 'closed') return;
    this.readyState = 'closed';
    this.hub.later(() => this.other.remoteClosed());
  }
  remoteClosed(): void {
    if (this.readyState === 'closed') return;
    this.readyState = 'closed';
    this.dispatchEvent(new Event('close'));
  }
  receive(data: string): void {
    if (this.readyState !== 'open') return;
    this.dispatchEvent(new MessageEvent('message', { data }));
  }
}

class MemNetwork implements Network {
  node: MeshNode | null = null;
  constructor(private hub: MemoryMesh, readonly roomId: string, readonly peerId: string) {}
  start(node: MeshNode): void { this.node = node; this.hub.register(this); this.hub.refill(this); }
  stop(): void { this.hub.unregister(this); this.node = null; }
  announce(): void { this.hub.refill(this); }
  transports(): Record<string, number> { return { memory: 1 }; }
}

export class MemoryMesh {
  private latencyMs = 1;
  private drop = 0;
  private nets = new Set<MemNetwork>();
  /** Every node created by this hub (closed ones included). */
  readonly nodes: MeshNode[] = [];
  readonly hostNodes: MeshNode[] = [];
  /** Per-node peerId (as the other side sees it). */
  readonly peerIds = new Map<MeshNode, string>();

  constructor(private tuning: Partial<MeshTuning> = {}) {}

  setLatency(ms: number): void { this.latencyMs = Math.max(0, ms); }
  dropRate(p: number): void { this.drop = Math.min(1, Math.max(0, p)); }

  later(fn: () => void): void { setTimeout(fn, this.latencyMs); }
  deliver(to: MemChannel, data: string): void {
    if (this.drop > 0 && Math.random() < this.drop) return;
    setTimeout(() => to.receive(data), this.latencyMs);
  }

  register(n: MemNetwork): void { this.nets.add(n); }
  unregister(n: MemNetwork): void { this.nets.delete(n); }

  /** Connect `n` to random same-room nodes with free slots until it reaches its minimum. */
  refill(n: MemNetwork): void {
    const node = n.node;
    if (!node) return;
    let need = node.cfg.minPeers - node.peerCount;
    if (need <= 0) return;
    const cands = [...this.nets].filter((o) => o !== n && o.node && o.roomId === n.roomId && o.node.freeSlots > 0
      && !o.node.hasPeer(n.peerId) && !node.hasPeer(o.peerId));
    for (let i = cands.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [cands[i], cands[j]] = [cands[j] as MemNetwork, cands[i] as MemNetwork]; }
    // the host prefers accepting: float it to the front with some probability
    const hostIdx = cands.findIndex((o) => o.node?.role === 'host');
    if (hostIdx > 0 && Math.random() < 0.2) cands.unshift(cands.splice(hostIdx, 1)[0] as MemNetwork);
    for (const o of cands) {
      if (need <= 0) break;
      if (this.connect(n, o)) need--;
    }
  }

  private connect(a: MemNetwork, b: MemNetwork): boolean {
    if (!a.node || !b.node) return false;
    const ca = new MemChannel(this), cb = new MemChannel(this);
    ca.other = cb; cb.other = ca;
    if (!a.node.attach(b.peerId, ca, null, 'memory')) return false;
    if (!b.node.attach(a.peerId, cb, null, 'memory')) { ca.close(); return false; }
    return true;
  }

  private async make(role: 'host' | 'player', roomId: string, crypto: RoomCrypto, nick: string): Promise<MeshNode> {
    const peerId = randomId(20);
    const net = new MemNetwork(this, roomId, peerId);
    const node = await MeshNode.create(role, nick, crypto, net, this.tuning);
    this.nodes.push(node);
    this.peerIds.set(node, peerId);
    if (role === 'host') this.hostNodes.push(node);
    node.start();
    return node;
  }

  async host(nick: string, opts: MeshOptions = {}): Promise<MeshNode> {
    const id = await createHostIdentity();
    await signalingHash(id.id, opts.password); // same work as the real path
    return this.make('host', id.id, await RoomCrypto.create(id.id, opts.password, id), nick);
  }

  async join(roomId: string, nick: string, opts: MeshOptions = {}): Promise<MeshNode> {
    return this.make('player', roomId, await RoomCrypto.create(roomId, opts.password), nick);
  }
}

export function createMemoryMesh(tuning?: Partial<MeshTuning>): MemoryMesh { return new MemoryMesh(tuning); }
