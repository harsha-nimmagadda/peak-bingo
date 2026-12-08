import { readStore, writeStore } from '../core/storage';
import type { BingoMode } from '../bingo/types';

export type LevelChoice = 'easy' | 'normal' | 'hard' | 'mixed';
export type TouchPref = 'auto' | 'on' | 'off';

export interface SoloPrefs {
  bots: number;
  level: LevelChoice;
  mode: BingoMode;
  minutes: number;
  lines: 1 | 2;
  curses: boolean;
}

export interface Prefs {
  name: string;
  color: number;
  sfx: number;
  music: number;
  touch: TouchPref;
  solo: SoloPrefs;
  seenHowTo: boolean;
}

const KEY = 'pb.prefs.v1';
const DEFAULTS: Prefs = {
  name: '',
  color: 1,
  sfx: 0.8,
  music: 0.5,
  touch: 'auto',
  solo: { bots: 2, level: 'normal', mode: 'lockout', minutes: 5, lines: 1, curses: true },
  seenHowTo: false,
};

const num = (x: unknown, lo: number, hi: number, d: number): number => (typeof x === 'number' && Number.isFinite(x) ? Math.min(hi, Math.max(lo, x)) : d);

export function loadPrefs(): Prefs {
  const p: Prefs = { ...DEFAULTS, solo: { ...DEFAULTS.solo } };
  try {
    const raw: unknown = JSON.parse(readStore(KEY) ?? 'null');
    if (typeof raw !== 'object' || raw === null) return p;
    const r = raw as Record<string, unknown>;
    if (typeof r.name === 'string') p.name = r.name.slice(0, 20);
    p.color = Math.round(num(r.color, 0, 5, p.color));
    p.sfx = num(r.sfx, 0, 1, p.sfx);
    p.music = num(r.music, 0, 1, p.music);
    if (r.touch === 'on' || r.touch === 'off' || r.touch === 'auto') p.touch = r.touch;
    p.seenHowTo = r.seenHowTo === true;
    const s = r.solo as Record<string, unknown> | undefined;
    if (s && typeof s === 'object') {
      p.solo.bots = Math.round(num(s.bots, 1, 5, p.solo.bots));
      if (s.level === 'easy' || s.level === 'normal' || s.level === 'hard' || s.level === 'mixed') p.solo.level = s.level;
      if (s.mode === 'lockout' || s.mode === 'race') p.solo.mode = s.mode;
      p.solo.minutes = Math.round(num(s.minutes, 3, 8, p.solo.minutes));
      p.solo.lines = s.lines === 2 ? 2 : 1;
      p.solo.curses = s.curses !== false;
    }
  } catch {
    /* defaults */
  }
  return p;
}

export function savePrefs(p: Prefs): void {
  writeStore(KEY, JSON.stringify(p));
}

export const displayName = (p: Prefs): string => p.name.trim() || 'Climber';
