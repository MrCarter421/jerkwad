#!/usr/bin/env node
// ============================================================================
// check-heights.js — the elevation plan (V0.61).
//
// Height is only worth having if you can walk it. This builds levels with
// real relief and asks, of the BUILT map, the questions a player would:
//
//   RELIEF     is there any? (a "rolling" level that came out flat is a bug)
//   STAIRS     every flight climbs one way, in risers a player and a monster
//              can take (<= 24), on treads deep enough to stand on, under
//              enough ceiling, and lands level with the door at each end
//   LIFTS      the platform rests at the top, a switch (62) faces the bottom
//              landing — a use only works from a line's FRONT — and a
//              walk-over line (88) is crossed to board it from the top; the
//              shaft is painted for when the platform is down; and never
//              more than 20 in a level (vanilla moves 30 platforms at once)
//   WINDOWS    you can see through it and nothing can go through it: an
//              opening at least 48 tall, a sill no player can step onto from
//              either side, the gallery reachable, the slot not
//   BOTH WAYS  every room can be reached from the start AND the start can be
//              reached from every room, on foot, with height in the way.
//              Never fewer rooms than the same level built flat.
//   FLAT       with no relief asked for, nothing here exists
//   SKYLINE    a yard with a sky plane far above it (terraces, city block)
//              has a low-sky rim along its walls: no wall, and no face over
//              a door or a neighbour's opening, runs all the way up to it
//
// It reads the map, not the generator's own bookkeeping, wherever it can:
// heightPlan only says WHICH sectors are a flight or a window; what those
// sectors are is read off the lumps.
//
//   node scripts/check-heights.js [numSeeds] [rooms]
//   RELIEF=rolling|steep …   one relief only (default: both)
//   STYLE=mixed|overlap …    the arena's other two styles
//   JERKWAD_ENGINE=<path> …  negative control
// ============================================================================
const G = require('./lib/gen.js');
const E = G.loadEngine();
const SEEDS = +(process.argv[2] || 16), ROOMS = +(process.argv[3] || 16);
const STYLE = process.env.STYLE || 'corridor';
const RELIEFS = process.env.RELIEF ? [process.env.RELIEF] : ['rolling', 'steep'];
const STEP = 24, HEADROOM = 56, EYE = 41;
const DOORS = new Set([1, 26, 27, 28, 31, 32, 33, 34, 117, 118]);
const PLATS = new Set([10, 21, 62, 88, 120, 121, 122, 123]);

const fails = new Map();
const fail = (what, eg) => { const f = fails.get(what) || { n: 0, eg }; f.n++; fails.set(what, f); };

// The walk graph, lifts modelled as lifts: a platform passes every floor
// between its rest and the lowest floor beside it, but from below it has to
// be CALLED, and that takes a 62 line whose front is the floor you are on.
function walkGraph(map) {
  const sec = new Map(map.sectors.map(s => [s.id, s]));
  const sd = new Map(map.sidedefs.map(s => [s.id, s]));
  const closed = (s) => s.ceilH <= s.floorH;
  const fwd = new Map(), rev = new Map();
  const edge = (a, b) => {
    (fwd.get(a) || fwd.set(a, new Set()).get(a)).add(b);
    (rev.get(b) || rev.set(b, new Set()).get(b)).add(a);
  };
  const liftTags = new Set(map.linedefs.filter(l => PLATS.has(l.special) && l.tag).map(l => l.tag));
  const lifts = new Map();
  for (const s of map.sectors) if (s.tag && liftTags.has(s.tag) && !closed(s)) lifts.set(s.id, { low: s.floorH, callers: new Set(), s });
  const two = [];
  for (const l of map.linedefs) {
    if (l.back === -1 || l.back == null) continue;
    const a = sd.get(l.front), b = sd.get(l.back);
    if (!a || !b) continue;
    const A = sec.get(a.sector), B = sec.get(b.sector);
    if (!A || !B || A === B) continue;
    two.push({ l, A, B });
    for (const [me, o] of [[A, B], [B, A]]) { const L = lifts.get(me.id); if (L && o.floorH < L.low) L.low = o.floorH; }
    if (l.special === 62 && l.tag) for (const L of lifts.values()) if (L.s.tag === l.tag) L.callers.add(A.id);
  }
  for (const { l, A, B } of two) {
    if (DOORS.has(l.special)) { edge(A.id, B.id); edge(B.id, A.id); continue; }
    if (l.flags & 1) continue;
    if (lifts.has(A.id) !== lifts.has(B.id)) {
      const Ls = lifts.has(A.id) ? A : B, N = Ls === A ? B : A, L = lifts.get(Ls.id);
      if (closed(N)) continue;
      const h = Math.max(L.low, Math.min(Ls.floorH, N.floorH));        // the platform level with N
      if (Math.min(N.ceilH, Ls.ceilH) - Math.max(N.floorH, h) < HEADROOM) continue;
      if (N.floorH - h <= STEP) edge(Ls.id, N.id);
      if (N.floorH + STEP >= Ls.floorH) edge(N.id, Ls.id);
      else if (h - N.floorH <= STEP && L.callers.has(N.id)) edge(N.id, Ls.id);
      continue;
    }
    if (closed(A) || closed(B)) continue;
    if (Math.min(A.ceilH, B.ceilH) - Math.max(A.floorH, B.floorH) < HEADROOM) continue;
    if (B.floorH - A.floorH <= STEP) edge(A.id, B.id);
    if (A.floorH - B.floorH <= STEP) edge(B.id, A.id);
  }
  const byTag = new Map();
  for (const s of map.sectors) if (s.tag) (byTag.get(s.tag) || byTag.set(s.tag, []).get(s.tag)).push(s.id);
  for (const l of map.linedefs) {
    if (![39, 97, 125, 126].includes(l.special)) continue;
    for (const side of [l.front, l.back]) {
      if (side === -1 || side == null) continue;
      for (const d of byTag.get(l.tag) || []) edge(sd.get(side).sector, d);
    }
  }
  const flood = (st, g) => { const seen = new Set([st]), q = [st]; while (q.length) { const c = q.pop(); for (const n of g.get(c) || []) if (!seen.has(n)) { seen.add(n); q.push(n); } } return seen; };
  return { sec, sd, two, fwd, rev, flood, lifts };
}

// Which sector a point is in, asked of the lines alone: walk east to the
// nearest line and take the side of it that faces back.
function sectorAtPoint(map, x, y) {
  const V = new Map(map.vertices.map(v => [v.id, v])), sd = new Map(map.sidedefs.map(s => [s.id, s]));
  let best = null, bx = Infinity;
  for (const l of map.linedefs) {
    const a = V.get(l.v1), b = V.get(l.v2);
    if (!a || !b || (a.y > y) === (b.y > y)) continue;
    const ix = a.x + (y - a.y) * (b.x - a.x) / (b.y - a.y);
    if (ix <= x || ix >= bx) continue;
    bx = ix;
    // the front is on the right of v1 -> v2
    const right = (b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x) < 0;
    const side = right ? l.front : l.back;
    best = (side === -1 || side == null) ? null : sd.get(side).sector;
  }
  return best;
}

// Rooms the player can walk to and back from. A room is its floor sector
// (heightPlan.rooms[i].outer); a room buried under later rooms has none.
function roomsBothWays(map, W) {
  const p1 = map.things.find(t => t.type === 1);
  const startId = p1 ? sectorAtPoint(map, p1.x + 0.25, p1.y + 0.25) : null;
  if (!startId) return { start: null, ok: [], lost: [], total: 0 };
  const F = W.flood(startId, W.fwd), R = W.flood(startId, W.rev);
  const rooms = map.heightPlan ? map.heightPlan.rooms : [];
  const ok = [], lost = [];
  rooms.forEach((r, i) => {
    if (!W.sec.has(r.outer)) return;
    // the floor itself, or (a room whose floor is all feature) anything it borders
    if (F.has(r.outer) && R.has(r.outer)) ok.push(i); else lost.push(i);
  });
  return { start: startId, F, R, ok, lost, total: ok.length + lost.length };
}

// THE SKYLINE. A yard whose sky plane is far up (the terraces' towers and
// the city block's skyscrapers need the room) must not have WALLS that go
// up there with it: a one-sided wall is as tall as the sector in front of it,
// and 500+ of wall on every side is a canyon with no sky in it. The engine
// puts a low-sky rim along such a room's walls. Counted here, on the lines:
//   toSky    length of one-sided wall standing in front of a sky sector more
//            than TALL_SKY high (a rim is never that tall: the engine stops
//            at 416)
//   lintels  length of line where a door's lintel faces such a sector
//            directly instead of the rim: a chimney of wall over the door
//   faces    the same over a neighbouring room's opening. The one place the
//            engine leaves this on purpose is beside a detailed building
//            that stands right at a seam (its facade names the yard), so
//            this one is judged over the whole run, against the rim's length
const TALL_SKY = 448, RIM_MAX = 416;
const DOOR_SPECIALS = new Set([1, 26, 27, 28, 31, 32, 33, 34, 117, 118]);
function skyline(map) {
  const sec = new Map(map.sectors.map(x => [x.id, x])), sd = new Map(map.sidedefs.map(x => [x.id, x])), V = new Map(map.vertices.map(x => [x.id, x]));
  const out = { tallRooms: 0, rimRooms: 0, toSky: 0, lintels: 0, faces: 0, rimWall: 0, eg: '', egLintel: '', egFace: '' };
  // (lintels and faces are asked of the tall yards' own floors only: a
  // skylight shaft in the middle of some other room is not a yard)
  const rims = new Set(), roomFloor = new Set(), yards = new Set();
  for (const r of (map.heightPlan && map.heightPlan.rooms) || []) {
    if (sec.has(r.outer)) roomFloor.add(r.outer);
    if (r.ceil - r.floor <= TALL_SKY || !sec.has(r.outer)) continue;
    out.tallRooms++; yards.add(r.outer);
    const rim = r.rim != null && sec.get(r.rim);
    if (rim && rim.ceilTex === 'F_SKY1' && rim.floorH === r.floor && rim.ceilH < r.ceil && rim.ceilH - rim.floorH <= RIM_MAX) { out.rimRooms++; rims.add(rim.id); }
  }
  const open = (x) => x.ceilH > x.floorH;
  const tallSky = (x) => x.ceilTex === 'F_SKY1' && x.ceilH - x.floorH > TALL_SKY;
  // door bodies (closed, on a door line) and what stands next to them
  const two = [], body = new Set(), byDoor = new Set();
  for (const l of map.linedefs) {
    if (l.back === -1 || l.back == null) continue;
    const F = sec.get(sd.get(l.front).sector), B = sec.get(sd.get(l.back).sector);
    if (!F || !B) continue;
    two.push([l, F, B]);
    if (DOOR_SPECIALS.has(l.special)) for (const x of [F, B]) if (!open(x)) body.add(x.id);
  }
  for (const [, F, B] of two) { if (body.has(F.id) && open(B)) byDoor.add(B.id); if (body.has(B.id) && open(F)) byDoor.add(F.id); }
  for (const l of map.linedefs) {
    const a = V.get(l.v1), b = V.get(l.v2), F = sec.get(sd.get(l.front).sector);
    if (!a || !b || !F) continue;
    const len = Math.hypot(a.x - b.x, a.y - b.y);
    if (l.back === -1 || l.back == null) {
      if (rims.has(F.id)) out.rimWall += len;
      if (tallSky(F)) { out.toSky += len; out.eg = out.eg || `${F.id} ${F.ceilH - F.floorH} tall at ${a.x},${a.y}`; }
      continue;
    }
    const B = sec.get(sd.get(l.back).sector);
    if (!B) continue;
    for (const [hi, lo] of [[F, B], [B, F]]) {
      if (!yards.has(hi.id) || !tallSky(hi) || lo.ceilTex === 'F_SKY1' || !open(lo) || hi.floorH >= lo.ceilH) continue;
      if (byDoor.has(lo.id)) { out.lintels += len; out.egLintel = out.egLintel || `${hi.id} over ${lo.id}: ${hi.ceilH - lo.ceilH} of wall at ${a.x},${a.y}`; }
      else if (roomFloor.has(lo.id) && lo.ceilH <= hi.floorH + RIM_MAX) { out.faces += len; out.egFace = out.egFace || `${hi.id} over ${lo.id}: ${hi.ceilH - lo.ceilH} of wall at ${a.x},${a.y}`; }
    }
  }
  return out;
}

const stats = {};
for (const relief of RELIEFS) {
  const st = stats[relief] = { levels: 0, range: 0, stairs: 0, lifts: 0, windows: 0, terraced: 0, risers: 0, tight: 0,
    rooms: 0, roomsOk: 0, worse: 0, moved: 0, flatWindows: 0, tallRooms: 0, rimRooms: 0, rimWall: 0, faces: 0, egFace: '' };
  for (let i = 0; i < SEEDS; i++) {
    const seed = 3000 + i * 7919;
    const tag = `seed ${seed} ${relief} ${STYLE}`;
    const mode = i % 2 ? 'sp' : 'arena';
    const b = G.arenaBuild(E, { seed, rooms: ROOMS, enemies: ROOMS * 2, mode, style: STYLE, relief });
    const map = b.map, hp = map.heightPlan;
    if (!hp) { fail('this engine has no elevation plan', tag); continue; }
    if (hp.relief !== relief) fail('the plan is not the relief asked for', `${tag}: ${hp.relief}`);
    st.levels++; st.range += hp.highest - hp.lowest; st.stairs += hp.stairs; st.lifts += hp.lifts;
    st.windows += hp.windows; st.terraced += hp.terraced;
    if (hp.cliffs) fail('a climb that did not fit its corridor (levelled)', `${tag}: ${hp.cliffs}`);
    const W = walkGraph(map), sec = W.sec;
    // PLATFORMS. Vanilla moves 30 at once and quits on the 31st. A switch
    // needs a player; a walk-over line (88) a monster can cross too — so the
    // lifts a level's monsters could set going together must stay well
    // under 30. Read off the lumps: tagged sectors some 88 line starts.
    {
      const walked = new Set(map.linedefs.filter(l => l.special === 88 && l.tag).map(l => l.tag));
      const plats = map.sectors.filter(s => s.tag && walked.has(s.tag)).length;
      st.mostLifts = Math.max(st.mostLifts || 0, plats);
      if (plats > 20) fail('more walk-on lifts in one level than the engine can safely move at once', `${tag}: ${plats}`);
    }
    // every line between two given sectors
    const between = (a, b) => W.two.filter(t => (t.A.id === a && t.B.id === b) || (t.A.id === b && t.B.id === a));
    const frontOf = (t) => W.sd.get(t.l.front).sector;

    // ---- STAIRS and LIFTS, corridor by corridor ----
    for (const c of hp.corridors) {
      const ra = hp.rooms[c.a], rb = hp.rooms[c.b];
      const rise = Math.abs(ra.floor - rb.floor);
      if (!c.pieces) {
        if (rise > STEP) fail('two rooms more than a step apart joined by a level corridor', `${tag}: rooms ${c.a}/${c.b} rise ${rise}`);
        continue;
      }
      const P = c.pieces.map(p => ({ ...p, s: sec.get(p.sec) }));
      if (P.some(p => !p.s)) { fail('a flight with a piece that is not in the map', `${tag}: rooms ${c.a}/${c.b}`); continue; }
      const lo = Math.min(ra.floor, rb.floor), hi = Math.max(ra.floor, rb.floor);
      const ends = [P[0].s.floorH, P[P.length - 1].s.floorH];
      if (Math.min(...ends) !== lo || Math.max(...ends) !== hi) fail('a flight that does not land level with its doors', `${tag}: rooms ${c.a}/${c.b} ends ${ends} rooms ${lo}/${hi}`);
      for (let k = 0; k + 1 < P.length; k++) {
        if (!between(P[k].sec, P[k + 1].sec).length) fail('two pieces of a flight with no line between them', `${tag}: ${P[k].sec}|${P[k + 1].sec}`);
      }
      if (c.climb === 'stairs') {
        const dir = Math.sign(P[P.length - 1].s.floorH - P[0].s.floorH);
        for (let k = 0; k + 1 < P.length; k++) {
          const a = P[k].s, n = P[k + 1].s, r = (n.floorH - a.floorH) * dir;
          st.risers++;
          // the bottom landing is two pieces on one floor since V0.64: a short
          // vestibule under the door's ceiling, then a lobby with headroom
          if (r === 0 && P[k].kind === 'landing' && P[k + 1].kind === 'landing') continue;
          if (r <= 0) fail('a stair that does not climb', `${tag}: ${P[k].sec} ${a.floorH} -> ${n.floorH}`);
          if (r > STEP) fail('a riser taller than a step', `${tag}: ${P[k].sec} -> ${P[k + 1].sec}: ${r}`);
          if (Math.min(a.ceilH, n.ceilH) - Math.max(a.floorH, n.floorH) < HEADROOM) fail('a stair with no headroom', `${tag}: ${P[k].sec} -> ${P[k + 1].sec}`);
        }
        for (const p of P) {
          if (p.kind === 'tread') { if (p.len < 16) fail('a tread too shallow to stand on', `${tag}: ${p.sec} ${p.len}`); if (p.len < 32) st.tight++; }
          else if (p.len < 8) fail('a landing with no depth', `${tag}: ${p.sec} ${p.len}`);
        }
      } else if (c.climb === 'lift') {
        const li = P.findIndex(p => p.kind === 'lift');
        if (li < 1 || li > P.length - 2) { fail('a lift with no landing on one side', tag); continue; }
        const lift = P[li].s, a = P[li - 1].s, n = P[li + 1].s;
        const low = a.floorH < n.floorH ? a : n, high = low === a ? n : a;
        if (!lift.tag) fail('a lift with no tag', `${tag}: ${lift.id}`);
        if (lift.floorH !== high.floorH) fail('a lift that does not rest level with the top', `${tag}: ${lift.id} ${lift.floorH} vs ${high.floorH}`);
        if (lift.ceilH - lift.floorH < HEADROOM) fail('a lift with no headroom at the top', `${tag}: ${lift.id}`);
        if (high.floorH - low.floorH <= STEP) fail('a lift for a climb stairs would do', `${tag}: ${lift.id}`);
        const face = between(low.id, lift.id), board = between(high.id, lift.id);
        const sw = face.filter(t => t.l.special === 62 && t.l.tag === lift.tag);
        if (!sw.length) fail('a lift with no switch at the bottom', `${tag}: ${lift.id}`);
        for (const t of sw) {
          if (frontOf(t) !== low.id) fail('a lift switch that faces the lift, not the landing (cannot be pressed)', `${tag}: ${lift.id}`);
          const fsd = W.sd.get(t.l.front);
          if (!fsd.lower || fsd.lower === '-') fail('a lift with an unpainted face', `${tag}: ${lift.id}`);
        }
        if (!board.some(t => t.l.special === 88 && t.l.tag === lift.tag)) fail('a lift nothing calls from the top', `${tag}: ${lift.id}`);
        // When the platform is DOWN the wall of the top landing is bare above
        // it. Nothing at rest shows that — the two floors are level — so the
        // texture has to be there for where the lift goes, not where it is.
        for (const t of board) {
          const mine = W.sd.get(t.l.front).sector === lift.id ? W.sd.get(t.l.front) : W.sd.get(t.l.back);
          if (!mine.lower || mine.lower === '-') fail('a lift shaft with a hole in it once the platform is down', `${tag}: ${lift.id}`);
        }
        // and the trip must fit: the low landing's ceiling is what the rider
        // comes out under
        if (low.ceilH - low.floorH < HEADROOM) fail('a lift that lets you off under a ceiling too low to stand', `${tag}: ${lift.id}`);
        if (face.some(t => t.l.flags & 1) || board.some(t => t.l.flags & 1)) fail('a lift behind an impassable line', `${tag}: ${lift.id}`);
      }
    }

    // ---- BOTH WAYS ----
    const rb = roomsBothWays(map, W);
    if (!rb.start) { fail('no start to walk from', tag); continue; }
    st.rooms += rb.total; st.roomsOk += rb.ok.length;
    // the same level built flat: height must never cost a room
    // (the same ROOMS, that is: since V0.64 a steep layout deals landscapes and
    // a flat one does not, so the same seed is no longer the same plan)
    const sameRooms = () => {
      const connections = b.lvl.connections.filter(c => c.kind !== 'window');
      const m = E.generateShapeShifterMap(b.lvl.rooms, connections, b.things.filter(t => t.type === 1 || t.type === 32000), { seed });
      return { map: m, lvl: { rooms: b.lvl.rooms, connections } };
    };
    const fb = relief === 'steep' ? sameRooms() : G.arenaBuild(E, { seed, rooms: ROOMS, enemies: ROOMS * 2, mode, style: STYLE, relief: 'flat' });
    const fr = roomsBothWays(fb.map, walkGraph(fb.map));
    if (STYLE === 'corridor' && rb.lost.length) fail('a room that cannot be walked to and back from', `${tag}: rooms ${rb.lost.join(',')}`);
    if (rb.ok.length < fr.ok.length) { st.worse++; fail('height cut off a room the flat level reaches', `${tag}: ${rb.ok.length} vs ${fr.ok.length} flat`); }
    // ...and the plan view is the same level: same rooms, same doors
    const pairs = (m) => m.heightPlan.corridors.map(c => Math.min(c.a, c.b) + '-' + Math.max(c.a, c.b)).sort().join(' ');
    if (pairs(map) !== pairs(fb.map)) st.moved++;
    if (fb.map.heightPlan.stairs || fb.map.heightPlan.lifts || fb.map.heightPlan.windows || fb.map.heightPlan.relief !== 'flat') {
      fail('a flat level with height in it', `${tag}: ${JSON.stringify({ s: fb.map.heightPlan.stairs, l: fb.map.heightPlan.lifts, w: fb.map.heightPlan.windows })}`);
    }
    if (fb.lvl.connections.some(c => c.kind === 'window')) fail('a flat level that was asked for windows', tag);

    // ---- THE SKYLINE (on the level with relief, and on the flat one) ----
    for (const [m, which] of [[map, tag], [fb.map, tag + ' (built flat)']]) {
      const sk = skyline(m);
      if (m === map) { st.tallRooms += sk.tallRooms; st.rimRooms += sk.rimRooms; }
      st.rimWall += sk.rimWall; st.faces += sk.faces; if (sk.egFace && !st.egFace) st.egFace = which + ': ' + sk.egFace;
      if (sk.toSky > 0) fail('a wall that runs all the way up to a tall sky (no sky rim)', `${which}: ${Math.round(sk.toSky)} of wall, ${sk.eg}`);
      if (sk.lintels > 0) fail('a door lintel that faces a tall sky: a chimney of wall over the door', `${which}: ${Math.round(sk.lintels)} of line, ${sk.egLintel}`);
    }

    // ---- WINDOWS ----
    for (const w of hp.windowLinks) {
      const bay = sec.get(w.bay), slot = sec.get(w.slot);
      const U = hp.rooms[w.from], V = hp.rooms[w.to];
      const wt = `${tag}: window ${w.from}->${w.to}`;
      if (!bay || !slot) { fail('a window whose sectors are not in the map', wt); continue; }
      if (bay.floorH !== U.floor) fail('a gallery that is not level with its room', `${wt}: ${bay.floorH} vs ${U.floor}`);
      if (bay.ceilH - bay.floorH < HEADROOM) fail('a gallery too low to stand in', wt);
      if (slot.ceilH - slot.floorH < 48) fail('a window opening under 48 tall', `${wt}: ${slot.ceilH - slot.floorH}`);
      if (slot.floorH - bay.floorH <= STEP) fail('a window sill you can step onto from the gallery', `${wt}: sill ${slot.floorH - bay.floorH}`);
      if (bay.floorH + EYE <= slot.floorH) fail('a window sill above the eye', wt);
      if (slot.ceilH <= bay.floorH + EYE) fail('a window lintel below the eye', wt);
      const toBay = between(w.bay, w.slot);
      const others = W.two.filter(t => (t.A.id === w.slot) !== (t.B.id === w.slot) && t.A.id !== w.bay && t.B.id !== w.bay);
      if (!toBay.length) fail('a window with no opening on the gallery side', wt);
      if (!others.length) { fail('a window that looks at a wall (never opened into the far room)', wt); continue; }
      for (const t of others) {
        const far = t.A.id === w.slot ? t.B : t.A;
        if (slot.floorH - far.floorH <= STEP) fail('a window sill you can step onto from the room below', `${wt}: ${slot.floorH - far.floorH}`);
        if (Math.min(slot.ceilH, far.ceilH) - Math.max(slot.floorH, far.floorH) < 48) fail('a window with the far room\'s ceiling across it', wt);
        const sdFar = W.sd.get(W.sd.get(t.l.front).sector === far.id ? t.l.front : t.l.back);
        if (!sdFar.lower || sdFar.lower === '-') fail('a window with no wall painted under it', wt);
      }
      for (const t of toBay.concat(others)) {
        if (t.l.flags & 1) fail('a window behind an impassable line (the walk check reads it as a broken wall)', wt);
        if (!(t.l.flags & 2)) fail('a window a monster can fly through', wt);
        const fsd = W.sd.get(t.l.front), bsd = W.sd.get(t.l.back);
        for (const s of [fsd, bsd]) if (s.middle && s.middle !== '-') fail('a window with a pane of wall texture in it', wt);
      }
      if (rb.F.has(U.outer) && !rb.F.has(w.bay)) fail('a gallery nobody can walk into', wt);
      if (rb.F.has(w.slot)) fail('a window you can stand in', wt);
    }
  }
}

// ---- the whole run ----
for (const relief of RELIEFS) {
  const st = stats[relief]; if (!st.levels) continue;
  const mean = st.range / st.levels;
  console.log(`  ${relief.padEnd(8)} ${STYLE}: ${st.levels} levels x ${ROOMS} rooms · floors span ${mean.toFixed(0)} on average · ` +
    `${st.stairs} stairs (${st.risers} risers, ${st.tight} tight treads) · ${st.lifts} lifts (most in a level ${st.mostLifts || 0}) · ${st.windows} windows · ` +
    `${st.terraced} terraced rooms · sky rims ${st.rimRooms}/${st.tallRooms} tall yards (${Math.round(st.faces)} of tall face left) · rooms both ways ${st.roomsOk}/${st.rooms}` + (st.moved ? ` · ${st.moved} level(s) whose doors moved` : ''));
  // (an overlapped level has only its terraces: one step a room, by design)
  const want = STYLE === 'overlap' ? (relief === 'steep' ? 64 : 32) : (relief === 'steep' ? 96 : 40);
  if (ROOMS >= 8 && mean < want) fail('levels with no relief to speak of', `${relief}: mean span ${mean.toFixed(0)}, want ${want}`);
  if (STYLE !== 'overlap' && !st.stairs) fail('no stairs anywhere', relief);
  if (STYLE === 'corridor' && relief === 'steep' && SEEDS >= 8 && !st.lifts) fail('a steep run with no lift', relief);
  if (STYLE !== 'overlap' && SEEDS >= 8 && !st.windows) fail('no windows anywhere', relief);
  if (STYLE !== 'corridor' && !st.terraced) fail('overlapped rooms that never step', relief);
  if (st.moved > st.levels * 0.25) fail('relief keeps moving the doors (the plan view should not depend on it)', `${relief}: ${st.moved}/${st.levels}`);
  if (st.tallRooms && st.rimRooms < st.tallRooms) fail('a tall yard without a sky rim', `${relief}: ${st.rimRooms} of ${st.tallRooms}`);
  if (st.faces > st.rimWall * 0.02) fail('tall faces of wall over neighbouring rooms\' openings', `${relief}: ${Math.round(st.faces)} against ${Math.round(st.rimWall)} of rim wall, ${st.egFace}`);
  if (SEEDS >= 8 && ROOMS >= 14 && !st.tallRooms) fail('no tall yard in the whole run (the skyline check saw nothing)', relief);
}
if (fails.size) {
  console.log('');
  for (const [what, f] of [...fails].sort((a, b) => b[1].n - a[1].n)) console.log(`  ${String(f.n).padStart(4)}  ${what}   e.g. ${f.eg}`);
  console.log('\nFAIL');
  process.exit(1);
}
console.log('\nOK — stairs climb, lifts can be called, windows are for looking, tall yards show their sky, and every room is reachable both ways');
