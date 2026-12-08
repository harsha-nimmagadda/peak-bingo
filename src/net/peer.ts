import Peer, { DataConnection, MediaConnection } from 'peerjs';
import { NetError } from './errors';
import { generateCode, peerIdFor } from './roomCode';
import { withChunking, type Transport } from './transport';

export function toNetError(err: unknown): NetError {
  const type = (err as { type?: string } | null)?.type;
  switch (type) {
    case 'peer-unavailable':
      return new NetError('unknown-code');
    case 'network':
    case 'server-error':
    case 'socket-error':
    case 'socket-closed':
      return new NetError('unreachable');
    default:
      return new NetError('failed');
  }
}

export const OPEN_TIMEOUT_MS = 12_000;

/** Wrap a PeerJS data connection as a Transport (with chunking for big messages). */
function wrapConnection(conn: DataConnection): Transport {
  return withChunking(wrapRaw(conn));
}

function wrapRaw(conn: DataConnection): Transport {
  const t: Transport = {
    onMessage: null,
    onClose: null,
    onError: null,
    send: (data) => conn.send(data),
    close: () => conn.close(),
  };
  conn.on('data', (d) => t.onMessage?.(d));
  let closed = false;
  const fireClose = () => {
    if (closed) return;
    closed = true;
    t.onClose?.();
  };
  conn.on('close', fireClose);
  // PeerJS reports "message-too-big" as a connection 'error' although the link is fine: do not treat it as a close
  // (from Coil). withChunking() keeps our messages under the limit anyway.
  conn.on('error', (err) => {
    if ((err as { type?: string } | null)?.type === 'message-too-big') t.onError?.(err);
    else fireClose();
  });
  // Underlying ICE connection dying does not always emit 'close' promptly.
  const pc = (conn as unknown as { peerConnection?: RTCPeerConnection }).peerConnection;
  pc?.addEventListener('iceconnectionstatechange', () => {
    if (pc.iceConnectionState === 'closed' || pc.iceConnectionState === 'failed') fireClose();
  });
  return t;
}

/** What the session and voice layers need from the underlying PeerJS peer. */
export interface PeerAccess {
  getPeer(): Peer | null;
  setOnCall(fn: ((call: MediaConnection) => void) | null): void;
}

function openPeer(id?: string): Promise<Peer> {
  return new Promise((resolve, reject) => {
    const peer = id ? new Peer(id) : new Peer();
    const timer = setTimeout(() => {
      peer.destroy();
      reject(new NetError('unreachable'));
    }, OPEN_TIMEOUT_MS);
    peer.on('open', () => {
      clearTimeout(timer);
      resolve(peer);
    });
    peer.on('error', (err) => {
      clearTimeout(timer);
      peer.destroy();
      reject(Object.assign(toNetError(err), { peerType: (err as { type?: string }).type }));
    });
  });
}

export interface HostRoom extends PeerAccess {
  code: string;
  destroy(): void;
}

/**
 * Register as the host under `nbgames-<CODE>`. Regenerates the code if the id is taken.
 * `onConnection` fires for every guest connection once it is open.
 */
export async function createHostRoom(onConnection: (t: Transport) => void): Promise<HostRoom> {
  let peer: Peer | null = null;
  let code = '';
  for (let attempt = 0; attempt < 6; attempt++) {
    code = generateCode();
    try {
      peer = await openPeer(peerIdFor(code));
      break;
    } catch (e) {
      const type = (e as { peerType?: string }).peerType;
      if (type === 'unavailable-id' && attempt < 5) continue;
      throw e;
    }
  }
  if (!peer) throw new NetError('failed');
  const live = peer;
  let destroyed = false;
  let onCall: ((call: MediaConnection) => void) | null = null;

  live.on('connection', (conn) => {
    conn.on('open', () => onConnection(wrapConnection(conn)));
  });
  live.on('call', (call) => {
    if (onCall) onCall(call);
    else call.close();
  });
  // Keep the code registered with the broker if the signalling link drops.
  live.on('disconnected', () => {
    const retry = () => {
      if (destroyed || live.destroyed) return;
      if (live.disconnected) live.reconnect();
      setTimeout(() => {
        if (!destroyed && !live.destroyed && live.disconnected) retry();
      }, 3000);
    };
    setTimeout(retry, 1000);
  });
  live.on('error', () => {
    /* connection-level problems surface through the transports */
  });
  return {
    code,
    getPeer: () => live,
    setOnCall: (fn) => {
      onCall = fn;
    },
    destroy() {
      destroyed = true;
      live.destroy();
    },
  };
}

export interface GuestLink extends PeerAccess {
  transport: Transport;
  destroy(): void;
}

/** Connects to the host's room by code. Rejects with a NetError describing why not. */
export async function connectToHost(code: string): Promise<GuestLink> {
  const peer = await openPeer();
  let onCall: ((call: MediaConnection) => void) | null = null;
  peer.on('call', (call) => {
    if (onCall) onCall(call);
    else call.close();
  });
  try {
    const transport = await new Promise<Transport>((resolve, reject) => {
      let done = false;
      const finish = (fn: () => void) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        peer.off('error', onErr);
        fn();
      };
      const onErr = (err: unknown) => finish(() => reject(toNetError(err)));
      const conn = peer.connect(peerIdFor(code), { reliable: true, serialization: 'json' });
      const timer = setTimeout(
        () =>
          finish(() => {
            conn.close();
            reject(new NetError('failed'));
          }),
        OPEN_TIMEOUT_MS,
      );
      peer.on('error', onErr);
      conn.on('open', () => finish(() => resolve(wrapConnection(conn))));
      conn.on('error', onErr);
    });
    return {
      transport,
      getPeer: () => peer,
      setOnCall: (fn) => {
        onCall = fn;
      },
      destroy: () => peer.destroy(),
    };
  } catch (e) {
    peer.destroy();
    throw e;
  }
}
