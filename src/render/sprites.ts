import { PLAYER_COLORS } from './types';
import type { EnemyKind, PickupKind, PlayerView } from '../sim/types';

export const PLAYER_CELL = 24;
const PLAYER_FRAMES = 14; // 0-1 idle, 2-5 run, 6 jump, 7 fall, 8-10 swing, 11 hurt, 12-13 cheer

const MITE_W = 14;
const MITE_H = 12;
const GULL_W = 18;
const GULL_H = 14;
const ROLLER_S = 14;
const PICKUP_S = 14;
const ICICLE_W = 10;
const ICICLE_H = 15;

export class SpriteBank {
  private readonly playerSheets = new Map<number, HTMLCanvasElement>();
  private readonly miteSheet: HTMLCanvasElement;
  private readonly gullSheet: HTMLCanvasElement;
  private readonly rollerSheet: HTMLCanvasElement;
  private readonly pickupSheet: HTMLCanvasElement;
  private readonly icicleCanvas: HTMLCanvasElement;

  constructor() {
    this.miteSheet = buildMiteSheet();
    this.gullSheet = buildGullSheet();
    this.rollerSheet = buildRollerSheet();
    this.pickupSheet = buildPickupSheet();
    this.icicleCanvas = buildIcicle();
  }

  private getPlayerSheet(colorIdx: number): HTMLCanvasElement {
    const idx = ((colorIdx % PLAYER_COLORS.length) + PLAYER_COLORS.length) % PLAYER_COLORS.length;
    let sheet = this.playerSheets.get(idx);
    if (!sheet) {
      sheet = buildPlayerSheet(PLAYER_COLORS[idx]);
      this.playerSheets.set(idx, sheet);
    }
    return sheet;
  }

  drawPlayer(
    ctx: CanvasRenderingContext2D,
    colorIdx: number,
    anim: PlayerView['anim'],
    animT: number,
    facing: -1 | 1,
    footX: number,
    footY: number,
  ): void {
    const sheet = this.getPlayerSheet(colorIdx);
    const frameIdx = selectPlayerFrame(anim, animT);
    const row = facing === 1 ? 0 : 1;
    ctx.drawImage(
      sheet,
      frameIdx * PLAYER_CELL,
      row * PLAYER_CELL,
      PLAYER_CELL,
      PLAYER_CELL,
      Math.round(footX - PLAYER_CELL / 2),
      Math.round(footY - PLAYER_CELL),
      PLAYER_CELL,
      PLAYER_CELL,
    );
  }

  drawEnemy(
    ctx: CanvasRenderingContext2D,
    kind: EnemyKind,
    animT: number,
    facing: -1 | 1,
    alive: boolean,
    scale: number,
    cx: number,
    bottomY: number,
  ): void {
    if (kind === 'mite') {
      const f = Math.floor(animT * 8) & 1;
      const row = (facing === 1 ? 0 : 1) + (alive ? 0 : 2);
      ctx.drawImage(
        this.miteSheet,
        f * MITE_W,
        row * MITE_H,
        MITE_W,
        MITE_H,
        Math.round(cx - MITE_W / 2),
        Math.round(bottomY - MITE_H),
        MITE_W,
        MITE_H,
      );
      return;
    }

    if (kind === 'gull') {
      const seq = [0, 1, 2, 1];
      const f = seq[Math.floor(animT * 9) & 3];
      const row = (facing === 1 ? 0 : 1) + (alive ? 0 : 2);
      ctx.drawImage(
        this.gullSheet,
        f * GULL_W,
        row * GULL_H,
        GULL_W,
        GULL_H,
        Math.round(cx - GULL_W / 2),
        Math.round(bottomY - GULL_H),
        GULL_W,
        GULL_H,
      );
      return;
    }

    // roller
    const f = Math.floor(animT * 10) & 3;
    const drawS = Math.max(ROLLER_S, Math.round(ROLLER_S * scale));
    const row = alive ? 0 : 1;
    ctx.drawImage(
      this.rollerSheet,
      f * ROLLER_S,
      row * ROLLER_S,
      ROLLER_S,
      ROLLER_S,
      Math.round(cx - drawS / 2),
      Math.round(bottomY - drawS),
      drawS,
      drawS,
    );
  }

  drawPickup(
    ctx: CanvasRenderingContext2D,
    kind: PickupKind,
    cx: number,
    bottomY: number,
    time: number,
    id: number,
  ): void {
    const col = kind === 'berry' ? 0 : kind === 'pepper' ? 1 : kind === 'gem' ? 2 : 3;
    const dx = Math.round(cx - PICKUP_S / 2);
    const dy = Math.round(bottomY - PICKUP_S);

    if (kind === 'curse') {
      const pulse = 0.25 + 0.2 * Math.sin(time * 6 + id);
      ctx.save();
      ctx.globalAlpha *= pulse;
      ctx.fillStyle = '#c57aff';
      ctx.fillRect(dx - 1, dy + 1, PICKUP_S + 2, PICKUP_S - 2);
      ctx.fillRect(dx + 1, dy - 1, PICKUP_S - 2, PICKUP_S + 2);
      ctx.restore();
    }

    ctx.drawImage(this.pickupSheet, col * PICKUP_S, 0, PICKUP_S, PICKUP_S, dx, dy, PICKUP_S, PICKUP_S);

    if (kind === 'gem' && Math.floor(time * 5 + id) % 3 === 0) {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(dx + 9, dy + 2, 2, 1);
      ctx.fillRect(dx + 10, dy + 1, 1, 3);
    }
  }

  drawIcicle(ctx: CanvasRenderingContext2D, cx: number, tipY: number): void {
    ctx.drawImage(
      this.icicleCanvas,
      Math.round(cx - ICICLE_W / 2),
      Math.round(tipY - ICICLE_H),
    );
  }
}

function selectPlayerFrame(anim: PlayerView['anim'], animT: number): number {
  switch (anim) {
    case 'idle':
      return Math.floor(animT * 2.5) & 1;
    case 'run':
      return 2 + (Math.floor(animT * 10) & 3);
    case 'jump':
      return 6;
    case 'fall':
      return 7;
    case 'swing':
      return 8 + Math.min(2, Math.floor(animT * 15));
    case 'hurt':
      return 11;
    case 'cheer':
      return 12 + (Math.floor(animT * 5) & 1);
  }
}

function makeCanvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');
  if (!ctx) throw new Error('Failed to create sprite 2D context');
  ctx.imageSmoothingEnabled = false;
  return [c, ctx];
}

function mirrorHorizontalRow(
  ctx: CanvasRenderingContext2D,
  cellW: number,
  cellH: number,
  cols: number,
  srcRow: number,
  dstRow: number,
): void {
  const srcY = srcRow * cellH;
  const dstY = dstRow * cellH;
  for (let c = 0; c < cols; c++) {
    ctx.save();
    ctx.translate((c + 1) * cellW, dstY);
    ctx.scale(-1, 1);
    ctx.drawImage(ctx.canvas, c * cellW, srcY, cellW, cellH, 0, 0, cellW, cellH);
    ctx.restore();
  }
}

function mirrorVerticalRows(
  ctx: CanvasRenderingContext2D,
  cellW: number,
  cellH: number,
  cols: number,
  srcRow: number,
  dstRow: number,
): void {
  const srcY = srcRow * cellH;
  const dstY = dstRow * cellH;
  for (let c = 0; c < cols; c++) {
    ctx.save();
    ctx.translate(c * cellW, dstY + cellH);
    ctx.scale(1, -1);
    ctx.drawImage(ctx.canvas, c * cellW, srcY, cellW, cellH, 0, 0, cellW, cellH);
    ctx.restore();
  }
}

function buildPlayerSheet(palette: readonly [string, string, string]): HTMLCanvasElement {
  const [sheet, ctx] = makeCanvas(PLAYER_FRAMES * PLAYER_CELL, 2 * PLAYER_CELL);
  const [main, dark, light] = palette;

  for (let f = 0; f < PLAYER_FRAMES; f++) {
    drawPlayerPose(ctx, f * PLAYER_CELL, 0, f, main, dark, light);
  }
  mirrorHorizontalRow(ctx, PLAYER_CELL, PLAYER_CELL, PLAYER_FRAMES, 0, 1);
  return sheet;
}

function drawPlayerPose(
  ctx: CanvasRenderingContext2D,
  ox: number,
  oy: number,
  frame: number,
  main: string,
  dark: string,
  light: string,
): void {
  const fur = '#f3e5cf';
  const furShade = '#cfbda3';
  const skin = '#ffd0b0';
  const boot = '#332926';
  const outline = '#1b1d26';
  const goggleFrame = '#2c3342';
  const goggleLens = '#66e3f4';
  const axeWood = '#945d31';
  const axeSteel = '#c9dae8';
  const axeEdge = '#ffffff';

  const isHurt = frame === 11;
  const pMain = isHurt ? '#ffffff' : main;
  const pDark = isHurt ? '#ffd6d6' : dark;
  const pLight = isHurt ? '#ffffff' : light;

  // Vertical bounce/bob per frame
  let bodyY = 0;
  if (frame === 1) bodyY = 1; // idle breathe
  else if (frame === 3 || frame === 5) bodyY = -1; // run stride lift
  else if (frame === 6) bodyY = -1; // jump
  else if (frame === 13) bodyY = -2; // cheer hop

  // --- Back axe (when not swinging or cheering) ---
  if (frame < 8 || frame === 11) {
    ctx.fillStyle = axeWood;
    ctx.fillRect(ox + 7, oy + 9 + bodyY, 1, 7);
    ctx.fillStyle = axeSteel;
    ctx.fillRect(ox + 5, oy + 8 + bodyY, 5, 2);
    ctx.fillStyle = axeEdge;
    ctx.fillRect(ox + 5, oy + 8 + bodyY, 2, 1);
  }

  // --- Boots / Legs ---
  ctx.fillStyle = boot;
  if (frame === 0 || frame === 1 || frame === 12) {
    ctx.fillRect(ox + 8, oy + 20, 3, 4);
    ctx.fillRect(ox + 13, oy + 20, 3, 4);
    ctx.fillStyle = '#4f3f3a';
    ctx.fillRect(ox + 8, oy + 20, 3, 1);
    ctx.fillRect(ox + 13, oy + 20, 3, 1);
  } else if (frame === 2) {
    // Run stride A
    ctx.fillRect(ox + 6, oy + 20, 4, 3);
    ctx.fillRect(ox + 14, oy + 19, 3, 4);
  } else if (frame === 3) {
    // Run passing
    ctx.fillRect(ox + 9, oy + 19, 3, 4);
    ctx.fillRect(ox + 12, oy + 20, 3, 3);
  } else if (frame === 4) {
    // Run stride B
    ctx.fillRect(ox + 13, oy + 20, 4, 3);
    ctx.fillRect(ox + 7, oy + 19, 3, 4);
  } else if (frame === 5) {
    ctx.fillRect(ox + 10, oy + 19, 3, 4);
    ctx.fillRect(ox + 12, oy + 20, 3, 3);
  } else if (frame === 6) {
    // Jump tucked
    ctx.fillRect(ox + 8, oy + 18, 3, 4);
    ctx.fillRect(ox + 13, oy + 19, 3, 3);
  } else if (frame === 7) {
    // Fall dangling
    ctx.fillRect(ox + 8, oy + 20, 3, 4);
    ctx.fillRect(ox + 13, oy + 19, 3, 4);
  } else if (frame === 13) {
    // Cheer hop
    ctx.fillRect(ox + 8, oy + 18, 3, 4);
    ctx.fillRect(ox + 13, oy + 18, 3, 4);
  } else {
    // Swing / hurt wide stance
    ctx.fillRect(ox + 7, oy + 20, 3, 4);
    ctx.fillRect(ox + 14, oy + 20, 3, 4);
  }

  // --- Puffy quilted parka torso ---
  const ty = oy + 12 + bodyY;
  ctx.fillStyle = outline;
  ctx.fillRect(ox + 7, ty, 10, 9);
  ctx.fillStyle = pDark;
  ctx.fillRect(ox + 8, ty + 1, 8, 7);
  ctx.fillStyle = pMain;
  ctx.fillRect(ox + 8, ty + 1, 7, 6);
  ctx.fillStyle = pLight;
  ctx.fillRect(ox + 9, ty + 2, 4, 2);
  // Parka hem fur trim
  ctx.fillStyle = furShade;
  ctx.fillRect(ox + 8, ty + 7, 8, 1);
  // Horizontal puff seam
  ctx.fillStyle = pDark;
  ctx.fillRect(ox + 8, ty + 4, 8, 1);

  // --- Little scarf tail fluttering ---
  ctx.fillStyle = fur;
  if (frame >= 2 && frame <= 7) {
    ctx.fillRect(ox + 5, ty + 1, 3, 2);
    ctx.fillRect(ox + 4, ty + 2, 2, 1);
  } else {
    ctx.fillRect(ox + 6, ty + 1, 2, 3);
  }

  // --- Puffy Hood & Face ---
  const hy = oy + 4 + bodyY;
  ctx.fillStyle = outline;
  ctx.fillRect(ox + 7, hy, 10, 9);
  ctx.fillStyle = pDark;
  ctx.fillRect(ox + 8, hy + 1, 8, 7);
  ctx.fillStyle = pMain;
  ctx.fillRect(ox + 8, hy + 1, 7, 6);
  ctx.fillStyle = pLight;
  ctx.fillRect(ox + 9, hy + 1, 5, 2);

  // Fur hood rim around face (facing right)
  ctx.fillStyle = fur;
  ctx.fillRect(ox + 11, hy + 2, 5, 6);
  ctx.fillStyle = furShade;
  ctx.fillRect(ox + 11, hy + 7, 5, 1);

  // Face inside hood
  ctx.fillStyle = skin;
  ctx.fillRect(ox + 12, hy + 3, 4, 4);
  // Eye
  ctx.fillStyle = outline;
  ctx.fillRect(ox + 14, hy + 4, 1, 2);

  // Forehead snow goggles (signature silhouette!)
  ctx.fillStyle = goggleFrame;
  ctx.fillRect(ox + 8, hy + 2, 8, 2);
  ctx.fillStyle = goggleLens;
  ctx.fillRect(ox + 13, hy + 2, 3, 2);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(ox + 14, hy + 2, 1, 1);

  // --- Arms / Mittens & Swing Axe ---
  if (frame === 6) {
    // Jump: front arm up
    ctx.fillStyle = pMain;
    ctx.fillRect(ox + 14, ty - 2, 2, 4);
    ctx.fillStyle = outline;
    ctx.fillRect(ox + 14, ty - 3, 2, 2);
  } else if (frame === 7) {
    // Fall: both arms out
    ctx.fillStyle = pMain;
    ctx.fillRect(ox + 5, ty, 3, 2);
    ctx.fillRect(ox + 16, ty, 3, 2);
    ctx.fillStyle = outline;
    ctx.fillRect(ox + 4, ty, 2, 2);
    ctx.fillRect(ox + 18, ty, 2, 2);
  } else if (frame === 8) {
    // Swing 0: windup overhead-back
    ctx.fillStyle = pMain;
    ctx.fillRect(ox + 10, ty - 3, 2, 4);
    ctx.fillStyle = axeWood;
    ctx.fillRect(ox + 9, hy - 3, 2, 6);
    ctx.fillStyle = axeSteel;
    ctx.fillRect(ox + 6, hy - 3, 5, 2);
  } else if (frame === 9) {
    // Swing 1: strike forward + cyan slash arc!
    ctx.fillStyle = pMain;
    ctx.fillRect(ox + 15, ty + 1, 3, 2);
    ctx.fillStyle = axeWood;
    ctx.fillRect(ox + 17, ty, 4, 2);
    ctx.fillStyle = axeSteel;
    ctx.fillRect(ox + 19, ty - 2, 3, 5);
    ctx.fillStyle = axeEdge;
    ctx.fillRect(ox + 21, ty - 1, 2, 3);
    // Crisp pixel swing arc
    ctx.fillStyle = '#c2f7ff';
    ctx.fillRect(ox + 17, hy + 1, 3, 1);
    ctx.fillRect(ox + 20, hy + 2, 2, 2);
    ctx.fillRect(ox + 22, ty + 2, 1, 4);
    ctx.fillRect(ox + 19, ty + 6, 3, 1);
  } else if (frame === 10) {
    // Swing 2: follow through low
    ctx.fillStyle = pMain;
    ctx.fillRect(ox + 15, ty + 3, 2, 2);
    ctx.fillStyle = axeWood;
    ctx.fillRect(ox + 16, ty + 4, 4, 2);
    ctx.fillStyle = axeSteel;
    ctx.fillRect(ox + 18, ty + 5, 3, 3);
    ctx.fillStyle = '#8be8ff';
    ctx.fillRect(ox + 21, ty + 5, 2, 2);
  } else if (frame === 12 || frame === 13) {
    // Cheer: arms raised + pickaxe lifted triumphantly
    ctx.fillStyle = pMain;
    ctx.fillRect(ox + 6, ty - 3, 2, 4);
    ctx.fillRect(ox + 16, ty - 3, 2, 4);
    ctx.fillStyle = outline;
    ctx.fillRect(ox + 6, ty - 4, 2, 2);
    ctx.fillRect(ox + 16, ty - 4, 2, 2);
    ctx.fillStyle = axeWood;
    ctx.fillRect(ox + 17, hy - 3, 1, 6);
    ctx.fillStyle = axeSteel;
    ctx.fillRect(ox + 15, hy - 4, 5, 2);
  } else if (frame === 11) {
    // Hurt recoil
    ctx.fillStyle = pLight;
    ctx.fillRect(ox + 6, ty + 2, 2, 3);
    ctx.fillRect(ox + 16, ty + 1, 2, 3);
  } else {
    // Idle / Run arm
    const armDx = frame === 2 ? 2 : frame === 4 ? -1 : 0;
    ctx.fillStyle = pDark;
    ctx.fillRect(ox + 11 + armDx, ty + 2, 3, 3);
    ctx.fillStyle = outline;
    ctx.fillRect(ox + 12 + armDx, ty + 4, 2, 2);
  }
}

function buildMiteSheet(): HTMLCanvasElement {
  const [sheet, ctx] = makeCanvas(2 * MITE_W, 4 * MITE_H);
  for (let f = 0; f < 2; f++) {
    const ox = f * MITE_W;
    // Domed frost bug shell
    ctx.fillStyle = '#1b2638';
    ctx.fillRect(ox + 2, 2, 10, 7);
    ctx.fillStyle = '#5bb7d6';
    ctx.fillRect(ox + 3, 3, 8, 5);
    ctx.fillStyle = '#c8f5ff';
    ctx.fillRect(ox + 4, 3, 6, 3);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(ox + 5, 4, 2, 1);
    // Angry little eyes facing right
    ctx.fillStyle = '#1b2638';
    ctx.fillRect(ox + 9, 5, 1, 2);
    // Frost spikes
    ctx.fillStyle = '#e8fbff';
    ctx.fillRect(ox + 4, 1, 2, 1);
    ctx.fillRect(ox + 8, 1, 2, 1);
    // Scurrying legs (2 frames)
    ctx.fillStyle = '#2d445c';
    const shift = f === 0 ? 0 : 1;
    ctx.fillRect(ox + 3 + shift, 9, 2, 3);
    ctx.fillRect(ox + 7 - shift, 9, 2, 3);
    ctx.fillRect(ox + 10 + shift, 9, 2, 3);
  }
  mirrorHorizontalRow(ctx, MITE_W, MITE_H, 2, 0, 1);
  mirrorVerticalRows(ctx, MITE_W, MITE_H, 2, 0, 2);
  mirrorVerticalRows(ctx, MITE_W, MITE_H, 2, 1, 3);
  return sheet;
}

function buildGullSheet(): HTMLCanvasElement {
  const [sheet, ctx] = makeCanvas(3 * GULL_W, 4 * GULL_H);
  for (let f = 0; f < 3; f++) {
    const ox = f * GULL_W;
    // Body facing right
    ctx.fillStyle = '#2b3445';
    ctx.fillRect(ox + 4, 6, 10, 4);
    ctx.fillStyle = '#f2f7fc';
    ctx.fillRect(ox + 5, 6, 9, 3);
    // Head
    ctx.fillRect(ox + 12, 4, 3, 3);
    // Beak
    ctx.fillStyle = '#f5a623';
    ctx.fillRect(ox + 15, 5, 3, 2);
    // Eye
    ctx.fillStyle = '#1a1e29';
    ctx.fillRect(ox + 13, 5, 1, 1);
    // Tail
    ctx.fillStyle = '#9db1c9';
    ctx.fillRect(ox + 2, 6, 3, 2);

    // Flapping wing (0 up, 1 mid, 2 down)
    ctx.fillStyle = '#dce8f5';
    if (f === 0) {
      ctx.fillRect(ox + 6, 1, 5, 5);
      ctx.fillStyle = '#6f849e';
      ctx.fillRect(ox + 5, 1, 3, 2);
    } else if (f === 1) {
      ctx.fillRect(ox + 6, 5, 6, 3);
      ctx.fillStyle = '#6f849e';
      ctx.fillRect(ox + 5, 6, 3, 1);
    } else {
      ctx.fillRect(ox + 6, 8, 5, 5);
      ctx.fillStyle = '#6f849e';
      ctx.fillRect(ox + 5, 11, 3, 2);
    }
  }
  mirrorHorizontalRow(ctx, GULL_W, GULL_H, 3, 0, 1);
  mirrorVerticalRows(ctx, GULL_W, GULL_H, 3, 0, 2);
  mirrorVerticalRows(ctx, GULL_W, GULL_H, 3, 1, 3);
  return sheet;
}

function buildRollerSheet(): HTMLCanvasElement {
  const [sheet, ctx] = makeCanvas(4 * ROLLER_S, 2 * ROLLER_S);
  const streakCoords: readonly [number, number][] = [
    [5, 4],
    [9, 5],
    [8, 9],
    [4, 8],
  ];

  for (let f = 0; f < 4; f++) {
    const ox = f * ROLLER_S;
    // Chunky snowball circle
    ctx.fillStyle = '#5f7e9e';
    ctx.fillRect(ox + 3, 1, 8, 12);
    ctx.fillRect(ox + 1, 3, 12, 8);
    ctx.fillRect(ox + 2, 2, 10, 10);

    ctx.fillStyle = '#d7ecf7';
    ctx.fillRect(ox + 3, 2, 8, 10);
    ctx.fillRect(ox + 2, 3, 10, 8);

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(ox + 3, 2, 6, 5);
    ctx.fillRect(ox + 2, 3, 4, 4);

    // Rolling streaks rotating across 4 frames
    const [sx1, sy1] = streakCoords[f];
    const [sx2, sy2] = streakCoords[(f + 2) & 3];
    ctx.fillStyle = '#7ea6c9';
    ctx.fillRect(ox + sx1, sy1, 2, 2);
    ctx.fillRect(ox + sx2, sy2, 2, 1);
  }
  mirrorVerticalRows(ctx, ROLLER_S, ROLLER_S, 4, 0, 1);
  return sheet;
}

function buildPickupSheet(): HTMLCanvasElement {
  const [sheet, ctx] = makeCanvas(4 * PICKUP_S, PICKUP_S);

  // 0: Berry cluster
  {
    const ox = 0;
    ctx.fillStyle = '#2d8a42';
    ctx.fillRect(ox + 5, 1, 4, 2);
    ctx.fillRect(ox + 6, 3, 2, 2);
    ctx.fillStyle = '#b01e31';
    ctx.fillRect(ox + 2, 5, 5, 5);
    ctx.fillRect(ox + 7, 5, 5, 5);
    ctx.fillRect(ox + 4, 8, 6, 5);
    ctx.fillStyle = '#ed3b4f';
    ctx.fillRect(ox + 3, 5, 3, 3);
    ctx.fillRect(ox + 8, 5, 3, 3);
    ctx.fillRect(ox + 5, 8, 4, 3);
    ctx.fillStyle = '#ff9ea8';
    ctx.fillRect(ox + 3, 6, 1, 1);
    ctx.fillRect(ox + 8, 6, 1, 1);
    ctx.fillRect(ox + 6, 9, 1, 1);
  }

  // 1: Chili pepper
  {
    const ox = PICKUP_S;
    ctx.fillStyle = '#33a349';
    ctx.fillRect(ox + 8, 1, 3, 2);
    ctx.fillRect(ox + 7, 2, 2, 2);
    ctx.fillStyle = '#b81d24';
    ctx.fillRect(ox + 6, 4, 4, 4);
    ctx.fillRect(ox + 4, 6, 5, 4);
    ctx.fillRect(ox + 2, 9, 5, 3);
    ctx.fillRect(ox + 1, 10, 2, 2);
    ctx.fillStyle = '#ff4438';
    ctx.fillRect(ox + 6, 4, 3, 3);
    ctx.fillRect(ox + 5, 7, 3, 2);
    ctx.fillRect(ox + 3, 9, 3, 2);
    ctx.fillStyle = '#ffd080';
    ctx.fillRect(ox + 7, 5, 1, 1);
  }

  // 2: Cyan gem
  {
    const ox = 2 * PICKUP_S;
    ctx.fillStyle = '#207a9c';
    ctx.fillRect(ox + 5, 1, 4, 12);
    ctx.fillRect(ox + 3, 3, 8, 8);
    ctx.fillRect(ox + 2, 5, 10, 4);
    ctx.fillStyle = '#4be3f7';
    ctx.fillRect(ox + 5, 2, 4, 10);
    ctx.fillRect(ox + 3, 4, 8, 6);
    ctx.fillStyle = '#bdfaff';
    ctx.fillRect(ox + 4, 3, 3, 4);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(ox + 5, 3, 2, 2);
  }

  // 3: Purple sealed curse scroll
  {
    const ox = 3 * PICKUP_S;
    ctx.fillStyle = '#2e1647';
    ctx.fillRect(ox + 2, 3, 10, 8);
    ctx.fillStyle = '#e6d3f5';
    ctx.fillRect(ox + 3, 4, 8, 6);
    // Rolled scroll ends
    ctx.fillStyle = '#a06cd5';
    ctx.fillRect(ox + 2, 3, 2, 8);
    ctx.fillRect(ox + 10, 3, 2, 8);
    // Purple ribbon & glowing wax seal
    ctx.fillStyle = '#792fc4';
    ctx.fillRect(ox + 6, 3, 2, 8);
    ctx.fillStyle = '#ff4fd8';
    ctx.fillRect(ox + 5, 5, 4, 4);
    ctx.fillStyle = '#ffd1f6';
    ctx.fillRect(ox + 6, 6, 1, 1);
  }

  return sheet;
}

function buildIcicle(): HTMLCanvasElement {
  const [c, ctx] = makeCanvas(ICICLE_W, ICICLE_H);
  // Dark icy rim
  ctx.fillStyle = '#2d7a9c';
  ctx.fillRect(1, 0, 8, 4);
  ctx.fillRect(2, 4, 6, 4);
  ctx.fillRect(3, 8, 4, 4);
  ctx.fillRect(4, 12, 2, 3);
  // Pale cyan body
  ctx.fillStyle = '#8ce9fa';
  ctx.fillRect(2, 0, 6, 4);
  ctx.fillRect(3, 4, 4, 4);
  ctx.fillRect(4, 8, 2, 5);
  // Crisp white shine down left side
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(2, 1, 2, 3);
  ctx.fillRect(3, 4, 1, 4);
  ctx.fillRect(4, 8, 1, 3);
  return c;
}
