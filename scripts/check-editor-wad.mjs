#!/usr/bin/env node
// ============================================================================
// check-editor-wad.mjs — loading a .wad into ShapeShifter, in a real browser
// (V0.63). The importer itself is covered by check-wad-import.js; this is
// the part a thumb touches.
//
//   A. LOAD WAD   a three-map PWAD: the picker lists all three, the Hexen one
//                 refused with its reason; MAP01 loads with its things in THINGS
//   B. BUILD      the map alone builds in one tap (it has a start and an exit)
//                 and PLAY / SAVE exports it whole
//   C. ROOMS      a room dropped on the map is moved beside it; a TELEPORTER
//                 from a spot on the map to the room; BUILD carves both pads
//                 and the export has their lines and landings
//   D. OVERLAP    a room dragged onto the map is drawn red and BUILD refuses
//                 it by name
//   E. UNLOAD     ✕ MAP01 takes the map, its things and its links away
//   F. EXPORT     a level of rooms only exports what BUILD made: the player 1
//                 start BUILD placed and the teleporters' landings (before
//                 V0.63 the export dropped both)
//   G. ARENA      a map handed over by the arena page opens in the editor,
//                 and ARENA takes it back as a loaded map
//
//   node scripts/check-editor-wad.mjs        exit 2 = could not run here
//   PUPPETEER=puppeteer-core REACT_UMD=<dir holding react/ and react-dom/>
// ============================================================================
import http from 'http'; import fs from 'fs'; import path from 'path'; import os from 'os';
import { createRequire } from 'module'; import { fileURLToPath } from 'url';
const require = createRequire(import.meta.url);
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
let puppeteer, reactJs, reactDomJs;
try {
  puppeteer = require(process.env.PUPPETEER || 'puppeteer');
  const dir = process.env.REACT_UMD;
  reactJs = fs.readFileSync(dir ? path.join(dir, 'react/umd/react.production.min.js') : require.resolve('react/umd/react.production.min.js'), 'utf8');
  reactDomJs = fs.readFileSync(dir ? path.join(dir, 'react-dom/umd/react-dom.production.min.js') : require.resolve('react-dom/umd/react-dom.production.min.js'), 'utf8');
} catch (e) { console.log('SKIPPED — needs puppeteer and React 18 UMD locally (' + e.message.split('\n')[0] + ')'); process.exit(2); }

// ---- a test PWAD: MAP01 and MAP07 from the IWAD, and a Hexen-format MAP03
const iwad = fs.readFileSync(path.join(ROOT, 'play/freedoom2.wad'));
const dirOf = (b) => { const n = b.readInt32LE(4), o = b.readInt32LE(8), out = [];
  for (let i = 0; i < n; i++) { const e = o + i * 16; let s = ''; for (let j = 0; j < 8; j++) { const c = b[e + 8 + j]; if (!c) break; s += String.fromCharCode(c); }
    out.push({ name: s, off: b.readInt32LE(e), size: b.readInt32LE(e + 4) }); } return out; };
const ID = dirOf(iwad);
const mapLumps = (name) => { const i = ID.findIndex(e => e.name === name); return ID.slice(i, i + 11).map(e => ({ name: e.name, data: iwad.subarray(e.off, e.off + e.size) })); };
const pwad = (lumps) => {
  let size = 12; for (const l of lumps) size += l.data.length;
  const out = Buffer.alloc(size + lumps.length * 16); out.write('PWAD', 0, 'latin1');
  out.writeInt32LE(lumps.length, 4); out.writeInt32LE(size, 8);
  let o = 12; lumps.forEach((l, i) => { l.data.copy(out, o); const e = size + i * 16; out.writeInt32LE(o, e); out.writeInt32LE(l.data.length, e + 4); out.write(l.name, e + 8, 'latin1'); o += l.data.length; });
  return out;
};
const hexen = mapLumps('MAP02').map(l => ({ ...l, name: l.name === 'MAP02' ? 'MAP03' : l.name })).concat([{ name: 'BEHAVIOR', data: Buffer.alloc(16) }]);
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'jw-edwad-'));
const WADFILE = path.join(TMP, 'three-maps.wad');
fs.writeFileSync(WADFILE, pwad(mapLumps('MAP01').concat(mapLumps('MAP07'), hexen)));
const orig = (name, lump) => { const i = ID.findIndex(e => e.name === name); return ID.slice(i, i + 11).find(e => e.name === lump).size; };
const MAP01_LINES = orig('MAP01', 'LINEDEFS') / 14, MAP01_THINGS = orig('MAP01', 'THINGS') / 10;

const MIME = { '.html': 'text/html', '.js': 'text/javascript' };
const server = http.createServer((rq, rs) => {
  let p = path.join(ROOT, decodeURIComponent(rq.url.split('?')[0]));
  if (!p.startsWith(ROOT)) { rs.writeHead(403); return rs.end(); }
  if (fs.existsSync(p) && fs.statSync(p).isDirectory()) p = path.join(p, 'index.html');
  if (!fs.existsSync(p)) { rs.writeHead(404); return rs.end('nf'); }
  rs.writeHead(200, { 'Content-Type': MIME[path.extname(p)] || 'application/octet-stream' });
  fs.createReadStream(p).pipe(rs);
});
const PORT = 8199, BASE = 'http://localhost:' + PORT;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const fails = [], notes = [];
const want = (cond, what) => { if (!cond) fails.push(what); return cond; };

async function newPage(browser) {
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  await page.setViewport({ width: 420, height: 860, deviceScaleFactor: 1 });
  page.errs = [];
  page.on('pageerror', e => page.errs.push(e.message));
  await page.setRequestInterception(true);
  page.on('request', (rq) => {
    const u = new URL(rq.url());
    try {
      if (u.hostname === 'unpkg.com') return rq.respond({ status: 200, contentType: 'text/javascript', headers: { 'Access-Control-Allow-Origin': '*' }, body: u.pathname.includes('react-dom') ? reactDomJs : reactJs });
      if (u.hostname !== 'localhost') return rq.respond({ status: 204, headers: { 'Access-Control-Allow-Origin': '*' }, body: '' });
      rq.continue();
    } catch (e) { try { rq.abort(); } catch (e2) {} }
  });
  // PLAY / SAVE ends in an anchor click on a blob URL: keep the bytes
  await page.evaluateOnNewDocument(() => {
    window.__wads = [];
    const orig = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () {
      if (this.download && this.href.startsWith('blob:')) {
        fetch(this.href).then(r => r.arrayBuffer()).then(b => window.__wads.push(Array.from(new Uint8Array(b))));
        return;
      }
      return orig.call(this);
    };
  });
  return page;
}
const click = (page, what) => page.evaluate((src, exact) => {
  const b = [...document.querySelectorAll('button')].find(x => !x.disabled && (exact ? x.textContent.trim() === src : new RegExp(src).test(x.textContent)));
  if (!b) return false; b.click(); return true;
}, typeof what === 'string' ? what : what.source, typeof what === 'string');
const btn = (page, re) => page.evaluate((src) => { const b = [...document.querySelectorAll('button')].find(x => new RegExp(src).test(x.textContent)); return b ? { t: b.textContent.trim(), dis: b.disabled } : null; }, re.source);
const text = (page) => page.evaluate(() => document.body.innerText);
const counts = async (page) => { const m = /(\d+)r \/ (\d+)c \/ (\d+)t/.exec(await text(page)); return m ? m.slice(1).map(Number) : null; };
const build = async (page) => {
  for (let k = 0; k < 3; k++) {
    if (!(await click(page, 'BUILD'))) break;
    await sleep(250);
    await page.waitForFunction(() => !/Building map/.test(document.body.innerText), { timeout: 60000 }).catch(() => {});
    await sleep(350);
    if (await btn(page, /^\s*BACK\s*$/)) return true;
    if (/Build failed/.test(await text(page))) return false;
  }
  return !!(await btn(page, /^\s*BACK\s*$/));
};
// the WAD PLAY / SAVE hands over, parsed: { lines, things, specials, types }
const exportWad = async (page) => {
  const before = await page.evaluate(() => window.__wads.length);
  await click(page, 'PLAY / SAVE');
  await page.waitForFunction((n) => window.__wads.length > n, { timeout: 30000 }, before).catch(() => {});
  const bytes = await page.evaluate(() => window.__wads[window.__wads.length - 1] || null);
  if (!bytes) return null;
  const b = Buffer.from(bytes), D = dirOf(b), L = (n) => D.find(e => e.name === n);
  const ld = L('LINEDEFS'), th = L('THINGS');
  const specials = {}, types = {};
  for (let o = ld.off; o < ld.off + ld.size; o += 14) { const s = b.readUInt16LE(o + 6); if (s) specials[s] = (specials[s] || 0) + 1; }
  for (let o = th.off; o < th.off + th.size; o += 10) { const t = b.readInt16LE(o + 6); types[t] = (types[t] || 0) + 1; }
  return { lines: ld.size / 14, things: th.size / 10, specials, types };
};
// canvas points, in a grid, that the canvas itself is under
const canvasPoints = (page, cols, rows) => page.evaluate((cols, rows) => {
  const c = document.querySelector('canvas'), r = c.getBoundingClientRect(), out = [];
  for (let gy = 1; gy < rows; gy++) for (let gx = 1; gx < cols; gx++) {
    const x = Math.round(r.left + r.width * gx / cols), y = Math.round(r.top + r.height * gy / rows);
    if (document.elementFromPoint(x, y) === c) out.push([x, y]);
  }
  return { pts: out, mid: [Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)] };
}, cols, rows);

await new Promise(r => server.listen(PORT, r));
const browser = await puppeteer.launch({ executablePath: process.env.CHROME || '/opt/pw-browsers/chromium', args: ['--no-sandbox'] });
try {
  // ---- A. LOAD WAD
  const page = await newPage(browser);
  await page.goto(BASE + '/', { waitUntil: 'load' });
  await page.waitForFunction(() => /LOAD WAD/.test(document.body.innerText), { timeout: 15000 }).catch(() => {});
  want(!!(await btn(page, /LOAD WAD/)), 'PLACE has a LOAD WAD chip');
  const input = await page.$('input[type=file]');
  await input.uploadFile(WADFILE);
  await page.waitForFunction(() => /maps — pick one/.test(document.body.innerText), { timeout: 15000 }).catch(() => {});
  const pick = await page.evaluate(() => [...document.querySelectorAll('button')].filter(b => /^MAP\d\d/.test(b.textContent.trim()))
    .map(b => ({ t: b.textContent.trim(), dis: b.disabled })));
  want(pick.length === 3, 'the picker lists all three maps (' + JSON.stringify(pick) + ')');
  want(pick.some(p => /^MAP03/.test(p.t) && p.dis), 'the Hexen-format map is listed and cannot be picked');
  want(/Hexen-format maps are not supported/.test(await text(page)), 'and says why');
  await click(page, 'MAP01');
  await page.waitForFunction(() => /Loaded MAP01/.test(document.body.innerText), { timeout: 15000 }).catch(() => {});
  const t0 = await text(page);
  want(new RegExp('Loaded MAP01: ' + MAP01_LINES + ' lines, ' + MAP01_THINGS + ' things').test(t0), 'MAP01 loads and says what it holds (' + (/Loaded[^.]*/.exec(t0) || [''])[0] + ')');
  const c0 = await counts(page);
  want(c0 && c0[0] === 0 && c0[2] === MAP01_THINGS, 'its things are in the THINGS list (' + JSON.stringify(c0) + ')');
  want(!!(await btn(page, /✕ MAP01/)), 'a ✕ MAP01 chip can unload it');
  if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, 'editor-wad-loaded.png') });

  // ---- B. BUILD the map alone, and export it
  want(await build(page), 'BUILD with only the loaded map finishes');
  const w0 = await exportWad(page);
  want(w0 && w0.lines === MAP01_LINES && w0.things === MAP01_THINGS, 'PLAY / SAVE exports the map whole (' + (w0 && w0.lines + ' lines, ' + w0.things + ' things') + ')');
  await click(page, 'BACK'); await sleep(200);

  // ---- C. a room beside the map, a teleporter to it
  await click(page, '+ Plaza'); await sleep(300);
  const tC = await text(page);
  want(/Plaza placed/.test(tC) && !/on the loaded map/.test(tC), 'a room dropped on the map is placed beside it');
  await click(page, 'CONNECT'); await sleep(100);
  await click(page, 'TELEPORTER'); await sleep(100);
  // find the room and a spot on the map by tapping: each says which it was
  const { pts } = await canvasPoints(page, 14, 16);
  let roomPt = null, mapPt = null;
  for (const [x, y] of pts) {
    await page.mouse.click(x, y); await sleep(50);
    const t = await text(page);
    if (!roomPt && /Now tap a second room/.test(t)) roomPt = [x, y];
    else if (!mapPt && /Spot picked on the map/.test(t)) mapPt = [x, y];
    await click(page, 'CONNECT'); await sleep(40);           // forget it again
    if (roomPt && mapPt) break;
  }
  want(roomPt && mapPt, 'the room and the map can both be tapped (' + JSON.stringify([roomPt, mapPt]) + ')');
  if (roomPt && mapPt) { await page.mouse.click(...mapPt); await sleep(80); await page.mouse.click(...roomPt); await sleep(300); }
  const tL = await text(page);
  want(/Teleporter linked to the map/.test(tL), 'a spot on the map, then the room, makes the link (' + (/(Teleporter[^.]*|No clear[^.]*|That room[^.]*)/.exec(tL) || [''])[0] + ')');
  want((await counts(page) || [])[1] === 1, 'one link');
  want(await build(page), 'BUILD with a room and a link finishes');
  const tB = await text(page);
  want(!/not built|overlaps/.test(tB), 'nothing was refused (' + (/Note:[^\n]*/.exec(tB) || ['-'])[0].slice(0, 120) + ')');
  const w1 = await exportWad(page);
  const base97 = 0 + (w0 ? (w0.specials[97] || 0) : 0), base14 = w0 ? (w0.types[14] || 0) : 0;
  want(w1 && (w1.specials[97] || 0) === base97 + 8, 'the export has both pads\' teleport lines (' + (w1 && w1.specials[97]) + ' vs ' + base97 + ' in the map)');
  want(w1 && (w1.types[14] || 0) === base14 + 2, 'and both landings (' + (w1 && w1.types[14]) + ' vs ' + base14 + ')');
  want(w1 && w1.lines > MAP01_LINES + 20, 'and the room (' + (w1 && w1.lines) + ' lines)');
  if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, 'editor-wad-built.png') });
  await click(page, 'BACK'); await sleep(200);

  // ---- D. drag the room onto the map
  await click(page, 'PLACE'); await sleep(100);
  const from = roomPt || [210, 430], to = mapPt || [60, 430];
  await page.mouse.move(...from); await page.mouse.down();
  for (let k = 1; k <= 10; k++) { await page.mouse.move(from[0] + (to[0] - from[0]) * k / 10, from[1] + (to[1] - from[1]) * k / 10); await sleep(20); }
  await page.mouse.up(); await sleep(200);
  const tD = await text(page);
  if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, 'editor-wad-overlap.png') });
  await build(page);
  const tD2 = await text(page);
  want(/Plaza overlaps the loaded map/.test(tD2), 'BUILD refuses a room on the map, by name (' + (/Build failed[^\n]*/.exec(tD2) || ['-'])[0].slice(0, 100) + ')');
  want(!(await btn(page, /^\s*BACK\s*$/)), 'and stays in the editor');

  // ---- E. unload
  await click(page, /✕ MAP01/); await sleep(200);
  const c1 = await counts(page);
  want(c1 && c1[0] === 1 && c1[1] === 0 && c1[2] === 0, 'unloading takes the map, its things and its link (' + JSON.stringify(c1) + ')');
  want(!page.errs.length, 'no page errors in the editor (' + page.errs.slice(0, 2).join(' | ') + ')');

  // ---- F. rooms only: the export carries what BUILD made
  const p2 = await newPage(browser);
  await p2.goto(BASE + '/arena/', { waitUntil: 'load' });
  await p2.evaluate(() => localStorage.setItem('jerkwadArenaEdit', JSON.stringify({
    rooms: [{ id: 'a', type: 'square', cx: 0, cy: 0, w: 768, h: 768, feature: 'plaza' },
            { id: 'b', type: 'square', cx: 2048, cy: 0, w: 768, h: 768, feature: 'plaza' }],
    connections: [{ id: 'c', fromId: 'a', toId: 'b', kind: 'teleporter' }], things: [], seed: 7, mood: 'classic', relief: 'flat' })));
  await p2.goto(BASE + '/?arena=1', { waitUntil: 'load' });
  await p2.waitForFunction(() => /Arena level loaded/.test(document.body.innerText), { timeout: 15000 }).catch(() => {});
  want(await build(p2), 'a two-room level with a teleporter builds');
  // arena mode has no PLAY / SAVE in the header... it does: check
  const w2 = await exportWad(p2);
  want(w2 && w2.types[1] === 1, 'the export has the player 1 start BUILD placed (' + (w2 && JSON.stringify(w2.types)) + ')');
  want(w2 && w2.types[14] === 2, 'and both teleporter landings');
  want(w2 && w2.things > 3, 'and the stock BUILD gave a level with no things (' + (w2 && w2.things) + ' things)');
  want(!p2.errs.length, 'no page errors (' + p2.errs.slice(0, 2).join(' | ') + ')');

  // ---- G. a map handed over by the arena page, and back
  const p3 = await newPage(browser);
  await p3.goto(BASE + '/arena/', { waitUntil: 'load' });
  await p3.waitForFunction(() => window.JerkwadEngine, { timeout: 15000 });
  const packed = await p3.evaluate(async (b64) => {
    const E = window.JerkwadEngine, bin = atob(b64), u8 = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    const imp = E.wadImportMap(u8, 'MAP07');
    return E.arenaPackBytes(E.wadMapBytes(imp.map, imp.label));
  }, fs.readFileSync(WADFILE).toString('base64'));
  await p3.evaluate((p) => localStorage.setItem('jerkwadArenaEdit', JSON.stringify({ wad: p, label: 'MAP07' })), packed);
  await p3.goto(BASE + '/?arena=1', { waitUntil: 'load' });
  await p3.waitForFunction(() => /Arena map loaded/.test(document.body.innerText), { timeout: 15000 }).catch(() => {});
  want(/Arena map loaded — MAP07/.test(await text(p3)), 'the editor opens a map the arena handed over');
  const a = await btn(p3, /^\s*ARENA\s*$/);
  want(a && !a.dis, 'and offers to take it back (ARENA)');
  await click(p3, 'ARENA');
  await p3.waitForFunction(() => location.pathname.includes('/arena/') && document.readyState === 'complete', { timeout: 15000 }).catch(() => {});
  await sleep(1500);
  const back = await p3.evaluate(() => (typeof current !== 'undefined' && current) ? { imported: !!current.imported, label: current.imported && current.imported.label,
    lines: current.map.linedefs.length, play: !document.getElementById('play').disabled } : null);
  want(back && back.imported && back.label === 'MAP07', 'the arena gets it back as a loaded map (' + JSON.stringify(back) + ')');
  want(back && back.play, 'ready to PLAY');
  want(!p3.errs.length, 'no page errors (' + p3.errs.slice(0, 2).join(' | ') + ')');
} catch (e) {
  fails.push('crashed: ' + (e && e.stack || e));
} finally {
  await browser.close(); server.close();
  fs.rmSync(TMP, { recursive: true, force: true });
}
for (const n of notes) console.log('  ' + n);
if (fails.length) { console.log('FAIL — ' + fails.length + ' problem(s):'); for (const f of fails) console.log('  ✖ ' + f); process.exit(1); }
console.log('OK — the editor loads a WAD, edits it, joins rooms to it, exports it, and trades it with the arena');
