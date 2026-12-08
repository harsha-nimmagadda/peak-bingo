/**
 * RENDER CONTRACT (owned by src/render). Canvas 2D, chunky pixel art drawn entirely in code (no image files).
 * Logical resolution: WORLD_W (320) wide; height = whatever fits the canvas aspect (min 240, max 600).
 * The canvas backing store is integer-scaled (imageSmoothingEnabled = false) to stay crisp.
 */
import type { CurseKind, WorldView } from '../sim/types';

export interface Ghost {
  /** Rival's current floor and colour; drawn as markers on the altitude ruler and a translucent silhouette if on screen. */
  seat: number;
  name: string;
  color: number; // palette index 0..5
  floor: number;
}

export interface FrameInfo {
  world: WorldView;
  /** My parka colour (palette index 0..5). */
  color: number;
  ghosts: Ghost[];
  /** Seconds since page load (for ambient animation: snow, flags, aurora). */
  time: number;
  /** Interpolation alpha between the last two sim steps (0..1) — optional smoothing; may be ignored. */
  alpha: number;
  /** Active curses on me (whiteout draws a fog overlay, flip a subtle screen tint, slick ice sparkles at feet, heavy a weight icon). */
  curses: { kind: CurseKind; msLeft: number }[];
  /** Screen shake / flash requests made since last frame. */
  fx: FxRequest[];
  /** Logical px of screen at the bottom covered by UI (touch controls). The camera shifts so the player stays above it. */
  bottomInset?: number;
}

export type FxRequest =
  | { k: 'shake'; power: number } // 1..5
  | { k: 'flash'; color: string }
  | { k: 'burst'; x: number; y: number; color: string; n: number } // world coords
  | { k: 'text'; x: number; y: number; text: string; color: string }; // floating "+100", "CHAIN x3!"

/** Parka palettes for seats 0..5: [main, dark, light]. */
export const PLAYER_COLORS: readonly [string, string, string][] = [
  ['#e8433a', '#a0262a', '#ff8a6e'], // red
  ['#3a7be8', '#2449a0', '#7fb4ff'], // blue
  ['#3ac46b', '#207a42', '#86eaa4'], // green
  ['#f2b632', '#b07a14', '#ffe08a'], // yellow
  ['#a55ae8', '#6a2fa6', '#d2a2ff'], // purple
  ['#ef6fb4', '#a83a78', '#ffb3db'], // pink
];

/**
 * src/render/renderer.ts:
 *   export class Renderer { constructor(canvas: HTMLCanvasElement); resize(cssW: number, cssH: number, dpr: number): void;
 *     draw(frame: FrameInfo): void; readonly viewH: number /* logical height *\/; }
 * Also src/render/icons.ts:
 *   export function drawIcon(ctx: CanvasRenderingContext2D, icon: string, x: number, y: number, size: number): void
 *   export function iconDataUrl(icon: string, size: number, color?: string): string   // for DOM <img> use on the bingo card
 *   (icon keys: see ChallengeDef.icon in src/bingo/types.ts, plus 'whiteout','slick','flip','heavy','curse')
 */
export interface RendererApi {
  resize(cssW: number, cssH: number, dpr: number): void;
  draw(frame: FrameInfo): void;
  readonly viewH: number;
}
