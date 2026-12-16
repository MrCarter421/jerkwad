#!/usr/bin/env node
// ============================================================================
// check-player-input.js — the touch controls (player build P16), driven with
// real multi-touch in an emulated phone. A stub stands in for the engine; the
// test listens for the same synthetic key events the engine would receive and
// tracks which keys are DOWN after each gesture.
//
//   forward 38 · back 40 · turn 37/39 · sidestep 188/190 · run 16 · fire 17
//
//   - the wheel: up walks, left/right turn, a corner does both, centre is still
//   - holding STRAFE turns the wheel's left/right into sidesteps, live, and
//     releasing it turns them back — never with a turn and a sidestep both down
//   - holding RUN runs; holding the middle of the bar does both; sliding along
//     the bar changes which
//   - a quick TAP locks strafe / run / both, and a second tap unlocks
//   - FIRE works at the same time as the wheel and a lock (three fingers' worth)
//   - lifting everything leaves no key stuck down
//   - nothing overlaps: wheel, bar, FIRE, USE, WPN, in landscape and portrait
//
//   node scripts/check-player-input.js          exit 2 = no browser here
// ============================================================================
const http = require('http'), fs = require('fs'), path = require('path');
let puppeteer;
try { puppeteer = require(process.env.PUPPETEER || 'puppeteer'); }
catch (e) { console.log('SKIPPED — puppeteer not installed'); process.exit(2); }
const CHROME = process.env.CHROMIUM || '/opt/pw-browsers/chromium';
if (!fs.existsSync(CHROME)) { try { puppeteer.executablePath(); } catch (e) { console.log('SKIPPED — no chromium binary found'); process.exit(2); } }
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
  const browser = await puppeteer.launch({ args: ['--no-sandbox'], executablePath: fs.existsSync(CHROME) ? CHROME : undefined });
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
      window.__log = [];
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
    const W = await box('#wheel'), M = await box('#mods'), F = await box('#acts .fire'), U = await box('#acts .use'), P = await box('#acts .wpn');
    if (!W || !M) { report(false, 'the page has a motion wheel and a STRAFE | RUN bar'); await ctx.close(); continue; }
    const at = (fx, fy) => ({ x: W.cx + fx * W.w / 2, y: W.cy + fy * W.h / 2 });
    const bar = (f) => ({ x: M.x + f * M.w, y: M.cy });
    const expect = async (label, want) => { const got = await down(); report(got === want, label, got === want ? '' : 'keys down: [' + got + '] expected [' + want + ']'); };

    // layout
    const boxes = { wheel: W, bar: M, FIRE: F, USE: U, WPN: P };
    const names = Object.keys(boxes); let overlap = null;
    for (let i = 0; i < names.length; i++) for (let j = i + 1; j < names.length; j++) {
      const a = boxes[names[i]], b = boxes[names[j]];
      if (a.x < b.x + b.w - 1 && b.x < a.x + a.w - 1 && a.y < b.y + b.h - 1 && b.y < a.y + a.h - 1) overlap = names[i] + ' / ' + names[j];
    }
    report(!overlap, 'no two controls overlap', overlap || '');
    report(Object.values(boxes).every(b => b.x >= 0 && b.y >= 0 && b.x + b.w <= vp.width + 0.5 && b.y + b.h <= vp.height + 0.5), 'every control is on the screen');
    report(W.cx < vp.width / 2 && M.cx > vp.width / 2 && F.cx > vp.width / 2, 'the wheel is on the left, the bar and FIRE on the right');
    report(M.h >= 48 && W.w >= 150 && F.w >= 60, 'thumb-sized targets', 'wheel ' + W.w + ', bar ' + M.w + 'x' + M.h + ', fire ' + F.w);

    // the wheel
    await put(1, at(0, 0));        await expect('wheel touched at the centre: nothing', '');
    await put(1, at(0, -0.8));     await expect('push up: forward', '38');
    await put(1, at(1, 0));        await expect('push right to the rim: turn right, held', '39');
    await put(1, at(-0.7, -0.7));  await expect('up-left corner: forward + turn left', '37,38');
    await put(1, at(0, 0.8));      await expect('pull down: back', '40');
    await put(1, at(3, 0));        await expect('thumb slides off the ring: still turning right', '39');
    // strafe, held
    await put(2, bar(0.15));       await expect('hold STRAFE: the turn becomes a sidestep', '190');
    await put(1, at(-0.8, -0.6));  await expect('...forward + sidestep left', '38,188');
    await sleep(320);              // a HOLD: longer than the 260 ms that counts as a tap
    await lift(2);                 await expect('release STRAFE: back to turning', '37,38');
    // run, both, sliding
    await put(2, bar(0.85));       await expect('hold RUN: run + what the wheel says', '16,37,38');
    await put(2, bar(0.5));        await expect('slide to the middle: run AND strafe', '16,38,188');
    await put(2, bar(0.15));       await expect('slide to STRAFE: strafe only', '38,188');
    await lift(2);                 await expect('lift: neither', '37,38');
    // taps lock
    const tap = async (f) => { await put(3, bar(f)); await lift(3); };
    await tap(0.15);               await expect('tap STRAFE: strafe is locked', '38,188');
    await put(4, { x: F.cx, y: F.cy }); await expect('FIRE with the freed thumb, strafe still locked', '17,38,188');
    await lift(4);
    await tap(0.85);               await expect('tap RUN as well: both locked', '16,38,188');
    await tap(0.15);               await expect('tap STRAFE again: unlocked, run stays', '16,37,38');
    await tap(0.85);               await expect('tap RUN again: unlocked', '37,38');
    await tap(0.5);                await expect('tap the middle: both locked at once', '16,38,188');
    await tap(0.5);                await expect('tap the middle again: both off', '37,38');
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
    await put(2, bar(0.15)); await sleep(320);
    const dsf = await duty(0.55, 0, 39, 700);
    report(dsf.duty === 0 && dsf.pulses === 0, 'with STRAFE held there are no turn pulses at all');
    await expect('...and the sidestep is steady', '190');
    await lift(2); await lift(1); await sleep(120);
    await expect('lift everything: nothing is down', '');
    await tap(0.85); await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    await expect('losing focus releases a locked run', '');
    const clash = await page.evaluate(() => window.__clash);
    report(clash === 0, 'a turn and a sidestep (or both turns) were never down together', clash ? clash + ' times' : '');
    await ctx.close();
  }
  await browser.close(); server.close();
  console.log(failures ? '\nFAIL — ' + failures + ' check(s)' : '\nOK — wheel, strafe, run, both, locks and FIRE all behave, and nothing sticks');
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
