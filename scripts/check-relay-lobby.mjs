#!/usr/bin/env node
// ============================================================================
// check-relay-lobby.mjs — the relay's lobby, run against an in-memory stand-in
// for Durable Object storage (no Cloudflare needed).
//
//   - a generated level registers and lists as before, with no `custom` flag;
//   - a hand-made level's packed description is stored, flagged, kept OUT of
//     the list, and served back byte for byte from /api/lobby/level/<room>;
//   - a level that is not a string, not base64url, or over the size limit is
//     refused, and so is an oversized request body;
//   - re-registering a room without a level removes the stored one;
//   - only LEVEL_SLOTS custom levels are kept at a time;
//   - an expired entry takes its level with it;
//   - relay-5: a level up to 400000 characters, kept in parts of 100000 and
//     served back whole; a loaded map's kind and name, sanitized; parts go
//     when the level is replaced, removed or expires.
//
//   node scripts/check-relay-lobby.mjs
// ============================================================================
import { Lobby } from '../workers/doom-relay/index.mjs';

class Storage {
  constructor() { this.m = new Map(); }
  async put(k, v) { this.m.set(k, structuredClone(v)); }
  async get(k) { return this.m.has(k) ? structuredClone(this.m.get(k)) : undefined; }
  async delete(k) { return this.m.delete(k); }
  async list({ prefix }) { return new Map([...this.m].filter(([k]) => k.startsWith(prefix)).sort()); }
}
const storage = new Storage();
// every room reports one player, so the 10-minute empty rule does not fire
const env = { router: { idFromString: (s) => s, get: () => ({ fetch: async () => new Response(JSON.stringify({ players: 1 })) }) } };
const lobby = new Lobby({ storage }, env);
const call = async (path, body, headers) => {
  const r = await lobby.fetch(new Request('https://relay.test/api/lobby/' + path, body === undefined ? {} : {
    method: 'POST', headers: { 'content-type': 'application/json', ...(headers || {}) },
    body: typeof body === 'string' ? body : JSON.stringify(body) }));
  return { status: r.status, json: await r.json() };
};
const fails = [];
const want = (cond, what) => { if (!cond) fails.push(what); };
const base = (room, extra) => ({ room, name: 'T', seed: 12345, rooms: 12, enemies: 20, maxPlayers: 2, ...extra });

let r = await call('register', base('aaa-1'));
want(r.status === 200, 'a generated level registers');
const packed = 'Ab-_'.repeat(2000);
r = await call('register', base('bbb-2', { level: packed }));
want(r.status === 200, 'a hand-made level registers');
r = await call('list');
const gen = r.json.levels.find(l => l.room === 'aaa-1'), cus = r.json.levels.find(l => l.room === 'bbb-2');
want(gen && !gen.custom, 'a generated level is not flagged custom');
want(cus && cus.custom === true, 'a hand-made level is flagged custom');
want(!JSON.stringify(r.json).includes(packed.slice(0, 40)), 'the lobby list does not carry level data');
r = await call('level/bbb-2');
want(r.status === 200 && r.json.level === packed, 'the level comes back byte for byte');
want((await call('level/aaa-1')).status === 404, 'a generated room has no level to fetch');
want((await call('level/nope')).status === 404, 'an unknown room has no level');

for (const [bad, why] of [[42, 'a number'], [{ a: 1 }, 'an object'], ['has spaces', 'not base64url'],
  ['<script>', 'markup'], ['A'.repeat(400001), 'one character over the limit'], ['', 'empty']]) {
  r = await call('register', base('ccc-3', { level: bad }));
  want(r.status === 400, 'a level that is ' + why + ' is refused (got ' + r.status + ')');
}
want(!(await storage.get('lvl:ccc-3')), 'a refused level registers nothing');
r = await call('register', JSON.stringify(base('ddd-4')), { 'content-length': '900000' });
want(r.status === 413, 'an oversized request is refused before it is read');
// relay-5: a level in parts
const big = Array.from({ length: 370001 }, (_, i) => 'AZaz09-_'[(i * 7 + (i >> 9)) % 8]).join('');
r = await call('register', base('big-6', { level: big, kind: 'wad', label: 'map12<b>' }));
want(r.status === 200, 'a 370001-character level registers (' + r.status + ')');
want([...storage.m.keys()].filter(k => k.startsWith('part:big-6:')).length === 4, 'and is stored in four parts');
want([...storage.m.values()].every(v => typeof v !== 'string' || v.length <= 100000), 'no stored value is over 100000 characters');
r = await call('level/big-6');
want(r.status === 200 && r.json.level === big, 'it comes back whole, byte for byte');
const bigRow = (await call('list')).json.levels.find(l => l.room === 'big-6');
want(bigRow && bigRow.kind === 'wad' && bigRow.label === 'MAP12B', 'a loaded map lists as one, its name sanitized (' + JSON.stringify(bigRow && [bigRow.kind, bigRow.label]) + ')');
want(!JSON.stringify((await call('list')).json).includes(big.slice(0, 40)), 'the list carries none of it');
r = await call('register', base('big-6', { level: 'QUJD' }));
want(r.status === 200 && (await call('level/big-6')).json.level === 'QUJD', 'a small level replaces it');
want(![...storage.m.keys()].some(k => k.startsWith('part:big-6:')), 'and its parts are gone');
await call('register', base('big-6', { level: big }));
want(!(await call('list')).json.levels.find(l => l.room === 'big-6').kind, 'a level sent without a kind is not listed as a loaded map');
await call('register', base('big-6'));
want(![...storage.m.keys()].some(k => k.startsWith('part:big-6:')) && !(await storage.get('blob:big-6')), 're-registering without a level removes every part');
await call('register', base('big-7', { level: big, kind: 'wad', label: 'E1M1' }));
want((await call('register', base('eee-5', { level: 'A'.repeat(400000) }))).status === 200, 'a level exactly at the limit is accepted');

r = await call('register', base('bbb-2'));
want(r.status === 200 && (await call('level/bbb-2')).status === 404, 're-registering without a level removes the stored one');
want(!(await call('list')).json.levels.find(l => l.room === 'bbb-2').custom, '...and clears the custom flag');

let ok = 0;
for (let i = 0; i < 60; i++) if ((await call('register', base('slot-' + i, { level: 'QUJD' }))).status === 200) ok++;
want(ok === 38, 'only 40 custom levels are kept at once (38 more fit beside the two kept; got ' + ok + ')');
want((await call('register', base('slot-0', { level: 'QUJERQ' }))).status === 200, 'a room that already holds a slot may replace its level');

// expiry: age one entry past four hours and list
const old = await storage.get('lvl:eee-5');
if (old) { old.created = Date.now() - 5 * 3600 * 1000; await storage.put('lvl:eee-5', old); }
await call('list');
want(!(await storage.get('lvl:eee-5')) && !(await storage.get('blob:eee-5')), 'an expired entry takes its level with it');
const old7 = await storage.get('lvl:big-7');
want(old7, 'the big loaded map was stored');
if (old7) { old7.created = Date.now() - 5 * 3600 * 1000; await storage.put('lvl:big-7', old7); }
await call('list');
want(![...storage.m.keys()].some(k => k.includes('big-7')), '...every part of it');

if (fails.length) { for (const f of fails) console.log('  ✗ ' + f); console.log('\nFAIL'); process.exit(1); }
console.log('OK — the lobby stores, bounds, serves and expires hand-made levels');
