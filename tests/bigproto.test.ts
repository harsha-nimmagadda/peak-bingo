import { describe, expect, it } from 'vitest';
import { buildSeats, DEFAULT_BIG, evenTeams, makeInvite, parseBigState, parseInvite, parseJoin, parseLobby } from '../src/app/big/proto';
import { createMemoryMesh } from '../src/mesh';

describe('big-room lobby protocol', () => {
  it('parses invites', () => {
    expect(parseInvite('https://x.io/p/#big=abcDEF123456&k=pa%20ss')).toEqual({ room: 'abcDEF123456', pw: 'pa ss' });
    expect(parseInvite('abcDEF123456')).toEqual({ room: 'abcDEF123456' });
    expect(parseInvite('#join=ABC')).toBeNull();
    expect(parseInvite(makeInvite('abcDEF123456', 'p w', { origin: 'https://x.io', pathname: '/p/' }))).toEqual({ room: 'abcDEF123456', pw: 'p w' });
  });
  it('validates lobby and join messages', () => {
    expect(parseJoin({ a: 'join', name: '  Ana\u0000  ' })).toBe('Ana');
    expect(parseJoin({ a: 'done' })).toBeNull();
    expect(parseLobby({ t: 'lobby', host: 'h', players: 'x' })).toBeNull();
    const l = parseLobby({ t: 'lobby', round: 2, host: 'h', settings: { mode: 'teams', teams: 99, bots: 500 }, players: [{ id: 'a', name: 'A', team: 9 }, { id: 'a', name: 'dup' }] });
    expect(l?.settings.teams).toBe(6);
    expect(l?.settings.bots).toBe(20);
    expect(l?.players).toHaveLength(1);
    expect(parseBigState({ t: 'round', round: 1, wire: { v: 2 } })).toBeNull();
  });
  it('builds seats and balances teams', () => {
    const ps = Array.from({ length: 7 }, (_, i) => ({ id: `p${i}`, name: `P${i}`, team: 0 }));
    evenTeams(ps, 3);
    const { seats, ids, settings } = buildSeats(ps, { ...DEFAULT_BIG, mode: 'teams', teams: 3, bots: 5 });
    expect(seats).toHaveLength(12);
    expect(ids.slice(7)).toEqual(['', '', '', '', '']);
    expect(settings.verify).toBe(true);
    const counts = [0, 0, 0];
    seats.forEach((s) => counts[s.team!]!++);
    expect(Math.max(...counts) - Math.min(...counts)).toBeLessThanOrEqual(1);
  });
  it('delivers join presence and lobby state over the memory mesh', async () => {
    const hub = createMemoryMesh();
    const host = await hub.host('Host');
    const got: unknown[] = [];
    host.onAction = (_id, a) => got.push(a);
    const p = await hub.join(host.roomId, 'Ana');
    const states: unknown[] = [];
    p.onState = (s) => states.push(s);
    host.publish({ t: 'lobby', round: 0, host: host.authorId, settings: DEFAULT_BIG, players: [{ id: host.authorId, name: 'Host', team: 0 }] }, true);
    await new Promise((r) => setTimeout(r, 300));
    p.send({ a: 'join', name: 'Ana' });
    await new Promise((r) => setTimeout(r, 300));
    expect(parseJoin(got[0])).toBe('Ana');
    expect(parseLobby(states[0])?.players[0]?.name).toBe('Host');
    p.close();
    host.close();
  });
});
