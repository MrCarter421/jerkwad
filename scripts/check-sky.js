#!/usr/bin/env node
// ============================================================================
// Does the sky look like a sky? (V0.65)
//
//   node scripts/check-sky.js [levels] [rooms]      STYLE= RELIEF= as everywhere
//   ONLY=levels | presets
//
// Doom paints sky over everything above a sky sector's ceiling, from the line
// where that sector ends (scripts/lib/sky.js says how). An outdoor place looks
// right when nothing that ought to be seen is behind such a line, and when all
// the walls round it stop at one height. Asked of the BUILT map, not of the
// generator's own notes:
//
//   SKYLINE  every wall round one open area has its top at the same height.
//            The one exception is a building's own doorway, whose wall stops
//            at that building's roof.
//   TRIM     the edge of an open area is a roofed eave: sky never touches a
//            bare one-sided wall, and never ends on a roofed room without a
//            face between the two (flush, or lower than that roof).
//   CHIMNEY  no wall stands on a building: over a door in a yard the wall
//            stops at the roof beside it.
//   HEAD     64 of headroom at least under every eave you can stand in.
//   DAYLIGHT rooms of one open area are equally bright (two skies of different
//            light hide each other, and the ground has a hard line across it).
//   CUT      from every spot a player can stand on (one per 160 x 160), in 72
//            directions: nothing real is hidden by a sky in front of it.
//
// Levels: the three styles, flat or steep. Presets: every one, alone.
// ============================================================================
const G = require('./lib/gen.js'), K = require('./lib/sky.js'), { makeWalker } = require('./lib/walk.js');
const E = G.loadEngine();
const N = +process.argv[2] || 6, ROOMS = +process.argv[3] || 16, ONLY = process.env.ONLY || '';
const EAVE = 16, MIN_FACE = 16;

const fails = new Map();
const fail = (what, eg) => { const f = fails.get(what) || { n: 0, eg }; f.n++; fails.set(what, f); };
const tot = { areas: 0, shared: 0, wall: 0, trimmed: 0, lintel: 0, views: 0, sky: 0, cut: 0, doors: 0, skylights: 0 };

// bareOk: something stands where the eave would go, so the room does without
function shape(map, tag, bareOk) {
  const R = K.readMap(map), area = K.openAreas(R), at = new Map();
  const near = (v) => at.get(v) || [];
  for (const L of R.lines) for (const v of [L.v1, L.v2]) for (const s of [L.F, L.B]) if (s) { if (!at.has(v)) at.set(v, new Set()); at.get(v).add(s); }
  // a solid thing under open sky that shares a corner with this line
  const blocks = (L) => { const o = []; for (const v of [L.v1, L.v2]) for (const s of near(v)) if (s.ceilTex === K.SKY && s.ceilH <= s.floorH) o.push(s); return o; };

  // a lintel strip: the roofed bit of floor in front of a shut door
  const lintels = new Set();
  const shut = (s) => s.ceilH === s.floorH && s.ceilTex !== K.SKY;
  for (const L of R.lines) if (L.B && L.l.special) for (const [a, b] of [[L.F, L.B], [L.B, L.F]]) if (shut(b) && !shut(a) && a.ceilH - a.floorH <= 96) lintels.add(a);

  const by = new Map();
  for (const t of K.wallTops(R)) { const a = area(t.S); if (!by.has(a)) by.set(a, []); by.get(a).push(t); }
  for (const tops of by.values()) {
    // a sky opening in a ROOF (a skylight): every line round it is a well's
    // side, and there is no outline of an open area to speak of
    const light = tops.every(t => t.L.B) && !tops.some(t => other(t).ceilH === t.top - EAVE);
    const len = new Map();
    for (const t of tops) len.set(t.top, (len.get(t.top) || 0) + t.L.len);
    const line = [...len].sort((a, b) => b[1] - a[1])[0][0];
    if (light) tot.skylights++; else tot.areas++;
    for (const t of tops) {
      const where = `${tag} (${Math.round((t.L.x1 + t.L.x2) / 2)}, ${Math.round((t.L.y1 + t.L.y2) / 2)})`;
      const mine = blocks(t.L);
      // a doorway in something that stands in the yard
      if (mine.some(b => b.floorH === t.top) && t.L.B) { tot.doors++; continue; }
      if (t.L.B && mine.length && mine.every(b => b.floorH < t.top - 8) && other(t).ceilH < t.top - EAVE)
        fail('CHIMNEY: a wall stands on a building, over its door', `${where}: roof ${mine[0].floorH}, wall to ${t.top}`);
      if (light || (bareOk && !t.L.B && t.top === line)) continue;
      tot.wall += t.L.len;
      if (t.top !== line) fail('SKYLINE: walls of one open area end at different heights', `${where}: ${t.top}, the rest at ${line}`);
      if (!t.L.B) fail('TRIM: sky down to a bare wall', where);
      else if (t.top - other(t).ceilH <= EAVE) tot.trimmed += t.L.len;
      // a door's lintel strip stands flush with the eave: the wall over it is
      // the only wall that comes up through the trim
      else if (lintels.has(other(t))) tot.lintel += t.L.len;
      else fail('TRIM: an opening without an eave', `${where}: sky ${t.top}, beyond it ${other(t).floorH} to ${other(t).ceilH}`);
    }
  }
  function other(t) { return t.L.F === t.S ? t.L.B : t.L.F; }
  // where a sky meets a roof there has to be a face
  for (const L of R.lines) {
    if (!L.B) continue;
    for (const [a, b] of [[L.F, L.B], [L.B, L.F]])
      if (K.isSky(a) && b.ceilTex !== K.SKY && b.ceilH > b.floorH && b.ceilH > a.ceilH - MIN_FACE)
        fail('TRIM: sky ends on a roof with no face between them', `${tag} (${L.x1}, ${L.y1}): sky ${a.ceilH}, roof ${b.ceilH}`);
  }
  for (const a of map.heightPlan.areas || []) {
    const lit = a.rooms.map(i => map.lightPlan.rooms[i]).filter(r => !r.pinned && R.sec.has(r.outer));
    const of = lit.map(r => R.sec.get(r.outer).light + (r.eave === r.outer ? EAVE : 0));
    if (of.length > 1) tot.shared++;
    if (new Set(of).size > 1) fail('DAYLIGHT: two rooms under one sky, not equally bright', `${tag}: ${lit.map((r, k) => r.feature + ' ' + of[k]).join(', ')}`);
  }
  for (const r of map.heightPlan.rooms || []) {
    const e = r.eave && R.sec.get(r.eave);
    if (e && e.ceilH - e.floorH < 64) fail('HEAD: no headroom under an eave', `${tag} ${r.feature}: ${e.ceilH - e.floorH}`);
  }
  return R;
}

function look(map, R, tag) {
  const eye = K.makeEye(R), w = makeWalker(E, map), p1 = map.things.find(t => t.type === 1);
  const taken = new Set();
  for (const [, v] of w.flood(p1.x, p1.y)) {
    const m = v[2], k = Math.floor(m.x / 160) + ',' + Math.floor(m.y / 160);
    if (taken.has(k) || Math.abs((m.x % 160 + 160) % 160 - 80) > 12 || Math.abs((m.y % 160 + 160) % 160 - 80) > 12) continue;
    taken.add(k); tot.views++;
    let lost = 0, worst = null;
    for (let a = 0; a < 72; a++) {
      const c = eye.column(m.x, m.y, m.f + 41, (a + 0.31) * Math.PI / 36);
      if (c.sky) tot.sky++;
      if (c.cut <= 0.02) continue;
      tot.cut++; lost += Math.min(1, c.cut);
      if (!worst || c.cut > worst.cut) worst = { ...c, a: a * 5 };
    }
    // half a screen's height in one column, or as much spread over several
    if (lost > 0.5) fail('CUT: sky hangs in front of something', `${tag} from (${m.x}, ${m.y}) at ${worst.a} degrees: ${worst.where.what}, ${Math.round(worst.where.d)} away, behind a sky ${Math.round(worst.where.at)} away`);
  }
}

if (ONLY !== 'presets') for (let s = 1; s <= N; s++) {
  const seed = 700 + s * 13, b = G.arenaBuild(E, { seed, rooms: ROOMS }), tag = `seed ${seed}`;
  look(b.map, shape(b.map, tag), tag);
}
let presets = 0;
if (ONLY !== 'levels') for (const p of E.SHAPESHIFTER_PRESETS) for (const seed of [3, 11]) {
  const m = E.generateShapeShifterMap([{ ...p, id: 'm', cx: 0, cy: 0 }], [], [{ type: 1, x: 0, y: 0, angle: 0, flags: 7 }], { seed });
  shape(m, `${p.id} alone`); presets++;
}
// What the editor lets anyone do: an open-air feature in a room of another
// shape and size, and Room Designer rooms with things standing at the wall.
if (ONLY !== 'levels') {
  const one = (room, seed, tag, bareOk) => { shape(E.generateShapeShifterMap([{ id: 'm', cx: 0, cy: 0, w: 640, h: 640, type: 'square', feature: 'none', ...room }], [], [{ type: 1, x: 0, y: 0, angle: 0, flags: 7 }], { seed }), tag, bareOk); presets++; };
  const open = new Set(E.SHAPESHIFTER_PRESETS.filter(p => !p.land).map(p => p.feature).filter(f => f && f !== 'none' && f !== 'custom'));
  for (const feature of open) for (const type of ['square', 'octagon', 'hexagon']) for (const size of [384, 768, 1152])
    one({ feature, type, w: size, h: size, r: size / 2 }, size + type.length, `${feature} in a ${size} ${type}`,
      type !== 'square' && ['courtyard', 'cityblock', 'terraces'].includes(feature));   // their corners do not fit in there
  const spec = (more) => ({ palette: {}, floorH: 0, ceilH: 256, light: 192, hasSky: true, pillars: [], terrains: [], ...more });
  const at = [['a block in the corner', { pillars: [{ dx: -288, dy: -288, radius: 32, top: 64 }] }], ['a column at the wall', { pillars: [{ dx: 0, dy: -288, radius: 32, top: 0 }] }],
    ['a terrace along the wall', { terrains: [{ dx: 0, dy: 256, hw: 320, hh: 64, dh: 16, kind: 'platform' }] }], ['furniture in the middle', { pillars: [{ dx: 64, dy: 64, radius: 32, top: 0 }], terrains: [{ dx: -96, dy: -96, hw: 64, hh: 64, dh: 16 }] }]];
  for (const [what, more] of at) for (const type of ['square', 'octagon']) one({ feature: 'custom', customSpec: spec(more), type, r: 320 }, 5, `a custom sky room (${type}), ${what}`, what !== 'furniture in the middle');
}

const pct = (a, b) => (b ? (100 * a / b).toFixed(1) : '-') + '%';
console.log(`  ${ONLY === 'presets' ? 0 : N} levels x ${ROOMS} rooms (${process.env.STYLE || 'corridor'}, ${process.env.RELIEF || 'flat'}), ${presets} rooms alone`);
console.log(`  open areas ${tot.areas} (${tot.shared} of more than one room)  their walls ${Math.round(tot.wall)}, under an eave ${pct(tot.trimmed, tot.wall)} over a doorway ${pct(tot.lintel, tot.wall)}  building doors ${tot.doors}  skylights ${tot.skylights}`);
console.log(`  ${tot.views} places to stand, sky in ${tot.sky} of ${tot.views * 72} directions, something cut off in ${tot.cut} (${pct(tot.cut, tot.sky)})`);
if (tot.areas < 3) fail('nothing outdoors was looked at', '');
if (tot.wall && tot.trimmed / tot.wall < 0.9) fail('TRIM: under nine tenths of the walls have an eave', pct(tot.trimmed, tot.wall));
if (tot.sky && tot.cut / tot.sky > 0.002) fail('CUT: too much hidden by sky over the run', pct(tot.cut, tot.sky));
if (fails.size) {
  console.log('');
  for (const [k, f] of fails) console.log(`  ${String(f.n).padStart(4)}  ${k}   e.g. ${f.eg}`);
  console.log('\nFAIL'); process.exit(1);
}
console.log('\nOK — one skyline per open area, trimmed all round, nothing behind the sky');
