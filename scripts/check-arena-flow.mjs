#!/usr/bin/env node
// ============================================================================
// check-arena-flow.mjs — the arena page, the editor and the relay together,
// in a real browser (V0.60). The relay is the REAL Lobby class from
// workers/doom-relay, run in this process on in-memory storage; the browser's
// requests to it are intercepted and answered from there.
//
//   1. each level style generates, and says which style it is
//  1b. each terrain generates, rides in the seed, and survives the editor
//   2. EDIT IN SHAPESHIFTER opens the editor with the level; ARENA brings it
//      back as a hand-made level with nothing lost
//   3. BUILD MY OWN -> place a room -> ARENA -> the arena stocks it
//   4. host publishes the hand-made level; a second browser JOINs from the
//      lobby and builds THE SAME WAD, byte for byte
//   5. a generated (mixed) level: host and joiner match too
//   6. LOAD .WAD (V0.63): a three-map PWAD, the picker, the preview; a small
//      map and a big one publish and the joiner builds the same WAD; on a relay
//      that cannot keep a level both are refused, with the reason; EDIT IN
//      SHAPESHIFTER and back loses nothing
//
//   node scripts/check-arena-flow.mjs        exit 2 = could not run here
//   PUPPETEER=puppeteer-core REACT_UMD=<dir holding react/ and react-dom/>
// ============================================================================
import http from 'http'; import fs from 'fs'; import path from 'path'; import { createRequire } from 'module';
import { fileURLToPath } from 'url';
import { Lobby } from '../workers/doom-relay/index.mjs';
import os from 'os';
const require = createRequire(import.meta.url);
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const { launch } = require('./lib/browser.js');
let reactJs, reactDomJs;
try {
  const dir = process.env.REACT_UMD;
  reactJs = fs.readFileSync(dir ? path.join(dir, 'react/umd/react.production.min.js') : require.resolve('react/umd/react.production.min.js'), 'utf8');
  reactDomJs = fs.readFileSync(dir ? path.join(dir, 'react-dom/umd/react-dom.production.min.js') : require.resolve('react-dom/umd/react-dom.production.min.js'), 'utf8');
} catch (e) { console.log('SKIPPED — needs React 18 UMD locally (' + e.message.split('\n')[0] + ')'); process.exit(2); }

class Storage {
  constructor() { this.m = new Map(); }
  async put(k, v) { this.m.set(k, structuredClone(v)); }
  async get(k) { return this.m.has(k) ? structuredClone(this.m.get(k)) : undefined; }
  async delete(k) { return this.m.delete(k); }
  async list({ prefix }) { return new Map([...this.m].filter(([k]) => k.startsWith(prefix)).sort()); }
}
const lobby = new Lobby({ storage: new Storage() },
  { router: { idFromString: (s) => s, get: () => ({ fetch: async () => new Response(JSON.stringify({ players: 1 })) }) } });
let roomN = 0;
let relayBuildName = 'relay-6';            // what the stand-in relay says it is
// a test PWAD: MAP01 and MAP12 out of the IWAD, and a Hexen-format MAP03
const iwad = fs.readFileSync(path.join(ROOT, 'play/freedoom2.wad'));
const dirOf = (b) => { const n = b.readInt32LE(4), o = b.readInt32LE(8), out = [];
  for (let i = 0; i < n; i++) { const e = o + i * 16; let s = ''; for (let j = 0; j < 8; j++) { const c = b[e + 8 + j]; if (!c) break; s += String.fromCharCode(c); }
    out.push({ name: s, off: b.readInt32LE(e), size: b.readInt32LE(e + 4) }); } return out; };
const ID = dirOf(iwad);
const mapLumps = (name, as) => { const i = ID.findIndex(e => e.name === name); return ID.slice(i, i + 11).map(e => ({ name: e.name === name ? (as || name) : e.name, data: iwad.subarray(e.off, e.off + e.size) })); };
const pwad = (lumps) => {
  let size = 12; for (const l of lumps) size += l.data.length;
  const out = Buffer.alloc(size + lumps.length * 16); out.write('PWAD', 0, 'latin1');
  out.writeInt32LE(lumps.length, 4); out.writeInt32LE(size, 8);
  let o = 12; lumps.forEach((l, i) => { l.data.copy(out, o); const e = size + i * 16; out.writeInt32LE(o, e); out.writeInt32LE(l.data.length, e + 4); out.write(l.name, e + 8, 'latin1'); o += l.data.length; });
  return out;
};
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'jw-flow-'));
const WADFILE = path.join(TMP, 'test-maps.wad');
fs.writeFileSync(WADFILE, pwad(mapLumps('MAP01').concat(mapLumps('MAP12'), mapLumps('MAP02', 'MAP03'), [{ name: 'BEHAVIOR', data: Buffer.alloc(16) }])));

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.wasm': 'application/wasm' };
const server = http.createServer((rq, rs) => {
  let p = path.join(ROOT, decodeURIComponent(rq.url.split('?')[0]));
  if (!p.startsWith(ROOT)) { rs.writeHead(403); return rs.end(); }
  if (fs.existsSync(p) && fs.statSync(p).isDirectory()) p = path.join(p, 'index.html');
  if (!fs.existsSync(p)) { rs.writeHead(404); return rs.end('nf'); }
  rs.writeHead(200, { 'Content-Type': MIME[path.extname(p)] || 'application/octet-stream' });
  fs.createReadStream(p).pipe(rs);
});
const PORT = 8195, BASE = 'http://localhost:' + PORT;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const fails = [], notes = [];
const want = (cond, what) => { if (!cond) fails.push(what); else if (process.env.VERBOSE) console.log('  ✓ ' + what); return cond; };

async function newPage(browser) {
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  await page.setViewport({ width: 420, height: 900, deviceScaleFactor: 1 });
  page.errs = [];
  page.on('pageerror', e => page.errs.push(e.message));
  await page.setRequestInterception(true);
  page.on('request', async (rq) => {
    const u = new URL(rq.url());
    try {
      if (u.hostname === 'unpkg.com') {
        return rq.respond({ status: 200, contentType: 'text/javascript', headers: { 'Access-Control-Allow-Origin': '*' }, body: u.pathname.includes('react-dom') ? reactDomJs : reactJs });
      }
      if (u.hostname === 'doom.yuccabucca.com') {
        const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*' };
        if (rq.method() === 'OPTIONS') return rq.respond({ status: 204, headers: cors });
        let body, status = 200;
        if (u.pathname === '/api/health') body = JSON.stringify({ ok: true, build: relayBuildName });
        else if (u.pathname === '/api/newroom') body = JSON.stringify({ room: 'room' + (++roomN) + '-abcd' });
        else if (u.pathname.startsWith('/api/lobby/')) {
          const r = await lobby.fetch(new Request(u.href, rq.method() === 'POST'
            ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: rq.postData() } : {}));
          status = r.status; body = await r.text();
        } else { status = 404; body = '{}'; }
        return rq.respond({ status, contentType: 'application/json', headers: cors, body });
      }
      if (u.pathname.startsWith('/play/')) return rq.respond({ status: 200, contentType: 'text/html', body: '<title>play</title>' });
      rq.continue();
    } catch (e) { try { rq.abort(); } catch (e2) {} }
  });
  // the PLAY/JOIN popup is not under test
  await page.evaluateOnNewDocument(() => { window.open = () => ({ close() {}, set location(v) { window.__playUrl = v; } }); });
  return page;
}
const click = (page, re) => page.evaluate((src) => {
  const b = [...document.querySelectorAll('button')].find(x => new RegExp(src).test(x.textContent) && !x.disabled);
  if (!b) return false; b.click(); return true;
}, re.source);
const state = (page) => page.evaluate(() => typeof current !== 'undefined' && current && ({
  seed: current.seed, rooms: current.built.rooms.length, things: current.map.things.length, sectors: current.map.sectors.length,
  relief: current.map.heightPlan ? current.map.heightPlan.relief : null,
  climbs: current.map.heightPlan ? current.map.heightPlan.stairs + current.map.heightPlan.lifts : 0,
  custom: !!current.custom, stat: document.getElementById('genstat').textContent, hint: document.getElementById('hint').textContent,
  tag: getComputedStyle(document.getElementById('customtag')).display !== 'none',
  types: [1, 2, 3, 4].map(n => current.map.things.filter(t => t.type === n).length).join(''),
  dm: current.map.things.filter(t => t.type === 11).length,
  monsters: current.map.things.filter(t => t.type >= 3000 || t.type === 9).length }));
const wadSha = (page) => page.evaluate(() => new Promise((res, rej) => {
  const rq = indexedDB.open('jerkwad', 1);
  rq.onupgradeneeded = () => rq.result.createObjectStore('wads');
  rq.onsuccess = () => { const g = rq.result.transaction('wads').objectStore('wads').get('current');
    g.onsuccess = async () => { if (!g.result) return res(null);
      const h = await crypto.subtle.digest('SHA-1', g.result); res([...new Uint8Array(h)].map(b => b.toString(16).padStart(2, '0')).join('') + ':' + g.result.byteLength); };
    g.onerror = () => rej(g.error); };
  rq.onerror = () => rej(rq.error);
}));
const setSel = (page, id, v) => page.evaluate((id, v) => { const e = document.getElementById(id); e.value = v; e.dispatchEvent(new Event('input')); e.dispatchEvent(new Event('change')); }, id, v);

await new Promise(r => server.listen(PORT, r));
const browser = await launch({ args: ['--no-sandbox'] });
try {
  const host = await newPage(browser);
  await host.goto(BASE + '/arena/', { waitUntil: 'load' });
  await sleep(600);
  // 1 ---- styles
  for (const style of ['corridor', 'mixed', 'overlap']) {
    await setSel(host, 'style', style); await setSel(host, 'rooms', '14');
    await click(host, /GENERATE/); await sleep(300);
    const st = await state(host);
    const label = { corridor: 'corridors', mixed: 'mixed', overlap: 'overlapped' }[style];
    want(st && st.stat.includes(label), style + ': the stats line names the style (' + (st && st.stat.slice(0, 60)) + ')');
    want(st && (st.seed & 3) === ['corridor', 'mixed', 'overlap'].indexOf(style), style + ': the seed carries the style');
    want(st && st.types === '1111' && st.dm >= 4, style + ': four player starts and deathmatch starts');
    if (process.env.SHOTS) await (await host.$('#mapview')).screenshot({ path: path.join(process.env.SHOTS, 'arena-' + style + '.png') });
  }
  // 1b ---- terrain (V0.61): the dial, the seed's next two bits, the level
  for (const relief of ['flat', 'steep', 'rolling']) {
    await setSel(host, 'style', 'corridor'); await setSel(host, 'relief', relief);
    await click(host, /GENERATE/); await sleep(300);
    const st = await state(host);
    want(st && ((st.seed >>> 2) & 3) === ['flat', 'rolling', 'steep'].indexOf(relief), relief + ': the seed carries the terrain');
    want(st && st.relief === relief, relief + ': the level was built with it (' + (st && st.relief) + ')');
    want(st && (relief === 'flat' ? (st.climbs === 0 && !/floors span/.test(st.stat)) : (st.climbs > 0 && st.stat.includes(relief) && /floors span/.test(st.stat))),
      relief + ': the stats line says what was built (' + (st && st.stat.slice(0, 90)) + ')');
    if (process.env.SHOTS) await (await host.$('#mapview')).screenshot({ path: path.join(process.env.SHOTS, 'arena-terrain-' + relief + '.png') });
  }
  // back to an overlapped level, on rolling ground, for the round trip
  await setSel(host, 'style', 'overlap'); await click(host, /GENERATE/); await sleep(300);
  // 2 ---- EDIT round trip (that overlap level)
  const before = await state(host);
  await Promise.all([host.waitForNavigation({ waitUntil: 'load' }), click(host, /EDIT IN SHAPESHIFTER/)]);
  await host.waitForFunction(() => /Arena level loaded/.test(document.body.innerText), { timeout: 15000 }).catch(() => {});
  const ed = await host.evaluate(() => ({ url: location.search, text: document.body.innerText,
    arenaBtn: [...document.querySelectorAll('button')].some(b => b.textContent.trim() === 'ARENA') }));
  want(ed.url.includes('arena=1') && ed.arenaBtn, 'EDIT opens the editor in arena mode with an ARENA button');
  want(/Arena level loaded/.test(ed.text), 'the editor says it loaded the arena level');
  if (process.env.SHOTS) await host.screenshot({ path: path.join(process.env.SHOTS, 'arena-editor.png') });
  const toArena = async (page) => {
    const clicked = await click(page, /^\s*ARENA\s*$/);
    await page.waitForFunction(() => location.pathname.includes('/arena/') && document.readyState === 'complete', { timeout: 15000 }).catch(() => {});
    await sleep(1200);
    const at = await page.evaluate(() => location.pathname + ' :: ' + document.body.innerText.slice(0, 240).replace(/\n/g, ' / '));
    if (!at.startsWith('/arena/')) notes.push('ARENA button (clicked ' + clicked + ') left us at ' + at + ' ' + page.errs.join(' | '));
  };
  await toArena(host);
  const after = await state(host);
  want(after && after.custom && after.tag && after.stat.startsWith('hand-made'), 'back in the arena it is shown as a CUSTOM LEVEL');
  want(after && after.relief === before.relief && before.relief === 'rolling', 'the terrain comes back with it (' + before.relief + ' -> ' + (after && after.relief) + ')');
  want(after && after.rooms === before.rooms && after.things === before.things && after.sectors === before.sectors,
    'an unedited round trip loses nothing (rooms ' + before.rooms + '->' + (after && after.rooms) + ', things ' + before.things + '->' + (after && after.things) + ', sectors ' + before.sectors + '->' + (after && after.sectors) + ')');
  // 4 ---- publish the hand-made level, join from a second browser
  await host.evaluate(() => { document.getElementById('pub').checked = true; document.getElementById('lvlname').value = 'flow test'; });
  await sleep(300);                                   // let checkRelay hear the build
  await host.waitForFunction(() => relayBuild >= 6, { timeout: 15000 }).catch(() => {});
  await click(host, /^PLAY$/); await sleep(1500);
  const hostSha = await wadSha(host);
  const hs = await state(host);
  want(/Published/.test(hs.hint), 'the host is told the level was published (' + hs.hint.slice(0, 70) + ')');
  const joiner = await newPage(browser);
  await joiner.goto(BASE + '/arena/', { waitUntil: 'load' });
  await joiner.waitForFunction(() => [...document.querySelectorAll('#lobby button')].some(b => b.textContent === 'JOIN'), { timeout: 20000 }).catch(() => {});
  const row = await joiner.evaluate(() => document.getElementById('lobby').innerText);
  want(/hand-made/.test(row), 'the lobby row says hand-made (' + row.replace(/\s+/g, ' ').slice(0, 60) + ')');
  await click(joiner, /^JOIN$/);
  await joiner.waitForFunction(() => [...document.querySelectorAll('#lobby button')].some(b => /JOINED|ERROR/.test(b.textContent)), { timeout: 30000 }).catch(() => {});
  const joinSha = await wadSha(joiner);
  want(hostSha && hostSha === joinSha, 'HAND-MADE: host and joiner hold the same WAD (' + hostSha + ' vs ' + joinSha + ')');
  // 5 ---- a generated mixed level, same proof
  // (steep: the joiner has to find the lifts in the seed, nowhere else)
  await setSel(host, 'style', 'mixed'); await setSel(host, 'relief', 'steep'); await click(host, /GENERATE/); await sleep(300);
  const g = await state(host);
  want(g && !g.custom && !g.tag, 'GENERATE drops the hand-made level');
  want(g && g.relief === 'steep' && g.climbs > 0, 'the generated level is a steep one (' + (g && g.relief) + ', ' + (g && g.climbs) + ' climbs)');
  await click(host, /^PLAY$/); await sleep(1500);
  const hostSha2 = await wadSha(host);
  await joiner.reload({ waitUntil: 'load' });
  await joiner.waitForFunction(() => [...document.querySelectorAll('#lobby tr')].some(r => /mixed/.test(r.innerText)), { timeout: 20000 }).catch(() => {});
  await joiner.evaluate(() => { const r = [...document.querySelectorAll('#lobby tr')].find(r => /mixed/.test(r.innerText)); r && r.querySelector('button').click(); });
  await joiner.waitForFunction(() => [...document.querySelectorAll('#lobby button')].some(b => /JOINED|ERROR/.test(b.textContent)), { timeout: 30000 }).catch(() => {});
  const joinSha2 = await wadSha(joiner);
  want(hostSha2 && hostSha2 !== hostSha && hostSha2 === joinSha2, 'GENERATED mixed: host and joiner hold the same WAD (' + hostSha2 + ' vs ' + joinSha2 + ')');
  // 6 ---- LOAD .WAD
  const loaded = (page) => page.evaluate(() => (typeof current !== 'undefined' && current && current.imported) ? {
    label: current.imported.label, packed: current.imported.packed.length, stat: document.getElementById('genstat').textContent,
    hint: document.getElementById('hint').textContent, tag: document.getElementById('customtag').textContent,
    play: !document.getElementById('play').disabled, edit: !document.getElementById('edit').disabled,
    types: [1, 2, 3, 4].map(n => current.map.things.filter(t => t.type === n).length).join(''),
    dm: current.map.things.filter(t => t.type === 11).length, lines: current.map.linedefs.length,
    // the preview: how many pixels of the map canvas are not background
    ink: (() => { const c = document.getElementById('mapview'), d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0;
      for (let i = 0; i < d.length; i += 4) if (d[i] + d[i + 1] + d[i + 2] > 60) n++; return n; })() } : null);
  const pickMap = async (page, name) => {
    await (await page.$('#wadfile')).uploadFile(WADFILE);
    await page.waitForFunction(() => document.getElementById('mappick').style.display !== 'none', { timeout: 15000 }).catch(() => {});
    const opts = await page.evaluate(() => [...document.querySelectorAll('#mappick button')].map(b => b.textContent + (b.disabled ? '!' : '')).join(','));
    await page.evaluate((n) => { const b = [...document.querySelectorAll('#mappick button')].find(x => x.textContent === n); b && b.click(); }, name);
    await page.waitForFunction((n) => typeof current !== 'undefined' && current && current.imported && current.imported.label === n, { timeout: 30000 }, name).catch(() => {});
    return opts;
  };
  await host.reload({ waitUntil: 'load' }); await sleep(600);
  await host.waitForFunction(() => relayBuild >= 6, { timeout: 15000 }).catch(() => {});
  const opts = await pickMap(host, 'MAP01');
  want(opts === 'MAP01,MAP12,MAP03!', 'the picker lists the three maps, the Hexen one disabled (' + opts + ')');
  const L1 = await loaded(host);
  want(L1 && /^loaded MAP01 from test-maps\.wad/.test(L1.stat) && L1.tag === 'LOADED MAP', 'MAP01 loads and is labelled a loaded map (' + (L1 && L1.stat.slice(0, 50)) + ')');
  want(L1 && L1.ink > 3000, 'its map is drawn on the Level map (' + (L1 && L1.ink) + ' px)');
  want(L1 && L1.types === '1111' && L1.dm >= 4 && L1.play && L1.edit, 'it has four starts and deathmatch starts, and can be played and edited');
  await host.evaluate(() => { document.getElementById('pub').checked = true; document.getElementById('lvlname').value = 'wad test'; });
  await click(host, /^PLAY$/); await sleep(1500);
  const wSha1 = await wadSha(host);
  want(/Published/.test(await host.evaluate(() => document.getElementById('hint').textContent)), 'a small loaded map publishes');
  await joiner.reload({ waitUntil: 'load' });
  const joinRow = async (re) => {
    await joiner.waitForFunction((src) => [...document.querySelectorAll('#lobby tr')].some(r => new RegExp(src).test(r.innerText)), { timeout: 20000 }, re.source).catch(() => {});
    await joiner.evaluate((src) => { const r = [...document.querySelectorAll('#lobby tr')].find(r => new RegExp(src).test(r.innerText)); r && r.querySelector('button').click(); }, re.source);
    await joiner.waitForFunction(() => [...document.querySelectorAll('#lobby button')].some(b => /JOINED|ERROR/.test(b.textContent)), { timeout: 30000 }).catch(() => {});
    return wadSha(joiner);
  };
  const jSha1 = await joinRow(/WAD TEST/);
  want(wSha1 && wSha1 === jSha1, 'LOADED MAP01: host and joiner hold the same WAD (' + wSha1 + ' vs ' + jSha1 + ')');
  // a big map, and a relay that keeps no levels: it must be said, not dropped in
  // silence. (Two builds were called relay-4; one of them was like that.)
  await pickMap(host, 'MAP12');
  const L2 = await loaded(host);
  want(L2 && L2.packed > 60000, 'MAP12 is a big one, stored in parts (' + (L2 && L2.packed) + ')');
  relayBuildName = 'relay-4';
  await host.evaluate(() => checkRelay());
  want(/relay-4 is out of date/.test(await host.evaluate(() => document.getElementById('relaystat').textContent)), 'an old relay is named as out of date');
  await click(host, /^PLAY$/); await sleep(800);
  const h2 = await host.evaluate(() => document.getElementById('hint').textContent);
  want(/relay-6/.test(h2) && /wrangler deploy/.test(h2) && /Solo play/.test(h2), 'relay-4: publishing it is refused, with the way out (' + h2.slice(0, 90) + ')');
  relayBuildName = 'relay-6';
  await host.evaluate(() => { relayBuild = 0; return checkRelay(); });
  want(!/out of date/.test(await host.evaluate(() => document.getElementById('relaystat').textContent)), 'today\'s relay is not');
  await host.evaluate(() => { document.getElementById('lvlname').value = 'big wad'; });
  await click(host, /^PLAY$/); await sleep(2000);
  const wSha2 = await wadSha(host);
  want(/Published/.test(await host.evaluate(() => document.getElementById('hint').textContent)), 'MAP12 publishes');
  await joiner.reload({ waitUntil: 'load' });
  const jSha2 = await joinRow(/BIG WAD/);
  const row2 = await joiner.evaluate(() => { const r = [...document.querySelectorAll('#lobby tr')].find(r => /BIG WAD/.test(r.innerText)); return r ? r.innerText : ''; });
  want(/loaded map · MAP12/.test(row2), 'the lobby row says it is a loaded map, and which (' + row2.replace(/\s+/g, ' ').slice(0, 60) + ')');
  want(wSha2 && wSha2 !== wSha1 && wSha2 === jSha2, 'LOADED MAP12: host and joiner hold the same WAD (' + wSha2 + ' vs ' + jSha2 + ')');
  // to the editor and back, unchanged
  await Promise.all([host.waitForNavigation({ waitUntil: 'load', timeout: 15000 }).catch(() => {}), click(host, /EDIT IN SHAPESHIFTER/)]);
  await host.waitForFunction(() => /Arena map loaded — MAP12/.test(document.body.innerText), { timeout: 20000 }).catch(() => {});
  want(/Arena map loaded — MAP12/.test(await host.evaluate(() => document.body.innerText)), 'EDIT IN SHAPESHIFTER opens the loaded map in the editor');
  await toArena(host);
  await host.waitForFunction(() => typeof current !== 'undefined' && current && current.imported, { timeout: 20000 }).catch(() => {});
  const L3 = await loaded(host);
  want(L3 && L3.label === 'MAP12' && L3.lines === L2.lines, 'ARENA brings it back as the same loaded map (' + (L3 && L3.label + ', ' + L3.lines + ' lines') + ')');
  await host.evaluate(() => { document.getElementById('pub').checked = false; document.getElementById('players').value = '1'; });
  await click(host, /^PLAY$/); await sleep(1500);
  want((await wadSha(host)) === wSha2, 'and the round trip changed nothing: the same WAD');
  await host.goto(BASE + '/arena/', { waitUntil: 'load' }); await sleep(400);
  // 3 ---- BUILD MY OWN
  await Promise.all([host.waitForNavigation({ waitUntil: 'load', timeout: 15000 }).catch(() => {}), click(host, /BUILD MY OWN/)]);
  await sleep(800);
  const empty = await host.evaluate(() => /PLACE rooms/.test(document.body.innerText));
  want(empty, 'BUILD MY OWN opens an empty editor');
  // place two presets by tapping their chips
  const placed = await host.evaluate(async () => {
    const chips = [...document.querySelectorAll('button')].filter(b => /Combat Arena|Cathedral/.test(b.textContent));
    for (const c of chips.slice(0, 2)) { c.click(); await new Promise(r => setTimeout(r, 250)); }
    return chips.length;
  });
  await sleep(400);
  await toArena(host);
  const own = await state(host);
  want(own && own.custom && own.rooms >= 1, 'a level drawn from nothing arrives in the arena (' + placed + ' chips found, ' + (own && own.rooms) + ' rooms)');
  want(own && own.types === '1111' && own.dm >= 1 && own.monsters > 0, 'the arena stocked the empty level (starts ' + (own && own.types) + ', dm ' + (own && own.dm) + ', monsters ' + (own && own.monsters) + ')');
  if (own) notes.push('own level: ' + own.stat + ' | ' + own.hint);
  want(!host.errs.length && !joiner.errs.length, 'no page errors (' + host.errs.concat(joiner.errs).slice(0, 2).join(' | ') + ')');
} catch (e) { fails.push('the flow stopped: ' + String(e.message).split('\n')[0]); }
finally { await browser.close(); server.close(); fs.rmSync(TMP, { recursive: true, force: true }); }
for (const n of notes) console.log('  ' + n);
if (fails.length) { for (const f of fails) console.log('  ✗ ' + f); console.log('\nFAIL'); process.exit(1); }
console.log('OK — styles, editor round trip, build-your-own, loaded maps, and host/joiner WADs match for hand-made, generated and loaded levels');
