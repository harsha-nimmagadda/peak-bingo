import { readStore, writeStore } from '../../core/storage';
import { FREE_CELL } from '../../bingo/types';
import type { App } from '../app';
import { button, copyText, h, toast } from '../dom';
import type { PlayResult } from '../play';
import { displayName } from '../prefs';
import { dailyKey, dailySeed } from '../settings';
import { doneCells, cellsOf } from '../stats';
import { backBar } from '../widgets';

interface Day {
  score: number;
  cells: number;
  lines: number;
  floor: number;
}
export interface DailyStore {
  days: Record<string, Day>;
  streak: number;
  lastDate: string;
}

const KEY = 'pb.daily.v1';

export function readDaily(): DailyStore {
  const d: DailyStore = { days: {}, streak: 0, lastDate: '' };
  try {
    const raw: unknown = JSON.parse(readStore(KEY) ?? 'null');
    if (typeof raw === 'object' && raw !== null) {
      const r = raw as Partial<DailyStore>;
      if (r.days && typeof r.days === 'object') d.days = r.days;
      if (typeof r.streak === 'number') d.streak = r.streak;
      if (typeof r.lastDate === 'string') d.lastDate = r.lastDate;
    }
  } catch {
    /* fresh */
  }
  return d;
}

const dayBefore = (key: string): string => {
  const t = new Date(`${key}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() - 1);
  return dailyKey(t);
};

export const dailyScore = (cells: number, lines: number, floor: number, lineAtMs: number | null, totalMs: number): number =>
  cells * 100 + lines * 500 + floor * 10 + (lines > 0 && lineAtMs !== null ? Math.round(Math.max(0, totalMs - lineAtMs) / 1000) * 5 : 0);

/** Save the result, update best + streak, and return a result panel with a share button. */
export function dailyOutcome(r: PlayResult, key: string): HTMLElement {
  const v = r.view;
  const cells = cellsOf(v, r.me);
  const lines = v.lines[r.me] ?? 0;
  const floor = v.bests[r.me] ?? 0;
  const score = dailyScore(cells, lines, floor, r.lineAtMs, v.settings.minutes * 60000);
  const store = readDaily();
  const prev = store.days[key];
  const newBest = !prev || score > prev.score;
  if (newBest) store.days[key] = { score, cells, lines, floor };
  if (store.lastDate !== key) {
    store.streak = store.lastDate === dayBefore(key) ? store.streak + 1 : 1;
    store.lastDate = key;
  }
  const keys = Object.keys(store.days).sort();
  while (keys.length > 60) delete store.days[keys.shift() as string];
  writeStore(KEY, JSON.stringify(store));

  const done = doneCells(v, r.me);
  let grid = '';
  for (let row = 0; row < 5; row++) {
    for (let c = 0; c < 5; c++) {
      const i = row * 5 + c;
      grid += i === FREE_CELL ? '⭐' : done[i] ? '🟩' : '⬜';
    }
    grid += '\n';
  }
  const text = `Peak Bingo Daily ${key}\n${grid}Score ${score} · ${lines} line${lines === 1 ? '' : 's'} · floor ${floor}`;
  return h(
    'div',
    { class: 'panel daily-out' },
    h('div', { class: 'big-score', text: `${score}` }),
    h('div', { class: 'dim center', text: newBest ? (prev ? 'New best for today!' : 'Score') : `Today's best: ${prev?.score ?? score}` }),
    h('div', { class: 'dim center', text: `Streak: ${store.streak} day${store.streak === 1 ? '' : 's'}` }),
    h('pre', { class: 'share', text: grid.trimEnd() }),
    button('Copy result', () => void copyText(text).then((ok) => toast(ok ? 'Result copied!' : 'Could not copy')), 'gold'),
  );
}

export function dailyScreen(app: App): HTMLElement {
  const key = dailyKey();
  const store = readDaily();
  const today = store.days[key];
  const best = Math.max(0, ...Object.values(store.days).map((d) => d.score));
  const start = () =>
    app.startLocal({
      kind: 'daily',
      seats: [{ seat: 0, name: displayName(app.prefs), kind: 'human', color: app.prefs.color }],
      settings: { mode: 'race', seed: dailySeed(), minutes: 5, curses: false, lines: 1 },
    });
  return h(
    'div',
    { class: 'page' },
    backBar('Daily Peak', () => app.home()),
    h(
      'div',
      { class: 'panel form' },
      h('h2', { text: key }),
      h('p', { text: 'Everyone climbs the same mountain today. Race card, 5 minutes, no bots, no curses.' }),
      h('div', { class: 'stats' }, stat('Today', today ? String(today.score) : '-'), stat('Best ever', best ? String(best) : '-'), stat('Streak', `${store.lastDate === key || store.lastDate === dayBefore(key) ? store.streak : 0}`)),
      h('p', { class: 'hint', text: 'Score = cells x100 + lines x500 + best floor x10, plus a time bonus for finishing a line.' }),
    ),
    button(today ? 'Climb again' : 'Climb today', start, 'primary big'),
  );
}

const stat = (k: string, v: string): HTMLElement => h('div', { class: 'stat' }, h('div', { class: 'stat-v', text: v }), h('div', { class: 'stat-k', text: k }));
