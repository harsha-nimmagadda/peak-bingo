import type { MatchView, SeatInfo } from '../../bingo/types';
import { MAX_SEATS } from '../../bingo/types';
import { hostMesh, joinMesh } from '../../mesh';
import type { MeshChat, MeshHost, MeshPlayer, MeshStats } from '../../mesh/api';
import { PLAYER_COLORS } from '../../render/types';
import type { App } from '../app';
import { BigGuestLink, BigHostLink, viewOfRound } from '../biglink';
import {
  buildSeats,
  cleanName,
  DEFAULT_BIG,
  evenTeams,
  lockoutAllowed,
  makeInvite,
  MAX_BOTS,
  parseBigState,
  parseInvite,
  parseJoin,
  PRESENCE_MS,
  PRESENCE_TTL_MS,
  shuffleTeams,
  smallestTeam,
  teamCounts,
  type BigLobby,
  type BigSettings,
  type Invite,
  type LobbyPlayer,
} from '../big/proto';
import { CardView } from '../card';
import { COLOR_NAMES } from '../consts';
import { button, confirmDialog, copyText, h, toast } from '../dom';
import { Leaderboard } from '../leaderboard';
import type { PlayResult } from '../play';
import { displayName } from '../prefs';
import { randomSeed } from '../settings';
import { fmtTime, rankSeats, rankTeams, teamName } from '../stats';
import { backBar, nameField, seg, toggle } from '../widgets';

const errMsg = (e: unknown): string => (e instanceof Error ? e.message : 'Could not open the mesh');
const teamColor = (t: number): string => (PLAYER_COLORS[t] ?? PLAYER_COLORS[0])[0];

// ---- create / join screen ------------------------------------------------------------------------

export function bigRoomScreen(app: App, preset?: Invite): HTMLElement {
  const p = app.prefs;
  // First-time visitors arriving by invite get a generated name so they join in one tap (editable later in Settings).
  if (preset && !p.name.trim()) {
    p.name = `Climber${100 + Math.floor(Math.random() * 900)}`;
    app.save();
  }
  let includePw = false;
  const status = h('p', { class: 'hint center' });
  const pwNew = h('input', { class: 'text', attrs: { type: 'text', maxlength: '40', placeholder: 'Optional password (private room)', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Room password' } });
  const create = button('Create big room', () => {
    create.disabled = true;
    status.textContent = 'Opening the mesh...';
    const pw = pwNew.value.trim();
    hostMesh(displayName(p), pw ? { password: pw } : {})
      .then((mesh) => {
        const room = new BigRoom(app, mesh, null, displayName(p), pw || null, includePw && !!pw);
        app.setOnline(room);
        room.showLobby();
      })
      .catch((e: unknown) => {
        create.disabled = false;
        status.textContent = errMsg(e);
      });
  }, 'primary big');
  const link = h('input', { class: 'text', attrs: { type: 'text', placeholder: 'Paste invite link or room id', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Invite link or room id', value: preset ? `#big=${preset.room}` : '' } });
  const pwJoin = h('input', { class: 'text', attrs: { type: 'text', maxlength: '40', placeholder: 'Password (if the room is private)', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Room password', value: preset?.pw ?? '' } });
  const join = button('Join big room', () => {
    const inv = parseInvite(link.value);
    if (!inv) {
      status.textContent = 'That does not look like a big-room link or id.';
      return;
    }
    join.disabled = true;
    status.textContent = 'Looking for the room...';
    const pw = pwJoin.value.trim() || inv.pw || '';
    joinMesh(inv.room, displayName(p), pw ? { password: pw } : {})
      .then((mesh) => {
        const room = new BigRoom(app, null, mesh, displayName(p), pw || null, false);
        app.setOnline(room);
        room.showLobby();
      })
      .catch((e: unknown) => {
        join.disabled = false;
        status.textContent = errMsg(e);
      });
  }, 'primary big');
  link.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') join.click();
  });
  const el = h(
    'div',
    { class: 'page' },
    backBar('Big Room', () => app.home()),
    h('div', { class: 'panel form' }, nameField(p.name, (v) => ((p.name = v), app.save())), h('p', { class: 'hint', text: 'Up to 100 climbers over a peer-to-peer mesh. No server: people find each other through public trackers.' })),
    h('div', { class: 'panel form' }, h('h2', { text: 'Create' }), pwNew, toggle('Include password in invite link', false, (v) => (includePw = v)), create),
    h('div', { class: 'panel form' }, h('h2', { text: 'Join' }), link, pwJoin, join),
    status,
  );
  if (preset) queueMicrotask(() => join.click());
  return el;
}

/** Invite link (#big=ROOM[&k=PW]): returns true if handled. */
export function handleBigInvite(app: App): boolean {
  if (!/(^|[#&])big=/.test(location.hash)) return false;
  const inv = parseInvite(location.hash);
  history.replaceState(null, '', location.pathname + location.search);
  if (!inv) return false;
  app.go(bigRoomScreen(app, inv));
  return true;
}

// ---- spectator view ------------------------------------------------------------------------------

class Spectate {
  readonly el: HTMLElement;
  private readonly lb = new Leaderboard();
  private readonly card = new CardView(true);
  private readonly timer = h('div', { class: 'hud-timer', text: '0:00' });
  private readonly who = h('p', { class: 'hint center' });
  private view: MatchView | null = null;
  private at = 0;
  private tm = 0;

  constructor(onLeave: () => void) {
    this.card.el.classList.add('static');
    this.el = h(
      'div',
      { class: 'page spectate' },
      h('header', { class: 'bar lobby-head' }, h('h1', { class: 'bar-title', text: 'Spectating' }), h('div', { class: 'row' }, this.timer, button('Leave', onLeave, 'small'))),
      h('p', { class: 'hint center', text: 'A round is running. You will join the next one from the lobby.' }),
      h('div', { class: 'lobby-grid' }, h('div', { class: 'panel' }, this.lb.el), h('div', { class: 'panel' }, this.who, this.card.el)),
    );
    this.tm = window.setInterval(() => this.tick(), 250);
  }

  private tick(): void {
    const v = this.view;
    if (!v) return;
    this.timer.textContent = v.phase === 'over' ? 'OVER' : fmtTime(v.msLeft - (performance.now() - this.at));
  }

  update(v: MatchView): void {
    this.view = v;
    this.at = performance.now();
    const teams = v.settings.mode === 'teams';
    let leader = rankSeats(v)[0] ?? 0;
    if (teams) {
      const t = rankTeams(v)[0] ?? 0;
      leader = rankSeats(v, v.seats.map((_, i) => i).filter((i) => v.seats[i]!.team === t))[0] ?? leader;
      this.who.textContent = `${teamName(t)} (leading)`;
    } else this.who.textContent = `${v.seats[leader]?.name ?? ''} (leading)`;
    this.lb.update(v, -1, 12);
    this.card.update({ view: v, me: leader, progress: null, near: new Set() });
    this.tick();
  }

  dispose(): void {
    clearInterval(this.tm);
  }
}

// ---- the room ------------------------------------------------------------------------------------

interface PlayerRec {
  name: string;
  team: number;
  seen: number;
}

type Mode = 'lobby' | 'play' | 'spectate' | 'results';

/** A big room as host (mesh = MeshHost) or player (MeshPlayer): lobby, rounds, spectating, results. */
export class BigRoom {
  private readonly hostMesh: MeshHost | null;
  private readonly guestMesh: MeshPlayer | null;
  private readonly myId: string;
  private readonly roomId: string;
  private disposed = false;
  private mode: Mode = 'lobby';
  private round = 0;
  private link: BigHostLink | BigGuestLink | null = null;
  private spectate: Spectate | null = null;
  private timers: number[] = [];
  private chat: MeshChat[] = [];
  private stats: MeshStats | null = null;
  private heardState = false;
  // host
  private readonly players = new Map<string, PlayerRec>();
  private settings: BigSettings = { ...DEFAULT_BIG, seed: randomSeed() };
  private flushTimer = 0;
  private settingsSig = '';
  // guest
  private lobby: BigLobby | null = null;
  private cache: { round: number; rev: number; seats: SeatInfo[]; ids: string[] } | null = null;
  // lobby DOM
  private refs: { settings: HTMLElement; players: HTMLElement; count: HTMLElement; actions: HTMLElement; chat: HTMLElement; stats: HTMLElement } | null = null;

  constructor(
    private readonly app: App,
    host: MeshHost | null,
    guest: MeshPlayer | null,
    name: string,
    private readonly password: string | null,
    private readonly pwInLink: boolean,
  ) {
    this.hostMesh = host;
    this.guestMesh = guest;
    const m = (host ?? guest)!;
    this.myId = m.authorId;
    this.roomId = m.roomId;
    m.onChat = (c) => {
      this.chat.push(c);
      if (this.chat.length > 80) this.chat.shift();
      this.renderChat();
    };
    m.onStats = (s) => {
      this.stats = s;
      this.renderStats();
    };
    if (host) {
      this.players.set(this.myId, { name, team: 0, seen: Date.now() });
      host.onAction = (id, raw) => {
        const n = parseJoin(raw);
        if (n !== null) this.onJoin(id, n);
      };
      this.timers.push(window.setInterval(() => this.hostTick(), 3000));
    }
    if (guest) {
      guest.onState = (raw) => this.onState(raw);
      guest.onLost = (why) => {
        if (this.disposed) return;
        this.app.home();
        toast(`Lost the room: ${why}`, 4000);
      };
      const hello = () => guest.send({ a: 'join', name: cleanName(name) });
      hello();
      this.timers.push(window.setInterval(hello, PRESENCE_MS));
      this.timers.push(
        window.setTimeout(() => {
          if (!this.heardState && !this.disposed) toast('Still looking for the room... check the link and password.', 5000);
        }, 15000),
      );
    }
  }

  private get mesh(): MeshHost | MeshPlayer {
    return (this.hostMesh ?? this.guestMesh)!;
  }

  // ---- roster / settings ---------------------------------------------------------------------

  private roster(): LobbyPlayer[] {
    if (this.hostMesh) return [...this.players].map(([id, p]) => ({ id, name: p.name, team: p.team }));
    return this.lobby?.players ?? [];
  }
  private cfg(): BigSettings {
    return this.hostMesh ? this.settings : (this.lobby?.settings ?? DEFAULT_BIG);
  }

  private onJoin(id: string, name: string): void {
    const p = this.players.get(id);
    if (p) {
      p.seen = Date.now();
      if (p.name !== name) {
        p.name = name;
        this.dirty();
      }
      return;
    }
    if (this.players.size >= MAX_SEATS) return;
    this.players.set(id, { name, team: smallestTeam(teamCounts([...this.players.values()], this.settings.teams)), seen: Date.now() });
    this.dirty();
  }

  private hostTick(): void {
    if (this.mode === 'lobby') {
      const now = Date.now();
      for (const [id, p] of this.players) if (id !== this.myId && now - p.seen > PRESENCE_TTL_MS) this.players.delete(id);
      this.flush();
    }
  }

  private dirty(): void {
    if (!this.hostMesh || this.flushTimer) return;
    this.flushTimer = window.setTimeout(() => {
      this.flushTimer = 0;
      if (this.mode === 'lobby') this.flush();
    }, 250);
  }

  private flush(urgent = false): void {
    const s = this.settings;
    const total = this.players.size + s.bots;
    if (s.mode === 'lockout' && !lockoutAllowed(total)) s.mode = 'race';
    s.bots = Math.min(s.bots, MAX_SEATS - this.players.size);
    for (const p of this.players.values()) if (p.team >= s.teams) p.team = 0;
    this.hostMesh?.publish(this.lobbyState(), urgent);
    this.refresh();
  }

  private lobbyState(): BigLobby {
    return { t: 'lobby', round: this.round, host: this.myId, settings: this.settings, players: this.roster() };
  }

  private change(patch: Partial<BigSettings>): void {
    if (!this.hostMesh) return;
    const was = this.settings.mode;
    Object.assign(this.settings, patch);
    if (this.settings.mode === 'teams' && (was !== 'teams' || patch.teams !== undefined)) evenTeams([...this.players.values()], this.settings.teams);
    this.flush(true);
  }

  // ---- lobby screen ----------------------------------------------------------------------------

  showLobby(): void {
    this.closeLink();
    this.mode = 'lobby';
    const settings = h('div', { class: 'panel form' });
    const players = h('div', { class: 'plist', attrs: { role: 'list' } });
    const count = h('h2');
    const actions = h('div', { class: 'lobby-actions' });
    const chatLog = h('div', { class: 'chat-log', attrs: { role: 'log', 'aria-live': 'polite' } });
    const input = h('input', { class: 'text', attrs: { type: 'text', maxlength: '200', placeholder: 'Message', autocomplete: 'off', enterkeyhint: 'send', 'aria-label': 'Chat message' } });
    const form = h('form', { class: 'chat-form' }, input, h('button', { class: 'btn small', text: 'Send', attrs: { type: 'submit' } }));
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const t = input.value.trim();
      if (t) this.mesh.sendChat(t);
      input.value = '';
    });
    const stats = h('p', { class: 'hint center mesh-stats' });
    const invite = makeInvite(this.roomId, this.pwInLink ? this.password : null, location);
    const head = h(
      'header',
      { class: 'bar lobby-head' },
      h('div', { class: 'room' }, h('span', { class: 'field-label', text: this.password ? 'Room id (private)' : 'Room id' }), h('div', { class: 'room-code room-id', text: this.roomId })),
      h('div', { class: 'row' }, this.hostMesh ? button('Copy invite', () => void copyText(invite).then((ok) => toast(ok ? 'Invite link copied!' : invite)), 'small gold') : null, button('Leave', () => void this.leave(), 'small')),
    );
    const el = h('div', { class: 'page lobby' }, head, h('div', { class: 'lobby-grid' }, h('div', { class: 'col' }, settings, h('div', { class: 'panel' }, count, players)), h('div', { class: 'panel chat' }, h('h2', { text: 'Chat' }), chatLog, form)), actions, stats);
    this.refs = { settings, players, count, actions, chat: chatLog, stats };
    this.settingsSig = '';
    this.app.go(el);
    this.refresh();
    this.renderChat();
    this.renderStats();
    if (this.hostMesh) this.hostMesh.publish(this.lobbyState(), true);
  }

  private refresh(): void {
    const r = this.refs;
    if (!r || this.mode !== 'lobby') return;
    const s = this.cfg();
    const roster = this.roster();
    const total = roster.length + s.bots;
    const sig = JSON.stringify(s) + (lockoutAllowed(total) ? 'L' : 'N') + (this.hostMesh ? 'h' : 'g');
    if (sig !== this.settingsSig) {
      this.settingsSig = sig;
      this.renderSettings(r.settings, s, total);
    }
    r.count.textContent = `Climbers (${roster.length}${s.bots ? ` + ${s.bots} bots` : ''})`;
    this.renderPlayers(r.players, roster, s);
    this.renderActions(r.actions, roster, s, total);
  }

  private renderSettings(el: HTMLElement, s: BigSettings, total: number): void {
    const ro = !this.hostMesh;
    const modes: { v: BigSettings['mode']; label: string }[] = [{ v: 'race', label: 'Race' }, { v: 'teams', label: 'Teams' }];
    if (lockoutAllowed(total)) modes.push({ v: 'lockout', label: 'Lockout' });
    const kids: (HTMLElement | null)[] = [
      h('h2', { text: ro ? 'Round (host sets)' : 'Round' }),
      seg('Mode', modes, s.mode, (v) => this.change({ mode: v }), ro),
      s.mode === 'teams' ? seg('Teams', [2, 3, 4, 5, 6].map((n) => ({ v: n, label: String(n) })), s.teams, (v) => this.change({ teams: v }), ro) : null,
      seg('Length', [2, 3, 5, 8, 10].map((n) => ({ v: n, label: `${n} min` })), s.minutes, (v) => this.change({ minutes: v }), ro),
      seg('Lines to win', [{ v: 1, label: '1' }, { v: 2, label: '2' }], s.lines, (v) => this.change({ lines: v as 1 | 2 }), ro),
      toggle('Curses', s.curses, (v) => this.change({ curses: v }), ro),
    ];
    if (this.hostMesh) {
      const out = h('span', { class: 'dim', text: String(s.bots) });
      const range = h('input', { class: 'range', attrs: { type: 'range', min: '0', max: String(MAX_BOTS), step: '1', value: String(s.bots), 'aria-label': 'Bots' } });
      range.addEventListener('input', () => (out.textContent = range.value));
      range.addEventListener('change', () => this.change({ bots: Number(range.value) }));
      kids.push(h('div', { class: 'field' }, h('span', { class: 'field-label', text: 'Add bots (0-20)' }), h('div', { class: 'row' }, range, out)));
      kids.push(
        h(
          'div',
          { class: 'row between' },
          h('span', { class: 'dim', text: `Mountain #${s.seed.toString(36).toUpperCase()}` }),
          h('div', { class: 'row' }, s.mode === 'teams' ? button('Shuffle', () => (shuffleTeams([...this.players.values()], s.teams), this.flush(true)), 'tiny') : null, s.mode === 'teams' ? button('Balance', () => (evenTeams([...this.players.values()], s.teams), this.flush(true)), 'tiny') : null, button('Reroll', () => this.change({ seed: randomSeed() }), 'small')),
        ),
      );
    } else {
      kids.push(h('p', { class: 'hint', text: `${s.bots} bots · mountain #${s.seed.toString(36).toUpperCase()}` }));
    }
    el.replaceChildren(...kids.filter((k): k is HTMLElement => k !== null));
  }

  private renderPlayers(el: HTMLElement, roster: LobbyPlayer[], s: BigSettings): void {
    const teams = s.mode === 'teams';
    const hostId = this.hostMesh ? this.myId : (this.lobby?.host ?? '');
    const now = Date.now();
    const rows = roster.map((p, i) => {
      const col = teams ? teamColor(p.team) : teamColor(i % 6);
      const row = h('div', { class: `slot${p.id === this.myId ? ' me' : ''}`, style: { '--pc': col }, attrs: { role: 'listitem' } }, h('i', { class: 'dot' }), h('div', { class: 'slot-body' }, h('div', { class: 'slot-name', text: p.name + (p.id === this.myId ? ' (you)' : '') })));
      const tags = h('div', { class: 'slot-tags' });
      if (p.id === hostId) tags.append(h('span', { class: 'tag', text: 'Host' }));
      if (teams) {
        const chip = h('span', { class: 'tag team-chip', text: COLOR_NAMES[p.team] ?? '?', style: { '--pc': teamColor(p.team) } });
        if (this.hostMesh) {
          chip.classList.add('click');
          chip.addEventListener('click', () => {
            const rec = this.players.get(p.id);
            if (rec) {
              rec.team = (rec.team + 1) % s.teams;
              this.flush(true);
            }
          });
        }
        tags.append(chip);
      }
      const rec = this.players.get(p.id);
      if (this.hostMesh && rec && p.id !== this.myId) {
        tags.append(h('span', { class: 'tag dim', text: `${Math.max(0, Math.round((now - rec.seen) / 1000))}s` }));
        tags.append(button('Kick', () => (this.hostMesh?.ban(p.id), this.players.delete(p.id), this.flush(true)), 'tiny danger'));
      }
      row.querySelector('.slot-body')?.append(tags);
      return row;
    });
    el.replaceChildren(...rows);
  }

  private renderActions(el: HTMLElement, roster: LobbyPlayer[], s: BigSettings, total: number): void {
    if (this.hostMesh) {
      const ok = total >= 2;
      const start = button('Start climb', () => this.hostStart(), 'primary big');
      start.disabled = !ok;
      el.replaceChildren(...(ok ? [start] : [h('p', { class: 'hint', text: 'Wait for a player or add bots to start.' }), start]));
    } else {
      const inRoster = roster.some((p) => p.id === this.myId);
      const me = roster.find((p) => p.id === this.myId);
      const msg = !this.lobby ? 'Connecting to the room...' : !inRoster ? 'Joining the roster...' : s.mode === 'teams' && me ? `You are on the ${COLOR_NAMES[me.team] ?? ''} team. Waiting for the host to start...` : 'Waiting for the host to start...';
      el.replaceChildren(h('p', { class: 'hint center', text: msg }));
    }
  }

  private renderChat(): void {
    const log = this.refs?.chat;
    if (!log || !log.isConnected) return;
    log.replaceChildren(...this.chat.map((c) => h('div', { class: 'chat-line' }, h('b', { text: `${c.nick}: ` }), c.text)));
    log.scrollTop = log.scrollHeight;
  }

  private renderStats(): void {
    const el = this.refs?.stats;
    if (!el || !el.isConnected) return;
    const s = this.stats;
    el.textContent = s ? `mesh: ${s.neighbours} neighbours · ${Number.isFinite(s.hops) ? s.hops : '?'} hops · ${s.players} players` : 'mesh: connecting...';
  }

  // ---- rounds: host ----------------------------------------------------------------------------

  private hostStart(): void {
    const host = this.hostMesh;
    if (!host) return;
    const roster = this.roster();
    const { seats, ids, settings } = buildSeats(roster, this.settings);
    if (seats.length < 2) {
      toast('Need at least 2 climbers.');
      return;
    }
    this.closeLink();
    if (this.flushTimer) clearTimeout(this.flushTimer), (this.flushTimer = 0);
    this.round++;
    this.mode = 'play';
    this.refs = null;
    const link = new BigHostLink({ mesh: host, settings, seats, ids, round: this.round, onJoin: (id, n) => this.onJoin(id, n) });
    this.link = link;
    this.app.startPlay(link, (r) => this.hostOver(r), () => void this.leave(true));
  }

  private hostOver(r: PlayResult): void {
    this.mode = 'results';
    this.app.showResults(
      r,
      [
        { label: 'Rematch', primary: true, onClick: () => ((this.settings.seed = randomSeed()), this.rematch()) },
        { label: 'Lobby', onClick: () => this.backToLobby() },
        { label: 'Leave', onClick: () => void this.leave(true) },
      ],
      null,
    );
  }

  private backToLobby(): void {
    const now = Date.now();
    for (const p of this.players.values()) p.seen = now;
    this.showLobby();
  }

  private rematch(): void {
    const now = Date.now();
    for (const p of this.players.values()) p.seen = now;
    this.hostStart();
  }

  // ---- rounds: player --------------------------------------------------------------------------

  private onState(raw: unknown): void {
    const st = parseBigState(raw);
    if (!st || this.disposed) return;
    this.heardState = true;
    if (st.t === 'lobby') {
      this.lobby = st;
      if (this.mode !== 'lobby') this.showLobby();
      else this.refresh();
      return;
    }
    const w = st.wire;
    if (st.ids && w.seats) this.cache = { round: st.round, rev: w.seatsRev, seats: w.seats, ids: st.ids };
    const c = this.cache && this.cache.round === st.round ? this.cache : null;
    const view = viewOfRound(st, c ? c.seats : null);
    if (!view) return;
    if (st.round !== this.round) {
      this.round = st.round;
      this.closeLink();
      const seat = c ? c.ids.indexOf(this.myId) : -1;
      if (seat >= 0 && view.phase !== 'over' && this.guestMesh) {
        this.mode = 'play';
        this.refs = null;
        const link = new BigGuestLink(this.guestMesh, seat, view, st.round);
        this.link = link;
        this.app.startPlay(
          link,
          (r) => {
            this.mode = 'results';
            this.app.showResults(r, [{ label: 'Leave room', onClick: () => void this.leave(true) }], null, 'Waiting for the host: rematch or back to the lobby...');
          },
          () => void this.leave(true),
        );
      } else this.startSpectate(view);
      return;
    }
    if (this.link instanceof BigGuestLink) this.link.ingest(view, st.logAck?.[this.link.seat]);
    else if (this.mode === 'spectate') this.spectate?.update(view);
  }

  private startSpectate(view: MatchView): void {
    this.mode = 'spectate';
    this.refs = null;
    const sp = new Spectate(() => void this.leave());
    this.spectate = sp;
    this.app.go(sp.el, () => sp.dispose());
    sp.update(view);
  }

  // ---- lifecycle -------------------------------------------------------------------------------

  private closeLink(): void {
    this.link?.close();
    this.link = null;
    this.spectate = null;
  }

  async leave(force = false): Promise<void> {
    const yes = force || (await confirmDialog(this.hostMesh ? 'Close the room?' : 'Leave the room?', this.hostMesh ? 'The round ends for everyone: big rooms close when the host leaves.' : null, this.hostMesh ? 'Close room' : 'Leave', 'Stay', true));
    if (yes) this.app.home();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.closeLink();
    for (const t of this.timers) {
      clearInterval(t);
      clearTimeout(t);
    }
    if (this.flushTimer) clearTimeout(this.flushTimer);
    const m = this.mesh;
    m.onChat = null;
    m.onStats = null;
    if (this.hostMesh) this.hostMesh.onAction = null;
    if (this.guestMesh) {
      this.guestMesh.onState = null;
      this.guestMesh.onLost = null;
    }
    m.close();
  }
}
