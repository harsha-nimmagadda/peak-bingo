import { TILE, type CellKind } from '../sim/types';

export type Biome = 0 | 1 | 2 | 3 | 4;

interface BiomePalette {
  rockBase: string;
  rockLight: string;
  rockMid: string;
  rockDark: string;
  iceBase: string;
  iceLight: string;
  iceDark: string;
  iceCrack: string;
  slushBase: string;
  slushLight: string;
  slushDark: string;
  wallBase: string;
  wallLight: string;
  wallDark: string;
  beltRim: string;
  beltBg: string;
  beltChevron: string;
  snowTop: string;
  snowShade: string;
}

const BIOME_PALETTES: readonly BiomePalette[] = [
  // 0: Foothills (warm grey-brown stone, pale cyan ice)
  {
    rockBase: '#726960',
    rockLight: '#a69b8e',
    rockMid: '#8a8076',
    rockDark: '#4d4640',
    iceBase: '#86e2f2',
    iceLight: '#d8fcff',
    iceDark: '#47acc4',
    iceCrack: '#ffffff',
    slushBase: '#879cb0',
    slushLight: '#b9cadb',
    slushDark: '#5b7085',
    wallBase: '#38363a',
    wallLight: '#524e54',
    wallDark: '#232126',
    beltRim: '#5c6473',
    beltBg: '#2b303a',
    beltChevron: '#ffd166',
    snowTop: '#f5fbff',
    snowShade: '#b5d8ec',
  },
  // 1: Pine (mossy greener rock)
  {
    rockBase: '#576b59',
    rockLight: '#8da68b',
    rockMid: '#6d856f',
    rockDark: '#38473b',
    iceBase: '#82dfec',
    iceLight: '#d4fbff',
    iceDark: '#42a3b8',
    iceCrack: '#f2ffff',
    slushBase: '#7e99a8',
    slushLight: '#b2ccd9',
    slushDark: '#536c7a',
    wallBase: '#2f3b35',
    wallLight: '#46574e',
    wallDark: '#1d2622',
    beltRim: '#5a6b65',
    beltBg: '#27312e',
    beltChevron: '#ffd166',
    snowTop: '#f3fbff',
    snowShade: '#aed6e8',
  },
  // 2: Glacier (crisp blue-slate)
  {
    rockBase: '#596b80',
    rockLight: '#91a8c2',
    rockMid: '#7187a1',
    rockDark: '#3b495c',
    iceBase: '#8fe9fa',
    iceLight: '#e3fdff',
    iceDark: '#4bb4d1',
    iceCrack: '#ffffff',
    slushBase: '#849eb8',
    slushLight: '#bdd5eb',
    slushDark: '#55708a',
    wallBase: '#2d3747',
    wallLight: '#45546b',
    wallDark: '#1b222e',
    beltRim: '#62738a',
    beltBg: '#252d3b',
    beltChevron: '#78f0ff',
    snowTop: '#f7fcff',
    snowShade: '#b7dff5',
  },
  // 3: Crystal caves (purple / teal ice glow)
  {
    rockBase: '#5b4e73',
    rockLight: '#9282b0',
    rockMid: '#736491',
    rockDark: '#3b314f',
    iceBase: '#74ebd9',
    iceLight: '#d6fff9',
    iceDark: '#6a56cc',
    iceCrack: '#f4bdff',
    slushBase: '#7b87ad',
    slushLight: '#b3c1e6',
    slushDark: '#4d587d',
    wallBase: '#2c253d',
    wallLight: '#453b5e',
    wallDark: '#191426',
    beltRim: '#6b638c',
    beltBg: '#242038',
    beltChevron: '#7efce8',
    snowTop: '#eef9ff',
    snowShade: '#b2c8eb',
  },
  // 4: Summit storm (darker high-contrast stone & ice)
  {
    rockBase: '#3e434f',
    rockLight: '#6b7285',
    rockMid: '#515766',
    rockDark: '#262933',
    iceBase: '#69b8cc',
    iceLight: '#b5ecf7',
    iceDark: '#36758c',
    iceCrack: '#e3fbff',
    slushBase: '#697c8f',
    slushLight: '#98adc2',
    slushDark: '#445463',
    wallBase: '#21242c',
    wallLight: '#353a47',
    wallDark: '#13151a',
    beltRim: '#525969',
    beltBg: '#1c1f29',
    beltChevron: '#ff9f43',
    snowTop: '#e8f4fc',
    snowShade: '#8eb3cc',
  },
];

const COL_ROCK = 0;
const COL_ICE = 1;
const COL_SLUSH = 2;
const COL_WALL = 3;
const COL_CONV_L = 4; // 4..7
const COL_CONV_R = 8; // 8..11
const COL_SNOW_CAP = 12;
const ATLAS_COLS = 13;

export class TileAtlas {
  readonly canvas: HTMLCanvasElement;

  constructor() {
    this.canvas = document.createElement('canvas');
    this.canvas.width = ATLAS_COLS * TILE;
    this.canvas.height = BIOME_PALETTES.length * TILE;
    const ctx = this.canvas.getContext('2d');
    if (!ctx) throw new Error('Failed to create tile atlas 2D context');
    ctx.imageSmoothingEnabled = false;

    for (let b = 0; b < BIOME_PALETTES.length; b++) {
      const p = BIOME_PALETTES[b];
      const oy = b * TILE;
      drawRock(ctx, COL_ROCK * TILE, oy, p);
      drawIce(ctx, COL_ICE * TILE, oy, p);
      drawSlush(ctx, COL_SLUSH * TILE, oy, p);
      drawWall(ctx, COL_WALL * TILE, oy, p);
      for (let f = 0; f < 4; f++) {
        drawConveyor(ctx, (COL_CONV_L + f) * TILE, oy, p, -1, f);
        drawConveyor(ctx, (COL_CONV_R + f) * TILE, oy, p, 1, f);
      }
      drawSnowCap(ctx, COL_SNOW_CAP * TILE, oy, p);
    }
  }

  drawTile(
    ctx: CanvasRenderingContext2D,
    kind: CellKind,
    biome: Biome,
    dx: number,
    dy: number,
    convFrame: number,
    snowOnTop: boolean,
  ): void {
    if (kind === 'empty') return;
    let col = COL_ROCK;
    switch (kind) {
      case 'rock':
        col = COL_ROCK;
        break;
      case 'ice':
        col = COL_ICE;
        break;
      case 'slush':
        col = COL_SLUSH;
        break;
      case 'wall':
        col = COL_WALL;
        break;
      case 'conveyorL':
        col = COL_CONV_L + (convFrame & 3);
        break;
      case 'conveyorR':
        col = COL_CONV_R + (convFrame & 3);
        break;
    }

    ctx.drawImage(this.canvas, col * TILE, biome * TILE, TILE, TILE, dx, dy, TILE, TILE);
    if (snowOnTop && kind !== 'conveyorL' && kind !== 'conveyorR') {
      ctx.drawImage(this.canvas, COL_SNOW_CAP * TILE, biome * TILE, TILE, TILE, dx, dy, TILE, TILE);
    }
  }
}

function drawRock(ctx: CanvasRenderingContext2D, ox: number, oy: number, p: BiomePalette): void {
  ctx.fillStyle = p.rockDark;
  ctx.fillRect(ox, oy, TILE, TILE);

  // Upper-left stone block
  ctx.fillStyle = p.rockBase;
  ctx.fillRect(ox + 1, oy + 1, 8, 7);
  ctx.fillStyle = p.rockLight;
  ctx.fillRect(ox + 1, oy + 1, 7, 2);
  ctx.fillStyle = p.rockMid;
  ctx.fillRect(ox + 2, oy + 3, 6, 4);

  // Upper-right stone block
  ctx.fillStyle = p.rockMid;
  ctx.fillRect(ox + 10, oy + 1, 5, 6);
  ctx.fillStyle = p.rockLight;
  ctx.fillRect(ox + 10, oy + 1, 4, 1);

  // Lower-left stone block
  ctx.fillStyle = p.rockMid;
  ctx.fillRect(ox + 1, oy + 9, 5, 6);
  ctx.fillStyle = p.rockBase;
  ctx.fillRect(ox + 1, oy + 11, 5, 4);

  // Lower-right large stone block
  ctx.fillStyle = p.rockBase;
  ctx.fillRect(ox + 7, oy + 8, 8, 7);
  ctx.fillStyle = p.rockLight;
  ctx.fillRect(ox + 7, oy + 8, 7, 1);
  ctx.fillStyle = p.rockMid;
  ctx.fillRect(ox + 8, oy + 9, 5, 4);

  // Corner highlight speckles
  ctx.fillStyle = p.rockLight;
  ctx.fillRect(ox + 3, oy + 4, 1, 1);
  ctx.fillRect(ox + 11, oy + 10, 2, 1);
}

function drawIce(ctx: CanvasRenderingContext2D, ox: number, oy: number, p: BiomePalette): void {
  ctx.fillStyle = p.iceBase;
  ctx.fillRect(ox, oy, TILE, TILE);

  // Outer bevel: bright top & left, darker bottom & right
  ctx.fillStyle = p.iceLight;
  ctx.fillRect(ox, oy, TILE, 2);
  ctx.fillRect(ox, oy, 2, TILE);

  ctx.fillStyle = p.iceDark;
  ctx.fillRect(ox, oy + TILE - 2, TILE, 2);
  ctx.fillRect(ox + TILE - 2, oy, 2, TILE);
  ctx.fillRect(ox + 2, oy + TILE - 3, TILE - 4, 1);

  // Diagonal shimmer & cracks
  ctx.fillStyle = p.iceCrack;
  ctx.fillRect(ox + 3, oy + 3, 3, 1);
  ctx.fillRect(ox + 3, oy + 4, 1, 2);
  ctx.fillRect(ox + 7, oy + 5, 2, 1);
  ctx.fillRect(ox + 9, oy + 6, 1, 2);
  ctx.fillRect(ox + 10, oy + 8, 2, 1);

  ctx.fillStyle = p.iceDark;
  ctx.fillRect(ox + 5, oy + 10, 2, 1);
  ctx.fillRect(ox + 7, oy + 9, 1, 2);
  ctx.fillRect(ox + 4, oy + 11, 1, 2);
}

function drawSlush(ctx: CanvasRenderingContext2D, ox: number, oy: number, p: BiomePalette): void {
  ctx.fillStyle = p.slushDark;
  ctx.fillRect(ox, oy, TILE, TILE);

  ctx.fillStyle = p.slushBase;
  ctx.fillRect(ox, oy + 2, TILE, TILE - 3);

  // Lumpy mounds on top
  ctx.fillStyle = p.slushLight;
  ctx.fillRect(ox + 1, oy, 4, 3);
  ctx.fillRect(ox + 6, oy + 1, 5, 3);
  ctx.fillRect(ox + 12, oy, 3, 3);

  // Grainy texture pockets
  ctx.fillStyle = p.slushLight;
  ctx.fillRect(ox + 2, oy + 6, 3, 2);
  ctx.fillRect(ox + 9, oy + 7, 4, 2);
  ctx.fillRect(ox + 5, oy + 11, 4, 2);

  ctx.fillStyle = p.slushDark;
  ctx.fillRect(ox + 5, oy + 5, 2, 2);
  ctx.fillRect(ox + 12, oy + 9, 2, 2);
  ctx.fillRect(ox + 2, oy + 10, 2, 2);
}

function drawWall(ctx: CanvasRenderingContext2D, ox: number, oy: number, p: BiomePalette): void {
  ctx.fillStyle = p.wallDark;
  ctx.fillRect(ox, oy, TILE, TILE);

  // Craggy cliff strata
  ctx.fillStyle = p.wallBase;
  ctx.fillRect(ox + 1, oy, 14, 15);

  ctx.fillStyle = p.wallLight;
  ctx.fillRect(ox + 2, oy + 1, 3, 6);
  ctx.fillRect(ox + 9, oy + 3, 4, 5);
  ctx.fillRect(ox + 4, oy + 9, 5, 5);

  ctx.fillStyle = p.wallDark;
  ctx.fillRect(ox + 6, oy + 1, 2, 7);
  ctx.fillRect(ox + 1, oy + 7, 13, 1);
  ctx.fillRect(ox + 11, oy + 9, 2, 6);

  // Small snow dust ledges on cliff face
  ctx.fillStyle = p.snowShade;
  ctx.fillRect(ox + 2, oy + 1, 3, 1);
  ctx.fillRect(ox + 9, oy + 3, 3, 1);
  ctx.fillStyle = p.snowTop;
  ctx.fillRect(ox + 2, oy + 1, 2, 1);
}

function drawConveyor(
  ctx: CanvasRenderingContext2D,
  ox: number,
  oy: number,
  p: BiomePalette,
  dir: -1 | 1,
  frame: number,
): void {
  // Outer metal frame
  ctx.fillStyle = p.beltBg;
  ctx.fillRect(ox, oy, TILE, TILE);

  ctx.fillStyle = p.beltRim;
  ctx.fillRect(ox, oy + 1, TILE, 2);
  ctx.fillRect(ox, oy + TILE - 3, TILE, 2);

  // Dark belt track top & middle
  ctx.fillStyle = '#181b22';
  ctx.fillRect(ox, oy, TILE, 1);
  ctx.fillRect(ox, oy + TILE - 1, TILE, 1);
  ctx.fillRect(ox, oy + 4, TILE, 8);

  // Rollers in bottom half
  ctx.fillStyle = p.beltRim;
  ctx.fillRect(ox + 2, oy + 11, 2, 2);
  ctx.fillRect(ox + 7, oy + 11, 2, 2);
  ctx.fillRect(ox + 12, oy + 11, 2, 2);

  // Animated chevrons along top track (period 4 px)
  const shift = dir === 1 ? frame : (4 - frame) & 3;
  ctx.fillStyle = p.beltChevron;
  for (let x = 0; x < TILE; x++) {
    const phase = (x - shift + 16) % 4;
    if (dir === 1) {
      // '>' pointing right
      if (phase === 0) {
        ctx.fillRect(ox + x, oy + 5, 1, 1);
        ctx.fillRect(ox + x, oy + 9, 1, 1);
      } else if (phase === 1) {
        ctx.fillRect(ox + x, oy + 6, 1, 1);
        ctx.fillRect(ox + x, oy + 8, 1, 1);
      } else if (phase === 2) {
        ctx.fillRect(ox + x, oy + 7, 1, 1);
      }
    } else {
      // '<' pointing left
      if (phase === 0) {
        ctx.fillRect(ox + x, oy + 7, 1, 1);
      } else if (phase === 1) {
        ctx.fillRect(ox + x, oy + 6, 1, 1);
        ctx.fillRect(ox + x, oy + 8, 1, 1);
      } else if (phase === 2) {
        ctx.fillRect(ox + x, oy + 5, 1, 1);
        ctx.fillRect(ox + x, oy + 9, 1, 1);
      }
    }
  }

  // Top belt rail teeth moving with the belt
  ctx.fillStyle = p.snowShade;
  for (let x = shift; x < TILE; x += 4) {
    ctx.fillRect(ox + x, oy + 1, 2, 1);
  }
}

function drawSnowCap(ctx: CanvasRenderingContext2D, ox: number, oy: number, p: BiomePalette): void {
  ctx.fillStyle = p.snowShade;
  ctx.fillRect(ox, oy + 2, TILE, 1);
  ctx.fillRect(ox + 2, oy + 3, 3, 1);
  ctx.fillRect(ox + 9, oy + 3, 4, 1);
  ctx.fillRect(ox + 14, oy + 3, 2, 1);

  ctx.fillStyle = p.snowTop;
  ctx.fillRect(ox, oy, TILE, 2);
  ctx.fillRect(ox + 2, oy + 2, 3, 1);
  ctx.fillRect(ox + 10, oy + 2, 3, 1);
}
