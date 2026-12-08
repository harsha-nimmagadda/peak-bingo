/**
 * Replay anti-cheat for big rooms (contract: see the REPLAY comment at the end of src/sim/types.ts).
 * Pure TypeScript, deterministic, no DOM. Safe to run inside a Web Worker.
 */
import { CardProgress } from '../bingo/progress';
import { CARD_CELLS } from '../bingo/types';
import { World } from './world';
import { CURSE_MS, type CurseKind, type InputState } from './types';

/** Hard caps for untrusted data. */
export const MAX_LOG_CHARS = 4096; // one segment's encoded data
export const MAX_SEGMENT_TICKS = 60 * 60 * 5; // 5 minutes in one segment
export const MAX_TOTAL_TICKS = 60 * 60 * 15; // 15 minutes per verifier
export const MAX_SEGMENT_CURSES = 64;

const CURSES: CurseKind[] = Object.keys(CURSE_MS) as CurseKind[];

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const B64_INV = new Int8Array(128).fill(-1);
for (let i = 0; i < 64; i++) B64_INV[B64.charCodeAt(i)] = i;

export function inputToCode(i: InputState): number {
  return (i.left ? 1 : 0) | (i.right ? 2 : 0) | (i.jump ? 4 : 0) | (i.swing ? 8 : 0) | (i.down ? 16 : 0);
}

const codeToInput = (c: number): InputState => ({
  left: (c & 1) !== 0,
  right: (c & 2) !== 0,
  jump: (c & 4) !== 0,
  swing: (c & 8) !== 0,
  down: (c & 16) !== 0,
});

function bytesToB64(b: number[]): string {
  let s = '';
  for (let i = 0; i < b.length; i += 3) {
    const n = (b[i]! << 16) | ((b[i + 1] ?? 0) << 8) | (b[i + 2] ?? 0);
    s += B64[(n >> 18) & 63]! + B64[(n >> 12) & 63]!;
    if (i + 1 < b.length) s += B64[(n >> 6) & 63]!;
    if (i + 2 < b.length) s += B64[n & 63]!;
  }
  return s;
}

function b64ToBytes(s: string): number[] | null {
  if (s.length > MAX_LOG_CHARS || s.length % 4 === 1) return null;
  const out: number[] = [];
  let acc = 0;
  let bits = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    const v = c < 128 ? B64_INV[c]! : -1;
    if (v < 0) return null;
    acc = (acc << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out.push((acc >> bits) & 255);
      acc &= (1 << bits) - 1;
    }
  }
  return out;
}

/**
 * Token byte: low 5 bits = input code, high 3 bits = run length - 1 (0..6 = lengths 1..7);
 * 7 means a varint (7 bits per byte, LSB first, high bit = more) follows holding length - 7.
 */
export function encodeInputs(inputs: readonly InputState[]): string {
  const bytes: number[] = [];
  let i = 0;
  while (i < inputs.length) {
    const code = inputToCode(inputs[i]!);
    let j = i + 1;
    while (j < inputs.length && inputToCode(inputs[j]!) === code) j++;
    const len = j - i;
    if (len <= 7) bytes.push(code | ((len - 1) << 5));
    else {
      bytes.push(code | (7 << 5));
      let r = len - 7;
      while (r >= 128) {
        bytes.push((r & 127) | 128);
        r = Math.floor(r / 128);
      }
      bytes.push(r);
    }
    i = j;
  }
  return bytesToB64(bytes);
}

/** Decode to input codes (cheap form used internally). null on malformed data. */
export function decodeCodes(data: string, maxTicks = MAX_SEGMENT_TICKS): Uint8Array | null {
  if (typeof data !== 'string') return null;
  const bytes = b64ToBytes(data);
  if (!bytes) return null;
  // first pass: total length
  let total = 0;
  const runs: number[] = [];
  for (let i = 0; i < bytes.length; i++) {
    const t = bytes[i]!;
    let len = (t >> 5) + 1;
    if (len === 8) {
      let r = 0;
      let mul = 1;
      let k = 0;
      for (;;) {
        if (++i >= bytes.length || ++k > 4) return null;
        const b = bytes[i]!;
        r += (b & 127) * mul;
        mul *= 128;
        if (b < 128) break;
      }
      if (r < 1) return null; // canonical form only
      len = 7 + r;
    }
    total += len;
    if (total > maxTicks) return null;
    runs.push(t & 31, len);
  }
  const out = new Uint8Array(total);
  let p = 0;
  for (let i = 0; i < runs.length; i += 2) {
    out.fill(runs[i]!, p, p + runs[i + 1]!);
    p += runs[i + 1]!;
  }
  return out;
}

export function decodeInputs(data: string): InputState[] | null {
  const c = decodeCodes(data);
  if (!c) return null;
  const out: InputState[] = new Array(c.length);
  for (let i = 0; i < c.length; i++) out[i] = codeToInput(c[i]!);
  return out;
}

export interface LogSegment {
  from: number;
  data: string;
  curses: [number, CurseKind][];
}

/** Player side: records one input per sim tick and cuts segments for streaming. */
export class InputRecorder {
  private codes: number[] = [];
  private flushed = 0;
  private curseList: [number, CurseKind][] = [];

  /** Record the input for the next sim step (call once per step, before world.step). */
  record(input: InputState): void {
    this.codes.push(inputToCode(input));
  }

  /** A curse applied to the world at this point of the loop (before the next step). */
  curse(kind: CurseKind): void {
    this.curseList.push([this.codes.length, kind]);
  }

  get tick(): number {
    return this.codes.length;
  }

  flush(): LogSegment | null {
    if (this.codes.length === this.flushed) return null;
    const from = this.flushed;
    const to = this.codes.length;
    const inputs = this.codes.slice(from, to).map(codeToInput);
    const curses = this.curseList.filter((c) => c[0] < to);
    this.curseList = this.curseList.filter((c) => c[0] >= to);
    this.flushed = to;
    return { from, data: encodeInputs(inputs), curses };
  }
}

/** Host side: re-runs a player's climb and records when each card cell's tracker completes. */
export class ReplayVerifier {
  readonly world: World;
  private progress: CardProgress;
  private done: (number | null)[] = new Array(CARD_CELLS).fill(null);
  private queue: { codes: Uint8Array; pos: number }[] = [];
  private curseAt = new Map<number, CurseKind[]>();
  private received = 0; // ticks received (end of the last accepted segment)
  private ticks = 0;
  private bad = false;

  constructor(seed: number, cardCells: string[]) {
    this.world = new World({ seed });
    this.progress = new CardProgress({ seed, cells: cardCells.slice(0, CARD_CELLS) });
  }

  /** False on a gap, overlap or malformed data (the segment is then ignored). */
  addLog(from: number, data: string, curses: [number, CurseKind][]): boolean {
    if (this.bad) return false;
    if (!Number.isInteger(from) || from !== this.received) return false;
    if (!Array.isArray(curses) || curses.length > MAX_SEGMENT_CURSES) return false;
    const codes = decodeCodes(data);
    if (!codes || codes.length === 0) return false;
    if (this.received + codes.length > MAX_TOTAL_TICKS) return false;
    const to = from + codes.length;
    for (const c of curses) {
      if (!Array.isArray(c) || c.length !== 2) return false;
      if (!Number.isInteger(c[0]) || c[0] < from || c[0] >= to || !CURSES.includes(c[1])) return false;
    }
    for (const [t, k] of curses) {
      const l = this.curseAt.get(t);
      if (l) l.push(k);
      else this.curseAt.set(t, [k]);
    }
    this.queue.push({ codes, pos: 0 });
    this.received = to;
    return true;
  }

  /** Ticks received but not yet replayed. */
  get pending(): number {
    return this.received - this.ticks;
  }

  /** Ticks received in total (end of the log so far). */
  get covered(): number {
    return this.received;
  }

  get tick(): number {
    return this.ticks;
  }

  advance(maxSteps: number): void {
    let budget = Math.min(maxSteps, this.received - this.ticks);
    const w = this.world;
    const p = this.progress;
    while (budget > 0 && this.queue.length) {
      const seg = this.queue[0]!;
      const codes = seg.codes;
      while (budget > 0 && seg.pos < codes.length) {
        const cs = this.curseAt.get(this.ticks);
        if (cs) {
          for (const k of cs) w.applyCurse(k);
          this.curseAt.delete(this.ticks);
        }
        const c = codes[seg.pos++]!;
        const evs = w.step({ left: (c & 1) !== 0, right: (c & 2) !== 0, jump: (c & 4) !== 0, swing: (c & 8) !== 0, down: (c & 16) !== 0 });
        this.ticks++;
        budget--;
        for (let i = 0; i < evs.length; i++) p.onEvent(evs[i]!);
        p.onTick(w.tick());
        const nc = p.newlyCompleted();
        for (let i = 0; i < nc.length; i++) this.done[nc[i]!] = this.ticks;
      }
      if (seg.pos >= codes.length) this.queue.shift();
    }
  }

  completedAt(cell: number): number | null {
    return this.done[cell] ?? null;
  }

  /** Contract rule: a claim for `cell` at tick T is valid iff completedAt(cell) !== null && completedAt(cell) <= T + 2. */
  claimOk(cell: number, tick: number): boolean {
    const c = this.completedAt(cell);
    return c !== null && Number.isFinite(tick) && c <= tick + 2;
  }
}
