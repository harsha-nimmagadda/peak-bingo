import { afterEach, describe, expect, it } from 'vitest';
import { createMemoryMesh, type MeshChat } from '../src/mesh';
import type { MeshNode } from '../src/mesh/node';
import { MemoryMesh } from '../src/mesh/memory';

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
async function waitFor(pred: () => boolean, ms = 8000, step = 25): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (pred()) return true; await sleep(step); }
  return pred();
}

interface Room { hub: MemoryMesh; host: MeshNode; players: MeshNode[]; states: Map<MeshNode, unknown[]>; actions: Array<{ from: string; action: unknown }>; chats: Map<MeshNode, MeshChat[]> }
const live: MeshNode[] = [];

async function room(n: number, opts: { password?: string; tuning?: object } = {}): Promise<Room> {
  const hub = createMemoryMesh(opts.tuning);
  const host = await hub.host('Host', opts);
  live.push(host);
  const actions: Room['actions'] = [];
  host.onAction = (from, action) => { actions.push({ from, action }); };
  const states = new Map<MeshNode, unknown[]>();
  const chats = new Map<MeshNode, MeshChat[]>();
  const players: MeshNode[] = [];
  for (let i = 0; i < n; i++) {
    const p = await hub.join(host.roomId, `p${i}`, opts);
    live.push(p);
    states.set(p, []); chats.set(p, []);
    p.onState = (s) => states.get(p)?.push(s);
    p.onChat = (c) => chats.get(p)?.push(c);
    players.push(p);
  }
  return { hub, host, players, states, actions, chats };
}

afterEach(() => { while (live.length) live.pop()?.close(); });

const last = (r: Room, p: MeshNode): unknown => r.states.get(p)?.slice(-1)[0];

describe('mesh (memory hub)', () => {
  it('100 players: state floods within bounded hops, actions reach the host exactly once', async () => {
    const r = await room(100);
    // topology sanity
    const maxPeers = Math.max(...r.players.map((p) => p.peerCount));
    expect(maxPeers).toBeLessThanOrEqual(8);
    expect(r.host.peerCount).toBeLessThanOrEqual(16);
    expect(Math.min(...r.players.map((p) => p.peerCount))).toBeGreaterThanOrEqual(4);

    r.host.publish({ phase: 'lobby', n: 1 }, true);
    const t0 = Date.now();
    r.host.publish({ phase: 'play', n: 2 }, true);
    expect(await waitFor(() => r.players.every((p) => (last(r, p) as { n: number } | undefined)?.n === 2), 10000)).toBe(true);
    const floodMs = Date.now() - t0;
    const hops = r.players.map((p) => p.hops);
    const maxHops = Math.max(...hops);
    const avgHops = hops.reduce((a, b) => a + b, 0) / hops.length;
    expect(maxHops).toBeLessThanOrEqual(8);
    // each player delivered each rev at most once, never out of order
    for (const p of r.players) {
      const ns = (r.states.get(p) as Array<{ n: number }>).map((s) => s.n);
      expect(ns).toEqual([...ns].sort((a, b) => a - b));
      expect(new Set(ns).size).toBe(ns.length);
    }

    // every player sends one action
    r.players.forEach((p, i) => expect(p.send({ kind: 'mark', i })).toBe(true));
    expect(await waitFor(() => r.actions.length >= 100, 10000)).toBe(true);
    await sleep(500); // let any duplicate arrive
    expect(r.actions.length).toBe(100);
    const byAuthor = new Map<string, number>();
    for (const a of r.actions) byAuthor.set(a.from, (byAuthor.get(a.from) ?? 0) + 1);
    expect(byAuthor.size).toBe(100);
    for (const p of r.players) expect(byAuthor.get(p.authorId)).toBe(1);
    const relayed = r.players.reduce((s, p) => s + p.debug.actsRelayed, 0);

    // heartbeats -> player count
    expect(await waitFor(() => r.host.knownPlayers >= 90, 9000)).toBe(true);
    // eslint-disable-next-line no-console
    console.log(`[mesh100] maxHops=${maxHops} avgHops=${avgHops.toFixed(2)} floodMs=${floodMs} hostPeers=${r.host.peerCount} actsRelayed=${relayed} hostPlayers=${r.host.knownPlayers}`);
  }, 30000);

  it('rejects a forged state (bad host signature) and penalises the sender', async () => {
    const r = await room(20);
    r.host.publish({ n: 1 }, true);
    expect(await waitFor(() => r.players.every((p) => last(r, p) !== undefined))).toBe(true);
    const evil = r.players[0] as MeshNode;
    const env = (evil as unknown as { lastEnv: { pk: string; sig: string; bans: string[] } }).lastEnv;
    const forged = { t: 'state', rev: 9999, hops: 0, pk: env.pk, bans: [], body: JSON.stringify({ n: 666 }), sig: env.sig };
    const victims = evil.neighbours().map((n) => r.players.concat(r.host).find((p) => r.hub.peerIds.get(p) === n.peerId) as MeshNode);
    expect(victims.length).toBeGreaterThan(0);
    for (const n of evil.neighbours()) evil.peerHandle(n.peerId)?.send(forged);
    await sleep(300);
    for (const v of victims) {
      const info = v.neighbours().find((x) => x.authorId === evil.authorId);
      expect(info === undefined || info.score >= 5).toBe(true); // penalised (or already gone)
      expect(v.debug.statesRejected).toBeGreaterThan(0);
    }
    for (const p of r.players) expect((last(r, p) as { n: number }).n).toBe(1);
    // a second offence crosses the ban threshold
    for (const n of evil.neighbours()) evil.peerHandle(n.peerId)?.send({ ...forged, rev: 10000 });
    await sleep(300);
    for (const v of victims) expect(v.bannedPeerCount).toBe(1); // original neighbours banned it (it may re-link elsewhere)
    // the honest mesh still works
    r.host.publish({ n: 2 }, true);
    expect(await waitFor(() => r.players.filter((p) => p !== evil).every((p) => (last(r, p) as { n: number }).n === 2))).toBe(true);
  }, 20000);

  it('rejects actions with a forged author', async () => {
    const r = await room(20);
    r.host.publish({ n: 1 }, true);
    await waitFor(() => r.players.every((p) => last(r, p) !== undefined));
    const evil = r.players[0] as MeshNode;
    const victim = r.players[10] as MeshNode;
    const b64 = (u: Uint8Array): string => Buffer.from(u).toString('base64url');
    const victimPk = b64((victim as unknown as { opts: { author: { publicKeyRaw: Uint8Array } } }).opts.author.publicKeyRaw);
    const evilPk = b64((evil as unknown as { opts: { author: { publicKeyRaw: Uint8Array } } }).opts.author.publicKeyRaw);
    const body = JSON.stringify({ steal: true });
    // 1) victim's key + garbage signature, claimed as direct
    const f1 = { t: 'act', id: `${victim.authorId}.forged0001`, ttl: 12, pk: victimPk, asig: b64(new Uint8Array(64)), body };
    // 2) evil's own valid key but an id claiming the victim
    const f2 = { t: 'act', id: `${victim.authorId}.forged0002`, ttl: 12, pk: evilPk, asig: b64(new Uint8Array(64)), body };
    const watchers = evil.neighbours().map((n) => r.players.concat(r.host).find((p) => r.hub.peerIds.get(p) === n.peerId) as MeshNode);
    for (const n of evil.neighbours()) { evil.peerHandle(n.peerId)?.send(f1); evil.peerHandle(n.peerId)?.send(f2); }
    await sleep(500);
    expect(r.actions.length).toBe(0);
    expect(watchers.length).toBeGreaterThan(0);
    for (const w of watchers) {
      const info = w.neighbours().find((x) => x.authorId === evil.authorId);
      expect(info === undefined ? w.bannedPeerCount > 0 : info.score >= 5).toBe(true);
    }
    // legit action from the victim still works
    expect(victim.send({ ok: 1 })).toBe(true);
    expect(await waitFor(() => r.actions.length === 1)).toBe(true);
    expect(r.actions[0]?.from).toBe(victim.authorId);
  }, 20000);

  it('rate limits drop chat floods and ban the flooder', async () => {
    const r = await room(30);
    r.host.publish({ n: 1 }, true);
    await waitFor(() => r.players.every((p) => last(r, p) !== undefined));
    const flooder = r.players[0] as MeshNode;
    const flooderNeighbours = flooder.neighbours().map((n) => r.players.concat(r.host).find((p) => r.hub.peerIds.get(p) === n.peerId) as MeshNode);
    for (let i = 0; i < 40; i++) flooder.sendChat(`spam ${i}`, true);
    await sleep(1200);
    const got = r.players.slice(1).map((p) => (r.chats.get(p) ?? []).length);
    expect(Math.max(...got)).toBeLessThanOrEqual(5);
    expect(Math.max(...got)).toBeGreaterThanOrEqual(1);
    expect(flooderNeighbours.every((v) => v.bannedPeerCount === 1)).toBe(true); // its neighbours banned it
    // honest chat is limited locally: 1/s burst 3
    const honest = r.players[5] as MeshNode;
    const sent: string[] = [];
    honest.onChat = (c) => { if (c.self) sent.push(c.text); };
    for (let i = 0; i < 10; i++) honest.sendChat(`hi ${i}`);
    await sleep(300);
    expect(sent.length).toBe(3);
    await sleep(1500);
    const seenBy = r.players.filter((p) => p !== honest && p !== flooder && (r.chats.get(p) ?? []).some((c) => c.text === 'hi 0'));
    expect(seenBy.length).toBeGreaterThan(20);
  }, 20000);

  it('bans propagate through the state envelope', async () => {
    const r = await room(25);
    r.host.publish({ n: 1 }, true);
    await waitFor(() => r.players.every((p) => last(r, p) !== undefined));
    const bad = r.players[3] as MeshNode;
    let lost = '';
    bad.onLost = (why) => { lost = why; };
    r.host.ban(bad.authorId);
    expect(await waitFor(() => r.players.every((p) => p === bad || p.banList().includes(bad.authorId)))).toBe(true);
    expect(lost).toBe('banned');
    // banned author's actions and chat go nowhere
    bad.send({ cheat: 1 });
    bad.sendChat('hello?');
    r.players.find((p) => p !== bad)?.send({ fine: 1 });
    await sleep(800);
    expect(r.actions.map((a) => a.from)).not.toContain(bad.authorId);
    expect(r.actions.length).toBe(1);
    for (const p of r.players) if (p !== bad) expect((r.chats.get(p) ?? []).some((c) => c.authorId === bad.authorId)).toBe(false);
    expect(r.players.every((p) => p === bad || !p.neighbours().some((n) => n.authorId === bad.authorId))).toBe(true); // everyone dropped it
  }, 20000);

  it('password rooms seal everything; a wrong password cannot read state', async () => {
    const r = await room(12, { password: 'hunter2' });
    r.host.publish({ secret: 'plutonium-7' }, true);
    expect(await waitFor(() => r.players.every((p) => last(r, p) !== undefined))).toBe(true);
    expect(last(r, r.players[0] as MeshNode)).toEqual({ secret: 'plutonium-7' });
    (r.players[4] as MeshNode).send({ marker: 'ACTION-SECRET' });
    expect(await waitFor(() => r.actions.length === 1)).toBe(true);
    expect(r.actions[0]?.action).toEqual({ marker: 'ACTION-SECRET' });
    // what travels (and what relays hold) is ciphertext
    const env = (r.players[1] as unknown as { lastEnv: { body: string } }).lastEnv;
    expect(env.body).not.toContain('plutonium');

    const intruder = await r.hub.join(r.host.roomId, 'mallory', { password: 'wrong' });
    live.push(intruder);
    const seen: unknown[] = [];
    intruder.onState = (s) => seen.push(s);
    const noPw = await r.hub.join(r.host.roomId, 'nopw');
    live.push(noPw);
    noPw.onState = (s) => seen.push(s);
    r.host.publish({ secret: 'plutonium-8' }, true);
    expect(await waitFor(() => intruder.debug.undecryptable > 0 && noPw.debug.undecryptable > 0)).toBe(true);
    await sleep(200);
    expect(seen).toEqual([]);
    expect(intruder.debug.statesAccepted).toBeGreaterThan(0); // signature is still checkable without the password
    // legit players kept working and were not penalised for relaying through the intruders
    expect(await waitFor(() => r.players.every((p) => (last(r, p) as { secret: string }).secret === 'plutonium-8'))).toBe(true);
  }, 30000);

  it('survives latency and message loss on the state path (retransmits via newer revs)', async () => {
    const r = await room(30);
    r.hub.setLatency(15);
    r.hub.dropRate(0.1);
    for (let i = 1; i <= 10; i++) { r.host.publish({ n: i }, true); await sleep(120); }
    r.hub.dropRate(0);
    r.host.publish({ n: 11 }, true);
    expect(await waitFor(() => r.players.filter((p) => (last(r, p) as { n: number } | undefined)?.n === 11).length >= 29, 8000)).toBe(true);
  }, 20000);
});
