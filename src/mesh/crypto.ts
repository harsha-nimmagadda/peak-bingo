// Room identity, signing and password sealing (WebCrypto only). Ported from P2PCast js/core/crypto.js.
//
// roomId    = base64url(sha256(hostPublicKeyRaw)[0..12])  (16 chars)
// STATE     = signed by the host identity (ECDSA P-256 / SHA-256); every node verifies before keeping/forwarding.
// authorId  = base64url(sha256(authorPublicKeyRaw))[0..12]  (throwaway key per node; signs actions/chat/heartbeats)
// Password  = AES-GCM 256 key from PBKDF2(password, salt = app:roomId); the discovery topic includes the password too.

import { concatBytes, sha1Hex, sha256, textEncoder, toBase64Url, fromBase64Url } from './util';

const ECDSA = { name: 'ECDSA', namedCurve: 'P-256' } as const;
const SIGN_ALGO = { name: 'ECDSA', hash: 'SHA-256' } as const;

/** Fixed app salt: Peak Bingo rooms never collide with P2PCast streams (different topic + PBKDF2 salt). */
export const APP_SALT = 'peakbingo';

export const AUTHOR_ID_RE = /^[A-Za-z0-9_-]{12}$/;

export async function roomIdFromPublicKey(publicKeyRaw: Uint8Array): Promise<string> {
  return toBase64Url((await sha256(publicKeyRaw)).slice(0, 12));
}

export async function authorIdOf(publicKeyRaw: Uint8Array): Promise<string> {
  return toBase64Url(await sha256(publicKeyRaw)).slice(0, 12);
}

export interface Identity {
  privateKey: CryptoKey;
  publicKey: CryptoKey;
  publicKeyRaw: Uint8Array;
  /** roomId for host identities; authorId for author identities. */
  id: string;
}

async function makeIdentity(idOf: (raw: Uint8Array) => Promise<string>): Promise<Identity> {
  const pair = await crypto.subtle.generateKey(ECDSA, false, ['sign', 'verify']) as CryptoKeyPair;
  const publicKeyRaw = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  return { privateKey: pair.privateKey, publicKey: pair.publicKey, publicKeyRaw, id: await idOf(publicKeyRaw) };
}

export const createHostIdentity = (): Promise<Identity> => makeIdentity(roomIdFromPublicKey);
export const createAuthorIdentity = (): Promise<Identity> => makeIdentity(authorIdOf);

export async function importPublicKey(publicKeyRaw: Uint8Array): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', publicKeyRaw as BufferSource, ECDSA, true, ['verify']);
}

export async function sign(privateKey: CryptoKey, bytes: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.sign(SIGN_ALGO, privateKey, bytes as BufferSource));
}

export async function verify(publicKey: CryptoKey, signature: Uint8Array, bytes: Uint8Array): Promise<boolean> {
  try { return await crypto.subtle.verify(SIGN_ALGO, publicKey, signature as BufferSource, bytes as BufferSource); }
  catch { return false; }
}

const keyCache = new Map<string, Promise<CryptoKey>>();

/** AES-GCM key for a private room, or null for a public room. Cached (PBKDF2 is slow). */
export function deriveRoomKey(password: string | undefined, roomId: string): Promise<CryptoKey | null> {
  if (!password) return Promise.resolve(null);
  const ck = `${roomId}\n${password}`;
  let p = keyCache.get(ck);
  if (!p) {
    p = (async () => {
      const base = await crypto.subtle.importKey('raw', textEncoder.encode(password), 'PBKDF2', false, ['deriveKey']);
      return crypto.subtle.deriveKey(
        { name: 'PBKDF2', salt: textEncoder.encode(`${APP_SALT}:${roomId}`), iterations: 150_000, hash: 'SHA-256' },
        base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    })();
    keyCache.set(ck, p);
  }
  return p;
}

/** Output: iv(12) || ciphertext+tag. */
export async function encrypt(key: CryptoKey, bytes: Uint8Array): Promise<Uint8Array> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, bytes as BufferSource));
  return concatBytes(iv, ct);
}

/** Throws if the key is wrong or data was tampered with. */
export async function decrypt(key: CryptoKey, bytes: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.slice(0, 12) }, key, bytes.slice(12) as BufferSource));
}

/** 40-char hex (20 bytes) used as the WebTorrent info_hash / Nostr topic for the room. */
export function signalingHash(roomId: string, password = ''): Promise<string> {
  return sha1Hex(`${APP_SALT}:v1:${roomId}:${password}`);
}

/** Bytes an author signs for gossip/actions (kind distinguishes chat / act / hb so signatures can't be replayed across kinds). */
export function gossipSigningBytes(kind: string, id: string, body: string): Uint8Array {
  return textEncoder.encode(`${APP_SALT}-gossip:1\n${kind}\n${id}\n${body}`);
}

/** Bytes the host signs for a state envelope: rev, ban list and (possibly sealed) body. */
export function stateSigningBytes(rev: number, bans: readonly string[], body: string): Uint8Array {
  return textEncoder.encode(`${APP_SALT}-state:1\n${rev}\n${bans.join(',')}\n${body}`);
}

/** Per-room crypto bundle: optional AES sealing of bodies, host verification key. */
export class RoomCrypto {
  hostKey: CryptoKey | null = null;
  hostKeyRaw: Uint8Array | null = null;
  constructor(readonly roomId: string, readonly aesKey: CryptoKey | null, readonly hostIdentity: Identity | null = null) {
    if (hostIdentity) { this.hostKey = hostIdentity.publicKey; this.hostKeyRaw = hostIdentity.publicKeyRaw; }
  }
  static async create(roomId: string, password?: string, hostIdentity: Identity | null = null): Promise<RoomCrypto> {
    return new RoomCrypto(roomId, await deriveRoomKey(password, roomId), hostIdentity);
  }
  get sealed(): boolean { return !!this.aesKey; }

  /** Viewer: adopt the host key from a state envelope. false if it doesn't match the room id. */
  async adoptHostKey(raw: Uint8Array): Promise<boolean> {
    if (this.hostKey) return true;
    if ((await roomIdFromPublicKey(raw)) !== this.roomId) return false;
    this.hostKeyRaw = raw;
    this.hostKey = await importPublicKey(raw);
    return true;
  }

  /** JSON value -> wire body string (base64url AES-GCM when sealed, plain JSON otherwise). */
  async seal(json: string): Promise<string> {
    return this.aesKey ? toBase64Url(await encrypt(this.aesKey, textEncoder.encode(json))) : json;
  }
  /** Wire body string -> JSON text. Throws when the password is wrong or the body was tampered with. */
  async open(body: string): Promise<string> {
    if (!this.aesKey) return body;
    return new TextDecoder().decode(await decrypt(this.aesKey, fromBase64Url(body)));
  }
}
