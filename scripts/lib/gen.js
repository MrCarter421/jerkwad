// Shared headless harness for the generator validators: loads the React-free
// engine bundle (arena/engine.js, or JERKWAD_ENGINE for a negative control)
// and builds levels exactly the way the shipped pages do: one call to the
// engine's own etherBuildLevel (layout -> build -> director), the same call
// arena/index.html and the EtherWad panel make, so the tests can never drift
// from what players actually get.
const fs = require('fs'), vm = require('vm'), path = require('path');
const ROOT = path.join(__dirname, '..', '..');

// extra: globals to add or replace in the engine's context (a test's spy)
function loadEngine(file, extra) {
  const ctx = { window: {}, localStorage: { getItem: () => null, setItem: () => {} },
    document: { createElement: () => ({ getContext: () => null }) }, console, Math, Date, JSON,
    TextDecoder, TextEncoder, navigator: {}, performance, Error,
    // arenaPackLevel / arenaUnpackLevel (V0.60)
    Blob, Response, CompressionStream, DecompressionStream, atob, btoa, Uint8Array, String, Promise };
  Object.assign(ctx, extra || {});
  ctx.globalThis = ctx; vm.createContext(ctx);
  const f = file || process.env.JERKWAD_ENGINE || path.join(ROOT, 'arena/engine.js');
  vm.runInContext(fs.readFileSync(f, 'utf8'), ctx, { filename: f });
  return ctx.window.JerkwadEngine;
}
const mulberry32 = (a) => () => { a |= 0; a = (a + 0x6D2B79F5) | 0;
  let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

// Build one level the way arena/index.html does: a single engine call that
// lays out, builds and DIRECTS it (mode 'arena'). opts: { seed, rng, rooms,
// enemies, fuse, presets, mode, difficulty }. Returns { lvl, map, things,
// report, seed }.
//
// An engine from before V0.58 (a negative control via JERKWAD_ENGINE) has no
// director, so it gets the old blind placement: starts at room centres. That
// is exactly the behaviour those controls exist to show failing.
function arenaBuild(E, opts = {}) {
  const seed = opts.seed || 1, rng = opts.rng || mulberry32(seed);
  const base = { rng, presets: opts.presets || E.SHAPESHIFTER_PRESETS,
    roomCount: opts.rooms || 14, enemyCount: opts.enemies == null ? 30 : opts.enemies,
    difficulty: opts.difficulty || 'medium', fuseChance: opts.fuse || 0 };
  // STYLE=mixed|overlap puts ANY validator on the arena's other two level
  // styles (complexes joined by corridors / everything overlapped).
  const style = opts.style || process.env.STYLE;
  if (style === 'mixed') { base.complexes = true; base.fuseChance = 0; }
  else if (style === 'overlap') base.fuseChance = 1;
  if (E.etherBuildLevel) {
    // RELIEF=rolling|steep puts ANY validator on levels with real height.
    const relief = opts.relief || process.env.RELIEF || undefined;
    const b = E.etherBuildLevel({ ...base, seed, mode: opts.mode || 'arena', mood: opts.mood, relief });
    return { lvl: { rooms: b.rooms, connections: b.connections, things: b.things },
      map: b.map, things: b.things, report: b.report, seed };
  }
  const lvl = E.etherGenerateLevel(base);
  const things = [...lvl.things];
  const far = [...lvl.rooms].sort((a, b) => (b.cx * b.cx + b.cy * b.cy) - (a.cx * a.cx + a.cy * a.cy));
  for (let p = 2; p <= 4; p++) { const r = far[(p - 2) % far.length]; things.push({ type: p, x: r.cx + 32, y: r.cy + 32, angle: 0, flags: 7 }); }
  for (let k = 0; k < 6; k++) { const r = lvl.rooms[(k * 3) % lvl.rooms.length]; things.push({ type: 11, x: r.cx - 64, y: r.cy - 64, angle: 0, flags: 7 }); }
  const map = E.generateShapeShifterMap(lvl.rooms, lvl.connections, things, { seed });
  return { lvl, map, things, report: null, seed };
}
const genLevel = (E, opts) => arenaBuild(E, opts);

// VOID LINES. Every linedef says which sector lies on each of its sides. Ask
// the map the same question a second, independent way — from a point just
// off the line's middle, walk west AND east to the nearest line and read the
// side facing back — and the three answers must agree. They stop agreeing
// when geometry pokes out through a wall (a pillar centred on a room corner:
// its outer half claims the room's sector while standing in the void) or
// when two structures overlap. Returns [{ x, y, claims, found }].
function voidLines(map) {
  const v = new Map(map.vertices.map(x => [x.id, x]));
  const sd = new Map(map.sidedefs.map(x => [x.id, x]));
  const L = [];
  for (const l of map.linedefs) {
    const a = v.get(l.v1), b = v.get(l.v2); if (!a || !b) continue;
    const f = l.front === -1 || l.front == null ? null : sd.get(l.front);
    const k = l.back === -1 || l.back == null ? null : sd.get(l.back);
    L.push({ x1: a.x, y1: a.y, x2: b.x, y2: b.y, fs: f ? f.sector : null, bs: k ? k.sector : null });
  }
  const rows = new Map();
  for (const s of L) {
    if (s.y1 === s.y2) continue;
    for (let r = Math.floor(Math.min(s.y1, s.y2) / 64); r <= Math.floor(Math.max(s.y1, s.y2) / 64); r++) {
      (rows.get(r) || rows.set(r, []).get(r)).push(s);
    }
  }
  const ray = (x, y, dir) => {
    let best = Infinity, hit = null;
    for (const s of rows.get(Math.floor(y / 64)) || []) {
      if ((s.y1 > y) === (s.y2 > y)) continue;
      const xi = s.x1 + (y - s.y1) * (s.x2 - s.x1) / (s.y2 - s.y1);
      const d = (xi - x) * dir;
      if (d > 1e-6 && d < best) { best = d; hit = s; }
    }
    if (!hit) return null;
    const down = (hit.y2 - hit.y1) < 0;          // front = right of v1->v2
    return dir > 0 ? (down ? hit.fs : hit.bs) : (down ? hit.bs : hit.fs);
  };
  const out = [];
  for (const s of L) {
    const dx = s.x2 - s.x1, dy = s.y2 - s.y1, len = Math.hypot(dx, dy);
    if (len < 4) continue;
    const mx = (s.x1 + s.x2) / 2 + dx / len * 0.37, my = (s.y1 + s.y2) / 2 + dy / len * 0.41;
    for (const [claims, sign] of [[s.fs, 1], [s.bs, -1]]) {
      const px = mx + (dy / len) * 1.3 * sign, py = my - (dx / len) * 1.3 * sign;
      const w = ray(px, py, -1), e = ray(px, py, 1);
      if (w !== claims || e !== claims) { out.push({ x: Math.round(px), y: Math.round(py), claims, found: w !== claims ? w : e }); break; }
    }
  }
  return out;
}
// Lifts as the walk graphs should see them (V0.64): sector id -> how low it
// goes (the lowest floor beside it). A lift carries you to whatever is within
// a step of either end. The graphs used to join it to everything it touched,
// so the posts either side of a shaft counted as places you could go.
function liftLows(map, specials) {
  const sd = new Map(map.sidedefs.map(s => [s.id, s])), sec = new Map(map.sectors.map(s => [s.id, s]));
  const tags = new Set(map.linedefs.filter(l => specials.has(l.special) && l.tag).map(l => l.tag)), low = new Map();
  for (const l of map.linedefs) {
    if (l.front === -1 || l.back === -1 || l.front == null || l.back == null) continue;
    const A = sec.get(sd.get(l.front).sector), B = sec.get(sd.get(l.back).sector); if (!A || !B || A === B) continue;
    for (const [s, n] of [[A, B], [B, A]]) if (s.tag && tags.has(s.tag) && s.ceilH > s.floorH) low.set(s.id, Math.min(low.has(s.id) ? low.get(s.id) : s.floorH, n.floorH));
  }
  return low;
}
// ...and whether you can step from sector A to B when either is a lift.
function liftStep(low, A, B) {
  const f = low.has(B.id) ? low.get(B.id) : B.floorH;
  return f - A.floorH <= 24 && Math.min(A.ceilH, B.ceilH) - f >= 56;
}
module.exports = { liftLows, liftStep, ROOT, loadEngine, mulberry32, arenaBuild, genLevel, voidLines };
