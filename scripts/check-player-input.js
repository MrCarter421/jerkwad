#!/usr/bin/env node
// ============================================================================
// check-player-input.js — the touch controls (player build P17), driven with
// real multi-touch in an emulated phone. A stub stands in for the engine; the
// test listens for the same synthetic key events the engine would receive and
// tracks which keys are DOWN after each gesture.
//
//   forward 38 · back 40 · turn 37/39 · sidestep 188/190 · run 16 · fire 17
//
//   - the wheel: up walks, left/right turn (gradually), a corner does both
//   - STRAFE and RUN are two small buttons under FIRE; holding STRAFE turns the
//     wheel's left/right into sidesteps, live — never with a turn and a
//     sidestep both down; holding RUN runs; two fingers hold both
//   - a quick TAP locks either one, and a second tap unlocks
//   - FIRE works at the same time as the wheel and a lock (three fingers' worth)
//   - A LONG PRESS IS NOT A GESTURE: every control consumes its touchstart, no
//     text can be selected, no context menu, and a thumb held on the wheel for
//     a second and a half is still walking
//   - a touch whose end never arrives is released the next time no finger is
//     on the glass; lifting everything leaves no key stuck down
//   - the netgame's notices let touches through, and its screens' buttons work
//   - nothing overlaps, in landscape and portrait
//
//   node scripts/check-player-input.js          exit 2 = no browser here
//   PLAY_PAGE=<old page> ...                    negative control
// ============================================================================
const http = require('http'), fs = require('fs'), path = require('path');
const { launch } = require('./lib/browser.js');
const ROOT = path.join(__dirname, '..'), PORT = +(process.env.PORT || 8196);
const PLAY_PAGE = process.env.PLAY_PAGE || null;       // negative control: an older player page
const STUB = `(function(){ Module.addRunDependency=function(){}; Module.removeRunDependency=function(){};
  window.FS={createDataFile:function(){}}; var c=Module.canvas; c.width=innerWidth; c.height=innerHeight;
  try{(Module.preRun||[]).forEach(function(f){f();});}catch(e){}
  if(Module.onRuntimeInitialized)Module.onRuntimeInitialized(); (Module.postRun||[]).forEach(function(f){f();}); })();`;
const server = http.createServer((rq, rs) => {
  const u = rq.url.split('?')[0];
  if (PLAY_PAGE && (u === '/play/' || u === '/play/index.html')) { rs.writeHead(200, { 'Content-Type': 'text/html' }); return rs.end(fs.readFileSync(PLAY_PAGE)); }
  if (/(fast-doom|websockets-doom)\.js$/.test(u)) { rs.writeHead(200, { 'Content-Type': 'text/javascript' }); return rs.end(STUB); }
  if (u === '/play/freedoom2.wad') { rs.writeHead(200); return rs.end(Buffer.alloc(64)); }
  let p = path.join(ROOT, decodeURIComponent(u));
  if (fs.existsSync(p) && fs.statSync(p).isDirectory()) p = path.join(p, 'index.html');
  if (!fs.existsSync(p)) { rs.writeHead(404); return rs.end('nf'); }
  rs.writeHead(200, { 'Content-Type': path.extname(p) === '.html' ? 'text/html' : 'application/octet-stream' });
  fs.createReadStream(p).pipe(rs);
});
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

(async () => {
  await new Promise(r => server.listen(PORT, r));
  const browser = await launch({ args: ['--no-sandbox'] });
  let failures = 0;
  const report = (ok, label, detail) => { console.log('   ' + (ok ? '✓' : '✗') + ' ' + label + (detail ? '   ' + detail : '')); if (!ok) failures++; };
  for (const vp of [{ name: 'iPhone 14 landscape', width: 844, height: 390 }, { name: 'Pixel 7 portrait', width: 412, height: 915 }]) {
    console.log('\n' + vp.name);
    const ctx = await browser.createBrowserContext();
    const page = await ctx.newPage();
    await page.emulate({ viewport: { width: vp.width, height: vp.height, isMobile: true, hasTouch: true, deviceScaleFactor: 2 },
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148' });
    await page.evaluateOnNewDocument(() => {
      window.__down = new Set(); window.__clash = 0;
      window.addEventListener('keydown', (e) => { window.__down.add(e.keyCode);
        const d = window.__down; if ((d.has(37) && d.has(188)) || (d.has(39) && d.has(190)) || (d.has(37) && d.has(39)) || (d.has(38) && d.has(40))) window.__clash++; }, true);
      window.addEventListener('keyup', (e) => { window.__down.delete(e.keyCode); window.__log.push([performance.now(), e.keyCode, 0]); }, true);
      window.__log = []; window.__gest = { ctx: 0, sel: 0, selstart: 0, unconsumed: [] };
      // bubble phase on window = after every handler on the page has had its say
      window.addEventListener('contextmenu', (e) => { if (!e.defaultPrevented) window.__gest.ctx++; });
      window.addEventListener('selectstart', (e) => { if (!e.defaultPrevented) window.__gest.selstart++; });
      window.addEventListener('touchstart', (e) => { if (!e.defaultPrevented) window.__gest.unconsumed.push(e.target.id || e.target.className || e.target.tagName); });
      document.addEventListener('selectionchange', () => { if (String(getSelection())) window.__gest.sel++; });
      window.addEventListener('keydown', (e) => { window.__log.push([performance.now(), e.keyCode, 1]); }, true);
    });
    await page.goto(`http://localhost:${PORT}/play/`, { waitUntil: 'networkidle2' });
    await sleep(700);
    const cdp = await page.createCDPSession();
    const fingers = new Map();                                   // id -> {x, y}
    // one event per finger that changed, carrying just that finger — the
    // way a real touchscreen (and puppeteer's own TouchHandle) reports it
    const send = (type, id) => { const p = fingers.get(id);
      return cdp.send('Input.dispatchTouchEvent', { type, touchPoints: [{ x: Math.round(p.x), y: Math.round(p.y), id, radiusX: 8, radiusY: 8, force: 1 }] }); };
    const put = async (id, p) => { const had = fingers.has(id); fingers.set(id, p); await send(had ? 'touchMove' : 'touchStart', id); await sleep(40); };
    const lift = async (id) => { await send('touchEnd', id); fingers.delete(id); await sleep(40); };
    const down = () => page.evaluate(() => [...window.__down].sort((a, b) => a - b).join(','));
    const box = (sel) => page.evaluate((sel) => { const e = document.querySelector(sel); if (!e) return null; const r = e.getBoundingClientRect();
      return { x: r.left, y: r.top, w: r.width, h: r.height, cx: r.left + r.width / 2, cy: r.top + r.height / 2 }; }, sel);
    const W = await box('#wheel'), SB = await box('button#mod-strafe'), RB = await box('button#mod-run'), F = await box('#acts .fire'), U = await box('#acts .use'), P = await box('#acts .wpn');
    if (!W || !SB || !RB) { report(false, 'the page has a motion wheel and separate STRAFE and RUN buttons'); await ctx.close(); continue; }
    const at = (fx, fy) => ({ x: W.cx + fx * W.w / 2, y: W.cy + fy * W.h / 2 });
    const STRAFE = { x: SB.cx, y: SB.cy }, RUN = { x: RB.cx, y: RB.cy };
    const expect = async (label, want) => { const got = await down(); report(got === want, label, got === want ? '' : 'keys down: [' + got + '] expected [' + want + ']'); };

    // layout
    const boxes = { wheel: W, STRAFE: SB, RUN: RB, FIRE: F, USE: U, WPN: P };
    const names = Object.keys(boxes); let overlap = null;
    for (let i = 0; i < names.length; i++) for (let j = i + 1; j < names.length; j++) {
      const a = boxes[names[i]], b = boxes[names[j]];
      if (a.x < b.x + b.w - 1 && b.x < a.x + a.w - 1 && a.y < b.y + b.h - 1 && b.y < a.y + a.h - 1) overlap = names[i] + ' / ' + names[j];
    }
    report(!overlap, 'no two controls overlap', overlap || '');
    report(Object.values(boxes).every(b => b.x >= 0 && b.y >= 0 && b.x + b.w <= vp.width + 0.5 && b.y + b.h <= vp.height + 0.5), 'every control is on the screen');
    report(W.cx < vp.width / 2 && F.cx > vp.width / 2, 'the wheel is on the left, FIRE on the right');
    report(SB.y >= F.y + F.h && RB.y >= F.y + F.h && SB.x + SB.w <= RB.x && Math.abs((SB.x + RB.x + RB.w) / 2 - F.cx) <= 8,
      'STRAFE and RUN sit side by side directly under FIRE', 'fire ' + Math.round(F.x) + '..' + Math.round(F.x + F.w) + ', strafe ' + Math.round(SB.x) + ', run ' + Math.round(RB.x) + '..' + Math.round(RB.x + RB.w));
    report(SB.w < F.w && RB.w < F.w && SB.w >= 44 && SB.h >= 44 && RB.w >= 44 && RB.h >= 44 && W.w >= 150 && F.w >= 60,
      'they are smaller than FIRE and still thumb-sized', 'wheel ' + W.w + ', fire ' + F.w + ', strafe ' + SB.w + 'x' + SB.h + ', run ' + RB.w + 'x' + RB.h);

    // the wheel
    await put(1, at(0, 0));        await expect('wheel touched at the centre: nothing', '');
    await put(1, at(0, -0.8));     await expect('push up: forward', '38');
    await put(1, at(1, 0));        await expect('push right to the rim: turn right, held', '39');
    await put(1, at(-0.7, -0.7));  await expect('up-left corner: forward + turn left', '37,38');
    await put(1, at(0, 0.8));      await expect('pull down: back', '40');
    await put(1, at(3, 0));        await expect('thumb slides off the ring: still turning right', '39');
    // strafe, held
    await put(2, STRAFE);          await expect('hold STRAFE: the turn becomes a sidestep', '190');
    await put(1, at(-0.8, -0.6));  await expect('...forward + sidestep left', '38,188');
    await sleep(320);              // a HOLD: longer than the 260 ms that counts as a tap
    await lift(2);                 await expect('release STRAFE: back to turning', '37,38');
    // run, and both with two fingers
    await put(2, RUN);             await expect('hold RUN: run + what the wheel says', '16,37,38');
    await put(5, STRAFE);          await expect('a second finger on STRAFE: run AND strafe', '16,38,188');
    await sleep(320);
    await lift(2);                 await expect('lift RUN: strafe only', '38,188');
    await lift(5);                 await expect('lift STRAFE: neither', '37,38');
    // taps lock
    const tap = async (p) => { await put(3, p); await lift(3); };
    await tap(STRAFE);             await expect('tap STRAFE: strafe is locked', '38,188');
    await put(4, { x: F.cx, y: F.cy }); await expect('FIRE with the freed thumb, strafe still locked', '17,38,188');
    await lift(4);
    await tap(RUN);                await expect('tap RUN as well: both locked', '16,38,188');
    report(await page.evaluate(() => document.getElementById('mod-strafe').classList.contains('locked') && document.getElementById('mod-run').classList.contains('locked')), 'both buttons show their lock');
    await tap(STRAFE);             await expect('tap STRAFE again: unlocked, run stays', '16,37,38');
    await tap(RUN);                await expect('tap RUN again: unlocked', '37,38');
    await lift(1);                 await expect('lift the wheel: nothing is down', '');
    // gradual turning: the share of time the turn key is down grows with the push
    const duty = async (fx, fy, key, ms) => {
      await put(1, at(fx, fy));
      const t0 = await page.evaluate(() => { window.__log.length = 0; return performance.now(); });
      const wasDown = (await down()).split(',').includes(String(key));
      await sleep(ms || 1500);
      return page.evaluate((key, t0, wasDown) => { const t1 = performance.now(); let on = wasDown, last = t0, sum = 0, ups38 = 0, pulses = 0;
        for (const [t, k, d] of window.__log) { if (k === 38 && !d) ups38++; if (k !== key) continue; if (on) sum += t - last; last = t; if (d && !on) pulses++; on = !!d; }
        if (on) sum += t1 - last; return { duty: sum / (t1 - t0), ups38, pulses }; }, key, t0, wasDown);
    };
    const d0 = await duty(0.1, 0, 39), d1 = await duty(0.35, 0, 39), d2 = await duty(0.55, 0, 39), d3 = await duty(0.75, 0, 39), d4 = await duty(0.88, 0, 39), d5 = await duty(1, 0, 39);
    const ds = [d0, d1, d2, d3, d4, d5].map(d => d.duty);
    const pct = ds.map(d => Math.round(d * 100) + '%').join(' ');
    report(ds[0] === 0, 'a nudge inside the dead zone does not turn', pct);
    report(ds[1] > 0.01 && ds[1] < 0.3, 'a light push turns slowly', pct);
    report(ds.every((d, i) => i === 0 || d > ds[i - 1] + 0.01), 'the further the push, the more the turn key is down', pct);
    report(ds[5] > 0.97, 'at the rim the key is simply held', pct);
    report(d2.pulses >= 8, 'a half push is many short pulses, not a few long ones', d2.pulses + ' pulses in 1.5 s');
    const dl = await duty(-0.55, 0, 37);
    report(Math.abs(dl.duty - ds[2]) < 0.12, 'left turns like right', Math.round(dl.duty * 100) + '% vs ' + Math.round(ds[2] * 100) + '%');
    const df = await duty(0.35, -0.9, 39);
    report(df.duty > 0.02 && df.duty < 0.6 && df.ups38 === 0 && (await down()).split(',').includes('38'), 'walking forward while turning gently: forward never lets go', Math.round(df.duty * 100) + '%, forward released ' + df.ups38 + 'x');
    await put(2, STRAFE); await sleep(320);
    const dsf = await duty(0.55, 0, 39, 700);
    report(dsf.duty === 0 && dsf.pulses === 0, 'with STRAFE held there are no turn pulses at all');
    await expect('...and the sidestep is steady', '190');
    await lift(2); await lift(1); await sleep(120);
    await expect('lift everything: nothing is down', '');
    // a long press must not become the browser's gesture
    await page.evaluate(() => { document.getElementById('hint').textContent = 'Some words a long press could select'; });
    const H = await box('#hint'), C = await box('canvas');
    await put(1, at(0, -0.8)); await sleep(1500);
    await expect('a thumb held on the wheel for 1.5 s is still walking', '38');
    await lift(1);
    for (const [, p] of [['tick', at(0, -0.78)], ['strafe', STRAFE], ['run', RUN], ['fire', { x: F.cx, y: F.cy }], ['picture', { x: C.cx, y: C.cy }], ['hint', { x: H.cx, y: H.cy }]]) {
      await put(6, p); await sleep(900); await lift(6); }
    await sleep(350);              // long holds on STRAFE / RUN are holds, not taps: nothing is locked
    await expect('long presses on every control, the picture and the hint text: nothing left down', '');
    const g = await page.evaluate(() => ({ ...window.__gest, selNow: String(getSelection()) }));
    const padMiss = g.unconsumed.filter(t => t !== 'hint');
    report(padMiss.length === 0, 'the wheel, every button and the picture consume their touchstart (no long-press gesture)', padMiss.length ? 'not consumed: ' + [...new Set(padMiss)].join(', ') : '');
    report(g.ctx === 0, 'no context menu was allowed', g.ctx ? g.ctx + ' got through' : '');
    report(g.selstart === 0 && g.sel === 0 && g.selNow === '', 'no text could be selected anywhere', 'selectstart ' + g.selstart + ', selections ' + g.sel);
    report(await page.evaluate(() => [...document.querySelectorAll('body *')].every(e => { const u = getComputedStyle(e).userSelect || getComputedStyle(e).webkitUserSelect; return u === 'none'; })), 'nothing on the page is selectable text');
    // WPN is a touch too now (a consumed touchstart never becomes a click)
    const w0 = await page.evaluate(() => window.__log.filter((l, i, a) => l[1] >= 49 && l[1] <= 55 && l[2] && !(i && a[i - 1][1] === l[1] && a[i - 1][2] === l[2] && l[0] - a[i - 1][0] < 20)).length);
    await put(6, { x: P.cx, y: P.cy }); await lift(6); await sleep(120);
    const w1 = await page.evaluate(() => window.__log.filter((l, i, a) => l[1] >= 49 && l[1] <= 55 && l[2] && !(i && a[i - 1][1] === l[1] && a[i - 1][2] === l[2] && l[0] - a[i - 1][0] < 20)).length);
    report(w1 === w0 + 1, 'a tap on WPN picks the next weapon, once', (w1 - w0) + ' weapon keys');
    // a touch whose end never arrives
    const lost = await page.evaluate((x, y) => { try { wheelBegin('t99', x, y); return true; } catch (e) { return false; } }, at(0, -0.8).x, at(0, -0.8).y);
    if (lost) {
      await expect('a touch the page never sees end: still walking...', '38');
      await put(6, { x: F.cx, y: F.cy }); await lift(6);
      await expect('...until the next time no finger is on the glass', '');
    } else report(false, 'a touch whose end never arrives is released on the next lift', 'the page has no wheelBegin');
    await tap(RUN); await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    await expect('losing focus releases a locked run', '');
    // the notices and screens of a running netgame (P13) over these controls:
    // a notice must not eat a touch, and a screen's buttons must still get one
    const overlays = await page.evaluate(() => typeof showStall === 'function' && typeof showNetLost === 'function');
    if (overlays) {
      await page.evaluate(() => { runLocked = false; applyRunLock(); showStall(true); });
      await put(1, at(0, -0.8)); await expect('the wheel works under the "waiting for another player" notice', '38'); await lift(1);
      await page.evaluate(() => { showStall(false); showNetLost('nothing heard for too long'); });
      const K = await box('#netlost button');
      await put(1, { x: K.cx, y: K.cy }); await lift(1); await sleep(400);
      report(await page.evaluate(() => !document.getElementById('netlost')), 'KEEP PLAYING ALONE on the "no longer in the netgame" screen answers a tap');
      await put(1, at(0, -0.8)); await expect('...and the wheel is there again behind it', '38'); await lift(1);
      await expect('...with nothing left down', '');
    } else report(false, 'the page has the in-game notices');
    const clash = await page.evaluate(() => window.__clash);
    report(clash === 0, 'a turn and a sidestep (or both turns) were never down together', clash ? clash + ' times' : '');
    await ctx.close();
  }
  await browser.close(); server.close();
  console.log(failures ? '\nFAIL — ' + failures + ' check(s)' : '\nOK — wheel, STRAFE, RUN, locks and FIRE all behave, a long press is not a gesture, and nothing sticks');
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
