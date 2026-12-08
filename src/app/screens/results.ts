import { PLAYER_COLORS } from '../../render/types';
import { button, h, reducedMotion } from '../dom';
import { CardView } from '../card';
import type { PlayResult } from '../play';
import { pixelText } from '../pixel';
import { cellsOf, REASONS, winnerNames } from '../stats';
import { sfx } from '../../audio/sfx';

export interface ResultButton {
  label: string;
  primary?: boolean;
  onClick(): void;
}

function confetti(canvas: HTMLCanvasElement): () => void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return () => undefined;
  const cols = ['#ffd25a', '#7fe8ff', '#ff6a8a', '#86eaa4', '#d2a2ff', '#ffffff'];
  const ps = Array.from({ length: 90 }, () => ({ x: Math.random(), y: -Math.random() * 0.6, vx: (Math.random() - 0.5) * 0.15, vy: 0.2 + Math.random() * 0.4, c: cols[Math.floor(Math.random() * cols.length)], s: 3 + Math.floor(Math.random() * 4), r: Math.random() * 6 }));
  let raf = 0;
  let last = performance.now();
  const loop = (now: number) => {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    canvas.width = canvas.clientWidth;
    canvas.height = canvas.clientHeight;
    for (const p of ps) {
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.r += dt * 8;
      if (p.y > 1.1) p.y = -0.05;
      ctx.fillStyle = p.c;
      ctx.fillRect(p.x * canvas.width, p.y * canvas.height, p.s * (1 + Math.abs(Math.sin(p.r)) * 0.8), p.s);
    }
    raf = requestAnimationFrame(loop);
  };
  raf = requestAnimationFrame(loop);
  return () => cancelAnimationFrame(raf);
}

export function resultsScreen(r: PlayResult, buttons: ResultButton[], extra: HTMLElement | null, note?: string): HTMLElement {
  const v = r.view;
  const won = v.winners.includes(r.me);
  const reason = v.endReason ? (REASONS[v.endReason] ?? '') : '';
  const title = pixelText(won ? 'YOU WIN!' : 'GOOD CLIMB', { px: 7, top: won ? '#fff1a8' : '#ffffff', bottom: won ? '#ff9f2e' : '#7fe8ff', shadow: '#0a1a3a', outline: '#16346a' });
  const card = new CardView(true);
  card.update({ view: v, me: r.me, progress: null, near: new Set() });
  card.el.classList.add('static');
  const rows = v.seats
    .map((s, i) => ({ s, i, cells: cellsOf(v, i), lines: v.lines[i] ?? 0, best: v.bests[i] ?? 0 }))
    .sort((a, b) => Number(v.winners.includes(b.i)) - Number(v.winners.includes(a.i)) || b.lines - a.lines || b.cells - a.cells || b.best - a.best);
  const table = h(
    'div',
    { class: 'rows' },
    h('div', { class: 'rrow head' }, h('span', { text: 'Climber' }), h('span', { text: 'Cells' }), h('span', { text: 'Lines' }), h('span', { text: 'Best floor' })),
    ...rows.map((x) =>
      h(
        'div',
        { class: `rrow${x.i === r.me ? ' me' : ''}${v.winners.includes(x.i) ? ' win' : ''}`, style: { '--pc': (PLAYER_COLORS[x.s.color] ?? PLAYER_COLORS[0])[0] } },
        h('span', { class: 'who' }, h('i', { class: 'dot' }), `${v.winners.includes(x.i) ? '♛ ' : ''}${x.s.name}`),
        h('span', { text: String(x.cells) }),
        h('span', { text: String(x.lines) }),
        h('span', { text: String(x.best) }),
      ),
    ),
  );
  const canvas = h('canvas', { class: 'confetti', attrs: { 'aria-hidden': 'true' } });
  const el = h(
    'div',
    { class: 'page results' },
    won && !reducedMotion() ? canvas : null,
    h('div', { class: 'res-head' }, title, h('p', { class: 'winner', text: v.winners.length ? `${winnerNames(v)} ${v.winners.length > 1 ? 'tie' : 'wins'}` : 'No winner' }), reason ? h('p', { class: 'dim', text: reason }) : null),
    h('div', { class: 'res-body' }, h('div', { class: 'panel' }, card.el), h('div', { class: 'res-side' }, h('div', { class: 'panel' }, table), extra)),
    note ? h('p', { class: 'hint center', text: note }) : null,
    h('div', { class: 'res-btns' }, ...buttons.map((b) => button(b.label, b.onClick, b.primary ? 'primary big' : 'big'))),
  );
  if (won && !reducedMotion()) {
    queueMicrotask(() => {
      const stop = confetti(canvas);
      new MutationObserver((_m, obs) => {
        if (!el.isConnected) {
          stop();
          obs.disconnect();
        }
      }).observe(document.body, { childList: true, subtree: true });
    });
  }
  sfx.confirm();
  return el;
}
