#!/usr/bin/env node
// ============================================================================
// Lobby XSS regression test.
//
// The arena lobby lists levels published by anyone on the internet, including
// a free-text level NAME. Interpolating that name into innerHTML was a stored
// XSS on the hosting domain: any visitor reading the public arena list ran the
// publisher's JavaScript, same-origin with the rest of the site.
//
// This serves arena/index.html against a stubbed relay that returns a hostile
// name, drives the page's REAL render path, and asserts the payload produced
// zero elements — that it stayed a text node.
//
// Two more ways in, both by a LINK to our own pages (V0.65):
//   * play/?ws=   names the relay the page asks for its build name, which the
//     connection-failure screen shows
//   * arena/?relay=   was shown as it came, in "relay online (...)"
//
// Negative control (must FAIL): the pages as they were,
//   ARENA_PAGE=<old arena/index.html> PLAY_PAGE=<old play/index.html>
// inject a live <img onerror> and set window.__pwned.
//
//   node scripts/check-xss.js          # needs puppeteer + a chromium binary
//   CHROMIUM=/path/to/chrome node scripts/check-xss.js
// ============================================================================
// Serves arena/ with a stubbed lobby returning a HOSTILE level name, and
// asserts the page's real render path treats it as text, not markup.
// The page is served with API forced to http:// so ?relay= can point at the stub.
const http=require('http'),fs=require('fs'),path=require('path');
// Needs a real browser. Exit 2 = SKIPPED (reported as skipped, never as
// passed) so a machine without puppeteer can't silently green-light a deploy.
const { launch } = require('./lib/browser.js');
const ROOT=path.join(__dirname,'..'), PORT=+(process.env.PORT||8196);
const PAYLOAD="<img src=x onerror=window.__pwned=1>";
const readPage=(f)=>fs.readFileSync(f,'utf8');
let arena=readPage(process.env.ARENA_PAGE||path.join(ROOT,'arena/index.html'))
  .replace("const API = 'https://' + RELAY_HOST;","const API = 'http://' + RELAY_HOST;");
// (a page from before V0.65 only knew wss: relays; the stub is plain http)
const play=readPage(process.env.PLAY_PAGE||path.join(ROOT,'play/index.html')).replace("ws.replace(/^wss:/, 'https:')","ws.replace(/^ws/, 'http')");
const srv=http.createServer((rq,rs)=>{
  let u=rq.url.split('?')[0];
  // the hostile ?relay= puts its markup in a query string: everything after
  // it, path included, is still a request to the stub
  if(/api\/lobby\/list$/.test(rq.url))u='/api/lobby/list';
  const cors={'Access-Control-Allow-Origin':'*','content-type':'application/json'};
  if(u==='/api/lobby/list'){rs.writeHead(200,cors);return rs.end(JSON.stringify({levels:[
    {room:'r1-aaaa',name:PAYLOAD,seed:1,rooms:12,enemies:30,maxPlayers:4,dm:true,created:Date.now()}]}));}
  if(u.endsWith('/api/health')){rs.writeHead(200,cors);return rs.end(JSON.stringify({ok:true,build:PAYLOAD+'relay-1'}));}
  if(u==='/play/'){rs.writeHead(200,{'Content-Type':'text/html'});return rs.end(play);}
  if(u==='/arena/'||u==='/arena/index.html'){rs.writeHead(200,{'Content-Type':'text/html'});return rs.end(arena);}
  let p=path.join(ROOT,decodeURIComponent(u));
  if(!fs.existsSync(p)){rs.writeHead(404);return rs.end('nf');}
  rs.writeHead(200,{'Content-Type':u.endsWith('.js')?'text/javascript':'application/octet-stream'});
  fs.createReadStream(p).pipe(rs);
});
(async()=>{
await new Promise(r=>srv.listen(PORT,r));
const b=await launch({args:['--no-sandbox']});
const pg=await b.newPage();
await pg.goto('http://localhost:'+PORT+'/arena/?relay=localhost:'+PORT,{waitUntil:'networkidle2'});
await new Promise(r=>setTimeout(r,4000));
const res=await pg.evaluate(()=>{
  const tb=document.getElementById('lobby');
  return {pwned:!!window.__pwned, injected:document.querySelectorAll('#lobby svg,#lobby img,#lobby script').length,
    relay:(document.getElementById('relaystat')||{}).innerText,
    rows:tb.querySelectorAll('tr').length,
    text:tb.innerText.replace(/\s+/g,' ').slice(0,140),
    html:tb.innerHTML.slice(0,260)};
});
console.log(JSON.stringify(res,null,1));

// play/: the relay's build name on the failure screen
const pp=await b.newPage();
await pp.goto('http://localhost:'+PORT+'/play/?join=1&ws='+encodeURIComponent('ws://localhost:'+PORT+'/evil/api/ws/x'),{waitUntil:'domcontentloaded'});
await pp.evaluate(()=>netFailure('test',true));
await pp.waitForFunction(()=>/up, build/.test((document.getElementById('relay-test')||{}).innerText||'')||window.__pwned,{timeout:15000}).catch(()=>{});
await new Promise(r=>setTimeout(r,500));
const self=await pp.evaluate(()=>{const t=document.getElementById('relay-test');return{shown:t?t.innerText:'',injected:t?t.querySelectorAll('img,svg,script').length:0,pwned:!!window.__pwned};});
// arena/: the ?relay= of a link
const ap=await b.newPage();
await ap.goto('http://localhost:'+PORT+'/arena/?relay='+encodeURIComponent('localhost:'+PORT+'/x?'+PAYLOAD),{waitUntil:'domcontentloaded'});
await ap.waitForFunction(()=>/relay (online|offline)/.test(document.getElementById('relaystat').innerText),{timeout:20000}).catch(()=>{});
const stat=await ap.evaluate(()=>{const t=document.getElementById('relaystat');return{shown:t.innerText,injected:t.querySelectorAll('img,svg,script').length,pwned:!!window.__pwned};});
console.log('  player page, relay self-test:',JSON.stringify(self));
console.log('  arena page, ?relay=:         ',JSON.stringify(stat));
await b.close();srv.close();
if(!/up, build/.test(self.shown)&&!self.injected){console.log('\nINCONCLUSIVE — the relay self-test never showed a build name');process.exit(2);}
if(!/relay (online|offline)/.test(stat.shown)&&!stat.injected){console.log('\nINCONCLUSIVE — the relay line never appeared');process.exit(2);}
const links=[self,stat].some(x=>x.injected||x.pwned);
// The row MUST render (else the test proved nothing), and the payload must
// have produced ZERO elements — i.e. it stayed a text node.
if (res.rows === 0) { console.log('\nINCONCLUSIVE — lobby row never rendered'); process.exit(2); }
const ok = !res.pwned && res.injected === 0 && !links;
console.log(ok ? '\nOK — hostile text rendered inert in all three places (0 elements injected)'
               : '\nFAIL — markup got in: ' + JSON.stringify({ lobby: res.injected, selftest: self.injected, relay: stat.injected }));
process.exit(ok?0:1);
})();
