/**
 * Big-room lobby protocol over the mesh (pure TypeScript, no DOM, unit-testable).
 *
 * Player -> host (mesh.send):   { a:'join', name }   presence, re-sent every 10 s (lobby, spectating, results)
 *                               any MatchAction while a round runs ({a:'done'|'alt'|'curse'|'emote'|'log'})
 * Host -> everyone (publish):   BigLobby  { t:'lobby', ... }  roster, settings, team assignment
 *                               BigRound  { t:'round', ... }  packed BigViewWire (+ authorId per seat when seats ship)
 * Everything received is validated here; state is signed by the host key, actions by the author key.
 */
import type { BigViewWire, BingoMode, RoundSettings, SeatInfo } from '../../bingo/types';
import { MAX_SEATS } from '../../bingo/types';

export const NAME_MAX = 20;
export const MAX_BOTS = 20;
export const PRESENCE_MS = 10000;
/** Host forgets a lobby player after this much silence. */
export const PRESENCE_TTL_MS = 32000;

export interface LobbyPlayer {
  /** Mesh authorId. */
  id: string;
  name: string;
  team: number;
}

export interface BigSettings {
  mode: BingoMode;
  minutes: number;
  lines: 1 | 2;
  curses: boolean;
  /** Team count (2..6), used when mode === 'teams'. */
  teams: number;
  seed: number;
  bots: number;
}

export const DEFAULT_BIG: BigSettings = { mode: 'race', minutes: 5, lines: 1, curses: true, teams: 2, seed: 1, bots: 0 };

export interface BigLobby {
  t: 'lobby';
  /** Number of the last round started (0 = none yet). */
  round: number;
  /** authorId of the host (also in `players`). */
  host: string;
  settings: BigSettings;
  players: LobbyPlayer[];
}

export interface BigRound {
  t: 'round';
  round: number;
  /** authorId per seat ('' for bots). Ships together with `wire.seats`. */
  ids?: string[];
  /** Per seat: contiguous input-log ticks the host's verifier holds. Players re-send from here if it stalls. */
  logAck?: number[];
  wire: BigViewWire;
}

export type BigState = BigLobby | BigRound;

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const int = (x: unknown, lo: number, hi: number, d: number): number => (typeof x === 'number' && Number.isFinite(x) ? Math.min(hi, Math.max(lo, Math.round(x))) : d);

const CTRL = new RegExp('[\\u0000-\\u001f\\u007f\\u200b-\\u200f\\u2028-\\u202e]', 'g');

export function cleanName(x: unknown, fallback = 'Climber'): string {
  if (typeof x !== 'string') return fallback;
  // eslint-disable-next-line no-control-regex
  const s = x.replace(CTRL, '').trim().slice(0, NAME_MAX);
  return s || fallback;
}

/** { a:'join', name } -> the cleaned name, else null. */
export function parseJoin(raw: unknown): string | null {
  if (!isObj(raw) || raw.a !== 'join') return null;
  return cleanName(raw.name);
}

export function parseBigSettings(x: unknown): BigSettings {
  const d = DEFAULT_BIG;
  if (!isObj(x)) return { ...d };
  const mode: BingoMode = x.mode === 'teams' ? 'teams' : x.mode === 'lockout' ? 'lockout' : 'race';
  const seed = typeof x.seed === 'number' && Number.isFinite(x.seed) ? Math.floor(Math.abs(x.seed)) % 2147483647 : d.seed;
  return {
    mode,
    minutes: int(x.minutes, 2, 10, d.minutes),
    lines: x.lines === 2 ? 2 : 1,
    curses: x.curses !== false,
    teams: int(x.teams, 2, 6, d.teams),
    seed: seed || 1,
    bots: int(x.bots, 0, MAX_BOTS, 0),
  };
}

export function parseLobby(x: unknown): BigLobby | null {
  if (!isObj(x) || x.t !== 'lobby') return null;
  if (typeof x.host !== 'string' || x.host.length > 80 || !Array.isArray(x.players)) return null;
  const players: LobbyPlayer[] = [];
  const seen = new Set<string>();
  for (const p of x.players.slice(0, MAX_SEATS)) {
    if (!isObj(p) || typeof p.id !== 'string' || p.id.length === 0 || p.id.length > 80 || seen.has(p.id)) continue;
    seen.add(p.id);
    players.push({ id: p.id, name: cleanName(p.name), team: int(p.team, 0, 5, 0) });
  }
  return { t: 'lobby', round: int(x.round, 0, 1e6, 0), host: x.host, settings: parseBigSettings(x.settings), players };
}

export function parseRound(x: unknown): BigRound | null {
  if (!isObj(x) || x.t !== 'round') return null;
  const w = x.wire;
  if (!isObj(w) || w.v !== 1 || typeof w.seatsRev !== 'number' || !isObj(w.rest)) return null;
  if (w.seats !== undefined && (!Array.isArray(w.seats) || w.seats.length > MAX_SEATS)) return null;
  let ids: string[] | undefined;
  if (x.ids !== undefined) {
    if (!Array.isArray(x.ids) || x.ids.length > MAX_SEATS) return null;
    ids = x.ids.map((s) => (typeof s === 'string' && s.length <= 80 ? s : ''));
  }
  let logAck: number[] | undefined;
  if (Array.isArray(x.logAck) && x.logAck.length <= MAX_SEATS) logAck = x.logAck.map((n) => int(n, 0, 1e7, 0));
  return { t: 'round', round: int(x.round, 0, 1e6, 0), ...(ids ? { ids } : {}), ...(logAck ? { logAck } : {}), wire: w as unknown as BigViewWire };
}

export function parseBigState(x: unknown): BigState | null {
  return parseLobby(x) ?? parseRound(x);
}

// ---- invites ---------------------------------------------------------------------------------------

const ROOM_ID = /^[A-Za-z0-9_-]{6,40}$/;

export interface Invite {
  room: string;
  pw?: string;
}

/** Accepts a full link, a hash (#big=ID&k=PW), or a bare room id. */
export function parseInvite(text: string): Invite | null {
  const t = text.trim();
  if (!t) return null;
  const m = /(?:^|[#&?\s])big=([A-Za-z0-9_-]{6,40})(?=$|[&\s#])/.exec(t);
  if (m) {
    const k = /[#&?]k=([^&\s#]*)/.exec(t);
    let pw: string | undefined;
    if (k && k[1]) {
      try {
        pw = decodeURIComponent(k[1]);
      } catch {
        pw = k[1];
      }
    }
    return { room: m[1]!, ...(pw ? { pw } : {}) };
  }
  return ROOM_ID.test(t) ? { room: t } : null;
}

export function makeInvite(roomId: string, password: string | null, loc: { origin: string; pathname: string }): string {
  return `${loc.origin}${loc.pathname}#big=${roomId}${password ? `&k=${encodeURIComponent(password)}` : ''}`;
}

// ---- teams / seats ---------------------------------------------------------------------------------

export function teamCounts(players: readonly { team: number }[], n: number): number[] {
  const c = new Array<number>(n).fill(0);
  for (const p of players) if (p.team >= 0 && p.team < n) c[p.team]!++;
  return c;
}

/** Team with the fewest members (lowest index on ties). */
export function smallestTeam(counts: readonly number[]): number {
  let b = 0;
  for (let i = 1; i < counts.length; i++) if (counts[i]! < counts[b]!) b = i;
  return b;
}

/** Random fresh assignment, round-robin over a shuffled order. */
export function shuffleTeams(players: { team: number }[], n: number, rnd: () => number = Math.random): void {
  const order = players.map((_, i) => i);
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [order[i], order[j]] = [order[j]!, order[i]!];
  }
  order.forEach((pi, k) => (players[pi]!.team = k % n));
}

/** Keep teams as they are, but move people from the biggest team into the smallest until sizes differ by <= 1. */
export function evenTeams(players: { team: number }[], n: number): void {
  for (const p of players) if (p.team >= n || p.team < 0) p.team = n - 1;
  for (let guard = 0; guard < 400; guard++) {
    const c = teamCounts(players, n);
    const hi = c.indexOf(Math.max(...c));
    const lo = smallestTeam(c);
    if (c[hi]! - c[lo]! <= 1) return;
    for (let i = players.length - 1; i >= 0; i--) {
      if (players[i]!.team === hi) {
        players[i]!.team = lo;
        break;
      }
    }
  }
}

/** Lockout between individuals is only offered up to 8 players. */
export function lockoutAllowed(total: number): boolean {
  return total <= 8;
}

export function effectiveMode(s: BigSettings, total: number): BingoMode {
  if (s.mode === 'lockout' && !lockoutAllowed(total)) return 'race';
  return s.mode;
}

export function toRoundSettings(s: BigSettings, total: number): RoundSettings {
  const mode = effectiveMode(s, total);
  return { mode, seed: s.seed, minutes: s.minutes, curses: s.curses, lines: s.lines, ...(mode === 'teams' ? { teams: s.teams } : {}), verify: true };
}

const BOT_NAMES = ['Pika', 'Frost', 'Yeti', 'Glacia', 'Flint', 'Cairn', 'Nimbus', 'Boulder', 'Ember', 'Sleet', 'Aspen', 'Tundra'];
const LEVELS = ['easy', 'normal', 'hard'] as const;

/** Humans first (host first), then bots. ids[seat] = authorId or '' for bots. */
export function buildSeats(players: readonly LobbyPlayer[], s: BigSettings): { seats: SeatInfo[]; ids: string[]; settings: RoundSettings } {
  const humans = players.slice(0, MAX_SEATS);
  const bots = Math.max(0, Math.min(s.bots, MAX_SEATS - humans.length));
  const total = humans.length + bots;
  const settings = toRoundSettings(s, total);
  const teamsOn = settings.mode === 'teams';
  const n = s.teams;
  const counts = teamCounts(humans, n);
  const seats: SeatInfo[] = [];
  const ids: string[] = [];
  const used = new Set<string>();
  const uniq = (name: string): string => {
    let out = name;
    while (used.has(out)) out += '*';
    used.add(out);
    return out.slice(0, NAME_MAX + 4);
  };
  humans.forEach((p, i) => {
    const team = Math.min(n - 1, Math.max(0, p.team));
    seats.push({ seat: i, name: uniq(p.name), kind: 'human', color: teamsOn ? team : i % 6, ...(teamsOn ? { team } : {}) });
    ids.push(p.id);
  });
  for (let b = 0; b < bots; b++) {
    const seat = humans.length + b;
    const team = smallestTeam(counts);
    counts[team]!++;
    seats.push({ seat, name: uniq(`${BOT_NAMES[b % BOT_NAMES.length]}${b >= BOT_NAMES.length ? ` ${Math.floor(b / BOT_NAMES.length) + 1}` : ''}`), kind: 'bot', color: teamsOn ? team : seat % 6, botLevel: LEVELS[b % 3], ...(teamsOn ? { team } : {}) });
    ids.push('');
  }
  return { seats, ids, settings };
}
