import { CARD_CELLS, FREE_CELL, type MatchView } from '../bingo/types';
import { iconDataUrl } from '../render/icons';
import { PLAYER_COLORS } from '../render/types';
import { challengeOf, type Progress } from './bingo';
import { h } from './dom';
import { doneCells, teamOf } from './stats';

export interface CardModel {
  view: MatchView;
  me: number;
  progress: Progress | null;
  near: ReadonlySet<number>;
}

interface CellEls {
  root: HTMLElement;
  img: HTMLImageElement;
  txt: HTMLElement;
  cnt: HTMLElement;
  bar: HTMLElement;
  lock: HTMLElement;
  sig: string;
}

/** The 5x5 bingo card as DOM. Used mini (corner), expanded (overlay) and on the results screen. */
export class CardView {
  readonly el: HTMLElement;
  private cells: CellEls[] = [];

  constructor(expanded = false) {
    this.el = h('div', { class: `card${expanded ? ' big' : ''}`, attrs: { role: 'grid', 'aria-label': 'Bingo card' } });
    for (let i = 0; i < CARD_CELLS; i++) {
      const img = h('img', { class: 'ic', attrs: { alt: '', width: '24', height: '24', draggable: 'false' } });
      const txt = h('span', { class: 'txt' });
      const cnt = h('span', { class: 'cnt' });
      const bar = h('i', { class: 'bar' });
      const lock = h('span', { class: 'lock', text: '🔒', attrs: { 'aria-hidden': 'true' } });
      const root = h('div', { class: 'cell', attrs: { role: 'gridcell' } }, img, txt, cnt, bar, lock);
      this.el.append(root);
      this.cells.push({ root, img, txt, cnt, bar, lock, sig: '' });
    }
  }

  setExpanded(on: boolean): void {
    this.el.classList.toggle('big', on);
  }

  update(m: CardModel): void {
    const { view, me } = m;
    const done = doneCells(view, me);
    const mode = view.settings.mode;
    const teams = mode === 'teams';
    const lockout = mode === 'lockout' || teams;
    // Lockout owners are seats; teams owners are team indices (= colour index).
    const myOwner = teams ? teamOf(view, me) : me;
    for (let i = 0; i < CARD_CELLS; i++) {
      const c = this.cells[i];
      const id = view.card.cells[i] ?? 'free';
      const free = i === FREE_CELL;
      const def = free ? undefined : challengeOf(id);
      const owner = lockout && !free ? (view.owners[i] ?? null) : null;
      const taken = owner !== null && owner !== myOwner;
      let frac = 0;
      let value = 0;
      let target = def?.target ?? 1;
      if (!free && !done[i] && !taken && m.progress) {
        value = m.progress.value(i);
        target = m.progress.target(i);
        frac = Math.max(0, Math.min(1, value / Math.max(1, target)));
      }
      const near = m.near.has(i);
      const sig = `${id}|${done[i] ? 1 : 0}|${owner}|${near ? 1 : 0}|${Math.round(frac * 50)}|${Math.floor(value)}`;
      if (sig === c.sig) continue;
      c.sig = sig;
      c.root.className = `cell${free ? ' free' : ''}${done[i] && !free ? ' mine' : ''}${taken ? ' taken' : ''}${near ? ' near' : ''}${owner !== null && owner === myOwner ? ' owned' : ''}${teams && owner !== null ? ' team' : ''}`;
      if (owner !== null) {
        const col = PLAYER_COLORS[teams ? owner : (view.seats[owner]?.color ?? 0)] ?? PLAYER_COLORS[0];
        c.root.style.setProperty('--oc', col[0]);
        c.root.style.setProperty('--ol', col[2]);
      } else {
        c.root.style.removeProperty('--oc');
        c.root.style.removeProperty('--ol');
      }
      const icon = free ? 'star' : (def?.icon ?? 'star');
      const src = iconDataUrl(icon, 24, undefined);
      if (c.img.getAttribute('src') !== src) c.img.setAttribute('src', src);
      c.txt.textContent = free ? 'FREE' : (def?.text ?? '?');
      c.root.title = def ? `${def.text}: ${def.hint}` : 'Free space';
      c.cnt.textContent = !free && frac > 0 && !done[i] ? `${Math.floor(value)}/${Math.ceil(target)}` : "";
      c.bar.style.width = `${Math.round(frac * 100)}%`;
      c.lock.hidden = !taken;
    }
  }
}
