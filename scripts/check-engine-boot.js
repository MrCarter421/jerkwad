#!/usr/bin/env node
// ============================================================================
// Ground truth: does the REAL engine load a generated level?
//
// Every other validator inspects the map model or the WAD bytes. This one
// stages a generated level into IndexedDB exactly as the arena's PLAY button
// does, boots Chocolate Doom (WASM) in a real browser, and waits for the
// engine's own "doom: 10, game started" — failing on any I_Error.
//
//   node scripts/check-engine-boot.js [rooms] [fuse] [seed]
//   SHOT=/path/to.png …   also save a screenshot of the running game
//   MODE=sp …              a single-player level (key doors) instead of an arena
//
// Needs puppeteer + chromium; exits 2 (SKIPPED) without them.
// ============================================================================
'use strict';
const http = require('http'), fs = require('fs'), path = require('path');
let puppeteer;
try { puppeteer = require(process.env.PUPPETEER || 'puppeteer'); }
catch (e) { try { puppeteer = require('/tmp/node_modules/puppeteer'); }
  catch (e2) { console.log('SKIPPED — puppeteer not installed'); process.exit(2); } }
const CHROME = process.env.CHROMIUM || '/opt/pw-browsers/chromium';
if (!fs.existsSync(CHROME)) {
  try { puppeteer.executablePath(); } catch (e) { console.log('SKIPPED — no chromium binary'); process.exit(2); }
}
const G = require('./lib/gen.js');
const E = G.loadEngine();
const ROOMS = +(process.argv[2] || 30), FUSE = +(process.argv[3] || 0), SEED = +(process.argv[4] || 4242);
const PORT = +(process.env.PORT || 8185);

const arenaSrc = fs.readFileSync(path.join(G.ROOT, 'arena/index.html'), 'utf8');
const pm = arenaSrc.match(/E\.SHAPESHIFTER_PRESETS\.filter\(\s*([\s\S]*?)\);/);
// V0.60 moved the arena's preset pool into the engine; older pages carried it inline.
const presets = E.arenaPresets ? E.arenaPresets()
  : pm ? E.SHAPESHIFTER_PRESETS.filter(eval('(' + pm[1] + ')')) : E.SHAPESHIFTER_PRESETS;
// MODE=sp boots a single-player level instead: every preset, key doors,
// skill-flagged monsters — the EtherWad path rather than the arena's.
const MODE = process.env.MODE === 'sp' ? 'sp' : 'arena';
const { map, report } = G.genLevel(E, { seed: SEED, rooms: ROOMS, fuse: FUSE, mode: MODE,
  presets: MODE === 'sp' ? undefined : presets, enemies: Math.min(100, ROOMS * 2) });
if (report && E.directorText) console.log('director: ' + E.directorText(report));
const keyDoors = map.linedefs.filter(l => l.special >= 26 && l.special <= 28).length;
if (MODE === 'sp') console.log('key-door lines: ' + keyDoors);
const wad = Buffer.from(E.buildWad({ MAP01: map }));
const budget = E.measureBudget ? E.measureBudget(E.buildWad.lastStats.MAP01) : null;
console.log(`level: ${ROOMS} rooms, fuse ${FUSE}, ${map.sectors.length} sectors, ${map.linedefs.length} lines, ` +
  `${(wad.length / 1024).toFixed(0)} KB` + (budget ? `, engine budget ${budget.pct}% (${budget.worst.label})` : ''));

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.wasm': 'application/wasm' };
const server = http.createServer((rq, rs) => {
  let p = path.join(G.ROOT, decodeURIComponent(rq.url.split('?')[0]));
  if (fs.existsSync(p) && fs.statSync(p).isDirectory()) p = path.join(p, 'index.html');
  if (!fs.existsSync(p)) { rs.writeHead(404); return rs.end('nf'); }
  rs.writeHead(200, { 'Content-Type': MIME[path.extname(p)] || 'application/octet-stream' });
  fs.createReadStream(p).pipe(rs);
});
(async () => {
  await new Promise(r => server.listen(PORT, r));
  const browser = await puppeteer.launch({
    args: ['--no-sandbox', '--use-gl=swiftshader', '--enable-unsafe-swiftshader'],
    executablePath: fs.existsSync(CHROME) ? CHROME : undefined });
  const page = await browser.newPage();
  await page.setViewport({ width: 800, height: 600 });
  const log = [];
  page.on('console', m => log.push(m.text()));
  page.on('pageerror', e => log.push('PAGEERROR ' + e.message));
  await page.goto(`http://localhost:${PORT}/arena/`, { waitUntil: 'domcontentloaded' });
  await page.evaluate(async (b64) => {
    const bin = atob(b64), u8 = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    await new Promise((res, rej) => {
      const rq = indexedDB.open('jerkwad', 1);
      rq.onupgradeneeded = () => rq.result.createObjectStore('wads');
      rq.onsuccess = () => { const tx = rq.result.transaction('wads', 'readwrite');
        tx.objectStore('wads').put(u8.buffer, 'current'); tx.oncomplete = res; tx.onerror = () => rej(tx.error); };
      rq.onerror = () => rej(rq.error);
    });
  }, wad.toString('base64'));
  await page.goto(`http://localhost:${PORT}/play/?wait=1`, { waitUntil: 'domcontentloaded' });
  const t0 = Date.now();
  const started = () => log.some(l => /^doom: 10,/.test(l));
  const fatal = () => log.find(l => /I_Error|R_FlatNumForName|R_TextureNumForName|Z_Malloc|P_Load|Bad |overflow|PAGEERROR/i.test(l));
  while (Date.now() - t0 < 90000 && !started() && !fatal()) await new Promise(r => setTimeout(r, 500));
  // Let it run: several load-time failures only surface on the first frames.
  if (started() && !fatal()) await new Promise(r => setTimeout(r, 6000));
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
  const bad = fatal();
  await browser.close(); server.close();
  if (started() && !bad) { console.log('OK — the engine loaded the level and is running it'); process.exit(0); }
  console.log(bad ? 'FAIL — engine error: ' + bad.slice(0, 160)
                  : 'FAIL — the engine never reported "game started"');
  console.log(log.filter(l => !/GL Driver|ScriptProcessor/.test(l)).slice(-8).map(l => '   ' + l.slice(0, 140)).join('\n'));
  process.exit(1);
})().catch(e => { console.error(e); process.exit(1); });
