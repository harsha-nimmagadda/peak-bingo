/**
 * Adapter over src/bingo: the app only touches the bingo module through here, so contract drift is a one-file fix.
 */
import { CardProgress, getChallenge } from '../bingo';
import type { Card, ChallengeDef } from '../bingo/types';
import type { SimEvent, TickInfo } from '../sim/types';

export interface Progress {
  onEvent(e: SimEvent): void;
  onTick(i: TickInfo): void;
  /** Cells whose challenge target was reached since the last call. */
  newlyCompleted(): number[];
  /** Current value for a cell. */
  value(cell: number): number;
  target(cell: number): number;
}

export function createProgress(card: Card): Progress {
  const p = new CardProgress(card);
  return {
    onEvent: (e) => p.onEvent(e),
    onTick: (i) => p.onTick(i),
    newlyCompleted: () => p.newlyCompleted(),
    value: (c) => p.progress(c).value,
    target: (c) => p.progress(c).target,
  };
}

export function challengeOf(id: string): ChallengeDef | undefined {
  return getChallenge(id);
}
