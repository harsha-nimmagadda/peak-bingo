import type { MediaConnection } from 'peerjs';
import type { SlotId as PlayerId } from './api';
import type { GuestSession, HostSession, Lobby } from './api';
import { tuneOpusSdp } from './sdp';
import type { VoiceEndpoint } from './session';

export type VoicePeerStatus = 'connecting' | 'connected' | 'failed';

export interface VoicePeer {
  id: PlayerId;
  name: string;
  status: VoicePeerStatus;
}

export interface Voice {
  /** True when this browser can capture a microphone. */
  readonly supported: boolean;
  readonly joined: boolean;
  readonly muted: boolean;
  /** Join the room's voice mesh. Never rejects: problems (e.g. mic denied) are reported via onMessage. */
  join(): Promise<void>;
  leave(): void;
  setMuted(muted: boolean): void;
  /** Everyone else currently in voice, with the state of the call to them. */
  onPeers: ((peers: VoicePeer[]) => void) | null;
  onJoined: ((joined: boolean) => void) | null;
  /** Human-readable note or problem. */
  onMessage: ((text: string) => void) | null;
  dispose(): void;
}

/** Low-latency capture settings. Plain values are 'ideal' constraints, so nothing fails if unsupported. */
export function micConstraints(supported: Partial<Record<string, boolean>> = {}): MediaTrackConstraints {
  const want: Record<string, unknown> = {
    channelCount: 1,
    sampleRate: 48000,
    latency: 0,
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
  };
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(want)) if (supported[k] !== false) out[k] = v;
  return out as MediaTrackConstraints;
}

/** Receiver side: smallest jitter buffer / playout delay the browser will allow. */
export function tuneReceivers(pc: RTCPeerConnection): void {
  for (const r of pc.getReceivers()) {
    if (r.track?.kind !== 'audio') continue;
    const rx = r as RTCRtpReceiver & { jitterBufferTarget?: number | null; playoutDelayHint?: number | null };
    try {
      if ('jitterBufferTarget' in rx) rx.jitterBufferTarget = 0;
    } catch {
      /* unsupported value */
    }
    try {
      if ('playoutDelayHint' in rx) rx.playoutDelayHint = 0;
    } catch {
      /* unsupported */
    }
  }
}

export function describeMicError(e: unknown): string {
  const name = (e as { name?: string } | null)?.name;
  if (name === 'NotAllowedError' || name === 'SecurityError') return 'Microphone permission was denied.';
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'No microphone was found.';
  if (name === 'NotReadableError') return 'The microphone is in use by another application.';
  return 'Could not access the microphone.';
}

const CALL_OPTIONS = { sdpTransform: (sdp: string) => tuneOpusSdp(sdp) };

interface Link {
  call: MediaConnection;
  audio: HTMLAudioElement | null;
  status: VoicePeerStatus;
}

/**
 * Voice chat as a full mesh of PeerJS media calls among every human who joined voice. Joining is
 * announced through the lobby (slot.voiceId); the peer with the smaller id places the call so each
 * pair has exactly one call. Everything is best-effort and isolated from the data session.
 */
class VoiceMesh implements Voice {
  joined = false;
  muted = false;
  onPeers: Voice['onPeers'] = null;
  onJoined: Voice['onJoined'] = null;
  onMessage: Voice['onMessage'] = null;

  private local: MediaStream | null = null;
  private audioCtx: AudioContext | null = null;
  private links = new Map<string, Link>(); // by remote peer id
  private unsub: (() => void) | null = null;
  private joining = false;

  constructor(private ep: VoiceEndpoint | undefined) {}

  get supported(): boolean {
    return typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia;
  }

  private note(text: string): void {
    this.onMessage?.(text);
  }

  private async getMic(): Promise<MediaStream | null> {
    if (!this.supported) {
      this.note('Voice chat needs a secure (https) page and a browser with microphone support. You can listen but others cannot hear you.');
      return null;
    }
    try {
      const supported = navigator.mediaDevices.getSupportedConstraints?.() ?? {};
      const stream = await navigator.mediaDevices.getUserMedia({ audio: micConstraints(supported as Record<string, boolean>), video: false });
      for (const t of stream.getAudioTracks()) (t as MediaStreamTrack & { contentHint: string }).contentHint = 'speech';
      return stream;
    } catch (e) {
      this.note(`${describeMicError(e)} You can listen but others cannot hear you.`);
      return null;
    }
  }

  /** A silent stream, so we can still place/answer calls without a microphone. */
  private silentStream(): MediaStream | undefined {
    try {
      const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (Ctx) {
        this.audioCtx = new Ctx();
        return this.audioCtx.createMediaStreamDestination().stream;
      }
    } catch {
      /* fall through */
    }
    return undefined;
  }

  async join(): Promise<void> {
    if (this.joined || this.joining) return;
    const ep = this.ep;
    const peer = ep?.getPeer();
    if (!ep || !peer || peer.destroyed) {
      this.note('Voice chat is not available in this session.');
      return;
    }
    this.joining = true;
    try {
      const mic = await this.getMic();
      this.local = mic ?? this.silentStream() ?? null;
      this.applyMute();
      if (!this.joining) return; // left while the permission prompt was open
      this.joined = true;
      ep.setOnCall((call) => this.handleIncoming(call));
      this.unsub = ep.subscribe((l) => this.sync(l));
      ep.setActive(true);
      this.onJoined?.(true);
      this.sync(ep.lobby());
    } catch {
      this.note('Could not start voice chat.');
      this.cleanup();
    } finally {
      this.joining = false;
    }
  }

  private sync(lobby: Lobby): void {
    const ep = this.ep;
    const me = ep?.getPeer()?.id;
    if (!this.joined || !ep || !me) return;
    const wanted = new Set<string>();
    for (const s of lobby.slots) {
      if (s.id === ep.myId() || !s.voiceId) continue;
      wanted.add(s.voiceId);
      if (!this.links.has(s.voiceId) && me < s.voiceId) this.place(s.voiceId);
    }
    for (const [pid, link] of [...this.links]) {
      if (!wanted.has(pid)) {
        this.links.delete(pid);
        this.closeLink(link);
      }
    }
    this.emitPeers();
  }

  private place(remote: string): void {
    const peer = this.ep?.getPeer();
    if (!peer || !this.local) return;
    try {
      this.register(remote, peer.call(remote, this.local, CALL_OPTIONS));
    } catch {
      /* will show as connecting; harmless */
    }
  }

  private handleIncoming(call: MediaConnection): void {
    if (!this.joined) {
      call.close();
      return;
    }
    try {
      call.answer(this.local ?? undefined, CALL_OPTIONS);
      this.register(call.peer, call);
    } catch {
      call.close();
    }
  }

  private register(remote: string, call: MediaConnection): void {
    const old = this.links.get(remote);
    if (old && old.call !== call) this.closeLink(old);
    const link: Link = { call, audio: null, status: 'connecting' };
    this.links.set(remote, link);
    call.on('stream', (stream) => {
      if (this.links.get(remote) !== link) return;
      if (!link.audio && typeof document !== 'undefined') {
        const a = document.createElement('audio');
        a.autoplay = true;
        a.setAttribute('playsinline', '');
        a.style.display = 'none';
        document.body.append(a);
        link.audio = a;
      }
      if (link.audio) {
        link.audio.srcObject = stream;
        void link.audio.play().catch(() => this.note('Tap the page to hear voice chat.'));
      }
      link.status = 'connected';
      const pc = (call as unknown as { peerConnection?: RTCPeerConnection }).peerConnection;
      if (pc) tuneReceivers(pc);
      this.emitPeers();
    });
    const failed = () => {
      if (this.links.get(remote) !== link) return;
      link.status = 'failed';
      this.emitPeers();
    };
    call.on('close', failed);
    call.on('error', failed);
    this.emitPeers();
  }

  private closeLink(link: Link): void {
    try {
      link.call.close();
    } catch {
      /* already closed */
    }
    if (link.audio) {
      link.audio.srcObject = null;
      link.audio.remove();
      link.audio = null;
    }
  }

  private emitPeers(): void {
    const ep = this.ep;
    if (!ep || !this.onPeers) return;
    const peers: VoicePeer[] = [];
    for (const s of ep.lobby().slots) {
      if (s.id === ep.myId() || !s.voiceId) continue;
      peers.push({ id: s.id, name: s.name, status: this.links.get(s.voiceId)?.status ?? 'connecting' });
    }
    this.onPeers(this.joined ? peers : []);
  }

  private applyMute(): void {
    this.local?.getAudioTracks().forEach((t) => (t.enabled = !this.muted));
  }

  setMuted(m: boolean): void {
    this.muted = m;
    this.applyMute();
  }

  private cleanup(): void {
    const was = this.joined;
    this.joined = false;
    this.joining = false;
    this.unsub?.();
    this.unsub = null;
    for (const l of this.links.values()) this.closeLink(l);
    this.links.clear();
    this.local?.getTracks().forEach((t) => t.stop());
    this.local = null;
    void this.audioCtx?.close().catch(() => undefined);
    this.audioCtx = null;
    if (was) {
      try {
        this.ep?.setOnCall(null);
        this.ep?.setActive(false);
      } catch {
        /* session already closed */
      }
      this.onJoined?.(false);
      this.onPeers?.([]);
    }
  }

  leave(): void {
    this.cleanup();
  }

  dispose(): void {
    this.cleanup();
    this.onPeers = this.onJoined = this.onMessage = null;
  }
}

/** Voice chat for a session. Works with the real PeerJS sessions; in-memory sessions report it as unavailable. */
export function createVoice(session: HostSession | GuestSession): Voice {
  const ep = (session as unknown as { voiceEndpoint?: VoiceEndpoint }).voiceEndpoint;
  return new VoiceMesh(ep);
}
