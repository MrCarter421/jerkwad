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
// How much darker the far third must be than the near third, on average.
// Bright is flat on purpose. So are heavily overlapped levels: CONTINUITY
// (one floor, no hard line) outranks DEPTH, and a complex is one floor.
const DEPTH_GAP = (MOOD === 'bright' || process.env.STYLE || FUSE >= 0.6) ? 4 : 8;
const DR = new Set([1, 26, 27, 28, 31, 32, 33, 34]), KEYED = new Set([26, 27, 28, 32, 33, 34]);
const STROBES = new Set([2, 3, 4, 12, 13]), LIGHTFX = new Set([1, 2, 3, 8, 12, 13, 17]);

const fails = new Map();
const fail = (kind, where) => { const f = fails.get(kind) || { n: 0, first: where }; f.n++; fails.set(kind, f); };
let levels = 0, keyDoors = 0, pads = 0, doors = 0, seams = 0, fx = 0, roomsSeen = 0;
const nearL = [], farL = [];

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
  for (const id of body) {
    const around = [...(nb.get(id) || [])].map(x => sec.get(x)).filter(s => s && open(s));
    if (around.length < 2) continue;
    doors++;
    // the corridor is the neighbour that touches another door body as well
    const cor = around.find(s => [...(nb.get(s.id) || [])].some(x => x !== id && body.has(x)));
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
    roomOf.set(r.outer, k); roomsSeen++;
    if (!r.pinned && s.light !== Math.max(96, r.light)) fail('the plan and the map disagree', `${tag} room ${k}: plan ${r.light}, sector ${s.light}`);
    if (!r.outdoor && !r.pinned && r.feature !== 'liminal') (r.depth <= 0.34 ? nearL : r.depth >= 0.66 ? farL : []).push(s.light);
    if (k === plan.start) {
      if (s.light < 160 && !r.pinned) fail('a start room darker than 160', `${tag} ${s.light}`);
      if (LIGHTFX.has(s.special)) fail('a start room that flickers', `${tag} special ${s.special}`);
    }
    if (k === plan.exit && s.light < 192 && !r.pinned) fail('an exit room darker than 192', `${tag} ${s.light}`);
  });
  const p1 = map.things.find(t => t.type === 1);
  if (p1) {
    const here = sec.get(E.sectorAt(map, E.buildSectorLoops(map), p1.x, p1.y));
    if (here && here.light < 136) fail('player 1 starts in the dark', `${tag} light ${here.light}`);
  }
  for (const l of map.linedefs) {
    if (l.back === -1 || l.back == null || DR.has(l.special)) continue;
    const A = sd.get(l.front).sector, B = sd.get(l.back).sector;
    if (!roomOf.has(A) || !roomOf.has(B) || A === B) continue;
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
if (nearL.length >= 10 && farL.length >= 10 && mean(farL) > mean(nearL) - DEPTH_GAP) fail('far rooms are not darker than near ones', `near ${mean(nearL).toFixed(0)}, far ${mean(farL).toFixed(0)}`);
if (roomsSeen && fx > roomsSeen * 0.6) fail('light effects everywhere', `${fx} effects for ${roomsSeen} rooms`);
if (!fails.size) { console.log('\nOK — lit doorways, dim corridors, pulsing locks and pads, darker with depth, nothing black'); process.exit(0); }
console.log('');
for (const [k, f] of [...fails].sort((a, b) => b[1].n - a[1].n)) console.log(`  ${String(f.n).padStart(4)}  ${k}   e.g. ${f.first}`);
console.log('\nFAIL');
process.exit(1);
