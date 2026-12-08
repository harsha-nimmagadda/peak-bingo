import type { CurseKind } from '../sim/types';

export const GAME_ID = 'peak-bingo';
export const COLOR_NAMES = ['Red', 'Blue', 'Green', 'Yellow', 'Purple', 'Pink'] as const;
export const EMOTES = ['👍', '😂', '😮', '😡', '🔥', '❤️', '💀', '⛰️'] as const;
export const CURSE_NAMES: Record<CurseKind, string> = { whiteout: 'Whiteout', slick: 'Slick boots', flip: 'Flipped controls', heavy: 'Heavy legs' };
export const CURSE_KINDS: CurseKind[] = ['whiteout', 'slick', 'flip', 'heavy'];
export const BIOME_NAMES = ['Foothills', 'Pine forest', 'Glacier', 'Crystal caves', 'Summit storm'] as const;
export const GOLD = '#ffd25a';
export const CYAN = '#7fe8ff';
