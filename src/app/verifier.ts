/**
 * Verifier logic shared by the Web Worker and the inline fallback/tests: one ReplayVerifier per seat, tolerant of
 * lost / duplicated / reordered log segments (a gap is never a failure, only malformed data is).
 */
import { decodeCodes, decodeInputs, encodeInputs, ReplayVerifier } from '../sim/replay';
import type { CurseKind } from '../sim/types';

interface Seg {
  from: number;
  data: string;
  curses: [number, CurseKind][];
  n: number;
}

interface Slot {
  v: ReplayVerifier;
  bad: boolean;
  future: Seg[];
  checks: { cell: number; tick: number }[];
}

export const MAX_FUTURE = 20;

export class VerifierPool {
  private readonly slots = new Map<number, Slot>();
  private order: number[] = [];
  private rr = 0;

  constructor(
    private readonly seed: number,
    private readonly cells: string[],
    private readonly onVerdict: (seat: number, cell: number, ok: boolean) => void,
  ) {}

  private slot(seat: number): Slot {
    let s = this.slots.get(seat);
    if (!s) {
      s = { v: new ReplayVerifier(this.seed, this.cells), bad: false, future: [], checks: [] };
      this.slots.set(seat, s);
      this.order.push(seat);
    }
    return s;
  }

  /** Ticks received contiguously for a seat (what the player may stop re-sending). */
  covered(seat: number): number {
    return this.slots.get(seat)?.v.covered ?? 0;
  }

  acks(count: number): number[] {
    return Array.from({ length: count }, (_, i) => this.covered(i));
  }

  log(seat: number, from: number, data: string, curses: [number, CurseKind][]): void {
    if (!Number.isInteger(seat) || !Number.isInteger(from) || from < 0 || typeof data !== 'string' || !Array.isArray(curses)) return;
    const s = this.slot(seat);
    if (s.bad) return;
    const codes = decodeCodes(data);
    if (!codes || codes.length === 0) return this.fail(seat, s);
    this.accept(seat, s, { from, data, curses, n: codes.length });
    this.resolve(seat, s);
  }

  private fail(seat: number, s: Slot): void {
    s.bad = true;
    s.future = [];
    this.resolve(seat, s);
  }

  private accept(seat: number, s: Slot, seg: Seg): void {
    const cov = s.v.covered;
    if (seg.from + seg.n <= cov) return; // fully known already
    if (seg.from > cov) {
      // Out of order: park it until the gap is filled.
      if (!s.future.some((f) => f.from === seg.from && f.n >= seg.n)) s.future.push(seg);
      s.future.sort((a, b) => a.from - b.from);
      while (s.future.length > MAX_FUTURE) s.future.pop();
      return;
    }
    let { from, data, curses } = seg;
    if (from < cov) {
      // Partial overlap: keep only the unseen tail.
      const inputs = decodeInputs(data);
      if (!inputs) return this.fail(seat, s);
      data = encodeInputs(inputs.slice(cov - from));
      curses = curses.filter((c) => Array.isArray(c) && c[0] >= cov);
      from = cov;
    }
    if (!s.v.addLog(from, data, curses)) return this.fail(seat, s);
    // Drain parked segments that now connect.
    for (;;) {
      const i = s.future.findIndex((f) => f.from <= s.v.covered);
      if (i < 0) break;
      const f = s.future.splice(i, 1)[0]!;
      if (f.from + f.n <= s.v.covered) continue;
      this.accept(seat, s, f);
      if (s.bad) return;
    }
  }

  /** Idempotent: a second check of the same (seat, cell) is ignored while the first is pending. */
  check(seat: number, cell: number, tick: number): void {
    if (!Number.isInteger(seat) || !Number.isInteger(cell)) return;
    const s = this.slot(seat);
    if (cell < 0 || cell > 24 || !Number.isInteger(tick) || tick < 0) return void this.onVerdict(seat, cell, false);
    if (!s.checks.some((c) => c.cell === cell)) s.checks.push({ cell, tick });
    this.resolve(seat, s);
  }

  private resolve(seat: number, s: Slot): void {
    if (!s.checks.length) return;
    const t = s.v.tick;
    s.checks = s.checks.filter((c) => {
      if (s.bad) return this.onVerdict(seat, c.cell, false), false;
      if (s.v.claimOk(c.cell, c.tick)) return this.onVerdict(seat, c.cell, true), false;
      if (t >= c.tick + 2) return this.onVerdict(seat, c.cell, false), false;
      return true;
    });
  }

  /** True while there are received-but-unreplayed ticks. */
  busy(): boolean {
    for (const s of this.slots.values()) if (!s.bad && s.v.pending > 0) return true;
    return false;
  }

  /** Replay round-robin for up to budgetMs. Returns whether more work remains. */
  work(budgetMs = 10, chunk = 240): boolean {
    const t0 = performance.now();
    let moved = true;
    while (moved && performance.now() - t0 < budgetMs) {
      moved = false;
      for (let n = 0; n < this.order.length; n++) {
        const seat = this.order[this.rr % this.order.length]!;
        this.rr++;
        const s = this.slots.get(seat)!;
        if (!s.bad && s.v.pending > 0) {
          s.v.advance(chunk);
          moved = true;
        }
        this.resolve(seat, s);
        if (performance.now() - t0 >= budgetMs) break;
      }
    }
    return this.busy();
  }
}
