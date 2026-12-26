#!/usr/bin/env node
// ============================================================================
// Can a PLAYER get there — not a point, a box 32 across and 56 tall (V0.64).
//
// check-reachability and check-heights ask whether two neighbouring sectors
// have a low enough step and a tall enough gap between them. Every stair
// corridor passed. Players still got stuck at the bottom of them, because a
// player stands on the highest floor he touches and is stopped by the lowest
// ceiling he touches, and near the door those were three different sectors.
// And Terraced Heights passed with a block standing in the middle of each of
// its staircases, because on paper the steps either side of it were joined.
//
// So: walk the built map with the engine's own rules (scripts/lib/walk.js)
// from the start, and hold it to two promises.
//   REACH   every floor the sector graph says can be reached, and that has
//           room on it for a player at all, is reached by the player
//   RETURN  and from everywhere he can get to he can get back to the start
//
//   node scripts/check-walk.js [levels] [rooms]      levels, then every preset
//   CORRIDORS  two rooms with pinned floors, every gap from 64 to 512 and
//           every rise to 192, up and down: the player crosses both ways
//
//   ONLY=presets | levels | corridors   part of the job   RELIEF=, STYLE=, FUSE=
//   node scripts/check-walk.js presets id id ...      just these presets
// ============================================================================
const G = require('./lib/gen.js');
const { makeWalker } = require('./lib/walk.js');
const E = G.loadEngine();
const args = process.argv.slice(2);
const only = process.env.ONLY || (args[0] === 'presets' ? 'presets' : '');
const ids = args[0] === 'presets' ? args.slice(1) : [];
const LEVELS = only === 'presets' || only === 'corridors' ? 0 : +(args[0] || 10), ROOMS = +(args[1] || 16);

function walk(map) {
  const w = makeWalker(E, map), p1 = map.things.find(t => t.type === 1);
  if (!p1) return { missed: [], stuck: [], n: 0 };
  const seen = w.flood(p1.x, p1.y), got = w.sectorsOf(seen), home = w.back(seen);
  const g = E.dirWalk(w.probe), on = g.flood(w.probe.sectorAt(p1.x, p1.y), g.fwd, null);
  const missed = [], stuck = new Map();
  for (const s of on) if (!got.has(s)) { const at = w.roomFor(s); if (at) missed.push({ s, at }); }
  for (const [k, v] of seen) if (!home.has(k)) { const t = stuck.get(v[2].s); if (t) t.n++; else stuck.set(v[2].s, { s: v[2].s, at: [v[2].x, v[2].y], n: 1 }); }
  return { missed, stuck: [...stuck.values()], n: seen.size };
}
let bad = 0, total = 0, steps = 0;
const say = (tag, r, where) => {
  total++; steps += r.n;
  if (!r.missed.length && !r.stuck.length) return;
  bad++;
  const one = (x) => `${x.s.id} (floor ${x.s.floorH}, ceiling ${x.s.ceilH}, ${x.s.floorTex}) at ${x.at.join(',')}${where ? ' ' + where(...x.at) : ''}`;
  if (r.missed.length) console.log(`FAIL ${tag}: ${r.missed.length} floor(s) a player cannot get to, e.g. ${one(r.missed[0])}`);
  if (r.stuck.length) console.log(`FAIL ${tag}: ${r.stuck.length} floor(s) a player cannot get back from, e.g. ${one(r.stuck[0])}`);
};
const t0 = Date.now();
for (let i = 1; i <= LEVELS; i++) {
  const seed = i * 7919 + 14;
  const b = G.arenaBuild(E, { seed, rooms: ROOMS, enemies: 20, fuse: +(process.env.FUSE || 0) });
  const where = (x, y) => { let best = null, d = Infinity; for (const r of b.lvl.rooms) { const q = Math.hypot(r.cx - x, r.cy - y); if (q < d) { d = q; best = r; } } return `in or near ${best.feature || 'a room'} (${x - best.cx},${y - best.cy} from its middle)`; };
  say(`seed ${seed}`, walk(b.map), where);
}
if (!only || only === 'corridors') {
  const from = total, was = bad;
  for (let gap = 64; gap <= 512; gap += 32) for (let rise = 8; rise <= 192; rise += 8) for (const up of [false, true]) {
    const rooms = [0, 1].map(i => ({ id: 'r' + i, type: 'square', w: 512, h: 512, feature: 'none', cx: i * (512 + gap), cy: 0, elev: (i === 1) === up ? rise : 0 }));
    const map = E.generateShapeShifterMap(rooms, [{ id: 'c', fromId: 'r0', toId: 'r1', kind: 'corridor' }], [{ type: 1, x: 0, y: 0, angle: 0, flags: 7 }], { seed: 5 });
    const w = makeWalker(E, map), seen = w.flood(0, 0), there = [...seen.values()].some(v => v[2].x > 512 + gap + 100);
    total++; steps += seen.size;
    if (there && w.back(seen).size === seen.size) continue;
    if (bad++ - was < 6) { const c = map.heightPlan && map.heightPlan.corridors[0];
      console.log(`FAIL a corridor ${gap} long ${up ? 'up' : 'down'} ${rise}: ${there ? 'no way back' : 'the player is stopped in it'}${c ? ' — ' + c.climb + ', ' + c.pieces.map(p => p.kind + ' ' + p.len).join(', ') : ''}`); }
  }
  console.log(`  corridors: ${total - from - (bad - was)}/${total - from} crossed both ways`);
}
if (!only || only === 'presets') {
  const list = E.SHAPESHIFTER_PRESETS.filter(p => !ids.length || ids.includes(p.id));
  for (const p of list) for (const relief of process.env.RELIEF ? [process.env.RELIEF] : ['flat', 'steep']) {
    for (const seed of [11, 4242, 90001]) {
      const size = p.type === 'square' ? Math.max(p.w, p.h) : 2 * p.r, gap = size / 2 + 256 + 320;
      const rooms = [{ ...p, id: 'main', cx: 0, cy: 0 }], conns = [];
      [[gap, 0], [-gap, 0], [0, gap], [0, -gap]].forEach(([x, y], i) => {
        rooms.push({ id: 'n' + i, type: 'square', w: 512, h: 512, feature: 'none', cx: x, cy: y });
        conns.push({ id: 'c' + i, fromId: 'main', toId: 'n' + i, kind: 'corridor' });
      });
      const map = E.generateShapeShifterMap(rooms, conns, [{ type: 1, x: gap, y: 0, angle: 180, flags: 7 }], { seed, relief });
      say(`${p.id} alone, ${relief}, seed ${seed}`, walk(map));
    }
  }
}
console.log(`${total - bad}/${total} maps walk (${LEVELS} levels of ${ROOMS} rooms${only ? '' : ', the rest single corridors and presets'}; ${(steps / 1e6).toFixed(1)}M positions, ${((Date.now() - t0) / 1000).toFixed(1)}s)`);
process.exit(bad ? 1 : 0);
