import { describe, expect, it, vi } from 'vitest';
import { BigGuestLink, BigHostLink, viewOfRound } from '../src/app/biglink';
import { buildSeats, DEFAULT_BIG, evenTeams, parseRound, type LobbyPlayer } from '../src/app/big/proto';
import { createProgress } from '../src/app/bingo';
import type { SeatInfo } from '../src/bingo/types';
import { createMemoryMesh, type MeshPlayer } from '../src/mesh';
import { Autopilot } from '../src/sim/autopilot';
import { InputRecorder } from '../src/sim/replay';
import { NO_INPUT } from '../src/sim/types';
import { World } from '../src/sim/world';

const realYield = (): Promise<void> => new Promise((r) => setImmediate(r));
const HONEST = 18;

interface Climber {
  mesh: MeshPlayer;
  seat: number;
  cheater: boolean;
  link: BigGuestLink | null;
  seats: SeatInfo[] | null;
  ids: string[] | null;
  world: World;
  ap: Autopilot;
  rec: InputRecorder;
  progress: ReturnType<typeof createProgress> | null;
  claimed: Set<number>;
  lastLog: number;
}

describe('big room end to end (memory mesh, 5% loss, replay verification)', () => {
  it('confirms honest claims, disqualifies the cheater and releases its cells', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance', 'Date'] });
    try {
      const pump = async (ms: number) => {
        await vi.advanceTimersByTimeAsync(ms);
        await realYield();
      };
      const settle = async <T>(p: Promise<T>): Promise<T> => {
        let done = false;
        void p.then(() => (done = true), () => (done = true));
        for (let i = 0; i < 400 && !done; i++) await pump(20);
        return p;
      };
      const hub = createMemoryMesh();
      hub.setLatency(30);
      hub.dropRate(0.05);
      const host = await settle(hub.host('Host'));
      const climbers: Climber[] = [];
      const seed = 7;
      for (let i = 0; i < HONEST + 1; i++) {
        const mesh = await settle(hub.join(host.roomId, `P${i}`));
        climbers.push({ mesh, seat: -1, cheater: i === HONEST, link: null, seats: null, ids: null, world: new World({ seed }), ap: new Autopilot(0.8), rec: new InputRecorder(), progress: null, claimed: new Set(), lastLog: 0 });
      }
      await pump(500);

      const roster: LobbyPlayer[] = [{ id: host.authorId, name: 'Host', team: 0 }, ...climbers.map((c, i) => ({ id: c.mesh.authorId, name: `P${i}`, team: 0 }))];
      evenTeams(roster, 3);
      const { seats, ids, settings } = buildSeats(roster, { ...DEFAULT_BIG, mode: 'teams', teams: 3, minutes: 2, lines: 2, curses: false, seed, bots: 0 });
      expect(settings.verify).toBe(true);

      const hostLink = new BigHostLink({ mesh: host, settings, seats, ids, round: 1, onJoin: () => undefined });
      for (const c of climbers) {
        c.seat = ids.indexOf(c.mesh.authorId);
        c.mesh.onState = (raw) => {
          const st = parseRound(raw);
          if (!st) return;
          if (st.ids && st.wire.seats) {
            c.ids = st.ids;
            c.seats = st.wire.seats;
          }
          const v = viewOfRound(st, c.seats);
          if (!v) return;
          if (!c.link) {
            c.link = new BigGuestLink(c.mesh, c.seat, v, 1);
            c.progress = createProgress(v.card);
          } else c.link.ingest(v, st.logAck?.[c.seat]);
        };
      }

      const frames = Math.round(((settings.minutes * 60 + 3) * 1000) / (50 / 3));
      let simNow = 0;
      for (let f = 0; f < frames; f++) {
        const ms = f % 3 === 0 ? 17 : 16;
        simNow += ms;
        await pump(ms);
        const now = performance.now();
        hostLink.update(now);
        for (const c of climbers) {
          const link = c.link;
          if (!link?.view) continue;
          link.update(now);
          const playing = link.view.phase === 'play';
          const inp = playing && !c.cheater ? c.ap.next(c.world) : NO_INPUT;
          c.rec.record(inp);
          const evs = c.world.step(inp);
          if (c.cheater) {
            // Idles, but claims cells it never completed.
            if (playing && c.rec.tick > 700 && c.rec.tick % 300 === 0 && c.claimed.size < 3) {
              const cell = [0, 1, 3][c.claimed.size]!;
              c.claimed.add(cell);
              const seg = c.rec.flush();
              if (seg) link.send({ a: 'log', ...seg });
              link.send({ a: 'done', cell, tick: c.rec.tick });
            }
          } else if (playing && c.progress) {
            for (const e of evs) c.progress.onEvent(e);
            c.progress.onTick(c.world.tick());
            for (const cell of c.progress.newlyCompleted()) {
              const seg = c.rec.flush();
              if (seg) link.send({ a: 'log', ...seg });
              c.claimed.add(cell);
              link.send({ a: 'done', cell, tick: c.rec.tick });
            }
          }
          if (simNow - c.lastLog >= 2000 && link.view.phase !== 'over') {
            c.lastLog = simNow;
            const seg = c.rec.flush();
            if (seg) link.send({ a: 'log', ...seg });
          }
        }
      }
      // Let resends, verdicts and the 30 s claim timeout play out.
      for (let i = 0; i < 40 * 20; i++) {
        await pump(50);
        const now = performance.now();
        hostLink.update(now);
        for (const c of climbers) c.link?.update(now);
      }

      const view = hostLink.match.view(performance.now());
      const dq = new Set(view.dq ?? []);
      const cheater = climbers[HONEST]!;
      const honest = climbers.slice(0, HONEST);
      expect(cheater.link).not.toBeNull();
      expect(cheater.claimed.size).toBeGreaterThan(0);
      expect(dq.has(cheater.seat)).toBe(true);
      expect(view.done[cheater.seat] ?? 0).toBe(0);
      for (const c of honest) {
        expect(c.link, `P${c.seat} got the round`).not.toBeNull();
        expect(dq.has(c.seat), `honest seat ${c.seat} disqualified`).toBe(false);
      }
      let claims = 0;
      for (const c of honest) {
        for (const cell of c.claimed) {
          claims++;
          expect(view.owners[cell], `seat ${c.seat} cell ${cell} confirmed`).not.toBeNull();
        }
      }
      expect(claims).toBeGreaterThan(0);
      expect(hostLink.match.pendingClaims()).toEqual([]);
      hostLink.close();
      for (const c of climbers) c.link?.close();
    } finally {
      vi.useRealTimers();
    }
  }, 120000);
});
