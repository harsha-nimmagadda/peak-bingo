import { DEFAULT_SETTINGS, type RoundSettings } from '../../bingo/types';
import { parseMatchView } from '../../bingo';
import { BOT_LEVELS, MAX_NAME_LENGTH, MAX_CHAT_LENGTH, codeFromHash, describeNetError, hostGame, joinGame, normalizeCode, shareLink, NetError, type BotLevel, type ChatLine, type GuestSession, type HostSession, type Lobby, type LobbySlot, type MatchStart } from '../../net';
import { PLAYER_COLORS } from '../../render/types';
import type { App } from '../app';
import { handleBigInvite } from './big';
import { GAME_ID } from '../consts';
import { button, confirmDialog, copyText, h, toast } from '../dom';
import { GuestLink, HostLink, seatsFromLobby } from '../link';
import type { PlayResult } from '../play';
import { displayName } from '../prefs';
import { parseSettings, randomSeed } from '../settings';
import { backBar, nameField, seg, toggle } from '../widgets';

const errMsg = (e: unknown): string => (e instanceof NetError ? e.message : e instanceof Error ? e.message : describeNetError('failed'));

export function hostScreen(app: App): HTMLElement {
  const p = app.prefs;
  const status = h('p', { class: 'hint center' });
  const go = button('Create room', () => {
    go.disabled = true;
    status.textContent = 'Opening room...';
    const settings: Record<string, unknown> = { ...DEFAULT_SETTINGS, ...app.prefs.solo, seed: randomSeed() };
    delete settings.bots;
    delete settings.level;
    hostGame(displayName(p).slice(0, MAX_NAME_LENGTH), GAME_ID, { ...parseSettings(settings) })
      .then((session) => {
        const room = new OnlineRoom(app, session, null);
        app.setOnline(room);
        room.showLobby();
      })
      .catch((e: unknown) => {
        go.disabled = false;
        status.textContent = errMsg(e);
      });
  }, 'primary big');
  return h('div', { class: 'page' }, backBar('Host a Room', () => app.home()), h('div', { class: 'panel form' }, nameField(p.name, (v) => ((p.name = v), app.save())), h('p', { class: 'hint', text: 'Up to 6 climbers (people or bots). Share the room code or invite link.' })), go, status);
}

export function joinScreen(app: App, preset?: string): HTMLElement {
  const p = app.prefs;
  const code = h('input', { class: 'text code', attrs: { type: 'text', maxlength: '8', placeholder: 'ROOM CODE', autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false', 'aria-label': 'Room code', value: preset ?? '' } });
  const status = h('p', { class: 'hint center' });
  const go = button('Join', () => {
    const c = normalizeCode(code.value);
    if (!c) {
      status.textContent = 'Room codes have 6 letters or digits.';
      return;
    }
    go.disabled = true;
    status.textContent = 'Connecting...';
    joinGame(c, displayName(p).slice(0, MAX_NAME_LENGTH))
      .then((session) => {
        const room = new OnlineRoom(app, null, session);
        app.setOnline(room);
        room.showLobby();
      })
      .catch((e: unknown) => {
        go.disabled = false;
        status.textContent = errMsg(e);
      });
  }, 'primary big');
  code.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') go.click();
  });
  const el = h('div', { class: 'page' }, backBar('Join a Room', () => app.home()), h('div', { class: 'panel form' }, nameField(p.name, (v) => ((p.name = v), app.save())), h('label', { class: 'field' }, h('span', { class: 'field-label', text: 'Room code' }), code)), go, status);
  if (preset && p.name.trim()) queueMicrotask(() => go.click());
  return el;
}

/** Invite link (#join=CODE): returns true if handled. */
export function handleInvite(app: App): boolean {
  if (handleBigInvite(app)) return true;
  const code = codeFromHash(location.hash);
  if (!code) return false;
  history.replaceState(null, '', location.pathname + location.search);
  app.join(code);
  return true;
}

/** An online room, as host or guest: lobby, then rounds, results, rematch. */
export class OnlineRoom {
  private readonly session: HostSession | GuestSession;
  private lobbyEl: HTMLElement | null = null;
  private chatLog: HTMLElement | null = null;
  private chatLines: ChatLine[] = [];
  private disposed = false;
  private link: HostLink | GuestLink | null = null;

  constructor(
    private app: App,
    private host: HostSession | null,
    private guest: GuestSession | null,
  ) {
    this.session = (host ?? guest)!;
    this.session.onChat = (line) => {
      this.chatLines.push(line);
      if (this.chatLines.length > 60) this.chatLines.shift();
      this.renderChat();
    };
    this.session.onLobby = () => this.renderLobby();
    if (host) {
      host.onGuestLeft = (slot) => toast(`${host.lobby.slots[slot]?.name || 'A player'} disconnected`);
    }
    if (guest) {
      guest.onMatchStart = (s) => this.guestStart(s);
      guest.onReturnToLobby = () => this.showLobby();
      guest.onClosed = (reason) => {
        if (this.disposed) return;
        this.app.home();
        toast(reason || 'Disconnected', 4000);
      };
    }
  }

  private get myId(): number {
    return this.guest ? this.guest.myId : 0;
  }
  private get lobby(): Lobby {
    return this.session.lobby;
  }
  private get settings(): RoundSettings {
    return parseSettings(this.lobby.settings);
  }

  // ---- lobby --------------------------------------------------------------------------------

  showLobby(): void {
    this.closeLink();
    this.lobbyEl = h('div', { class: 'page lobby' });
    this.app.go(this.lobbyEl);
    this.renderLobby();
  }

  private closeLink(): void {
    this.link?.close();
    this.link = null;
  }

  private canStart(): { ok: boolean; why: string } {
    const filled = this.lobby.slots.filter((s) => s.kind !== 'empty');
    if (filled.length < 2) return { ok: false, why: 'Invite a friend or add a bot to start.' };
    if (filled.some((s) => s.kind === 'guest' && !s.ready)) return { ok: false, why: 'Waiting for everyone to be ready...' };
    return { ok: true, why: '' };
  }

  private setSettings(patch: Partial<RoundSettings>): void {
    this.host?.setSettings({ ...this.settings, ...patch });
  }

  private renderLobby(): void {
    const el = this.lobbyEl;
    if (!el || !el.isConnected) return;
    const l = this.lobby;
    const st = this.settings;
    const ro = !this.host;
    const link = shareLink(l.code, location);
    const head = h(
      'header',
      { class: 'bar lobby-head' },
      h('div', { class: 'room' }, h('span', { class: 'field-label', text: 'Room code' }), h('div', { class: 'room-code', text: l.code, attrs: { 'aria-label': `Room code ${l.code.split('').join(' ')}` } })),
      h('div', { class: 'row' }, button('Copy invite', () => void copyText(link).then((ok) => (toast(ok ? 'Invite link copied!' : link), undefined)), 'small gold'), button('Leave', () => void this.leave(), 'small')),
    );
    const settings = h(
      'div',
      { class: 'panel form' },
      h('h2', { text: ro ? 'Round (host sets)' : 'Round' }),
      seg('Mode', [{ v: 'lockout', label: 'Lockout' }, { v: 'race', label: 'Race' }], st.mode, (v) => this.setSettings({ mode: v }), ro),
      seg('Length', [3, 5, 8].map((n) => ({ v: n, label: `${n} min` })), st.minutes, (v) => this.setSettings({ minutes: v }), ro),
      seg('Lines to win', [{ v: 1, label: '1' }, { v: 2, label: '2' }], st.lines, (v) => this.setSettings({ lines: v as 1 | 2 }), ro),
      toggle('Curses', st.curses, (v) => this.setSettings({ curses: v }), ro),
      h('div', { class: 'row between' }, h('span', { class: 'dim', text: `Mountain #${st.seed.toString(36).toUpperCase()}` }), this.host ? button('Reroll', () => this.setSettings({ seed: randomSeed() }), 'small') : null),
    );
    const filled = l.slots.filter((s) => s.kind !== 'empty');
    const players = h('div', { class: 'panel' }, h('h2', { text: `Climbers (${filled.length}/6)` }), h('div', { class: 'slots' }, ...l.slots.map((s) => this.slotCard(s, filled.indexOf(s)))));
    const chat = this.chatPanel();
    const ok = this.canStart();
    let actions: HTMLElement;
    if (this.host) {
      const start = button('Start climb', () => this.hostStart(), 'primary big');
      start.disabled = !ok.ok;
      actions = h('div', { class: 'lobby-actions' }, ok.why ? h('p', { class: 'hint', text: ok.why }) : null, start);
    } else {
      const me = l.slots[this.myId];
      const ready = !!me?.ready;
      actions = h('div', { class: 'lobby-actions' }, h('p', { class: 'hint', text: ready ? 'Waiting for the host to start...' : 'Press ready when you are set.' }), button(ready ? 'Not ready' : "I'm ready", () => this.guest?.setReady(!ready), ready ? 'big' : 'primary big'));
    }
    el.replaceChildren(head, h('div', { class: 'lobby-grid' }, h('div', { class: 'col' }, settings, players), chat), actions);
    this.renderChat();
  }

  private chatPanel(): HTMLElement {
    const log = h('div', { class: 'chat-log', attrs: { role: 'log', 'aria-live': 'polite' } });
    this.chatLog = log;
    const input = h('input', { class: 'text', attrs: { type: 'text', maxlength: String(MAX_CHAT_LENGTH), placeholder: 'Message', autocomplete: 'off', enterkeyhint: 'send', 'aria-label': 'Chat message' } });
    const form = h('form', { class: 'chat-form' }, input, h('button', { class: 'btn small', text: 'Send', attrs: { type: 'submit' } }));
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const t = input.value.trim();
      if (t) this.session.sendChat(t);
      input.value = '';
    });
    return h('div', { class: 'panel chat' }, h('h2', { text: 'Chat' }), log, form);
  }

  private renderChat(): void {
    const log = this.chatLog;
    if (!log) return;
    log.replaceChildren(...this.chatLines.map((c) => h('div', { class: `chat-line${c.from === null ? ' sys' : ''}` }, c.from === null ? null : h('b', { text: `${c.name}: ` }), c.text)));
    log.scrollTop = log.scrollHeight;
  }

  private slotCard(s: LobbySlot, seat: number): HTMLElement {
    const col = seat >= 0 ? PLAYER_COLORS[seat % 6][0] : '#4a5a7a';
    const card = h('div', { class: `slot ${s.kind}${s.id === this.myId ? ' me' : ''}`, style: { '--pc': col } });
    const tags: HTMLElement[] = [];
    if (s.kind === 'host') tags.push(h('span', { class: 'tag', text: 'Host' }));
    if (s.kind === 'bot') tags.push(h('span', { class: 'tag', text: `Bot ${s.botLevel ?? 'normal'}` }));
    if (s.kind === 'guest') tags.push(h('span', { class: `tag ${s.ready ? 'ok' : 'wait'}`, text: s.ready ? 'Ready' : 'Not ready' }));
    if (s.rtt !== undefined) tags.push(h('span', { class: 'tag dim', text: `${s.rtt} ms` }));
    card.append(h('i', { class: 'dot' }), h('div', { class: 'slot-body' }, h('div', { class: 'slot-name', text: s.kind === 'empty' ? 'Open seat' : s.name + (s.id === this.myId ? ' (you)' : '') }), h('div', { class: 'slot-tags' }, ...tags)));
    const host = this.host;
    if (host && s.id !== 0) {
      const ctl = h('div', { class: 'slot-ctl' });
      if (s.kind === 'empty') ctl.append(button('+ Bot', () => host.setSlot(s.id, 'bot', 'normal'), 'tiny'));
      else if (s.kind === 'bot') {
        const sel = h('select', { class: 'tiny-select', attrs: { 'aria-label': 'Bot level' } }, ...BOT_LEVELS.map((lv) => h('option', { text: lv, attrs: { value: lv } })));
        sel.value = s.botLevel ?? 'normal';
        sel.addEventListener('change', () => host.setSlot(s.id, 'bot', sel.value as BotLevel));
        ctl.append(sel, button('X', () => host.setSlot(s.id, 'empty'), 'tiny'));
      } else if (s.kind === 'guest') ctl.append(button('Kick', () => host.kick(s.id), 'tiny danger'));
      card.append(ctl);
    }
    return card;
  }

  // ---- rounds -------------------------------------------------------------------------------

  private hostStart(): void {
    const host = this.host;
    if (!host || !this.canStart().ok) return;
    this.closeLink();
    const { seats, seatOfSlot } = seatsFromLobby(host.lobby);
    const link = new HostLink(host, this.settings, seats, seatOfSlot);
    this.link = link;
    this.chatLog = null;
    this.app.startPlay(link, (r) => this.hostOver(r), () => void this.leave(true));
  }

  private hostOver(r: PlayResult): void {
    const host = this.host;
    if (!host) return;
    this.app.showResults(
      r,
      [
        { label: 'Rematch', primary: true, onClick: () => this.rematch() },
        { label: 'Lobby', onClick: () => (host.returnToLobby(), this.showLobby()) },
        { label: 'Leave', onClick: () => void this.leave(true) },
      ],
      null,
    );
  }

  private rematch(): void {
    const host = this.host;
    if (!host) return;
    host.returnToLobby();
    host.setSettings({ ...this.settings, seed: randomSeed() });
    if (this.canStart().ok) this.hostStart();
    else {
      this.showLobby();
      toast('Rematch not possible: ' + this.canStart().why);
    }
  }

  private guestStart(start: MatchStart): void {
    const guest = this.guest;
    const view = parseMatchView(start.view);
    if (!guest || !view) return;
    this.closeLink();
    this.chatLog = null;
    const link = new GuestLink(guest, start.seat, view);
    this.link = link;
    this.app.startPlay(
      link,
      (r) => this.app.showResults(r, [{ label: 'Leave room', onClick: () => void this.leave(true) }], null, 'Waiting for the host: rematch or back to the lobby...'),
      () => void this.leave(true),
    );
  }

  async leave(force = false): Promise<void> {
    const yes = force || (await confirmDialog(this.host ? 'Close the room?' : 'Leave the room?', this.host ? 'Everyone in the room will be disconnected.' : null, this.host ? 'Close room' : 'Leave', 'Stay', true));
    if (yes) this.app.home();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.closeLink();
    const s = this.session;
    s.onChat = null;
    s.onLobby = null;
    if (this.host) {
      this.host.onAction = this.host.onGuestLeft = null;
      this.host.close();
    }
    if (this.guest) {
      const g = this.guest;
      g.onMatchStart = g.onView = g.onReturnToLobby = g.onClosed = null;
      g.leave();
    }
  }
}
