import type { MatchView } from '../bingo/types';
import { iconDataUrl } from '../render/icons';
import { PLAYER_COLORS } from '../render/types';
import type { Progress } from './bingo';
import { CardView } from './card';
import { BIOME_NAMES, EMOTES } from './consts';
import { h } from './dom';
import { pixelText } from './pixel';
import { Leaderboard } from './leaderboard';
import { cellsOf, fmtTime, isBig, linesOf } from './stats';

export interface HudModel {
  view: MatchView;
  me: number;
  msLeft: number;
  floor: number;
  best: number;
  biome: number;
  progress: Progress;
  near: ReadonlySet<number>;
  curseReady: boolean;
  curseText: string | null;
}

export interface HudHandlers {
  onEmote(n: number): void;
  onMenu(): void;
  onCurse(): void;
}

interface Chip {
  root: HTMLElement;
  cells: HTMLElement;
  lines: HTMLElement;
  bubble: HTMLElement;
  bubbleTimer: number;
}

/** DOM overlay for the round: timer, counters, mini card, feed, curse badge, emotes, banners. */
export class Hud {
  readonly el: HTMLElement;
  private timer = h('div', { class: 'hud-timer', text: '0:00' });
  private floorEl = h('div', { class: 'hud-floor' });
  private cellsEl = h('span', { class: 'pill-v', text: '0' });
  private linesEl = h('span', { class: 'pill-v', text: '0/1' });
  private chipsEl = h('div', { class: 'chips' });
  private chips: Chip[] = [];
  private readonly lb = new Leaderboard();
  private dqTag = h('div', { class: 'dq-tag', text: 'DISQUALIFIED' });
  private feedEl = h('div', { class: 'feed', attrs: { 'aria-live': 'polite' } });
  private banner = h('div', { class: 'banner' });
  private countdown = h('div', { class: 'countdown' });
  private cdLabel = '';
  private curseBadge: HTMLElement;
  private mini: HTMLElement;
  private card = new CardView(false);
  private bigCard = new CardView(true);
  private overlay: HTMLElement;
  private wheel: HTMLElement;
  private lastTimer = '';
  private lastSlow = 0;
  private bannerTimer = 0;
  private expanded = false;

  constructor(parent: HTMLElement, hd: HudHandlers, touch: boolean) {
    this.banner.hidden = true;
    this.dqTag.hidden = true;
    this.lb.el.hidden = true;
    const menuBtn = h('button', { class: 'hbtn', text: '☰', attrs: { type: 'button', 'aria-label': 'Menu (Esc)' }, on: { click: () => hd.onMenu() } });
    const emoteBtn = h('button', { class: 'hbtn', text: '☺', attrs: { type: 'button', 'aria-label': 'Emotes (E)' }, on: { click: () => this.toggleWheel() } });
    this.wheel = h('div', { class: 'wheel' }, ...EMOTES.map((e, i) => h('button', { class: 'emo', text: e, attrs: { type: 'button', 'aria-label': `Emote ${i + 1}` }, on: { click: () => (hd.onEmote(i), this.toggleWheel(false)) } })));
    this.wheel.hidden = true;
    const top = h(
      'div',
      { class: 'hud-top' },
      h('div', { class: 'hud-l' }, menuBtn, emoteBtn, this.wheel),
      h('div', { class: 'hud-c' }, this.timer, this.floorEl),
      h('div', { class: 'hud-r' }, h('div', { class: 'pill' }, h('span', { class: 'pill-k', text: 'CELLS' }), this.cellsEl), h('div', { class: 'pill' }, h('span', { class: 'pill-k', text: 'LINES' }), this.linesEl)),
    );
    this.curseBadge = h('button', { class: 'curse-badge', attrs: { type: 'button' }, on: { click: () => hd.onCurse() } }, h('img', { attrs: { src: iconDataUrl('curse', 24), alt: '' } }), h('span', { text: touch ? 'CURSE READY' : 'CURSE READY [C]' }));
    this.curseBadge.hidden = true;
    this.mini = h('button', { class: 'mini', attrs: { type: 'button', 'aria-label': 'Open bingo card (Tab)' }, on: { click: () => this.toggleCard() } }, this.card.el, h('span', { class: 'mini-hint', text: 'TAB' }));
    this.overlay = h('div', { class: 'card-overlay', on: { click: () => this.toggleCard(false) } }, h('div', { class: 'panel card-panel' }, this.bigCard.el, h('p', { class: 'dim center', text: 'Tap or press Tab to close' })));
    this.overlay.hidden = true;
    this.el = h('div', { class: `hud${touch ? ' is-touch' : ''}` }, top, this.chipsEl, this.lb.el, this.dqTag, this.feedEl, this.mini, this.curseBadge, this.banner, this.countdown, this.overlay);
    parent.append(this.el);
  }

  toggleCard(force?: boolean): void {
    this.expanded = force ?? !this.expanded;
    this.overlay.hidden = !this.expanded;
    this.lastSlow = 0;
  }
  get cardOpen(): boolean {
    return this.expanded;
  }
  toggleWheel(force?: boolean): void {
    this.wheel.hidden = force !== undefined ? !force : !this.wheel.hidden;
  }

  update(m: HudModel, now: number): void {
    const t = fmtTime(m.msLeft);
    if (t !== this.lastTimer) {
      this.lastTimer = t;
      this.timer.textContent = t;
      this.timer.classList.toggle('low', m.view.phase === 'play' && m.msLeft < 30000);
    }
    this.curseBadge.hidden = !m.curseReady;
    if (now - this.lastSlow < 100) return;
    this.lastSlow = now;
    const v = m.view;
    this.floorEl.textContent = `FLOOR ${m.floor} · ${BIOME_NAMES[m.biome] ?? ''}`;
    this.cellsEl.textContent = String(cellsOf(v, m.me));
    this.linesEl.textContent = `${linesOf(v, m.me)}/${v.settings.lines}`;
    const big = isBig(v);
    this.chipsEl.hidden = big;
    this.lb.el.hidden = !big;
    if (big) this.lb.update(v, m.me);
    else this.syncChips(v, m.me);
    const model = { view: v, me: m.me, progress: m.progress, near: m.near };
    this.card.update(model);
    if (this.expanded) this.bigCard.update(model);
  }

  private syncChips(v: MatchView, me: number): void {
    while (this.chips.length < v.seats.length) {
      const i = this.chips.length;
      const cells = h('span', { class: 'cv', text: '0' });
      const lines = h('span', { class: 'lv', text: '' });
      const bubble = h('span', { class: 'bubble' });
      bubble.hidden = true;
      const col = PLAYER_COLORS[v.seats[i].color] ?? PLAYER_COLORS[0];
      const root = h('div', { class: `chip${i === me ? ' me' : ''}`, style: { '--pc': col[0] } }, bubble, h('i', { class: 'dot' }), h('span', { class: 'nm', text: v.seats[i].name }), cells, lines);
      this.chipsEl.append(root);
      this.chips.push({ root, cells, lines, bubble, bubbleTimer: 0 });
    }
    v.seats.forEach((s, i) => {
      const c = this.chips[i];
      if (!c) return;
      c.cells.textContent = String(cellsOf(v, i));
      c.lines.textContent = v.lines[i] ? `★${v.lines[i]}` : '';
      c.root.title = `${s.name}: floor ${v.floors[i] ?? 0}`;
    });
  }

  setDq(on: boolean): void {
    this.dqTag.hidden = !on;
  }

  emoteBubble(seat: number, emote: number): void {
    const c = this.chips[seat];
    if (!c) return;
    c.bubble.textContent = EMOTES[emote] ?? '';
    c.bubble.hidden = false;
    clearTimeout(c.bubbleTimer);
    c.bubbleTimer = window.setTimeout(() => (c.bubble.hidden = true), 2500);
  }

  pushFeed(text: string, color: string | null, cls = ''): void {
    const el = h('div', { class: `feed-item ${cls}`.trim(), text });
    if (color) el.style.borderLeftColor = color;
    this.feedEl.append(el);
    while (this.feedEl.childElementCount > 5) this.feedEl.firstElementChild?.remove();
    setTimeout(() => el.classList.add('out'), 3700);
    setTimeout(() => el.remove(), 4000);
  }

  showBanner(text: string, ms = 3000, cls = ''): void {
    this.banner.textContent = text;
    this.banner.className = `banner ${cls}`.trim();
    this.banner.hidden = false;
    // restart animation
    void this.banner.offsetWidth;
    clearTimeout(this.bannerTimer);
    this.bannerTimer = window.setTimeout(() => (this.banner.hidden = true), ms);
  }

  /** Big centre callout ("3", "2", "1", "CLIMB!"); null clears. */
  setCountdown(label: string | null): void {
    if (label === this.cdLabel) return;
    this.cdLabel = label ?? '';
    this.countdown.replaceChildren();
    if (!label) return;
    const go = label === 'CLIMB!';
    this.countdown.append(pixelText(label, { px: go ? 9 : 16, top: go ? '#fff1a8' : '#ffffff', bottom: go ? '#ff9f2e' : '#7fe8ff', shadow: '#0a1a3a', outline: '#16346a' }));
    this.countdown.classList.remove('pop');
    void this.countdown.offsetWidth;
    this.countdown.classList.add('pop');
  }

  dispose(): void {
    this.el.remove();
  }
}
