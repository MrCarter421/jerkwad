#!/usr/bin/env node
// ============================================================================
// Tutti-frutti validator — "stairs with the bottom texture missing".
//
// Vanilla Doom, and so Chocolate Doom in the browser player, only tiles a
// wall texture vertically at 128. A texture SHORTER than 128 painted on a
// span TALLER than itself draws garbage below its last row. STEP1 is 16 tall;
// on a 24-unit stair riser the bottom third is noise. GZDoom tiles any
// height, so this never shows there.
//
// Three checks:
//   A. no lower / upper / one-sided middle shorter than the span it covers
//   B. a LIFT's faces are painted for where its floor travels, not only where
//      it rests (the seam beside a raised lift was a hole once it came down)
//   C. the engine's SHORT_TEX_H table still matches the IWAD's TEXTURE lumps
//
//   node scripts/check-tutti.js [numSeeds] [rooms]
//   FUSE=0.25 …   JERKWAD_ENGINE=<path> … (negative control)
// ============================================================================
const fs = require('fs'), path = require('path');
const G = require('./lib/gen.js');
const E = G.loadEngine();

const iwad = fs.readFileSync(path.join(G.ROOT, 'play/freedoom2.wad'));
const numL = iwad.readInt32LE(4), dirOff = iwad.readInt32LE(8);
const TEX = new Map();
for (let i = 0; i < numL; i++) {
  const o = dirOff + i * 16;
  const name = iwad.toString('latin1', o + 8, o + 16).replace(/\0.*$/, '');
  if (name !== 'TEXTURE1' && name !== 'TEXTURE2') continue;
  const off = iwad.readInt32LE(o), count = iwad.readInt32LE(off);
  for (let k = 0; k < count; k++) {
    const t = off + iwad.readInt32LE(off + 4 + k * 4);
    TEX.set(iwad.toString('latin1', t, t + 8).replace(/\0.*$/, '').toUpperCase(), iwad.readInt16LE(t + 14));
  }
}
const heightOf = (n) => TEX.get(String(n).toUpperCase()) || 128;
const LIFTS = new Set([10, 21, 62, 88, 120, 121, 122, 123]);

const N = +(process.argv[2] || 12), ROOMS = +(process.argv[3] || 14), FUSE = +(process.env.FUSE || 0);
const kinds = new Map(); let total = 0, levels = 0, bareLift = 0;
for (let i = 0; i < N; i++) {
  const { map } = G.genLevel(E, { seed: 1 + i * 7919, rooms: ROOMS, fuse: FUSE });
  const sec = new Map(map.sectors.map(s => [s.id, s])), sd = new Map(map.sidedefs.map(s => [s.id, s]));
  let c = 0;
  const chk = (tex, span, what) => {
    if (!tex || tex === '-') return;
    const h = heightOf(tex);
    if (h < 128 && span > h) { c++; const k = `${what} ${tex} (${h} tall) on a ${span}-unit span`; kinds.set(k, (kinds.get(k) || 0) + 1); }
  };
  // lowest floor each lift sector travels to
  const liftTags = new Set(map.linedefs.filter(l => LIFTS.has(l.special) && l.tag).map(l => l.tag));
  const low = new Map();
  for (const s of map.sectors) if (s.tag && liftTags.has(s.tag)) low.set(s.id, s.floorH);
  for (const l of map.linedefs) {
    if (l.back === -1) continue;
    const a = sd.get(l.front).sector, b = sd.get(l.back).sector;
    for (const [m, o] of [[a, b], [b, a]]) if (low.has(m)) low.set(m, Math.min(low.get(m), sec.get(o).floorH));
  }
  for (const l of map.linedefs) {
    const f = sd.get(l.front), fS = sec.get(f.sector);
    if (l.back === -1) { chk(f.middle, fS.ceilH - fS.floorH, 'MIDDLE'); continue; }
    const b = sd.get(l.back), bS = sec.get(b.sector);
    for (const [me, meS, oS] of [[f, fS, bS], [b, bS, fS]]) {
      const span = oS.floorH - (low.has(meS.id) ? low.get(meS.id) : meS.floorH);
      if (span <= 0) continue;
      if (!me.lower || me.lower === '-') { bareLift++; continue; }
      chk(me.lower, span, 'LOWER ');
    }
    const cd = Math.abs(fS.ceilH - bS.ceilH);
    if (cd && !(fS.ceilTex === 'F_SKY1' && bS.ceilTex === 'F_SKY1')) chk((fS.ceilH > bS.ceilH ? f : b).upper, cd, 'UPPER ');
  }
  if (c) { levels++; total += c; }
}
// C. table drift
const table = E.SHORT_TEX_H || null;
const drift = [];
if (table) {
  for (const [n, h] of TEX) if (h < 128 && table[n] !== h) drift.push(`${n}: IWAD ${h}, table ${table[n]}`);
  for (const n of Object.keys(table)) if (TEX.has(n) && TEX.get(n) >= 128 && n !== 'BROWN96') drift.push(`${n}: table says short, IWAD says ${TEX.get(n)}`);
}

console.log(`checked ${N} levels x ${ROOMS} rooms` + (FUSE ? `  (fuseChance ${FUSE})` : ''));
console.log(`A. short texture on a taller span:  ${total} in ${levels}/${N} levels`);
for (const [k, n] of [...kinds].sort((a, b) => b[1] - a[1]).slice(0, 12)) console.log('     x' + String(n).padEnd(5) + k);
console.log(`B. unpainted riser faces (incl. lowered lifts): ${bareLift}`);
console.log('C. SHORT_TEX_H vs IWAD: ' + (table ? (drift.length ? drift.length + ' mismatches' : 'in sync (' + Object.keys(table).length + ' entries)') : 'engine has no table'));
drift.slice(0, 8).forEach(d => console.log('     ' + d));
const bad = total + bareLift + drift.length + (table ? 0 : 1);
console.log(bad ? '\nFAIL' : '\nOK — no riser or wall is painted with a texture too short for it');
process.exit(bad ? 1 : 0);
