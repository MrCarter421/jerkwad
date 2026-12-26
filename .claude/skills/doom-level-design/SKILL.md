---
name: doom-level-design
description: Classic Doom level-design rules as this repo encodes them — where monsters, weapons, ammo, health, keys and deathmatch starts go, and the hard numbers behind them. Use when changing the director (dirPlaceThings / etherBuildLevel), adding a room structure, touching thing placement or key doors, or judging whether a generated level "plays right".
---

# Doom level design — the rules this engine follows

Distilled from the classic references (list at the bottom) and turned into code in
`wad_editor.jsx` ("THE DIRECTOR"). Each rule names where it lives and which validator
proves it. **If you change a rule, change the validator's expectation in the same
commit** — `scripts/check-design.js` is written independently of the director on purpose.

## 1. Hard numbers

| Fact | Value | Consequence here |
|---|---|---|
| Player | 56 tall, radius 16, steps up ≤ 24 | spots need 56 headroom; risers ≤ 24 (16 preferred) |
| Walkable gap | > 32 wide; 64 is comfortable | walkways ≥ 64 clear, treads ≥ 32 |
| Monster sizes | radius 16 (lost soul) … 128 (spiderdemon), height 56–110 | `DIR_MONSTERS[type].r / .h`; big ones get a `canStand(r + 4, h)` test |
| Flats | 64 × 64, pinned to the 64-unit world grid | teleporter pads are 64 × 64 on a grid cell so GATE shows whole |
| DOOR1 / BIGDOOR | 64 × 72 / 128 × 128 | door headers cap the upper at +72 / +128 |
| Thing flags | 1 = skills 1–2, 2 = skill 3, 4 = skills 4–5, 8 = ambush ("deaf"), 16 = multiplayer only | never OR flags to 7 blindly — it erases the skill tiers |
| Key doors | DR 26 blue / 27 yellow / 28 red (D1: 32 / 34 / 33) | `KEY_DOORS`; trim is DOORBLU / DOORYEL / DOORRED |
| Keys | cards 5 blue, 6 yellow, 13 red; skulls 40, 39, 38 | `DIR_KEY_THINGS` |
| Deathmatch starts | fewer than 4 is an engine error; only the first 10 are used | arena places exactly 10 |
| Damaging floors | sector specials 4, 5, 7, 11, 16 | `DIR_DAMAGE_FLOORS`; no pickups, no starts on them |

## 2. Progression

- **The exit goes in the deepest room** of the connection graph, so the whole level is on
  the way to it. An outdoor landscape counts as 1.5 rooms deeper (V0.64): a summit is worth
  finishing on, and the post stands on its goal, not in the middle of its lake. Monster tier, group size and weapons ramp with depth (`tOf[room]`, 0…1).
- **The start room is clean** and nothing stands within 384 units of the start — overlapping
  rooms share one space, so "not in the start room" alone is not enough.
- **Pacing breathes**: the first room after the start is gentle (×0.5), every third depth
  is a breather (×0.65), the exit room (×1.5) and each key room (×1.3) are defended.
- **Lock and key**: doors on the path to the exit are locked; each key sits down a side
  branch the player was not forced through, so the branches matter. 1 / 2 / 3 locks from
  5 / 14 / 28 rooms. Key doors also stop monsters following the player.
- **Never solved on paper only.** `etherBuildLevel` re-walks the *built* map key by key
  (`dirKeyProgress`). A colour whose key cannot be reached is removed; so is a lock that
  can be walked around (a rescue corridor the planner never asked for). An open level
  beats an unfinishable one, and a door that gates nothing is just a detour.

## 3. Fights

- **Nothing is placed where it cannot stand or be reached.** Placement runs on the built
  geometry (`dirProbe`: ray-cast sector lookup + line hash), never on room centres. Safe
  ground = reachable from the start ∩ can still reach the exit. Where the west and east
  rays disagree about the sector (bad geometry in overlapped levels) nothing is placed.
- **Monsters keep their width from walls and each other** — a monster overlapping a wall
  or another monster is stuck. Doorways stay clear so the player can back out.
- **Hitscanners are capped per room** (3 / 5 / 6 / 8 by difficulty): they cannot be dodged.
- **Snipers on high ground the player can see**; melee monsters on the main floor; flyers
  anywhere with headroom. Bosses only in the exit room of levels with ≥ 8 rooms, one at most.
- **Ambush**: a share of ranged monsters (0 / 15 / 25 / 30 %, +25 % in overlapped rooms) is
  flagged deaf and set either side of the way in. Sound floods through open two-sided
  lines and is stopped by closed doors; a deaf monster ignores it and waits for line of
  sight — so it hits the player from behind instead of the room rushing the first shot.

## 4. Skill levels

The enemy dial is the count on **skill 3**. Of every 7 monsters dealt, 3 appear on all
skills, 2 more from skill 3 up and 2 on skills 4–5 only (`SKILL_DEAL = [7,6,4,7,6,4,7]`),
so skills 1–2 see 60 % and 4–5 see 140 % — exactly, level-wide. Pickups are on all skills.

## 5. Economy

- **Ammo is counted in damage**, not boxes: enough to kill what was placed and not much
  more. Per unit, misses and overkill included: bullet 7, shell 50, rocket 140, cell 15
  (≈ 70 % of textbook). Budget = monster HP × 1.9 / 1.6 / 1.4 / 1.25 (easy…nightmare),
  less half of what zombies, sergeants and chaingunners drop, less what comes with guns
  and the 50 starting bullets.
- **Laid where it is needed**: 60 % in the room before the fight, 40 % in it, split by
  the weapons owned by then, near the door the player enters by. What a room cannot hold
  is owed to the next room, not written off.
- **Weapons arrive in order** along the path: shotgun at the start, chaingun ≈ 25 %,
  super shotgun 40 %, rocket launcher 55 %, plasma 75 % (hidden, side branch), BFG 85 %
  (nightmare only). One BFG, one soulsphere, at most.
- **Health follows expected damage taken** (monster threat × 1.3 / 1.0 / 0.8 / 0.65), at
  the far end of the room — a reward for finishing the fight, not a top-up before it.
- **Dead ends pay**: soulsphere, blue armour, backpack, berserk, computer map. A radiation
  suit goes where most of a room is a damaging floor.

## 6. Deathmatch (arena mode)

- **Ten starts, far apart** (farthest-point sampling, ≥ 256 apart), clear of walls, and
  **kept empty**: a respawning player telefrags whatever stands on a start.
- **A shotgun within reach of every start** — nobody spawns helpless.
- **Power weapons as far from each other as possible**, in rooms that read as forts
  (`DIR_FORTS`); each gets one box of its ammo. The chainsaw goes in a maze-like room.
- **Small ammo along the routes**, boxes only beside the big guns. Health is sparse.
  Armour and the one soulsphere far apart. **No backpacks.**
- Keys are handed to everyone in deathmatch, so arena levels have no key doors.
- Co-op starts P2–P4 stand beside P1, not scattered.
- The level must not depend on the mode checkbox: host and joiner rebuild it from
  `{seed, rooms, enemies}` and the engine SHA1-checks the WAD.

## 7. Geometry habits the references insist on

(Floor heights, stairs, lifts, windows and terraces have their own skill since V0.61:
`.claude/skills/doom-verticality/SKILL.md`. Read it before touching anything that
changes a floor. Lakes, canyons, mountains, castles: `doom-landscapes`, V0.64.)

- Height is advantage; make reaching it a choice. Low cover (≈ 40) stops shots without
  hiding a standing player. Never cover dead centre — that is where a start lands.
- Risk and reward: the good ground sits behind a hazard.
- Landmarks by contrast in light and height (the light half is §7b).
- Never a place you can enter and not leave: any pit deeper than 24 gets stairs.
- Every wall must face the sector it names. Carving one structure over another still
  closes into loops and still passes a topology check; `scripts/check-void.js` is the guard.

## 7b. Light (built in V0.59 — pass 5d and the final pass of the generator)

Doom draws light in 16 bands (`light >> 4`): a step under 16 is invisible, a step of 16
reads as a change, 32+ reads as a different place. A sector has ONE special, so a
damaging floor can never also flicker. A wall is lit by the sector it faces — a closed
post's own light is never seen.

| Rule | Number | Why |
|---|---|---|
| Sky | open sky 192–224, never under 176 | daylight is the reference everything else is read against |
| Depth | roofed rooms lose 8 per quarter of the way to the exit (`classic`) | the level tightens as you go; the walk from the start is the measure, not distance |
| Start / exit | start room ≥ 160 and never flickers; exit room ≥ 192 | you can read the first room; the way out is the brightest roofed place |
| Contrast | two rooms joined by a door within 16 of each other → the deeper drops 16 | a doorway should be a change of place |
| Continuity | rooms that share floor or an open wall stay within 48 | one space must not have a hard line across its floor |
| Corridors | 32 under the dimmer end, 96–160; door bodies darker still | corridors are the dark between rooms |
| Doorways | lintel strip = room + 32; a key door's lintel is 255 and glows (special 8) | you find the way out of a room by its lit doorways, and the lock by its pulse |
| Teleporter pads | 255, glow (8) | same language as the lock: pulsing = go here |
| Trim rings | step evenly from the wall's light to the centre feature's | a lit dais spills outward; a pit draws the gloom in |
| Hazards | lava ≥ 216, nukage/slime ≥ 184 | damaging floors must be seen; they cannot blink (one special) |
| Floor | nothing you can stand in under 96 | dark for tension, never black — monsters must be shootable |
| Effects | fire flicker (17) in torch-lit stone, likelier with depth; faulty blink (1) in deep corridors; never strobes, never the start | flicker is seasoning: under 60% of rooms |

`mood` (`bright` / `classic` / `dark`) shifts roofed rooms, changes the depth slope and
scales how often a light is faulty. It never touches sky, the exit, hazards or geometry:
the plan draws from its own RNG, so a seed builds the same walls at every mood.

## 8. Where it lives, and what proves it

| Piece | Code | Proof |
|---|---|---|
| Layout only (rooms, corridors, overlap) | `etherGenerateLevel` | `check-reachability.js` |
| Layout → build → verify → place → re-verify | `etherBuildLevel` | `check-design.js` |
| Thing placement | `dirPlaceThings` | `check-design.js` A–H, `check-spawns.js` |
| Lock planning / proof | `dirPlanLocks`, `dirKeyProgress` | `check-design.js` D |
| Key doors in geometry | `KEY_DOORS`, pass 8d lintels | `check-textures.js`, `check-design.js` D |
| Wall labelling | pillar / pad / exit-post host lookup | `check-void.js`, `check-structures.js` |
| Light plan | pass 5d (`MOODS`, `lightDepth`, `seamPairs`), final pass, `map.lightPlan` | `check-light.js` (and `MOOD=dark`, `FUSE=0.45`) |
| What survives fusion | `fusedFeatureFate`, `FUSE_ISLAND`, `FUSE_RING` | `check-fusion.js` |
| Height: relief, stairs, lifts, windows, terraces | pass 5 / 5a — see the `doom-verticality` skill | `check-heights.js`, and `RELIEF=rolling|steep` on every validator |
| Real engine | — | `MODE=sp node scripts/check-engine-boot.js 24` |

Negative control for any of them: `JERKWAD_ENGINE=<old bundle> node scripts/check-….js`.

## 9. Known gaps (researched, not built)

- **Monster closets** — sealed rooms opened by a walk-over line, the classic way to
  repopulate ground the player has already cleared. Needs a tagged door sector and a
  W1 trigger; a "vault" preset is the natural home.
- **Secrets** (sector special 9) — deliberately off since V0.52; dead-end prizes are the
  stand-in.
- **Light as a gameplay signal** — the plan (§7b) sets ambience. Not built: lights that
  go out when you take the key, a dark room that lights when its ambush fires, light
  that leads to a secret. All need tagged sectors and triggers, like closets.

## Sources

Read for this work: *Doom Level Design FAQ* v1.2, *Deathmatch Level Design Guidelines*
1.0, *The Unofficial WAD Designers' Handbook* 2.1, *Doom Metrics* (all from the
gamers.org idgames mirror), and doomwiki.org articles via its public API — Key, Skill
level, Sound propagation, Monster closet, Deathmatch, Deathmatch start, Telefrag,
Teleporter, Damaging floor, Static limits and others.

Not read: doomworld.com and doomwiki's HTML pages sit behind a bot check, which was
left alone. Anything attributed to forum lore here should be treated as unverified.
