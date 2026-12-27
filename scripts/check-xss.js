#!/usr/bin/env node
// ============================================================================
// Hostile text regression test: text an outsider controls stays text.
//
// Four places on our pages show something somebody else wrote:
//
//  1. THE LOBBY (arena/). Levels published by anyone on the internet, with a
//     free-text level NAME. In innerHTML that was a stored XSS: every visitor
//     reading the public arena list ran the publisher's JavaScript, same-origin
//     with the rest of the site.
//  2. THE RELAY STATUS LINE (arena/). It showed the ?relay= of the link as it
//     came: "relay online (<img …>)".
//  3. THE RELAY SELF-TEST (play/). ?ws= names the relay, and the connection
//     failure screen shows the build name that relay answers with.
//  4. THE WAITING SCREEN (play/). The same build name again, in the "old build"
//     warning.
//
// 2–4 need nothing but a crafted link to our own site.
//
// Easy to pass by accident: if the page decides the relay is offline, nothing
// hostile is ever rendered and "0 elements injected" is true and meaningless.
// So every case first proves that the screen it is about was really drawn.
//
// Negative control (must FAIL): the pages as they were,
//   ARENA_PAGE=<old arena/index.html> PLAY_PAGE=<old play/index.html>
//
//   node scripts/check-xss.js
// Exit 0 = inert. 1 = injected, or a case never rendered. 2 = SKIPPED (no browser).
// ============================================================================
'use strict';
const http = require('http'), fs = require('fs'), path = require('path');
const { launch } = require('./lib/browser.js');
const ROOT = path.join(__dirname, '..'), PORT = +(process.env.PORT || 8196);
const PAYLOAD = '<img src=x onerror=window.__pwned=1>';
const read = (env, rel) => fs.readFileSync(process.env[env] || path.join(ROOT, rel), 'utf8');
// Older pages only knew TLS relays; the stub is plain http.
const arena = read('ARENA_PAGE', 'arena/index.html').replace("const API = 'https://' + RELAY_HOST;", "const API = 'http://' + RELAY_HOST;");
const play = read('PLAY_PAGE', 'play/index.html').replace("ws.replace(/^wss:/, 'https:')", "ws.replace(/^ws/, 'http')");
const takesOrigin = !/const API = 'http:\/\/' \+ RELAY_HOST;/.test(arena);
const at = (takesOrigin ? 'http://' : '') + 'localhost:' + PORT;

const srv = http.createServer((rq, rs) => {
  const u = rq.url.split('?')[0];
  const cors = { 'Access-Control-Allow-Origin': '*', 'content-type': 'application/json' };
  // the hostile ?relay= puts its markup in a query string: everything after it,
  // path included, is still a request to the stub
  if (/api\/lobby\/list$/.test(rq.url)) {
    rs.writeHead(200, cors);
    return rs.end(JSON.stringify({ levels: [
      { room: 'r1-aaaa', name: PAYLOAD, seed: 1, rooms: 12, enemies: 30, maxPlayers: 4, dm: true, created: Date.now() }] }));
  }
  if (/\/api\/health$/.test(rq.url)) { rs.writeHead(200, cors); return rs.end(JSON.stringify({ ok: true, build: 'relay-1' + PAYLOAD })); }
  if (/\/api\//.test(u)) { rs.writeHead(404, cors); return rs.end('{}'); }
  const page = u === '/play/' ? play : u === '/arena/' ? arena : null;
  if (page) { rs.writeHead(200, { 'Content-Type': 'text/html' }); return rs.end(page); }
  const p = path.join(ROOT, decodeURIComponent(u));
  if (!p.startsWith(ROOT) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) { rs.writeHead(404); return rs.end('nf'); }
  rs.writeHead(200, { 'Content-Type': p.endsWith('.js') ? 'text/javascript' : 'application/octet-stream' });
  fs.createReadStream(p).pipe(rs);
});

(async () => {
  await new Promise(r => srv.listen(PORT, r));
  const b = await launch({ args: ['--no-sandbox'] });
  let failed = false;
  console.log('\nHOSTILE TEXT\n');
  // open a page, wait until the element says what proves it was drawn, look inside it
  const attack = async (label, url, sel, drawn, before) => {
    const pg = await b.newPage();
    await pg.goto('http://localhost:' + PORT + url, { waitUntil: 'domcontentloaded' });
    if (before) await pg.evaluate(before);
    const seen = (sel, src) => { const e = document.querySelector(sel); return !!window.__pwned || !!(e && new RegExp(src).test(e.innerText)); };
    await pg.waitForFunction(seen, { timeout: 20000 }, sel, drawn.source).catch(() => {});
    await new Promise(r => setTimeout(r, 500));                    // let an onerror fire
    const r = await pg.evaluate((sel) => {
      const e = document.querySelector(sel);
      return { text: e ? e.innerText.replace(/\s+/g, ' ') : '', injected: e ? e.querySelectorAll('img,svg,script,iframe').length : 0, ran: !!window.__pwned };
    }, sel);
    await pg.close();
    const inert = !r.injected && !r.ran, shown = drawn.test(r.text);
    if (!inert || !shown) failed = true;
    console.log('  ' + (inert && shown ? '✓' : '✗') + ' ' + label + '  ' + (!inert ? r.injected + ' element(s) injected, script ran: ' + (r.ran ? 'YES' : 'no')
      : shown ? JSON.stringify(r.text.slice(0, 100)) : 'never drawn, so nothing was proved: ' + JSON.stringify(r.text.slice(0, 100))));
  };
  const ws = (q) => '/play/?' + q + '&ws=' + encodeURIComponent('ws://localhost:' + PORT + '/evil/api/ws/x');
  await attack('lobby: a level name', '/arena/?relay=' + encodeURIComponent(at), '#lobby', /<img src=x onerror/);
  await attack('arena: the ?relay= of a link', '/arena/?relay=' + encodeURIComponent('localhost:' + PORT + '/x?' + PAYLOAD), '#relaystat', /relay (online|offline)/);
  await attack('player: the relay self-test', ws('join=1'), '#relay-test', /up, build/, () => { netFailure('test', true); });
  await attack('player: the waiting screen', ws('server=1&nodes=2'), '#netstatus', /old build|relay connections/);
  await b.close(); srv.close();
  console.log(failed ? '\nFAIL — see above' : '\nOK — hostile text rendered inert in all four places');
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
