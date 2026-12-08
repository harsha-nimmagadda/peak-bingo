import { NO_INPUT, type InputState } from '../sim/types';
import { h } from './dom';

export interface InputHandlers {
  onCurse(): void;
  onCard(): void;
  onEmote(n: number): void;
  onEmoteWheel(): void;
  onMenu(): void;
}

const LEFT = ['ArrowLeft', 'KeyA'];
const RIGHT = ['ArrowRight', 'KeyD'];
const JUMP = ['Space', 'KeyZ', 'ArrowUp', 'KeyW'];
const SWING = ['KeyX', 'KeyJ'];
const DOWN = ['ArrowDown', 'KeyS'];
const CURSE = ['KeyC', 'KeyK'];
const GAME_KEYS = new Set([...LEFT, ...RIGHT, ...JUMP, ...SWING, ...DOWN, ...CURSE, 'Tab', 'KeyE']);

const typing = (t: EventTarget | null): boolean => t instanceof HTMLElement && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT');

/** Keyboard + gamepad + touch controls merged into one InputState. */
export class Input {
  private keys = new Set<string>();
  private pad: InputState = { ...NO_INPUT };
  private padPrev = { curse: false, card: false };
  private touch = { left: false, right: false, jump: false, swing: false, down: false };
  readonly touchEl: HTMLElement | null;
  private curseBtn: HTMLElement | null = null;
  private disposers: (() => void)[] = [];
  enabled = true;

  constructor(
    parent: HTMLElement,
    private hd: InputHandlers,
    showTouch: boolean,
  ) {
    const kd = (e: KeyboardEvent) => {
      if (typing(e.target)) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (GAME_KEYS.has(e.code)) e.preventDefault();
      if (e.repeat) return;
      this.keys.add(e.code);
      if (CURSE.includes(e.code) && this.enabled) hd.onCurse();
      else if (e.code === 'Tab') hd.onCard();
      else if (e.code === 'KeyE') hd.onEmoteWheel();
      else if (e.code === 'Escape') hd.onMenu();
      else if (/^Digit[1-8]$/.test(e.code)) hd.onEmote(Number(e.code.slice(5)) - 1);
    };
    const ku = (e: KeyboardEvent) => this.keys.delete(e.code);
    const blur = () => {
      this.keys.clear();
      this.touch = { left: false, right: false, jump: false, swing: false, down: false };
    };
    window.addEventListener('keydown', kd);
    window.addEventListener('keyup', ku);
    window.addEventListener('blur', blur);
    this.disposers.push(() => {
      window.removeEventListener('keydown', kd);
      window.removeEventListener('keyup', ku);
      window.removeEventListener('blur', blur);
    });
    this.touchEl = showTouch ? this.buildTouch(parent) : null;
  }

  setCurseReady(on: boolean): void {
    this.curseBtn?.classList.toggle('ready', on);
  }

  private hold(el: HTMLElement, key: 'jump' | 'swing'): void {
    const set = (v: boolean, e: PointerEvent) => {
      this.touch[key] = v;
      el.classList.toggle('down', v);
      e.preventDefault();
    };
    el.addEventListener('pointerdown', (e) => {
      el.setPointerCapture(e.pointerId);
      set(true, e);
    });
    for (const t of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) el.addEventListener(t, (e) => set(false, e));
  }

  private buildTouch(parent: HTMLElement): HTMLElement {
    const left = h('div', { class: 'tbtn dir', text: '◀', attrs: { 'aria-label': 'Move left' } });
    const right = h('div', { class: 'tbtn dir', text: '▶', attrs: { 'aria-label': 'Move right' } });
    const pad = h('div', { class: 'tpad' }, left, right);
    const updateDir = (e: PointerEvent) => {
      const r = pad.getBoundingClientRect();
      const x = (e.clientX - r.left) / r.width;
      this.touch.left = x < 0.5;
      this.touch.right = x >= 0.5;
      left.classList.toggle('down', this.touch.left);
      right.classList.toggle('down', this.touch.right);
      e.preventDefault();
    };
    const clearDir = (e: PointerEvent) => {
      this.touch.left = this.touch.right = false;
      left.classList.remove('down');
      right.classList.remove('down');
      e.preventDefault();
    };
    pad.addEventListener('pointerdown', (e) => {
      pad.setPointerCapture(e.pointerId);
      updateDir(e);
    });
    pad.addEventListener('pointermove', (e) => {
      if (pad.hasPointerCapture(e.pointerId)) updateDir(e);
    });
    for (const t of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) pad.addEventListener(t, clearDir);

    const jump = h('div', { class: 'tbtn jump', text: 'JUMP' });
    const axe = h('div', { class: 'tbtn axe', text: 'AXE' });
    const curse = h('div', { class: 'tbtn curse', text: 'CURSE' });
    this.curseBtn = curse;
    this.hold(jump, 'jump');
    this.hold(axe, 'swing');
    curse.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      curse.classList.add('down');
      if (this.enabled) this.hd.onCurse();
    });
    for (const t of ['pointerup', 'pointercancel'] as const) curse.addEventListener(t, () => curse.classList.remove('down'));
    const el = h('div', { class: 'touch' }, pad, h('div', { class: 'tact' }, curse, axe, jump));
    el.addEventListener('contextmenu', (e) => e.preventDefault());
    parent.append(el);
    return el;
  }

  /** Poll the gamepad once per frame (edge events for curse / card). */
  poll(): void {
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    let gp: Gamepad | null = null;
    for (const p of pads) if (p && p.connected) gp = p;
    if (!gp) {
      this.pad = { ...NO_INPUT };
      return;
    }
    const b = (i: number) => !!gp.buttons[i]?.pressed;
    const ax = gp.axes[0] ?? 0;
    const ay = gp.axes[1] ?? 0;
    this.pad = {
      left: ax < -0.35 || b(14),
      right: ax > 0.35 || b(15),
      jump: b(0) || b(1) || b(12),
      swing: b(2) || b(5),
      down: ay > 0.6 || b(13),
    };
    const curse = b(3);
    const card = b(8);
    if (curse && !this.padPrev.curse && this.enabled) this.hd.onCurse();
    if (card && !this.padPrev.card) this.hd.onCard();
    this.padPrev = { curse, card };
  }

  /** Current merged state. Flip curse swapping is handled by the sim. */
  read(): InputState {
    if (!this.enabled) return { ...NO_INPUT };
    const k = this.keys;
    const any = (codes: string[]) => codes.some((c) => k.has(c));
    const t = this.touch;
    const p = this.pad;
    return {
      left: any(LEFT) || t.left || p.left,
      right: any(RIGHT) || t.right || p.right,
      jump: any(JUMP) || t.jump || p.jump,
      swing: any(SWING) || t.swing || p.swing,
      down: any(DOWN) || t.down || p.down,
    };
  }

  dispose(): void {
    for (const d of this.disposers) d();
    this.touchEl?.remove();
  }
}
