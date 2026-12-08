// Types shared by the signaling transports.
import type { RtcHandshake } from './rtc';

export interface TransportStatus {
  transport: 'tracker' | 'nostr';
  url: string;
  state: 'connecting' | 'open' | 'error' | 'closed';
  [extra: string]: unknown;
}

export interface TransportCtx {
  readonly peerId: string;
  readonly role: 'host' | 'player';
  readonly roomHash: string;
  readonly rtcConfig: RTCConfiguration;
  readonly running: boolean;
  wantPeers(): number;
  hasPeer(id: string): boolean;
  /** May we start a brand-new outgoing handshake to this (known) remote? */
  canInitiate(id: string): boolean;
  claim(remoteId: string, initiatorId: string, hs: RtcHandshake): boolean;
  opened(remoteId: string, hs: RtcHandshake): void;
  failed(remoteId: string, hs: RtcHandshake): void;
  status(s: TransportStatus): void;
}

export interface Transport {
  start(): void;
  stop(): void;
  announce(): void;
}

export const errMsg = (e: unknown): string => (e instanceof Error ? e.message : String(e));
