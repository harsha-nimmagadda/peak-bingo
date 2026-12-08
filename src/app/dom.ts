export type Child = Node | string | null | undefined | false;

interface Props {
  class?: string;
  text?: string;
  attrs?: Record<string, string>;
  on?: Record<string, EventListener>;
  style?: Record<string, string>;
}

/** Tiny DOM builder. Text is always inserted with textContent / text nodes (never innerHTML). */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props?: Props | null, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (props) {
    if (props.class) el.className = props.class;
    if (props.text !== undefined) el.textContent = props.text;
    if (props.attrs) for (const [k, v] of Object.entries(props.attrs)) el.setAttribute(k, v);
    if (props.style) for (const [k, v] of Object.entries(props.style)) el.style.setProperty(k, v);
    if (props.on) for (const [k, fn] of Object.entries(props.on)) el.addEventListener(k, fn);
  }
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    el.append(typeof c === 'string' ? document.createTextNode(c) : c);
  }
  return el;
}

export function button(label: string, onClick: () => void, cls = ''): HTMLButtonElement {
  return h('button', { class: `btn ${cls}`.trim(), text: label, attrs: { type: 'button' }, on: { click: () => onClick() } });
}

let toastHost: HTMLElement | null = null;

/** Short message at the bottom-centre of the screen (menus). */
export function toast(text: string, ms = 2400): void {
  if (!toastHost || !document.body.contains(toastHost)) {
    toastHost = h('div', { class: 'toasts', attrs: { 'aria-live': 'polite' } });
    document.body.append(toastHost);
  }
  const el = h('div', { class: 'toast', text });
  toastHost.append(el);
  while (toastHost.childElementCount > 3) toastHost.firstElementChild?.remove();
  setTimeout(() => {
    el.classList.add('out');
    setTimeout(() => el.remove(), 300);
  }, ms);
}

/** Modal confirm. Resolves true on OK. */
export function confirmDialog(title: string, text: string | null, ok = 'OK', cancel = 'Cancel', danger = false): Promise<boolean> {
  return new Promise((resolve) => {
    const done = (v: boolean) => {
      overlay.remove();
      window.removeEventListener('keydown', onKey, true);
      resolve(v);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        done(false);
      }
    };
    const overlay = h(
      'div',
      { class: 'modal', attrs: { role: 'dialog', 'aria-modal': 'true' } },
      h(
        'div',
        { class: 'panel modal-box' },
        h('h2', { text: title }),
        text ? h('p', { text }) : null,
        h('div', { class: 'row end' }, button(cancel, () => done(false)), button(ok, () => done(true), danger ? 'danger' : 'primary')),
      ),
    );
    window.addEventListener('keydown', onKey, true);
    document.body.append(overlay);
    overlay.querySelector<HTMLButtonElement>('.btn.primary, .btn.danger')?.focus();
  });
}

export function copyText(text: string): Promise<boolean> {
  return navigator.clipboard
    ? navigator.clipboard.writeText(text).then(
        () => true,
        () => false,
      )
    : Promise.resolve(false);
}

export const isTouchDevice = (): boolean => typeof window !== 'undefined' && ('ontouchstart' in window || navigator.maxTouchPoints > 0) && window.matchMedia('(pointer: coarse)').matches;

export const reducedMotion = (): boolean => typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
