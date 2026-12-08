import type { SeatInfo } from '../../bingo/types';
import type { App } from '../app';
import { button, h } from '../dom';
import { displayName, type LevelChoice } from '../prefs';
import { randomSeed } from '../settings';
import { backBar, colorPicker, seg, toggle } from '../widgets';

const BOT_NAMES = ['Pika', 'Frost', 'Yeti', 'Glacia', 'Flint', 'Sherpa', 'Nimbus', 'Boulder'];
const LEVELS = ['easy', 'normal', 'hard'] as const;

export function soloScreen(app: App): HTMLElement {
  const p = app.prefs;
  const s = p.solo;
  const upd = () => app.save();
  const start = () => {
    const seats: SeatInfo[] = [{ seat: 0, name: displayName(p), kind: 'human', color: p.color }];
    const free = [0, 1, 2, 3, 4, 5].filter((c) => c !== p.color);
    for (let i = 0; i < s.bots; i++) {
      const level = s.level === 'mixed' ? LEVELS[i % 3] : s.level;
      seats.push({ seat: i + 1, name: BOT_NAMES[(i * 3 + Math.floor(Math.random() * 3)) % BOT_NAMES.length], kind: 'bot', color: free[i % free.length], botLevel: level });
    }
    // Unique bot names.
    const used = new Set<string>();
    for (const st of seats) {
      while (used.has(st.name)) st.name += '*';
      used.add(st.name);
    }
    app.startLocal({ kind: 'solo', seats, settings: { mode: s.mode, seed: randomSeed(), minutes: s.minutes, curses: s.curses, lines: s.lines } });
  };
  const levels: { v: LevelChoice; label: string }[] = [{ v: 'easy', label: 'Easy' }, { v: 'normal', label: 'Normal' }, { v: 'hard', label: 'Hard' }, { v: 'mixed', label: 'Mixed' }];
  return h(
    'div',
    { class: 'page' },
    backBar('Solo Climb', () => app.home()),
    h(
      'div',
      { class: 'panel form' },
      colorPicker(p.color, (c) => ((p.color = c), upd())),
      seg('Rival bots', [1, 2, 3, 4, 5].map((n) => ({ v: n, label: String(n) })), s.bots, (v) => ((s.bots = v), upd())),
      seg('Bot level', levels, s.level, (v) => ((s.level = v), upd())),
      seg('Mode', [{ v: 'lockout', label: 'Lockout' }, { v: 'race', label: 'Race' }], s.mode, (v) => ((s.mode = v), upd())),
      h('p', { class: 'hint', text: 'Lockout: one shared card, first to a cell owns it. Race: everyone fills their own copy.' }),
      seg('Round length', [3, 5, 8].map((n) => ({ v: n, label: `${n} min` })), s.minutes, (v) => ((s.minutes = v), upd())),
      seg('Lines to win', [{ v: 1, label: '1 line' }, { v: 2, label: '2 lines' }], s.lines, (v) => ((s.lines = v as 1 | 2), upd())),
      toggle('Curses', s.curses, (v) => ((s.curses = v), upd())),
    ),
    button('Start climb', start, 'primary big'),
  );
}
