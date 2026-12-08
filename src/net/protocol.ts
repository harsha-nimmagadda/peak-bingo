import { BOT_LEVELS, MAX_SLOTS, type BotLevel, type ChatLine, type Lobby, type LobbySlot, type MatchStart, type SlotId, type SlotKind } from './api';

export const PROTOCOL_VERSION = 1;
export const MAX_CHAT_LENGTH = 300;
export const MAX_NAME_LENGTH = 20;
/** Cap on any opaque game payload (chars of JSON). The transport chunks big messages, so this is a sanity limit only. Keep views small anyway: they are sent after every move. */
export const MAX_PAYLOAD = 200_000;

/** Guest -> host. */
export type ToHost =
  | { t: 'hello'; v: number; name: string; pid?: string }
  | { t: 'ready'; ready: boolean }
  | { t: 'act'; a: unknown; seq: number }
  | { t: 'chat'; text: string }
  | { t: 'voice'; on: boolean }
  | { t: 'bye' }
  | { t: 'ping'; ts: number }
  | { t: 'pong'; ts: number };

/** Host -> guest. Game payloads are raw (validated by the game module). */
export type ToGuest =
  | { t: 'welcome'; v: number; id: SlotId; lobby: Lobby }
  | { t: 'reject'; reason: string }
  | { t: 'lobby'; lobby: Lobby }
  | { t: 'start'; start: MatchStart }
  | { t: 'view'; view: unknown; match: number }
  | { t: 'toLobby' }
  | { t: 'chat'; line: ChatLine }
  | { t: 'closed'; reason: string }
  | { t: 'ping'; ts: number }
  | { t: 'pong'; ts: number };

export const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
export const isInt = (x: unknown, min: number, max: number): x is number => Number.isInteger(x) && (x as number) >= min && (x as number) <= max;
const isSlot = (x: unknown): x is SlotId => isInt(x, 0, MAX_SLOTS - 1);

function smallJson(x: unknown): boolean {
  try {
    return JSON.stringify(x).length <= MAX_PAYLOAD;
  } catch {
    return false;
  }
}

export function sanitizeName(x: unknown, fallback: string): string {
  if (typeof x !== 'string') return fallback;
  const s = x.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, MAX_NAME_LENGTH).trim();
  return s || fallback;
}

export function sanitizeChat(x: unknown): string | null {
  if (typeof x !== 'string') return null;
  const s = x.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim().slice(0, MAX_CHAT_LENGTH);
  return s || null;
}

const KINDS: SlotKind[] = ['host', 'guest', 'bot', 'empty'];

export function parseLobby(x: unknown): Lobby | null {
  if (!isObj(x) || typeof x.code !== 'string' || x.code.length > 16) return null;
  if (typeof x.game !== 'string' || x.game.length > 40) return null;
  if (!Array.isArray(x.slots) || x.slots.length !== MAX_SLOTS || !isObj(x.settings) || !smallJson(x.settings)) return null;
  const slots: LobbySlot[] = [];
  for (let i = 0; i < MAX_SLOTS; i++) {
    const s = x.slots[i];
    if (!isObj(s) || s.id !== i || !KINDS.includes(s.kind as SlotKind) || typeof s.name !== 'string' || typeof s.ready !== 'boolean') return null;
    const slot: LobbySlot = { id: i, kind: s.kind as SlotKind, name: s.name.slice(0, MAX_NAME_LENGTH), ready: s.ready };
    if (typeof s.botLevel === 'string' && (BOT_LEVELS as string[]).includes(s.botLevel)) slot.botLevel = s.botLevel as BotLevel;
    if (typeof s.rtt === 'number' && Number.isFinite(s.rtt)) slot.rtt = Math.max(0, Math.min(60_000, Math.round(s.rtt)));
    if (typeof s.voiceId === 'string' && s.voiceId.length <= 100) slot.voiceId = s.voiceId;
    slots.push(slot);
  }
  return { code: x.code, game: x.game, slots, settings: x.settings };
}

function parseStart(x: unknown): MatchStart | null {
  if (!isObj(x) || typeof x.game !== 'string' || x.game.length > 40 || !isObj(x.settings) || !smallJson(x.settings)) return null;
  if (!isInt(x.seat, 0, MAX_SLOTS - 1) || !isInt(x.match, 0, 1e9) || !Array.isArray(x.players)) return null;
  if (x.players.length < 1 || x.players.length > MAX_SLOTS) return null;
  const players: MatchStart['players'] = [];
  for (let i = 0; i < x.players.length; i++) {
    const p = x.players[i];
    if (!isObj(p) || p.seat !== i || typeof p.name !== 'string' || (p.kind !== 'human' && p.kind !== 'bot')) return null;
    players.push({ seat: i, name: p.name.slice(0, MAX_NAME_LENGTH), kind: p.kind });
  }
  if (x.seat >= players.length || !smallJson(x.view)) return null;
  return { game: x.game, settings: x.settings, seat: x.seat, players, view: x.view, match: x.match };
}

export function parseToHost(raw: unknown): ToHost | null {
  if (!isObj(raw) || typeof raw.t !== 'string') return null;
  switch (raw.t) {
    case 'hello':
      if (!Number.isInteger(raw.v)) return null;
      return {
        t: 'hello',
        v: raw.v as number,
        name: sanitizeName(raw.name, ''),
        pid: typeof raw.pid === 'string' && raw.pid.length > 0 && raw.pid.length <= 100 ? raw.pid : undefined,
      };
    case 'ready':
      return typeof raw.ready === 'boolean' ? { t: 'ready', ready: raw.ready } : null;
    case 'act':
      if (!isInt(raw.seq, 0, 2_000_000_000) || raw.a === undefined || !smallJson(raw.a)) return null;
      return { t: 'act', a: raw.a, seq: raw.seq };
    case 'chat': {
      const text = sanitizeChat(raw.text);
      return text ? { t: 'chat', text } : null;
    }
    case 'voice':
      return typeof raw.on === 'boolean' ? { t: 'voice', on: raw.on } : null;
    case 'bye':
      return { t: 'bye' };
    case 'ping':
    case 'pong':
      return typeof raw.ts === 'number' ? { t: raw.t, ts: raw.ts } : null;
    default:
      return null;
  }
}

export function parseToGuest(raw: unknown): ToGuest | null {
  if (!isObj(raw) || typeof raw.t !== 'string') return null;
  switch (raw.t) {
    case 'welcome': {
      const lobby = parseLobby(raw.lobby);
      if (!lobby || !isSlot(raw.id) || !Number.isInteger(raw.v)) return null;
      return { t: 'welcome', v: raw.v as number, id: raw.id, lobby };
    }
    case 'reject':
      return { t: 'reject', reason: typeof raw.reason === 'string' ? raw.reason.slice(0, 200) : 'The host did not let you in.' };
    case 'lobby': {
      const lobby = parseLobby(raw.lobby);
      return lobby ? { t: 'lobby', lobby } : null;
    }
    case 'start': {
      const start = parseStart(raw.start);
      return start ? { t: 'start', start } : null;
    }
    case 'view':
      if (!isInt(raw.match, 0, 1e9) || raw.view === undefined || !smallJson(raw.view)) return null;
      return { t: 'view', view: raw.view, match: raw.match };
    case 'toLobby':
      return { t: 'toLobby' };
    case 'chat': {
      const l = raw.line;
      if (!isObj(l) || typeof l.name !== 'string' || (l.from !== null && !isSlot(l.from))) return null;
      const text = sanitizeChat(l.text);
      if (!text) return null;
      return { t: 'chat', line: { from: l.from as SlotId | null, name: l.name.slice(0, MAX_NAME_LENGTH), text } };
    }
    case 'closed':
      return { t: 'closed', reason: typeof raw.reason === 'string' ? raw.reason.slice(0, 200) : 'The host closed the game.' };
    case 'ping':
    case 'pong':
      return typeof raw.ts === 'number' ? { t: raw.t, ts: raw.ts } : null;
    default:
      return null;
  }
}
