// ============================================================================
// What Doom's renderer does with a sky, asked of a built map (V0.65).
//
// Doom has no sky box. "Sky" is a ceiling flat, F_SKY1, and the renderer
// treats it in three ways that decide what an outdoor place looks like:
//   1. a one-sided wall is as tall as the sector in front of it, sky or not
//   2. between two sky ceilings no upper wall is drawn (R_StoreWallRange:
//      worldtop = worldhigh), whatever the difference in height
//   3. EVERYTHING above a sky sector's ceiling height is painted with sky,
//      from the line where that sector ends, and nothing behind that line can
//      show there any more. It is not transparent: it is wallpaper. So a low
//      sky sector in front of something taller cuts the top off it, and the
//      higher the eye the lower the cut — from a tower it comes down across
//      whole rooms.
// (3) between two skies happens only when the line marks its ceiling, that is
// when their light differs. The rays below follow the engine's own order.
// ============================================================================
const SKY = 'F_SKY1';

function readMap(map) {
  const V = new Map(map.vertices.map(v => [v.id, v])), sd = new Map(map.sidedefs.map(s => [s.id, s])), sec = new Map(map.sectors.map(s => [s.id, s]));
  const lines = [];
  for (const l of map.linedefs) {
    const a = V.get(l.v1), b = V.get(l.v2), f = sd.get(l.front), k = l.back === -1 || l.back == null ? null : sd.get(l.back);
    if (!a || !b || !f) continue;
    lines.push({ id: l.id, l, x1: a.x, y1: a.y, x2: b.x, y2: b.y, v1: l.v1, v2: l.v2, F: sec.get(f.sector), B: k ? sec.get(k.sector) : null, fs: f, bs: k, len: Math.hypot(a.x - b.x, a.y - b.y) });
  }
  return { lines, sec };
}
const isSky = (s) => s.ceilTex === SKY && s.ceilH > s.floorH;

// OPEN AREAS: sky sectors joined line to line. What stands in a yard (a solid
// block under the yard's sky: floor = roof, still a sky ceiling) belongs to it.
function openAreas(R) {
  const lead = new Map(), find = (s) => { while (lead.get(s) !== s) { lead.set(s, lead.get(lead.get(s))); s = lead.get(s); } return s; };
  const skyish = (s) => s && s.ceilTex === SKY;
  for (const s of R.sec.values()) if (skyish(s)) lead.set(s, s);
  for (const L of R.lines) if (L.B && skyish(L.F) && skyish(L.B)) { const a = find(L.F), b = find(L.B); if (a !== b) lead.set(a, b); }
  return (s) => (lead.has(s) ? find(s) : null);
}

// WALL TOPS: every stretch of wall whose top edge stands against the sky.
//   one-sided, sky in front                       top = that sky's height
//   two-sided, sky one side, a lower roof beyond  top = the sky's height
// { L, S (the sky sector), top }
function wallTops(R) {
  const out = [];
  for (const L of R.lines) {
    if (!L.B) { if (isSky(L.F)) out.push({ L, S: L.F, top: L.F.ceilH }); continue; }
    for (const [a, b] of [[L.F, L.B], [L.B, L.F]])
      if (isSky(a) && b.ceilTex !== SKY && b.ceilH < a.ceilH) out.push({ L, S: a, top: a.ceilH });
  }
  return out;
}

// Rays. A caster over a uniform grid of line references.
function makeEye(R) {
  const C = 128, cells = new Map(), key = (i, j) => i * 65537 + j;
  for (const L of R.lines) {
    const i0 = Math.floor(Math.min(L.x1, L.x2) / C), i1 = Math.floor(Math.max(L.x1, L.x2) / C), j0 = Math.floor(Math.min(L.y1, L.y2) / C), j1 = Math.floor(Math.max(L.y1, L.y2) / C);
    for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) { const k = key(i, j), a = cells.get(k); if (a) a.push(L); else cells.set(k, [L]); }
  }
  // Calls visit(d, near, far, L) for each line crossed, nearest first; stop on true.
  function cast(x, y, ang, visit, max = 6000) {
    const dx = Math.cos(ang), dy = Math.sin(ang);
    let i = Math.floor(x / C), j = Math.floor(y / C);
    const si = dx > 0 ? 1 : -1, sj = dy > 0 ? 1 : -1;
    let tx = dx ? ((i + (dx > 0 ? 1 : 0)) * C - x) / dx : Infinity, ty = dy ? ((j + (dy > 0 ? 1 : 0)) * C - y) / dy : Infinity;
    const ex = dx ? C / Math.abs(dx) : Infinity, ey = dy ? C / Math.abs(dy) : Infinity;
    let t0 = 0;
    while (t0 < max) {
      const t1 = Math.min(tx, ty), hits = [];
      for (const L of cells.get(key(i, j)) || []) {
        const ux = L.x2 - L.x1, uy = L.y2 - L.y1, den = dx * uy - dy * ux;
        if (Math.abs(den) < 1e-9) continue;
        const t = ((L.x1 - x) * uy - (L.y1 - y) * ux) / den, u = ((L.x1 - x) * dy - (L.y1 - y) * dx) / den;
        if (t <= 1e-6 || t < t0 - 1e-9 || t >= t1 || u < 0 || u >= 1) continue;
        hits.push([t, L, den]);
      }
      hits.sort((a, b) => a[0] - b[0]);
      for (const [t, L, den] of hits) {
        // front is on the right of v1->v2: standing on the right, den < 0…
        const fromFront = den < 0;
        const near = fromFront ? L.F : L.B, far = fromFront ? L.B : L.F;
        if (visit(t, near, far, L)) return;
      }
      t0 = t1; if (tx < ty) { i += si; tx += ex; } else { j += sj; ty += ey; }
    }
  }
  // One column of the screen. eye = height. Returns what the sky did in it:
  //   cut    slope hidden: how far above the sky's lower edge something real
  //          stood (0 = nothing lost), with where
  //   low    how far below the horizon the sky came (slope, 0 = it did not)
  function column(x, y, eye, ang) {
    let hi = Infinity, bySky = null, lo = -Infinity, cut = 0, where = null, low = 0, sky = false, bad = false;
    const sl = (h, d) => (h - eye) / d;
    // something solid with its top at slope s, seen where the ceiling clip is hi
    const test = (s, d, L, what, base) => {
      if (!bySky || s <= hi + 1e-6) return;
      const from = Math.max(hi, base, lo);
      if (s - from > cut) { cut = s - from; where = { d, at: bySky.d, over: bySky.S, what, L, by: bySky.L, S: bySky.back }; }
    };
    cast(x, y, ang, (d, A, B, L) => {
      if (!A) { bad = true; return true; }
      const aSky = A.ceilTex === SKY;
      const sa = sl(A.ceilH, d), fa = sl(A.floorH, d);
      if (!B) {                                           // solid wall
        test(sa, d, L, 'a wall', fa);
        if (aSky && sa < hi) { sky = true; if (sa < 0 && sa > lo) low = Math.max(low, -sa); }
        return true;
      }
      const sb = sl(B.ceilH, d), fb = sl(B.floorH, d), bSky = B.ceilTex === SKY;
      if (!aSky) test(sa, d, L, 'a ceiling', fa);
      if (B.floorH > A.floorH) test(fb, d, L, 'something standing there', fa);
      const both = aSky && bSky;
      const top = both ? sb : sa;                         // worldtop
      const mark = !both ? (A.ceilH !== B.ceilH || A.ceilTex !== B.ceilTex || A.light !== B.light) : A.light !== B.light;
      const closed = B.ceilH <= A.floorH || B.floorH >= A.ceilH || B.ceilH <= B.floorH;
      if (mark || closed) {
        if (aSky && top < hi) sky = true;
        if (top < hi) { hi = top; bySky = aSky ? { d, S: A, L, back: B } : null; }
        if (aSky && top < 0 && top > lo) { sky = true; low = Math.max(low, -top); }
      }
      if (!both && B.ceilH < A.ceilH) {                   // an upper wall
        if (sb < hi) { hi = sb; bySky = null; }
      }
      lo = Math.max(lo, fa, B.floorH > A.floorH ? fb : -Infinity);
      return closed || hi <= lo;
    });
    return { cut, where, low, sky, bad };
  }
  return { cast, column };
}
module.exports = { SKY, isSky, readMap, openAreas, wallTops, makeEye };
