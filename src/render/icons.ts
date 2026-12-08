/**
 * Crisp 12x12 pixel-art icons for the bingo card, HUD, and curse overlays.
 * Scaled by integer factors and cached as PNG data URLs for DOM <img> use.
 */

interface IconSprite {
  rows: readonly string[];
  palette: Record<string, string>;
  /** Characters treated as shadow/detail when monochrome `color` tinting is used. */
  shadowKeys?: string;
}

const ICONS: Record<string, IconSprite> = {
  axe: {
    rows: [
      '....SSSSSS..',
      '...SWWWSSSS.',
      '..SWWW.WWWS.',
      '..SS..HH....',
      '.....HH.....',
      '....HH......',
      '...HH.......',
      '..HH........',
      '.HH.........',
      'HH..........',
      'H...........',
      '............',
    ],
    palette: { S: '#8db4cf', W: '#e8f4fc', H: '#9c6334' },
    shadowKeys: 'SH',
  },
  boot: {
    rows: [
      '............',
      '..FFFF......',
      '..FLLF......',
      '..BMMB......',
      '..BMMB......',
      '..BMMBBBBB..',
      '..BMMMMMMB..',
      '..BMMMMMMB..',
      '..DDDDDDDD..',
      '..SS.SS.SS..',
      '............',
      '............',
    ],
    palette: { F: '#f3e5cf', L: '#cfbda3', B: '#4a352b', M: '#7a523e', D: '#241b17', S: '#9fb7cc' },
    shadowKeys: 'BDL',
  },
  ice: {
    rows: [
      '.LLLLLLLLLL.',
      'LWWBBBBBBBBL',
      'LWBBWWBBBBDD',
      'LBWWWWBBBBDD',
      'LBBBBBBWBBDD',
      'LBBBBWBBBBDD',
      'LBBBWBBBBBDD',
      'LBBBBBBBBWDD',
      'LBBBBBBBWDDD',
      'LBBBBBBDDDDD',
      '.DDDDDDDDDD.',
      '............',
    ],
    palette: { L: '#d6fcff', W: '#ffffff', B: '#72dcf2', D: '#3899b5' },
    shadowKeys: 'D',
  },
  berry: {
    rows: [
      '....GGGG....',
      '...GG..GG...',
      '....G..G....',
      '..RRR..RRR..',
      '.RWRRR.RWRR.',
      '.RRRRRRRRRR.',
      '..RRRRRRRR..',
      '...RWRRRR...',
      '...RRRRRR...',
      '....RRRR....',
      '.....RR.....',
      '............',
    ],
    palette: { G: '#3ab552', R: '#e6324b', W: '#ffb5bf' },
    shadowKeys: 'G',
  },
  bird: {
    rows: [
      '............',
      '...CCC......',
      '..CWWWC.....',
      '..CWKWCYY...',
      '..CWWWC.....',
      '.GGGGWWWW...',
      'GGGGGGGGWC..',
      '..GGGGWWC...',
      '...CCCC.....',
      '....Y..Y....',
      '............',
      '............',
    ],
    palette: { W: '#ffffff', C: '#a8bed4', G: '#6b84a1', K: '#1b2230', Y: '#f5a623' },
    shadowKeys: 'CGK',
  },
  cloud: {
    rows: [
      '............',
      '....WWWW....',
      '..WWWWWWWW..',
      '.WWWWWWWWWW.',
      'WWWWWWWWWWWW',
      'WWWWWWWWWWWW',
      'BBBBBBBBBBBB',
      '.DDDDDDDDDD.',
      '............',
      '............',
      '............',
      '............',
    ],
    palette: { W: '#ffffff', B: '#c7e5f7', D: '#8cb4d1' },
    shadowKeys: 'D',
  },
  flag: {
    rows: [
      '..PP........',
      '..PPRRRRR...',
      '..PPRWWWRR..',
      '..PPRRRRRRR.',
      '..PPRRRR....',
      '..PP........',
      '..PP........',
      '..PP........',
      '..PP........',
      '..PP........',
      '.PPPP.......',
      '............',
    ],
    palette: { P: '#d4b88c', R: '#e8433a', W: '#ffd2cc' },
    shadowKeys: 'P',
  },
  heart: {
    rows: [
      '............',
      '.RRR...RRR..',
      'RWWWR.RRRRR.',
      'RWWRRRRRRRR.',
      'RRRRRRRRRRR.',
      'RRRRRRRRRRR.',
      '.RRRRRRRRR..',
      '..RRRRRRR...',
      '...RRRRR....',
      '....RRR.....',
      '.....R......',
      '............',
    ],
    palette: { R: '#eb3b5a', W: '#ffb8c6' },
  },
  clock: {
    rows: [
      '...BBBBBB...',
      '..BWWWWWWB..',
      '.BWWWWWKKWB.',
      '.BWWWKWWWWB.',
      'BWWWWKWWWWWB',
      'BWWWWKKKWWWB',
      'BWWWWWWWWWWB',
      '.BWWWWWWWWB.',
      '.BWWWWWWWWB.',
      '..BWWWWWWB..',
      '...BBBBBB...',
      '............',
    ],
    palette: { B: '#4a617d', W: '#f0f7ff', K: '#212a38' },
    shadowKeys: 'K',
  },
  skull: {
    rows: [
      '...WWWWWW...',
      '..WWWWWWWW..',
      '.WWWWWWWWWW.',
      '.WWKKWWKKWW.',
      '.WWKKWWKKWW.',
      '.WWWWKKWWWW.',
      '..WWWWWWWW..',
      '...WDDDDW...',
      '...WDWDWW...',
      '...DDDDDD...',
      '............',
      '............',
    ],
    palette: { W: '#edf4fc', D: '#9ab0c7', K: '#1d222e' },
    shadowKeys: 'DK',
  },
  'arrow-up': {
    rows: [
      '.....LL.....',
      '....LWWL....',
      '...LWWWWL...',
      '..LWWWWWWL..',
      '.LWWWWWWWWL.',
      '....WWWW....',
      '....WWWW....',
      '....WWWW....',
      '....WWWW....',
      '....DDDD....',
      '............',
      '............',
    ],
    palette: { L: '#9ef5b9', W: '#3ac46b', D: '#207a42' },
    shadowKeys: 'D',
  },
  'arrow-down': {
    rows: [
      '............',
      '....LLLL....',
      '....WWWW....',
      '....WWWW....',
      '....WWWW....',
      '....WWWW....',
      '.DWWWWWWWWD.',
      '..DWWWWWWD..',
      '...DWWWWD...',
      '....DWWD....',
      '.....DD.....',
      '............',
    ],
    palette: { L: '#ffb8b8', W: '#e8433a', D: '#a0262a' },
    shadowKeys: 'D',
  },
  star: {
    rows: [
      '.....YY.....',
      '.....YY.....',
      '....YWWY....',
      'YYYYYWWYYYYY',
      '.YYYYYYYYYY.',
      '..YYYYYYYY..',
      '...YYYYYY...',
      '..YYY..YYY..',
      '.YYD....DYY.',
      '.YD......DY.',
      '............',
      '............',
    ],
    palette: { Y: '#f2b632', W: '#fff2a6', D: '#b07a14' },
    shadowKeys: 'D',
  },
  gem: {
    rows: [
      '....CCCC....',
      '...CWWWWC...',
      '..CWWLLLLC..',
      '.CWWLLLLLLC.',
      '.CLLLLLLLLC.',
      '.CDDDDDDDDC.',
      '..CDDDDDDC..',
      '...CDDDDC...',
      '....CDDC....',
      '.....CC.....',
      '............',
      '............',
    ],
    palette: { C: '#207a9c', L: '#4be3f7', W: '#ffffff', D: '#2da5bd' },
    shadowKeys: 'CD',
  },
  pepper: {
    rows: [
      '.......GGG..',
      '......GG....',
      '.....RRRR...',
      '....RWRRRR..',
      '...RRRRRRR..',
      '..RRRRRRR...',
      '..RRRRRR....',
      '.RRRRRR.....',
      '.RRRR.......',
      'RRR.........',
      '............',
      '............',
    ],
    palette: { G: '#37ad4f', R: '#eb342d', W: '#ffd080' },
    shadowKeys: 'G',
  },
  snow: {
    rows: [
      '.....WW.....',
      '..W..WW..W..',
      '...W.WW.W...',
      'WWWWBWWBWWWW',
      '...BWWWWB...',
      '..WWBWWBWW..',
      '....BWWB....',
      'WWWWBWWBWWWW',
      '...W.WW.W...',
      '..W..WW..W..',
      '.....WW.....',
      '............',
    ],
    palette: { W: '#ffffff', B: '#8ce3fa' },
    shadowKeys: 'B',
  },
  whiteout: {
    rows: [
      '............',
      '.WWWWWWWW...',
      '...WWWWWWWW.',
      'WWWWWW..BBBB',
      '..BBBBWWWW..',
      '.WWWWWWWWWW.',
      'BBBB....WWWW',
      '..WWWWWWWW..',
      'WWWW..BBBBBB',
      '..BBBBBB....',
      '............',
      '............',
    ],
    palette: { W: '#edf7ff', B: '#9cc4de' },
    shadowKeys: 'B',
  },
  slick: {
    rows: [
      '.....WW.....',
      '....WWWW....',
      '..B.WWWW.B..',
      '.BBBWWWWBBB.',
      '..B.WWWW.B..',
      '....BBBB....',
      '.WWWWWWWWWW.',
      'BBBBBBBBBBBB',
      '..WW....WW..',
      '............',
      '............',
      '............',
    ],
    palette: { W: '#e6fcff', B: '#52d1f7' },
    shadowKeys: 'B',
  },
  flip: {
    rows: [
      '....PPPP....',
      '..PPWWWWPP..',
      '.PW......WP.',
      '.P..PPPP..P.',
      'P..PWWWW..PW',
      'P..P......PW',
      'WP......P..P',
      'WP..WWWWP..P',
      '.P..PPPP..P.',
      '.PW......WP.',
      '..PPWWWWPP..',
      '....PPPP....',
    ],
    palette: { P: '#a55ae8', W: '#f0ccff' },
    shadowKeys: 'P',
  },
  heavy: {
    rows: [
      '....GGGG....',
      '...G....G...',
      '...GGGGGG...',
      '..DDDDDDDD..',
      '.DGGGGGGGGD.',
      '.DGGGGGGGGD.',
      'DDGGWWWWGGDD',
      'DDGGGGGGGGDD',
      'DDDDDDDDDDDD',
      'DDDDDDDDDDDD',
      '............',
      '............',
    ],
    palette: { G: '#728096', W: '#b9c7db', D: '#384152' },
    shadowKeys: 'D',
  },
  curse: {
    rows: [
      '............',
      '..PPWWWWPP..',
      '..PWWWWWWP..',
      '..PWWRRWWP..',
      '..PWRRRRWP..',
      '..PWWRRWWP..',
      '..PWWWWWWP..',
      '..PWWWWWWP..',
      '..PPWWWWPP..',
      '............',
      '............',
      '............',
    ],
    palette: { P: '#792fc4', W: '#ead4ff', R: '#ff4fd8' },
    shadowKeys: 'P',
  },
  mite: {
    rows: [
      '............',
      '...C....C...',
      '..BBBBBBBB..',
      '.BWWWWWWWWB.',
      '.BWWBBBBWWB.',
      'BBBBBBKKBBBB',
      'BBBBBBBBBBBB',
      '.DD.DD.DD.DD',
      '.D..D...D..D',
      '............',
      '............',
      '............',
    ],
    palette: { C: '#ffffff', B: '#5bb7d6', W: '#c8f5ff', K: '#1b2638', D: '#2d445c' },
    shadowKeys: 'DK',
  },
  roller: {
    rows: [
      '...BBBBBB...',
      '..BWWWWWWB..',
      '.BWWWWWWWWB.',
      '.BWWBBWWWWB.',
      'BWWWWWWWWWWB',
      'BWWWWWWBBWWB',
      'BWWBWWWWWWWB',
      '.BWWWWWWWWB.',
      '.BWWBBBWWWB.',
      '..BDDDDDDB..',
      '...BBBBBB...',
      '............',
    ],
    palette: { B: '#6c92b8', W: '#ffffff', D: '#b8d7ed' },
    shadowKeys: 'BD',
  },
  belt: {
    rows: [
      '............',
      '............',
      '.DDDDDDDDDD.',
      'DBBBBBBBBBBD',
      'DBYYBYYBYYBD',
      'DBBYYBYYBYBD',
      'DBYYBYYBYYBD',
      'DBBBBBBBBBBD',
      '.DWDDWWDDWD.',
      '............',
      '............',
      '............',
    ],
    palette: { D: '#495263', B: '#1e222b', Y: '#ffd166', W: '#9aa7bd' },
    shadowKeys: 'BD',
  },
  lock: {
    rows: [
      '....GGGG....',
      '...G....G...',
      '...G....G...',
      '..GGGGGGGG..',
      '..GYYYYYYG..',
      '..GYYKKYYG..',
      '..GYYKKYYG..',
      '..GYYKKYYG..',
      '..GYYYYYYG..',
      '..GDDDDDDG..',
      '..GGGGGGGG..',
      '............',
    ],
    palette: { G: '#8fa0b8', Y: '#f2b632', D: '#b07a14', K: '#2b2416' },
    shadowKeys: 'DKG',
  },
};

const UNKNOWN_ICON: IconSprite = {
  rows: [
    'BBBBBBBBBBBB',
    'BDDDDDDDDDDB',
    'BD..WWWW..DB',
    'BD.WW..WW.DB',
    'BD.....WW.DB',
    'BD....WW..DB',
    'BD...WW...DB',
    'BD........DB',
    'BD...WW...DB',
    'BD........DB',
    'BDDDDDDDDDDB',
    'BBBBBBBBBBBB',
  ],
  palette: { B: '#9eb1c7', D: '#273142', W: '#ffffff' },
  shadowKeys: 'D',
};

const urlCache = new Map<string, string>();

function renderSprite(
  ctx: CanvasRenderingContext2D,
  sprite: IconSprite,
  x: number,
  y: number,
  size: number,
  tintColor?: string,
): void {
  const cell = Math.max(1, Math.floor(size / 12));
  const drawn = 12 * cell;
  const ox = Math.round(x + (size - drawn) / 2);
  const oy = Math.round(y + (size - drawn) / 2);
  const shadow = sprite.shadowKeys ?? '';

  for (let r = 0; r < 12; r++) {
    const line = sprite.rows[r];
    for (let c = 0; c < 12; c++) {
      const ch = line[c];
      if (ch === '.') continue;
      if (tintColor) {
        ctx.fillStyle = tintColor;
        const prevAlpha = ctx.globalAlpha;
        if (shadow.includes(ch)) ctx.globalAlpha = prevAlpha * 0.55;
        ctx.fillRect(ox + c * cell, oy + r * cell, cell, cell);
        ctx.globalAlpha = prevAlpha;
      } else {
        ctx.fillStyle = sprite.palette[ch] ?? '#ffffff';
        ctx.fillRect(ox + c * cell, oy + r * cell, cell, cell);
      }
    }
  }
}

export function drawIcon(
  ctx: CanvasRenderingContext2D,
  icon: string,
  x: number,
  y: number,
  size: number,
): void {
  const sprite = ICONS[icon] ?? UNKNOWN_ICON;
  renderSprite(ctx, sprite, x, y, size);
}

export function iconDataUrl(icon: string, size: number, color?: string): string {
  const safeSize = Math.max(12, Math.round(size));
  const key = `${icon}|${safeSize}|${color ?? ''}`;
  const cached = urlCache.get(key);
  if (cached) return cached;

  const canvas = document.createElement('canvas');
  canvas.width = safeSize;
  canvas.height = safeSize;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';
  ctx.imageSmoothingEnabled = false;

  const sprite = ICONS[icon] ?? UNKNOWN_ICON;
  renderSprite(ctx, sprite, 0, 0, safeSize, color);

  const url = canvas.toDataURL('image/png');
  urlCache.set(key, url);
  return url;
}
