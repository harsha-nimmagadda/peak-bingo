# Peak Bingo

Climb Mt. Bingo, smash ice, and race your friends to fill a 5×5 card of challenges.

Every player climbs the same seeded mountain on their own device, so no physics goes over the network.
Only small events do: claimed cells, altitude, curses and emotes. See [SPEC.md](SPEC.md) for the full design.

- **Lockout** (one shared card; the first player to complete a cell owns it) or **Race** (everyone fills their own copy).
- **Solo vs bots**, **online rooms** (PeerJS room code or invite link, up to 6 players), and a **Daily Peak** with a streak and a shareable grid.
- **Curses** (Whiteout, Slick, Flip, Heavy) that you throw at the leader, plus ghost markers and emotes.
- Desktop (keyboard and gamepad) and phone (touch controls). Installable as a PWA.

## Run

```bash
npm install
npm run dev      # dev server (also on your LAN for phones)
npm test         # unit + balance tests (Vitest)
npm run build    # type-check + static build into dist/
```

Deploys to GitHub Pages via `.github/workflows/deploy.yml`.

## Controls

←/→ or A/D move · Z/Space/↑ jump · X swing the axe · C use a curse · ↓ drop through a cloud · Tab show the card · 1–8 emotes.
On a gamepad: A jumps, X swings, Y uses a curse, Back shows the card.

## Layout

| Path | What it does |
|---|---|
| `src/sim` | Deterministic platformer: tower generation, physics, enemies and the autopilot |
| `src/bingo` | Challenge catalog, cards, progress trackers, the authoritative `MatchHost` and bots |
| `src/render` | Pixel-art Canvas renderer, sprites, tiles and icons (all drawn in code) |
| `src/app` | Screens, HUD, input, game loop and round links (local, host, guest) |
| `src/net` | PeerJS room layer, reused from notebook-games |
