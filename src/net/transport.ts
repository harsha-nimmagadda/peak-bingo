/** Minimal message pipe; PeerJS connections and the in-memory test transport both implement it. */
export interface Transport {
  send(data: unknown): void;
  close(): void;
  onMessage: ((data: unknown) => void) | null;
  onClose: (() => void) | null;
  /** Non-fatal problem (e.g. PeerJS "message too big"); the transport stays usable. */
  onError?: ((err: unknown) => void) | null;
}

/** PeerJS's JSON channel refuses messages >= 16300 bytes (emits an error); the memory pipe models that. */
export const WIRE_LIMIT_BYTES = 16_300;
/** Messages whose JSON is longer than this are split into chunks (well under the wire limit, even for UTF-8). */
export const CHUNK_CHARS = 4_000;
/** Largest message we are willing to reassemble (chars of JSON). */
export const MAX_ASSEMBLED_CHARS = 512_000;

interface Chunk {
  __c: number; // message id
  i: number;
  n: number;
  d: string;
}

const isChunk = (x: unknown): x is Chunk => {
  const c = x as Chunk | null;
  return (
    typeof c === 'object' && c !== null && Number.isInteger(c.__c) && Number.isInteger(c.i) && Number.isInteger(c.n) &&
    typeof c.d === 'string' && c.n > 0 && c.n <= Math.ceil(MAX_ASSEMBLED_CHARS / CHUNK_CHARS) && c.i >= 0 && c.i < c.n
  );
};

/**
 * Wraps a reliable, ordered transport so messages of any size up to MAX_ASSEMBLED_CHARS get through:
 * big ones are sent as ordered string chunks and reassembled on the other side (adapted from Coil's
 * "message-too-big" handling, which only skipped them).
 */
export function withChunking(raw: Transport): Transport {
  let nextId = 1;
  let partId = -1;
  let partN = 0;
  let parts: string[] = [];
  const t: Transport = {
    onMessage: null,
    onClose: null,
    onError: null,
    send(data) {
      const json = JSON.stringify(data);
      if (json === undefined) return;
      if (json.length <= CHUNK_CHARS) return raw.send(data);
      if (json.length > MAX_ASSEMBLED_CHARS) {
        const err = Object.assign(new Error(`Message too big (${json.length} chars)`), { type: 'message-too-big' });
        if (t.onError) t.onError(err);
        else console.warn('[net]', err.message);
        return;
      }
      const id = nextId++;
      const n = Math.ceil(json.length / CHUNK_CHARS);
      for (let i = 0; i < n; i++) raw.send({ __c: id, i, n, d: json.slice(i * CHUNK_CHARS, (i + 1) * CHUNK_CHARS) } satisfies Chunk);
    },
    close: () => raw.close(),
  };
  raw.onMessage = (data) => {
    if (!isChunk(data)) return t.onMessage?.(data);
    if (data.i === 0) {
      partId = data.__c;
      partN = data.n;
      parts = [];
    }
    if (data.__c !== partId || data.n !== partN || data.i !== parts.length) {
      partId = -1; // out of sequence: drop this message
      parts = [];
      return;
    }
    parts.push(data.d);
    if (parts.length < data.n) return;
    const json = parts.join('');
    partId = -1;
    parts = [];
    try {
      t.onMessage?.(JSON.parse(json));
    } catch {
      /* corrupt: drop */
    }
  };
  raw.onClose = () => t.onClose?.();
  raw.onError = (e) => t.onError?.(e);
  return t;
}

class MemoryEnd implements Transport {
  onMessage: ((data: unknown) => void) | null = null;
  onClose: (() => void) | null = null;
  onError: ((err: unknown) => void) | null = null;
  peer!: MemoryEnd;
  closed = false;

  send(data: unknown): void {
    if (this.closed) return;
    // Round-trip through JSON like a real wire, delivered asynchronously; oversized messages error like PeerJS.
    const json = JSON.stringify(data);
    if (json.length >= WIRE_LIMIT_BYTES) {
      const err = Object.assign(new Error('Message too big for JSON channel'), { type: 'message-too-big' });
      queueMicrotask(() => this.onError?.(err));
      return;
    }
    const copy = JSON.parse(json);
    queueMicrotask(() => {
      if (!this.peer.closed) this.peer.onMessage?.(copy);
    });
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    queueMicrotask(() => {
      const other = this.peer;
      if (!other.closed) {
        other.closed = true;
        other.onClose?.();
      }
      this.onClose?.();
    });
  }
}

/** Two connected in-memory transports (for tests), with chunking like the real ones. `raw` skips chunking. */
export function createMemoryPair(opts: { raw?: boolean } = {}): [Transport, Transport] {
  const a = new MemoryEnd();
  const b = new MemoryEnd();
  a.peer = b;
  b.peer = a;
  return opts.raw ? [a, b] : [withChunking(a), withChunking(b)];
}
