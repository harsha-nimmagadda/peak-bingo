import { DEFAULT_SETTINGS, type RoundSettings } from '../bingo/types';

/** Validates untrusted lobby settings into RoundSettings. */
export function parseSettings(x: unknown): RoundSettings {
  const d = DEFAULT_SETTINGS;
  if (typeof x !== 'object' || x === null) return { ...d };
  const r = x as Record<string, unknown>;
  const minutes = typeof r.minutes === 'number' && Number.isFinite(r.minutes) ? Math.min(10, Math.max(2, Math.round(r.minutes))) : d.minutes;
  const seed = typeof r.seed === 'number' && Number.isFinite(r.seed) ? Math.floor(Math.abs(r.seed)) % 2147483647 : d.seed;
  return {
    mode: r.mode === 'race' ? 'race' : 'lockout',
    seed: seed || 1,
    minutes,
    curses: r.curses !== false,
    lines: r.lines === 2 ? 2 : 1,
  };
}

export const randomSeed = (): number => 1 + Math.floor(Math.random() * 2147483000);

/** Daily seed from the UTC date, e.g. 2026-12-08 -> 20261208. */
export function dailySeed(d = new Date()): number {
  return d.getUTCFullYear() * 10000 + (d.getUTCMonth() + 1) * 100 + d.getUTCDate();
}
export function dailyKey(d = new Date()): string {
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}
