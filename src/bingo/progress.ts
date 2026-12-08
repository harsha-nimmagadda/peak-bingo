import type { SimEvent, TickInfo } from '../sim/types';
import { getChallenge, makeTracker } from './catalog';
import { FREE_CELL, type Card, type Tracker } from './types';

/** Local per-player progress for all 24 challenges of a card. */
export class CardProgress {
  private trackers: (Tracker | null)[] = [];
  private targets: number[] = [];
  private reported: boolean[] = [];
  private pending: number[] = [];

  constructor(public readonly card: Card) {
    for (let i = 0; i < card.cells.length; i++) {
      const def = i === FREE_CELL ? undefined : getChallenge(card.cells[i]!);
      this.trackers.push(def ? makeTracker(def) : null);
      this.targets.push(def ? def.target : 1);
      this.reported.push(!def);
    }
  }

  onEvent(e: SimEvent): void {
    for (const t of this.trackers) if (t) t.onEvent(e);
    this.scan();
  }

  onTick(info: TickInfo): void {
    for (const t of this.trackers) if (t) t.onTick(info);
    this.scan();
  }

  progress(cell: number): { value: number; target: number } {
    const t = this.trackers[cell];
    if (!t) return { value: 1, target: 1 };
    return { value: t.progress(), target: this.targets[cell]! };
  }

  /** Cells whose tracker newly reached its target since the last call (draining). */
  newlyCompleted(): number[] {
    const out = this.pending;
    this.pending = [];
    return out;
  }

  private scan(): void {
    for (let i = 0; i < this.trackers.length; i++) {
      const t = this.trackers[i];
      if (t && !this.reported[i] && t.progress() >= this.targets[i]!) {
        this.reported[i] = true;
        this.pending.push(i);
      }
    }
  }
}
