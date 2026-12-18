#!/usr/bin/env node
// ============================================================================
// check-editor-heights.mjs — the editor's height controls, in a real browser
// (V0.61). The generator is covered by check-heights.js; this is the part a
// thumb touches.
//
//   A. FLOOR    select a room, pin its floor with ▲ / ▼, clear it again
//               (and the header still fits a 360-wide phone)
//   B. WINDOW   CONNECT -> WINDOW between two rooms that already share a
//               corridor: both links exist
//   C. BUILD    the built level has the pinned floor, a climb and the window,
//               and says so; the relief button cycles FLAT / ROLLING / STEEP
//   D. ARENA    the level arrives on the arena page with the pin and the
//               window still in it
//   E. ETHER    Relief on the EtherWad panel gives a level with height;
//               EDIT IN SHAPESHIFTER keeps the relief AND the seed, so BUILD
//               there reports the very same floors the generator showed
//
//   node scripts/check-editor-heights.mjs        exit 2 = could not run here
//   PUPPETEER=puppeteer-core REACT_UMD=<dir holding react/ and react-dom/>
// ============================================================================
import http from 'http'; import fs from 'fs'; import path from 'path'; import { createRequire } from 'module';
import { fileURLToPath } from 'url';
const require = createRequire(import.meta.url);
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
let puppeteer, reactJs, reactDomJs;
try {
  puppeteer = require(process.env.PUPPETEER || 'puppeteer');
  const dir = process.env.REACT_UMD;
  reactJs = fs.readFileSync(dir ? path.join(dir, 'react/umd/react.production.min.js') : require.resolve('react/umd/react.production.min.js'), 'utf8');
  reactDomJs = fs.readFileSync(dir ? path.join(dir, 'react-dom/umd/react-dom.production.min.js') : require.resolve('react-dom/umd/react-dom.production.min.js'), 'utf8');
} catch (e) { console.log('SKIPPED — needs puppeteer and React 18 UMD locally (' + e.message.split('\n')[0] + ')'); process.exit(2); }

const MIME = { '.html': 'text/html', '.js': 'text/javascript' };
const server = http.createServer((rq, rs) => {
  let p = path.join(ROOT, decodeURIComponent(rq.url.split('?')[0]));
  if (!p.startsWith(ROOT)) { rs.writeHead(403); return rs.end(); }
  if (fs.existsSync(p) && fs.statSync(p).isDirectory()) p = path.join(p, 'index.html');
  if (!fs.existsSync(p)) { rs.writeHead(404); return rs.end('nf'); }
  rs.writeHead(200, { 'Content-Type': MIME[path.extname(p)] || 'application/octet-stream' });
  fs.createReadStream(p).pipe(rs);
});
const PORT = 8197, BASE = 'http://localhost:' + PORT;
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
  page.on('request', (rq) => {
    const u = new URL(rq.url());
    try {
      if (u.hostname === 'unpkg.com') return rq.respond({ status: 200, contentType: 'text/javascript', headers: { 'Access-Control-Allow-Origin': '*' }, body: u.pathname.includes('react-dom') ? reactDomJs : reactJs });
      // EtherWad's entropy: a fixed kilobyte, so the run does not depend on the network
      if (u.hostname === 'www.random.org') return rq.respond({ status: 200, contentType: 'text/plain', headers: { 'Access-Control-Allow-Origin': '*' },
        body: Array.from({ length: 1000 }, (_, i) => (i * 73 + 41) % 256).join('\n') + '\n' });
      if (u.hostname !== 'localhost') return rq.respond({ status: 204, headers: { 'Access-Control-Allow-Origin': '*' }, body: '' });
      rq.continue();
    } catch (e) { try { rq.abort(); } catch (e2) {} }
  });
  return page;
}
// a button by its exact (trimmed) text, or by a pattern
const click = (page, what) => page.evaluate((src, exact) => {
  const b = [...document.querySelectorAll('button')].find(x => !x.disabled && (exact ? x.textContent.trim() === src : new RegExp(src).test(x.textContent)));
  if (!b) return false; b.click(); return true;
}, typeof what === 'string' ? what : what.source, typeof what === 'string');
const btn = (page, re) => page.evaluate((src) => { const b = [...document.querySelectorAll('button')].find(x => new RegExp(src).test(x.textContent)); return b ? b.textContent.trim() : null; }, re.source);
const text = (page) => page.evaluate(() => document.body.innerText);
const floorBtn = (page) => btn(page, /^\s*FLOOR /);
const reliefBtn = (page) => btn(page, /FLAT|ROLLING|STEEP/);
// BUILD is one, two or three taps (the P1 warning, the exit warning, the build)
const build = async (page) => {
  for (let k = 0; k < 3; k++) {
    if (!(await click(page, 'BUILD'))) break;
    await sleep(250);
    await page.waitForFunction(() => !/Working|Building/.test(document.body.innerText), { timeout: 30000 }).catch(() => {});
    await sleep(350);
    if (await btn(page, /^\s*BACK\s*$/)) return true;
  }
  return !!(await btn(page, /^\s*BACK\s*$/));
};
const heightsOf = (t) => { const m = /Heights: ([^.]*)\./.exec(t); return m ? m[1] : null; };

await new Promise(r => server.listen(PORT, r));
const browser = await puppeteer.launch({ executablePath: process.env.CHROME || '/opt/pw-browsers/chromium', args: ['--no-sandbox'] });
try {
  // ---- A. two rooms, 384 apart, handed to the editor the way the arena does
  const page = await newPage(browser);
  await page.goto(BASE + '/arena/', { waitUntil: 'load' });
  await page.evaluate(() => localStorage.setItem('jerkwadArenaEdit', JSON.stringify({
    rooms: [{ id: 'a', type: 'square', cx: 0, cy: 0, w: 512, h: 512, feature: 'none' },
            { id: 'b', type: 'square', cx: 896, cy: 0, w: 512, h: 512, feature: 'none' }],
    connections: [], things: [], seed: 99, mood: 'classic', relief: 'flat' })));
  await page.goto(BASE + '/?arena=1', { waitUntil: 'load' });
  await page.waitForFunction(() => /Arena level loaded/.test(document.body.innerText), { timeout: 15000 }).catch(() => {});
  want(/Arena level loaded/.test(await text(page)), 'the editor loaded the two-room level');
  want(/FLAT/.test(await reliefBtn(page) || ''), 'a level that arrives flat shows FLAT (' + (await reliefBtn(page)) + ')');
  want(!(await floorBtn(page)), 'no FLOOR control until a room is selected');
  // the header carries one more control than it did: on a 360-wide phone
  // every one of them still has to be on the screen
  await page.setViewport({ width: 360, height: 800, deviceScaleFactor: 1 }); await sleep(150);
  const hdr = await page.evaluate(() => [...document.querySelectorAll('button')].filter(b => /^(ARENA|BUILD|.?(FLAT|ROLLING|STEEP)|.?(BRIGHT|CLASSIC|DARK))$/.test(b.textContent.trim()))
    .map(b => { const r = b.getBoundingClientRect(); return { t: b.textContent.trim().replace(/[^A-Z]/g, ''), ok: r.left >= 0 && r.right <= innerWidth && r.width > 20 }; }));
  want(hdr.length === 4 && hdr.every(h => h.ok), 'at 360 wide the header buttons are all on screen (' + hdr.map(h => h.t + (h.ok ? '' : ' OFF')).join(' ') + ')');
  await page.setViewport({ width: 420, height: 900, deviceScaleFactor: 1 }); await sleep(150);

  // Find the two rooms on the canvas by tapping: a room that is hit shows
  // the FLOOR control. Pin the first one found so the second can be told apart.
  const pts = await page.evaluate(() => {
    const c = document.querySelector('canvas'), r = c.getBoundingClientRect(), out = [];
    for (let gy = 1; gy < 12; gy++) for (let gx = 1; gx < 10; gx++) {
      const x = Math.round(r.left + r.width * gx / 10), y = Math.round(r.top + r.height * gy / 12);
      if (document.elementFromPoint(x, y) === c) out.push([x, y]);
    }
    return out;
  });
  let pX = null, pY = null;
  for (const [x, y] of pts) {
    await page.mouse.click(x, y); await sleep(60);
    const f = await floorBtn(page);
    if (!f) continue;
    if (!pX && f === 'FLOOR AUTO') {
      pX = [x, y];
      for (let k = 0; k < 6; k++) { await click(page, '▲'); await sleep(40); }
      want((await floorBtn(page)) === 'FLOOR +96', 'six taps on ▲ pin the floor at +96 (' + (await floorBtn(page)) + ')');
      await click(page, '▼'); await sleep(40);
      want((await floorBtn(page)) === 'FLOOR +80', '▼ lowers it by 16 (' + (await floorBtn(page)) + ')');
      await click(page, '▲'); await sleep(40);
    } else if (pX && f === 'FLOOR AUTO') { pY = [x, y]; break; }
  }
  want(pX && pY, 'both rooms can be selected on the canvas (' + JSON.stringify([pX, pY]) + ')');
  if (pX && pY) {
    // the second room: pin, then tap the label to hand it back to the plan
    await click(page, '▼'); await sleep(40);
    want((await floorBtn(page)) === 'FLOOR -16', 'a floor can be pinned below zero (' + (await floorBtn(page)) + ')');
    await click(page, /^\s*FLOOR /); await sleep(60);
    want((await floorBtn(page)) === 'FLOOR AUTO', 'tapping the label clears the pin (' + (await floorBtn(page)) + ')');

    // ---- B. a corridor, then a window, between the same two rooms
    await click(page, 'CONNECT'); await sleep(100);
    await page.mouse.click(...pX); await sleep(80); await page.mouse.click(...pY); await sleep(400);
    want(/2r \/ 1c/.test(await text(page)), 'CONNECT draws a corridor between them');
    await click(page, 'WINDOW'); await sleep(100);
    want(/WINDOW: tap two rooms that face each other/.test(await text(page)), 'WINDOW explains itself');
    await page.mouse.click(...pX); await sleep(80); await page.mouse.click(...pY); await sleep(600);
    const afterWin = await text(page);
    want(/2r \/ 2c/.test(afterWin), 'a WINDOW can share a pair of rooms with a corridor (' + (/(\dr \/ \dc)/.exec(afterWin) || [])[1] + ')');

    // ---- C. BUILD
    want(await build(page), 'BUILD finishes');
    const built = await text(page), h = heightsOf(built);
    want(h && /floors span 96/.test(h), 'the built level has the pinned floor in it (' + h + ')');
    want(h && /1 (stair|lift)/.test(h), 'the corridor between two floors became a climb (' + h + ')');
    want(h && /1 window/.test(h), 'the window was built (' + h + ')');
    want(!/⚠|broken|issue/i.test((/Heights:[^\n]*/.exec(built) || [''])[0]) && !/walk check found/i.test(built), 'the walk check is happy with stairs and a window');
    if (h) notes.push('hand-made: ' + h);
    if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, 'editor-heights-built.png') });
    await click(page, 'BACK'); await sleep(200);
    const seen = [];
    for (let k = 0; k < 3; k++) { await click(page, /FLAT|ROLLING|STEEP/); await sleep(60); seen.push((await reliefBtn(page) || '').replace(/[^A-Z]/g, '')); }
    want(seen.join(',') === 'ROLLING,STEEP,FLAT', 'the relief button cycles FLAT -> ROLLING -> STEEP -> FLAT (' + seen.join(',') + ')');
    if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, 'editor-heights.png') });

    // ---- D. over to the arena
    await click(page, 'ARENA');
    await page.waitForFunction(() => location.pathname.includes('/arena/') && document.readyState === 'complete' && typeof current !== 'undefined' && current, { timeout: 15000 }).catch(() => {});
    await sleep(600);
    const ar = await page.evaluate(() => (typeof current !== 'undefined' && current && current.custom) ? {
      elev: current.custom.rooms.map(r => r.elev === undefined ? null : r.elev),
      kinds: current.custom.connections.map(c => c.kind).sort().join(','),
      hp: { relief: current.map.heightPlan.relief, windows: current.map.heightPlan.windows, climbs: current.map.heightPlan.stairs + current.map.heightPlan.lifts,
        floors: current.map.heightPlan.rooms.map(r => r.floor) },
      stat: document.getElementById('genstat').textContent, play: !document.getElementById('play').disabled } : null);
    want(ar, 'the level arrives on the arena page as a hand-made one');
    if (ar) {
      want(ar.elev.filter(v => v === 96).length === 1 && ar.elev.filter(v => v === null).length === 1, 'one room arrives pinned at 96, the other free (' + JSON.stringify(ar.elev) + ')');
      want(ar.kinds === 'corridor,window', 'the corridor and the window both arrive (' + ar.kinds + ')');
      want(ar.hp.windows === 1 && ar.hp.climbs === 1 && Math.max(...ar.hp.floors) - Math.min(...ar.hp.floors) === 96, 'and the arena builds them (' + JSON.stringify(ar.hp) + ')');
      want(/floors span 96/.test(ar.stat) && ar.play, 'the arena says so and lets you PLAY (' + ar.stat.slice(0, 80) + ')');
    }
  }
  want(!page.errs.length, 'no page errors in the editor (' + page.errs.slice(0, 2).join(' | ') + ')');

  // ---- E. EtherWad: Relief -> a level with height -> the editor, same floors
  for (const relief of ['steep', 'rolling', 'flat']) {
    const p2 = await newPage(browser);
    await p2.goto(BASE + '/', { waitUntil: 'load' });
    await sleep(400);
    await click(p2, 'ETHER'); await sleep(500);
    const set = await p2.evaluate((relief) => {
      const lab = [...document.querySelectorAll('label')].find(l => l.textContent.trim() === 'Relief');
      const sel = lab && lab.parentNode.querySelector('select');
      if (!sel) return false;
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(sel, relief);
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      return sel.value;
    }, relief);
    want(set === relief, relief + ': EtherWad has a Relief select (' + set + ')');
    await click(p2, /GENERATE LEVEL/);
    await p2.waitForFunction(() => /EDIT IN SHAPESHIFTER →/.test(document.body.innerText) && /monsters/.test(document.body.innerText), { timeout: 60000 }).catch(() => {});
    await sleep(500);
    const et = await text(p2), span = (/floors span \d+ \([^)]*\)/.exec(et) || /floors span \d+/.exec(et) || [null])[0];
    if (relief === 'flat') want(!span, 'flat: the generator reports no height (' + span + ')');
    else want(span, relief + ': the generator reports the height it built');
    await click(p2, /EDIT IN SHAPESHIFTER/); await sleep(700);
    want(new RegExp(relief.toUpperCase()).test(await reliefBtn(p2) || ''), relief + ': the editor opens on the same relief (' + (await reliefBtn(p2)) + ')');
    want(await build(p2), relief + ': BUILD finishes in the editor');
    const eh = heightsOf(await text(p2));
    if (relief === 'flat') want(!eh, 'flat: the editor builds it flat (' + eh + ')');
    else {
      want(eh && span && eh === span, relief + ': the editor builds the same floors the generator showed (' + span + ' vs ' + eh + ')');
      if (eh) notes.push(relief + ': ' + eh);
    }
    want(!p2.errs.length, relief + ': no page errors (' + p2.errs.slice(0, 2).join(' | ') + ')');
    await p2.close();
  }
} catch (e) { fails.push('the flow stopped: ' + String(e.message).split('\n')[0]); }
finally { await browser.close(); server.close(); }
for (const n of notes) console.log('  ' + n);
if (fails.length) { for (const f of fails) console.log('  ✗ ' + f); console.log('\nFAIL'); process.exit(1); }
console.log('OK — floors pin, windows link, the relief dial reaches the build, and the arena and EtherWad hand-offs keep all of it');
