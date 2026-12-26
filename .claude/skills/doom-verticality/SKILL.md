---
name: doom-verticality
description: Height in generated Doom levels as this repo builds it — the elevation plan (the relief dial), stair and lift corridors, windows with galleries, terraced fused rooms, terraced outdoor structures with towers, and the hard numbers behind all of it. Use when changing pass 5 / 5a of generateShapeShifterMap, corridor climbs, windows, any room structure with floor heights in it, the relief dial in EtherWad / ShapeShifter / the arena, or when judging whether a level's heights "flow".
---

# Doom verticality — how this engine gives a level height

Companion to `doom-level-design` (what goes IN the rooms). This one is about the
floors themselves. Built in V0.61; every rule names where it lives and which validator
proves it. Big outdoor country (lakes, canyons, castles) has its own skill since V0.64:
`doom-landscapes`. **Change a rule and its validator in the same commit** —
`scripts/check-heights.js` reads the built map, not the generator's bookkeeping.

The one-line version: *rooms sit at different heights, corridors carry the difference
as stairs or a lift, a higher room can look down into a lower one through a window, and
nothing is ever built that a player cannot walk to and back from.*

## 1. Hard numbers

| Fact | Value | Consequence here |
|---|---|---|
| Step a player or monster climbs | ≤ 24 | every riser ≤ 24; 16 is the classic stair, the first riser of a flight is 8 |
| Monsters and ledges | a walking monster will not cross a floor change > 24, up or down | a ≤ 24 riser is two-way for everyone; a sill > 24 above BOTH floors stops everyone |
| Monsters and stairs | a mover is tested against the HIGHEST floor under its whole body | treads ≥ 32 keep every monster climbing; on 16-deep treads a wide or fast one meets two risers in one move and stops |
| Player | 56 tall, radius 16, view 41 above the floor | 56 headroom everywhere walkable; a sill must be below floor + 41 and a lintel above it, or you cannot see out |
| Simple lift (62 / 88) | lowers to the LOWEST floor beside it, waits 3 s, returns; 4 units a tic | the lift sector REST height is the top; the only lower neighbour is the bottom landing |
| SR 62 | switch, repeatable — works from the line's FRONT side only | the face of the lift is the switch; its front sidedef must be the bottom landing's |
| WR 88 | walk-over, repeatable, **monsters trigger it too** | the line between the top landing and the lift; monsters can follow you DOWN a lift, never up |
| Platforms moving at once | 30; the 31st is a fatal `P_AddActivePlat` | at most 20 corridor lifts a level (`MAX_LIFTS`) — see §4 |
| Lower texture on a lift shaft | needed on the side that faces the lift when it is DOWN | painted for where the lift travels, not where it rests (final sanitize pass) |
| Short textures | STEP1 is 16 tall; vanilla tiles walls only at 128 | a riser taller than its texture is tutti-frutti: `SHORT_TEX_H`, `check-tutti.js` |
| Sky hack | no upper texture is drawn between two sky ceilings | towers and walls of different heights under one sky just work; a ROOFED sector beside sky needs its upper painted |
| Visplanes | 128 distinct floor/ceiling surfaces on screen, then the engine quits | every tread is one more: flights live in corridors (walled in), not in the open; terraces step by rooms, not by slivers |
| Heights in a WAD | signed 16-bit | `ELEV_MIN -512 … ELEV_MAX 768`; pinned floors go through `clampElev` (snapped to 8) |
| DOOR1 | 64 × 72 | a landing's ceiling is its floor + 72, so the door panel never tiles |

## 2. The elevation plan (generator pass 5)

`opts.relief`: `flat` (nothing below runs — byte-identical to V0.60), `rolling`, `steep`.
A level with relief `flat` but a room carrying a pinned `elev` runs the same pass as
`manual` (`RELIEF_MANUAL`): pinned rooms move, rooms left on AUTO stay at zero.

```
RELIEFS = {
  rolling: change .62  steps 16–64   stairs ≤ 64   no lifts          terrace 16
  steep:   change .85  steps 32–128  stairs ≤ 136  lifts ≤ 192 (30%)  terrace 24 }
```

In order:

1. **Plateaus.** Rooms whose boxes overlap or touch are one plateau (a union-find);
   corridors join plateaus. The plan walks plateaus, not rooms.
2. **The walk.** The start room's plateau is level zero. Breadth-first from it; each
   corridor crossed rolls `change`, then a step from `steps`, in a direction that follows
   a level-wide trend (climb / descend / roll) most of the time — so a level reads as a
   climb or a descent, not as noise.
3. **Capacity.** A corridor can only carry what fits in its length: `stairCapOf(Lb)` is
   the tallest comfortable flight (32 landings, 32 treads); a lift needs 128 of body.
   The step is clipped to it before it is taken.
4. **Loops.** A corridor that closes a loop joins two plateaus the walk set
   independently. Pull the deeper one toward the other until every corridor can make its
   climb; if that will not settle, halve the whole plan — zero always works.
5. **Range**, then **pins** (a pinned floor is exactly that floor), then a last clamp
   that brings the low side up where a designer's own floors are further apart than a
   short corridor can carry.
6. **Terraces** (§5) inside each plateau.

It draws from its own `erand()`. **Never call `rand()` from height code**: the plan view
(rooms, doors, corridors) must not depend on the relief — `check-heights.js` builds the
same seed flat and compares door positions.

`map.heightPlan = { relief, stairs, lifts, windows, terraced, cliffs, lowest, highest,
rooms: [{ outer, floor, ceil, feature }], corridors: [{ a, b, climb, rise, pieces }],
windowLinks: [{ from, to, bay, slot, sill, top, drop }] }`. `heightText(hp)` is the one
line the three apps show.

## 3. Stairs

A corridor between floors more than 24 apart becomes: **door (its own room's floor) ·
landing · treads · landing · door**. Since V0.64 the bottom landing is two pieces on one
floor: a **vestibule** (8–16) at the door's +72, then a **lobby** with up to +120. A player
is a box: running down, his heels are still on a tread 24 up when his front reaches the
landing, and under a +72 ceiling that left 48 for a body of 56. Every flight with 32-deep
treads was impassable downhill, and no sector-to-sector check could see it.
**Rule: a +72 ceiling stays ≥ 40 clear of any floor above +16.**

- Risers `[8, 16, 16, …, remainder]` (`stairRisers`). The 8 comes first because the low
  landing's ceiling is pinned at door height (+72): an 8 riser under it leaves 64, and a
  baron gets through.
- Treads 32–64 deep (48 is typical), as deep as the corridor allows. Tighter flights
  (24, then 16) only when nothing else fits; `heightPlan` counts them as `tight`.
- Ceilings: vestibule and top landing +72, lobby and treads up to +120 (capped at the top
  landing's ceiling) — anything that fits the corridor fits the stairs, and a player
  dropping from tread to tread has nothing to hit his head on.
- Treads are `STEP2` on the floor; risers are painted by the resolve pass.
- A corridor with a failing light blinks on its **bottom landing only**. Every tread on
  its own timer is a strobe, not a mood.

## 4. Lifts

Chosen when the climb is too tall for the run, or by roll on a steep level (30%, ≥ 64).

```
low landing | LIFT 64 long | high landing
   floor lo |  rests at hi |  floor hi
            ^ SR 62, front = low landing, lower SUPPORT2 on the front
                           ^ WR 88, same tag
```

- The lift sector is tagged, rests at the TOP, floor `STEP1`, 32 brighter than the
  corridor so it reads as a machine.
- No impassable flags anywhere near it, and nothing else lower than the bottom landing
  may touch the lift sector — "lowest adjacent floor" is how it knows where to stop.
- `MAX_LIFTS = 20` a level, 16 of them handed out by the plan (spread evenly through the
  corridors, with the odds raised on those that keep the right) and 4 kept for corridors
  made after the plan. Twenty lifts set going by monsters plus four players on the
  building lifts cannot reach the engine's 31st platform.
- Driven in the real engine (Chocolate Doom, WASM): door, switch, ride, top door, far
  room — see "Proof" below.

## 5. Terraces — height inside overlapped rooms

Fused rooms used to be levelled to one floor. With relief (or a pin in the group) they
keep their own: from the plateau's root, each ring of rooms steps by `terrace` (16
rolling, 24 steep), continuing the same way with probability `run` (0.68 / 0.86),
otherwise staying level or stepping back. Rooms that overlap or touch are at most one
ring apart, so **every seam is a single step ≤ 24 — walkable both ways by everything**,
and the 32-unit grid paints it as a riser like any other. An overlapped level is
therefore gentle by design: a 16-room one spans about 60 (rolling) or 110 (steep).
Bigger steps along a fused seam would need a stair band cut into one of the rooms; that
is not built (§9).

## 6. Windows

A connection with `kind: 'window'`. Nothing walks through it.

- The **higher** room (level floors: the smaller) gets a **gallery**: its own floor
  carried across the gap, 128 wide. The last 32 is the **slot** — floor = sill = gallery
  floor + 32, ceiling = lintel, opening ≥ 48 (64 where it fits). You stand in the gallery
  and look down into the other room.
- The sill is more than a step above BOTH floors, so no one climbs through; the slot's
  lines are **block-monsters + unpegged, never impassable** (flag 1 on a two-sided line
  is what the editor's walk check calls a broken wall) and carry no middle texture
  (a middle texture on a two-sided line renders as glass you cannot pass).
- The room looked into needs its ceiling above the lintel: a low one is raised, up to a
  room 320 tall; past that the window is dropped (`windowsDropped`).
- Position along the shared wall is chosen **after** the connectivity guarantee
  (`WIN_SHIFTS`), clear of every corridor, other window and other room's alcove. A
  window may share a pair of rooms with a corridor.
- Fused rooms take windows through the same attachment table as corridor doors
  (`fusedDoorAtts`, `header: null`).
- **Who proposes them**: `etherProposeWindows(rooms, connections)` — no RNG; rooms that
  face each other across a gap of 128–512 with ≥ 256 of shared wall, best `2·span − gap`
  first, at most 2 a room and `rooms × 0.4` a level. Called by the director whenever
  there is relief. In ShapeShifter the user draws them (CONNECT → WINDOW).
- Romero's rule holds by construction: the room you can see is a room of the level, so
  it is reachable — `check-heights.js` asserts both rooms of every window are in the
  walk set, and the gallery too.

## 7. Structures with height in them

- **Terraced Heights** (`terraces`, 1408 × 1152, sky): a yard ring, three nested
  terraces + 48 each that share their back and side edges, stairs cut INTO each terrace
  (two 16 risers, 64 treads) alternating side / centre so the way up zig-zags, and two
  two-stage towers on the top terrace (+ 288 and + 448) as nested terrain rects with
  their own `riserTex`. The towers are landmarks: solid-looking, unreachable, seen from
  everywhere. Ceiling + 704 so the sky clears them.
- **Sunken Court** (`sunkencourt`, 1024², roofed, + 176): a 160-wide gallery round a
  court 96 down, two 128-wide stairs (`stairSides` / `stairHalf` on the terrain).
- Older ones that already had height: amphitheater, crossfire, keep, ziggurat, chasm,
  cityblock towers, building mezzanines.

### 7b. The sky rim (V0.62) — a tall sky without tall walls

A one-sided wall is drawn from the floor to the ceiling of the sector in front of it.
Raise a yard's sky plane to clear a tower and every wall of the room goes up with it:
Terraced Heights had 704 of wall on all four sides and the City Block 512, the sky was
almost never on screen and the towers stood against wall. Seen in the real engine, not
in any check — every sector closed and every line was labelled correctly.

The classic answer (doomwiki "Sky hack": no upper texture is drawn between two sky
ceilings) is a thin sector along the wall with its own LOW sky:

- A room sets `r._skyRim` — the rim's height above its floor (`terraces` 240 = 96 over
  the top terrace, `cityblock` 160 = a house). It gets `rimId`: same floor, `F_SKY1`,
  `RIM_W` (32) wide. Everything in the yard still names `outerId`.
- **Drawn from the outline** (not fused): one ring 32 in from the wall, yard in front.
  Doors and windows open out of the rim; a door's lintel strip (16 deep) stands wholly
  inside it. *A lintel that faces the yard is a slab of wall from the lintel to the
  yard's sky — a chimney over every door.* That is why the rim is 32 and not 16.
- **On the grid** (fused, 7a): the cells of the room that touch the void, a door's
  lintel cell, or a neighbouring room with a roof no higher than the rim. Terraces and
  steps a later roofed room has cut into get a low-sky **twin** of their own sector.
  A detailed (PRECISE) building names the yard along its facade, so the run of cells
  along each facade line changes all together and the line is retargeted
  (`courtWall` / `_courtLines`); lines that share a cell decide together.
- **The rim comes up to hold what opens out of it** — the ceiling of any roofed room
  it shares a seam with, the top of any window — but never past `RIM_MAX` (416). A
  window that would need more is dropped; a taller roof keeps the old tall face over
  its own opening.

Two renderer rules to keep in your head when touching this:
1. Between two sky sectors nothing is drawn above the lower one — so anything taller
   than the rim, standing behind it, shows against sky. That is the whole effect.
2. That only works if the taller thing has a sky ceiling too. A low sky in front of a
   higher ROOFED sector fills everything above itself with sky and cuts the top off
   whatever is behind. Every sector that stands in a sky yard (building bands, slabs,
   pillars, terraces, towers) already has an `F_SKY1` ceiling; keep it so, and never
   put a rim beside a roof higher than the rim.

Measured over 480 levels (all three styles, flat and steep, 24 and 70 rooms): wall
running up to a sky more than 448 above its floor 0 — it was ~8400 units a level in
the corridor style, ~4100 mixed, ~4900 overlapped — and all 782 tall yards have their
rim. The 8 of 12 signature levels with no City Block in them are still byte-identical
to V0.60.

Adding one — the rules `check-structures.js` holds every preset to:
1. Risers ≤ 24, treads ≥ 32, walkways ≥ 64 clear; any pit deeper than 24 gets stairs.
2. Nested terrain rects may share edges with their parent (`edgeOutside`) but two rects
   of the same size on the same spot are an error.
3. Open sectors need floor ≤ ceiling: a sky room's `ceilH` must clear its tallest tower
   — and a room whose sky is more than ~450 up needs `_skyRim` (§7b), or its walls are
   that tall too. Give everything that stands in it a sky ceiling.
4. A sector nobody can reach is only allowed ≥ 128 above the highest walked floor (a
   tower top). Anything lower that cannot be reached is a bug.
5. Steps carry `kind: 'step'`. The pass that gives pits a way out must skip them: until
   V0.64 it stood a 64 × 32 block in the middle of all five flights of Terraced Heights.
6. Put it in `FUSE_ISLAND` (deep terrain is kept whole or not at all when fused), the
   flat-yard list (corridors meet it at yard level), and `DIR_FORTS` if it is defensible
   ground — that is where the director puts a deathmatch power weapon.

## 8. What makes heights "flow" — the design rules, and where each is enforced

From John Romero's documented rules for the original levels and the classic handbooks:

| Rule | Here |
|---|---|
| *If a player can see outside, they should be able to get there* | windows only between rooms of the level; both ends proven walkable (`check-heights.js`) |
| *Contrast everywhere — light and dark, cramped and open* | a 64-wide stair corridor opening into a 1408 terraced yard; the light plan (design skill §7b) already sets cramped corridors 32 under their rooms |
| *Change floor height when the floor texture changes* | treads are STEP2, lifts STEP1, terraces step on the seam between two rooms' own floors |
| *Recognisable landmarks* | towers above the sky line; a lift is brighter than its corridor |
| *Levels that revisit areas so the 3-D space is understood* | a gallery shows you a room before (or after) you walk it |
| Height is advantage; reaching it is a choice | galleries overlook, and the way up is a stair or lift somewhere else |
| Never a place you can enter and not leave | both-ways reachability of every room, never fewer rooms than the same seed built flat |
| Monsters must be able to follow | risers ≤ 24; WR 88 lets them ride down; they cannot call a lift from below — a lift is a one-way door for monsters, use that |

## 9. Known gaps (researched or considered, not built)

- **Stair bands on fused seams.** Overlapped rooms differ by one step. A real flight
  between two fused rooms means cutting a band of treads into one of them on the grid.
- **No room over room.** The engine has one floor per spot; bridges you walk under are
  not possible in vanilla. The canal's bridge deck is a raised floor, not a span.
- **Monster-callable lifts** would need a second WR 88 on the low landing; today a
  monster below a lift stays below.
- **Windows are not offered automatically in ShapeShifter** — only EtherWad and the
  arena propose them; the editor draws what you ask for.
- **Relief costs blockmap.** Stairs and galleries add lines: at 100 arena rooms the
  corridor style measures 91% flat, 93% rolling, 96% steep, and about one steep seed in
  six lands just over. The arena page rolls again (three times) before it says so.
- **No engine handshake.** Host and joiner must run the same engine build; relief lives
  in the seed (bits 2–3), so an older joiner would build a flat level from a steep seed.

## 10. Where it lives, and what proves it

| Piece | Code | Proof |
|---|---|---|
| Elevation plan | pass 5 (`RELIEFS`, `erand`, `stairCapOf`, `MAX_LIFTS`) | `check-heights.js` (RELIEF, FLAT, plan-view) |
| Stair / lift corridors | `corridorClimb`, corridor sector allocation (`co.pieces`), piece emit | `check-heights.js` (STAIRS, LIFTS), `check-tutti.js`, `check-reachability.js` (models lifts) |
| Terraces in fused groups | pass 5 `terr[]`, 5b `ownFloors` | `check-heights.js STYLE=mixed/overlap`, `check-fusion.js RELIEF=…` |
| Windows | pass 5a + stage B, `fusedDoorAtts`, `etherProposeWindows` | `check-heights.js` (WINDOWS), `check-void.js` |
| Structures | `terraces`, `sunkencourt`, `stairSides` | `check-structures.js` (all three reliefs) |
| Sky rim | `_skyRim`, `rimId`, `RIM_W`, `RIM_MAX`, `rimWidth`, 7a "SKY RIM on the grid", `courtWall` | `check-heights.js` (SKYLINE, all three styles), `check-structures.js`, `check-fusion.js`, `check-void.js` |
| A player-sized box really gets there and back | vestibule / lobby, `scripts/lib/walk.js` | `check-walk.js` (every gap × rise, every preset, steep levels) |
| Relief in the arena seed | `ARENA_RELIEFS`, `arenaReliefOfSeed`, `arenaSeedWithStyle` | `check-arena.js` F, `check-arena-flow.mjs` 1b |
| Pinned floors, hostile heights | `clampElev`, `arenaSanitizeLevel` | `check-arena.js` F |
| Editor controls | FLOOR ▼/▲, WINDOW link, relief button, EtherWad Relief | `check-editor-heights.mjs` |
| Everything else, on ground that is not flat | — | `RELIEF=rolling|steep` works on every validator (`scripts/lib/gen.js`) |
| Real engine | — | `RELIEF=steep node scripts/check-engine-boot.js 60` |

**Negative controls run for `check-heights.js`** (each is a one-line break of the
engine, built with `ENGINE_SRC=… ENGINE_OUT=… node scripts/build_engine.js` and run
with `JERKWAD_ENGINE=…`; every one fails, by name): 32-unit risers; the 62 switch facing
the lift; a 16 sill; no 88 line; no 62 line; impassable window lines; unpainted lift
shaft; fused floors equalised again; no lift cap at 80 rooms; and the V0.60 engine.

**Negative controls for the SKYLINE check** (same method; each fails by name): the
V0.61 engine (no rim: walls to the sky, chimneys over doors); the City Block's
`_skyRim` removed (a tall yard without a rim); the lintel rule removed from the grid
(chimneys in the overlapped styles only); the roofed-neighbour rule removed (tall faces
over neighbours' openings, judged over the run).

**Proof in the real engine** (one-off, by keyboard, screenshots read by eye — not a
committed check): a two-room level with a 160 lift — walked through the door, pressed
the lift face, rode up, through the top door and across the far room; a 96 flight
climbed the same way; and a player standing in a gallery sees the room below through
the opening and is stopped at the sill. For the sky rim: Terraced Heights and the
City Block before and after, from the yard, a street and the top terrace — wall where
there is now sky behind the towers.

## Sources

Read for this work, on top of the design skill's list: doomwiki.org (public API) —
Lift, Making a lift, Advanced lift design techniques, Linedef type, Moving platforms
limit, Player, Monster behavior, Monsters stuck in doortracks…, Sky, Sky hack, Visplane
overflow, Unpegged, Texture, Sector, Doom rendering engine, John Romero (the design
rules quoted in §8), E1M1: Hangar, MAP01: Entryway; and the *Unofficial WAD Designers'
Handbook* 2.1 on stairs, windows (a window is its own sector; unpeg above and below it)
and trapped players.

Not found: the wiki has no articles under the titles Making a window, Making stairs,
Window, Stairs, Ledge, Dropoff, Balcony or Romero's rules (the requests came back
empty). The window and stair recipes here are therefore the Handbook's plus what was
measured in this engine, not a wiki tutorial. doomworld.com sits behind a bot check,
which was left alone.
