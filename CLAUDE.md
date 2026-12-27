# JerkWad / ShapeShifter / EtherWad

A mobile-first, single-file React app for building playable **Doom WAD levels** in the
browser. Three generations of tooling live in this repo, all inside `wad_editor.jsx`:

| Layer | What it is | Status |
|---|---|---|
| **JerkWad** (`WadEditor`) | The original vertex/linedef-level WAD editor with a random dungeon generator (`generateDungeon`). | Legacy — still compiled in, reachable only in code. V0.21 was its last pure version. |
| **ShapeShifter** (`ShapeShifter`) | Room-composition editor: place preset rooms on a canvas, drag them together to **fuse**, connect with corridors/teleporters, drop things, BUILD → validated map → PLAY/SAVE exports a vanilla-Doom WAD. | The main app. |
| **EtherWad** (`EtherWad`) | Automated level generator on top of the ShapeShifter engine. Quantum-random entropy, room-count/enemy/difficulty dials, generates overlapping compositions with intelligent thing placement, hands off to ShapeShifter for editing. | Newest layer (V0.53+). |

Current version: **V0.66** (see the version `<span>` in the ShapeShifter/EtherWad headers).
Multiplayer pieces carry their own stamps: player page **P19** (`play/index.html`), engine
**E2** (`scripts/engine-patches/`; the pages ask for its files by fingerprint, not by this
name), relay **relay-6** (`BUILD` in the worker).

## Repo layout

```
wad_editor.jsx   — the entire app (~10k lines). Source of truth.
index.html       — DEPLOYED ARTIFACT. wad_editor.jsx minified + embedded inline.
                   Never hand-edit the embedded JS; rebuild it (see below).
arena/           — multiplayer level generator + lobby page (ARENA.md)
  index.html       the page; it decides nothing about a level's bytes, it calls the engine
  engine.js        BUILT from wad_editor.jsx (scripts/build_engine.js)
play/            — the in-browser Doom player (PLAY.md)
  index.html       player page: boot, controls, netgame status (build P19)
  *-doom.{js,wasm} BUILT engine (scripts/build-doom-wasm.sh + engine-patches/)
  freedoom2.wad    IWAD
workers/doom-relay/  — Cloudflare Worker: WebSocket relay + lobby (relay-6)
scripts/         — build, deploy, validators (see Testing)
  engine-patches/  the netcode patches applied to upstream doom-wasm + README
  lib/             stack.js (local test stack), arena-level.js (the engine outside a
                   browser), browser.js (which browser the checks drive), gen.js, sky.js, walk.js
package.json     — dev tooling only (npm install); the site ships no npm code
                   `overrides` patch sharp / undici / ws, which miniflare 4.x pins to
                   vulnerable versions; drop them once a miniflare release pins
                   fixed ones (`npm view miniflare@latest dependencies`).
                   `allowScripts` approves esbuild / puppeteer / workerd install
                   scripts (npm 11+ blocks them by default; puppeteer's fetches
                   Chrome), pinned: bumping one means `npm install-scripts approve <pkg>`.
ARENA.md PLAY.md DEPLOY.md — multiplayer, player, deploying
CLAUDE.md        — this file.
.claude/skills/doom-level-design/SKILL.md
                 — the level-design rules the director follows, with sources.
                   Read it before touching thing placement, key doors or a structure.
.claude/skills/doom-verticality/SKILL.md
                 — height: the elevation plan, stairs, lifts, windows, terraces.
                   Read it before touching anything that changes a floor.
.claude/skills/doom-landscapes/SKILL.md
                 — lakes, canyons, mountains, a dam, a castle: how they are painted,
                   how steep levels are built round them, and the player-box walk.
```

### Branches

- `main` — the V0.57 line with the multiplayer rework; merged into `doom-player` in V0.66.
- `doom-player` — where the work since V0.57 lives (V0.66). Newest.
- `claude/jerkwad-development-JJfrT` — Claude's designated development branch. PRs flow from here.
- `EtherWad`, `ShapeShifter`, `Shapeshifter-July26` — user-created lines; the user merges
  PRs across these. **Before starting work, check which branch has the highest `V0.xx`**
  (`git grep -o "V0\.[0-9]*" <branch> -- wad_editor.jsx | sort -u`) and merge it into the
  working branch first. Branch state moves between sessions.

## Build pipeline (source → deployed index.html)

`index.html` loads React 18 UMD from unpkg, then runs the minified app inline between the
exact marker lines `      try {` and `      } catch (e) {` inside its boot script, and
mounts `ShapeShifterApp`.

Rebuild steps (Node + esbuild; puppeteer for e2e) — both scripts are committed:

```
node scripts/build_app.js /tmp/app.js    # wad_editor.jsx → minified bundle
node scripts/build_html.js /tmp/app.js   # splice into index.html + refresh build meta
node scripts/build_engine.js             # arena/engine.js — React-free generator bundle
node scripts/stamp_assets.js             # fingerprints of the engine files, into the pages
```

`npm install` once provides esbuild (and the test tooling). `ESBUILD=<path>`
overrides; `/tmp/node_modules/esbuild` is still honoured.
`build_html.js` fails loudly if the `      try {` / `      } catch (e) {` markers move.

Bump the version string (`V0.xx</span>`, appears in both ShapeShifter and EtherWad headers)
on every user-visible change.

## App structure

```
ShapeShifterApp (export default)
└── JerkwadRoot                    — routes between the two views
    ├── ShapeShifter               — the editor (default view)
    │   ├── RoomDesignerModal      — custom room preset designer
    │   └── props: { handoff, onClearHandoff, onOpenEther }
    └── EtherWad                   — the generator (ETHER button)
        └── makeEtherSource()      — QRNG entropy bucket
WadEditor                          — legacy JerkWad editor (not routed, kept compiling)
```

- **Handoff**: EtherWad → `onEditInShapeShifter({rooms, connections, things})` →
  `JerkwadRoot` stores it → ShapeShifter's `useEffect` adopts it and clears it.
- **Custom presets** persist in `localStorage['ssCustomPresets']`; JerkwadRoot re-reads
  them for EtherWad's room pool.

## The map generator (`generateShapeShifterMap(roomSpecs, connectionSpecs, thingSpecs)`)

The heart of everything. Single deterministic pass (own seeded `rand()`), roughly:

1. **Room setup** — palette/zone, feature assignment (user `feature` wins, else random),
   per-feature overrides (ceiling height, light, palette).
2. **Fusion detection (5b)** — two rooms fuse when their OUTLINES overlap
   (`convexOverlapDepth >= 1`, a separating-axis test), not their bounding boxes: two
   octagons whose boxes cross at the corners stay separate rooms. Fused rooms get
   `_fused=true`, floors equalized, `trimLayers=0`. What happens to the feature is
   decided by `fusedFeatureFate` — see "Fusion" below.
3. **Sector allocation** — `allocSec` per room: outer, trim rings, feature sector,
   buildings (plinth/cap/roof/tiers/bay shelter/interior/throat/lift/mezz),
   terrains, pillars.
4. **Geometry emit** — `emitWall(x1,y1,x2,y2, frontSector, backSector|null, props)`.
   - Non-fused rooms: polygon perimeter walk (with corridor door cutouts + headers),
     trim rings, feature ring, terrain rects, building facades, pillars.
   - Fused groups: **32-unit grid rasterization** (7a). Cells → sectors; cell boundaries →
     walls. Islands (terrains/pillars/buildings) are stamped into the grid.
     "Precise" buildings (footprint fully owned, checked at exact cell centers) instead
     punch a `PRECISE` hole and get the full detailed facade emit.
   - Touching rooms (7b): shared wall segments split + merged into two-sided passable lines.
   - **Final compaction**: unused vertices and sidedefs are dropped and everything is
     renumbered. The collinear merge (7e) leaves the vertices it merged away; before
     V0.59 they stayed in the map and every one was a T-junction.
5. **Resolve pass (8b)** — assigns lower/upper textures from floor/ceiling deltas
   (STEP1 / STARTAN2 / SUPPORT2 / per-sector riser overrides via `gridRiserTex`).
   Sky-to-sky uppers suppressed. Two-sided middles stripped (8c) except DOORTRAK/SW1EXIT.
6. **Doors** — corridor doorBody sectors get DR-1 (special 1) + DOOR1 uppers; headers cap
   the upper at exactly 72 so the DOOR1 panel never tiles.
7. **Things** — user things pass through verbatim; **Exit Pillar markers (type 32000)**
   are converted to SW1EXIT posts (see below) and stripped. P1 auto-added if missing.
8. **Safety nets** — fragment cleanup (any sector whose walls don't close → walls
   converted one-sided to the surviving neighbor), then orphan-sector + degenerate-line
   pruning.

### Hard-won invariants (violate these and geometry breaks)

- **Winding**: the FRONT sidedef must be on the geometric RIGHT of `v1→v2`. Node builders
  use this to assign subsectors; wrong winding = sky bleed / broken loops (V0.40, V0.45).
- **IDs are array indices**: `'v3'`/`'sd12'`/`'l7'` ↔ index. `vById`/`sdById` and the
  `lineByVerts` map rely on this — never renumber without updating them (V0.46 perf).
- **Texture heights**: DOOR1 is 64×72 (headers cap door uppers at +72). BIGDOOR* are 128
  tall (building bay shelters cap at plinth+128, V0.54). SW1EXIT switch posts are 64 wide.
- **Open sectors need floor ≤ ceil**: sky rooms must set `ceilH` above the tallest
  structure (cityblock is `+512` for skyscraper tiers, V0.50). Solid (floor==ceil)
  pillars may exceed the sky plane; open ones may not.
- **Every open area has one skyline and an eave** (V0.65), and everything under the sky a
  sky ceiling: a one-sided wall is as tall as the sector in front of it, and sky hides what
  is behind the line it ends at. See "The skyline".
- **Nested terrains**: a terrain rect strictly inside another emits against the smallest
  container, not the room floor (V0.50). Pillars inside terrains use `enclosingId`.
  Identical-size overlapping rects are user error and will break.
- **Two-sided middle textures render as impassable-looking glass** — the resolve pass
  strips them; don't add them back.
- **A level's bytes must not depend on the browser.** The arena never transfers
  a level: every player rebuilds it from the seed, and Doom's lockstep netcode
  kills the game for everyone when two builds differ. So nothing that can
  influence generated output may use `Math.sin/cos/tan/atan*/hypot/pow/exp/log`
  or `**` (engines disagree in the last digit — use `DMath`, defined at the top
  of `wad_editor.jsx`, or plain arithmetic), nor `sort()` with a comparator
  that calls the PRNG (how often it is called is engine-specific — use
  Fisher-Yates), nor `Math.random`/`Date`. `scripts/check-determinism.js`
  lints for all of these and runs the pipeline under V8, JavaScriptCore and
  SpiderMonkey. Before V0.57 Chrome and Safari disagreed on 37% of levels.
- **Everything snaps to 32** (rooms, footprints, fusion grid). Building `plinthW` must
  stay 32 so precise-fused plinths land on grid-cell boundaries.
- **No auto-exit, no auto-secret** (V0.52): levels only get an exit where the user (or
  EtherWad) placed an **Exit Pillar** thing (type 32000, THINGS→PLAYER). BUILD warns
  once for missing P1 and once for missing Exit Pillar (two-stage confirm).

### Room features (the `feature` field)

Random pool: none, platform, pit, altar, cathedral, crusher, colonnade, pool, crypt,
liminal, reactor, gallery, throne, mausoleum, foundry, observatory, sewer, lake, garden,
sky, courtyard, plaza, ziggurat, lift.

Preset-only additions: depot, canal, bunker, cityblock, terrain, **catacombs, library,
chasm** (V0.54), and `custom` (Room Designer).

Highlights of the "architect" systems:
- **courtyard/cityblock**: buildings with plinth/facade/parapet, enterable sheds (door
  throat + DOORTRAK trim), multi-room offices (partition + lintel doorway), working
  SR-62 lifts to mezzanines, skyscrapers with wedding-cake setback tiers + spires,
  rooftop tanks/antennas/vents, streetlamps, industrial silo/tank props, bay-shelter
  porches over doors.
- **canal**: sunken liquid channels + raised bridge deck.
- **lake**: temple pillars enclosed in the water sector, marble centerpiece, stepping stones.
- **terrain**: rolling hills from tightly packed undulating trim rings, open sky.
- **chasm**: damaging liquid pit crossed by a grate walkway (nested-terrain demo).

### Room Designer (`RoomDesignerModal`)

Form + live SVG preview editing a `customSpec`:

```js
{ palette: {floor, ceil, wall, accent},   // texture overrides
  floorH, ceilH, light, hasSky,
  pillars:  [{dx, dy, radius, top, tex}],   // top: 0 = full column, >0 = raised block
  terrains: [{dx, dy, hw, hh, dh, kind, floorTex, special}] }  // dh<0 pit, >0 platform
```

ARCHITECT generators stamp mathematically even patterns (RING ×6/×8, GRID 2×2/3×3,
QUAD PITS, ZIGGURAT nested tiers). Saved presets appear as amber chips in PLACE with a
✎ edit chip. `customSpec` must be threaded through **every** rooms→specs mapping
(BUILD, connect-probe, addPreset) — it has been dropped twice (V0.51, V0.52).

### EtherWad

- **Entropy**: `makeEtherSource()` fetches 1000 bytes from
  `https://www.random.org/integers/...` (free, CORS-OK), seeds a Mulberry32 PRNG per
  generation. Falls back to `Math.random` on network failure (status shown in UI).
- **Layout** (`etherGenerateLevel`): rooms picked from presets + customs. Three ways to
  grow, all in the one function:
  - `fuseChance: 0` — corridor-only. Byte-identical to every version since V0.57.
  - `fuseChance: 0..1` — each room rolls: overlap an earlier room, or corridor.
  - `complexes: true` (V0.60) — a string of COMPLEXES (one room, or 2–5 overlapped)
    joined by corridors; rooms of different complexes keep 160 apart.
  Overlaps are placed by `placeOverlap` (V0.60): 14 tries on the compass points and
  diagonals, kept only if the shared floor is walkable, nobody's centre is covered, the
  room is off every corridor lane, and scored by what `fusedFeatureFate` says the older
  room keeps, then by compactness. No fit -> corridor. It places rooms and connections only.
- **Everything else is the director** (`etherBuildLevel`, V0.58) — see the next section.
- **ADD AREAS extends geometry only** — existing monsters/goodies are preserved, only
  the P1/Exit markers are re-stamped to the new extremes (V0.54).

## Fusion (reworked in V0.59)

Dragging rooms over each other is ShapeShifter's signature move, and until V0.59 it
was the least trustworthy path: every one of 280 preset pairs failed a geometry check.
What it does now:

- **Later room wins the floor.** A grid cell belongs to the LATEST room whose outline
  contains its centre. Everything else follows from that one rule.
- **What survives** (`fusedFeatureFate(room, laterOutlines)`, shared by the generator
  and the editor canvas):
  - `FUSE_ISLAND` (canal, plaza, depot, bunker, courtyard, cityblock, custom, chasm,
    amphitheater, crossfire, keep, catacombs, library, colonnade, cathedral) — kept;
    islands a later room covers are simply not stamped. A room with a pit deeper than
    24 keeps its terrain whole or not at all (half a pit has no stairs).
  - `FUSE_RING` (platform, sky, pit, altar, pool, crypt, lake, reactor, gallery,
    liminal, garden, throne, mausoleum, foundry, observatory, sewer) — the centre ring
    is kept if it clears every later room, shrinking in 32s (`_featInset`) down to a
    128-wide centre. Otherwise the room is built plain.
  - ziggurat, lift, terrain, crusher — still stripped.
  The canvas says which: a dashed cyan ring = kept, "feature shrunk to fit",
  or red "overlap too deep: built plain".
- **Connectivity is by group, not by pair.** A union-find over corridors, teleporters
  and WALKABLE fusions (`convexOverlapIsWalkable`: the shared area is at least 96 wide
  somewhere) drives both corridor rescue and the guarantee. A failed corridor between
  two rooms already in one group needs nothing; otherwise any member of one group may
  reach any member of the other.
- **Teleporter pads are reserved when the link is promised** (`holdTeleporter`), so the
  guarantee never counts a teleporter that later has nowhere to stand. Fused rooms may
  hold pads, on floor they still own.
- **Corridors meet a fused room at its GRID wall** (`gridWall`) — a slanted wall
  rasterizes up to 32 away from the outline, and a corridor that stopped at the outline
  ended 2 units short of the room.
- 7c (phantom walls) skips fused rooms and probes behind the wall, not on it; the
  precise-building test looks one cell further out so a facade on the seam names the
  right yard.

Measured, 24 rooms, 30–40 levels each at 25 / 45 / 70% overlap: mislabelled walls
~7 a level -> **0**; levels with an unclosed sector 18/30 -> **0**; T-junctions ~400 a
level -> **0**; rooms reachable 93% (worst level 78%) -> **100%**; inescapable pits 0.
Vertex count on a 70% level: 1410 -> 560. `scripts/check-fusion.js` fuses every preset
with a plain room from every side (298 pairs) and is the guard; the V0.58 engine fails
288 of 288.

## The light plan (V0.59)

Rules and numbers are in SKILL.md §7b. In the generator:

- **5d, before sector allocation** — one light per ROOM: sky rooms 192–224; roofed
  rooms fall with `lightDepth` (BFS steps from the P1 room, 0..1); start >= 160,
  exit >= 192; contrast across doors; then continuity across `seamPairs` (any two rooms
  whose outlines come within 32 — fused, touching, or a slanted wall the grid closed
  up), which runs LAST because a hard line across one floor is the thing the eye will
  not forgive. Torch-lit themes may get fire flicker.
- **During emit** — trim rings step from wall to centre; corridors are 32 under the
  dimmer end and may blink; lintels are room + 32 (key doors 255 + glow); pads glow.
- **Final pass** — hazards glow, open sky >= 176, nothing walkable under 96.
- `opts.mood` (`bright` / `classic` / `dark`) -> `MOODS` (shift, depth slope, effect
  rate). EtherWad has a Light select, ShapeShifter a cycling button before BUILD; the
  handoff carries it. **The arena never sets it** (determinism).
- The plan draws from its own `lrand()`. Geometry for a seed is identical at every mood
  — keep it that way: never call `rand()` from light code.
- The map now returns `lightPlan = { mood, start, exit, rooms: [...] }`; the director
  summarises it in `report.light`.
- Pitfall met twice here: `rooms.map(roomBBox)` passes the INDEX as `shrink`.

## Height: the elevation plan (V0.61)

Rules, numbers and sources are in `.claude/skills/doom-verticality/SKILL.md`. In short:

- **`opts.relief`**: `flat` | `rolling` | `steep` -> `RELIEFS`. Flat skips the whole pass
  and is byte-identical to V0.60 (checked with the two new presets held out of the
  pool). A room may carry a pinned floor (`elev`, via `clampElev`); pins on a flat level
  run the pass as `manual`, where only pinned rooms move.
- **Pass 5** — plateaus (rooms that overlap or touch) walked from the start room, a step
  per corridor clipped to what the corridor's length can carry, loops relaxed, then
  terraces inside each plateau (one <= 24 step per ring of rooms, so 5b no longer
  equalises a fused group's floors when there is relief or a pin).
- **Corridors carry the difference**: door (own room's floor) · landing · treads ·
  landing · door, risers `[8, 16…]`, or landing · lift · landing (SR 62 on the low face
  with FRONT = the landing, WR 88 at the top, the lift rests high). `co.pieces` /
  `co.bodySet` replace the single body sector on a climbing corridor.
- **`MAX_LIFTS = 20`** corridor lifts a level: vanilla moves 30 platforms at once, and a
  monster can trigger 88.
- **Windows** are connections with `kind: 'window'`: the higher room gets a 128-wide
  gallery across the gap ending in a slot with a 32 sill. Block-monsters, never
  impassable, no middle texture. Placed AFTER the connectivity guarantee.
  `etherProposeWindows` (no RNG) proposes them whenever the director has relief;
  unbuilt ones are pruned from `connections`; `dirGraph` ignores them.
- **Own RNG** (`erand`). Never call `rand()` from height code: the plan view must not
  depend on the relief.
- **`map.heightPlan`** / `heightText()` -> `report.height`, the EtherWad panel, the
  ShapeShifter BUILD hint, the arena stats line.
- **Dials**: EtherWad Relief select (default rolling), ShapeShifter cycling button
  (default flat; a hand-off sets it), arena Terrain select (default rolling).
  ShapeShifter also has FLOOR ▼ / ▲ on a selected room and a WINDOW link kind.
- **EtherWad draws one `seed` per level** and hands it over with the relief;
  ShapeShifter keeps building with it (`levelSeedRef`), so the floors things were placed
  on are the floors they stand on after BUILD.
- New presets: **Terraced Heights** (`terraces`) and **Sunken Court** (`sunkencourt`).
  Adding them changed which rooms every seed picks — levels are not comparable with
  V0.60 seed for seed, only engine for engine (`OLDPOOL=1` in the signature script).

## The skyline: ceiling trim round open areas (V0.65)

Rules, renderer facts and numbers are in the verticality skill, §7b. In short:

- Rooms under open sky that share a seam are one **area** (`skylines()`, `skyAreaOf`): one
  wall top `T`, one sky plane `S`, one daylight. From the wall inwards: `eaveId` (a real
  ceiling at T − 16, 16 deep, faced with a STEP texture), `rimId` (sky at T, only when
  S > T), the yard. The eave runs over openings into roofed rooms too, so sky never ends on
  a roof or a bare wall. (Replaces V0.62's rule that raised the rim to a roofed neighbour.)
- **To give a room tall sky and low walls**: set `r._skyRim` where its ceiling is set.
  Everything standing in it must have a sky ceiling, solid blocks included.
- New sector kinds must join the same lists: `outerIdToRoomIdx`, the 7c / 7d lists,
  `wallTexBySector`, `roomRegionOf`, `rimWidth`, `lightPlan` / `heightPlan`.
- A shop's doorway has 8 of sky at its own roof height in front (`sillSec`); a porch is
  open and its door is a block (`doorSec`). Both were slabs of wall up to the yard's sky.
- Guard: `check-sky.js` (SKYLINE, TRIM, CHIMNEY, DAYLIGHT, HEAD, CUT — the last casts 72
  rays from every spot a player can stand on, `scripts/lib/sky.js`).

## Engine files carry a fingerprint (player build P18)

A phone kept an old `.wasm` beside a new `.js` (the host caches scripts for hours and
says nothing about wasm) and died with "LinkError: import function a:Od must be callable".

- `scripts/stamp_assets.js` writes a hash of each engine file into the page that loads it
  (`ASSET_V` in `play/index.html`, `engine.js?v=` in `arena/index.html`). **Run it after
  every `build_engine.js`** (deploy does; `--check` is in the gate).
- The player reloads once past the cache if the pair still does not match, then says what
  to do. Guard: `check-player-assets.js` (a real browser cache, deploy A then B).
- Browser checks pick a browser through `scripts/lib/browser.js`: an installed Chrome first,
  never one newer than the Mac can run. None that starts = SKIPPED (exit 2), not a failure.
- `deploy.js` refuses options it does not know, and compares the live engine files after
  the upload.

## Maps from .wad files (V0.63)

Somebody else's map is untrusted input that ends in two places that do not forgive:
Chocolate Doom (an I_Error on any texture, flat or thing type it lacks) and a joiner's
browser (which must rebuild the host's WAD byte for byte). Everything is in the engine
(`wad*` / `arenaBuildImported` / `arenaOpenLevel`, exported by `build_engine.js`).

- **Three stages, none skipped.** `wadDirectory` / `wadReadMap` read the file with every
  offset checked against its length (one map at a time; Hexen-format and UDMF maps are
  listed but refused, by name). `wadSanitizeMap` is the **trust boundary**: idempotent,
  returns id-form `{map, report}`. `buildWad` always builds OUR nodes, blockmap and
  reject — the file's node lumps are never read.
- **What the sanitizer does**: merges vertices that share a position; drops lines with a
  missing vertex / side / sector or no length; turns a back-only line round; makes the
  two-sided flag follow the back side; flags to `0x1ff`; a manual door (1, 26–28, 31–34,
  117, 118) on a one-sided line does nothing; unknown wall textures -> an IWAD stand-in
  (by name hint, else a hash of the name), **an unknown two-sided middle -> `-`** (a
  stand-in in an opening is drawn through floor and ceiling); unknown flats -> stand-in;
  sector types outside vanilla's set -> Boom damage bits 5–6 = 7 / 5 / 16, secret bit 7 =
  9, else 0; unknown thing types dropped, flags to `0x1f`; caps (`WAD_LIMITS`, 4M blockmap
  cells). Line actions over 141 are kept and reported (vanilla ignores them).
- **The IWAD's names** (963 textures, 240 flats) are a generated block in wad_editor.jsx
  (`IWAD-NAMES-BEGIN`). `node scripts/gen-iwad-names.js` rewrites it, `--check` guards it.
- **`BSP_WORK_LIMIT`** (1e9 scorer steps, 400000 points): a hostile map whose lines all
  cross each other is refused in ~3 s instead of building forever. Measured work: 100-room
  steep corridor level 12M, 300 rooms 41M, the biggest Freedoom map 6.9M.
- **Transfer form 'JWM1'** (`wadMapBytes` / `wadBytesRaw`): magic, 8-byte label, five u32
  counts, then the five lumps as a WAD holds them; packed deflate-raw + base64url
  (`arenaPackBytes`). `arenaOpenLevel` tells it from a hand-made level's JSON by the magic
  after inflating (4 MB ceiling, counted as it inflates). Host and joiner both call
  `arenaBuildImported(bytes)` = sanitize -> `wadAddStarts` -> map.
- **`wadAddStarts`**: P1 nearest the middle if missing, P2–P4 nearest by walk depth,
  deathmatch starts by farthest-point (up to 8), all on `canStand` floor, integer maths.
- **Arena page**: LOAD .WAD -> a picker for multi-map files -> the map on the Level map
  canvas, "loaded MAP12 from x.wad", the LOADED MAP tag, notes on what changed. PLAY solo,
  host (relay-5 for anything over 60000 packed characters) or EDIT IN SHAPESHIFTER.
- **ShapeShifter "base map"**: ⇪ LOAD WAD draws the map as a layer; its things join
  `thingsList` (`fromBase`); rooms dropped on it move east of it; a TELEPORTER link joins
  a room to a tapped spot (`BASE_LINK = '@map'`, `bx`/`by`, snapped to open floor at
  the tap). BUILD = generator for the rooms + `wadStitchLevel`: overlap refused by name
  (lines crossing or one inside the other), generator tags moved above the map's, both
  maps concatenated, 64×64 GATE1 pads (WR 97 facing out, sector 8, a landing) carved at
  both ends, an Exit Pillar on the map carved into a 64×32 SW1EXIT post, P1 added if
  missing. ARENA sends the stitched map back as a loaded map.
- **Export fix found on the way**: PLAY / SAVE / DOOM exported `thingsList` instead of
  the built map's things — dropping BUILD's auto P1, the generator's stock for an empty
  level and every teleporter landing (teleporters went nowhere). `exportMap(previewMap)`
  now strips markers and unknown types from what was built.
- **Relay `relay-5`**: levels up to 400000 characters, stored in 100000-character parts
  (`part:<room>:<i>`, a Durable Object value is capped near 128 KiB); `register` keeps
  `kind: 'wad'` and a `[A-Z0-9_]{1,8}` label; the lobby row says "loaded map · MAP12".
  Since V0.66 the relay is `relay-6` and the page publishes levels only to relay-5 or later.
- Measured: all 32 Freedoom maps import with nothing replaced, pack to 32k–158k
  characters (11 over 60k), build in <= 0.4 s at 6–47% of the engine budget, and boot in
  the real engine (MAP01, 07, 12, 20, 28, 30 tried).

## Landscapes (V0.64)

Rules, measurements and gaps are in the `doom-landscapes` skill.

- **Seven presets** with `land: true`: Great Lake, River Canyon, The Mountain, The Dam,
  Castle, The Spire (all outdoors) and Great Hall. Anyone can place them in ShapeShifter;
  the generator deals them only when `relief === 'steep'` (`landDeal`, up to 4 a level,
  the first one is the hub). Flat and rolling levels choose the rooms they always did.
- **`paintLand`** labels a 32-unit cell lattice with styles and draws the outline with cut
  corners. A painter is an entry in `LAND_PAINTERS`; `LAND_FEATURES` has its rim, sky and
  smallest size; `LAND_THEMES` its colours (one theme a level). Own dice, seeded by one
  `rand()` drawn only for land rooms.
- **`landSettle` then `landSnug`** remove places a player could get into and not leave.
  `landSnug` is the one that matters: it moves a player's box over the drawn outline.
- In the generator: `r.land` / `r.land.secs`, `landAt(r, x, y)`; painted cells are
  `'PRECISE'` holes in the fusion grid; generic columns and pads keep off them.
- **`map.landGoals[roomIdx]`** — the best spot (summit, deck, keep). An exit marker at a
  landscape's centre is built at its goal.
- **The player is a box** (`scripts/lib/walk.js`, `check-walk.js`): 32 × 32 × 56, on the
  highest floor he touches, under the lowest ceiling he touches. Reachability by sectors
  missed two real bugs; use the walk for any "can he get there" question.
- `dirWalk` and the validators no longer treat a lift as joined to everything it touches:
  only to floors within a step of where it stops (`G.liftLows` / `G.liftStep`).

## The arena: styles and hand-made levels (V0.60)

All in the engine (`arena*` functions, exported by `build_engine.js`); `arena/index.html`
only calls them.

- **A generated level is still a pure function of `{seed, rooms, enemies}`.** The style
  (`ARENA_STYLES`: corridor / mixed / overlap) is the seed's two low bits
  (`arenaSeedWithStyle`, `arenaStyleOfSeed`) — no fourth number, no relay change.
  `arenaBuildLevel(seed, rooms, enemies)` is the one call host and joiner make.
  **V0.61: the relief is the next two bits** (`ARENA_RELIEFS`, `arenaReliefOfSeed`;
  `arenaSeedWithStyle(seed, style, relief)` clears four low bits, and no relief named
  means flat). Host and joiner must run the same engine: a V0.60 joiner would build a
  flat level from a steep seed, and nothing checks for that yet.
- **A hand-made level travels as a description**, not a WAD: `arenaPackLevel` (JSON ->
  deflate -> base64url, <= 60000 chars) on the host, `arenaUnpackLevel` (inflate with a
  2 MB ceiling) on the joiner, and both then call `arenaBuildCustom`.
- **`arenaSanitizeLevel` is the trust boundary.** It rebuilds the spec field by field
  from a whitelist (ids, three room types, known features, clamped sizes, texture-name
  pattern, capped lists; V0.61: room `elev`, link kind `window`, level `relief`). Nothing from the relay — or from localStorage — reaches the
  generator without going through it. Add a room field? Add it there or it is dropped.
- **`arenaBuildCustom`** keeps what the author placed; stocks a level that has only
  markers; otherwise adds just P2–P4, deathmatch starts (if < 4) and an exit (if none).
- **Editor round trip**: arena -> `localStorage.jerkwadArenaEdit` -> `/?arena=1`
  (`JerkwadRoot` adopts it; `ShapeShifter arena` shows the green ARENA button and BUILDs
  with one fixed `arenaSeedRef`) -> `localStorage.jerkwadArenaLevel` -> `arena/?custom=1`.
- **Relay `relay-4`**: `register` takes an optional `level` (bounded, opaque, stored under
  `blob:<room>`, 40 at a time, expires with the entry); `list` only flags `custom`;
  `GET /api/lobby/level/<room>` serves it. The page refuses to publish a hand-made level
  to an older relay. (`main` had another "relay-4" that kept no levels; see V0.66.)

## The player's touch controls (build P17)

`play/index.html`: a motion wheel (walk + gradual turn) and two small buttons under
FIRE, STRAFE and RUN (hold = momentary, tap = lock). The engine is never rebound:
`syncInput()` computes the set of keys that should be down from the wheel vector and
the buttons, releases before pressing, and `releaseAllInput()` drops everything on blur.

**Controls are driven by touch events and consume `touchstart`** (P17). Pointer events
with `preventDefault` do not stop Chrome's long press: it selected text, raised the
selection handles and cancelled the pointer, leaving the wheel dead and a key down.
Do not move a control back to pointer events, and do not add a control that relies on
`click` inside `.pad` — a consumed touchstart never becomes a click (WPN acts on the
touch). Also: nothing on the page is selectable, `contextmenu`/`selectstart` are
refused, and `releaseTouchHeld()` frees anything a finger held once no finger is down.
Guard: `scripts/check-player-input.js` (real multi-touch, long presses included).

## The director (V0.58) — what goes in the rooms

`etherBuildLevel({ rng, presets, roomCount, enemyCount, difficulty, fuseChance, seed,
mode: 'sp' | 'arena' })` is the one entry point; the EtherWad panel, the arena page and
every validator call it. It returns `{ rooms, connections, things, map, report }`.

```
etherGenerateLevel      layout only
  -> dirGraph           room graph, depth from the start; exit = deepest room
  -> dirPlanLocks       key doors on the path to the exit, keys down side branches
  -> generateShapeShifterMap
  -> dirProbe/dirWalk   the BUILT map: what sector is here, what can walk where
       reachability from the start; start/exit moved if the build disagrees; rebuild once
  -> dirPlaceThings     monsters, weapons, ammo, health, keys, starts (rules: SKILL.md)
  -> dirKeyProgress     replay the keys on the built map; drop a lock that cannot be
                        opened, or that can be walked around; rebuild
  -> dirApplyThings
```

Things to know before changing it:
- **It works on geometry, not room centres.** A thing dropped "somewhere in the room"
  landed in a pillar, in nukage or on a roof about one time in seven. Every spot is a
  `canStand` test on the built map, inside the set reachable from the start that can
  still reach the exit.
- **Connections carry `key: 'blue'|'yellow'|'red'`** -> `KEY_DOORS` -> DR 26/27/28 doors
  with DOORBLU/DOORYEL/DOORRED tracks and lintels (pass 8d). Rescue corridors never carry
  a key. ShapeShifter passes `key` through like any other connection field.
- **Thing flags are meaningful now** (skill tiers, ambush). The three ShapeShifter
  mappings use `t.flags == null ? 7 : t.flags`; do not go back to `| 7`.
- **Arena determinism**: the level is a pure function of `{seed, rooms, enemies}`. It
  must not read the deathmatch checkbox or anything else the joiner does not have.
- `report` feeds the EtherWad stats panel (`directorText`) — monsters per skill,
  ambushers, ammo ratio, weapons, key doors, and `notes` for anything it had to give up
  (rooms left empty, locks removed, a start that moved).

## Testing

`scripts/` holds the committed validators. All are headless Node, all take
`[seeds] [rooms]`-ish args, all exit non-zero on failure. Run the battery after any
generator change:

```
node scripts/build_engine.js            # arena/engine.js — validators load THIS, rebuild first
node scripts/check-load.js 30 8         # topology closes, no inverted sectors, WAD lumps complete
node scripts/check-textures.js 20 14    # every flat/texture exists in freedoom2.wad namespaces
node scripts/check-skybleed.js 20 14    # no unpainted ceiling gaps, no sky-ceilinged door lintels
node scripts/check-tjunctions.js 8 14   # no vertex mid-linedef (cracks / missing wall)
node scripts/check-tutti.js 12 14       # no texture shorter than the span it is painted on
node scripts/check-traps.js 12 14       # nowhere you can get into and never out of
node scripts/check-structures.js        # EVERY preset alone, joined from all four sides
node scripts/check-void.js 12 14        # every wall faces the sector it names
node scripts/check-design.js            # things stand, pickups reachable, locks have keys, economy adds up
node scripts/check-engine-boot.js 100   # the REAL engine loads a generated level (puppeteer)
MODE=sp node scripts/check-engine-boot.js 24   # ...and a single-player level with key doors
node scripts/check-spawns.js            # no player start inside solid geometry / without headroom
node scripts/check-reachability.js      # every room reachable from P1 through doors/teleporters
node scripts/check-fusion.js            # EVERY preset fused with a plain room, from every side
node scripts/check-heights.js           # stairs climb, lifts can be called, windows are for looking, tall yards show their sky, every room both ways
STYLE=mixed node scripts/check-heights.js 10 16     # ...terraces in overlapped rooms (and STYLE=overlap)
node scripts/check-walk.js 12 16        # a PLAYER-SIZED box walks it: corridors (every gap x rise), levels, presets
ONLY=levels RELIEF=steep STYLE=mixed node scripts/check-walk.js 30 16   # ONLY=corridors|levels|presets
node scripts/check-land.js 6            # landscapes painted, repeatable, tall and wet enough; steep levels built round them
ONLY=presets node scripts/check-sky.js  # every open-air room: one skyline, trimmed all round
ONLY=levels STYLE=mixed RELIEF=steep node scripts/check-sky.js 14 20   # ...in levels, and nothing behind the sky
node scripts/check-light.js 30 14       # the light plan: doorways, depth, seams, hazards, effects
MOOD=dark node scripts/check-light.js 30 14      # ...and the other two moods (bright | dark)
# the editor's overlapped path — every check takes FUSE=<0..1>, and all are hard failures now
FUSE=0.45 node scripts/check-void.js 20 24
FUSE=0.45 node scripts/check-tjunctions.js 8 24
FUSE=0.45 node scripts/check-reachability.js
FUSE=0.45 node scripts/check-light.js 30 24
FUSE=0.25 node scripts/check-skybleed.js 12 14
# the arena's other two styles — STYLE=mixed|overlap works on every validator
STYLE=mixed node scripts/check-void.js 20 24
STYLE=overlap node scripts/check-reachability.js
# height — RELIEF=rolling|steep works on every validator, alone or with STYLE= / FUSE=
RELIEF=steep node scripts/check-void.js 20 24
RELIEF=steep node scripts/check-tutti.js 12 24
RELIEF=steep STYLE=mixed node scripts/check-reachability.js
RELIEF=rolling node scripts/check-fusion.js
RELIEF=steep node scripts/check-engine-boot.js 60
node scripts/check-arena.js             # styles + relief in the seed, hand-made levels rebuild byte for byte, hostile input
node scripts/check-relay-lobby.mjs      # the relay's lobby code on in-memory storage
node scripts/check-arena-flow.mjs       # arena page + editor + that lobby, in a browser: host WAD == joiner WAD
node scripts/check-editor-heights.mjs   # FLOOR pin, WINDOW link, relief button, EtherWad Relief -> editor, in a browser
node scripts/check-xss.js               # lobby names, a relay's build name, ?relay= : text, never markup
node scripts/check-player-assets.js     # a phone with yesterday's engine files gets today's game
node scripts/check-player-input.js      # the wheel and STRAFE | RUN bar, real multi-touch
node scripts/check-wad-import.js        # every IWAD map (our nodes vs theirs), hostile maps, fuzz, packing, stitching
node scripts/check-editor-wad.mjs       # ShapeShifter: LOAD WAD, edit things, a room + teleporter, export, to the arena and back
MODE=wad MAP=MAP12 node scripts/check-engine-boot.js     # the real engine plays an imported map
MODE=wad HOSTILE=all node scripts/check-engine-boot.js   # ...a damaged one, through the importer (RAW=1: without it, must FAIL)
node scripts/gen-iwad-names.js --check  # the IWAD name tables in wad_editor.jsx match play/freedoom2.wad
node scripts/check-determinism.js 1 8,16   # same bytes in V8 / JavaScriptCore / SpiderMonkey (+ source lint)
```

`check-tjunctions.js` counts every vertex in the map, so a vertex nothing uses is
reported as a crack. That is deliberate — it is how the orphan vertices were found.

`check-determinism.js` needs a second JS engine to compare against: macOS has
`jsc` built in; on Debian/Ubuntu `apt install libjavascriptcoregtk-bin
libmozjs-115-dev`. With none it still lints and exits 2 (skipped).

### Multiplayer

After ANY change to `play/index.html`, `arena/index.html`, the worker or the
engine patches:

```
node scripts/check-relay-logic.js    # the relay's protocol + level storage under workerd (2 s, no browser)
node scripts/check-netplay.js        # ~5 min: every way a game has died, played for real (JOBS=n games at once)
node scripts/check-boot.js           # the page boots, shows its download, survives it stalling
node scripts/check-xss.js            # lobby names, ?relay=, a relay's build name stay inert text
node scripts/check-netgame.js        # does a game START (+ SCENARIO=earlystart|forcestart)
```

- `check-netplay.js` is the battery; each line is one `check-session.js
  --local` run (real pages + real WASM engine + the real Worker file under
  workerd via Miniflare) with one fault injected and an expected outcome.
  `ARENA.md` has the scenario table. `--full` adds the two 30 s timeout cases.
- **workerd needs macOS 13.5**, and the user's Mac has 12: there `check-relay-logic.js`,
  `check-session.js --local`, `check-netplay.js` and `dev-stack.js` say SKIPPED (exit 2,
  `e.skip` from `startRelay`). `wrangler deploy` only warns and works. So a relay change
  has to pass those checks HERE before it is pushed; nothing downstream will catch it.
- `check-session.js` alone targets the **deployed** site by default. In a
  sandbox the browser reaches it through `HTTPS_PROXY`; the hosts
  `yuccabucca.com` and `doom.yuccabucca.com` must be allowed.
- `node scripts/dev-stack.js [--chaos]` is the same stack to play by hand.
- Negative controls are built in — swap one layer for a previous build and the
  same test must fail: `WORKER=<old index.mjs>` (the relay;
  `git show 954c39e:workers/doom-relay/index.mjs` is relay-2),
  `ENGINE=<dir with old binaries>` (the engine), `JERKWAD_SITE=<another
  checkout>` (pages + engine + IWAD: `git worktree add /tmp/old <rev>`).
- The lessons that cost the most time here: a hand-written PORT of the relay
  cannot show a bug its author does not already know about (run the real
  file); closing a socket from the server side is the one failure the engine
  happened to handle (inject faults below the browser too — the chaos proxy);
  and a fix that needs two deploys must be tested against the OLD other half,
  because that is the state the world will actually be in for a while.

Deploying: **`node scripts/deploy.js`** runs the whole pipeline (build → validate →
stage → package → upload → Worker → verify). See `DEPLOY.md`. `--dry-run` stops before
uploading; `--code-only` skips the ~31 MB engine + IWAD. The publish set is an allowlist
inside that script — `dist/` is rejected if it contains anything the manifest doesn't name.

**A validator that can't fail is worse than none.** Twice now a check has read 0/N
because it was inspecting field names the map never had (`frontSidedef` instead of
`front`) or forgiving the exact case it was written to catch. Always run a *negative
control*: rebuild the engine with the fix reverted and confirm the number moves.
`check-skybleed.js` honours `JERKWAD_ENGINE=<path>` for precisely this.
`ENGINE_SRC=<patched copy of wad_editor.jsx> ENGINE_OUT=<file> node scripts/build_engine.js`
builds the broken engine without touching `arena/engine.js` (V0.61; the ten controls
run for `check-heights.js` are listed in the verticality skill).

**A page that freezes with no error may be the browser's compiler** (V0.65). Pausing the
debugger shows nothing, and the same code runs fine in Node. Launch with `--js-flags=--trace-opt`
under `stdbuf -oL` (a killed browser loses its buffered log) and look for a function that
starts compiling and never completes. Run each variant several times: one run proves nothing.

**And a statistic needs its noise measured.** `check-light.js` compared the average
light of rooms near the start with rooms far from it, bar 8, measured 8 — it had been
passing on the edge. Adding one dim preset to the pool moved the average three points
and failed it with the falloff intact. It now compares each room with the average for
its own theme, prints the standard error, and its bar sits between the engine (+5 to
+13) and the same engine with the depth slope removed (-5 to +1).

**Headless generator harness** (no browser): esbuild-transform `wad_editor.jsx` to CJS,
stub React, append `module.exports = { generateShapeShifterMap, buildSectorLoops, ... }`,
then `eval` in a function wrapper. Assert on the returned `{vertices, linedefs, sidedefs,
sectors, things}`. Standard checks:
- `buildSectorLoops(map).size === map.sectors.length` (topology: every sector closes)
- no sector with `floorH > ceilH`
- no duplicate vertex-pair linedefs / zero-length lines / collinear overlaps
- feature-specific counts (pits, pillars, DOORTRAK lines, special-11 exit lines…)

**Puppeteer e2e**: inline local React UMD into index.html (replace the unpkg script
tags), drive buttons by text. BUILD is a **three-click flow** when P1/Exit are missing
(P1 warn → Exit warn → build). To verify exported WADs, hook
`HTMLAnchorElement.prototype.click` to capture the blob URL from PLAY/SAVE, fetch its
bytes, and parse the WAD directory (SECTORS = 26 B/entry, LINEDEFS = 14, THINGS = 10).
Stub `fetch` for random.org when testing EtherWad.

**Lesson from V0.51**: "walk check clean" is not enough — assert the *expected features
actually exist* in the output.

## Version history (condensed)

- V0.21 `main`: last pure JerkWad (random dungeon generator, vertex editor).
- V0.22–V0.31: ShapeShifter born — presets, fusion, corridors, teleporters, things,
  walk-check, WAD export.
- V0.32–V0.35: fusion preserves island features → buildings → crisp precise facades.
- V0.36–V0.39: rooftop clutter, canal bridge, streetlamps, enterable shops with
  trimmed doors.
- V0.40–V0.45: sky-bleed winding fix, Working overlay, safe-area padding, Lake/Cathedral
  detail, fused-corridor doors + header fix, internal lifts + mezzanines, skyscrapers,
  multi-room offices.
- V0.46–V0.48: **O(N²)→O(N)** build (80 s → 1.3 s for 25 fused rooms), fragment safety
  net, cell-accurate precise check — 49-room fused maps build clean in <10 s.
- V0.49–V0.51: Room Designer + Architect patterns + skyscraper setback tiers; customSpec
  plumbing fixes.
- V0.52: fuse-safe custom rooms; **no auto-secret/auto-exit**; Exit Pillar marker.
- V0.53: **EtherWad** — QRNG entropy, generate/add-areas, handoff to editor.
- V0.54: bay-shelter door trim, catacombs/library/chasm themes, add-areas keeps
  monster count flat.
- V0.66: **`main`'s multiplayer work merged in, and one game in every browser.**
  - *Merged*: engine E2 (30 s patience, reconnects by itself, says goodbye, refuses a joiner
    whose level differs), the in-game status screens, wake lock and download retry of player
    P13, and the tooling that plays real games against the real Worker file.
  - *Determinism, extended*: `DMath` and Fisher–Yates now also cover landscapes, height, the
    skyline and imports. Before: 3 of 18 levels differed between Chrome and Safari, 15 of 18
    in Firefox. `check-determinism.js` builds generated levels in every style and relief,
    hand-made ones and loaded maps in three engines.
  - *Relay-6*: both lines had a different "relay-4". On `main`'s, a hand-made level would
    have been accepted and dropped in silence. The page publishes levels only to relay-5 up.
  - *Player P19*: P13's screens with P14–P18's controls, layout and fingerprints. A relay's
    build name never reaches markup, on the waiting screen either (new, found while merging).
  - *Generator, three rare faults the new dice turned up*: the exit post could stand 8 off a
    cliff in a landscape and shut the only way out behind it (now a player can walk all the
    way round it); a block or a column on the fusion grid could stand hard against a roofed
    neighbour, where the eave has to run; plaza planters up to 144 wide were ground nobody
    could reach (80–112 now).
  - Every seed builds a different level than in V0.65.
- V0.65: **ceiling trim round open areas, and a game that survives an update.**
  - *Seen in play*: sky hanging in front of rooms from high ground, wall tops at different
    heights round one yard, slabs of wall standing over shop doors and porches.
  - *Rules*: one skyline, one sky plane, one daylight per open area; a 16-deep eave with a
    moulding along all of it, openings included. Walls off their skyline: up to 42% -> 0.
  - *Player P18*: engine files are asked for by fingerprint; a mismatched pair heals itself.
  - *Security*: a link naming a hostile relay could run script on the site (`play/?ws=`,
    `arena/?relay=`). Both are text now; `check-xss.js` attacks them and is in the gate.
  - *BUILD froze the page* on some levels in Chrome 158: its optimizing compiler, on its own
    thread, never finished `buildSectorLoops`. The edge choice is now `nextLoopEdge`; keep it
    a separate function with plain loops. The output is identical.
  - *Tooling*: `check-sky.js`, `check-player-assets.js`, `scripts/lib/browser.js` (the
    downloaded Chrome does not run on macOS 12), `deploy.js` option guard.
  - Every level with an open room differs from V0.64; the plan view does not.
- V0.64: **landscapes, and stairs you can walk down.**
  - *Fixed*: the player stuck at the bottom of a stair corridor (48 of headroom where the
    lowest tread meets the door's ceiling — every flight with 32-deep treads, downhill);
    the block in the middle of Terraced Heights' stairs (an escape step for a pit that was
    a staircase); hollows in Rolling Hills; a start on top of a depot crate.
  - *Seven landscapes*, drawn to measurements of two hand-made outdoor maps.
  - *Steep levels are built round them*: open space 1.3M -> 4.3M, water 5% -> 13%, height
    you can walk inside the largest one 21 -> 316, median overlook 40 -> 101 (corridor
    style, 16 rooms). Exits on summits, windows onto open country.
  - *EtherWad*: the budget estimate knows about steep levels and complexes.
  - *Validators*: `check-walk.js`, `check-land.js`, `scripts/lib/walk.js`.
  - Flat levels without Terraced Heights are byte-identical to V0.63; rolling ones have
    the same rooms and differ by the stair fix. Steep seeds build different levels.
- V0.63: **maps from .wad files — played, hosted, and built onto.**
  - *Import*: a reader that checks every offset, a sanitizer that turns anything vanilla
    would stop on into something it plays (stand-in textures and flats, open openings,
    dropped unknown things, mapped sector types, repaired lines), our own nodes always.
  - *Arena*: LOAD .WAD, a map picker, the map drawn on the Level map, PLAY / host / join
    (host and joiner build the same WAD), EDIT IN SHAPESHIFTER and back.
  - *ShapeShifter*: a loaded map as a base layer — edit its things, add rooms beside it,
    join them with teleporters, drop an Exit Pillar on it, BUILD, PLAY, SAVE, ARENA.
  - *Relay-5*: 400000-character levels in parts; loaded maps labelled in the lobby.
  - *Fixed*: PLAY/SAVE dropped the auto P1, the auto stock and every teleporter landing.
  - *Validators*: `check-wad-import.js` (nine negative controls),
    `check-editor-wad.mjs`, `MODE=wad` / `HOSTILE=` / `RAW=1` on `check-engine-boot.js`,
    loaded maps in `check-arena-flow.mjs`, relay-5 in `check-relay-lobby.mjs`.
    Generated levels are byte-identical to V0.62.
- V0.62: **the sky rim — tall yards show their sky.** Seen in the real engine, not by
  any check: Terraced Heights' walls were 704 tall and the City Block's 512, so the
  towers stood against wall. A low-sky rim along the walls (ring on a plain room, grid
  cells on a fused one), lintels inside it, raised for roofed neighbours and windows up
  to 416. Wall in front of a sky more than 448 up: ~8400 units a level -> 0.
  `check-heights.js` gained SKYLINE; four negative controls.
- V0.61: **height — an elevation plan, stairs, lifts, windows, terraces and towers.**
  - *The plan*: a relief dial (flat / rolling / steep) in all three apps; rooms at
    different floors, the start at zero, steps clipped to what each corridor can carry.
    16 rooms span ~150 (rolling) / ~380 (steep) in the corridor style.
  - *Climbs*: stair corridors (8 then 16 risers, 32–64 treads) and lift corridors
    (62 / 88), at most 20 lifts a level. Ridden and climbed in the real engine.
  - *Windows*: a gallery in the higher room looking down into the next; EtherWad and
    the arena propose them, ShapeShifter has a WINDOW link.
  - *Terraces*: overlapped rooms keep their own floors, one step apart.
  - *Structures*: Terraced Heights (three terraces, zig-zag stairs, two towers) and
    Sunken Court (gallery round a sunken floor).
  - *Editor*: FLOOR ▼ / ▲ pins a room; the header now fits a 360-wide phone (the fifth
    button had pushed BUILD off the edge).
  - *Arena*: Terrain select, relief in seed bits 2–3, auto re-roll when a 100-room
    level lands a few percent over the blockmap limit.
  - *Validators*: `check-heights.js`, `check-editor-heights.mjs`; `RELIEF=` on all the
    others; `check-reachability.js` models lifts; `check-light.js` recognises stair
    landings at doors and judges depth within a theme; `check-arena.js` section F.
  - *Found on the way*: a pin on the start room raised the whole level (AUTO rooms
    inherited it); EtherWad's panel never showed heights; label-less rooms drew
    "undefined" on the canvas.
- V0.60: **arena level styles, hand-made arena levels, and a motion wheel.**
  - *Styles*: corridors / mixed (complexes joined by corridors) / overlapped, carried in
    the seed's low bits. `placeOverlap` replaces the old "78–92% of a span at a random
    angle" overlap with one that is chosen. Corridor levels are byte-identical.
    100 rooms measures 96% / 71% / 43% of the blockmap limit.
  - *Hand-made levels*: EDIT IN SHAPESHIFTER and BUILD MY OWN on the arena page, an ARENA
    button in the editor, `arenaBuildCustom`, relay-4 level storage, a sanitizer on
    everything that arrives.
  - *EtherWad*: a Structure select (scattered / complexes).
  - *Player P15*: motion wheel + STRAFE | RUN bar replace the d-pad.
  - *Validators*: `check-arena.js`, `check-relay-lobby.mjs`, `check-arena-flow.mjs`,
    `check-player-input.js`; `STYLE=` on all the others.
- V0.59: **fusion you can trust, a light plan, and a player that fits the phone.**
  - *Fusion*: real-outline overlap test; ring and island features survive a clip;
    group-aware corridor rescue; reserved teleporter pads; corridors snap to the grid
    wall; orphan vertices compacted away. 280/280 fused preset pairs failing -> 298/298
    clean; overlapped levels 93% -> 100% reachable. See "Fusion".
  - *Light*: one plan for the whole level instead of each theme picking a number —
    daylight, depth falloff, lit doorways, pulsing locks and pads, hazard glow, torch
    flicker, a Bright / Classic / Dark dial. See "The light plan".
  - *Player (build P13)*: the engine makes one drawing surface the size of the window
    at boot; the page crops the letterbox bars with `--bx/--by`. FIT / WIDE / FILL.
    P14: touch pad has turn on the main left/right and strafe in the corners above.
  - *Validators*: `check-fusion.js`, `check-light.js`; `check-void.js` is a hard
    failure under `FUSE=` now; the deploy gate runs the overlapped path too.
- V0.58: **the director — levels designed by the classic rules, on the built map.**
  - *Research*: the Doom Level Design FAQ, the Deathmatch Level Design Guidelines, the
    WAD Designers' Handbook, Doom Metrics and ~35 doomwiki articles, distilled into
    `.claude/skills/doom-level-design/SKILL.md`.
  - *Placement*: `etherBuildLevel` replaces the blind scatter in EtherWad and the arena's
    own thing code. Exit in the deepest room, key doors with keys down side branches
    (proved on the built map), monsters ramped by depth with skill tiers and ambushers,
    ammo budgeted in damage, weapons in order, ten spread deathmatch starts.
  - *Geometry found by the new wall-labelling check* (all older than this version):
    round rooms' trim ring ran through their doorways (octagon/hexagon inset was a radius,
    not a perpendicular); altar/observatory columns, teleporter pads and the exit post
    named the wrong floor when they stood on a centre feature; catacombs columns poked
    through corner walls; a 1408 city block grew columns inside two buildings; courtyard
    plinths could meet; plaza planters, crossing corridors and facing alcoves ran through
    each other. V0.57 engine: 872 mislabelled lines per 12 levels. Now 0.
  - *Validators*: `check-design.js`, `check-void.js`; `check-spawns.js` tests real lines
    instead of bounding boxes; the whole battery builds through `scripts/lib/gen.js` ->
    `etherBuildLevel`, the same call the pages make.
- V0.57: **engine pass — what Doom can load, how fast we build it, and what is in it.**
  - *Stairs with the bottom missing*: `STEP1` is 16 tall and was painted on 24–64 unit
    risers (338 per 12 levels). Vanilla only tiles walls at 128, so the rest was garbage
    ("tutti-frutti"); GZDoom hid it. `SHORT_TEX_H` + a final sanitize pass now refuse any
    texture shorter than its span, and paint a lift's faces for where it travels.
  - *Pits you could not leave*: 8 of 12 levels had one; 22 of 120 starts could not reach
    the level. Any terrain pit deeper than 24 gets a nested escape stair (terrain emit now
    understands rectangles that share an edge with their parent); centre pools are capped
    at 24; the chasm walkway is real floor between two pits instead of a lava-locked island.
  - *Build time*: five quadratic passes made linear and the BSP scorer moved to typed
    arrays — 200 rooms 23 s -> ~1 s, fused 100 rooms 30 s -> ~1 s, **byte-identical output**
    on every baseline (see "Performance" below).
  - *Limits*: `ENGINE_LIMITS` / `measureBudget()` measure the built lumps; the EtherWad
    dials go to 300 rooms + an overlap slider with a live budget meter; ShapeShifter shows a
    budget badge after BUILD; the arena slider goes to 100 and refuses to PLAY over-limit.
  - *Structures*: amphitheater, crossfire, moated keep.
- V0.57 on `main` (a second V0.57, merged in V0.66): **multiplayer no longer falls apart.** "Players get kicked after about
  a minute" was three faults, none of them Cloudflare. (1) The wasm engine
  dropped a silent peer after 4 s (stock: 30) — any hidden tab, locked phone or
  network hiccup ended the game; now 30 s, the game pauses and resumes.
  (2) A lost socket was never recovered — blocking reconnect in the engine,
  no close handshake and no uid rebind in the relay; now a background
  reconnect with relay-ping liveness, and relay-4. (3) The generator was not
  reproducible across browsers — a `sort(() => rand() - 0.5)` shuffle and
  native `Math.sin/cos/atan2/hypot`; now Fisher-Yates and `DMath`, and the
  host's engine refuses a mismatched joiner outright. Every seed builds a
  different level than it did in V0.56 (all validators re-run clean). Details:
  `ARENA.md` (*Why games died*), `scripts/engine-patches/README.md`.
- V0.56: **no more cracks / missing wall in room trim.** HEADER_DEPTH and TRIM_W are
  both 16, so a corridor door's header inner edge landed exactly on trim ring 1 — and
  the ring loop then emitted its own full-width line straight over it. Two lines
  claiming the same span, four T-junctions per doorway. The header now names the ring
  as its inner neighbour and the ring walk steps around the doorway. Exit posts also
  gained a clearance check (they were carved at the marker with no regard for
  buildings). 196 T-junctions per 8 levels -> 0, at 8/14/20/40/60 rooms.
  Invisible to check-load.js: both sectors still closed, so topology passed while the
  geometry was wrong. `scripts/check-tjunctions.js` is the guard.
- V0.55: **door lintels no longer show sky.** Header (door soffit) sectors inherited
  `palette.ceil`, which is `F_SKY1` in skylit rooms, so the resolve pass saw
  sky-on-both-sides and skipped the upper texture — 61 door tops per 20 levels rendered
  open sky. Headers now force a real flat. Plus arena spawn relocation (no player start
  inside solid geometry) and a playable landscape view in `play/` (build P7).

## Engine limits and performance (V0.57)

**The wall is the BLOCKMAP, not build time.** Vanilla and Chocolate Doom read blockmap
list offsets as *signed* 16-bit: a list starting past word 32767 is addressed negatively
and collision in that part of the map reads garbage. The level builds, exports and even
starts — and then breaks at the far end. That, not the room count, is why "more than ~60
rooms didn't work". What we do about it:

- `buildBsp` writes a **compressed** blockmap: identical lists shared, no leading
  0x0000 (the engine never skips it — it just tests linedef 0 in every block), and
  suffix sharing (`[9]` points into the tail of `[5, 9]`).
- `etherGenerateLevel` grows **compactly**: it collects a few valid spots (half off
  older rooms) and takes the one nearest the middle, so extent scales with sqrt(rooms).
  The blockmap spends a word on every 128-unit cell of the bounding box, empty or not.
- Everything else (segs, sidedefs, vertices, subsectors, sectors, map span) is a signed
  16-bit index too — 32767 each. `measureBudget()` reports all of them, worst first.

Measured capacity (blockmap %): corridor-only ~290 words/room -> ~105 rooms; 45% overlap
~180/room -> ~180 rooms; 70% overlap ~130/room -> ~250 rooms. The arena (corridor-only)
measured 91% at 100 rooms in V0.62 (worst of 6 seeds 99%); relief adds lines — rolling
94% (101), steep 97% (105) — which is why the arena page re-rolls an over-limit seed.
(V0.65, landscapes and eaves included, 5 steep seeds each: corridor 91–99, mixed 73–93,
overlapped 52–62.)

**To go past this the ENGINE has to change, not the generator**: read blockmap offsets
unsigned (doubles it) or build the blockmap in-engine as Boom does (removes it), then
pack sidedefs and widen seg indices. That is a `scripts/build-doom-wasm.sh` rebuild and
a full (not `--code-only`) deploy; WADs exported for other vanilla engines stay limited.

**Performance.** When optimizing the generator, snapshot a canonical signature first
(sorted linedefs with coords + sector + textures, sorted sectors -> sha1) and a WAD byte
hash, and require them unchanged. Every V0.57 speed-up was verified that way. The hot
spots that were fixed, in case they creep back:
- 7b split pass tested every one-sided endpoint against every line -> spatial hash.
- 7e collinear merge restarted from line 0 after each single merge (and was capped at
  4000 merges, so big fused maps were silently left unmerged) -> one chain-following pass.
- enclosing-room and facing passes rebuilt every room polygon per probe -> cached + bbox.
- door specials were corridors x linedefs -> one pass with a door-body lookup.
- BSP `pickSplitter` built an object and called `Math.hypot` twice per seg per candidate
  -> flat typed arrays, candidate length once, early exit. Same expression, so the same
  splitters and bit-identical nodes.

## Design rules the structures encode

Classic Doom combat-space ideas, applied when adding a structure:
- **Height is advantage** — give one side the high ground and make reaching it a choice
  (crossfire's ledges are climbed from opposite ends, across the open floor).
- **Cover with sightlines** — low cover (40 high) stops shots without hiding a standing
  player; never put cover dead centre, that is where a start lands.
- **Risk and reward** — the good ground sits behind a hazard (the keep inside its moat).
- **Landmarks by contrast** — light and height mark the place: dim seating, blazing stage.
- **Never a dead end you cannot leave** — risers <= 24 (16 preferred), treads >= 32,
  walkways >= 64 clear, and any pit deeper than 24 gets stairs. `check-structures.js`
  and `check-traps.js` enforce this.

## Known issues / next ideas

- **Landscapes are still smaller and drier than the maps they were measured against**: the
  largest open space is under half, water about half. Joining two under one sky is the
  next step. The director does not yet place monsters for the view from a ledge.

- **Dragging a room over a landscape repaints it.** The land is painted into what is left
  of the room, so things already placed on it can end up in water or on a cliff.

- **Imported maps play with the stock art.** A PWAD's own textures, flats, sprites and
  music are not carried (stand-ins are named in the notes); only one map at a time, always
  exported as MAP01; Boom / MBF line actions are inert; Hexen and UDMF maps are refused.
  A limit-removing map that loads may still overflow vanilla's visplanes or drawsegs in
  play — nothing measures that before PLAY.
- **A loaded map in ShapeShifter is a layer, not geometry you can edit.** Its walls,
  floors and doors stay as they are; rooms join it only by teleporter.

- **Overlapped rooms only terrace.** Rooms that are fused differ by one <= 24 step; a
  real flight between two fused rooms needs a band of treads cut into one of them on the
  grid. Not built — so the overlapped style is the gentlest of the three.

- **Host and joiner need the same deployment.** A joiner on an older page is refused before
  the game starts, with the reason on both screens (engine E2) — but a refusal is still not
  a game. Deploy the pages, `arena/engine.js` and the engine files together.

- **Diagonal walls of overlapped rooms are 32-unit staircases** (the fusion grid), and the
  eave follows every step. Seen end-on the trim has teeth. Real diagonals on the grid's
  outline would cure both.
- **Furniture against the wall of a custom sky room** costs that room its eave (the wall
  tops still match). The eave could be cut round the thing instead.

- **The director does not use height yet.** Nothing is placed BECAUSE a spot overlooks
  another (no snipers in galleries, no prize on a tower).

- **Fusion still drops some things.** ziggurat, lift, terrain and crusher features are
  stripped when fused; an amphitheater loses its bowl (deep terrain is all-or-nothing);
  a building that straddles the seam falls back to a block or is not stamped. A room
  buried entirely under later rooms contributes nothing.

- **A private multiplayer game has no way in.** Joining is only through the public
  lobby row; an unlisted game creates a room nobody can be sent to. Older than V0.60.

- **Gradual turning is pulsed turn keys** (P16, `turnStep()` in `play/index.html`): the
  key is down on a share of the 35 Hz tics, using the engine's own slow-turn for the
  first five tics of a hold. Measured only as key timing against a stub engine; the feel
  on a real phone, and under a busy frame rate, is untested.

- **No monster closets, no secrets** — researched, not built. See SKILL.md §9.

- **A player who vanishes without leaving freezes the others for 30 s** (their
  battery died, the OS killed the tab). Leaving normally is instant, and the
  screen says "waiting for another player" meanwhile, but the relay already
  knows the socket is gone within milliseconds. It could tell the remaining
  engines after a short grace period (long enough for a reconnect) so they
  drop the player in ~10 s instead. Needs a relay→engine notice frame and a
  hook into `net_server.c`/`net_client.c`; `?timeout=N` is the knob until then.
- **A hidden tab stalls the game** — `requestAnimationFrame` stops, so the
  engine does. Unavoidable from the page (timers are throttled too), which is
  why the stall is tolerated rather than prevented.
- The engine's final link is not bit-reproducible in emscripten 3.1.6 (same
  objects, a few function orderings). See the note in `build-doom-wasm.sh`.
- The generator's seeded LCG (`seed * 1103515245 + 12345`) overflows 2^53, so
  its low bits are always zero. It is deterministic everywhere — the multiply
  is one correctly-rounded IEEE operation — but it is a poorer PRNG than it
  looks. Replacing it changes every level, so not bundled with a fix.

- Designer is form+preview; a drag-to-place visual canvas is the natural next step.
- Web Worker build, incremental rebuilds, typed-array rasterization are planned engine
  work (see V0.46 commit for the profile).
- EtherWad could bias room selection by theme adjacency (catacombs next to crypts, etc.)
  and route corridors around fused clusters more intelligently.
