/** A tiny 5x7 bitmap font drawn to a canvas: used for the logo and big callouts (3-2-1-CLIMB!). */
const G: Record<string, string> = {
  A: '01110/10001/10001/11111/10001/10001/10001',
  B: '11110/10001/10001/11110/10001/10001/11110',
  C: '01111/10000/10000/10000/10000/10000/01111',
  D: '11110/10001/10001/10001/10001/10001/11110',
  E: '11111/10000/10000/11110/10000/10000/11111',
  F: '11111/10000/10000/11110/10000/10000/10000',
  G: '01111/10000/10000/10011/10001/10001/01111',
  H: '10001/10001/10001/11111/10001/10001/10001',
  I: '11111/00100/00100/00100/00100/00100/11111',
  J: '00111/00010/00010/00010/00010/10010/01100',
  K: '10001/10010/10100/11000/10100/10010/10001',
  L: '10000/10000/10000/10000/10000/10000/11111',
  M: '10001/11011/10101/10101/10001/10001/10001',
  N: '10001/11001/10101/10011/10001/10001/10001',
  O: '01110/10001/10001/10001/10001/10001/01110',
  P: '11110/10001/10001/11110/10000/10000/10000',
  Q: '01110/10001/10001/10001/10101/10010/01101',
  R: '11110/10001/10001/11110/10100/10010/10001',
  S: '01111/10000/10000/01110/00001/00001/11110',
  T: '11111/00100/00100/00100/00100/00100/00100',
  U: '10001/10001/10001/10001/10001/10001/01110',
  V: '10001/10001/10001/10001/10001/01010/00100',
  W: '10001/10001/10001/10101/10101/11011/10001',
  X: '10001/10001/01010/00100/01010/10001/10001',
  Y: '10001/10001/01010/00100/00100/00100/00100',
  Z: '11111/00001/00010/00100/01000/10000/11111',
  '0': '01110/10001/10011/10101/11001/10001/01110',
  '1': '00100/01100/00100/00100/00100/00100/01110',
  '2': '01110/10001/00001/00010/00100/01000/11111',
  '3': '11110/00001/00001/01110/00001/00001/11110',
  '4': '00010/00110/01010/10010/11111/00010/00010',
  '5': '11111/10000/11110/00001/00001/10001/01110',
  '6': '00110/01000/10000/11110/10001/10001/01110',
  '7': '11111/00001/00010/00100/01000/01000/01000',
  '8': '01110/10001/10001/01110/10001/10001/01110',
  '9': '01110/10001/10001/01111/00001/00010/01100',
  '!': '00100/00100/00100/00100/00100/00000/00100',
  '.': '00000/00000/00000/00000/00000/00110/00110',
  '-': '00000/00000/00000/11111/00000/00000/00000',
  ':': '00000/00110/00110/00000/00110/00110/00000',
  '?': '01110/10001/00001/00010/00100/00000/00100',
  ' ': '00000/00000/00000/00000/00000/00000/00000',
};

export interface PixelStyle {
  /** Pixel size in CSS px. */
  px: number;
  /** Top and bottom colours of the face gradient (per pixel row). */
  top: string;
  bottom: string;
  shadow?: string;
  outline?: string;
}

/** Render text to a canvas element (crisp, scaled with CSS). */
export function pixelText(text: string, st: PixelStyle): HTMLCanvasElement {
  const chars = [...text.toUpperCase()];
  const gap = 1;
  const wCells = chars.length * (5 + gap) - gap + 4; // padding for outline + shadow
  const hCells = 7 + 4;
  const c = document.createElement('canvas');
  c.width = wCells;
  c.height = hCells;
  c.style.width = `${wCells * st.px}px`;
  c.style.height = `${hCells * st.px}px`;
  c.style.imageRendering = 'pixelated';
  c.className = 'pixel-text';
  c.setAttribute('role', 'img');
  c.setAttribute('aria-label', text);
  const ctx = c.getContext('2d');
  if (!ctx) return c;
  const pts: [number, number, number][] = [];
  chars.forEach((ch, i) => {
    const rows = (G[ch] ?? G['?']).split('/');
    rows.forEach((row, y) => {
      for (let x = 0; x < 5; x++) if (row[x] === '1') pts.push([i * (5 + gap) + x + 1, y + 1, y]);
    });
  });
  if (st.shadow) {
    ctx.fillStyle = st.shadow;
    for (const [x, y] of pts) ctx.fillRect(x + 1, y + 2, 1, 1);
  }
  if (st.outline) {
    ctx.fillStyle = st.outline;
    for (const [x, y] of pts) {
      ctx.fillRect(x - 1, y, 1, 1);
      ctx.fillRect(x + 1, y, 1, 1);
      ctx.fillRect(x, y - 1, 1, 1);
      ctx.fillRect(x, y + 1, 1, 1);
    }
  }
  const mix = (a: string, b: string, t: number): string => {
    const pa = parseInt(a.slice(1), 16);
    const pb = parseInt(b.slice(1), 16);
    const ch = (s: number) => Math.round(((pa >> s) & 255) * (1 - t) + ((pb >> s) & 255) * t);
    return `rgb(${ch(16)},${ch(8)},${ch(0)})`;
  };
  for (const [x, y, ry] of pts) {
    ctx.fillStyle = mix(st.top, st.bottom, ry / 6);
    ctx.fillRect(x, y, 1, 1);
  }
  return c;
}

export function logo(px: number): HTMLElement {
  const wrap = document.createElement('div');
  wrap.className = 'logo';
  const a = pixelText('PEAK', { px, top: '#ffffff', bottom: '#7fe8ff', shadow: '#0a1a3a', outline: '#16346a' });
  const b = pixelText('BINGO', { px, top: '#fff1a8', bottom: '#ff9f2e', shadow: '#3a1a0a', outline: '#7a3a10' });
  wrap.append(a, b);
  return wrap;
}
