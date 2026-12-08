import { Synth, type NoiseOpts, type ToneOpts } from './synth';

/** One shared synth for sfx + music (one AudioContext). */
export const synth = new Synth();

let volume = 0.8;
export function setSfxVolume(v: number): void {
  volume = Math.max(0, Math.min(1, v));
}

function tone(o: ToneOpts): void {
  if (volume <= 0) return;
  synth.tone({ ...o, gain: (o.gain ?? 0.2) * volume });
}
function noise(o: NoiseOpts): void {
  if (volume <= 0) return;
  synth.noise({ ...o, gain: (o.gain ?? 0.3) * volume });
}

const NOTE = (n: number): number => 440 * Math.pow(2, (n - 69) / 12);
let lastLand = 0;
let lastTone = 0;

export const sfx = {
  unlock: () => synth.unlock(),
  click: () => tone({ freq: 880, to: 1320, dur: 0.05, type: 'square', gain: 0.08 }),
  back: () => tone({ freq: 660, to: 440, dur: 0.07, type: 'square', gain: 0.08 }),
  error: () => tone({ freq: 160, to: 110, dur: 0.18, type: 'sawtooth', gain: 0.12 }),
  confirm: () => {
    tone({ freq: NOTE(72), dur: 0.08, type: 'square', gain: 0.1 });
    tone({ freq: NOTE(79), dur: 0.14, type: 'square', gain: 0.1, at: 0.07 });
  },
  jump: () => tone({ freq: 260, to: 560, dur: 0.12, type: 'square', gain: 0.07 }),
  land: (airMs: number) => {
    const now = performance.now();
    if (airMs < 220 || now - lastLand < 90) return;
    lastLand = now;
    noise({ dur: 0.08, freq: 500, to: 200, gain: 0.12, q: 0.8 });
  },
  /** Pitch rises with the chain. */
  smash: (chain: number) => {
    const n = 64 + Math.min(chain - 1, 10) * 2;
    noise({ dur: 0.12, freq: 3000, to: 900, gain: 0.25, q: 0.7 });
    tone({ freq: NOTE(n), to: NOTE(n + 5), dur: 0.12, type: 'square', gain: 0.1 });
    if (chain >= 3) tone({ freq: NOTE(n + 12), dur: 0.18, type: 'triangle', gain: 0.12, at: 0.06 });
  },
  bonk: () => {
    tone({ freq: 330, to: 90, dur: 0.14, type: 'square', gain: 0.14 });
    noise({ dur: 0.07, freq: 1200, gain: 0.15 });
  },
  hurt: () => {
    tone({ freq: 400, to: 70, dur: 0.3, type: 'sawtooth', gain: 0.16 });
    noise({ dur: 0.15, freq: 300, gain: 0.2 });
  },
  pickup: () => {
    tone({ freq: NOTE(76), dur: 0.07, type: 'square', gain: 0.09 });
    tone({ freq: NOTE(83), dur: 0.12, type: 'square', gain: 0.09, at: 0.06 });
  },
  curseCast: () => {
    tone({ freq: 220, to: 880, dur: 0.35, type: 'sawtooth', gain: 0.1 });
    tone({ freq: 233, to: 932, dur: 0.35, type: 'sawtooth', gain: 0.06, at: 0.02 });
  },
  curseReceive: () => {
    tone({ freq: 700, to: 90, dur: 0.5, type: 'sawtooth', gain: 0.16 });
    noise({ dur: 0.4, freq: 900, to: 150, gain: 0.18, q: 0.5 });
  },
  /** My claim chime. */
  claim: () => {
    [76, 80, 83, 88].forEach((n, i) => tone({ freq: NOTE(n), dur: 0.16, type: 'square', gain: 0.1, at: i * 0.06 }));
    tone({ freq: NOTE(88), dur: 0.3, type: 'triangle', gain: 0.12, at: 0.24 });
  },
  /** Low blip when a rival claims. */
  rival: () => {
    const now = performance.now();
    if (now - lastTone < 120) return;
    lastTone = now;
    tone({ freq: 196, to: 150, dur: 0.14, type: 'triangle', gain: 0.14 });
  },
  alert: () => {
    for (let i = 0; i < 3; i++) tone({ freq: i % 2 ? 1175 : 880, dur: 0.09, type: 'square', gain: 0.09, at: i * 0.1 });
  },
  line: () => {
    [72, 76, 79, 84].forEach((n, i) => tone({ freq: NOTE(n), dur: 0.12, type: 'square', gain: 0.1, at: i * 0.08 }));
  },
  bingo: () => {
    const seq = [72, 72, 72, 76, 79, 84, 79, 84, 88];
    seq.forEach((n, i) => {
      tone({ freq: NOTE(n), dur: 0.2, type: 'square', gain: 0.11, at: i * 0.11 });
      tone({ freq: NOTE(n - 12), dur: 0.2, type: 'triangle', gain: 0.1, at: i * 0.11 });
    });
    tone({ freq: NOTE(91), dur: 0.7, type: 'triangle', gain: 0.14, at: 1.0 });
  },
  lose: () => {
    [67, 64, 60].forEach((n, i) => tone({ freq: NOTE(n), dur: 0.22, type: 'triangle', gain: 0.12, at: i * 0.16 }));
  },
  beep: () => tone({ freq: 660, dur: 0.12, type: 'square', gain: 0.12 }),
  go: () => {
    tone({ freq: 990, dur: 0.35, type: 'square', gain: 0.13 });
    tone({ freq: 1320, dur: 0.35, type: 'triangle', gain: 0.1, at: 0.02 });
  },
  emote: () => tone({ freq: 1000, to: 1500, dur: 0.06, type: 'sine', gain: 0.1 }),
};
