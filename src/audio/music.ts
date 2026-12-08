import { synth } from './sfx';

/** Light procedural chiptune loop. Chord progressions of 4 bars x 16 sixteenth-notes, tempo rises with the biome. */
const NOTE = (n: number): number => 440 * Math.pow(2, (n - 69) / 12);

// Roots (MIDI) per bar for each progression (A minor feel / bright major feel).
const PROGS: { roots: number[]; minor: boolean[] }[] = [
  { roots: [57, 53, 48, 55], minor: [true, false, false, false] }, // Am F C G
  { roots: [48, 55, 57, 53], minor: [false, false, true, false] }, // C G Am F
  { roots: [53, 48, 55, 57], minor: [false, false, false, true] }, // F C G Am
];
// Lead patterns: scale offsets from chord root (pentatonic-ish), -99 = rest.
const LEADS: number[][] = [
  [12, -99, 16, -99, 19, -99, 16, -99, 12, -99, 7, -99, 12, 14, 16, -99],
  [19, -99, -99, 16, 19, -99, 24, -99, 21, -99, 19, -99, 16, -99, 14, -99],
  [-99, 12, 14, 16, -99, 19, -99, 16, 14, -99, 12, -99, 7, -99, 9, -99],
];

class Music {
  private vol = 0.5;
  private playing = false;
  private timer: number | null = null;
  private nextMs = 0;
  private step = 0;
  private bar = 0;
  private prog = 0;
  private biome = 0;
  private lead = 0;
  private calm = false;

  setVolume(v: number): void {
    this.vol = Math.max(0, Math.min(1, v));
  }
  /** Menus play a slow, quiet version. */
  setCalm(on: boolean): void {
    this.calm = on;
  }
  setBiome(b: number): void {
    this.biome = Math.max(0, Math.min(4, b));
  }

  start(): void {
    if (this.playing) return;
    this.playing = true;
    this.nextMs = performance.now() + 100;
    this.timer = window.setInterval(() => this.pump(), 90);
  }
  stop(): void {
    this.playing = false;
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
  }

  private pump(): void {
    if (!synth.ready || this.vol <= 0) {
      this.nextMs = Math.max(this.nextMs, performance.now());
      return;
    }
    const now = performance.now();
    if (this.nextMs < now - 400) this.nextMs = now;
    while (this.nextMs < now + 260) {
      this.playStep(Math.max(0, (this.nextMs - now) / 1000));
      const bpm = this.calm ? 84 : 104 + this.biome * 9;
      this.nextMs += 60000 / bpm / 4;
      if (++this.step >= 16) {
        this.step = 0;
        if (++this.bar >= 4) {
          this.bar = 0;
          this.prog = (this.prog + 1) % PROGS.length;
          this.lead = (this.lead + 1) % LEADS.length;
        }
      }
    }
  }

  private playStep(at: number): void {
    const p = PROGS[this.prog];
    const root = p.roots[this.bar];
    const minor = p.minor[this.bar];
    const g = this.vol * (this.calm ? 0.5 : 1);
    const s = this.step;
    // Bass: on beats, with an off-beat pickup.
    if (s % 4 === 0) synth.tone({ freq: NOTE(root - 12), dur: 0.2, type: 'triangle', gain: 0.16 * g, at });
    else if (s % 8 === 6) synth.tone({ freq: NOTE(root - 12 + 7), dur: 0.1, type: 'triangle', gain: 0.1 * g, at });
    // Arpeggio.
    const arp = [0, minor ? 3 : 4, 7, 12][s % 4];
    synth.tone({ freq: NOTE(root + 12 + arp), dur: 0.09, type: 'square', gain: 0.035 * g, at });
    // Lead (skipped in calm mode every other bar for breathing room).
    const l = LEADS[this.lead][s];
    if (l !== -99 && !(this.calm && this.bar % 2)) {
      const off = minor && (l % 12 === 4 || l % 12 === 16 % 12) ? l - 1 : l;
      synth.tone({ freq: NOTE(root + 12 + off), dur: 0.16, type: 'square', gain: 0.05 * g, at, attack: 0.01 });
    }
    // Hat.
    if (!this.calm && s % 2 === 0) synth.noise({ dur: 0.03, freq: 7000, gain: 0.03 * g, at, q: 2 });
    if (!this.calm && this.biome >= 2 && s % 8 === 4) synth.noise({ dur: 0.08, freq: 1800, to: 900, gain: 0.07 * g, at });
  }
}

export const music = new Music();
