#!/usr/bin/env node
// ============================================================================
// LANDSCAPES (V0.64): is the country there, can you use it, and do steep
// levels feel like it?
//
// check-walk proves nobody gets stuck in one. This asks for the things the
// landscapes are FOR, measured on the built map and not on the painter's
// word for it:
//   PRESETS   painted (never quietly an empty yard), alone and with rooms cut
//             into two of its sides · the same twice from the same seed · its
//             goal reached by a player and left again · as much height in it
//             as it promises, all of it walked · as much water
//   SMALL     a room too small for one is a plain room, not a broken one
//   LEVELS    steep levels are built round them, in every style; flat and
//             rolling levels never see one · one big sky · water · ledges to
//             look over with a real drop under them · an exit in a landscape
//             stands on its goal
//
//   node scripts/check-land.js [seeds] [rooms]    STYLE=corridor|mixed|overlap
//   ONLY=presets | ONLY=levels
// ============================================================================
const crypto = require('crypto');
const G = require('./lib/gen.js');
const { makeWalker } = require('./lib/walk.js');
const E = G.loadEngine();
const SEEDS = +(process.argv[2] || 6), ROOMS = +(process.argv[3] || 16), ONLY = process.env.ONLY || '';
const LIQ = /WATER|NUKAGE|LAVA|BLOOD|SLIME0/;
// span: walked height, top to bottom. water: share of the room's floor.
const WANT = {
  greatlake: { span: 200, water: 0.25 }, canyon: { span: 200, water: 0.03 }, mountain: { span: 190, water: 0.03 },
  reservoir: { span: 250, water: 0.18 }, castle: { span: 200, water: 0.08 }, spire: { span: 260, water: 0 }, greathall: { span: 120, water: 0.02 },
};
const fails = new Map(); let count = 0;
const fail = (what, eg) => { count++; const f = fails.get(what); if (f) f.n++; else fails.set(what, { n: 1, eg }); };
const sha = (m) => crypto.createHash('sha1').update(JSON.stringify([m.vertices, m.linedefs, m.sidedefs, m.sectors])).digest('hex');

function look(map, box) {
  const w = makeWalker(E, map), p1 = map.things.find(t => t.type === 1);
  const seen = w.flood(p1.x, p1.y), home = w.back(seen), F = w.sectorsOf(seen);
  const xs = map.vertices.map(v => v.x), ys = map.vertices.map(v => v.y), U = 32;
  const [x0, y0, x1, y1] = box || [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  const area = new Map(); let all = 0, wet = 0;
  for (let x = Math.floor(x0 / U) * U + 13; x < x1; x += U) for (let y = Math.floor(y0 / U) * U + 11; y < y1; y += U) {
    const s = w.probe.sectorAt(x, y); if (!s || s.ceilH <= s.floorH) continue;
    area.set(s, (area.get(s) || 0) + U * U); all += U * U; if (LIQ.test(s.floorTex)) wet += U * U;
  }
  let lo = Infinity, hi = -Infinity;
  for (const s of area.keys()) if (F.has(s)) { lo = Math.min(lo, s.floorH); hi = Math.max(hi, s.floorH); }
  // the biggest stretch of ground under one unbroken sky
  const nb = new Map();
  for (const L of w.probe.lines) if (L.fs && L.bs && L.fs !== L.bs) for (const [a, b] of [[L.fs, L.bs], [L.bs, L.fs]]) (nb.get(a) || nb.set(a, []).get(a)).push(b);
  let sky = 0; const done = new Set();
  for (const s of area.keys()) { if (s.ceilTex !== 'F_SKY1' || done.has(s)) continue; let a = 0; const q = [s]; done.add(s);
    while (q.length) { const c = q.pop(); a += area.get(c) || 0; for (const n of nb.get(c) || []) if (n.ceilTex === 'F_SKY1' && !done.has(n)) { done.add(n); q.push(n); } } sky = Math.max(sky, a); }
  // ledges a player can stand at, with 128 or more of air below them
  let ledge = 0;
  for (const L of w.probe.lines) { if (!L.fs || !L.bs) continue; const [A, B] = L.fs.floorH > L.bs.floorH ? [L.fs, L.bs] : [L.bs, L.fs];
    if (A.floorH - B.floorH >= 128 && F.has(A) && (area.get(B) || 0) >= 128 * 128 && Math.min(A.ceilH, B.ceilH) - A.floorH >= 56) ledge += Math.hypot(L.x2 - L.x1, L.y2 - L.y1); }
  const stands = (x, y) => { const [i, j] = w.cellOf(x, y); for (let r = 0; r < 14; r++) for (let a = -r; a <= r; a++) for (let b = -r; b <= r; b++) if (Math.max(Math.abs(a), Math.abs(b)) === r) { const k = (i + a) * 65537 + j + b; if (seen.has(k) && home.has(k)) return seen.get(k)[2]; } return null; };
  return { w, all, wet: wet / all, lo, hi, sky, ledge, stands };
}

const lands = E.SHAPESHIFTER_PRESETS.filter(p => p.land);
if (!lands.length) { console.log('FAIL — this engine has no landscapes'); process.exit(1); }
if (ONLY !== 'levels') for (const p of lands) {
  const W = WANT[p.feature]; let n = 0, span = 0, wet = 0;
  if (!W) { fail('a landscape with nothing expected of it: add it to WANT', p.id); continue; }
  for (let i = 0; i < SEEDS; i++) for (const cut of [false, true]) {
    const seed = 77 + i * 7919, tag = `${p.id} seed ${seed}${cut ? ', two sides cut into' : ''}`;
    const rooms = [{ ...p, id: 'm', cx: 0, cy: 0 }];
    if (cut) for (const [k, x, y] of [[1, p.w / 2 + 128, 256], [2, -192, -p.h / 2 - 128]]) rooms.push({ id: 'r' + k, type: 'square', w: 512, h: 512, feature: 'none', cx: Math.round(x / 32) * 32, cy: Math.round(y / 32) * 32 });
    const build = () => E.generateShapeShifterMap(rooms, [], [{ type: 1, x: -p.w / 2 + 64, y: p.h / 2 - 64, angle: 0, flags: 7 }], { seed });
    const map = build(), goal = map.landGoals && map.landGoals[0]; n++;
    if (!goal) { fail('a landscape that came out as an empty yard', tag); continue; }
    if (!i && sha(map) !== sha(build())) fail('a landscape that is different the second time', tag);
    const k = look(map, [-p.w / 2, -p.h / 2, p.w / 2, p.h / 2]);
    if (!k.stands(goal.x, goal.y)) fail('a goal nobody can get to and back from', `${tag} at ${goal.x},${goal.y}`);
    if (k.hi - k.lo < W.span) fail('less height to walk than it promises', `${tag}: ${k.hi - k.lo}, want ${W.span}`);
    if (!cut && k.wet < W.water) fail('less water than it promises', `${tag}: ${(100 * k.wet).toFixed(1)}%, want ${100 * W.water}%`);
    span += k.hi - k.lo; wet += k.wet;
  }
  const small = E.generateShapeShifterMap([{ ...p, id: 'm', w: 640, h: 640, cx: 0, cy: 0 }], [], [{ type: 1, x: 64, y: 0, angle: 0, flags: 7 }], { seed: 5 });
  if (small.landGoals || !small.sectors.length) fail('a landscape in a room far too small for one', p.id);
  console.log(`  ${p.id.padEnd(10)} ${n} built · walked height ${Math.round(span / n)} · water ${(100 * wet / n).toFixed(0)}%`);
}
const STYLES = process.env.STYLE ? [process.env.STYLE] : ['corridor', 'mixed', 'overlap'];
if (ONLY !== 'presets') for (const style of STYLES) {
  const t = { n: 0, lands: 0, sky: 0, wet: 0, ledge: 0, span: 0, goalExits: 0, landExits: 0 };
  for (let i = 0; i < SEEDS; i++) {
    const seed = E.arenaSeedWithStyle((501 + i * 7919) << 4, style, 'steep'), tag = `seed ${seed} ${style}`;
    const b = E.arenaBuildLevel(seed, ROOMS, 20), dealt = b.rooms.map((r, k) => [r, k]).filter(([r]) => lands.some(p => p.feature === r.feature));
    t.n++; t.lands += dealt.length;
    if (!dealt.length) { fail('a steep level with no landscape in it', tag); continue; }
    for (const [r, k] of dealt) if (!b.map.landGoals || !b.map.landGoals[k]) fail('a landscape that came out as an empty yard, in a level', `${tag}: ${r.feature}`);
    const m = look(b.map); t.sky += m.sky; t.wet += m.wet; t.ledge += m.ledge; t.span += m.hi - m.lo;
    const post = b.map.linedefs.find(l => l.special === 11);
    if (!post) { fail('a steep level with no exit', tag); continue; }
    const V = new Map(b.map.vertices.map(v => [v.id, v])), a = V.get(post.v1), c = V.get(post.v2), x = (a.x + c.x) / 2, y = (a.y + c.y) / 2;
    const host = b.rooms.findIndex((r, k) => dealt.some(q => q[1] === k) && Math.abs(x - r.cx) < r.w / 2 && Math.abs(y - r.cy) < r.h / 2);
    if (host >= 0 && b.map.landGoals && b.map.landGoals[host]) { t.landExits++; const q = b.map.landGoals[host], s1 = m.w.probe.sectorAt(x, y - 8), s2 = m.w.probe.sectorAt(q.x, q.y - 24); if (Math.hypot(q.x - x, q.y - y) <= 340 && s1 && s2 && Math.abs(s1.floorH - s2.floorH) <= 24) t.goalExits++; }
    for (const relief of ['flat', 'rolling']) if (i < 2) { const o = E.arenaBuildLevel(E.arenaSeedWithStyle((501 + i * 7919) << 4, style, relief), ROOMS, 20); if (o.rooms.some(r => lands.some(p => p.feature === r.feature))) fail('a landscape dealt into a level that is not steep', `${tag} ${relief}`); }
  }
  const M = (v) => v / t.n;
  console.log(`  steep ${style.padEnd(8)} ${t.n} levels x ${ROOMS} rooms · ${M(t.lands).toFixed(1)} landscapes · biggest open space ${(M(t.sky) / 1e6).toFixed(1)}M · water ${(100 * M(t.wet)).toFixed(0)}% · ` +
    `${Math.round(M(t.ledge))} of ledge over a 128+ drop · walked height ${Math.round(M(t.span))} · exits on a goal ${t.goalExits}/${t.landExits}`);
  if (ROOMS >= 9) {
    if (M(t.sky) < 2.5e6) fail('no really big open space', `${style}: ${(M(t.sky) / 1e6).toFixed(1)}M on average, want 2.5M`);
    if (M(t.wet) < 0.08) fail('hardly any water', `${style}: ${(100 * M(t.wet)).toFixed(1)}%, want 8%`);
    if (M(t.ledge) < 1500) fail('nowhere to look down from', `${style}: ${Math.round(M(t.ledge))}, want 1500`);
    if (t.landExits >= 3 && t.goalExits < t.landExits * 0.6) fail('exits that miss the goal of their landscape', `${style}: ${t.goalExits}/${t.landExits}`);
  }
}
if (!count) { console.log('OK — every landscape is painted, walked, wet where it should be, and steep levels are built round them'); process.exit(0); }
for (const [w, f] of fails) console.log(`FAIL ${w} (x${f.n}), e.g. ${f.eg}`);
process.exit(1);
