import { startTicker } from './ticker';
import type { FeedItem, MatchView } from '../bingo/types';
import { music } from '../audio/music';
import { sfx } from '../audio/sfx';
import { Renderer } from '../render/renderer';
import { PLAYER_COLORS, type FxRequest, type Ghost } from '../render/types';
import { InputRecorder } from '../sim/replay';
import { DT, NO_INPUT, type PickupKind, type SimEvent, type TickInfo } from '../sim/types';
import { World } from '../sim/world';
import { fitCanvas } from './backdrop';
import { createProgress, type Progress } from './bingo';
import { CURSE_KINDS, CURSE_NAMES, EMOTES, GOLD } from './consts';
import { confirmDialog, h, isTouchDevice } from './dom';
import { Hud } from './hud';
import { Input } from './input';
import type { RoundLink } from './link';
import type { Prefs } from './prefs';
import { didWin, isBig, isDq, linesOf, nearCells, teamOf, winnerNames } from './stats';

export interface PlayResult {
  view: MatchView;
  me: number;
  /** Elapsed round time (ms) when my first line completed, or null. */
  lineAtMs: number | null;
}

export interface PlayOpts {
  root: HTMLElement;
  link: RoundLink;
  prefs: Prefs;
  onOver(r: PlayResult): void;
  onQuit(): void;
}

const MAX_STEPS = 5;
const PICKUP_TEXT: Record<PickupKind, [string, string]> = {
  berry: ['+BERRY', '#ff6a8a'],
  pepper: ['HOT!', '#ff8a3a'],
  gem: ['+GEM', '#7fe8ff'],
  curse: ['CURSE!', '#c58aff'],
};

/** The round: fixed-step sim, renderer, HUD, input, and the glue to the match link. */
export class PlayScreen {
  private readonly canvas = h('canvas', { class: 'game-canvas' });
  private readonly wrap = h('div', { class: 'play' });
  private readonly renderer: Renderer;
  private readonly world: World;
  private readonly progress: Progress;
  private readonly input: Input;
  private readonly hud: Hud;
  private readonly link: RoundLink;
  private readonly me: number;
  private readonly fx: FxRequest[] = [];
  private raf = 0;
  private last = 0;
  private acc = 0;
  private disposed = false;
  /** Keeps the link (host logic) running while the tab is hidden and rAF is paused. */
  private readonly stopTicker = startTicker(() => {
    if (!this.disposed && document.hidden) this.link.update(performance.now());
  });
  private view: MatchView;
  private tick: TickInfo;
  private near = new Set<number>();
  private lastFeedId = -1;
  private seeded = false;
  private phaseSeen: MatchView['phase'] | null = null;
  private goUntil = 0;
  private cdShown = 4;
  private overAt = 0;
  private overFired = false;
  private cheering = false;
  private lastAltAt = 0;
  private sentFloor = -1;
  private sentBest = -1;
  private lineAtMs: number | null = null;
  private lastBiome = -1;
  private menuOpen = false;
  private onResize = () => fitCanvas(this.renderer, this.canvas);

  private touchUi = false;
  /** Big rooms: every sim input is recorded and streamed to the host for replay verification. */
  private readonly recorder: InputRecorder | null;
  private lastLogAt = 0;
  private dqShown = false;

  constructor(private readonly o: PlayOpts) {
    this.link = o.link;
    this.me = o.link.seat;
    this.recorder = o.link.verify ? new InputRecorder() : null;
    this.view = o.link.view!;
    this.world = new World({ seed: this.view.settings.seed });
    this.tick = this.world.tick();
    this.progress = createProgress(this.view.card);
    this.renderer = new Renderer(this.canvas);
    const touch = o.prefs.touch === 'on' || (o.prefs.touch === 'auto' && isTouchDevice());
    this.touchUi = touch;
    o.root.replaceChildren(this.wrap);
    this.wrap.append(this.canvas);
    this.hud = new Hud(this.wrap, { onEmote: (n) => this.emote(n), onMenu: () => void this.menu(), onCurse: () => this.useCurse() }, touch);
    this.input = new Input(
      this.wrap,
      {
        onCurse: () => this.useCurse(),
        onCard: () => this.hud.toggleCard(),
        onEmote: (n) => this.emote(n),
        onEmoteWheel: () => this.hud.toggleWheel(),
        onMenu: () => void this.menu(),
      },
      touch,
    );
    window.addEventListener('resize', this.onResize);
    this.onResize();
    o.link.onView((v) => this.processView(v));
    this.processView(this.view);
    music.setCalm(false);
    music.setBiome(0);
    this.last = performance.now();
    this.raf = requestAnimationFrame((t) => this.frame(t));
  }

  // ---- view handling ------------------------------------------------------------------------

  private colorOf(seat: number | null): string | null {
    if (seat === null) return null;
    const s = this.view.seats[seat];
    return s ? (PLAYER_COLORS[s.color] ?? PLAYER_COLORS[0])[0] : null;
  }

  private processView(v: MatchView): void {
    this.view = v;
    if (!this.seeded) {
      // Baseline: nothing in the feed before we attached counts as news (and no old curses apply).
      this.seeded = true;
      for (const it of v.feed) this.lastFeedId = Math.max(this.lastFeedId, it.id);
    } else {
      for (const it of v.feed) {
        if (it.id <= this.lastFeedId) continue;
        this.lastFeedId = it.id;
        this.onFeed(it);
      }
    }
    if (linesOf(v, this.me) > 0 && this.lineAtMs === null && v.phase !== 'countdown') {
      this.lineAtMs = Math.max(0, v.settings.minutes * 60000 - this.displayMs(performance.now()));
    }
    if (v.phase === 'play') {
      const near = nearCells(v, this.me);
      let fresh = false;
      for (const c of near) if (!this.near.has(c)) fresh = true;
      this.near = near;
      if (fresh) {
        this.hud.showBanner('BINGO ALERT - 1 away!', 3200, 'alert');
        sfx.alert();
      }
    } else this.near = new Set();
    if (!this.dqShown && isDq(v, this.me)) {
      this.dqShown = true;
      this.hud.showBanner('DISQUALIFIED - replay check failed', 8000, 'lose');
      this.hud.setDq(true);
      sfx.error();
    }
  }

  private onFeed(it: FeedItem): void {
    const me = this.me;
    const col = this.colorOf(it.seat);
    switch (it.kind) {
      case 'claim':
        if (it.seat === me) this.myClaim(it.text);
        else {
          if (this.view.settings.mode === 'lockout') sfx.rival();
          this.hud.pushFeed(it.text, col, 'claim');
        }
        break;
      case 'curse':
        if (it.target === me && it.curse) {
          this.world.applyCurse(it.curse);
          this.recorder?.curse(it.curse);
          sfx.curseReceive();
          this.fx.push({ k: 'flash', color: 'rgba(160,70,255,0.35)' }, { k: 'shake', power: 2 });
          this.hud.showBanner(`CURSED: ${CURSE_NAMES[it.curse].toUpperCase()}!`, 2600, 'curse');
        }
        this.hud.pushFeed(it.text, col, 'curse');
        break;
      case 'emote':
        if (it.emote !== undefined && it.seat !== null) {
          // Big rooms: emotes are for teammates only (and yourself).
          if (isBig(this.view) && it.seat !== me && (this.view.settings.mode !== 'teams' || teamOf(this.view, it.seat) !== teamOf(this.view, me))) break;
          this.hud.emoteBubble(it.seat, it.emote);
          if (it.seat !== me) sfx.emote();
          this.hud.pushFeed(`${this.view.seats[it.seat]?.name ?? '?'} ${EMOTES[it.emote] ?? ''}`, col, 'emote');
        }
        break;
      case 'line':
        sfx.line();
        this.hud.pushFeed(it.text, col, 'line');
        if (it.seat === me) this.hud.showBanner('LINE!', 1800, 'line');
        break;
      default:
        this.hud.pushFeed(it.text, col);
    }
  }

  private myClaim(text: string): void {
    sfx.claim();
    this.fx.push({ k: 'flash', color: 'rgba(255,214,90,0.35)' }, { k: 'burst', x: this.world.player.x, y: this.world.player.y + 12, color: GOLD, n: 24 }, { k: 'text', x: this.world.player.x, y: this.world.player.y + 40, text: 'CLAIMED!', color: GOLD });
    this.hud.pushFeed(text, GOLD, 'mine');
    this.hud.showBanner('CELL CLAIMED!', 1400, 'claim');
  }

  private displayMs(now: number): number {
    return Math.max(0, this.view.msLeft - (now - this.link.viewAt));
  }

  // ---- actions ------------------------------------------------------------------------------

  private useCurse(): void {
    if (this.view.phase !== 'play' || !this.view.settings.curses || this.menuOpen) return;
    if (!this.world.useCurseCharge()) {
      sfx.error();
      return;
    }
    const kind = CURSE_KINDS[Math.floor(Math.random() * CURSE_KINDS.length)];
    this.link.send({ a: 'curse', kind });
    sfx.curseCast();
    this.fx.push({ k: 'flash', color: 'rgba(160,70,255,0.25)' });
    this.hud.pushFeed(`You cast ${CURSE_NAMES[kind]} at the leader!`, '#c58aff', 'curse');
  }

  private emote(n: number): void {
    if (this.view.phase === 'countdown') return;
    this.link.send({ a: 'emote', e: n });
    sfx.emote();
  }

  private async menu(): Promise<void> {
    if (this.menuOpen || this.disposed) return;
    if (this.hud.cardOpen) {
      this.hud.toggleCard(false);
      return;
    }
    this.menuOpen = true;
    this.input.enabled = false;
    const over = this.view.phase === 'over';
    const yes = await confirmDialog(over ? 'Leave results?' : 'Leave the round?', over ? null : 'The round keeps going without you.', 'Leave', 'Keep climbing', true);
    this.menuOpen = false;
    this.input.enabled = true;
    if (yes && !this.disposed) this.o.onQuit();
  }

  // ---- loop ---------------------------------------------------------------------------------

  private frame(now: number): void {
    if (this.disposed) return;
    this.raf = requestAnimationFrame((t) => this.frame(t));
    this.acc += Math.min(0.1, (now - this.last) / 1000);
    this.last = now;
    this.input.poll();
    this.link.update(now);
    const v = this.view;
    this.phaseFlow(v, now);

    let steps = 0;
    while (this.acc >= DT && steps < MAX_STEPS) {
      this.acc -= DT;
      steps++;
      this.stepOnce(v.phase === 'play');
    }
    if (this.acc >= DT) this.acc = 0;

    if (v.phase === 'play') this.reportAltitude(now);
    if (this.recorder && now - this.lastLogAt >= 2000 && v.phase !== 'over') {
      this.lastLogAt = now;
      this.sendLog();
    }
    const biome = this.world.floorInfo(this.tick.floor).biome;
    if (biome !== this.lastBiome) {
      this.lastBiome = biome;
      music.setBiome(biome);
    }

    const ghosts = this.ghostsFor(v);
    const curseReady = this.world.hasCurseCharge && v.settings.curses && v.phase === 'play';
    this.input.setCurseReady(curseReady);
    this.renderer.draw({
      world: this.world,
      color: v.seats[this.me]?.color ?? 0,
      ghosts,
      time: now / 1000,
      alpha: this.acc / DT,
      curses: this.world.player.curses,
      fx: this.fx.splice(0),
      // Touch controls cover roughly the bottom 130 CSS px: keep the climber above them.
      bottomInset: this.touchUi ? (130 * this.renderer.viewH) / Math.max(1, this.canvas.clientHeight) : 0,
    });
    this.hud.update({ view: v, me: this.me, msLeft: this.displayMs(now), floor: this.tick.floor, best: this.tick.best, biome, progress: this.progress, near: this.near, curseReady, curseText: null }, now);
  }

  /** Small rooms: everyone. Big rooms: the top 5 plus the 4 nearest by floor. */
  private ghostsFor(v: MatchView): Ghost[] {
    const mk = (i: number): Ghost => ({ seat: i, name: v.seats[i]!.name, color: v.seats[i]!.color, floor: v.floors[i] ?? 0 });
    if (!isBig(v)) return v.seats.flatMap((_, i) => (i === this.me ? [] : [mk(i)]));
    const others = v.seats.map((_, i) => i).filter((i) => i !== this.me);
    const byFloor = others.slice().sort((a, b) => (v.floors[b] ?? 0) - (v.floors[a] ?? 0));
    const pick = new Set(byFloor.slice(0, 5));
    const mine = this.tick.floor;
    const near = others.filter((i) => !pick.has(i)).sort((a, b) => Math.abs((v.floors[a] ?? 0) - mine) - Math.abs((v.floors[b] ?? 0) - mine));
    for (const i of near.slice(0, 4)) pick.add(i);
    return [...pick].map(mk);
  }

  private phaseFlow(v: MatchView, now: number): void {
    if (v.phase === 'countdown') {
      const n = Math.max(1, Math.ceil(this.displayMs(now) / 1000));
      if (n !== this.cdShown) {
        this.cdShown = n;
        sfx.beep();
      }
      this.hud.setCountdown(String(Math.min(n, 3)));
    } else if (v.phase === 'play') {
      if (this.phaseSeen === 'countdown') {
        this.goUntil = now + 900;
        sfx.go();
        this.hud.setCountdown('CLIMB!');
      }
      if (this.goUntil && now > this.goUntil) {
        this.goUntil = 0;
        this.hud.setCountdown(null);
      }
    } else if (v.phase === 'over') {
      this.hud.setCountdown(null);
      if (!this.overAt) {
        this.overAt = now;
        const won = didWin(v, this.me);
        this.cheering = won;
        if (won) this.world.setCheer(true);
        if (won) sfx.bingo();
        else sfx.lose();
        this.fx.push({ k: 'flash', color: won ? 'rgba(255,230,120,0.5)' : 'rgba(120,160,255,0.25)' });
        this.hud.showBanner(won ? 'YOU WIN!' : `${winnerNames(v)} WINS!`, 2400, won ? 'win' : 'lose');
      }
      if (!this.overFired && now - this.overAt >= 2500) {
        this.overFired = true;
        this.o.onOver({ view: v, me: this.me, lineAtMs: this.lineAtMs });
      }
    }
    this.phaseSeen = v.phase;
  }

  private stepOnce(playing: boolean): void {
    const inp = playing && !this.cheering && !this.menuOpen ? this.input.read() : NO_INPUT;
    this.recorder?.record(inp);
    const events = this.world.step(inp);
    this.tick = this.world.tick();
    if (!playing) return;
    for (const e of events) {
      this.progress.onEvent(e);
      this.simFx(e);
    }
    this.progress.onTick(this.tick);
    for (const cell of this.progress.newlyCompleted()) {
      const mode = this.view.settings.mode;
      const owner = mode === 'lockout' || mode === 'teams' ? this.view.owners[cell] : null;
      if (owner !== null && owner !== undefined && (mode === 'teams' || owner !== this.me)) continue;
      if (this.recorder) {
        this.sendLog();
        this.link.send({ a: 'done', cell, tick: this.recorder.tick });
      } else this.link.send({ a: 'done', cell });
    }
  }

  private sendLog(): void {
    const seg = this.recorder?.flush();
    if (seg) this.link.send({ a: 'log', from: seg.from, data: seg.data, curses: seg.curses });
  }

  private reportAltitude(now: number): void {
    if (now - this.lastAltAt < 250) return;
    if (this.tick.floor === this.sentFloor && this.tick.best === this.sentBest) return;
    this.lastAltAt = now;
    this.sentFloor = this.tick.floor;
    this.sentBest = this.tick.best;
    this.link.send({ a: 'alt', floor: this.tick.floor, best: this.tick.best });
  }

  private simFx(e: SimEvent): void {
    const p = this.world.player;
    const fx = this.fx;
    switch (e.k) {
      case 'jump':
        sfx.jump();
        break;
      case 'land':
        sfx.land(e.airMs);
        break;
      case 'smash':
        sfx.smash(e.chain);
        fx.push({ k: 'burst', x: p.x, y: p.y + 24, color: e.cell === 'ice' ? '#bfefff' : '#d8e4ee', n: 8 + e.chain * 2 });
        if (e.chain >= 2) fx.push({ k: 'text', x: p.x, y: p.y + 40, text: `CHAIN x${e.chain}!`, color: e.chain >= 5 ? '#ff9f2e' : GOLD });
        if (e.chain >= 3) fx.push({ k: 'shake', power: Math.min(3, 1 + Math.floor(e.chain / 3)) });
        break;
      case 'hurt':
        sfx.hurt();
        fx.push({ k: 'shake', power: 4 }, { k: 'flash', color: 'rgba(255,70,70,0.35)' }, { k: 'burst', x: p.x, y: p.y + 10, color: '#ff6a5a', n: 10 });
        break;
      case 'enemyBonk':
        sfx.bonk();
        fx.push({ k: 'burst', x: p.x + p.facing * 12, y: p.y + 10, color: GOLD, n: 12 }, { k: 'text', x: p.x, y: p.y + 36, text: 'BONK!', color: '#ffffff' }, { k: 'shake', power: 1 });
        break;
      case 'icicleBreak':
        if (e.how === 'swing') {
          sfx.bonk();
          fx.push({ k: 'burst', x: p.x + p.facing * 12, y: p.y + 14, color: '#bfefff', n: 10 }, { k: 'text', x: p.x, y: p.y + 36, text: 'SHATTER!', color: '#bfefff' });
        }
        break;
      case 'pickup': {
        sfx.pickup();
        const [text, color] = PICKUP_TEXT[e.kind];
        fx.push({ k: 'burst', x: p.x, y: p.y + 12, color, n: 12 }, { k: 'text', x: p.x, y: p.y + 34, text, color });
        if (e.kind === 'curse' && this.view.settings.curses) this.hud.showBanner('CURSE SCROLL! Press C / tap CURSE', 2400, 'curse');
        break;
      }
      case 'camp':
        sfx.confirm();
        fx.push({ k: 'text', x: p.x, y: p.y + 40, text: `CAMP ${e.floor}`, color: '#ffffff' });
        this.hud.pushFeed(`Reached camp ${e.floor}`, '#7fe8ff');
        break;
      case 'summit':
        sfx.claim();
        fx.push({ k: 'flash', color: 'rgba(255,255,255,0.5)' }, { k: 'text', x: p.x, y: p.y + 40, text: 'SUMMIT!', color: GOLD });
        this.hud.showBanner('SUMMIT!', 2400, 'win');
        break;
      case 'wallBonk':
        fx.push({ k: 'shake', power: 1 });
        break;
      case 'newBest':
        if (e.floor % 5 === 0) fx.push({ k: 'text', x: p.x, y: p.y + 40, text: `FLOOR ${e.floor}`, color: '#ffffff' });
        break;
      default:
        break;
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    this.stopTicker();
    window.removeEventListener('resize', this.onResize);
    this.input.dispose();
    this.hud.dispose();
    this.link.onView(() => undefined);
    this.wrap.remove();
  }
}
