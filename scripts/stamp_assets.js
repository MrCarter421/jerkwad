#!/usr/bin/env node
// ============================================================================
// Every file the pages load carries its own fingerprint in its address (V0.65).
//
//   play/index.html    fast-doom.js?v=4d34a138…   and the .wasm, and the IWAD
//   arena/index.html   engine.js?v=…
//
// WHY: the engine is two files, a loader (.js) and a program (.wasm), built
// together and useless apart: the loader hands the program its functions under
// names the build made up. The host sends the .js with "keep for 4 hours" and
// the .wasm with no instruction at all, so a phone keeps each as long as it
// likes. After a deploy with a different engine build an iPhone paired the new
// loader with the .wasm it had kept, and stopped at
//     LinkError: import function a:Od must be callable
// while a laptop that had never seen the old build played fine. The same trap
// is under arena/engine.js: host and joiner rebuild the level from a seed, so
// one of them holding yesterday's engine is a different level.
//
// The pages themselves are never kept (the host sends them no-store), so a
// new page asks for new addresses, and an old copy cannot answer to those.
//
//   node scripts/stamp_assets.js            rewrite the fingerprints
//   node scripts/stamp_assets.js --check    fail if any is out of date
// Run after build_engine.js; scripts/deploy.js does.
// ============================================================================
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const ROOT = process.env.STAMP_ROOT || path.join(__dirname, '..');
const CHECK = process.argv.includes('--check');
const print = (rel) => crypto.createHash('sha256').update(fs.readFileSync(path.join(ROOT, rel))).digest('hex').slice(0, 10);
const PLAY = ['fast-doom.js', 'fast-doom.wasm', 'websockets-doom.js', 'websockets-doom.wasm', 'freedoom2.wad'];

const jobs = [
  { page: 'play/index.html', re: /(const ASSET_V = )\{[^}]*\}(;)/,
    text: () => '{\n' + PLAY.map(f => `  '${f}': '${print('play/' + f)}',`).join('\n') + '\n}' },
  { page: 'arena/index.html', re: /(<script src="engine\.js)(?:\?v=[0-9a-f]*)?("><\/script>)/,
    text: () => '?v=' + print('arena/engine.js') },
];
let stale = 0;
for (const j of jobs) {
  const file = path.join(ROOT, j.page), was = fs.readFileSync(file, 'utf8');
  if (!j.re.test(was)) { console.error(`FAIL ${j.page}: the place its fingerprints go is missing`); process.exit(1); }
  const now = was.replace(j.re, (_, a, b) => a + j.text() + b);
  if (now === was) continue;
  stale++;
  if (CHECK) console.error(`FAIL ${j.page} asks for a version of an engine file that is not the one beside it — run node scripts/stamp_assets.js`);
  else fs.writeFileSync(file, now);
}
if (CHECK && stale) process.exit(1);
console.log(CHECK ? 'OK — every page asks for exactly the engine files beside it' : `asset fingerprints ${stale ? 'updated (' + stale + ' page' + (stale > 1 ? 's' : '') + ')' : 'already current'}`);
