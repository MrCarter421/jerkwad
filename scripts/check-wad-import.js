#!/usr/bin/env node
// ============================================================================
// WAD import (V0.63): somebody else's map, made safe for this engine.
//
// A .wad file is untrusted input that ends up in two places that do not
// forgive: Chocolate Doom, which stops with an I_Error on a texture, flat or
// thing type it does not have, and a joiner's browser, which must rebuild the
// exact same WAD from the packed map the relay hands it. This check holds the
// importer to both:
//
//   A  every map in freedoom2.wad: imports, only names the IWAD has, only
//      thing types Doom 2 has, sound references; OUR nodes put a point in
//      the same sector as the IWAD's own nodes; the transfer form round-trips
//      and sanitizing twice changes nothing; two builds are byte-identical.
//   B  starts added to a map that has none stand on open floor and are
//      reachable from player 1.
//   C  hostile maps: unknown textures, flats and things, Boom sector types,
//      doors on one-sided lines, back-only lines, missing references,
//      zero-length lines, duplicate vertices, nonsense numbers, huge counts.
//   D  fuzz: flipped bytes and truncated files (both a PWAD and the transfer
//      form) give a clean error or a valid map — never a crash, never a hang.
//   E  Hexen and UDMF maps are refused, by name.
//   F  arenaOpenLevel on hostile strings: too long, bad characters, not
//      deflate, a deflate bomb.
//   G  a map whose lines all cross each other is refused in bounded time.
//   H  rooms stitched onto a map: nothing new faces the void, pads and
//      landings at both ends, every room reachable both ways, tags apart,
//      an Exit Pillar on the map becomes an exit, overlap refused by name.
//   I  the IWAD name tables in wad_editor.jsx match play/freedoom2.wad.
//
//   node scripts/check-wad-import.js [fuzzTrials=300] [maps=32]
//
// Negative controls (ENGINE_SRC=<patched wad_editor.jsx> ENGINE_OUT=<file>
// node scripts/build_engine.js, then JERKWAD_ENGINE=<file>): texture
// replacement off, the two-sided middle rule off, the thing filter off, the
// one-sided door fix off, the back-only flip off, the sector order reversed,
// the stitch retag off — each must fail here.
// ============================================================================
const fs = require('fs'), path = require('path'), { spawnSync } = require('child_process');
const G = require('./lib/gen.js');
// The engine, with a spy on how much any decompression actually produced:
// a ceiling that is checked only after inflating everything is no ceiling.
let inflated = 0;
class CountingDS {
  constructor(f) {
    const ds = new DecompressionStream(f);
    this.writable = ds.writable;
    this.readable = ds.readable.pipeThrough(new TransformStream({ transform(c, ctl) { inflated += c.length; ctl.enqueue(c); } }));
  }
}
const E = G.loadEngine(undefined, { DecompressionStream: CountingDS });
const ROOT = G.ROOT;
const FUZZ = +(process.argv[2] || 300), NMAPS = +(process.argv[3] || 32);

const fails = [];
const want = (cond, what) => { if (!cond) fails.push(what); else if (process.env.VERBOSE) console.log('  ✓ ' + what); return cond; };
const t0 = Date.now();

// ---- the IWAD, read independently of the engine ----------------------------
const iwad = fs.readFileSync(path.join(ROOT, 'play/freedoom2.wad'));
const readDir = (b) => {
  const n = b.readInt32LE(4), o = b.readInt32LE(8), out = [];
  for (let i = 0; i < n; i++) {
    const e = o + i * 16; let s = '';
    for (let j = 0; j < 8; j++) { const c = b[e + 8 + j]; if (!c) break; s += String.fromCharCode(c); }
    out.push({ name: s.toUpperCase(), off: b.readInt32LE(e), size: b.readInt32LE(e + 4) });
  }
  return out;
};
const IDIR = readDir(iwad);
const FLATS = new Set(); { let inF = false;
  for (const e of IDIR) {
    if (/^F{1,2}\d?_START$/.test(e.name)) { inF = true; continue; }
    if (/^F{1,2}\d?_END$/.test(e.name)) { inF = false; continue; }
    if (inF && e.size === 4096) FLATS.add(e.name);
  } }
const TEXTURES = new Set();
for (const ln of ['TEXTURE1', 'TEXTURE2']) {
  const t = IDIR.find(e => e.name === ln); if (!t) continue;
  const n = iwad.readInt32LE(t.off);
  for (let i = 0; i < n; i++) { const o = t.off + iwad.readInt32LE(t.off + 4 + i * 4); let s = '';
    for (let j = 0; j < 8; j++) { const c = iwad[o + j]; if (!c) break; s += String.fromCharCode(c); } TEXTURES.add(s.toUpperCase()); }
}
// Doom 2's thing types (doomwiki "Thing types"), written out here rather
// than taken from the engine, so a mistake in its list cannot excuse itself.
const TYPES = new Set();
for (let t = 1; t <= 89; t++) TYPES.add(t);
for (const r of [[2001, 2008], [2010, 2015], [2018, 2019], [2022, 2026], [2028, 2028], [2035, 2035], [2045, 2049], [3001, 3006]])
  for (let t = r[0]; t <= r[1]; t++) TYPES.add(t);
const SEC_OK = new Set([0, 1, 2, 3, 4, 5, 7, 8, 9, 10, 11, 12, 13, 14, 16, 17]);
const MANUAL = new Set([1, 26, 27, 28, 31, 32, 33, 34, 117, 118]);
const i16ok = (v) => Number.isInteger(v) && v >= -32768 && v <= 32767;

// Everything Chocolate Doom will read without stopping, checked field by
// field. Returns a list of what is wrong (empty = sound).
function problems(m) {
  const out = [], say = (s) => { if (out.length < 6) out.push(s); };
  const vI = new Map(), sdI = new Map(), sI = new Map();
  m.vertices.forEach((v, i) => { if (v.id !== 'v' + i) say('vertex id ' + v.id + ' at ' + i); vI.set(v.id, v); if (!i16ok(v.x) || !i16ok(v.y)) say('vertex ' + v.id + ' off the grid'); });
  m.sidedefs.forEach((s, i) => { if (s.id !== 'sd' + i) say('sidedef id ' + s.id + ' at ' + i); sdI.set(s.id, s); });
  m.sectors.forEach((s, i) => { if (s.id !== 's' + i) say('sector id ' + s.id + ' at ' + i); sI.set(s.id, s); });
  const pos = new Set();
  for (const v of m.vertices) { const k = v.x + ',' + v.y; if (pos.has(k)) say('two vertices at ' + k); pos.add(k); }
  const two = new Set();
  for (const l of m.linedefs) {
    const a = vI.get(l.v1), b = vI.get(l.v2);
    if (!a || !b) { say('line ' + l.id + ' names a missing vertex'); continue; }
    if (a.x === b.x && a.y === b.y) say('line ' + l.id + ' has no length');
    if (!sdI.has(l.front)) say('line ' + l.id + ' has no front side');
    const hasBack = l.back !== -1 && l.back != null;
    if (hasBack && !sdI.has(l.back)) say('line ' + l.id + ' names a missing back side');
    if (!!(l.flags & 4) !== hasBack) say('line ' + l.id + ': two-sided flag and back side disagree');
    if (l.flags > 0x1ff || l.flags < 0) say('line ' + l.id + ' flags ' + l.flags);
    if (!hasBack && MANUAL.has(l.special)) say('line ' + l.id + ': a door on a one-sided line');
    if (hasBack) { two.add(l.front); two.add(l.back); }
  }
  for (const s of m.sidedefs) {
    if (!sI.has(s.sector)) say('sidedef ' + s.id + ' names a missing sector');
    for (const k of ['upper', 'lower', 'middle']) if (s[k] !== '-' && !TEXTURES.has(s[k])) say('texture ' + s[k] + ' is not in the IWAD');
    if (!i16ok(s.xOff) || !i16ok(s.yOff)) say('sidedef ' + s.id + ' offsets');
  }
  for (const s of m.sectors) {
    if (!FLATS.has(s.floorTex) || !FLATS.has(s.ceilTex)) say('flat ' + s.floorTex + '/' + s.ceilTex + ' is not in the IWAD');
    if (!SEC_OK.has(s.special)) say('sector special ' + s.special);
    if (!i16ok(s.floorH) || !i16ok(s.ceilH) || !(s.light >= 0 && s.light <= 255) || !(s.tag >= 0 && s.tag <= 65535)) say('sector ' + s.id + ' numbers');
  }
  for (const t of m.things) {
    if (!TYPES.has(t.type)) say('thing type ' + t.type);
    if (!i16ok(t.x) || !i16ok(t.y) || !(t.angle >= 0 && t.angle < 360) || !(t.flags >= 0 && t.flags <= 0x1f)) say('thing numbers');
  }
  return out;
}

// ---- a WAD's own nodes, walked the way the engine walks them --------------
function lumpsOf(buf, dir, at) {
  const out = {};
  for (let j = at + 1; j < Math.min(dir.length, at + 12); j++) out[dir[j].name] = buf.subarray(dir[j].off, dir[j].off + dir[j].size);
  return out;
}
function nodeWalker(L) {
  const b = (x) => Buffer.from(x.buffer, x.byteOffset, x.byteLength);
  const N = b(L.NODES), SS = b(L.SSECTORS), SG = b(L.SEGS), LD = b(L.LINEDEFS), SD = b(L.SIDEDEFS);
  const nn = N.length / 28;
  return (x, y) => {
    let n = nn - 1;
    if (nn === 0) n = 0x8000;
    while (!(n & 0x8000)) {
      const o = n * 28, nx = N.readInt16LE(o), ny = N.readInt16LE(o + 2), dx = N.readInt16LE(o + 4), dy = N.readInt16LE(o + 6);
      let side;
      if (!dx) side = x <= nx ? (dy > 0 ? 1 : 0) : (dy < 0 ? 1 : 0);
      else if (!dy) side = y <= ny ? (dx < 0 ? 1 : 0) : (dx > 0 ? 1 : 0);
      else side = (y - ny) * dx < dy * (x - nx) ? 0 : 1;
      n = N.readUInt16LE(o + 24 + side * 2);
    }
    const ss = n & 0x7fff, seg = SS.readUInt16LE(ss * 4 + 2), so = seg * 12;
    const ld = SG.readUInt16LE(so + 6), side = SG.readInt16LE(so + 8);
    const sd = LD.readUInt16LE(ld * 14 + 10 + (side ? 2 : 0));
    return SD.readUInt16LE(sd * 30 + 28);
  };
}

// ---- builders for test files ----------------------------------------------
const nameBytes = (s) => { const b = Buffer.alloc(8); b.write(String(s).slice(0, 8), 'latin1'); return b; };
const w16 = (v) => { v = Math.round(+v); return Number.isFinite(v) ? ((v & 0xffff) << 16 >> 16) : 0; };
const wu16 = (v) => { v = Math.round(+v); return Number.isFinite(v) ? v & 0xffff : 0; };
function rawLumps(raw) {
  const T = Buffer.alloc(raw.things.length * 10), L = Buffer.alloc(raw.linedefs.length * 14), S = Buffer.alloc(raw.sidedefs.length * 30);
  const V = Buffer.alloc(raw.vertices.length * 4), C = Buffer.alloc(raw.sectors.length * 26);
  raw.things.forEach((t, i) => { const o = i * 10; T.writeInt16LE(w16(t.x), o); T.writeInt16LE(w16(t.y), o + 2); T.writeInt16LE(w16(t.angle || 0), o + 4); T.writeInt16LE(w16(t.type), o + 6); T.writeUInt16LE(wu16(t.flags == null ? 7 : t.flags), o + 8); });
  raw.linedefs.forEach((l, i) => { const o = i * 14; L.writeUInt16LE(wu16(l.v1 & 0xffff), o); L.writeUInt16LE(wu16(l.v2 & 0xffff), o + 2); L.writeUInt16LE(wu16(l.flags & 0xffff), o + 4);
    L.writeUInt16LE(wu16(l.special & 0xffff), o + 6); L.writeUInt16LE(wu16(l.tag & 0xffff), o + 8); L.writeUInt16LE(wu16(l.front & 0xffff), o + 10); L.writeUInt16LE(wu16(l.back & 0xffff), o + 12); });
  raw.sidedefs.forEach((s, i) => { const o = i * 30; S.writeInt16LE(w16(s.xOff || 0), o); S.writeInt16LE(w16(s.yOff || 0), o + 2);
    nameBytes(s.upper).copy(S, o + 4); nameBytes(s.lower).copy(S, o + 12); nameBytes(s.middle).copy(S, o + 20); S.writeUInt16LE(wu16(s.sector & 0xffff), o + 28); });
  raw.vertices.forEach((v, i) => { V.writeInt16LE(w16(v.x), i * 4); V.writeInt16LE(w16(v.y), i * 4 + 2); });
  raw.sectors.forEach((s, i) => { const o = i * 26; C.writeInt16LE(w16(s.floorH), o); C.writeInt16LE(w16(s.ceilH), o + 2); nameBytes(s.floorTex).copy(C, o + 4); nameBytes(s.ceilTex).copy(C, o + 12);
    C.writeInt16LE(w16(s.light), o + 20); C.writeUInt16LE(wu16(s.special & 0xffff), o + 22); C.writeUInt16LE(wu16(s.tag & 0xffff), o + 24); });
  return [{ name: 'THINGS', data: T }, { name: 'LINEDEFS', data: L }, { name: 'SIDEDEFS', data: S }, { name: 'VERTEXES', data: V },
    { name: 'SEGS', data: Buffer.alloc(0) }, { name: 'SSECTORS', data: Buffer.alloc(0) }, { name: 'NODES', data: Buffer.alloc(0) },
    { name: 'SECTORS', data: C }, { name: 'REJECT', data: Buffer.alloc(0) }, { name: 'BLOCKMAP', data: Buffer.alloc(0) }];
}
function pwad(lumps) {
  let size = 12; for (const l of lumps) size += l.data.length;
  const out = Buffer.alloc(size + lumps.length * 16); out.write('PWAD', 0, 'latin1');
  out.writeInt32LE(lumps.length, 4); out.writeInt32LE(size, 8);
  let o = 12;
  lumps.forEach((l, i) => { l.data.copy(out, o); const e = size + i * 16; out.writeInt32LE(o, e); out.writeInt32LE(l.data.length, e + 4); nameBytes(l.name).copy(out, e + 8); o += l.data.length; });
  return out;
}
const iwadMap = (name, as) => { const i = IDIR.findIndex(e => e.name === name);
  return IDIR.slice(i, i + 11).map((e, k) => ({ name: k === 0 ? (as || name) : e.name, data: iwad.subarray(e.off, e.off + e.size) })); };

// A small sound map: a 512 square room with a raised 256 square inside it.
function tinyRaw() {
  return {
    vertices: [[0, 0], [512, 0], [512, 512], [0, 512], [128, 128], [384, 128], [384, 384], [128, 384]].map(([x, y]) => ({ x, y })),
    linedefs: [[0, 3, 0], [3, 2, 1], [2, 1, 2], [1, 0, 3]].map(([a, b, s]) => ({ v1: a, v2: b, flags: 1, special: 0, tag: 0, front: s, back: -1 }))
      .concat([[4, 7], [7, 6], [6, 5], [5, 4]].map(([a, b], i) => ({ v1: a, v2: b, flags: 4, special: 0, tag: 0, front: 4 + i, back: 8 + i }))),
    sidedefs: [0, 1, 2, 3].map(() => ({ xOff: 0, yOff: 0, upper: '-', lower: '-', middle: 'STARTAN2', sector: 0 }))
      .concat([0, 1, 2, 3].map(() => ({ xOff: 0, yOff: 0, upper: '-', lower: 'STEP1', middle: '-', sector: 1 })))
      .concat([0, 1, 2, 3].map(() => ({ xOff: 0, yOff: 0, upper: '-', lower: 'STEP1', middle: '-', sector: 0 }))),
    sectors: [{ floorH: 0, ceilH: 128, floorTex: 'FLOOR4_8', ceilTex: 'CEIL3_5', light: 160, special: 0, tag: 0 },
      { floorH: 16, ceilH: 128, floorTex: 'FLOOR4_8', ceilTex: 'CEIL3_5', light: 192, special: 0, tag: 0 }],
    things: [{ x: 64, y: 64, angle: 90, type: 1, flags: 7 }],
  };
}
const clone = (o) => JSON.parse(JSON.stringify(o));
const cleanError = (e) => !!e && typeof e.message === 'string' && e.message.length > 0 && e.name === 'Error';
const sha = (u8) => require('crypto').createHash('sha1').update(Buffer.from(u8)).digest('hex');

(async () => {
  // ==== A. every map of the IWAD ===========================================
  let agree = 0, sampled = 0, disagree = 0, maps = 0, maxMs = 0;
  const mapNames = IDIR.filter(e => /^MAP\d\d$/.test(e.name)).map(e => e.name).slice(0, NMAPS);
  for (const name of mapNames) {
    const ms0 = Date.now();
    let imp;
    try { imp = E.wadImportMap(pwad(iwadMap(name)), name); }
    catch (e) { want(false, name + ' imports (' + e.message + ')'); continue; }
    maps++;
    const p = problems(imp.map);
    want(!p.length, name + ': the imported map is sound (' + p.join('; ') + ')');
    const rep = imp.report;
    want(!rep.linesDropped && !rep.thingsDropped && !rep.textures && !rep.flats, name + ': nothing in a stock map needed replacing');
    // the transfer form, and sanitizing what was already sanitized
    const bytes = E.wadMapBytes(imp.map, name);
    const back = E.wadSanitizeMap(E.wadBytesRaw(bytes).raw).map;
    want(JSON.stringify(back) === JSON.stringify(imp.map), name + ': map -> bytes -> map changes nothing');
    const packed = await E.arenaPackBytes(bytes);
    const open = await E.arenaOpenLevel(packed);
    want(open.kind === 'wad' && sha(open.bytes) === sha(bytes), name + ': pack -> open gives the same bytes (' + packed.length + ' chars)');
    want(packed.length <= E.ARENA_WAD_MAX_CHARS, name + ': packs under the relay-5 limit (' + packed.length + ')');
    const b1 = E.arenaBuildImported(bytes), w1 = E.buildWad({ MAP01: b1.map });
    const budget = E.measureBudget(E.buildWad.lastStats.MAP01);
    const w2 = E.buildWad({ MAP01: E.arenaBuildImported(E.wadMapBytes(imp.map, name)).map });
    want(sha(w1) === sha(w2), name + ': two builds are byte-identical');
    want(budget.pct <= 100, name + ': within the engine limits (' + budget.pct + '%)');
    const ty = (n) => b1.map.things.filter(t => t.type === n).length;
    want(ty(1) === 1 && ty(2) >= 1 && ty(3) >= 1 && ty(4) >= 1 && ty(11) >= 4, name + ': four starts and four deathmatch starts for a netgame');
    want(!problems(b1.map).length, name + ': the netgame build is sound (' + problems(b1.map).join('; ') + ')');
    // OUR nodes against the IWAD's own: same sector under the same point
    const di = IDIR.findIndex(e => e.name === name);
    const orig = nodeWalker(lumpsOf(iwad, IDIR, di));
    const wb = Buffer.from(w1), wd = readDir(wb);
    const ours = nodeWalker(lumpsOf(wb, wd, wd.findIndex(e => e.name === 'MAP01')));
    // the file's sector number -> ours (the sanitizer keeps used sectors in order)
    const raw = E.wadReadMap(iwad, E.wadDirectory(iwad).maps.find(m => m.name === name));
    const used = new Uint8Array(raw.sectors.length);
    for (const l of raw.linedefs) for (const s of [l.front, l.back]) if (s >= 0 && raw.sidedefs[s]) used[raw.sidedefs[s].sector] = 1;
    const remap = new Int32Array(raw.sectors.length).fill(-1); let k = 0;
    for (let i = 0; i < used.length; i++) if (used[i]) remap[i] = k++;
    const probe = E.dirProbe(imp.map), secIdx = new Map(imp.map.sectors.map((s, i) => [s, i]));
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const v of imp.map.vertices) { x0 = Math.min(x0, v.x); x1 = Math.max(x1, v.x); y0 = Math.min(y0, v.y); y1 = Math.max(y1, v.y); }
    const rnd = G.mulberry32(1234 + maps);
    let tries = 0, n = 0, bad = 0;
    while (n < 400 && tries++ < 20000) {
      const x = Math.floor(x0 + rnd() * (x1 - x0)) + 0.5, y = Math.floor(y0 + rnd() * (y1 - y0)) + 0.5;
      const s = probe.sectorAt(x, y);
      if (!s) continue;
      // keep clear of lines: on a line the two trees may fairly differ
      if (probe.near(x, y, 3).some(L => { const dx = L.x2 - L.x1, dy = L.y2 - L.y1, t = Math.max(0, Math.min(1, ((x - L.x1) * dx + (y - L.y1) * dy) / (dx * dx + dy * dy)));
        return Math.hypot(L.x1 + t * dx - x, L.y1 + t * dy - y) < 3; })) continue;
      n++;
      const a = remap[orig(x, y)], b = ours(x, y);
      if (a === b) agree++; else { bad++; disagree++; if (process.env.VERBOSE && bad <= 3) console.log('   ' + name + ' at ' + x + ',' + y + ': IWAD nodes say sector ' + a + ', ours ' + b + ', walls say ' + secIdx.get(s)); }
    }
    sampled += n;
    want(bad <= Math.max(1, Math.floor(n / 200)), name + ': our nodes agree with the IWAD\'s (' + (n - bad) + '/' + n + ')');
    maxMs = Math.max(maxMs, Date.now() - ms0);
  }
  want(maps === mapNames.length, 'every map imported (' + maps + '/' + mapNames.length + ')');
  want(disagree <= sampled / 400, 'our nodes and the IWAD\'s put ' + agree + ' of ' + sampled + ' points in the same sector');
  console.log('A  ' + maps + ' IWAD maps: nodes agree on ' + agree + '/' + sampled + ' points; slowest import+build ' + maxMs + ' ms');

  // ==== B. starts added where there were none ==============================
  {
    const imp = E.wadImportMap(pwad(iwadMap('MAP01')), 'MAP01');
    const keep = imp.map.things.filter(t => ![1, 2, 3, 4, 11].includes(t.type));
    const bare = { ...imp.map, things: keep };
    const b = E.arenaBuildImported(E.wadMapBytes(bare, 'MAP01'));
    const b2 = E.arenaBuildImported(E.wadMapBytes(bare, 'MAP01'));
    want(JSON.stringify(b.map.things) === JSON.stringify(b2.map.things), 'B: added starts are the same every time');
    const starts = b.map.things.filter(t => [1, 2, 3, 4, 11].includes(t.type));
    const probe = E.dirProbe(b.map), walk = E.dirWalk(probe);
    const p1 = starts.find(t => t.type === 1);
    want(p1 && [2, 3, 4].every(n => starts.some(t => t.type === n)) && starts.filter(t => t.type === 11).length >= 4,
      'B: P1-P4 and at least four deathmatch starts were added (' + starts.map(t => t.type).join(',') + ')');
    if (p1) {
      const F = walk.flood(probe.sectorAt(p1.x, p1.y), walk.fwd, null);
      const stand = starts.filter(t => probe.canStand(t.x, t.y, 16, 56));
      const reach = starts.filter(t => F.has(probe.sectorAt(t.x, t.y)));
      want(stand.length === starts.length, 'B: every added start stands on open floor (' + stand.length + '/' + starts.length + ')');
      want(reach.length === starts.length, 'B: every added start is reachable from player 1 (' + reach.length + '/' + starts.length + ')');
      let close = 0;
      for (const a of starts) for (const c of starts) if (a !== c && a.type === 11 && c.type === 11 && Math.hypot(a.x - c.x, a.y - c.y) < 128) close++;
      want(!close, 'B: deathmatch starts are spread out');
    }
    want(b.report.notes.length > 0, 'B: the report says starts were added (' + b.report.notes.join('; ').slice(0, 80) + ')');
  }

  // ==== C. hostile maps ====================================================
  const san = (raw) => E.wadSanitizeMap(raw);
  const viaFile = (raw) => E.wadImportMap(pwad([{ name: 'MAP01', data: Buffer.alloc(0) }].concat(rawLumps(raw))), 'MAP01');
  const builds = (m) => { try { E.buildWad({ MAP01: m }); return true; } catch (e) { return e.message; } };
  const caseOK = (what, raw, check) => {
    for (const [how, f] of [['map', san], ['file', viaFile]]) {
      let r;
      try { r = f(clone(raw)); } catch (e) { want(false, 'C ' + what + ' (' + how + '): sanitizes (' + e.message + ')'); continue; }
      const p = problems(r.map);
      want(!p.length, 'C ' + what + ' (' + how + '): the result is sound (' + p.join('; ') + ')');
      const bw = builds(r.map);
      want(bw === true, 'C ' + what + ' (' + how + '): it builds (' + bw + ')');
      if (check) check(r, how);
    }
  };
  {
    const base = tinyRaw();
    caseOK('a sound map', base, (r) => want(r.map.linedefs.length === 8 && r.map.sectors.length === 2 && !r.report.linesDropped && !r.report.linesRepaired, 'C a sound map is kept as it is'));
    let raw = tinyRaw(); raw.sidedefs[0].middle = 'ZZBOGUS1'; raw.sidedefs[1].upper = 'sw1gstn'; raw.sidedefs[2].lower = 'NOTATEX';
    caseOK('unknown wall textures', raw, (r) => {
      want(r.report.textures === 3 && r.report.textureNames.includes('ZZBOGUS1'), 'C unknown textures are counted and named (' + r.report.textures + ': ' + r.report.textureNames + ')');
      want(r.map.sidedefs[0].middle !== '-' && r.map.sidedefs[1].upper !== '-', 'C a one-sided wall keeps a texture in place of an unknown one');
    });
    raw = tinyRaw(); raw.sidedefs[4].middle = 'ZZGLASS'; raw.sidedefs[9].middle = 'MIDGRATE';
    caseOK('two-sided middles', raw, (r) => {
      want(r.map.sidedefs[4].middle === '-', 'C an unknown texture in an opening leaves it open (' + r.map.sidedefs[4].middle + ')');
      want(r.map.sidedefs[9].middle === 'MIDGRATE', 'C a known texture in an opening is kept');
    });
    raw = tinyRaw(); raw.sectors[0].floorTex = 'ZZFLAT'; raw.sectors[1].ceilTex = ''; raw.sectors[1].floorTex = 'nukage1';
    caseOK('unknown flats', raw, (r) => want(r.report.flats === 2 && r.map.sectors[1].floorTex === 'NUKAGE1', 'C unknown flats are replaced, known ones kept whatever the case (' + r.report.flats + ')'));
    raw = tinyRaw(); raw.things.push({ x: 200, y: 200, type: 9999 }, { x: 210, y: 200, type: 0 }, { x: 220, y: 200, type: -5 }, { x: 230, y: 200, type: 32000 }, { x: 240, y: 200, type: 3004, flags: 0xffff, angle: -90 }, { x: 250, y: 200, type: 2090 });
    caseOK('unknown things', raw, (r) => {
      want(r.report.thingsDropped === 5 && r.map.things.length === 2, 'C unknown thing types are left out (' + r.report.thingsDropped + ' dropped, ' + r.map.things.length + ' kept)');
      const z = r.map.things.find(t => t.type === 3004);
      want(z && z.flags === 0x1f && z.angle === 270, 'C flags are masked to the five vanilla bits and angles brought into 0..359');
    });
    raw = tinyRaw(); raw.sectors.push(...[6, 15, 18, 31, 32, 64, 96, 128, 160, 255, 1024 + 32, 17, 9].map(sp => ({ floorH: 0, ceilH: 128, floorTex: 'FLOOR4_8', ceilTex: 'CEIL3_5', light: 160, special: sp, tag: 0 })));
    // give every new sector a little room so it survives (unused sectors are dropped)
    raw.sectors.slice(2).forEach((s, i) => {
      const x = 600 + i * 96, v = raw.vertices.length;
      raw.vertices.push({ x, y: 0 }, { x: x + 64, y: 0 }, { x: x + 64, y: 64 }, { x, y: 64 });
      const sd = raw.sidedefs.length;
      for (let j = 0; j < 4; j++) raw.sidedefs.push({ upper: '-', lower: '-', middle: 'STARTAN2', sector: 2 + i });
      [[0, 3], [3, 2], [2, 1], [1, 0]].forEach(([a, b], j) => raw.linedefs.push({ v1: v + a, v2: v + b, flags: 1, special: 0, tag: 0, front: sd + j, back: -1 }));
    });
    caseOK('sector types', raw, (r, how) => {
      const got = r.map.sectors.slice(2).map(s => s.special).join(',');
      want(got === '0,0,0,0,7,5,16,9,7,16,7,17,9', 'C ' + how + ': classic types kept, Boom damage and secret bits converted, the rest removed (' + got + ')');
    });
    raw = tinyRaw(); raw.linedefs[0].special = 1; raw.linedefs[1].special = 26; raw.linedefs[4].special = 1; raw.linedefs[5].special = 200; raw.linedefs[6].special = 31;
    caseOK('doors and actions', raw, (r) => {
      const sp = r.map.linedefs.map(l => l.special).join(',');
      want(sp === '0,0,0,0,1,200,31,0', 'C a door on a one-sided line does nothing; on a two-sided line it stays (' + sp + ')');
      want(r.report.lineActions === 1, 'C a line action this engine lacks is reported (' + r.report.lineActions + ')');
    });
    raw = tinyRaw(); raw.linedefs[0] = { ...raw.linedefs[0], front: -1, back: 0, flags: 4 };
    caseOK('a back-only line', raw);
    {
      const r = san(raw), l = r.map.linedefs[0], vs = new Map(r.map.vertices.map(v => [v.id, v]));
      // the file drew v0 -> v3 with only a back side: the line is v3 -> v0 with a front side
      want(l.back === -1 && !(l.flags & 4) && vs.get(l.v1).y === 512 && vs.get(l.v2).y === 0 && r.report.linesRepaired === 1,
        'C a line with only a back side is turned round (' + JSON.stringify([vs.get(l.v1), vs.get(l.v2), l.flags]) + ')');
    }
    raw = tinyRaw(); raw.linedefs[0].flags = 1 | 4; raw.linedefs[4].flags = 0;
    caseOK('the two-sided flag', raw, (r) => want(!(r.map.linedefs[0].flags & 4) && (r.map.linedefs[4].flags & 4), 'C the two-sided flag follows the back side'));
    raw = tinyRaw();
    raw.linedefs.push({ v1: 0, v2: 99, flags: 1, special: 0, tag: 0, front: 0, back: -1 });       // missing vertex
    raw.linedefs.push({ v1: 0, v2: 2, flags: 1, special: 0, tag: 0, front: 77, back: -1 });       // missing side
    raw.sidedefs.push({ upper: '-', lower: '-', middle: 'STARTAN2', sector: 55 });                 // side with a missing sector
    raw.linedefs.push({ v1: 1, v2: 3, flags: 1, special: 0, tag: 0, front: 12, back: -1 });
    raw.linedefs.push({ v1: 5, v2: 5, flags: 1, special: 0, tag: 0, front: 0, back: -1 });        // no length
    raw.vertices.push({ x: 512, y: 512 });                                                           // a duplicate of v2
    raw.linedefs[2].v1 = 8;
    raw.linedefs[4].back = 999;                                                                      // a back side that is not there
    caseOK('broken references', raw, (r) => {
      want(r.report.linesDropped === 4 && r.map.linedefs.length === 8, 'C lines that name what is not there are dropped (' + r.report.linesDropped + ', ' + r.map.linedefs.length + ' kept)');
      want(r.map.vertices.length === 8, 'C two vertices in one place are one vertex (' + r.map.vertices.length + ')');
      want(r.map.linedefs[4].back === -1, 'C a line whose back side is missing becomes one-sided');
    });
    raw = tinyRaw(); raw.vertices[4] = { x: 'x', y: NaN }; raw.vertices[5] = { x: 1e9, y: -1e9 }; raw.sectors[0].floorH = 'high'; raw.sectors[0].light = 9999;
    raw.sidedefs[0] = { ...raw.sidedefs[0], xOff: Infinity, upper: 12345, middle: null }; raw.linedefs[3].flags = -1; raw.linedefs[3].tag = 1e12; raw.things[0] = { x: '64', y: 64.7, type: '1', angle: 'east' };
    caseOK('nonsense numbers', raw, (r) => want(r.map.sectors[0].light === 255 && r.map.things.length === 1 && r.map.things[0].type === 1, 'C nonsense becomes numbers in range'));
    for (const [what, mk, re] of [
      ['too many vertices', () => { const r = tinyRaw(); for (let i = 0; i < 70000; i++) r.vertices.push({ x: i % 30000, y: 7 }); return r; }, /too large/],
      ['too many sectors', () => { const r = tinyRaw(); for (let i = 0; i < 9000; i++) r.sectors.push(r.sectors[0]); return r; }, /too large/],
      ['too much ground to cover', () => { const r = tinyRaw(); for (let i = 0; i < 400; i++) { r.vertices.push({ x: -30000, y: -30000 + i * 10 }, { x: 30000, y: 30000 - i * 10 });
        r.linedefs.push({ v1: 8 + i * 2, v2: 9 + i * 2, flags: 1, special: 0, tag: 0, front: 0, back: -1 }); } return r; }, /too large/],
      ['no usable lines', () => ({ vertices: [{ x: 0, y: 0 }], linedefs: [{ v1: 0, v2: 0, front: 0, back: -1 }], sidedefs: [], sectors: [], things: [] }), /no usable lines/],
      ['not an object', () => null, /no usable lines/],
    ]) {
      let err = null;
      try { san(mk()); } catch (e) { err = e; }
      want(err && cleanError(err) && re.test(err.message), 'C ' + what + ' is refused with a reason (' + (err ? err.name + ': ' + err.message : 'accepted') + ')');
    }
    raw = tinyRaw(); for (let i = 0; i < 8300; i++) raw.things.push({ x: 300, y: 300, type: 2014 });
    caseOK('too many things', raw, (r) => want(r.map.things.length === 8192 && r.report.notes.some(n => /left out/.test(n)), 'C things past 8192 are left out and the report says so (' + r.map.things.length + ')'));
  }
  console.log('C  hostile maps done');

  // ==== D. fuzz ==============================================================
  {
    const file = pwad(iwadMap('MAP01'));
    const tr = E.wadMapBytes(E.wadImportMap(file, 'MAP01').map, 'MAP01');
    const rnd = G.mulberry32(20263);
    let ok = 0, refused = 0, crashed = 0, slow = 0, worst = 0;
    const crashes = [];
    const one = (bytes, kind) => {
      const s = Date.now();
      try {
        let map;
        if (kind === 'pwad') {
          const dir = E.wadDirectory(bytes);
          const m = dir.maps.find(x => x.ok);
          if (!m) throw new Error('no map');
          map = E.wadImportMap(bytes, m.name).map;
          map = E.arenaBuildImported(E.wadMapBytes(map, m.name)).map;
        } else map = E.arenaBuildImported(bytes).map;
        const p = problems(map);
        if (p.length) { crashed++; crashes.push(kind + ': unsound result ' + p[0]); }
        else { E.buildWad({ MAP01: map }); ok++; }
      } catch (e) {
        if (cleanError(e)) refused++;
        else { crashed++; if (crashes.length < 5) crashes.push(kind + ': ' + (e && e.name) + ' ' + (e && e.message)); }
      }
      const ms = Date.now() - s; worst = Math.max(worst, ms); if (ms > 15000) slow++;
    };
    for (let i = 0; i < FUZZ; i++) {
      const kind = i % 2 ? 'transfer' : 'pwad', src = kind === 'pwad' ? file : Buffer.from(tr);
      const b = Buffer.from(src);
      if (i % 7 === 3) one(b.subarray(0, Math.floor(rnd() * b.length)), kind);       // truncated
      else {
        const n = 1 + Math.floor(rnd() * 12);
        for (let k = 0; k < n; k++) {
          // the header and directory are where a flip does the most damage: aim there half the time
          const pos = rnd() < 0.5 ? (rnd() < 0.5 ? Math.floor(rnd() * 32) : b.length - 1 - Math.floor(rnd() * Math.min(b.length, 200))) : Math.floor(rnd() * b.length);
          b[pos] = Math.floor(rnd() * 256);
        }
        one(b, kind);
      }
    }
    want(!crashed, 'D fuzz: every damaged file gave a clean refusal or a sound map (' + crashed + ' did not: ' + crashes.join(' | ') + ')');
    want(!slow, 'D fuzz: none took more than 15 s (worst ' + worst + ' ms)');
    console.log('D  fuzz ' + FUZZ + ': ' + ok + ' still built, ' + refused + ' refused cleanly, ' + crashed + ' crashed; worst ' + worst + ' ms');
  }

  // ==== E. formats this engine cannot play ===================================
  {
    const hex = pwad(iwadMap('MAP02', 'MAP03').concat([{ name: 'BEHAVIOR', data: Buffer.alloc(16) }]));
    const ud = pwad([{ name: 'MAP04', data: Buffer.alloc(0) }, { name: 'TEXTMAP', data: Buffer.from('namespace = "doom";') }, { name: 'ENDMAP', data: Buffer.alloc(0) }]);
    const dh = E.wadDirectory(hex).maps[0], du = E.wadDirectory(ud).maps[0];
    want(dh && dh.format === 'hexen' && !dh.ok && /Hexen/.test(dh.why), 'E a Hexen-format map is listed but refused (' + (dh && dh.why) + ')');
    want(du && du.format === 'udmf' && !du.ok && /UDMF/.test(du.why), 'E a UDMF map is listed but refused (' + (du && du.why) + ')');
    let e1 = null; try { E.wadImportMap(hex, 'MAP03'); } catch (e) { e1 = e; }
    want(e1 && cleanError(e1) && /Hexen/.test(e1.message), 'E importing it says why (' + (e1 && e1.message) + ')');
    let e2 = null; try { E.wadDirectory(Buffer.from('this is not a wad file at all')); } catch (e) { e2 = e; }
    want(e2 && /not a WAD/.test(e2.message), 'E a file that is not a WAD says so');
    const two = E.wadDirectory(pwad(iwadMap('MAP01').concat(iwadMap('MAP07'), hex.length ? [] : [])));
    want(two.maps.map(m => m.name).join() === 'MAP01,MAP07' && two.maps.every(m => m.ok), 'E a PWAD with two maps lists both');
  }

  // ==== F. arenaOpenLevel on what a relay might send =========================
  {
    const refuse = async (what, s, re) => {
      let err = null; try { await E.arenaOpenLevel(s); } catch (e) { err = e; }
      want(err && (re ? re.test(err.message) : true), 'F ' + what + ' is refused (' + (err ? err.message : 'accepted') + ')');
    };
    await refuse('a string over 400000 characters', 'A'.repeat(400001), /not a packed level/);
    await refuse('characters outside base64url', 'abc$%^&*', /not a packed level/);
    await refuse('a number', 12345, /not a packed level/);
    await refuse('base64 that is not deflate', 'SGVsbG8gd29ybGQgdGhpcyBpcyBub3QgZGVmbGF0ZQ');
    const bomb = require('zlib').deflateRawSync(Buffer.alloc(16 * 1024 * 1024), { level: 9 }).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    inflated = 0;
    await refuse('a deflate bomb (' + bomb.length + ' chars -> 16 MB)', bomb, /too large/);
    want(inflated > 0 && inflated <= 4000000 + 262144, 'F the bomb is stopped at the ceiling, not after (' + (inflated / 1e6).toFixed(1) + ' MB inflated)');
    const junk = Buffer.concat([Buffer.from([0x4a, 0x57, 0x4d, 0x31]), Buffer.alloc(40, 0xff)]);
    const pj = require('zlib').deflateRawSync(junk).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    const o = await E.arenaOpenLevel(pj);
    let e3 = null; try { E.arenaBuildImported(o.bytes); } catch (e) { e3 = e; }
    want(o.kind === 'wad' && e3 && cleanError(e3), 'F map bytes that lie about their size are refused by the joiner (' + (e3 && e3.message) + ')');
  }

  // ==== G. lines that all cross ==============================================
  {
    const raw = { vertices: [], linedefs: [], sidedefs: [{ upper: '-', lower: '-', middle: 'STARTAN2', sector: 0 }],
      sectors: [{ floorH: 0, ceilH: 128, floorTex: 'FLOOR4_8', ceilTex: 'CEIL3_5', light: 160, special: 0, tag: 0 }], things: [] };
    for (let i = 0; i < 700; i++) {
      const v = raw.vertices.length;
      raw.vertices.push({ x: 0, y: i * 16 + 8 }, { x: 11200, y: i * 16 + 8 }, { x: i * 16 + 8, y: 0 }, { x: i * 16 + 8, y: 11200 });
      raw.linedefs.push({ v1: v, v2: v + 1, flags: 1, front: 0, back: -1 }, { v1: v + 2, v2: v + 3, flags: 1, front: 0, back: -1 });
    }
    const s = Date.now();
    let err = null;
    try { E.buildWad({ MAP01: E.arenaBuildImported(E.wadMapBytes(E.wadSanitizeMap(raw).map, 'X')).map }); } catch (e) { err = e; }
    const ms = Date.now() - s;
    want(err && cleanError(err) && /too complex|too large/.test(err.message), 'G 1400 lines that all cross are refused (' + (err ? err.message : 'built') + ')');
    want(ms < 60000, 'G and refused in bounded time (' + ms + ' ms)');
    console.log('G  crossing lines refused in ' + ms + ' ms: ' + (err && err.message));
  }

  // ==== H. rooms stitched onto a map =========================================
  for (const relief of ['flat', 'steep']) {
    const imp = E.wadImportMap(pwad(iwadMap('MAP12')), 'MAP12');
    const base = imp.map;
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const v of base.vertices) { x0 = Math.min(x0, v.x); x1 = Math.max(x1, v.x); y0 = Math.min(y0, v.y); y1 = Math.max(y1, v.y); }
    const P = E.SHAPESHIFTER_PRESETS, pick = (f) => P.find(p => p.feature === f) || P[0];
    const ex = Math.ceil((x1 + 640) / 32) * 32, cy = Math.round((y0 + y1) / 64) * 32;
    const mk = (p, cx, cy, id) => ({ id, type: p.type, cx, cy, w: p.w, h: p.h, r: p.r, feature: p.feature, label: p.label });
    const rooms = [mk(pick('plaza'), ex + 512, cy, 'a'), mk(pick('courtyard'), ex + 512, cy + 1280, 'b'), mk(pick('altar'), ex + 512, cy - 1152, 'c')];
    const conns = [{ id: 'c1', fromId: 'a', toId: 'b', kind: 'corridor' }, { id: 'c2', fromId: 'a', toId: 'c', kind: 'corridor' }];
    const p1 = base.things.find(t => t.type === 1);
    const things = base.things.concat([{ type: 32000, x: rooms[1].cx, y: rooms[1].cy, angle: 0, flags: 7 },
      { type: 32000, x: p1.x + 96, y: p1.y + 96, angle: 0, flags: 7 }, { type: 3001, x: rooms[0].cx + 100, y: rooms[0].cy, angle: 0, flags: 7 }]);
    const gen = E.generateShapeShifterMap(rooms, conns, things, { relief });
    const st = E.wadStitchLevel({ base, gen, rooms, links: [{ room: 0, x: p1.x + 200, y: p1.y + 64 }], things });
    const m = st.map, H = 'H ' + relief + ': ';
    want(st.links.every(Boolean) && !st.notes.some(n => /not built|no clear/.test(n)), H + 'the link and the exit on the map were built (' + st.notes.join('; ').slice(0, 120) + ')');
    want(!problems(m).length, H + 'the stitched map is sound (' + problems(m).join('; ') + ')');
    const bw = builds(m);
    want(bw === true, H + 'it builds (' + bw + ')');
    const cnt = (mm, f) => mm.linedefs.filter(f).length;
    want(cnt(m, l => l.special === 97) - cnt(base, l => l.special === 97) - cnt(gen, l => l.special === 97) === 8, H + 'a pad at each end: 8 teleport lines');
    // (the generator was handed the map's things too, so they are already in gen.things)
    want(m.things.filter(t => t.type === 14).length - gen.things.filter(t => t.type === 14).length === 2, H + 'and a landing on each');
    want(cnt(m, l => l.special === 11) > cnt(base, l => l.special === 11) + cnt(gen, l => l.special === 11), H + 'the Exit Pillar on the map became an exit');
    want(!m.things.some(t => t.type === 32000), H + 'no marker is left');
    const vb = G.voidLines(base).length, vg = G.voidLines(gen).length, vm = G.voidLines(m).length;
    want(vm <= vb + vg, H + 'nothing new faces the void (' + vm + ' vs ' + vb + ' + ' + vg + ')');
    // the map's own lines come through untouched
    const sameBase = base.linedefs.every((l, i) => { const k = m.linedefs[i]; return k && k.special === l.special && k.tag === l.tag && k.flags === l.flags; });
    want(sameBase, H + 'the map\'s own lines are unchanged');
    // tags: everything the rooms brought sits above everything the map had
    const bmax = Math.max(0, ...base.sectors.map(s => s.tag), ...base.linedefs.map(l => l.tag));
    const newTags = m.sectors.slice(base.sectors.length).map(s => s.tag).filter(Boolean);
    want(newTags.length && newTags.every(t => t > bmax), H + 'the rooms\' tags are all above the map\'s (' + Math.min(...newTags) + ' > ' + bmax + ')');
    want(m.sectors.slice(0, base.sectors.length).every((s, i) => s.tag === base.sectors[i].tag), H + 'the map\'s tags are untouched');
    // every room reachable from player 1 and back
    const probe = E.dirProbe(m), walk = E.dirWalk(probe), home = probe.sectorAt(p1.x, p1.y);
    const F = walk.flood(home, walk.fwd, null);
    for (const r of rooms) {
      const spot = E.wadFindSpot(probe, r.cx, r.cy, 16, 400, (s) => true, []);
      const s = spot && probe.sectorAt(spot.x, spot.y);
      want(s && F.has(s) && walk.flood(s, walk.fwd, null).has(home), H + r.label + ' is reachable from player 1 and back');
    }
    if (relief === 'flat') {
      const bad = rooms.map(r => ({ ...r })); bad[2] = { ...bad[2], cx: p1.x, cy: p1.y };
      let err = null;
      try { E.wadStitchLevel({ base, gen: E.generateShapeShifterMap(bad, conns, things, {}), rooms: bad, links: [], things }); } catch (e) { err = e; }
      want(err && /Altar.*overlaps the loaded map/.test(err.message), H + 'a room on the map is refused by name (' + (err && err.message) + ')');
      const st2 = E.wadStitchLevel({ base, gen: null, rooms: [], links: [], things: base.things.filter(t => t.type !== 1) });
      want(st2.map.things.filter(t => t.type === 1).length === 1, H + 'a map with no player 1 gets one');
    }
  }

  // ==== I. the name tables ===================================================
  {
    const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts/gen-iwad-names.js'), '--check'], { encoding: 'utf8' });
    want(r.status === 0, 'I the IWAD name tables in wad_editor.jsx match play/freedoom2.wad (' + (r.stdout + r.stderr).trim().slice(0, 100) + ')');
    const N = E.iwadNames();
    want(N.tex.size === TEXTURES.size && [...TEXTURES].every(t => N.tex.has(t)), 'I the engine knows exactly the IWAD\'s wall textures (' + N.tex.size + ' / ' + TEXTURES.size + ')');
    want(N.flats.size === FLATS.size && [...FLATS].every(t => N.flats.has(t)), 'I and exactly its flats (' + N.flats.size + ' / ' + FLATS.size + ')');
  }

  const s = ((Date.now() - t0) / 1000).toFixed(1);
  if (fails.length) {
    console.log('FAIL — ' + fails.length + ' problem(s) (' + s + ' s):');
    for (const f of fails.slice(0, 40)) console.log('  ✖ ' + f);
    process.exit(1);
  }
  console.log('OK — ' + maps + ' IWAD maps, hostile maps, fuzz, formats, packing, crossing lines and stitching all hold (' + s + ' s)');
})().catch(e => { console.error(e); process.exit(1); });
