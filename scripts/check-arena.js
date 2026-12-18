#!/usr/bin/env node
// ============================================================================
// check-arena.js — the arena's promises (V0.60, height in V0.61).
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
//  F. HEIGHT   (V0.61) the relief rides in the seed's next two bits and the
//              level really has it; a caller that names none gets a flat
//              level; a hand-made level keeps its relief, its pinned floors
//              and its windows through the relay, and hostile heights are
//              clamped.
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

  // ---- F. height -----------------------------------------------------------
  let reliefLevels = 0, pinned = 0, customWindows = 0;
  if (!E.arenaReliefOfSeed) fail('this engine carries no relief in the seed (pre-V0.61)');
  else {
    const span = { flat: [], rolling: [], steep: [] };
    for (let i = 1; i <= SEEDS; i++) for (const style of E.ARENA_STYLES) {
      const n = i * 15485863 + 5;
      const bare = E.arenaSeedWithStyle(n, style);
      if (E.arenaReliefOfSeed(bare) !== 'flat' || E.arenaStyleOfSeed(bare) !== style) fail('a seed made without a relief is not a flat one', 'seed ' + bare);
      for (const relief of E.ARENA_RELIEFS) {
        const seed = E.arenaSeedWithStyle(n, style, relief), tag = 'seed ' + seed + ' ' + style + ' ' + relief;
        if (E.arenaStyleOfSeed(seed) !== style || E.arenaReliefOfSeed(seed) !== relief) { fail('the seed does not carry its style and relief', tag); continue; }
        if (!(seed >= 1 && seed <= 0x7fffffff)) fail('a seed outside what the relay accepts', tag);
        if (i > 2 && style !== 'corridor') continue;          // the round trip above is the cheap part
        const a = E.arenaBuildLevel(seed, 14, 20), b = E.arenaBuildLevel(seed, 14, 20);
        reliefLevels++;
        if (sha(a.map) !== sha(b.map)) fail('same seed, different level', tag);
        sound(a.map, tag);
        const hp = a.map.heightPlan;
        if (!hp || hp.relief !== relief) { fail('the level was not built with the relief its seed names', tag + ' got ' + (hp && hp.relief)); continue; }
        span[relief].push(hp.highest - hp.lowest);
        if (relief === 'flat' && (hp.stairs || hp.lifts || hp.windows)) fail('a flat seed built stairs, lifts or windows', tag);
        if (a.connections.some(c => c.kind === 'window') !== (hp.windows > 0)) fail('the level lists windows it did not build (or the reverse)', tag);
      }
    }
    const mean = (a) => a.length ? a.reduce((t, v) => t + v, 0) / a.length : 0;
    if (!(mean(span.flat) < mean(span.rolling) && mean(span.rolling) < mean(span.steep))) fail('flat < rolling < steep does not hold', `spans ${mean(span.flat).toFixed(0)} / ${mean(span.rolling).toFixed(0)} / ${mean(span.steep).toFixed(0)}`);

    // a hand-made level with height: relief, a pinned floor and the windows
    // all cross the relay, and both ends build the same bytes
    for (let i = 1; i <= SEEDS; i++) {
      const relief = i % 2 ? 'steep' : 'rolling', tag = 'custom ' + relief + ' #' + i;
      const src = E.arenaBuildLevel(E.arenaSeedWithStyle(i * 611953 + 9, 'corridor', relief), 10, 16);
      const rooms = src.rooms.map((r, k) => k === 1 ? { ...r, elev: 96 } : r);
      const raw = { rooms, connections: src.connections, things: [], seed: 5000 + i, enemies: 12, relief };
      customs++;
      const packed = await E.arenaPackLevel(raw);
      if (!packed) { fail('a 10-room level did not fit the relay limit', tag); continue; }
      const back = await E.arenaUnpackLevel(packed);
      if (back.relief !== relief) fail('the relief did not survive the relay', tag);
      if (back.rooms[1].elev !== 96) fail('a pinned floor did not survive the relay', tag);
      if (back.connections.filter(c => c.kind === 'window').length !== src.connections.filter(c => c.kind === 'window').length) fail('windows did not survive the relay', tag);
      const host = E.arenaBuildCustom(raw), join = E.arenaBuildCustom(back);
      if (sha(host.map) !== sha(join.map)) fail('host and joiner built different WADs', tag);
      sound(host.map, tag);
      const hp = host.map.heightPlan;
      if (!hp || hp.relief !== relief) fail('a hand-made level lost its relief in the build', tag);
      else {
        if (hp.rooms[1].floor !== 96) fail('a pinned floor was not built where it was pinned', tag + ' floor ' + hp.rooms[1].floor); else pinned++;
        customWindows += hp.windows;
      }
      // the same level with no relief named is flat, apart from the pin
      const flat = E.arenaBuildCustom({ ...raw, relief: undefined }).map.heightPlan;
      if (flat.relief !== 'manual' || flat.rooms[1].floor !== 96) fail('a pinned floor on a flat level is not honoured', tag + ' ' + flat.relief);
    }
    if (SEEDS >= 4 && !customWindows) fail('no hand-made level built a window');

    // heights from somebody else's data
    const wild = E.arenaSanitizeLevel({ relief: '<b>steep</b>', rooms: [
      { id: 'a', type: 'square', w: 512, h: 512, cx: 0, cy: 0, elev: 1e9 },
      { id: 'b', type: 'square', w: 512, h: 512, cx: 1024, cy: 0, elev: -1e9 },
      { id: 'c', type: 'square', w: 512, h: 512, cx: 2048, cy: 0, elev: '64' },
      { id: 'd', type: 'square', w: 512, h: 512, cx: 3072, cy: 0, elev: NaN },
      { id: 'e', type: 'square', w: 512, h: 512, cx: 4096, cy: 0, elev: 37 }],
      connections: [{ fromId: 'a', toId: 'b', kind: 'window', key: 'red' }, { fromId: 'b', toId: 'c', kind: 'skylight' }] });
    if (wild.relief !== 'flat') fail('an unknown relief was not refused', wild.relief);
    const el = wild.rooms.map(r => r.elev);
    if (!(el[0] <= 768 && el[0] > 0 && el[1] >= -512 && el[1] < 0)) fail('a pinned floor out of range was not clamped', JSON.stringify(el));
    if (el[2] !== undefined || el[3] !== undefined) fail('a pinned floor that is not a number was kept', JSON.stringify(el));
    if (el[4] % 8) fail('a pinned floor was not snapped to 8', String(el[4]));
    if (wild.connections[0].kind !== 'window' || wild.connections[0].key) fail('a window came through with a key, or not as a window');
    if (wild.connections[1].kind !== 'corridor') fail('an unknown link kind was not made a corridor');
    try { const b = E.arenaBuildCustom(wild); sound(b.map, 'wild heights'); if (b.map.sectors.some(s => s.floorH > s.ceilH)) fail('clamped heights built an inverted sector'); }
    catch (e) { fail('a level with clamped heights did not build', e.message); }
  }

  console.log(`  ${reliefLevels} levels with the relief in the seed · ${pinned} pinned floors and ${customWindows} windows through the relay`);
  console.log(`  ${levels} generated levels (overlapped share: corridor ${avg(fusedShare.corridor).toFixed(2)}, mixed ${avg(fusedShare.mixed).toFixed(2)}, overlap ${avg(fusedShare.overlap).toFixed(2)})`);
  console.log(`  ${customs} custom levels packed, unpacked and built twice · ${hostile.length} hostile inputs`);
  if (fails.length) {
    const seen = new Map(); for (const f of fails) { const k = f.split('   ')[0]; seen.set(k, seen.get(k) || { n: 0, first: f }); seen.get(k).n++; }
    console.log(''); for (const [, v] of seen) console.log('  ' + String(v.n).padStart(4) + '  ' + v.first);
    console.log('\nFAIL'); process.exit(1);
  }
  console.log('\nOK — styles and relief ride in the seed, custom levels rebuild byte for byte, hostile input is refused or bounded');
})().catch(e => { console.error(e); process.exit(1); });
