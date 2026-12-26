// ============================================================================
// Walk a built map the way Doom's player does (V0.64).
//
// Every other reachability test here asks about pairs of SECTORS: is the step
// between them low enough, is the gap between them tall enough. The engine
// asks about a BOX, 32 units across, that can touch several sectors at once:
//   P_CheckPosition  the floor under the box is the HIGHEST floor it touches,
//                    the ceiling the LOWEST ceiling it touches
//   P_TryMove        ceiling - floor >= 56
//                    ceiling - z     >= 56   "mobj must lower itself to fit"
//                    floor   - z     <= 24   "too big a step up"
// where z is the height the player is LEAVING. So a flight can be perfect
// tread by tread and still stop a player: on 32-deep treads the box leaves
// the second step at the very moment it enters the landing under the low
// door, still 24 up, under a ceiling 72 up. 48 of room, 56 of player. Stuck.
//
// The walker stands on an 8-unit grid set off the map's own 8-grid, so an
// opening exactly as wide as the player — which takes a fluke to enter — does
// not count as one. Doors are open, lifts stop at both ends, teleporters
// teleport. Falls are allowed: whether you can come BACK is asked separately.
// ============================================================================
const R = 16, H = 56, STEP = 24, G = 8, OX = 3, OY = 5;
const DOORS = new Set([1, 26, 27, 28, 31, 32, 33, 34, 117, 118]);
const LIFTS = new Set([10, 21, 62, 88, 120, 121, 122, 123]);
const TELE = new Set([39, 97]);

function makeWalker(E, map) {
  const probe = E.dirProbe(map);
  const sectors = probe.sectors;
  const open = new Map();                     // sector -> { f, c, lo? } as walked
  const nbs = new Map(sectors.map(s => [s, []]));
  const doorSec = new Set(), liftTags = new Set();
  for (const L of probe.lines) {
    if (!L.fs || !L.bs || L.fs === L.bs) continue;
    nbs.get(L.fs).push(L.bs); nbs.get(L.bs).push(L.fs);
    if (DOORS.has(L.special)) doorSec.add(L.bs);
  }
  for (const L of probe.lines) if (LIFTS.has(L.special) && L.tag) liftTags.add(L.tag);
  for (const s of sectors) {
    const o = { f: s.floorH, c: s.ceilH, lo: null };
    if (doorSec.has(s)) o.c = Math.min(...nbs.get(s).map(n => n.ceilH > n.floorH ? n.ceilH : Infinity)) - 4;
    if (s.tag && liftTags.has(s.tag)) o.lo = Math.min(s.floorH, ...nbs.get(s).map(n => n.floorH));
    open.set(s, o);
  }
  // line hash
  const CELL = 64, cells = new Map(), key = (a, b) => a * 65537 + b;
  for (const L of probe.lines) {
    L._x0 = Math.min(L.x1, L.x2); L._x1 = Math.max(L.x1, L.x2); L._y0 = Math.min(L.y1, L.y2); L._y1 = Math.max(L.y1, L.y2);
    L._dx = L.x2 - L.x1; L._dy = L.y2 - L.y1;
    for (let cx = Math.floor((L._x0 - R) / CELL); cx <= Math.floor((L._x1 + R) / CELL); cx++)
      for (let cy = Math.floor((L._y0 - R) / CELL); cy <= Math.floor((L._y1 + R) / CELL); cy++) {
        const k = key(cx, cy), a = cells.get(k); if (a) a.push(L); else cells.set(k, [L]);
      }
  }
  // blocking things: nothing here (decorations are the author's business)
  const memo = new Map();
  // What the box touches at grid position (i, j): null = a wall is in it.
  const at = (i, j) => {
    const k = key(i, j);
    let m = memo.get(k);
    if (m !== undefined) return m;
    const x = i * G + OX, y = j * G + OY;
    const s0 = probe.sectorAt(x, y);
    m = null;
    if (s0) {
      const touch = new Set([s0]);
      let ok = true, pads = null;
      for (const L of cells.get(key(Math.floor(x / CELL), Math.floor(y / CELL))) || []) {
        if (x + R <= L._x0 || x - R >= L._x1 || y + R <= L._y0 || y - R >= L._y1) continue;
        // does the box straddle the line (P_BoxOnLineSide)?
        const c = (px, py) => (px - L.x1) * L._dy - (py - L.y1) * L._dx;
        const a = c(x - R, y - R), b = c(x + R, y - R), d = c(x - R, y + R), e = c(x + R, y + R);
        if ((a > 0 && b > 0 && d > 0 && e > 0) || (a < 0 && b < 0 && d < 0 && e < 0)) continue;
        if (!L.fs || !L.bs || (L.flags & 1)) { ok = false; break; }
        touch.add(L.fs); touch.add(L.bs);
        if (TELE.has(L.special)) (pads || (pads = [])).push(L);
      }
      if (ok) {
        let f = -Infinity, c = Infinity, fl = -Infinity, lift = false;
        for (const s of touch) {
          const o = open.get(s);
          f = Math.max(f, o.f); c = Math.min(c, o.c);
          if (o.lo != null) { lift = true; fl = Math.max(fl, o.lo); } else fl = Math.max(fl, o.f);
        }
        m = { x, y, s: s0, f, c, lift, fl: lift ? fl : f, pads };
      }
    }
    memo.set(k, m);
    return m;
  };
  // Can a player at rest at p (its lift up or down) move to q?
  const zs = (p) => p.lift ? [p.f, p.fl] : [p.f];
  const can = (p, q) => {
    for (const z of zs(p)) {
      for (const f of zs(q)) if (q.c - f >= H && q.c - z >= H && f - z <= STEP) return true;
    }
    return false;
  };
  const landings = new Map();                 // tag -> [grid positions]
  const cellOf = (x, y) => [Math.round((x - OX) / G), Math.round((y - OY) / G)];
  for (const t of map.things) if (t.type === 14) {
    const s = probe.sectorAt(t.x, t.y); if (!s || !s.tag) continue;
    const a = landings.get(s.tag); const c = cellOf(t.x, t.y); if (a) a.push(c); else landings.set(s.tag, [c]);
  }
  const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]];
  // Everywhere a player can get to from (x, y).
  const flood = (x, y) => {
    let [i, j] = cellOf(x, y), p = at(i, j);
    if (!p) { out: for (let r = 1; r < 5; r++) for (let a = -r; a <= r; a++) for (let b = -r; b <= r; b++) { p = at(i + a, j + b); if (p) { i += a; j += b; break out; } } }
    const seen = new Map(), q = [];
    if (!p) return seen;
    const add = (a, b, m) => { const k = key(a, b); if (!seen.has(k)) { seen.set(k, [a, b, m]); q.push([a, b, m]); } };
    add(i, j, p);
    while (q.length) {
      const [a, b, m] = q.pop();
      for (const [da, db] of DIRS) { const n = at(a + da, b + db); if (n && can(m, n)) add(a + da, b + db, n); }
      if (m.pads) for (const L of m.pads) for (const [la, lb] of landings.get(L.tag) || []) { const n = at(la, lb); if (n) add(la, lb, n); }
    }
    return seen;
  };
  // Of a flood's positions, those that can get back to where it began.
  const back = (seen) => {
    const first = seen.values().next().value;
    const got = new Map(); if (!first) return got;
    const teleTo = new Map();                 // landing key -> pads that lead there
    for (const [k, v] of seen) if (v[2].pads) for (const L of v[2].pads) for (const [la, lb] of landings.get(L.tag) || []) {
      const kk = key(la, lb); const a = teleTo.get(kk); if (a) a.push(k); else teleTo.set(kk, [k]); }
    const q = [first]; got.set(key(first[0], first[1]), first);
    while (q.length) {
      const [a, b, m] = q.pop();
      for (const [da, db] of DIRS) { const k = key(a + da, b + db); if (got.has(k)) continue; const v = seen.get(k); if (v && can(v[2], m)) { got.set(k, v); q.push(v); } }
      for (const k of teleTo.get(key(a, b)) || []) if (!got.has(k)) { const v = seen.get(k); got.set(k, v); q.push(v); }
    }
    return got;
  };
  const sectorsOf = (set) => { const out = new Set(); for (const v of set.values()) out.add(v[2].s); return out; };
  // Is there anywhere a player can stand ON this sector's floor? (Not in
  // front of a window with half of him over the sill.)
  const roomFor = (s) => {
    const ls = probe.lines.filter(L => L.fs === s || L.bs === s);
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const L of ls) { x0 = Math.min(x0, L._x0); x1 = Math.max(x1, L._x1); y0 = Math.min(y0, L._y0); y1 = Math.max(y1, L._y1); }
    for (let i = Math.floor(x0 / G); i <= x1 / G; i++) for (let j = Math.floor(y0 / G); j <= y1 / G; j++) {
      const m = at(i, j); if (m && m.s === s && m.f === s.floorH && m.c - m.f >= H) return [m.x, m.y];
    }
    return null;
  };
  return { probe, at, can, flood, back, sectorsOf, roomFor, open, cellOf };
}
module.exports = { makeWalker };
