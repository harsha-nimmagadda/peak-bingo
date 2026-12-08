// One neighbour: wraps an open data channel (RTCDataChannel or the in-memory test channel).
// Ported from P2PCast swarm/peer.js: framing, send queue with backpressure (resumes on 'bufferedamountlow' plus
// a fallback timer), per-peer byte counters and rates, pc state handling. Frames are JSON text (control only:
// the mesh carries no media), so the piece/fragment machinery is gone.

import { isObj, type Json } from './util';

export interface ChannelLike extends EventTarget {
  readonly readyState: string;
  readonly bufferedAmount: number;
  bufferedAmountLowThreshold: number;
  send(data: string): void;
  close(): void;
}

export const MAX_FRAME_BYTES = 16 * 1024;        // any non-state frame larger than this is "over-size"
export const MAX_STATE_FRAME_BYTES = 112 * 1024; // sealed 48 KB state + envelope
export const MAX_QUEUE_BYTES = 4 * 1024 * 1024;  // a neighbour that can't drain this is dropped

export type MisbehaveKind = 'malformed' | 'oversize' | 'unknown';

export class Peer {
  // remote state, filled in by the node
  role: 'host' | 'player' | null = null;
  nick = '';
  authorId: string | null = null; // the only authorId this neighbour may originate gossip/actions as
  hops = Infinity;                // its advertised distance to the host
  rev = -1;                       // newest state rev it is known to have
  helloOk = false;
  score = 0;
  scoreAt = Date.now();
  connectedAt = Date.now();
  introduced: Record<string, number[]> = {};
  vol = { sec: 0, n: 0, fined: false };
  chain: Promise<void> = Promise.resolve();

  upTotal = 0;
  downTotal = 0;
  upBps = 0;
  downBps = 0;
  private lastUp = 0;
  private lastDown = 0;
  private lastTick = Date.now();

  closed = false;
  closeReason: string | null = null;
  onFrame: (msg: Json) => void = () => {};
  onMisbehave: (kind: MisbehaveKind, reason: string, fatal: boolean) => void = () => {};
  onClose: (reason: string) => void = () => {};

  private queue: string[] = [];
  private queuedBytes = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private discTimer: ReturnType<typeof setTimeout> | null = null;
  private abort = new AbortController();

  constructor(readonly peerId: string, private channel: ChannelLike, private pc: RTCPeerConnection | null,
    readonly transport: string, private maxBuffered = 1024 * 1024) {
    const signal = this.abort.signal;
    try { (channel as { binaryType?: string }).binaryType = 'arraybuffer'; } catch { /* ignore */ }
    try { channel.bufferedAmountLowThreshold = 256 * 1024; } catch { /* ignore */ }
    channel.addEventListener('message', (e) => this.onData((e as MessageEvent).data), { signal });
    channel.addEventListener('bufferedamountlow', () => this.pump(), { signal });
    channel.addEventListener('close', () => this.close('channel closed'), { signal });
    channel.addEventListener('error', () => this.close('channel error'), { signal });
    pc?.addEventListener('connectionstatechange', () => this.onPcState(), { signal });
    queueMicrotask(() => {
      if (!this.closed && channel.readyState !== 'open' && channel.readyState !== 'connecting') this.close('channel not open');
    });
  }

  get isOpen(): boolean { return !this.closed && this.channel.readyState === 'open'; }

  send(obj: Json): void { this.sendRaw(JSON.stringify(obj)); }

  /** Queue a pre-serialized frame (lets a node serialize a flooded frame once for all neighbours). */
  sendRaw(frame: string): void {
    if (this.closed) return;
    this.queue.push(frame);
    this.queuedBytes += frame.length;
    if (this.queuedBytes > MAX_QUEUE_BYTES) { this.close('send queue overflow'); return; }
    this.pump();
  }

  private pump(): void {
    if (this.closed || this.channel.readyState !== 'open') return;
    try {
      while (this.queue.length && this.channel.bufferedAmount < this.maxBuffered) {
        const f = this.queue.shift() as string;
        this.queuedBytes -= f.length;
        this.channel.send(f);
        this.upTotal += f.length;
      }
    } catch (err) {
      this.close(`send failed: ${err instanceof Error ? err.message : String(err)}`);
      return;
    }
    if (this.queue.length && !this.retryTimer) {
      this.retryTimer = setTimeout(() => { this.retryTimer = null; this.pump(); }, 100);
    }
  }

  private onData(data: unknown): void {
    if (this.closed) return;
    if (typeof data !== 'string') { this.onMisbehave('malformed', 'binary frame', false); return; }
    this.downTotal += data.length;
    if (data.length > MAX_STATE_FRAME_BYTES) { this.onMisbehave('oversize', `frame ${data.length} bytes`, true); return; }
    let msg: unknown;
    try { msg = JSON.parse(data); } catch { this.onMisbehave('malformed', 'bad json', false); return; }
    if (!isObj(msg) || typeof msg.t !== 'string') { this.onMisbehave('malformed', 'no type', false); return; }
    if (data.length > MAX_FRAME_BYTES && msg.t !== 'state') { this.onMisbehave('oversize', `${msg.t} frame ${data.length} bytes`, false); return; }
    this.onFrame(msg);
  }

  private onPcState(): void {
    const st = this.pc?.connectionState;
    if (st === 'failed' || st === 'closed') { this.close(`pc ${st}`); return; }
    if (st === 'disconnected') {
      if (!this.discTimer) {
        this.discTimer = setTimeout(() => {
          this.discTimer = null;
          if (this.pc?.connectionState === 'disconnected') this.close('pc disconnected');
        }, 6000);
      }
    } else if (this.discTimer) { clearTimeout(this.discTimer); this.discTimer = null; }
  }

  /** Refresh byte rates; call about once a second. */
  tick(): void {
    const t = Date.now();
    const dt = Math.max(1, t - this.lastTick) / 1000;
    this.upBps = Math.round((this.upTotal - this.lastUp) / dt);
    this.downBps = Math.round((this.downTotal - this.lastDown) / dt);
    this.lastUp = this.upTotal; this.lastDown = this.downTotal; this.lastTick = t;
  }

  close(reason = 'closed'): void {
    if (this.closed) return;
    this.closed = true;
    this.closeReason = reason;
    this.abort.abort();
    if (this.retryTimer) clearTimeout(this.retryTimer);
    if (this.discTimer) clearTimeout(this.discTimer);
    this.queue.length = 0;
    try { this.channel.close(); } catch { /* ignore */ }
    try { this.pc?.close(); } catch { /* ignore */ }
    this.onClose(reason);
  }
}
