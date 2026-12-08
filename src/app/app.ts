import type { RoundSettings, SeatInfo } from '../bingo/types';
import { music } from '../audio/music';
import { setSfxVolume, sfx } from '../audio/sfx';
import { Backdrop } from './backdrop';
import { dailyScreen, dailyOutcome } from './screens/daily';
import { howToScreen } from './screens/howto';
import { bigRoomScreen } from './screens/big';
import { hostScreen, joinScreen } from './screens/online';
import { resultsScreen, type ResultButton } from './screens/results';
import { settingsScreen } from './screens/settings';
import { soloScreen } from './screens/solo';
import { titleScreen } from './screens/title';
import { LocalLink } from './link';
import { loadPrefs, savePrefs, type Prefs } from './prefs';
import { PlayScreen, type PlayResult } from './play';
import { dailyKey, dailySeed } from './settings';
import { reducedMotion } from './dom';

export interface LocalRound {
  kind: 'solo' | 'daily';
  seats: SeatInfo[];
  settings: RoundSettings;
}

/** Screen router + shared services (prefs, backdrop, audio volumes). */
export class App {
  readonly prefs: Prefs = loadPrefs();
  private readonly backdrop: Backdrop;
  private play: PlayScreen | null = null;
  private online: { dispose(): void } | null = null;
  private cleanup: (() => void) | null = null;

  constructor(readonly root: HTMLElement) {
    this.backdrop = new Backdrop(document.body);
    this.applyAudio();
    music.start();
    document.body.addEventListener('click', (e) => {
      const t = e.target;
      if (t instanceof HTMLElement && t.closest('button.btn')) sfx.click();
    });
  }

  save(): void {
    savePrefs(this.prefs);
  }

  applyAudio(): void {
    setSfxVolume(this.prefs.sfx);
    music.setVolume(this.prefs.music);
  }

  /** Show a menu screen over the animated backdrop. */
  go(el: HTMLElement, cleanup?: () => void): void {
    this.teardown();
    el.classList.add('screen');
    if (reducedMotion()) el.classList.add('still');
    this.root.replaceChildren(el);
    this.cleanup = cleanup ?? null;
    this.backdrop.start();
    music.setCalm(true);
    window.scrollTo(0, 0);
  }

  private teardown(): void {
    this.play?.dispose();
    this.play = null;
    this.cleanup?.();
    this.cleanup = null;
  }

  /** Leave any online room and show the title. */
  home(): void {
    this.leaveOnline();
    this.go(titleScreen(this));
  }

  leaveOnline(): void {
    this.online?.dispose();
    this.online = null;
  }

  setOnline(room: { dispose(): void }): void {
    this.leaveOnline();
    this.online = room;
  }

  solo(): void {
    this.go(soloScreen(this));
  }
  daily(): void {
    this.go(dailyScreen(this));
  }
  howTo(): void {
    this.go(howToScreen(this));
  }
  settings(): void {
    this.go(settingsScreen(this));
  }
  host(): void {
    this.go(hostScreen(this));
  }
  bigRoom(): void {
    this.go(bigRoomScreen(this));
  }
  join(code?: string): void {
    this.go(joinScreen(this, code));
  }

  /** Start the countdown+round on a link. The caller decides what happens on over / quit. */
  startPlay(link: LocalLink | import('./link').RoundLink, onOver: (r: PlayResult) => void, onQuit: () => void): void {
    this.teardown();
    this.backdrop.stop();
    this.play = new PlayScreen({ root: this.root, link, prefs: this.prefs, onOver, onQuit });
  }

  /** Solo / Daily rounds: a local MatchHost. */
  startLocal(round: LocalRound): void {
    const link = new LocalLink(round.settings, round.seats, 0);
    this.startPlay(
      link,
      (r) => {
        link.close();
        this.localResults(round, r);
      },
      () => {
        link.close();
        this.home();
      },
    );
  }

  private localResults(round: LocalRound, r: PlayResult): void {
    const buttons: ResultButton[] = [];
    let extra: HTMLElement | null = null;
    if (round.kind === 'daily') {
      extra = dailyOutcome(r, dailyKey());
      buttons.push({ label: 'Try again', primary: true, onClick: () => this.startLocal({ ...round, settings: { ...round.settings, seed: dailySeed() } }) });
    } else {
      buttons.push({ label: 'Rematch', primary: true, onClick: () => this.startLocal({ ...round, settings: { ...round.settings, seed: 1 + Math.floor(Math.random() * 2147483000) } }) });
      buttons.push({ label: 'Setup', onClick: () => this.solo() });
    }
    buttons.push({ label: 'Title', onClick: () => this.home() });
    this.showResults(r, buttons, extra);
  }

  showResults(r: PlayResult, buttons: ResultButton[], extra: HTMLElement | null, note?: string): void {
    this.teardown();
    this.go(resultsScreen(r, buttons, extra, note));
  }
}
