// Shared RTCPeerConnection handshake helper used by every signaling transport (ported from P2PCast signaling/rtc.js).
//
// Non-trickle ICE: wait for gathering to complete (or ICE_TIMEOUT_MS), then ship the complete SDP in one message.
//   offerer:  createOffer() -> [transport sends offer] -> acceptAnswer(answer) -> waitOpen()
//   answerer: acceptOffer(offer) -> [transport sends answer] -> waitOpen()
//   success:  release() detaches every listener/timer and returns { pc, channel } (ownership passes to the node).
//   failure:  close() tears everything down. close() after release() is a no-op.

export const ICE_TIMEOUT_MS = 2500;
export const OPEN_TIMEOUT_MS = 20000;
export const CHANNEL_LABEL = 'peakbingo-mesh';

let nextId = 1;

/** Resolves when ICE gathering is complete, the pc is closed, or after timeoutMs. Never rejects. */
export function waitForIceGathering(pc: RTCPeerConnection, timeoutMs = ICE_TIMEOUT_MS): Promise<void> {
  return new Promise((resolve) => {
    if (pc.iceGatheringState === 'complete' || pc.signalingState === 'closed') { resolve(); return; }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const done = (): void => {
      clearTimeout(timer);
      pc.removeEventListener('icegatheringstatechange', onState);
      pc.removeEventListener('icecandidate', onCandidate);
      resolve();
    };
    const onState = (): void => { if (pc.iceGatheringState === 'complete') done(); };
    const onCandidate = (e: RTCPeerConnectionIceEvent): void => { if (!e.candidate) done(); };
    pc.addEventListener('icegatheringstatechange', onState);
    pc.addEventListener('icecandidate', onCandidate);
    timer = setTimeout(done, timeoutMs);
  });
}

const plainDesc = (d: RTCSessionDescription | null): RTCSessionDescriptionInit => ({ type: d?.type ?? 'offer', sdp: d?.sdp ?? '' });

export class RtcHandshake {
  readonly id = nextId++;
  remoteId: string | null = null;
  initiatorId: string | null = null;
  channel: RTCDataChannel | null = null;
  closed = false;
  released = false;
  readonly pc: RTCPeerConnection;
  private cleanups: Array<() => void> = [];
  private openTimer: ReturnType<typeof setTimeout> | null = null;
  private opened: Promise<RTCDataChannel>;
  private resolveOpen!: (c: RTCDataChannel) => void;
  private rejectOpen!: (e: Error) => void;

  constructor(rtcConfig: RTCConfiguration, readonly opts: { initiator: boolean; transport: string }) {
    this.opened = new Promise((resolve, reject) => { this.resolveOpen = resolve; this.rejectOpen = reject; });
    this.opened.catch(() => { /* handled by waitOpen callers */ });
    this.pc = new RTCPeerConnection(rtcConfig);
    this.listen(this.pc, 'connectionstatechange', () => {
      const s = this.pc.connectionState;
      if (s === 'failed' || s === 'closed') this.rejectOpen(new Error(`pc ${s}`));
    });
    if (!opts.initiator) {
      this.listen(this.pc, 'datachannel', (e) => {
        const ch = (e as RTCDataChannelEvent).channel;
        if (!this.channel && ch && ch.label === CHANNEL_LABEL) this.attachChannel(ch);
      });
    }
  }

  get transport(): string { return this.opts.transport; }
  get initiator(): boolean { return this.opts.initiator; }

  private listen(target: EventTarget, type: string, fn: (e: Event) => void): void {
    target.addEventListener(type, fn);
    this.cleanups.push(() => target.removeEventListener(type, fn));
  }

  private attachChannel(channel: RTCDataChannel): void {
    this.channel = channel;
    this.listen(channel, 'open', () => this.resolveOpen(channel));
    this.listen(channel, 'close', () => this.rejectOpen(new Error('channel closed')));
    this.listen(channel, 'error', () => this.rejectOpen(new Error('channel error')));
    if (channel.readyState === 'open') this.resolveOpen(channel);
  }

  private assertAlive(): void {
    if (this.closed || this.released) throw new Error('handshake closed');
  }

  async createOffer(): Promise<RTCSessionDescriptionInit> {
    this.assertAlive();
    this.attachChannel(this.pc.createDataChannel(CHANNEL_LABEL, { ordered: true }));
    await this.pc.setLocalDescription(await this.pc.createOffer());
    await waitForIceGathering(this.pc);
    this.assertAlive();
    return plainDesc(this.pc.localDescription);
  }

  async acceptOffer(offer: RTCSessionDescriptionInit): Promise<RTCSessionDescriptionInit> {
    this.assertAlive();
    await this.pc.setRemoteDescription(offer);
    await this.pc.setLocalDescription(await this.pc.createAnswer());
    await waitForIceGathering(this.pc);
    this.assertAlive();
    return plainDesc(this.pc.localDescription);
  }

  async acceptAnswer(answer: RTCSessionDescriptionInit): Promise<void> {
    this.assertAlive();
    await this.pc.setRemoteDescription(answer);
  }

  /** Resolves with the OPEN channel; rejects on failure or after timeoutMs (timer starts on first call). */
  waitOpen(timeoutMs = OPEN_TIMEOUT_MS): Promise<RTCDataChannel> {
    if (!this.openTimer && !this.closed && !this.released) {
      this.openTimer = setTimeout(() => this.rejectOpen(new Error('open timeout')), timeoutMs);
    }
    return this.opened;
  }

  private detach(): void {
    if (this.openTimer) clearTimeout(this.openTimer);
    for (const fn of this.cleanups) { try { fn(); } catch { /* ignore */ } }
    this.cleanups = [];
  }

  release(): { pc: RTCPeerConnection; channel: RTCDataChannel } | null {
    if (this.closed || this.released || !this.channel) return null;
    this.released = true;
    this.detach();
    return { pc: this.pc, channel: this.channel };
  }

  close(): void {
    if (this.closed || this.released) return;
    this.closed = true;
    this.detach();
    this.rejectOpen(new Error('handshake closed'));
    try { this.channel?.close(); } catch { /* ignore */ }
    try { this.pc.close(); } catch { /* ignore */ }
  }
}

/** Exponential backoff helper: 2s, 4s, 8s ... capped at 60s, with +-20% jitter. */
export function backoffDelay(attempt: number, baseMs = 2000, maxMs = 60000): number {
  const d = Math.min(maxMs, baseMs * 2 ** Math.max(0, attempt));
  return Math.min(maxMs, Math.round(d * (0.8 + Math.random() * 0.4)));
}

/** A socket counts as "healthy" (resets backoff) only if it stayed open this long. */
export const STABLE_SOCKET_MS = 15000;
