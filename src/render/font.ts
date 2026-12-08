/**
 * Tiny crisp bitmap pixel font (5 px tall, 1..4 px wide per glyph) for ruler labels,
 * ghost tags, and floating world text.
 */

const GLYPHS: Record<string, readonly string[]> = {
  '0': ['###', '#.#', '#.#', '#.#', '###'],
  '1': ['.#.', '##.', '.#.', '.#.', '###'],
  '2': ['###', '..#', '###', '#..', '###'],
  '3': ['###', '..#', '###', '..#', '###'],
  '4': ['#.#', '#.#', '###', '..#', '..#'],
  '5': ['###', '#..', '###', '..#', '###'],
  '6': ['###', '#..', '###', '#.#', '###'],
  '7': ['###', '..#', '..#', '.#.', '.#.'],
  '8': ['###', '#.#', '###', '#.#', '###'],
  '9': ['###', '#.#', '###', '..#', '###'],

  A: ['.#.', '#.#', '###', '#.#', '#.#'],
  B: ['##.', '#.#', '##.', '#.#', '##.'],
  C: ['.###', '#...', '#...', '#...', '.###'],
  D: ['##.', '#.#', '#.#', '#.#', '##.'],
  E: ['###', '#..', '##.', '#..', '###'],
  F: ['###', '#..', '##.', '#..', '#..'],
  G: ['.###', '#...', '#.##', '#..#', '.###'],
  H: ['#.#', '#.#', '###', '#.#', '#.#'],
  I: ['###', '.#.', '.#.', '.#.', '###'],
  J: ['..#', '..#', '..#', '#.#', '.#.'],
  K: ['#.#', '#.#', '##.', '#.#', '#.#'],
  L: ['#..', '#..', '#..', '#..', '###'],
  M: ['#...#', '##.##', '#.#.#', '#...#', '#...#'],
  N: ['#..#', '##.#', '#.##', '#..#', '#..#'],
  O: ['.#.', '#.#', '#.#', '#.#', '.#.'],
  P: ['##.', '#.#', '##.', '#..', '#..'],
  Q: ['.#.', '#.#', '#.#', '.##', '..#'],
  R: ['##.', '#.#', '##.', '#.#', '#.#'],
  S: ['.###', '#...', '.##.', '...#', '###.'],
  T: ['###', '.#.', '.#.', '.#.', '.#.'],
  U: ['#.#', '#.#', '#.#', '#.#', '###'],
  V: ['#.#', '#.#', '#.#', '#.#', '.#.'],
  W: ['#...#', '#...#', '#.#.#', '##.##', '#...#'],
  X: ['#.#', '#.#', '.#.', '#.#', '#.#'],
  Y: ['#.#', '#.#', '.#.', '.#.', '.#.'],
  Z: ['###', '..#', '.#.', '#..', '###'],

  ' ': ['..', '..', '..', '..', '..'],
  '+': ['...', '.#.', '###', '.#.', '...'],
  '-': ['...', '...', '###', '...', '...'],
  '!': ['#', '#', '#', '.', '#'],
  '?': ['###', '..#', '.#.', '...', '.#.'],
  ':': ['.', '#', '.', '#', '.'],
  '/': ['..#', '..#', '.#.', '#..', '#..'],
  '.': ['.', '.', '.', '.', '#'],
  ',': ['.', '.', '.', '#', '#'],
  "'": ['#', '#', '.', '.', '.'],
  '(': ['.#', '#.', '#.', '#.', '.#'],
  ')': ['#.', '.#', '.#', '.#', '#.'],
  '*': ['.#.', '#.#', '.#.', '#.#', '.#.'],
  '%': ['#.#', '..#', '.#.', '#..', '#.#'],
  '=': ['...', '###', '...', '###', '...'],
  _: ['...', '...', '...', '...', '###'],
};

const FALLBACK_GLYPH: readonly string[] = ['###', '#.#', '.#.', '...', '.#.'];

export function measurePixelText(text: string, scale = 1): number {
  if (!text.length) return 0;
  const upper = text.toUpperCase();
  let w = 0;
  for (let i = 0; i < upper.length; i++) {
    const g = GLYPHS[upper[i]] ?? FALLBACK_GLYPH;
    w += g[0].length * scale;
    if (i < upper.length - 1) w += scale;
  }
  return w;
}

export function drawPixelText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  color: string,
  scale = 1,
  align: 'left' | 'center' | 'right' = 'left',
  shadowColor?: string,
): void {
  if (!text.length) return;
  const totalW = measurePixelText(text, scale);
  let cursorX = Math.round(x);
  if (align === 'center') cursorX = Math.round(x - totalW / 2);
  else if (align === 'right') cursorX = Math.round(x - totalW);
  const topY = Math.round(y);
  const upper = text.toUpperCase();

  if (shadowColor) {
    ctx.fillStyle = shadowColor;
    drawPass(ctx, upper, cursorX + scale, topY + scale, scale);
  }
  ctx.fillStyle = color;
  drawPass(ctx, upper, cursorX, topY, scale);
}

function drawPass(
  ctx: CanvasRenderingContext2D,
  upper: string,
  startX: number,
  topY: number,
  scale: number,
): void {
  let cx = startX;
  for (let i = 0; i < upper.length; i++) {
    const g = GLYPHS[upper[i]] ?? FALLBACK_GLYPH;
    const gw = g[0].length;
    for (let row = 0; row < g.length; row++) {
      const line = g[row];
      for (let col = 0; col < gw; col++) {
        if (line[col] === '#') {
          ctx.fillRect(cx + col * scale, topY + row * scale, scale, scale);
        }
      }
    }
    cx += (gw + 1) * scale;
  }
}
