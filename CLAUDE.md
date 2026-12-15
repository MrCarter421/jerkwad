# JerkWad / ShapeShifter / EtherWad

A mobile-first, single-file React app for building playable **Doom WAD levels** in the
browser. Three generations of tooling live in this repo, all inside `wad_editor.jsx`:

| Layer | What it is | Status |
|---|---|---|
| **JerkWad** (`WadEditor`) | The original vertex/linedef-level WAD editor with a random dungeon generator (`generateDungeon`). | Legacy — still compiled in, reachable only in code. `main` branch is its last pure line (V0.21). |
| **ShapeShifter** (`ShapeShifter`) | Room-composition editor: place preset rooms on a canvas, drag them together to **fuse**, connect with corridors/teleporters, drop things, BUILD → validated map → PLAY/SAVE exports a vanilla-Doom WAD. | The main app. |
| **EtherWad** (`EtherWad`) | Automated level generator on top of the ShapeShifter engine. Quantum-random entropy, room-count/enemy/difficulty dials, generates overlapping compositions with intelligent thing placement, hands off to ShapeShifter for editing. | Newest layer (V0.53+). |

Current version: **V0.58** (see the version `<span>` in the ShapeShifter/EtherWad headers).

## Repo layout

```
wad_editor.jsx   — the entire app (~9k lines). Source of truth.
index.html       — DEPLOYED ARTIFACT. wad_editor.jsx minified + embedded inline.
                   Never hand-edit the embedded JS; rebuild it (see below).
CLAUDE.md        — this file.
.claude/skills/doom-level-design/SKILL.md
                 — the level-design rules the director follows, with sources.
                   Read it before touching thing placement, key doors or a structure.
```

### Branches

- `main` — legacy JerkWad line (V0.21). The ShapeShifter work was never merged back here.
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
```

esbuild is expected at `/tmp/node_modules/esbuild` (override with `ESBUILD=<path>`).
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
2. **Fusion detection** — rooms whose bboxes overlap form `fusedGroups`. Fused rooms get
   `_fused=true`, floors equalized, `trimLayers=0`. Features in `ISLAND_FUSE`
   (canal, plaza, depot, bunker, courtyard, cityblock, **custom**) keep their island
   features; all others are stripped to `'none'`.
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
- **Nested terrains**: a terrain rect strictly inside another emits against the smallest
  container, not the room floor (V0.50). Pillars inside terrains use `enclosingId`.
  Identical-size overlapping rects are user error and will break.
- **Two-sided middle textures render as impassable-looking glass** — the resolve pass
  strips them; don't add them back.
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
- **Layout** (`etherGenerateLevel`): rooms picked from presets + customs; each new room
  anchors to one of the last 6 placed — within fusion range (overlap) or
  corridor-connected, by the overlap dial. It places rooms and connections only.
- **Everything else is the director** (`etherBuildLevel`, V0.58) — see the next section.
- **ADD AREAS extends geometry only** — existing monsters/goodies are preserved, only
  the P1/Exit markers are re-stamped to the new extremes (V0.54).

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
FUSE=0.25 node scripts/check-skybleed.js 12 14   # the editor's fused path (arena is corridor-only)
```

Deploying: **`node scripts/deploy.js`** runs the whole pipeline (build → validate →
stage → package → upload → Worker → verify). See `DEPLOY.md`. `--dry-run` stops before
uploading; `--code-only` skips the ~31 MB engine + IWAD. The publish set is an allowlist
inside that script — `dist/` is rejected if it contains anything the manifest doesn't name.

**A validator that can't fail is worse than none.** Twice now a check has read 0/N
because it was inspecting field names the map never had (`frontSidedef` instead of
`front`) or forgiving the exact case it was written to catch. Always run a *negative
control*: rebuild the engine with the fix reverted and confirm the number moves.
`check-skybleed.js` honours `JERKWAD_ENGINE=<path>` for precisely this.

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
is 86% at 100 rooms, worst seed 93%.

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

- **Overlap is not a reachability guarantee.** Corridor-only levels are 100% reachable;
  at 45% overlap ~93% of rooms are (worst level 78%), at 70% ~97%. Fused seams can still
  wall a room off. The EtherWad panel says so, and the director leaves such rooms empty.

- **Overlapped levels are not geometrically clean.** At 45% overlap, 24 rooms: 18 of 30
  levels have a sector whose loop does not close and 29 of 30 have a few walls naming
  the wrong sector (~7 lines a level; `FUSE=0.45 node scripts/check-void.js` reports
  it). Same rate on V0.57 — it is the fused rasterizer, not the director. Corridor-only
  is 0 on both counts, which is why the arena stays at `fuseChance: 0`. The director
  will not stand anything where the west and east rays disagree about the sector.

- **No monster closets, no secrets, no light plan** — researched, not built. See SKILL.md §9.

- **The FUSED path still has T-junctions** (`FUSE=0.25 node scripts/check-tjunctions.js`
  reports ~2400 over 6 levels). The 32-unit grid rasterizer emits one wall per cell
  boundary while an abutting non-fused polygon emits a single long line, so vertices
  land mid-line every 32 units. This is pre-existing — it measured 2525 before the
  V0.56 work and 2443 after — and it is why the arena runs `fuseChance: 0`. Corridor-only
  is clean at 0. Fixing it means splitting long lines at the grid pitch wherever they
  abut a fused group, in the most intricate part of the generator, so it is deliberately
  not bundled with a small fix.

- Fused buildings that straddle room overlaps still fall back to blocky silhouettes.
- Designer is form+preview; a drag-to-place visual canvas is the natural next step.
- Web Worker build, incremental rebuilds, typed-array rasterization are planned engine
  work (see V0.46 commit for the profile).
- EtherWad could bias room selection by theme adjacency (catacombs next to crypts, etc.)
  and route corridors around fused clusters more intelligently.
