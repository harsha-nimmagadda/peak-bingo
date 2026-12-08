# Peak Bingo — Design Spec

A seeded vertical-climbing platformer where every round is a race on a 5×5 bingo card of challenges. Each player
climbs the same mountain (same seed) on their own device at 60 FPS. Only small events go over the network
(cell completed, altitude, curse, emote), so there is no physics netcode.

Original setting: you are a small mountaineer in a puffy parka with a pick axe, climbing **Mt. Bingo**.
The game has no characters, names, art or sounds from existing games.

## The climb (src/sim)

- The mountain is 20 tiles wide (16 px tiles) between rock walls and has 100 floors. Each floor is a block row 4 tiles
  above the previous one. Floor 0 is solid ground. Floor 100 is the summit (flag, cheer).
- Each floor row mixes **ice** (break it by bumping your head on it from below), **slush** (breakable; you walk
  slowly on it), **rock** (unbreakable), **conveyors** (rock that carries you left or right) and **gaps**. Some floors
  replace part of the row with **moving clouds**. Every floor is guaranteed to have an opening: a gap of 2 or more
  tiles, or 2 or more ice/slush tiles in a row.
- Every 10th floor is a **camp**: a solid ledge with a flag and fruit, no enemies, and a guaranteed **curse scroll**
  pickup if curses are on.
- Hazards: **icicles** hang under blocks, shake when you walk under them and then fall. You can shatter one with the
  axe. **Frostmites** walk along floors. **Gale gulls** fly across in sine waves. **Snowrollers** roll, fall through
  gaps and grow.
- Getting hit knocks you back, stuns you for 0.6 s, gives 1.5 s of invulnerability and resets your smash chain.
  You never die, and you are never sent back to the start. Falling through gaps simply loses height.
- Biomes by height: foothills (0–19), pine (20–39), glacier (40–59), crystal caves (60–79), summit storm (80–100).
  Higher biomes have more enemies, narrower openings, more conveyors and clouds, and faster gulls.
- Feel targets: run 95 px/s with snappy acceleration. Jump apex is about 76 px, enough to clear one floor through a
  gap. Variable jump height. Coyote time 80 ms, jump buffer 100 ms. Bumping your head on ice smashes it and stops
  your rise. Air control at 70%. Slick curse = friction ×0.15. Heavy = jump ×0.8. Flip = left/right swapped.
- Everything is deterministic: same seed + same inputs → same world. No `Math.random`, no wall clock.

## The bingo (src/bingo)

- Card: 25 cells, centre is FREE. The other 24 come from a catalog of about 45 challenges, picked by seed and
  balanced to about 8 easy / 10 medium / 6 hard, with at most 6 per category and no excluded pairs.
  The cell layout is shuffled.
- Every challenge is measurable from SimEvents/TickInfo and has a progress bar (for example "Smash 12 ice: 7/12").
  Examples: reach floor 20/35/50, reach a camp, smash N ice, 3-chain / 5-chain, bonk N mites, jump over a gull,
  shatter 3 icicles with the axe, ride a cloud for 4 s, ride conveyors for 6 s, eat 3 berries, grab a gem,
  climb 10 floors without getting hurt, drop 3+ floors in one fall, bonk a wall 5 times, 40 jumps,
  stand still for 5 s on floor 15+, get hurt by a gull (a silly one), summit.
- **Lockout** (default): one shared board. The first seat to complete a cell owns it, shown in their colour.
  You win with a full line, or by owning 13+ cells, or by having the most cells when nobody can still make a line.
- **Race**: everyone fills their own copy of the card, and the first line wins.
- The host can set the round length (3/5/8 min), the lines needed (1 or 2), curses on/off and re-roll the seed.
- When time runs out: most lines, then most cells, then highest floor.

## Interaction without physics

- **Curses**: a curse scroll (camp floors, plus rare drops) gives one charge. Press curse to hit the **leader**:
  whiteout fog, slick boots, flipped controls or heavy legs, for 3.5–5 s. The host picks the target and the curse
  type is random from the pickup.
- **Ghosts**: rivals appear as coloured markers on the altitude ruler, and as translucent silhouettes when they are
  within view.
- **Feed**: "Ana claimed *Smash 12 ice*". You hear a chime when you claim a cell and a low blip when a rival does.
  When you're one cell away from a line, the needed cell pulses ("BINGO ALERT").
- **Emotes**: 8 quick emotes (wheel or number keys), shown above that player's ghost marker and in the feed.

## Modes

- **Solo vs bots**: a local MatchHost with 1–5 bots (easy/normal/hard). Bots don't run the sim. They gain altitude
  and complete cells over time at rates set by their level, which makes them believable rivals.
- **Online room**: PeerJS, 6-letter room code or invite link, up to 6 seats (humans or bots), chat. Uses the reused
  `src/net` layer (host-authoritative star topology).
- **Daily Peak**: seed = today's date (UTC). Race card, 5 minutes, no bots or curses. Score = cells × 100 + lines ×
  500 + best floor × 10, plus a time bonus if you get a line. Saves best score and a day streak in localStorage, and
  shows a shareable emoji grid (🟩⬜) result copied to the clipboard.

## Screens (src/app)

Title → (Solo setup | Daily | Host | Join) → Lobby → Play → Results → (Rematch | Lobby | Title).
Play HUD: timer, a mini card in the corner (tap or Tab to expand; your in-progress cells show progress fill,
claimed cells show owner colours and lock icons), feed toasts, curse button (when charged), emote button,
and touch controls on touch devices (◀ ▶ on the left; Jump, Axe and Curse on the right).

Controls: ←/→ or A/D to move, Z/Space/↑/W to jump, X/J to swing, C/K to use a curse, ↓/S to drop through a cloud,
Tab to view the card, 1–8 for emotes. Gamepad: stick or d-pad, A jump, X swing, Y curse, Back for the card.

## Module ownership

| Module | Owner | Contract |
|---|---|---|
| `src/sim/**`, `tests/sim.test.ts` | sim builder | `src/sim/types.ts` |
| `src/bingo/**`, `tests/bingo.test.ts` | bingo builder | `src/bingo/types.ts` |
| `src/render/**` | render builder (agy) | `src/render/types.ts` |
| `src/app/**`, `src/audio/sfx.ts`, `src/audio/music.ts`, `src/main.ts`, `index.html`, `src/style.css`, `public/**` | app builder | all of the above |
| `src/net/**`, `src/core/**`, `src/audio/synth.ts` | reused from notebook-games, do not edit | `src/net/api.ts` |

Contract files (`*/types.ts`) are fixed. If one truly needs to change, say so in your final report instead of
editing it.

Stack: Vite + TypeScript (strict), Canvas 2D, Web Audio (src/audio/synth.ts), PeerJS (src/net). No other runtime
dependencies. `npm run typecheck`, `npm test`, `npm run dev`.

## Big rooms (up to 100 players)

Small rooms (2–6) keep the PeerJS star. **Big rooms** use a torrent-style mesh (`src/mesh`, ported from the
P2PCast swarm). Discovery goes through WebTorrent trackers and Nostr relays, and each node keeps only a few
neighbours. The host floods signed state outward. Players' signed actions route back toward the host by hop
count. Chat floods the mesh with per-author rate limits. Bad peers are scored and banned, and an optional
password seals all traffic and hides the room.

- **Modes:** Race (everyone has their own card, first line wins) or **Teams** (2–6 colour teams play lockout
  against each other, and any teammate's completion claims the cell for the team). Lockout between
  individuals is only offered up to 8 players.
- **Lobby:** a host creates a big room and gets an invite link `#big=<roomId>` (plus `&k=<password>` for
  private rooms). Players join with a name, and teams auto-balance (the host can shuffle). People who join
  mid-round spectate until the next round.
- **Scaled HUD:** a top-10 leaderboard (individuals or teams) plus your own rank. Ghost markers show the
  top 5 and your 4 nearest climbers. The feed merges repeats ("12 climbers completed *Smash 8 ice*").
  Emotes only show for teammates.
- **Curses** in big rooms hit a random rival within ±4 floors of you, and each player can receive at most
  one curse every 6 s.
- **Anti-cheat:** each player streams a compressed input log (about 2 bytes/s). Claims count immediately,
  but the host replays the player's climb (deterministic sim, in a Web Worker) and revokes any claim the
  replay doesn't reproduce. That player is disqualified.
- **Limits:** if the host leaves, the room ends. Players behind strict NATs may need a TURN server
  (Settings), as in P2PCast.

| Module | Owner |
|---|---|
| `src/mesh/**` (contract `src/mesh/api.ts`) | mesh builder |
| `src/sim/replay.ts`, determinism fixes in `src/sim/world.ts`, `src/bingo/**` teams, big-room rules and `bigview.ts` | game builder |
| `src/app/**` big-room screens, links, HUD scaling, verifier worker | app builder |
