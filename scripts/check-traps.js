#!/usr/bin/env node
// ============================================================================
// Trap validator — "can you get back out?"
//
// check-reachability.js asks whether the player can REACH every room. This
// asks the opposite and nastier question: is there anywhere the player can
// get INTO and never leave? A 48-deep nukage pit is a one-way drop — Doom's
// step-up limit is 24 — so falling in (or, worse, SPAWNING in) is a soft-lock
// with a damage floor ticking away.
//
// Method: build the DIRECTED walk graph (drop any height, climb <= 24, doors
// and lifts both ways, teleporters one way), then
//     F = sectors reachable FROM the P1 start
//     R = sectors that can reach the P1 start
// Anything in F but not in R is a trap. Every player / deathmatch start must
// also sit inside R, or that player is stuck from the first frame.
//
//   node scripts/check-traps.js [numSeeds] [rooms]
//   FUSE=0.25 …    the editor's fused path
//   JERKWAD_ENGINE=<path> …   negative control
// ============================================================================
const G = require('./lib/gen.js');
const E = G.loadEngine();
const STEP = 24, HEADROOM = 56;
const DOORS = new Set([1, 26, 27, 28, 31, 32, 33, 34, 117, 118]);
const LIFTS = new Set([10, 21, 62, 88, 120, 121, 122, 123]);
const DAMAGE = new Set([4, 5, 7, 11, 16]);

function analyze(map) {
  const sec = new Map(map.sectors.map(s => [s.id, s]));
  const sd = new Map(map.sidedefs.map(s => [s.id, s]));
  const liftTags = new Set(map.linedefs.filter(l => LIFTS.has(l.special) && l.tag).map(l => l.tag));
  const isLift = (s) => !!(s.tag && liftTags.has(s.tag));
  const closed = (s) => s.ceilH === s.floorH;
  const fwd = new Map(), rev = new Map();
  const edge = (a, b) => {
    (fwd.get(a) || fwd.set(a, new Set()).get(a)).add(b);
    (rev.get(b) || rev.set(b, new Set()).get(b)).add(a);
  };
  for (const l of map.linedefs) {
    if (l.back === -1 || l.back == null) continue;
    const a = sd.get(l.front), b = sd.get(l.back);
    if (!a || !b) continue;
    const A = sec.get(a.sector), B = sec.get(b.sector);
    if (!A || !B || A === B) continue;
    if (DOORS.has(l.special)) { edge(A.id, B.id); edge(B.id, A.id); continue; }
    if (l.flags & 1) continue;
    if (closed(A) || closed(B)) continue;
    if (isLift(A) || isLift(B)) { edge(A.id, B.id); edge(B.id, A.id); continue; }
    if (Math.min(A.ceilH, B.ceilH) - Math.max(A.floorH, B.floorH) < HEADROOM) continue;
    if (B.floorH - A.floorH <= STEP) edge(A.id, B.id);
    if (A.floorH - B.floorH <= STEP) edge(B.id, A.id);
  }
  const byTag = new Map();
  for (const s of map.sectors) if (s.tag) (byTag.get(s.tag) || byTag.set(s.tag, []).get(s.tag)).push(s.id);
  for (const l of map.linedefs) {
    if (![39, 97, 125, 126].includes(l.special)) continue;
    for (const side of [l.front, l.back]) {
      if (side === -1 || side == null) continue;
      for (const d of byTag.get(l.tag) || []) edge(sd.get(side).sector, d);
    }
  }
  const flood = (start, g) => {
    const seen = new Set([start]), q = [start];
    while (q.length) { const c = q.pop(); for (const n of g.get(c) || []) if (!seen.has(n)) { seen.add(n); q.push(n); } }
    return seen;
  };
  const loops = E.buildSectorLoops(map);
  const at = (t) => E.sectorAt(map, loops, t.x, t.y);
  const p1 = map.things.find(t => t.type === 1);
  const home = p1 && at(p1);
  if (!home) return { error: 'no P1 start sector' };
  const F = flood(home, fwd), R = flood(home, rev);
  const traps = [...F].filter(id => !R.has(id)).map(id => sec.get(id));
  const starts = map.things.filter(t => (t.type >= 1 && t.type <= 4) || t.type === 11);
  const stuck = starts.filter(t => { const s = at(t); return !s || !R.has(s); });
  return { traps, stuck, home: sec.get(home) };
}

const N = +(process.argv[2] || 12), ROOMS = +(process.argv[3] || 14);
const FUSE = +(process.env.FUSE || 0);
let trapSecs = 0, trapLevels = 0, stuckStarts = 0, totalStarts = 0, dmg = 0;
const kinds = new Map();
for (let i = 0; i < N; i++) {
  const { map } = G.genLevel(E, { seed: 1 + i * 7919, rooms: ROOMS, fuse: FUSE });
  const r = analyze(map);
  if (r.error) { console.log('seed ' + (1 + i * 7919) + ': ' + r.error); trapLevels++; continue; }
  totalStarts += map.things.filter(t => (t.type >= 1 && t.type <= 4) || t.type === 11).length;
  stuckStarts += r.stuck.length;
  if (r.traps.length) {
    trapLevels++; trapSecs += r.traps.length;
    for (const s of r.traps) {
      const hurt = DAMAGE.has(s.special); if (hurt) dmg++;
      const k = `${s.floorTex}${hurt ? ' DAMAGING(special ' + s.special + ')' : ''}  floor ${s.floorH - r.home.floorH >= 0 ? '+' : ''}${s.floorH - r.home.floorH} vs start`;
      kinds.set(k, (kinds.get(k) || 0) + 1);
    }
  }
}
console.log(`checked ${N} levels x ${ROOMS} rooms` + (FUSE ? `  (fuseChance ${FUSE})` : ''));
console.log(`  levels with a trap:           ${trapLevels}/${N}`);
console.log(`  one-way sectors (no way out): ${trapSecs}   of which damaging: ${dmg}`);
console.log(`  player/DM starts that cannot reach the P1 start: ${stuckStarts}/${totalStarts}`);
if (kinds.size) {
  console.log('\n*** SECTORS YOU CAN ENTER BUT NEVER LEAVE ***');
  for (const [k, c] of [...kinds].sort((a, b) => b[1] - a[1]).slice(0, 14)) console.log('   x' + String(c).padEnd(4) + k);
}
const bad = trapSecs + stuckStarts;
console.log(bad ? '\nFAIL' : '\nOK — everywhere a player can get into, they can get back out of');
process.exit(bad ? 1 : 0);
