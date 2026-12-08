import type { App } from '../app';
import { h } from '../dom';
import { sfx } from '../../audio/sfx';
import type { TouchPref } from '../prefs';
import { backBar, colorPicker, nameField, seg } from '../widgets';

function slider(label: string, value: number, onInput: (v: number) => void, onDone: () => void): HTMLElement {
  const input = h('input', { class: 'range', attrs: { type: 'range', min: '0', max: '100', value: String(Math.round(value * 100)), 'aria-label': label } });
  input.addEventListener('input', () => onInput(Number(input.value) / 100));
  input.addEventListener('change', onDone);
  return h('label', { class: 'field' }, h('span', { class: 'field-label', text: label }), input);
}

export function settingsScreen(app: App): HTMLElement {
  const p = app.prefs;
  return h(
    'div',
    { class: 'page' },
    backBar('Settings', () => app.home()),
    h(
      'div',
      { class: 'panel form' },
      nameField(p.name, (v) => ((p.name = v), app.save())),
      colorPicker(p.color, (c) => ((p.color = c), app.save())),
      slider('Sound effects', p.sfx, (v) => ((p.sfx = v), app.applyAudio()), () => (app.save(), sfx.claim())),
      slider('Music', p.music, (v) => ((p.music = v), app.applyAudio()), () => app.save()),
      seg<TouchPref>('Touch controls', [{ v: 'auto', label: 'Auto' }, { v: 'on', label: 'Always' }, { v: 'off', label: 'Never' }], p.touch, (v) => ((p.touch = v), app.save())),
    ),
  );
}
