/**
 * MESH CONTRACT (owned by src/mesh). "Big rooms" for up to 100 players: a torrent-style WebRTC gossip mesh,
 * ported from the P2PCast swarm (/home/harsha/wor/live-brodcaster/js/{signaling,swarm,core}).
 * No server: peers discover each other through public WebTorrent trackers + Nostr relays.
 *
 * Topology
 *  - Every node keeps a few data-channel neighbours (player 4..8; host 8..16). Nobody connects to everyone.
 *  - Host STATE flows outward: the host signs each state with its room key; every node verifies, keeps the
 *    newest rev, and forwards it to its neighbours (flood with rev dedupe). Nodes also learn their hop
 *    distance to the host from it (unsigned `hops`, incremented per relay).
 *  - Player ACTIONS flow inward: signed by the player's own key (authorId = hash of its public key), sent to
 *    the 2 neighbours with the smallest hop distance; relays verify the author signature and keep forwarding
 *    toward the host (dedupe by id, ttl 12). The host verifies again and hands them to the game.
 *  - CHAT and EMOTES flood the whole mesh (signed, rate-limited per author, as in P2PCast).
 *
 * Security (same model as P2PCast A1/A6): host key binds the room id (roomId = hash(host public key)), so a
 * peer can't forge state; player keys bind authorIds, so nobody can act as someone else; malformed/forged/
 * flooding neighbours accrue points and get banned; optional password => AES-GCM sealed payloads and a
 * password-derived discovery topic (room not findable without it).
 */

export const MESH_MAX_PLAYERS = 100;

export interface MeshStats {
  neighbours: number;
  /** Hops to the host as last learned (0 on the host; Infinity until the first state arrives). */
  hops: number;
  /** Distinct players heard from (heartbeats) in the last ~10 s. */
  players: number;
  upBps: number;
  downBps: number;
  /** Transports up: e.g. { tracker: 3, nostr: 2 } */
  transports: Record<string, number>;
}

export interface MeshChat {
  id: string;
  authorId: string;
  nick: string;
  text: string;
  ts: number;
  fromHost: boolean;
  self: boolean;
}

export interface MeshOptions {
  /** Optional room password: seals all payloads and changes the discovery topic. */
  password?: string;
  /** Extra trackers / relays / ICE servers (TURN). Defaults are the P2PCast ones. */
  trackers?: string[];
  relays?: string[];
  iceServers?: RTCIceServer[];
}

export interface MeshHost {
  /** Room id (base64url, ~16 chars) derived from the host public key. Invite link: `#big=<roomId>` (+ `&k=<password>` if shared). */
  readonly roomId: string;
  readonly authorId: string;
  /** A player's signed action arrived (already author-verified). `action` is opaque JSON: validate it. */
  onAction: ((authorId: string, action: unknown) => void) | null;
  onChat: ((c: MeshChat) => void) | null;
  onStats: ((s: MeshStats) => void) | null;
  /**
   * Publish a new authoritative state (opaque JSON, <= 48 KB serialized). Each call gets the next rev.
   * The mesh rate-limits flooding itself: `urgent` states go out immediately, others at most every 500 ms
   * (the newest pending one wins).
   */
  publish(state: unknown, urgent: boolean): void;
  sendChat(text: string): void;
  /** Ban an author (their actions/chat are dropped mesh-wide: the ban list is included in state envelopes). */
  ban(authorId: string): void;
  close(): void;
}

export interface MeshPlayer {
  readonly roomId: string;
  readonly authorId: string;
  /** Newest verified host state (opaque JSON: validate it). Fires once per new rev. */
  onState: ((state: unknown) => void) | null;
  onChat: ((c: MeshChat) => void) | null;
  onStats: ((s: MeshStats) => void) | null;
  /** No state for 15 s and no neighbours: host gone or unreachable. Keeps trying in the background. */
  onLost: ((reason: string) => void) | null;
  /** Signed, routed to the host. Small JSON (<= 8 KB). Returns false if rate-limited locally (> 8/s). */
  send(action: unknown): boolean;
  sendChat(text: string): void;
  close(): void;
}

/**
 * src/mesh/index.ts:
 *   export async function hostMesh(nick: string, opts?: MeshOptions): Promise<MeshHost>
 *   export async function joinMesh(roomId: string, nick: string, opts?: MeshOptions): Promise<MeshPlayer>
 *   export function createMemoryMesh(): { host(nick, opts?): Promise<MeshHost>; join(roomId, nick, opts?): Promise<MeshPlayer>;
 *     // test hub: same node classes, in-process transports, random sparse topology; lets tests run 100 players.
 *     setLatency(ms: number): void; dropRate(p: number): void; }
 */
