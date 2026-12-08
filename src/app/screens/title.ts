import { button, h } from '../dom';
import type { App } from '../app';
import { logo } from '../pixel';
import { readDaily } from './daily';
import { dailyKey } from '../settings';

export function titleScreen(app: App): HTMLElement {
  const d = readDaily();
  const today = d.days[dailyKey()];
  const dailyLabel = today ? `Daily Peak · best ${today.score}` : d.streak > 0 ? `Daily Peak · ${d.streak} day streak` : 'Daily Peak';
  const menu = h(
    'nav',
    { class: 'menu', attrs: { 'aria-label': 'Main menu' } },
    button('Solo Climb', () => app.solo(), 'primary big'),
    button(dailyLabel, () => app.daily(), 'big gold'),
    h('div', { class: 'row2' }, button('Host Room', () => app.host(), 'big'), button('Join Room', () => app.join(), 'big')),
    button('Big Room (up to 100)', () => app.bigRoom(), 'big'),
    h('div', { class: 'row2' }, button('How to Play', () => app.howTo()), button('Settings', () => app.settings())),
  );
  const el = h('div', { class: 'title' }, logo(8), h('p', { class: 'tag', text: 'Climb. Smash. Claim. Bingo!' }), menu, h('p', { class: 'foot dim', text: 'Race up Mt. Bingo with friends or bots' }));
  return el;
}
