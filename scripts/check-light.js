#!/usr/bin/env node
// ============================================================================
// "Is the level LIT, or just bright?"
//
// The light plan (wad_editor.jsx, "THE LIGHT PLAN") makes promises. This reads
// the built map and holds it to them. Everything here is measured on sectors
// and linedefs — the plan's own report (map.lightPlan) is only used to know
// which sector is which room, and is itself checked against the sectors.
//
//   FLOOR       nothing you can stand in is darker than 96
//   SKY         open sky is bright: every sky-ceilinged floor is 176+
//   DOORS       going through a door changes the light: the lit strip under
//               the lintel is brighter than the corridor behind the door
//   KEY DOORS   a locked door's lintel is at full brightness and pulses
//   PADS        a teleporter pad is at full brightness and pulses
//   CORRIDORS   a corridor is dimmer than the doorways at both its ends
//   SEAMS       two rooms fused into one space are within 64 of each other
//   START/EXIT  the start is readable (160+), the exit is lit (192+)
//   DEPTH       over the whole run, far rooms are darker than near ones
//   CONTRAST    a level uses at least five of Doom's sixteen light bands
//   EFFECTS     no strobes; the start room does not flicker; flicker is the
//               exception, not the rule
//
//   node scripts/check-light.js [seeds] [rooms]
//   FUSE=0.45 …               overlapped levels (seams are tested there)
//   MOOD=bright|dark …        the other two settings of the dial
//   JERKWAD_ENGINE=<path> …   negative control
// ============================================================================
const G = require('./lib/gen.js');
const E = G.loadEngine();
const SEEDS = parseInt(process.argv[2] || '12', 10);
const ROOMS = parseInt(process.argv[3] || '14', 10);
const FUSE = parseFloat(process.env.FUSE || '0');
const MOOD = process.env.MOOD || undefined;   // bright | classic | dark
// DEPTH: how much brighter "near the start" has to read than "far from it",
// each room measured against the average for its own theme. The plan's
// slope is small on purpose (classic: 32 across the whole level, before the
// door-contrast and seam passes pull neighbours back together) and bright
// is flatter still. Measured over 30 levels, standard error 2-3:
//                      corridor   mixed   overlap   FUSE .45/.7   bright
//     with the slope      +7       +11      +10      +12 / +13    +5..+9
//     slope removed       -4        -1       -1       +0 /  0     -3..+1
// (with no slope the far rooms come out BRIGHTER: the exit's light pulls
// the rooms round it up.) The bar sits between the two rows.
const DEPTH_GAP = MOOD === 'bright' ? 2 : 3;
const DR = new Set([1, 26, 27, 28, 31, 32, 33, 34]), KEYED = new Set([26, 27, 28, 32, 33, 34]);
const STROBES = new Set([2, 3, 4, 12, 13]), LIGHTFX = new Set([1, 2, 3, 8, 12, 13, 17]);

const fails = new Map();
const fail = (kind, where) => { const f = fails.get(kind) || { n: 0, first: where }; f.n++; fails.set(kind, f); };
let levels = 0, keyDoors = 0, pads = 0, doors = 0, seams = 0, fx = 0, roomsSeen = 0;
const nearL = [], farL = [];
// DEPTH is judged within a theme. Rooms have their own base light (a
// catacomb sits near 120, a reactor near 190), so the plain average of
// "rooms near the start" against "rooms far from it" moves with whichever
// themes the seeds happened to put at each end: adding one dim preset to the
// pool moved it three points and failed this check with the falloff intact.
// byTheme holds every counted room as { feature, band, light }; the verdict
// compares each room with the average for its own theme.
const byTheme = [];

for (let i = 1; i <= SEEDS; i++) {
  const mode = i % 2 ? 'sp' : 'arena';
  const seed = i * 7919 + ROOMS;
  const b = G.arenaBuild(E, { seed, rooms: ROOMS, enemies: ROOMS * 2, mode, fuse: FUSE, mood: MOOD });
  const map = b.map, tag = `seed ${seed} ${mode}`;
  levels++;
  const sec = new Map(map.sectors.map(s => [s.id, s])), sd = new Map(map.sidedefs.map(s => [s.id, s]));
  const open = s => s.ceilH > s.floorH;

  // adjacency, and which sectors are door bodies
  const nb = new Map(), keyed = new Set(), body = new Set();
  const add = (a, b) => (nb.get(a) || nb.set(a, new Set()).get(a)).add(b);
  for (const l of map.linedefs) {
    if (l.back === -1 || l.back == null) continue;
    const A = sd.get(l.front).sector, B = sd.get(l.back).sector;
    if (A === B) continue;
    add(A, B); add(B, A);
    if (DR.has(l.special)) for (const id of [A, B]) {
      const s = sec.get(id);
      if (s && !open(s)) { body.add(id); if (KEYED.has(l.special)) keyed.add(id); }
    }
  }

  // FLOOR, SKY, EFFECTS (strobes)
  const bands = new Set(); let lo = 255, hi = 0;
  for (const s of map.sectors) {
    if (!open(s)) continue;
    if (s.light < 96) fail('a floor darker than 96', `${tag} ${s.id} light ${s.light}`);
    if (s.ceilTex === 'F_SKY1' && s.light < 176) fail('open sky darker than 176', `${tag} ${s.id} light ${s.light}`);
    if (STROBES.has(s.special)) fail('a strobe', `${tag} ${s.id} special ${s.special}`);
    if (LIGHTFX.has(s.special)) fx++;
    bands.add(s.light >> 4); lo = Math.min(lo, s.light); hi = Math.max(hi, s.light);
  }
  if (bands.size < 5 || hi - lo < 80) fail('a flat-lit level', `${tag} ${bands.size} bands, ${lo}..${hi}`);

  // DOORS, KEY DOORS, CORRIDORS
  const climbPieces = new Set();
  for (const c of (map.heightPlan && map.heightPlan.corridors) || []) for (const p of c.pieces || []) climbPieces.add(p.sec);
  for (const id of body) {
    const around = [...(nb.get(id) || [])].map(x => sec.get(x)).filter(s => s && open(s));
    if (around.length < 2) continue;
    doors++;
    // the corridor is the neighbour that touches another door body as well
    // — or, in a corridor that climbs (V0.61), the landing: a flight of
    // stairs has a door at each END, not two doors on one sector
    const cor = around.find(s => climbPieces.has(s.id)) ||
      around.find(s => [...(nb.get(s.id) || [])].some(x => x !== id && body.has(x)));
    const lintel = around.find(s => s !== cor);
    if (!cor || !lintel) continue;
    if (lintel.light - cor.light < 16) fail('a doorway no brighter than its corridor', `${tag} door ${id}: lintel ${lintel.light}, corridor ${cor.light}`);
    if (keyed.has(id)) {
      keyDoors++;
      if (lintel.special !== 8 || lintel.light < 248) fail('a key door that does not pulse', `${tag} door ${id}: lintel light ${lintel.light} special ${lintel.special}`);
    }
  }

  // PADS
  for (const s of map.sectors) {
    if (s.floorTex !== 'GATE1' || !open(s)) continue;
    pads++;
    if (s.light < 248 || s.special !== 8) fail('a teleporter pad that does not pulse', `${tag} ${s.id} light ${s.light} special ${s.special}`);
  }

  // the plan's report against the sectors, then START / EXIT / DEPTH / SEAMS
  const plan = map.lightPlan;
  if (!plan) { fail('no light plan in the map', tag); continue; }
  const roomOf = new Map();
  plan.rooms.forEach((r, k) => {
    const s = sec.get(r.outer);
    if (!s) return;                                   // wholly covered by later rooms
    for (const id of [r.outer, r.rim, r.eave]) if (id && sec.has(id)) roomOf.set(id, k);
    roomsSeen++;
    // The outer band of an open room with trim rings is its eave, 16 darker
    // than the room it stands round: judge the room.
    const light = s.light + (r.eave === r.outer ? 16 : 0);
    if (!r.pinned && light !== Math.max(96, r.light)) fail('the plan and the map disagree', `${tag} room ${k}: plan ${r.light}, sector ${s.light}`);
    if (!r.outdoor && !r.pinned && r.feature !== 'liminal') {
      const band = r.depth <= 0.34 ? 'near' : r.depth >= 0.66 ? 'far' : 'mid';
      (band === 'near' ? nearL : band === 'far' ? farL : []).push(light);
      byTheme.push({ feature: r.feature, band, light });
    }
    if (k === plan.start) {
      if (light < 160 && !r.pinned) fail('a start room darker than 160', `${tag} ${light}`);
      if (LIGHTFX.has(s.special)) fail('a start room that flickers', `${tag} special ${s.special}`);
    }
    if (k === plan.exit && light < 192 && !r.pinned) fail('an exit room darker than 192', `${tag} ${light}`);
  });
  const p1 = map.things.find(t => t.type === 1);
  if (p1) {
    const here = sec.get(E.sectorAt(map, E.buildSectorLoops(map), p1.x, p1.y));
    if (here && here.light < 136) fail('player 1 starts in the dark', `${tag} light ${here.light}`);
  }
  for (const l of map.linedefs) {
    if (l.back === -1 || l.back == null || DR.has(l.special)) continue;
    const A = sd.get(l.front).sector, B = sd.get(l.back).sector;
    if (!roomOf.has(A) || !roomOf.has(B) || roomOf.get(A) === roomOf.get(B)) continue;
    const ra = plan.rooms[roomOf.get(A)], rb = plan.rooms[roomOf.get(B)];
    if (ra.pinned || rb.pinned) continue;
    seams++;
    if (Math.abs(sec.get(A).light - sec.get(B).light) > 64) fail('a light jump across an open seam', `${tag} ${sec.get(A).light} | ${sec.get(B).light}`);
  }
}

const mean = a => a.length ? a.reduce((t, v) => t + v, 0) / a.length : 0;
console.log(`  ${levels} levels x ${ROOMS} rooms${FUSE ? ', ' + Math.round(FUSE * 100) + '% overlap' : ''}${MOOD ? ', mood ' + MOOD : ''}`);
console.log(`  doors ${doors}  key doors ${keyDoors}  teleporter pads ${pads}  open seams ${seams}  sectors with a light effect ${fx}`);
console.log(`  indoor rooms near the start: ${mean(nearL).toFixed(0)} (${nearL.length})   far from it: ${mean(farL).toFixed(0)} (${farL.length})`);
{
  // each room against its own theme's average, then near against far
  const sum = new Map();
  for (const r of byTheme) { const t = sum.get(r.feature) || { n: 0, t: 0 }; t.n++; t.t += r.light; sum.set(r.feature, t); }
  const off = (band) => byTheme.filter(r => r.band === band && sum.get(r.feature).n >= 4).map(r => r.light - sum.get(r.feature).t / sum.get(r.feature).n);
  const near = off('near'), far = off('far'), gap = mean(near) - mean(far);
  const vr = (a) => { const m = mean(a); return a.length > 1 ? a.reduce((t, v) => t + (v - m) * (v - m), 0) / (a.length - 1) : 0; };
  const se = Math.sqrt(vr(near) / Math.max(1, near.length) + vr(far) / Math.max(1, far.length));
  console.log(`  the same theme, near against far: ${gap >= 0 ? '+' : ''}${gap.toFixed(1)} brighter near the start, ± ${se.toFixed(1)} (${near.length} / ${far.length} rooms)`);
  if (near.length >= 10 && far.length >= 10 && gap < DEPTH_GAP) fail('far rooms are not darker than near ones of the same theme', `near ${mean(near).toFixed(1)}, far ${mean(far).toFixed(1)} against the theme's average: gap ${gap.toFixed(1)} ± ${se.toFixed(1)}, want ${DEPTH_GAP}`);
}
if (roomsSeen && fx > roomsSeen * 0.6) fail('light effects everywhere', `${fx} effects for ${roomsSeen} rooms`);
if (!fails.size) { console.log('\nOK — lit doorways, dim corridors, pulsing locks and pads, darker with depth, nothing black'); process.exit(0); }
console.log('');
for (const [k, f] of [...fails].sort((a, b) => b[1].n - a[1].n)) console.log(`  ${String(f.n).padStart(4)}  ${k}   e.g. ${f.first}`);
console.log('\nFAIL');
process.exit(1);
