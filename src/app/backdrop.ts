import { WORLD_W } from '../sim/types';
import { Renderer } from '../render/renderer';
import { Autopilot } from '../sim/autopilot';
import { DT, NO_INPUT, type InputState } from '../sim/types';
import { World } from '../sim/world';

export function fitCanvas(renderer: Renderer, canvas: HTMLCanvasElement): void {
  const w = window.innerWidth;
  const h = window.innerHeight;
  renderer.resize(w, h, Math.min(window.devicePixelRatio || 1, 3));
  // Keep the logical aspect (320 x viewH): fill the height and centre the column on wide screens,
  // fill the width and centre vertically on very tall ones. Never stretch pixels.
  const aspect = WORLD_W / renderer.viewH;
  let cw = w;
  let ch = w / aspect;
  if (ch > h) {
    ch = h;
    cw = h * aspect;
  }
  canvas.style.width = `${Math.round(cw)}px`;
  canvas.style.height = `${Math.round(ch)}px`;
  canvas.style.left = `${Math.round((w - cw) / 2)}px`;
  canvas.style.top = `${Math.round((h - ch) / 2)}px`;
}

/** Animated menu background: a live World climbed by the sim's Autopilot (no reading pauses), drawn by the real renderer. */
export class Backdrop {
  readonly canvas = document.createElement('canvas');
  private renderer: Renderer;
  private world: World;
  private raf = 0;
  private last = 0;
  private acc = 0;
  private seed = 7;
  private pilotAI = new Autopilot(1, 0);
  private onResize = () => fitCanvas(this.renderer, this.canvas);

  constructor(parent: HTMLElement) {
    this.canvas.className = 'backdrop';
    this.canvas.setAttribute('aria-hidden', 'true');
    parent.prepend(this.canvas);
    this.renderer = new Renderer(this.canvas);
    this.world = new World({ seed: this.seed });
    window.addEventListener('resize', this.onResize);
    this.onResize();
  }

  start(): void {
    if (this.raf) return;
    this.canvas.hidden = false;
    this.last = performance.now();
    this.onResize();
    const loop = (now: number) => {
      this.raf = requestAnimationFrame(loop);
      this.acc = Math.min(0.1, this.acc + (now - this.last) / 1000);
      this.last = now;
      let steps = 0;
      while (this.acc >= DT && steps++ < 4) {
        this.acc -= DT;
        this.world.step(this.pilot());
      }
      this.renderer.draw({ world: this.world, color: 1, ghosts: [], time: now / 1000, alpha: this.acc / DT, curses: [], fx: [] });
    };
    this.raf = requestAnimationFrame(loop);
  }

  stop(): void {
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.canvas.hidden = true;
  }

  private pilot(): InputState {
    if (this.world.tick().t > 120000) {
      this.seed += 1;
      this.world = new World({ seed: this.seed });
      this.pilotAI = new Autopilot(1, 0);
      return NO_INPUT;
    }
    return this.pilotAI.next(this.world);
  }

  dispose(): void {
    this.stop();
    window.removeEventListener('resize', this.onResize);
    this.canvas.remove();
  }
}
