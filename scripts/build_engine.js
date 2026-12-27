// Builds arena/engine.js — a standalone React-free bundle of the JerkWad
// generator pipeline for the arena page (and any non-React consumer).
const fs = require('fs');
const esbuild = require('./lib/esbuild')();
const path = require('path');
const ROOT = path.join(__dirname, '..');
// ENGINE_SRC / ENGINE_OUT: build a variant somewhere else (negative controls).
let src = fs.readFileSync(process.env.ENGINE_SRC || path.join(ROOT, 'wad_editor.jsx'), 'utf8');
src = src.replace(/^import React.*from 'react';$/m,
  'const React = { createElement: () => null };\n' +
  'const useState = () => [null, () => {}]; const useRef = () => ({ current: null });\n' +
  'const useEffect = () => {}; const useCallback = (f) => f; const useMemo = (f) => f();\n' +
  'const useReducer = () => [0, () => {}];');
src = src.replace(/^export default /m, '');
src += `
// ---- public engine surface (arena page) ----
window.JerkwadEngine = {
  generateShapeShifterMap, buildWad, etherGenerateLevel,
  SHAPESHIFTER_PRESETS, ETHER_MONSTERS,
  // the director (V0.58): one-call build + the tables and checks behind it
  etherBuildLevel, dirPlaceThings, dirProbe, dirWalk, dirKeyProgress, directorText,
  DIR_MONSTERS, DIR_AMMO, DIR_WEAPONS, KEY_DOORS,
  buildSectorLoops, sectorAt, SHORT_TEX_H,
  fusedFeatureFate, roomOutline, FUSE_RING, FUSE_ISLAND,
  // the arena (V0.60): styles in the seed, hand-made levels
  ARENA_STYLES, arenaStyleOfSeed, arenaSeedWithStyle, arenaBuildLevel, arenaPresets,
  // height (V0.61): the relief dial, in the seed for the arena
  RELIEFS, ARENA_RELIEFS, arenaReliefOfSeed, heightText, clampElev,
  arenaSanitizeLevel, arenaBuildCustom, arenaPackLevel, arenaUnpackLevel, ARENA_LEVEL_MAX_CHARS,
  // WAD import (V0.63): somebody else's map, sanitized for this engine
  wadDirectory, wadReadMap, wadSanitizeMap, wadImportMap, wadReportNotes, wadMapBytes, wadBytesRaw,
  wadAddStarts, arenaBuildImported, arenaPackBytes, arenaOpenLevel, ARENA_WAD_MAX_CHARS, WAD_LIMITS,
  WAD_THING_TYPES, iwadNames, wadStitchLevel, wadConcatMaps, wadOverlap, wadFindSpot,
  // optional surface — present from V0.57 on
  ENGINE_LIMITS: (typeof ENGINE_LIMITS !== 'undefined') ? ENGINE_LIMITS : null,
  measureBudget: (typeof measureBudget !== 'undefined') ? measureBudget : null,
  estimateBudget: (typeof estimateBudget !== 'undefined') ? estimateBudget : null,
  budgetText: (typeof budgetText !== 'undefined') ? budgetText : null,
  // Engine-independent sin/cos/atan2/hypot (see DETERMINISTIC MATH in
  // wad_editor.jsx). Whatever feeds a level has to use these.
  DMath,
};
`;
const out = esbuild.transformSync(src, { loader: 'jsx', minify: true, target: 'es2017' });
const outFile = process.env.ENGINE_OUT || path.join(ROOT, 'arena/engine.js');
fs.writeFileSync(outFile, out.code);
console.log(path.relative(ROOT, outFile) + ' bytes: ' + out.code.length);
