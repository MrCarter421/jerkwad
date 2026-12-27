---
name: doom-landscapes
description: Big outdoor country in generated Doom levels as this repo builds it — lakes, canyons, mountains, a dam, a castle, a spire, a great hall — painted on a 32-unit cell lattice, and how steep levels are laid out round them. Use when adding or changing a landscape painter, LAND_THEMES, landSettle / landSnug, landDeal, windows onto open country, exits on goals, the player-box walk (scripts/lib/walk.js), or when judging whether an outdoor area reads as a place.
---

# Doom landscapes — how this engine builds country

Companion to `doom-verticality` (floors, stairs, lifts, windows, the skyline and its trim) and
`doom-level-design` (what goes in the rooms). Built in V0.64. **Change a rule and its
validator in the same commit.**

## 1. What the shapes are drawn to

Two hand-made maps with big outdoors were measured (HOOVER.WAD and a valley built in this
editor), and our own steep levels with the same ruler. Nothing of theirs is copied; the
numbers are targets. 16-room steep levels, mean of 6:

| | hand-made (2) | V0.63 corridor / mixed | V0.64 corridor / mixed |
|---|---|---|---|
| area, M units² | 15.7 – 18.2 | 10.4 / 9.7 | 16.0 / 15.6 |
| under open sky | 65 – 70% | 39 / 45% | 60 / 63% |
| water | 28 – 30% | 5 / 6.5% | 13 / 13.5% |
| largest single open space, M | 9.5 – 12.8 | 1.3 / 1.9 | 4.3 / 4.8 |
| walkable height inside it | 512 – 526 | 21 / 42 | 316 / 283 |
| edges you can stand on and look down from | 3.5k – 10.6k | 1.4k / 1.2k | 21.7k / 14.5k |
| median drop at them | 256 – 350 | 40 / 32 | 101 / 83 |

What the maps taught, in order of how much it shows:
1. **One space, not many.** Their biggest area is several times our largest yard, and
   rooms open off it at different heights. So a steep level is built *round* a landscape.
2. **The view is the reward.** What you remember is a long edge with a real drop under
   it. Every landscape has one, and the way up to it is a stair on one side and a lift on
   another.
3. **Water is ground cover.** A quarter to a third of the floor. It reads as distance.
4. **Diagonals make country.** 23–41% of their wall length is off the grid. We cut
   corners at 45°; a shore of square steps reads as a tiled bath.
5. **Rock against ground.** If the cliff and the floor are the same brown the shelves
   vanish. `LAND_THEMES` pairs were picked from the measured average colour of the
   textures, at least 25 apart. Check a new theme that way, then in the engine.

## 2. How one is made

`paintLand(feature, w, h, R, isFree, theme)`: a lattice of 32-unit cells, each labelled
with a STYLE (height, floor, riser, kind). Painters use sets of cells — `blob`, `grow`,
`shrink`, noise — and builders: `flight` (stairs), `hoist` (lift), `tower`, `building`,
`boulders`, `massif`. The outline between styles is then drawn with cut corners.

| Preset | Size | What it is |
|---|---|---|
| Great Lake | 2048×1792 | wading water, a lighthouse on an island (lift), a boardwalk, a crag with a path |
| River Canyon | 2560×1664 | a gash 208–256 deep, a river, ledges, a natural bridge; path down one half, lift the other |
| The Mountain | 2048² | four shelves, each flight a quarter turn further round; tarns at the foot |
| The Dam | 2560×1920 | a lake held by a curved wall you walk along, a valley 256 below |
| Castle | 2048² | moat, wall walk, four towers, two gates, a keep you can enter |
| The Spire | 1280² | a tower with stairs on the outside, 272 up, or the lift |
| Great Hall | 1664×1280 | indoors, 352 to the roof, a gallery on three sides, a grand stair, a pool |

Rules every one keeps:
- **Yard**: level ground at the room's floor, `LAND_RING` (128) wide round the edge, so
  doors, windows, pads and seams always meet flat floor.
- **Stairs**: riser 16 (24 at most), tread ≥ 32, flight 96 wide.
- **Everything has an `F_SKY1` ceiling** and the room has a `_skyRim`; a building is
  closed (floor = ceiling = roof) or its walls are drawn up to the sky.
- **Unreachable tops** stand ≥ 128 above the highest walked floor.
- **A goal**: the best place in it. `map.landGoals[roomIdx]`; the exit goes there.
  The post is carved long after `landSnug` proved every way out, so it needs 40 clear of
  any cliff or wall on all four sides (`roomy`): a player can always walk round it. At 8
  clear it once closed the only way out of a canyon floor. The same goes for anything
  else solid you put into a landscape after it is painted.
- **Own dice** seeded by one `rand()` draw, only in land rooms: levels without one are
  unchanged, and the same seed is the same land on every machine.

## 3. Nowhere to get stuck

A landscape has thousands of edges, so "looks fine" is not a test. After painting, up to
six rounds of:
- `landSettle` — a 64-wide flood both ways over the cells. Ground you can drop onto and
  not leave is pushed down to its neighbour. A cheap first pass.
- `landSnug` — the real guard: a 32×32 player on an 8-unit grid over the *drawn* outline,
  cut corners and all. It fills nooks where a body fits in and cannot get out. Without it
  1 of 12 steep mixed levels had a pocket; without either pass, 3.

A painting that cannot be made safe is thrown away and rolled again (six times), then the
room becomes a lake or a spire, and only then a plain yard (`r._landLost`).
*Tried and dropped*: treating a cut corner as belonging to the higher cell. It made more
pockets than it closed.

## 4. The player is a box

Doom tests a 32×32×56 box: he stands on the HIGHEST floor he touches and is stopped by the
LOWEST ceiling he touches. Two bugs passed every sector-to-sector check for that reason:
- **Stairs down to a door.** With 32-deep treads his heels are still on a tread 24 up when
  his chest reaches the landing's door-height ceiling: 48 of room for 56 of player. Every
  flight with such treads was impassable downhill (42 of 720 gap × rise combinations).
  The low landing is now a short *vestibule* at door height, then a *lobby* with headroom.
  **Rule: a ceiling at +72 stays ≥ 40 units clear of any floor above +16.**
- **A block in the tower's stairs.** The pass that adds escape steps to pits put one in
  the middle of each flight of Terraced Heights. It now skips `kind: 'step'`.

`scripts/lib/walk.js` walks the built map with those rules. Use it for any claim that a
player can get somewhere.

## 5. Steep levels round them

- `landDeal`: `min(4, 1 + floor(rooms / 9))` landscapes from 4 rooms up. The first is
  outdoors and is room 0, the hub; one of the first two is mostly water.
- Flat and rolling levels never draw one (their room choice is the same as V0.63).
- Rooms line up along a landscape's sides, and hubs are preferred as anchors. A room
  joined to an outdoor landscape is higher than it three times in four.
- `etherProposeWindows` favours windows onto open country, up to six per landscape.
- Overlapped styles set a landscape edge-on, 128 deep and never past 160.
- **Exits like a summit**: an outdoor landscape counts as 1.5 rooms deeper when the exit
  room is chosen, and the exit post stands on its goal.
- **Budget**: each costs the blockmap what 4–6 plain rooms do. In corridor levels past 70
  rooms each takes the place of up to six, so 100 rooms still fits.

## 6. Adding one

1. An entry in `SHAPESHIFTER_PRESETS` (`land: true`), `LAND_FEATURES` (rim, sky, smallest
   size), `LAND_PAINTERS`, `FUSE_ISLAND`, `DIR_FORTS` if it is defensible, and `WANT` in
   `check-land.js` (the check fails on a landscape it knows nothing about).
2. `L.must.push([u, v])` for every place a player has to reach and `L.goal(u, v)` once.
   Neither may be in a needle, a parapet or water that has been filled.
3. Return `false` when the free space is too small; never paint half of it.
4. `node scripts/check-walk.js presets <id>`, `check-structures.js`, `check-fusion.js`,
   `check-land.js`, then look at it in the real engine from the ground and from the goal.

## 7. Proof

| What | Check |
|---|---|
| Player gets everywhere and back; every corridor climb both ways | `check-walk.js` |
| Painted, repeatable, tall and wet enough; steep levels built round them | `check-land.js` |
| Walls, cracks, textures, light, fusion | the usual battery with `RELIEF=steep` |

Negative controls (each fails by name): the V0.63 engine and the lobby put back at door
height (corridors), the escape step put back (Terraced Heights), `landSnug` off, both
repair passes off (steep mixed levels), `LAND_DEAL_MAX = 0` (check-land). `landSettle`
off alone does **not** fail: `landSnug` covers for it.

## 8. Known gaps

- Water is still half of what the hand-made maps have, and the largest open space less
  than half: that would take landscapes joined to each other under one sky.
- No water that moves, no room over room, no caves inside the mountain.
- The director uses goals for exits and windows for views, but does not yet put snipers
  on ledges because they overlook something.
