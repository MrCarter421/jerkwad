#!/usr/bin/env node
// ============================================================================
// check-arena.js — the arena's promises (V0.60).
//
//  A. STYLE    the level style rides in the seed's low two bits; a level is
//              still a pure function of { seed, rooms, enemies }; the corridor
//              style really has no overlapped rooms and the other two really do.
//  B. CUSTOM   a hand-made level survives pack -> unpack unchanged, and host
//              and joiner build the same WAD from it, byte for byte.
//  C. STARTS   an empty custom level is stocked; a stocked one keeps every
//              thing its author placed and gains only missing player starts.
//  D. SOUND    every custom build closes, labels its walls and stands its
//              starts on floor.
//  E. HOSTILE  whatever arrives from the relay is rebuilt from a whitelist:
//              garbage in gives a bounded spec out, and a build either
//              succeeds or throws — it never hangs and never passes junk on.
//
//   node scripts/check-arena.js [seeds]
// ============================================================================
const crypto = require('crypto');
const G = require('./lib/gen.js');
const E = G.loadEngine();
const SEEDS = +(process.argv[2] || 6);
const fails = [];
const fail = (what, where) => { fails.push(what + (where ? '   ' + where : '')); };
const sha = (map) => crypto.createHash('sha1').update(Buffer.from(E.buildWad({ MAP01: map }))).digest('hex');
const sound = (map, tag) => {
  if (E.buildSectorLoops(map).size !== map.sectors.length) fail('a sector does not close', tag);
  const vl = G.voidLines(map).length; if (vl) fail(vl + ' walls name the wrong sector', tag);
  const loops = E.buildSectorLoops(map), sec = new Map(map.sectors.map(s => [s.id, s]));
  for (const t of map.things) {
    if (!((t.type >= 1 && t.type <= 4) || t.type === 11)) continue;
    const s = sec.get(E.sectorAt(map, loops, t.x, t.y));
    if (!s || s.ceilH - s.floorH < 56) fail('a player start with nowhere to stand', tag + ' type ' + t.type);
  }
};
const count = (things, f) => things.filter(f).length;

(async () => {
  if (!E.arenaBuildLevel) { console.log('FAIL — this engine has no arena styles (pre-V0.60)'); process.exit(1); }
  let levels = 0, customs = 0;

  // ---- A. styles -----------------------------------------------------------
  const fusedShare = { corridor: [], mixed: [], overlap: [] };
  for (let i = 1; i <= SEEDS; i++) for (const style of E.ARENA_STYLES) {
    const seed = E.arenaSeedWithStyle(i * 104729 + 17, style), tag = 'seed ' + seed + ' ' + style;
    if (E.arenaStyleOfSeed(seed) !== style) fail('the seed does not carry its style', tag);
    const a = E.arenaBuildLevel(seed, 16, 24), b = E.arenaBuildLevel(seed, 16, 24);
    levels++;
    if (sha(a.map) !== sha(b.map)) fail('same seed, different level', tag);
    sound(a.map, tag);
    const fused = a.connections.filter(c => String(c.id).startsWith('ewf')).length;
    fusedShare[style].push(fused / a.rooms.length);
    for (const n of [1, 2, 3, 4]) if (!a.map.things.some(t => t.type === n)) fail('no player ' + n + ' start', tag);
    if (count(a.map.things, t => t.type === 11) < 4) fail('fewer than four deathmatch starts', tag);
  }
  const avg = (a) => a.reduce((t, v) => t + v, 0) / a.length;
  if (avg(fusedShare.corridor) !== 0) fail('corridor style overlapped some rooms');
  if (avg(fusedShare.mixed) < 0.3 || avg(fusedShare.mixed) > 0.85) fail('mixed style is not a mix', 'overlapped share ' + avg(fusedShare.mixed).toFixed(2));
  if (avg(fusedShare.overlap) < 0.8) fail('overlap style left most rooms apart', 'overlapped share ' + avg(fusedShare.overlap).toFixed(2));

  // ---- B / C / D. custom levels -------------------------------------------
  for (let i = 1; i <= SEEDS; i++) {
    const src = E.arenaBuildLevel(E.arenaSeedWithStyle(i * 7919 + 3, E.ARENA_STYLES[i % 3]), 10, 16);
    const marker = (t) => (t.type >= 1 && t.type <= 4) || t.type === 11 || t.type === 32000;
    const cases = {
      'edited generated level': { rooms: src.rooms, connections: src.connections, things: src.things, seed: 1000 + i, enemies: 16 },
      'rooms only': { rooms: src.rooms, connections: src.connections, things: [], seed: 2000 + i, enemies: 20 },
      'own monsters, no starts': { rooms: src.rooms, connections: src.connections,
        things: src.things.filter(t => !marker(t)), seed: 3000 + i, enemies: 0, mood: 'dark' },
    };
    for (const [name, raw] of Object.entries(cases)) {
      const tag = name + ' #' + i;
      customs++;
      const packed = await E.arenaPackLevel(raw);
      if (!packed) { fail('a 10-room level did not fit the relay limit', tag); continue; }
      const back = await E.arenaUnpackLevel(packed);
      if (JSON.stringify(back) !== JSON.stringify(E.arenaSanitizeLevel(raw))) fail('pack -> unpack changed the level', tag);
      const host = E.arenaBuildCustom(raw), join = E.arenaBuildCustom(back);
      if (sha(host.map) !== sha(join.map)) fail('host and joiner built different WADs', tag);
      sound(host.map, tag);
      const T = host.map.things;
      for (const n of [1, 2, 3, 4]) if (count(T, t => t.type === n) !== 1) fail('expected exactly one player ' + n + ' start', tag + ' has ' + count(T, t => t.type === n));
      if (count(T, t => t.type === 11) < 4) fail('fewer than four deathmatch starts', tag);
      if (name === 'rooms only') {
        if (!T.some(t => t.type >= 2001 && t.type <= 2006)) fail('an empty level was not given weapons', tag);
        if (count(T, t => t.type >= 3000) < 10) fail('an empty level was not given its monsters', tag);
      } else {
        // every thing the author placed is still there, where they put it
        const key = (t) => t.type + ':' + t.x + ':' + t.y;
        const have = new Map(); for (const t of T) have.set(key(t), (have.get(key(t)) || 0) + 1);
        for (const t of E.arenaSanitizeLevel(raw).things) {
          if (t.type === 32000 || t.type === 14) continue;
          const k = key(t);
          if (!have.get(k)) { fail('a thing the author placed went missing', tag + ' type ' + t.type); break; }
          have.set(k, have.get(k) - 1);
        }
      }
      if (name === 'edited generated level' && T.length !== src.map.things.length) fail('a round trip through the editor changed the thing count', tag + ' ' + src.map.things.length + ' -> ' + T.length);
    }
  }

  // ---- E. hostile input ----------------------------------------------------
  const big = (n, f) => Array.from({ length: n }, f);
  const hostile = [
    null, 42, 'x', [], { rooms: 'no' }, { rooms: [null, 5, 'r', {}] },
    { rooms: big(5000, (_, i) => ({ id: 'a', type: 'square', w: 1e9, h: -5, cx: NaN, cy: Infinity })) },
    { rooms: [{ id: '<img src=x onerror=alert(1)>', label: '<script>alert(1)</script>', type: 'blob', feature: '__proto__', cx: '12', w: {}, h: [] }],
      connections: [{ fromId: '<img src=x onerror=alert(1)>', toId: 'nope', kind: 'wormhole', key: 'green' }],
      things: big(50000, () => ({ type: 1e12, x: 'a', y: null, angle: -1, flags: 1e9 })) },
    { rooms: [{ id: 'c', type: 'square', w: 512, h: 512, feature: 'custom',
      customSpec: { palette: { floor: '../../etc', wall: 'A'.repeat(500) }, floorH: 1e9, ceilH: -1e9, light: 9999,
        pillars: big(9999, () => ({ dx: 1e9, radius: -3, tex: 7 })), terrains: big(9999, () => ({ hw: 0, hh: 1e9, dh: NaN, kind: 'x y', special: -1 })) } }] },
    JSON.parse('{"rooms":[{"id":"p","type":"octagon","r":384,"__proto__":{"polluted":1},"constructor":{"prototype":{"polluted":1}}}],"seed":"0x10","enemies":-4,"mood":"<b>"}'),
  ];
  for (let i = 0; i < hostile.length; i++) {
    const tag = 'hostile #' + i;
    let spec;
    try { spec = E.arenaSanitizeLevel(hostile[i]); } catch (e) { fail('the sanitizer threw', tag + ' ' + e.message); continue; }
    const js = JSON.stringify(spec);
    if (spec.rooms.length > 100 || spec.things.length > 1200 || spec.connections.length > 400) fail('the sanitizer let an oversized list through', tag);
    if (/[<>]|__proto__|\.\.\//.test(js)) fail('the sanitizer passed markup or a path through', tag + ' ' + js.slice(0, 80));
    if (!/^(bright|classic|dark)$/.test(spec.mood) || !(spec.seed >= 1) || !(spec.enemies >= 0 && spec.enemies <= 100)) fail('seed, enemies or mood out of range', tag);
    for (const r of spec.rooms) {
      const dims = r.type === 'square' ? [r.w, r.h] : [r.r];
      if (dims.some(d => !(d >= 128 && d <= 2048)) || !(Math.abs(r.cx) <= 16384 && Math.abs(r.cy) <= 16384)) { fail('a room out of range', tag); break; }
      if (new Set(spec.rooms.map(q => q.id)).size !== spec.rooms.length) { fail('duplicate room ids', tag); break; }
    }
    const t0 = Date.now();
    try { const b = E.arenaBuildCustom(hostile[i]); if (b.map.sectors.some(s => s.floorH > s.ceilH)) fail('a hostile level built an inverted sector', tag); }
    catch (e) { /* a clean refusal is the other acceptable outcome */ }
    if (Date.now() - t0 > 20000) fail('a hostile level took ' + (Date.now() - t0) + ' ms to refuse or build', tag);
  }
  if (({}).polluted) fail('Object.prototype was polluted');
  for (const bad of ['', 'not base64 !!', 'A'.repeat(70000), 'AAAA']) {
    let threw = false;
    try { await E.arenaUnpackLevel(bad); } catch (e) { threw = true; }
    if (!threw) fail('a malformed packed level was accepted', JSON.stringify(bad.slice(0, 20)));
  }

  console.log(`  ${levels} generated levels (overlapped share: corridor ${avg(fusedShare.corridor).toFixed(2)}, mixed ${avg(fusedShare.mixed).toFixed(2)}, overlap ${avg(fusedShare.overlap).toFixed(2)})`);
  console.log(`  ${customs} custom levels packed, unpacked and built twice · ${hostile.length} hostile inputs`);
  if (fails.length) {
    const seen = new Map(); for (const f of fails) { const k = f.split('   ')[0]; seen.set(k, seen.get(k) || { n: 0, first: f }); seen.get(k).n++; }
    console.log(''); for (const [, v] of seen) console.log('  ' + String(v.n).padStart(4) + '  ' + v.first);
    console.log('\nFAIL'); process.exit(1);
  }
  console.log('\nOK — styles ride in the seed, custom levels rebuild byte for byte, hostile input is refused or bounded');
})().catch(e => { console.error(e); process.exit(1); });
