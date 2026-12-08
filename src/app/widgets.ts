import { PLAYER_COLORS } from '../render/types';
import { COLOR_NAMES } from './consts';
import { button, h } from './dom';

/** Segmented choice buttons. */
export function seg<T extends string | number>(label: string, options: { v: T; label: string }[], value: T, onChange: (v: T) => void, disabled = false): HTMLElement {
  const row = h('div', { class: 'seg', attrs: { role: 'radiogroup', 'aria-label': label } });
  const btns = options.map((o) => {
    const b = h('button', { class: `segbtn${o.v === value ? ' on' : ''}`, text: o.label, attrs: { type: 'button', role: 'radio', 'aria-checked': String(o.v === value) } });
    b.disabled = disabled;
    b.addEventListener('click', () => {
      btns.forEach((x, i) => {
        x.classList.toggle('on', options[i].v === o.v);
        x.setAttribute('aria-checked', String(options[i].v === o.v));
      });
      onChange(o.v);
    });
    return b;
  });
  row.append(...btns);
  return h('div', { class: 'field' }, h('span', { class: 'field-label', text: label }), row);
}

export function colorPicker(value: number, onChange: (c: number) => void): HTMLElement {
  const row = h('div', { class: 'swatches', attrs: { role: 'radiogroup', 'aria-label': 'Parka colour' } });
  const btns = PLAYER_COLORS.map((c, i) => {
    const b = h('button', { class: `swatch${i === value ? ' on' : ''}`, attrs: { type: 'button', role: 'radio', 'aria-label': COLOR_NAMES[i], 'aria-checked': String(i === value) }, style: { '--pc': c[0], '--pd': c[1] } });
    b.addEventListener('click', () => {
      btns.forEach((x, j) => x.classList.toggle('on', j === i));
      onChange(i);
    });
    return b;
  });
  row.append(...btns);
  return h('div', { class: 'field' }, h('span', { class: 'field-label', text: 'Parka colour' }), row);
}

export function nameField(value: string, onChange: (v: string) => void): HTMLElement {
  const input = h('input', { class: 'text', attrs: { type: 'text', maxlength: '20', placeholder: 'Climber', value, autocomplete: 'off', 'aria-label': 'Your name' } });
  input.addEventListener('input', () => onChange(input.value));
  return h('label', { class: 'field' }, h('span', { class: 'field-label', text: 'Name' }), input);
}

export function backBar(title: string, onBack: () => void): HTMLElement {
  return h('header', { class: 'bar' }, button('◀ Back', onBack, 'small'), h('h1', { class: 'bar-title', text: title }));
}

export function toggle(label: string, value: boolean, onChange: (v: boolean) => void, disabled = false): HTMLElement {
  return seg<string>(label, [{ v: 'on', label: 'On' }, { v: 'off', label: 'Off' }], value ? 'on' : 'off', (v) => onChange(v === 'on'), disabled);
}
