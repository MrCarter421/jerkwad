// ============================================================================
// The arena's levels outside a browser — and outside V8.
//
// Everything that decides a level's bytes is in the engine bundle
// (arena/engine.js): arenaBuildLevel for a seed, arenaBuildCustom for a level
// made by hand, arenaBuildImported for a map from a .wad file. The arena page
// only calls them (V0.60; before that a block of the page took part).
//
// portableScript() is that bundle as one self-contained source file with no
// Node in it, for running under OTHER JavaScript engines (JavaScriptCore,
// SpiderMonkey) — which is the whole point of scripts/check-determinism.js.
// The bundle is reachable as `E`.
// ============================================================================
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const ENGINE = path.join(ROOT, 'arena', 'engine.js');

// What the engine bundle expects of a browser. Assigned onto
// the global object rather than declared, because the bundle is a classic
// script whose own top-level names (it is minified: G, E, …) share that scope.
const SHIMS = `
(function () {
  var g = (typeof globalThis !== 'undefined') ? globalThis : this;
  if (typeof g.window === 'undefined') g.window = g;
  if (typeof g.console === 'undefined') g.console = { log: function () {}, warn: function () {}, error: function () {} };
  if (typeof g.localStorage === 'undefined') g.localStorage = { getItem: function () { return null; }, setItem: function () {} };
  if (typeof g.document === 'undefined') g.document = { createElement: function () { return { getContext: function () { return null; } }; } };
  if (typeof g.navigator === 'undefined') g.navigator = {};
  if (typeof g.performance === 'undefined') g.performance = { now: function () { return 0; } };
  if (typeof g.TextEncoder === 'undefined') {
    g.TextEncoder = function () {};
    g.TextEncoder.prototype.encode = function (s) { var a = new Uint8Array(s.length); for (var i = 0; i < s.length; i++) a[i] = s.charCodeAt(i) & 255; return a; };
    g.TextDecoder = function () {};
    g.TextDecoder.prototype.decode = function (a) { var s = ''; for (var i = 0; i < a.length; i++) s += String.fromCharCode(a[i]); return s; };
  }
})();
`;

// One source file: shims + engine bundle + whatever the caller appends. Runs
// unchanged in node's vm, jsc and the SpiderMonkey shell.
function portableScript({ enginePath = ENGINE, tail = '' } = {}) {
  return SHIMS + '\n' + fs.readFileSync(enginePath, 'utf8') + '\n;const E = window.JerkwadEngine;\n' + tail;
}

module.exports = { ROOT, ENGINE, portableScript };
