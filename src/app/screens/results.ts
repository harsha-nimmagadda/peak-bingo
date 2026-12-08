import { PLAYER_COLORS } from '../../render/types';
import { button, h, reducedMotion } from '../dom';
import { CardView } from '../card';
import type { PlayResult } from '../play';
import { pixelText } from '../pixel';
import { cellsOf, didWin, isBig, isDq, linesOf, ownCells, rankSeats, rankTeams, REASONS, teamName, teamOf, winnerNames } from '../stats';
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

const col = (i: number): string => (PLAYER_COLORS[i] ?? PLAYER_COLORS[0])[0];

/** Big rooms: podium (or winning team + MVPs), my rank, and the full scrollable list. */
function bigResults(r: PlayResult): { table: HTMLElement; podium: HTMLElement; mine: HTMLElement } {
  const v = r.view;
  const teams = v.settings.mode === 'teams';
  const wins = new Set(v.winners);
  let order = rankSeats(v);
  order = [...order.filter((i) => wins.has(i) && !isDq(v, i)), ...order.filter((i) => !wins.has(i) || isDq(v, i))];
  const myTeam = teamOf(v, r.me);
  const medal = ['1st', '2nd', '3rd'];
  let podium: HTMLElement;
  if (teams) {
    const ranked = rankTeams(v);
    const wt = v.winTeam ?? ranked[0] ?? 0;
    const mates = rankSeats(v, v.seats.map((_, i) => i).filter((i) => v.seats[i]!.team === wt));
    podium = h(
      'div',
      { class: 'panel podium' },
      h('h2', { text: `${teamName(wt)} wins` }),
      h('div', { class: 'pod-team', style: { '--pc': col(wt) } }, h('i', { class: 'dot' }), h('span', { text: `${v.teamLines?.[wt] ?? 0} lines` })),
      h('h3', { text: 'MVPs' }),
      ...mates.slice(0, 3).map((i, n) => h('div', { class: `pod-row${i === r.me ? ' me' : ''}`, style: { '--pc': col(wt) } }, h('span', { class: 'pod-n', text: medal[n] ?? '' }), h('span', { class: 'who', text: v.seats[i]!.name }), h('span', { text: `${ownCells(v, i)} cells` }))),
    );
  } else {
    podium = h(
      'div',
      { class: 'panel podium' },
      h('h2', { text: 'Podium' }),
      ...order.slice(0, 3).map((i, n) => h('div', { class: `pod-row p${n + 1}${i === r.me ? ' me' : ''}`, style: { '--pc': col(v.seats[i]!.color) } }, h('span', { class: 'pod-n', text: medal[n] ?? '' }), h('span', { class: 'who', text: v.seats[i]!.name }), h('span', { text: `${cellsOf(v, i)} cells · ${linesOf(v, i)}★` }))),
    );
  }
  const rank = order.indexOf(r.me) + 1;
  const mine = h('p', { class: 'big-score', text: teams ? `${myTeam !== null ? COLOR_TEAM(myTeam) : ''} · #${rank}` : `You: #${rank} of ${v.seats.length}` });
  const list = teams ? rankTeams(v) : [];
  const table = h(
    'div',
    { class: 'rows scroll' },
    h('div', { class: 'rrow head' }, h('span', { text: 'Climber' }), h('span', { text: 'Cells' }), h('span', { text: 'Lines' }), h('span', { text: 'Best floor' })),
    ...list.map((t) => h('div', { class: `rrow${t === myTeam ? ' me' : ''}${t === v.winTeam ? ' win' : ''}`, style: { '--pc': col(t) } }, h('span', { class: 'who' }, h('i', { class: 'dot' }), teamName(t)), h('span', { text: String(v.teamDone ? countBits(v.teamDone[t] ?? 0) : 0) }), h('span', { text: String(v.teamLines?.[t] ?? 0) }), h('span', { text: '' }))),
    ...order.map((i, n) =>
      h(
        'div',
        { class: `rrow${i === r.me ? ' me' : ''}${wins.has(i) ? ' win' : ''}${isDq(v, i) ? ' dq' : ''}`, style: { '--pc': col(v.seats[i]!.color) } },
        h('span', { class: 'who' }, h('i', { class: 'dot' }), `${n + 1}. ${isDq(v, i) ? '[DQ] ' : ''}${v.seats[i]!.name}`),
        h('span', { text: String(teams ? ownCells(v, i) : cellsOf(v, i)) }),
        h('span', { text: teams ? '' : String(linesOf(v, i)) }),
        h('span', { text: String(v.bests[i] ?? 0) }),
      ),
    ),
  );
  return { table, podium, mine };
}
const COLOR_TEAM = (t: number): string => teamName(t);
const countBits = (m: number): number => {
  let n = 0;
  for (let x = (m & ~(1 << 12)) >>> 0; x; x &= x - 1) n++;
  return n;
};

export function resultsScreen(r: PlayResult, buttons: ResultButton[], extra: HTMLElement | null, note?: string): HTMLElement {
  const v = r.view;
  const won = didWin(v, r.me);
  const big = isBig(v);
  const reason = v.endReason ? (REASONS[v.endReason] ?? '') : '';
  const title = pixelText(won ? 'YOU WIN!' : 'GOOD CLIMB', { px: 7, top: won ? '#fff1a8' : '#ffffff', bottom: won ? '#ff9f2e' : '#7fe8ff', shadow: '#0a1a3a', outline: '#16346a' });
  const card = new CardView(true);
  card.update({ view: v, me: r.me, progress: null, near: new Set() });
  card.el.classList.add('static');
  const rows = v.seats
    .map((s, i) => ({ s, i, cells: cellsOf(v, i), lines: v.lines[i] ?? 0, best: v.bests[i] ?? 0 }))
    .sort((a, b) => Number(v.winners.includes(b.i)) - Number(v.winners.includes(a.i)) || b.lines - a.lines || b.cells - a.cells || b.best - a.best);
  const bigParts = big ? bigResults(r) : null;
  const table = bigParts ? bigParts.table : h(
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
    h('div', { class: 'res-body' }, h('div', { class: 'panel' }, card.el), h('div', { class: 'res-side' }, bigParts ? bigParts.podium : null, bigParts ? bigParts.mine : null, h('div', { class: 'panel' }, table), extra)),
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
