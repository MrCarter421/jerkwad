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
//
//   node scripts/check-arena-flow.mjs        exit 2 = could not run here
//   PUPPETEER=puppeteer-core REACT_UMD=<dir holding react/ and react-dom/>
// ============================================================================
import http from 'http'; import fs from 'fs'; import path from 'path'; import { createRequire } from 'module';
import { fileURLToPath } from 'url';
import { Lobby } from '../workers/doom-relay/index.mjs';
const require = createRequire(import.meta.url);
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
let puppeteer, reactJs, reactDomJs;
try {
  puppeteer = require(process.env.PUPPETEER || 'puppeteer');
  const dir = process.env.REACT_UMD;
  reactJs = fs.readFileSync(dir ? path.join(dir, 'react/umd/react.production.min.js') : require.resolve('react/umd/react.production.min.js'), 'utf8');
  reactDomJs = fs.readFileSync(dir ? path.join(dir, 'react-dom/umd/react-dom.production.min.js') : require.resolve('react-dom/umd/react-dom.production.min.js'), 'utf8');
} catch (e) { console.log('SKIPPED — needs puppeteer and React 18 UMD locally (' + e.message.split('\n')[0] + ')'); process.exit(2); }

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
const want = (cond, what) => { if (!cond) fails.push(what); return cond; };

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
        if (u.pathname === '/api/health') body = JSON.stringify({ ok: true, build: 'relay-4' });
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
const browser = await puppeteer.launch({ executablePath: process.env.CHROME || '/opt/pw-browsers/chromium', args: ['--no-sandbox'] });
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
  await sleep(300);                                   // let checkRelay see relay-4
  await host.waitForFunction(() => relayBuild >= 4, { timeout: 15000 }).catch(() => {});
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
finally { await browser.close(); server.close(); }
for (const n of notes) console.log('  ' + n);
if (fails.length) { for (const f of fails) console.log('  ✗ ' + f); console.log('\nFAIL'); process.exit(1); }
console.log('OK — styles, editor round trip, build-your-own, and host/joiner WADs match for hand-made and generated levels');
