import { describe, expect, it } from 'vitest';
import { createMemoryHub, type MatchStart } from '../src/net';
import { createMemoryPair } from '../src/net/transport';

const tick = () => new Promise((r) => setTimeout(r, 5));

describe('net (memory hub)', () => {
  it('joins, readies, starts a match, relays actions and per-seat views', async () => {
    const hub = createMemoryHub({ pingMs: 50 });
    const host = await hub.host('Asha', 'dots-and-boxes', { cols: 3, rows: 3 });
    const g1 = await hub.join(host.code, 'Ben');
    const g2 = await hub.join(host.code, 'Chen');
    await tick();
    expect(host.lobby.slots.filter((s) => s.kind !== 'empty').map((s) => s.name)).toEqual(['Asha', 'Ben', 'Chen']);
    expect(g1.lobby.game).toBe('dots-and-boxes');

    g1.setReady(true);
    g2.setReady(true);
    await tick();
    expect(host.lobby.slots[1]!.ready).toBe(true);

    const starts: MatchStart[] = [];
    const views: unknown[] = [];
    g1.onMatchStart = (s) => starts.push(s);
    g2.onMatchStart = (s) => starts.push(s);
    g2.onView = (v) => views.push(v);
    host.startMatch((slot) => ({ game: 'dots-and-boxes', settings: {}, seat: slot, players: [0, 1, 2].map((i) => ({ seat: i, name: `P${i}`, kind: 'human' as const })), view: { hello: slot }, match: 0 }));
    await tick();
    expect(starts.map((s) => s.seat).sort()).toEqual([1, 2]);

    const acts: [number, unknown][] = [];
    host.onAction = (slot, a) => acts.push([slot, a]);
    g1.sendAction({ line: 4 });
    await tick();
    expect(acts).toEqual([[1, { line: 4 }]]);

    host.sendViews((slot) => ({ for: slot }));
    await tick();
    expect(views).toEqual([{ for: 2 }]);

    host.close();
    await tick();
  });

  it('host can switch the game in the lobby and guests see it', async () => {
    const hub = createMemoryHub({ pingMs: 50 });
    const host = await hub.host('Asha', 'dots-and-boxes', {});
    const g = await hub.join(host.code, 'Ben');
    host.setGame('sos', { size: 6 });
    await tick();
    expect(g.lobby.game).toBe('sos');
    expect(g.lobby.settings).toEqual({ size: 6 });
    host.close();
    await tick();
  });

  it('rejects a seventh player', async () => {
    const hub = createMemoryHub({ pingMs: 50 });
    const host = await hub.host('H', 'dots-and-boxes', {});
    for (let i = 0; i < 5; i++) await hub.join(host.code, `G${i}`);
    await expect(hub.join(host.code, 'late')).rejects.toThrow(/full/);
    host.close();
    await tick();
  });

  it('delivers views far above the 16 KB PeerJS JSON limit (chunking)', async () => {
    const hub = createMemoryHub({ pingMs: 50 });
    const host = await hub.host('H', 'dots-and-boxes', {});
    const g = await hub.join(host.code, 'G');
    const got: unknown[] = [];
    g.onMatchStart = () => undefined;
    g.onView = (v) => got.push(v);
    host.startMatch(() => ({ game: 'dots-and-boxes', settings: {}, seat: 1, players: [0, 1].map((i) => ({ seat: i, name: `P${i}`, kind: 'human' as const })), view: {}, match: 0 }));
    const big = { trail: Array.from({ length: 6000 }, (_, i) => [i, i * 2, 'ünïcode']) };
    expect(JSON.stringify(big).length).toBeGreaterThan(50_000);
    host.sendViews(() => big);
    host.sendViews(() => ({ small: true }));
    await tick();
    expect(got).toEqual([big, { small: true }]);
    host.close();
    await tick();
  });

  it('a too-big raw message errors but keeps the link open', async () => {
    const [a, b] = createMemoryPair({ raw: true });
    const errs: unknown[] = [];
    const rx: unknown[] = [];
    let closed = false;
    a.onError = (e) => errs.push(e);
    b.onMessage = (m) => rx.push(m);
    b.onClose = () => (closed = true);
    a.send({ s: 'x'.repeat(20_000) });
    a.send({ ok: 1 });
    await tick();
    expect(errs).toHaveLength(1);
    expect(rx).toEqual([{ ok: 1 }]);
    expect(closed).toBe(false);
  });
});

describe('chunking / protocol hardening', () => {
  it('drops a chunked message whose chunks disagree about n', async () => {
    const [a, b] = createMemoryPair({ raw: true });
    const { withChunking } = await import('../src/net/transport');
    const rx = withChunking(b);
    const got: unknown[] = [];
    rx.onMessage = (m) => got.push(m);
    a.send({ __c: 1, i: 0, n: 3, d: '{"t":' });
    a.send({ __c: 1, i: 1, n: 2, d: '"x"}' }); // n changed: would complete early
    await tick();
    expect(got).toEqual([]);
    a.send({ __c: 2, i: 0, n: 1, d: '{"ok":1}' });
    await tick();
    expect(got).toEqual([{ ok: 1 }]);
  });

  it('rejects a match start with oversized settings', async () => {
    const { parseToGuest } = await import('../src/net/protocol');
    const base = { t: 'start', start: { game: 'x', settings: {}, seat: 0, match: 1, players: [{ seat: 0, name: 'A', kind: 'human' }], view: {} } };
    expect(parseToGuest(base)).not.toBeNull();
    expect(parseToGuest({ ...base, start: { ...base.start, settings: { big: 'x'.repeat(250_000) } } })).toBeNull();
  });
});
