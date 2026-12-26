# JerkWad Arena — quantum multiplayer Doom on yuccabucca.com

`arena/` is a standalone page (no React, no build step at runtime) that
generates multiplayer-ready ShapeShifter levels from two sliders and
hosts/joins Chocolate Doom netgames over the Cloudflare WebSocket relay.

```
arena/index.html   — the page (sliders, automap, PLAY, Public toggle, lobby)
arena/engine.js    — React-free bundle of the generator pipeline
                     (rebuild: scripts/build_engine.js after editing
                     wad_editor.jsx — same idea as index.html embedding)
workers/doom-relay — relay + lobby Worker (deploy once, see below)
```

## How it works

- **Level style** (V0.60) — three kinds of generated level:
  - *Corridors*: every room separate, joined by doored corridors (the only
    style before V0.60; these levels are byte-identical to before).
  - *Mixed*: a string of **complexes** — one room, or two to five rooms
    overlapped into a single intricate space — joined to each other by
    corridors.
  - *Overlapped*: everything overlapped that can be; one sprawling space.
  Overlaps are placed on purpose: the shared floor is a real opening, no room
  is buried, an older room keeps its centrepiece when it can, and nothing
  lands on a corridor's doorway. The style rides in the **two low bits of the
  seed**, so a joiner still needs only `{seed, rooms, enemies}`.
- **Terrain** (V0.61) — how much the floors rise and fall:
  - *Flat*: every room on one level, as before.
  - *Rolling* (the default): rooms a few steps apart, short flights of stairs
    in the corridors, overlapped rooms terraced one step at a time, and
    **windows** — a gallery in the higher room that looks down into the next.
  - *Steep*: long flights, **lifts** (press the face at the bottom; walk on at
    the top), drops of a storey or more.
  Every room stays reachable on foot, both ways. The terrain rides in the
  seed's **next two bits** (bits 2–3), exactly as the style does, so the lobby
  and the relay are unchanged and a joiner still needs only
  `{seed, rooms, enemies}`. A hand-made level carries `relief` in its
  description, with any floors you pinned in the editor and the windows you
  drew. Rules and numbers: `.claude/skills/doom-verticality/SKILL.md`.
- **Skylines** (V0.62) — the two yards with towers in them (Terraced Heights,
  City Block) have walls the height of a house and open sky above, so the
  towers stand against the sky instead of against 500–700 units of wall.
  Nothing to choose: it is how those rooms are built now. A level with either
  room in it is a different WAD from the one V0.61 built for the same seed, so
  — as with terrain — **host and joiner must run the same engine**: deploy the
  page and `engine.js` together.
- **EDIT IN SHAPESHIFTER / BUILD MY OWN** (V0.60) open the full editor
  (`../?arena=1`) with the level on screen, or empty. The editor's green
  **ARENA** button brings the level back here as a **CUSTOM LEVEL**. What you
  placed is kept exactly; the arena only adds what a netgame cannot start
  without (player 2–4 starts, deathmatch starts, an exit if there is none).
  A level with rooms and nothing in them is stocked like a generated one.
  The hand-off is `localStorage` on your own device.
- **Hosting a hand-made level** — there are no three numbers to rebuild it
  from, so its *description* (rooms, connections, things; a few KB packed) is
  stored by the relay with the lobby entry and each joiner fetches it and
  builds the WAD locally. **This needs relay build `relay-4`** — the page
  checks `/api/health` and refuses to publish a hand-made level to an older
  relay rather than let joiners build the wrong map. What a joiner receives
  is treated as hostile: size-capped inflate, then rebuilt field by field
  from a whitelist (`arenaSanitizeLevel`) before the generator sees it.
- **LOAD .WAD** (V0.63) plays a map out of a .wad file — a classic Doom 2
  map, a PWAD from the community, or a level you saved from the editor. A file
  with several maps shows a picker (Hexen-format and UDMF maps are listed but
  cannot be played). The map is drawn on the Level map with its things, the
  stats line says "loaded MAP12 from x.wad", and the hint lists what had to
  change for this engine: textures and flats the game does not have get stand-ins,
  things of unknown types are left out, Boom sector types are converted, broken
  lines are repaired or dropped. The nodes, blockmap and reject are always
  rebuilt here. Starts the netgame needs (P1–P4, four or more deathmatch starts)
  are added on open floor. PLAY works solo straight away; **hosting needs relay
  build `relay-5`** for any map that packs to more than 60000 characters (11 of
  the 32 Freedoom maps; the biggest packs to 158k) — on relay-4 the page says so
  and still hosts the smaller ones. The joiner rebuilds the WAD from the packed
  map and gets the host's WAD byte for byte. EDIT IN SHAPESHIFTER opens the map
  in the editor as a base layer: edit its things, put rooms beside it, join them
  with teleporters, drop an Exit Pillar on it, then ARENA brings it back.
  A PWAD's own textures, sprites and music are not carried.
- **Size.** The rooms slider goes to 100. GENERATE shows the measured budget and PLAY
  is disabled if a level comes out over 100% — it would build and start, then lose
  collision at the far end. Measured at 100 rooms (blockmap, average and worst of 6
  seeds, V0.62; steep re-measured in V0.64):

  | | flat | rolling | steep |
  |---|---|---|---|
  | corridors | 91% (99) | 94% (101) | 90% (97) |
  | mixed | 66% (73) | 66% (72) | 82% (87) |
  | overlapped | 40% (44) | 41% (45) | 52% (57) |

  Stairs and galleries are extra lines, so terrain costs a few percent; at the very top
  of the slider about one rolling corridor seed in six lands just over. **Steep** levels are
  built round up to four big landscapes (lakes, canyons, mountains, a dam, a castle), and
  each costs what four to six rooms do — so in the corridor style, past 70 rooms, each
  takes the place of up to six, and a 100-room steep level has about 76 rooms in it. GENERATE rolls
  again (up to three times) when that happens, and only then asks for fewer rooms, a
  flatter terrain or a more overlapped style.

- **GENERATE** draws a 31-bit seed from `crypto.getRandomValues` and makes one
  call to the engine's `etherBuildLevel(..., mode: 'arena')` (rooms slider →
  room count, enemies slider → monster count; difficulty tier derives from
  enemy density). The director places everything on the built map by the
  deathmatch rules in `.claude/skills/doom-level-design/SKILL.md`: P1–P4
  together in the start room, **ten** deathmatch starts spread as far apart
  as the level allows and kept empty, a shotgun within reach of every start,
  the power weapons far from each other in defensible rooms with one box of
  ammo each, small ammo along the routes, sparse health, armour and a single
  soulsphere far apart, no backpacks, and the exit in the deepest room.
- Every level is lit by the **light plan** (V0.59): daylight under sky,
  roofed rooms dimmer the further they are from the start, dark corridors
  with lit doorways, glowing teleporter pads, torch flicker in the crypts.
  The arena always uses the `classic` mood — it is not a setting, because a
  joiner has to rebuild the same bytes from `{seed, rooms, enemies}` alone.
- The page renders a classic **automap image** of the real generated
  geometry (bright walls, faint passable lines, color-coded things).
- **Determinism is the multiplayer trick**: the whole pipeline is seeded,
  so a JOIN rebuilds the host's WAD locally, byte-for-byte, from just
  `{seed, rooms, enemies}`. Nothing is uploaded anywhere. (Chocolate Doom
  SHA1-checks WADs between netgame peers — determinism is what makes the
  check pass. Host and joiners must be on the same deployed version of
  the site, or the checksums won't match.)
- **PLAY** stores the WAD in IndexedDB and opens `play/` with
  `-server -nodes N` pointed at a fresh relay room
  (`/api/newroom` → `wss://…/api/ws/<room>`). The game starts when N
  players are connected. **Public** additionally registers the level in
  the lobby; **private** rooms never appear anywhere — the room id is
  unguessable (Durable Object id + signature).
- The **Public arenas** table polls `/api/lobby/list` every 12 s: name,
  size, live player count (read from each room's Durable Object), and a
  JOIN button that rebuilds the level and connects as a client.
- No relay deployed / offline → the page degrades to solo PLAY.

## Deploying the relay + lobby (one time)

Run these on your OWN computer (Mac/Windows/Linux) with Node.js
installed — NOT on the web host. Wrangler only uploads the Worker to
Cloudflare's edge; the Worker never runs on your cPanel/shared host.

```
cd workers/doom-relay
npx wrangler login                   # opens a browser to authorize
npx wrangler secret put DOOM_KEY     # PROMPTS for the value — paste it, don't
                                     # put it on the command line.
                                     # generate one: openssl rand -hex 32
npx wrangler deploy                  # routes doom.yuccabucca.com/* (see wrangler.toml)
```

Free plan note: `wrangler.toml` uses `new_sqlite_classes` for the two
Durable Objects — the free Workers plan requires SQLite-backed DOs.
(`new_classes` errors with `code: 10097`.) No code change needed; the
storage API is identical.

DNS: add a `doom` subdomain record in Cloudflare — Type `A`, Name
`doom`, IPv4 `192.0.2.1` (a reserved placeholder; the Worker route
intercepts before any origin), **Proxied** (orange cloud). Requires
yuccabucca.com's DNS to be on Cloudflare's nameservers. The arena page
defaults to `doom.yuccabucca.com`; override with `arena/?relay=other.host`
for testing.

## API summary (worker)

```
GET  /api/health                  → { ok, build, time }        is the relay live + which build
GET  /api/echo   (WS upgrade)     → echoes frames back         WebSocket transport probe
GET  /api/newroom                 → { room }                  create signed room id
GET  /api/room/<room>             → { room, gameStarted, players }
WS   /api/ws/<room>               → per-room packet relay (Durable Object)
POST /api/lobby/register          → { ok }    body: { room, name, seed, rooms,
                                               enemies, maxPlayers, dm, level?,
                                               kind?, label? }
                                    level (relay-4): packed hand-made level,
                                    base64url, <= 60000 chars, 40 kept at once
                                    relay-5: <= 400000 chars (a loaded map),
                                    stored in 100000-char parts; kind 'wad' +
                                    label [A-Z0-9_]{1,8} mark a loaded map
GET  /api/lobby/list              → { levels: [ …entry, players ] }   custom: true (relay-5: kind, label), never the level itself
GET  /api/lobby/level/<room>      → { level }                 relay-4: the packed level for a custom entry
```

`health` and `echo` exist to diagnose "cannot connect". `health` is a plain GET
that proves DNS + the Cloudflare route + the worker; `echo` is a WebSocket that
proves the upgrade actually works through Cloudflare — the part a plain HTTPS
check can't see. The play page's connection-failure screen runs both and shows
which one broke:

- both fail → DNS, the `doom.yuccabucca.com/*` route, or the worker is down.
- health ok, echo fails → the worker was not redeployed with this code (the
  pre-fix build 500s every upgrade), or WebSockets are disabled for the zone.
- both ok but the game won't start → the Doom netgame layer, not the relay.
  In practice this meant the host had already launched; see *Netgame notes*.

**Diagnose from your own machine** (this repo, any Node 14+, no installs):

```
node scripts/check-relay.js
```

It tests DNS/route/worker, room signing, the WebSocket upgrade, and a real
game socket separately, then tells you which layer broke and what to do.

**Redeploy after pulling this** (`cd workers/doom-relay && npx wrangler deploy`).
Confirm it took by opening `https://doom.yuccabucca.com/api/health` — it should
report `"build":"relay-2"`. `DOOM_KEY` persists across deploys; don't re-set it.

### Note on the Cloudflare WebSockets setting

There is a toggle at **Network → WebSockets** in the dashboard, but it is ON by
default on every plan including Free, so it is rarely the cause. If plain HTTPS
to the relay works (the arena shows a green light) while WebSockets fail, the
far more likely explanation is a worker still running the pre-fix code that
called `routerObject.fetch(path, request)` with a relative URL string: the
modern module-workers runtime rejects that and 500s every upgrade, while HTTPS
routes keep working. Redeploying is the fix.

Lobby entries expire after 4 h, or after 10 min with zero connected
players. Room ids are signed with DOOM_KEY (vendored silentspacemarine
scheme) so private rooms can't be enumerated.

## Netgame notes

**The joiner-black-screen bug (build P10).** Vanilla Doom has no late join: once
the server launches, anyone arriving is refused with "not in waiting start
state" and lands on a black screen. The play page used to hand the host a
single-tap START button in the top bar — and because Chocolate Doom's "waiting
for players" screen is drawn by the textscreen library, which does NOT render
to the canvas in this build, the host saw pure black, assumed a hang, and
pressed it. That one tap started the match with nobody in it and locked out
every joiner.

`scripts/check-netgame.js` reproduces this end to end (real engine, two real
browser pages, a local port of the relay's routing) and is the regression
guard. Three scenarios:

```
node scripts/check-netgame.js                     # both peers must reach "game started"
SCENARIO=earlystart node scripts/check-netgame.js # host taps START early: must NOT strand the joiner
SCENARIO=forcestart node scripts/check-netgame.js # deliberate override: joiner must fail GRACEFULLY
```

**Mid-game disconnects (relay-3).** Two bugs in the relay's session table made
a game die a few seconds in, with every player booted:

- Sessions were keyed by uid and only ever ADDED when the uid was unknown. The
  engine re-opens its socket after any blip (`net_websockets.c` clears
  `inittedWebSockets` in `WebSocketClose` and on a failed send, then reconnects
  on the next packet) and keeps the SAME uid — so the relay went on routing to
  the dead socket, both peers fell silent, and Doom timed them out. The uid is
  now rebound to whichever socket the packet actually arrived on.
- The close handler assigned an **undeclared** `i`. Worker modules are strict
  mode, so it threw `ReferenceError` on every close: sessions were never
  cleaned up, and each disconnect added to the dashboard's error count.

`SCENARIO=blip node scripts/check-netgame.js` severs a socket mid-game and
asserts nobody is dropped. With `RELAY_LEGACY=1` (the pre-fix logic) it
reproduces the failure exactly — `doom: 9, disconnected from server` on the
joiner and `doom: 12, client timed out` on the host. `SCENARIO=sustain` holds a
game for 40s. **These need a worker redeploy**; confirm with `/api/health`
reporting `"build":"relay-3"` or later.

**Hand-made levels (relay-4).** `cd workers/doom-relay && npx wrangler deploy`,
then `/api/health` should report `"build":"relay-4"`. `DOOM_KEY` persists;
do not set it again. `node scripts/check-relay-lobby.mjs` runs the lobby code
against in-memory storage, and `scripts/check-arena-flow.mjs` runs the arena
page, the editor and that same lobby code together in a browser and compares
the host's WAD with the joiner's.

**Loaded maps (relay-5).** Same command: `cd workers/doom-relay && npx wrangler
deploy`, then `/api/health` should report `"build":"relay-5"`. A Durable Object
storage value is limited to about 128 KiB, so a big map is kept in parts
(`blob:<room>` = `{parts:n}`, `part:<room>:<i>`); replacing, unregistering and
expiry remove every part. `check-relay-lobby.mjs` covers it (run against the
relay-4 code it fails seven named checks).

The fix: the host's start control moved onto a WAITING FOR PLAYERS overlay that
shows the live count from `/api/room/<room>`, and starting without everyone
needs a second, explicitly-labelled tap. Joiners now handle `doom: 9`
(disconnected) and `doom: 7` (connect failed), which previously had no handler
at all — that is why a failed join sat on black with no solo escape.

- The doom server peer is always uid **1** on the relay; joiners connect
  with `-connect 1` (the WebSocket transport resolves addresses via
  `atoi`). The play page handles this via `?join=1`.
- Joiners don't pass `-warp/-skill/-deathmatch` — the server's settings
  propagate at launch.
- All peers must load the identical PWAD (see determinism above).
- Chocolate Doom is vanilla: 4 players max, and the game only begins once
  the host's `-nodes N` count is reached.
