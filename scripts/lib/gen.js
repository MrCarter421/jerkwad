// Shared headless harness for the generator validators: loads the React-free
// engine bundle (arena/engine.js, or JERKWAD_ENGINE for a negative control)
// and builds arena-style levels exactly the way arena/index.html does —
// including the shipped relocateUnsafeSpawns two-pass, extracted from the page
// so the tests can never drift from what players actually get.
const fs = require('fs'), vm = require('vm'), path = require('path');
const ROOT = path.join(__dirname, '..', '..');

function loadEngine(file) {
  const ctx = { window: {}, localStorage: { getItem: () => null, setItem: () => {} },
    document: { createElement: () => ({ getContext: () => null }) }, console, Math, Date, JSON,
    TextDecoder, TextEncoder, navigator: {}, performance, Error };
  ctx.globalThis = ctx; vm.createContext(ctx);
  const f = file || process.env.JERKWAD_ENGINE || path.join(ROOT, 'arena/engine.js');
  vm.runInContext(fs.readFileSync(f, 'utf8'), ctx, { filename: f });
  return ctx.window.JerkwadEngine;
}
const mulberry32 = (a) => () => { a |= 0; a = (a + 0x6D2B79F5) | 0;
  let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

const arenaSrc = fs.readFileSync(path.join(ROOT, 'arena/index.html'), 'utf8');
const grab = (re, what) => { const m = arenaSrc.match(re);
  if (!m) throw new Error('could not extract ' + what + ' from arena/index.html'); return m[0]; };
const arenaThings = eval('(' + grab(/function arenaThings\(lvl, rng, playerCount\) \{[\s\S]*?\n\}/, 'arenaThings') + ')');
let relocateUnsafeSpawns = null;
try {
  const consts = (arenaSrc.match(/const PLAYER_HEIGHT[^\n]*\n/) || [''])[0];
  relocateUnsafeSpawns = eval('(function(){' + consts +
    grab(/function relocateUnsafeSpawns\(map, things, rooms\) \{[\s\S]*?\n\}/, 'relocateUnsafeSpawns') +
    ';return relocateUnsafeSpawns;})()');
} catch (e) { relocateUnsafeSpawns = null; }

// One arena-style level. opts: { seed, rooms, enemies, fuse, presets, relocate }
function genLevel(E, opts = {}) {
  const seed = opts.seed || 1, rng = mulberry32(seed);
  const lvl = E.etherGenerateLevel({ rng, presets: opts.presets || E.SHAPESHIFTER_PRESETS,
    roomCount: opts.rooms || 14, enemyCount: opts.enemies == null ? 30 : opts.enemies,
    difficulty: 'medium', fuseChance: opts.fuse || 0 });
  let things = arenaThings(lvl, rng, 4);
  let map = E.generateShapeShifterMap(lvl.rooms, lvl.connections, things, { seed });
  if (opts.relocate !== false && relocateUnsafeSpawns) {
    const fixed = relocateUnsafeSpawns(map, things, lvl.rooms);
    if (fixed !== things) { things = fixed; map = E.generateShapeShifterMap(lvl.rooms, lvl.connections, things, { seed }); }
  }
  return { lvl, map, things, seed };
}
module.exports = { ROOT, loadEngine, mulberry32, arenaThings, relocateUnsafeSpawns, genLevel };
