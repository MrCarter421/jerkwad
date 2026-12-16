#!/usr/bin/env node
// ============================================================================
// Design validator — does the DIRECTOR keep its promises?
//
// The geometry validators ask whether a level is well-formed. This one asks
// whether it is fair and finishable, on the built map, with its own
// independent geometry and walk code (it shares no logic with the engine's
// director, only the Doom facts):
//
//   A. STANDING   every monster, pickup and start is in open floor with
//                 headroom, with no wall or solid block inside its radius
//   B. SPACING    no two solid things overlap (they would spawn stuck)
//   C. REACH      every pickup can be reached from P1, and the level can
//                 still be finished from where it lies
//   D. KEYS       played key by key from the start: every key door opens and
//                 the exit can be used; key doors carry key-colour trim
//   E. SKILL      monsters on skills 1-2 / 3 / 4-5 come out 60% / 100% / 140%
//                 of the dial, and the skill-3 count IS the dial
//   F. ECONOMY    ammo (in damage) covers the monsters' health, without
//                 burying the level in it; no more than one soulsphere / BFG
//   G. START      the single-player start room has no monsters in it
//   H. ARENA      ten deathmatch starts, apart, clear of everything, a
//                 shotgun by each, all mutually reachable; co-op starts
//                 together; no backpacks, no key doors
//
//   node scripts/check-design.js [seedsPerCase]
//   JERKWAD_ENGINE=<path> …   negative control (a pre-director engine fails)
// ============================================================================
const G = require('./lib/gen.js');
const E = G.loadEngine();
const N = +(process.argv[2] || 6);

const MON = { 3004: [20, 20, 56], 9: [30, 20, 56], 3001: [60, 20, 56], 65: [70, 20, 56], 3002: [150, 30, 56],
  58: [150, 30, 56], 3006: [100, 16, 56], 3005: [400, 31, 56], 69: [500, 24, 64], 66: [300, 20, 56],
  3003: [1000, 24, 64], 67: [600, 48, 64], 68: [500, 64, 64], 71: [400, 31, 56], 64: [700, 20, 56],
  16: [4000, 40, 110], 7: [3000, 128, 100], 84: [50, 20, 56] };            // hp, radius, height
const FLY = new Set([3006, 3005, 71]);
// damage one pickup is worth (ammo units x ~70% of textbook damage per unit)
const AMMO = { 2007: 10 * 7, 2048: 50 * 7, 2008: 4 * 50, 2049: 20 * 50, 2010: 140, 2046: 5 * 140,
  2047: 20 * 15, 17: 100 * 15, 2001: 8 * 50, 82: 8 * 50, 2002: 20 * 7, 2003: 2 * 140, 2004: 40 * 15, 2006: 40 * 15 };
const PICKUPS = new Set([2001, 82, 2002, 2003, 2004, 2005, 2006, 2007, 2048, 2008, 2049, 2010, 2046, 2047, 17, 8,
  2011, 2012, 2013, 2014, 2015, 2018, 2019, 83, 2022, 2023, 2024, 2025, 2026, 2045, 5, 6, 13, 38, 39, 40]);
const KEYS = { 5: 'blue', 40: 'blue', 6: 'yellow', 39: 'yellow', 13: 'red', 38: 'red' };
const KEYDOOR = { 26: 'blue', 32: 'blue', 27: 'yellow', 34: 'yellow', 28: 'red', 33: 'red' };
const KEYTEX = { blue: 'DOORBLU', yellow: 'DOORYEL', red: 'DOORRED' };
const DOORS = new Set([1, 31, 117, 118]);
const LIFTS = new Set([10, 21, 62, 88, 120, 121, 122, 123]);
const DAMAGE = new Set([4, 5, 7, 11, 16]);
const isStart = (t) => (t.type >= 1 && t.type <= 4) || t.type === 11;

function model(map) {
  const sec = new Map(map.sectors.map(s => [s.id, s]));
  const sd = new Map(map.sidedefs.map(s => [s.id, s]));
  const v = new Map(map.vertices.map(x => [x.id, x]));
  const lines = [];
  for (const l of map.linedefs) {
    const a = v.get(l.v1), b = v.get(l.v2); if (!a || !b) continue;
    const f = l.front === -1 || l.front == null ? null : sd.get(l.front);
    const k = l.back === -1 || l.back == null ? null : sd.get(l.back);
    lines.push({ a, b, l, f, k, A: f ? sec.get(f.sector) : null, B: k ? sec.get(k.sector) : null });
  }
  const loops = E.buildSectorLoops(map);
  // Which sector a point is in: by the sector loops, and where those have
  // nothing to say, by what the nearest wall to the west AND the nearest to
  // the east both say is there. (Overlapping rooms can leave one sector whose
  // loop does not close — a known open issue — and everything standing in
  // it would otherwise read as "in the void". A point really outside the
  // map faces the back of a one-sided wall and still comes out null.)
  const ray = (x, y, dir) => {
    let best = Infinity, hit = null;
    for (const s of lines) {
      if ((s.a.y > y) === (s.b.y > y)) continue;
      const xi = s.a.x + (y - s.a.y) * (s.b.x - s.a.x) / (s.b.y - s.a.y);
      const d = (xi - x) * dir;
      if (d > 1e-6 && d < best) { best = d; hit = s; }
    }
    if (!hit) return null;
    const down = hit.b.y < hit.a.y;                // front = right of a->b
    return dir > 0 ? (down ? hit.A : hit.B) : (down ? hit.B : hit.A);
  };
  const at = (x, y) => {
    const id = E.sectorAt(map, loops, x, y);
    if (id != null) return sec.get(id);
    const w = ray(x, y + 0.37, -1), e = ray(x, y + 0.37, 1);
    return w && w === e ? w : null;
  };
  // lines whose segment crosses the box (x±r, y±r)
  const touching = (x, y, r) => lines.filter(({ a, b }) => {
    const x0 = x - r, x1 = x + r, y0 = y - r, y1 = y + r;
    if (Math.max(a.x, b.x) <= x0 || Math.min(a.x, b.x) >= x1 || Math.max(a.y, b.y) <= y0 || Math.min(a.y, b.y) >= y1) return false;
    const dx = b.x - a.x, dy = b.y - a.y;
    let pos = 0, neg = 0;
    for (const [px, py] of [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]) {
      const c = dx * (py - a.y) - dy * (px - a.x); if (c > 0) pos++; else if (c < 0) neg++;
    }
    return !(pos === 4 || neg === 4);
  });
  // directed walk graph; key doors labelled
  const liftTags = new Set(map.linedefs.filter(l => LIFTS.has(l.special) && l.tag).map(l => l.tag));
  const isLift = (s) => !!(s.tag && liftTags.has(s.tag));
  const fwd = new Map(), rev = new Map();
  const edge = (a, b, key) => {
    (fwd.get(a) || fwd.set(a, []).get(a)).push({ to: b, key });
    (rev.get(b) || rev.set(b, []).get(b)).push({ to: a, key });
  };
  const lockColours = new Set();
  for (const { l, A, B } of lines) {
    if (!A || !B || A === B) continue;
    if (KEYDOOR[l.special]) { lockColours.add(KEYDOOR[l.special]); edge(A, B, KEYDOOR[l.special]); edge(B, A, KEYDOOR[l.special]); continue; }
    if (DOORS.has(l.special)) { edge(A, B, null); edge(B, A, null); continue; }
    if (l.flags & 1) continue;
    if (A.ceilH <= A.floorH || B.ceilH <= B.floorH) continue;
    if (isLift(A) || isLift(B)) { edge(A, B, null); edge(B, A, null); continue; }
    if (Math.min(A.ceilH, B.ceilH) - Math.max(A.floorH, B.floorH) < 56) continue;
    if (B.floorH - A.floorH <= 24) edge(A, B, null);
    if (A.floorH - B.floorH <= 24) edge(B, A, null);
  }
  const byTag = new Map();
  for (const s of map.sectors) if (s.tag) (byTag.get(s.tag) || byTag.set(s.tag, []).get(s.tag)).push(s);
  for (const { l, A, B } of lines) {
    if (l.special !== 39 && l.special !== 97) continue;
    for (const from of [A, B]) if (from) for (const d of byTag.get(l.tag) || []) edge(from, d, null);
  }
  const flood = (start, g, keys) => {
    const seen = new Set(); if (!start) return seen;
    seen.add(start); const q = [start];
    while (q.length) {
      const c = q.pop();
      for (const e of g.get(c) || []) { if (e.key && keys && !keys.has(e.key)) continue; if (!seen.has(e.to)) { seen.add(e.to); q.push(e.to); } }
    }
    return seen;
  };
  return { lines, at, touching, fwd, rev, flood, lockColours };
}

function check(built, cfg) {
  const { map, lvl, report } = built;
  const bad = [];
  const fail = (code, msg) => bad.push(code + ' ' + msg);
  const M = model(map);
  const things = map.things;
  const p1 = things.find(t => t.type === 1);
  if (!p1) { fail('A', 'no P1 start'); return { bad, stats: {} }; }
  const home = M.at(p1.x, p1.y);
  const exits = M.lines.filter(x => x.l.special === 11).map(x => x.A).filter(Boolean);
  const F = M.flood(home, M.fwd, null);
  const canFinish = new Set();
  for (const es of exits) if (F.has(es)) for (const s of M.flood(es, M.rev, null)) canFinish.add(s);
  if (!canFinish.size) for (const s of M.flood(home, M.rev, null)) canFinish.add(s);

  // A. standing  +  C. reach
  for (const t of things) {
    const mon = MON[t.type];
    const solid = mon || isStart(t);
    if (!solid && !PICKUPS.has(t.type)) continue;
    const r = mon ? mon[1] : isStart(t) ? 16 : 16, h = mon ? mon[2] : isStart(t) ? 56 : 16;
    const s = M.at(t.x, t.y);
    const tag = 'type ' + t.type + ' @ ' + t.x + ',' + t.y;
    if (!s) { fail('A', tag + ' is in the void'); continue; }
    if (s.ceilH - s.floorH < h) { fail('A', tag + ' has ' + (s.ceilH - s.floorH) + ' headroom, needs ' + h); continue; }
    for (const x of M.touching(t.x, t.y, r)) {
      if (!x.A || !x.B) { fail('A', tag + ' has a wall inside its radius'); break; }
      if (x.A.ceilH <= x.A.floorH || x.B.ceilH <= x.B.floorH) { fail('A', tag + ' has a solid block inside its radius'); break; }
      if (solid && Math.min(x.A.ceilH, x.B.ceilH) - Math.max(x.A.floorH, x.B.floorH) < h) { fail('A', tag + ' straddles a gap too low for it'); break; }
      if (solid && Math.abs(x.A.floorH - x.B.floorH) > 24) { fail('A', tag + ' straddles a ledge it cannot step'); break; }
    }
    if (!mon && DAMAGE.has(s.special)) fail('A', tag + ' sits on a damaging floor');
    if (!mon || !FLY.has(t.type)) {
      if (!mon && !F.has(s)) fail('C', tag + ' cannot be reached from the start');
      else if (!mon && !canFinish.has(s)) fail('C', tag + ' is somewhere the level cannot be finished from');
    }
  }
  // B. spacing
  const solids = things.filter(t => MON[t.type] || isStart(t)).map(t => ({ t, r: MON[t.type] ? MON[t.type][1] : 16 }));
  for (let i = 0; i < solids.length; i++) for (let j = i + 1; j < solids.length; j++) {
    const a = solids[i], b = solids[j], d = a.r + b.r;
    if (Math.abs(a.t.x - b.t.x) < d && Math.abs(a.t.y - b.t.y) < d) fail('B', 'types ' + a.t.type + ' and ' + b.t.type + ' overlap at ' + a.t.x + ',' + a.t.y);
  }
  // D. keys
  const keys = new Set();
  let KF = M.flood(home, M.fwd, keys);
  for (let g = 0; g < 4; g++) {
    let grew = false;
    for (const t of things) { const c = KEYS[t.type]; if (!c || keys.has(c)) continue; const s = M.at(t.x, t.y); if (s && KF.has(s)) { keys.add(c); grew = true; } }
    if (!grew) break; KF = M.flood(home, M.fwd, keys);
  }
  for (const c of M.lockColours) if (!keys.has(c)) fail('D', 'the ' + c + ' key cannot be obtained');
  const exitOK = !exits.length || exits.some(es => KF.has(es));
  if (!exitOK) fail('D', 'the exit cannot be reached by playing the keys in order');
  // Every lock has to be worth its key: take any one colour away and the
  // exit must be out of reach. (A level with no locks at all is allowed —
  // the engine removes a lock it cannot make work — but see the summary.)
  let gating = 0;
  if (M.lockColours.size && exits.length) {
    gating = 1;
    for (const c of M.lockColours) {
      const ks = new Set(M.lockColours); ks.delete(c);
      const F2 = M.flood(home, M.fwd, ks);
      if (exits.some(es => F2.has(es))) { fail('D', 'the ' + c + ' door can be walked around'); gating = 0; }
    }
  }
  for (const x of M.lines) {
    const c = KEYDOOR[x.l.special]; if (!c) continue;
    const body = x.A && x.A.ceilH <= x.A.floorH ? x.A : x.B;
    const tracks = M.lines.filter(y => (!y.A || !y.B) && (y.A === body || y.B === body));
    if (!tracks.length || tracks.some(y => (y.f || y.k).middle !== KEYTEX[c])) { fail('D', 'a ' + c + ' door is missing its ' + KEYTEX[c] + ' trim'); break; }
  }
  // E. skill
  const mons = things.filter(t => MON[t.type]);
  const easy = mons.filter(t => t.flags & 1).length, med = mons.filter(t => t.flags & 2).length, hard = mons.filter(t => t.flags & 4).length;
  const shortfall = report && report.notes && report.notes.some(n => /room for only/.test(n));
  if (cfg.mode === 'sp' && cfg.enemies >= 14 && !shortfall) {
    if (med !== cfg.enemies) fail('E', 'skill-3 monsters ' + med + ', dial says ' + cfg.enemies);
    if (Math.abs(easy / med - 0.6) > 0.06) fail('E', 'easy share ' + (easy / med).toFixed(2) + ', want 0.60');
    if (Math.abs(hard / med - 1.4) > 0.06) fail('E', 'hard share ' + (hard / med).toFixed(2) + ', want 1.40');
  }
  // F. economy
  const hp = mons.reduce((a, t) => a + MON[t.type][0], 0);
  let dmg = cfg.mode === 'sp' ? 50 * 7 : 0;
  for (const t of things) if (AMMO[t.type]) dmg += AMMO[t.type];
  // What the dead drop is ammunition too (a clip, a shotgun, a chaingun, at
  // the half load a dropped item gives) — counted at half again, since not
  // every drop is picked up. A room of shotgun guys pays for itself.
  const DROPS = { 3004: 5 * 7, 9: 4 * 50, 65: 10 * 7 };
  for (const t of mons) if (DROPS[t.type]) dmg += DROPS[t.type] * 0.5;
  const ratio = hp ? dmg / hp : 0;
  if (cfg.mode === 'sp' && hp >= 1500 && !shortfall) {
    if (ratio < 1.05) fail('F', 'ammo covers only ' + ratio.toFixed(2) + 'x the monsters\' health');
    if (ratio > 2.6) fail('F', 'ammo is ' + ratio.toFixed(2) + 'x the monsters\' health — a giveaway');
  }
  const count = (ty) => things.filter(t => t.type === ty).length;
  if (count(2013) > 1) fail('F', count(2013) + ' soulspheres (one at most)');
  if (count(2006) > 1) fail('F', count(2006) + ' BFGs (one at most)');
  if (cfg.mode === 'sp' && mons.length && !count(2001)) fail('F', 'monsters but no shotgun');
  // G. start room
  if (cfg.mode === 'sp') {
    const room = lvl.rooms.reduce((b, r) => Math.hypot(r.cx - p1.x, r.cy - p1.y) < Math.hypot(b.cx - p1.x, b.cy - p1.y) ? r : b);
    const half = (room.type === 'square' ? Math.min(room.w, room.h) : room.r * 1.6) / 2;
    const inRoom = mons.filter(t => Math.abs(t.x - room.cx) < half - 32 && Math.abs(t.y - room.cy) < half - 32 && (t.flags & 8) === 0);
    const fusedHere = lvl.rooms.some(o => o !== room && Math.hypot(o.cx - room.cx, o.cy - room.cy) < half * 2);
    if (inRoom.length && !fusedHere) fail('G', inRoom.length + ' monsters in the start room');
    // Overlapping rooms are one space, so the room test alone is not enough:
    // nothing may stand within 320 of the start, whichever room it is "in".
    const close = mons.filter(t => Math.hypot(t.x - p1.x, t.y - p1.y) < 320);
    if (close.length) fail('G', close.length + ' monsters within 320 of the start');
  }
  // H. arena
  let dmMin = Infinity;
  if (cfg.mode === 'arena') {
    const dm = things.filter(t => t.type === 11);
    if (dm.length < 4) fail('H', 'only ' + dm.length + ' deathmatch starts (the engine needs 4)');
    if (cfg.rooms >= 10 && dm.length !== 10) fail('H', dm.length + ' deathmatch starts, want 10');
    for (let i = 0; i < dm.length; i++) for (let j = i + 1; j < dm.length; j++) dmMin = Math.min(dmMin, Math.hypot(dm[i].x - dm[j].x, dm[i].y - dm[j].y));
    if (dm.length > 1 && dmMin < 256) fail('H', 'two deathmatch starts only ' + Math.round(dmMin) + ' apart');
    const R = M.flood(home, M.rev, null);
    for (const d of dm) {
      const s = M.at(d.x, d.y);
      if (!s || !F.has(s) || !R.has(s)) fail('H', 'deathmatch start @ ' + d.x + ',' + d.y + ' is cut off from the others');
      if (!things.some(t => t.type === 2001 && Math.hypot(t.x - d.x, t.y - d.y) <= 256)) fail('H', 'no shotgun near the start @ ' + d.x + ',' + d.y);
      const on = things.find(t => t !== d && !isStart(t) && Math.abs(t.x - d.x) < 40 && Math.abs(t.y - d.y) < 40);
      if (on) fail('H', 'type ' + on.type + ' sits on the start @ ' + d.x + ',' + d.y + ' (telefrag)');
    }
    for (let p = 2; p <= 4; p++) {
      const t = things.find(x => x.type === p);
      if (!t) fail('H', 'no player ' + p + ' start');
      else if (Math.hypot(t.x - p1.x, t.y - p1.y) > 400) fail('H', 'player ' + p + ' starts ' + Math.round(Math.hypot(t.x - p1.x, t.y - p1.y)) + ' from player 1');
    }
    if (count(8)) fail('H', 'a backpack in an arena');
    if (M.lockColours.size) fail('H', 'key doors in an arena');
  }
  return { bad, stats: { easy, med, hard, ratio, locks: M.lockColours.size, gating, deaf: mons.filter(t => t.flags & 8).length,
    mons: mons.length, dmMin } };
}

const CASES = [
  { name: 'single player, 14 rooms, medium',       mode: 'sp',    rooms: 14, enemies: 42, difficulty: 'medium', fuse: 0 },
  { name: 'single player, 40 rooms, hard',         mode: 'sp',    rooms: 40, enemies: 98, difficulty: 'hard', fuse: 0 },
  { name: 'single player, 24 rooms, 45% overlap',  mode: 'sp',    rooms: 24, enemies: 56, difficulty: 'nightmare', fuse: 0.45 },
  { name: 'arena, 14 rooms',                       mode: 'arena', rooms: 14, enemies: 30, difficulty: 'medium', fuse: 0 },
  { name: 'arena, 60 rooms',                       mode: 'arena', rooms: 60, enemies: 70, difficulty: 'hard', fuse: 0 },
];
let failures = 0;
const sample = [];
for (const c of CASES) {
  let levelsBad = 0, nBad = 0, locks = 0, gating = 0, deaf = 0, mons = 0, rsum = 0, rn = 0, dmMin = Infinity;
  for (let i = 0; i < N; i++) {
    const seed = 1 + i * 7919;
    const built = G.arenaBuild(E, { seed, rooms: c.rooms, enemies: c.enemies, difficulty: c.difficulty, fuse: c.fuse, mode: c.mode });
    const r = check(built, c);
    if (r.bad.length) { levelsBad++; nBad += r.bad.length; for (const b of r.bad.slice(0, 3)) if (sample.length < 14) sample.push('[' + c.name + ' seed ' + seed + '] ' + b); }
    const s = r.stats;
    locks += s.locks || 0; gating += s.gating || 0; deaf += s.deaf || 0; mons += s.mons || 0;
    if (s.ratio) { rsum += s.ratio; rn++; }
    if (s.dmMin < dmMin) dmMin = s.dmMin;
  }
  let line = (levelsBad ? 'FAIL ' : 'ok   ') + c.name.padEnd(40) + ' bad ' + nBad;
  if (c.mode === 'sp') {
    line += '  | key doors ' + locks + ' (levels gated by them ' + gating + '/' + N + ')  ammo ' + (rn ? (rsum / rn).toFixed(2) : '-') +
      'x  ambushers ' + (mons ? Math.round(100 * deaf / mons) : 0) + '%';
    // The feature has to EXIST, not merely not break: corridor-only levels of
    // this size always have a path long enough to lock.
    // The lock quota is a promise about corridor levels: an overlapped level
    // (c.fuse, or STYLE=mixed|overlap) has few or no doors to lock.
    if (!c.fuse && !process.env.STYLE && E.etherBuildLevel && locks === 0) { line += '  << no key doors at all'; levelsBad++; }
    if (!c.fuse && !process.env.STYLE && E.etherBuildLevel && gating < Math.ceil(N * 0.8)) { line += '  << too few levels kept a working lock'; levelsBad++; }
    if (c.difficulty !== 'easy' && E.etherBuildLevel && deaf === 0) { line += '  << no ambushers'; levelsBad++; }
  } else line += '  | closest pair of deathmatch starts ' + (isFinite(dmMin) ? Math.round(dmMin) : '-');
  console.log(line);
  failures += levelsBad;
}
if (sample.length) { console.log('\n*** WHAT WENT WRONG ***'); for (const s of sample) console.log('   ' + s); }
console.log(failures ? '\nFAIL' : '\nOK — every thing stands, every pickup is reachable, every lock has its key, the numbers add up');
process.exit(failures ? 1 : 0);
