#!/usr/bin/env node
// ============================================================================
// Fusion, one pair at a time.
//
// Dragging two rooms together is the thing ShapeShifter is for, and EtherWad's
// overlap dial does it hundreds of times a level. The random-level checks
// (FUSE=0.45 check-void.js, check-tjunctions.js) say THAT overlapped levels
// are unclean; this says WHICH pairings are, by fusing every preset with a
// plain room from each side, at a corner, deep, and with a copy of itself.
//
// Each fused pair must:
//   - close every sector                         (topology)
//   - have every wall face the sector it names   (no structure cut by the seam)
//   - meet its neighbours only at vertices       (no T-junction cracks)
//   - be one space: you can walk from the plain room into the preset
//   - keep nowhere you can get into and not out of
//
//   node scripts/check-fusion.js [presetId ...]
//   VERBOSE=1 …   list every failing arrangement, not just a count per preset
//   JERKWAD_ENGINE=<path> …   negative control
// ============================================================================
const G = require('./lib/gen.js');
const E = G.loadEngine();
const STEP = 24, HEADROOM = 56;
const DOORS = new Set([1, 26, 27, 28, 31, 32, 33, 34, 117, 118]);
const LIFTS = new Set([10, 21, 62, 88, 120, 121, 122, 123]);
const sn = v => Math.round(v / 32) * 32;

function arrangements(preset) {
  const half = (preset.type === 'square' ? Math.max(preset.w, preset.h) : 2 * preset.r) / 2;
  const hx = preset.type === 'square' ? preset.w / 2 : preset.r;
  const hy = preset.type === 'square' ? preset.h / 2 : preset.r;
  const plain = (cx, cy) => ({ id: 'plain', type: 'square', w: 512, h: 512, feature: 'none', cx: sn(cx), cy: sn(cy) });
  const out = [];
  // 128 of overlap on each side
  out.push(['east',  plain(hx + 256 - 128, 0)]);
  out.push(['west',  plain(-hx - 256 + 128, 0)]);
  out.push(['north', plain(0, hy + 256 - 128)]);
  out.push(['south', plain(0, -hy - 256 + 128)]);
  // off-centre, so the seam does not sit on the room's axis of symmetry
  out.push(['east, shifted', plain(hx + 256 - 96, sn(hy * 0.4))]);
  // corner: overlaps on two sides at once. A round room has no corner there —
  // its outline is cut back — so the plain room is pushed in along the
  // diagonal until it is 128 past the slanted wall.
  const dg = preset.type === 'octagon' ? 0.653 * preset.r : preset.type === 'hexagon' ? 0.634 * preset.r : null;
  out.push(['corner', dg == null ? plain(hx + 256 - 160, hy + 256 - 160) : plain(dg + 256 - 128, dg + 256 - 128)]);
  // near miss: bounding boxes overlap, outlines do not. NOT a fusion — the
  // preset must come out exactly as it does alone.
  if (dg != null) out.push(['near miss', plain(dg + 256 + 64, dg + 256 + 64), true]);
  // deep: the plain room's centre is ON the preset's wall
  out.push(['deep', plain(hx, 0)]);
  // itself, a third of its width overlapped
  out.push(['itself', { ...preset, id: 'twin', cx: sn(2 * hx * 0.67), cy: 0 }]);
  // shallow: 64 of overlap. A centre feature has to SURVIVE this — it is
  // 96 in from the wall, the seam stops 32 short of it.
  if (E.FUSE_RING && E.FUSE_RING.has(preset.feature) && preset.type === 'square') {
    out.push(['shallow', plain(hx + 256 - 64, 0), false, true]);
  }
  return out.map(([name, other, apart, keeps]) => ({ name, other, half, apart: !!apart, keeps: !!keeps }));
}

function inspect(preset, arr, seed) {
  const main = { ...preset, id: 'main', cx: 0, cy: 0 };
  const other = arr.other;
  // P1 stands in the partner, on the side away from the preset.
  const ox = other.cx, oy = other.cy;
  const d = Math.hypot(ox, oy) || 1;
  const oh = (other.type === 'square' ? Math.min(other.w, other.h) : other.r * 1.4) / 2;
  const px = sn(ox + (ox / d) * oh * 0.5), py = sn(oy + (oy / d) * oh * 0.5);
  let things = [{ type: 1, x: px, y: py, angle: 0, flags: 7 }];
  let map = E.generateShapeShifterMap([main, other], [], things, { seed, relief: process.env.RELIEF || undefined });
  const problems = [];
  if (arr.apart) {
    // Not fused: same sectors as the two rooms built on their own.
    const V0 = new Map(map.vertices.map(v => [v.id, v]));
    const l0 = E.buildSectorLoops(map);
    if (l0.size !== map.sectors.length) problems.push(`${map.sectors.length - l0.size} sector(s) do not close`);
    const vl0 = G.voidLines(map);
    if (vl0.length) problems.push(`${vl0.length} mislabelled wall(s) (first near ${vl0[0].x},${vl0[0].y})`);
    // A fused round room is drawn on the 32 grid and has no slanted wall left.
    const slanted = map.linedefs.some(l => { const a = V0.get(l.v1), b = V0.get(l.v2); return l.back === -1 && a.x !== b.x && a.y !== b.y && Math.hypot(a.x - b.x, a.y - b.y) > main.r * 0.5; });
    return { problems, gridded: !slanted };
  }
  {
    // The start has to stand on open floor: a twin city block will happily
    // put a silo where the first guess lands. Spiral out to the nearest spot.
    const lp = E.buildSectorLoops(map), sx = new Map(map.sectors.map(s => [s.id, s]));
    // "open floor" = the ground, not a rooftop: the biggest sector is the yard.
    let ground = null, big = 0;
    {
      const tally = new Map();
      for (let y = oy - 512; y <= oy + 512; y += 64) for (let x = ox - 512; x <= ox + 512; x += 64) {
        const id = E.sectorAt(map, lp, x + 0.3, y + 0.2); if (id != null) tally.set(id, (tally.get(id) || 0) + 1);
      }
      for (const [id, n] of tally) if (n > big) { big = n; ground = sx.get(id); }
    }
    const open = (x, y) => [[0, 0], [20, 0], [-20, 0], [0, 20], [0, -20]].every(([dx, dy]) => {
      const s = sx.get(E.sectorAt(map, lp, x + dx + 0.3, y + dy + 0.2));
      return s && s.ceilH - s.floorH >= HEADROOM && !s.special && (!ground || Math.abs(s.floorH - ground.floorH) <= 24);
    }) && new Set([[0, 0], [20, 0], [-20, 0], [0, 20], [0, -20]].map(([dx, dy]) => E.sectorAt(map, lp, x + dx + 0.3, y + dy + 0.2))).size === 1;
    let spot = null;
    for (let r = 0; r <= 256 && !spot; r += 32) {
      for (let k = 0; k < (r ? 12 : 1) && !spot; k++) {
        const a = (k / 12) * Math.PI * 2, x = sn(px + Math.cos(a) * r), y = sn(py + Math.sin(a) * r);
        if (open(x, y)) spot = [x, y];
      }
    }
    if (spot && (spot[0] !== px || spot[1] !== py)) {
      things = [{ type: 1, x: spot[0], y: spot[1], angle: 0, flags: 7 }];
      map = E.generateShapeShifterMap([main, other], [], things, { seed, relief: process.env.RELIEF || undefined });
    }
  }
  const sec = new Map(map.sectors.map(s => [s.id, s])), sd = new Map(map.sidedefs.map(s => [s.id, s]));
  const V = new Map(map.vertices.map(v => [v.id, v]));
  const loops = E.buildSectorLoops(map);
  if (loops.size !== map.sectors.length) problems.push(`${map.sectors.length - loops.size} sector(s) do not close`);
  if (map.sectors.some(s => s.floorH > s.ceilH)) problems.push('inverted sector');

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

  const vl = G.voidLines(map);
  if (vl.length) problems.push(`${vl.length} mislabelled wall(s) (first near ${vl[0].x},${vl[0].y})`);

  if (arr.keeps) {
    // The ring must be IN the map: a two-sided line along the first edge of
    // the outline the engine says it kept.
    const fate = E.fusedFeatureFate(main, [E.roomOutline(other)]);
    if (fate.keep !== 'ring') problems.push('a 64-unit overlap cost the room its centre feature (' + fate.keep + ')');
    else {
      const ring = E.roomOutline(main, fate.inset), a = ring[0], b = ring[1];
      const on = (p) => Math.abs((p.x - a.x) * (b.y - a.y) - (p.y - a.y) * (b.x - a.x)) < 1 &&
        p.x >= Math.min(a.x, b.x) - 1 && p.x <= Math.max(a.x, b.x) + 1 && p.y >= Math.min(a.y, b.y) - 1 && p.y <= Math.max(a.y, b.y) + 1;
      const found = map.linedefs.some(l => l.back !== -1 && on(V.get(l.v1)) && on(V.get(l.v2)) &&
        sd.get(l.front).sector !== sd.get(l.back).sector);
      if (!found) problems.push('the centre feature was promised but is not in the map');
    }
  }

  // walk graph
  const liftTags = new Set(map.linedefs.filter(l => LIFTS.has(l.special) && l.tag).map(l => l.tag));
  const isLift = s => !!(s.tag && liftTags.has(s.tag)), closed = s => s.ceilH === s.floorH;
  const fwd = new Map(), rev = new Map();
  const edge = (a, b) => { (fwd.get(a) || fwd.set(a, new Set()).get(a)).add(b); (rev.get(b) || rev.set(b, new Set()).get(b)).add(a); };
  for (const l of map.linedefs) {
    if (l.back === -1 || l.back == null) continue;
    const A = sec.get(sd.get(l.front).sector), B = sec.get(sd.get(l.back).sector);
    if (!A || !B || A === B) continue;
    if (DOORS.has(l.special)) { edge(A.id, B.id); edge(B.id, A.id); continue; }
    if ((l.flags & 1) || closed(A) || closed(B)) continue;
    if (isLift(A) || isLift(B)) { edge(A.id, B.id); edge(B.id, A.id); continue; }
    if (Math.min(A.ceilH, B.ceilH) - Math.max(A.floorH, B.floorH) < HEADROOM) continue;
    if (B.floorH - A.floorH <= STEP) edge(A.id, B.id);
    if (A.floorH - B.floorH <= STEP) edge(B.id, A.id);
  }
  const flood = (st, g) => { const seen = new Set([st]), q = [st]; while (q.length) { const c = q.pop(); for (const n of g.get(c) || []) if (!seen.has(n)) { seen.add(n); q.push(n); } } return seen; };
  const p1 = map.things.find(t => t.type === 1);
  const home = E.sectorAt(map, loops, p1.x, p1.y);
  if (home == null) { problems.push('the start is not in any sector'); return { problems }; }
  const F = flood(home, fwd), R = flood(home, rev);
  // "One space": some open ground on the far side of the preset — the part
  // the partner does not cover — must be reachable from the partner.
  const probes = [];
  for (let k = 0; k < 24; k++) {
    const a = (k / 24) * Math.PI * 2, r = arr.half * 0.7;
    const x = Math.cos(a) * r, y = Math.sin(a) * r;
    // skip probes on the partner's side
    if ((x * ox + y * oy) > 0) continue;
    probes.push([x + 3.3, y + 2.9]);
  }
  let seen = 0, reached = 0;
  for (const [x, y] of probes) {
    const id = E.sectorAt(map, loops, x, y); if (id == null) continue;
    const s = sec.get(id); if (!s || closed(s) || s.ceilH - s.floorH < HEADROOM) continue;
    seen++; if (F.has(id)) reached++;
  }
  if (!seen) problems.push('the preset has no open floor away from the seam');
  else if (!reached) problems.push('the two rooms are not connected: none of the preset is reachable');
  const traps = [...F].filter(id => !R.has(id));
  if (traps.length) {
    problems.push(`${traps.length} sector(s) you can enter but never leave`);
    if (process.env.VERBOSE > 1) {
      const hs = sec.get(home);
      console.log(`           start (${p1.x},${p1.y}) in ${home} floor ${hs.floorH}`);
      for (const id of traps.slice(0, 6)) {
        const s = sec.get(id), l = map.linedefs.find(l => sd.get(l.front).sector === id || (l.back !== -1 && sd.get(l.back).sector === id));
        const a = V.get(l.v1);
        console.log(`           trap ${id} floor ${s.floorH} ceil ${s.ceilH} ${s.floorTex} tag ${s.tag} near (${a.x},${a.y})`);
      }
    }
  }
  return { problems, sectors: map.sectors.length };
}

const want = process.argv.slice(2);
const presets = E.SHAPESHIFTER_PRESETS.filter(p => !want.length || want.includes(p.id));
let badPresets = 0, badArr = 0, total = 0;
const kinds = new Map();
for (const p of presets) {
  const fails = [];
  for (const arr of arrangements(p)) {
    const all = new Set();
    for (const seed of [3, 77]) inspect(p, arr, seed).problems.forEach(x => all.add(x));
    total++;
    if (arr.apart && inspect(p, arr, 3).gridded) all.add('near miss was treated as a fusion (the round room lost its slanted walls)');
    if (all.size) {
      badArr++; fails.push([arr.name, [...all]]);
      for (const x of all) { const k = x.replace(/\d+/g, 'N').replace(/\(first.*$/, '').trim(); kinds.set(k, (kinds.get(k) || 0) + 1); }
    }
  }
  if (fails.length) badPresets++;
  console.log((fails.length ? '  FAIL ' : '  ok   ') + p.id.padEnd(14) +
    (fails.length ? fails.length + ' arrangement(s): ' + fails.map(f => f[0]).join(', ') : ''));
  if (process.env.VERBOSE) for (const [n, list] of fails) console.log('         ' + n.padEnd(14) + list.join(' | '));
}
if (kinds.size) {
  console.log('\n  what goes wrong, by arrangement count:');
  for (const [k, n] of [...kinds].sort((a, b) => b[1] - a[1])) console.log('   ' + String(n).padStart(4) + '  ' + k);
}
console.log(badArr ? `\nFAIL — ${badArr}/${total} fused pairs have problems (${badPresets}/${presets.length} presets)`
                   : `\nOK — all ${total} fused pairs are closed, correctly labelled, crack-free and one walkable space`);
process.exit(badArr ? 1 : 0);
