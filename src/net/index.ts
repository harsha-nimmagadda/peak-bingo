import type { GuestSession, HostSession } from './api';
import { NetError } from './errors';
import { GuestCore, HostCore, type NetOptions } from './session';
import { connectToHost, createHostRoom } from './peer';
import { normalizeCode, generateCode } from './roomCode';
import { createMemoryPair } from './transport';

export * from './api';
export { NetError, describeNetError } from './errors';
export type { NetErrorKind } from './errors';
export { createVoice } from './voice';
export type { Voice, VoicePeer, VoicePeerStatus } from './voice';
export type { NetOptions } from './session';
export { normalizeCode, shareLink, codeFromHash } from './roomCode';
export { MAX_CHAT_LENGTH, MAX_NAME_LENGTH, PROTOCOL_VERSION } from './protocol';

/** Open a room on the PeerJS broker and host it, starting with `game`. */
export async function hostGame(name: string, game: string, settings: Record<string, unknown>, opts: NetOptions = {}): Promise<HostSession> {
  let core: HostCore | null = null;
  const room = await createHostRoom((t) => core?.accept(t));
  core = new HostCore(room.code, name, game, settings, opts, room, () => room.destroy());
  return core;
}

/** Join a room by code. Rejects with a NetError (message says why, e.g. room full / match in progress). */
export async function joinGame(code: string, name: string, opts: NetOptions = {}): Promise<GuestSession> {
  const norm = normalizeCode(code);
  if (!norm) throw new NetError('unknown-code');
  const link = await connectToHost(norm);
  return GuestCore.connect(norm, link.transport, name, opts, link, () => link.destroy(), link.getPeer()?.id);
}

export interface MemoryHub {
  host(name: string, game: string, settings: Record<string, unknown>): Promise<HostSession>;
  join(code: string, name: string): Promise<GuestSession>;
}

/** In-memory hub for tests: same session classes, transports are in-process pipes. */
export function createMemoryHub(opts: NetOptions = {}): MemoryHub {
  const rooms = new Map<string, HostCore>();
  let n = 0;
  return {
    async host(name, game, settings) {
      let code = generateCode();
      while (rooms.has(code)) code = generateCode();
      const core = new HostCore(code, name, game, settings, opts, null, () => rooms.delete(code));
      rooms.set(code, core);
      return core;
    },
    async join(code, name) {
      const norm = normalizeCode(code);
      const room = norm ? rooms.get(norm) : undefined;
      if (!norm || !room) throw new NetError('unknown-code');
      const [a, b] = createMemoryPair();
      room.accept(a);
      return GuestCore.connect(norm, b, name, opts, null, () => undefined, `mem-${++n}`);
    },
  };
}
