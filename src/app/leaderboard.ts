import type { MatchView } from '../bingo/types';
import { PLAYER_COLORS } from '../render/types';
import { COLOR_NAMES } from './consts';
import { h } from './dom';
import { cellsOf, isDq, rankSeats, rankTeams, teamOf, teamName } from './stats';

const colorOf = (i: number): string => (PLAYER_COLORS[i] ?? PLAYER_COLORS[0])[0];

/** Top-10 leaderboard for big rooms: individuals (race) or team rows (teams), plus "You: #N". */
export class Leaderboard {
  readonly el = h('div', { class: 'lb', attrs: { 'aria-label': 'Leaderboard' } });
  private sig = '';

  update(v: MatchView, me: number, limit = 10): void {
    const teams = v.settings.mode === 'teams';
    const rows: { key: string; dot: string; name: string; a: string; b: string; me: boolean; dq: boolean; n?: number }[] = [];
    let foot = '';
    if (teams) {
      for (const t of rankTeams(v).slice(0, limit)) {
        const myTeam = teamOf(v, me) === t;
        rows.push({ key: `t${t}`, dot: colorOf(t), name: teamName(t), a: `${v.teamLines?.[t] ?? 0}★`, b: `${v.seats.length ? cellsOfTeam(v, t) : 0}`, me: myTeam, dq: false });
      }
      const t = teamOf(v, me);
      if (t !== null) {
        const mates = rankSeats(v, v.seats.map((_, i) => i).filter((i) => v.seats[i]!.team === t));
        foot = `You: #${mates.indexOf(me) + 1} of ${mates.length} in ${COLOR_NAMES[t] ?? 'team'}`;
      }
    } else {
      const order = rankSeats(v);
      for (const i of order.slice(0, limit)) rows.push({ key: `s${i}`, dot: colorOf(v.seats[i]!.color), name: v.seats[i]!.name, a: v.lines[i] ? `${v.lines[i]}★` : '', b: String(cellsOf(v, i)), me: i === me, dq: isDq(v, i) });
      const rank = order.indexOf(me);
      if (rank >= limit) rows.push({ n: rank + 1, key: `s${me}`, dot: colorOf(v.seats[me]!.color), name: v.seats[me]!.name, a: v.lines[me] ? `${v.lines[me]}★` : '', b: String(cellsOf(v, me)), me: true, dq: isDq(v, me) });
      if (rank >= 0) foot = `You: #${rank + 1}`;
    }
    const sig = rows.map((r) => `${r.key}|${r.name}|${r.a}|${r.b}|${r.dq}`).join(';') + foot;
    if (sig === this.sig) return;
    this.sig = sig;
    this.el.replaceChildren(
      h('div', { class: 'lb-title', text: teams ? 'TEAMS' : 'TOP CLIMBERS' }),
      ...rows.map((r, n) => h('div', { class: `lrow${r.me ? ' me' : ''}${r.dq ? ' dq' : ''}`, style: { '--pc': r.dot } }, h('span', { class: 'lr-n', text: String(r.n ?? n + 1) }), h('i', { class: 'dot' }), h('span', { class: 'lr-name', text: r.name }), h('span', { class: 'lr-l', text: r.a }), h('span', { class: 'lr-c', text: r.b }))),
      ...(foot ? [h('div', { class: 'lb-you', text: foot })] : []),
    );
  }
}

function cellsOfTeam(v: MatchView, t: number): number {
  const seat = v.seats.findIndex((s) => s.team === t);
  return seat < 0 ? 0 : cellsOf(v, seat);
}
