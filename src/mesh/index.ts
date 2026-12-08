// Big-room mesh entry point. Contract: ./api.ts.
import { RoomCrypto, createHostIdentity, signalingHash } from './crypto';
import { MeshNode } from './node';
import { RtcNetwork } from './network';
import type { MeshHost, MeshOptions, MeshPlayer } from './api';

export * from './api';
export { createMemoryMesh, MemoryMesh } from './memory';
export { MeshNode } from './node';

export async function hostMesh(nick: string, opts: MeshOptions = {}): Promise<MeshHost> {
  const id = await createHostIdentity();
  const crypto = await RoomCrypto.create(id.id, opts.password, id);
  const hash = await signalingHash(id.id, opts.password);
  const node = await MeshNode.create('host', nick, crypto, new RtcNetwork(hash, 'host', opts));
  node.start();
  return node;
}

export async function joinMesh(roomId: string, nick: string, opts: MeshOptions = {}): Promise<MeshPlayer> {
  if (!/^[A-Za-z0-9_-]{16}$/.test(roomId)) throw new Error('mesh: bad room id');
  const crypto = await RoomCrypto.create(roomId, opts.password);
  const hash = await signalingHash(roomId, opts.password);
  const node = await MeshNode.create('player', nick, crypto, new RtcNetwork(hash, 'player', opts));
  node.start();
  return node;
}
