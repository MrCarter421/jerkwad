#!/usr/bin/env node
// ============================================================================
// The wall-texture and flat names the player's IWAD (play/freedoom2.wad)
// defines, written into wad_editor.jsx between the IWAD-NAMES markers.
//
// The WAD importer needs them: Chocolate Doom stops with
// "R_TextureNumForName: X not found" on the first name it does not know, so
// an imported map may only use names from this list (anything else is
// replaced by a stock texture that looks roughly right).
//
//   node scripts/gen-iwad-names.js          rewrite the block
//   node scripts/gen-iwad-names.js --check  exit 1 if the block is stale
// ============================================================================
const fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..');
const iwad = fs.readFileSync(path.join(ROOT, 'play/freedoom2.wad'));
const numL = iwad.readInt32LE(4), dirOff = iwad.readInt32LE(8);
const name8 = (o) => { let n = ''; for (let j = 0; j < 8; j++) { const c = iwad[o + j]; if (!c) break; n += String.fromCharCode(c); } return n.toUpperCase(); };
const dir = [];
for (let i = 0; i < numL; i++) { const o = dirOff + i * 16; dir.push({ name: name8(o + 8), off: iwad.readInt32LE(o), size: iwad.readInt32LE(o + 4) }); }
const flats = []; let inF = false;
for (const e of dir) {
  if (/^(F|FF|F1|F2|F3)_START$/.test(e.name)) { inF = true; continue; }
  if (/^(F|FF|F1|F2|F3)_END$/.test(e.name)) { inF = false; continue; }
  if (inF && e.name && e.size === 4096 && !flats.includes(e.name)) flats.push(e.name);
}
const tex = [];
for (const ln of ['TEXTURE1', 'TEXTURE2']) {
  const t = dir.find(e => e.name === ln);
  if (!t) continue;
  const c = iwad.readInt32LE(t.off);
  for (let i = 0; i < c; i++) { const n = name8(t.off + iwad.readInt32LE(t.off + 4 + i * 4)); if (!tex.includes(n)) tex.push(n); }
}
for (const n of flats.concat(tex)) if (!/^[!-~]{1,8}$/.test(n) || /['\\ ]/.test(n)) throw new Error('unexpected name in the IWAD: ' + JSON.stringify(n));
const wrap = (label, list) => {
  const lines = []; let cur = '';
  for (const n of list) { if (cur.length + n.length + 1 > 104) { lines.push(cur); cur = ''; } cur += (cur ? ' ' : '') + n; }
  if (cur) lines.push(cur);
  return 'const ' + label + ' =\n' + lines.map((l, i) => "  '" + l + (i < lines.length - 1 ? " ' +" : "';")).join('\n');
};
const block = '/* IWAD-NAMES-BEGIN (scripts/gen-iwad-names.js; ' + tex.length + ' textures, ' + flats.length + ' flats) */\n' +
  wrap('IWAD_TEXTURE_NAMES', tex) + '\n' + wrap('IWAD_FLAT_NAMES', flats) + '\n/* IWAD-NAMES-END */';
const file = path.join(ROOT, 'wad_editor.jsx');
const src = fs.readFileSync(file, 'utf8');
const re = /\/\* IWAD-NAMES-BEGIN[\s\S]*?\/\* IWAD-NAMES-END \*\//;
if (!re.test(src)) { console.error('IWAD-NAMES markers not found in wad_editor.jsx'); process.exit(1); }
const cur = src.match(re)[0];
if (process.argv.includes('--check')) {
  if (cur !== block) { console.error('FAIL: the IWAD name lists in wad_editor.jsx are stale (run scripts/gen-iwad-names.js)'); process.exit(1); }
  console.log('OK: IWAD name lists match play/freedoom2.wad (' + tex.length + ' textures, ' + flats.length + ' flats)');
} else {
  if (cur !== block) fs.writeFileSync(file, src.replace(re, () => block));
  console.log((cur !== block ? 'wrote ' : 'unchanged: ') + tex.length + ' textures, ' + flats.length + ' flats');
}
