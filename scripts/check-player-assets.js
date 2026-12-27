#!/usr/bin/env node
// ============================================================================
// The engine files the pages load (V0.65).
//
//   1. every page asks for exactly the files beside it (stamp_assets --check)
//   2. each .wasm finds every function it wants in the .js beside it
//   3. IN A BROWSER, with a real cache: the phone that has played before.
//      Deploy A is visited and its files are kept; deploy B replaces them;
//      the phone comes back. A is this engine with one import renamed, which
//      is what "a different build" looks like from the outside.
//   4. the wrong bytes arrive anyway (a proxy, a bot check's web page in place
//      of the .wasm): the page asks once more and recovers; if the wrong bytes
//      keep coming it says what to do instead of printing a LinkError.
//
//   node scripts/check-player-assets.js        exit 2 = no browser here
//   PLAY_PAGE=<old player page> ...            negative control: build P17
//                                              fails 3 and 4 with the message
//                                              the iPhone showed
// ============================================================================
'use strict';
const http = require('http'), fs = require('fs'), path = require('path');
const { spawnSync } = require('child_process');
const ROOT = path.join(__dirname, '..'), PORT = +(process.env.PORT || 8199);
let failures = 0;
const say = (ok, t, d) => { console.log('  ' + (ok ? '✓' : '✗') + ' ' + t + (d ? '   ' + d : '')); if (!ok) failures++; };

// --- 1 ---------------------------------------------------------------------
const st = spawnSync(process.execPath, [path.join(__dirname, 'stamp_assets.js'), '--check'], { encoding: 'utf8' });
say(st.status === 0, 'pages ask for the files beside them', st.status ? (st.stderr || '').trim() : '');

// --- 2 ---------------------------------------------------------------------
// The import section: module name, field name, kind. Names are what must agree.
function wasmImports(buf) {
  let p = 8;
  const leb = () => { let r = 0, s = 0, b; do { b = buf[p++]; r |= (b & 127) << s; s += 7; } while (b & 128); return r >>> 0; };
  const str = () => { const n = leb(), at = p; p += n; return { s: buf.toString('utf8', at, at + n), at, n }; };
  while (p < buf.length) {
    const id = buf[p++], size = leb(), end = p + size;
    if (id !== 2) { p = end; continue; }
    const out = [];
    for (let n = leb(); n > 0; n--) {
      const mod = str(), field = str(), kind = buf[p++];
      if (kind === 0) leb();
      else if (kind === 1) { p++; const f = buf[p++]; leb(); if (f & 1) leb(); }
      else if (kind === 2) { const f = buf[p++]; leb(); if (f & 1) leb(); }
      else p += 2;
      out.push({ mod: mod.s, name: field.s, at: field.at, len: field.n, kind });
    }
    return out;
  }
  return [];
}
const wasm = {}, loader = {};
for (const name of ['fast-doom', 'websockets-doom']) {
  wasm[name] = fs.readFileSync(path.join(ROOT, 'play', name + '.wasm'));
  loader[name] = fs.readFileSync(path.join(ROOT, 'play', name + '.js'), 'utf8');
  const imports = wasmImports(wasm[name]);
  const table = (loader[name].match(/asmLibraryArg=\{([^}]*)\}/) || [])[1] || '';
  const given = new Set([...table.matchAll(/"?([A-Za-z_$][\w$]*)"?:/g)].map(m => m[1]));
  const missing = imports.filter(i => i.kind === 0 && !given.has(i.name)).map(i => i.name);
  say(imports.length > 100 && given.size > 100 && !missing.length, `${name}: .wasm and .js are one build`,
    `${imports.length} imports, ${given.size} offered` + (missing.length ? ', MISSING ' + missing.slice(0, 5).join(' ') : ''));
}
// "another build": one import under a name this loader has never heard of
function otherBuild(buf) {
  const out = Buffer.from(buf), imports = wasmImports(buf), taken = new Set(imports.map(i => i.name));
  const i = imports.find(x => x.kind === 0 && x.len === 2);
  for (const a of 'ZYXWVU') for (const b of 'zyxwvu') if (!taken.has(a + b)) { out.write(a + b, i.at, 'latin1'); return out; }
}
const oldWasm = otherBuild(wasm['fast-doom']);

// --- 3 and 4 ---------------------------------------------------------------
const page = fs.readFileSync(process.env.PLAY_PAGE || path.join(ROOT, 'play/index.html'), 'utf8');
// The page of deploy A: same page, but it names (or, before P18, does not
// name) the files of its own day.
const pageA = page.replace(/'fast-doom\.wasm': '[^']*'/, "'fast-doom.wasm': 'aaaaaaaaaa'");
let deploy = 'B', wasmReply = null, hits = [];
const server = http.createServer((rq, rs) => {
  const u = rq.url.split('?')[0];
  if (u === '/play/' || u === '/play/index.html') {
    rs.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' });
    return rs.end(deploy === 'A' ? pageA : page);
  }
  if (u === '/play/fast-doom.wasm') {
    hits.push(rq.url);
    const forced = wasmReply && wasmReply(hits.length);
    if (forced) { rs.writeHead(200, { 'Content-Type': forced.type }); return rs.end(forced.body); }
    // as the live host sends it: no Cache-Control, an old Last-Modified. The
    // browser then decides for itself how long to keep it, and it keeps it.
    rs.writeHead(200, { 'Content-Type': 'application/wasm', 'Last-Modified': 'Sun, 01 Nov 2026 10:00:00 GMT' });
    return rs.end(deploy === 'A' ? oldWasm : wasm['fast-doom']);
  }
  const p = path.join(ROOT, decodeURIComponent(u));
  if (!p.startsWith(ROOT) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) { rs.writeHead(404); return rs.end('nf'); }
  rs.writeHead(200, { 'Content-Type': p.endsWith('.js') ? 'text/javascript' : 'application/octet-stream', 'Cache-Control': 'max-age=14400' });
  fs.createReadStream(p).pipe(rs);
});

(async () => {
  const { launch } = require('./lib/browser.js');
  const browser = await launch({ args: ['--no-sandbox', '--use-gl=swiftshader', '--enable-unsafe-swiftshader'] });
  await new Promise(r => server.listen(PORT, r));
  const visit = async (ctx) => {
    const tab = await ctx.newPage();
    await tab.goto(`http://localhost:${PORT}/play/?engine=fast`, { waitUntil: 'domcontentloaded' });
    const read = () => tab.evaluate(() => ({ msg: document.getElementById('bootmsg').textContent, up: document.getElementById('boot').classList.contains('hidden') })).catch(() => null);
    let s = null;
    for (let i = 0; i < 200; i++) {
      await new Promise(r => setTimeout(r, 100));
      s = await read();
      if (s && (s.up || /ERROR|FAILED|old copy|LinkError/i.test(s.msg))) break;
    }
    await tab.close();
    return s || { msg: '(page gone)', up: false };
  };
  const fresh = async () => { hits = []; wasmReply = null; return browser.createBrowserContext(); };

  // 3. played before a deploy, came back after it
  let ctx = await fresh();
  deploy = 'A'; await visit(ctx);
  deploy = 'B'; const had = hits.length;
  let r = await visit(ctx);
  say(r.up, 'a phone that kept the last deploy\'s engine starts the new one', r.up ? '' : `"${r.msg.slice(0, 110)}" (${hits.length - had} new requests for the .wasm)`);
  await ctx.close();

  // 4a. wrong bytes, then right ones
  for (const [label, forced] of [['another build\'s .wasm', { type: 'application/wasm', body: oldWasm }],
    ['a web page instead of the .wasm', { type: 'text/html', body: '<!doctype html><title>One moment, please...</title>' }]]) {
    ctx = await fresh();
    wasmReply = (n) => (n <= 2 ? forced : null);        // twice: the loader itself tries again once
    r = await visit(ctx);
    say(r.up, `${label}, then the right one: fetches fresh and starts`, r.up ? `${hits.length} requests` : `"${r.msg.slice(0, 110)}"`);
    await ctx.close();
  }
  // 4b. wrong bytes for ever: one retry, then plain words, no loop
  ctx = await fresh();
  wasmReply = () => ({ type: 'application/wasm', body: oldWasm });
  r = await visit(ctx);
  say(!r.up && /clear the site data/i.test(r.msg) && hits.length <= 5, 'wrong bytes for ever: says what to do, and stops asking', `${hits.length} requests, "${r.msg.slice(0, 70)}…"`);
  await browser.close(); server.close();
  console.log(failures ? `FAIL — ${failures}` : 'OK — the engine files a page asks for are the ones it gets');
  process.exit(failures ? 1 : 0);
})();
