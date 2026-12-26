#!/usr/bin/env node
// ============================================================================
// Per-structure validator. Builds EVERY preset on its own, wired by corridors
// to a plain room on each of its four sides, with the player starting next
// door — then holds it to the same standards as a whole level:
//
//   - every sector closes (topology) and floor <= ceil
//   - no T-junctions (cracks)
//   - nothing the player can get into that they cannot get back out of
//   - every OPEN sector of the structure is reachable on foot — a sniper
//     ledge nobody can climb to is a bug, not a feature
//
// This is what catches a structure that only works when the dice are kind:
// a whole-level sweep meets each preset a handful of times; this meets each
// one deliberately, from all four directions.
//
//   node scripts/check-structures.js [presetId ...]
// ============================================================================
const G = require('./lib/gen.js');
const E = G.loadEngine();
const STEP = 24, HEADROOM = 56;
const DOORS = new Set([1, 26, 27, 28, 31, 32, 33, 34, 117, 118]);
const LIFTS = new Set([10, 21, 62, 88, 120, 121, 122, 123]);
// Structures whose raised tops are scenery by design: building rooftops,
// and the depot's crate stacks (cover you fight around, not on).
const ROOFED = new Set(['courtyard', 'cityblock', 'depot']);

function inspect(preset, seed) {
  const size = preset.type === 'square' ? Math.max(preset.w, preset.h) : 2 * preset.r;
  const gap = size / 2 + 256 + 320;
  const rooms = [{ ...preset, id: 'main', cx: 0, cy: 0 }];
  const conns = [];
  [[gap, 0], [-gap, 0], [0, gap], [0, -gap]].forEach(([x, y], i) => {
    rooms.push({ id: 'n' + i, type: 'square', w: 512, h: 512, feature: 'none', cx: x, cy: y });
    conns.push({ id: 'c' + i, fromId: 'main', toId: 'n' + i, kind: 'corridor' });
  });
  const things = [{ type: 1, x: gap, y: 0, angle: 180, flags: 7 }];
  const map = E.generateShapeShifterMap(rooms, conns, things, { seed, relief: process.env.RELIEF || undefined });
  const problems = [];
  const sec = new Map(map.sectors.map(s => [s.id, s])), sd = new Map(map.sidedefs.map(s => [s.id, s]));
  const V = new Map(map.vertices.map(v => [v.id, v]));
  const loops = E.buildSectorLoops(map);
  if (loops.size !== map.sectors.length) problems.push(`${map.sectors.length - loops.size} sector(s) do not close`);
  if (map.sectors.some(s => s.floorH > s.ceilH)) problems.push('inverted sector (floor above ceiling)');

  // T-junctions
  let tj = 0;
  for (const l of map.linedefs) {
    const a = V.get(l.v1), b = V.get(l.v2), dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy);
    if (len < 1) continue;
    for (const p of map.vertices) {
      if (p.id === l.v1 || p.id === l.v2) continue;
      if (p.x < Math.min(a.x, b.x) - 1 || p.x > Math.max(a.x, b.x) + 1 || p.y < Math.min(a.y, b.y) - 1 || p.y > Math.max(a.y, b.y) + 1) continue;
      if (Math.abs((p.x - a.x) * dy - (p.y - a.y) * dx) / len > 0.6) continue;
      const t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / len;
      if (t > 0.6 && t < len - 0.6) tj++;
    }
  }
  if (tj) problems.push(tj + ' T-junction(s)');

  // lines that disagree with the map about which sector they border
  const vl = G.voidLines(map);
  if (vl.length) problems.push(vl.length + ' line(s) out in the void or inside another sector (first near ' + vl[0].x + ',' + vl[0].y + ')');

  // directed walk graph
  const lows = G.liftLows(map, LIFTS);
  const isLift = s => lows.has(s.id), closed = s => s.ceilH === s.floorH;
  const fwd = new Map(), rev = new Map();
  const edge = (a, b) => { (fwd.get(a) || fwd.set(a, new Set()).get(a)).add(b); (rev.get(b) || rev.set(b, new Set()).get(b)).add(a); };
  for (const l of map.linedefs) {
    if (l.back === -1) continue;
    const A = sec.get(sd.get(l.front).sector), B = sec.get(sd.get(l.back).sector);
    if (!A || !B || A === B) continue;
    if (DOORS.has(l.special)) { edge(A.id, B.id); edge(B.id, A.id); continue; }
    if ((l.flags & 1) || closed(A) || closed(B)) continue;
    if (isLift(A) || isLift(B)) { if (G.liftStep(lows, A, B)) edge(A.id, B.id); if (G.liftStep(lows, B, A)) edge(B.id, A.id); continue; }
    if (Math.min(A.ceilH, B.ceilH) - Math.max(A.floorH, B.floorH) < HEADROOM) continue;
    if (B.floorH - A.floorH <= STEP) edge(A.id, B.id);
    if (A.floorH - B.floorH <= STEP) edge(B.id, A.id);
  }
  const byTag = new Map();
  for (const s of map.sectors) if (s.tag) (byTag.get(s.tag) || byTag.set(s.tag, []).get(s.tag)).push(s.id);
  for (const l of map.linedefs) if ([39, 97].includes(l.special))
    for (const side of [l.front, l.back]) if (side !== -1) for (const d of byTag.get(l.tag) || []) edge(sd.get(side).sector, d);
  const flood = (st, g) => { const seen = new Set([st]), q = [st]; while (q.length) { const c = q.pop(); for (const n of g.get(c) || []) if (!seen.has(n)) { seen.add(n); q.push(n); } } return seen; };
  const home = E.sectorAt(map, loops, things[0].x, things[0].y);
  const F = flood(home, fwd), R = flood(home, rev);
  const traps = [...F].filter(id => !R.has(id));
  if (traps.length) problems.push(`${traps.length} sector(s) you can enter but never leave (${traps.map(id => sec.get(id).floorTex).join(', ')})`);
  // Open sectors nobody can walk to. Small solid-topped props (floor==ceil)
  // are excluded; so are sectors with no headroom (decor slots).
  // PROPS are not ground: a crate, planter or sandbag block is an open-topped
  // sector too, but a small one — anything no wider than a big column is
  // furniture, not somewhere a player is meant to stand. Building ROOFTOPS
  // (courtyard / cityblock skylines) are large and deliberately out of reach.
  // One sector can be many pieces (V0.64: every merlon of a castle wall is the
  // same sector), so it is furniture when every PIECE of it is.
  const pieces = new Map();                    // sector -> [{ends, box}]
  for (const l of map.linedefs) for (const side of [l.front, l.back]) {
    if (side === -1) continue;
    const id = sd.get(side).sector, a = V.get(l.v1), b = V.get(l.v2);
    const list = pieces.get(id) || pieces.set(id, []).get(id);
    const mine = { ends: new Set([l.v1, l.v2]), x0: Math.min(a.x, b.x), x1: Math.max(a.x, b.x), y0: Math.min(a.y, b.y), y1: Math.max(a.y, b.y) };
    for (let k = list.length - 1; k >= 0; k--) { const e = list[k]; if (!e.ends.has(l.v1) && !e.ends.has(l.v2)) continue;
      for (const v of e.ends) mine.ends.add(v); mine.x0 = Math.min(mine.x0, e.x0); mine.x1 = Math.max(mine.x1, e.x1); mine.y0 = Math.min(mine.y0, e.y0); mine.y1 = Math.max(mine.y1, e.y1); list.splice(k, 1); }
    list.push(mine);
  }
  const isProp = (s) => (pieces.get(s.id) || []).every(e => Math.min(e.x1 - e.x0, e.y1 - e.y0) <= 112);
  // TOWERS (V0.61) are skyline too, but only the towers: anything more than
  // 128 above the highest floor that IS walked on. The terraces under them
  // are ground and still have to be reachable.
  let topWalk = -Infinity;
  for (const id of F) { const s = sec.get(id); if (s && !closed(s) && s.floorH > topWalk) topWalk = s.floorH; }
  const unreachable = ROOFED.has(preset.feature) ? [] : map.sectors.filter(s =>
    !closed(s) && s.ceilH - s.floorH >= HEADROOM && !F.has(s.id) && !isProp(s) && s.floorH < topWalk + 128);
  if (process.env.DEBUG) for (const s of unreachable) {
    const nb = [];
    for (const l of map.linedefs) { if (l.back === -1) continue;
      const a = sd.get(l.front).sector, b = sd.get(l.back).sector; if (a !== s.id && b !== s.id) continue;
      const o = sec.get(a === s.id ? b : a); nb.push(`${o.floorH}/${o.ceilH}${closed(o) ? 'S' : ''}${(l.flags & 1) ? '!' : ''}`); }
    console.log('   unreachable', s.id, `f${s.floorH} c${s.ceilH} ${s.floorTex}`, 'neighbours:', [...new Set(nb)].join(' '));
  }
  if (unreachable.length) problems.push(`${unreachable.length} open sector(s) unreachable on foot (floors ${[...new Set(unreachable.map(s => s.floorH))].join(', ')})`);
  // SKYLINE (V0.62). A sky plane far overhead must not take the walls up
  // with it: the room has a low-sky rim along them (see check-heights.js),
  // and on the terraces the towers stand well clear of it.
  let toSky = 0;
  for (const l of map.linedefs) {
    if (l.back !== -1) continue;
    const s = sec.get(sd.get(l.front).sector);
    if (s && s.ceilTex === 'F_SKY1' && s.ceilH - s.floorH > 448) toSky++;
  }
  if (toSky) problems.push(`${toSky} wall(s) that run all the way up to the sky plane (no sky rim)`);
  if (preset.feature === 'terraces') {
    const rimId = map.heightPlan && map.heightPlan.rooms[0] && map.heightPlan.rooms[0].rim, rim = rimId && sec.get(rimId);
    const top = Math.max(...map.sectors.filter(s => !closed(s) && s.ceilTex === 'F_SKY1').map(s => s.floorH));
    if (!rim) problems.push('no sky rim');
    else if (top < rim.ceilH + 128) problems.push(`towers that do not stand over the wall (tower ${top}, wall ${rim.ceilH})`);
  }
  return { problems, sectors: map.sectors.length, lines: map.linedefs.length };
}

const want = process.argv.slice(2);
const presets = E.SHAPESHIFTER_PRESETS.filter(p => !want.length || want.includes(p.id));
let bad = 0;
for (const p of presets) {
  const all = new Set(); let info = null;
  for (const seed of [3, 77, 2024]) { info = inspect(p, seed); info.problems.forEach(x => all.add(x)); }
  const ok = all.size === 0;
  if (!ok) bad++;
  console.log((ok ? '  ok   ' : '  FAIL ') + p.id.padEnd(14) + String(info.sectors).padStart(4) + ' sectors' +
    (ok ? '' : '   ' + [...all].join(' | ')));
}
console.log(bad ? `\nFAIL — ${bad}/${presets.length} structures have problems`
                : `\nOK — all ${presets.length} structures are closed, crack-free, escapable and fully walkable`);
process.exit(bad ? 1 : 0);
