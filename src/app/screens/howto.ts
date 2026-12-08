import { iconDataUrl } from '../../render/icons';
import type { App } from '../app';
import { h } from '../dom';
import { backBar } from '../widgets';

const row = (icon: string, title: string, text: string): HTMLElement =>
  h('div', { class: 'how-row' }, h('img', { class: 'how-ic', attrs: { src: iconDataUrl(icon, 48), alt: '', width: '48', height: '48' } }), h('div', {}, h('h3', { text: title }), h('p', { text })));

export function howToScreen(app: App): HTMLElement {
  app.prefs.seenHowTo = true;
  app.save();
  return h(
    'div',
    { class: 'page' },
    backBar('How to Play', () => app.home()),
    h(
      'div',
      { class: 'panel how' },
      row('flag', 'Climb Mt. Bingo', 'Everyone climbs the same 100-floor mountain. You never die: hits just knock you back. Falling only loses height.'),
      row('ice', 'Smash from below', 'Bump your head on ice and slush from underneath to break through. Smash quickly to build a chain.'),
      row('star', 'Fill the card', 'Each bingo cell is a challenge with a progress bar. Complete it to claim it. Open the card with Tab or by tapping it.'),
      row('axe', 'Lockout or Race', 'Lockout: one shared card, the first climber to finish a cell owns it. Race: everyone fills their own copy. Get a full line to win.'),
      row('curse', 'Curses', 'Grab a curse scroll (camps have one) and cast it to hit the leader with fog, slick boots, flipped controls or heavy legs.'),
      row('bird', 'Watch out', 'Frostmites, gale gulls, snowrollers and falling icicles. Swing your axe to bonk them.'),
      h(
        'div',
        { class: 'keys' },
        h('h3', { text: 'Controls' }),
        h('p', { text: 'Move: arrows or A/D · Jump: Space, Z, W or Up · Axe: X or J · Curse: C or K · Drop through cloud: Down or S' }),
        h('p', { text: 'Card: Tab · Emotes: 1-8 or E · Menu: Esc · Gamepad: stick/d-pad, A jump, X axe, Y curse, Back card' }),
        h('p', { text: 'Touch: pad bottom-left, JUMP / AXE / CURSE bottom-right.' }),
      ),
    ),
  );
}
