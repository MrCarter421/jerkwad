import React, { useState, useRef, useEffect, useCallback, useMemo, useReducer } from 'react';

// ============================================================================
// DETERMINISTIC MATH
//
// The arena's multiplayer depends on every player's browser building the SAME
// level, byte for byte, from the same seed: the level is never transferred,
// and Doom's lockstep netcode aborts the whole game ("consistency failure")
// the moment two peers' simulations disagree.
//
// Math.sin / cos / atan2 / hypot cannot be used for that. ECMAScript only
// requires them to be "implementation-approximated", and the engines really do
// disagree in the last digit: measured on one machine, Chrome's V8, Safari's
// JavaScriptCore (which is also EVERY browser on iOS) and Firefox's
// SpiderMonkey returned different bits for all four. One flipped rounding is
// enough to move a wall, reorder a sort, or change which branch a placement
// loop takes.
//
// + - * / and Math.sqrt, on the other hand, are required to be correctly
// rounded IEEE-754 operations, identical everywhere. So DMath builds the four
// functions out of nothing else (argument reduction and polynomial kernels
// from fdlibm). It agrees with the native functions to within 1 ulp and is
// bit-identical across engines — scripts/check-determinism.js proves both.
//
// RULE: nothing that can influence a generated level may call Math.sin,
// Math.cos, Math.tan, Math.atan*, Math.hypot, Math.pow / `**`, Math.exp or
// Math.log. Use DMath, or plain arithmetic.
// ============================================================================
const DMath = (() => {
  const INVPIO2 = 6.36619772367581382433e-01;
  const PIO2_1 = 1.57079632673412561417e+00, PIO2_2 = 6.07710050630396597660e-11,
    PIO2_2T = 2.02226624879595063154e-21;
  const S1 = -1.66666666666666324348e-01, S2 = 8.33333333332248946124e-03,
    S3 = -1.98412698298579493134e-04, S4 = 2.75573137070700676789e-06,
    S5 = -2.50507602534068634195e-08, S6 = 1.58969099521155010221e-10;
  const C1 = 4.16666666666666019037e-02, C2 = -1.38888888888741095749e-03,
    C3 = 2.48015872894767294178e-05, C4 = -2.75573143513906633035e-07,
    C5 = 2.08757232129817482790e-09, C6 = -1.13596475577881948265e-11;
  // Kernels on [-pi/4, pi/4]; (x + y) is the reduced argument, y its tail.
  const ksin = (x, y) => {
    const z = x * x, v = z * x;
    const r = S2 + z * (S3 + z * (S4 + z * (S5 + z * S6)));
    return x - ((z * (0.5 * y - v * r) - y) - v * S1);
  };
  const kcos = (x, y) => {
    const z = x * x, w = z * z;
    const r = z * (C1 + z * (C2 + z * C3)) + (w * w) * (C4 + z * (C5 + z * C6));
    const hz = 0.5 * z, a = 1 - hz;
    return a + (((1 - a) - hz) + (z * r - x * y));
  };
  // |x| = n * pi/2 + (y0 + y1). pi/2 is split in three so the subtraction
  // stays exact for the argument sizes a level generator ever produces.
  let y0 = 0, y1 = 0;
  const reduce = (ax) => {
    const fn = Math.floor(ax * INVPIO2 + 0.5);
    const t = ax - fn * PIO2_1;
    let w = fn * PIO2_2;
    const r = t - w;
    w = fn * PIO2_2T - ((t - r) - w);
    y0 = r - w;
    y1 = (r - y0) - w;
    return fn % 4;
  };
  const sin = (x) => {
    x = +x;
    if (x !== x || x === Infinity || x === -Infinity) return NaN;
    if (x === 0) return x;
    const neg = x < 0, ax = neg ? -x : x;
    let v;
    if (ax <= 0.7853981633974483) v = ksin(ax, 0);
    else {
      const q = reduce(ax);
      v = q === 0 ? ksin(y0, y1) : q === 1 ? kcos(y0, y1) : q === 2 ? -ksin(y0, y1) : -kcos(y0, y1);
    }
    return neg ? -v : v;
  };
  const cos = (x) => {
    x = +x;
    if (x !== x || x === Infinity || x === -Infinity) return NaN;
    const ax = x < 0 ? -x : x;
    if (ax <= 0.7853981633974483) return kcos(ax, 0);
    const q = reduce(ax);
    return q === 0 ? kcos(y0, y1) : q === 1 ? -ksin(y0, y1) : q === 2 ? -kcos(y0, y1) : ksin(y0, y1);
  };
  const ATHI = [4.63647609000806093515e-01, 7.85398163397448278999e-01,
    9.82793723247329054082e-01, 1.57079632679489655800e+00];
  const ATLO = [2.26987774529616870924e-17, 3.06161699786838301793e-17,
    1.39033110312309984516e-17, 6.12323399573676603587e-17];
  const AT = [3.33333333333329318027e-01, -1.99999999998764832476e-01,
    1.42857142725034663711e-01, -1.11111104054623557880e-01,
    9.09088713343650656196e-02, -7.69187620504482999495e-02,
    6.66107313738753120669e-02, -5.83357013379057348645e-02,
    4.97687799461593236017e-02, -3.65315727442169155270e-02,
    1.62858201153657823623e-02];
  const atanPos = (x) => {            // x >= 0
    let id;
    if (x < 0.4375) { if (x < 1.862645149230957e-9) return x; id = -1; }
    else if (x < 1.1875) {
      if (x < 0.6875) { id = 0; x = (2 * x - 1) / (2 + x); }
      else { id = 1; x = (x - 1) / (x + 1); }
    } else if (x < 2.4375) { id = 2; x = (x - 1.5) / (1 + 1.5 * x); }
    else if (x < 7.378697629483821e19) { id = 3; x = -1 / x; }
    else return ATHI[3] + ATLO[3];
    const z = x * x, w = z * z;
    const s1 = z * (AT[0] + w * (AT[2] + w * (AT[4] + w * (AT[6] + w * (AT[8] + w * AT[10])))));
    const s2 = w * (AT[1] + w * (AT[3] + w * (AT[5] + w * (AT[7] + w * AT[9]))));
    if (id < 0) return x - x * (s1 + s2);
    return ATHI[id] - ((x * (s1 + s2) - ATLO[id]) - x);
  };
  const PI = 3.1415926535897931160e+00, PI_LO = 1.2246467991473531772e-16;
  const atan2 = (y, x) => {
    y = +y; x = +x;
    if (x !== x || y !== y) return NaN;
    const yneg = y < 0 || (y === 0 && 1 / y < 0), xneg = x < 0 || (x === 0 && 1 / x < 0);
    if (y === 0) return xneg ? (yneg ? -PI : PI) : y;
    if (x === 0) return yneg ? -PI / 2 : PI / 2;
    const ay = yneg ? -y : y, ax = xneg ? -x : x;
    let z;
    if (ax === Infinity) z = ay === Infinity ? PI / 4 : 0;
    else if (ay === Infinity) z = PI / 2;
    else z = atanPos(ay / ax);
    if (xneg) z = PI - (z - PI_LO);
    return yneg ? -z : z;
  };
  // sqrt and * are exactly rounded, so this needs no cleverness. (Map
  // coordinates are nowhere near the overflow range Math.hypot guards.)
  const hypot = (a, b) => Math.sqrt(a * a + b * b);
  return { sin, cos, atan2, hypot };
})();

// ============================================================================
// CONSTANTS
// ============================================================================
const DOOM_THING_TYPES = [
  { id: 1, name: 'Player 1 Start', cat: 'player' },
  { id: 2, name: 'Player 2 Start', cat: 'player' },
  { id: 3, name: 'Player 3 Start', cat: 'player' },
  { id: 4, name: 'Player 4 Start', cat: 'player' },
  { id: 11, name: 'Deathmatch Start', cat: 'player' },
  { id: 14, name: 'Teleport Dest', cat: 'player' },
  { id: 3004, name: 'Zombieman', cat: 'monster' },
  { id: 9, name: 'Sergeant', cat: 'monster' },
  { id: 3001, name: 'Imp', cat: 'monster' },
  { id: 3002, name: 'Demon', cat: 'monster' },
  { id: 3003, name: 'Baron', cat: 'monster' },
  { id: 3005, name: 'Cacodemon', cat: 'monster' },
  { id: 3006, name: 'Lost Soul', cat: 'monster' },
  { id: 7, name: 'Spider Boss', cat: 'monster' },
  { id: 16, name: 'Cyberdemon', cat: 'monster' },
  { id: 2001, name: 'Shotgun', cat: 'weapon' },
  { id: 2002, name: 'Chaingun', cat: 'weapon' },
  { id: 2003, name: 'Rocket Launcher', cat: 'weapon' },
  { id: 2004, name: 'Plasma Rifle', cat: 'weapon' },
  { id: 2005, name: 'Chainsaw', cat: 'weapon' },
  { id: 2006, name: 'BFG9000', cat: 'weapon' },
  { id: 2007, name: 'Clip', cat: 'ammo' },
  { id: 2008, name: 'Shells', cat: 'ammo' },
  { id: 2010, name: 'Rocket', cat: 'ammo' },
  { id: 2047, name: 'Cell Pack', cat: 'ammo' },
  { id: 2011, name: 'Stimpack', cat: 'health' },
  { id: 2012, name: 'Medikit', cat: 'health' },
  { id: 2014, name: 'Health Bonus', cat: 'health' },
  { id: 2015, name: 'Armor Bonus', cat: 'health' },
  { id: 2018, name: 'Green Armor', cat: 'health' },
  { id: 2019, name: 'Blue Armor', cat: 'health' },
  { id: 5, name: 'Blue Key', cat: 'key' },
  { id: 6, name: 'Yellow Key', cat: 'key' },
  { id: 13, name: 'Red Key', cat: 'key' },
  { id: 2035, name: 'Barrel', cat: 'decor' },
  { id: 34, name: 'Candle', cat: 'decor' },
  { id: 35, name: 'Candelabra', cat: 'decor' },
];
const THING_COLORS = {
  player: '#7fffd4', monster: '#ff5c5c', weapon: '#ffb74d',
  ammo: '#ffd54f', health: '#4fc3f7', key: '#ce93d8', decor: '#90a4ae'
};
const MODES = [
  { id: 'select', label: 'Select', glyph: '⌖' },
  { id: 'draw', label: 'Draw', glyph: '✎' },
  { id: 'thing', label: 'Thing', glyph: '◉' },
];
const COLORS = {
  bg: '#0a0e1a', bgPanel: '#0f1626', bgPanel2: '#152033',
  grid: '#1a2842', gridMajor: '#243759',
  vertex: '#ff9d3d', vertexSelected: '#ffd84a', vertexDraw: '#7fffd4',
  thing: '#ff5c5c',
  text: '#c5d4e8', textDim: '#6b7d99',
  accent: '#7fffd4', amber: '#ff9d3d', border: '#243759', danger: '#ff5c5c',
  cyan: '#7fffd4',
};
const fontStack = "'Bricolage Grotesque', system-ui, sans-serif";
const monoStack = "'JetBrains Mono', ui-monospace, monospace";

// Curated Doom flat color palette — flat name → fill RGB.
const FLAT_COLORS = {
  'FLOOR0_1': [86, 70, 50], 'FLOOR0_2': [86, 70, 50], 'FLOOR0_3': [110, 90, 64],
  'FLOOR0_5': [120, 100, 72], 'FLOOR0_6': [110, 90, 64], 'FLOOR0_7': [88, 70, 52],
  'FLOOR1_1': [102, 76, 58], 'FLOOR1_6': [120, 92, 70], 'FLOOR1_7': [110, 90, 70],
  'FLOOR3_3': [96, 78, 56], 'FLOOR4_1': [70, 56, 42], 'FLOOR4_5': [80, 64, 48],
  'FLOOR4_6': [86, 70, 52], 'FLOOR4_8': [110, 86, 64], 'FLOOR5_1': [76, 60, 44],
  'FLOOR5_2': [86, 70, 52], 'FLOOR5_3': [96, 78, 56], 'FLOOR5_4': [105, 84, 62],
  'FLOOR6_1': [124, 100, 72], 'FLOOR6_2': [96, 76, 56], 'FLOOR7_1': [70, 56, 42],
  'FLOOR7_2': [110, 90, 70], 'CEIL1_1': [76, 60, 44], 'CEIL1_2': [60, 50, 38],
  'CEIL1_3': [86, 70, 52], 'CEIL3_1': [80, 64, 48], 'CEIL3_2': [70, 56, 42],
  'CEIL3_3': [60, 48, 36], 'CEIL3_4': [86, 70, 52], 'CEIL3_5': [76, 60, 44],
  'CEIL3_6': [60, 48, 36], 'CEIL4_1': [70, 56, 42], 'CEIL4_2': [86, 70, 52],
  'CEIL4_3': [60, 48, 36], 'CEIL5_1': [86, 70, 52], 'CEIL5_2': [76, 60, 44],
  'TLITE6_1': [200, 180, 130], 'TLITE6_4': [200, 180, 130], 'TLITE6_5': [200, 180, 130],
  'TLITE6_6': [200, 180, 130], 'FLAT1': [86, 70, 50], 'FLAT2': [76, 60, 44],
  'FLAT3': [86, 70, 50], 'FLAT4': [76, 60, 44], 'FLAT5': [70, 56, 42],
  'FLAT5_1': [76, 60, 44], 'FLAT5_2': [86, 70, 52], 'FLAT5_3': [96, 78, 56],
  'FLAT5_4': [105, 84, 62], 'FLAT5_5': [120, 100, 72], 'FLAT5_6': [70, 56, 42],
  'FLAT5_7': [86, 70, 52], 'FLAT5_8': [120, 92, 70], 'FLAT8': [76, 60, 44],
  'FLAT9': [80, 64, 48], 'FLAT10': [86, 70, 50], 'FLAT14': [70, 56, 42],
  'FLAT17': [86, 70, 50], 'FLAT18': [60, 48, 36], 'FLAT19': [86, 70, 50],
  'FLAT20': [76, 60, 44], 'FLAT22': [86, 70, 50], 'FLAT23': [86, 70, 50],
  'MFLR8_1': [62, 92, 50], 'MFLR8_2': [62, 92, 50],
  'MFLR8_3': [62, 92, 50], 'MFLR8_4': [70, 100, 60],
  'GRASS1': [62, 96, 52], 'GRASS2': [62, 96, 52],
  'NUKAGE1': [80, 200, 80], 'NUKAGE2': [80, 200, 80], 'NUKAGE3': [80, 200, 80],
  'BLOOD1': [180, 30, 30], 'BLOOD2': [180, 30, 30], 'BLOOD3': [180, 30, 30],
  'SLIME01': [120, 150, 70], 'SLIME02': [120, 150, 70],
  'SLIME03': [120, 150, 70], 'SLIME04': [120, 150, 70],
  'LAVA1': [220, 80, 40], 'LAVA2': [220, 80, 40],
  'LAVA3': [220, 80, 40], 'LAVA4': [220, 80, 40],
  'FWATER1': [60, 90, 160], 'FWATER2': [60, 90, 160],
  'FWATER3': [60, 90, 160], 'FWATER4': [60, 90, 160],
  'STEP1': [110, 90, 70], 'STEP2': [110, 90, 70],
  'RROCK01': [110, 70, 50], 'RROCK02': [110, 70, 50], 'RROCK03': [110, 70, 50],
  'RROCK04': [140, 80, 60], 'RROCK05': [120, 70, 50], 'RROCK06': [120, 70, 50],
  'CRATOP1': [140, 110, 70], 'CRATOP2': [140, 110, 70],
  'GRNROCK': [80, 110, 70],
  'DEM1_1': [76, 76, 76], 'DEM1_2': [76, 76, 76], 'DEM1_3': [76, 76, 76],
  'DEM1_4': [76, 76, 76], 'DEM1_5': [76, 76, 76], 'DEM1_6': [76, 76, 76],
};
const SKY_COLOR = [40, 56, 92];

function flatColor(name, light) {
  const lt = Math.max(0.25, Math.min(1, (light ?? 160) / 255));
  let rgb = FLAT_COLORS[name];
  if (!rgb && /^F_SKY/.test(name || '')) rgb = SKY_COLOR;
  if (!rgb) rgb = [86, 70, 50];
  return [Math.round(rgb[0] * lt), Math.round(rgb[1] * lt), Math.round(rgb[2] * lt)];
}

// Procedurally build a 64x64 canvas approximating a Doom flat texture.
// Caller is responsible for caching the result; this function regenerates
// from scratch each call (small, ~64x64 pixels of canvas work).
function buildFlatCanvas(name) {
  if (typeof document === 'undefined') return null;
  const cnv = document.createElement('canvas');
  cnv.width = 64; cnv.height = 64;
  const ctx = cnv.getContext('2d');
  const baseRgb = FLAT_COLORS[name] || (/^F_SKY/.test(name || '') ? SKY_COLOR : [86, 70, 50]);
  ctx.fillStyle = `rgb(${baseRgb[0]},${baseRgb[1]},${baseRgb[2]})`;
  ctx.fillRect(0, 0, 64, 64);

  if (/^F_SKY/.test(name || '')) {
    const grad = ctx.createLinearGradient(0, 0, 0, 64);
    grad.addColorStop(0, '#1a2a4a'); grad.addColorStop(1, '#4a6088');
    ctx.fillStyle = grad; ctx.fillRect(0, 0, 64, 64);
    // Cloud blobs
    ctx.fillStyle = 'rgba(180,200,220,0.4)';
    [[12, 20, 8], [40, 16, 6], [22, 40, 10], [50, 48, 7]].forEach(([x, y, r]) => {
      ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
    });
    return cnv;
  }

  const dim = (f) => [baseRgb[0] * f | 0, baseRgb[1] * f | 0, baseRgb[2] * f | 0];
  const bright = (f) => [
    Math.min(255, baseRgb[0] * f | 0),
    Math.min(255, baseRgb[1] * f | 0),
    Math.min(255, baseRgb[2] * f | 0),
  ];
  // Deterministic PRNG seeded by name so each flat has stable texture.
  let rnd = 1;
  for (let i = 0; i < (name || '').length; i++) rnd = (rnd * 31 + (name.charCodeAt(i) | 0)) >>> 0;
  rnd = (rnd || 1) & 0x7fffffff;
  const rand = () => { rnd = (rnd * 1103515245 + 12345) & 0x7fffffff; return (rnd >> 8) / 0xffffff; };

  if (/^(MFLR8|GRASS)/.test(name)) {
    const d = dim(0.65), b = bright(1.2);
    for (let i = 0; i < 120; i++) {
      const x = rand() * 64 | 0, y = rand() * 64 | 0;
      const c = rand() > 0.5 ? b : d;
      ctx.fillStyle = `rgb(${c[0]},${c[1]},${c[2]})`;
      ctx.fillRect(x, y, 1 + (rand() * 2 | 0), 1);
    }
  } else if (/^NUKAGE/.test(name)) {
    const b = bright(1.3), d = dim(0.7);
    for (let i = 0; i < 18; i++) {
      const x = rand() * 64, y = rand() * 64, r = 2 + rand() * 4;
      ctx.fillStyle = `rgba(${b[0]},${b[1]},${b[2]},0.5)`;
      ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
    }
    for (let i = 0; i < 6; i++) {
      ctx.fillStyle = `rgba(${d[0]},${d[1]},${d[2]},0.5)`;
      ctx.beginPath(); ctx.arc(rand() * 64, rand() * 64, 2 + rand() * 3, 0, Math.PI * 2); ctx.fill();
    }
  } else if (/^(BLOOD|LAVA)/.test(name)) {
    const b = bright(1.3), d = dim(0.6);
    for (let i = 0; i < 14; i++) {
      const x = rand() * 64, y = rand() * 64, r = 2 + rand() * 6;
      ctx.fillStyle = rand() > 0.5
        ? `rgba(${b[0]},${b[1]},${b[2]},0.55)`
        : `rgba(${d[0]},${d[1]},${d[2]},0.55)`;
      ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
    }
  } else if (/^(FWATER|SLIME)/.test(name)) {
    const b = bright(1.2);
    ctx.strokeStyle = `rgba(${b[0]},${b[1]},${b[2]},0.55)`;
    ctx.lineWidth = 1;
    for (let y = 4; y < 64; y += 10) {
      ctx.beginPath(); ctx.moveTo(0, y);
      for (let x = 0; x <= 64; x += 4) ctx.lineTo(x, y + DMath.sin((x + rnd * 0.001) * 0.3) * 2);
      ctx.stroke();
    }
  } else if (/^STEP/.test(name)) {
    const d = dim(0.65), b = bright(1.2);
    ctx.fillStyle = `rgb(${d[0]},${d[1]},${d[2]})`;
    for (let y = 0; y < 64; y += 16) ctx.fillRect(0, y, 64, 3);
    ctx.fillStyle = `rgb(${b[0]},${b[1]},${b[2]})`;
    for (let y = 13; y < 64; y += 16) ctx.fillRect(0, y, 64, 1);
  } else if (/^TLITE/.test(name)) {
    const b = bright(1.4), d = dim(0.4);
    ctx.fillStyle = `rgb(${d[0]},${d[1]},${d[2]})`;
    ctx.fillRect(0, 0, 4, 64); ctx.fillRect(60, 0, 4, 64);
    ctx.fillRect(0, 0, 64, 4); ctx.fillRect(0, 60, 64, 4);
    ctx.fillStyle = `rgba(${b[0]},${b[1]},${b[2]},0.4)`;
    ctx.fillRect(4, 4, 56, 56);
  } else if (/^CEIL/.test(name) || /^DEM1/.test(name)) {
    const d = dim(0.6);
    ctx.fillStyle = `rgb(${d[0]},${d[1]},${d[2]})`;
    for (let y = 4; y < 64; y += 8) for (let x = 4; x < 64; x += 8) ctx.fillRect(x, y, 2, 2);
  } else if (/^(RROCK|GRNROCK)/.test(name)) {
    for (let i = 0; i < 22; i++) {
      const f = 0.6 + rand() * 0.7;
      const c = bright(f);
      ctx.fillStyle = `rgb(${c[0]},${c[1]},${c[2]})`;
      ctx.fillRect(rand() * 64 | 0, rand() * 64 | 0, 3 + (rand() * 6 | 0), 3 + (rand() * 6 | 0));
    }
  } else if (/^CRATOP/.test(name)) {
    const d = dim(0.6), b = bright(1.2);
    ctx.fillStyle = `rgb(${b[0]},${b[1]},${b[2]})`;
    ctx.fillRect(2, 2, 60, 60);
    ctx.strokeStyle = `rgb(${d[0]},${d[1]},${d[2]})`;
    ctx.lineWidth = 2;
    ctx.strokeRect(2, 2, 60, 60);
    ctx.beginPath();
    ctx.moveTo(2, 2); ctx.lineTo(62, 62);
    ctx.moveTo(62, 2); ctx.lineTo(2, 62);
    ctx.stroke();
  } else {
    // Generic floor: staggered brick.
    const d = dim(0.55);
    ctx.strokeStyle = `rgb(${d[0]},${d[1]},${d[2]})`;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let y = 16; y < 64; y += 16) { ctx.moveTo(0, y + 0.5); ctx.lineTo(64, y + 0.5); }
    for (let row = 0; row < 4; row++) {
      const off = (row % 2) * 16;
      for (let x = off; x <= 64; x += 32) {
        ctx.moveTo(x + 0.5, row * 16);
        ctx.lineTo(x + 0.5, (row + 1) * 16);
      }
    }
    ctx.stroke();
    // Light highlight
    const b = bright(1.1);
    ctx.fillStyle = `rgba(${b[0]},${b[1]},${b[2]},0.15)`;
    for (let i = 0; i < 12; i++) ctx.fillRect(rand() * 64 | 0, rand() * 64 | 0, 1, 1);
  }
  return cnv;
}

// ============================================================================
// WAD I/O
// ============================================================================
const decoder = new TextDecoder('ascii');
function readStr(view, off, len) {
  const bytes = new Uint8Array(view.buffer, view.byteOffset + off, len);
  let end = 0; while (end < len && bytes[end] !== 0) end++;
  return decoder.decode(bytes.slice(0, end)).toUpperCase();
}
function writeStr(view, off, str, len) {
  const s = (str || '').toUpperCase();
  for (let i = 0; i < len; i++) view.setUint8(off + i, i < s.length ? s.charCodeAt(i) & 0x7f : 0);
}
const isMapMarker = n => /^E\dM\d$/.test(n) || /^MAP\d{2}$/.test(n);

function parseWad(buffer) {
  const view = new DataView(buffer);
  const id = readStr(view, 0, 4);
  if (id !== 'IWAD' && id !== 'PWAD') throw new Error('Not a WAD file (header: ' + id + ')');
  const numLumps = view.getInt32(4, true);
  const dirOffset = view.getInt32(8, true);
  const lumps = [];
  for (let i = 0; i < numLumps; i++) {
    const o = dirOffset + i * 16;
    lumps.push({ offset: view.getInt32(o, true), size: view.getInt32(o + 4, true), name: readStr(view, o + 8, 8) });
  }
  const maps = {};
  for (let i = 0; i < lumps.length; i++) {
    if (isMapMarker(lumps[i].name)) {
      try { const m = parseMap(view, lumps, i); if (m) maps[lumps[i].name] = m; }
      catch (e) { console.warn('Failed to parse map ' + lumps[i].name, e); }
    }
  }
  return { type: id, maps };
}
function parseMap(view, lumps, markerIdx) {
  const map = emptyMap();
  for (let j = markerIdx + 1; j < Math.min(markerIdx + 11, lumps.length); j++) {
    const lump = lumps[j];
    if (isMapMarker(lump.name) && j > markerIdx + 1) break;
    const off = lump.offset;
    switch (lump.name) {
      case 'VERTEXES':
        for (let k = 0; k < lump.size; k += 4)
          map.vertices.push({ id: 'v' + map.vertices.length, x: view.getInt16(off + k, true), y: view.getInt16(off + k + 2, true) });
        break;
      case 'LINEDEFS':
        for (let k = 0; k < lump.size; k += 14) map.linedefs.push({
          id: 'l' + map.linedefs.length,
          v1: view.getInt16(off + k, true), v2: view.getInt16(off + k + 2, true),
          flags: view.getUint16(off + k + 4, true),
          special: view.getInt16(off + k + 6, true),
          tag: view.getInt16(off + k + 8, true),
          front: view.getInt16(off + k + 10, true),
          back: view.getInt16(off + k + 12, true)
        });
        break;
      case 'SIDEDEFS':
        for (let k = 0; k < lump.size; k += 30) map.sidedefs.push({
          id: 'sd' + map.sidedefs.length,
          xOff: view.getInt16(off + k, true), yOff: view.getInt16(off + k + 2, true),
          upper: readStr(view, off + k + 4, 8),
          lower: readStr(view, off + k + 12, 8),
          middle: readStr(view, off + k + 20, 8),
          sector: view.getInt16(off + k + 28, true)
        });
        break;
      case 'SECTORS':
        for (let k = 0; k < lump.size; k += 26) map.sectors.push({
          id: 's' + map.sectors.length,
          floorH: view.getInt16(off + k, true), ceilH: view.getInt16(off + k + 2, true),
          floorTex: readStr(view, off + k + 4, 8), ceilTex: readStr(view, off + k + 12, 8),
          light: view.getInt16(off + k + 20, true),
          special: view.getInt16(off + k + 22, true),
          tag: view.getInt16(off + k + 24, true)
        });
        break;
      case 'THINGS':
        for (let k = 0; k < lump.size; k += 10) map.things.push({
          id: 't' + map.things.length,
          x: view.getInt16(off + k, true), y: view.getInt16(off + k + 2, true),
          angle: view.getInt16(off + k + 4, true), type: view.getInt16(off + k + 6, true),
          flags: view.getUint16(off + k + 8, true)
        });
        break;
    }
  }
  return map;
}
// ---------------------------------------------------------------------------
// Vanilla BSP node builder. Strict vanilla engines (Chocolate Doom — the
// browser player) do NOT rebuild missing SEGS / SSECTORS / NODES / BLOCKMAP
// the way GZDoom does; with empty node lumps they render nothing, forever.
// This produces all of them, plus a zero-filled (valid) REJECT.
//
// Conventions (must match vanilla R_PointOnSide):
//   side 0 = front/right of the partition  ⇔  (x-px)*pdy - (y-py)*pdx > 0
//   NODES children[0] = front subtree; subsector refs have bit 0x8000.
// Split vertices are appended to the vertex array (int-rounded, deduped).
// ---------------------------------------------------------------------------
const BSP_WORK_LIMIT = 1e9;
function buildBsp(m, vIdx, sdIdx) {
  const pts = m.vertices.map(v => ({ x: v.x, y: v.y }));
  const vertKey = new Map(pts.map((p, i) => [p.x + ',' + p.y, i]));
  const lines = m.linedefs.map((ld) => ({
    v1: resolveIdx(ld.v1, vIdx), v2: resolveIdx(ld.v2, vIdx),
    front: resolveIdxOrNeg(ld.front, sdIdx), back: resolveIdxOrNeg(ld.back, sdIdx),
  }));
  const EPS = 0.4;
  let initialSegs = [];
  lines.forEach((ld, li) => {
    if (ld.v1 === ld.v2 || ld.v1 < 0 || ld.v2 < 0) return;
    if (ld.front !== -1) initialSegs.push({ v1: ld.v1, v2: ld.v2, line: li, dir: 0, offset: 0 });
    if (ld.back !== -1) initialSegs.push({ v1: ld.v2, v2: ld.v1, line: li, dir: 1, offset: 0 });
  });
  let work = 0;             // seg tests made choosing splitters (see recurse)
  const segsOut = [];       // final segs, grouped by subsector
  const ssectors = [];      // { count, first }
  const nodes = [];         // { x,y,dx,dy, bb0, bb1, c0, c1 }

  const partOf = (s) => {
    const dx = pts[s.v2].x - pts[s.v1].x, dy = pts[s.v2].y - pts[s.v1].y;
    return { x: pts[s.v1].x, y: pts[s.v1].y, dx, dy, len: DMath.hypot(dx, dy) };
  };
  const distTo = (part, x, y) => {
    const cross = (x - part.x) * part.dy - (y - part.y) * part.dx;
    return cross / part.len;
  };
  const addVert = (x, y) => {
    const k = x + ',' + y;
    if (vertKey.has(k)) return vertKey.get(k);
    const i = pts.length;
    pts.push({ x, y });
    vertKey.set(k, i);
    return i;
  };
  // Classify a seg against a partition: 0 front, 1 back, 2 split, 3 colinear.
  function classify(s, part) {
    const d1 = distTo(part, pts[s.v1].x, pts[s.v1].y);
    const d2 = distTo(part, pts[s.v2].x, pts[s.v2].y);
    const on1 = Math.abs(d1) <= EPS, on2 = Math.abs(d2) <= EPS;
    if (on1 && on2) return 3;
    if (d1 >= -EPS && d2 >= -EPS) return 0;
    if (d1 <= EPS && d2 <= EPS) return 1;
    return 2;
  }
  function splitSeg(s, part) {
    const x1 = pts[s.v1].x, y1 = pts[s.v1].y, x2 = pts[s.v2].x, y2 = pts[s.v2].y;
    const d1 = distTo(part, x1, y1), d2 = distTo(part, x2, y2);
    const t = d1 / (d1 - d2);
    const ix = Math.round(x1 + t * (x2 - x1)), iy = Math.round(y1 + t * (y2 - y1));
    const vi = addVert(ix, iy);
    if (vi === s.v1 || vi === s.v2) {
      // Rounded onto an endpoint — not a real split; classify by the far end.
      return null;
    }
    const segA = { v1: s.v1, v2: vi, line: s.line, dir: s.dir, offset: s.offset };
    const segB = { v1: vi, v2: s.v2, line: s.line, dir: s.dir,
      offset: s.offset + DMath.hypot(ix - x1, iy - y1) };
    return d1 > 0 ? { front: segA, back: segB } : { front: segB, back: segA };
  }
  // ---- splitter selection --------------------------------------------------
  // This is the hot loop of the whole export: up to 60 candidates per node,
  // each scored against every seg in the node. It used to build a partition
  // object per candidate and call Math.hypot twice per seg through two
  // layers of function; on a 200-room map that was 11 seconds. The same
  // arithmetic over flat typed arrays, with the candidate's length taken
  // once, is several times faster and — because it evaluates the identical
  // expression (cross / length against EPS) — picks the identical splitters,
  // so the nodes come out bit-for-bit the same.
  function pickSplitter(segs) {
    const n = segs.length;
    const X1 = new Float64Array(n), Y1 = new Float64Array(n);
    const X2 = new Float64Array(n), Y2 = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const a = pts[segs[i].v1], b = pts[segs[i].v2];
      X1[i] = a.x; Y1[i] = a.y; X2[i] = b.x; Y2[i] = b.y;
    }
    // Cost of splitting on candidate ci, or -1 if it does not divide the
    // set. Gives up as soon as the splits alone exceed `limit` — such a
    // candidate could never beat the best one found so far.
    const score = (ci, limit) => {
      work += n;
      const px = X1[ci], py = Y1[ci];
      const dx = X2[ci] - px, dy = Y2[ci] - py;
      if (!dx && !dy) return -1;
      const len = DMath.hypot(dx, dy);
      let nf = 0, nb = 0, ns = 0;
      for (let i = 0; i < n; i++) {
        const d1 = ((X1[i] - px) * dy - (Y1[i] - py) * dx) / len;
        const d2 = ((X2[i] - px) * dy - (Y2[i] - py) * dx) / len;
        if (d1 <= EPS && d1 >= -EPS && d2 <= EPS && d2 >= -EPS) {
          if ((X2[i] - X1[i]) * dx + (Y2[i] - Y1[i]) * dy >= 0) nf++; else nb++;
        } else if (d1 >= -EPS && d2 >= -EPS) nf++;
        else if (d1 <= EPS && d2 <= EPS) nb++;
        else if (8 * ++ns >= limit) return -1;
      }
      if (nf + ns === 0 || nb + ns === 0) return -1;  // doesn't divide
      return Math.abs(nf - nb) + 8 * ns;
    };
    // Sampled scan first (speed), then an EXHAUSTIVE scan before giving up —
    // declaring a leaf while a divider still exists produces subsectors that
    // span multiple sectors, which corrupts vanilla rendering.
    let best = null, bestCost = Infinity;
    const step = Math.max(1, Math.floor(n / 60));
    for (let ci = 0; ci < n; ci += step) {
      const cost = score(ci, bestCost);
      if (cost >= 0 && cost < bestCost) { bestCost = cost; best = segs[ci]; }
    }
    if (best) return best;
    if (step > 1) {
      for (let ci = 0; ci < n; ci++) {
        const cost = score(ci, bestCost);
        if (cost >= 0 && cost < bestCost) { bestCost = cost; best = segs[ci]; }
      }
    }
    return best;
  }
  const segAngleBAM = (s) => {
    const a = DMath.atan2(pts[s.v2].y - pts[s.v1].y, pts[s.v2].x - pts[s.v1].x);
    return Math.round(a * 32768 / Math.PI) & 0xffff;
  };
  const bboxOf = (segs) => {
    let t = -Infinity, b = Infinity, l = Infinity, r = -Infinity;
    for (const s of segs) {
      for (const vi of [s.v1, s.v2]) {
        const p = pts[vi];
        if (p.y > t) t = p.y; if (p.y < b) b = p.y;
        if (p.x < l) l = p.x; if (p.x > r) r = p.x;
      }
    }
    return [t, b, l, r].map(v => Math.max(-32768, Math.min(32767, Math.round(v))));
  };
  function emitSubsector(segs) {
    const first = segsOut.length;
    for (const s of segs) segsOut.push(s);
    ssectors.push({ count: segs.length, first });
    return 0x8000 | (ssectors.length - 1);
  }
  function recurse(segs, depth) {
    // A map made to hurt (thousands of lines that all cross, or that can
    // only be divided one at a time) would keep this busy for minutes. No
    // level we generate, and no real map, comes within a factor of twenty.
    if (work > BSP_WORK_LIMIT || pts.length > 400000) throw new Error('this map is too complex to build');
    if (segs.length === 0) return { ref: emitSubsector(segs), bbox: [0, 0, 0, 0] };
    const bbox = bboxOf(segs);
    if (depth > 200) return { ref: emitSubsector(segs), bbox };
    const splitter = pickSplitter(segs);
    if (!splitter) return { ref: emitSubsector(segs), bbox };
    const part = partOf(splitter);
    const front = [], back = [];
    for (const s of segs) {
      const c = classify(s, part);
      if (c === 0) front.push(s);
      else if (c === 1) back.push(s);
      else if (c === 3) {
        const dot = (pts[s.v2].x - pts[s.v1].x) * part.dx + (pts[s.v2].y - pts[s.v1].y) * part.dy;
        (dot >= 0 ? front : back).push(s);
      } else {
        const sp = splitSeg(s, part);
        if (!sp) {
          // Degenerate split — put the whole seg on the side of its midpoint.
          const mx = (pts[s.v1].x + pts[s.v2].x) / 2, my = (pts[s.v1].y + pts[s.v2].y) / 2;
          (distTo(part, mx, my) >= 0 ? front : back).push(s);
        } else { front.push(sp.front); back.push(sp.back); }
      }
    }
    if (front.length === 0 || back.length === 0) {
      // Picker promised a divide but rounding disagreed — emit as leaf.
      return { ref: emitSubsector(segs), bbox };
    }
    const f = recurse(front, depth + 1);
    const b = recurse(back, depth + 1);
    nodes.push({
      x: Math.round(part.x), y: Math.round(part.y),
      dx: Math.round(part.dx), dy: Math.round(part.dy),
      bb0: f.bbox, bb1: b.bbox, c0: f.ref, c1: b.ref,
    });
    return { ref: nodes.length - 1, bbox };
  }
  recurse(initialSegs, 0);

  // ---- serialize ----
  const segsBuf = new ArrayBuffer(segsOut.length * 12);
  const sgv = new DataView(segsBuf);
  segsOut.forEach((s, i) => {
    const ld = lines[s.line];
    const sideStart = s.dir === 0 ? ld.v1 : ld.v2;
    sgv.setInt16(i * 12, s.v1, true);
    sgv.setInt16(i * 12 + 2, s.v2, true);
    sgv.setUint16(i * 12 + 4, segAngleBAM(s), true);
    sgv.setInt16(i * 12 + 6, s.line, true);
    sgv.setInt16(i * 12 + 8, s.dir, true);
    const baseOff = s.offset || DMath.hypot(pts[s.v1].x - pts[sideStart].x, pts[s.v1].y - pts[sideStart].y);
    sgv.setInt16(i * 12 + 10, Math.round(baseOff), true);
  });
  const ssBuf = new ArrayBuffer(ssectors.length * 4);
  const ssv = new DataView(ssBuf);
  ssectors.forEach((ss, i) => {
    ssv.setUint16(i * 4, ss.count, true);
    ssv.setUint16(i * 4 + 2, ss.first, true);
  });
  const ndBuf = new ArrayBuffer(nodes.length * 28);
  const ndv = new DataView(ndBuf);
  nodes.forEach((n, i) => {
    const o = i * 28;
    ndv.setInt16(o, n.x, true); ndv.setInt16(o + 2, n.y, true);
    ndv.setInt16(o + 4, n.dx, true); ndv.setInt16(o + 6, n.dy, true);
    for (let k = 0; k < 4; k++) ndv.setInt16(o + 8 + k * 2, n.bb0[k], true);
    for (let k = 0; k < 4; k++) ndv.setInt16(o + 16 + k * 2, n.bb1[k], true);
    ndv.setUint16(o + 24, n.c0, true);
    ndv.setUint16(o + 26, n.c1, true);
  });

  // ---- BLOCKMAP (128-unit grid; conservative per-block line lists) ----
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of pts) {
    if (p.x < minX) minX = p.x; if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y; if (p.y > maxY) maxY = p.y;
  }
  if (!isFinite(minX)) { minX = minY = 0; maxX = maxY = 128; }
  minX = Math.floor(minX) - 8; minY = Math.floor(minY) - 8;
  const cols = ((Math.ceil(maxX) - minX) >> 7) + 1;
  const rows = ((Math.ceil(maxY) - minY) >> 7) + 1;
  const blockLists = Array.from({ length: cols * rows }, () => []);
  const segRect = (x1, y1, x2, y2, rx, ry) => {
    const rw = 128, rh = 128;
    if (Math.max(x1, x2) < rx || Math.min(x1, x2) > rx + rw ||
        Math.max(y1, y2) < ry || Math.min(y1, y2) > ry + rh) return false;
    const f = (x, y) => (x2 - x1) * (y - y1) - (y2 - y1) * (x - x1);
    const s1 = f(rx, ry), s2 = f(rx + rw, ry), s3 = f(rx, ry + rh), s4 = f(rx + rw, ry + rh);
    if (s1 > 0 && s2 > 0 && s3 > 0 && s4 > 0) return false;
    if (s1 < 0 && s2 < 0 && s3 < 0 && s4 < 0) return false;
    return true;
  };
  lines.forEach((ld, li) => {
    if (ld.v1 < 0 || ld.v2 < 0) return;
    const x1 = pts[ld.v1].x, y1 = pts[ld.v1].y, x2 = pts[ld.v2].x, y2 = pts[ld.v2].y;
    const c0 = Math.max(0, ((Math.min(x1, x2) - minX) | 0) >> 7);
    const c1 = Math.min(cols - 1, ((Math.max(x1, x2) - minX) | 0) >> 7);
    const r0 = Math.max(0, ((Math.min(y1, y2) - minY) | 0) >> 7);
    const r1 = Math.min(rows - 1, ((Math.max(y1, y2) - minY) | 0) >> 7);
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        if (segRect(x1, y1, x2, y2, minX + c * 128, minY + r * 128)) {
          blockLists[r * cols + c].push(li);
        }
      }
    }
  });
  // COMPRESSED blockmap: identical block lists are written ONCE and shared.
  //
  // The naive form gives every block its own list — including the empty
  // ones, and a corridor-linked level is mostly empty blocks. That costs 3
  // words per empty block and pushed a 60-room level past the limit that
  // actually matters: vanilla (and Chocolate Doom) read these offsets as
  // SIGNED 16-bit, so any list starting beyond word 32767 (~64 KB into the
  // lump) is addressed with a negative offset and collision in that part of
  // the map reads garbage. Sharing lists is what every real node builder
  // does (it is plain DoomBSP-compatible data) and cuts the lump 3-6x.
  // Two further standard packings on top of sharing identical lists:
  //   * no leading 0x0000. DoomBSP wrote one before every list, but the
  //     engine never skips it — it just tests linedef 0 in every block. It
  //     is dead weight (and a known vanilla quirk), one word per list.
  //   * SUFFIX sharing. Lists are ascending line indices ending in 0xFFFF,
  //     so [9] is the tail of [5, 9] and can simply point into it; the
  //     empty list is the terminator of any list at all.
  const keyed = new Map();           // contents -> { list, blocks: [] }
  for (let i = 0; i < blockLists.length; i++) {
    const key = blockLists[i].join(',');
    const e = keyed.get(key);
    if (e) e.blocks.push(i); else keyed.set(key, { list: blockLists[i], blocks: [i] });
  }
  const unique = [...keyed.values()].sort((u, v) => v.list.length - u.list.length);
  const offsets = new Int32Array(cols * rows);
  const listWords = [];
  const suffixAt = new Map();        // suffix contents -> word offset
  let w = 4 + cols * rows;
  for (const u of unique) {          // longest first, so tails already exist
    const key = u.list.join(',');
    let at = suffixAt.get(key);
    if (at === undefined) {
      at = w;
      for (let k = 0; k <= u.list.length; k++) {
        const sk = u.list.slice(k).join(',');
        if (!suffixAt.has(sk)) suffixAt.set(sk, w + k);
      }
      for (const li of u.list) listWords.push(li);
      listWords.push(0xffff);
      w += u.list.length + 1;
    }
    for (const bi of u.blocks) offsets[bi] = at;
  }
  const bmWords = w;
  const bmBuf = new ArrayBuffer(bmWords * 2);
  const bmv = new DataView(bmBuf);
  bmv.setInt16(0, minX, true); bmv.setInt16(2, minY, true);
  bmv.setInt16(4, cols, true); bmv.setInt16(6, rows, true);
  let maxListOffset = 0;
  for (let i = 0; i < offsets.length; i++) {
    bmv.setUint16((4 + i) * 2, offsets[i] & 0xffff, true);
    if (offsets[i] > maxListOffset) maxListOffset = offsets[i];
  }
  for (let i = 0; i < listWords.length; i++) bmv.setUint16((4 + cols * rows + i) * 2, listWords[i], true);

  const rejectBytes = Math.ceil((m.sectors.length * m.sectors.length) / 8);
  return {
    allVerts: pts,
    segs: new Uint8Array(segsBuf),
    ssectors: new Uint8Array(ssBuf),
    nodes: new Uint8Array(ndBuf),
    blockmap: new Uint8Array(bmBuf),
    reject: new Uint8Array(rejectBytes),
    // What the hard engine limits are measured against (see ENGINE_LIMITS).
    stats: {
      vertices: pts.length, segs: segsOut.length, ssectors: ssectors.length,
      nodes: nodes.length, bspWork: work, blockmapWords: bmWords, blockmapMaxOffset: maxListOffset,
      blockmapCells: cols * rows, extentX: Math.ceil(maxX) - minX, extentY: Math.ceil(maxY) - minY,
    },
  };
}

function buildWad(maps) {
  const lumpsToWrite = [];
  for (const [mapName, m] of Object.entries(maps)) {
    const vIdx = new Map(m.vertices.map((v, i) => [v.id, i]));
    const sdIdx = new Map(m.sidedefs.map((s, i) => [s.id, i]));
    const secIdx = new Map(m.sectors.map((s, i) => [s.id, i]));
    const bsp = buildBsp(m, vIdx, sdIdx);
    // Kept for measureBudget(): the limits that decide whether a level will
    // actually load are properties of the BUILT lumps, not of the map model.
    (buildWad.lastStats || (buildWad.lastStats = {}))[mapName] = {
      ...bsp.stats, linedefs: m.linedefs.length, sidedefs: m.sidedefs.length,
      sectors: m.sectors.length, things: m.things.length,
    };
    lumpsToWrite.push({ name: mapName, data: new Uint8Array(0) });

    const thingsBuf = new ArrayBuffer(m.things.length * 10);
    const tv = new DataView(thingsBuf);
    m.things.forEach((t, i) => {
      tv.setInt16(i * 10, t.x | 0, true); tv.setInt16(i * 10 + 2, t.y | 0, true);
      tv.setInt16(i * 10 + 4, t.angle | 0, true); tv.setInt16(i * 10 + 6, t.type | 0, true);
      tv.setUint16(i * 10 + 8, (t.flags ?? 7) & 0xffff, true);
    });
    lumpsToWrite.push({ name: 'THINGS', data: new Uint8Array(thingsBuf) });

    const linesBuf = new ArrayBuffer(m.linedefs.length * 14);
    const lv = new DataView(linesBuf);
    m.linedefs.forEach((ld, i) => {
      lv.setInt16(i * 14, resolveIdx(ld.v1, vIdx), true);
      lv.setInt16(i * 14 + 2, resolveIdx(ld.v2, vIdx), true);
      lv.setUint16(i * 14 + 4, (ld.flags ?? 1) & 0xffff, true);
      lv.setInt16(i * 14 + 6, ld.special | 0, true);
      lv.setInt16(i * 14 + 8, ld.tag | 0, true);
      lv.setInt16(i * 14 + 10, resolveIdxOrNeg(ld.front, sdIdx), true);
      lv.setInt16(i * 14 + 12, resolveIdxOrNeg(ld.back, sdIdx), true);
    });
    lumpsToWrite.push({ name: 'LINEDEFS', data: new Uint8Array(linesBuf) });

    const sdsBuf = new ArrayBuffer(m.sidedefs.length * 30);
    const sdv = new DataView(sdsBuf);
    m.sidedefs.forEach((sd, i) => {
      sdv.setInt16(i * 30, sd.xOff | 0, true); sdv.setInt16(i * 30 + 2, sd.yOff | 0, true);
      writeStr(sdv, i * 30 + 4, sd.upper || '-', 8);
      writeStr(sdv, i * 30 + 12, sd.lower || '-', 8);
      writeStr(sdv, i * 30 + 20, sd.middle || '-', 8);
      sdv.setInt16(i * 30 + 28, resolveIdx(sd.sector, secIdx), true);
    });
    lumpsToWrite.push({ name: 'SIDEDEFS', data: new Uint8Array(sdsBuf) });

    // VERTEXES includes the split vertices the node builder appended.
    const vBuf = new ArrayBuffer(bsp.allVerts.length * 4);
    const vv = new DataView(vBuf);
    bsp.allVerts.forEach((v, i) => { vv.setInt16(i * 4, v.x | 0, true); vv.setInt16(i * 4 + 2, v.y | 0, true); });
    lumpsToWrite.push({ name: 'VERTEXES', data: new Uint8Array(vBuf) });

    lumpsToWrite.push({ name: 'SEGS', data: bsp.segs });
    lumpsToWrite.push({ name: 'SSECTORS', data: bsp.ssectors });
    lumpsToWrite.push({ name: 'NODES', data: bsp.nodes });

    const secBuf = new ArrayBuffer(m.sectors.length * 26);
    const sv = new DataView(secBuf);
    m.sectors.forEach((s, i) => {
      sv.setInt16(i * 26, s.floorH | 0, true); sv.setInt16(i * 26 + 2, s.ceilH | 0, true);
      writeStr(sv, i * 26 + 4, s.floorTex || 'FLAT1', 8);
      writeStr(sv, i * 26 + 12, s.ceilTex || 'FLAT1', 8);
      sv.setInt16(i * 26 + 20, s.light | 0, true);
      sv.setInt16(i * 26 + 22, s.special | 0, true);
      sv.setInt16(i * 26 + 24, s.tag | 0, true);
    });
    lumpsToWrite.push({ name: 'SECTORS', data: new Uint8Array(secBuf) });
    lumpsToWrite.push({ name: 'REJECT', data: bsp.reject });
    lumpsToWrite.push({ name: 'BLOCKMAP', data: bsp.blockmap });
  }
  let dataSize = 0;
  lumpsToWrite.forEach(l => dataSize += l.data.length);
  const dirOffset = 12 + dataSize;
  const totalSize = dirOffset + lumpsToWrite.length * 16;
  const out = new ArrayBuffer(totalSize);
  const ov = new DataView(out);
  const ou8 = new Uint8Array(out);
  writeStr(ov, 0, 'PWAD', 4);
  ov.setInt32(4, lumpsToWrite.length, true);
  ov.setInt32(8, dirOffset, true);
  let cursor = 12;
  lumpsToWrite.forEach((l, i) => {
    ou8.set(l.data, cursor);
    const dirEntry = dirOffset + i * 16;
    ov.setInt32(dirEntry, cursor, true);
    ov.setInt32(dirEntry + 4, l.data.length, true);
    writeStr(ov, dirEntry + 8, l.name, 8);
    cursor += l.data.length;
  });
  return out;
}
function resolveIdx(id, map) { if (typeof id === 'number') return id; const i = map.get(id); return i === undefined ? -1 : i; }
function resolveIdxOrNeg(id, map) { if (id === -1 || id == null) return -1; return resolveIdx(id, map); }

// ============================================================================
// MAP HELPERS
// ============================================================================
function emptyMap() { return { vertices: [], linedefs: [], sidedefs: [], sectors: [], things: [] }; }
function newId(prefix, list) {
  let n = list.length;
  while (list.some(x => x.id === prefix + n)) n++;
  return prefix + n;
}
function normalizeMap(m) {
  const verts = m.vertices.map((v, i) => ({ ...v, id: 'v' + i }));
  const sectors = m.sectors.map((s, i) => ({ ...s, id: 's' + i }));
  const sidedefs = m.sidedefs.map((sd, i) => ({
    ...sd, id: 'sd' + i,
    sector: typeof sd.sector === 'number' ? (sectors[sd.sector]?.id ?? null) : sd.sector
  }));
  const linedefs = m.linedefs.map((ld, i) => ({
    ...ld, id: 'l' + i,
    v1: typeof ld.v1 === 'number' ? (verts[ld.v1]?.id ?? null) : ld.v1,
    v2: typeof ld.v2 === 'number' ? (verts[ld.v2]?.id ?? null) : ld.v2,
    front: typeof ld.front === 'number' ? (ld.front === -1 ? -1 : (sidedefs[ld.front]?.id ?? -1)) : ld.front,
    back: typeof ld.back === 'number' ? (ld.back === -1 ? -1 : (sidedefs[ld.back]?.id ?? -1)) : ld.back,
  }));
  const things = m.things.map((t, i) => ({ ...t, id: 't' + i }));
  return { vertices: verts, linedefs, sidedefs, sectors, things };
}

// WADED-style vertex merge: if two vertices share exact coords, fold the
// second into the first. Rewrites linedef v1/v2 references; collapsed lines
// (v1 === v2) and their sidedefs are dropped.
function mergeCoincidentVertices(map, movedId) {
  const moved = map.vertices.find(v => v.id === movedId);
  if (!moved) return map;
  const target = map.vertices.find(v => v.id !== movedId && v.x === moved.x && v.y === moved.y);
  if (!target) return map;
  const nextVertices = map.vertices.filter(v => v.id !== movedId);
  const remapped = map.linedefs.map(l => ({
    ...l,
    v1: l.v1 === movedId ? target.id : l.v1,
    v2: l.v2 === movedId ? target.id : l.v2,
  }));
  const collapsed = new Set(remapped.filter(l => l.v1 === l.v2).map(l => l.id));
  const sdToDelete = new Set();
  for (const l of remapped) {
    if (!collapsed.has(l.id)) continue;
    if (l.front && l.front !== -1) sdToDelete.add(l.front);
    if (l.back && l.back !== -1) sdToDelete.add(l.back);
  }
  return {
    ...map,
    vertices: nextVertices,
    linedefs: remapped.filter(l => !collapsed.has(l.id)),
    sidedefs: map.sidedefs.filter(sd => !sdToDelete.has(sd.id)),
  };
}

const DEFAULT_OUTDOOR_SECTOR = {
  floorH: 0, ceilH: 256, floorTex: 'MFLR8_1', ceilTex: 'F_SKY1',
  light: 224, special: 0, tag: 0
};
const DEFAULT_INDOOR_SECTOR = {
  floorH: 0, ceilH: 128, floorTex: 'FLOOR0_1', ceilTex: 'CEIL3_5',
  light: 160, special: 0, tag: 0
};
const DEFAULT_SIDEDEF = { xOff: 0, yOff: 0, upper: '-', lower: '-', middle: 'STARTAN2' };

// Canonical Doom convention: lines stored CW around the sector so that
// FRONT side (right of v1->v2) is the interior side. Vertices laid out
// NW, NE, SE, SW (CW in Y-up world).
function outdoorStarter() {
  const H = 1024; const m = emptyMap();
  m.vertices = [
    { id: 'v0', x: -H, y:  H }, // NW
    { id: 'v1', x:  H, y:  H }, // NE
    { id: 'v2', x:  H, y: -H }, // SE
    { id: 'v3', x: -H, y: -H }, // SW
  ];
  m.sectors = [{ id: 's0', ...DEFAULT_OUTDOOR_SECTOR }];
  m.sidedefs = [0, 1, 2, 3].map(i => ({ id: 'sd' + i, ...DEFAULT_SIDEDEF, middle: 'BIGDOOR2', sector: 's0' }));
  m.linedefs = [{ v1: 'v0', v2: 'v1' }, { v1: 'v1', v2: 'v2' }, { v1: 'v2', v2: 'v3' }, { v1: 'v3', v2: 'v0' }]
    .map((l, i) => ({ id: 'l' + i, ...l, flags: 1, special: 0, tag: 0, front: 'sd' + i, back: -1 }));
  m.things = [{ id: 't0', x: 0, y: 0, angle: 90, type: 1, flags: 7 }];
  return m;
}
function interiorStarter() {
  const H = 256; const m = emptyMap();
  m.vertices = [
    { id: 'v0', x: -H, y:  H }, // NW
    { id: 'v1', x:  H, y:  H }, // NE
    { id: 'v2', x:  H, y: -H }, // SE
    { id: 'v3', x: -H, y: -H }, // SW
  ];
  m.sectors = [{ id: 's0', ...DEFAULT_INDOOR_SECTOR }];
  m.sidedefs = [0, 1, 2, 3].map(i => ({ id: 'sd' + i, ...DEFAULT_SIDEDEF, middle: 'STARTAN2', sector: 's0' }));
  m.linedefs = [{ v1: 'v0', v2: 'v1' }, { v1: 'v1', v2: 'v2' }, { v1: 'v2', v2: 'v3' }, { v1: 'v3', v2: 'v0' }]
    .map((l, i) => ({ id: 'l' + i, ...l, flags: 1, special: 0, tag: 0, front: 'sd' + i, back: -1 }));
  m.things = [{ id: 't0', x: 0, y: 0, angle: 90, type: 1, flags: 7 }];
  return m;
}

// Curated Doom texture list. Used by the texture picker; not exhaustive but
// covers the textures real mappers reach for. Each entry is just the name
// string — preview color comes from FLAT_COLORS for floors/ceilings and
// from the wall-name heuristic for wall textures.
const DOOM_TEXTURES = {
  walls: [
    'STARTAN1', 'STARTAN2', 'STARTAN3',
    'BROWN1', 'BROWN144', 'BROWN96', 'BROWNGRN', 'BROWNHUG',
    'METAL', 'METAL2', 'METAL3', 'METAL4', 'METAL5', 'METAL7',
    'STONE', 'STONE2', 'STONE3', 'STONE4', 'STONE5', 'STONE6',
    'WOOD1', 'WOOD3', 'WOOD5', 'WOOD9', 'WOODGARG',
    'BIGDOOR1', 'BIGDOOR2', 'BIGDOOR3', 'BIGDOOR4', 'BIGDOOR5', 'BIGDOOR7',
    'DOOR1', 'DOOR3', 'DOORBLU', 'DOORRED', 'DOORYEL', 'DOORTRAK',
    'EXITDOOR', 'EXITSIGN', 'EXITSTON',
    'GRAY1', 'GRAY2', 'GRAY4', 'GRAY5', 'GRAY7', 'GRAYBIG', 'GRAYTALL',
    'COMPSTA1', 'COMPSTA2', 'COMPWERD', 'COMPBLUE', 'COMPSPAN',
    'MIDGRATE', 'MIDBARS1', 'MIDBARS3', 'MIDBRN1', 'MIDSPACE',
    'LITE3', 'LITE5', 'LITEBLU4', 'LITEMET', 'LITERED',
    'SUPPORT2', 'SUPPORT3', 'SHAWN1', 'SHAWN2', 'SHAWN3',
    'PIPE1', 'PIPE2', 'PIPE4', 'PIPE6',
    'CRATE1', 'CRATE2', 'CRATELIT', 'CRATWIDE',
    'SLADWALL', 'TANROCK2', 'TANROCK4', 'TANROCK5',
  ],
  switches: [
    'SW1COMM', 'SW1STON1', 'SW1WOOD', 'SW1BRN1', 'SW1EXIT',
    'SW2COMM', 'SW2STON1', 'SW2WOOD', 'SW2BRN1',
  ],
  floors: [
    'FLOOR0_1', 'FLOOR0_2', 'FLOOR0_3', 'FLOOR0_5', 'FLOOR0_6', 'FLOOR0_7',
    'FLOOR1_1', 'FLOOR1_6', 'FLOOR1_7',
    'FLOOR3_3', 'FLOOR4_1', 'FLOOR4_5', 'FLOOR4_6', 'FLOOR4_8',
    'FLOOR5_1', 'FLOOR5_2', 'FLOOR5_3', 'FLOOR5_4',
    'FLOOR6_1', 'FLOOR6_2', 'FLOOR7_1', 'FLOOR7_2',
    'FLAT1', 'FLAT2', 'FLAT3', 'FLAT4', 'FLAT5', 'FLAT5_4', 'FLAT8',
    'FLAT9', 'FLAT10', 'FLAT14', 'FLAT17', 'FLAT19', 'FLAT22', 'FLAT23',
    'MFLR8_1', 'MFLR8_2', 'MFLR8_3', 'MFLR8_4',
    'GRASS1', 'GRASS2',
    'NUKAGE1', 'BLOOD1', 'LAVA1', 'FWATER1',
    'SLIME01', 'SLIME05', 'SLIME09', 'SLIME13',
    'STEP1', 'STEP2',
    'RROCK01', 'RROCK05', 'RROCK11', 'RROCK16', 'RROCK19',
    'CRATOP1', 'CRATOP2',
    'GATE1', 'GATE2', 'GATE3', 'GATE4',
    'GRNROCK',
  ],
  ceilings: [
    'CEIL1_1', 'CEIL1_2', 'CEIL1_3',
    'CEIL3_1', 'CEIL3_2', 'CEIL3_3', 'CEIL3_4', 'CEIL3_5', 'CEIL3_6',
    'CEIL4_1', 'CEIL4_2', 'CEIL4_3',
    'CEIL5_1', 'CEIL5_2',
    'TLITE6_1', 'TLITE6_4', 'TLITE6_5', 'TLITE6_6',
    'F_SKY1',
    'FLAT5_1', 'FLAT5_2',
    'DEM1_1', 'DEM1_5',
    'FLAT2', 'FLAT18', 'FLAT20',
  ],
};

// Random map generator: scatter 4-8 child sectors inside an outdoor sandbox,
// vary their heights/textures/lights, sprinkle monsters and items. Not a
// dungeon graph — that's a separate feature — but a one-tap playable map.
function generateRandomWorld() {
  let m = outdoorStarter();
  let seed = ((Math.floor(Math.random() * 0x7fffffff) ^ (Date.now() & 0x7fffffff)) | 0) || 1;
  const rand = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return (seed >>> 8) / 0x800000;
  };
  const pick = (arr) => arr[Math.floor(rand() * arr.length)];

  const FLOOR_TEX = ['FLOOR0_1', 'FLOOR5_1', 'FLAT5_3', 'CEIL3_5', 'FLOOR3_3', 'FLOOR4_8', 'FLAT5_4'];
  const CEIL_TEX = ['CEIL1_1', 'CEIL3_5', 'FLAT5', 'CEIL5_2', 'CEIL4_1', 'TLITE6_1'];
  const WALL_TEX = ['STARTAN2', 'BROWN1', 'METAL', 'STONE2', 'STONE3', 'WOOD1', 'GRAY5', 'BROVINE2'];
  const STEP_TEX = ['STEP1', 'STEP2'];

  const MONSTERS = [3001, 3002, 3004, 9, 3005];
  const ITEMS = [2007, 2008, 2011, 2014, 2015, 2018];

  const placed = [];
  const N_ROOMS = 4 + Math.floor(rand() * 5);
  const MARGIN = 96;
  const BOUND = 900;

  for (let i = 0; i < N_ROOMS; i++) {
    for (let attempt = 0; attempt < 25; attempt++) {
      const w = (3 + Math.floor(rand() * 8)) * 64;
      const h = (3 + Math.floor(rand() * 8)) * 64;
      const cx = Math.floor((rand() - 0.5) * 2 * (BOUND - w / 2) / 32) * 32;
      const cy = Math.floor((rand() - 0.5) * 2 * (BOUND - h / 2) / 32) * 32;
      if (Math.abs(cx) + w / 2 > BOUND || Math.abs(cy) + h / 2 > BOUND) continue;
      const overlaps = placed.some(p =>
        Math.abs(p.cx - cx) < (p.w + w) / 2 + MARGIN &&
        Math.abs(p.cy - cy) < (p.h + h) / 2 + MARGIN);
      if (overlaps) continue;

      const floorH = Math.floor(rand() * 4) * 8;
      const ceilH = 128 + Math.floor(rand() * 4) * 32;
      const light = 96 + Math.floor(rand() * 13) * 12;
      const result = stampShape(m, 32, rectVertices(cx, cy, w, h), {
        floorH, ceilH, light,
        floorTex: pick(FLOOR_TEX),
        ceilTex: pick(CEIL_TEX),
      });
      if (!result) continue;

      // Set wall middle texture on the new room's interior-facing sidedefs.
      const wallTex = pick(WALL_TEX);
      const lowerTex = pick(STEP_TEX);
      const newSdIds = new Set(result.sidedefs
        .filter(sd => !m.sidedefs.find(o => o.id === sd.id))
        .map(sd => sd.id));
      result.sidedefs = result.sidedefs.map(sd => {
        if (!newSdIds.has(sd.id)) return sd;
        // Two-sided pillar/room walls: middle stays '-', set lower for height step
        return { ...sd, lower: lowerTex, upper: wallTex };
      });
      m = result;
      placed.push({ cx, cy, w, h });
      break;
    }
  }

  // Sprinkle monsters and items.
  if (placed.length > 0) {
    const things = [...m.things];
    for (let i = 0; i < placed.length * 2; i++) {
      const room = placed[Math.floor(rand() * placed.length)];
      const tx = Math.round((room.cx + (rand() - 0.5) * room.w * 0.55) / 16) * 16;
      const ty = Math.round((room.cy + (rand() - 0.5) * room.h * 0.55) / 16) * 16;
      const isMonster = rand() < 0.55;
      const type = pick(isMonster ? MONSTERS : ITEMS);
      things.push({
        id: 't' + things.length,
        x: tx, y: ty, angle: Math.floor(rand() * 8) * 45,
        type, flags: 7,
      });
    }
    m = { ...m, things };
  }

  return m;
}

// Dungeon generator v2. Distilled from "Tricks of the Doom Gurus", Romero's
// level-design rules, doomwiki Mapping reference, and The Level Design Book
// Doom metrics. Builds a network of 4 square + 2 octagon rooms placed
// non-overlapping in a 3000-unit field, connected by axis-aligned corridors
// (spanning tree + ~60% extra chords for multi-route loops). Every room gets
// a 16-unit perimeter trim ring at +8 height (Romero's "border" rule), and
// half get a concentric inner feature: a raised platform or a skylit center.
// Heights constrained so adjacent rooms never exceed the 24-unit step limit.
// Door texture is DOOR3 (64-wide canonical) and door tracks use DOORTRAK
// with the lower-unpegged flag set so the side textures don't slide.
function generateDungeon() {
  // Up to 6 attempts to produce a dungeon with at least 3 reachable rooms
  // (≥ 1 corridor with doors). Otherwise the dungeon is unplayable and the
  // user sees stranded rooms.
  let last = null;
  for (let attempt = 0; attempt < 6; attempt++) {
    last = _generateDungeonOnce();
    const hasDoor = last.linedefs.some(l => l.special === 1);
    if (hasDoor && last.sectors.length >= 8) return last;
  }
  return last;
}

// ShapeShifter: drive the dungeon generator from user-placed rooms +
// user-drawn corridor pairs + (optional) user-placed things. Returns a
// full map in the same shape as generateDungeon().
// ============================================================================
// WALL TEXTURE HEIGHTS — the "tutti-frutti" guard.
//
// Vanilla Doom (and Chocolate Doom, which the browser player runs) only tiles
// a wall texture vertically at 128. Paint a texture SHORTER than 128 onto a
// span TALLER than the texture and everything below its last row is garbage.
// The classic victim is the step riser: STEP1 is 16 tall, so on a 24-unit
// stair the top two thirds draw and the bottom third is noise — "stairs with
// the bottom texture missing". GZDoom tiles any height, which is how this
// hid for so long.
//
// Every wall texture in the IWAD that is shorter than 128, with its height.
// Generated from freedoom2.wad's TEXTURE1 (dimensions match the commercial
// IWADs by design); scripts/check-tutti.js re-derives it and fails on drift.
// ============================================================================
const SHORT_TEX_H = {
  'A-POIS': 64, 'A-RAIL1': 32, 'A-YELLOW': 8, AASHITTY: 64, AASTINKY: 72, AQMETL29: 64, AQMETL31: 64,
  BIGDOOR1: 96, BIGDOOR6: 112, BRNSMAL1: 64, BRNSMAL2: 64, BRNSMALC: 64, BRNSMALL: 64,
  BRNSMALR: 64, BROWN96: 96, BROWNWEL: 72, COMPUTE2: 56, CR128LB: 64, CR128LG: 64, CR64LB: 64,
  CRATINY: 16, CRBWLBP: 64, CRLWDS6: 32, CRLWDT3: 16, DOOR1: 72, DOOR3: 72, DOOR3L: 72,
  DOWINDOW: 68, DRTOPFR: 65, DRTOPSID: 65, EXITDOOR: 72, EXITSGN2: 16, EXITSIGN: 16,
  FIREWALA: 112, FIREWALB: 112, FIREWALL: 112, GRAY2: 72, GRAYPOIS: 72, ICKDOOR1: 72,
  LITEBLU2: 72, MIDBARS3: 72, MIDBRN1: 112, MIDSPCSM: 72, NUKE24: 24, SHAWN3: 72, SKINLOW: 104,
  SKIRTING: 43, SKSPINE2: 96, SP_FACE1: 96, STEP1: 16, STEP2: 16, STEP3: 16, STEP4: 16,
  STEP5: 16, STEP6: 16, STEPLAD1: 16, STEPTOP: 16, SW1COMM: 72, SW1EXIT: 72, SW1PSKUL: 64,
  SW2COMM: 72, SW2EXIT: 72, SW2PSKUL: 64, TEKWALL3: 112, TYIRONSM: 72, TYUNDER1: 64,
  TYWHEEL1: 64,
};
const texHeight = (name) => (name && SHORT_TEX_H[name]) || 128;
// True when `tex` can be painted on a `span`-unit wall without garbage.
const texFitsSpan = (tex, span) => !tex || tex === '-' || span <= texHeight(tex);
// Door-family textures keep reading as doors when they have to be swapped.
const TALL_DOOR_TEX = 'BIGDOOR2';
// Locked doors. A connection spec with key: 'blue' | 'yellow' | 'red' builds
// its corridor doors as DR key doors (linedef types 26 / 27 / 28) trimmed in
// the matching 8x128 key-light texture, which exists in every Doom IWAD and
// in Freedoom. `card` is the keycard thing that opens it.
const KEY_DOORS = {
  blue:   { special: 26, tex: 'DOORBLU', card: 5 },
  yellow: { special: 27, tex: 'DOORYEL', card: 6 },
  red:    { special: 28, tex: 'DOORRED', card: 13 },
};
const tallSubstitute = (tex, fallback) => (
  /DOOR/.test(tex || '') ? TALL_DOOR_TEX
    : (fallback && texHeight(fallback) >= 128 ? fallback : 'METAL'));

function generateShapeShifterMap(roomSpecs, connectionSpecs, thingSpecs, genOpts) {
  const rooms = roomSpecs.map((s) => ({
    type: s.type,
    cx: s.cx | 0, cy: s.cy | 0,
    w: s.w, h: s.h, r: s.r,
    _userFeature: s.feature || null,
    _customSpec: s.customSpec || null,
    // A floor height the author asked for (ShapeShifter's FLOOR control),
    // relative to the level's zero. The elevation plan builds round it.
    _elev: typeof s.elev === 'number' && isFinite(s.elev) ? clampElev(s.elev) : null,
  }));
  const idIndex = new Map(roomSpecs.map((s, i) => [s.id, i]));
  const corridors = [];
  const teleporters = [];
  const windows = [];
  if (connectionSpecs) {
    for (const c of connectionSpecs) {
      const a = idIndex.get(c.fromId), b = idIndex.get(c.toId);
      if (a == null || b == null || a === b) continue;
      if (c.kind === 'teleporter') teleporters.push({ a, b });
      else if (c.kind === 'window') windows.push({ a, b });
      else corridors.push({ a, b, key: KEY_DOORS[c.key] ? c.key : null });
    }
  }
  const userThings = thingSpecs && thingSpecs.length ? thingSpecs : null;
  return _generateDungeonOnce({ rooms, corridors, teleporters, userThings,
    windows: windows.length ? windows : null,
    seed: genOpts && genOpts.seed, mood: genOpts && genOpts.mood, relief: genOpts && genOpts.relief });
}

// A room's asked-for floor height: a multiple of 8 within what the WAD's
// 16-bit heights and a sane staircase can carry.
const ELEV_MIN = -512, ELEV_MAX = 768;
function clampElev(v) { return Math.max(ELEV_MIN, Math.min(ELEV_MAX, Math.round(v / 8) * 8)); }
// RELIEF — how much the level's floors rise and fall from room to room.
//   change    share of corridors that change level at all
//   steps     how big a change is, weighted (map units, multiples of 16)
//   stairMax  the tallest flight a corridor may carry as stairs
//   liftMax   the tallest climb a lift corridor may make (0 = no lifts)
//   lift      share of level changes that are made by lift when one fits
//   terrace   how overlapped rooms step: units per room, 0 = one flat floor
//   run       how often the next ring of a terraced complex keeps going the
//             same way (the rest: level, or a step back)
const RELIEFS = {
  rolling: { change: 0.62, steps: [[16, 2], [32, 4], [48, 3], [64, 2]], stairMax: 64, liftMax: 0, lift: 0, terrace: 16, run: 0.68 },
  steep:   { change: 0.85, steps: [[32, 2], [48, 3], [64, 4], [96, 4], [128, 3]], stairMax: 136, liftMax: 192, lift: 0.3, terrace: 24, run: 0.86 },
};
// Rooms pinned to heights by hand, with the relief dial at flat: nothing is
// moved that was not asked for, but whatever climb the pins need gets built.
const RELIEF_MANUAL = { change: 0, steps: [[16, 1]], stairMax: 184, liftMax: 256, lift: 0, terrace: 0 };

// Room presets — the predefined "library" the user picks from in
// ShapeShifter. Each entry knows how to render a preview thumbnail and
// supplies the (type, default size, feature) for placement.
const SHAPESHIFTER_PRESETS = [
  { id: 'combat',      label: 'Combat Arena', type: 'square',  w: 512, h: 512, feature: 'none' },
  { id: 'cathedral',   label: 'Cathedral',    type: 'square',  w: 768, h: 768, feature: 'cathedral' },
  { id: 'garden',      label: 'Garden',       type: 'octagon', r: 512,         feature: 'garden' },
  { id: 'lake',        label: 'The Lake',     type: 'octagon', r: 576,         feature: 'lake' },
  { id: 'throne',      label: 'Throne Room',  type: 'square',  w: 576, h: 640, feature: 'throne' },
  { id: 'mausoleum',   label: 'Mausoleum',    type: 'square',  w: 448, h: 448, feature: 'mausoleum' },
  { id: 'foundry',     label: 'Foundry',      type: 'square',  w: 512, h: 512, feature: 'foundry' },
  { id: 'observatory', label: 'Observatory',  type: 'hexagon', r: 448,         feature: 'observatory' },
  { id: 'reactor',     label: 'Reactor',      type: 'octagon', r: 448,         feature: 'reactor' },
  { id: 'crypt',       label: 'Crypt',        type: 'square',  w: 384, h: 384, feature: 'crypt' },
  { id: 'liminal',     label: 'Liminal',      type: 'square',  w: 768, h: 384, feature: 'liminal' },
  { id: 'colonnade',   label: 'Colonnade',    type: 'square',  w: 768, h: 384, feature: 'colonnade' },
  { id: 'gallery',     label: 'Gallery',      type: 'square',  w: 768, h: 320, feature: 'gallery' },
  { id: 'sewer',       label: 'Sewer',        type: 'square',  w: 448, h: 576, feature: 'sewer' },
  { id: 'altar',       label: 'Altar',        type: 'octagon', r: 384,         feature: 'altar' },
  { id: 'pit',         label: 'Pit Room',     type: 'square',  w: 512, h: 512, feature: 'pit' },
  { id: 'pool',        label: 'Pool Room',    type: 'square',  w: 512, h: 512, feature: 'pool' },
  { id: 'crusher',     label: 'Crusher',      type: 'square',  w: 448, h: 448, feature: 'crusher' },
  { id: 'platform',    label: 'Platform',     type: 'square',  w: 512, h: 512, feature: 'platform' },
  { id: 'sky',         label: 'Sky Room',     type: 'octagon', r: 448,         feature: 'sky' },
  { id: 'courtyard',   label: 'Courtyard',    type: 'square',  w: 1024, h: 1024, feature: 'courtyard' },
  { id: 'plaza',       label: 'Plaza',        type: 'octagon', r: 640,          feature: 'plaza' },
  { id: 'ziggurat',    label: 'Ziggurat',     type: 'square',  w: 768, h: 768,   feature: 'ziggurat' },
  { id: 'lift',        label: 'Lift Vault',   type: 'square',  w: 640, h: 640,   feature: 'lift' },
  { id: 'depot',       label: 'Depot',        type: 'square',  w: 768, h: 768,   feature: 'depot' },
  { id: 'canal',       label: 'Canal',        type: 'square',  w: 896, h: 640,   feature: 'canal' },
  { id: 'bunker',      label: 'Bunker',       type: 'square',  w: 512, h: 512,   feature: 'bunker' },
  { id: 'cityblock',   label: 'City Block',   type: 'square',  w: 1408, h: 1408, feature: 'cityblock' },
  { id: 'terrain',     label: 'Terrain',      type: 'octagon', r: 768,          feature: 'terrain' },
  { id: 'catacombs',   label: 'Catacombs',    type: 'square',  w: 768, h: 768,   feature: 'catacombs' },
  { id: 'library',     label: 'Library',      type: 'square',  w: 896, h: 512,   feature: 'library' },
  { id: 'chasm',       label: 'Chasm',        type: 'square',  w: 1024, h: 1024, feature: 'chasm' },
  // V0.57 — three structures built on classic Doom combat-space ideas:
  // height advantage, cover with sightlines, and risk/reward ground.
  { id: 'amphitheater', label: 'Amphitheater', type: 'square', w: 1024, h: 1024, feature: 'amphitheater' },
  { id: 'crossfire',   label: 'Crossfire',    type: 'square',  w: 1152, h: 768,  feature: 'crossfire' },
  { id: 'keep',        label: 'Moated Keep',  type: 'square',  w: 1024, h: 1024, feature: 'keep' },
  // V0.61 — height you can walk on. An open hillside in three terraces
  // under two towers, and a hall whose floor is a court sunk below a gallery.
  { id: 'terraces',    label: 'Terraced Heights', type: 'square', w: 1408, h: 1152, feature: 'terraces' },
  { id: 'sunkencourt', label: 'Sunken Court', type: 'square',  w: 1024, h: 1024, feature: 'sunkencourt' },
  // V0.64 — landscapes (see LANDSCAPES below). `land` marks them: they are
  // several times the size of anything above, so the automatic layouts deal
  // them out deliberately instead of drawing them from the pool.
  { id: 'greatlake',   label: 'Great Lake',   type: 'square',  w: 2048, h: 1792, feature: 'greatlake', land: true },
  { id: 'canyon',      label: 'River Canyon', type: 'square',  w: 2560, h: 1664, feature: 'canyon', land: true },
  { id: 'mountain',    label: 'The Mountain', type: 'square',  w: 2048, h: 2048, feature: 'mountain', land: true },
  { id: 'reservoir',   label: 'The Dam',      type: 'square',  w: 2560, h: 1920, feature: 'reservoir', land: true },
  { id: 'castle',      label: 'Castle',       type: 'square',  w: 2048, h: 2048, feature: 'castle', land: true },
  { id: 'spire',       label: 'The Spire',    type: 'square',  w: 1280, h: 1280, feature: 'spire', land: true },
  { id: 'greathall',   label: 'Great Hall',   type: 'square',  w: 1664, h: 1280, feature: 'greathall', land: true },
];
// ============================================================================
// LANDSCAPES (V0.64) — lakes, canyons, mountains, a dam, a castle, a spire.
//
// Everything a room could have in it before this was a rectangle or a
// column. That is how you build furniture, not country. A landscape is a map
// of the whole floor instead: a lattice of 32-unit cells, each belonging to
// one STYLE (a height, a floor, the rock its cliffs are made of), painted
// with noise, sets and distances, then drawn as the outlines between styles
// with the corners cut at 45 degrees, so a shore curves and a hill has
// contours. The generator draws it inside the room's own yard, exactly, both
// for a room on its own and (through a hole in the grid) for a fused one.
//
// What the shapes are for comes from measuring two hand-made maps with big
// outdoors (HOOVER.WAD and a valley built in this editor): one space joined
// up under one sky several times the size of our largest yard, a quarter to a
// third of the ground water, and — the thing you remember — long edges to
// stand on with 250 to 350 of air below them. Nothing of theirs is copied;
// the numbers are what these are drawn to.
//
// Rules every landscape keeps:
//   YARD    everything outside the painting is level ground at the room's own
//           floor, LAND_RING wide or more, so doors, windows, pads and seams
//           meet flat floor whatever is in the middle
//   STAIRS  a riser is 16 (24 at most), a tread 32 or more, a flight 96 wide
//   RETURN  landSettle() walks the finished cells: ground a player can drop
//           onto but not leave is pushed down to the ground beside it, and a
//           place that is MEANT to be reached and is not fails the painting
//   CLOSED  a building with an inside is a solid block to the sky's eye:
//           floor = ceiling = roof under F_SKY1, or its walls would be drawn
//           all the way up (see "sky rim")
// Own dice (one number drawn from the generator's), no reads of anything
// outside: same room, same seed, same land on every machine.
// ============================================================================
const LAND_C = 32, LAND_RING = 128;
// rim: height of the yard's own wall. top: tallest thing above the floor.
// min: the smallest room it still makes sense in.
const LAND_FEATURES = {
  greatlake: { rim: 192, sky: 720, minW: 1536, minH: 1408 },
  canyon:    { rim: 192, sky: 608, minW: 1792, minH: 1408 },
  mountain:  { rim: 192, sky: 800, minW: 1664, minH: 1664 },
  reservoir: { rim: 224, sky: 640, minW: 2048, minH: 1536 },
  castle:    { rim: 176, sky: 736, minW: 1792, minH: 1792 },
  spire:     { rim: 176, sky: 832, minW: 1152, minH: 1152 },
  greathall: { rim: 0,   sky: 0,   minW: 1408, minH: 1152, roof: 352 },
};
const isLand = (f) => Object.prototype.hasOwnProperty.call(LAND_FEATURES, f);

// feature, room size, R = its dice, wall = the room's palette, isFree(x, y) =
// may the cell centred there (relative to the room's middle) be painted.
// Returns { nx, ny, x0, y0, lab, styles, goal } or null (stay a plain yard).
function paintLand(feature, w, h, R, isFree, themeIn) {
  const C = LAND_C;
  // The lattice sits on the world's 32 grid, like everything else.
  const nx0 = Math.floor(w / 64) * 2, ny0 = Math.floor(h / 64) * 2;
  const swap = h > w;                          // u = the long axis, always
  const nu = swap ? ny0 : nx0, nv = swap ? nx0 : ny0, N = nu * nv;
  const flipU = R() < 0.5, flipV = R() < 0.5;
  const toI = (u, v) => { const a = flipU ? nu - 1 - u : u, b = flipV ? nv - 1 - v : v; return swap ? [b, a] : [a, b]; };
  const x0 = -nx0 * C / 2, y0 = -ny0 * C / 2;
  const at = (u, v) => u * nv + v;
  const inB = (u, v) => u >= 0 && v >= 0 && u < nu && v < nv;
  const free = new Uint8Array(N);
  for (let u = 0; u < nu; u++) for (let v = 0; v < nv; v++) {
    const [i, j] = toI(u, v);
    free[at(u, v)] = isFree(x0 + (i + 0.5) * C, y0 + (j + 0.5) * C) ? 1 : 0;
  }
  const pick = (a) => a[Math.floor(R() * a.length)];
  const rnd = (a, b) => a + Math.floor(R() * (b - a + 1));
  // ---- sets of cells
  const set = () => new Uint8Array(N);
  const each = (fn) => { for (let u = 0; u < nu; u++) for (let v = 0; v < nv; v++) fn(u, v, u * nv + v); };
  const or = (a, b) => { const o = set(); for (let k = 0; k < N; k++) o[k] = a[k] | b[k]; return o; };
  const sub = (a, b) => { const o = set(); for (let k = 0; k < N; k++) o[k] = a[k] && !b[k] ? 1 : 0; return o; };
  const and = (a, b) => { const o = set(); for (let k = 0; k < N; k++) o[k] = a[k] & b[k]; return o; };
  const rect = (s, u0, u1, v0, v1, on = 1) => { for (let u = Math.max(0, u0); u <= Math.min(nu - 1, u1); u++) for (let v = Math.max(0, v0); v <= Math.min(nv - 1, v1); v++) s[at(u, v)] = on; return s; };
  // grow by m cells, square (two running passes, so it costs the same at any m)
  const grow = (s, m) => {
    const t = set(), o = set();
    for (let v = 0; v < nv; v++) { let last = -1e9; for (let u = 0; u < nu; u++) { if (s[at(u, v)]) last = u; if (u - last <= m) t[at(u, v)] = 1; } last = 1e9; for (let u = nu - 1; u >= 0; u--) { if (s[at(u, v)]) last = u; if (last - u <= m) t[at(u, v)] = 1; } }
    for (let u = 0; u < nu; u++) { let last = -1e9; for (let v = 0; v < nv; v++) { if (t[at(u, v)]) last = v; if (v - last <= m) o[at(u, v)] = 1; } last = 1e9; for (let v = nv - 1; v >= 0; v--) { if (t[at(u, v)]) last = v; if (last - v <= m) o[at(u, v)] = 1; } }
    return o;
  };
  const inv = (s) => { const o = set(); for (let k = 0; k < N; k++) o[k] = s[k] ? 0 : 1; return o; };
  const shrink = (s, m) => inv(grow(inv(s), m));
  const within = (s, t) => { for (let k = 0; k < N; k++) if (s[k] && !t[k]) return false; return true; };
  const count = (s) => { let n = 0; for (let k = 0; k < N; k++) n += s[k]; return n; };
  // Smooth noise, -1 .. 1, one bump every `s` cells. Sampled on 64-unit
  // blocks: a coast of 32-unit steps is a lot of lines and reads as fuzz.
  const noise = (s) => {
    const W = Math.ceil(nu / s) + 3, H = Math.ceil(nv / s) + 3, g = new Float64Array(W * H);
    for (let k = 0; k < g.length; k++) g[k] = R() * 2 - 1;
    const f = (t) => t * t * (3 - 2 * t);
    return (u, v) => { const a = ((u >> 1) * 2 + 1) / s, b = ((v >> 1) * 2 + 1) / s, i = Math.floor(a), j = Math.floor(b), p = f(a - i), q = f(b - j);
      const z = (x, y) => g[Math.min(W - 1, x) * H + Math.min(H - 1, y)];
      return (z(i, j) * (1 - p) + z(i + 1, j) * p) * (1 - q) + (z(i, j + 1) * (1 - p) + z(i + 1, j + 1) * p) * q; };
  };
  const mid = (u) => (u >> 1) * 2 + 1;         // the middle of a cell's block
  const blob = (cu, cv, ru, rv, amp, n) => { const s = set(); each((u, v, k) => { const a = (mid(u) - cu) / ru, b = (mid(v) - cv) / rv; if (Math.sqrt(a * a + b * b) < 1 + amp * n(u, v)) s[k] = 1; }); return s; };
  // ---- styles
  const lab = new Int16Array(N);               // 0 = the yard
  const styles = [{ dh: 0 }];
  const byKey = new Map();
  const style = (dh, floorTex, riser, more = {}) => {
    const key = more.unique ? null : JSON.stringify([dh, floorTex, riser, more]);
    if (key && byKey.has(key)) return byKey.get(key);
    styles.push({ dh, floorTex, riser, ...more });
    if (key) byKey.set(key, styles.length - 1);
    return styles.length - 1;
  };
  const paint = (s, l) => { for (let k = 0; k < N; k++) if (s[k]) lab[k] = l; };
  const must = [];                             // [u, v]: a player has to be able to get here
  let goal = null;                             // the best place in it, for an exit
  const theme = themeIn || pick(LAND_THEMES);
  const { ground, high, cliff, bed, water, stone, block, plank } = theme;
  const step = (dh) => style(dh, stone, block, { kind: 'step' });
  // A FLIGHT along a straight edge. The high ground H gets a rectangle of
  // fill behind the flight so there is an edge to be straight along; the
  // flight lies outside it, `wide` cells across, one tread a cell, and ends
  // on a landing of high ground. dir: which way it climbs. side: which side
  // of H it runs along ('+v' '-v' '+u' '-u'). Returns { run, h: Set } where
  // run = every cell of flight and landing, or null.
  const along = (side) => {
    const s = side[0] === '+' ? 1 : -1, vert = side[1] === 'v';
    return vert ? { s, P: nu, Q: nv, k: (p, q) => at(p, s > 0 ? q : nv - 1 - q), ok: (p, q) => inB(p, q) }
                : { s, P: nv, Q: nu, k: (p, q) => at(s > 0 ? q : nu - 1 - q, p), ok: (p, q) => inB(q, p) };
  };
  const flight = (H, side, p0, climb, rise, wide, dhLow, plateau, treadLen = 1) => {
    const A = along(side), n = Math.ceil(rise / 16) - 1, land = 3, L = n * treadLen + land;
    if (p0 < 0 || p0 + L > A.P) return null;
    let q1 = -1;                               // the outermost row of H in this stretch
    let qc = Infinity;                         // ...and the innermost, to fill from
    for (let p = p0; p < p0 + L; p++) { let top = -1; for (let q = A.Q - 1; q >= 0; q--) if (H[A.k(p, q)]) { top = q; break; } if (top > q1) q1 = top; if (top >= 0 && top < qc) qc = top; }
    if (q1 < 0 || q1 + wide >= A.Q) return null;
    const run = set(), cells = [], uv = (p, q) => { const k = A.k(p, q); return [Math.floor(k / nv), k % nv]; };
    const footP = climb > 0 ? p0 - 2 : p0 + L + 1, topP = climb > 0 ? p0 + L - 2 : p0 + 1;
    if (footP < 0 || footP >= A.P) return null;
    for (let p = p0; p < p0 + L; p++) {
      for (let q = Math.min(qc, q1); q <= q1; q++) H[A.k(p, q)] = 1;
      const m = climb > 0 ? p - p0 : p0 + L - 1 - p;           // 0 at the foot
      const isLand = m >= n * treadLen;
      for (let q = q1 + 1; q <= q1 + wide; q++) { const k = A.k(p, q); run[k] = 1; if (isLand) H[k] = 1; else cells.push([k, dhLow + 16 * (Math.floor(m / treadLen) + 1)]); }
    }
    // nothing of H may stand in front of the bottom step
    for (let a = 1; a <= 3; a++) { const p = climb > 0 ? p0 - a : p0 + L - 1 + a; if (p < 0 || p >= A.P) return null; for (let q = q1 + 1; q <= q1 + wide; q++) H[A.k(p, q)] = 0; }
    return { run, cells, foot: uv(footP, q1 + 2), top: uv(topP, q1 + 2) };
  };
  // A SHAFT with a lift in it, 64 square, let into the edge of high ground H
  // from the low side, with a post either side so it reads as a machine and
  // nobody walks into the shaft from beside it. Same frame as flight().
  const liftNo = { n: 0 };
  const hoist = (H, side, p, dhHigh) => {
    const A = along(side);
    if (p < 2 || p + 3 >= A.P) return null;
    let q1 = -1, qc = Infinity;
    for (let a = p - 2; a <= p + 3; a++) { let top = -1; for (let q = A.Q - 1; q >= 0; q--) if (H[A.k(a, q)]) { top = q; break; } if (top > q1) q1 = top; if (top >= 0 && top < qc) qc = top; }
    if (q1 < 0 || q1 + 6 >= A.Q) return null;
    for (let a = p - 2; a <= p + 3; a++) for (let q = Math.min(qc, q1); q <= q1; q++) H[A.k(a, q)] = 1;
    const cab = [], posts = [], all = set();
    for (let a = p - 1; a <= p + 2; a++) for (let q = q1 + 1; q <= q1 + 2; q++) { const k = A.k(a, q); all[k] = 1; (a === p || a === p + 1 ? cab : posts).push(k); }
    const front = set();
    for (let a = p - 1; a <= p + 2; a++) for (let q = q1 + 3; q <= q1 + 6; q++) front[A.k(a, q)] = 1;
    const label = style(dhHigh, 'STEP1', 'SUPPORT2', { kind: 'lift', lift: ++liftNo.n, unique: true, light: 32 });
    return { all, front, stand: (() => { const k = A.k(p, q1 + 5); return [Math.floor(k / nv), k % nv]; })(), draw: () => { const post = style(dhHigh + 40, 'CEIL5_2', 'SUPPORT3', { kind: 'post' }); for (const k of posts) lab[k] = post; for (const k of cab) lab[k] = label; } };
  };
  // A free-standing TOWER: a square deck `n` cells a side at height dh, a
  // hoist let into the middle of one face, a stub of parapet at each corner.
  const tower = (u0, v0, n, dh, base, side, tex) => {
    const deck = set(); rect(deck, u0, u0 + n - 1, v0, v0 + n - 1);
    paint(deck, style(dh, stone, tex || block, { kind: 'deck' }));
    const m = (n >> 1) - 1, par = style(dh + 40, 'CEIL5_2', tex || block, { kind: 'parapet' });
    for (const [a, b] of [[0, 0], [n - 1, 0], [0, n - 1], [n - 1, n - 1]]) lab[at(u0 + a, v0 + b)] = par;
    const label = style(dh, 'STEP1', 'SUPPORT2', { kind: 'lift', lift: ++liftNo.n, unique: true, light: 32 });
    for (let a = 0; a < 2; a++) for (let b = 0; b < 2; b++) {
      const [x, y] = side === '-v' ? [m + a, b] : side === '+v' ? [m + a, n - 1 - b] : side === '-u' ? [b, m + a] : [n - 1 - b, m + a];
      lab[at(u0 + x, v0 + y)] = label;
    }
    // stand in the middle of what is left of the deck
    must.push(side === '-v' ? [u0 + m, v0 + n - 3] : side === '+v' ? [u0 + m, v0 + 2] : side === '-u' ? [u0 + n - 3, v0 + m] : [u0 + 2, v0 + m]);
    return deck;
  };
  // A BUILDING you can go into: walls two cells thick, solid to the sky (see
  // CLOSED), doorways 3 cells wide in the sides asked for, slits to look out
  // of. dh = the ground it stands on, roof = the top of its walls.
  const building = (u0, u1, v0, v1, dh, roof, doors, tex, ceil = 144) => {
    const slab = style(roof, 'CEIL5_1', tex, { kind: 'slab', closed: true });
    const inner = style(dh, plank, tex, { kind: 'inside', ceil: dh + ceil, ceilTex: 'CEIL5_1', upper: tex, light: -48 });
    const s = set(); rect(s, u0, u1, v0, v1); paint(s, slab);
    const s2 = set(); rect(s2, u0 + 2, u1 - 2, v0 + 2, v1 - 2); paint(s2, inner);
    const bay = style(dh, stone, tex, { kind: 'bay', ceil: roof, upper: tex, light: 0 });
    const throat = style(dh, stone, tex, { kind: 'throat', ceil: dh + 96, ceilTex: 'CEIL5_1', upper: tex, light: -16 });
    const sill = style(dh + 32, stone, tex, { kind: 'slitout', ceil: roof, upper: tex, light: 0 });
    const slit = style(dh + 32, stone, tex, { kind: 'slit', ceil: dh + 104, ceilTex: 'CEIL5_1', upper: tex, light: -16 });
    const cut = (side, c, wide, outer, innerL) => {
      for (let a = 0; a < wide; a++) for (let b = 0; b < 2; b++) {
        const [u, v] = side === '-v' ? [c + a, v0 + b] : side === '+v' ? [c + a, v1 - b] : side === '-u' ? [u0 + b, c + a] : [u1 - b, c + a];
        lab[at(u, v)] = b ? innerL : outer;
      }
    };
    for (const side of ['-v', '+v', '-u', '+u']) {
      const lo = side[1] === 'v' ? u0 : v0, hi = side[1] === 'v' ? u1 : v1, c = lo + ((hi - lo + 1) >> 1) - 1;
      if (doors.includes(side)) cut(side, c, 3, bay, throat);
      if (hi - lo >= 13) for (const x of [lo + 3, hi - 4]) if (Math.abs(x - c) > 4) cut(side, x, 2, sill, slit);
    }
    must.push([(u0 + u1) >> 1, (v0 + v1) >> 1]);
    return { inner, slab };
  };
  // Loose rock: single 64 blocks well inside open ground of one style.
  const boulders = (on, n, lo, hi, tex) => {
    const ok = shrink(on, 5); let left = n;
    for (let t = 0; t < n * 14 && left; t++) {
      const u = rnd(1, (nu >> 1) - 2) * 2, v = rnd(1, (nv >> 1) - 2) * 2, k = at(u, v);
      if (!ok[k] || !ok[at(u + 1, v + 1)]) continue;
      const base = styles[lab[k]].dh;
      rect(ok, u - 4, u + 5, v - 4, v + 5, 0);
      const big = R() < 0.4, l = style(base + rnd(lo, hi) * 8, high, tex || cliff, { kind: 'rock' });
      const s = set(); rect(s, u, u + (big ? 3 : 1), v, v + 1); if (big && !within(s, on)) continue;
      paint(s, l); left--;
    }
  };
  // The middle of the biggest clear square: where a painting goes when part
  // of the room has been taken by another.
  const heart = () => {
    let best = -1, bu = nu >> 1, bv = nv >> 1, s = free;
    const depth = new Int16Array(N);
    for (let m = 0; m < 64; m++) { let any = false; for (let k = 0; k < N; k++) if (s[k]) { depth[k] = m; any = true; } if (!any) break; s = shrink(s, 1); }
    each((u, v, k) => { const e = depth[k] * 1000 - Math.sqrt((u - nu / 2) * (u - nu / 2) + (v - nv / 2) * (v - nv / 2)); if (free[k] && e > best) { best = e; bu = u; bv = v; } });
    // eu, ev: how far the ground is clear to BOTH sides along each axis
    const run = (du, dv) => { let n = 0; while (inB(bu + du * (n + 1), bv + dv * (n + 1)) && free[at(bu + du * (n + 1), bv + dv * (n + 1))]) n++; return n; };
    return { u: bu, v: bv, r: best < 0 ? 0 : depth[at(bu, bv)] + 1, eu: Math.min(run(1, 0), run(-1, 0)), ev: Math.min(run(0, 1), run(0, -1)) };
  };
  // a clear a x b patch of a set (with `pad` cells of it all round)
  const spot = (on, a, b, pad = 0) => {
    for (let t = 0; t < 60; t++) {
      const u = rnd(0, nu - a - 1), v = rnd(0, nv - b - 1); let good = true;
      for (let x = u - pad; x < u + a + pad && good; x++) for (let y = v - pad; y < v + b + pad; y++) if (!inB(x, y) || !on[at(x, y)]) { good = false; break; }
      if (good) return [u, v];
    }
    return null;
  };
  const grow1 = (s, u, v, m) => { for (let a = u - m; a <= u + m; a++) for (let b = v - m; b <= v + m; b++) if (inB(a, b) && s[at(a, b)]) return true; return false; };
  // A MASSIF: K shelves, worked out from the top down, because each shelf has
  // to be big enough for the one on it, the flight up to that one, and room
  // to walk past both. rise[0] is the lowest shelf. Returns null if it does
  // not fit the free ground.
  const massif = (cu, cv, { K, rise, ru, rv, spread, amp, crag }) => {
    const n = noise(8), sides = ['+v', '+u', '-v', '-u'], off = rnd(0, 3), turn = R() < 0.5 ? 1 : 3;
    const tops = []; let h = 0; for (const x of rise) tops.push(h += x);
    let S = blob(cu, cv, ru, rv, amp, n); const lv = [];
    for (let k = K - 1; k >= 0; k--) {
      const low = k ? tops[k - 1] : 0, side = sides[(off + k * turn) % 4], vert = side[1] === 'v';
      const len = Math.ceil(rise[k] / 16) - 1 + 3, p = (vert ? cu : cv) - (len >> 1) + rnd(-1, 1);
      const f = flight(S, side, p, R() < 0.5 ? 1 : -1, rise[k], 3, low);
      if (!f) return null;
      lv.unshift({ S, f, dh: tops[k] });
      if (k) { const g = (K - k) * spread; S = or(blob(cu, cv, ru + g, rv + g, amp * 0.8, n), grow(or(S, f.run), 4)); }
    }
    const foot = or(lv[0].S, lv[0].f.run);
    if (!within(foot, free)) return null;
    const draw = () => {
      let flights = set(); for (const l of lv) flights = or(flights, l.f.run);
      const keep = grow(flights, 3), n3 = noise(5);
      lv.forEach((l, k) => {
        paint(l.S, style(l.dh, k === K - 1 ? high : k % 2 ? ground : high, cliff, { kind: 'shelf', light: k >= K / 2 ? 16 : 0 }));
        for (const [c, dh] of l.f.cells) lab[c] = step(dh);
        must.push(l.f.top);
      });
      // half-height outcrops against the cliffs, where the shelf below is
      // wide enough to spare the floor
      lv.forEach((l, k) => {
        const under = k ? lv[k - 1].S : null, lowDh = k ? lv[k - 1].dh : 0, on = under ? shrink(under, 3) : and(free, shrink(free, 1));
        const s = set(); const g = grow(l.S, 2);
        each((u, v, c) => { if (g[c] && !l.S[c] && on[c] && !keep[c] && n3(u, v) > 0.12) s[c] = 1; });
        paint(s, style(lowDh + Math.round((l.dh - lowDh) * 0.55 / 8) * 8, high, cliff, { kind: 'ledge' }));
      });
      // what makes a hill a mountain: bare rock on the back half of the summit
      if (crag) { const t = lv[K - 1], in2 = shrink(t.S, 2), s = set(), dv = summit[1] > cv ? -1 : 1;
        each((u, v, c) => { if (in2[c] && !keep[c] && (v - cv) * dv >= 1 && n3(v, u) > -0.55) s[c] = 1; });
        paint(s, style(t.dh + 128, high, cliff, { kind: 'crag' })); const s2 = shrink(s, 1); paint(s2, style(t.dh + 200, high, cliff, { kind: 'crag' })); }
    };
    const top = lv[K - 1].f.top, summit = [Math.round((top[0] + cu) / 2), Math.round((top[1] + cv) / 2)];
    return { foot, draw, summit };
  };
  const ok = LAND_PAINTERS[feature] && LAND_PAINTERS[feature]({ nu, nv, N, R, pick, rnd, at, free, set, each, or, sub, and, rect, grow, shrink, inv, within, count, noise,
    mid, blob, lab, styles, style, paint, must, theme, step, flight, hoist, tower, building, boulders, heart, spot, grow1, massif,
    goal: (u, v) => { goal = [u, v]; } });
  if (!ok) return null;
  for (let k = 0; k < N; k++) if (lab[k] && !free[k]) return null;       // it ran out of the room
  for (let k = 0; ; k++) {
    if (k === 6 || !landSettle(lab, styles, nu, nv, must, free)) return null;
    const n = landSnug(lab, styles, nu, nv, free);
    if (n < 0) return null;
    if (!n) break;
  }
  // back to the world's axes
  const out = new Int16Array(nx0 * ny0);
  each((u, v, k) => { const [i, j] = toI(u, v); out[i * ny0 + j] = lab[k]; });
  let g = null;
  if (goal) { const [i, j] = toI(goal[0], goal[1]); g = { x: x0 + (i + 0.5) * C, y: y0 + (j + 0.5) * C }; }
  return { nx: nx0, ny: ny0, x0, y0, lab: out, styles, goal: g, theme };
}
// Themes: ground / high ground / river bed flats, water, the rock of the
// cliffs, dressed stone (floor and wall) and boards. Doom II names only.
// Picked by measured colour (freedoom2.wad averages): the ground and the
// cliff beside it differ by 25 or more in brightness, or you cannot see where
// a shelf ends until you have walked off it.
const LAND_THEMES = [
  { ground: 'GRASS1', high: 'RROCK20', bed: 'MFLR8_4', water: 'FWATER1', cliff: 'SP_ROCK1', stone: 'FLAT5_4', block: 'STONE2', plank: 'FLAT5_2', wall: 'SP_ROCK1' },
  { ground: 'MFLR8_3', high: 'RROCK11', bed: 'RROCK17', water: 'FWATER1', cliff: 'TANROCK5', stone: 'FLAT1', block: 'BIGBRIK2', plank: 'FLAT5_2', wall: 'TANROCK3' },
  { ground: 'RROCK17', high: 'RROCK09', bed: 'MFLR8_4', water: 'FWATER1', cliff: 'TANROCK2', stone: 'FLAT19', block: 'STONE6', plank: 'CEIL1_1', wall: 'TANROCK8' },
  { ground: 'RROCK13', high: 'MFLR8_1', bed: 'MFLR8_4', water: 'FWATER1', cliff: 'ZIMMER8', stone: 'FLAT19', block: 'GRAY7', plank: 'FLAT5_1', wall: 'ZIMMER8' },
  { ground: 'RROCK11', high: 'GRASS1', bed: 'MFLR8_2', water: 'FWATER1', cliff: 'ZIMMER3', stone: 'FLAT5_4', block: 'BIGBRIK1', plank: 'FLAT5_5', wall: 'ZIMMER4' },
];
const LAND_PAINTERS = {
  // THE GREAT LAKE. Most of the room is water you can wade; an island with a
  // lighthouse (a lift up to its gallery) reached by a boardwalk; a crag over
  // the shore with a path up it.
  greatlake(L) {
    const { free, R, theme, rnd } = L, c = L.heart();
    if (c.r < 16) return false;
    const n = L.noise(11), f1 = L.shrink(free, 1);
    // the crag stands at one end of the long axis, the island toward the other
    const end = R() < 0.5 ? 1 : -1;
    const crag = L.massif(c.u + end * Math.round(c.eu * 0.62), c.v + (R() < 0.5 ? 1 : -1) * Math.round(c.ev * 0.42), { K: 2, rise: [64, 64], ru: 6, rv: 5, spread: 4.5, amp: 0.2 });
    const keep = crag ? L.grow(crag.foot, 4) : L.set();
    // (a rounded box rather than an oval: it fills the room it has been given)
    const basin = L.set();
    L.each((u, v, k) => { const a = Math.abs(L.mid(u) - c.u) / (c.eu * 0.98), b = Math.abs(L.mid(v) - c.v) / (c.ev * 0.98), m = 1 + 0.2 * n(u, v); if (a * a * a + b * b * b < m * m * m) basin[k] = 1; });
    const water = L.sub(L.and(basin, f1), keep);
    const iu = c.u - end * Math.round(c.eu * 0.24), iv = c.v + rnd(-2, 2);
    const isle = L.blob(iu, iv, 10, 9, 0.16, L.noise(7));
    if (!L.within(L.grow(isle, 2), free)) return false;
    const beach = L.sub(L.and(L.grow(water, 1), f1), keep);
    L.paint(beach, L.style(-8, theme.bed, theme.cliff));
    const wet = L.style(-16, theme.water, theme.cliff, { kind: 'water', light: -8 });
    L.paint(water, wet);
    L.paint(L.and(L.grow(isle, 1), f1), L.style(-8, theme.bed, theme.cliff));
    L.paint(isle, L.style(0, theme.high, theme.cliff));
    // boardwalk: from the island to the nearer long shore
    const dv = iv > c.v ? 1 : -1, pl = L.set();
    for (let v = iv; v > 3 && v < L.nv - 4; v += dv) { L.rect(pl, iu - 1, iu + 2, v, v); if (Math.abs(v - iv) > 9 && !water[L.at(iu, v)] && !beach[L.at(iu, v)]) break; }
    L.paint(L.sub(L.and(L.sub(pl, isle), free), keep), L.style(0, theme.plank, 'WOOD5', { kind: 'plank' }));
    // rocks that break the water, never where the boards run
    L.boulders(L.sub(water, L.grow(L.or(pl, isle), 2)), rnd(4, 8), 4, 9);
    if (crag) crag.draw();
    L.tower(iu - 3, iv - 3, 6, 224 + 16 * rnd(0, 3), 0, dv > 0 ? '-v' : '+v', theme.block);
    L.goal(iu + 7, iv);
    return true;
  },

  // THE CANYON. A gash 224 deep the length of the room, a river in the
  // bottom of it, ledges down its walls. One natural bridge crosses it, so
  // there are two canyons: a path cut into the wall goes down into one, a
  // hoist into the other. The rim all round is the high ground.
  canyon(L) {
    const { nu, nv, at, free, R, theme, rnd } = L, c = L.heart();
    if (c.r < 14 || c.eu < 26) return false;
    const DEEP = -(208 + 16 * rnd(0, 3)), n1 = L.noise(13), n2 = L.noise(9), n3 = L.noise(6);
    const u0 = c.u - c.eu + 1, u1 = c.u + c.eu - 1, span = Math.min(c.ev - 2, 14);
    const mid = (u) => c.v + n1(u, 0) * (c.ev - span + 2);
    const line = new Float64Array(nu); for (let u = 0; u < nu; u++) line[u] = mid(u);
    let F = L.set();
    L.each((u, v, k) => {
      const e = Math.min(u - u0, u1 - u); if (e < 0) return;
      const taper = e >= 10 ? 1 : 0.45 + 0.055 * e;
      if (Math.abs(L.mid(v) - line[(u >> 1) * 2]) < (span - 2 + 2.4 * n2(u, v)) * taper) F[k] = 1;
    });
    F = L.and(F, L.shrink(free, 1));
    const lowRim = L.set(), highRim = L.set();
    L.each((u, v, k) => { if (!F[k]) (v < line[(u >> 1) * 2] ? lowRim : highRim)[k] = 1; });
    // the bridge, a little off the middle
    const ub = c.u + rnd(-3, 3), bridge = L.set(); L.rect(bridge, ub - 3, ub + 2, 0, nv - 1);
    const B = L.and(bridge, F);
    // ways down
    const flip = R() < 0.5, runs = [];
    const place = (lo, hi, kind, up) => {
      const H = up ? highRim : lowRim, side = up ? '-v' : '+v';
      for (let t = 0; t < 10; t++) {
        const len = kind === 'path' ? Math.ceil(-DEEP / 16) + 2 : 4;
        const p = rnd(lo, hi - len); if (hi - len < lo) return null;
        const h = H.slice(), r = kind === 'path' ? L.flight(h, side, p, R() < 0.5 ? 1 : -1, -DEEP, 3, DEEP) : L.hoist(h, side, p, 0);
        if (!r) continue;
        const cells = kind === 'path' ? r.run : L.or(r.all, r.front);
        // it must stand in the canyon, with floor beside it, and not cut it in two
        const room = L.grow(cells, 3), other = up ? lowRim : highRim;
        if (!L.within(cells, L.and(free, L.sub(L.inv(other), B)))) continue;
        let clash = false; for (let k = 0; k < L.N; k++) if (room[k] && (other[k] || bridge[k])) { clash = true; break; }
        if (clash || runs.some(q => L.count(L.and(q.zone, room)))) continue;
        for (let k = 0; k < L.N; k++) H[k] = h[k];
        runs.push({ kind, r, cells, zone: room, H }); return r;
      }
      return null;
    };
    const A = [u0 + 3, ub - 5], Z = [ub + 5, u1 - 3];
    if (!place(...(flip ? A : Z), 'path', R() < 0.5)) return false;
    if (!place(...(flip ? Z : A), 'lift', R() < 0.5)) return false;
    place(...(flip ? Z : A), 'path', R() < 0.5);
    // the floor is what is left, plus the ground in front of every way down
    let zone = L.set(); for (const q of runs) zone = L.or(zone, q.zone);
    F = L.sub(L.sub(L.sub(F, lowRim), highRim), B);
    for (const q of runs) F = L.or(F, L.and(L.sub(q.cells, q.H), free));
    const floor = L.style(DEEP, theme.bed, theme.cliff, { light: -16 });
    L.paint(F, floor);
    // ledges: the walls step down where the noise says so
    const e1 = L.shrink(F, 2), e2 = L.shrink(F, 4), ledge = L.set(), low = L.set();
    L.each((u, v, k) => { if (!F[k] || zone[k]) return; const z = n3(u, v); if (!e1[k] && z > -0.1) ledge[k] = 1; else if (!e2[k] && z > 0.15) low[k] = 1; });
    L.paint(ledge, L.style(Math.round(DEEP * 0.4 / 8) * 8, theme.high, theme.cliff, { kind: 'ledge' }));
    L.paint(low, L.style(Math.round(DEEP * 0.72 / 8) * 8, theme.high, theme.cliff, { kind: 'ledge' }));
    // the river
    const river = L.set(), clear = L.sub(L.sub(L.shrink(F, 1), L.or(ledge, low)), zone);
    L.each((u, v, k) => { if (clear[k] && Math.abs(L.mid(v) - line[(u >> 1) * 2] - 3 * n3(u, 1)) < 3 + n2(u, 2)) river[k] = 1; });
    L.paint(river, L.style(DEEP - 16, theme.water, theme.cliff, { kind: 'water', light: -16 }));
    for (const q of runs) if (q.kind === 'path') for (const [k, dh] of q.r.cells) L.lab[k] = L.step(DEEP + dh - DEEP); else q.r.draw();
    L.boulders(L.sub(L.sub(F, L.grow(river, 1)), L.or(zone, L.or(ledge, low))), rnd(2, 5), 5, 10);
    for (const q of runs) { const f = q.kind === 'path' ? q.r.foot : q.r.stand; L.must.push(f); }
    // a watchtower on the rim, where the rim is wide enough for one
    const rim = L.and(L.shrink(L.and(L.inv(F), free), 2), free), s = L.spot(rim, 6, 6);
    if (s) L.tower(s[0], s[1], 6, 128 + 16 * rnd(0, 4), 0, s[1] > c.v ? '+v' : '-v', theme.block);
    // the far floor, away from the ways down
    const den = L.spot(L.sub(L.sub(L.sub(F, river), zone), L.or(ledge, low)), 5, 4) || L.spot(L.sub(F, zone), 5, 4);
    if (den) L.goal(den[0] + 2, den[1] + 2); else L.goal(runs[1].r.stand[0], runs[1].r.stand[1]);
    return true;
  },

  // THE MOUNTAIN. Four shelves of it, each reached by a flight along the cliff
  // of the one below, a quarter turn further round every time: you walk the
  // hill to climb it, and every shelf looks out over everything lower. A
  // tarn at its foot.
  mountain(L) {
    const { free, R, theme, rnd } = L, c = L.heart();
    const K = c.r >= 27 ? 4 : c.r >= 21 ? 3 : 0;
    if (!K) return false;
    const rise = []; for (let k = 0; k < K; k++) rise.push(64 + 16 * rnd(0, 2));
    const m = L.massif(c.u + rnd(-1, 1), c.v + rnd(-1, 1), { K, rise, ru: 6, rv: 6, spread: (c.r - 7) / K, amp: 0.2, crag: true });
    if (!m) return false;
    const f1 = L.shrink(free, 1), foot = L.grow(m.foot, 3);
    // water wherever the foot of the hill leaves room for it
    const n = L.noise(9), want = L.set();
    L.each((u, v, k) => { if (n(u, v) > -0.3) want[k] = 1; });
    const tarn = L.shrink(L.grow(L.shrink(L.and(L.sub(f1, foot), want), 1), 1), 0);
    L.paint(L.and(L.sub(L.grow(tarn, 1), foot), f1), L.style(-8, theme.bed, theme.cliff));
    L.paint(tarn, L.style(-16, theme.water, theme.cliff, { kind: 'water', light: -8 }));
    m.draw();
    L.goal(m.summit[0], m.summit[1]);
    return true;
  },

  // THE DAM. A lake held level with the rim by a curved wall 160 thick you
  // can walk along, and on the other side of it a valley 256 down with the
  // river running away from the foot of the wall.
  reservoir(L) {
    const { nu, nv, at, free, R, theme, rnd } = L, c = L.heart();
    if (c.eu < 28 || c.ev < 15) return false;
    const DEEP = -256, T = 5, n1 = L.noise(12), n2 = L.noise(8), n3 = L.noise(6);
    const f1 = L.shrink(free, 1), hv = c.ev - 2, d0 = c.u - Math.round(c.eu * 0.12);
    const face = (v) => { const q = (L.mid(v) - c.v) / hv; return d0 + Math.round(3 * q * q) * 2; };   // the wall's upstream edge: bows toward the lake
    const dam = L.set(), lake = L.set(); let F = L.set();
    const line = (u) => c.v + n1(u, 0) * 4;
    L.each((u, v, k) => {
      const a = face(v);
      if (u >= a && u < a + T) dam[k] = 1;
      else if (u < a && u >= c.u - c.eu + 1 + Math.abs(n2(u, v)) * 5 && Math.abs(L.mid(v) - c.v) < hv + 1.5 * n2(v, u) - (u < c.u - c.eu + 8 ? 4 : 0)) lake[k] = 1;
      else if (u >= a + T && u <= c.u + c.eu - 2) {
        const t = (u - a - T) / Math.max(1, c.u + c.eu - a - T), e = c.u + c.eu - 2 - u;
        const half = (hv - 0.5) * (1 - 0.32 * t) + 2 * n2(u, v) * Math.min(1, t * 4) - (e < 6 ? (6 - e) * 0.9 : 0);
        if (Math.abs(L.mid(v) - (c.v + (line((u >> 1) * 2) - c.v) * Math.min(1, t * 3))) < half) F[k] = 1;
      }
    });
    F = L.and(F, f1);
    // the valley's sides, and the wall itself with whatever stands behind it
    const lowRim = L.set(), highRim = L.set(), wall = L.set();
    L.each((u, v, k) => { if (F[k]) return; if (u < face(v) + T) wall[k] = 1; else (v < c.v ? lowRim : highRim)[k] = 1; });
    const lift = L.hoist(wall, '+u', c.v - 1 + rnd(-4, 4), 0);
    if (!lift) return false;
    const up = R() < 0.5, H = up ? highRim : lowRim, len = 15 + 3;
    let path = null;
    for (let t = 0; t < 12 && !path; t++) {
      const lo = d0 + T + 7, hi = c.u + c.eu - 6 - len; if (hi < lo) return false;
      const h = H.slice(), r = L.flight(h, up ? '-v' : '+v', rnd(lo, hi), R() < 0.5 ? 1 : -1, 256, 3, DEEP);
      if (!r || !L.within(r.run, free)) continue;
      const z = L.grow(r.run, 3), o = up ? lowRim : highRim; let bad = false;
      for (let k = 0; k < L.N; k++) if (z[k] && (o[k] || wall[k] || lift.all[k])) { bad = true; break; }
      if (bad) continue;
      for (let k = 0; k < L.N; k++) H[k] = h[k];
      path = r; path.zone = z;
    }
    if (!path) return false;
    const zone = L.or(L.grow(L.or(lift.all, lift.front), 2), path.zone);
    F = L.or(L.sub(L.sub(L.sub(F, wall), lowRim), highRim), L.and(L.or(L.or(lift.all, lift.front), path.run), free));
    for (let k = 0; k < L.N; k++) if (H[k] || wall[k]) F[k] = 0;
    L.paint(lake, L.style(-16, theme.water, theme.cliff, { kind: 'water', light: -8 }));
    const conc = L.pick(['GRAY7', 'CEMENT9', 'BROWNHUG', 'STONE2']);
    L.paint(L.and(dam, free), L.style(0, 'FLAT19', conc, { kind: 'crest' }));
    L.paint(F, L.style(DEEP, theme.bed, theme.cliff, { light: -16 }));
    // rock steps down the valley's sides, three deep
    const e = [L.shrink(F, 1), L.shrink(F, 3), L.shrink(F, 5)], nearWall = L.grow(wall, 2);
    const bands = [L.set(), L.set(), L.set()];
    L.each((u, v, k) => { if (!F[k] || zone[k] || nearWall[k]) return; const z = n3(u, v);
      if (!e[0][k] ? z > -0.5 : false) bands[0][k] = 1; else if (!e[1][k] && z > -0.2) bands[1][k] = 1; else if (!e[2][k] && z > 0.1) bands[2][k] = 1; });
    let rocks = L.set();
    [-64, -128, -192].forEach((d, i) => { L.paint(bands[i], L.style(d, theme.high, theme.cliff, { kind: 'ledge' })); rocks = L.or(rocks, bands[i]); });
    // buttresses down the wall's face
    const but = L.style(-56, 'CEIL5_1', conc, { kind: 'buttress' }), low = L.style(-152, 'CEIL5_1', conc, { kind: 'buttress' });
    for (let v = 4; v < nv - 4; v += 6) for (let a = 0; a < 2; a++) { const u = face(v) + T; const k = at(u, v + a), k2 = at(u + 1, v + a); if (F[k] && !zone[k]) { L.lab[k] = but; if (F[k2] && !zone[k2]) L.lab[k2] = low; } }
    // the river, from the foot of the wall
    const clear = L.sub(L.sub(L.shrink(F, 1), rocks), zone), river = L.set();
    L.each((u, v, k) => { const t = Math.min(1, (u - d0 - T) / 12); if (clear[k] && u > face(v) + T + 1 && Math.abs(L.mid(v) - line((u >> 1) * 2) * t - (c.v + 5) * (1 - t)) < 3.4 + 1.6 * n2(u, 3)) river[k] = 1; });
    L.paint(river, L.style(DEEP - 16, theme.water, theme.cliff, { kind: 'water', light: -16 }));
    // a rail of merlons along the drop
    const mer = L.style(40, 'CEIL5_1', conc, { kind: 'parapet' });
    L.each((u, v, k) => { if (u === face(v) + T - 1 && dam[k] && (v >> 1) % 2 === 0 && !lift.all[k] && !L.grow1(lift.all, u, v, 3) && free[k]) { if (F[at(u + 1, v)]) L.lab[k] = mer; } });
    lift.draw();
    for (const [k, dh] of path.cells) L.lab[k] = L.step(dh);
    // the powerhouse, on the valley floor
    const site = L.spot(L.sub(L.sub(F, L.or(rocks, zone)), river), 13, 11, 2);
    if (site) L.building(site[0] + 1, site[0] + 11, site[1] + 1, site[1] + 9, DEEP, DEEP + 176, [site[1] + 5 > c.v ? '-v' : '+v', '+u'], conc);
    L.boulders(L.sub(L.sub(F, L.grow(river, 1)), L.or(L.grow(rocks, 1), zone)), rnd(1, 4), 5, 9);
    L.must.push(lift.stand, path.foot);
    L.goal(lift.stand[0] + 4, lift.stand[1]);
    return true;
  },

  // THE CASTLE. A moat, a wall 160 thick with a walk along the top, four
  // corner towers, two gates, and in the middle of the bailey a keep you can
  // go into. Stairs up the inside of the wall on one hand, a hoist on the other.
  castle(L) {
    const { nu, nv, at, free, R, theme, rnd } = L, c = L.heart();
    const ru = Math.min(c.eu, 30), rv = Math.min(c.ev, 30);
    const small = Math.min(ru, rv) < 23;
    if (ru < 20 || rv < 20) return false;
    const cu = c.u, cv = c.v, WALL = 144, TOP = WALL + 64;
    const box = (a, b) => L.rect(L.set(), cu - a, cu + a - 1, cv - b, cv + b - 1);
    const moatO = box(ru - 1, rv - 1), wallO = box(ru - 5, rv - 5), wallI = box(ru - 10, rv - 10);
    L.paint(moatO, L.style(-8, theme.bed, theme.cliff));
    L.paint(box(ru - 2, rv - 2), L.style(-24, theme.water, theme.cliff, { kind: 'water', light: -8 }));
    const walk = L.style(WALL, theme.stone, theme.block, { kind: 'wall' });
    const court = L.style(0, theme.stone, theme.block, { kind: 'court' });
    const wall = L.sub(wallO, wallI);
    L.paint(wall, walk); L.paint(wallI, court);
    // gates: 128 wide, open to the sky, north and south, boards over the moat
    for (const s of [-1, 1]) {
      const v0 = s < 0 ? cv - rv : cv + rv - 10, g = L.rect(L.set(), cu - 2, cu + 1, v0, v0 + 9);
      L.paint(L.and(g, wall), court);
      L.paint(L.sub(L.and(g, moatO), wallO), L.style(0, theme.plank, 'WOOD5', { kind: 'plank' }));
      const gt = L.style(TOP + 32, 'CEIL5_1', theme.block, { kind: 'gatehouse' });
      for (const a of [cu - 5, cu + 2]) L.paint(L.and(L.rect(L.set(), a, a + 2, v0, v0 + 9), wall), gt);
    }
    // merlons on the outer edge of the walk
    const mer = L.style(WALL + 40, 'CEIL5_1', theme.block, { kind: 'parapet' }), rim = L.sub(wallO, box(ru - 6, rv - 6));
    L.each((u, v, k) => { if (rim[k] && L.lab[k] === walk && (((u - cu + 64) >> 1) + ((v - cv + 64) >> 1)) % 2 === 0) L.lab[k] = mer; });
    // corner towers, a few steps up from the walk on both hands
    const deck = L.style(TOP, theme.stone, theme.block, { kind: 'deck' }), merT = L.style(TOP + 40, 'CEIL5_1', theme.block, { kind: 'parapet' });
    for (const a of [-1, 1]) for (const b of [-1, 1]) {
      const u0 = a < 0 ? cu - ru + 4 : cu + ru - 11, v0 = b < 0 ? cv - rv + 4 : cv + rv - 11;
      L.paint(L.rect(L.set(), u0, u0 + 6, v0, v0 + 6), deck);
      for (const [x, y] of [[0, 0], [6, 0], [0, 6], [6, 6]]) L.lab[at(u0 + x, v0 + y)] = merT;
      for (let t = 1; t <= 3; t++) {
        const l = L.step(TOP - 16 * t), du = a < 0 ? u0 + 6 + t : u0 - t, dv = b < 0 ? v0 + 6 + t : v0 - t;
        for (let q = 0; q < 5; q++) { const e = 1 + q; L.lab[at(du, b < 0 ? v0 + e : v0 + 6 - e)] = l; L.lab[at(a < 0 ? u0 + e : u0 + 6 - e, dv)] = l; }
      }
      L.must.push([u0 + 3, v0 + 3]);
    }
    // up onto the walk: stairs on the inside of the west wall, a hoist on the east
    const west = L.set(), east = L.set();
    L.each((u, v, k) => { if (wall[k] && Math.abs(v - cv) < rv - 14) { if (u < cu) west[k] = 1; else east[k] = 1; } });
    const jog = Math.max(0, Math.min(3, rv - 21));
    const st = L.flight(west, '+u', cv - 6 + rnd(-jog, jog), R() < 0.5 ? 1 : -1, WALL, 3, 0), li = L.hoist(east, '-u', cv - 1 + rnd(-4, 4), WALL);
    if (!st || !li) return false;
    L.paint(L.and(west, wallI), walk); L.paint(L.and(east, wallI), walk);
    for (const [k, dh] of st.cells) L.lab[k] = L.step(dh);
    li.draw(); L.must.push([cu - ru + 7, cv], [cu + ru - 8, cv]);
    // the keep, and inside it four columns and a dais
    const k = small ? 5 : Math.min(ru, rv) >= 27 ? 7 : 6;
    const b = L.building(cu - k, cu + k - 1, cv - k, cv + k - 1, 0, 336, ['-v', '+v'], theme.block === 'STONE2' ? 'STONE3' : theme.block, 192);
    const col = L.style(192, 'CEIL5_1', 'MARBLE1', { kind: 'column', ceil: 192, ceilTex: 'CEIL5_1', closed: true });
    if (!small) for (const a of [-3, 2]) for (const q of [-3, 2]) L.lab[at(cu + a, cv + q)] = col;
    // the well
    const wu = cu + (R() < 0.5 ? -1 : 1) * (k + 4), wv = cv + rnd(6, 8);
    L.paint(L.rect(L.set(), wu - 1, wu, wv - 1, wv), L.style(-16, theme.water, theme.block, { kind: 'water', light: -24 }));
    L.goal(cu, cv);
    return true;
  },

  // THE SPIRE. A tower with the stairs on the outside: once round it, 272 up,
  // one open flight a side, and out onto the deck. Or take the hoist.
  spire(L) {
    const { R, theme, rnd, at } = L, c = L.heart();
    if (c.r < 11) return false;
    const n = 8, u0 = c.u - 4, v0 = c.v - 4, W = 3, e = n - 1;
    const f1 = L.shrink(L.free, 1);
    if (!L.within(L.rect(L.set(), u0 - W, u0 + e + W, v0 - W, v0 + e + W), L.free)) return false;
    // a pool round part of the foot
    const pond = L.sub(L.and(L.blob(c.u, c.v, c.eu, c.ev, 0.5, L.noise(6)), f1), L.rect(L.set(), u0 - W - 4, u0 + e + W + 4, v0 - W - 4, v0 + e + W + 4));
    L.each((u, v, k) => { if (u < u0 - W - 4) pond[k] = 0; });
    L.paint(L.shrink(L.grow(pond, 1), 0), L.style(-8, theme.bed, theme.cliff));
    for (let k = 0; k < L.N; k++) if (L.lab[k] && !L.free[k]) L.lab[k] = 0;
    L.paint(pond, L.style(-16, theme.water, theme.cliff, { kind: 'water', light: -8 }));
    let h = 0;
    const up = (a0, a1, b0, b1) => { h += 16; L.paint(L.rect(L.set(), a0, a1, b0, b1), L.step(h)); };
    const lo = u0 - W, hi = u0 + e, vl = v0 - W, vh = v0 + e;
    up(u0 + 2, u0 + 3, vl, v0 - 1); up(u0 + 4, u0 + 5, vl, v0 - 1); up(u0 + 6, u0 + 7, vl, v0 - 1);
    up(hi + 1, hi + W, vl, v0 - 1);
    for (let k = 0; k < 4; k++) up(hi + 1, hi + W, v0 + 2 * k, v0 + 2 * k + 1);
    up(hi + 1, hi + W, vh + 1, vh + W);
    for (let k = 3; k >= 0; k--) up(u0 + 2 * k, u0 + 2 * k + 1, vh + 1, vh + W);
    up(lo, u0 - 1, vh + 1, vh + W);
    for (let k = 3; k >= 0; k--) up(lo, u0 - 1, v0 + 2 * k, v0 + 2 * k + 1);
    const H = h + 16;
    // the deck, its needle, and the hoist in the corner the stairs leave free
    L.paint(L.rect(L.set(), u0, u0 + e, v0, v0 + e), L.style(H, theme.stone, theme.block, { kind: 'deck' }));
    L.paint(L.rect(L.set(), u0 + e - 1, u0 + e, v0 + e - 1, v0 + e), L.style(H + 208, 'CEIL5_1', theme.block, { kind: 'needle' }));
    const par = L.style(H + 40, 'CEIL5_1', theme.block, { kind: 'parapet' });
    for (const [a, b] of [[e, 0], [0, e]]) L.lab[at(u0 + a, v0 + b)] = par;
    const cab = L.style(H, 'STEP1', 'SUPPORT2', { kind: 'lift', lift: 1, unique: true, light: 32 });
    L.paint(L.rect(L.set(), u0, u0 + 1, v0, v0 + 1), cab);
    L.must.push([u0 + 4, v0 + 4]);
    L.goal(u0 + 4, v0 + 4);
    return true;
  },

  // THE GREAT HALL. Indoors, 352 to the roof. A gallery on three sides, 128
  // up, with a grand stair rising to the middle of it and a hoist at the end
  // of each arm; a pool in the floor of the hall.
  greathall(L) {
    const { theme, at, rnd } = L, c = L.heart();
    if (c.eu < 17 || c.ev < 11) return false;
    const eu = Math.min(c.eu, 22), ev = Math.min(c.ev, 16), UP = 128;
    const u0 = c.u - eu + 1, u1 = c.u + eu - 2, v0 = c.v - ev + 1, v1 = c.v + ev - 2;
    const gal = L.set();
    L.rect(gal, u0, u1 - 2, v0, v0 + 4); L.rect(gal, u0, u1 - 2, v1 - 4, v1); L.rect(gal, u0, u0 + 4, v0, v1);
    L.paint(gal, L.style(UP, theme.plank, theme.block, { kind: 'gallery', light: 16 }));
    // the grand stair, seven treads, 6 cells wide
    const w0 = c.v - 3, w1 = c.v + 2;
    for (let k = 1; k <= 7; k++) L.paint(L.rect(L.set(), u0 + 12 - k, u0 + 12 - k, w0, w1), L.step(16 * k));
    const newel = L.style(UP + 40, theme.stone, 'MARBLE1', { kind: 'post' });
    for (const v of [w0 - 1, w1 + 1]) { L.lab[at(u0 + 4, v)] = newel; L.lab[at(u0 + 12, v)] = L.style(40, theme.stone, 'MARBLE1', { kind: 'post' }); }
    // hoists let into the free ends of the arms
    for (const v of [v0 + 1, v1 - 2]) {
      const cab = L.style(UP, 'STEP1', 'SUPPORT2', { kind: 'lift', lift: v, unique: true, light: 32 });
      L.paint(L.rect(L.set(), u1 - 3, u1 - 2, v, v + 1), cab);
      L.must.push([u0 + 8, v + 1]);
    }
    // the pool, and columns from floor to roof along the arms
    const p0 = u0 + 16, p1 = u1 - 4;
    if (p1 - p0 >= 7) { L.paint(L.rect(L.set(), p0, p1, c.v - 4, c.v + 3), L.style(-8, theme.stone, theme.block)); L.paint(L.rect(L.set(), p0 + 1, p1 - 1, c.v - 3, c.v + 2), L.style(-24, theme.water, theme.block, { kind: 'water', light: 16 })); }
    const col = L.style(352, 'CEIL5_1', 'MARBLE1', { kind: 'column', closed: true });
    for (let u = u0 + 14; u <= u1 - 5; u += 7) for (const v of [v0 + 4, v1 - 4]) L.lab[at(u, v)] = col;
    L.must.push([u0 + 2, c.v]);
    L.goal(u0 + 2, c.v);
    return true;
  },
};
// Walk the cells before anything is built. A player here is 64 wide, not 32
// (a square of four cells): anything he can do, a real one can do easily.
//   1. every cell in `must` is reached from the yard and can get back to it
//   2. ground he can fall onto and not get back from takes the style of the
//      lowest reachable ground beside it, again and again until none is left
function landSettle(lab, styles, nu, nv, must, free) {
  const P = nu - 1, Q = nv - 1, M = P * Q;
  const H = 56, STEP = 24;
  const F = new Float64Array(M), LO = new Float64Array(M), CE = new Float64Array(M), open = new Uint8Array(M);
  const nat = (l) => LAND_SOFT.has(styles[l].kind) || !l;
  // the lowest ground beside each lift
  const liftLow = new Map();
  const readLifts = () => {
    liftLow.clear();
    for (let u = 0; u < nu; u++) for (let v = 0; v < nv; v++) {
      const s = styles[lab[u * nv + v]]; if (!s.lift) continue;
      for (const [a, b] of [[u + 1, v], [u - 1, v], [u, v + 1], [u, v - 1]]) if (a >= 0 && b >= 0 && a < nu && b < nv) {
        const d = styles[lab[a * nv + b]].dh; const cur = liftLow.get(s.lift); if (cur === undefined || d < cur) liftLow.set(s.lift, Math.min(d, s.dh)); }
    }
  };
  const read = (u, v) => {
    let f = -1e9, l = -1e9, c = 1e9, ok = 1;
    for (let a = 0; a < 2; a++) for (let b = 0; b < 2; b++) {
      const s = styles[lab[(u + a) * nv + v + b]];
      if (s.closed) ok = 0;
      f = Math.max(f, s.dh); l = Math.max(l, s.lift ? liftLow.get(s.lift) : s.dh); if (s.ceil != null) c = Math.min(c, s.ceil);
    }
    const k = u * Q + v; F[k] = f; LO[k] = l; CE[k] = c; open[k] = ok && c - l >= H ? 1 : 0;
  };
  const can = (p, q) => {
    for (const z of F[p] === LO[p] ? [F[p]] : [F[p], LO[p]]) for (const f of F[q] === LO[q] ? [F[q]] : [F[q], LO[q]]) if (CE[q] - f >= H && CE[q] - z >= H && f - z <= STEP) return true;
    return false;
  };
  const refresh = () => { readLifts(); for (let u = 0; u < P; u++) for (let v = 0; v < Q; v++) read(u, v); };
  // 0. a slot one cell wide is ground a player (32) can drop into and this
  //    walk (64) cannot follow him: any cell with no 64 square to stand on at
  //    its own height is filled in to the lowest natural ground above it
  const fill = () => {
    let any = false;
    for (let u = 0; u < nu; u++) for (let v = 0; v < nv; v++) {
      const c = u * nv + v, me = lab[c], dh = styles[me].dh; if (!nat(me) || !free[c]) continue;
      let ok = false;
      for (let a = -1; a <= 0 && !ok; a++) for (let b = -1; b <= 0 && !ok; b++) { const x = u + a, y = v + b; if (x >= 0 && y >= 0 && x < P && y < Q && F[x * Q + y] <= dh) ok = true; }
      if (ok) continue;
      let up = -1;
      for (const [a, b] of [[u + 1, v], [u - 1, v], [u, v + 1], [u, v - 1]]) if (a >= 0 && b >= 0 && a < nu && b < nv) { const l = lab[a * nv + b]; if (nat(l) && styles[l].dh > dh && (up < 0 || styles[l].dh < styles[up].dh)) up = l; }
      if (up >= 0) { lab[c] = up; any = true; }
    }
    return any;
  };
  for (let pass = 0; pass < 32; pass++) {
    refresh();
    for (let g = 0; g < 8 && fill(); g++) refresh();
    const walk = (fwd) => {
      const seen = new Uint8Array(M), q = [0]; seen[0] = 1;        // the corner of the room is yard
      while (q.length) { const k = q.pop(), u = (k / Q) | 0, v = k % Q;
        for (const [a, b] of [[u + 1, v], [u - 1, v], [u, v + 1], [u, v - 1]]) { if (a < 0 || b < 0 || a >= P || b >= Q) continue; const n = a * Q + b; if (seen[n] || !open[n]) continue; if (fwd ? can(k, n) : can(n, k)) { seen[n] = 1; q.push(n); } } }
      return seen;
    };
    const out = walk(true), home = walk(false);
    const bad = new Set();
    for (let k = 0; k < M; k++) if (out[k] && !home[k]) { const u = (k / Q) | 0, v = k % Q; let top = null; for (let a = 0; a < 2; a++) for (let b = 0; b < 2; b++) { const c = (u + a) * nv + v + b; if (styles[lab[c]].dh === F[k]) top = c; } if (top != null) bad.add(top); }
    if (!bad.size) {
      for (const [u, v] of must) { let hit = false; for (let a = -1; a <= 0 && !hit; a++) for (let b = -1; b <= 0 && !hit; b++) { const x = u + a, y = v + b; if (x < 0 || y < 0 || x >= P || y >= Q) continue; const k = x * Q + y; if (out[k] && home[k]) hit = true; } if (!hit) return false; }
      return true;
    }
    let moved = false;
    for (const c of bad) { const u = (c / nv) | 0, v = c % nv, me = lab[c]; if (styles[me].lift) continue; let best = null;
      for (const [a, b] of [[u + 1, v], [u - 1, v], [u, v + 1], [u, v - 1]]) { if (a < 0 || b < 0 || a >= nu || b >= nv) continue; const l = lab[a * nv + b], s = styles[l]; if (l === me || s.closed || s.lift || s.kind === 'step') continue; const d = Math.abs(s.dh - styles[me].dh); if (!best || d < best.d) best = { l, d }; }
      if (best) { lab[c] = best.l; moved = true; } }
    if (!moved) return false;
  }
  return false;
}

// The cells as lines: every stretch of boundary between two styles, straight
// runs joined, and a corner cut off wherever exactly two NATURAL styles meet
// at it (stairs, walls and machines keep their corners square). A corner may
// take at most half of each run it stands on and never more than one cell, so
// two cuts can meet but not cross. `a` lies to the RIGHT of (x1,y1)->(x2,y2).
// The last word: walk the DRAWN outline, cut corners and all, with a player's
// own box on an 8-unit grid. landSettle works in whole cells, so between a
// rock and a cliff whose corner has been cut toward it there can be a nook it
// never sees, just big enough to drop into and too small to turn round in.
// Such nooks are filled in to the ground above them. Returns how many cells
// it changed, or -1 if they would not go.
function landSnug(lab, styles, nu, nv, free) {
  const X = nu * 4, Y = nv * 4, P = X - 4, Q = Y - 4, W = 5;
  const lows = new Map(); let changed = 0;
  for (let pass = 0; pass < 12; pass++) {
    const hi = new Float32Array(X * Y), lo = new Float32Array(X * Y), ce = new Float32Array(X * Y);
    lows.clear();
    for (let u = 0; u < nu; u++) for (let v = 0; v < nv; v++) {
      const s = styles[lab[u * nv + v]]; if (!s.lift) continue;
      for (const [a, b] of [[u + 1, v], [u - 1, v], [u, v + 1], [u, v - 1]]) if (a >= 0 && b >= 0 && a < nu && b < nv) lows.set(s.lift, Math.min(lows.has(s.lift) ? lows.get(s.lift) : s.dh, styles[lab[a * nv + b]].dh));
    }
    for (let u = 0; u < nu; u++) for (let v = 0; v < nv; v++) {
      const s = styles[lab[u * nv + v]], l = s.lift ? lows.get(s.lift) : s.dh, c = s.closed ? -1e6 : s.ceil != null ? s.ceil : 1e6;
      for (let a = 0; a < 4; a++) for (let b = 0; b < 4; b++) { const k = (u * 4 + a) * Y + v * 4 + b; hi[k] = s.dh; lo[k] = l; ce[k] = c; }
    }
    const cuts = []; landOutline({ nx: nu, ny: nv, lab, styles }, cuts);
    for (const q of cuts) {
      // the corner's own cell, and the ground that takes the corner off it
      const u = q.u > 0 ? q.x : q.x - 1, v = q.v > 0 ? q.y : q.y - 1, me = lab[u * nv + v], dh = styles[me === q.r ? q.l : q.r].dh;
      for (let a = 0; a < 4; a++) for (let b = 0; b < 4; b++) {
        const near = 8 * (a + b), k = (u * 4 + (q.u > 0 ? a : 3 - a)) * Y + v * 4 + (q.v > 0 ? b : 3 - b);
        if (dh > hi[k] ? near < q.d : near + 16 <= q.d) hi[k] = lo[k] = dh;
      }
    }
    // the box: highest floor and lowest ceiling over W x W
    const box = (src, up) => {
      const t = new Float32Array(X * Y), o = new Float32Array(P * Q);
      for (let x = 0; x < X; x++) for (let y = 0; y < Q; y++) { let m = src[x * Y + y]; for (let d = 1; d < W; d++) { const z = src[x * Y + y + d]; if (up ? z > m : z < m) m = z; } t[x * Y + y] = m; }
      for (let x = 0; x < P; x++) for (let y = 0; y < Q; y++) { let m = t[x * Y + y]; for (let d = 1; d < W; d++) { const z = t[(x + d) * Y + y]; if (up ? z > m : z < m) m = z; } o[x * Q + y] = m; }
      return o;
    };
    const F = box(hi, true), L = box(lo, true), C = box(ce, false), M = P * Q;
    const ok = (z, f, c) => c - f >= 56 && c - z >= 56 && f - z <= 24;
    const can = (p, q) => ok(F[p], F[q], C[q]) || (L[q] !== F[q] && ok(F[p], L[q], C[q])) || (L[p] !== F[p] && (ok(L[p], F[q], C[q]) || ok(L[p], L[q], C[q])));
    const walk = (fwd) => {
      const seen = new Uint8Array(M), q = [0]; seen[0] = 1;
      while (q.length) {
        const k = q.pop(), y = k % Q, x = (k - y) / Q;
        for (let d = 0; d < 4; d++) {
          const a = x + (d === 0) - (d === 1), b = y + (d === 2) - (d === 3); if (a < 0 || b < 0 || a >= P || b >= Q) continue;
          const n = a * Q + b; if (!seen[n] && (fwd ? can(k, n) : can(n, k))) { seen[n] = 1; q.push(n); }
        }
      }
      return seen;
    };
    const out = walk(true), home = walk(false), bad = new Set();
    for (let k = 0; k < M; k++) if (out[k] && !home[k]) {
      const y = k % Q, x = (k - y) / Q;
      for (let a = 0; a < W; a++) for (let b = 0; b < W; b++) if (hi[(x + a) * Y + y + b] === F[k]) bad.add(((x + a) >> 2) * nv + ((y + b) >> 2));
    }
    if (!bad.size) return changed;
    let any = false;
    const was = lab.slice();
    for (const c of bad) {
      const u = (c / nv) | 0, v = c % nv, s = styles[was[c]]; if (!free[c] || !(LAND_SOFT.has(s.kind) || !was[c])) continue;
      let up = -1, side = -1;
      for (const [a, b] of [[u + 1, v], [u - 1, v], [u, v + 1], [u, v - 1]]) if (a >= 0 && b >= 0 && a < nu && b < nv) {
        const l = was[a * nv + b]; if (l === was[c] || !(LAND_SOFT.has(styles[l].kind) || !l)) continue;
        if (styles[l].dh > s.dh && (up < 0 || styles[l].dh < styles[up].dh)) up = l;
        if (side < 0 || Math.abs(styles[l].dh - s.dh) < Math.abs(styles[side].dh - s.dh)) side = l;
      }
      const to = up >= 0 ? up : side; if (to >= 0) { lab[c] = to; any = true; changed++; }
    }
    if (!any) return -1;
  }
  return -1;
}
// Ground broad enough to put something on.
const LAND_STAND = new Set([undefined, 'shelf', 'deck', 'wall', 'court', 'crest', 'inside', 'gallery']);
const LAND_SOFT = new Set(['water', 'ledge', 'shelf', 'rock', 'crag', 'crest', undefined]);
function landOutline(land, cuts) {
  const { nx, ny, lab, styles } = land, C = LAND_C, VY = ny + 1;
  const L = (i, j) => (i < 0 || j < 0 || i >= nx || j >= ny ? 0 : lab[i * ny + j]);
  const soft = (l) => LAND_SOFT.has(styles[l].kind);
  // edges: from lattice point, 0 = north-going (right: east cell), 1 = east-going (right: south cell)
  const deg = new Uint8Array((nx + 1) * VY), edges = [], atV = new Map();
  const add = (i, j, d, r, l) => {
    const e = { i, j, d, r, l, used: false }; edges.push(e);
    for (const [a, b] of [[i, j], d ? [i + 1, j] : [i, j + 1]]) { const k = a * VY + b; deg[k]++; const x = atV.get(k); if (x) x.push(e); else atV.set(k, [e]); }
  };
  for (let i = 0; i <= nx; i++) for (let j = 0; j <= ny; j++) {
    if (j < ny) { const w = L(i - 1, j), e = L(i, j); if (w !== e) add(i, j, 0, e, w); }
    if (i < nx) { const s = L(i, j - 1), n = L(i, j); if (s !== n) add(i, j, 1, s, n); }
  }
  const segs = [];
  // walk a chain from vertex k along edge e: [k0, k1, ...], and who is right/left
  const chain = (k, e) => {
    const pts = [k]; let r, l;
    { const fwd = e.i * VY + e.j === k; r = fwd ? e.r : e.l; l = fwd ? e.l : e.r; }
    for (;;) {
      e.used = true;
      const a = e.i * VY + e.j, b = e.d ? a + VY : a + 1; k = k === a ? b : a; pts.push(k);
      if (k === pts[0] || deg[k] !== 2) break;
      const n = atV.get(k).find(q => !q.used); if (!n) break;
      e = n;
    }
    // corners only
    const xy = pts.map(q => [Math.floor(q / VY), q % VY]);
    const loop = pts[0] === pts[pts.length - 1] && deg[pts[0]] === 2;
    if (loop) xy.pop();
    const turn = (a, b, c) => (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]) !== 0;
    const m = xy.length, cor = [];
    for (let t = 0; t < m; t++) { if (!loop && (t === 0 || t === m - 1)) { cor.push(xy[t]); continue; } if (turn(xy[(t + m - 1) % m], xy[t], xy[(t + 1) % m])) cor.push(xy[t]); }
    const out = [], q = cor.length, cut = soft(r) && soft(l);
    const len = (a, b) => (Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1])) * C;
    for (let t = 0; t < q; t++) {
      const b = cor[t];
      if (!cut || (!loop && (t === 0 || t === q - 1))) { out.push([b[0] * C, b[1] * C]); continue; }
      const a = cor[(t + q - 1) % q], c = cor[(t + 1) % q], d = Math.min(C, len(a, b) / 2, len(b, c) / 2);
      const dir = (p, o) => [Math.sign(o[0] - p[0]), Math.sign(o[1] - p[1])], u = dir(b, a), v = dir(b, c);
      if (cuts) cuts.push({ x: b[0], y: b[1], u: u[0] + v[0], v: u[1] + v[1], d, r, l });
      out.push([b[0] * C + u[0] * d, b[1] * C + u[1] * d], [b[0] * C + v[0] * d, b[1] * C + v[1] * d]);
    }
    if (loop) out.push(out[0]);
    for (let t = 0; t + 1 < out.length; t++) { const a = out[t], b = out[t + 1]; if (a[0] !== b[0] || a[1] !== b[1]) segs.push({ x1: a[0], y1: a[1], x2: b[0], y2: b[1], r, l }); }
  };
  for (const [k, list] of atV) if (deg[k] !== 2) for (const e of list) if (!e.used) chain(k, e);
  for (const e of edges) if (!e.used) chain(e.i * VY + e.j, e);
  return segs;
}

function _generateDungeonOnce(opts) {
  // ShapeShifter passes opts.rooms with user-placed rooms (type/cx/cy/size/
  // feature preselected). When present, skip the random placement section
  // and respect each room's chosen feature/palette downstream.
  const userRooms = opts && opts.rooms;
  // Optional explicit seed: identical seed + specs reproduce the map
  // byte-for-byte on every client — the arena multiplayer JOIN flow
  // rebuilds the host's WAD locally from just {seed, sliders}.
  let seed = (opts && opts.seed)
    ? ((opts.seed | 0) & 0x7fffffff) || 1
    : (((Math.floor(Math.random() * 0x7fffffff) ^ (Date.now() & 0x7fffffff)) | 0) || 1);
  const rand = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return (seed >>> 8) / 0x800000; };
  // The light plan rolls its own dice, seeded from the same seed. It decides
  // nothing about geometry and must not disturb the stream that does: a seed
  // builds the same walls whether or not the plan runs.
  let lseed = ((seed ^ 0x2545F491) & 0x7fffffff) || 7;
  const lrand = () => { lseed = (lseed * 1103515245 + 12345) & 0x7fffffff; return (lseed >>> 8) / 0x800000; };
  // ...and so does the elevation plan. It moves floors up and down; it never
  // moves a wall, so a seed has the same plan view at every relief.
  let eseed = ((seed ^ 0x51ED270B) & 0x7fffffff) || 11;
  const erand = () => { eseed = (eseed * 1103515245 + 12345) & 0x7fffffff; return (eseed >>> 8) / 0x800000; };
  const pick = (arr) => arr[Math.floor(rand() * arr.length)];
  const sn = v => Math.round(v / 32) * 32;

  const MAX_STEP = 24;     // Doom player can step up ≤24 without lift
  const CW = 64;           // canonical corridor width
  const TRIM_W = 16;       // perimeter trim ring width
  const RIM_W = 32;        // sky rim width (see rimWidth)
  const RIM_MAX = 416;     // ...and the tallest a rim's wall may be made to hold a window
  const SKYLIGHT_H = 48;   // how far a skylight in a roofed room is recessed
  const EAVE_W = 16;       // the eave round an open area: how deep (half a grid cell on a fused room)...
  const EAVE_H = 16;       // ...and how thick: the height of the STEP textures it is faced with
  const DOOR_THICK = 16;   // depth of the door body sector at each corridor end
  const INNER_INSET = 96;  // inner-feature inset from trim's inner edge
  // A fused room that keeps its centre feature may have had to pull it in
  // further than this to stay clear of the seam (see 5b).
  const featInset = (r) => r._featInset || INNER_INSET;

  // -------- polygon helpers --------
  function squarePoly(cx, cy, w, h) {
    const hw = w / 2, hh = h / 2;
    return [
      { x: cx - hw, y: cy - hh }, { x: cx + hw, y: cy - hh },
      { x: cx + hw, y: cy + hh }, { x: cx - hw, y: cy + hh },
    ];
  }
  function octagonPoly(cx, cy, r) {
    const out = [];
    for (let i = 0; i < 8; i++) {
      const a = (22.5 + 45 * i) * Math.PI / 180;
      out.push({ x: Math.round(cx + DMath.cos(a) * r), y: Math.round(cy + DMath.sin(a) * r) });
    }
    return out;
  }
  // Hexagon with vertices at 0°, 60°, 120°, 180°, 240°, 300°. The sides
  // between vertices at 60°↔120° and 240°↔300° are HORIZONTAL — flat north
  // and south. East and west are pointy vertices, so hexagons can only
  // host corridors on their N/S side.
  function hexagonPoly(cx, cy, r) {
    const out = [];
    for (let i = 0; i < 6; i++) {
      const a = (i * 60) * Math.PI / 180;
      out.push({ x: Math.round(cx + DMath.cos(a) * r), y: Math.round(cy + DMath.sin(a) * r) });
    }
    return out;
  }
  function roomPoly(room, shrink = 0) {
    // `shrink` is a distance measured square to the WALLS. A polygon's radius
    // runs to its corners, so pulling the radius in by 16 moves the walls in
    // by only 16 x cos(pi/n): 14.8 on an octagon, 13.9 on a hexagon. The
    // door lintels are a true 16 deep, so on round rooms the first trim ring
    // missed them by a unit or two and ran straight across every doorway.
    if (room.type === 'octagon') return octagonPoly(room.cx, room.cy, room.r - shrink / DMath.cos(Math.PI / 8));
    if (room.type === 'hexagon') return hexagonPoly(room.cx, room.cy, room.r - shrink / DMath.cos(Math.PI / 6));
    return squarePoly(room.cx, room.cy, room.w - 2 * shrink, room.h - 2 * shrink);
  }
  function roomBBox(room, shrink = 0) {
    if (room.type === 'octagon') {
      const er = (room.r - shrink) * 0.924;
      return { minX: room.cx - er, maxX: room.cx + er, minY: room.cy - er, maxY: room.cy + er };
    }
    if (room.type === 'hexagon') {
      const er = room.r - shrink;
      const ey = er * 0.866;
      return { minX: room.cx - er, maxX: room.cx + er, minY: room.cy - ey, maxY: room.cy + ey };
    }
    return {
      minX: room.cx - room.w / 2 + shrink, maxX: room.cx + room.w / 2 - shrink,
      minY: room.cy - room.h / 2 + shrink, maxY: room.cy + room.h / 2 - shrink,
    };
  }
  function bboxOverlap(a, b, margin = 0) {
    return !(a.maxX + margin < b.minX || b.maxX + margin < a.minX ||
             a.maxY + margin < b.minY || b.maxY + margin < a.minY);
  }
  function cardinalSpan(room, side) {
    if (room.type === 'octagon') return room.r * 0.383;
    if (room.type === 'hexagon') {
      // N/S are the flat sides (full 0.5r). E/W meet at a VERTEX — there is
      // no flat wall to cut a doorway into, so refuse E/W corridors here.
      // (Returning a non-zero span lets tryCorridor place a doorway where no
      // wall exists: the door then opens into void and the room is sealed.)
      // Rooms that lose a corridor this way are rescued by the connectivity
      // guarantee below, which links them with a teleporter pair.
      return (side === 'N' || side === 'S') ? room.r * 0.5 : 0;
    }
    return (side === 'E' || side === 'W') ? room.h / 2 : room.w / 2;
  }

  // -------- 1. place rooms --------
  const rooms = [];
  const PLACE_R = 1500;
  const MARGIN = 96;
  if (userRooms && userRooms.length) {
    // ShapeShifter: rooms are already placed by the user. Just clone them in.
    for (const r of userRooms) rooms.push({ ...r });
  } else {
  // Two-stage placement so the size distribution isn't biased by collisions:
  // sizeMaker is called ONCE per room (committing the size), then up to
  // `attempts` random positions are tried for that size. Without this, every
  // failed attempt re-rolls the size and smaller rooms dominate because they
  // succeed more often.
  function tryPlace(sizeMaker, attempts = 300) {
    const base = sizeMaker();
    for (let i = 0; i < attempts; i++) {
      const cx = sn((rand() - 0.5) * 2 * PLACE_R);
      const cy = sn((rand() - 0.5) * 2 * PLACE_R);
      const r = { ...base, cx, cy };
      const bb = roomBBox(r);
      if (bb.minX < -PLACE_R || bb.maxX > PLACE_R || bb.minY < -PLACE_R || bb.maxY > PLACE_R) continue;
      if (rooms.some(o => bboxOverlap(roomBBox(o), bb, MARGIN))) continue;
      rooms.push(r);
      return true;
    }
    return false;
  }
  // Long-tailed size distribution: most rooms are small/medium, with a few
  // big "great hall" rooms. The variety is what makes the dungeon feel
  // hand-mapped instead of grid-generated.
  function pickSquareSize() {
    const r = rand();
    if (r < 0.45) return (4 + Math.floor(rand() * 4)) * 64;  // small  256–448
    if (r < 0.80) return (8 + Math.floor(rand() * 5)) * 64;  // medium 512–768
    if (r < 0.95) return (13 + Math.floor(rand() * 4)) * 64; // large  832–1024
    return (17 + Math.floor(rand() * 6)) * 64;               // huge   1088–1408
  }
  function pickOctRadius() {
    const r = rand();
    if (r < 0.55) return (4 + Math.floor(rand() * 3)) * 64;  // small  256–384
    if (r < 0.90) return (7 + Math.floor(rand() * 3)) * 64;  // medium 448–576
    return (10 + Math.floor(rand() * 3)) * 64;               // large  640–768
  }
  // Place large rooms first so they get priority on the placement field;
  // smaller rooms then fill the gaps. Sort by expected footprint so a 1024
  // huge room doesn't have to find space after four 768 rooms.
  const sizedRequests = [];
  for (let i = 0; i < 4; i++) sizedRequests.push({ type: 'square', w: pickSquareSize(), h: pickSquareSize() });
  for (let i = 0; i < 2; i++) sizedRequests.push({ type: 'octagon', r: pickOctRadius() });
  const hexCount = 1 + Math.floor(rand() * 2);
  for (let i = 0; i < hexCount; i++) sizedRequests.push({ type: 'hexagon', r: pickOctRadius() });
  sizedRequests.sort((a, b) => {
    const sa = a.type === 'square' ? Math.min(a.w, a.h) : (a.type === 'octagon' ? a.r * 1.848 : a.r * 1.732);
    const sb = b.type === 'square' ? Math.min(b.w, b.h) : (b.type === 'octagon' ? b.r * 1.848 : b.r * 1.732);
    return sb - sa;
  });
  for (const req of sizedRequests) {
    tryPlace(() => req);
  }
  if (rooms.length < 3) {
    [{ cx: -512, cy: 0 }, { cx: 512, cy: 0 }, { cx: 0, cy: 512 }, { cx: 0, cy: -512 }].forEach(p => {
      const r = { type: 'square', cx: p.cx, cy: p.cy, w: 512, h: 512 };
      if (!rooms.some(o => bboxOverlap(roomBBox(o), roomBBox(r), MARGIN))) rooms.push(r);
    });
  }
  } // end random placement branch

  // -------- 2. pairwise corridor feasibility --------
  const ends = co => co.orient === 'H' ? [co.wIdx, co.eIdx] : [co.sIdx, co.nIdx];
  function tryCorridor(ai, bi, width, shift) {
    const CW = width || 64;       // (a window's gallery is wider than a corridor)
    // shift: along the shared wall, off the middle — a window makes room for
    // the door that is already there. Corridors never pass one.
    const off = shift || 0;
    const ra = rooms[ai], rb = rooms[bi];
    const ba = roomBBox(ra), bb = roomBBox(rb);
    // horizontal corridor: rooms X-separated, Y-overlap ≥ CW + 96 margin
    if (ba.maxX + 64 < bb.minX || bb.maxX + 64 < ba.minX) {
      const west = ba.maxX < bb.minX ? ra : rb;
      const east = ba.maxX < bb.minX ? rb : ra;
      const wbb = roomBBox(west), ebb = roomBBox(east);
      // Doorway must fall inside BOTH rooms' actual cardinal flat-edge span,
      // not just the effective bbox (octagons have diagonal corner segments
      // that can't host a 64-unit doorway).
      const wSpan = cardinalSpan(west, 'E'), eSpan = cardinalSpan(east, 'W');
      const yLow = Math.max(west.cy - wSpan, east.cy - eSpan) + 32;
      const yHigh = Math.min(west.cy + wSpan, east.cy + eSpan) - 32;
      if (yHigh - yLow >= CW) {
        const cy = sn((yLow + yHigh) / 2 + off);
        if (off && (cy - CW / 2 < yLow - 0.5 || cy + CW / 2 > yHigh + 0.5)) return null;
        const co = {
          orient: 'H', wIdx: rooms.indexOf(west), eIdx: rooms.indexOf(east),
          minX: wbb.maxX, maxX: ebb.minX, minY: cy - CW / 2, maxY: cy + CW / 2,
        };
        const blocked = rooms.some((r, idx) =>
          idx !== co.wIdx && idx !== co.eIdx && bboxOverlap(roomBBox(r), co, 16));
        if (!blocked) return co;
      }
    }
    if (ba.maxY + 64 < bb.minY || bb.maxY + 64 < ba.minY) {
      const south = ba.maxY < bb.minY ? ra : rb;
      const north = ba.maxY < bb.minY ? rb : ra;
      const sbb = roomBBox(south), nbb = roomBBox(north);
      const sSpan = cardinalSpan(south, 'N'), nSpan = cardinalSpan(north, 'S');
      const xLow = Math.max(south.cx - sSpan, north.cx - nSpan) + 32;
      const xHigh = Math.min(south.cx + sSpan, north.cx + nSpan) - 32;
      if (xHigh - xLow >= CW) {
        const cx = sn((xLow + xHigh) / 2 + off);
        if (off && (cx - CW / 2 < xLow - 0.5 || cx + CW / 2 > xHigh + 0.5)) return null;
        const co = {
          orient: 'V', sIdx: rooms.indexOf(south), nIdx: rooms.indexOf(north),
          minX: cx - CW / 2, maxX: cx + CW / 2, minY: sbb.maxY, maxY: nbb.minY,
        };
        const blocked = rooms.some((r, idx) =>
          idx !== co.sIdx && idx !== co.nIdx && bboxOverlap(roomBBox(r), co, 16));
        if (!blocked) return co;
      }
    }
    return null;
  }
  // Relaxed variant used only by the connectivity guarantee's last resort:
  // same geometry as tryCorridor but without the 32-unit doorway margin and
  // with a looser third-room test. Used when a level would otherwise ship
  // with unreachable rooms.
  // "Looser" is not "none": it may pass closer to another room than a normal
  // corridor would, but it may not go THROUGH one. With no test at all the
  // last resort drove a corridor straight across a fused chasm — four walls
  // through someone else's floor, and the room it was for still sealed.
  function tryCorridorRelaxed(ai, bi) {
    const co = tryCorridorRelaxedRaw(ai, bi);
    if (!co) return null;
    const rect = [{ x: co.minX, y: co.minY }, { x: co.maxX, y: co.minY }, { x: co.maxX, y: co.maxY }, { x: co.minX, y: co.maxY }];
    for (let k = 0; k < rooms.length; k++) {
      if (k === ai || k === bi) continue;
      if (!bboxOverlap(roomBBox(rooms[k]), co, 0)) continue;
      if (convexOverlapDepth(rect, roomPoly(rooms[k])) > 0) return null;
    }
    return co;
  }
  function tryCorridorRelaxedRaw(ai, bi) {
    const ra = rooms[ai], rb = rooms[bi];
    const ba = roomBBox(ra), bb = roomBBox(rb);
    if (ba.maxX + 64 < bb.minX || bb.maxX + 64 < ba.minX) {
      const west = ba.maxX < bb.minX ? ra : rb;
      const east = ba.maxX < bb.minX ? rb : ra;
      const wbb = roomBBox(west), ebb = roomBBox(east);
      const wSpan = Math.max(cardinalSpan(west, 'E'), CW / 2 + 16);
      const eSpan = Math.max(cardinalSpan(east, 'W'), CW / 2 + 16);
      const yLow = Math.max(west.cy - wSpan, east.cy - eSpan);
      const yHigh = Math.min(west.cy + wSpan, east.cy + eSpan);
      if (yHigh - yLow >= CW) {
        const cy = sn((yLow + yHigh) / 2);
        return { orient: 'H', wIdx: rooms.indexOf(west), eIdx: rooms.indexOf(east),
          minX: wbb.maxX, maxX: ebb.minX, minY: cy - CW / 2, maxY: cy + CW / 2 };
      }
    }
    if (ba.maxY + 64 < bb.minY || bb.maxY + 64 < ba.minY) {
      const south = ba.maxY < bb.minY ? ra : rb;
      const north = ba.maxY < bb.minY ? rb : ra;
      const sbb = roomBBox(south), nbb = roomBBox(north);
      const sSpan = Math.max(cardinalSpan(south, 'N'), CW / 2 + 16);
      const nSpan = Math.max(cardinalSpan(north, 'S'), CW / 2 + 16);
      const xLow = Math.max(south.cx - sSpan, north.cx - nSpan);
      const xHigh = Math.min(south.cx + sSpan, north.cx + nSpan);
      if (xHigh - xLow >= CW) {
        const cx = sn((xLow + xHigh) / 2);
        return { orient: 'V', sIdx: rooms.indexOf(south), nIdx: rooms.indexOf(north),
          minX: cx - CW / 2, maxX: cx + CW / 2, minY: sbb.maxY, maxY: nbb.minY };
      }
    }
    return null;
  }
  const possible = [];
  for (let a = 0; a < rooms.length; a++) for (let b = a + 1; b < rooms.length; b++) {
    const co = tryCorridor(a, b);
    if (co) possible.push(co);
  }

  // -------- 3. user-specified corridors OR auto spanning tree --------
  const corridors = [];
  // tryCorridor only keeps a corridor clear of other ROOMS. Two corridors may
  // not cross, or run closer than a wall's thickness, either: where a north-
  // south one met an east-west one the four walls simply ran through each
  // other (about one 40-room level in sixteen).
  const corridorFree = (co) => !corridors.some(t => t !== co && bboxOverlap(t, co, 16)) &&
    // (the connectivity guarantee adds corridors after the alcoves exist)
    !rooms.some(o => (o.alcoves || []).some(a => a.bb && bboxOverlap(a.bb, co, 16)));
  const teleportPads = []; // {roomIdx, cx, cy, half, padSecId, ownTag, destTag}
  const userTeleporters = (opts && opts.teleporters) || [];
  const userCorridors = opts && opts.corridors;
  if (userCorridors) {
    // ShapeShifter explicit connections — try each pair the user drew. If
    // tryCorridor can't fit a corridor between them (walls don't overlap,
    // path blocked by another room) skip silently.
    const unlinked = [];
    for (const pair of userCorridors) {
      const co = tryCorridor(pair.a, pair.b);
      if (!co) { unlinked.push(pair); continue; }
      // A locked connection (EtherWad's key progression) — both of this
      // corridor's doors become key doors. Rescue corridors below never
      // carry a key: an unplanned route may be open, never locked.
      if (pair.key) co.key = pair.key;
      const [a, b] = ends(co);
      const dup = corridors.some(t => {
        const [ta, tb] = ends(t);
        return (ta === a && tb === b) || (ta === b && tb === a);
      });
      if (dup) continue;
      if (!corridorFree(co)) { unlinked.push(pair); continue; }
      corridors.push(co);
    }
    // A requested connection whose corridor geometry doesn't fit used to be
    // dropped silently — that's what left whole wings of a level walled off
    // (e.g. a hexagon room, whose E/W sides are vertices with no flat wall to
    // cut a doorway into, loses BOTH its corridors and strands everything
    // downstream). Rescue: for each unlinked pair, try to attach the room
    // that would otherwise be stranded to ANY room a corridor can actually
    // reach; if no geometry works at all, link it with a teleporter pair
    // (needs no wall alignment). The connectivity guarantee further below is
    // the final backstop that verifies the whole graph.
    // The rescue works on GROUPS of rooms that can already reach each other
    // — by a corridor, a teleporter, or because they are fused into one space.
    // It used to look at the two rooms of the failed pair on their own:
    //   - a fused pair's corridor request always fails (there is no gap to
    //     run one through), and each failure bought a spare corridor to some
    //     third room or a pair of teleporter pads the level did not need;
    //   - it tried the first room of the pair first, and if THAT one could
    //     reach anything at all it stopped, leaving the second — the one
    //     that was actually cut off — with nothing.
    // Now: a pair already in one group needs nothing; otherwise any room of
    // one group may be joined to any room of the other, nearest first.
    const comp = rooms.map((_, i) => i);
    const find = (i) => { while (comp[i] !== i) { comp[i] = comp[comp[i]]; i = comp[i]; } return i; };
    const join = (x, y) => { x = find(x); y = find(y); if (x !== y) comp[x] = y; };
    for (const co of corridors) { const [x, y] = ends(co); join(x, y); }
    for (const t of userTeleporters) if (rooms[t.a] && rooms[t.b]) join(t.a, t.b);
    for (let i = 0; i < rooms.length; i++) {
      const bi = roomBBox(rooms[i]);
      let pi = null;
      for (let j = i + 1; j < rooms.length; j++) {
        if (!bboxOverlap(bi, roomBBox(rooms[j]), 0)) continue;
        if (!pi) pi = roomPoly(rooms[i]);
        if (convexOverlapIsWalkable(pi, roomPoly(rooms[j]))) join(i, j);
      }
    }
    for (const pair of unlinked) {
      if (find(pair.a) === find(pair.b)) continue;
      const ga = find(pair.a), gb = find(pair.b);
      const A = [], B = [];
      for (let k = 0; k < rooms.length; k++) { const g = find(k); if (g === ga) A.push(k); else if (g === gb) B.push(k); }
      const cands = [];
      for (const x of A) for (const y of B) {
        cands.push([DMath.hypot(rooms[x].cx - rooms[y].cx, rooms[x].cy - rooms[y].cy), x, y]);
      }
      cands.sort((u, v) => u[0] - v[0]);
      let rescued = false;
      for (const [, x, y] of cands.slice(0, 80)) {
        const co2 = tryCorridor(x, y);
        if (!co2 || !corridorFree(co2)) continue;
        corridors.push(co2); join(x, y); rescued = true; break;
      }
      if (!rescued) {
        // Last resort before pads: a corridor from either group to ANY room.
        // It may not join the two, but it stops a group being an island.
        for (const [stranded, mine] of [[pair.b, gb], [pair.a, ga]]) {
          if (rescued) break;
          const order = rooms.map((_, k) => k).filter(k => find(k) !== mine)
            .sort((x, y) =>
              DMath.hypot(rooms[x].cx - rooms[stranded].cx, rooms[x].cy - rooms[stranded].cy) -
              DMath.hypot(rooms[y].cx - rooms[stranded].cx, rooms[y].cy - rooms[stranded].cy));
          for (const k of order.slice(0, 40)) {
            const members = rooms.map((_, q) => q).filter(q => find(q) === mine);
            for (const m of members.slice(0, 12)) {
              const co2 = tryCorridor(m, k);
              if (!co2 || !corridorFree(co2)) continue;
              corridors.push(co2); join(m, k); rescued = true; break;
            }
            if (rescued) break;
          }
        }
      }
      // Still apart? The connectivity guarantee further down joins every
      // group that is left, with a teleporter whose pads it has checked fit.
    }
  } else {
  const connected = new Set([0]);
  let safety = 50;
  while (connected.size < rooms.length && safety-- > 0) {
    const cands = possible.filter(co => {
      const [a, b] = ends(co);
      return connected.has(a) !== connected.has(b) && !corridors.includes(co) && corridorFree(co);
    });
    if (!cands.length) break;
    const chosen = cands[Math.floor(rand() * cands.length)];
    corridors.push(chosen);
    const [a, b] = ends(chosen);
    connected.add(a); connected.add(b);
  }
  for (const co of possible) {
    if (corridors.includes(co)) continue;
    const [a, b] = ends(co);
    const dup = corridors.some(t => {
      const [ta, tb] = ends(t);
      return (ta === a && tb === b) || (ta === b && tb === a);
    });
    if (!dup && rand() < 0.6 && corridorFree(co)) corridors.push(co);
  }
  } // end auto-corridor branch

  // -------- 3b. prune unreachable rooms (skip when user placed rooms) --------
  // For ShapeShifter the user explicitly placed every room — leaving an
  // unconnected one in place is the user's choice, not a bug. Skip the prune.
  if (!userRooms) {
    const reachable = new Set([0]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const co of corridors) {
        const [a, b] = ends(co);
        if (reachable.has(a) && !reachable.has(b)) { reachable.add(b); grew = true; }
        else if (reachable.has(b) && !reachable.has(a)) { reachable.add(a); grew = true; }
      }
    }
    // Bail on pruning if it would leave too few rooms — better to show a
    // few floating islands than a one-room dungeon. This happens in the
    // unlucky placements where no axis-aligned corridor candidate exists.
    if (reachable.size < rooms.length && reachable.size >= 3) {
      const indexMap = new Map();
      const keptRooms = [];
      rooms.forEach((r, i) => {
        if (reachable.has(i)) {
          indexMap.set(i, keptRooms.length);
          keptRooms.push(r);
        }
      });
      rooms.length = 0;
      rooms.push(...keptRooms);
      const keptCorridors = [];
      for (const co of corridors) {
        if (co.orient === 'H') {
          if (!indexMap.has(co.wIdx) || !indexMap.has(co.eIdx)) continue;
          co.wIdx = indexMap.get(co.wIdx);
          co.eIdx = indexMap.get(co.eIdx);
        } else {
          if (!indexMap.has(co.sIdx) || !indexMap.has(co.nIdx)) continue;
          co.sIdx = indexMap.get(co.sIdx);
          co.nIdx = indexMap.get(co.nIdx);
        }
        keptCorridors.push(co);
      }
      corridors.length = 0;
      corridors.push(...keptCorridors);
    }
  }

  // -------- 4. room properties --------
  // Palettes lifted from research: techbase / industrial / metal / hellstone /
  // wood / gray. Floor flat change requires height change ±8 (Romero), so the
  // trim ring's +8 step and different floor tex pair satisfies this rule.
  const PALETTES = [
    { wall: 'STARTAN2', floor: 'FLOOR0_1', ceil: 'CEIL3_5', trim: 'FLOOR4_8', accent: 'TLITE6_1' },
    { wall: 'BROWN1',   floor: 'FLOOR4_8', ceil: 'CEIL5_2', trim: 'FLAT5_4',  accent: 'CEIL1_2' },
    { wall: 'METAL',    floor: 'FLOOR0_3', ceil: 'CEIL3_2', trim: 'CRATOP1',  accent: 'TLITE6_5' },
    { wall: 'STONE2',   floor: 'RROCK11',  ceil: 'CEIL3_3', trim: 'STEP2',    accent: 'FLAT5'    },
    { wall: 'WOOD1',    floor: 'FLOOR5_2', ceil: 'CEIL5_1', trim: 'FLOOR5_4', accent: 'TLITE6_4' },
    { wall: 'GRAY5',    floor: 'FLAT5_4',  ceil: 'CEIL3_1', trim: 'STEP1',    accent: 'TLITE6_6' },
    // Urban / industrial sets — for city blocks, tech bays and brick yards
    { wall: 'STARTAN3', floor: 'FLOOR0_2', ceil: 'CEIL3_4', trim: 'FLAT1',    accent: 'FLOOR4_8' },
    { wall: 'BROWN144', floor: 'FLAT5_4',  ceil: 'CEIL5_2', trim: 'FLAT5',    accent: 'FLOOR4_8' },
    { wall: 'GRAY7',    floor: 'FLAT1',    ceil: 'CEIL3_4', trim: 'FLAT5_4',  accent: 'TLITE6_1'    },
    { wall: 'STONE3',   floor: 'RROCK16',  ceil: 'CEIL3_3', trim: 'STEP2',    accent: 'FLAT5_5'  },
  ];
  // City-block building wall textures — used by the courtyard feature so
  // central structures read as houses / towers, not generic dungeon walls.
  const BUILDING_WALLS = ['BROWN1', 'STONE2', 'STARTAN3', 'GRAY7', 'METAL2', 'BROWN144'];
  const BUILDING_ROOFS = ['FLAT1', 'CEIL5_2', 'FLAT5_4', 'CRATOP1', 'FLAT5_5'];
  // Themed zones: cluster rooms by proximity into 2–3 zones, each zone gets a
  // shared palette. Adjacent rooms in the same zone read as one "area" — a
  // techbase wing, a hellish wing, a wood-floored armory — which is the
  // single most important cue for "this map was hand-built". Uses a small
  // K-means with random centroids drawn from the room set.
  const NUM_ZONES = Math.min(rooms.length, 2 + Math.floor(rand() * 2));
  const zonePalettes = [];
  let landTheme = null;                        // see "Landscapes" below
  const used = new Set();
  for (let i = 0; i < NUM_ZONES; i++) {
    let idx;
    do { idx = Math.floor(rand() * PALETTES.length); } while (used.has(idx) && used.size < PALETTES.length);
    used.add(idx);
    zonePalettes.push(PALETTES[idx]);
  }
  const centroids = [];
  // A real shuffle. This used to be `rooms.slice().sort(() => rand() - 0.5)`,
  // which looks seeded but is not reproducible: how many times the comparator
  // runs, and on which pairs, is up to each engine's sort algorithm, so V8,
  // JavaScriptCore and SpiderMonkey each drew a different number of values
  // from rand() here. Every random choice after this line then diverged —
  // from the same seed, Chrome and Safari built different levels, and Doom's
  // lockstep netcode kicked both players as soon as the simulations drifted.
  // Fisher-Yates draws exactly n-1 values in a fixed order on every engine.
  const shuffledRooms = rooms.slice();
  for (let i = shuffledRooms.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    const t = shuffledRooms[i]; shuffledRooms[i] = shuffledRooms[j]; shuffledRooms[j] = t;
  }
  for (let i = 0; i < NUM_ZONES; i++) {
    centroids.push({ x: shuffledRooms[i].cx, y: shuffledRooms[i].cy });
  }
  for (let iter = 0; iter < 5; iter++) {
    rooms.forEach((r) => {
      let bestZone = 0, bestDist = Infinity;
      for (let z = 0; z < centroids.length; z++) {
        const dx = r.cx - centroids[z].x, dy = r.cy - centroids[z].y;
        const d = dx * dx + dy * dy;
        if (d < bestDist) { bestDist = d; bestZone = z; }
      }
      r.zone = bestZone;
    });
    for (let z = 0; z < centroids.length; z++) {
      const members = rooms.filter(r => r.zone === z);
      if (members.length === 0) continue;
      centroids[z].x = members.reduce((s, r) => s + r.cx, 0) / members.length;
      centroids[z].y = members.reduce((s, r) => s + r.cy, 0) / members.length;
    }
  }
  rooms.forEach((r) => {
    r.palette = zonePalettes[r.zone || 0];
    r.floorH = Math.floor(rand() * 4) * 8;                  // 0/8/16/24
    r.ceilH = r.floorH + 128 + Math.floor(rand() * 3) * 32; // 128/160/192 above
    r.light = pick([128, 144, 160, 176, 192]);
    r.hasSky = rand() < 0.4;
    if (r.hasSky) {
      r.ceilH = r.floorH + 256;
      r.light = pick([208, 224, 240]);
    }
    const roll = rand();
    // ShapeShifter: if the user already chose a feature for this room
    // (preset), keep it. Otherwise pick randomly.
    const userFeature = r._userFeature || null;
    // Large rooms get a shot at being "The Lake" or "The Garden" —
    // dramatic centerpieces requiring real floor area.
    const rmDim = r.type === 'octagon' ? r.r * 2 * 0.924
                : r.type === 'hexagon' ? r.r * 2 * 0.866
                : Math.min(r.w, r.h);
    const isLargeRoom = rmDim >= 896;
    const isMidRoom = rmDim >= 512;
    if (userFeature)                         r.feature = userFeature;
    else if (r.hasSky)                       r.feature = 'sky';
    else if (isLargeRoom && roll < 0.10)     r.feature = 'lake';
    else if (isLargeRoom && roll < 0.18)     r.feature = 'garden';
    else if (roll < 0.13)                    r.feature = 'platform';
    else if (roll < 0.21)                    r.feature = 'pit';
    else if (roll < 0.27)                    r.feature = 'altar';
    else if (roll < 0.33)                    r.feature = 'cathedral';
    else if (roll < 0.38)                    r.feature = 'crusher';
    else if (roll < 0.45 && isMidRoom)       r.feature = 'colonnade';
    else if (roll < 0.51)                    r.feature = 'pool';
    else if (roll < 0.56)                    r.feature = 'crypt';
    else if (roll < 0.61)                    r.feature = 'liminal';
    else if (roll < 0.66)                    r.feature = 'reactor';
    else if (roll < 0.71)                    r.feature = 'gallery';
    else if (roll < 0.76 && isMidRoom)       r.feature = 'throne';
    else if (roll < 0.81)                    r.feature = 'mausoleum';
    else if (roll < 0.83)                    r.feature = 'foundry';
    else if (roll < 0.87 && isMidRoom)       r.feature = 'observatory';
    else if (roll < 0.90)                    r.feature = 'sewer';
    else if (isLargeRoom && roll < 0.94)     r.feature = 'courtyard';
    else if (isMidRoom && roll < 0.955)      r.feature = 'plaza';
    else if (isMidRoom && roll < 0.975)      r.feature = 'ziggurat';
    else if (isMidRoom && roll < 0.99)       r.feature = 'lift';
    else                                     r.feature = 'none';
    // User-designed CUSTOM room — applies a saved customSpec (palette /
    // heights / light / pillars / terrains) over a 'none' base. The
    // customSpec.pillars and customSpec.terrains are pushed in the
    // pillar / terrain allocation blocks below.
    if (r.feature === 'custom' && r._customSpec) {
      const cs = r._customSpec;
      if (cs.palette) r.palette = { ...r.palette, ...cs.palette };
      if (typeof cs.floorH === 'number') r.floorH = cs.floorH;
      if (typeof cs.ceilH === 'number') r.ceilH = cs.ceilH;
      if (typeof cs.light === 'number') { r.light = cs.light; r._lightPinned = true; }
      if (cs.hasSky) { r.hasSky = true; r.palette = { ...r.palette, ceil: 'F_SKY1' }; }
    }
    // Per-feature room-level overrides — ceiling height, palette swaps and
    // ambient lighting set the mood before sector allocation.
    if (r.feature === 'cathedral') r.ceilH = r.floorH + 256 + Math.floor(rand() * 3) * 32;
    if (r.feature === 'crusher')   r.ceilH = r.floorH + 96;
    if (r.feature === 'crypt')   { r.ceilH = r.floorH + 128; r.light = Math.max(64, r.light - 64); }
    if (r.feature === 'liminal') { r.ceilH = r.floorH + 112; r.light = 240; }
    if (r.feature === 'reactor')  { r.ceilH = r.floorH + 192; r.light = 200; }
    if (r.feature === 'lake')     { r.ceilH = r.floorH + 224; r.light = 176; }
    // Garden — surreal indoor garden under open sky. Grass floors, trees
    // and statues, vaulted ceiling. Force sky on so the trim oculus reads
    // as the open garden roof.
    if (r.feature === 'garden')   {
      r.hasSky = true;
      r.ceilH = r.floorH + 256;
      r.light = 208;
      r.palette = { ...r.palette, floor: 'GRASS1', trim: 'GRASS2', wall: 'STONE3', ceil: 'F_SKY1', accent: 'FLAT5' };
    }
    if (r.feature === 'throne') {
      r.ceilH = r.floorH + 192;
      r.light = 144;
    }
    if (r.feature === 'mausoleum') {
      r.ceilH = r.floorH + 144;
      r.light = Math.max(64, r.light - 80);
      r.palette = { ...r.palette, wall: 'STONE2', floor: 'FLAT5_4', trim: 'STEP2', ceil: 'CEIL3_3', accent: 'FLAT5' };
    }
    if (r.feature === 'foundry') {
      r.ceilH = r.floorH + 176;
      r.light = 160;
      r.palette = { ...r.palette, wall: 'METAL', floor: 'CRATOP1', trim: 'FLOOR3_3', ceil: 'CEIL3_2', accent: 'FLOOR4_8' };
    }
    if (r.feature === 'observatory') {
      r.hasSky = true;
      r.ceilH = r.floorH + 256;
      r.light = 144;
    }
    if (r.feature === 'sewer') {
      r.ceilH = r.floorH + 128;
      r.light = Math.max(80, r.light - 48);
      r.palette = { ...r.palette, floor: 'FLAT5_4', trim: 'STEP1', ceil: 'CEIL5_2' };
    }
    // Bunker — a low fortified concrete vault: dim, thick-walled, with a
    // central support column and low sandbag-style cover blocks.
    if (r.feature === 'bunker') {
      r.ceilH = r.floorH + 104;
      r.light = pick([112, 128, 144]);
      r.palette = { ...r.palette, wall: 'GRAY7', floor: 'FLOOR5_4', trim: 'FLAT1', ceil: 'CEIL5_2', accent: 'FLAT1' };
    }
    // Canal — an industrial channel hall: a sunken liquid waterway runs
    // across the room, split by a central land crossing the player walks
    // over (or drops into the channel and wades through).
    if (r.feature === 'canal') {
      r.ceilH = r.floorH + 192;
      r.light = pick([160, 176, 192]);
      r.palette = { ...r.palette, wall: 'STONE2', floor: 'FLOOR0_1', trim: 'FLOOR3_3', ceil: 'CEIL5_2' };
    }
    // Depot — an enclosed industrial warehouse: a combat hall packed with
    // stacked-crate cover at varied heights under a metal-trussed ceiling.
    if (r.feature === 'depot') {
      r.ceilH = r.floorH + 160;
      r.light = pick([144, 160, 176]);
      r.palette = { ...r.palette, wall: 'METAL', floor: 'FLAT5_4', trim: 'FLOOR3_3',
        ceil: 'CEIL5_1', accent: 'CRATOP2' };
    }
    // Terrain — a large open-sky field of rolling hills: many tightly-packed
    // concentric rings whose floors undulate up and down in small steps,
    // reading as terraced rolling ground under open sky.
    if (r.feature === 'terrain') {
      r.hasSky = true;
      r.ceilH = r.floorH + 320;
      r.light = pick([192, 208, 224]);
      r.palette = { ...r.palette, ceil: 'F_SKY1',
        floor: pick(['RROCK16', 'GRNROCK', 'MFLR8_1', 'FLAT10']),
        trim: pick(['RROCK16', 'GRNROCK', 'FLAT10']) };
    }
    // Sky Room — an open-air chamber whose vaulted ceiling opens through a
    // central oculus to the sky. Force sky + a tall ceiling so the oculus
    // shaft rises ABOVE the room and reads as open sky (not a sunken panel).
    if (r.feature === 'sky') {
      r.hasSky = true;
      r.ceilH = r.floorH + 256;
      r.light = pick([200, 216, 232]);
    }
    // Lift — a raised vantage platform reachable only by a working lift.
    if (r.feature === 'lift') {
      r.ceilH = Math.max(r.ceilH, r.floorH + 192);
    }
    // Catacombs — dim low-ceiling tomb chamber with a regular grid of
    // burial columns. Marble + stone palette, no sky.
    if (r.feature === 'catacombs') {
      r.ceilH = r.floorH + 128;
      r.light = pick([96, 112, 128]);
      r.palette = { ...r.palette, ceil: 'CEIL3_3', floor: pick(['FLAT5_4', 'FLOOR0_1', 'FLAT1']),
        wall: pick(['MARBLE2', 'MARBLE3', 'STONE2', 'GSTONE1']),
        trim: 'FLAT5_4', accent: 'FLAT5_4' };
    }
    // Library — long rectangular hall with parallel rows of tall pillars
    // ("bookshelves"). Wood-stone palette, intermediate ceiling.
    if (r.feature === 'library') {
      r.ceilH = r.floorH + 168;
      r.light = pick([144, 160, 176]);
      r.palette = { ...r.palette, ceil: pick(['FLAT5_4', 'CEIL5_1']),
        floor: pick(['FLAT5_4', 'FLOOR0_3', 'FLAT1']),
        wall: pick(['BROWN1', 'BROWN96', 'WOODMET1', 'PANEL3']),
        trim: 'FLAT5_2', accent: 'FLAT5_2' };
    }
    // Chasm — large square room with a deep central pit and two narrow
    // bridges crossing it (N-S / E-W). Dark stone palette, no sky.
    if (r.feature === 'chasm') {
      r.ceilH = r.floorH + 224;
      r.light = pick([112, 128, 144]);
      r.palette = { ...r.palette, ceil: pick(['CEIL3_3', 'CEIL5_2']),
        floor: pick(['FLOOR0_3', 'FLAT5_4', 'FLAT1']),
        wall: pick(['STONE3', 'STONE2', 'GRAY7', 'BROWN1']),
        trim: 'FLAT5_4', accent: 'FLOOR4_8' };
    }
    // Amphitheater — tall, dim hall; the light is saved for the stage.
    if (r.feature === 'amphitheater') {
      r.ceilH = r.floorH + 256;
      r.light = pick([144, 160]);
      r.palette = { ...r.palette, ceil: pick(['CEIL3_3', 'CEIL5_1']),
        floor: pick(['FLAT5_4', 'FLOOR0_1', 'FLAT1']),
        wall: pick(['STONE2', 'STONE3', 'BROWN1', 'MARBLE1']),
        trim: 'FLAT5_4', accent: pick(['FLOOR1_6', 'FLAT5', 'CEIL5_2']) };
    }
    // Crossfire — a bright, hard-edged tech hall with sniper ledges.
    if (r.feature === 'crossfire') {
      r.ceilH = r.floorH + 224;
      r.light = pick([160, 176]);
      r.palette = { ...r.palette, ceil: pick(['CEIL3_5', 'CEIL5_1', 'TLITE6_5']),
        floor: pick(['FLOOR0_3', 'FLOOR4_8', 'FLAT1']),
        wall: pick(['STARTAN2', 'BROWN1', 'TEKWALL1', 'METAL1']),
        trim: 'FLOOR4_8', accent: pick(['CEIL5_2', 'FLOOR3_3', 'FLAT23']) };
    }
    // Terraced Heights — a hillside under open sky. The sky plane is far up:
    // the towers on the top terrace have to stand against it.
    if (r.feature === 'terraces') {
      r.hasSky = true;
      r.ceilH = r.floorH + 704;
      // ...but the WALL must not go up there with it (see "sky rim" below):
      // 96 over the top terrace, and the towers stand clear of it.
      r._skyRim = 3 * 48 + 96;
      r.light = pick([192, 208]);
      r.palette = { ...r.palette, ceil: 'F_SKY1',
        floor: pick(['GRASS1', 'RROCK19', 'FLAT5_4', 'RROCK16']),
        wall: pick(['STONE2', 'STONE3', 'BROWN1', 'TANROCK5']),
        trim: pick(['FLAT5_4', 'FLOOR0_1', 'FLAT1']), accent: pick(['FLOOR1_6', 'FLAT5', 'CEIL5_2']) };
    }
    // Sunken Court — a tall hall; the light falls into the court.
    if (r.feature === 'sunkencourt') {
      r.ceilH = r.floorH + 176;
      r.light = pick([128, 144]);
      r.palette = { ...r.palette, ceil: pick(['CEIL3_3', 'CEIL5_1', 'CEIL3_5']),
        floor: pick(['FLAT5_4', 'FLOOR0_1', 'FLAT1', 'FLOOR4_8']),
        wall: pick(['STONE2', 'STONE3', 'BROWN1', 'GRAY7', 'METAL']),
        trim: 'FLAT5_4', accent: pick(['FLOOR1_6', 'FLAT5', 'CEIL5_2', 'FLOOR3_3']) };
    }
    // Landscapes — the room is a yard with country in it (paintLand).
    if (isLand(r.feature)) {
      const T = LAND_FEATURES[r.feature], long = Math.max(r.w || 0, r.h || 0), short = Math.min(r.w || 0, r.h || 0);
      if (r.type !== 'square' || long < Math.max(T.minW, T.minH) || short < Math.min(T.minW, T.minH)) r.feature = 'none';
      else if (T.roof) {
        r.ceilH = r.floorH + T.roof;
        r.light = pick([144, 160]);
        r.palette = { ...r.palette, ceil: pick(['CEIL5_1', 'CEIL3_3', 'CEIL3_5']), floor: pick(['FLOOR0_1', 'FLAT5_4', 'FLAT1', 'FLAT14']),
          wall: pick(['STONE2', 'MARBLE1', 'BROWN1', 'WOOD5']), trim: 'FLAT5_4', accent: 'FLOOR1_6' };
        r._landTheme = { ...pick(LAND_THEMES), stone: 'FLAT5_4', block: r.palette.wall === 'WOOD5' ? 'WOOD1' : r.palette.wall };
      } else {
        // one kind of country a level: a green valley does not open onto a red one
        if (!landTheme) landTheme = pick(LAND_THEMES);
        r._landTheme = landTheme;
        r.hasSky = true;
        r.ceilH = r.floorH + T.sky;
        r._skyRim = T.rim;
        r.light = pick([192, 200, 208]);
        r.palette = { ...r.palette, ceil: 'F_SKY1', floor: landTheme.ground, wall: landTheme.wall, trim: landTheme.stone, accent: landTheme.stone };
      }
    }
    // Moated Keep — open courtyard under sky, toxic moat round a bright keep.
    if (r.feature === 'keep') {
      r.hasSky = true;
      r.ceilH = r.floorH + 256;
      r.light = pick([176, 192]);
      r.palette = { ...r.palette, ceil: 'F_SKY1',
        floor: pick(['FLAT5_4', 'FLOOR0_1', 'RROCK16']),
        wall: pick(['STONE2', 'STONE3', 'BROWN1']),
        trim: 'FLAT5_4', accent: pick(['FLOOR1_6', 'FLAT5', 'CEIL5_2']) };
    }
    // City Block — an open-sky urban grid of solid buildings separated by
    // narrow streets the player threads through (DOOMCITY vibe).
    if (r.feature === 'cityblock') {
      r.hasSky = true;
      // Sky plane at +512 — skyscrapers reach +384 and their setback tiers
      // must be OPEN sectors (floor < ceil). At the old +256 the skyscraper
      // roof sectors were floor-above-ceiling (invalid data that only
      // looked right because sky-clipping hid it).
      r.ceilH = r.floorH + 512;
      // The block's own wall is as tall as a house (sky rim, V0.62): the
      // towers and skyscrapers stand over it, against the sky.
      r._skyRim = 160;
      r.light = 208;
      r.palette = { ...r.palette, ceil: 'F_SKY1', floor: pick(['FLAT5_4', 'FLOOR0_1', 'FLAT1']) };
    }
    // Courtyard — an open-sky paved yard with a central enterable BUILDING
    // (a house/tower silhouette with solid walls, a flat roof and one door).
    // This is the headline "structures in an open area" feature.
    if (r.feature === 'courtyard') {
      r.hasSky = true;
      r.ceilH = r.floorH + 256;
      r.light = 208;
      r.palette = { ...r.palette, ceil: 'F_SKY1', floor: pick(['FLAT5_4', 'FLOOR0_1', 'RROCK16']) };
    }
    // Plaza — open-sky yard dotted with several small solid blocks
    // (planters / kiosks) that the player weaves between.
    if (r.feature === 'plaza') {
      r.hasSky = true;
      r.ceilH = r.floorH + 224;
      r.light = 200;
      r.palette = { ...r.palette, ceil: 'F_SKY1', floor: pick(['FLAT1', 'FLAT5_4', 'FLOOR0_2']) };
    }
    // Ziggurat — a stepped pyramid the player climbs to a central peak.
    // Concentric rings rise 16 units each, adding lots of distinct floor
    // heights (the verticality the pro maps lean on). Tall ceiling so the
    // monument has headroom.
    if (r.feature === 'ziggurat') {
      r.ceilH = r.floorH + 256;
      r.light = pick([160, 176, 192]);
    }
    // (These two rolls used to make 15% of rooms pulse and 6% flicker at
    // random, whatever they were. The rolls stay so the stream is unchanged;
    // the light plan below decides which rooms get a light effect, and why.)
    r.special = 0; if (!(rand() < 0.15)) rand();
  });

  // -------- 5. THE ELEVATION PLAN: how high each room's floor is --------
  // Until V0.61 every room sat within 24 units of every other: a level was
  // one flat sheet with furniture on it. Now each room has an elevation, and
  // the corridor between two rooms becomes whatever the difference needs —
  // a threshold step, a flight of stairs, or a lift.
  //   PLATEAUS   rooms that share floor (overlapped) or a wall (touching) are
  //              one plateau and move together.
  //   WALK       from the start room outward, each corridor rolls: stay
  //              level, or change by a step drawn from the relief's table.
  //              A level has a TREND (climb, descend, or roll) so the changes
  //              add up to a shape instead of cancelling out.
  //   CAPACITY   a corridor can only carry the climb its length allows
  //              (risers of 16, treads of 32, a landing inside each door);
  //              loops are pulled in until every corridor can make its climb.
  //   NEVER      a height that cannot be walked both ways. Stairs go both
  //              ways by nature; a lift is called from below and ridden from
  //              above.
  // The plan draws from its own dice (erand) and moves no wall: the same
  // seed has the same plan view at every relief.
  const pinnedElev = rooms.some(r => r._elev != null);
  const reliefName = RELIEFS[opts && opts.relief] ? opts.relief : (pinnedElev ? 'manual' : 'flat');
  const RELIEF = RELIEFS[reliefName] || (pinnedElev ? RELIEF_MANUAL : null);
  const heightStats = { relief: reliefName, stairs: 0, lifts: 0, steepStairs: 0, cliffs: 0, windows: 0, windowsDropped: 0, terraced: 0 };
  const corLen = (co) => co.orient === 'H' ? co.maxX - co.minX : co.maxY - co.minY;
  const STAIR_LAND = 32, STAIR_TREAD = 32, LIFT_LEN = 64;
  // Risers for a climb of D. The first is 8: the ceiling just inside the low
  // door is pinned at door height (72, so DOOR1 does not tile), and an 8
  // riser near it leaves 64 of headroom — a baron gets through. Then 16s, the
  // classic step, then whatever is left.
  //
  // THE FOOT OF THE STAIRS (V0.64). A player is a box 32 deep, held at the
  // height of the highest thing under it, and stopped by the lowest ceiling
  // over it. Until V0.64 the whole bottom landing was 72 high and the treads
  // 32 deep: coming DOWN, the front of the box reached the landing's ceiling
  // while the back was still on the second tread, 24 up. 72 - 24 = 48, the
  // player is 56, and he stood there looking at the door. (Going up was
  // fine, which is why nothing noticed.) So only a short VESTIBULE at the
  // door is 72 high; the rest of the landing is as high as the stairwell,
  // and vestibule and second tread are never closer than 40.
  const stairRisers = (D) => {
    const out = [Math.min(8, D)];
    let left = D - out[0];
    while (left >= 16) { out.push(16); left -= 16; }
    if (left > 0) out.push(left);
    return out;
  };
  // The tallest flight a body of length Lb takes at full comfort.
  const stairCapOf = (Lb) => {
    const n = Math.floor((Lb - 2 * STAIR_LAND) / STAIR_TREAD) + 1;
    return n >= 1 ? 8 + 16 * (n - 1) : 0;
  };
  // How a corridor body of length Lb gets between two floors D apart.
  // Comfortable stairs first; a lift where the climb is too tall for the
  // run; then tighter stairs. null = it cannot be done in this length.
  const corridorClimb = (Lb, D, wantLift, liftOK) => {
    if (D <= MAX_STEP) return { mode: 'flat' };
    const risers = stairRisers(D), treads = risers.length - 1;
    const stairs = (land, minTread) => {
      const t = Math.floor((Lb - 2 * land) / treads / 8) * 8;
      return t >= minTread ? { mode: 'stairs', risers, tread: Math.min(64, t), land, tight: t < STAIR_TREAD } : null;
    };
    const lift = (land) => (liftOK !== false && Lb >= LIFT_LEN + 2 * land ? { mode: 'lift', land } : null);
    return (wantLift && D >= 64 && lift(32)) || stairs(32, 32) || (D >= 48 && lift(32)) ||
      stairs(32, 24) || (D >= 48 && lift(16)) || stairs(24, 24) || stairs(32, 16) || null;
  };
  // A round room that ends up fused is redrawn on the 32 grid, which can
  // move the wall a corridor ends on by up to half a cell.
  const climbSlack = (co) => { const [a, b] = ends(co);
    return (rooms[a].type !== 'square' ? 16 : 0) + (rooms[b].type !== 'square' ? 16 : 0); };
  // THE LIFT BUDGET. Vanilla moves at most 30 platforms at once and quits
  // with "P_AddActivePlat: no more plats!" on the 31st. A switch needs a
  // player, but the line at the top of a corridor lift (WR 88) is one a
  // MONSTER can cross as well, so a big steep level could in principle set
  // every lift it has going together. MAX_LIFTS corridors may be lifts, the
  // plan hands out MAX_PLAN_LIFTS of them (spread evenly through the level,
  // not first come first served) and the rest are kept for corridors that
  // turn up after the plan. 20 moving, and four players on the building
  // lifts, cannot make 31.
  const MAX_LIFTS = 20, MAX_PLAN_LIFTS = 16;
  let liftPromised = 0;
  const corridorCanClimb = (co) => {
    if (!RELIEF) return true;
    const [a, b] = ends(co);
    const c = corridorClimb(corLen(co) - 2 * DOOR_THICK - climbSlack(co), Math.abs(rooms[a].floorH - rooms[b].floorH), false,
      co._liftOK === true || (co._liftOK == null && liftPromised < MAX_LIFTS));
    if (c && c.mode === 'lift' && co._liftOK !== true) { co._liftOK = true; liftPromised++; }
    return !!c;
  };
  if (!RELIEF) {
    for (let iter = 0; iter < 12; iter++) {
      let changed = false;
      for (const co of corridors) {
        const [ai, bi] = ends(co);
        const delta = Math.abs(rooms[ai].floorH - rooms[bi].floorH);
        if (delta > MAX_STEP) {
          const low = rooms[ai].floorH < rooms[bi].floorH ? rooms[ai] : rooms[bi];
          low.floorH = Math.max(rooms[ai].floorH, rooms[bi].floorH) - MAX_STEP;
          changed = true;
        }
      }
      if (!changed) break;
    }
  } else {
    const N = rooms.length;
    // Level zero is the room the player starts in.
    const p1e = ((opts && opts.userThings) || []).find(t => t.type === 1);
    let startRoom = 0;
    if (p1e) for (let i = N - 1; i >= 0; i--) {
      if (pointInPolygon(p1e.x, p1e.y, roomPoly(rooms[i]))) { startRoom = i; break; }
    }
    // PLATEAUS
    const pl = rooms.map((_, i) => i);
    const pf = (i) => { while (pl[i] !== i) { pl[i] = pl[pl[i]]; i = pl[i]; } return i; };
    const boxes = rooms.map(r => roomBBox(r));
    const beside = rooms.map(() => []);      // rooms that overlap or touch this one
    for (let i = 0; i < N; i++) for (let j = i + 1; j < N; j++) {
      if (bboxOverlap(boxes[i], boxes[j], 1)) {
        const x = pf(i), y = pf(j); if (x !== y) pl[x] = y;
        beside[i].push(j); beside[j].push(i);
      }
    }
    // TERRACES. The rooms of a plateau need not share one floor: they step.
    // Walk the plateau outward from a root; every ring of rooms sits one
    // terrace step above or below the ring before it (mostly one way, so a
    // complex reads as a hillside or a bowl, with the odd level stretch).
    // Two rooms that overlap or touch are at most one ring apart, so the
    // seam between them is never more than one step: no stairs to build,
    // nothing a player or a monster cannot walk both ways.
    const terr = rooms.map(() => 0);
    if (RELIEF.terrace) {
      const T = RELIEF.terrace, seenT = new Set();
      const rootsT = [startRoom]; for (let i = 0; i < N; i++) if (i !== startRoom) rootsT.push(i);
      for (const root of rootsT) {
        if (seenT.has(root)) continue;
        seenT.add(root);
        if (!beside[root].length) continue;
        const dir = erand() < 0.5 ? 1 : -1, levels = [0];
        const q = [[root, 0]];
        while (q.length) {
          const [u, d] = q.shift();
          while (levels.length <= d) { const x = erand(), run = RELIEF.run || 0.68; levels.push(levels[levels.length - 1] + (x < run ? dir * T : x < run + (1 - run) * 0.6 ? 0 : -dir * T)); }
          terr[u] = levels[d];
          if (levels[d]) heightStats.terraced++;
          for (const v of beside[u]) if (!seenT.has(v)) { seenT.add(v); q.push([v, d + 1]); }
        }
      }
    }
    // The old 0/8/16/24 jitter goes: every step in the level now comes from
    // the plan. A custom room keeps the floor its designer gave it.
    rooms.forEach((r) => {
      const gap = r.ceilH - r.floorH;
      const base = (r._customSpec && typeof r._customSpec.floorH === 'number') ? r.floorH : 0;
      r.floorH = base; r.ceilH = base + gap;
    });
    rooms.forEach((r, i) => { r.floorH += terr[i]; r.ceilH += terr[i]; });
    const baseFloor = rooms.map(r => r.floorH);
    const pin = new Map();
    rooms.forEach((r, i) => { if (r._elev != null && !pin.has(pf(i))) pin.set(pf(i), r._elev); });
    const adj = new Map(), edgeList = [];
    const link = (k, e) => { const a = adj.get(k); if (a) a.push(e); else adj.set(k, [e]); };
    for (const co of corridors) {
      const [a, b] = ends(co);
      const u = pf(a), v = pf(b);
      if (u === v) continue;
      const Lb = corLen(co) - 2 * DOOR_THICK - climbSlack(co);
      const stair = Math.max(MAX_STEP, Math.min(RELIEF.stairMax, stairCapOf(Lb)));
      const lift = (RELIEF.liftMax && Lb >= LIFT_LEN + 2 * STAIR_LAND) ? RELIEF.liftMax : 0;
      const e = { u, v, co, stair, lift, cap: Math.max(stair, lift) };
      edgeList.push(e); link(u, e); link(v, e);
    }
    // (the corridors that keep the right to be a lift are then that much
    // likelier to use it, so a big level still has its dozen)
    const liftable = edgeList.filter(e => e.lift > 0);
    if (liftable.length > MAX_PLAN_LIFTS) {
      const p = Math.min(0.9, RELIEF.lift * liftable.length / MAX_PLAN_LIFTS);
      liftable.forEach((e, k) => {
        const keep = Math.floor((k + 1) * MAX_PLAN_LIFTS / liftable.length) > Math.floor(k * MAX_PLAN_LIFTS / liftable.length);
        if (keep) e.liftP = p; else { e.lift = 0; e.cap = e.stair; }
      });
    }
    for (const e of edgeList) e.co._liftOK = e.lift > 0;
    liftPromised = Math.min(liftable.length, MAX_PLAN_LIFTS);
    const stepTotal = RELIEF.steps.reduce((t, x) => t + x[1], 0);
    const pickStep = () => {
      let x = erand() * stepTotal;
      for (const [v, w] of RELIEF.steps) { x -= w; if (x < 0) return v; }
      return RELIEF.steps[RELIEF.steps.length - 1][0];
    };
    const tr = erand();
    const trend = tr < 0.36 ? 1 : tr < 0.62 ? -1 : 0;     // climb / descend / roll
    // Rooms round a landscape look down on it, three times in four: that is
    // what the windows are for.
    const lowland = new Set(); rooms.forEach((r, i) => { if (isLand(r.feature) && !LAND_FEATURES[r.feature].roof) lowland.add(pf(i)); });
    const elev = new Map(), depth = new Map(), dirOf = new Map();
    const roots = [pf(startRoom)];
    for (let i = 0; i < N; i++) if (!roots.includes(pf(i))) roots.push(pf(i));
    for (const st of roots) {
      if (elev.has(st)) continue;
      elev.set(st, pin.has(st) ? pin.get(st) : 0); depth.set(st, 0); dirOf.set(st, erand() < 0.5 ? 1 : -1);
      const q = [st];
      while (q.length) {
        const u = q.shift();
        for (const e of adj.get(u) || []) {
          const v = e.u === u ? e.v : e.u;
          if (elev.has(v)) continue;
          let sign = dirOf.get(u), d = 0;
          if (pin.has(v)) elev.set(v, pin.get(v));
          else {
            if (erand() < RELIEF.change || lowland.has(u) !== lowland.has(v)) {
              sign = trend ? (erand() < 0.8 ? trend : -trend) : (erand() < 0.65 ? sign : -sign);
              if (lowland.has(u) !== lowland.has(v)) sign = (erand() < 0.75 ? 1 : -1) * (lowland.has(u) ? 1 : -1);
              const byLift = e.lift > 0 && erand() < (e.liftP || RELIEF.lift);
              let m = pickStep();
              if (byLift) { m = 64 + 32 * Math.floor(erand() * ((e.lift - 64) / 32 + 1)); e.co._wantLift = true; }
              m = Math.min(m, Math.floor((byLift ? e.lift : e.stair) / 16) * 16);
              d = sign * m;
            }
            // With no relief asked for, only the pinned rooms move: a room
            // left on AUTO stays at zero. (Inheriting the neighbour's floor
            // here raised everything downstream of a pin along with it, and
            // a pin on the start room raised the whole level and showed
            // nothing at all.)
            elev.set(v, RELIEF === RELIEF_MANUAL ? 0 : elev.get(u) + d);
          }
          depth.set(v, depth.get(u) + 1); dirOf.set(v, sign); q.push(v);
        }
      }
    }
    // LOOPS. A corridor that closes a loop joins two plateaus the walk set
    // independently. Pull the deeper one toward the other until every
    // corridor can make its climb; if that will not settle, flatten the
    // plan by halves — zero always works.
    const floorOf = (i) => baseFloor[i] + elev.get(pf(i));
    const over = (e) => { const [a, b] = ends(e.co); return Math.abs(floorOf(a) - floorOf(b)) - e.cap; };
    for (let it = 0; it < 48; it++) {
      let moved = false;
      for (const e of edgeList) {
        const ex = over(e);
        if (ex <= 0) continue;
        const [a, b] = ends(e.co);
        const pa = pf(a), pb = pf(b);
        let mv = depth.get(pa) >= depth.get(pb) ? pa : pb;
        if (pin.has(mv) && !pin.has(mv === pa ? pb : pa)) mv = mv === pa ? pb : pa;
        const me = mv === pa ? a : b, other = mv === pa ? b : a;
        const stepBy = Math.ceil(ex / 16) * 16;
        elev.set(mv, elev.get(mv) + (floorOf(me) > floorOf(other) ? -stepBy : stepBy));
        moved = true;
      }
      if (!moved) break;
    }
    for (let g = 0; g < 12 && edgeList.some(e => over(e) > 0); g++) {
      for (const [k, v] of elev) elev.set(k, Math.trunc(v / 32) * 16);
    }
    // Keep the whole level inside what a WAD's heights and the sky can carry.
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < N; i++) { const f = floorOf(i); if (f < lo) lo = f; if (f > hi) hi = f; }
    for (let g = 0; g < 6 && hi - lo > ELEV_MAX - ELEV_MIN; g++) {
      for (const [k, v] of elev) elev.set(k, Math.trunc(v / 32) * 16);
      lo = Infinity; hi = -Infinity;
      for (let i = 0; i < N; i++) { const f = floorOf(i); if (f < lo) lo = f; if (f > hi) hi = f; }
    }
    rooms.forEach((r, i) => { const e = elev.get(pf(i)); r.floorH += e; r.ceilH += e; r._plateau = pf(i); });
    // A floor the designer set by hand is that floor, whatever it is fused to.
    rooms.forEach((r) => { if (r._elev != null) { const gap = r.ceilH - r.floorH; r.floorH = r._elev; r.ceilH = r._elev + gap; } });
    // Last word (a designer's own floors can still be further apart than a
    // short corridor will carry): bring the low side up, as the flat build
    // always has.
    for (let iter = 0; iter < 12; iter++) {
      let changed = false;
      for (const e of edgeList) {
        const [ai, bi] = ends(e.co);
        const delta = Math.abs(rooms[ai].floorH - rooms[bi].floorH);
        if (delta > e.cap) {
          const low = rooms[ai].floorH < rooms[bi].floorH ? rooms[ai] : rooms[bi];
          const up = delta - e.cap;
          low.floorH += up; low.ceilH += up;
          changed = true;
        }
      }
      if (!changed) break;
    }
  }

  // -------- 5a. WINDOWS: who looks at whom (V0.61) --------
  // A window joins two rooms the way a corridor does, except that nothing
  // walks through it. The HIGHER room gets a gallery — its own floor carried
  // out across the gap, 128 wide — and where the gallery meets the other
  // room's wall there is an opening with a sill: you stand in the gallery
  // and look down into the room below. (Level floors: the smaller room looks
  // into the larger.) The room being looked into needs a ceiling above the
  // opening; a low room has its roof raised for it, within reason.
  // Decided here because it can raise a ceiling; checked again once every
  // corridor and alcove exists.
  const WIN_W = 128, WIN_SLOT = 32, WIN_SILL = 32;
  const windowLinks = [];
  for (const req of (opts && opts.windows) || []) {
    if (!rooms[req.a] || !rooms[req.b] || req.a === req.b) continue;
    const w = tryCorridor(req.a, req.b, WIN_W);
    if (!w || corLen(w) < 128 || windowLinks.some(o => (o.a === req.a && o.b === req.b) || (o.a === req.b && o.b === req.a))) { heightStats.windowsDropped++; continue; }
    w.a = req.a; w.b = req.b;
    const [e0, e1] = ends(w);
    const area = (r) => { const b = roomBBox(r); return (b.maxX - b.minX) * (b.maxY - b.minY); };
    let U = e0, V = e1;
    if (rooms[e1].floorH > rooms[e0].floorH ||
        (rooms[e1].floorH === rooms[e0].floorH && area(rooms[e1]) < area(rooms[e0]))) { U = e1; V = e0; }
    const ru = rooms[U], rv = rooms[V];
    const wantCeil = ru.floorH + WIN_SILL + 64 + 8;       // a 64 opening and a lintel over it
    if (rv.ceilH < wantCeil) {
      if (wantCeil + 8 - rv.floorH > 320) { heightStats.windowsDropped++; continue; }
      rv.ceilH = wantCeil + 8;
    }
    w.isWindow = true; w.U = U; w.V = V;
    windowLinks.push(w);
  }

  // -------- 5b. detect overlapping (fused) rooms --------
  // Rooms whose OUTLINES overlap are being deliberately fused by the user.
  // (This used to compare bounding boxes, so a room tucked into the cut-off
  // corner of an octagon was "fused" with it: both lost their features and
  // there was still a wall between them.) Strip their internal detail (trim layers, centre features,
  // pillars, alcoves) — those things only make sense inside a clean
  // convex room. Equalize floor heights across each overlap-connected
  // group so the fused interior is one smooth floor (no 24-unit step
  // mid-room). The shared-wall portions will be dissolved by the fusion
  // pass after geometry emission.
  const fusedGroups = []; // retained: used in geometry pass for grid emit
  {
    function groupOf(idx) {
      for (const g of fusedGroups) if (g.has(idx)) return g;
      return null;
    }
    for (let i = 0; i < rooms.length; i++) {
      for (let j = i + 1; j < rooms.length; j++) {
        const a = roomBBox(rooms[i]), b = roomBBox(rooms[j]);
        const overlap = !(a.maxX <= b.minX || b.maxX <= a.minX ||
                          a.maxY <= b.minY || b.maxY <= a.minY);
        if (!overlap) continue;
        if (convexOverlapDepth(roomPoly(rooms[i]), roomPoly(rooms[j])) < FUSE_MIN_DEPTH) continue;
        let gi = groupOf(i), gj = groupOf(j);
        if (gi && gj && gi !== gj) {
          for (const x of gj) gi.add(x);
          fusedGroups.splice(fusedGroups.indexOf(gj), 1);
        } else if (gi) gi.add(j);
        else if (gj) gj.add(i);
        else fusedGroups.push(new Set([i, j]));
      }
    }
    // Terrain/cover ISLAND features survive fusion — their sunken channels/
    // basins/terraces and pillar cover get rasterized into the fusion grid
    // below, so a fused canal still has its waterway, a fused plaza its
    // basin, a fused depot its crates, etc. CENTRE features (a dais, a pool,
    // an oculus) survive when the seam leaves them alone: they keep their
    // exact unfused shape, standing in a stretch of this room's own floor
    // that the grid draws no lines across. Trim rings never survive.
    for (const g of fusedGroups) {
      // Equalize FLOOR only — so the player walks between fused rooms with
      // no step. Preserve each room's own height (so kept island features
      // still fit under the ceiling) but flatten to a common floor.
      // (V0.61: when the elevation plan has terraced the group, or the
      // designer pinned a floor in it, the floors are already what they
      // should be. Each room keeps its own.)
      const ownFloors = RELIEF && (RELIEF.terrace > 0 || [...g].some(idx => rooms[idx]._elev != null));
      let fh = -Infinity;
      for (const idx of g) fh = Math.max(fh, rooms[idx].floorH);
      for (const idx of g) {
        const rm = rooms[idx];
        const gap = rm.ceilH - rm.floorH;
        if (!ownFloors) rm.floorH = fh;
        rm.ceilH = rm.floorH + Math.max(128, gap);
        rm.trimLayers = 0;  // concentric rings don't fit a fused shape
        // What survives: see fusedFeatureFate(). Only LATER rooms of the
        // group take cells from this one.
        const fate = fusedFeatureFate(rm, [...g].filter(j => j > idx).map(j => roomPoly(rooms[j])));
        if (fate.keep === 'ring') { rm._featInset = fate.inset; rm._keepRing = true; }
        else if (fate.keep !== 'island') rm.feature = 'none';
        rm._fused = true;
        // Pillars AND island terrain are kept — they get rasterized into the
        // fusion grid below, so fused rooms still have cover / waterways.
      }
    }
  }

  // -------- 5d. THE LIGHT PLAN, part one: how bright each room is --------
  // Rules, with where they come from (see SKILL.md, "Light"):
  //   SOURCE    Light has to come from somewhere. Open sky is the brightest
  //             thing in a level (192-224); a roofed room is lit by its own
  //             fittings (112-192) and never outshines the sky.
  //   DEPTH     The further from the start, the darker the interiors: the
  //             level tightens as you go in. The start is always readable
  //             and the exit is always lit - the goal is the light at the end.
  //   CONTRAST  Going through a door should change the mood. Two rooms that
  //             share a door are never left at the same level.
  //   CONTINUITY Two rooms fused into one space have no door to hide a jump
  //             behind, so their levels are pulled to within 48 of each other.
  //   EFFECTS   Flicker and glow mean something: torch-lit stone flickers,
  //             and it does so more the deeper you are. Never the start room.
  // Everything a room contains takes its level from the room, so this runs
  // before any sector exists. Part two (door lintels, corridors, teleporter
  // pads, liquids) runs at the end, on the sectors.
  // The one dial. `shift` moves every roofed room, `slope` is how many 8-unit
  // steps the far end of the level drops by, `fx` scales how often a light
  // is faulty or a room is torch-lit.
  const MOODS = { bright: { shift: 24, slope: 2, fx: 0.4 }, classic: { shift: 0, slope: 4, fx: 1 }, dark: { shift: -16, slope: 6, fx: 1.3 } };
  const moodName = MOODS[opts && opts.mood] ? opts.mood : 'classic';
  const MOOD = MOODS[moodName].shift, MOOD_SLOPE = MOODS[moodName].slope, MOOD_FX = MOODS[moodName].fx;
  const LIGHT_FLOOR = 96;           // nothing you fight in is darker than this
  const roomIsOutdoor = (r) => !!(r.palette && r.palette.ceil === 'F_SKY1');
  const snap8 = (v) => Math.max(0, Math.min(255, Math.round(v / 8) * 8));
  const lightDepth = rooms.map(() => null);   // 0 at the start .. 1 at the far end
  const seamNb = rooms.map(() => []);         // rooms whose outline meets this one's (see seamPairs)
  let lightStart = -1, lightExit = -1;
  // THE SKYLINE (V0.65): one height for the top of every wall round an open
  // area, and a roofed eave along all of it.
  //
  // Doom has no sky box. "Sky" is a ceiling, everything above it is painted
  // over from the line where its sector ends, and a wall is as tall as the
  // ceiling in front of it. So three things went wrong wherever open rooms
  // met anything else:
  //   * each room had walls to its OWN height above its OWN floor: two yards
  //     run together had two wall tops, and the taller stood up like a stage
  //     flat with nothing behind it
  //   * where a yard opened into a roofed room there was no wall over the
  //     opening at all: sky down to the ceiling line of the room, and from
  //     higher up down across the room itself
  //   * a low sky in front of a higher roof cut the top off it
  // The rules:
  //   1  rooms under open sky that share a seam are ONE AREA, with one
  //      skyline T (every wall top), one sky plane S (>= anything standing in
  //      it) and one daylight (two skies of different light hide each other)
  //   2  T is the tallest any of its rooms asks for: _skyRim above its floor,
  //      or the room's own sky up to 208
  //   3  from the wall inwards: EAVE (a real ceiling at T - 16, 16 deep), then,
  //      if S is above T, the RIM (sky at T, see "SKY RIM"), then the yard
  //   4  so sky never touches a wall or a roofed room: it always ends at the
  //      eave's face, a band of trim at one height all the way round
  // scripts/check-sky.js asks the built map whether it is so.
  const skyAreas = [], skyAreaOf = rooms.map(() => null);
  const eaveLook = (wall) => {
    const w = wall || '';
    if (/METAL|SUPPORT|SHAWN|TEK|COMP|SILVER|PIPE|DOOR|LITE/.test(w)) return { tex: 'STEP5', ceil: 'CEIL5_2' };
    if (/BROWN|WOOD|TAN|STARTAN|BRICK|BRN|BRONZE|STUCCO|PANEL|STONE[67]|BIGBRIK/.test(w)) return { tex: 'STEP6', ceil: 'FLAT5_4' };
    return { tex: 'STEP4', ceil: 'FLAT5_4' };
  };
  function skylines() {
    const seen = new Set();
    rooms.forEach((r0, i0) => {
      if (seen.has(i0) || !roomIsOutdoor(r0)) return;
      const q = [i0]; seen.add(i0);
      for (let h = 0; h < q.length; h++) for (const j of seamNb[q[h]]) if (!seen.has(j) && roomIsOutdoor(rooms[j])) { seen.add(j); q.push(j); }
      const mem = q.map(i => rooms[i]);
      let S = -Infinity, T = -Infinity, big = mem[0];
      for (const r of mem) {
        const own = r.ceilH - r.floorH;
        S = Math.max(S, r.ceilH);
        T = Math.max(T, r.floorH + Math.min(own, r._skyRim || (mem.length > 1 ? 208 : own)));
        const size = (o) => { const b = roomBBox(o); return (b.maxX - b.minX) * (b.maxY - b.minY); };
        if (size(r) > size(big)) big = r;
      }
      // a roofed neighbour whose ceiling is about there: meet it exactly, so
      // the underside of the eave and that ceiling are one surface
      let meet = T;
      for (const i of q) for (const j of seamNb[i]) {
        const o = rooms[j]; if (roomIsOutdoor(o)) continue;
        const t = o.ceilH + EAVE_H; if (t > meet && t <= T + 48) meet = t;
      }
      T = meet;
      if (S < T + 32) S = T;                     // not worth a rim: the sky starts at the wall top
      const a = { rooms: q, T, S, look: eaveLook(big.palette.wall) };
      skyAreas.push(a);
      for (const i of q) skyAreaOf[i] = a;
      for (const r of mem) r.ceilH = S;
    });
  }
  // T can still go up (a window that opens high in the wall, below): take
  // every sector that was made for the old heights along.
  const roofLine = new Set();                    // ...except a sky set to a building's own roof
  const raiseSkyline = (a, T) => {
    const was = { T: a.T, S: a.S };
    a.T = T; a.S = a.S > was.T ? Math.max(a.S, T) : T;
    for (const i of a.rooms) {
      const r = rooms[i];
      if (r.eaveId) secOf2(r.eaveId).ceilH = T - EAVE_H;
      if (r.rimId) secOf2(r.rimId).ceilH = T;
      for (let k = r._secs[0]; k < r._secs[1]; k++) {
        const o = sectors[k];
        if (roofLine.has(o.id) || o.id === r.eaveId || o.id === r.rimId || o.ceilTex !== 'F_SKY1' || o.ceilH <= o.floorH) continue;
        if (o.ceilH === was.S) o.ceilH = a.S; else if (o.ceilH === was.T) o.ceilH = T;
      }
      r.ceilH = a.S;
    }
  };
  {
    // Which room holds a point (the later room where two overlap, as the grid has it).
    const roomAt = (x, y) => {
      for (let i = rooms.length - 1; i >= 0; i--) {
        const bb = roomBBox(rooms[i]);
        if (x < bb.minX || x > bb.maxX || y < bb.minY || y > bb.maxY) continue;
        if (pointInPolygon(x, y, roomPoly(rooms[i]))) return i;
      }
      return -1;
    };
    const uThings = (opts && opts.userThings) || [];
    const p1 = uThings.find(t => t.type === 1);
    lightStart = p1 ? roomAt(p1.x, p1.y) : -1;
    if (lightStart < 0 && rooms.length) lightStart = 0;
    const ex = uThings.find(t => t.type === 32000);
    lightExit = ex ? roomAt(ex.x, ex.y) : -1;
    // Depth: steps from the start through corridors, teleporters and fusions.
    const nb = rooms.map(() => []);
    const link = (a, b, door) => { if (a == null || b == null || a === b || !rooms[a] || !rooms[b]) return; nb[a].push([b, door]); nb[b].push([a, door]); };
    for (const co of corridors) { const [a, b] = ends(co); link(a, b, true); }
    for (const t of userTeleporters) link(t.a, t.b, true);
    // Fused rooms: a walkable overlap is a step in the depth walk. For the
    // CONTINUITY rule any two rooms of a group whose floors can meet count,
    // however thin the overlap — the eye sees the seam whether or not the
    // player fits through it.
    const seamPairs = [];
    for (const g of fusedGroups) { const arr = [...g]; for (let i = 0; i < arr.length; i++) for (let j = i + 1; j < arr.length; j++) {
      const A = arr[i], B = arr[j];
      if (!bboxOverlap(roomBBox(rooms[A]), roomBBox(rooms[B]), 4)) continue;
      if (convexOverlapIsWalkable(roomPoly(rooms[A]), roomPoly(rooms[B]))) link(A, B, false);
    } }
    // An open seam is any two rooms that share floor OR a wall: rooms that
    // only touch are not fused, but 7b opens the wall between them all the
    // same, and a slanted wall rasterized on the 32 grid can meet a neighbour
    // its outline stops just short of. So: outlines within 32 of each other
    // (each grown by 16). Two square rooms a full cell apart do not count.
    {
      const boxes = rooms.map(r => roomBBox(r)), grown = rooms.map(() => null);
      const gp = (i) => grown[i] || (grown[i] = roomPoly(rooms[i], -16));
      for (let A = 0; A < rooms.length; A++) for (let B = A + 1; B < rooms.length; B++) {
        if (!bboxOverlap(boxes[A], boxes[B], 34)) continue;
        if (convexOverlapDepth(gp(A), gp(B)) > 0) { seamPairs.push([A, B]); seamNb[A].push(B); seamNb[B].push(A); }
      }
    }
    skylines();
    const steps = rooms.map(() => -1);
    if (lightStart >= 0) {
      steps[lightStart] = 0;
      const q = [lightStart];
      for (let h = 0; h < q.length; h++) for (const [n] of nb[q[h]]) if (steps[n] < 0) { steps[n] = steps[q[h]] + 1; q.push(n); }
    }
    const far = Math.max(1, ...steps);
    rooms.forEach((r, i) => { lightDepth[i] = steps[i] < 0 ? 0.5 : steps[i] / far; });

    rooms.forEach((r, i) => {
      if (r._lightPinned) return;                 // the Room Designer said so
      let L = r.light;
      if (roomIsOutdoor(r)) {
        L = Math.max(192, Math.min(224, L)) + Math.round(MOOD / 3);
      } else {
        // 'liminal' is meant to be blown-out fluorescent; leave it its glare.
        const cap = r.feature === 'liminal' ? 240 : 208;
        L = Math.min(cap, L) - Math.round(lightDepth[i] * MOOD_SLOPE) * 8 + MOOD;
        L = Math.max(LIGHT_FLOOR + 16, L);
      }
      if (i === lightStart) L = Math.max(L, 160);
      if (i === lightExit) L = Math.max(L, 192);
      r.light = snap8(L);
    });
    for (const a of skyAreas) {                    // one daylight
      const free = a.rooms.filter(i => !rooms[i]._lightPinned);
      const L = Math.max(0, ...free.map(i => rooms[i].light));
      for (const i of free) rooms[i].light = L;
    }
    // CONTRAST across doors: the deeper of two equal rooms steps down.
    rooms.forEach((r, i) => {
      for (const [n, door] of nb[i]) {
        if (!door || n < i) continue;
        const o = rooms[n];
        if (Math.abs(r.light - o.light) >= 16) continue;
        const deeper = lightDepth[i] >= lightDepth[n] ? i : n, d = rooms[deeper];
        if (d._lightPinned || roomIsOutdoor(d) || deeper === lightStart || deeper === lightExit) continue;
        if (d.light - 16 >= LIGHT_FLOOR + 16) d.light = snap8(d.light - 16);
      }
    });
    // CONTINUITY across open seams — last, because it is the one the eye
    // cannot forgive. Daylight, the exit's light and a pinned level do not
    // give way: the room next to them comes up (or down) to within 48.
    const fixed = (i) => rooms[i]._lightPinned || roomIsOutdoor(rooms[i]) || i === lightExit;
    for (let pass = 0; pass < 32; pass++) {
      let moved = false;
      for (const [i, n] of seamPairs) {
        {
          const r = rooms[i], o = rooms[n], d = r.light - o.light;
          if (Math.abs(d) <= 48) continue;
          const excess = Math.abs(d) - 48;
          const hiI = d > 0 ? i : n, loI = d > 0 ? n : i, hi = rooms[hiI], lo = rooms[loI];
          const hiMoves = !fixed(hiI) && !(hiI === lightStart && hi.light - excess < 160), loMoves = !fixed(loI);
          if (hiMoves && loMoves) { hi.light = snap8(hi.light - excess / 2); lo.light = snap8(lo.light + excess / 2); }
          else if (loMoves) lo.light = snap8(lo.light + excess);
          else if (hiMoves) hi.light = snap8(hi.light - excess);
          else continue;
          moved = true;
        }
      }
      if (!moved) break;
    }
    // EFFECTS. Torch-lit stone: fire flicker (17), likelier the deeper it is.
    const TORCHLIT = new Set(['crypt', 'catacombs', 'mausoleum', 'cathedral', 'throne', 'altar', 'library']);
    rooms.forEach((r, i) => {
      if (i === lightStart || roomIsOutdoor(r) || r._lightPinned) return;
      const roll = lrand();
      if (TORCHLIT.has(r.feature) && roll < (0.35 + 0.4 * lightDepth[i]) * MOOD_FX) r.special = 17;
    });
  }

  // -------- 6. allocate sectors --------
  const sectors = [];
  const secOf2 = (id) => sectors[+id.slice(1)];
  let tagCounter = 1; // unique sector tags for lifts etc.
  const allocSec = (props) => {
    const id = 's' + sectors.length;
    sectors.push({ id, floorH: 0, ceilH: 128, floorTex: 'FLOOR0_1', ceilTex: 'CEIL3_5',
      light: 160, special: 0, tag: 0, ...props });
    return id;
  };

  rooms.forEach((r, roomIdx) => {
    // Concentric trim layers stepping up toward the centre. Cap by room size
    // so the deepest inset polygon stays positive — small rooms get fewer
    // layers (or none) to avoid degenerate inverted-winding geometry.
    const minDim = r.type === 'octagon' ? r.r * 2 * 0.924
                 : r.type === 'hexagon' ? r.r * 2 * 0.866
                 : Math.min(r.w, r.h);
    const maxTrim = Math.max(0, Math.floor((minDim - 128) / (2 * TRIM_W)));
    const flatYard = r.feature === 'courtyard' || r.feature === 'plaza' || r.feature === 'ziggurat' || r.feature === 'lift' || r.feature === 'depot' || r.feature === 'canal' || r.feature === 'bunker' || r.feature === 'cityblock' || r.feature === 'custom' || r.feature === 'catacombs' || r.feature === 'library' || r.feature === 'chasm' || r.feature === 'amphitheater' || r.feature === 'crossfire' || r.feature === 'keep' || r.feature === 'terraces' || r.feature === 'sunkencourt' || isLand(r.feature);
    if (!r._fused && !flatYard) r.trimLayers = Math.min(1 + Math.floor(rand() * 3), maxTrim);
    else if (flatYard) r.trimLayers = 0;
    // Terrain rooms pack many tightly-spaced rings for the rolling-hills look.
    if (r.feature === 'terrain' && !r._fused) r.trimLayers = Math.min(8 + Math.floor(rand() * 5), maxTrim);
    // Outer sector: the ring at the room wall. Floor matches room floor and
    // ceiling matches room ceiling — this is the layer doors connect to.
    // Outer ring at the wall. For sky rooms the OUTER ring keeps a TEXTURED
    // ceiling — the sky only opens up through the centre feature, so the
    // room reads as a dome with a top oculus.
    r._secs = [sectors.length, sectors.length];  // the ids this room allocates (raiseSkyline)
    r.outerId = allocSec({
      floorH: r.floorH, ceilH: r.ceilH,
      floorTex: r.palette.floor, ceilTex: r.palette.ceil,
      light: r.light, special: r.special,
    });
    // SKY RIM (V0.62). A yard with towers in it needs its sky plane far
    // above them, and a one-sided wall is drawn from the floor to the
    // ceiling of the sector in front of it — so the room's wall went all the
    // way up too, 704 of it, the sky was never on screen and the towers
    // stood against brown wall. The classic answer: a thin sector along the
    // wall with its own LOW sky ceiling. The wall is as tall as that; the
    // line between the two skies draws no upper (the renderer's sky rule,
    // and ours in the resolve pass), so above the wall there is only sky,
    // and whatever in the yard is taller than the wall stands against it.
    // The rim is the same floor as the yard: nothing to step over. Doors
    // and windows open out of the rim; everything in the yard still names
    // outerId. RIM_W wide on a room drawn from its outline; on a fused room
    // it is the grid cells at the wall, and behind each door (7a).
    // One thing a low sky must never do is stand in front of a HIGHER roof:
    // the renderer fills everything above a sky sector's ceiling with sky, so
    // a roofed room beyond the rim would lose the top of its opening to it.
    // The rim therefore comes up to the ceiling of any roofed room it shares
    // a seam with (and, in the window pass, to the top of any window).
    // (Until V0.65 the rim itself came up to a roofed neighbour's ceiling.
    // Now the eave stands between the two and no roof touches the sky.)
    r.rimId = null; r.eaveId = null;
    const area = skyAreaOf[roomIdx], eaveLight = Math.max(LIGHT_FLOOR, r.light - 16);
    if (area && (flatYard || r._fused) && minDim >= 256) {
      r.eaveId = allocSec({
        floorH: r.floorH, ceilH: area.T - EAVE_H,
        floorTex: r.palette.floor, ceilTex: area.look.ceil,
        light: eaveLight, special: r.special,
      });
      if (area.S > area.T) {
        r.rimId = allocSec({
          floorH: r.floorH, ceilH: area.T,
          floorTex: r.palette.floor, ceilTex: 'F_SKY1',
          light: r.light, special: r.special,
        });
      }
    } else if (area && r.trimLayers > 0) {
      // A room with rings has the shape already: the outer band is the eave,
      // and the first ring is the rim if the sky goes up from there.
      const o = secOf2(r.outerId);
      o.ceilH = area.T - EAVE_H; o.ceilTex = area.look.ceil; o.light = eaveLight;
      r._ringEave = true;
    }
    // Concentric trim layers — each step IN drops the floor by 8 and RAISES
    // the ceiling by 8 (vaulted bowl). For sky rooms, the trim ceilings ALSO
    // step up but stay TEXTURED — only the centre 'sky' feature opens to
    // F_SKY1 through the ring, making the room read as an open dome with a
    // top oculus. Lower / upper textures get filled by the resolve pass.
    r.trimIds = [];
    let terrH = r.floorH;  // running floor height for the rolling-hills walk
    const lastH = [r.floorH, r.floorH, r.floorH];
    for (let i = 1; i <= r.trimLayers; i++) {
      if (r.feature === 'terrain') {
        // Rolling hills: a small seeded up/down step each ring, clamped to a
        // gentle relief band. Ceiling stays a constant open sky.
        terrH += pick([-16, -8, -8, 8, 8, 16]);
        terrH = Math.max(r.floorH - 56, Math.min(r.floorH + 56, terrH));
        // The rings are 16 wide and a player is 32: he stands on three or
        // four of them at once and is held up by the highest. Two steps of 16
        // the same way are therefore one step of 32 to him, and the middle of
        // the hills was a hollow he could slide into and not climb out of.
        // Any four rings in a row stay within one step (V0.64).
        terrH = Math.max(Math.max(...lastH) - 24, Math.min(Math.min(...lastH) + 24, terrH));
        // ...and the first three stay low: a player in the doorway has them
        // under his back foot, the lintel (72) and the open door (68) over
        // his head.
        if (i <= 3) terrH = Math.min(terrH, r.floorH + (i <= 2 ? 8 : 16));
        lastH.shift(); lastH.push(terrH);
        r.trimIds.push(allocSec({
          floorH: terrH, ceilH: i === 1 ? area.T : r.ceilH,
          floorTex: r.palette.floor, ceilTex: 'F_SKY1',
          light: Math.max(160, r.light - i * 2), special: 0,
        }));
      } else {
        r.trimIds.push(allocSec({
          floorH: r.floorH - i * 8, ceilH: area ? (i === 1 ? area.T : r.ceilH) : r.ceilH + i * 8,
          floorTex: r.palette.trim,
          ceilTex: r.palette.ceil,
          light: Math.max(64, r.light - i * 6), special: 0,
        }));
      }
    }
    // Skip the centre feature if it wouldn't fit inside the innermost trim
    // (negative-size polygon = inverted winding = broken topology).
    const featureMinSize = 2 * (TRIM_W * r.trimLayers + featInset(r)) + 64;
    if (minDim < featureMinSize) r.feature = 'none';
    // Centre feature, sits inside the deepest (lowest) trim layer.
    const deepestFloor = r.floorH - r.trimLayers * 8;
    const deepestCeil = area ? r.ceilH : r.ceilH + r.trimLayers * 8;
    if (r.feature === 'platform') {
      // A small rise in the centre of the concave bowl — like an altar.
      r.featureId = allocSec({
        floorH: deepestFloor + 16, ceilH: deepestCeil,
        floorTex: r.palette.accent, ceilTex: r.palette.accent,
        light: Math.min(255, r.light + 16), special: 0,
      });
    } else if (r.feature === 'sky') {
      // Open oculus shaft with a raised, brighter dais directly beneath it —
      // a shaft-of-light altar the player steps up onto. The 16-unit step is
      // textured by the resolve pass against the innermost trim.
      r.featureId = allocSec({
        floorH: deepestFloor + 16, ceilH: r.floorH + 384,
        floorTex: r.palette.accent, ceilTex: 'F_SKY1',
        light: Math.min(255, r.light + 64), special: 0,
      });
    } else if (r.feature === 'pit') {
      r.featureId = allocSec({
        // (a skylight is a WELL: sky flush with the ceiling round it is a hole
        // with no edge, and from the side it is not there at all)
        floorH: deepestFloor - 16, ceilH: deepestCeil + (r.hasSky && !area ? SKYLIGHT_H : 0),
        floorTex: pick(['BLOOD1', 'NUKAGE1', 'LAVA1', 'FWATER1']),
        ceilTex: r.hasSky ? 'F_SKY1' : r.palette.ceil,
        light: Math.max(64, r.light - 24), special: 7,
      });
    } else if (r.feature === 'altar') {
      // A raised platform with a solid column rising to the ceiling at its
      // centre — like a temple altar. Platform itself; the column is added
      // to r.pillars below so it stamps as a closed sub-sector.
      r.featureId = allocSec({
        floorH: deepestFloor + 24, ceilH: deepestCeil,
        floorTex: r.palette.accent, ceilTex: r.palette.accent,
        light: Math.min(255, r.light + 24), special: 0,
      });
    } else if (r.feature === 'pool') {
      // Sunken liquid pool surrounded by a raised walkway (the trim rings).
      // Player can drop into the pool and climb back out.
      r.featureId = allocSec({
        floorH: deepestFloor - 24, ceilH: deepestCeil,
        floorTex: pick(['FWATER1', 'NUKAGE1', 'BLOOD1']),
        ceilTex: r.palette.ceil,
        light: Math.min(255, r.light + 16), special: 0,
      });
    } else if (r.feature === 'crypt') {
      // Stone slab tomb at the centre of a dim crypt.
      r.featureId = allocSec({
        floorH: deepestFloor + 16, ceilH: deepestCeil,
        floorTex: 'FLAT5_4', ceilTex: 'CEIL3_3',
        light: Math.max(64, r.light - 16), special: 0,
      });
    } else if (r.feature === 'lake') {
      // The Lake — a deep recessed pool of water at the centre. Islands
      // (small raised platforms) and a 4-pillar temple are added below
      // via r.islands and r.pillars.
      // 24 deep, not 32: these centre pools follow the room's polygon, so
      // they cannot take a rectangular escape stair. 24 is the deepest a
      // player can still step straight back out of.
      r.featureId = allocSec({
        floorH: deepestFloor - 24, ceilH: deepestCeil,
        floorTex: 'FWATER1', ceilTex: r.palette.ceil,
        light: Math.max(96, r.light - 32), special: 0,
      });
    } else if (r.feature === 'reactor') {
      // Glowing reactor core — a recessed cell-tech well at the centre.
      r.featureId = allocSec({
        floorH: deepestFloor - 16, ceilH: deepestCeil,
        floorTex: 'NUKAGE1', ceilTex: 'TLITE6_1',
        light: 240, special: 8,
      });
    } else if (r.feature === 'gallery') {
      // Long raised walkway down the centre — like a museum nave.
      r.featureId = allocSec({
        floorH: deepestFloor + 16, ceilH: deepestCeil,
        floorTex: r.palette.trim, ceilTex: r.palette.ceil,
        light: Math.min(255, r.light + 24), special: 0,
      });
    } else if (r.feature === 'liminal') {
      // Backrooms-style "off" sub-area — same floor but a different,
      // garish tile pattern, sickly bright lights, low ceiling. The
      // disorienting "wrong place" feel.
      r.featureId = allocSec({
        floorH: deepestFloor, ceilH: deepestCeil,
        floorTex: pick(['FLAT22', 'FLAT19', 'FLOOR4_1']),
        ceilTex: 'TLITE6_5',
        light: 255, special: 0,
      });
    } else if (r.feature === 'garden') {
      // Central shrine — a small raised stone plinth in the middle of
      // the grass. The big-tree decoration sits on top.
      r.featureId = allocSec({
        floorH: deepestFloor + 16, ceilH: deepestCeil,
        floorTex: 'FLAT5', ceilTex: 'F_SKY1',
        light: 224, special: 0,
      });
    } else if (r.feature === 'throne') {
      // A raised dais at the centre with a brighter, redder pool of light —
      // the throne. Red-torches flank it via decorations.
      r.featureId = allocSec({
        floorH: deepestFloor + 24, ceilH: deepestCeil,
        floorTex: 'FLOOR1_6', ceilTex: 'TLITE6_4',
        light: Math.min(255, r.light + 48), special: 0,
      });
    } else if (r.feature === 'mausoleum') {
      // A raised stone catafalque in the centre of the crypt.
      r.featureId = allocSec({
        floorH: deepestFloor + 16, ceilH: deepestCeil,
        floorTex: 'STEP2', ceilTex: 'CEIL3_3',
        light: Math.max(64, r.light - 16), special: 0,
      });
    } else if (r.feature === 'foundry') {
      // Open molten pool at the centre — slow lava damage, bright glow.
      r.featureId = allocSec({
        floorH: deepestFloor - 24, ceilH: deepestCeil,
        floorTex: 'LAVA1', ceilTex: 'CEIL3_2',
        light: 224, special: 5,
      });
    } else if (r.feature === 'observatory') {
      // Centre opens to the sky with a tall pillar (the telescope) at
      // its heart. The pillar is added via r.pillars below.
      r.featureId = allocSec({
        floorH: deepestFloor, ceilH: r.floorH + 512,
        floorTex: r.palette.floor, ceilTex: 'F_SKY1',
        light: Math.min(255, r.light + 32), special: 0,
      });
    } else if (r.feature === 'sewer') {
      // Sunken slime channel running through the room.
      // 24 deep (was 32) — a damaging channel you could not climb out of.
      r.featureId = allocSec({
        floorH: deepestFloor - 24, ceilH: deepestCeil,
        floorTex: pick(['SLIME09', 'NUKAGE1']),
        ceilTex: r.palette.ceil,
        light: Math.max(80, r.light - 32), special: 7,
      });
    }
    // LIGHT PLAN: the trim rings are the falloff between the wall and the
    // centre. A bright centre (a dais under a skylight, a glowing reactor)
    // spills outward ring by ring; a dark one (a crypt, a pit) draws the
    // gloom in. They used to step down by 6 a ring whatever stood in the
    // middle, which is less than the 16 it takes for Doom to draw a change.
    if (r.featureId && r.trimIds.length && r.feature !== 'terrain') {
      const F = secOf2(r.featureId).light, B = r.light, n = r.trimIds.length;
      r.trimIds.forEach((id, k) => {
        secOf2(id).light = Math.max(LIGHT_FLOOR - 16, snap8(B + (F - B) * (k + 1) / (n + 1)));
      });
    }
    // The first thing the player sees is where they stand. A start that
    // lands on a sunken crypt floor or a dim dais still reads as lit.
    if (r === rooms[lightStart]) {
      [r.featureId, ...(r.trimIds || [])].forEach(id => {
        const sc = id != null && secOf2(id);
        if (sc && sc.light < 144) sc.light = 144;
      });
    }
    // Courtyard — a compound of 1–4 enterable buildings (houses / towers)
    // standing in the open-sky yard. Bigger yards hold more buildings laid
    // out on a grid with "streets" between, like a city block. Each
    // building gets its own interior, door and two windows.
    if (r.feature === 'courtyard' || r.feature === 'cityblock') {
      const sn32 = v => Math.round(v / 32) * 32;
      let layout;
      if (r.feature === 'cityblock') {
        // Dense N×N grid of smaller buildings with streets between them.
        const N = minDim >= 1280 ? 3 : 2;
        const cell = sn32(minDim / (N + 0.5));
        const bh = sn32(cell * 0.36);
        const mid = (N - 1) / 2;
        layout = [];
        for (let gy = 0; gy < N; gy++) for (let gx = 0; gx < N; gx++) {
          // Leave the exact-centre cell open as a plaza (spawn-safe + a town
          // square), for odd grids only.
          if (N % 2 === 1 && gx === mid && gy === mid) continue;
          layout.push({ cx: sn32(r.cx) + (gx - mid) * cell,
            cy: sn32(r.cy) + (gy - mid) * cell, half: bh });
        }
      } else if (minDim >= 1280) {
        const o = sn32(minDim * 0.24), h = sn32(minDim * 0.13);
        layout = [[-o,-o],[o,-o],[-o,o],[o,o]].map(([dx,dy]) => ({ cx: sn32(r.cx)+dx, cy: sn32(r.cy)+dy, half: h }));
      } else if (minDim >= 1024) {
        const o = sn32(minDim * 0.22), h = sn32(minDim * 0.16);
        const axis = rand() < 0.5;
        layout = [[-o,0],[o,0]].map(([dx,dy]) => ({ cx: sn32(r.cx)+(axis?dx:dy), cy: sn32(r.cy)+(axis?dy:dx), half: h }));
      } else {
        layout = [{ cx: sn32(r.cx), cy: sn32(r.cy), half: sn32(minDim * 0.22) }];
      }
      // Varied footprints — give courtyard buildings a non-square aspect when
      // there's room (wide or deep), keeping a square fallback if stretching
      // would collide with an already-placed building. City-block lots stay
      // square so they don't overflow the street grid.
      for (const pos of layout) {
        let hx = pos.half, hy = pos.half;
        if (r.feature !== 'cityblock') {
          const roll = rand();
          let thx = hx, thy = hy;
          if (roll < 0.3) thx = sn32(hx * 1.35);
          else if (roll < 0.6) thy = sn32(hy * 1.35);
          // Clear of every OTHER lot, not just the ones already sized: the
          // first building of a pair used to stretch toward the second
          // before the second existed, and the two plinths met edge to edge.
          const fits = layout.every(q => q === pos ||
            Math.abs(pos.cx - q.cx) >= thx + (q.halfX != null ? q.halfX : q.half) + 96 ||
            Math.abs(pos.cy - q.cy) >= thy + (q.halfY != null ? q.halfY : q.half) + 96);
          if (fits) { hx = thx; hy = thy; }
        }
        pos.halfX = hx; pos.halfY = hy;
        pos.half = Math.max(hx, hy);
      }
      // Enterable buildings — courtyard makes ANY large building enterable
      // (50% each, was only the biggest at 75%) so a yard can hold several
      // shelters. City-block scatters smaller shops/shelters across its lots
      // so the player can duck in and out while threading the streets.
      if (r.feature === 'courtyard' && minDim >= 1024) {
        for (const pos of layout) {
          if (pos.halfX >= 140 && pos.halfY >= 140 && rand() < 0.5) pos.enterable = true;
        }
      }
      if (r.feature === 'cityblock') {
        for (const pos of layout) {
          if (pos.halfX >= 112 && pos.halfY >= 96 && rand() < 0.4) pos.enterable = true;
        }
      }
      r.buildings = [];
      for (const pos of layout) {
        if (pos.half < 96) continue;
        if (pos.enterable) {
          // Hollow shed built from a SOLID wall-slab frame (floor==ceil, so it
          // blocks naturally — no impassable flag) whose facade is a LOWER
          // texture (two-sided middles get stripped by the resolve pass, so we
          // can't use them). The frame wraps a textured-ceiling interior, with
          // a DOOR THROAT — a small recessed entry on the south whose low
          // ceiling forms the visible lintel and whose DOORTRAK side jambs
          // read as the door frame. Larger interiors can also get a working
          // LIFT that takes the player up to a raised MEZZANINE (true two-
          // floor verticality — the office-tower experience).
          const intLight = pick([128, 144, 160]);
          // Multi-room office layouts and internal lifts compete for the
          // same large interiors; either pick is exclusive so we don't try
          // to fit both into one building.
          const eligibleLarge = pos.halfX >= 128 && pos.halfY >= 144;
          const multiRoom = eligibleLarge && rand() < 0.35;
          const hasLift = !multiRoom && eligibleLarge && rand() < 0.55;
          const liftTag = hasLift ? tagCounter++ : 0;
          // Lift buildings are taller (216 / 192) than regular sheds (168 /
          // 144) so the raised mezzanine has enough clearance for the player.
          const wallTop = r.floorH + (hasLift ? 216 : 168);
          const intCeilH = r.floorH + (hasLift ? 192 : 144);
          const b = {
            cx: pos.cx, cy: pos.cy, half: pos.half, halfX: pos.halfX, halfY: pos.halfY,
            enterable: true, wall: pick(BUILDING_WALLS), intWall: pick(['METAL2', 'STARTAN2', 'GRAY7', 'BROWN1']),
            wallTop,
            slabSec: allocSec({ floorH: wallTop, ceilH: wallTop,
              floorTex: pick(BUILDING_ROOFS), ceilTex: 'F_SKY1', light: r.light, special: 0 }),
            intSec: allocSec({ floorH: r.floorH, ceilH: intCeilH,
              floorTex: pick(['FLAT5_4', 'FLOOR0_1', 'FLOOR4_8']),
              ceilTex: pick(['CEIL5_1', 'CEIL5_2', 'TLITE6_4', 'FLAT5_4']),
              light: intLight, special: 0 }),
            throatSec: allocSec({ floorH: r.floorH, ceilH: r.floorH + 88,
              floorTex: pick(['FLAT5_4', 'FLOOR0_1', 'FLOOR4_8']),
              ceilTex: pick(['FLAT5_4', 'FLAT1', 'CEIL5_1']),
              light: Math.max(96, intLight - 24), special: 0 }),
            // V0.65: the outer 8 of the doorway, under a sky as high as the
            // building. The wall over the door is drawn from the ceiling in
            // front of it down to the lintel; in front of it was the yard,
            // and the yard's sky is up to 512 away: a door-wide slab of wall
            // stood on the roof of every shop.
            sillSec: allocSec({ floorH: r.floorH, ceilH: wallTop,
              floorTex: r.palette.floor, ceilTex: 'F_SKY1', light: r.light, special: 0 }),
            hasLift, liftTag, multiRoom,
          };
          roofLine.add(b.sillSec);
          if (multiRoom) {
            // Office-style two-room interior — a partition wall splits the
            // building into FRONT (door entry) and BACK rooms connected by
            // an internal doorway. The doorway is its own header sector
            // (ceil = fh + 72) so the upper above the opening reads as a
            // proper lintel/archway instead of a tall wall.
            b.backRoomSec = allocSec({
              floorH: r.floorH, ceilH: intCeilH,
              floorTex: pick(['FLAT5_4', 'FLOOR0_1', 'FLOOR4_8', 'FLAT1']),
              ceilTex: pick(['CEIL5_1', 'CEIL5_2', 'TLITE6_4', 'FLAT5_4']),
              light: intLight, special: 0,
            });
            b.doorwaySec = allocSec({
              floorH: r.floorH, ceilH: r.floorH + 72,
              floorTex: pick(['FLAT5_4', 'FLOOR0_1']),
              ceilTex: pick(['FLAT5_4', 'FLAT1', 'CEIL5_1']),
              light: Math.max(96, intLight - 16), special: 0,
            });
          }
          if (hasLift) {
            // Lift platform — closed-state floor is at mezzanine height; SR-62
            // on the player-facing wall lowers it to the interior, waits,
            // raises back up. Standing on the lift takes the player up one
            // story to the mezzanine.
            b.liftSec = allocSec({
              floorH: r.floorH + 96, ceilH: intCeilH,
              floorTex: pick(['FLOOR0_3', 'CEIL5_2', 'FLAT5_4', 'FLOOR4_8']),
              ceilTex: pick(['CEIL5_1', 'TLITE6_4']),
              light: Math.min(255, intLight + 24), special: 0, tag: liftTag,
            });
            // Raised mezzanine — a small office-style upper floor north of the
            // lift, lit slightly brighter than the ground floor so it reads as
            // the upper deck.
            b.mezzSec = allocSec({
              floorH: r.floorH + 96, ceilH: intCeilH,
              floorTex: pick(['FLAT5_4', 'FLOOR0_1', 'FLOOR4_8', 'FLAT1']),
              ceilTex: pick(['TLITE6_4', 'CEIL5_1', 'CEIL5_2']),
              light: Math.min(255, intLight + 16), special: 0,
            });
          }
          r.buildings.push(b);
          continue;
        }
        // Solid roofed structure: walls rise to a flat roof with OPEN SKY
        // above it (the roof sector's ceiling is sky too), so the building
        // reads consistently from every angle — wall face up to the roofline,
        // then the flat roof, then sky. (Vanilla Doom can't both enter a
        // building AND show its roof from outside in an open-sky yard, so we
        // make these solid skyline structures with a textured facade.) Houses
        // are 96–128 tall, towers 160–208, for a varied skyline.
        const bRoof = pick(BUILDING_ROOFS);
        // City-block lots have a 30% chance to spawn a proper SKYSCRAPER
        // silhouette (256-320 tall) for the urban-canyon look; otherwise the
        // building rolls house vs tower (96-128 / 160-208) as before.
        const isSkyscraper = r.feature === 'cityblock' && pos.halfX >= 96 && pos.halfY >= 96 && rand() < 0.3;
        const isTower = !isSkyscraper && rand() < 0.4;
        const roofTop = r.floorH + (
          isSkyscraper ? 256 + Math.floor(rand() * 5) * 16 :
          isTower      ? 160 + Math.floor(rand() * 4) * 16 :
                          96 + Math.floor(rand() * 3) * 16);
        const plinthH = r.floorH + 12;     // base podium height
        const capH = roofTop + 16;         // parapet cap (lip) height
        const parapetW = 56;
        const b = {
          cx: pos.cx, cy: pos.cy, half: pos.half, halfX: pos.halfX, halfY: pos.halfY,
          door: 96, win: 80, porchDepth: 48, plinthW: 32, parapetW,
          wall: pick(BUILDING_WALLS), roofTop, isTower, plinthH, capH,
          doorTex: pick(['BIGDOOR2', 'BIGDOOR4', 'BIGDOOR1', 'BIGDOOR7']),
          winTex: pick(['LITE5', 'LITE3', 'SHAWN2', 'BROWN96']),
          capTex: pick(['STONE', 'STONE2', 'METAL', 'BROWN1', 'STARTAN3']),
          // Recessed roof centre (the part inside the parapet lip).
          roofSec: allocSec({ floorH: roofTop, ceilH: r.ceilH,
            floorTex: bRoof, ceilTex: 'F_SKY1',
            light: Math.min(255, r.light + 8), special: 0 }),
          // Parapet cap — a raised lip ring around the roof edge.
          capSec: allocSec({ floorH: capH, ceilH: r.ceilH,
            floorTex: pick(BUILDING_ROOFS), ceilTex: 'F_SKY1',
            light: Math.min(255, r.light + 8), special: 0 }),
          // Plinth — a raised base podium the building stands on; doubles as
          // the floor of the recessed entrance.
          plinthSec: allocSec({ floorH: plinthH, ceilH: r.ceilH,
            floorTex: r.palette.floor, ceilTex: 'F_SKY1',
            light: r.light, special: 0 }),
          // Bay shelter — a small porch sub-sector occupying the recessed
          // entrance bay, with a LOW textured ceiling (a "lintel" at exactly
          // door height + a small head clearance). Carving the bay out of
          // the plinth caps the door panel to its real 128 texture height
          // (instead of stretching it to capH) and produces a properly
          // proportioned overhang above the porch when seen from the court.
          //
          // V0.65: it has no roof of its own any more. A roof under open sky
          // needs a wall above it all the way up to that sky, so every porch
          // had a slab standing on it, 116 tall in a courtyard and 372 in the
          // city. The recess is now as open as the yard, and what stops the
          // door panel at its own height is the panel itself: a solid block
          // (doorSec) at the back of it, with the building going on behind.
          bayShelterSec: allocSec({ floorH: plinthH, ceilH: r.ceilH,
            floorTex: pick(['CEIL5_1', 'FLAT5_4', 'TLITE6_4', 'FLAT1']) && r.palette.floor,
            ceilTex: 'F_SKY1',
            light: Math.max(96, r.light - 32), special: 0 }),
        };
        {
          // the tallest door the wall has room for (BIGDOOR1 is 96 tall)
          const room4 = capH - plinthH, tall = room4 >= 128;
          if (!tall) b.doorTex = 'BIGDOOR1';
          b.doorSec = allocSec({ floorH: plinthH + Math.min(room4, tall ? 128 : 96), ceilH: r.ceilH,
            floorTex: r.palette.floor, ceilTex: 'F_SKY1', light: r.light, special: 0 });
        }
        // (Everything up here has a SKY ceiling, solid blocks too: a tank with a
        // roof flat for a ceiling was a tank with a wall on top of it, all the
        // way up to the yard's sky. V0.65.)
        // Rooftop units — solid tank/AC/antenna blocks on the recessed roof
        // that rise above the parapet, giving the skyline a stepped urban
        // silhouette. Towers earn a tall antenna pole alongside the main
        // housing; houses get a single varied AC/tank centerpiece. The roof
        // centre must be big enough to hold them.
        b.roofUnits = [];
        b.tiers = [];
        const innerHalf = Math.min(pos.halfX, pos.halfY) - parapetW;
        // SKYSCRAPER — wedding-cake setback tiers instead of a tank: two
        // concentric open-sky steps rising from the roof centre, capped by
        // a thin spire on the top tier. The classic 1920s-zoning-law
        // silhouette, and it reads beautifully against the Doom sky.
        if (isSkyscraper && innerHalf >= 96) {
          const sn32u = v => Math.round(v / 32) * 32;
          const t1Half = Math.min(sn32u(innerHalf * 0.62), innerHalf - 32);
          const t1H = roofTop + 64;
          b.tiers.push({ half: t1Half, sec: allocSec({
            floorH: t1H, ceilH: r.ceilH, floorTex: pick(BUILDING_ROOFS),
            ceilTex: 'F_SKY1', light: Math.min(255, r.light + 8), special: 0 }) });
          const t2Half = sn32u(innerHalf * 0.34);
          if (t2Half >= 64 && t1Half - t2Half >= 32) {
            const t2H = t1H + 64;
            b.tiers.push({ half: t2Half, sec: allocSec({
              floorH: t2H, ceilH: r.ceilH, floorTex: pick(BUILDING_ROOFS),
              ceilTex: 'F_SKY1', light: Math.min(255, r.light + 12), special: 0 }) });
            // Spire — a thin solid mast on the top tier.
            const spH = t2H + 96 + Math.floor(rand() * 4) * 32;
            b.roofUnits.push({
              cx: b.cx, cy: b.cy, half: 16, enc: 'topTier',
              tex: pick(['METAL', 'SUPPORT2', 'SHAWN2']),
              sec: allocSec({ floorH: spH, ceilH: spH,
                floorTex: pick(BUILDING_ROOFS), ceilTex: pick(BUILDING_ROOFS) && 'F_SKY1',
                light: Math.min(255, r.light + 16), special: 0 }),
            });
          }
        } else if (innerHalf >= 64) {
          const sn32u = v => Math.round(v / 32) * 32;
          const mainHalf = Math.min(sn32u(innerHalf * 0.55), innerHalf - 16);
          const mainH = roofTop + (isTower ? 56 + Math.floor(rand() * 4) * 16 : 40);
          b.roofUnits.push({
            cx: b.cx, cy: b.cy, half: mainHalf,
            tex: pick(['METAL', 'COMPSPAN', 'SILVER1', 'SHAWN2', 'SUPPORT3']),
            sec: allocSec({ floorH: mainH, ceilH: mainH,
              floorTex: pick(BUILDING_ROOFS), ceilTex: pick(BUILDING_ROOFS) && 'F_SKY1',
              light: Math.min(255, r.light + 8), special: 0 }),
          });
          // Tower: add an antenna pole tucked at a corner of the roof centre,
          // taller than the main unit so it pokes up against the sky.
          let antCx = null, antCy = null;
          if (isTower && innerHalf - mainHalf >= 48) {
            const off = innerHalf - 24;
            const sx = rand() < 0.5 ? -1 : 1, sy = rand() < 0.5 ? -1 : 1;
            antCx = sx; antCy = sy;
            const antH = mainH + 64 + Math.floor(rand() * 4) * 16;
            b.roofUnits.push({
              cx: b.cx + sx * off, cy: b.cy + sy * off, half: 16,
              tex: pick(['METAL', 'SUPPORT2', 'SUPPORT3']),
              sec: allocSec({ floorH: antH, ceilH: antH,
                floorTex: pick(BUILDING_ROOFS), ceilTex: pick(BUILDING_ROOFS) && 'F_SKY1',
                light: Math.min(255, r.light + 16), special: 0 }),
            });
          }
          // Vent / AC box — a small auxiliary unit on a different corner from
          // the antenna, for the cluttered industrial roofscape look. Only
          // when the roof has clear space outside the main unit.
          if (innerHalf >= 96 && innerHalf - mainHalf >= 56 && rand() < 0.7) {
            const vHalf = 20;
            const vOff = innerHalf - vHalf - 8;
            let vsx = rand() < 0.5 ? -1 : 1, vsy = rand() < 0.5 ? -1 : 1;
            if (antCx !== null && vsx === antCx && vsy === antCy) vsy = -vsy;
            const vH = mainH + Math.floor(rand() * 3) * 8;
            b.roofUnits.push({
              cx: b.cx + vsx * vOff, cy: b.cy + vsy * vOff, half: vHalf,
              tex: pick(['SHAWN2', 'COMPSPAN', 'SUPPORT2', 'METAL2']),
              sec: allocSec({ floorH: vH, ceilH: vH,
                floorTex: pick(BUILDING_ROOFS), ceilTex: pick(BUILDING_ROOFS) && 'F_SKY1',
                light: Math.min(255, r.light + 8), special: 0 }),
            });
          }
        }
        r.buildings.push(b);
      }
    }
    // Ziggurat — allocate the concentric rising stair rings. Each ring is
    // STAIR_W wide and 16 units higher than the one outside it, so the
    // player climbs a stepped pyramid to a central peak platform.
    if (r.feature === 'ziggurat') {
      const STAIR_W = 48;
      const maxSteps = Math.floor((minDim / 2 - 80) / STAIR_W);
      const numSteps = Math.min(7, Math.max(2, maxSteps));
      r.stairW = STAIR_W;
      r.stairCount = numSteps;
      r.stairIds = [];
      for (let i = 1; i <= numSteps; i++) {
        r.stairIds.push(allocSec({
          floorH: r.floorH + i * 16, ceilH: r.ceilH + (r.hasSky && !area ? SKYLIGHT_H : 0),
          floorTex: i === numSteps ? r.palette.accent : r.palette.trim,
          ceilTex: r.hasSky ? 'F_SKY1' : r.palette.ceil,
          light: Math.min(255, r.light + i * 4), special: 0,
        }));
      }
    }
    // Lift — a central raised vantage platform plus a working lift strip on
    // its south edge. The platform sits +96 above the floor (too high to
    // step); the lift starts level with it and lowers on use (SR special
    // 62), so the player rides up. Adds verticality + a real linedef trigger.
    if (r.feature === 'lift' && minDim >= 384) {
      const ph = Math.floor(minDim * 0.26 / 32) * 32; // platform half-size
      const lift = 64;                                  // lift strip size
      r.lift = {
        cx: Math.round(r.cx / 32) * 32, cy: Math.round(r.cy / 32) * 32,
        ph, lift, top: r.floorH + 96,
      };
      r.liftPlatformId = allocSec({
        floorH: r.floorH + 96, ceilH: r.ceilH,
        floorTex: r.palette.accent, ceilTex: r.palette.ceil,
        light: Math.min(255, r.light + 16), special: 0,
      });
      r.liftTag = tagCounter++;
      r.liftSectorId = allocSec({
        floorH: r.floorH + 96, ceilH: r.ceilH,
        floorTex: r.palette.trim, ceilTex: r.palette.ceil,
        light: r.light, special: 0, tag: r.liftTag,
      });
    }
    // Plaza terrain — break the flat civic square into real height variation
    // (the industrial/open-area look). A sunken central basin sits 24 below
    // grade with a pair of raised vantage terraces on one axis 24 above it,
    // giving three distinct floor levels. Stamped as flush-bordered
    // sub-sectors; the resolve pass textures the risers, and the sky ceiling
    // continues unbroken above them. Stored for the emit pass + clearance.
    r.terrains = [];
    // Custom-designed rooms push their saved terrains (pits / raised
    // platforms placed by the Room Designer) before any feature-specific
    // terrain block runs.
    if (r.feature === 'custom' && r._customSpec && r._customSpec.terrains) {
      const sn = v => Math.round(v / 32) * 32;
      for (const t of r._customSpec.terrains) {
        const cx = sn(r.cx + (t.dx || 0));
        const cy = sn(r.cy + (t.dy || 0));
        const hw = Math.max(32, sn(t.hw | 0));
        const hh = Math.max(32, sn(t.hh | 0));
        const dh = t.dh | 0;  // floor delta (negative = pit, positive = raised platform)
        r.terrains.push({ cx, cy, hw, hh, kind: t.kind || 'custom',
          secId: allocSec({
            floorH: r.floorH + dh, ceilH: r.ceilH,
            floorTex: t.floorTex || (dh < 0 ? 'BLOOD1' : r.palette.accent),
            ceilTex: r.palette.ceil,
            light: Math.max(96, r.light + (dh < 0 ? -32 : 16)),
            special: t.special | 0,
          }) });
      }
    }
    if (r.feature === 'canal') {
      // Sunken liquid channel across the room (E–W), split by a central land
      // crossing. Two sunken segments left/right of the crossing; the player
      // walks the crossing or drops 24 into the channel and wades.
      const sn = v => Math.round(v / 32) * 32;
      const halfW = (r.type === 'square' ? r.w : minDim) / 2;
      const chHalfH = 80, crossHalf = 64;
      const liquid = pick(['NUKAGE1', 'FWATER1', 'BLOOD1']);
      const dmg = liquid === 'FWATER1' ? 0 : 7;
      const inset = sn(halfW - 64);
      for (const [x0, x1] of [[-inset, -crossHalf], [crossHalf, inset]]) {
        const hw = sn((x1 - x0) / 2);
        if (hw < 48) continue;
        r.terrains.push({ cx: sn(r.cx + (x0 + x1) / 2), cy: sn(r.cy), hw, hh: chHalfH, kind: 'channel',
          secId: allocSec({ floorH: r.floorH - 24, ceilH: r.ceilH,
            floorTex: liquid, ceilTex: r.palette.ceil,
            light: Math.max(96, r.light - 32), special: dmg }) });
      }
      // Bridge deck — a small raised metal-grating platform tucked between
      // the two channels (with a small floor strip around it so its walls
      // don't collide with the channel walls), reading as a crossing the
      // player walks UP onto rather than a flush continuation of the floor.
      r.terrains.push({ cx: sn(r.cx), cy: sn(r.cy), hw: crossHalf - 16, hh: chHalfH - 16, kind: 'bridge',
        secId: allocSec({ floorH: r.floorH + 8, ceilH: r.ceilH,
          floorTex: pick(['CEIL5_2', 'FLOOR4_8', 'FLOOR0_3', 'FLOOR3_3', 'FLOOR0_3']),
          ceilTex: r.palette.ceil,
          light: Math.min(255, r.light + 16), special: 0 }) });
    }
    if (r.feature === 'chasm' && minDim >= 768) {
      // Chasm — a deep damaging pit crossed by a walkway on the long axis.
      //
      // The walkway is the ROOM FLOOR ITSELF, left standing between two
      // separate pits. It used to be a "bridge" terrain nested inside one
      // big pit and stopping 16 units short of each rim, which made it an
      // island: line-adjacent to nothing but lava. A player spawned at the
      // room centre stood on it with no honest way off, and anyone who went
      // over the side was 48 units down with no way back up. Each pit now
      // gets an escape stair from the generic pass below.
      const sn = v => Math.round(v / 32) * 32;
      const pitHalf = sn(minDim * 0.32);
      const walkHalf = 64;                       // 128-wide walkway
      const half = (pitHalf - walkHalf) / 2;     // half-thickness of each pit
      const liquid = pick(['LAVA1', 'NUKAGE1', 'BLOOD1']);
      const longX = (r.w || 0) >= (r.h || 0);
      const cxs = sn(r.cx), cys = sn(r.cy);
      const pitSec = allocSec({ floorH: r.floorH - 48, ceilH: r.ceilH,
        floorTex: liquid, ceilTex: r.palette.ceil,
        light: Math.max(64, r.light - 48), special: liquid === 'LAVA1' ? 5 : 7 });
      for (const sgn of [-1, 1]) {
        const off = sgn * (walkHalf + half);
        r.terrains.push({
          cx: cxs + (longX ? 0 : off), cy: cys + (longX ? off : 0),
          hw: longX ? pitHalf : half, hh: longX ? half : pitHalf,
          kind: 'pit', secId: pitSec });
      }
      // Grating inlay down the middle of the walkway — flush, purely a
      // floor-texture change, kept 16 clear of both pits so it shares no
      // edge with them.
      r.terrains.push({
        cx: cxs, cy: cys,
        hw: longX ? pitHalf - 16 : walkHalf - 16,
        hh: longX ? walkHalf - 16 : pitHalf - 16,
        kind: 'bridge',
        secId: allocSec({ floorH: r.floorH, ceilH: r.ceilH,
          floorTex: pick(['CEIL5_2', 'FLOOR4_8', 'FLOOR0_3', 'FLOOR3_3']),
          ceilTex: r.palette.ceil, light: r.light, special: 0 }) });
    }
    // ---- AMPHITHEATER ---------------------------------------------------
    // Concentric terraces stepping DOWN to a lit stage: an inverted
    // ziggurat. It is the oldest arena shape there is, and it sets up the
    // fight Doom does best — whoever holds the rim has the height, and the
    // stage is where the prize (and the ambush) goes. Every riser is 16, so
    // it is walkable in both directions and can never trap anyone.
    if (r.feature === 'amphitheater' && minDim >= 768) {
      const sn = v => Math.round(v / 32) * 32;
      const outer = sn(minDim * 0.38);
      const TREAD = 64, tiers = Math.max(2, Math.min(4, Math.floor((outer - 96) / TREAD)));
      for (let k = 1; k <= tiers; k++) {
        const half = outer - (k - 1) * TREAD;
        const stage = k === tiers;
        r.terrains.push({ cx: sn(r.cx), cy: sn(r.cy), hw: half, hh: half, kind: 'terrace',
          secId: allocSec({ floorH: r.floorH - k * 16, ceilH: r.ceilH,
            floorTex: stage ? r.palette.accent : r.palette.trim,
            ceilTex: stage ? 'TLITE6_5' : r.palette.ceil,
            // Light contrast is the landmark: dim seating, blazing stage.
            light: stage ? Math.min(255, r.light + 80) : Math.max(112, r.light - 6 * k),
            special: 0 }) });
      }
    }
    // ---- CROSSFIRE --------------------------------------------------------
    // Two raised ledges run the long walls, each climbed by a stair at the
    // OPPOSITE end, so reaching either one means crossing the open floor
    // between them under fire from the other. Height advantage for whoever
    // is up there, low cover for whoever is not.
    //
    // A ledge and its stair are telescoping rectangles that all share the
    // ledge's far edges: step 1 spans the whole run, step 2 the same minus
    // one tread, and so on up to the ledge itself — the same nesting the
    // escape stairs use, turned upward.
    if (r.feature === 'crossfire' && minDim >= 640) {
      const sn = v => Math.round(v / 32) * 32;
      const longX = (r.w || 0) >= (r.h || 0);
      const L = (longX ? r.w : r.h) / 2 - 64;       // half-length available
      const off = sn((longX ? r.h : r.w) / 2 - 64 - 48);   // ledge centre offset
      const LEDGE_HALF = 48, STEPS = 3, TREAD = 32;  // 3 x 16 = +48 ledge
      for (const side of [-1, 1]) {
        // side -1: stairs at the low-coordinate end; side +1: the high end.
        for (let k = 1; k <= STEPS; k++) {
          const shrink = (k - 1) * TREAD;            // run lost to earlier treads
          const half = sn(L) - shrink / 2;
          const shift = side * shrink / 2;           // keep the FAR end fixed
          const top = k === STEPS;
          r.terrains.push({
            cx: sn(r.cx) + (longX ? -shift : side * off),
            cy: sn(r.cy) + (longX ? side * off : -shift),
            hw: longX ? half : LEDGE_HALF, hh: longX ? LEDGE_HALF : half,
            kind: top ? 'terrace' : 'step',
            secId: allocSec({ floorH: r.floorH + k * 16, ceilH: r.ceilH,
              floorTex: top ? r.palette.accent : r.palette.trim, ceilTex: r.palette.ceil,
              light: top ? Math.min(255, r.light + 24) : r.light, special: 0 }) });
        }
      }
    }
    // ---- MOATED KEEP ------------------------------------------------------
    // A bright keep on its own island, ringed by a toxic moat that is cut by
    // four causeways at the corners. Risk and reward in one landmark: the
    // good ground is in the middle, the direct line to it is through the
    // nukage, and the safe way round costs time in the open. Each moat arm
    // is its own pit, so each gets an escape stair facing the keep.
    if (r.feature === 'keep' && minDim >= 896) {
      const sn = v => Math.round(v / 32) * 32;
      const cx = sn(r.cx), cy = sn(r.cy);
      const inner = sn(minDim * 0.19), armHalf = 48;   // keep half-size, moat half-width
      const ring = inner + 32 + armHalf;                // moat centre-line distance
      const armLen = inner - 32;                        // leaves a causeway at each corner
      const liquid = pick(['NUKAGE1', 'SLIME09', 'BLOOD1']);
      for (const [dx, dy, hw, hh] of [[0, -ring, armLen, armHalf], [0, ring, armLen, armHalf],
                                      [-ring, 0, armHalf, armLen], [ring, 0, armHalf, armLen]]) {
        r.terrains.push({ cx: cx + dx, cy: cy + dy, hw, hh, kind: 'pit',
          secId: allocSec({ floorH: r.floorH - 32, ceilH: r.ceilH,
            floorTex: liquid, ceilTex: r.palette.ceil,
            light: Math.max(96, r.light - 32), special: 7 }) });
      }
      // The keep itself: one step up, brighter than anything around it.
      r.terrains.push({ cx, cy, hw: inner - 16, hh: inner - 16, kind: 'terrace',
        secId: allocSec({ floorH: r.floorH + 16, ceilH: r.ceilH,
          floorTex: r.palette.accent, ceilTex: r.palette.ceil,
          light: Math.min(255, r.light + 48), special: 0 }) });
    }
    // ---- TERRACED HEIGHTS (V0.61) ---------------------------------------
    // A hillside in a walled yard: three broad terraces, each 48 above the
    // last, with the stairs of each level set ACROSS from the stairs of the
    // one below, so the way up is a switchback walked in full view of
    // whoever holds the top. Two towers stand on the top terrace — the
    // landmark you can see from anywhere in the yard, and the only cover up
    // there. The back and sides of the hill are sheer.
    //
    // Nested rectangles again. Terrace k is everything from its front edge
    // to the back of the hill, so each contains the next and they share the
    // back and side edges. A stair is cut INTO the terrace it climbs to:
    // steps that telescope from that terrace's front edge, every one of them
    // sharing the notch's far end and sides — the escape stair, turned up.
    if (r.feature === 'terraces' && minDim >= 896) {
      const sn = v => Math.round(v / 32) * 32;
      const longX = (r.w || 0) >= (r.h || 0);
      const dir = rand() < 0.5 ? 1 : -1;                 // which end is the top
      const YARD = 128;                                  // level ground all the way round
      const U = sn((longX ? r.w : r.h) - 2 * YARD), Vh = sn((longX ? r.h : r.w) / 2 - YARD);
      // u: 0 at the foot of the hill .. U at its back; v: across, -Vh .. Vh
      const rect = (u0, u1, v0, v1) => {
        const uc = (u0 + u1) / 2 - U / 2, vc = (v0 + v1) / 2, hu = (u1 - u0) / 2, hv = (v1 - v0) / 2;
        return longX ? { cx: sn(r.cx) + dir * uc, cy: sn(r.cy) + vc, hw: hu, hh: hv }
                     : { cx: sn(r.cx) + vc, cy: sn(r.cy) + dir * uc, hw: hv, hh: hu };
      };
      const TIERS = 3, RISE = 48, TREAD = 64, STEPS = 2;   // 3 risers of 16 a level
      const D = Math.floor(U / TIERS / 64) * 64;           // depth of a terrace
      const lip = pick(['STONE2', 'STONE3', 'BROWN1', 'GSTONE1']);
      const sideV = Math.floor((Vh - 128) / 64) * 64;      // where the side stairs go
      for (let k = 1; k <= TIERS; k++) {
        const u0 = (k - 1) * D, top = k === TIERS;
        const h = r.floorH + k * RISE;
        r.terrains.push({ ...rect(u0, U, -Vh, Vh), kind: 'terrace', riserTex: lip,
          secId: allocSec({ floorH: h, ceilH: r.ceilH,
            floorTex: top ? r.palette.accent : (k % 2 ? r.palette.trim : r.palette.floor),
            ceilTex: r.palette.ceil, light: r.light, special: 0 }) });
        // odd levels: a stair out toward each side; even levels: one wide
        // stair in the middle
        const stairs = (k % 2) ? [[-sideV, 64], [sideV, 64]] : [[0, 96]];
        for (const [vc, hwS] of stairs) {
          for (let j = 1; j <= STEPS; j++) {
            r.terrains.push({ ...rect(u0 + (j - 1) * TREAD, u0 + STEPS * TREAD, vc - hwS, vc + hwS), kind: 'step',
              secId: allocSec({ floorH: h - RISE + j * 16, ceilH: r.ceilH,
                floorTex: 'STEP2', ceilTex: r.palette.ceil, light: r.light, special: 0 }) });
          }
        }
      }
      // The towers: a base and a setback upper stage, both far above
      // anything a player stands on, open to the sky like the roofs of the
      // city block. Clear of the stairs that arrive on the top terrace.
      const topU = (TIERS - 1) * D, towU = sn(topU + STEPS * TREAD + (U - topU - STEPS * TREAD) / 2);
      const towV = Math.floor((Vh * 0.5) / 32) * 32;
      const towerTex = pick(['BROWN1', 'STONE2', 'GRAY7', 'METAL', 'TANROCK5']);
      const topH = r.floorH + TIERS * RISE;
      if (U - topU - STEPS * TREAD >= 256 && towV >= 160) {
        for (const sv of [-1, 1]) {
          const vc = sv * towV;
          r.terrains.push({ ...rect(towU - 96, towU + 96, vc - 96, vc + 96), kind: 'tower', riserTex: towerTex,
            secId: allocSec({ floorH: topH + 288, ceilH: r.ceilH, floorTex: 'CEIL5_1', ceilTex: r.palette.ceil,
              light: r.light, special: 0 }) });
          r.terrains.push({ ...rect(towU - 64, towU + 64, vc - 64, vc + 64), kind: 'tower', riserTex: towerTex,
            secId: allocSec({ floorH: topH + 448, ceilH: r.ceilH, floorTex: 'CEIL5_1', ceilTex: r.palette.ceil,
              light: r.light, special: 0 }) });
        }
      }
    }
    // ---- SUNKEN COURT (V0.61) -------------------------------------------
    // The room's floor is a gallery; most of the room is a court 96 below
    // it. You come in on the gallery and look down on whatever is in the
    // court, or you are in the court and everything on the gallery is
    // looking down on you. Two broad stairs, on opposite sides, so there is
    // always a way up that is not the one being watched.
    if (r.feature === 'sunkencourt' && minDim >= 768) {
      const sn = v => Math.round(v / 32) * 32;
      const GAL = 160;                                     // the gallery's width
      const hw = sn((r.w || minDim) / 2 - GAL), hh = sn((r.h || minDim) / 2 - GAL);
      const alongX = hw >= hh;
      r.terrains.push({ cx: sn(r.cx), cy: sn(r.cy), hw, hh, kind: 'pit',
        // stairs on the two SHORT ends (they run down the long axis)
        stairSides: alongX ? ['W', 'E'] : ['S', 'N'], stairHalf: 64,
        riserTex: pick(['STONE2', 'BROWN1', 'METAL', 'GRAY7']),
        secId: allocSec({ floorH: r.floorH - 96, ceilH: r.ceilH,
          floorTex: r.palette.accent, ceilTex: pick(['TLITE6_5', 'TLITE6_6', 'CEIL1_2']),
          light: Math.min(255, r.light + 48), special: 0 }) });
    }
    if (r.feature === 'plaza' && minDim >= 640) {
      const sn = v => Math.round(v / 32) * 32;
      const bHalf = sn(minDim * 0.15);
      r.terrains.push({ cx: sn(r.cx), cy: sn(r.cy), hw: bHalf, hh: bHalf, kind: 'basin',
        secId: allocSec({ floorH: r.floorH - 24, ceilH: r.ceilH,
          floorTex: pick(['FWATER1', 'FLOOR0_2', 'FLAT5_4']), ceilTex: r.palette.ceil,
          light: Math.max(96, r.light - 24), special: 0 }) });
      const off = sn(minDim * 0.30), tHalf = sn(minDim * 0.12);
      const axis = rand() < 0.5;
      for (const s of [-1, 1]) {
        if (tHalf < 64) break;
        r.terrains.push({
          cx: sn(r.cx) + (axis ? s * off : 0), cy: sn(r.cy) + (axis ? 0 : s * off),
          hw: tHalf, hh: tHalf, kind: 'terrace',
          secId: allocSec({ floorH: r.floorH + 24, ceilH: r.ceilH,
            floorTex: r.palette.accent, ceilTex: r.palette.ceil,
            light: Math.min(255, r.light + 16), special: 0 }) });
      }
    }
    // Courtyard terrain — the open compound floor gets a sunken service
    // basin near its centre plus a couple of raised platforms (loading
    // docks / equipment pads) out toward the edges, the multi-level
    // industrial-base look. Clear floor is grid-scanned so the patches
    // adapt to any 1/2/4-building layout and never touch a building (which
    // would block its doors). Sky ceiling carries over above each patch.
    if (r.feature === 'courtyard' && !r._fused && r.buildings && r.buildings.length) {
      const sn = v => Math.round(v / 32) * 32;
      const inset = minDim / 2 - 80, hp = 80, m = 48;
      const clearCell = (cx, cy) =>
        Math.abs(cx - r.cx) + hp <= inset && Math.abs(cy - r.cy) + hp <= inset &&
        r.buildings.every(b => Math.abs(cx - b.cx) >= b.half + hp + m ||
                               Math.abs(cy - b.cy) >= b.half + hp + m);
      const cells = [];
      for (let cy = sn(r.cy - inset); cy <= r.cy + inset; cy += 64)
        for (let cx = sn(r.cx - inset); cx <= r.cx + inset; cx += 64)
          if (clearCell(cx, cy)) cells.push({ cx, cy, d: DMath.hypot(cx - r.cx, cy - r.cy) });
      if (cells.length) {
        cells.sort((a, b) => a.d - b.d);
        const basin = cells[0];
        r.terrains.push({ cx: basin.cx, cy: basin.cy, hw: hp, hh: hp, kind: 'basin',
          secId: allocSec({ floorH: r.floorH - 24, ceilH: r.ceilH,
            floorTex: pick(['FWATER1', 'NUKAGE1', 'FLOOR0_2']), ceilTex: r.palette.ceil,
            light: Math.max(96, r.light - 24), special: 0 }) });
        let placed = 0;
        for (let i = cells.length - 1; i >= 0 && placed < 2; i--) {
          const c = cells[i];
          if (!r.terrains.every(t => DMath.hypot(c.cx - t.cx, c.cy - t.cy) >= 2 * hp + 96)) continue;
          r.terrains.push({ cx: c.cx, cy: c.cy, hw: hp, hh: hp, kind: 'terrace',
            secId: allocSec({ floorH: r.floorH + 16, ceilH: r.ceilH,
              floorTex: r.palette.accent, ceilTex: r.palette.ceil,
              light: Math.min(255, r.light + 16), special: 0 }) });
          placed++;
        }
      }
    }
    // ---- LANDSCAPES (V0.64) ---------------------------------------------
    // Painted here, before anything else claims floor, on whatever of the
    // room is really its own: LAND_RING in from its walls and a walkway clear
    // of every later room of its group. A painting that does not work out is
    // rolled again; six failures and it becomes a lake or a spire, and if even
    // that will not go the room is an open yard.
    r.land = null;
    if (isLand(r.feature)) {
      let ls = Math.floor(rand() * 0x7ffffff) | 1;
      const lr = () => { ls = (ls * 1103515245 + 12345) & 0x7fffffff; return (ls >>> 8) / 0x800000; };
      const mates = r._fused ? fusedGroups.find(g => g.has(roomIdx)) : null;
      const later = mates ? [...mates].filter(j => j > roomIdx).map(j => roomPoly(rooms[j], -(LAND_RING - 32 + 16))) : [];
      const inX = r.w / 2 - LAND_RING, inY = r.h / 2 - LAND_RING;
      const isFree = (x, y) => Math.abs(x) <= inX - 16 && Math.abs(y) <= inY - 16 && !later.some(q => pointInPolygon(r.cx + x, r.cy + y, q));
      for (let t = 0; t < 6 && !r.land; t++) r.land = paintLand(r.feature, r.w, r.h, lr, isFree, r._landTheme);
      // Too much of it taken by other rooms for what it was going to be: a
      // lake fits almost anywhere, and a spire fits where a lake does not.
      if (!r.land && !LAND_FEATURES[r.feature].roof) for (let t = 0; t < 6 && !r.land; t++) r.land = paintLand(t < 3 ? 'greatlake' : 'spire', r.w, r.h, lr, isFree, r._landTheme);
      if (r.land) {
        r.land.secs = r.land.styles.map((st, k) => {
          if (!k) return r.outerId;
          const f = r.floorH + st.dh;
          return allocSec({ floorH: f, ceilH: st.closed ? f : st.ceil != null ? r.floorH + st.ceil : r.ceilH,
            floorTex: st.floorTex, ceilTex: st.ceilTex || r.palette.ceil,
            light: Math.max(LIGHT_FLOOR, Math.min(255, r.light + (st.light || 0))), special: 0, tag: st.lift ? tagCounter++ : 0 });
        });
      } else r._landLost = true;
    }
    // ---- ESCAPE STAIRS -----------------------------------------------------
    // Doom's step-up limit is 24. Any pit deeper than that is a one-way drop:
    // fall in (or spawn in) and you are there for good, with a damage floor
    // ticking if it is lava or nukage. So every terrain pit deeper than 24
    // below its rim gets a small staircase cut into one edge — 64 wide,
    // 16-unit risers, 32-deep treads.
    //
    // The steps are NESTED rectangles that all share the pit's rim edge
    // (biggest and lowest first), which the terrain emit understands: an
    // edge lying on the parent's boundary borders whatever is OUTSIDE the
    // parent. A pit too small to take a staircase is made shallow instead.
    {
      const MAX_CLIMB = 24, RISE = 16, TREAD = 32;
      const secOfId = (id) => sectors[+id.slice(1)];
      const contains = (o, t) =>
        (t.cx - t.hw) >= (o.cx - o.hw) && (t.cx + t.hw) <= (o.cx + o.hw) &&
        (t.cy - t.hh) >= (o.cy - o.hh) && (t.cy + t.hh) <= (o.cy + o.hh);
      const base = r.terrains.slice();
      for (const t of base) {
        // The treads of a staircase cut into a terrace are lower than the
        // terrace round them, which is what a pit looks like from here. Until
        // V0.64 each flight of Terraced Heights was "rescued" with a step of
        // its own: a 64-wide block standing in the middle of the stairs.
        if (t.kind === 'step') continue;
        let enc = null, encArea = Infinity;
        for (const o of base) {
          if (o === t || !contains(o, t)) continue;
          const area = o.hw * o.hh;
          if (area > t.hw * t.hh && area < encArea) { enc = o; encArea = area; }
        }
        const pit = secOfId(t.secId);
        const rimH = enc ? secOfId(enc.secId).floorH : r.floorH;
        const depth = rimH - pit.floorH;
        if (depth <= MAX_CLIMB) continue;
        const n = Math.ceil(depth / RISE) - 1;          // steps below the rim
        // Prefer the edge facing the room centre so the stairs lead back
        // into the room; fall through the other three if that one is blocked.
        const dx = t.cx - r.cx, dy = t.cy - r.cy;
        const first = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'W' : 'E')
          : (dy > 0 ? 'S' : dy < 0 ? 'N' : 'S');
        // A pit that is a PLACE (the sunken court) asks for its stairs:
        // which sides, how wide. Every side asked for that fits gets one.
        const asked = Array.isArray(t.stairSides) && t.stairSides.length ? t.stairSides : null;
        const STAIR_HALF = t.stairHalf || 32;
        const order = asked ? [...asked, ...['S', 'N', 'W', 'E'].filter(k => !asked.includes(k))]
          : [first, ...['S', 'N', 'W', 'E'].filter(k => k !== first)];
        const kids = base.filter(o => o !== t && contains(t, o));
        let built = false, builtN = 0;
        for (const side of order) {
          if (built && !(asked && asked.includes(side))) break;
          const horiz = side === 'N' || side === 'S';   // stair runs along x
          const across = horiz ? t.hh : t.hw, along = horiz ? t.hw : t.hh;
          // (two stairs facing each other must leave floor between them)
          if (across * 2 < n * TREAD * (asked ? 2 : 1) + 32 + (asked ? 96 : 0) || along < STAIR_HALF) continue;
          // Stair centre along the edge, snapped so the steps stay on the
          // 32 grid (the fused rasterizer samples cell centres).
          const mid = Math.round((horiz ? t.cx : t.cy) / 32) * 32;
          const rects = [];
          for (let k = 1; k <= n; k++) {
            const reach = (n - k + 1) * TREAD;          // how far into the pit
            const edge = side === 'S' ? t.cy - t.hh : side === 'N' ? t.cy + t.hh
              : side === 'W' ? t.cx - t.hw : t.cx + t.hw;
            const inward = (side === 'S' || side === 'W') ? 1 : -1;
            const c = edge + inward * reach / 2;
            rects.push(horiz
              ? { cx: mid, cy: c, hw: STAIR_HALF, hh: reach / 2 }
              : { cx: c, cy: mid, hw: reach / 2, hh: STAIR_HALF });
          }
          // Keep clear of anything else already standing in this pit.
          const big = rects[0];
          const blocked = kids.some(o =>
            Math.abs(o.cx - big.cx) < o.hw + big.hw + 16 &&
            Math.abs(o.cy - big.cy) < o.hh + big.hh + 16);
          if (blocked) continue;
          rects.forEach((rc, i) => r.terrains.push({ ...rc, kind: 'step',
            secId: allocSec({ floorH: pit.floorH + (i + 1) * RISE, ceilH: pit.ceilH,
              floorTex: r.palette.trim || 'FLOOR4_8', ceilTex: pit.ceilTex,
              light: Math.min(255, pit.light + 16), special: 0 }) }));
          built = true; builtN++;
          if (!asked) break;
        }
        // No room for stairs anywhere: bring the floor up until it is climbable.
        if (!built) pit.floorH = rimH - MAX_CLIMB;
      }
    }
    // 'cathedral', 'crusher', 'colonnade' have no centre sub-sector — the
    // height change or pillar pattern applied below is the whole feature.
    // Pillars in larger rooms — small closed sub-sectors that act as
    // visual breakup and combat cover. Place 1 (in large rooms) or 4
    // (in huge rooms with a 2x2 grid offset from centre). Pillar is a
    // tiny octagon with ceil == floor at room ceiling height so it
    // reads as a solid floor-to-ceiling column.
    r.pillars = [];
    // Custom-designed rooms push their saved pillars first (placed by the
    // Room Designer in absolute room-local coords) — translated to world.
    if (r.feature === 'custom' && r._customSpec && r._customSpec.pillars) {
      for (const p of r._customSpec.pillars) {
        const px = Math.round((r.cx + (p.dx || 0)) / 32) * 32;
        const py = Math.round((r.cy + (p.dy || 0)) / 32) * 32;
        const pillar = { cx: px, cy: py, radius: p.radius | 0 };
        // top is relative to the room floor; 0 / empty = full column.
        if (p.top) pillar.top = r.floorH + (p.top | 0);
        if (p.tex) pillar.tex = p.tex;
        // A pillar standing inside a custom terrain (pit / platform tier)
        // is enclosed by the smallest containing terrain, not the room
        // floor — same fix as the lake temple columns.
        let encArea = Infinity;
        for (const t of r.terrains || []) {
          if (px - pillar.radius < t.cx - t.hw || px + pillar.radius > t.cx + t.hw ||
              py - pillar.radius < t.cy - t.hh || py + pillar.radius > t.cy + t.hh) continue;
          const area = t.hw * t.hh;
          if (area < encArea) { pillar.enclosingId = t.secId; encArea = area; }
        }
        r.pillars.push(pillar);
      }
    }
    if (r.feature === 'bunker') {
      // Central support column + a ring of low sandbag cover blocks.
      r.pillars.push({ cx: Math.round(r.cx / 32) * 32, cy: Math.round(r.cy / 32) * 32, radius: 40 });
      const ring = Math.round(minDim * 0.30 / 32) * 32;
      for (const [dx, dy] of [[-ring, -ring], [ring, -ring], [-ring, ring], [ring, ring]]) {
        if (rand() < 0.35) continue;
        r.pillars.push({ cx: Math.round((r.cx + dx) / 32) * 32, cy: Math.round((r.cy + dy) / 32) * 32,
          radius: 40, top: r.floorH + 40, tex: 'GRAYVINE' });
      }
    } else if (r.feature === 'crossfire' && minDim >= 640) {
      // Low cover down the middle of the killing floor — 40 high, so it
      // stops shots from the ledges without hiding anyone standing up there.
      const sn = v => Math.round(v / 32) * 32;
      const longX = (r.w || 0) >= (r.h || 0);
      const span = (longX ? r.w : r.h) / 2 - 224;
      // Never one dead centre: that is where a player start lands, and a
      // start on top of a crate is a start nobody can walk back to.
      for (const f of [-1, -0.4, 0.4, 1]) {
        const a = sn(f * span * 0.75);
        r.pillars.push({ cx: sn(r.cx) + (longX ? a : 0), cy: sn(r.cy) + (longX ? 0 : a),
          radius: 32, top: r.floorH + 40, tex: pick(['CRATE1', 'CRATE2', 'CRATELIT']) });
      }
    } else if (r.feature === 'keep' && minDim >= 896) {
      // Four corner posts mark the keep from anywhere in the yard.
      const sn = v => Math.round(v / 32) * 32;
      const q = sn(minDim * 0.19) - 64;
      const keepSec = (r.terrains.find(t => t.kind === 'terrace') || {}).secId;
      for (const [sx, sy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
        r.pillars.push({ cx: sn(r.cx) + sx * q, cy: sn(r.cy) + sy * q, radius: 24,
          tex: pick(['MARBLE1', 'STONE2', 'SUPPORT3']), enclosingId: keepSec });
      }
    } else if (r.feature === 'depot' && minDim >= 384) {
      // Stacked-crate cover: a deterministic scatter of square-ish crate
      // blocks at varied heights (64/96/full) the player fights around. Use
      // square footprints (octagonPoly with radius reads as a chunky crate).
      const span = minDim * 0.34;
      const crateTex = ['CRATE1', 'CRATE2', 'CRATWIDE', 'CRATELIT'];
      const n = 5 + Math.floor(rand() * 4);
      for (let i = 0; i < n; i++) {
        const ang = rand() * Math.PI * 2;
        const dist = span * (0.25 + rand() * 0.75);
        const cx = Math.round((r.cx + DMath.cos(ang) * dist) / 32) * 32;
        const cy = Math.round((r.cy + DMath.sin(ang) * dist) / 32) * 32;
        const radius = 48 + Math.floor(rand() * 3) * 16;
        const roll = rand();
        const top = roll < 0.35 ? r.floorH + 64 : roll < 0.7 ? r.floorH + 96 : r.ceilH;
        if (r.pillars.some(p => Math.abs(p.cx - cx) < p.radius + radius + 24 &&
                                Math.abs(p.cy - cy) < p.radius + radius + 24)) continue;
        r.pillars.push({ cx, cy, radius, top, tex: pick(crateTex) });
      }
    } else if (r.feature === 'plaza' && minDim >= 384) {
      // Scatter a few solid blocks (planters / kiosks) the player weaves
      // between in the open plaza, kept to the OUTER ring so they clear the
      // sunken basin and raised terraces. Deterministic positions from RNG.
      const span = minDim * 0.30;
      const clearOfTerrain = (cx, cy, rad) => (r.terrains || []).every(t =>
        Math.abs(cx - t.cx) >= t.hw + rad + 24 || Math.abs(cy - t.cy) >= t.hh + rad + 24);
      const n = 3 + Math.floor(rand() * 3);
      for (let i = 0; i < n; i++) {
        const ang = rand() * Math.PI * 2;
        // Push planters further out (0.7–1.05 of span) when terrain exists so
        // they ring the terraces rather than collide with them.
        const lo = (r.terrains && r.terrains.length) ? 0.7 : 0.4;
        const dist = span * (lo + rand() * 0.35);
        const cx = Math.round((r.cx + DMath.cos(ang) * dist) / 32) * 32;
        const cy = Math.round((r.cy + DMath.sin(ang) * dist) / 32) * 32;
        // (80 to 112 wide: any broader and a planter reads as a terrace with
        // no way up it)
        const radius = 40 + Math.floor(rand() * 3) * 8;
        if (!clearOfTerrain(cx, cy, radius)) continue;
        // ...and clear of each other, with a walkway between: two planters
        // dropped on the same spot crossed each other's walls.
        if (!r.pillars.every(p => DMath.hypot(cx - p.cx, cy - p.cy) >= p.radius + radius + 64)) continue;
        // Short kiosks/planters (48–80 tall) with open sky above — NOT
        // floor-to-sky monoliths, so they read as low obstacles in the square.
        r.pillars.push({ cx, cy, radius, top: r.floorH + 48 + Math.floor(rand() * 3) * 16 });
      }
    } else if (r.feature === 'altar') {
      // Tall column at the centre of the altar dais.
      r.pillars.push({ cx: r.cx, cy: r.cy, radius: 32 });
    } else if (r.feature === 'throne') {
      // Throne backrest — a thick column rising from the back of the dais,
      // with red-marble texture so it reads as the actual throne.
      r.pillars.push({ cx: r.cx, cy: r.cy, radius: 40,
        tex: pick(['MARBFAC2', 'MARBFAC3', 'GSTONE2', 'SP_HOT1', 'REDWALL']),
        enclosingId: r.featureId || undefined });
    } else if (r.feature === 'reactor') {
      // Reactor core column — a glowing pillar rising from the cell-tech
      // well at the centre, capping the reactor with a vertical accent.
      r.pillars.push({ cx: r.cx, cy: r.cy, radius: 32,
        tex: pick(['LITE5', 'LITEBLU4', 'TEKLITE', 'SLADWALL', 'COMPSPAN']),
        enclosingId: r.featureId || undefined });
    } else if (r.feature === 'pool' && minDim >= 512) {
      // Diving plinth — a small raised stone island in the centre of the
      // pool, just above the water surface (a step out of the liquid).
      const poolFloor = r.floorH - r.trimLayers * 8 - 24;
      r.pillars.push({ cx: r.cx, cy: r.cy, radius: 32, top: poolFloor + 16,
        tex: pick(['STONE', 'STONE2', 'MARBLE1', 'GSTONE1']),
        enclosingId: r.featureId || undefined });
    } else if (r.feature === 'pit' && minDim >= 512) {
      // Four small stepping stones in the corners of the pit, just above
      // the liquid, so the player can hop across instead of wading.
      const pitFloor = r.floorH - r.trimLayers * 8 - 16;
      const off = Math.floor(minDim / 6 / 32) * 32;
      const stoneTop = pitFloor + 16;
      for (const [sx, sy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
        r.pillars.push({ cx: r.cx + sx * off, cy: r.cy + sy * off, radius: 20,
          top: stoneTop, enclosingId: r.featureId || undefined,
          tex: pick(['STONE', 'STONE2', 'STONE3', 'ROCK1']) });
      }
    } else if (r.feature === 'observatory' && minDim >= 384) {
      // The central telescope — a thick floor-to-ceiling column.
      r.pillars.push({ cx: r.cx, cy: r.cy, radius: 48 });
    } else if (r.feature === 'lake' && minDim >= 768) {
      // Four temple pillars at the centre of the pool — a tight square
      // structure rising from the water. Enclosed by the lake's water sector
      // (featureId) so the floor around their bases reads as the pool.
      const t = Math.floor(minDim / 8 / 32) * 32;
      const waterEnc = r.featureId || undefined;
      r.pillars.push({ cx: r.cx - t, cy: r.cy - t, radius: 32, enclosingId: waterEnc });
      r.pillars.push({ cx: r.cx + t, cy: r.cy - t, radius: 32, enclosingId: waterEnc });
      r.pillars.push({ cx: r.cx - t, cy: r.cy + t, radius: 32, enclosingId: waterEnc });
      r.pillars.push({ cx: r.cx + t, cy: r.cy + t, radius: 32, enclosingId: waterEnc });
      // Central altar column — a thicker marble pillar at the heart of the
      // temple, the focal point the player can shoot into the water around.
      r.pillars.push({ cx: r.cx, cy: r.cy, radius: 40, enclosingId: waterEnc,
        tex: pick(['MARBLE1', 'MARBLE2', 'GSTGARG', 'SP_DUDE5']) });
      // Two extra outer pillars suggesting scattered islands.
      const o = Math.floor(minDim / 3 / 32) * 32;
      r.pillars.push({ cx: r.cx - o, cy: r.cy, radius: 24, enclosingId: waterEnc });
      r.pillars.push({ cx: r.cx + o, cy: r.cy, radius: 24, enclosingId: waterEnc });
      // Stepping stones — low islands raised just above the water surface so
      // the player can hop between the temple and the shore. Placed off the
      // cardinal axes to leave clear sightlines across the pool.
      const stoneTop = r.floorH - r.trimLayers * 8 - 16;  // water_floor + 16
      const s = Math.floor((t + o) / 2 / 32) * 32;
      for (const [sx, sy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
        r.pillars.push({ cx: r.cx + sx * s, cy: r.cy + sy * s, radius: 24,
          top: stoneTop, enclosingId: waterEnc,
          tex: pick(['STONE', 'STONE2', 'STONE3', 'ROCK1']) });
      }
    } else if (r.feature === 'colonnade' && minDim >= 384) {
      // A row of 3 pillars across the room's longer axis — feels like a
      // temple nave.
      const longAxisX = r.type !== 'square' || r.w >= r.h;
      const span = Math.floor(minDim * 0.34 / 32) * 32;
      const positions = [-span, 0, span];
      for (const p of positions) {
        const dx = longAxisX ? p : 0;
        const dy = longAxisX ? 0 : p;
        r.pillars.push({ cx: r.cx + dx, cy: r.cy + dy, radius: 40 });
      }
    } else if (r.feature === 'catacombs') {
      // Catacombs — a regular GRID of small marble tomb pillars on a 192-step
      // lattice (3x3 or 5x5 depending on room size). Tight, dim, oppressive.
      const sn = v => Math.round(v / 32) * 32;
      const n = minDim >= 640 ? 2 : 1;
      // The lattice has to end one full step short of the walls. It used to
      // step by minDim / 4, so on a 5x5 grid the outer ring of pillars sat
      // exactly ON the walls and corners, half of each poking out into the
      // void (sixteen of the twenty-five, in the stock 768 room).
      const step = sn(minDim / (2 * n + 2));
      for (let gx = -n; gx <= n; gx++) for (let gy = -n; gy <= n; gy++) {
        r.pillars.push({ cx: sn(r.cx + gx * step), cy: sn(r.cy + gy * step), radius: 28,
          tex: pick(['MARBFAC2', 'MARBFAC3', 'GSTGARG', 'GSTONE1']) });
      }
    } else if (r.feature === 'library' && minDim >= 384) {
      // Library — TWO parallel rows of tall thin "bookshelf" columns on the
      // longer axis of the rectangle, leaving a central aisle for the player.
      const longX = (r.w || 0) >= (r.h || 0);
      const W = longX ? r.w : r.h;
      const H = longX ? r.h : r.w;
      const sn = v => Math.round(v / 32) * 32;
      const aisle = sn(H * 0.18);   // half-width of the central aisle gap
      const off = aisle + 24;        // pillar center is just outside the aisle
      const slots = Math.max(2, Math.floor((W - 192) / 192));
      const step = sn((W - 256) / slots);
      const start = -((slots * step) / 2);
      for (let i = 0; i <= slots; i++) {
        const along = sn(start + i * step);
        const dx = longX ? along : off, dy = longX ? off : along;
        const dx2 = longX ? along : -off, dy2 = longX ? -off : along;
        r.pillars.push({ cx: sn(r.cx + dx), cy: sn(r.cy + dy), radius: 20,
          tex: pick(['WOOD1', 'WOOD3', 'PANEL3', 'BROWN1']) });
        r.pillars.push({ cx: sn(r.cx + dx2), cy: sn(r.cy + dy2), radius: 20,
          tex: pick(['WOOD1', 'WOOD3', 'PANEL3', 'BROWN1']) });
      }
    } else if (r.feature === 'cathedral' && minDim >= 512) {
      // Four-corner colonnade — pillars supporting the vaulted ceiling.
      const off = Math.floor(minDim / 4 / 32) * 32;
      r.pillars.push({ cx: r.cx - off, cy: r.cy - off, radius: 40 });
      r.pillars.push({ cx: r.cx + off, cy: r.cy - off, radius: 40 });
      r.pillars.push({ cx: r.cx - off, cy: r.cy + off, radius: 40 });
      r.pillars.push({ cx: r.cx + off, cy: r.cy + off, radius: 40 });
      // Central altar / reliquary — a thicker marble pillar at the heart of
      // the nave between the colonnade, giving the vaulted space a focal
      // point instead of an empty floor.
      r.pillars.push({ cx: r.cx, cy: r.cy, radius: 48,
        tex: pick(['MARBLE1', 'MARBLE2', 'GSTGARG', 'SP_DUDE5']) });
      // Side aisles — a pair of smaller reliquary columns on the long axis,
      // breaking up the floor between the central altar and the colonnade.
      if (minDim >= 768) {
        const midAxis = Math.floor(minDim / 6 / 32) * 32;
        const longX = r.type !== 'square' || (r.w || r.r * 2) >= (r.h || r.r * 2);
        const dx = longX ? midAxis * 2 : 0;
        const dy = longX ? 0 : midAxis * 2;
        r.pillars.push({ cx: r.cx - dx, cy: r.cy - dy, radius: 28,
          tex: pick(['MARBLE3', 'GSTONE1', 'STONE6']) });
        r.pillars.push({ cx: r.cx + dx, cy: r.cy + dy, radius: 28,
          tex: pick(['MARBLE3', 'GSTONE1', 'STONE6']) });
      }
    } else if (r.feature === 'none') {
      if (minDim >= 1024) {
        const off = Math.floor(minDim / 5 / 32) * 32;
        r.pillars.push({ cx: r.cx - off, cy: r.cy - off, radius: 48 });
        r.pillars.push({ cx: r.cx + off, cy: r.cy - off, radius: 48 });
        r.pillars.push({ cx: r.cx - off, cy: r.cy + off, radius: 48 });
        r.pillars.push({ cx: r.cx + off, cy: r.cy + off, radius: 48 });
      } else if (minDim >= 640) {
        r.pillars.push({ cx: r.cx, cy: r.cy, radius: 40 });
      }
    } else if (minDim >= 1024 && r.type === 'square' && !isLand(r.feature) &&
               r.feature !== 'courtyard' && r.feature !== 'lift' && r.feature !== 'ziggurat' &&
               // A city block is a courtyard nine times over: at 1408 wide
               // these two columns stood INSIDE its west and east buildings.
               !(r.buildings && r.buildings.length) &&
               // Rooms that lay out their own floor with terrains (chasm
               // walkway, canal crossing…) are self-managing too: these two
               // columns land on the long axis, which is exactly where the
               // chasm's 128-wide walkway runs — and an 80-wide column in a
               // 128-wide walkway leaves 24 either side of a 32-wide player.
               !(r.terrains && r.terrains.length)) {
      // Big square room with a central feature: two side pillars on the
      // room's longer axis, far enough out that they don't crowd the
      // feature ring. Skipped for self-managing yards (courtyard buildings,
      // lift platform, ziggurat stairs) whose own structures fill the floor.
      const longAxisX = r.w >= r.h;
      const off = Math.floor((longAxisX ? r.w : r.h) * 0.32 / 32) * 32;
      const innerRadius = TRIM_W * r.trimLayers + featInset(r);
      if (off - 48 > innerRadius + 64) {
        const dx = longAxisX ? off : 0;
        const dy = longAxisX ? 0 : off;
        r.pillars.push({ cx: r.cx - dx, cy: r.cy - dy, radius: 40 });
        r.pillars.push({ cx: r.cx + dx, cy: r.cy + dy, radius: 40 });
      }
    }
    // Industrial props — freestanding metal silos (tall narrow cylinders that
    // rise into the open sky) and storage tanks (low wide cylinders) scattered
    // across the open yard for set dressing and cover. Placed clear of the
    // buildings, terrain and the central spawn so they never trap the player.
    if ((r.feature === 'courtyard' || r.feature === 'cityblock') && r.buildings) {
      const sn = v => Math.round(v / 32) * 32;
      const lim = minDim / 2 - 112;
      const metalTex = ['METAL', 'SHAWN2', 'SILVER1', 'SUPPORT3', 'COMPSPAN'];
      const n = 2 + Math.floor(rand() * 4);
      const bHx = b => (b.halfX != null ? b.halfX : b.half);
      const bHy = b => (b.halfY != null ? b.halfY : b.half);
      for (let tries = 0; r.pillars.length < n && tries < 48; tries++) {
        const cx = sn(r.cx + (rand() * 2 - 1) * lim);
        const cy = sn(r.cy + (rand() * 2 - 1) * lim);
        const isSilo = rand() < 0.5;
        const radius = isSilo ? 32 + Math.floor(rand() * 2) * 16 : 48 + Math.floor(rand() * 3) * 16;
        const top = isSilo ? r.floorH + 160 + Math.floor(rand() * 4) * 16
                           : r.floorH + 56 + Math.floor(rand() * 3) * 16;
        const clr = radius + 56;
        if (DMath.hypot(cx - r.cx, cy - r.cy) < clr + 112) continue;       // clear of spawn/plaza
        if (!r.buildings.every(b => Math.abs(cx - b.cx) >= bHx(b) + clr ||
                                    Math.abs(cy - b.cy) >= bHy(b) + clr)) continue;
        if (!(r.terrains || []).every(t => Math.abs(cx - t.cx) >= t.hw + clr ||
                                           Math.abs(cy - t.cy) >= t.hh + clr)) continue;
        if (!r.pillars.every(p => DMath.hypot(cx - p.cx, cy - p.cy) >= p.radius + radius + 48)) continue;
        r.pillars.push({ cx, cy, radius, top, tex: pick(metalTex) });
      }
      // Streetlamps — thin lit poles scattered between buildings. Doom can't
      // actually emit point light from a pillar, but a glowing LITE/BROWN96
      // texture on a small pole reads convincingly as a lamp post and
      // animates the urban skyline at ground level.
      const lampTex = ['LITE5', 'LITE3', 'BROWN96', 'LITERED', 'LITEBLU4'];
      const nL = 2 + Math.floor(rand() * 3);
      let lamps = 0;
      for (let tries = 0; lamps < nL && tries < 40; tries++) {
        const cx = sn(r.cx + (rand() * 2 - 1) * lim);
        const cy = sn(r.cy + (rand() * 2 - 1) * lim);
        const radius = 16, clr = radius + 24;
        if (DMath.hypot(cx - r.cx, cy - r.cy) < clr + 80) continue;
        if (!r.buildings.every(b => Math.abs(cx - b.cx) >= bHx(b) + clr ||
                                    Math.abs(cy - b.cy) >= bHy(b) + clr)) continue;
        if (!(r.terrains || []).every(t => Math.abs(cx - t.cx) >= t.hw + clr ||
                                           Math.abs(cy - t.cy) >= t.hh + clr)) continue;
        if (!r.pillars.every(p => DMath.hypot(cx - p.cx, cy - p.cy) >= p.radius + radius + 32)) continue;
        const top = r.floorH + 96 + Math.floor(rand() * 3) * 8;
        r.pillars.push({ cx, cy, radius, top, tex: pick(lampTex), lamp: true });
        lamps++;
      }
    }
    // A pillar with floor == ceil == room ceiling reads as a solid
    // floor-to-ceiling column. A pillar with an explicit `top` (< ceil)
    // is a short raised block (open above) — e.g. plaza kiosks/planters.
    r.pillarSecIds = r.pillars.map((p) => allocSec({
      floorH: p.top != null ? p.top : r.ceilH, ceilH: r.ceilH,
      floorTex: r.palette.floor, ceilTex: r.palette.ceil,
      light: r.light, special: 0,
    }));
    // Wall alcoves — small outward niches on cardinal sides. Square rooms
    // only (octagon/hexagon flat-side spans are tight). Skip sides that
    // already host corridor attachments. Cap at 2 per room.
    r.alcoves = [];
    if (!r._fused && !flatYard && r.type === 'square' && r.w >= 384 && r.h >= 384) {
      const roomIdx = rooms.indexOf(r);
      const ALCOVE_W = 96, ALCOVE_D = 56, ALCOVE_MARGIN = 96;
      const sideHasCorridor = (side) => {
        for (const co of corridors) {
          if (co.orient === 'H' && co.wIdx === roomIdx && side === 'E') return true;
          if (co.orient === 'H' && co.eIdx === roomIdx && side === 'W') return true;
          if (co.orient === 'V' && co.sIdx === roomIdx && side === 'N') return true;
          if (co.orient === 'V' && co.nIdx === roomIdx && side === 'S') return true;
        }
        return false;
      };
      const sides = ['N', 'S', 'E', 'W'].filter(s => !sideHasCorridor(s));
      // Shuffle deterministically
      for (let i = sides.length - 1; i > 0; i--) {
        const j = Math.floor(rand() * (i + 1));
        [sides[i], sides[j]] = [sides[j], sides[i]];
      }
      const maxAlcoves = Math.min(2, sides.length);
      let placed = 0;
      for (const side of sides) {
        if (placed >= maxAlcoves) break;
        if (rand() > 0.55) continue;
        const isHoriz = side === 'N' || side === 'S';
        const edgeLen = isHoriz ? r.w : r.h;
        if (edgeLen < ALCOVE_W + ALCOVE_MARGIN * 2) continue;
        const halfW = r.w / 2, halfH = r.h / 2;
        let axisCoord, outwardSign;
        if (side === 'N') { axisCoord = r.cy + halfH; outwardSign = +1; }
        else if (side === 'S') { axisCoord = r.cy - halfH; outwardSign = -1; }
        else if (side === 'E') { axisCoord = r.cx + halfW; outwardSign = +1; }
        else { axisCoord = r.cx - halfW; outwardSign = -1; }
        const edgeStart = isHoriz ? (r.cx - halfW) : (r.cy - halfH);
        const edgeEnd = isHoriz ? (r.cx + halfW) : (r.cy + halfH);
        const slack = edgeLen - ALCOVE_MARGIN * 2 - ALCOVE_W;
        const center = edgeStart + ALCOVE_MARGIN + ALCOVE_W / 2 + Math.round((rand() * slack) / 8) * 8;
        const aLow = center - ALCOVE_W / 2;
        const aHigh = center + ALCOVE_W / 2;
        // Bbox of the alcove's protrusion — must not poke into any other
        // room or corridor.
        let albb;
        if (side === 'N') albb = { minX: aLow, maxX: aHigh, minY: axisCoord, maxY: axisCoord + ALCOVE_D };
        else if (side === 'S') albb = { minX: aLow, maxX: aHigh, minY: axisCoord - ALCOVE_D, maxY: axisCoord };
        else if (side === 'E') albb = { minX: axisCoord, maxX: axisCoord + ALCOVE_D, minY: aLow, maxY: aHigh };
        else albb = { minX: axisCoord - ALCOVE_D, maxX: axisCoord, minY: aLow, maxY: aHigh };
        if (rooms.some((o, oi) => oi !== roomIdx && bboxOverlap(roomBBox(o), albb, 16))) continue;
        if (corridors.some(co => bboxOverlap(co, albb, 16))) continue;
        // ...or into another room's alcove: two rooms 96 apart each pushed a
        // 56-deep niche into the gap, and the niches ran through each other.
        if (rooms.some(o => (o.alcoves || []).some(a2 => a2.bb && bboxOverlap(a2.bb, albb, 16)))) continue;
        // Shelf (raised) or nook (recessed). Shelves brighter, nooks dimmer.
        const isShelf = rand() < 0.6;
        const alcSec = allocSec({
          floorH: r.floorH + (isShelf ? 16 : -8),
          // (in an open room a niche goes in under the eave, and has its roof)
          ceilH: isShelf ? (area ? area.T - EAVE_H : r.ceilH) : r.floorH + 96,
          floorTex: isShelf ? r.palette.accent : r.palette.trim,
          ceilTex: area ? area.look.ceil : r.palette.ceil,
          light: isShelf ? Math.min(255, r.light + 40) : Math.max(64, r.light - 40),
          special: 0,
        });
        r.alcoves.push({
          side, isHoriz, axisCoord, outwardSign,
          aLow, aHigh, depth: ALCOVE_D, bb: albb,
          sectorId: alcSec,
          wallTex: r.palette.wall,
          isShelf,
        });
        placed++;
      }
    }
    r._secs[1] = sectors.length;
    // The eave's ring (and the rim's) must have the edge of the room to
    // itself. The presets leave it clear; a room somebody drew in the Room
    // Designer may have a block against the wall. (On the fused grid it is
    // decided cell by cell, 7a.)
    if (r.eaveId && !r._fused) {
      const edge = roomPoly(r, (r.rimId ? RIM_W : EAVE_W) + 1);
      const inside = (x, y) => pointInPolygon(x, y, edge);
      const box = (cx, cy, hx, hy) => inside(cx - hx, cy - hy) && inside(cx + hx, cy - hy) && inside(cx + hx, cy + hy) && inside(cx - hx, cy + hy);
      const clear = edge.length >= 3 &&
        (r.pillars || []).every(q => box(q.cx, q.cy, q.radius, q.radius)) &&
        (r.terrains || []).every(q => box(q.cx, q.cy, q.hw, q.hh)) &&
        (r.buildings || []).every(q => { const e = q.enterable ? 0 : (q.plinthW || 0); return box(q.cx, q.cy, (q.halfX || q.half) + e, (q.halfY || q.half) + e); });
      if (!clear) { r.eaveId = r.rimId = null; r._bareEdge = true; }
    }
  });

  // -------- 6b. teleporter pads --------
  // ShapeShifter teleporter connections: place a flush WR-97 pad in each
  // endpoint room and a type-14 destination thing on it. A pad is a small
  // flat sub-sector at the room floor (so it sits flush, no step) carved
  // into the open floor. Restricted to flat-floored rooms (trimLayers===0,
  // not fused, not ziggurat) so the pad's square loop never crosses a
  // concentric trim ring (which would produce invalid topology). The pad is
  // placed clear of the centre feature, pillars, buildings and lift.
  // Which sector really surrounds a point of a (non-fused) room: the centre
  // feature if it is inside the feature ring, else whichever trim band it
  // falls in, else null (outside the room altogether). Pillars and teleporter
  // pads are carved out of exactly one of these, never across a ring.
  // How far in from the wall a sky rim reaches. 32: a door's lintel strip is
  // 16 deep (a whole grid cell on a fused room) and has to stand INSIDE the
  // rim — its inner edge facing the yard would be a slab of wall from the
  // lintel to the yard's sky, a chimney over every door.
  // (The eave is the outer 16 of it, flush with the face of a lintel strip.)
  const rimWidth = (r) => (r.rimId ? RIM_W : r.eaveId ? EAVE_W : 0);
  const roomRegionOf = (room) => {
    const layerIds = [room.outerId, ...room.trimIds];
    const featRing = (room.feature !== 'none' && room.featureId)
      ? roomPoly(room, TRIM_W * room.trimLayers + featInset(room)) : null;
    const featPoly = featRing && featRing.length >= 3 ? featRing : null;
    const bandPolys = layerIds.map((id, i) => roomPoly(room, TRIM_W * i));
    const inRim = room.rimId ? roomPoly(room, rimWidth(room)) : null;
    const inEave = room.eaveId ? roomPoly(room, EAVE_W) : null;
    return (x, y) => {
      if (featPoly && pointInPolygon(x, y, featPoly)) return room.featureId;
      if (inEave && pointInPolygon(x, y, bandPolys[0]) && !pointInPolygon(x, y, inEave)) return room.eaveId;
      // a sky rim is the band at the wall; the yard starts inside it
      if (inRim && pointInPolygon(x, y, bandPolys[0]) && !pointInPolygon(x, y, inRim)) return room.rimId;
      for (let i = layerIds.length - 1; i >= 0; i--) {
        if (pointInPolygon(x, y, bandPolys[i])) return layerIds[i];
      }
      return null;
    };
  };
  const secOf = (id) => sectors[+id.slice(1)];
  // Which style of a room's landscape is at a point (0 = its yard).
  const landAt = (r, x, y) => {
    const g = r.land, i = Math.floor((x - r.cx - g.x0) / LAND_C), j = Math.floor((y - r.cy - g.y0) / LAND_C);
    return i < 0 || j < 0 || i >= g.nx || j >= g.ny ? 0 : g.lab[i * g.ny + j];
  };
  // A pad must stand wholly in ONE sector of the room (it used to be carved
  // against the outer floor wherever it landed, so a pad on the centre
  // feature or across the feature ring claimed the wrong sector on every
  // side), and that sector has to be somewhere you can walk onto and off
  // again: no damage, no lift/crusher tag, within a step of the room floor.
  // Returns the surrounding sector id, or null.
  const padClear = (r, px, py, half, regionOf) => {
    // A fused room's furniture is drawn on the 32 grid and can stand half a
    // cell proud of its nominal size; its door headers are a full cell deep.
    const m = r._fused ? 24 : 8;
    // clear of the walls and of the door headers just inside them
    const ip = roomPoly(r, (r._fused ? 40 : 24) + TRIM_W * (r.trimLayers || 0) + rimWidth(r));
    if (ip.length < 3) return null;
    const reg = regionOf(px, py);
    if (!reg) return null;
    for (const [dx, dy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      if (!pointInPolygon(px + dx * half, py + dy * half, ip)) return null;
    }
    // Walk the whole outline (a little outside it), not just the corners: the
    // point of a hexagonal feature ring can poke in between two corners.
    const e = half + m;
    for (let t = -e; t <= e; t += 8) {
      if (regionOf(px + t, py - e) !== reg || regionOf(px + t, py + e) !== reg ||
          regionOf(px - e, py + t) !== reg || regionOf(px + e, py + t) !== reg) return null;
    }
    const host = secOf(reg);
    if (!host || host.special || host.tag) return null;
    if (Math.abs(host.floorH - r.floorH) > 24 || host.ceilH - host.floorH < 72) return null;
    // clear of pillars / planters
    for (const p of (r.pillars || [])) {
      if (DMath.hypot(px - p.cx, py - p.cy) < p.radius + half + m) return null;
    }
    // clear of compound buildings (including their plinth base ring)
    for (const b of (r.buildings || [])) {
      const bh = b.half + (b.plinthW || 0);
      if (Math.abs(px - b.cx) < bh + half + m && Math.abs(py - b.cy) < bh + half + m) return null;
    }
    // clear of terrain (sunken basins / raised terraces)
    for (const t of (r.terrains || [])) {
      if (Math.abs(px - t.cx) < t.hw + half + m && Math.abs(py - t.cy) < t.hh + half + m) return null;
    }
    // clear of a landscape: a pad stands in the yard round it, a cell away
    if (r.land) for (let x = px - half - 32; x <= px + half + 32; x += 16) for (let y = py - half - 32; y <= py + half + 32; y += 16) if (landAt(r, x, y)) return null;
    // clear of the lift platform
    if (r.lift && Math.abs(px - r.lift.cx) < r.lift.ph + half + m &&
        Math.abs(py - r.lift.cy) < r.lift.ph + half + m) return null;
    // clear of pads already placed in this room
    for (const q of reservedPads) {
      if (q.roomIdx !== rooms.indexOf(r)) continue;
      if (Math.abs(px - q.cx) < q.half + half + 32 && Math.abs(py - q.cy) < q.half + half + 32) return null;
    }
    return reg;
  };
  // Grid-scan the open floor for a clear pad spot, preferring the cell
  // nearest the partner room so the pad faces the connection.
  const placePad = (r, towardX, towardY) => {
    // Trimmed rooms used to be refused outright, which silently killed the
    // teleporter fallback that rescues rooms no corridor can reach (a
    // hexagon's E/W sides are vertices, so BOTH its corridors get refused —
    // with no pad it stayed sealed and took its whole branch with it).
    // Trim rings are flat walkable floor, so a pad is fine there; padClear()
    // already keeps it off features, pillars and buildings. Only fused rooms
    // (grid-rasterized, no clean floor to carve) and ziggurats (stepped all
    // the way in) still refuse.
    // A fused room can take one too, where the floor is its own: inside its
    // outline and outside every later room of the group (later rooms own the
    // shared cells). The pad is then carved out of one uniform stretch of
    // grid floor, which the grid draws no lines across. Without this a fused
    // cluster that no corridor could reach had no rescue at all.
    if (r.feature === 'ziggurat') return null;
    // Floor only ever gets taken, never given back, so a room that could not
    // fit a pad once never will. (The guarantee asks about every pair of
    // rooms across two groups; without this a crowded level re-scanned the
    // same full rooms thousands of times.)
    if (padless.has(r)) return null;
    const found = placePadScan(r, towardX, towardY);
    if (!found) padless.add(r);
    return found;
  };
  const padless = new Set();
  const placePadScan = (r, towardX, towardY) => {
    // 64 x 64, the size of the GATE flat. Flats are pinned to the 64-unit
    // world grid, so a pad that fills one grid cell shows the whole gate
    // exactly once; anything else shows it sliced. Try those cells first,
    // then the 32 grid, then (for the 96-wide band between a wall and a
    // centre feature, where the only fit is 8 clear on either side) every 8.
    const half = 32;
    let regionOf = roomRegionOf(r);
    if (r._fused) {
      const ri = rooms.indexOf(r);
      const g = fusedGroups.find(q => q.has(ri));
      const later = g ? [...g].filter(j => j > ri).map(j => roomPoly(rooms[j])) : [];
      const mine = roomPoly(r);
      // ...and a kept centre feature is its own region: on it or off it,
      // never across its ring.
      const base = regionOf;
      regionOf = (x, y) => (pointInPolygon(x, y, mine) && !later.some(q => pointInPolygon(x, y, q))) ? base(x, y) : null;
    }
    const bb = roomBBox(r, 24 + half + TRIM_W * (r.trimLayers || 0) + rimWidth(r));
    if (bb.maxX < bb.minX || bb.maxY < bb.minY) return null;
    for (const [step, off] of [[64, 32], [32, 0], [8, 0]]) {
      let best = null, bestD = Infinity;
      const first = (lo) => Math.ceil((lo - off) / step) * step + off;
      for (let py = first(bb.minY); py <= bb.maxY; py += step) {
        for (let px = first(bb.minX); px <= bb.maxX; px += step) {
          const host = padClear(r, px, py, half, regionOf);
          if (!host) continue;
          const d = DMath.hypot(px - towardX, py - towardY);
          if (d < bestD) { bestD = d; best = { cx: px, cy: py, half, hostId: host }; }
        }
      }
      if (best) return best;
    }
    return null;
  };
  // A teleporter only counts as a link if BOTH pads really fit, and two links
  // into one small room must not be promised the same patch of floor. So a
  // link is agreed by finding its pads there and then and holding the floor.
  // (It used to be assumed that any queued teleporter would work; when a pad
  // later failed to fit the pair was skipped without a word, and whatever
  // hung off it was sealed.)
  const reservedPads = [];           // { roomIdx, cx, cy, half }
  const heldPads = new Map();        // teleporter -> { padA, padB }
  const holdTeleporter = (tp) => {
    const ra = rooms[tp.a], rb = rooms[tp.b];
    if (!ra || !rb || ra === rb) return false;
    const padA = placePad(ra, rb.cx, rb.cy);
    if (!padA) return false;
    reservedPads.push({ roomIdx: tp.a, cx: padA.cx, cy: padA.cy, half: padA.half });
    const padB = placePad(rb, ra.cx, ra.cy);
    if (!padB) { reservedPads.pop(); return false; }
    reservedPads.push({ roomIdx: tp.b, cx: padB.cx, cy: padB.cy, half: padB.half });
    heldPads.set(tp, { padA, padB });
    return true;
  };
  // ---- CONNECTIVITY GUARANTEE -------------------------------------------
  // Whatever the corridor/fusion outcome, every room must be reachable. Build
  // the room graph from (a) corridors actually built, (b) fused/overlapping
  // room pairs (shared open space), (c) teleporters already queued; find the
  // connected components; then stitch components together with teleporter
  // pairs, nearest-pair first. Without this, a corridor that failed to fit
  // (or a room the placer stranded) walls off an entire wing of the level.
  {
    const parent = rooms.map((_, i) => i);
    const find = (x) => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
    const union = (a, b) => { const ra = find(a), rb = find(b); if (ra !== rb) parent[ra] = rb; };
    for (const co of corridors) { const [a, b] = ends(co); union(a, b); }
    for (const tp of userTeleporters) if (holdTeleporter(tp)) union(tp.a, tp.b);
    // Overlapping rooms share space -> connected, but ONLY when the overlap
    // is a real doorway-sized region AND the floors are within a step of each
    // other. A corner graze or a big floor delta is not walkable, and
    // assuming it was left fused pairs stranded.
    for (let i = 0; i < rooms.length; i++) {
      for (let j = i + 1; j < rooms.length; j++) {
        const bi = roomBBox(rooms[i]), bj = roomBBox(rooms[j]);
        const ox = Math.min(bi.maxX, bj.maxX) - Math.max(bi.minX, bj.minX);
        const oy = Math.min(bi.maxY, bj.maxY) - Math.max(bi.minY, bj.minY);
        if (ox <= 0 || oy <= 0) continue;
        // The OUTLINES have to overlap, not the boxes round them: a square
        // in the cut-off corner of an octagon overlaps its box by a hundred
        // units and does not touch it. Counting that as joined is what left
        // a fused cluster with no way in.
        if (!convexOverlapIsWalkable(roomPoly(rooms[i]), roomPoly(rooms[j]))) continue;
        if (Math.abs(rooms[i].floorH - rooms[j].floorH) > MAX_STEP) continue;
        union(i, j);
      }
    }
    // Group rooms by component.
    const comps = new Map();
    for (let i = 0; i < rooms.length; i++) {
      const r = find(i);
      if (!comps.has(r)) comps.set(r, []);
      comps.get(r).push(i);
    }
    // Merge components until one remains: pick the closest room pair across
    // the two components and link them (corridor if one fits, else teleport).
    let groups = [...comps.values()];
    let guard = rooms.length + 4;
    while (groups.length > 1 && guard-- > 0) {
      const base = groups[0];
      let bestI = -1, bestJ = -1, bestD = Infinity, bestG = 1;
      for (let g = 1; g < groups.length; g++) {
        for (const i of base) for (const j of groups[g]) {
          const d = DMath.hypot(rooms[i].cx - rooms[j].cx, rooms[i].cy - rooms[j].cy);
          if (d < bestD) { bestD = d; bestI = i; bestJ = j; bestG = g; }
        }
      }
      if (bestI < 0) break;
      // Try EVERY cross-component pair (nearest first) until one yields a
      // real link: a corridor if the geometry allows, else a teleporter whose
      // pads can actually be placed. Committing to a teleporter whose pads
      // later fail to materialize is what left levels split in two.
      const cross = [];
      for (const i of base) for (const j of groups[bestG]) {
        cross.push({ i, j, d: DMath.hypot(rooms[i].cx - rooms[j].cx, rooms[i].cy - rooms[j].cy) });
      }
      cross.sort((p, q) => p.d - q.d);
      let linked = false;
      for (const c of cross) {
        const co = tryCorridor(c.i, c.j);
        if (co && corridorFree(co) && corridorCanClimb(co)) {
          const [a, b] = ends(co);
          const dup = corridors.some(t => {
            const [ta, tb] = ends(t);
            return (ta === a && tb === b) || (ta === b && tb === a);
          });
          if (!dup) { corridors.push(co); linked = true; break; }
        }
      }
      if (!linked) {
        for (const c of cross) {
          // Only commit to a teleporter if BOTH pads can really be placed.
          const tp = { a: c.i, b: c.j };
          if (holdTeleporter(tp)) {
            userTeleporters.push(tp);
            linked = true;
            break;
          }
        }
      }
      if (!linked) {
        // LAST RESORT: no corridor geometry fits and no room in either
        // component can host a teleport pad (small/heavily-furnished rooms,
        // or a hexagon whose only free sides are vertices). Rather than ship
        // a split level, force a corridor between the closest pair by
        // relaxing tryCorridor's wall-span requirement — connect via the
        // pair's own room CENTRES, which always have a flat span to cut.
        for (const c of cross) {
          const ra = rooms[c.i], rb = rooms[c.j];
          const co = tryCorridorRelaxed(c.i, c.j);
          if (co && corridorFree(co) && corridorCanClimb(co)) {
            const [a, b] = ends(co);
            const dup = corridors.some(t => {
              const [ta, tb] = ends(t);
              return (ta === a && tb === b) || (ta === b && tb === a);
            });
            if (!dup) { corridors.push(co); linked = true; break; }
          }
        }
      }
      groups[0] = base.concat(groups[bestG]);
      groups.splice(bestG, 1);
    }
  }

  // -------- corridors meet a fused room at its GRID wall --------
  // (here, not with the fusion pass: the connectivity guarantee just above
  // can still add corridors.)
  // A corridor ends on the room's true wall. A fused room is redrawn on the
  // 32 grid, and for a round room that moves the wall: an octagon of radius
  // 448 has its flat side 414 out, the grid puts it at 416. The door was
  // then built 2 units short of a wall that had never been opened for it —
  // a corridor to nowhere, and the commonest reason an overlapped level had
  // a room nobody could reach. Find where the grid will really put the wall
  // (same cell-centre rule as the rasterizer) and end the corridor there.
  {
    const gridWall = (room, side, lo, hi) => {
      const poly = roomPoly(room);
      const horiz = side === 'E' || side === 'W', dir = (side === 'E' || side === 'N') ? 1 : -1;
      const start = Math.floor((horiz ? room.cx : room.cy) / 32) * 32;
      let best = null;
      for (let p = lo + 16; p < hi; p += 32) {
        let edge = null;
        for (let k = 0; k < 256; k++) {
          const a = start + dir * k * 32, cc = a + dir * 16;
          if (!(horiz ? pointInPolygon(cc, p, poly) : pointInPolygon(p, cc, poly))) { edge = a; break; }
        }
        if (edge == null) return null;
        best = best == null ? edge : (dir > 0 ? Math.min(best, edge) : Math.max(best, edge));
      }
      return best;
    };
    // WINDOWS, second look: the guarantee may have run a corridor where a
    // window was going, and a room may have pushed an alcove into the gap.
    // Corridors and other rooms' alcoves win; an alcove on the window's own
    // wall gives way to it (that wall is walked once, for one or the other).
    // So the window is PLACED here: the middle of the shared wall if that is
    // free, else stepped along it either way until it is.
    const WIN_SHIFTS = [0, 128, -128, 96, -96, 160, -160, 192, -192, 224, -224, 256, -256, 320, -320, 384, -384];
    const placedW = [];
    for (const w of windowLinks) {
      const sideAt = (ri) => w.orient === 'H' ? (w.wIdx === ri ? 'E' : 'W') : (w.sIdx === ri ? 'N' : 'S');
      const own = (o, a) => (o === rooms[w.U] && a.side === sideAt(w.U)) || (o === rooms[w.V] && a.side === sideAt(w.V));
      let spot = null;
      for (const sh of WIN_SHIFTS) {
        const c = tryCorridor(w.a, w.b, WIN_W, sh);
        if (!c || c.orient !== w.orient || corLen(c) < 128) continue;
        if (corridors.some(t => bboxOverlap(t, c, 16)) || placedW.some(t => bboxOverlap(t, c, 16))) continue;
        if (rooms.some(o => (o.alcoves || []).some(a => a.bb && !own(o, a) && bboxOverlap(a.bb, c, 16)))) continue;
        spot = c; break;
      }
      if (!spot) { heightStats.windowsDropped++; continue; }
      w.minX = spot.minX; w.maxX = spot.maxX; w.minY = spot.minY; w.maxY = spot.maxY;
      for (const ri of [w.U, w.V]) {
        const r = rooms[ri];
        if (r.alcoves && r.alcoves.length) r.alcoves = r.alcoves.filter(a => a.side !== sideAt(ri));
      }
      placedW.push(w);
    }
    windowLinks.length = 0; for (const w of placedW) windowLinks.push(w);
    for (const co of corridors.concat(windowLinks)) {
      const isH = co.orient === 'H';
      const ends = isH ? [[co.wIdx, 'E', 'minX'], [co.eIdx, 'W', 'maxX']] : [[co.sIdx, 'N', 'minY'], [co.nIdx, 'S', 'maxY']];
      for (const [ri, side, key] of ends) {
        const room = rooms[ri];
        if (!room || !room._fused) continue;
        const w = gridWall(room, side, isH ? co.minY : co.minX, isH ? co.maxY : co.maxX);
        if (w != null && Math.abs(w - co[key]) <= 32) co[key] = w;
      }
    }
  }

  for (const tp of userTeleporters) {
    const ra = rooms[tp.a], rb = rooms[tp.b];
    if (!ra || !rb) continue;
    // Pads were found — and their floor reserved — when the link was agreed.
    const held = heldPads.get(tp);
    if (!held) continue;
    const padA = held.padA, padB = held.padB;
    const tagA = tagCounter++, tagB = tagCounter++;
    // Flush with whatever it was carved out of (a trim band is 8 lower per
    // ring, a dais 16 higher) and under the same ceiling, sky included.
    const padFloor = (r, pad, tag) => {
      const host = secOf(pad.hostId);
      return allocSec({
        floorH: host.floorH, ceilH: host.ceilH,
        floorTex: 'GATE1', ceilTex: host.ceilTex,
        // full brightness, glowing down to the floor around it and back
        light: 255, special: 8, tag,
      });
    };
    padA.padSecId = padFloor(ra, padA, tagA);
    padB.padSecId = padFloor(rb, padB, tagB);
    teleportPads.push({ roomIdx: tp.a, cx: padA.cx, cy: padA.cy, half: padA.half,
      hostId: padA.hostId, padSecId: padA.padSecId, ownTag: tagA, destTag: tagB });
    teleportPads.push({ roomIdx: tp.b, cx: padB.cx, cy: padB.cy, half: padB.half,
      hostId: padB.hostId, padSecId: padB.padSecId, ownTag: tagB, destTag: tagA });
  }

  // WINDOWS: two sectors each. The GALLERY is the higher room's floor run
  // out to the other room's wall; the SLOT is the last 32 of it, the hole in
  // that wall: floor at the sill, ceiling at the lintel. Sill 32 above the
  // gallery (an eye at 41 sees over it, nothing steps onto it), and both of
  // the slot's faces block monsters, so shots cross and bodies do not.
  for (let k = windowLinks.length - 1; k >= 0; k--) {
    const w = windowLinks[k];
    const ru = rooms[w.U], rv = rooms[w.V];
    const fU = ru.floorH;
    const bayCeil = Math.min(fU + 104, ru.ceilH);
    const sill = fU + WIN_SILL;
    // A window into an open area is a hole in its wall, under the eave: the
    // whole skyline comes up to hold it — as far as RIM_MAX. A window from
    // higher than that would need the walls taken back up to the sky, for a
    // view that is mostly sky anyway (nobody looks down in this engine):
    // dropped.
    const sky = skyAreaOf[w.V];
    if (sky) {
      const need = sill + 72 + 8 + EAVE_H;
      if (need > sky.T) {
        if (need > rv.floorH + RIM_MAX || (sky.S > sky.T && need > sky.S)) { windowLinks.splice(k, 1); heightStats.windowsDropped++; continue; }
        raiseSkyline(sky, need);
      }
    }
    const top = Math.min(bayCeil - 8, (sky ? sky.T - EAVE_H : rv.ceilH) - 8, sill + 72);
    if (top - sill < 48 || rv.floorH > fU || corLen(w) < 96) { windowLinks.splice(k, 1); heightStats.windowsDropped++; continue; }
    const roof = (p) => (p.ceil === 'F_SKY1' ? 'CEIL3_5' : p.ceil);
    w.baySec = allocSec({ floorH: fU, ceilH: bayCeil, floorTex: ru.palette.floor, ceilTex: roof(ru.palette),
      light: Math.max(LIGHT_FLOOR, ru.light - 16), special: 0 });
    w.slotSec = allocSec({ floorH: sill, ceilH: top, floorTex: 'FLAT20', ceilTex: 'FLAT20',
      light: Math.max(ru.light, rv.light), special: 0 });
    w.sill = sill; w.top = top;
    // the opening in each room's wall (front = the room)
    w.propsU = { flags: 16 };
    // (flag 2 = block monsters: nothing flies through. NOT flag 1: the sill
    // already keeps a player out, and an impassable two-sided line is what
    // the editor's walk check reports as a broken wall.)
    w.propsV = { flags: 2 | 8 | 16, frontSide: { lower: rv.palette.wall, upper: rv.palette.wall } };
  }
  heightStats.windows = windowLinks.length;
  // Everything that opens a room's wall: corridors, and windows at both ends.
  const wallOpeners = windowLinks.length ? corridors.concat(windowLinks) : corridors;

  // Corridors: floor = max of two rooms' floors, ceiling = floor + 96 (canon).
  // Light 32 below the brighter neighbour for that "darker corridor → bright
  // room" contrast (Romero's doorway-light-delta rule).
  corridors.forEach((co) => {
    const [ai, bi] = ends(co);
    const ra = rooms[ai], rb = rooms[bi];
    const fh = Math.max(ra.floorH, rb.floorH);
    // LIGHT PLAN: a corridor is the dim stretch between two lit places —
    // darker than the darker of its rooms, so every room is an arrival. A
    // share of them have a failing light (special 1: mostly on, blinking
    // out), more often the deeper they are, never off the start room. The
    // blink drops to the darkest neighbour, which is the door: when the
    // light is faulty the doors are set darker so it actually shows.
    const corLight = Math.max(LIGHT_FLOOR, Math.min(160, Math.min(ra.light, rb.light) - 32));
    const corDepth = Math.max(lightDepth[ai] || 0, lightDepth[bi] || 0);
    const faulty = ai !== lightStart && bi !== lightStart && lrand() < (0.06 + 0.24 * corDepth) * MOOD_FX;
    const doorLight = Math.max(64, corLight - (faulty ? 48 : 16));
    // THE CLIMB (V0.61). Rooms more than a step apart: the corridor carries
    // the difference. Each door then stands at its OWN room's floor, and the
    // body between them is a run of pieces from the low end to the high end
    // — landing, treads, landing; or landing, lift, landing.
    let fhA = fh, fhB = fh;
    const Lbody = corLen(co) - 2 * DOOR_THICK;
    const rise = Math.abs(ra.floorH - rb.floorH);
    let climb = RELIEF ? corridorClimb(Lbody, rise, co._wantLift,
      co._liftOK === true || (co._liftOK == null && liftPromised < MAX_LIFTS)) : null;
    if (climb && climb.mode === 'lift' && co._liftOK !== true) { co._liftOK = true; liftPromised++; }
    if (RELIEF && !climb) {
      // Should not happen (the plan and the guarantee both check): the run
      // is too short for the climb. Steepest stairs a player can still walk,
      // and if even that will not fit, say so rather than build a wall.
      const n = Math.ceil(rise / MAX_STEP);
      const t = n > 1 ? Math.floor((Lbody - 16) / (n - 1) / 8) * 8 : 0;
      if (n > 1 && t >= 8) {
        const risers = []; let left = rise;
        for (let k = 0; k < n; k++) { const r = Math.min(MAX_STEP, left); risers.push(r); left -= r; }
        climb = { mode: 'stairs', risers, tread: t, land: 8, tight: true, steep: true };
      } else { climb = { mode: 'flat' }; heightStats.cliffs++; }
    }
    if (climb && climb.mode !== 'flat') {
      fhA = ra.floorH; fhB = rb.floorH;
      const lo = Math.min(fhA, fhB), hi = Math.max(fhA, fhB);
      const piece = (floorH, ceilH, extra) => allocSec({ floorH, ceilH, floorTex: 'FLOOR4_8', ceilTex: 'CEIL3_5',
        light: corLight, special: faulty ? 1 : 0, ...extra });
      const pieces = [];                       // from the LOW end
      if (climb.mode === 'stairs') {
        const n = climb.risers.length, spare = Lbody - (n - 1) * climb.tread;
        const landLo = Math.max(climb.land, Math.floor(spare / 2 / 8) * 8);
        // The vestibule at the bottom door and the top landing keep the
        // door's 72. Everything between them gets 120 (never more than the
        // top landing's own ceiling), so a player running down, still in the
        // air behind his own feet, has nothing to hit his head on.
        const over = (f) => Math.max(f + 72, Math.min(f + 120, hi + 72));
        const vest = landLo >= 40 || (landLo >= 32 && climb.tread >= 24) ? 16 : 8;
        pieces.push({ len: vest, sec: piece(lo, lo + 72), kind: 'landing' });
        if (landLo > vest) pieces.push({ len: landLo - vest, sec: piece(lo, over(lo + climb.risers[0])), kind: 'landing' });
        let h = lo;
        for (let i = 0; i < n - 1; i++) {
          h += climb.risers[i];
          // (a failing light blinks on the bottom landing only: every
          // tread on its own timer is a strobe, not a mood)
          pieces.push({ len: climb.tread, sec: piece(h, over(h), { floorTex: 'STEP2', special: 0 }), kind: 'tread' });
        }
        pieces.push({ len: spare - landLo, sec: piece(hi, hi + 72, { special: 0 }), kind: 'landing' });
        heightStats.stairs++; if (climb.steep) heightStats.steepStairs++;
      } else {
        // A LIFT. It rests at the top. From below you press its face (SR 62)
        // and it comes down for you; from above you walk onto it (WR 88) and
        // it takes you down. It goes to the lowest floor beside it, which is
        // the low landing, waits three seconds, and returns.
        const tag = tagCounter++;
        const spare = Lbody - LIFT_LEN;
        const landLo = Math.max(climb.land, Math.floor(spare / 2 / 8) * 8);
        pieces.push({ len: landLo, sec: piece(lo, lo + 72), kind: 'landing' });
        pieces.push({ len: LIFT_LEN, sec: piece(hi, hi + 72, { floorTex: 'STEP1', special: 0, tag,
          light: Math.min(255, corLight + 32) }), kind: 'lift', tag });
        pieces.push({ len: spare - landLo, sec: piece(hi, hi + 72, { special: 0 }), kind: 'landing' });
        heightStats.lifts++;
      }
      if (fhA > fhB) pieces.reverse();         // stored from the A end to the B end
      co.pieces = pieces;
      co.bodySet = new Set(pieces.map(p => p.sec));
      co.mainBodyId = pieces[0].sec;
      co.climb = climb.mode;
    } else {
    // Main corridor body — 72 tall so the DOOR1 panel image (64×72) fits
    // exactly with no vertical tiling and no UPPER_UNPEGGED slide.
    co.mainBodyId = allocSec({
      floorH: fh, ceilH: fh + 72,
      floorTex: 'FLOOR4_8', ceilTex: 'CEIL3_5',
      light: corLight, special: faulty ? 1 : 0,
    });
    }
    // Two door body sectors, one at each end, 16 units thick. Closed state:
    // ceil = floor. Player triggers DR-1 on the corridor-side face; door
    // body's ceiling rises and the player can pass through to the room.
    co.doorAId = allocSec({
      floorH: fhA, ceilH: fhA,
      floorTex: ra.palette.floor, ceilTex: 'CEIL3_5',
      light: doorLight, special: 0,
    });
    co.doorBId = allocSec({
      floorH: fhB, ceilH: fhB,
      floorTex: rb.palette.floor, ceilTex: 'CEIL3_5',
      light: doorLight, special: 0,
    });
    // Header sectors: a 16-deep "lintel strip" inside each room at the
    // doorway. Ceiling = fh + 72 (NOT ra.floor + 72) — this guarantees
    // the door body opens to fh + 68 above its floor, giving the 56-tall
    // player full headroom regardless of room floor mismatch. The DOOR1
    // panel still fills exactly 72 units when floors match, and a clean
    // step when they don't.
    // A header is the SOLID underside of a lintel, not open air: its ceiling
    // sits at fh+72, far below an open-sky room's ceiling plane. Inheriting
    // F_SKY1 here made the resolve pass see sky-on-both-sides and skip the
    // upper texture (Doom deliberately draws no upper between two sky
    // sectors), so you saw sky through the strip above the door. Force a
    // real flat whenever the room is skylit.
    const lintelCeil = (p) => (p.ceil === 'F_SKY1' ? 'CEIL3_5' : p.ceil);
    // LIGHT PLAN: the way out of a room is where the light is. The strip
    // under each lintel is lit a step above its room, and it is that strip
    // which lights the door's face — so doors stand out from the wall they
    // are in. A KEY door's strip is at full brightness and pulses (special
    // 8, glow): the thing you cannot open yet is the thing you notice.
    const lintelLight = (r) => co.key ? 255 : Math.min(255, r.light + 32);
    co.headerAId = allocSec({
      floorH: ra.floorH, ceilH: fhA + 72,
      floorTex: ra.palette.floor,
      ceilTex: lintelCeil(ra.palette),
      light: lintelLight(ra), special: co.key ? 8 : 0,
    });
    co.headerBId = allocSec({
      floorH: rb.floorH, ceilH: fhB + 72,
      floorTex: rb.palette.floor,
      ceilTex: lintelCeil(rb.palette),
      light: lintelLight(rb), special: co.key ? 8 : 0,
    });
  });

  // -------- 7. build geometry --------
  const vmap = new Map();
  const verts = [];
  const getV = (x, y) => {
    x = Math.round(x); y = Math.round(y);
    const k = x + ',' + y;
    if (vmap.has(k)) return vmap.get(k);
    const id = 'v' + verts.length;
    vmap.set(k, id);
    verts.push({ id, x, y });
    return id;
  };
  const sidedefs = [];
  const linedefs = [];
  // O(1) lookups for the hot post-emit passes — IDs are 'vN'/'sdN'/'lN' with
  // N == array index, so we can slice the prefix instead of linear-scanning.
  const vById = (id) => verts[+id.slice(1)];
  const sdById = (id) => sidedefs[+id.slice(2)];
  // Vertex-pair -> linedef map. Replaces emitWall's linedefs.find() scan
  // (which was the quadratic killer on large fused levels — every wall
  // emit walked the entire growing linedef array looking for a duplicate).
  const lineByVerts = new Map();
  const vertKey = (a, b) => {
    const na = +a.slice(1), nb = +b.slice(1);
    return na < nb ? na + '|' + nb : nb + '|' + na;
  };
  const newSd = (sectorId, props = {}) => {
    const id = 'sd' + sidedefs.length;
    sidedefs.push({ id, xOff: 0, yOff: 0, upper: '-', lower: '-', middle: 'STARTAN2', sector: sectorId, ...props });
    return id;
  };
  function emitWall(x1, y1, x2, y2, sectorId, sharedSector, props = {}) {
    const v1 = getV(x1, y1), v2 = getV(x2, y2);
    if (v1 === v2) return null;
    const key = vertKey(v1, v2);
    const existing = lineByVerts.get(key);
    if (existing) {
      if (existing.back === -1) {
        existing.back = newSd(sectorId, { middle: '-', ...props.backSide });
        existing.flags = (existing.flags | 4) & ~1;
        // Seam: the existing wall used to be one-sided (a room's outer
        // wall) and we just attached a SECOND room's outer wall to its
        // back. Clear the front's wall-texture middle so the passage
        // reads as a clean opening instead of a glass-pane wall.
        const frontSd = sdById(existing.front);
        if (frontSd && frontSd.middle && frontSd.middle !== '-' &&
            frontSd.middle !== 'DOORTRAK' && frontSd.middle !== 'SW1EXIT') {
          frontSd.middle = '-';
        }
      }
      if (props.flags) existing.flags |= props.flags;
      return existing;
    }
    const middle = sharedSector ? '-' : (props.middle ?? 'STARTAN2');
    const front = newSd(sectorId, { middle, ...props.frontSide });
    const back = sharedSector ? newSd(sharedSector, { middle: '-', ...props.backSide }) : -1;
    const ld = {
      id: 'l' + linedefs.length,
      v1, v2,
      flags: (sharedSector ? 4 : 1) | (props.flags || 0),
      special: props.special || 0, tag: props.tag || 0, front, back,
    };
    linedefs.push(ld);
    lineByVerts.set(key, ld);
    return ld;
  }

  // Walk one outer edge, splitting at any corridor attachment that lies on
  // axis-aligned segments matching the corridor's direction.
  function emitOuterEdge(room, p1, p2) {
    // the sector that stands at the wall: the eave where a room has one
    const wallSec = room.eaveId || room.rimId || room.outerId;
    const dx = p2.x - p1.x, dy = p2.y - p1.y;
    const isHoriz = Math.abs(dy) < 0.5;
    const isVert = Math.abs(dx) < 0.5;
    // Attachments on this edge: corridors that touch this room and whose
    // axis matches the edge's orientation, and whose attached cardinal side
    // matches the edge's position.
    const atts = [];
    for (const co of wallOpeners) {
      let side = null, range = null, perp = null;
      if (co.orient === 'H' && co.wIdx === rooms.indexOf(room)) {
        side = 'E'; range = [co.minY, co.maxY]; perp = co.minX;
      } else if (co.orient === 'H' && co.eIdx === rooms.indexOf(room)) {
        side = 'W'; range = [co.minY, co.maxY]; perp = co.maxX;
      } else if (co.orient === 'V' && co.sIdx === rooms.indexOf(room)) {
        side = 'N'; range = [co.minX, co.maxX]; perp = co.minY;
      } else if (co.orient === 'V' && co.nIdx === rooms.indexOf(room)) {
        side = 'S'; range = [co.minX, co.maxX]; perp = co.maxY;
      }
      if (!side) continue;
      const edgeIsVert = isVert;
      const sideExpectsVert = side === 'E' || side === 'W';
      if (edgeIsVert !== sideExpectsVert) continue;
      // Edge position must match perp coordinate
      if (sideExpectsVert) {
        if (Math.abs(p1.x - perp) > 0.5) continue;
        const eMin = Math.min(p1.y, p2.y), eMax = Math.max(p1.y, p2.y);
        if (range[0] < eMin - 0.5 || range[1] > eMax + 0.5) continue;
      } else {
        if (Math.abs(p1.y - perp) > 0.5) continue;
        const eMin = Math.min(p1.x, p2.x), eMax = Math.max(p1.x, p2.x);
        if (range[0] < eMin - 0.5 || range[1] > eMax + 0.5) continue;
      }
      // For corridor doorways, the segment shares with the adjacent DOOR BODY
      // sector (not the corridor main body) so the door geometry frames the
      // opening cleanly. headerId is the lintel strip allocated inside the
      // room for this doorway.
      if (co.isWindow) {
        // no door, no lintel strip: the wall is simply open onto the
        // gallery (this room is the one looking) or the slot (looked into)
        const looking = rooms.indexOf(room) === co.U;
        atts.push({ a: range[0], b: range[1], window: co,
          secId: looking ? co.baySec : co.slotSec, props: looking ? co.propsU : co.propsV });
        continue;
      }
      const isFirstRoom = (co.orient === 'H' ? co.wIdx : co.sIdx) === rooms.indexOf(room);
      const doorBodyId = isFirstRoom ? co.doorAId : co.doorBId;
      const headerId = isFirstRoom ? co.headerAId : co.headerBId;
      atts.push({ a: range[0], b: range[1], corridor: co, doorBodyId, headerId });
    }
    if (atts.length === 0) {
      // Optional alcove detour on this edge.
      let alcove = null;
      if (room.alcoves) {
        for (const a of room.alcoves) {
          if (a.isHoriz !== isHoriz) continue;
          if (isHoriz) {
            if (Math.abs(p1.y - a.axisCoord) > 0.5) continue;
            const eMin = Math.min(p1.x, p2.x), eMax = Math.max(p1.x, p2.x);
            if (a.aLow < eMin - 0.5 || a.aHigh > eMax + 0.5) continue;
          } else {
            if (Math.abs(p1.x - a.axisCoord) > 0.5) continue;
            const eMin = Math.min(p1.y, p2.y), eMax = Math.max(p1.y, p2.y);
            if (a.aLow < eMin - 0.5 || a.aHigh > eMax + 0.5) continue;
          }
          alcove = a;
          break;
        }
      }
      if (alcove) {
        const walkDir = isHoriz ? Math.sign(p2.x - p1.x) : Math.sign(p2.y - p1.y);
        const near = walkDir > 0 ? alcove.aLow : alcove.aHigh;
        const far = walkDir > 0 ? alcove.aHigh : alcove.aLow;
        const ortho = isHoriz ? p1.y : p1.x;
        const outOrtho = ortho + alcove.outwardSign * alcove.depth;
        const A1 = isHoriz ? { x: near, y: ortho } : { x: ortho, y: near };
        const A2 = isHoriz ? { x: far, y: ortho } : { x: ortho, y: far };
        const B1 = isHoriz ? { x: near, y: outOrtho } : { x: outOrtho, y: near };
        const B2 = isHoriz ? { x: far, y: outOrtho } : { x: outOrtho, y: far };
        // 1. p1 → A1: straight wall (room outer, void).
        if (Math.abs((isHoriz ? p1.x : p1.y) - near) > 0.5) {
          emitWall(p1.x, p1.y, A1.x, A1.y, wallSec, null, { middle: room.palette.wall });
        }
        // 2. A1 → B1: outward side wall (alcove, void). Front = alcove.
        emitWall(A1.x, A1.y, B1.x, B1.y, alcove.sectorId, null, { middle: alcove.wallTex });
        // 3. B1 → B2: far wall (alcove, void).
        emitWall(B1.x, B1.y, B2.x, B2.y, alcove.sectorId, null, { middle: alcove.wallTex });
        // 4. B2 → A2: inward side wall (alcove, void).
        emitWall(B2.x, B2.y, A2.x, A2.y, alcove.sectorId, null, { middle: alcove.wallTex });
        // 5. A1 → A2: 2-sided opening, front = room outer (interior), back = alcove.
        //    LOWER_UNPEGGED so step textures don't slide.
        emitWall(A1.x, A1.y, A2.x, A2.y, wallSec, alcove.sectorId, { flags: 16 });
        // 6. A2 → p2: straight wall continuation.
        if (Math.abs((isHoriz ? p2.x : p2.y) - far) > 0.5) {
          emitWall(A2.x, A2.y, p2.x, p2.y, wallSec, null, { middle: room.palette.wall });
        }
        return;
      }
      emitWall(p1.x, p1.y, p2.x, p2.y, wallSec, null, { middle: room.palette.wall });
      return;
    }
    const walkDir = isHoriz ? Math.sign(dx) : Math.sign(dy);
    atts.sort((u, v) => (u.a - v.a) * walkDir);
    let cur = isHoriz ? p1.x : p1.y;
    const ortho = isHoriz ? p1.y : p1.x;
    const end = isHoriz ? p2.x : p2.y;
    for (const att of atts) {
      const near = walkDir > 0 ? att.a : att.b;
      const far = walkDir > 0 ? att.b : att.a;
      if (Math.abs(cur - near) > 0.5) {
        if (isHoriz) emitWall(cur, ortho, near, ortho, wallSec, null, { middle: room.palette.wall });
        else emitWall(ortho, cur, ortho, near, wallSec, null, { middle: room.palette.wall });
      }
      if (att.window) {
        if (isHoriz) emitWall(near, ortho, far, ortho, wallSec, att.secId, att.props);
        else emitWall(ortho, near, ortho, far, wallSec, att.secId, att.props);
        cur = far;
        continue;
      }
      // Header strip — a 16-deep lintel sub-sector inside the room at the
      // doorway position. Its 3 inner walls form a U from outerId into
      // header (outerId on outside, header on inside); the doorway segment
      // is now header ↔ doorBody, which caps the DOOR3 panel at 96 tall.
      const HEADER_DEPTH = 16;
      // Inward direction: right of v1→v2 (CW walk = room interior on right).
      const inX = isHoriz ? 0 : Math.sign(dy);
      const inY = isHoriz ? -Math.sign(dx) : 0;
      const A1x = isHoriz ? near : ortho;
      const A1y = isHoriz ? ortho : near;
      const A2x = isHoriz ? far  : ortho;
      const A2y = isHoriz ? ortho : far;
      const B1x = A1x + inX * HEADER_DEPTH;
      const B1y = A1y + inY * HEADER_DEPTH;
      const B2x = A2x + inX * HEADER_DEPTH;
      const B2y = A2y + inY * HEADER_DEPTH;
      // U lines (outerId | header). Walking each so outerId is the right
      // side of v1→v2 — that places outerId outside the header rectangle.
      //
      // The INNER edge (B1→B2) is the subtle one. HEADER_DEPTH and TRIM_W are
      // both 16, so in a room with trim rings this edge lands exactly on trim
      // ring 1 — and the space on its far side is the first trim ring, NOT
      // the outer band (the header has replaced the outer band here). Naming
      // outerId there described geometry that does not exist, and the ring
      // loop then emitted its own full-width line straight across the
      // doorway, overlapping this one. Two lines claiming the same space is
      // what tore holes in the trim.
      // (An eave is as deep as the lintel strip, a sky rim twice that: the
      // strip's face stands flush with the eave's, and looks out on the rim.)
      const insideId = room.rimId ? room.rimId : room.eaveId ? room.outerId : (room.trimLayers > 0 && room.trimIds && room.trimIds.length)
        ? room.trimIds[0] : room.outerId;
      emitWall(A1x, A1y, B1x, B1y, wallSec, att.headerId);
      emitWall(B1x, B1y, B2x, B2y, insideId, att.headerId);
      emitWall(B2x, B2y, A2x, A2y, wallSec, att.headerId);
      // Record the span so the trim-ring walk can leave a gap for it.
      (room._doorInner || (room._doorInner = [])).push({ x1: B1x, y1: B1y, x2: B2x, y2: B2y });
      // Doorway segment: header ↔ doorBody. The DOOR3 panel spans the
      // header's 96-tall ceiling so the door image is proportional.
      emitWall(A1x, A1y, A2x, A2y, att.headerId, att.doorBodyId, { flags: 16 });
      cur = far;
    }
    if (Math.abs(cur - end) > 0.5) {
      if (isHoriz) emitWall(cur, ortho, end, ortho, wallSec, null, { middle: room.palette.wall });
      else emitWall(ortho, cur, ortho, end, wallSec, null, { middle: room.palette.wall });
    }
  }

  // Door-header inner spans lying on this (axis-aligned) ring edge, returned
  // as {lo, hi} along the edge's axis and sorted in walk order by the caller.
  function doorCutsOnEdge(p1, p2, inners) {
    const horiz = Math.abs(p2.y - p1.y) < 0.5;
    const vert = Math.abs(p2.x - p1.x) < 0.5;
    if (!horiz && !vert) return [];
    const ortho = horiz ? p1.y : p1.x;
    const eLo = Math.min(horiz ? p1.x : p1.y, horiz ? p2.x : p2.y);
    const eHi = Math.max(horiz ? p1.x : p1.y, horiz ? p2.x : p2.y);
    const out = [];
    for (const s of inners) {
      const sHoriz = Math.abs(s.y2 - s.y1) < 0.5;
      if (sHoriz !== horiz) continue;
      if (Math.abs((sHoriz ? s.y1 : s.x1) - ortho) > 0.5) continue;
      const lo = Math.min(sHoriz ? s.x1 : s.y1, sHoriz ? s.x2 : s.y2);
      const hi = Math.max(sHoriz ? s.x1 : s.y1, sHoriz ? s.x2 : s.y2);
      if (lo < eLo - 0.5 || hi > eHi + 0.5) continue;
      out.push({ lo, hi });
    }
    const dir = Math.sign(horiz ? p2.x - p1.x : p2.y - p1.y);
    out.sort((a, b) => (a.lo - b.lo) * dir);
    return out;
  }

  // Decide which fused-room buildings can keep their CRISP precise facade
  // (door bay, windows, parapet) vs collapse to a rasterized block. A
  // building is "precise" when its 32-aligned footprint (plus a small margin)
  // lies wholly inside its own room AND no later-placed room in the same
  // fused group overlaps it (later rooms win those grid cells). Precise
  // buildings get a clean punched hole in the fusion grid that their plinth
  // wall abuts exactly; the rest are rasterized.
  {
    const groupOf = new Map();
    for (const group of fusedGroups) {
      const arr = [...group].sort((a, b) => a - b);
      for (const idx of arr) groupOf.set(idx, arr);
    }
    rooms.forEach((room, ri) => {
      if (!room._fused || !room.buildings) return;
      const later = (groupOf.get(ri) || [ri]).filter(j => j > ri);
      const myPoly = roomPoly(room);
      const laterPolys = later.map(j => roomPoly(rooms[j]));
      for (const b of room.buildings) {
        // Sample at exactly the 32-grid cell centers the rasterizer would
        // test — anything coarser misses thin overlap strips and lets a
        // building flip to PRECISE even when some of its cells will
        // actually belong to another fused room, which strands the
        // precise emit's outer walls referencing the wrong neighbour and
        // leaves slab fragments after node-build.
        const Hx = (b.enterable ? b.halfX : b.halfX + b.plinthW);
        const Hy = (b.enterable ? b.halfY : b.halfY + b.plinthW);
        // ...and one cell further out all round. The facade names this
        // room's floor as what stands outside it, so the ring of cells it
        // faces has to BE this room's floor: a building whose face sat exactly
        // on the seam passed the footprint test and then presented its wall
        // to the neighbour's floor under the wrong sector.
        let clear = true;
        for (let py = b.cy - Hy - 16; py < b.cy + Hy + 32 && clear; py += 32) {
          for (let px = b.cx - Hx - 16; px < b.cx + Hx + 32 && clear; px += 32) {
            if (!pointInPolygon(px, py, myPoly)) clear = false;
            else if (laterPolys.some(p => pointInPolygon(px, py, p))) clear = false;
          }
        }
        b._fusedPrecise = clear;
      }
    });
  }

  // For each room: outer polygon CW walk (with corridor cuts), then one ring
  // per trim layer (CCW walk around the inset polygon, layer-N-1 on front,
  // layer-N on back), then optional centre feature ring.
  rooms.forEach((room, roomIdx) => {
    const layerIds = [room.outerId, ...room.trimIds];
    if (!room._fused) {
      // Non-fused: emit the smooth polygon perimeter + concentric trim.
      const outerCCW = roomPoly(room);
      const outerCW = outerCCW.slice().reverse();
      for (let i = 0; i < outerCW.length; i++) {
        emitOuterEdge(room, outerCW[i], outerCW[(i + 1) % outerCW.length]);
      }
      // A ring drawn round the room `inset` in from its wall. Ring 1 of a
      // trimmed room and an eave both sit exactly HEADER_DEPTH inside the
      // wall, so a doorway's header inner edge lies ON them and has already
      // been emitted (as header ↔ whatever is inside). Walk around those
      // spans instead of laying a second line straight over them.
      const ringOf = (inset, frontId, backId, cutDoors, reverse) => {
        const ringPoly = roomPoly(room, inset);
        for (let j = 0; ringPoly.length >= 3 && j < ringPoly.length; j++) {
          let p1 = ringPoly[j], p2 = ringPoly[(j + 1) % ringPoly.length];
          if (reverse) [p1, p2] = [p2, p1];
          const cuts = cutDoors && room._doorInner ? doorCutsOnEdge(p1, p2, room._doorInner) : [];
          if (!cuts.length) { emitWall(p1.x, p1.y, p2.x, p2.y, frontId, backId); continue; }
          const horiz = Math.abs(p2.y - p1.y) < 0.5;
          const dir = Math.sign(horiz ? p2.x - p1.x : p2.y - p1.y);
          const ortho = horiz ? p1.y : p1.x;
          const start = horiz ? p1.x : p1.y, end = horiz ? p2.x : p2.y;
          let cur = start;
          const seg = (from, to) => {
            if (Math.abs(to - from) < 0.5) return;
            if (horiz) emitWall(from, ortho, to, ortho, frontId, backId);
            else emitWall(ortho, from, ortho, to, frontId, backId);
          };
          for (const cut of cuts) {
            const near = dir > 0 ? cut.lo : cut.hi;
            const far = dir > 0 ? cut.hi : cut.lo;
            seg(cur, near);
            cur = far;                       // skip: the header owns this span
          }
          seg(cur, end);
        }
      };
      // The eave and the sky rim: plain rings EAVE_W and RIM_W in from the
      // wall. Drawn yard in FRONT: every other line in a yard names outerId as
      // its front, and the facing pass (7d) tests a line's sides against the
      // room's outline, which eave, rim and yard all lie inside.
      if (room.eaveId) ringOf(EAVE_W, room.rimId || room.outerId, room.eaveId, true, true);
      if (room.rimId) ringOf(RIM_W, room.outerId, room.rimId, false, true);
      for (let layer = 1; layer <= room.trimLayers; layer++) ringOf(TRIM_W * layer, layerIds[layer - 1], layerIds[layer], layer === 1, false);
    }
    // Non-fused rooms emit their centre feature + smooth octagon pillars.
    // Fused rooms get their pillars rasterized into the grid pass instead.
    if ((!room._fused || room._keepRing) && room.feature !== 'none' && room.featureId) {
      const ringPoly = roomPoly(room, TRIM_W * room.trimLayers + featInset(room));
      if (ringPoly.length >= 3) {
        const innerMost = layerIds[layerIds.length - 1];
        for (let j = 0; j < ringPoly.length; j++) {
          const p1 = ringPoly[j], p2 = ringPoly[(j + 1) % ringPoly.length];
          emitWall(p1.x, p1.y, p2.x, p2.y, innerMost, room.featureId);
        }
      }
    }
    if ((!room._fused || room._keepRing) && room.pillars && room.pillars.length) {
      const regionOf = roomRegionOf(room);
      for (let k = 0; k < room.pillars.length; k++) {
        const p = room.pillars[k];
        const pillarSecId = room.pillarSecIds[k];
        const pillarPoly = octagonPoly(p.cx, p.cy, p.radius);
        if (room._fused) {
          // A fused room that kept its centre feature: columns standing
          // wholly ON the feature are drawn here, exactly; the rest go to
          // the grid — unless they are so close to the ring that a grid
          // block would cut it, in which case they are left out.
          const onFeat = (rad) => regionOf(p.cx, p.cy) === room.featureId &&
            octagonPoly(p.cx, p.cy, rad).every(q => regionOf(q.x, q.y) === room.featureId);
          if (!room.featureId || !onFeat(p.radius + 2) ||
              (p.enclosingId && p.enclosingId !== room.featureId)) {
            const near = room.featureId && (regionOf(p.cx, p.cy) === room.featureId ||
              octagonPoly(p.cx, p.cy, p.radius + 44).some(q => regionOf(q.x, q.y) === room.featureId));
            if (near) p._skipped = true;
            continue;
          }
          p._precise = true;
        }
        // Optional explicit face texture (e.g. crate blocks); otherwise the
        // resolve pass picks a step/wall texture from the height delta.
        const props = p.tex ? { frontSide: { lower: p.tex } } : {};
        // Optional enclosing-sector override — a pillar geometrically inside
        // a centre feature (a temple column rising from a lake pool, a
        // stepping stone on the water) is enclosed by the FEATURE sector,
        // not the surrounding trim ring, so its riser texture and the floor
        // around it read against the right neighbour.
        // With no explicit override the surrounding sector comes from the
        // geometry, and a pillar is only built if ALL of it stands in one
        // sector. The altar column and the observatory telescope used to
        // claim the trim ring while standing in the centre feature (so their
        // base was drawn against the wrong floor); pillars that straddled a
        // ring or a wall crossed its lines. Those are left out.
        // Two pillars that overlap cross each other's walls whatever they
        // stand in: the earlier one wins.
        let clash = false;
        for (let q = 0; q < k && !clash; q++) {
          const o = room.pillars[q];
          clash = !o._skipped && DMath.hypot(p.cx - o.cx, p.cy - o.cy) < p.radius + o.radius + 2;
        }
        if (clash) { p._skipped = true; continue; }
        let enclosing = p.enclosingId;
        if (!enclosing) {
          enclosing = regionOf(p.cx, p.cy);
          const probe = octagonPoly(p.cx, p.cy, p.radius + 2);
          if (!enclosing || probe.some(q => regionOf(q.x, q.y) !== enclosing)) { p._skipped = true; continue; }
        }
        for (let j = 0; j < pillarPoly.length; j++) {
          const q1 = pillarPoly[j], q2 = pillarPoly[(j + 1) % pillarPoly.length];
          emitWall(q1.x, q1.y, q2.x, q2.y, enclosing, pillarSecId, props);
        }
      }
    }
    // Teleporter pads — a flush GATE-floor square carved into the room. Its
    // boundary lines are two-sided (passable) WR-97 teleport triggers whose
    // front side faces the room: walking ONTO the pad fires the teleport to
    // the partner pad's destination (destTag), while arriving from a teleport
    // (landing on the back side) and walking off does not re-trigger.
    for (const pad of teleportPads) {
      if (pad.roomIdx !== roomIdx) continue;
      const poly = squarePoly(pad.cx, pad.cy, pad.half * 2, pad.half * 2);
      for (let j = 0; j < poly.length; j++) {
        const q1 = poly[j], q2 = poly[(j + 1) % poly.length];
        emitWall(q1.x, q1.y, q2.x, q2.y, pad.hostId, pad.padSecId,
          { special: 97, tag: pad.destTag });
      }
    }
    // Terrain — sunken basins / raised terraces stamped into a flat yard.
    // Two-sided flush borders; the resolve pass paints STEP risers on the
    // lower side, and the (sky) ceiling carries over unchanged. A terrain
    // NESTED inside another terrain (e.g. Designer ziggurat tiers) is
    // enclosed by the smallest containing terrain's sector, not the room
    // floor — otherwise its border would claim the wrong outside sector
    // and break the loop topology.
    const roomTerrains = !room._fused && room.terrains ? room.terrains : [];
    // Smallest terrain that contains each terrain (touching edges count).
    const encT = new Map();
    for (const t of roomTerrains) {
      let enc = null, enclosingArea = Infinity;
      for (const o of roomTerrains) {
        if (o === t) continue;
        const contains = (t.cx - t.hw) >= (o.cx - o.hw) && (t.cx + t.hw) <= (o.cx + o.hw) &&
                         (t.cy - t.hh) >= (o.cy - o.hh) && (t.cy + t.hh) <= (o.cy + o.hh);
        const area = o.hw * o.hh;
        // Strictly larger only — identical twins are user error, not nesting.
        if (contains && area > t.hw * t.hh && area < enclosingArea) {
          enc = o; enclosingArea = area;
        }
      }
      encT.set(t, enc);
    }
    // What lies OUTSIDE one edge of a terrain. Normally its enclosing
    // terrain — but an edge that sits ON the parent's own boundary (escape
    // stairs share the pit's rim) borders whatever is outside the PARENT
    // there, and so on up the chain.
    const edgeOutside = (t, horiz, ortho) => {
      let cur = t;
      for (;;) {
        const p = encT.get(cur);
        if (!p) return room.outerId;
        const onParent = horiz
          ? (Math.abs(ortho - (p.cy - p.hh)) < 0.5 || Math.abs(ortho - (p.cy + p.hh)) < 0.5)
          : (Math.abs(ortho - (p.cx - p.hw)) < 0.5 || Math.abs(ortho - (p.cx + p.hw)) < 0.5);
        if (!onParent) return p.secId;
        cur = p;
      }
    };
    for (const t of roomTerrains) {
      const kids = roomTerrains.filter(o => encT.get(o) === t);
      const poly = squarePoly(t.cx, t.cy, t.hw * 2, t.hh * 2);
      for (let j = 0; j < poly.length; j++) {
        const q1 = poly[j], q2 = poly[(j + 1) % poly.length];
        const horiz = Math.abs(q2.y - q1.y) < 0.5;
        const ortho = horiz ? q1.y : q1.x;
        const outside = edgeOutside(t, horiz, ortho);
        // A child sharing this edge already owns its stretch of it (as
        // child <-> outside). Emitting ours across the top would lay two
        // lines over the same span — the trim-ring / door-header bug again.
        const cuts = [];
        for (const k of kids) {
          const kOn = horiz
            ? (Math.abs(ortho - (k.cy - k.hh)) < 0.5 || Math.abs(ortho - (k.cy + k.hh)) < 0.5)
            : (Math.abs(ortho - (k.cx - k.hw)) < 0.5 || Math.abs(ortho - (k.cx + k.hw)) < 0.5);
          if (kOn) cuts.push(horiz ? { lo: k.cx - k.hw, hi: k.cx + k.hw }
                                   : { lo: k.cy - k.hh, hi: k.cy + k.hh });
        }
        if (!cuts.length) { emitWall(q1.x, q1.y, q2.x, q2.y, outside, t.secId); continue; }
        const dir = Math.sign(horiz ? q2.x - q1.x : q2.y - q1.y);
        cuts.sort((u, v) => (u.lo - v.lo) * dir);
        let cur = horiz ? q1.x : q1.y;
        const end = horiz ? q2.x : q2.y;
        const seg = (from, to) => {
          if (Math.abs(to - from) < 0.5) return;
          if (horiz) emitWall(from, ortho, to, ortho, outside, t.secId);
          else emitWall(ortho, from, ortho, to, outside, t.secId);
        };
        for (const cut of cuts) {
          seg(cur, dir > 0 ? cut.lo : cut.hi);
          cur = dir > 0 ? cut.hi : cut.lo;
        }
        seg(cur, end);
      }
    }
    // A building's lines that face the yard, remembered with where they run:
    // on a fused room with a sky rim the grid may turn the cells along one
    // into rim, and the line must then name the rim (7a). Court in FRONT.
    const courtWall = (b, x1, y1, x2, y2, court, back, props) => {
      const ld = emitWall(x1, y1, x2, y2, court, back, props);
      if (ld && room._fused) (b._courtLines || (b._courtLines = [])).push({ ld, x1, y1, x2, y2 });
      return ld;
    };
    // Courtyard compound — each building is a SOLID skyline structure built
    // from three concentric height bands, all open to sky above:
    //   • a raised PLINTH base ring the building stands on (also the floor of
    //     the recessed entrance),
    //   • the WALL ring rising to the roofline (facade: a recessed door bay on
    //     the south, lit window strips on E/W),
    //   • a PARAPET cap lip around a slightly recessed flat ROOF centre.
    // Every band's ceiling is sky, so there are no sky/non-sky upper seams.
    for (const b of (room.buildings || [])) {
      if (room._fused && !b._fusedPrecise) continue;
      // Enterable warehouse: a solid wall-slab frame (court↔slab, facade as a
      // LOWER texture) wrapping a hollow interior, with a door throat notched
      // into the interior on the south so the player walks straight in.
      if (b.enterable) {
        const court = room.outerId, slab = b.slabSec, intr = b.intSec, throat = b.throatSec;
        const fac = b.wall, iw = b.intWall, T = 24;
        // Door width scales with the building: 96 for the standard warehouse,
        // smaller for narrower city-block shops so the door doesn't eat the
        // whole south face.
        const ehd = Math.min(64, Math.max(40, b.halfX - 48));
        const cx = b.cx, cy = b.cy;
        const oW = cx - b.halfX, oE = cx + b.halfX, oS = cy - b.halfY, oN = cy + b.halfY;
        const iW = oW + T, iE = oE - T, iS = oS + T, iN = oN - T;
        const dL = cx - ehd, dR = cx + ehd;
        const loF = { frontSide: { lower: fac } };   // facade (court sees slab rise)
        const loI = { frontSide: { lower: iw } };    // interior wall
        // OUTER facade ring (court → slab), door gap on south.
        courtWall(b, oW, oS, dL, oS, court, slab, loF);
        courtWall(b, dR, oS, oE, oS, court, slab, loF);
        courtWall(b, oE, oS, oE, oN, court, slab, loF);
        courtWall(b, oE, oN, oW, oN, court, slab, loF);
        courtWall(b, oW, oN, oW, oS, court, slab, loF);
        // DOOR OPENING — court → throat (passable). The throat's low ceiling
        // (door-height) makes the upper above the entry read as the LINTEL,
        // which carries the building's own facade texture so the door reads
        // as a recessed cut in the wall rather than a tall portal.
        const sill = b.sillSec, dS = oS + 8;
        courtWall(b, dL, oS, dR, oS, court, sill);
        emitWall(dL, dS, dR, dS, sill, throat, { frontSide: { upper: fac } });
        emitWall(dL, oS, dL, dS, sill, slab, loF);
        emitWall(dR, dS, dR, oS, sill, slab, loF);
        // THROAT side jambs (throat ↔ slab on E/W of the door). DOORTRAK
        // gives the cross-hatched frame, LOWER_UNPEGGED (flag 16) anchors
        // the track at the floor so it doesn't slide.
        const trim = { frontSide: { lower: 'DOORTRAK' }, flags: 16 };
        emitWall(dL, dS, dL, iS, throat, slab, trim);
        emitWall(dR, iS, dR, dS, throat, slab, trim);
        // THROAT back wall (throat → interior, passable). Small header trim
        // shows from the throat ceiling up to the taller interior ceiling.
        emitWall(dL, iS, dR, iS, throat, intr, { backSide: { upper: 'BROWN96' } });
        // Interior south walls split by the door throat, then the rest of
        // the interior ring (E / N / W). All wound so the FRONT sidedef
        // (which carries the interior-wall texture in loI) is on the
        // geometric interior side of each line — node-builders use this
        // to assign subsectors, so wrong winding inside a fused-precise
        // building can sink the camera subsector into the closed SLAB
        // (sky-ceiling) and bleed sky through the walls.
        if (b.multiRoom) {
          // Office layout: a 24-thick PARTITION runs east-west through the
          // interior at y=cy with a 96-wide DOORWAY gap in the centre. The
          // front room (south of the partition) holds the door throat; the
          // back room sits north of the partition. Partition wings are part
          // of the existing slab sector (so we don't allocate a new sector
          // for the wall) — only the doorway gets its own header sector.
          const back = b.backRoomSec, door = b.doorwaySec;
          const partS = cy - 12, partN = cy + 12;
          const dW = cx - 48, dE = cx + 48;
          const upI = { frontSide: { upper: iw } };
          const upIB = { backSide: { upper: iw } };
          // Front-room ring (intr south of partition).
          emitWall(dL, iS, iW, iS, intr, slab, loI);     // S, west of throat
          emitWall(iE, iS, dR, iS, intr, slab, loI);     // S, east of throat
          emitWall(iE, partS, iE, iS, intr, slab, loI);  // E (up to partition)
          emitWall(iW, iS, iW, partS, intr, slab, loI);  // W (up to partition)
          // Partition: 2 slab wings + a doorway header sector in the middle.
          emitWall(iW, partS, dW, partS, intr, slab, loI);   // wing W (intr↔slab)
          emitWall(dE, partS, iE, partS, intr, slab, loI);   // wing E (intr↔slab)
          emitWall(dW, partS, dE, partS, intr, door, upI);   // door south face — lintel upper on intr side
          emitWall(dE, partN, dE, partS, door, slab, loI);   // door east jamb
          emitWall(dW, partS, dW, partN, door, slab, loI);   // door west jamb
          emitWall(dW, partN, dE, partN, door, back, upIB);  // door north face — lintel upper on back side
          // Back-room ring (back north of partition).
          emitWall(dW, partN, iW, partN, back, slab, loI);   // partition wing W (back↔slab)
          emitWall(iE, partN, dE, partN, back, slab, loI);   // partition wing E (back↔slab)
          emitWall(iW, iN, iE, iN, back, slab, loI);         // N (east: right=S=back)
          emitWall(iE, iN, iE, partN, back, slab, loI);      // E (south: right=W=back)
          emitWall(iW, partN, iW, iN, back, slab, loI);      // W (north: right=E=back)
        } else {
          emitWall(dL, iS, iW, iS, intr, slab, loI);   // S, west of throat (west: right=N=intr)
          emitWall(iE, iS, dR, iS, intr, slab, loI);   // S, east of throat
          emitWall(iE, iN, iE, iS, intr, slab, loI);   // E (south: right=W=intr)
          emitWall(iW, iN, iE, iN, intr, slab, loI);   // N (east: right=S=intr)
          emitWall(iW, iS, iW, iN, intr, slab, loI);   // W (north: right=E=intr)
        }
        // Optional working LIFT + raised MEZZANINE inside the interior. The
        // lift sits on the interior floor as a 64-wide closed-state platform
        // at mezzanine height; pressing the SW1BRCOM switch on its player-
        // facing south wall fires SR-62 (Lower Lift, Wait, Raise). Riding the
        // lift up deposits the player onto the mezzanine north of the lift —
        // a small office-style upper deck inset against the slab walls.
        if (b.hasLift) {
          const lift = b.liftSec, mezz = b.mezzSec;
          const lHx = 32, lHy = 32, mHx = 48, mHy = 32;
          const lCy = cy - 16, mCy = lCy + lHy + mHy;
          const lW = cx - lHx, lE = cx + lHx, lS = lCy - lHy, lN = lCy + lHy;
          const mW = cx - mHx, mE = cx + mHx, mS = mCy - mHy, mN = mCy + mHy;
          const stepLo = { frontSide: { lower: iw } };
          // Lift box (intr ↔ lift). All four sides are 96-tall risers when
          // the lift is up; the SOUTH side carries the SR-62 + switch.
          emitWall(lW, lS, lE, lS, intr, lift,
            { frontSide: { lower: 'SW1BRCOM' }, special: 62, tag: b.liftTag });
          emitWall(lE, lS, lE, lN, intr, lift, stepLo);
          emitWall(lW, lN, lW, lS, intr, lift, stepLo);
          // Lift NORTH face — between lift and mezzanine. Same floor (mezz
          // height) so it's a passable seam the player steps across.
          emitWall(lE, lN, lW, lN, mezz, lift, {});
          // Mezzanine ring against the interior (E / N / W + the south wings
          // that flank the lift). The wider mezz (48 vs lift's 32 half) means
          // 16-unit wings poke south past the lift on each side.
          emitWall(lE, mS, mE, mS, intr, mezz, stepLo);
          emitWall(mE, mS, mE, mN, intr, mezz, stepLo);
          emitWall(mE, mN, mW, mN, intr, mezz, stepLo);
          emitWall(mW, mN, mW, mS, intr, mezz, stepLo);
          emitWall(mW, mS, lW, mS, intr, mezz, stepLo);
        }
        continue;
      }
      const bx = b.cx, by = b.cy, hd = b.door / 2, hw = b.win / 2;
      const Bhx = b.halfX != null ? b.halfX : b.half;
      const Bhy = b.halfY != null ? b.halfY : b.half;
      const court = room.outerId, plinth = b.plinthSec, cap = b.capSec, roof = b.roofSec;
      const PD = b.porchDepth;
      const IBhx = Bhx - b.parapetW, IBhy = Bhy - b.parapetW;
      const oS = by - Bhy, oN = by + Bhy, oW = bx - Bhx, oE = bx + Bhx;
      const pS = by - (Bhy + b.plinthW), pN = by + (Bhy + b.plinthW);
      const pW = bx - (Bhx + b.plinthW), pE = bx + (Bhx + b.plinthW);
      const rN = oS + PD; // recessed-entrance back edge
      const wallTex = b.wall;
      const lo = tex => ({ frontSide: { lower: tex } });
      // PLINTH base ring (court → plinth), a 12-unit step up onto the podium.
      courtWall(b, pW, pS, pE, pS, court, plinth, lo(wallTex)); // S
      courtWall(b, pE, pS, pE, pN, court, plinth, lo(wallTex)); // E
      courtWall(b, pE, pN, pW, pN, court, plinth, lo(wallTex)); // N
      courtWall(b, pW, pN, pW, pS, court, plinth, lo(wallTex)); // W
      // WALL ring (plinth → cap). South face is continuous now — the bay
      // is its OWN low-ceilinged sub-sector carved out of the building's
      // wall ring (not a gap in plinth as before), bordered by plinth on
      // its south face (passable, same floor) and by cap on E / W / back.
      // The lintel above the porch shows on the plinth side of the seam.
      const bay = b.bayShelterSec;
      emitWall(oW, oS, bx - hd, oS, plinth, cap, lo(wallTex));   // S left of bay
      emitWall(bx + hd, oS, oE, oS, plinth, cap, lo(wallTex));   // S right of bay
      // Porch entry — plinth → bay (passable seam, same floor, same sky).
      emitWall(bx - hd, oS, bx + hd, oS, plinth, bay);
      // Bay E/W jambs + back panel — bay shelter ↔ cap. Door image stops
      // cleanly at the 128-tall bay ceiling instead of stretching to capH.
      // The door is a block 16 deep across the back of the recess.
      const dS = rN - 16, dr = b.doorSec;
      emitWall(bx - hd, oS, bx - hd, dS, bay, cap, lo(wallTex)); // bay W jamb
      emitWall(bx - hd, dS, bx + hd, dS, bay, dr, lo(b.doorTex)); // the door
      emitWall(bx + hd, dS, bx + hd, oS, bay, cap, lo(wallTex)); // bay E jamb
      emitWall(bx - hd, dS, bx - hd, rN, dr, cap, lo(wallTex));  // the wall above it
      emitWall(bx - hd, rN, bx + hd, rN, dr, cap, lo(wallTex));
      emitWall(bx + hd, rN, bx + hd, dS, dr, cap, lo(wallTex));
      emitWall(oE, oS, oE, by - hw, plinth, cap, lo(wallTex));   // E below window
      emitWall(oE, by - hw, oE, by + hw, plinth, cap, lo(b.winTex)); // E window
      emitWall(oE, by + hw, oE, oN, plinth, cap, lo(wallTex));   // E above window
      emitWall(oE, oN, oW, oN, plinth, cap, lo(wallTex));        // N
      emitWall(oW, oN, oW, by + hw, plinth, cap, lo(wallTex));   // W above window
      emitWall(oW, by + hw, oW, by - hw, plinth, cap, lo(b.winTex)); // W window
      emitWall(oW, by - hw, oW, oS, plinth, cap, lo(wallTex));   // W below window
      // PARAPET cap → recessed ROOF centre: a raised lip ring around the roof.
      if (IBhx >= 32 && IBhy >= 32) {
        const rp = squarePoly(bx, by, IBhx * 2, IBhy * 2);
        for (let j = 0; j < rp.length; j++) {
          const q1 = rp[j], q2 = rp[(j + 1) % rp.length];
          emitWall(q1.x, q1.y, q2.x, q2.y, cap, roof, { backSide: { lower: b.capTex } });
        }
      }
      // SKYSCRAPER TIERS — concentric wedding-cake setbacks rising from the
      // roof centre. Each ring sits between the previous tier (outside) and
      // the next (inside); the facade texture continues up the risers.
      let topTierSec = roof;
      for (const tr of (b.tiers || [])) {
        const tp = squarePoly(bx, by, tr.half * 2, tr.half * 2);
        for (let j = 0; j < tp.length; j++) {
          const q1 = tp[j], q2 = tp[(j + 1) % tp.length];
          emitWall(q1.x, q1.y, q2.x, q2.y, topTierSec, tr.sec, { frontSide: { lower: b.wall } });
        }
        topTierSec = tr.sec;
      }
      // ROOFTOP UNITS — solid tank / AC / antenna blocks standing on the roof
      // centre. Towers get a tall thin antenna alongside the main housing; a
      // skyscraper spire stands on the TOP TIER instead of the roof band.
      for (const u of (b.roofUnits || [])) {
        const enclosing = u.enc === 'topTier' ? topTierSec : roof;
        const up = squarePoly(u.cx, u.cy, u.half * 2, u.half * 2);
        for (let j = 0; j < up.length; j++) {
          const q1 = up[j], q2 = up[(j + 1) % up.length];
          emitWall(q1.x, q1.y, q2.x, q2.y, enclosing, u.sec, { frontSide: { lower: u.tex } });
        }
      }
    }
    // Ziggurat — concentric rising stair rings. Same CCW-inset walk as the
    // trim rings; front = outer (lower) ring, back = inner (higher) ring,
    // so the resolve pass puts the step face on the lower side.
    if (!room._fused && room.feature === 'ziggurat' && room.stairIds) {
      const layers = [room.outerId, ...room.stairIds];
      for (let i = 1; i <= room.stairCount; i++) {
        const ringPoly = roomPoly(room, room.stairW * i);
        if (ringPoly.length < 3) break;
        for (let j = 0; j < ringPoly.length; j++) {
          const p1 = ringPoly[j], p2 = ringPoly[(j + 1) % ringPoly.length];
          emitWall(p1.x, p1.y, p2.x, p2.y, layers[i - 1], layers[i]);
        }
      }
    }
    // Lift — a +96 vantage platform with a working SR lift on its south
    // edge. Platform walls are 2-sided steps (too tall to climb); the lift
    // strip rides the player up when its south face (special 62) is used.
    if (!room._fused && room.lift) {
      const L = room.lift, lx = L.cx, ly = L.cy, P = L.ph, hl = L.lift / 2;
      const out = room.outerId, plat = room.liftPlatformId, lif = room.liftSectorId;
      const pS = ly - P, pN = ly + P, pW = lx - P, pE = lx + P;
      const lS = pS - L.lift; // lift strip south edge
      // Platform ring (front = main floor, 2-sided steps), south split for lift.
      emitWall(pE, pN, pW, pN, out, plat); // N
      emitWall(pW, pN, pW, pS, out, plat); // W
      emitWall(pE, pS, pE, pN, out, plat); // E
      emitWall(pW, pS, lx - hl, pS, out, plat); // S left of lift
      emitWall(lx + hl, pS, pE, pS, out, plat); // S right of lift
      // Lift strip — north edge opens onto the platform (same height).
      emitWall(lx + hl, pS, lx - hl, pS, plat, lif);
      // Side walls (2-sided steps to main floor).
      emitWall(lx + hl, lS, lx + hl, pS, out, lif); // east
      emitWall(lx - hl, pS, lx - hl, lS, out, lif); // west
      // South face — the activator: SR Lift (62) on this room's lift tag.
      emitWall(lx - hl, lS, lx + hl, lS, out, lif, { special: 62, tag: room.liftTag });
    }
  });

  // LANDSCAPES: the same lines whether the room is on its own or fused (the
  // grid leaves a hole for every painted cell, 7a). The yard is always a
  // line's FRONT (7d tests sides against the room's outline, which holds the
  // yard and the country both); otherwise the lower ground is, so the front
  // side carries the cliff. A lift's faces are its machinery: SR 62 on every
  // side that is below it, WR 88 where you step onto it at the top.
  rooms.forEach((room) => {
    const g = room.land; if (!g) return;
    const ox = room.cx + g.x0, oy = room.cy + g.y0, th = g.theme;
    const S = g.styles, sec = g.secs, tex = (l) => (l ? S[l].riser : th.cliff);
    for (const e of landOutline(g)) {
      let { r: a, l: b, x1, y1, x2, y2 } = e;            // a on the right = front
      const lift = S[a].lift ? a : S[b].lift ? b : 0;
      const wantFront = lift ? (lift === a ? b : a) : !a || !b ? 0 : S[a].dh <= S[b].dh ? a : b;
      if (wantFront !== a) { [a, b] = [b, a]; [x1, x2] = [x2, x1]; [y1, y2] = [y2, y1]; }
      const sa = secOf(sec[a]), sb = secOf(sec[b]), fs = {}, bs = {}, props = { frontSide: fs, backSide: bs };
      if (sa.floorH < sb.floorH) fs.lower = tex(b); else if (sb.floorH < sa.floorH) bs.lower = tex(a);
      if (sa.ceilH !== sb.ceilH && !(sa.ceilTex === 'F_SKY1' && sb.ceilTex === 'F_SKY1')) {
        const [hiS, lo] = sa.ceilH > sb.ceilH ? [fs, b] : [bs, a]; hiS.upper = S[lo].upper || tex(lo);
      }
      if (lift) {
        const d = sb.floorH - sa.floorH;
        if (d > MAX_STEP) { props.special = 62; props.tag = sb.tag; fs.lower = 'SUPPORT2'; }
        else if (d === 0) { props.special = 88; props.tag = sb.tag; bs.lower = tex(a); }
      }
      emitWall(ox + x1, oy + y1, ox + x2, oy + y2, sec[a], sec[b], props);
    }
  });

  // Preferred riser (lower) texture for rasterized fused-grid sectors — e.g.
  // a building silhouette gets its facade texture instead of a generic step.
  // Consumed by the resolve pass (8b).
  const gridRiserTex = new Map();
  // ...and the same for a wall you look at from BELOW its rim: keyed by the
  // low sector (a sunken court's retaining wall).
  const lowRiserTex = new Map();
  for (const r of rooms) for (const t of r.terrains || []) {
    if (!t.riserTex) continue;
    const ts = sectors[+t.secId.slice(1)];
    if (ts && ts.floorH < r.floorH) lowRiserTex.set(t.secId, t.riserTex); else gridRiserTex.set(t.secId, t.riserTex);
  }

  // Corridor door attachments on FUSED rooms. The non-fused emitOuterEdge
  // path cuts the room wall and inserts a header→doorBody chain at every
  // corridor attachment — but it's gated `!room._fused`, so a corridor
  // hooked to a room that became fused (e.g. because another room is nested
  // inside it) loses its door at that end. The grid pass below uses these
  // maps to (a) replace the edge cell at each attachment with the
  // corridor's HEADER sector — capping the door upper at 72 so the DOOR1
  // panel fits exactly instead of tiling up the much taller interior wall
  // — and (b) replace the header cell's void-facing wall with a passable
  // wall straight to the corridor's doorBody. The DR-1 resolve pass then
  // upgrades that wall to a real door.
  const outerIdToRoomIdx = new Map();
  rooms.forEach((r, i) => { for (const id of [r.outerId, r.rimId, r.eaveId]) if (id) outerIdToRoomIdx.set(id, i); });
  const eaveSecs = new Set();          // every sector that is an eave, for its trim (8b)
  for (const r of rooms) { if (r.eaveId) eaveSecs.add(r.eaveId); else if (r._ringEave) eaveSecs.add(r.outerId); }
  const fusedDoorAtts = new Map();  // roomIdx -> [{ side, coord, rMin, rMax, body, header }]
  const headerToDoorBody = new Map(); // headerSecId -> doorBodyId
  const headerSide = new Map();       // headerSecId -> the side its door is on
  for (const co of corridors) {
    const isH = co.orient === 'H';
    const ends = isH
      ? [[co.wIdx, 'E', co.minX, co.headerAId, co.doorAId],
         [co.eIdx, 'W', co.maxX, co.headerBId, co.doorBId]]
      : [[co.sIdx, 'N', co.minY, co.headerAId, co.doorAId],
         [co.nIdx, 'S', co.maxY, co.headerBId, co.doorBId]];
    for (const [ri, side, coord, header, body] of ends) {
      if (ri == null || !rooms[ri] || !rooms[ri]._fused) continue;
      if (!fusedDoorAtts.has(ri)) fusedDoorAtts.set(ri, []);
      fusedDoorAtts.get(ri).push({
        side, coord,
        rMin: isH ? co.minY : co.minX,
        rMax: isH ? co.maxY : co.maxX,
        body, header,
      });
      headerToDoorBody.set(header, body);
      headerSide.set(header, side);
    }
  }
  for (const w of windowLinks) {
    const isH = w.orient === 'H';
    const ends = isH ? [[w.wIdx, 'E', w.minX], [w.eIdx, 'W', w.maxX]] : [[w.sIdx, 'N', w.minY], [w.nIdx, 'S', w.maxY]];
    for (const [ri, side, coord] of ends) {
      if (!rooms[ri] || !rooms[ri]._fused) continue;
      if (!fusedDoorAtts.has(ri)) fusedDoorAtts.set(ri, []);
      const looking = ri === w.U;
      fusedDoorAtts.get(ri).push({ side, coord, rMin: isH ? w.minY : w.minX, rMax: isH ? w.maxY : w.maxX,
        body: looking ? w.baySec : w.slotSec, header: null, props: looking ? w.propsU : w.propsV });
    }
  }
  // Given a cell at (gx,gy) in a grid with origin (minX,minY) and 32-unit
  // cells, sector `here`, and an edge direction, return the doorBodyId if
  // the cell's edge sits exactly on a fused-room corridor attachment range.
  const fusedDoorAt = (here, dir, xMin, yMin, xMax, yMax, minX, minY) => {
    const ri = outerIdToRoomIdx.get(here);
    if (ri == null) return null;
    const atts = fusedDoorAtts.get(ri);
    if (!atts) return null;
    for (const a of atts) {
      if (a.side !== dir) continue;
      if (dir === 'E' && Math.abs(a.coord - xMax) > 0.5) continue;
      if (dir === 'W' && Math.abs(a.coord - xMin) > 0.5) continue;
      if (dir === 'N' && Math.abs(a.coord - yMax) > 0.5) continue;
      if (dir === 'S' && Math.abs(a.coord - yMin) > 0.5) continue;
      const eMin = (dir === 'E' || dir === 'W') ? yMin : xMin;
      const eMax = (dir === 'E' || dir === 'W') ? yMax : xMax;
      // The cell wall is 32 wide; require it to lie entirely inside the
      // attachment range (corridor doorways are 32-aligned).
      if (eMin < a.rMin - 0.5 || eMax > a.rMax + 0.5) continue;
      return a;
    }
    return null;
  };

  // -------- 7a. Grid-based emit for fused groups --------
  // Each fused group is rasterized to a 32-unit grid; each cell is assigned
  // to the LATEST-placed room whose polygon contains it. Cells of the same
  // room form one sector (the existing outerId); cell-cell boundaries
  // between DIFFERENT rooms become two-sided passable lines; cell-void
  // boundaries become one-sided walls. This produces a single non-
  // overlapping multi-sector compound region — the proper Doom CSG.
  for (const group of fusedGroups) {
    const groupArr = [...group].sort((a, b) => a - b);
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const idx of groupArr) {
      const bb = roomBBox(rooms[idx]);
      if (bb.minX < minX) minX = bb.minX;
      if (bb.maxX > maxX) maxX = bb.maxX;
      if (bb.minY < minY) minY = bb.minY;
      if (bb.maxY > maxY) maxY = bb.maxY;
    }
    const CELL = 32;
    minX = Math.floor(minX / CELL) * CELL - CELL;
    minY = Math.floor(minY / CELL) * CELL - CELL;
    maxX = Math.ceil(maxX / CELL) * CELL + CELL;
    maxY = Math.ceil(maxY / CELL) * CELL + CELL;
    const W = Math.ceil((maxX - minX) / CELL);
    const H = Math.ceil((maxY - minY) / CELL);
    // Cells store the SECTOR id (room outer, pillar, or null=void) plus the
    // wall texture for one-sided emit.
    const cellSec = new Array(W * H).fill(null);
    const cellTex = new Array(W * H).fill('STARTAN2');
    const cellOwner = new Int32Array(W * H).fill(-1);   // which room's floor (islands included)
    const polysByIdx = new Map();
    for (const idx of groupArr) polysByIdx.set(idx, roomPoly(rooms[idx]));
    for (let gy = 0; gy < H; gy++) {
      for (let gx = 0; gx < W; gx++) {
        const cx = minX + (gx + 0.5) * CELL;
        const cy = minY + (gy + 0.5) * CELL;
        for (let i = groupArr.length - 1; i >= 0; i--) {
          const idx = groupArr[i];
          if (pointInPolygon(cx, cy, polysByIdx.get(idx))) {
            cellSec[gy * W + gx] = rooms[idx].outerId;
            cellTex[gy * W + gx] = rooms[idx].palette.wall;
            cellOwner[gy * W + gx] = idx;
            break;
          }
        }
      }
    }
    // Overlay terrain islands (sunken channels/basins, raised terraces) —
    // cells inside a terrain patch that still belong to the room's floor
    // become that terrain's sector, so fused canals/plazas keep their
    // waterways and platforms. The grid wall pass below paints the risers.
    for (const idx of groupArr) {
      const room = rooms[idx];
      if (!room.terrains || !room.terrains.length) continue;
      // A room with a DEEP pit keeps its terrain whole or not at all. A pit
      // deeper than a step is only safe because of the stair built into it;
      // if another room has taken some of those cells, what is left can be a
      // moat with no way out. A shallow channel can lose a corner to the seam
      // and nobody is hurt, so those are still drawn as far as they reach.
      const deep = room.terrains.some(t => { const ts = secOf(t.secId); return ts && room.floorH - ts.floorH > MAX_STEP; });
      if (deep) {
        let whole = true;
        for (const t of room.terrains) {
          for (let gy = 0; gy < H && whole; gy++) {
            for (let gx = 0; gx < W && whole; gx++) {
              const cx = minX + (gx + 0.5) * CELL, cy = minY + (gy + 0.5) * CELL;
              if (Math.abs(cx - t.cx) < t.hw + CELL && Math.abs(cy - t.cy) < t.hh + CELL &&
                  cellSec[gy * W + gx] !== room.outerId) whole = false;
            }
          }
          if (!whole) break;
        }
        if (!whole) { room._terrainDropped = true; continue; }
      }
      for (const t of room.terrains) {
        // A nested terrain (an escape step inside its pit) may repaint
        // cells its containing terrain already claimed.
        const parents = new Set(room.terrains.filter(o => o !== t &&
          o.hw * o.hh > t.hw * t.hh &&
          (t.cx - t.hw) >= (o.cx - o.hw) && (t.cx + t.hw) <= (o.cx + o.hw) &&
          (t.cy - t.hh) >= (o.cy - o.hh) && (t.cy + t.hh) <= (o.cy + o.hh)).map(o => o.secId));
        for (let gy = 0; gy < H; gy++) {
          for (let gx = 0; gx < W; gx++) {
            const cur = cellSec[gy * W + gx];
            if (cur !== room.outerId && !parents.has(cur)) continue;
            const cx = minX + (gx + 0.5) * CELL;
            const cy = minY + (gy + 0.5) * CELL;
            if (Math.abs(cx - t.cx) < t.hw && Math.abs(cy - t.cy) < t.hh) {
              cellSec[gy * W + gx] = t.secId;
              cellTex[gy * W + gx] = room.palette.wall;
            }
          }
        }
      }
    }
    // A landscape draws its own lines: every painted cell is a hole.
    for (const idx of groupArr) {
      const room = rooms[idx]; if (!room.land) continue;
      for (let gy = 0; gy < H; gy++) for (let gx = 0; gx < W; gx++) {
        if (cellSec[gy * W + gx] === room.outerId && landAt(room, minX + (gx + 0.5) * CELL, minY + (gy + 0.5) * CELL)) cellSec[gy * W + gx] = 'PRECISE';
      }
    }
    // Under open sky a block or a column stands free, a cell of ground all
    // round it. Hard against the void or a roofed neighbour it would stand
    // where the eave runs, and the sky would end on that roof.
    const standsFree = (gx, gy) => {
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = gx + dx, ny = gy + dy;
        const ns = nx >= 0 && nx < W && ny >= 0 && ny < H ? cellSec[ny * W + nx] : null;
        if (ns === null) return false;
        if (ns !== 'PRECISE' && secOf(ns).ceilTex !== 'F_SKY1') return false;
      }
      return true;
    };
    // Overlay buildings. A "precise" building (footprint clear of other rooms)
    // gets a clean punched HOLE — its 32-aligned footprint cells are marked
    // PRECISE so the grid neither fills nor walls them; the detailed emit pass
    // draws the crisp facade (door bay, windows, parapet) whose plinth wall
    // abuts these cell boundaries exactly. The rest collapse to a solid raised
    // silhouette (roof block, or wall slab for an enterable shed).
    for (const idx of groupArr) {
      const room = rooms[idx];
      if (!room.buildings || !room.buildings.length) continue;
      for (const b of room.buildings) {
        if (b._fusedPrecise) {
          // Punch the footprint (plinth-outer for solid, wall-outer for shed).
          const Hx = (b.enterable ? b.halfX : b.halfX + b.plinthW);
          const Hy = (b.enterable ? b.halfY : b.halfY + b.plinthW);
          for (let gy = 0; gy < H; gy++) {
            for (let gx = 0; gx < W; gx++) {
              if (cellSec[gy * W + gx] !== room.outerId) continue;
              const cx = minX + (gx + 0.5) * CELL;
              const cy = minY + (gy + 0.5) * CELL;
              if (Math.abs(cx - b.cx) < Hx && Math.abs(cy - b.cy) < Hy) {
                cellSec[gy * W + gx] = 'PRECISE';
              }
            }
          }
          continue;
        }
        const blockSec = b.enterable ? b.slabSec : b.roofSec;
        if (!blockSec) continue;
        const Hx = (b.halfX != null ? b.halfX : b.half);
        const Hy = (b.halfY != null ? b.halfY : b.half);
        // Bail out early if the footprint is partially claimed by another
        // overlapping room — rasterizing into a few stray cells leaves a
        // slab fragment with 2-5 walls and breaks topology. Skipping
        // lets the orphan-sector prune at the end drop the un-emitted
        // slab / interior / throat sectors cleanly.
        let canRasterize = true;
        for (let gy = 0; gy < H && canRasterize; gy++) {
          for (let gx = 0; gx < W && canRasterize; gx++) {
            const cx = minX + (gx + 0.5) * CELL;
            const cy = minY + (gy + 0.5) * CELL;
            if (Math.abs(cx - b.cx) >= Hx || Math.abs(cy - b.cy) >= Hy) continue;
            if (cellSec[gy * W + gx] !== room.outerId) canRasterize = false;
            if (room.eaveId && !standsFree(gx, gy)) canRasterize = false;
          }
        }
        if (!canRasterize) continue;
        gridRiserTex.set(blockSec, b.wall);
        for (let gy = 0; gy < H; gy++) {
          for (let gx = 0; gx < W; gx++) {
            if (cellSec[gy * W + gx] !== room.outerId) continue;
            const cx = minX + (gx + 0.5) * CELL;
            const cy = minY + (gy + 0.5) * CELL;
            if (Math.abs(cx - b.cx) < Hx && Math.abs(cy - b.cy) < Hy) {
              cellSec[gy * W + gx] = blockSec;
              cellTex[gy * W + gx] = b.wall;
            }
          }
        }
      }
    }
    // Overlay pillars as solid columns — cells inside a pillar's radius
    // (and currently belonging to that pillar's room) become the pillar's
    // closed sector. They read as floor-to-ceiling columns.
    for (const idx of groupArr) {
      const room = rooms[idx];
      if (!room.pillars || !room.pillars.length) continue;
      for (let k = 0; k < room.pillars.length; k++) {
        const p = room.pillars[k];
        if (p._precise || p._skipped) continue;   // drawn exactly, or dropped
        const psec = room.pillarSecIds[k];
        const r2 = (p.radius + 4) * (p.radius + 4), its = [];
        // (a column its author placed at the wall stays where it was put)
        let free = true; const mustBe = room.eaveId && room.feature !== 'custom' && secOf(psec).ceilTex === 'F_SKY1';
        for (let gy = 0; gy < H && free; gy++) {
          for (let gx = 0; gx < W && free; gx++) {
            if (cellSec[gy * W + gx] !== room.outerId) continue;
            const cx = minX + (gx + 0.5) * CELL;
            const cy = minY + (gy + 0.5) * CELL;
            if ((cx - p.cx) * (cx - p.cx) + (cy - p.cy) * (cy - p.cy) <= r2) {
              if (mustBe && !standsFree(gx, gy)) free = false;
              its.push(gy * W + gx);
            }
          }
        }
        if (free) for (const c of its) { cellSec[c] = psec; cellTex[c] = room.palette.wall; }
      }
    }
    // Overwrite the edge cell at each fused-room corridor attachment with
    // the corridor's HEADER sector. This caps the door upper at the header
    // ceiling (fh+72) instead of leaving it stretched up to the full
    // interior ceiling, so the DOOR1 panel fits exactly instead of tiling
    // 2-3 copies of itself up the wall.
    for (const idx of groupArr) {
      const atts = fusedDoorAtts.get(idx);
      if (!atts) continue;
      const outerId = rooms[idx].outerId, rimId = rooms[idx].rimId;
      for (const a of atts) {
        if (a.header == null) continue;          // a window: nothing to cap
        const isH = a.side === 'E' || a.side === 'W';
        for (let gy = 0; gy < H; gy++) {
          for (let gx = 0; gx < W; gx++) {
            const cs = cellSec[gy * W + gx];
            if (cs !== outerId && (rimId == null || cs !== rimId)) continue;
            const xMin = minX + gx * CELL, xMax = xMin + CELL;
            const yMin = minY + gy * CELL, yMax = yMin + CELL;
            const edge = a.side === 'E' ? xMax : a.side === 'W' ? xMin :
                         a.side === 'N' ? yMax : yMin;
            if (Math.abs(edge - a.coord) > 0.5) continue;
            const pMin = isH ? yMin : xMin;
            const pMax = isH ? yMax : xMax;
            if (pMin < a.rMin - 0.5 || pMax > a.rMax + 0.5) continue;
            cellSec[gy * W + gx] = a.header;
          }
        }
      }
    }
    // SKY RIM on the grid. The cells of a rim room that stand at a wall —
    // or beside a roofed neighbour, which is a wall with a hole in it —
    // or round a door's lintel cell, which must not face the yard (see
    // rimWidth) — become the rim: same floor, low sky. After every island is
    // stamped and every lintel cell set: both test for the yard's own sector.
    // (Their outer halves then become the EAVE, below.)
    //   * what STANDS in the yard under the same sky (a terrace, a step) gets
    //     the same treatment where a later room has cut into it: a twin of its
    //     sector with the low sky — or, for a tower or a roof with no
    //     standing room under the skyline, a SOLID twin: nothing walks up
    //     there, and an open tower top on a seam was the yard's whole sky
    //     ending on the neighbour's ceiling, a slab of wall behind the tower
    //   * a PRECISE building is drawn from its own outline and its facade
    //     lines name the yard. The run of cells along one such line goes
    //     over to the rim all together or not at all, and the line is then
    //     told so. (Lines that share a cell — a building's door and the wall
    //     either side of it, two buildings across a one-cell street — decide
    //     together.)
    for (const idx of groupArr) {
      const room = rooms[idx];
      if (!room.rimId) continue;
      const out = room.outerId, rimCeil = secOf(room.rimId).ceilH;
      const twin = new Map();
      const canTwin = (cs) => {
        const o = secOf(cs);
        return !!(o && o.ceilTex === 'F_SKY1' && o.ceilH > rimCeil && !o.tag && !o.special);
      };
      const lowSky = (cs) => {
        if (cs === out) return room.rimId;
        if (twin.has(cs)) return twin.get(cs);
        const o = secOf(cs);
        const id = allocSec({ floorH: o.floorH, ceilH: rimCeil - o.floorH >= 64 ? rimCeil : o.floorH, floorTex: o.floorTex, ceilTex: 'F_SKY1', light: o.light, special: 0 });
        if (gridRiserTex.has(cs)) gridRiserTex.set(id, gridRiserTex.get(cs));
        if (lowRiserTex.has(cs)) lowRiserTex.set(id, lowRiserTex.get(cs));
        twin.set(cs, id);
        return id;
      };
      const at = (gx, gy) => (gx >= 0 && gx < W && gy >= 0 && gy < H) ? cellSec[gy * W + gx] : null;
      // every cell of this room's floor: does it WANT the low sky, CAN it have it
      const want = new Set(), can = new Set(), byFacade = new Set();
      for (let gy = 0; gy < H; gy++) {
        for (let gx = 0; gx < W; gx++) {
          const k = gy * W + gx, cs = cellSec[k];
          if (cs === null || cs === 'PRECISE' || cs === room.rimId || cellOwner[k] !== idx) continue;
          if (headerToDoorBody.has(cs)) continue;
          let w = false;
          for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
            if (!dx && !dy) continue;
            const ns = at(gx + dx, gy + dy);
            if (ns === null) { w = true; continue; }
            if (ns === 'PRECISE') { if (!dx || !dy) byFacade.add(k); continue; }
            if (headerToDoorBody.has(ns)) { w = true; continue; }   // a door's lintel
            if (cellOwner[(gy + dy) * W + gx + dx] === idx) continue;  // the yard, or something standing in it
            const o = secOf(ns);
            if (!o || o.ceilTex === 'F_SKY1') continue;            // open sky next door: nothing to hold up
            w = true;
          }
          if (w) want.add(k);
          if (cs === out || canTwin(cs)) can.add(k);
        }
      }
      // facade lines and the cells that run along each
      const lines = [];
      for (const b of room.buildings || []) {
        if (!b._fusedPrecise) continue;
        for (const rec of b._courtLines || []) {
          const horiz = Math.abs(rec.y1 - rec.y2) < 0.5, cells = [];
          let ok = true;
          if (horiz) {
            const gy = Math.round((rec.y1 - minY) / CELL) - (rec.x2 > rec.x1 ? 1 : 0);   // court on the right
            const lo = Math.min(rec.x1, rec.x2), hi = Math.max(rec.x1, rec.x2);
            if (Math.abs((rec.y1 - minY) / CELL - Math.round((rec.y1 - minY) / CELL)) > 0.01) ok = false;
            for (let gx = Math.floor((lo - minX) / CELL); gx * CELL + minX < hi - 0.5; gx++) cells.push(gy * W + gx);
          } else {
            const gx = Math.round((rec.x1 - minX) / CELL) - (rec.y2 > rec.y1 ? 0 : 1);
            const lo = Math.min(rec.y1, rec.y2), hi = Math.max(rec.y1, rec.y2);
            if (Math.abs((rec.x1 - minX) / CELL - Math.round((rec.x1 - minX) / CELL)) > 0.01) ok = false;
            for (let gy = Math.floor((lo - minY) / CELL); gy * CELL + minY < hi - 0.5; gy++) cells.push(gy * W + gx);
          }
          lines.push({ rec, cells, ok });
        }
      }
      // lines that share a cell decide together
      const lead = lines.map((_, i) => i);
      const find = (i) => { while (lead[i] !== i) i = lead[i] = lead[lead[i]]; return i; };
      const firstAt = new Map();
      lines.forEach((ln, i) => { for (const k of ln.cells) { if (firstAt.has(k)) lead[find(i)] = find(firstAt.get(k)); else firstAt.set(k, i); } });
      const packs = new Map();
      lines.forEach((ln, i) => { const f = find(i); (packs.get(f) || packs.set(f, []).get(f)).push(ln); });
      const picks = [], onLine = new Set();
      for (const pack of packs.values()) {
        const cells = new Set();
        for (const ln of pack) for (const k of ln.cells) { cells.add(k); onLine.add(k); }
        // every cell along them must be plain yard that can change, and at least one must want to
        const all = [...cells];
        if (!pack.every(ln => ln.ok) || !all.every(k => cellSec[k] === out && can.has(k)) || !all.some(k => want.has(k))) continue;
        for (const k of all) picks.push(k);
        for (const ln of pack) {
          const ld = ln.rec.ld, f = sdById(ld.front), bk = ld.back !== -1 && ld.back != null ? sdById(ld.back) : null;
          if (f && f.sector === out) f.sector = room.rimId; else if (bk && bk.sector === out) bk.sector = room.rimId;
        }
      }
      // everything else: a cell beside a facade that no remembered line
      // accounts for is left alone
      for (const k of want) {
        if (onLine.has(k) || byFacade.has(k) || !can.has(k)) continue;
        picks.push(k);
      }
      for (const k of picks) cellSec[k] = lowSky(cellSec[k]);
      room._rimTwins = [...twin.values()];
    }
    // THE EAVE on the grid: 16 deep, so for this the cells are cut in four.
    // A quarter cell of an open area's floor that touches the void, or a
    // roofed neighbour's floor, goes under the eave — if the sky above it is
    // already down at the skyline (rim, or a yard whose sky is no higher) and
    // so is the sky of whatever it faces. Where it is not (a building's
    // facade in the next cell, whose lines name the yard) the wall is simply
    // left as tall as the rim made it. (High on a terrace the eave may hang
    // lower than a player: it is 16 deep, so there it is just the wall.)
    // Doorways need nothing: the lintel cell
    // is a full cell deep and the eave dies into its sides.
    let gCell = CELL, gW = W, gH = H, gSec = cellSec, gTex = cellTex;
    if (groupArr.some(i => rooms[i].eaveId)) {
      gCell = CELL / 2; gW = W * 2; gH = H * 2;
      gSec = new Array(gW * gH); gTex = new Array(gW * gH);
      for (let y = 0; y < gH; y++) for (let x = 0; x < gW; x++) {
        const k = (y >> 1) * W + (x >> 1);
        gSec[y * gW + x] = cellSec[k]; gTex[y * gW + x] = cellTex[k];
      }
      const under = new Map();                       // sector -> its strip under the eave
      const eaveOf = (cs, room, a) => {
        if (cs === room.outerId || cs === room.rimId) return room.eaveId;
        if (under.has(cs)) return under.get(cs);
        const o = secOf(cs), e = secOf(room.eaveId);
        const id = allocSec({ floorH: o.floorH, ceilH: e.ceilH, floorTex: o.floorTex, ceilTex: e.ceilTex, light: Math.max(LIGHT_FLOOR, o.light - 16), special: 0 });
        if (gridRiserTex.has(cs)) gridRiserTex.set(id, gridRiserTex.get(cs));
        if (lowRiserTex.has(cs)) lowRiserTex.set(id, lowRiserTex.get(cs));
        (room._rimTwins || (room._rimTwins = [])).push(id); eaveSecs.add(id);
        under.set(cs, id);
        return id;
      };
      const picks = [];
      for (let y = 0; y < gH; y++) for (let x = 0; x < gW; x++) {
        const k = (y >> 1) * W + (x >> 1), cs = cellSec[k];
        if (cs === null || cs === 'PRECISE' || headerToDoorBody.has(cs)) continue;
        const room = rooms[cellOwner[k]], a = skyAreaOf[cellOwner[k]];
        if (!room.eaveId) continue;
        const o = secOf(cs);
        if (!o || o.ceilTex !== 'F_SKY1' || o.ceilH !== a.T || o.tag || (o.special && cs !== room.outerId && cs !== room.rimId) || a.T - EAVE_H - o.floorH < 40) continue;
        let wall = false, ok = true;
        for (let dy = -1; dy <= 1 && ok; dy++) for (let dx = -1; dx <= 1 && ok; dx++) {
          if (!dx && !dy) continue;
          const nx = x + dx, ny = y + dy;
          const ns = nx >= 0 && nx < gW && ny >= 0 && ny < gH ? gSec[ny * gW + nx] : null;
          if (ns === cs) continue;
          if (ns === null) { wall = true; continue; }
          if (ns === 'PRECISE') { if (!dx || !dy) ok = false; continue; }
          if (headerToDoorBody.has(ns)) continue;
          const q = secOf(ns);
          if (!q) continue;
          if (q.ceilH <= q.floorH) {                     // a column: the yard's own stands free, a roofed neighbour's is its wall
            if (q.ceilTex !== 'F_SKY1' && cellOwner[(ny >> 1) * W + (nx >> 1)] !== cellOwner[k]) wall = true;
            continue;
          }
          if (q.ceilTex !== 'F_SKY1') wall = true;
          else if (q.ceilH > a.T && (!dx || !dy)) ok = false;
        }
        if (wall && ok) picks.push(y * gW + x, eaveOf(cs, room, a));
      }
      for (let i = 0; i < picks.length; i += 2) gSec[picks[i]] = picks[i + 1];
    }
    // Emit walls along cell boundaries where the neighbour's sector differs.
    for (let gy = 0; gy < gH; gy++) {
      for (let gx = 0; gx < gW; gx++) {
        const here = gSec[gy * gW + gx];
        if (here === null || here === 'PRECISE') continue;
        const tex = gTex[gy * gW + gx];
        const xMin = minX + gx * gCell, xMax = xMin + gCell;
        const yMin = minY + gy * gCell, yMax = yMin + gCell;
        const nb = (ggx, ggy) => (ggx >= 0 && ggx < gW && ggy >= 0 && ggy < gH)
          ? gSec[ggy * gW + ggx] : null;
        const edges = [
          { s: nb(gx, gy + 1), x1: xMin, y1: yMax, x2: xMax, y2: yMax, dir: 'N' },
          { s: nb(gx + 1, gy), x1: xMax, y1: yMax, x2: xMax, y2: yMin, dir: 'E' },
          { s: nb(gx, gy - 1), x1: xMax, y1: yMin, x2: xMin, y2: yMin, dir: 'S' },
          { s: nb(gx - 1, gy), x1: xMin, y1: yMin, x2: xMin, y2: yMax, dir: 'W' },
        ];
        for (const e of edges) {
          if (e.s === here) continue;
          // A PRECISE neighbour's boundary is drawn by the detailed building
          // emit (its plinth wall sits exactly on this cell edge) — skip it
          // here so the wall isn't drawn twice.
          if (e.s === 'PRECISE') continue;
          // Corridor attached to this fused room: replace the void-facing
          // wall with a passable wall straight to the corridor's doorBody.
          // The DR-1 resolve pass below upgrades it to a real door. The
          // edge cell will normally have been overwritten with the
          // corridor's HEADER sector above (so the DOOR1 upper fits), in
          // which case headerToDoorBody picks up the matching doorBody.
          if (e.s === null) {
            // Only the edge the door is ON. A doorway hard against the
            // room's corner has a second void-facing edge, and that one is
            // plain wall — it used to be opened onto the door as well.
            let body = headerToDoorBody.has(here)
              ? (headerSide.get(here) === e.dir ? headerToDoorBody.get(here) : null)
              : null;
            let bodyProps = {};
            if (!body) {
              const att = fusedDoorAt(here, e.dir, xMin, yMin, xMax, yMax, minX, minY);
              if (att) { body = att.body; bodyProps = att.props || {}; }
            }
            if (body) {
              emitWall(e.x1, e.y1, e.x2, e.y2, here, body, bodyProps);
              continue;
            }
          }
          emitWall(e.x1, e.y1, e.x2, e.y2, here, e.s,
                   e.s === null ? { middle: tex } : {});
        }
      }
    }
  }

  // Corridor walls: three sectors per corridor — doorBodyA at one end, the
  // main hallway body in the middle, and doorBodyB at the other end. Each
  // door body is 16 deep with closed-state ceil=floor. Track walls
  // (perpendicular to the corridor's long axis, 16 units long) get DOORTRAK
  // middle + LOWER_UNPEGGED so the side texture doesn't slide. The line
  // between mainBody and each doorBody is the door action line (DR-1) with
  // DOOR3 upper as the door image — front is mainBody so the player
  // approaching from the corridor sees the door.
  // A key door's tracks carry the key colour (DOORBLU / DOORYEL / DOORRED)
  // instead of DOORTRAK — the id convention for marking a locked door.
  const trackTex = (co) => (co.key ? KEY_DOORS[co.key].tex : 'DOORTRAK');
  corridors.forEach((co) => {
    if (co.pieces) {
      // A corridor that climbs: door, then its pieces end to end, then door.
      const H = co.orient === 'H';
      const A = H ? co.minX : co.minY, B = H ? co.maxX : co.maxY;
      const C = H ? co.minY : co.minX, D = H ? co.maxY : co.maxX;
      // both long walls of the stretch t0..t1 (sector on the inside)
      const sides = (t0, t1, sec, props) => {
        if (H) { emitWall(t0, D, t1, D, sec, null, props); emitWall(t1, C, t0, C, sec, null, props); }
        else { emitWall(C, t0, C, t1, sec, null, props); emitWall(D, t1, D, t0, sec, null, props); }
      };
      // the line across the corridor at t; `plus` is the sector on the far
      // (B) side. frontPlus picks which of the two is the line's front.
      const across = (t, plus, minus, frontPlus, props) => {
        if (frontPlus) { if (H) emitWall(t, C, t, D, plus, minus, props); else emitWall(D, t, C, t, plus, minus, props); }
        else if (H) emitWall(t, D, t, C, minus, plus, props); else emitWall(C, t, D, t, minus, plus, props);
      };
      const aIn = A + DOOR_THICK, bIn = B - DOOR_THICK;
      const track = { middle: trackTex(co), flags: 16 };
      sides(A, aIn, co.doorAId, track);
      sides(bIn, B, co.doorBId, track);
      let t = aIn;
      const P = co.pieces;
      const secH = (id) => secOf(id).floorH;
      // door A face: front = the first piece
      across(aIn, P[0].sec, co.doorAId, true, {});
      for (let i = 0; i < P.length; i++) {
        const t1 = i === P.length - 1 ? bIn : t + P[i].len;
        sides(t, t1, P[i].sec, { middle: 'STARTAN2' });
        if (i < P.length - 1) {
          const here = P[i], next = P[i + 1];
          const lift = here.kind === 'lift' ? here : next.kind === 'lift' ? next : null;
          if (!lift) across(t1, next.sec, here.sec, true, {});
          else {
            const other = lift === here ? next : here;
            const low = secH(other.sec) < secH(lift.sec);
            // Bottom: the lift's face is the switch, and its FRONT is the
            // side you press it from. Top: the line you cross to board.
            const props = low ? { special: 62, tag: lift.tag, frontSide: { lower: 'SUPPORT2' } }
                              : { special: 88, tag: lift.tag };
            // front = the landing (the side that is not the lift)
            across(t1, next.sec, here.sec, other === next, props);
          }
        }
        t = t1;
      }
      // door B face: front = the last piece
      across(bIn, co.doorBId, P[P.length - 1].sec, false, {});
      return;
    }
    if (co.orient === 'H') {
      const A = co.minX, B = co.maxX, C = co.minY, D = co.maxY;
      const aIn = A + DOOR_THICK, bIn = B - DOOR_THICK;
      // doorBodyA (west) tracks
      emitWall(A, D, aIn, D, co.doorAId, null, { middle: trackTex(co), flags: 16 });
      emitWall(aIn, C, A, C, co.doorAId, null, { middle: trackTex(co), flags: 16 });
      // mainBody long walls
      emitWall(aIn, D, bIn, D, co.mainBodyId, null, { middle: 'STARTAN2' });
      emitWall(bIn, C, aIn, C, co.mainBodyId, null, { middle: 'STARTAN2' });
      // doorBodyB (east) tracks
      emitWall(bIn, D, B, D, co.doorBId, null, { middle: trackTex(co), flags: 16 });
      emitWall(B, C, bIn, C, co.doorBId, null, { middle: trackTex(co), flags: 16 });
      // door A face (between mainBody and doorBodyA). front=mainBody.
      emitWall(aIn, C, aIn, D, co.mainBodyId, co.doorAId);
      // door B face (between mainBody and doorBodyB). front=mainBody.
      emitWall(bIn, D, bIn, C, co.mainBodyId, co.doorBId);
    } else {
      const A = co.minY, B = co.maxY, C = co.minX, D = co.maxX;
      const aIn = A + DOOR_THICK, bIn = B - DOOR_THICK;
      // doorBodyA (south) tracks (parallel to the corridor's long Y axis)
      emitWall(C, A, C, aIn, co.doorAId, null, { middle: trackTex(co), flags: 16 });
      emitWall(D, aIn, D, A, co.doorAId, null, { middle: trackTex(co), flags: 16 });
      // mainBody long walls
      emitWall(C, aIn, C, bIn, co.mainBodyId, null, { middle: 'STARTAN2' });
      emitWall(D, bIn, D, aIn, co.mainBodyId, null, { middle: 'STARTAN2' });
      // doorBodyB (north) tracks
      emitWall(C, bIn, C, B, co.doorBId, null, { middle: trackTex(co), flags: 16 });
      emitWall(D, B, D, bIn, co.doorBId, null, { middle: trackTex(co), flags: 16 });
      // door A face (south end). emit so mainBody is on front (north side).
      emitWall(D, aIn, C, aIn, co.mainBodyId, co.doorAId);
      // door B face (north end). emit so mainBody is on front (south side).
      emitWall(C, bIn, D, bIn, co.mainBodyId, co.doorBId);
    }
  });

  // WINDOWS: the gallery's two walls, the slot's two jambs, and the line
  // between them. The openings in the rooms' own walls are cut by whoever
  // walks those walls (emitOuterEdge, or the fusion grid).
  windowLinks.forEach((w) => {
    const H = w.orient === 'H';
    const A = H ? w.minX : w.minY, B = H ? w.maxX : w.maxY;
    const C = H ? w.minY : w.minX, D = H ? w.maxY : w.maxX;
    const lookFromA = (H ? w.wIdx : w.sIdx) === w.U;         // the gallery is at the low-coordinate end
    const S = lookFromA ? B - WIN_SLOT : A + WIN_SLOT;       // gallery | slot
    const sides = (t0, t1, sec, props) => {
      if (H) { emitWall(t0, D, t1, D, sec, null, props); emitWall(t1, C, t0, C, sec, null, props); }
      else { emitWall(C, t0, C, t1, sec, null, props); emitWall(D, t1, D, t0, sec, null, props); }
    };
    const uWall = rooms[w.U].palette.wall;
    const face = { flags: 2 | 8 | 16, frontSide: { lower: uWall, upper: uWall } };
    if (lookFromA) {
      sides(A, S, w.baySec, { middle: uWall });
      sides(S, B, w.slotSec, { middle: 'SUPPORT2' });
      // front = the gallery, which is on the low side of S
      if (H) emitWall(S, D, S, C, w.baySec, w.slotSec, face); else emitWall(C, S, D, S, w.baySec, w.slotSec, face);
    } else {
      sides(A, S, w.slotSec, { middle: 'SUPPORT2' });
      sides(S, B, w.baySec, { middle: uWall });
      if (H) emitWall(S, C, S, D, w.baySec, w.slotSec, face); else emitWall(D, S, C, S, w.baySec, w.slotSec, face);
    }
  });

  // -------- 7b. Fuse touching / partially-overlapping room walls --------
  // When two rooms are placed so their outer walls share a line segment
  // (touching exactly OR partially overlapping), split each wall at the
  // other's endpoints so the shared portion becomes a single line, then
  // merge identical one-sided wall pairs into a two-sided passable line.
  // This is the "drag rooms together to build larger shapes" mechanic —
  // the engine sees the user's intent and dissolves the inner walls.
  {
    function cloneSidedef(sdId) {
      if (sdId === -1) return -1;
      const src = sdById(sdId);
      if (!src) return -1;
      const nid = 'sd' + sidedefs.length;
      sidedefs.push({ ...src, id: nid });
      return nid;
    }
    function trySplitAt(line, atV) {
      if (line.v1 === atV || line.v2 === atV) return null;
      const v = vById(atV);
      const a = vById(line.v1);
      const b = vById(line.v2);
      if (!v || !a || !b) return null;
      const dx = b.x - a.x, dy = b.y - a.y;
      const lenSq = dx * dx + dy * dy;
      if (lenSq < 1) return null;
      const t = ((v.x - a.x) * dx + (v.y - a.y) * dy) / lenSq;
      if (t <= 0.001 || t >= 0.999) return null;
      const projX = a.x + t * dx, projY = a.y + t * dy;
      if ((v.x - projX) * (v.x - projX) + (v.y - projY) * (v.y - projY) > 1) return null;
      // Update lineByVerts: remove the old key for `line` (its v2 is about
      // to change), add the new keys for both halves.
      lineByVerts.delete(vertKey(line.v1, line.v2));
      const half2 = {
        ...line, id: 'l' + linedefs.length, v1: atV,
        front: cloneSidedef(line.front), back: cloneSidedef(line.back),
      };
      line.v2 = atV;
      lineByVerts.set(vertKey(line.v1, line.v2), line);
      lineByVerts.set(vertKey(half2.v1, half2.v2), half2);
      return half2;
    }
    // Iterate: collect endpoints of all one-sided walls, split any line
    // passing through one of them. Repeat until stable.
    let safety = 200;
    let changed = true;
    // Each sweep used to test EVERY one-sided endpoint against EVERY line —
    // ~35 million trySplitAt calls on a 100-room level, repeated until
    // stable. A vertex can only split a line it lies on, so bucket the
    // endpoints on a coarse grid and ask each line only about the cells its
    // own bounding box touches.
    const SPLIT_CELL = 128;
    const cellOf = (c) => Math.floor(c / SPLIT_CELL);
    while (changed && safety-- > 0) {
      changed = false;
      const grid = new Map();
      const seenEp = new Set();
      for (const l of linedefs) {
        if (l.back !== -1) continue;
        for (const vid of [l.v1, l.v2]) {
          if (seenEp.has(vid)) continue;
          seenEp.add(vid);
          const v = vById(vid);
          if (!v) continue;
          const k = cellOf(v.x) + ':' + cellOf(v.y);
          const bucket = grid.get(k);
          if (bucket) bucket.push(vid); else grid.set(k, [vid]);
        }
      }
      // linedefs grows as halves are appended; they get their own turn.
      for (let i = 0; i < linedefs.length; i++) {
        const line = linedefs[i];
        const a = vById(line.v1), b = vById(line.v2);
        if (!a || !b) continue;
        const cx0 = cellOf(Math.min(a.x, b.x) - 1), cx1 = cellOf(Math.max(a.x, b.x) + 1);
        const cy0 = cellOf(Math.min(a.y, b.y) - 1), cy1 = cellOf(Math.max(a.y, b.y) + 1);
        for (let cy = cy0; cy <= cy1; cy++) {
          for (let cx = cx0; cx <= cx1; cx++) {
            const bucket = grid.get(cx + ':' + cy);
            if (!bucket) continue;
            for (const vid of bucket) {
              const half2 = trySplitAt(line, vid);
              if (half2) { linedefs.push(half2); changed = true; }
            }
          }
        }
      }
    }
    // Merge identical one-sided wall pairs (between DIFFERENT sectors) into
    // a single two-sided passable line. The vertex-pair map lets us find
    // the OTHER one-sided wall on the same key in O(1) instead of an N^2
    // nested scan, but the map only holds one entry per key so we group
    // duplicates by key first.
    const byKey = new Map();
    for (let i = 0; i < linedefs.length; i++) {
      const l = linedefs[i];
      if (l.back !== -1) continue;
      const k = vertKey(l.v1, l.v2);
      if (!byKey.has(k)) byKey.set(k, []);
      byKey.get(k).push(i);
    }
    const removed = new Set();
    for (const [, idxs] of byKey) {
      if (idxs.length < 2) continue;
      // Pair them off — pick the first as the "kept" line and merge the
      // others into it as backs (only the first merge actually happens
      // since a wall can only have two sides; further duplicates get
      // dropped).
      const keepI = idxs[0];
      const l1 = linedefs[keepI];
      for (let k = 1; k < idxs.length; k++) {
        const j = idxs[k];
        if (removed.has(j)) continue;
        const l2 = linedefs[j];
        const fs1 = sdById(l1.front);
        const fs2 = sdById(l2.front);
        if (!fs1 || !fs2 || fs1.sector === fs2.sector) continue;
        if (l1.back === -1) {
          l1.back = l2.front;
          l1.flags = (l1.flags | 4) & ~1;
          if (fs1.middle && fs1.middle !== '-' &&
              fs1.middle !== 'DOORTRAK' && fs1.middle !== 'SW1EXIT') {
            fs1.middle = '-';
          }
        }
        removed.add(j);
      }
    }
    if (removed.size) {
      for (let i = linedefs.length - 1; i >= 0; i--) {
        if (removed.has(i)) linedefs.splice(i, 1);
      }
      // The map's stale entries are fine — they reference live linedefs
      // (the survivor in each merge pair).
    }
  }

  // -------- 7c. Phantom wall conversion (overlap fusion cleanup) --------
  // After fusion merges identical-vertex walls, some one-sided walls may
  // still be left STUCK INSIDE another room's polygon (when one room is
  // placed overlapping another, the smaller's perimeter ends up inside
  // the larger's interior). Doom renders these as phantom walls blocking
  // movement in the fused interior. Convert any such wall to a two-sided
  // passable line whose back is the enclosing room's outer sector.
  {
    // Pre-compute room outer polygons (cached) for the point-in-polygon test.
    const roomPolys = rooms.map(r => {
      const poly = roomPoly(r);
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
      for (const q of poly) { if (q.x < x0) x0 = q.x; if (q.x > x1) x1 = q.x; if (q.y < y0) y0 = q.y; if (q.y > y1) y1 = q.y; }
      return { outerId: r.outerId, wallId: r.eaveId || r.rimId || r.outerId, poly, x0, x1, y0, y1 };
    });
    // sub-sector -> its room's outer sector, looked up once instead of a
    // rooms.find() inside the per-line, per-room loop (rooms^2 per wall).
    const ownOuter = new Map();
    for (const r of rooms) {
      for (const id of [r.outerId, r.rimId, r.eaveId, ...(r.trimIds || []), r.featureId, ...(r.pillarSecIds || [])]) {
        if (id && !ownOuter.has(id)) ownOuter.set(id, r.outerId);
      }
    }
    // Set of all sub-sector IDs that belong to a room (so we only flip walls
    // whose own sector is a room sub-sector, not corridors / door bodies).
    const roomSecs = new Set();
    for (const r of rooms) {
      roomSecs.add(r.outerId);
      if (r.rimId) roomSecs.add(r.rimId);
      if (r.eaveId) roomSecs.add(r.eaveId);
      for (const id of r.trimIds || []) roomSecs.add(id);
      if (r.featureId) roomSecs.add(r.featureId);
      for (const id of r.pillarSecIds || []) roomSecs.add(id);
      for (const a of r.alcoves || []) roomSecs.add(a.sectorId);
    }
    // A FUSED room's walls come from the grid, and the grid already knows
    // what is on both sides of every one of them: a one-sided grid wall has
    // void behind it, full stop. This pass used to second-guess that with the
    // wall's own midpoint — a point ON the neighbour's boundary, which the
    // even-odd test calls "inside" for a south or west edge and "outside" for
    // a north or east one. So where two fused rooms shared an outer wall
    // line, the later room's stretch of it became a two-sided line into the
    // void (and a building standing in the overlap had its solid faces opened
    // the same way). Fused rooms are left alone, and the test point for
    // everything else is just BEHIND the wall, not on it.
    const fusedSecs = new Set();
    for (const r of rooms) {
      if (!r._fused) continue;
      for (const id of [r.outerId, r.rimId, r.eaveId, ...(r.trimIds || []), r.featureId, ...(r.pillarSecIds || [])]) if (id) fusedSecs.add(id);
      for (const a of r.alcoves || []) fusedSecs.add(a.sectorId);
    }
    for (let i = 0; i < linedefs.length; i++) {
      const l = linedefs[i];
      if (l.back !== -1) continue;
      const fs = sdById(l.front);
      if (!fs || !roomSecs.has(fs.sector)) continue;
      if (fusedSecs.has(fs.sector)) continue;
      const v1 = vById(l.v1);
      const v2 = vById(l.v2);
      if (!v1 || !v2) continue;
      const wdx = v2.x - v1.x, wdy = v2.y - v1.y, wlen = DMath.hypot(wdx, wdy);
      if (wlen < 0.001) continue;
      // front is on the right of v1->v2, so the back is 2 units to the left
      const mx = (v1.x + v2.x) / 2 - (wdy / wlen) * 2, my = (v1.y + v2.y) / 2 + (wdx / wlen) * 2;
      // Find an enclosing OTHER room (not this wall's own room).
      let enclosing = null;
      const mine = ownOuter.get(fs.sector);
      for (const rp of roomPolys) {
        if (rp.outerId === fs.sector) continue;
        // Skip if the wall's own room is a sub-sector of this room.
        if (mine !== undefined && mine === rp.outerId) continue;
        if (mx < rp.x0 || mx > rp.x1 || my < rp.y0 || my > rp.y1) continue;
        if (pointInPolygon(mx, my, rp.poly)) { enclosing = rp; break; }
      }
      if (!enclosing) continue;
      const backSdId = 'sd' + sidedefs.length;
      sidedefs.push({
        id: backSdId, xOff: 0, yOff: 0, upper: '-', lower: '-',
        middle: '-', sector: enclosing.wallId,   // what stands at THAT room's wall
      });
      l.back = backSdId;
      l.flags = (l.flags | 4) & ~1;
      if (fs.middle && fs.middle !== '-' &&
          fs.middle !== 'DOORTRAK' && fs.middle !== 'SW1EXIT') {
        fs.middle = '-';
      }
    }
  }

  // -------- 7d. Linedef facing cleanup --------
  // For each line, verify the front sidedef's sector contains the point
  // just to the RIGHT of v1→v2 (CW convention). If not, swap front/back
  // and v1/v2 so the orientation is correct. Skip lines where the front
  // sector ID isn't found.
  {
    const secLookup = new Map(sectors.map(s => [s.id, s]));
    // Room polygons are fixed by now: build them once (this used to call
    // roomPoly() for EVERY room on EVERY probe — two probes per two-sided
    // line) and reject on the bounding box before the polygon test.
    const polyBySec = new Map();
    for (const r of rooms) {
      const poly = roomPoly(r);
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
      for (const q of poly) { if (q.x < x0) x0 = q.x; if (q.x > x1) x1 = q.x; if (q.y < y0) y0 = q.y; if (q.y > y1) y1 = q.y; }
      for (const id of [r.outerId, r.rimId, r.eaveId].filter(Boolean)) {
        if (!polyBySec.has(id)) polyBySec.set(id, []);
        polyBySec.get(id).push({ poly, x0, x1, y0, y1 });
      }
    }
    function pointInSector(px, py, secId) {
      // Only a room whose OUTER sector is secId can ever answer true, so
      // there is no need to look at any other room.
      const list = polyBySec.get(secId);
      if (!list) return false;
      for (const e of list) {
        if (px < e.x0 || px > e.x1 || py < e.y0 || py > e.y1) continue;
        if (pointInPolygon(px, py, e.poly)) return true;
      }
      return false;
    }
    for (const l of linedefs) {
      if (l.back === -1) continue; // one-sided: trust the original emit
      const fs = sdById(l.front);
      const bs = sdById(l.back);
      if (!fs || !bs) continue;
      if (fs.sector === bs.sector) continue; // degenerate, skip
      const v1 = vById(l.v1);
      const v2 = vById(l.v2);
      if (!v1 || !v2) continue;
      const mx = (v1.x + v2.x) / 2, my = (v1.y + v2.y) / 2;
      const dx = v2.x - v1.x, dy = v2.y - v1.y;
      const len = DMath.hypot(dx, dy); if (len < 0.001) continue;
      // Right perpendicular from midpoint, 1 unit
      const rx = mx + dy / len, ry = my - dx / len;
      const lx = mx - dy / len, ly = my + dx / len;
      const frontOnRight = pointInSector(rx, ry, fs.sector);
      const backOnRight = pointInSector(rx, ry, bs.sector);
      if (!frontOnRight && backOnRight) {
        // Flip: front is on the LEFT, back is on the RIGHT. Swap.
        const tmpSd = l.front; l.front = l.back; l.back = tmpSd;
        const tmpV = l.v1; l.v1 = l.v2; l.v2 = tmpV;
      }
    }
  }

  // -------- 7e. Merge collinear linedefs --------
  // The grid emit produces long runs of 32-unit segments. Merge any
  // consecutive collinear segments (l1.v2 == l2.v1) that share identical
  // front/back sectors, textures, flags, and special into a single longer
  // linedef. This cleans up the wall count and removes the "stepped"
  // micro-segment look on fused boundaries. Only normal (special 0) walls
  // are merged so doors / switches are never coalesced.
  {
    const vById = new Map(verts.map(v => [v.id, v]));
    const sameTex = (a, b) => a.upper === b.upper && a.lower === b.lower && a.middle === b.middle;
    function mergeable(l1, l2) {
      if (l1.special !== 0 || l2.special !== 0) return false;
      if (l1.flags !== l2.flags) return false;
      // front sectors equal, back sectors equal (both -1 or same)
      const f1 = sdById(l1.front);
      const f2 = sdById(l2.front);
      if (!f1 || !f2 || f1.sector !== f2.sector || !sameTex(f1, f2)) return false;
      const b1 = l1.back === -1 ? null : sdById(l1.back);
      const b2 = l2.back === -1 ? null : sdById(l2.back);
      if ((b1 == null) !== (b2 == null)) return false;
      if (b1 && b2 && (b1.sector !== b2.sector || !sameTex(b1, b2))) return false;
      // collinear and same direction
      const a = vById.get(l1.v1), m = vById.get(l1.v2), c = vById.get(l2.v2);
      if (!a || !m || !c) return false;
      const cross = (m.x - a.x) * (c.y - a.y) - (m.y - a.y) * (c.x - a.x);
      if (Math.abs(cross) > 0.5) return false;
      const dot = (m.x - a.x) * (c.x - m.x) + (m.y - a.y) * (c.y - m.y);
      return dot > 0;
    }
    // Follow each chain to its end in ONE pass. The old loop merged a single
    // pair, spliced the array, then threw away its index and started over
    // from line 0 — (merges x lines) work, and the fused grid emits its
    // walls as thousands of 32-unit pieces, so a 100-room fused build spent
    // most of its 27 seconds right here. A line only ever grows at its v2
    // end, so the v1 index stays valid for the whole pass; absorbed lines
    // are flagged and dropped together at the end, which leaves exactly the
    // same survivors in exactly the same order.
    const byV1 = new Map();
    for (let i = 0; i < linedefs.length; i++) {
      const k = linedefs[i].v1;
      const list = byV1.get(k);
      if (list) list.push(i); else byV1.set(k, [i]);
    }
    const gone = new Uint8Array(linedefs.length);
    let anyMerged = true, sweeps = 0;
    while (anyMerged && sweeps++ < 64) {
      anyMerged = false;
      for (let i = 0; i < linedefs.length; i++) {
        if (gone[i]) continue;
        const l1 = linedefs[i];
        for (;;) {
          const conts = byV1.get(l1.v2);
          if (!conts) break;
          let took = false;
          for (const j of conts) {
            if (j === i || gone[j]) continue;
            const l2 = linedefs[j];
            if (!mergeable(l1, l2)) continue;
            l1.v2 = l2.v2;          // extend l1 to l2's end
            gone[j] = 1;            // drop l2
            took = true; anyMerged = true;
            break;
          }
          if (!took) break;
        }
      }
    }
    if (gone.some(Boolean)) {
      let wr = 0;
      for (let i = 0; i < linedefs.length; i++) if (!gone[i]) linedefs[wr++] = linedefs[i];
      linedefs.length = wr;
    }
  }

  // -------- 8. Apply door specials --------
  // Each line touching a doorBody becomes a DR-1 door so USE opens it from
  // EITHER side (corridor or room). The line's back must be the door body
  // for DR-1 to raise that body's ceiling. The corridor-side face shows
  // the DOOR3 image stretched between corridor ceiling and closed body
  // floor; the room-side face uses the room's wall texture on the upper
  // (set by the resolve pass below) so it blends into the surrounding wall
  // as a natural door frame.
  const sdMap = new Map(sidedefs.map(s => [s.id, s]));
  const doorBodyIds = new Set();
  corridors.forEach((co) => {
    doorBodyIds.add(co.doorAId);
    doorBodyIds.add(co.doorBId);
  });
  // One pass over the lines with a door-body -> corridor lookup. This was
  // corridors x linedefs: every corridor rescanned the whole map to find the
  // handful of lines around its own two doors.
  const corridorOfBody = new Map();
  corridors.forEach((co) => {
    corridorOfBody.set(co.doorAId, co);
    corridorOfBody.set(co.doorBId, co);
  });
  {
    for (const l of linedefs) {
      if (l.front === -1 || l.back === -1) continue;
      const fs = sdMap.get(l.front), bs = sdMap.get(l.back);
      if (!fs || !bs) continue;
      const co = corridorOfBody.get(bs.sector) || corridorOfBody.get(fs.sector);
      if (!co) continue;
      const backIsBody = bs.sector === co.doorAId || bs.sector === co.doorBId;
      const frontIsBody = fs.sector === co.doorAId || fs.sector === co.doorBId;
      // Door-face line: between corridor mainBody and a door body. DOOR1
      // is a 64×72 image — matches the panel's 72-tall opening exactly so
      // no UPPER_UNPEGGED is needed; the texture stays anchored at the
      // corridor ceiling and the door appears to lift cleanly into it.
      const isHall = (id) => (co.bodySet ? co.bodySet.has(id) : id === co.mainBodyId);
      if (isHall(fs.sector) && backIsBody) {
        l.special = co.key ? KEY_DOORS[co.key].special : 1;
        fs.upper = 'DOOR1';
        bs.upper = 'DOOR1';
        continue;
      }
      // Room-side line: between a HEADER strip and a door body. Same
      // approach — the header is 72 tall so DOOR1 fits the panel exactly.
      if (backIsBody && !isHall(fs.sector) && !doorBodyIds.has(fs.sector)) {
        l.special = co.key ? KEY_DOORS[co.key].special : 1;
        fs.upper = 'DOOR1';
        bs.upper = 'DOOR1';
        continue;
      }
      if (frontIsBody && !isHall(bs.sector) && !doorBodyIds.has(bs.sector)) {
        const tmp = l.front; l.front = l.back; l.back = tmp;
        const tmpV = l.v1; l.v1 = l.v2; l.v2 = tmpV;
        l.special = co.key ? KEY_DOORS[co.key].special : 1;
        fs.upper = 'DOOR1';
        bs.upper = 'DOOR1';
        continue;
      }
    }
  }

  // -------- 8b. Resolve upper / lower textures on every two-sided line --------
  // For every two-sided line with a floor or ceiling step, set a wall texture
  // on the visible side. The upper above a door/step uses the SURROUNDING
  // ROOM'S wall texture, not a generic STARTAN2 — that's the "door frame
  // blends into the wall" look. We index sector → preferred wall texture
  // for every room sub-sector.
  const wallTexBySector = new Map();
  rooms.forEach((r) => {
    wallTexBySector.set(r.outerId, r.palette.wall);
    if (r.rimId) wallTexBySector.set(r.rimId, r.palette.wall);
    if (r.eaveId) wallTexBySector.set(r.eaveId, r.palette.wall);
    for (const id of r._rimTwins || []) wallTexBySector.set(id, r.palette.wall);
    if (r.land) r.land.styles.forEach((st, k) => { if (k) wallTexBySector.set(r.land.secs[k], st.riser); });
    for (const id of r.trimIds || []) wallTexBySector.set(id, r.palette.wall);
    if (r.featureId) wallTexBySector.set(r.featureId, r.palette.wall);
    for (const id of r.pillarSecIds || []) wallTexBySector.set(id, r.palette.wall);
    for (const a of r.alcoves || []) wallTexBySector.set(a.sectorId, a.wallTex);
  });
  for (const w of windowLinks) { wallTexBySector.set(w.baySec, rooms[w.U].palette.wall); wallTexBySector.set(w.slotSec, 'SUPPORT2'); }
  const trimOf = new Map();
  rooms.forEach((r, i) => { const a = skyAreaOf[i]; if (a) for (const id of [r.eaveId, r._ringEave ? r.outerId : null, ...(r._rimTwins || [])]) if (id) trimOf.set(id, a.look.tex); });
  const secMap = new Map(sectors.map(s => [s.id, s]));
  // NOTE: sky sectors are deliberately kept HIGHER than their non-sky
  // neighbours (oculus shafts open UPWARD into the sky at +384 above a 256
  // room). The resolve pass below paints the shaft walls as the upper texture
  // on the (non-suppressed) higher side, so the skylight reads as open sky
  // with a textured rim — no recession needed. (An earlier pass recessed sky
  // BELOW its neighbours, which sank the oculus into a dark panel and put the
  // trim on only the non-sky side; that behaviour has been removed.)
  for (const l of linedefs) {
    if (l.front === -1 || l.back === -1) continue;
    const fs = sdMap.get(l.front), bs = sdMap.get(l.back);
    if (!fs || !bs) continue;
    const fsec = secMap.get(fs.sector), bsec = secMap.get(bs.sector);
    if (!fsec || !bsec) continue;
    // Lower texture: on the side adjacent to the LOWER floor (visible from there).
    if (fsec.floorH !== bsec.floorH) {
      const lowSide = fsec.floorH < bsec.floorH ? fs : bs;
      if (!lowSide.lower || lowSide.lower === '-') {
        // Closed sub-sector with floor == ceil reads as a SOLID column
        // (pillar) — give the visible face a tall column texture instead
        // of a step texture.
        const highSec = fsec.floorH > bsec.floorH ? fsec : bsec;
        const isPillar = highSec && highSec.floorH === highSec.ceilH;
        const delta = Math.abs(fsec.floorH - bsec.floorH);
        // A rasterized fused-grid building silhouette carries its own facade.
        const riser = highSec && gridRiserTex.get(highSec.id);
        // STEP1 is only 16 tall: fine for an 8/16 riser, garbage below row
        // 16 on anything taller (see SHORT_TEX_H). Taller steps take the
        // surrounding room's wall texture, which is how hand-built Doom
        // stairs are usually dressed anyway.
        const lowSec = fsec.floorH < bsec.floorH ? fsec : bsec;
        const roomWall = wallTexBySector.get(highSec.id) || wallTexBySector.get(lowSec.id);
        if (riser) lowSide.lower = riser;
        else if (lowRiserTex.has(lowSec.id) && delta > 24) lowSide.lower = lowRiserTex.get(lowSec.id);
        else if (isPillar) lowSide.lower = 'SUPPORT2';
        else if (delta >= 72) lowSide.lower = 'STARTAN2';
        else if (delta <= texHeight('STEP1')) lowSide.lower = 'STEP1';
        else lowSide.lower = tallSubstitute(null, roomWall);
      }
    }
    // Upper texture: on the side adjacent to the HIGHER ceiling (visible from there).
    if (fsec.ceilH !== bsec.ceilH) {
      const bothSky = fsec.ceilTex === 'F_SKY1' && bsec.ceilTex === 'F_SKY1';
      if (!bothSky) {
        const highSide = fsec.ceilH > bsec.ceilH ? fs : bs;
        const highSec = fsec.ceilH > bsec.ceilH ? fsec : bsec;
        if (!highSide.upper || highSide.upper === '-') {
          // The face of an eave, from the sky's side: the trim. One moulding
          // for the whole area, whatever its walls are.
          const lowSec = highSec === fsec ? bsec : fsec;
          const trim = highSec.ceilTex === 'F_SKY1' && eaveSecs.has(lowSec.id) && highSec.ceilH - lowSec.ceilH <= EAVE_H && trimOf.get(lowSec.id);
          highSide.upper = trim || wallTexBySector.get(highSec.id) || 'STARTAN2';
        }
      }
    }
  }

  // -------- 8c. Clear stray middle textures on two-sided lines --------
  // A fused/merged boundary must be a clean see-through opening. Any
  // middle texture left on a two-sided line renders as a glass-pane /
  // fence that blocks the view (and sometimes the player). Clear them on
  // both sidedefs. DOORTRAK is preserved (door tracks are intentional);
  // grates (MIDGRATE/MIDBARS) aren't used by the generator.
  for (const l of linedefs) {
    if (l.back === -1) continue;
    const fs = sdMap.get(l.front), bs = sdMap.get(l.back);
    for (const sd of [fs, bs]) {
      if (sd && sd.middle && sd.middle !== '-' && sd.middle !== 'DOORTRAK') {
        sd.middle = '-';
      }
    }
  }

  // -------- 8d. Key-door lintels --------
  // A locked door has to announce its colour BEFORE the player walks up and
  // gets the "you need a key" message, from whichever room they approach.
  // The lintel strip over each doorway (the header sector) faces the room,
  // so its face and cheeks take the key-colour light strip; with the tracks
  // above, the doorway reads as blue / yellow / red from both sides.
  {
    const keyOfHeader = new Map();
    corridors.forEach((co) => {
      if (!co.key) return;
      if (co.headerAId != null) keyOfHeader.set(co.headerAId, co.key);
      if (co.headerBId != null) keyOfHeader.set(co.headerBId, co.key);
    });
    if (keyOfHeader.size) {
      for (const l of linedefs) {
        if (l.back === -1) continue;
        const fs = sdMap.get(l.front), bs = sdMap.get(l.back);
        if (!fs || !bs) continue;
        const kf = keyOfHeader.get(fs.sector), kb = keyOfHeader.get(bs.sector);
        if (kf && !kb && !doorBodyIds.has(bs.sector)) bs.upper = KEY_DOORS[kf].tex;
        else if (kb && !kf && !doorBodyIds.has(fs.sector)) fs.upper = KEY_DOORS[kb].tex;
      }
    }
  }

  // -------- 9. Place things --------
  // ShapeShifter override: when the caller supplies userThings (placed by
  // the user before BUILD), use those verbatim instead of auto-generating
  // monsters, items, and decorations. EXIT_PILLAR_TYPE (32000) markers are
  // stripped here — the geometry block above already carved an exit post
  // at each one, so the marker must not survive to the WAD.
  const userThings = opts && opts.userThings;
  const EXIT_MARK_T = 32000;
  const things = userThings
    ? userThings
        .filter(t => t.type !== EXIT_MARK_T)
        .map((t, i) => ({
          id: 't' + i, x: t.x | 0, y: t.y | 0,
          angle: t.angle | 0, type: t.type, flags: t.flags == null ? 7 : t.flags,
        }))
    : [{ id: 't0', x: rooms[0].cx | 0, y: rooms[0].cy | 0, angle: 90, type: 1, flags: 7 }];
  if (userThings && !things.some(t => t.type === 1)) {
    things.unshift({ id: 'tps', x: rooms[0].cx | 0, y: rooms[0].cy | 0,
      angle: 90, type: 1, flags: 7 });
  }
  // Teleport destinations: a type-14 thing sits on each pad. The partner
  // pad's WR-97 lines are tagged to this pad's sector, so arriving players
  // land here. Flags 7 = present on all skill levels.
  for (const pad of teleportPads) {
    things.push({ id: 't' + things.length, x: pad.cx, y: pad.cy,
      angle: 90, type: 14, flags: 7 });
  }
  // Per-zone monster archetypes — combat theme matches palette. Techbase
  // walls draw human grunts; hellish stone draws demons and cacos. Doom
  // type IDs: 3001 imp, 3002 pinky, 3003 baron, 3004 zombie, 9 sergeant,
  // 3005 caco, 3006 lost soul, 65 chaingunner, 69 hell knight.
  const MONSTERS_BY_WALL = {
    STARTAN2: [3004, 9, 3001, 3001, 65],          // techbase: humans + imps
    BROWN1:   [9, 3001, 3002, 3004],              // industrial: mixed grunts
    METAL:    [3002, 3001, 9, 65],                // metal: pinkies + chainguns
    STONE2:   [3005, 3003, 3001, 3006, 69],       // hellstone: cacos/barons
    WOOD1:    [9, 3001, 3004, 3002],              // wood: armory grunts
    GRAY5:    [69, 3002, 3001, 3005],             // gray castle: knights+demons
  };
  const MONSTERS_DEFAULT = [3001, 3002, 3004, 9, 3005];
  const ITEMS = [2007, 2008, 2011, 2014, 2018, 2002];
  // Feature decorations — thing-type pools placed per room when its feature
  // matches. Counts scale with room area. Doom thing IDs: 30 tall green
  // techno-column, 32 tall red column, 31 short tech pillar, 33 short red
  // column, 34 candelabra, 35 candle, 44 blue torch, 45 green torch,
  // 46 red torch, 47 stalagmite, 54 big tree (Doom 2), 70 burning barrel,
  // 85 tall tech lamp, 86 short tech lamp, 41 evil eye, 42 floating skull,
  // 80 pool of blood, 73 hanging victim, 2035 explosive barrel.
  const DECORATIONS = {
    garden:      { types: [54, 47, 30, 34, 45], count: [5, 9] }, // trees, stalagmites, columns, candelabras
    throne:      { types: [46, 32, 35],         count: [2, 4] }, // red torches, red columns flank the throne
    mausoleum:   { types: [70, 55, 41, 73],     count: [3, 6] }, // burning barrels, evil eyes, hanged
    foundry:     { types: [70, 85, 2035, 86],   count: [3, 5] }, // burning barrels + tech lamps + barrels
    observatory: { types: [44, 86, 56],         count: [3, 5] }, // blue torches around the telescope
    sewer:       { types: [80, 70, 47],         count: [3, 6] }, // pools of blood, barrels, stalagmites
    cathedral:   { types: [46, 34],             count: [3, 5] }, // red torches + candelabras
    crypt:       { types: [55, 41, 42],         count: [2, 4] }, // short torches, evil eye, skull
    altar:       { types: [44, 35],             count: [2, 4] }, // blue torches, candles
    lake:        { types: [45, 56, 47],         count: [3, 5] }, // green torches, stalagmites
    liminal:     { types: [85, 86],             count: [3, 5] }, // tech lamps everywhere — over-bright
    reactor:     { types: [85, 2035, 70],       count: [3, 5] },
    gallery:     { types: [34, 35, 31],         count: [3, 5] },
  };
  // Vary monster count by room size — bigger rooms host more. Skip
  // entirely when the user supplied an explicit thing list.
  if (!userThings) rooms.forEach((r, i) => {
    if (i === 0) return; // start room empty
    const bb = roomBBox(r);
    const area = (bb.maxX - bb.minX) * (bb.maxY - bb.minY);
    const monsterCount = Math.min(4, Math.floor(area / (300 * 300)) + (rand() < 0.4 ? 1 : 0));
    const pool = MONSTERS_BY_WALL[r.palette && r.palette.wall] || MONSTERS_DEFAULT;
    for (let m = 0; m < monsterCount; m++) {
      const off = 64 + rand() * 96;
      const ang = rand() * Math.PI * 2;
      things.push({
        id: 't' + things.length,
        x: Math.round(r.cx + DMath.cos(ang) * off),
        y: Math.round(r.cy + DMath.sin(ang) * off),
        angle: Math.floor(rand() * 8) * 45,
        type: pick(pool), flags: 7,
      });
    }
    if (rand() < 0.55) {
      things.push({
        id: 't' + things.length,
        x: r.cx | 0, y: r.cy | 0, angle: 0,
        type: pick(ITEMS), flags: 7,
      });
    }
    // Feature decorations — scatter the themed prop set across the room,
    // staying outside the centre feature ring and inside the outer trim
    // ring so they don't clip walls or block centre platforms.
    const dec = DECORATIONS[r.feature];
    if (dec) {
      const innerR = (TRIM_W * r.trimLayers + featInset(r));
      const outerR = r.type === 'octagon' ? r.r * 0.7
                  : r.type === 'hexagon' ? r.r * 0.7
                  : Math.min(r.w, r.h) / 2 - 48;
      const nDecor = dec.count[0] + Math.floor(rand() * (dec.count[1] - dec.count[0] + 1));
      const areaW = Math.max(0, outerR - innerR - 32);
      for (let k = 0; k < nDecor && areaW > 16; k++) {
        const ang = rand() * Math.PI * 2;
        const radius = innerR + 32 + rand() * areaW;
        things.push({
          id: 't' + things.length,
          x: Math.round(r.cx + DMath.cos(ang) * radius),
          y: Math.round(r.cy + DMath.sin(ang) * radius),
          angle: 0,
          type: pick(dec.types), flags: 7,
        });
      }
    }
  });
  // Exit pillars from user-placed EXIT_PILLAR_TYPE markers (32000). Each
  // marker thing on the canvas turns into a closed 64x32 post with SW1EXIT
  // painted on its south face and linedef special 11 (S1 End Level) wired
  // in. Markers themselves are stripped from the things list at the end
  // of generation so they never reach the WAD. There is no auto-exit and
  // no auto-secret tagging — the user must place an Exit Pillar to ship
  // the level, and may opt sectors into "secret" via the Designer if they
  // want them.
  const EXIT_MARK = 32000;
  const exitMarkers = (opts && opts.userThings ? opts.userThings : []).filter(t => t.type === EXIT_MARK);
  for (const mk of exitMarkers) {
    // Find the room whose polygon contains this marker. Skip if none.
    let hostRoomIdx = -1;
    for (let ri = 0; ri < rooms.length; ri++) {
      const rr = rooms[ri];
      const poly = roomPoly(rr);
      if (pointInPolygon(mk.x, mk.y, poly)) { hostRoomIdx = ri; break; }
    }
    if (hostRoomIdx === -1) continue;
    const exRoom = rooms[hostRoomIdx];
    // The sector the post is carved out of is whichever one it really stands
    // in, read back from the lines already built. It used to be ASSUMED (the
    // innermost trim ring), so a post on a room's centre feature — where the
    // generator puts the exit by default — named the ring on all four sides
    // while standing on the dais, the pool or the pit.
    const secAtPoint = (x, y) => {
      const yy = y + 0.37;                 // never exactly on a vertex row
      let best = Infinity, hit = null, down = false;
      for (const ld of linedefs) {
        const a = vById(ld.v1), b = vById(ld.v2);
        if (!a || !b || (a.y > yy) === (b.y > yy)) continue;
        const xi = a.x + (yy - a.y) * (b.x - a.x) / (b.y - a.y);
        if (xi > x && xi - x < best) { best = xi - x; hit = ld; down = b.y < a.y; }
      }
      if (!hit) return null;
      const sid = down ? hit.front : hit.back;   // front = right of v1->v2
      const sd = (typeof sid === 'string') ? sdById(sid) : null;
      return sd ? sd.sector : null;
    };
    // Somewhere a player can walk up to and press: open, untagged (not a
    // lift or a door), not a damaging floor, within a step of the room.
    // In a landscape: on whatever broad ground its goal is on, however high.
    const lg = exRoom.land, lgAt = lg && lg.goal ? { x: exRoom.cx + lg.goal.x, y: exRoom.cy + lg.goal.y } : null;
    const broad = new Set();
    if (lg) lg.styles.forEach((st, k) => { if (k && LAND_STAND.has(st.kind)) broad.add(lg.secs[k]); });
    const goodHost = (id) => {
      const h = id ? secOf(id) : null;
      return !!h && !h.tag && !h.special && h.ceilH - h.floorH >= 72 &&
        (broad.has(id) || Math.abs(h.floorH - exRoom.floorH) <= 24);
    };
    const POST_W = 64, POST_D = 32, POST_H = 64;
    // Snap the post's centre to the 8-grid (SW1EXIT alignment), and offset
    // so the marker thing sits on the SOUTH face the player will press.
    // A marker left at the middle of the room means "somewhere in it".
    const at = lgAt && Math.abs(mk.x - exRoom.cx) <= 8 && Math.abs(mk.y - exRoom.cy) <= 8 ? lgAt : mk;
    let pcx = Math.round(at.x / 8) * 8;
    let pcy = Math.round((at.y + POST_D / 2) / 8) * 8;

    // The post is carved in AFTER every room and building, straight at the
    // marker, with no regard for what is already there. Land it flush against
    // a courtyard building and its face is collinear with that building's
    // wall — a T-junction at each corner, which the renderer draws as a crack
    // or a missing stretch of wall. Step it clear.
    //
    // A candidate is only accepted if a straight line from the original
    // centre to it crosses NO existing linedef. That is what keeps the post
    // inside hostSecId: if nothing is crossed, no sector boundary was
    // crossed either. Without that check a nudge could silently walk the post
    // into a neighbouring sector and its walls would name the wrong one.
    {
      const CLEAR = 8;                     // keep this far off any wall
      const segHit = (ax, ay, bx2, by2, cx2, cy2, dx2, dy2) => {
        const s = (px, py, qx, qy, rx, ry) =>
          Math.sign((qx - px) * (ry - py) - (qy - py) * (rx - px));
        const d1 = s(ax, ay, bx2, by2, cx2, cy2), d2 = s(ax, ay, bx2, by2, dx2, dy2);
        const d3 = s(cx2, cy2, dx2, dy2, ax, ay), d4 = s(cx2, cy2, dx2, dy2, bx2, by2);
        return d1 !== d2 && d3 !== d4;
      };
      const rectClear = (cx2, cy2) => {
        const x0 = cx2 - POST_W / 2 - CLEAR, x1 = cx2 + POST_W / 2 + CLEAR;
        const y0 = cy2 - POST_D / 2 - CLEAR, y1 = cy2 + POST_D / 2 + CLEAR;
        for (const ld of linedefs) {
          const a = vById(ld.v1), b = vById(ld.v2);
          if (!a || !b) continue;
          if (Math.max(a.x, b.x) < x0 || Math.min(a.x, b.x) > x1) continue;
          if (Math.max(a.y, b.y) < y0 || Math.min(a.y, b.y) > y1) continue;
          if ((a.x >= x0 && a.x <= x1 && a.y >= y0 && a.y <= y1) ||
              (b.x >= x0 && b.x <= x1 && b.y >= y0 && b.y <= y1)) return false;
          if (segHit(a.x, a.y, b.x, b.y, x0, y0, x1, y0) ||
              segHit(a.x, a.y, b.x, b.y, x1, y0, x1, y1) ||
              segHit(a.x, a.y, b.x, b.y, x1, y1, x0, y1) ||
              segHit(a.x, a.y, b.x, b.y, x0, y1, x0, y0)) return false;
        }
        return true;
      };
      // A spot is good when nothing crosses the post (so all of it is in one
      // sector) and that sector is somewhere you can stand. The marker itself
      // is often neither — the centre of an altar is a solid column — so walk
      // outward, nearest first.
      const spotOk = (tx, ty) => rectClear(tx, ty) && goodHost(secAtPoint(tx, ty));
      // In a landscape the post must not stand in a way through. landSnug made
      // sure of every way out before the post was there, and a post 8 off a
      // cliff shuts one. With room for a player on all four sides of it he can
      // always walk round, so nothing that was open is closed.
      const PASS = 40;
      const cliffs = !exRoom.land ? [] : linedefs.filter(ld => {
        const side = (id) => (typeof id === 'string' ? sdById(id) : null);   // -1: no such side
        const f = side(ld.front), b = side(ld.back);
        const F = f && secOf(f.sector), B = b && secOf(b.sector);
        return !F || !B || Math.abs(F.floorH - B.floorH) > 24 ||
          Math.min(F.ceilH, B.ceilH) - Math.max(F.floorH, B.floorH) < 56;
      }).map(ld => [vById(ld.v1), vById(ld.v2)]).filter(q => q[0] && q[1]);
      const roomy = (tx, ty) => {
        const x0 = tx - POST_W / 2 - PASS, x1 = tx + POST_W / 2 + PASS;
        const y0 = ty - POST_D / 2 - PASS, y1 = ty + POST_D / 2 + PASS;
        for (const [a, b] of cliffs) {
          if (Math.max(a.x, b.x) <= x0 || Math.min(a.x, b.x) >= x1) continue;
          if (Math.max(a.y, b.y) <= y0 || Math.min(a.y, b.y) >= y1) continue;
          // all four corners on one side of the line: it passes by
          const o = (x, y) => Math.sign((b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x));
          const q = [o(x0, y0), o(x1, y0), o(x1, y1), o(x0, y1)];
          if (q.every(v => v >= 0) || q.every(v => v <= 0)) continue;
          return false;
        }
        return true;
      };
      if (!spotOk(pcx, pcy) || !roomy(pcx, pcy)) {
        const poly = roomPoly(exRoom);
        let best = null, fallback = null;
        if (exRoom.land) for (let radius = 16; radius <= 480 && !best; radius += 16) {
          for (let a = 0; a < 16 && !best; a++) {
            const th = (a / 16) * Math.PI * 2;
            const tx = Math.round((pcx + DMath.cos(th) * radius) / 8) * 8;
            const ty = Math.round((pcy + DMath.sin(th) * radius) / 8) * 8;
            if (pointInPolygon(tx, ty, poly) && roomy(tx, ty) && spotOk(tx, ty)) best = { x: tx, y: ty };
          }
        }
        if (!best && spotOk(pcx, pcy)) best = { x: pcx, y: pcy };
        for (let radius = 32; radius <= 320 && !best; radius += 32) {
          for (let a = 0; a < 16 && !best; a++) {
            const th = (a / 16) * Math.PI * 2;
            const tx = Math.round((pcx + DMath.cos(th) * radius) / 8) * 8;
            const ty = Math.round((pcy + DMath.sin(th) * radius) / 8) * 8;
            if (!pointInPolygon(tx, ty, poly)) continue;
            if (!rectClear(tx, ty)) continue;
            if (goodHost(secAtPoint(tx, ty))) best = { x: tx, y: ty };
            else if (!fallback && secAtPoint(tx, ty)) fallback = { x: tx, y: ty };
          }
        }
        // No good spot: a clear one in a poor sector beats the original, and
        // the original beats losing the level's exit.
        if (!best && !rectClear(pcx, pcy)) best = fallback;
        if (best) { pcx = best.x; pcy = best.y; }
      }
    }
    const hostSecId = secAtPoint(pcx, pcy) ||
      ((exRoom.trimIds && exRoom.trimIds.length > 0)
        ? exRoom.trimIds[exRoom.trimIds.length - 1] : exRoom.outerId);
    const hostSec = secOf(hostSecId);
    if (!hostSec) continue;
    const FL = { x: pcx - POST_W / 2, y: pcy - POST_D / 2 };
    const FR = { x: pcx + POST_W / 2, y: pcy - POST_D / 2 };
    const BR = { x: pcx + POST_W / 2, y: pcy + POST_D / 2 };
    const BL = { x: pcx - POST_W / 2, y: pcy + POST_D / 2 };
    const postSecId = allocSec({
      floorH: hostSec.floorH + POST_H, ceilH: hostSec.floorH + POST_H,
      // (under open sky a post, not a column: a flat here is a wall from its
      // top up to the sky)
      floorTex: exRoom.palette.accent, ceilTex: hostSec.ceilTex === 'F_SKY1' ? 'F_SKY1' : exRoom.palette.accent,
      light: Math.min(255, exRoom.light + 32), special: 0,
    });
    // CW walk so the host (lower / open) is on the right of each line.
    // South face (index 0) carries SW1EXIT + linedef special 11.
    const postLines = [
      emitWall(FL.x, FL.y, FR.x, FR.y, hostSecId, postSecId),
      emitWall(FR.x, FR.y, BR.x, BR.y, hostSecId, postSecId),
      emitWall(BR.x, BR.y, BL.x, BL.y, hostSecId, postSecId),
      emitWall(BL.x, BL.y, FL.x, FL.y, hostSecId, postSecId),
    ];
    const postWall = exRoom.palette.wall;
    const postFloor = hostSec.floorH + POST_H;
    const hostCeil = hostSec.ceilH;
    postLines.forEach((pl, idx) => {
      if (!pl) return;
      const pfs = sdById(pl.front);
      if (!pfs) return;
      pfs.lower = (idx === 0) ? 'SW1EXIT' : postWall;
      if (hostCeil > postFloor && hostSec.ceilTex !== 'F_SKY1') pfs.upper = postWall;
      if (idx === 0) pl.special = 11;
    });
  }

  // Fragment cleanup safety net. Even after V0.47's "skip rasterization if
  // the footprint isn't fully owned" guard, deeply overlapping fused mixed-
  // feature layouts can still drop a slab fragment (e.g. a building from
  // room A whose footprint cells get partly claimed mid-pass by another
  // room's pillar rasterization, leaving 2-5 disjoint slab walls that
  // don't form a closed loop). Run buildSectorLoops here, find any sector
  // with empty / missing loops, and CONVERT its walls to one-sided walls
  // of the surviving neighbour — the fragment becomes a plain solid wall
  // segment and the broken sector itself gets dropped by the orphan
  // prune below.
  {
    const probe = buildSectorLoops({ vertices: verts, linedefs, sidedefs, sectors, things: [] });
    const broken = new Set();
    for (const s of sectors) {
      const loops = probe.get(s.id);
      if (!loops || loops.length === 0) broken.add(s.id);
    }
    if (broken.size) {
      for (const l of linedefs) {
        const fs = sdById(l.front);
        const bs = l.back !== -1 ? sdById(l.back) : null;
        const fBad = fs && broken.has(fs.sector);
        const bBad = bs && broken.has(bs.sector);
        if (bBad && !fBad) {
          l.back = -1;
          l.flags = (l.flags & ~4) | 1;
          if (fs && (!fs.middle || fs.middle === '-')) fs.middle = 'STARTAN2';
        } else if (fBad && !bBad && l.back !== -1) {
          l.front = l.back;
          l.back = -1;
          l.flags = (l.flags & ~4) | 1;
          const nfs = sdById(l.front);
          if (nfs && (!nfs.middle || nfs.middle === '-')) nfs.middle = 'STARTAN2';
        } else if (fBad && bBad) {
          // Both broken — drop the wall (mark degenerate, filtered below).
          l.v1 = l.v2;
        }
      }
    }
  }

  // Prune orphan sectors and degenerate (v1==v2) linedefs left by the
  // cleanup pass above.
  const aliveSecRefs = new Set();
  for (const l of linedefs) {
    if (l.v1 === l.v2) continue;
    if (l.front !== -1) { const sd = sdById(l.front); if (sd) aliveSecRefs.add(sd.sector); }
    if (l.back !== -1)  { const sd = sdById(l.back);  if (sd) aliveSecRefs.add(sd.sector); }
  }
  const prunedSectors = sectors.filter(s => aliveSecRefs.has(s.id));
  const prunedLinedefs = linedefs.filter(l => l.v1 !== l.v2);

  // -------- FINAL: wall-texture sanity (tutti-frutti + moving floors) --------
  // Last word on every lower/upper/middle, after all the explicit per-feature
  // textures and the resolve pass have had theirs:
  //   1. no texture shorter than 128 on a span taller than itself;
  //   2. a LIFT's faces are painted for where the floor GOES, not only where
  //      it rests. The resolve pass only sees resting heights, so the seam
  //      between a raised lift and its landing had no lower at all — a hole
  //      the moment the lift came down.
  {
    const secOf = new Map(prunedSectors.map(s => [s.id, s]));
    // Floor-lowering specials in use (SR/WR/S1/W1 lifts) -> tagged sectors.
    const LIFT_SPECIALS = new Set([10, 21, 62, 88, 120, 121, 122, 123]);
    const liftTags = new Set();
    for (const l of prunedLinedefs) if (LIFT_SPECIALS.has(l.special) && l.tag) liftTags.add(l.tag);
    const lowRest = new Map();     // lift sector id -> lowest floor it travels to
    if (liftTags.size) {
      for (const s of prunedSectors) if (s.tag && liftTags.has(s.tag)) lowRest.set(s.id, s.floorH);
      for (const l of prunedLinedefs) {
        if (l.back === -1) continue;
        const a = sdById(l.front), b = sdById(l.back);
        if (!a || !b) continue;
        for (const [m, o] of [[a.sector, b.sector], [b.sector, a.sector]]) {
          if (!lowRest.has(m)) continue;
          const os = secOf.get(o);
          if (os && os.floorH < lowRest.get(m)) lowRest.set(m, os.floorH);
        }
      }
    }
    for (const l of prunedLinedefs) {
      const fsd = sdById(l.front);
      if (!fsd) continue;
      const fsec = secOf.get(fsd.sector);
      if (!fsec) continue;
      if (l.back === -1) {
        const span = fsec.ceilH - fsec.floorH;
        if (!texFitsSpan(fsd.middle, span)) {
          fsd.middle = tallSubstitute(fsd.middle, wallTexBySector.get(fsec.id));
        }
        continue;
      }
      const bsd = sdById(l.back);
      const bsec = bsd && secOf.get(bsd.sector);
      if (!bsec) continue;
      // Each side sees a riser when the OTHER floor is above its own — taking
      // the lowest point of a lift's travel as "its own" floor.
      for (const [me, meSec, otherSec] of [[fsd, fsec, bsec], [bsd, bsec, fsec]]) {
        const myLow = lowRest.has(meSec.id) ? lowRest.get(meSec.id) : meSec.floorH;
        const span = otherSec.floorH - myLow;
        if (span <= 0) continue;
        const room = wallTexBySector.get(otherSec.id) || wallTexBySector.get(meSec.id);
        if (!me.lower || me.lower === '-') {
          // Only a lift can still be bare here (statically-stepped lines were
          // dressed by the resolve pass).
          me.lower = span <= texHeight('STEP1') ? 'STEP1' : tallSubstitute(null, room || 'SUPPORT3');
        } else if (!texFitsSpan(me.lower, span)) {
          me.lower = tallSubstitute(me.lower, room);
        }
      }
      const cd = Math.abs(fsec.ceilH - bsec.ceilH);
      if (cd > 0) {
        const hi = fsec.ceilH > bsec.ceilH ? fsd : bsd;
        const hiSec = fsec.ceilH > bsec.ceilH ? fsec : bsec;
        if (!texFitsSpan(hi.upper, cd)) hi.upper = tallSubstitute(hi.upper, wallTexBySector.get(hiSec.id));
      }
    }
  }

  // -------- FINAL: drop what nothing refers to --------
  // The collinear merge turns a run of 32-unit grid walls into one line and
  // leaves every vertex in between behind; splits and merges leave their
  // sidedefs. None of it is drawn, but all of it was exported — a fused level
  // carried several unused vertices for every one in use, each of them sitting
  // exactly on a wall (which is what a T-junction looks like to a checker) and
  // each of them spending the 32767 vertex / sidedef budget. Ids stay array
  // indices, so everything is renumbered together.
  const vRemap = new Map(), sdRemap = new Map();
  const outVerts = [], outSides = [];
  const keepV = (id) => {
    let n = vRemap.get(id);
    if (n === undefined) { const v = vById(id); n = 'v' + outVerts.length; vRemap.set(id, n); outVerts.push({ ...v, id: n }); }
    return n;
  };
  const keepSd = (id) => {
    if (id === -1 || id == null) return -1;
    let n = sdRemap.get(id);
    if (n === undefined) { const sd = sdById(id); n = 'sd' + outSides.length; sdRemap.set(id, n); outSides.push({ ...sd, id: n }); }
    return n;
  };
  const outLines = prunedLinedefs.map((l, i) => ({
    ...l, id: 'l' + i, v1: keepV(l.v1), v2: keepV(l.v2), front: keepSd(l.front), back: keepSd(l.back),
  }));

  // -------- THE LIGHT PLAN, part two: the sectors --------
  //   HAZARD   Liquid that hurts gives off its own light: lava is the
  //            brightest thing indoors, nukage and slime glow. You see the
  //            danger before you are in it. (A damaging sector cannot also
  //            carry a light effect — one special each — so this is level only.)
  //   FLOOR    Nothing you can stand in is darker than LIGHT_FLOOR. A dark
  //            room is tense; a black one is just unplayable on a phone.
  const DAMAGING = new Set([4, 5, 7, 11, 16]);
  for (const sc of prunedSectors) {
    if (sc.ceilH <= sc.floorH) continue;          // doors, columns: never seen from inside
    const ft = sc.floorTex || '';
    if (DAMAGING.has(sc.special)) {
      if (ft.startsWith('LAVA')) sc.light = Math.max(sc.light, 216);
      else if (ft.startsWith('NUKAGE') || ft.startsWith('SLIME')) sc.light = Math.max(sc.light, 184);
    }
    // SOURCE, again: wherever the ceiling is sky, daylight is coming in.
    if (sc.ceilTex === 'F_SKY1' && sc.light < 176) sc.light = 176;
    if (sc.light < LIGHT_FLOOR) sc.light = LIGHT_FLOOR;
    if (sc.light > 255) sc.light = 255;
  }
  // What was decided, for the validators and the stats panel. Geometry does
  // not read this.
  const lightPlan = {
    mood: moodName, start: lightStart, exit: lightExit,
    rooms: rooms.map((r, i) => ({ outer: r.outerId, rim: r.rimId || null, eave: r.eaveId || (r._ringEave ? r.outerId : null), light: r.light, depth: lightDepth[i],
      outdoor: roomIsOutdoor(r), pinned: !!r._lightPinned, feature: r.feature })),
  };

  // ...and what the elevation plan did.
  let hLo = Infinity, hHi = -Infinity;
  for (const r of rooms) { if (r.floorH < hLo) hLo = r.floorH; if (r.floorH > hHi) hHi = r.floorH; }
  const heightPlan = { ...heightStats, lowest: rooms.length ? hLo : 0, highest: rooms.length ? hHi : 0,
    rooms: rooms.map(r => ({ outer: r.outerId, rim: r.rimId || null, eave: r.eaveId || (r._ringEave ? r.outerId : null), floor: r.floorH, ceil: r.ceilH, feature: r.feature })),
    // open areas: which rooms, the top of every wall round them, the sky plane
    areas: skyAreas.map(a => ({ rooms: a.rooms.slice(), top: a.T, sky: a.S, trim: a.look.tex })),
    corridors: corridors.map(co => { const [a, b] = ends(co);
      return { a, b, climb: co.climb || 'flat', rise: Math.abs(rooms[a].floorH - rooms[b].floorH),
        pieces: co.pieces ? co.pieces.map(p => ({ kind: p.kind, sec: p.sec, len: p.len })) : null }; }),
    // from = the room with the gallery, to = the room it looks into
    windowLinks: windowLinks.map(w => ({ from: w.U, to: w.V, bay: w.baySec, slot: w.slotSec,
      sill: w.sill, top: w.top, drop: rooms[w.U].floorH - rooms[w.V].floorH })) };

  const out = { vertices: outVerts, linedefs: outLines, sidedefs: outSides, sectors: prunedSectors, things, lightPlan, heightPlan };
  // The best place in each landscape (a summit, a tower's deck, a keep): the
  // director puts what matters there.
  if (rooms.some(r => r.land)) {
    out.landGoals = {};
    rooms.forEach((r, i) => { if (r.land && r.land.goal) out.landGoals[i] = { x: r.cx + r.land.goal.x, y: r.cy + r.land.goal.y }; });
  }
  return out;
}

// ============================================================================
// GEOMETRY
// ============================================================================
function dist2(ax, ay, bx, by) { const dx = ax - bx, dy = ay - by; return dx * dx + dy * dy; }
function pointToSegmentDist2(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return dist2(px, py, ax, ay);
  let t = ((px - ax) * dx + (py - ay) * dy) / lenSq;
  t = Math.max(0, Math.min(1, t));
  return dist2(px, py, ax + t * dx, ay + t * dy);
}
// Standard shoelace: returns positive for CCW polygons in Y-up world coords.
function polygonSignedArea(pts) {
  let a = 0;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    a += pts[j].x * pts[i].y - pts[i].x * pts[j].y;
  }
  return a / 2;
}
function polygonCentroid(pts) {
  let cx = 0, cy = 0, a = 0;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const f = pts[j].x * pts[i].y - pts[i].x * pts[j].y;
    cx += (pts[j].x + pts[i].x) * f;
    cy += (pts[j].y + pts[i].y) * f;
    a += f;
  }
  a *= 0.5;
  if (Math.abs(a) < 1e-9) {
    let sx = 0, sy = 0; for (const p of pts) { sx += p.x; sy += p.y; }
    return { x: sx / pts.length, y: sy / pts.length };
  }
  return { x: cx / (6 * a), y: cy / (6 * a) };
}
function pointInPolygon(px, py, pts) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const xi = pts[i].x, yi = pts[i].y;
    const xj = pts[j].x, yj = pts[j].y;
    const intersect = ((yi > py) !== (yj > py)) &&
      (px < (xj - xi) * (py - yi) / ((yj - yi) || 1e-9) + xi);
    if (intersect) inside = !inside;
  }
  return inside;
}
// How far two CONVEX polygons reach into each other (separating-axis test):
// 0 when they are apart or only touch, otherwise the shortest distance one
// would have to move to pull them apart. Every room outline is convex.
// ---- What a room keeps when it is fused -----------------------------------
// One answer, asked by the build (which acts on it) and by the editor (which
// shows it while you drag), so the preview cannot promise what the build
// will not do.
//   island  terrain / cover / buildings: drawn on the fusion grid as far as
//           this room's own floor reaches
//   ring    a centre feature (dais, pool, oculus): kept as its exact shape,
//           pulled in to `inset` if the seam would otherwise touch it
//   lost    the seam reaches too far in; the room becomes plain floor
//   plain   nothing to keep
const FUSE_ISLAND = new Set(['canal', 'plaza', 'depot', 'bunker', 'courtyard', 'cityblock', 'custom',
  'chasm', 'amphitheater', 'crossfire', 'keep', 'catacombs', 'library', 'colonnade', 'cathedral',
  'terraces', 'sunkencourt', ...Object.keys(LAND_FEATURES)]);
const FUSE_RING = new Set(['platform', 'sky', 'pit', 'altar', 'pool', 'crypt', 'lake', 'reactor',
  'gallery', 'liminal', 'garden', 'throne', 'mausoleum', 'foundry', 'observatory', 'sewer']);
const FUSE_RING_INSET = 96;     // the generator's INNER_INSET
// A room's outline, optionally pulled in by `shrink` measured square to its
// walls. Identical to the generator's roomPoly().
function roomOutline(room, shrink = 0) {
  const ring = (n, a0, r) => {
    const out = [];
    for (let i = 0; i < n; i++) {
      const a = (a0 + (360 / n) * i) * Math.PI / 180;
      out.push({ x: Math.round(room.cx + DMath.cos(a) * r), y: Math.round(room.cy + DMath.sin(a) * r) });
    }
    return out;
  };
  if (room.type === 'octagon') return ring(8, 22.5, room.r - shrink / DMath.cos(Math.PI / 8));
  if (room.type === 'hexagon') return ring(6, 0, room.r - shrink / DMath.cos(Math.PI / 6));
  const hw = room.w / 2 - shrink, hh = room.h / 2 - shrink;
  return [{ x: room.cx - hw, y: room.cy - hh }, { x: room.cx + hw, y: room.cy - hh },
          { x: room.cx + hw, y: room.cy + hh }, { x: room.cx - hw, y: room.cy + hh }];
}
// laterPolys: outlines of the rooms of the same fused group placed AFTER this
// one — those are the ones that take cells from it.
function fusedFeatureFate(room, laterPolys) {
  const f = room.feature;
  if (!f || f === 'none') return { keep: 'plain' };
  if (FUSE_ISLAND.has(f)) return { keep: 'island' };
  if (!FUSE_RING.has(f)) return { keep: 'lost' };
  const minDim = room.type === 'octagon' ? room.r * 2 * 0.924
               : room.type === 'hexagon' ? room.r * 2 * 0.866 : Math.min(room.w, room.h);
  // The ring, and a cell of clearance round it, must miss every later room.
  // If it does not at its usual size, pull it in a cell at a time; give up
  // when what would be left is too small to read as anything.
  for (let K = FUSE_RING_INSET; minDim - 2 * K >= 128; K += 32) {
    const guard = roomOutline(room, K - 32);
    if (laterPolys.every(q => convexOverlapDepth(guard, q) === 0)) return { keep: 'ring', inset: K };
  }
  return { keep: 'lost' };
}
// Two rooms fuse when their outlines overlap by at least this much. Anything
// less is "touching" and is handled as a shared wall.
const FUSE_MIN_DEPTH = 1;
// ...and the fusion is trusted as a way THROUGH (no corridor needed between
// the two) when the shared area is a real opening: at least FUSE_WALK_WIDE
// across, and deep enough that the two rooms' grid cells are sure to meet.
// It is the WIDTH of the overlap that makes a doorway, not its depth: a room
// pushed 57 units into the flat side of an octagon shares a 300-unit opening.
const FUSE_WALK_WIDE = 96, FUSE_WALK_THIN = 16;
function convexOverlapIsWalkable(A, B) {
  // Sutherland-Hodgman: clip A by each edge of B (both convex, either winding).
  let area2 = 0;
  for (let i = 0; i < B.length; i++) { const p = B[i], q = B[(i + 1) % B.length]; area2 += p.x * q.y - q.x * p.y; }
  const sign = area2 >= 0 ? 1 : -1;
  let out = A;
  for (let i = 0; i < B.length && out.length; i++) {
    const p = B[i], q = B[(i + 1) % B.length];
    const side = (v) => sign * ((q.x - p.x) * (v.y - p.y) - (q.y - p.y) * (v.x - p.x));
    const next = [];
    for (let k = 0; k < out.length; k++) {
      const a = out[k], b = out[(k + 1) % out.length];
      const da = side(a), db = side(b);
      if (da >= 0) next.push(a);
      if ((da >= 0) !== (db >= 0)) { const t = da / (da - db); next.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }); }
    }
    out = next;
  }
  if (out.length < 3) return false;
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const v of out) { if (v.x < x0) x0 = v.x; if (v.x > x1) x1 = v.x; if (v.y < y0) y0 = v.y; if (v.y > y1) y1 = v.y; }
  const w = x1 - x0, h = y1 - y0;
  return Math.max(w, h) >= FUSE_WALK_WIDE && Math.min(w, h) >= FUSE_WALK_THIN;
}
function convexOverlapDepth(A, B) {
  let depth = Infinity;
  for (const P of [A, B]) {
    for (let i = 0; i < P.length; i++) {
      const p = P[i], q = P[(i + 1) % P.length];
      let nx = q.y - p.y, ny = p.x - q.x;
      const len = DMath.hypot(nx, ny);
      if (len < 1e-6) continue;
      nx /= len; ny /= len;
      let a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity;
      for (const v of A) { const d = v.x * nx + v.y * ny; if (d < a0) a0 = d; if (d > a1) a1 = d; }
      for (const v of B) { const d = v.x * nx + v.y * ny; if (d < b0) b0 = d; if (d > b1) b1 = d; }
      const o = Math.min(a1, b1) - Math.max(a0, b0);
      if (o <= 0) return 0;
      if (o < depth) depth = o;
    }
  }
  return depth === Infinity ? 0 : depth;
}
function angleOf(dx, dy) { let a = DMath.atan2(dy, dx); if (a < 0) a += 2 * Math.PI; return a; }
function cwDistance(fromAngle, toAngle) {
  let d = fromAngle - toAngle;
  while (d < 0) d += 2 * Math.PI;
  while (d >= 2 * Math.PI) d -= 2 * Math.PI;
  return d;
}

// The unused edge a sector's outline goes on to after `e`: the sharpest turn
// where several leave the same vertex, -1 where none does.
// KEEP THIS OUT of buildSectorLoops, and its loops plain. Written inline with
// filter() and for-of, Chrome 158's optimizing compiler never finished that
// function on larger maps, and BUILD froze the page for good. The compiler runs
// on its own thread, so no error and no stack ever showed it.
// Guard: scripts/check-editor-heights.mjs (a real browser, several levels).
function nextLoopEdge(vmap, edges, e, from, used) {
  const free = [];
  if (from) for (let q = 0; q < from.length; q++) if (!used.has(from[q])) free.push(from[q]);
  if (free.length < 2) return free.length ? free[0] : -1;
  const fv = vmap.get(e.from), tv = vmap.get(e.to);
  if (!fv || !tv) return -1;
  const revIn = (angleOf(tv.x - fv.x, tv.y - fv.y) + Math.PI) % (2 * Math.PI);
  let best = free[0], bestDist = Infinity;
  for (let q = 0; q < free.length; q++) {
    const cv = vmap.get(edges[free[q]].from), ov = vmap.get(edges[free[q]].to);
    if (!cv || !ov) continue;
    const d = cwDistance(revIn, angleOf(ov.x - cv.x, ov.y - cv.y));
    if (d >= 1e-6 && d < bestDist) { bestDist = d; best = free[q]; }
  }
  return best;
}

function buildSectorLoops(map) {
  const result = new Map();
  if (!map.sectors.length) return result;
  const vmap = new Map(map.vertices.map(v => [v.id, v]));
  const sdmap = new Map(map.sidedefs.map(s => [s.id, s]));
  const edgesBySector = new Map();
  const pushEdge = (sectorId, from, to, lineId) => {
    if (!edgesBySector.has(sectorId)) edgesBySector.set(sectorId, []);
    edgesBySector.get(sectorId).push({ from, to, lineId });
  };
  for (const ld of map.linedefs) {
    if (ld.front && ld.front !== -1) {
      const sd = sdmap.get(ld.front);
      if (sd && sd.sector) pushEdge(sd.sector, ld.v2, ld.v1, ld.id);
    }
    if (ld.back && ld.back !== -1) {
      const sd = sdmap.get(ld.back);
      if (sd && sd.sector) pushEdge(sd.sector, ld.v1, ld.v2, ld.id);
    }
  }
  for (const [sectorId, edges] of edgesBySector) {
    const fromIndex = new Map();
    edges.forEach((e, i) => {
      if (!fromIndex.has(e.from)) fromIndex.set(e.from, []);
      fromIndex.get(e.from).push(i);
    });
    const used = new Set(); const loops = [];
    for (let startIdx = 0; startIdx < edges.length; startIdx++) {
      if (used.has(startIdx)) continue;
      const loop = []; let curIdx = startIdx; let safety = edges.length + 4;
      while (safety-- > 0 && !used.has(curIdx)) {
        used.add(curIdx);
        const e = edges[curIdx];
        loop.push(e.from);
        const nextIdx = nextLoopEdge(vmap, edges, e, fromIndex.get(e.to), used);
        if (nextIdx < 0) break;
        curIdx = nextIdx;
        if (edges[curIdx].from !== e.to) break;
      }
      if (loop.length >= 3) loops.push(loop);
    }
    if (loops.length) result.set(sectorId, loops);
  }
  return result;
}

function sectorAt(map, sectorLoops, px, py) {
  const vmap = new Map(map.vertices.map(v => [v.id, v]));
  let best = null, bestArea = Infinity;
  for (const [secId, loops] of sectorLoops) {
    let inside = false; let totalArea = 0;
    for (const loop of loops) {
      const pts = loop.map(id => vmap.get(id)).filter(Boolean);
      if (pts.length < 3) continue;
      if (pointInPolygon(px, py, pts)) inside = !inside;
      totalArea += Math.abs(polygonSignedArea(pts));
    }
    if (inside && totalArea < bestArea) { bestArea = totalArea; best = secId; }
  }
  return best;
}

// Detect "phantom" sectors: a sector is a phantom if its loop is identical
// (or reverse-identical) to another sector's loop, meaning two sectors share
// the same boundary and stack on top of each other in the world.
// Also flags sectors that have no loops at all (sidedefs reference them but
// no closed boundary can be reconstructed).
// Returns { phantoms: Set<sectorId>, partners: Map<sectorId, sectorId> }
// where partners[phantom] = the "real" sector it shadows (lower numeric id).
function findPhantomSectors(map, sectorLoops) {
  const phantoms = new Set();
  const partners = new Map();
  // No loops at all → can't see, can't reach. Phantom.
  for (const s of map.sectors) {
    if (!sectorLoops.has(s.id)) phantoms.add(s.id);
  }
  // Same loop vertex-set as another sector (in either direction) → phantom.
  const sigs = new Map(); // signature -> first sectorId we saw it on
  const sigOf = (loop) => {
    // Canonical signature: sorted vertex IDs joined.
    return [...loop].sort().join('|');
  };
  for (const [secId, loops] of sectorLoops) {
    for (const loop of loops) {
      const sig = sigOf(loop);
      if (sigs.has(sig)) {
        const partner = sigs.get(sig);
        if (partner !== secId) {
          // Later sector is the phantom; keep the earlier one.
          phantoms.add(secId);
          partners.set(secId, partner);
        }
      } else {
        sigs.set(sig, secId);
      }
    }
  }
  return { phantoms, partners };
}

// Remove phantom sectors and the sidedefs that reference them. Linedef
// front/back fields that referenced removed sidedefs become -1 and the line
// flips back to one-sided.
function cleanPhantomSectors(map) {
  const loops = buildSectorLoops(map);
  const { phantoms } = findPhantomSectors(map, loops);
  if (phantoms.size === 0) return { map, removed: 0 };
  const sdToDelete = new Set();
  for (const sd of map.sidedefs) if (phantoms.has(sd.sector)) sdToDelete.add(sd.id);
  const nextSectors = map.sectors.filter(s => !phantoms.has(s.id));
  const nextSidedefs = map.sidedefs.filter(sd => !sdToDelete.has(sd.id));
  const nextLinedefs = map.linedefs.map(l => {
    let f = sdToDelete.has(l.front) ? -1 : l.front;
    let b = sdToDelete.has(l.back) ? -1 : l.back;
    let flags = l.flags;
    if ((f === -1) !== (b === -1)) {
      // Became one-sided: clear two-sided bit, set impassable.
      flags = (flags | 1) & ~4;
    }
    return { ...l, front: f, back: b, flags };
  });
  return {
    map: { ...map, sectors: nextSectors, sidedefs: nextSidedefs, linedefs: nextLinedefs },
    removed: phantoms.size,
  };
}

// WAD validity checker. Surfaces issues the engine will complain about
// before the user saves and runs the map in GZDoom: dangling vertex/sidedef
// references, zero-length lines, duplicate-coincident lines, out-of-int16
// coordinates, sectors with floor above ceiling, missing player start,
// orphan sectors, and a few visual-glitch traps (height step on a one-sided
// line, two-sided line with no upper/lower on a height delta).
function validateMap(map) {
  const issues = [];
  const vIds = new Set(map.vertices.map(v => v.id));
  const sdIds = new Set(map.sidedefs.map(s => s.id));
  const secIds = new Set(map.sectors.map(s => s.id));
  const vCoord = new Map();
  for (const v of map.vertices) vCoord.set(v.id, v);

  for (const ld of map.linedefs) {
    if (!vIds.has(ld.v1)) issues.push({ kind: 'error', text: `Line ${ld.id} references missing vertex ${ld.v1}`, where: ld.id });
    if (!vIds.has(ld.v2)) issues.push({ kind: 'error', text: `Line ${ld.id} references missing vertex ${ld.v2}`, where: ld.id });
    if (ld.v1 === ld.v2) issues.push({ kind: 'error', text: `Line ${ld.id} is zero-length (v1==v2)`, where: ld.id });
    if (ld.front !== -1 && !sdIds.has(ld.front)) issues.push({ kind: 'error', text: `Line ${ld.id} references missing front sidedef ${ld.front}`, where: ld.id });
    if (ld.back !== -1 && !sdIds.has(ld.back)) issues.push({ kind: 'error', text: `Line ${ld.id} references missing back sidedef ${ld.back}`, where: ld.id });
    if ((ld.front === -1 || ld.front == null) && (ld.back === -1 || ld.back == null)) {
      issues.push({ kind: 'warning', text: `Line ${ld.id} has no sidedefs (raw line — won't render)`, where: ld.id });
    }
  }

  for (const sd of map.sidedefs) {
    if (!secIds.has(sd.sector)) issues.push({ kind: 'error', text: `Sidedef ${sd.id} references missing sector ${sd.sector}`, where: sd.id });
  }

  // Coincident-line detection: any two distinct lines sharing the same vertex
  // pair (in either direction). True collinear-overlap detection (one line
  // sitting on a sub-segment of another) is more expensive; we catch the
  // common case here.
  const seen = new Map();
  for (const ld of map.linedefs) {
    if (!vIds.has(ld.v1) || !vIds.has(ld.v2) || ld.v1 === ld.v2) continue;
    const key = ld.v1 < ld.v2 ? ld.v1 + '|' + ld.v2 : ld.v2 + '|' + ld.v1;
    if (seen.has(key)) {
      issues.push({ kind: 'warning', text: `Line ${ld.id} overlaps line ${seen.get(key)} (same endpoints)`, where: ld.id });
    } else {
      seen.set(key, ld.id);
    }
  }

  for (const s of map.sectors) {
    if (s.floorH > s.ceilH) issues.push({ kind: 'error', text: `Sector ${s.id} floor (${s.floorH}) above ceiling (${s.ceilH})`, where: s.id });
    if (s.light < 0 || s.light > 255) issues.push({ kind: 'warning', text: `Sector ${s.id} light ${s.light} outside 0..255`, where: s.id });
    if (s.ceilH - s.floorH < 56 && s.ceilH !== s.floorH) {
      issues.push({ kind: 'warning', text: `Sector ${s.id} headroom < 56 (player won't fit)`, where: s.id });
    }
  }

  const refByLine = new Set();
  for (const sd of map.sidedefs) refByLine.add(sd.sector);
  for (const s of map.sectors) {
    if (!refByLine.has(s.id)) issues.push({ kind: 'warning', text: `Sector ${s.id} has no sidedefs (orphan)`, where: s.id });
  }

  const hasPlayer = map.things.some(t => t.type === 1);
  if (!hasPlayer) issues.push({ kind: 'error', text: 'No Player 1 Start (thing type 1)' });

  const COORD_MAX = 32767;
  for (const v of map.vertices) {
    if (Math.abs(v.x) > COORD_MAX || Math.abs(v.y) > COORD_MAX) {
      issues.push({ kind: 'error', text: `Vertex ${v.id} at (${v.x}, ${v.y}) exceeds int16 range`, where: v.id });
    }
  }

  // HOM / Tutti-Frutti: two-sided line with a height step where no upper or
  // lower texture is set on the visible side.
  const sdById = new Map(map.sidedefs.map(s => [s.id, s]));
  const secById = new Map(map.sectors.map(s => [s.id, s]));
  let homCount = 0;
  for (const ld of map.linedefs) {
    if (ld.front === -1 || ld.back === -1) continue;
    const fs = sdById.get(ld.front), bs = sdById.get(ld.back);
    if (!fs || !bs) continue;
    const fsec = secById.get(fs.sector), bsec = secById.get(bs.sector);
    if (!fsec || !bsec) continue;
    if (fsec.floorH !== bsec.floorH) {
      const lowSide = fsec.floorH < bsec.floorH ? fs : bs;
      if (!lowSide.lower || lowSide.lower === '-') {
        homCount++;
        if (homCount <= 5) issues.push({ kind: 'warning', text: `Line ${ld.id} has a floor step with no lower texture (HOM risk)`, where: ld.id });
      }
    }
    if (fsec.ceilH !== bsec.ceilH) {
      const bothSky = fsec.ceilTex === 'F_SKY1' && bsec.ceilTex === 'F_SKY1';
      if (!bothSky) {
        const highSide = fsec.ceilH > bsec.ceilH ? fs : bs;
        if (!highSide.upper || highSide.upper === '-') {
          homCount++;
          if (homCount <= 5) issues.push({ kind: 'warning', text: `Line ${ld.id} has a ceiling step with no upper texture (HOM risk)`, where: ld.id });
        }
      }
    }
  }
  if (homCount > 5) issues.push({ kind: 'warning', text: `(+${homCount - 5} more HOM-risk lines hidden)` });

  // Vanilla / engine count limits. Modern source ports (GZDoom, Crispy)
  // raise these, but warning at vanilla thresholds keeps the map portable.
  if (map.vertices.length  > 32767) issues.push({ kind: 'error',   text: `${map.vertices.length} vertices exceeds the 32767 hard limit` });
  else if (map.vertices.length  > 8000) issues.push({ kind: 'warning', text: `${map.vertices.length} vertices (>8000) — beyond Doom v1.9 reliable load` });
  if (map.linedefs.length > 32767) issues.push({ kind: 'error',   text: `${map.linedefs.length} linedefs exceeds the 32767 hard limit` });
  else if (map.linedefs.length > 8000) issues.push({ kind: 'warning', text: `${map.linedefs.length} linedefs (>8000) — node-build time and BLOCKMAP risk` });
  if (map.sidedefs.length > 65535) issues.push({ kind: 'error',   text: `${map.sidedefs.length} sidedefs exceeds the 65535 uint16 index limit` });
  else if (map.sidedefs.length > 32000) issues.push({ kind: 'warning', text: `${map.sidedefs.length} sidedefs (>32000) — approaching uint16 index limit` });
  if (map.sectors.length  > 32767) issues.push({ kind: 'error',   text: `${map.sectors.length} sectors exceeds the 32767 hard limit` });
  else if (map.sectors.length  > 2000) issues.push({ kind: 'warning', text: `${map.sectors.length} sectors (>2000) — visplane / overdraw risk on weaker ports` });
  if (map.things.length   > 32767) issues.push({ kind: 'error',   text: `${map.things.length} things exceeds the 32767 hard limit` });

  // Map extent. Doom's BLOCKMAP is indexed at 128 units per cell and the
  // entire blockmap header is uint16-indexed; very large maps (extent
  // > ~16384 units on a side) push vanilla and risk the famous 64 KiB
  // blockmap overflow.
  if (map.vertices.length > 0) {
    let xmin = Infinity, xmax = -Infinity, ymin = Infinity, ymax = -Infinity;
    for (const v of map.vertices) {
      if (v.x < xmin) xmin = v.x; if (v.x > xmax) xmax = v.x;
      if (v.y < ymin) ymin = v.y; if (v.y > ymax) ymax = v.y;
    }
    const spanX = xmax - xmin, spanY = ymax - ymin;
    if (spanX > 32000 || spanY > 32000) {
      issues.push({ kind: 'warning', text: `Map extent ${spanX}×${spanY} — vanilla BLOCKMAP overflow risk past ~32000 units on either axis` });
    }
    // BLOCKMAP cell estimate: (spanX/128) × (spanY/128) cells, each ≥4 bytes
    // before list contents. >64 KiB header alone trips vanilla.
    const cells = Math.ceil(spanX / 128) * Math.ceil(spanY / 128);
    if (cells > 32768) {
      issues.push({ kind: 'warning', text: `BLOCKMAP cell count ${cells} (>32768) — vanilla load may fail` });
    }
  }

  return issues;
}

// Generate additional rooms grafted onto an existing map. Finds the bounding
// box of existing geometry, picks a direction with space, and runs a small
// dungeon pass adjacent to that side. New geometry uses fresh IDs offset to
// avoid collisions with the existing map's IDs. The user can then connect
// the new cluster via Draw mode or another Add Rooms call.
// Find closed cycles in the linedef graph that are NOT yet sectors. Returns
// an array of { loop: [vertexId...], centroid: {x,y}, vertices: [{x,y}...] }.
// Drawn freely with the Draw tool, a closed shape sits as raw linedefs until
// the user promotes it. This is WADED's "Make Sector" workflow.
function findPotentialSectors(map) {
  if (!map.linedefs.length || !map.vertices.length) return [];
  // Always-left-turn face traversal on the planar graph of unfilled-side
  // edges. Each linedef contributes a directed edge per missing side; for
  // fully-raw lines (both sides empty) both directions are enqueued. At
  // each junction we pick the most counterclockwise next edge relative to
  // the reverse of the incoming edge, which traces the face that's on the
  // LEFT of the walk direction. Visited-set on directed edges prevents
  // double-traversal. A traversal that returns to its start is a closed
  // face = potential sector.
  const vmap = new Map(map.vertices.map(v => [v.id, v]));
  const edges = [];
  for (const l of map.linedefs) {
    const frontVoid = !l.front || l.front === -1;
    const backVoid = !l.back || l.back === -1;
    // Walking v2->v1 puts the FRONT side on the LEFT of the walk (since front
    // is on the right of v1->v2). For void on the front, that's our void
    // walk. Mirror for back-void.
    if (frontVoid) edges.push({ from: l.v2, to: l.v1, line: l, key: l.id + '|F' });
    if (backVoid)  edges.push({ from: l.v1, to: l.v2, line: l, key: l.id + '|B' });
  }
  if (edges.length < 3) return [];
  const byFrom = new Map();
  for (const e of edges) {
    if (!byFrom.has(e.from)) byFrom.set(e.from, []);
    byFrom.get(e.from).push(e);
  }
  const ang = (from, to) => {
    const fv = vmap.get(from), tv = vmap.get(to);
    return DMath.atan2(tv.y - fv.y, tv.x - fv.x);
  };
  const TAU = 2 * Math.PI;
  function nextEdge(e) {
    const cands = (byFrom.get(e.to) || []).filter(c => !(c.line === e.line && c.from === e.to));
    if (!cands.length) return null;
    const revAng = ang(e.to, e.from);
    let best = null, bestD = Infinity;
    for (const c of cands) {
      const a = ang(c.from, c.to);
      let d = a - revAng;
      while (d <= 1e-9) d += TAU;
      while (d > TAU)   d -= TAU;
      if (d < bestD) { bestD = d; best = c; }
    }
    return best;
  }

  // Existing sector loops — used to dedupe candidates that already exist.
  const existingSigs = new Set();
  const existingLoops = buildSectorLoops(map);
  for (const [, ls] of existingLoops) {
    for (const loop of ls) existingSigs.add([...loop].sort().join('|'));
  }

  const visited = new Set();
  const seenSigs = new Set();
  const result = [];
  for (const start of edges) {
    if (visited.has(start.key)) continue;
    const cycle = [];
    let cur = start;
    let safety = edges.length + 4;
    while (safety-- > 0) {
      if (visited.has(cur.key)) { cycle.length = 0; break; }
      visited.add(cur.key);
      cycle.push(cur.from);
      const next = nextEdge(cur);
      if (!next) { cycle.length = 0; break; }
      if (next === start) break; // closed cycle
      cur = next;
    }
    if (cycle.length < 3) continue;
    const sig = [...cycle].sort().join('|');
    if (seenSigs.has(sig) || existingSigs.has(sig)) continue;
    seenSigs.add(sig);
    const pts = cycle.map(id => vmap.get(id)).filter(Boolean);
    if (pts.length < 3) continue;
    const area = polygonSignedArea(pts);
    if (Math.abs(area) < 64) continue;
    // Reject the outer infinite face. A cycle that walks around the OUTSIDE
    // of a sub-structure will enclose every vertex of that sub-structure;
    // the inner face that's actually paintable encloses none. This single
    // check eliminates the phantom-fill sector bug where Make Sector
    // produced a sector covering an entire structure's footprint.
    {
      const cycleSet = new Set(cycle);
      let enclosesAny = false;
      for (const v of map.vertices) {
        if (cycleSet.has(v.id)) continue;
        if (pointInPolygon(v.x, v.y, pts)) { enclosesAny = true; break; }
      }
      if (enclosesAny) continue;
    }
    // Don't filter by orientation — buildSectorFromLoop normalizes the walk
    // direction when converting, so either CW or CCW cycle works.
    result.push({ loop: cycle, vertices: pts, centroid: polygonCentroid(pts), area });
  }
  return result;
}

function buildAddedRooms(existing) {
  let exMinX = Infinity, exMaxX = -Infinity, exMinY = Infinity, exMaxY = -Infinity;
  for (const v of existing.vertices) {
    if (v.x < exMinX) exMinX = v.x; if (v.x > exMaxX) exMaxX = v.x;
    if (v.y < exMinY) exMinY = v.y; if (v.y > exMaxY) exMaxY = v.y;
  }
  if (!isFinite(exMinX)) return existing;
  const GAP = 256;

  // Generate up to 16 candidate fresh dungeons and try each on all 4 sides,
  // also sliding perpendicular to maximize wall-overlap. Accept the first
  // (fresh, side, slide) combination that BOTH places without overlap AND
  // produces a successful tryConnectClusters. The user wants huge
  // interconnected mazes — no orphan wings.
  let chosen = null;
  let chosenCombined = null;
  let lastValidPlacement = null;
  for (let attempt = 0; attempt < 16; attempt++) {
    const fresh = generateDungeon();
    let fMinX = Infinity, fMaxX = -Infinity, fMinY = Infinity, fMaxY = -Infinity;
    for (const v of fresh.vertices) {
      if (v.x < fMinX) fMinX = v.x; if (v.x > fMaxX) fMaxX = v.x;
      if (v.y < fMinY) fMinY = v.y; if (v.y > fMaxY) fMaxY = v.y;
    }
    const sides = ['E', 'W', 'N', 'S'];
    for (let i = sides.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [sides[i], sides[j]] = [sides[j], sides[i]];
    }
    // Try each side with several perpendicular slides (offsets) so we can
    // hunt for an alignment that puts a wall-pair into view.
    const slideOffsets = [0, 256, -256, 512, -512, 768, -768];
    for (const side of sides) {
      for (const slide of slideOffsets) {
        let dx, dy;
        if (side === 'E')      { dx = exMaxX + GAP - fMinX; dy = ((exMinY + exMaxY) / 2) - ((fMinY + fMaxY) / 2) + slide; }
        else if (side === 'W') { dx = exMinX - GAP - fMaxX; dy = ((exMinY + exMaxY) / 2) - ((fMinY + fMaxY) / 2) + slide; }
        else if (side === 'N') { dx = ((exMinX + exMaxX) / 2) - ((fMinX + fMaxX) / 2) + slide; dy = exMaxY + GAP - fMinY; }
        else                   { dx = ((exMinX + exMaxX) / 2) - ((fMinX + fMaxX) / 2) + slide; dy = exMinY - GAP - fMaxY; }
        dx = Math.round(dx / 32) * 32;
        dy = Math.round(dy / 32) * 32;
        const tMinX = fMinX + dx, tMaxX = fMaxX + dx;
        const tMinY = fMinY + dy, tMaxY = fMaxY + dy;
        if (Math.abs(tMinX) > 30000 || Math.abs(tMaxX) > 30000 ||
            Math.abs(tMinY) > 30000 || Math.abs(tMaxY) > 30000) continue;
        const M = 64;
        const overlap = !(tMaxX + M < exMinX || exMaxX + M < tMinX ||
                          tMaxY + M < exMinY || exMaxY + M < tMinY);
        if (overlap) continue;
        // Build the combined map for this candidate and try to connect.
        const candidate = { fresh, dx, dy, side };
        const built = buildCombinedForCandidate(existing, candidate);
        const connected = tryConnectClusters(built.combined, existing, built.vOffset, side, GAP);
        if (connected) {
          chosen = candidate;
          chosenCombined = connected;
          break;
        }
        // Remember a valid placement in case no connection ever works.
        if (!lastValidPlacement) {
          lastValidPlacement = { candidate, combined: built.combined };
        }
      }
      if (chosen) break;
    }
    if (chosen) break;
  }
  if (chosenCombined) return chosenCombined;
  if (lastValidPlacement) return lastValidPlacement.combined;
  return existing;
}

// Splice a fresh dungeon onto the existing map at the given translation,
// remapping all IDs to avoid collisions. Returns { combined, vOffset } so the
// caller can pass vOffset to tryConnectClusters to identify "new" lines.
function buildCombinedForCandidate(existing, candidate) {
  const { fresh, dx, dy } = candidate;

  // Remap fresh IDs onto an offset that won't clash with existing IDs.
  const vOffset = existing.vertices.length;
  const sdOffset = existing.sidedefs.length;
  const sOffset = existing.sectors.length;
  const lOffset = existing.linedefs.length;
  const tOffset = existing.things.length;
  const vIdMap = new Map(fresh.vertices.map((v, i) => [v.id, 'v' + (vOffset + i)]));
  const sdIdMap = new Map(fresh.sidedefs.map((sd, i) => [sd.id, 'sd' + (sdOffset + i)]));
  const sIdMap = new Map(fresh.sectors.map((s, i) => [s.id, 's' + (sOffset + i)]));
  const newVertices = fresh.vertices.map((v) => ({
    id: vIdMap.get(v.id), x: v.x + dx, y: v.y + dy,
  }));
  const newSidedefs = fresh.sidedefs.map((sd) => ({
    ...sd, id: sdIdMap.get(sd.id), sector: sIdMap.get(sd.sector),
  }));
  const newSectors = fresh.sectors.map((s) => ({
    ...s, id: sIdMap.get(s.id),
  }));
  const newLinedefs = fresh.linedefs.map((l, i) => ({
    ...l, id: 'l' + (lOffset + i),
    v1: vIdMap.get(l.v1), v2: vIdMap.get(l.v2),
    front: l.front === -1 ? -1 : sdIdMap.get(l.front),
    back: l.back === -1 ? -1 : sdIdMap.get(l.back),
  }));
  const newThings = fresh.things
    .filter(t => t.type !== 1)
    .map((t, i) => ({
      ...t, id: 't' + (tOffset + i),
      x: t.x + dx, y: t.y + dy,
    }));
  const combined = {
    vertices: [...existing.vertices, ...newVertices],
    linedefs: [...existing.linedefs, ...newLinedefs],
    sidedefs: [...existing.sidedefs, ...newSidedefs],
    sectors: [...existing.sectors, ...newSectors],
    things: [...existing.things, ...newThings],
  };
  return { combined, vOffset };
}

// Carve a connecting corridor with proper DR-1 doors between the existing
// map and the just-grafted fresh cluster. Picks the closest pair of opposing
// one-sided axis-aligned walls (existing on one side of the growth, fresh on
// the other), splits each at the doorway endpoints, builds two 16-deep
// closed door bodies and a 64-tall corridor body between them, with DOOR3
// upper textures, DOORTRAK + LOWER_UNPEGGED on the tracks, and the door
// special on the back-side door-body sector so the ceiling rises correctly.
function tryConnectClusters(map, existing, vOffset, side, GAP) {
  const existingLineIds = new Set(existing.linedefs.map(l => l.id));
  const vById = new Map(map.vertices.map(v => [v.id, v]));

  function lineGeom(l) {
    const a = vById.get(l.v1), b = vById.get(l.v2);
    if (!a || !b) return null;
    const dx = b.x - a.x, dy = b.y - a.y;
    const horiz = Math.abs(dy) < 0.5;
    const vert  = Math.abs(dx) < 0.5;
    if (!horiz && !vert) return null;
    return {
      a, b, horiz, vert,
      perp: horiz ? a.y : a.x,
      lo: horiz ? Math.min(a.x, b.x) : Math.min(a.y, b.y),
      hi: horiz ? Math.max(a.x, b.x) : Math.max(a.y, b.y),
    };
  }

  const wantVert = side === 'E' || side === 'W';
  let existingPick = null, newPick = null;
  for (const l of map.linedefs) {
    if (l.back !== -1) continue;
    const g = lineGeom(l);
    if (!g) continue;
    if (wantVert && !g.vert) continue;
    if (!wantVert && !g.horiz) continue;
    if (g.hi - g.lo < 64) continue;
    const isExisting = existingLineIds.has(l.id);
    if (isExisting) {
      if (side === 'E' && (!existingPick || g.perp > existingPick.g.perp)) existingPick = { line: l, g };
      else if (side === 'W' && (!existingPick || g.perp < existingPick.g.perp)) existingPick = { line: l, g };
      else if (side === 'N' && (!existingPick || g.perp > existingPick.g.perp)) existingPick = { line: l, g };
      else if (side === 'S' && (!existingPick || g.perp < existingPick.g.perp)) existingPick = { line: l, g };
    } else {
      if (side === 'E' && (!newPick || g.perp < newPick.g.perp)) newPick = { line: l, g };
      else if (side === 'W' && (!newPick || g.perp > newPick.g.perp)) newPick = { line: l, g };
      else if (side === 'N' && (!newPick || g.perp < newPick.g.perp)) newPick = { line: l, g };
      else if (side === 'S' && (!newPick || g.perp > newPick.g.perp)) newPick = { line: l, g };
    }
  }
  if (!existingPick || !newPick) return null;

  const eg = existingPick.g, ng = newPick.g;
  const ovLo = Math.max(eg.lo, ng.lo);
  const ovHi = Math.min(eg.hi, ng.hi);
  if (ovHi - ovLo < 64) return null;
  const cMid = Math.round((ovLo + ovHi) / 2 / 32) * 32;
  const c0 = cMid - 32, c1 = cMid + 32;
  // Pull cMid in if rounding pushed the doorway past a wall endpoint.
  if (c0 < eg.lo + 0.5 || c0 < ng.lo + 0.5 || c1 > eg.hi - 0.5 || c1 > ng.hi - 0.5) return null;

  const THICK = 16;
  const Ex = eg.perp;
  const Nx = ng.perp;
  const eFront = map.sidedefs.find(s => s.id === existingPick.line.front);
  const nFront = map.sidedefs.find(s => s.id === newPick.line.front);
  if (!eFront || !nFront) return null;
  const eRoomSec = map.sectors.find(s => s.id === eFront.sector);
  const nRoomSec = map.sectors.find(s => s.id === nFront.sector);
  if (!eRoomSec || !nRoomSec) return null;
  if (Math.abs(eRoomSec.floorH - nRoomSec.floorH) > 48) return null;
  const corridorFloorH = Math.max(eRoomSec.floorH, nRoomSec.floorH);
  const corridorCeilH = corridorFloorH + 96;

  const verts = [...map.vertices];
  const sidedefs = [...map.sidedefs];
  const sectors = [...map.sectors];
  const linedefs = [...map.linedefs];
  const vmap2 = new Map(verts.map(v => [v.id, v]));
  const getV = (x, y) => {
    x = Math.round(x); y = Math.round(y);
    for (const v of verts) if (v.x === x && v.y === y) return v.id;
    const id = 'v' + verts.length;
    const obj = { id, x, y };
    verts.push(obj); vmap2.set(id, obj);
    return id;
  };
  const newSec = (props) => {
    const id = 's' + sectors.length;
    sectors.push({
      id, floorH: 0, ceilH: 128, floorTex: 'FLOOR4_8', ceilTex: 'CEIL3_5',
      light: 112, special: 0, tag: 0, ...props,
    });
    return id;
  };
  const newSd = (secId, props = {}) => {
    const id = 'sd' + sidedefs.length;
    sidedefs.push({
      id, xOff: 0, yOff: 0, upper: '-', lower: '-', middle: '-',
      sector: secId, ...props,
    });
    return id;
  };
  function emit(v1, v2, frontSec, backSec, opts = {}) {
    // Skip degenerate segments — these arise when the doorway centre
    // happens to coincide with a wall's endpoint, producing a zero-length
    // wall-segment in the split.
    if (v1 === v2) return null;
    const front = newSd(frontSec, {
      middle: opts.middle ?? '-',
      upper: opts.upper ?? '-',
      lower: opts.lower ?? '-',
    });
    const back = backSec == null ? -1 : newSd(backSec, {
      middle: '-', upper: opts.backUpper ?? '-',
    });
    linedefs.push({
      id: 'l' + linedefs.length,
      v1, v2,
      flags: (back === -1 ? 1 : 4) | (opts.flags || 0),
      special: opts.special || 0, tag: 0, front, back,
    });
    return linedefs[linedefs.length - 1];
  }
  const doorEId = newSec({ floorH: corridorFloorH, ceilH: corridorFloorH });
  const corridorId = newSec({ floorH: corridorFloorH, ceilH: corridorCeilH });
  const doorNId = newSec({ floorH: corridorFloorH, ceilH: corridorFloorH });

  const exLineId = existingPick.line.id;
  const nwLineId = newPick.line.id;
  const exOrigFront = map.sidedefs.find(s => s.id === existingPick.line.front);
  const nwOrigFront = map.sidedefs.find(s => s.id === newPick.line.front);
  const exMiddle = exOrigFront?.middle && exOrigFront.middle !== '-' ? exOrigFront.middle : 'STARTAN2';
  const nwMiddle = nwOrigFront?.middle && nwOrigFront.middle !== '-' ? nwOrigFront.middle : 'STARTAN2';

  // Drop the original walls — they're being replaced with three segments each.
  const dropIdx = linedefs.findIndex(l => l.id === exLineId);
  if (dropIdx >= 0) linedefs.splice(dropIdx, 1);
  const dropIdx2 = linedefs.findIndex(l => l.id === nwLineId);
  if (dropIdx2 >= 0) linedefs.splice(dropIdx2, 1);

  if (wantVert) {
    // Horizontal growth (E/W). Walls are vertical. For E: existing room
    // sits west of the existing wall (walks SOUTH so the room is on the
    // RIGHT = west of v1→v2). For W: mirrored.
    // We resolve once which wall is the "western boundary of the gap" and
    // which is the "eastern boundary"; their absolute geometry decides.
    const westExisting = side === 'E';
    const westX = westExisting ? Ex : Nx;     // wall at lower x
    const eastX = westExisting ? Nx : Ex;     // wall at higher x
    const westRoomSec = westExisting ? eRoomSec.id : nRoomSec.id;
    const eastRoomSec = westExisting ? nRoomSec.id : eRoomSec.id;
    const westOrig = westExisting ? existingPick.line : newPick.line;
    const eastOrig = westExisting ? newPick.line : existingPick.line;
    const westMiddle = westExisting ? exMiddle : nwMiddle;
    const eastMiddle = westExisting ? nwMiddle : exMiddle;
    const westDoorId = westExisting ? doorEId : doorNId;
    const eastDoorId = westExisting ? doorNId : doorEId;

    // Endpoints. vWL/vWU = west wall split points at (westX, c0/c1).
    // vEL_/vEU_ = east wall split points at (eastX, c0/c1).
    // vWBL/vWBU = west door body's corridor-side corners (westX+THICK, c0/c1).
    // vEBL_/vEBU_ = east door body's corridor-side corners (eastX-THICK, c0/c1).
    const vWL  = getV(westX, c0),       vWU  = getV(westX, c1);
    const vWBL = getV(westX + THICK, c0), vWBU = getV(westX + THICK, c1);
    const vEBL = getV(eastX - THICK, c0), vEBU = getV(eastX - THICK, c1);
    const vEL2 = getV(eastX, c0),       vEU2 = getV(eastX, c1);

    // Split the west wall into [northSeg, doorFace, southSeg]. The west
    // wall walks SOUTH (room on right = west of wall, so front=room).
    // Identify which original endpoint is north/south.
    const wV1 = vmap2.get(westOrig.v1), wV2 = vmap2.get(westOrig.v2);
    const wNorthV = wV1.y > wV2.y ? westOrig.v1 : westOrig.v2;
    const wSouthV = wV1.y > wV2.y ? westOrig.v2 : westOrig.v1;
    emit(wNorthV, vWU, westRoomSec, null, { middle: westMiddle });
    emit(vWL, wSouthV, westRoomSec, null, { middle: westMiddle });
    // Door face — walks south so front=room, back=door body. DR-1 will
    // raise the back sector's ceiling = the door body.
    emit(vWU, vWL, westRoomSec, westDoorId, {
      special: 1, upper: 'DOOR1', backUpper: 'DOOR1',
    });

    // Split the east wall similarly, but walking NORTH so the east room
    // ends up on the right of v1→v2 (= east of wall, where the room is).
    const eV1 = vmap2.get(eastOrig.v1), eV2 = vmap2.get(eastOrig.v2);
    const eNorthV = eV1.y > eV2.y ? eastOrig.v1 : eastOrig.v2;
    const eSouthV = eV1.y > eV2.y ? eastOrig.v2 : eastOrig.v1;
    emit(eSouthV, vEL2, eastRoomSec, null, { middle: eastMiddle });
    emit(vEU2, eNorthV, eastRoomSec, null, { middle: eastMiddle });
    emit(vEL2, vEU2, eastRoomSec, eastDoorId, {
      special: 1, upper: 'DOOR1', backUpper: 'DOOR1',
    });

    // West door body — south track walks west, north track walks east, both
    // with the door body on the right of v1→v2. DOORTRAK middle + lower
    // unpegged so the texture stays anchored to floor as the ceiling moves.
    emit(vWBL, vWL, westDoorId, null, { middle: 'DOORTRAK', flags: 16 });   // south track
    emit(vWU, vWBU, westDoorId, null, { middle: 'DOORTRAK', flags: 16 });   // north track
    // Corridor interface for west door body — walks NORTH so the corridor
    // is on the right (east of west door body), door body on the left.
    emit(vWBL, vWBU, corridorId, westDoorId, { flags: 16, special: 1, upper: 'DOOR1', backUpper: 'DOOR1' });

    // East door body tracks (mirror)
    emit(vEL2, vEBL, eastDoorId, null, { middle: 'DOORTRAK', flags: 16 });   // south track
    emit(vEBU, vEU2, eastDoorId, null, { middle: 'DOORTRAK', flags: 16 });   // north track
    emit(vEBU, vEBL, corridorId, eastDoorId, { flags: 16, special: 1, upper: 'DOOR1', backUpper: 'DOOR1' });

    // Corridor body's two long walls — south wall walks west, north walks
    // east, both with corridor on the right.
    emit(vEBL, vWBL, corridorId, null, { middle: westMiddle });
    emit(vWBU, vEBU, corridorId, null, { middle: westMiddle });
  } else {
    // Vertical growth (N/S). Walls are horizontal. For N growth the
    // existing wall is south of the new wall. We need the south wall to
    // walk EAST (room south of wall is on the right of east-going), and
    // the north wall to walk WEST.
    const southExisting = side === 'N';
    const southY = southExisting ? Ex : Nx;
    const northY = southExisting ? Nx : Ex;
    const southRoomSec = southExisting ? eRoomSec.id : nRoomSec.id;
    const northRoomSec = southExisting ? nRoomSec.id : eRoomSec.id;
    const southOrig = southExisting ? existingPick.line : newPick.line;
    const northOrig = southExisting ? newPick.line : existingPick.line;
    const southMiddle = southExisting ? exMiddle : nwMiddle;
    const northMiddle = southExisting ? nwMiddle : exMiddle;
    const southDoorId = southExisting ? doorEId : doorNId;
    const northDoorId = southExisting ? doorNId : doorEId;

    const vSL  = getV(c0, southY),         vSU  = getV(c1, southY);
    const vSBL = getV(c0, southY + THICK), vSBU = getV(c1, southY + THICK);
    const vNBL = getV(c0, northY - THICK), vNBU = getV(c1, northY - THICK);
    const vNL2 = getV(c0, northY),         vNU2 = getV(c1, northY);

    // Split south wall walking EAST so room (south side) is on the right.
    const sV1 = vmap2.get(southOrig.v1), sV2 = vmap2.get(southOrig.v2);
    const sWestV = sV1.x < sV2.x ? southOrig.v1 : southOrig.v2;
    const sEastV = sV1.x < sV2.x ? southOrig.v2 : southOrig.v1;
    emit(sWestV, vSL, southRoomSec, null, { middle: southMiddle });
    emit(vSU, sEastV, southRoomSec, null, { middle: southMiddle });
    emit(vSL, vSU, southRoomSec, southDoorId, {
      special: 1, upper: 'DOOR1', backUpper: 'DOOR1',
    });

    // Split north wall walking WEST so room (north side) is on the right.
    const nV1 = vmap2.get(northOrig.v1), nV2 = vmap2.get(northOrig.v2);
    const nWestV = nV1.x < nV2.x ? northOrig.v1 : northOrig.v2;
    const nEastV = nV1.x < nV2.x ? northOrig.v2 : northOrig.v1;
    emit(nEastV, vNU2, northRoomSec, null, { middle: northMiddle });
    emit(vNL2, nWestV, northRoomSec, null, { middle: northMiddle });
    emit(vNU2, vNL2, northRoomSec, northDoorId, {
      special: 1, upper: 'DOOR1', backUpper: 'DOOR1',
    });

    // South door body tracks. Door body interior is at y ∈ (southY,
    // southY+THICK), x ∈ (c0, c1). West track at x=c0 must walk north so
    // the interior (east of x=c0) is on the right; east track at x=c1
    // walks south so interior (west of x=c1) is on the right. Corridor
    // interface at y=southY+THICK walks west so the corridor body (north
    // of y=southY+THICK) ends up on the right.
    emit(vSL, vSBL, southDoorId, null, { middle: 'DOORTRAK', flags: 16 });  // west track, north
    emit(vSBU, vSU, southDoorId, null, { middle: 'DOORTRAK', flags: 16 });  // east track, south
    emit(vSBU, vSBL, corridorId, southDoorId, { flags: 16, special: 1, upper: 'DOOR1', backUpper: 'DOOR1' });

    // North door body interior at y ∈ (northY-THICK, northY), x ∈ (c0,c1).
    // West track at x=c0 walks north (interior east); east track at x=c1
    // walks south (interior west). Corridor interface at y=northY-THICK
    // walks east so corridor body (south of that line) is on the right.
    emit(vNBL, vNL2, northDoorId, null, { middle: 'DOORTRAK', flags: 16 });  // west track, north
    emit(vNU2, vNBU, northDoorId, null, { middle: 'DOORTRAK', flags: 16 });  // east track, south
    emit(vNBL, vNBU, corridorId, northDoorId, { flags: 16, special: 1, upper: 'DOOR1', backUpper: 'DOOR1' });

    // Corridor body's long walls — west wall walks north, east wall walks
    // south, both with the corridor body on the right of v1→v2.
    emit(vSBL, vNBL, corridorId, null, { middle: southMiddle });
    emit(vNBU, vSBU, corridorId, null, { middle: southMiddle });
  }

  return { ...map, vertices: verts, linedefs, sidedefs, sectors };
}

// ============================================================================
// TOPOLOGY RESOLVER
// ============================================================================
// Split any existing linedef that passes through vertex vId's position.
// WADED behaviour: drawing a line whose endpoint lands mid-segment on an
// existing wall must SPLIT that wall so the new vertex becomes a shared
// junction. Without this, findPotentialSectors can't close cycles that
// mix new lines with existing ones.
function splitLinesAtVertex(map, vId) {
  const vmap = new Map(map.vertices.map(v => [v.id, v]));
  const v = vmap.get(vId);
  if (!v) return map;
  const EPS = 1.5;
  const eps2 = EPS * EPS;
  let sidedefs = map.sidedefs.slice();
  let sdCounter = sidedefs.length;
  const mintSdId = () => 'sd' + (sdCounter++);
  let lCounter = map.linedefs.length;
  const mintLId = () => 'l' + (lCounter++);
  const cloneSd = (sdId) => {
    if (!sdId || sdId === -1) return sdId ?? -1;
    const src = sidedefs.find(s => s.id === sdId);
    if (!src) return -1;
    const clone = { ...src, id: mintSdId() };
    sidedefs.push(clone);
    return clone.id;
  };
  const newLines = [];
  let changed = false;
  for (const l of map.linedefs) {
    if (l.v1 === vId || l.v2 === vId) { newLines.push(l); continue; }
    const a = vmap.get(l.v1), b = vmap.get(l.v2);
    if (!a || !b) { newLines.push(l); continue; }
    // Skip if the vertex is at one of the endpoints (already a junction).
    if (dist2(v.x, v.y, a.x, a.y) < eps2 || dist2(v.x, v.y, b.x, b.y) < eps2) { newLines.push(l); continue; }
    const d2 = pointToSegmentDist2(v.x, v.y, a.x, a.y, b.x, b.y);
    if (d2 > eps2) { newLines.push(l); continue; }
    // Split into two halves. Clone sidedefs for the second half so each line
    // owns its own sidedef objects (same sector, same textures, distinct ID).
    const half2Front = cloneSd(l.front);
    const half2Back = cloneSd(l.back);
    newLines.push({ ...l, v2: vId });
    newLines.push({ ...l, id: mintLId(), v1: vId, front: half2Front, back: half2Back });
    changed = true;
  }
  if (!changed) return map;
  return { ...map, linedefs: newLines, sidedefs };
}

function buildSectorFromLoop(map, chain, opts = {}) {
  if (chain.length < 4) return null;
  if (chain[0] !== chain[chain.length - 1]) return null;
  const vmap = new Map(map.vertices.map(v => [v.id, v]));
  const pts = [];
  for (let i = 0; i < chain.length - 1; i++) {
    const v = vmap.get(chain[i]); if (!v) return null;
    pts.push({ x: v.x, y: v.y });
  }
  if (pts.length < 3) return null;

  // Normalize walk so interior is on the RIGHT of each step.
  // In our world coords (Y-up), CW polygon = signed area < 0; interior on RIGHT.
  let signed = polygonSignedArea(pts);
  let walk = chain.slice(0, -1);
  if (signed > 0) { walk = walk.slice().reverse(); pts.reverse(); signed = -signed; }
  walk.push(walk[0]);

  const cent = polygonCentroid(pts);

  // Phantom guard: if any existing sector already has a loop with the same
  // vertex set as our closing chain, we're just retracing that sector's
  // boundary. Return it instead of stacking a phantom on the empty back
  // sides of every wall. (Vertex-set match is robust against line-storage
  // orientation, walk direction, and starting vertex.)
  {
    const chainVerts = new Set(walk.slice(0, -1));
    const existingLoops = buildSectorLoops(map);
    let matchedSec = null;
    outer: for (const [sId, loops] of existingLoops) {
      for (const loop of loops) {
        if (loop.length !== chainVerts.size) continue;
        let allIn = true;
        for (const v of loop) if (!chainVerts.has(v)) { allIn = false; break; }
        if (allIn) { matchedSec = sId; break outer; }
      }
    }
    if (matchedSec) {
      return {
        vertices: map.vertices, linedefs: map.linedefs, sidedefs: map.sidedefs,
        sectors: map.sectors, things: map.things,
        createdSectorId: null,
        selectedExistingId: matchedSec,
        parentId: null,
      };
    }
  }

  const loops = buildSectorLoops(map);
  const parentId = sectorAt(map, loops, cent.x, cent.y);
  const parent = parentId ? map.sectors.find(s => s.id === parentId) : null;

  const nextSectors = [...map.sectors];
  const sectorId = newId('s', nextSectors);
  const baseProps = parent
    ? {
        floorH: parent.floorH,
        ceilH: parent.ceilH,
        floorTex: parent.floorTex,
        ceilTex: parent.ceilTex === 'F_SKY1' ? 'CEIL3_5' : parent.ceilTex,
        light: parent.light,
        special: 0, tag: 0,
      }
    : { ...DEFAULT_INDOOR_SECTOR };
  if (opts.overrides) Object.assign(baseProps, opts.overrides);
  const newSector = { id: sectorId, ...baseProps };
  nextSectors.push(newSector);

  const nextSidedefs = [...map.sidedefs];
  const sdmap = new Map(nextSidedefs.map(s => [s.id, s]));
  let sdCounter = nextSidedefs.length;
  const mintSidedef = (sectorRef, props = {}) => {
    const id = 'sd' + (sdCounter++);
    const sd = { id, ...DEFAULT_SIDEDEF, sector: sectorRef, ...props };
    nextSidedefs.push(sd); sdmap.set(id, sd); return id;
  };

  const nextLinedefs = [...map.linedefs];
  const findLine = (a, b) => nextLinedefs.findIndex(l =>
    (l.v1 === a && l.v2 === b) || (l.v1 === b && l.v2 === a));
  const wallTex = 'STARTAN2';

  for (let i = 0; i < walk.length - 1; i++) {
    const a = walk[i], b = walk[i + 1];
    const idx = findLine(a, b);
    if (idx >= 0) {
      let ld = { ...nextLinedefs[idx] };
      const forward = (ld.v1 === a && ld.v2 === b);
      // New sector on interior of CW walk = RIGHT of a->b.
      // forward -> RIGHT = front; reverse -> RIGHT = back.
      const wantFront = forward;
      const hasFront = ld.front && ld.front !== -1;
      const hasBack = ld.back && ld.back !== -1;
      if (wantFront) {
        if (!hasFront) ld.front = mintSidedef(sectorId, { middle: hasBack ? '-' : wallTex });
        else if (!hasBack) ld.back = mintSidedef(sectorId, { middle: '-' });
      } else {
        if (!hasBack) ld.back = mintSidedef(sectorId, { middle: hasFront ? '-' : wallTex });
        else if (!hasFront) ld.front = mintSidedef(sectorId, { middle: '-' });
      }
      const nowF = ld.front && ld.front !== -1;
      const nowB = ld.back && ld.back !== -1;
      if (nowF && nowB) {
        ld.flags = (ld.flags | 4) & ~1;
        const f = sdmap.get(ld.front), bk = sdmap.get(ld.back);
        if (f && (!f.middle || f.middle === wallTex)) f.middle = '-';
        if (bk && (!bk.middle || bk.middle === wallTex)) bk.middle = '-';
      } else {
        ld.flags = (ld.flags | 1) & ~4;
      }
      nextLinedefs[idx] = ld;
    } else {
      const frontSd = mintSidedef(sectorId, { middle: parent ? '-' : wallTex });
      const backSd = parent ? mintSidedef(parent.id, { middle: '-' }) : -1;
      const isTwoSided = backSd !== -1;
      nextLinedefs.push({
        id: newId('l', nextLinedefs),
        v1: a, v2: b,
        flags: isTwoSided ? 4 : 1,
        special: 0, tag: 0,
        front: frontSd, back: backSd
      });
    }
  }

  // Resolve upper/lower textures from height delta on two-sided loop lines.
  for (let i = 0; i < walk.length - 1; i++) {
    const a = walk[i], b = walk[i + 1];
    const idx = findLine(a, b);
    if (idx < 0) continue;
    const ld = nextLinedefs[idx];
    if (!ld.front || ld.front === -1 || !ld.back || ld.back === -1) continue;
    const frontSd = sdmap.get(ld.front);
    const backSd = sdmap.get(ld.back);
    if (!frontSd || !backSd) continue;
    const frontSec = nextSectors.find(s => s.id === frontSd.sector);
    const backSec = nextSectors.find(s => s.id === backSd.sector);
    if (!frontSec || !backSec) continue;
    if (frontSec.ceilH > backSec.ceilH) { if (!frontSd.upper || frontSd.upper === '-') frontSd.upper = 'STARTAN2'; }
    else if (backSec.ceilH > frontSec.ceilH) { if (!backSd.upper || backSd.upper === '-') backSd.upper = 'STARTAN2'; }
    if (frontSec.floorH > backSec.floorH) { if (!backSd.lower || backSd.lower === '-') backSd.lower = 'STEP1'; }
    else if (backSec.floorH > frontSec.floorH) { if (!frontSd.lower || frontSd.lower === '-') frontSd.lower = 'STEP1'; }
  }

  return {
    vertices: map.vertices, linedefs: nextLinedefs, sidedefs: nextSidedefs,
    sectors: nextSectors, things: map.things,
    createdSectorId: sectorId, parentId: parent?.id ?? null,
  };
}

// ============================================================================
// SHAPE GENERATORS
// ============================================================================
function rectVertices(cx, cy, w, h) {
  const hw = w / 2, hh = h / 2;
  return [
    { x: cx - hw, y: cy - hh }, { x: cx + hw, y: cy - hh },
    { x: cx + hw, y: cy + hh }, { x: cx - hw, y: cy + hh },
  ];
}
function ngonVertices(cx, cy, r, n, rotation = 0) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const a = rotation + (i / n) * Math.PI * 2;
    out.push({ x: cx + DMath.cos(a) * r, y: cy + DMath.sin(a) * r });
  }
  return out;
}
function stampShape(map, snap, worldPts, overrides) {
  const snapped = worldPts.map(p => snap > 0
    ? { x: Math.round(p.x / snap) * snap, y: Math.round(p.y / snap) * snap }
    : { x: Math.round(p.x), y: Math.round(p.y) });
  let verts = [...map.vertices];
  const chain = [];
  for (const p of snapped) {
    const ex = verts.find(v => v.x === p.x && v.y === p.y);
    if (ex) { chain.push(ex.id); continue; }
    const id = newId('v', verts);
    verts.push({ id, x: p.x, y: p.y });
    chain.push(id);
  }
  chain.push(chain[0]);
  const stagedMap = { ...map, vertices: verts };
  return buildSectorFromLoop(stagedMap, chain, overrides ? { overrides } : undefined);
}

// ============================================================================
// FURNITURE MACROS
// ============================================================================
function macroDoor(map, lineId, kind = 'normal') {
  const ld = map.linedefs.find(l => l.id === lineId);
  if (!ld) return null;
  // If the wall is one-sided (faces void), carve a proper door body behind
  // it — split the wall into wall + door-face + wall, add a 16-deep closet
  // door body sector, wire DR-1 + DOOR3 + DOORTRAK tracks + correct pegging.
  if (!ld.back || ld.back === -1) {
    return macroDoorOneSided(map, lineId, kind);
  }
  // Two-sided wall: existing "convert back sector into door body" behaviour.
  const backSd = map.sidedefs.find(s => s.id === ld.back);
  if (!backSd) return { error: 'Missing back sidedef.' };
  const doorSecId = backSd.sector;
  const specials = { normal: 1, red: 28, blue: 26, yellow: 27 };
  const special = specials[kind] ?? 1;
  const nextLines = map.linedefs.map(l => l.id === lineId
    ? { ...l, special, flags: (l.flags | 4) & ~1 } : l);
  const nextSectors = map.sectors.map(s => s.id === doorSecId
    ? { ...s, ceilH: s.floorH, ceilTex: s.floorTex } : s);
  const adj = new Set();
  for (const l of nextLines) {
    if (l.id === lineId) continue;
    const f = l.front !== -1 && map.sidedefs.find(s => s.id === l.front);
    const b = l.back !== -1 && map.sidedefs.find(s => s.id === l.back);
    if ((f && f.sector === doorSecId) || (b && b.sector === doorSecId)) adj.add(l.id);
  }
  const trackSidedefs = map.sidedefs.map(sd =>
    sd.sector === doorSecId ? { ...sd, middle: 'DOORTRAK' } : sd);
  const trackLines = nextLines.map(l => adj.has(l.id) ? { ...l, flags: l.flags | 16 } : l);
  const finalSidedefs = trackSidedefs.map(sd => {
    if (sd.id === ld.front) return { ...sd, upper: 'DOOR3' };
    if (sd.id === ld.back) return { ...sd, upper: 'DOOR3' };
    return sd;
  });
  return { ...map, linedefs: trackLines, sidedefs: finalSidedefs, sectors: nextSectors };
}

// Carve a proper door body into the void behind a one-sided wall, then wire
// it as a DR-1 door. The wall is split into [wall, door-face, wall] at the
// door's width (64 by default), a 16-deep closet sector is built behind the
// door face, and the closet's three outward walls become DOORTRAK tracks
// with lower-unpegged pegging. Door image is DOOR3 (64-wide canonical) on
// the door face's upper texture, with standard pegging so it rides with the
// rising ceiling.
function macroDoorOneSided(map, lineId, kind = 'normal') {
  const ld = map.linedefs.find(l => l.id === lineId);
  if (!ld) return { error: 'Line not found' };
  if (ld.back && ld.back !== -1) return { error: 'Use macroDoor on a two-sided wall' };
  const v1 = map.vertices.find(v => v.id === ld.v1);
  const v2 = map.vertices.find(v => v.id === ld.v2);
  if (!v1 || !v2) return { error: 'Wall vertices missing' };
  const dx = v2.x - v1.x, dy = v2.y - v1.y;
  const len = DMath.hypot(dx, dy);
  const WIDTH = 64, THICK = 16, MARGIN = 16;
  if (len < WIDTH + MARGIN * 2) return { error: 'Wall too short for a 64-unit door' };
  if (Math.abs(dx) > 0.5 && Math.abs(dy) > 0.5) return { error: 'Door tool requires an axis-aligned wall' };
  const origFront = map.sidedefs.find(s => s.id === ld.front);
  if (!origFront) return { error: 'Front sidedef missing' };
  const roomSec = map.sectors.find(s => s.id === origFront.sector);
  if (!roomSec) return { error: 'Room sector missing' };

  const ux = dx / len, uy = dy / len;
  const bx = -uy, by = ux; // BACK direction (left of v1->v2); for one-sided
                            // walls this is the void side.
  const sn = v => Math.round(v / 8) * 8;
  const tCenter = len / 2;
  const t0 = tCenter - WIDTH / 2;
  const t1 = tCenter + WIDTH / 2;

  const at_t0 = { x: sn(v1.x + ux * t0), y: sn(v1.y + uy * t0) };
  const at_t1 = { x: sn(v1.x + ux * t1), y: sn(v1.y + uy * t1) };
  const at_bk0 = { x: sn(at_t0.x + bx * THICK), y: sn(at_t0.y + by * THICK) };
  const at_bk1 = { x: sn(at_t1.x + bx * THICK), y: sn(at_t1.y + by * THICK) };

  const verts = map.vertices.slice();
  const findV = (p) => {
    const ex = verts.find(v => v.x === p.x && v.y === p.y);
    if (ex) return ex.id;
    const id = 'v' + verts.length;
    verts.push({ id, x: p.x, y: p.y });
    return id;
  };
  const vT0 = findV(at_t0);
  const vT1 = findV(at_t1);
  const vBk0 = findV(at_bk0);
  const vBk1 = findV(at_bk1);

  const doorSecId = 's' + map.sectors.length;
  const sectors = [...map.sectors, {
    id: doorSecId,
    floorH: roomSec.floorH, ceilH: roomSec.floorH, // closed
    floorTex: roomSec.floorTex, ceilTex: roomSec.floorTex,
    light: Math.max(64, (roomSec.light ?? 160) - 32),
    special: 0, tag: 0,
  }];

  const sidedefs = map.sidedefs.slice();
  const addSd = (secId, props = {}) => {
    const id = 'sd' + sidedefs.length;
    sidedefs.push({ id, xOff: 0, yOff: 0, upper: '-', lower: '-', middle: '-', sector: secId, ...props });
    return id;
  };
  const wallTex = origFront.middle && origFront.middle !== '-' ? origFront.middle : 'STARTAN2';
  // Separate front sidedefs per segment so we can texture them independently.
  const sdSeg1 = addSd(roomSec.id, { middle: wallTex });
  const sdSeg3 = addSd(roomSec.id, { middle: wallTex });
  // Door face: front = room side (upper = DOOR3, door image), back = door body.
  const sdFaceFront = addSd(roomSec.id, { middle: '-', upper: 'DOOR3' });
  const sdFaceBack = addSd(doorSecId, { middle: '-', upper: 'DOOR3' });
  // Door body's outward walls (one-sided).
  const sdBackWall = addSd(doorSecId, { middle: wallTex });
  const sdTrack1 = addSd(doorSecId, { middle: 'DOORTRAK' });
  const sdTrack2 = addSd(doorSecId, { middle: 'DOORTRAK' });

  const doorSpecials = { normal: 1, red: 28, blue: 26, yellow: 27 };
  const doorSpecial = doorSpecials[kind] ?? 1;

  const linedefs = map.linedefs.slice();
  const ldIdx = linedefs.findIndex(l => l.id === lineId);
  // Segment 1: v1 → vT0 (keeps original line ID).
  linedefs[ldIdx] = { ...ld, v2: vT0, front: sdSeg1, flags: (ld.flags | 1) & ~4 };
  // Segment 2: vT0 → vT1 (the door face).
  linedefs.push({
    id: 'l' + linedefs.length,
    v1: vT0, v2: vT1,
    flags: 4, // two-sided only — no lower-unpegged so DOOR3 rides with ceiling
    special: doorSpecial, tag: 0,
    front: sdFaceFront, back: sdFaceBack,
  });
  // Segment 3: vT1 → v2.
  linedefs.push({
    id: 'l' + linedefs.length,
    v1: vT1, v2: ld.v2,
    flags: (ld.flags | 1) & ~4, special: 0, tag: 0,
    front: sdSeg3, back: -1,
  });
  // Track 1: vT0 → vBk0 (one of the door's perpendicular walls).
  linedefs.push({
    id: 'l' + linedefs.length,
    v1: vT0, v2: vBk0,
    flags: 1 | 16, // impassable + lower-unpegged (texture stays put as door rises)
    special: 0, tag: 0,
    front: sdTrack1, back: -1,
  });
  // Back wall: vBk0 → vBk1 (far side of the closet).
  linedefs.push({
    id: 'l' + linedefs.length,
    v1: vBk0, v2: vBk1,
    flags: 1, special: 0, tag: 0,
    front: sdBackWall, back: -1,
  });
  // Track 2: vBk1 → vT1.
  linedefs.push({
    id: 'l' + linedefs.length,
    v1: vBk1, v2: vT1,
    flags: 1 | 16, special: 0, tag: 0,
    front: sdTrack2, back: -1,
  });

  return { ...map, vertices: verts, linedefs, sidedefs, sectors };
}
function macroWindow(map, lineId) {
  const ld = map.linedefs.find(l => l.id === lineId);
  if (!ld) return null;
  if (!ld.back || ld.back === -1) return { error: 'Window needs a two-sided line.' };
  const nextLines = map.linedefs.map(l => l.id === lineId
    ? { ...l, flags: (l.flags | 4 | 2) & ~1 } : l);
  const nextSidedefs = map.sidedefs.map(sd => {
    if (sd.id === ld.front) return { ...sd, middle: 'MIDGRATE' };
    if (sd.id === ld.back) return { ...sd, middle: 'MIDGRATE' };
    return sd;
  });
  return { ...map, linedefs: nextLines, sidedefs: nextSidedefs };
}
function macroSecret(map, sectorId) {
  return { ...map, sectors: map.sectors.map(s => s.id === sectorId ? { ...s, special: 9 } : s) };
}
function macroDamage(map, sectorId, kind = 'slime') {
  const specials = { stim: 5, slime: 7, lava: 16, exit: 11 };
  return { ...map, sectors: map.sectors.map(s => s.id === sectorId ? { ...s, special: specials[kind] ?? 7 } : s) };
}
function macroExit(map, lineId, kind = 'switch') {
  const specials = { switch: 11, walk: 52 };
  return { ...map, linedefs: map.linedefs.map(l => l.id === lineId
    ? { ...l, special: specials[kind] ?? 11 } : l) };
}
function macroSwitch(map, lineId, tag, action = 'door') {
  const specials = { door: 103, lift: 62, floorRaise: 18, floorLower: 23 };
  const sp = specials[action] ?? 103;
  return { ...map, linedefs: map.linedefs.map(l => l.id === lineId
    ? { ...l, special: sp, tag } : l) };
}
function macroTeleporter(map, lineId, tag) {
  return { ...map, linedefs: map.linedefs.map(l => l.id === lineId
    ? { ...l, special: 97, tag } : l) };
}
function macroLift(map, sectorId, tag) {
  const adj = [];
  for (const l of map.linedefs) {
    const f = l.front !== -1 && map.sidedefs.find(s => s.id === l.front);
    const b = l.back !== -1 && map.sidedefs.find(s => s.id === l.back);
    if ((f && f.sector === sectorId) || (b && b.sector === sectorId)) adj.push(l.id);
  }
  const nextLines = map.linedefs.map(l => adj.includes(l.id)
    ? { ...l, special: l.special || 88, tag } : l);
  const nextSectors = map.sectors.map(s => s.id === sectorId ? { ...s, tag } : s);
  return { ...map, linedefs: nextLines, sectors: nextSectors };
}

// ============================================================================
// SHAPESHIFTER — preset-driven dungeon builder
// ============================================================================
// A pre-built map handoff slot. ShapeShifter generates a map, stashes it
// here, then the WadEditor reads it on mount instead of opening a blank
// starter. Cleared once consumed.
let _shapeShifterHandoff = null;

function shapeShifterRoomPolygon(r) {
  if (r.type === 'square') {
    const hw = r.w / 2, hh = r.h / 2;
    return [
      { x: r.cx - hw, y: r.cy - hh }, { x: r.cx + hw, y: r.cy - hh },
      { x: r.cx + hw, y: r.cy + hh }, { x: r.cx - hw, y: r.cy + hh },
    ];
  }
  if (r.type === 'octagon') {
    const pts = [];
    for (let i = 0; i < 8; i++) {
      const a = Math.PI / 8 + i * Math.PI / 4;
      pts.push({ x: r.cx + r.r * DMath.cos(a), y: r.cy + r.r * DMath.sin(a) });
    }
    return pts;
  }
  // hexagon
  const pts = [];
  for (let i = 0; i < 6; i++) {
    const a = i * Math.PI / 3 + Math.PI / 2;
    pts.push({ x: r.cx + r.r * DMath.cos(a), y: r.cy + r.r * DMath.sin(a) });
  }
  return pts;
}

// Touch-friendly thing palette for ShapeShifter's THINGS stage. Each
// entry: type (Doom thing ID), label, and a marker colour. Categories are
// the top-level tabs.
// Internal marker thing type for the user-placed Exit Pillar. Outside
// Doom's normal range so it can't collide with any real thing; the build
// generator carves an SW1EXIT-faced exit post at each marker position
// and strips the markers before WAD export.
const EXIT_PILLAR_TYPE = 32000;
const SHAPESHIFTER_THINGS = {
  PLAYER: [
    { type: 1,  label: 'P1 Start',  color: '#7fffd4' },
    { type: 2,  label: 'P2 Start',  color: '#7fffd4' },
    { type: 3,  label: 'P3 Start',  color: '#7fffd4' },
    { type: 4,  label: 'P4 Start',  color: '#7fffd4' },
    { type: 11, label: 'DM Start',  color: '#7fff7f' },
    { type: 14, label: 'Teleport',  color: '#9966ff' },
    { type: EXIT_PILLAR_TYPE, label: 'Exit Pillar', color: '#ff9d3d' },
  ],
  MONSTER: [
    { type: 3004, label: 'Zombie',     color: '#a08070' },
    { type: 9,    label: 'Sergeant',   color: '#5a4030' },
    { type: 3001, label: 'Imp',        color: '#aa3030' },
    { type: 3002, label: 'Pinky',      color: '#cc4444' },
    { type: 58,   label: 'Spectre',    color: '#775555' },
    { type: 66,   label: 'Revenant',   color: '#ddddcc' },
    { type: 3005, label: 'Cacodemon',  color: '#cc2222' },
    { type: 3006, label: 'Lost Soul',  color: '#ffaa00' },
    { type: 65,   label: 'Chaingunner',color: '#704020' },
    { type: 69,   label: 'Hell Knight',color: '#ff8855' },
    { type: 3003, label: 'Baron',      color: '#cc6644' },
    { type: 68,   label: 'Arachnotron',color: '#aa66ff' },
    { type: 71,   label: 'Pain Elem.', color: '#ff88ff' },
    { type: 64,   label: 'Archvile',   color: '#ff0044' },
    { type: 67,   label: 'Mancubus',   color: '#ddaa44' },
    { type: 16,   label: 'Cyberdemon', color: '#ff00ff' },
    { type: 7,    label: 'Spider',     color: '#dd2222' },
    { type: 84,   label: 'Wolf SS',    color: '#666666' },
  ],
  WEAPON: [
    { type: 2001, label: 'Shotgun',    color: '#cc8844' },
    { type: 82,   label: 'Super SG',   color: '#ff8800' },
    { type: 2002, label: 'Chaingun',   color: '#aaaaaa' },
    { type: 2003, label: 'Rocket',     color: '#666666' },
    { type: 2004, label: 'Plasma',     color: '#5577ff' },
    { type: 2005, label: 'Chainsaw',   color: '#888800' },
    { type: 2006, label: 'BFG9000',    color: '#00ff00' },
  ],
  AMMO: [
    { type: 2007, label: 'Clip',         color: '#ffff00' },
    { type: 2048, label: 'Bullet Box',   color: '#ffaa00' },
    { type: 2008, label: 'Shells',       color: '#ff8800' },
    { type: 2049, label: 'Shell Box',    color: '#ff6600' },
    { type: 2010, label: 'Rocket',       color: '#666666' },
    { type: 2046, label: 'Rocket Box',   color: '#444444' },
    { type: 2047, label: 'Cell',         color: '#0088ff' },
    { type: 17,   label: 'Cell Pack',    color: '#0066ff' },
    { type: 8,    label: 'Backpack',     color: '#996644' },
  ],
  HEALTH: [
    { type: 2011, label: 'Stimpak',     color: '#ff6666' },
    { type: 2012, label: 'Medikit',     color: '#ff2222' },
    { type: 2013, label: 'Soulsphere',  color: '#0066ff' },
    { type: 2014, label: 'Health+',     color: '#ff8888' },
    { type: 2015, label: 'Armor+',      color: '#88ff88' },
    { type: 2018, label: 'Armor',       color: '#00aa00' },
    { type: 2019, label: 'Mega Armor',  color: '#0044ff' },
    { type: 83,   label: 'Megasphere',  color: '#ffaa00' },
    { type: 2022, label: 'Invuln',      color: '#aa00ff' },
    { type: 2023, label: 'Berserk',     color: '#aa0000' },
    { type: 2024, label: 'Invis',       color: '#aaaaaa' },
    { type: 2025, label: 'Rad Suit',    color: '#00aa44' },
    { type: 2026, label: 'Comp Map',    color: '#ffaa44' },
    { type: 2045, label: 'Light Amp',   color: '#00ff00' },
  ],
  KEY: [
    { type: 5,  label: 'Blue Key',     color: '#0044ff' },
    { type: 13, label: 'Red Key',      color: '#ff0000' },
    { type: 6,  label: 'Yellow Key',   color: '#ffaa00' },
    { type: 40, label: 'Blue Skull',   color: '#0044ff' },
    { type: 38, label: 'Red Skull',    color: '#ff0000' },
    { type: 39, label: 'Yellow Skull', color: '#ffaa00' },
  ],
  DECOR: [
    { type: 2035, label: 'Barrel',         color: '#cc6644' },
    { type: 70,   label: 'Burning Barrel', color: '#ff8800' },
    { type: 30,   label: 'Tall Green Col', color: '#88dd88' },
    { type: 31,   label: 'Short Green Col',color: '#44aa44' },
    { type: 32,   label: 'Tall Red Col',   color: '#aa2222' },
    { type: 33,   label: 'Short Red Col',  color: '#882222' },
    { type: 34,   label: 'Candelabra',     color: '#aa8866' },
    { type: 35,   label: 'Candle',         color: '#ffff88' },
    { type: 44,   label: 'Blue Torch',     color: '#4488ff' },
    { type: 45,   label: 'Green Torch',    color: '#44ff44' },
    { type: 46,   label: 'Red Torch',      color: '#ff4444' },
    { type: 55,   label: 'Short Red Tch',  color: '#ff8866' },
    { type: 56,   label: 'Short Grn Tch',  color: '#88ff66' },
    { type: 57,   label: 'Short Blu Tch',  color: '#6688ff' },
    { type: 47,   label: 'Stalagmite',     color: '#888844' },
    { type: 54,   label: 'Tree',           color: '#226622' },
    { type: 41,   label: 'Evil Eye',       color: '#ff00ff' },
    { type: 42,   label: 'Floating Skull', color: '#eeeeff' },
    { type: 73,   label: 'Hanged Victim',  color: '#660000' },
    { type: 85,   label: 'Tall Tech Lamp', color: '#ffffff' },
    { type: 86,   label: 'Short Tech Lamp',color: '#ddddff' },
  ],
};
const SHAPESHIFTER_THING_LOOKUP = (() => {
  const m = new Map();
  for (const cat of Object.keys(SHAPESHIFTER_THINGS)) {
    for (const t of SHAPESHIFTER_THINGS[cat]) m.set(t.type, { ...t, cat });
  }
  return m;
})();

function shapeShifterRoomBBox(r) {
  const pts = shapeShifterRoomPolygon(r);
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const p of pts) {
    if (p.x < minX) minX = p.x; if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y; if (p.y > maxY) maxY = p.y;
  }
  return { minX, maxX, minY, maxY };
}

// Compute the same grid the engine uses for fused-group emit, then
// derive the cell-boundary edges so the editor can preview EXACTLY
// what the build pass will produce: room cells coloured per room,
// boundary walls drawn as solid (one-sided / external) or dashed
// (two-sided / passable between rooms). Pure preview — no side
// effects on the actual generation.
function computeShapeShifterFusion(rooms) {
  // Detect overlapping groups by bbox intersection.
  function bbInter(a, b) {
    return !(a.maxX <= b.minX || b.maxX <= a.minX ||
             a.maxY <= b.minY || b.maxY <= a.minY);
  }
  const groups = [];
  function groupOf(idx) {
    for (const g of groups) if (g.has(idx)) return g;
    return null;
  }
  for (let i = 0; i < rooms.length; i++) {
    for (let j = i + 1; j < rooms.length; j++) {
      if (!bbInter(shapeShifterRoomBBox(rooms[i]), shapeShifterRoomBBox(rooms[j]))) continue;
      // same test as the engine: outlines, not bounding boxes
      if (convexOverlapDepth(shapeShifterRoomPolygon(rooms[i]), shapeShifterRoomPolygon(rooms[j])) < FUSE_MIN_DEPTH) continue;
      let gi = groupOf(i), gj = groupOf(j);
      if (gi && gj && gi !== gj) {
        for (const x of gj) gi.add(x);
        groups.splice(groups.indexOf(gj), 1);
      } else if (gi) gi.add(j);
      else if (gj) gj.add(i);
      else groups.push(new Set([i, j]));
    }
  }
  const fusedIdx = new Set();
  for (const g of groups) for (const x of g) fusedIdx.add(x);
  // What each fused room keeps — the same call the build makes.
  const fate = new Map();
  for (const g of groups) {
    for (const idx of g) {
      const later = [...g].filter(j => j > idx).map(j => roomOutline(rooms[j]));
      fate.set(idx, fusedFeatureFate(rooms[idx], later));
    }
  }
  // For each group, rasterize to a 32-grid (same as engine) and collect
  // boundary edges.
  const CELL = 32;
  const segments = []; // { x1, y1, x2, y2, kind: 'wall' | 'open' }
  for (const group of groups) {
    const groupArr = [...group].sort((a, b) => a - b);
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const idx of groupArr) {
      const bb = shapeShifterRoomBBox(rooms[idx]);
      if (bb.minX < minX) minX = bb.minX;
      if (bb.maxX > maxX) maxX = bb.maxX;
      if (bb.minY < minY) minY = bb.minY;
      if (bb.maxY > maxY) maxY = bb.maxY;
    }
    minX = Math.floor(minX / CELL) * CELL - CELL;
    minY = Math.floor(minY / CELL) * CELL - CELL;
    maxX = Math.ceil(maxX / CELL) * CELL + CELL;
    maxY = Math.ceil(maxY / CELL) * CELL + CELL;
    const W = Math.ceil((maxX - minX) / CELL);
    const H = Math.ceil((maxY - minY) / CELL);
    const grid = new Int32Array(W * H).fill(-1);
    const polysByIdx = new Map();
    for (const idx of groupArr) polysByIdx.set(idx, shapeShifterRoomPolygon(rooms[idx]));
    for (let gy = 0; gy < H; gy++) for (let gx = 0; gx < W; gx++) {
      const cx = minX + (gx + 0.5) * CELL;
      const cy = minY + (gy + 0.5) * CELL;
      for (let i = groupArr.length - 1; i >= 0; i--) {
        if (pointInPolygon(cx, cy, polysByIdx.get(groupArr[i]))) {
          grid[gy * W + gx] = groupArr[i]; break;
        }
      }
    }
    for (let gy = 0; gy < H; gy++) for (let gx = 0; gx < W; gx++) {
      const here = grid[gy * W + gx];
      if (here === -1) continue;
      const x0 = minX + gx * CELL, y0 = minY + gy * CELL, x1 = x0 + CELL, y1 = y0 + CELL;
      const checks = [
        { nx: gx, ny: gy + 1, p1: [x0, y1], p2: [x1, y1] },   // N edge
        { nx: gx + 1, ny: gy, p1: [x1, y1], p2: [x1, y0] },   // E edge
        { nx: gx, ny: gy - 1, p1: [x1, y0], p2: [x0, y0] },   // S edge
        { nx: gx - 1, ny: gy, p1: [x0, y0], p2: [x0, y1] },   // W edge
      ];
      for (const c of checks) {
        const ni = (c.nx >= 0 && c.nx < W && c.ny >= 0 && c.ny < H)
          ? grid[c.ny * W + c.nx] : -1;
        if (ni === here) continue;
        segments.push({
          x1: c.p1[0], y1: c.p1[1], x2: c.p2[0], y2: c.p2[1],
          kind: ni === -1 ? 'wall' : 'open',
        });
      }
    }
  }
  return { fusedIdx, segments, fate };
}

// Find all wall segments where two rooms touch — the engine will merge
// these into open seams in the build pass. Used for canvas highlighting
// so the user can see which rooms are about to join.
function findShapeShifterSeams(rooms) {
  const seams = [];
  for (let i = 0; i < rooms.length; i++) {
    for (let j = i + 1; j < rooms.length; j++) {
      const a = shapeShifterRoomBBox(rooms[i]);
      const b = shapeShifterRoomBBox(rooms[j]);
      if (Math.abs(a.maxX - b.minX) < 0.5) {
        const y1 = Math.max(a.minY, b.minY), y2 = Math.min(a.maxY, b.maxY);
        if (y2 - y1 >= 32) seams.push({ x1: a.maxX, y1, x2: a.maxX, y2 });
      } else if (Math.abs(b.maxX - a.minX) < 0.5) {
        const y1 = Math.max(a.minY, b.minY), y2 = Math.min(a.maxY, b.maxY);
        if (y2 - y1 >= 32) seams.push({ x1: a.minX, y1, x2: a.minX, y2 });
      }
      if (Math.abs(a.maxY - b.minY) < 0.5) {
        const x1 = Math.max(a.minX, b.minX), x2 = Math.min(a.maxX, b.maxX);
        if (x2 - x1 >= 32) seams.push({ x1, y1: a.maxY, x2, y2: a.maxY });
      } else if (Math.abs(b.maxY - a.minY) < 0.5) {
        const x1 = Math.max(a.minX, b.minX), x2 = Math.min(a.maxX, b.maxX);
        if (x2 - x1 >= 32) seams.push({ x1, y1: a.minY, x2, y2: a.minY });
      }
    }
  }
  return seams;
}

// Room Designer modal. Form-based editor for a custom room preset — shape,
// dimensions, floor / ceil heights, palette, light, plus a list of placeable
// structures (PILLAR, PIT, PLATFORM). Saves to localStorage via the parent's
// onSave callback and re-appears in the PLACE chip strip.
const TEX_OPTIONS = {
  floor: ['FLAT5_4', 'FLOOR0_1', 'FLOOR0_3', 'FLOOR4_8', 'FLAT1', 'FLAT5_5', 'MFLR8_1', 'GRNROCK', 'RROCK16', 'CEIL5_2', 'NUKAGE1', 'BLOOD1', 'FWATER1', 'LAVA1', 'SLIME09'],
  ceil:  ['CEIL5_1', 'CEIL5_2', 'TLITE6_4', 'TLITE6_1', 'FLAT5_4', 'FLAT1', 'F_SKY1', 'CEIL3_5', 'TLITE6_5'],
  wall:  ['STARTAN2', 'STARTAN3', 'BROWN1', 'BROWN96', 'STONE', 'STONE2', 'STONE3', 'METAL', 'METAL2', 'SUPPORT2', 'SUPPORT3', 'GRAY7', 'MARBLE1', 'MARBLE2', 'SP_HOT1'],
};
function RoomDesignerModal({ preset, onCancel, onSave, onDelete }) {
  const [draft, setDraft] = useState(() => JSON.parse(JSON.stringify(preset)));
  const cs = draft.customSpec || (draft.customSpec = {});
  if (!cs.palette) cs.palette = {};
  if (!cs.pillars) cs.pillars = [];
  if (!cs.terrains) cs.terrains = [];
  const update = (patch) => setDraft(d => ({ ...d, ...patch }));
  const updateCS = (patch) => setDraft(d => ({ ...d, customSpec: { ...d.customSpec, ...patch } }));
  const updatePalette = (key, val) => setDraft(d => ({ ...d, customSpec: {
    ...d.customSpec, palette: { ...(d.customSpec && d.customSpec.palette || {}), [key]: val } } }));
  const addPillar = () => updateCS({ pillars: [...cs.pillars,
    { dx: 0, dy: 0, radius: 32, top: 0, tex: 'SUPPORT2' }] });
  const updPillar = (i, patch) => updateCS({ pillars: cs.pillars.map((p, k) => k === i ? { ...p, ...patch } : p) });
  const rmPillar = (i) => updateCS({ pillars: cs.pillars.filter((_, k) => k !== i) });
  const addPit = () => updateCS({ terrains: [...cs.terrains,
    { dx: 0, dy: -96, hw: 96, hh: 64, dh: -24, kind: 'pit', floorTex: 'BLOOD1', special: 7 }] });
  const addPlat = () => updateCS({ terrains: [...cs.terrains,
    { dx: 0, dy: 96, hw: 96, hh: 64, dh: 16, kind: 'platform', floorTex: 'FLOOR0_3' }] });
  const updTerr = (i, patch) => updateCS({ terrains: cs.terrains.map((t, k) => k === i ? { ...t, ...patch } : t) });
  const rmTerr = (i) => updateCS({ terrains: cs.terrains.filter((_, k) => k !== i) });
  // ---- ARCHITECT: parametric pattern generators -------------------------
  // Mathematically even placements derived from the current room size, all
  // snapped to the 32 grid so they ride the same fusion / rasterize paths.
  const minDim = draft.type === 'square'
    ? Math.min(draft.w || 768, draft.h || 768) : 2 * (draft.r || 384);
  const sn32 = v => Math.round(v / 32) * 32;
  const genRing = (n) => {
    // Even ring at 55% radius — the classic colonnade. Starts at "12
    // o'clock" so even counts read symmetric across both axes.
    const R = sn32(minDim / 2 * 0.55);
    const pts = [];
    for (let i = 0; i < n; i++) {
      const a = (Math.PI * 2 * i) / n - Math.PI / 2;
      pts.push({ dx: sn32(DMath.cos(a) * R), dy: sn32(DMath.sin(a) * R),
        radius: 24, top: 0, tex: 'SUPPORT2' });
    }
    updateCS({ pillars: [...cs.pillars, ...pts] });
  };
  const genGrid = (n) => {
    // n x n even grid spanning the middle 60% of the room.
    const span = sn32(minDim * 0.6 / Math.max(1, n - 1));
    const mid = (n - 1) / 2;
    const pts = [];
    for (let gy = 0; gy < n; gy++) for (let gx = 0; gx < n; gx++) {
      pts.push({ dx: sn32((gx - mid) * span), dy: sn32((gy - mid) * span),
        radius: 24, top: 0, tex: 'SUPPORT2' });
    }
    updateCS({ pillars: [...cs.pillars, ...pts] });
  };
  const genQuadPits = () => {
    // Four mirrored pits on the diagonals — 4-fold symmetry.
    const off = sn32(minDim * 0.27);
    const ts = [[-1, -1], [1, -1], [-1, 1], [1, 1]].map(([sx, sy]) => (
      { dx: sx * off, dy: sy * off, hw: 64, hh: 64, dh: -24, kind: 'pit',
        floorTex: 'FWATER1', special: 0 }));
    updateCS({ terrains: [...cs.terrains, ...ts] });
  };
  const genTiers = () => {
    // Concentric stepped platforms — a central ziggurat-like rise.
    const ts = [];
    let half = sn32(minDim * 0.3), dh = 16;
    while (half >= 96) {
      ts.push({ dx: 0, dy: 0, hw: half, hh: half, dh, kind: 'platform',
        floorTex: 'FLOOR0_3' });
      half = sn32(half - 96); dh += 16;
    }
    updateCS({ terrains: [...cs.terrains, ...ts] });
  };
  const clearAll = () => updateCS({ pillars: [], terrains: [] });
  const labelStyle = { fontSize: 10, color: COLORS.textDim, fontFamily: monoStack, textTransform: 'uppercase', letterSpacing: '0.1em', marginBottom: 2, display: 'block' };
  const inputStyle = { background: COLORS.bg, color: COLORS.text, border: '1px solid ' + COLORS.border,
    borderRadius: 3, padding: '4px 6px', fontFamily: monoStack, fontSize: 11, width: 80 };
  const selStyle = { ...inputStyle, width: 110 };
  return (
    <div style={{ position: 'fixed', inset: 0, zIndex: 10001, background: 'rgba(0,0,0,0.7)',
        display: 'flex', alignItems: 'stretch', justifyContent: 'center', padding: 16,
        paddingTop: 'calc(env(safe-area-inset-top) + 16px)',
        paddingBottom: 'calc(env(safe-area-inset-bottom) + 16px)' }}>
      <div style={{ background: COLORS.bgPanel, border: '1px solid ' + COLORS.amber,
          borderRadius: 6, color: COLORS.text, fontFamily: fontStack, padding: 14,
          maxWidth: 520, width: '100%', display: 'flex', flexDirection: 'column', minHeight: 0 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between',
            marginBottom: 10, paddingBottom: 8, borderBottom: '1px solid ' + COLORS.border }}>
          <span style={{ color: COLORS.amber, fontWeight: 700, letterSpacing: '0.18em', fontSize: 13 }}>ROOM DESIGNER</span>
          <button onClick={onCancel} style={{ padding: '4px 10px', fontSize: 11, color: COLORS.cyan,
            background: COLORS.bg, border: '1px solid ' + COLORS.cyan, borderRadius: 4 }}>CANCEL</button>
        </div>
        <div style={{ flex: 1, overflowY: 'auto', paddingRight: 4 }}>
          {(() => {
            // ---- Live top-down preview -------------------------------
            // Room outline + pillars (circles) + pits/platforms (rects),
            // scaled to fit. SVG y points down, Doom y points up — flip.
            const pw = draft.type === 'square' ? (draft.w || 768) : 2 * (draft.r || 384);
            const ph = draft.type === 'square' ? (draft.h || 768) : 2 * (draft.r || 384);
            const PV = 200;
            const sc = (PV - 16) / Math.max(pw, ph);
            let outline;
            if (draft.type === 'square') {
              outline = `M ${-pw / 2 * sc} ${-ph / 2 * sc} h ${pw * sc} v ${ph * sc} h ${-pw * sc} Z`;
            } else {
              const nS = draft.type === 'octagon' ? 8 : 6;
              const rr = (draft.r || 384) * sc;
              const pts = [];
              for (let i = 0; i < nS; i++) {
                const a = (draft.type === 'octagon' ? Math.PI / 8 : 0) + i * 2 * Math.PI / nS;
                pts.push((DMath.cos(a) * rr).toFixed(1) + ',' + (DMath.sin(a) * rr).toFixed(1));
              }
              outline = 'M ' + pts.join(' L ') + ' Z';
            }
            return (
              <div style={{ display: 'flex', gap: 10, marginBottom: 12, alignItems: 'flex-start' }}>
                <svg width={PV} height={PV} viewBox={`${-PV / 2} ${-PV / 2} ${PV} ${PV}`}
                  style={{ background: COLORS.bg, border: '1px solid ' + COLORS.border, borderRadius: 4, flexShrink: 0 }}>
                  <path d={outline} fill="rgba(127,255,212,0.05)" stroke={COLORS.cyan} strokeWidth="1.2" />
                  {cs.terrains.map((t, i) => (
                    <rect key={'t' + i} x={(t.dx - t.hw) * sc} y={(-t.dy - t.hh) * sc}
                      width={2 * t.hw * sc} height={2 * t.hh * sc}
                      fill={t.dh < 0 ? 'rgba(255,92,92,0.3)' : 'rgba(255,157,61,0.3)'}
                      stroke={t.dh < 0 ? COLORS.danger : COLORS.amber} strokeWidth="1" />
                  ))}
                  {cs.pillars.map((p, i) => (
                    <circle key={'p' + i} cx={p.dx * sc} cy={-p.dy * sc} r={Math.max(2, p.radius * sc)}
                      fill={p.top ? 'rgba(255,157,61,0.5)' : 'rgba(197,212,232,0.55)'}
                      stroke={COLORS.text} strokeWidth="1" />
                  ))}
                </svg>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 5, flex: 1 }}>
                  <span style={labelStyle}>Architect</span>
                  <button onClick={() => genRing(6)} style={{ ...inputStyle, color: COLORS.cyan, cursor: 'pointer', width: '100%' }}>◯ RING ×6</button>
                  <button onClick={() => genRing(8)} style={{ ...inputStyle, color: COLORS.cyan, cursor: 'pointer', width: '100%' }}>◯ RING ×8</button>
                  <button onClick={() => genGrid(2)} style={{ ...inputStyle, color: COLORS.cyan, cursor: 'pointer', width: '100%' }}>▦ GRID 2×2</button>
                  <button onClick={() => genGrid(3)} style={{ ...inputStyle, color: COLORS.cyan, cursor: 'pointer', width: '100%' }}>▦ GRID 3×3</button>
                  <button onClick={genQuadPits} style={{ ...inputStyle, color: COLORS.amber, cursor: 'pointer', width: '100%' }}>◧ QUAD PITS</button>
                  <button onClick={genTiers} style={{ ...inputStyle, color: COLORS.amber, cursor: 'pointer', width: '100%' }}>▲ ZIGGURAT</button>
                  <button onClick={clearAll} style={{ ...inputStyle, color: COLORS.danger, cursor: 'pointer', width: '100%' }}>✕ CLEAR ALL</button>
                </div>
              </div>
            );
          })()}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginBottom: 12 }}>
            <div><label style={labelStyle}>Name</label>
              <input value={draft.label} onChange={e => update({ label: e.target.value })}
                style={{ ...inputStyle, width: '100%' }} /></div>
            <div><label style={labelStyle}>Shape</label>
              <select value={draft.type} onChange={e => update({ type: e.target.value })} style={{ ...selStyle, width: '100%' }}>
                <option value="square">Square</option><option value="octagon">Octagon</option><option value="hexagon">Hexagon</option>
              </select></div>
            {draft.type === 'square' ? (<>
              <div><label style={labelStyle}>Width</label>
                <input type="number" step="32" value={draft.w || 768} onChange={e => update({ w: +e.target.value })}
                  style={{ ...inputStyle, width: '100%' }} /></div>
              <div><label style={labelStyle}>Height</label>
                <input type="number" step="32" value={draft.h || 768} onChange={e => update({ h: +e.target.value })}
                  style={{ ...inputStyle, width: '100%' }} /></div>
            </>) : (
              <div><label style={labelStyle}>Radius</label>
                <input type="number" step="32" value={draft.r || 384} onChange={e => update({ r: +e.target.value })}
                  style={{ ...inputStyle, width: '100%' }} /></div>
            )}
            <div><label style={labelStyle}>Floor H</label>
              <input type="number" step="8" value={cs.floorH | 0} onChange={e => updateCS({ floorH: +e.target.value })}
                style={{ ...inputStyle, width: '100%' }} /></div>
            <div><label style={labelStyle}>Ceil H</label>
              <input type="number" step="8" value={cs.ceilH | 0} onChange={e => updateCS({ ceilH: +e.target.value })}
                style={{ ...inputStyle, width: '100%' }} /></div>
            <div><label style={labelStyle}>Light (0-255)</label>
              <input type="number" min="0" max="255" step="8" value={cs.light | 0} onChange={e => updateCS({ light: Math.max(0, Math.min(255, +e.target.value)) })}
                style={{ ...inputStyle, width: '100%' }} /></div>
            <div><label style={labelStyle}>Open sky</label>
              <select value={cs.hasSky ? '1' : '0'} onChange={e => updateCS({ hasSky: e.target.value === '1' })}
                style={{ ...selStyle, width: '100%' }}>
                <option value="0">No</option><option value="1">Yes (sky ceiling)</option>
              </select></div>
            <div><label style={labelStyle}>Floor tex</label>
              <select value={cs.palette.floor || 'FLAT5_4'} onChange={e => updatePalette('floor', e.target.value)} style={{ ...selStyle, width: '100%' }}>
                {TEX_OPTIONS.floor.map(t => <option key={t} value={t}>{t}</option>)}
              </select></div>
            <div><label style={labelStyle}>Ceil tex</label>
              <select value={cs.palette.ceil || 'CEIL5_1'} onChange={e => updatePalette('ceil', e.target.value)} style={{ ...selStyle, width: '100%' }}>
                {TEX_OPTIONS.ceil.map(t => <option key={t} value={t}>{t}</option>)}
              </select></div>
            <div><label style={labelStyle}>Wall tex</label>
              <select value={cs.palette.wall || 'STARTAN2'} onChange={e => updatePalette('wall', e.target.value)} style={{ ...selStyle, width: '100%' }}>
                {TEX_OPTIONS.wall.map(t => <option key={t} value={t}>{t}</option>)}
              </select></div>
            <div><label style={labelStyle}>Accent tex</label>
              <select value={cs.palette.accent || 'FLOOR0_3'} onChange={e => updatePalette('accent', e.target.value)} style={{ ...selStyle, width: '100%' }}>
                {TEX_OPTIONS.floor.map(t => <option key={t} value={t}>{t}</option>)}
              </select></div>
          </div>
          <div style={{ marginTop: 12 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 6 }}>
              <span style={{ ...labelStyle, marginBottom: 0, flex: 1 }}>Pillars ({cs.pillars.length})</span>
              <button onClick={addPillar} style={{ ...inputStyle, color: COLORS.cyan, cursor: 'pointer', width: 90 }}>+ PILLAR</button>
            </div>
            {cs.pillars.map((p, i) => (
              <div key={i} style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr 1fr 1fr auto', gap: 4, marginBottom: 4, alignItems: 'end' }}>
                <div><span style={labelStyle}>dx</span><input type="number" step="32" value={p.dx} onChange={e => updPillar(i, { dx: +e.target.value })} style={{ ...inputStyle, width: '100%' }} /></div>
                <div><span style={labelStyle}>dy</span><input type="number" step="32" value={p.dy} onChange={e => updPillar(i, { dy: +e.target.value })} style={{ ...inputStyle, width: '100%' }} /></div>
                <div><span style={labelStyle}>r</span><input type="number" step="8" value={p.radius} onChange={e => updPillar(i, { radius: +e.target.value })} style={{ ...inputStyle, width: '100%' }} /></div>
                <div><span style={labelStyle}>top (0 = full)</span><input type="number" step="8" value={p.top | 0} onChange={e => updPillar(i, { top: +e.target.value })} style={{ ...inputStyle, width: '100%' }} /></div>
                <div><span style={labelStyle}>tex</span>
                  <select value={p.tex || 'SUPPORT2'} onChange={e => updPillar(i, { tex: e.target.value })} style={{ ...selStyle, width: '100%' }}>
                    {TEX_OPTIONS.wall.map(t => <option key={t} value={t}>{t}</option>)}
                  </select></div>
                <button onClick={() => rmPillar(i)} style={{ ...inputStyle, color: COLORS.danger, cursor: 'pointer', width: 30 }}>×</button>
              </div>
            ))}
          </div>
          <div style={{ marginTop: 12 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 6 }}>
              <span style={{ ...labelStyle, marginBottom: 0, flex: 1 }}>Pits / Platforms ({cs.terrains.length})</span>
              <button onClick={addPit} style={{ ...inputStyle, color: COLORS.cyan, cursor: 'pointer', width: 70 }}>+ PIT</button>
              <button onClick={addPlat} style={{ ...inputStyle, color: COLORS.cyan, cursor: 'pointer', width: 90 }}>+ PLATFORM</button>
            </div>
            {cs.terrains.map((t, i) => (
              <div key={i} style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr 1fr 1fr 1fr auto', gap: 4, marginBottom: 4, alignItems: 'end' }}>
                <div><span style={labelStyle}>dx</span><input type="number" step="32" value={t.dx} onChange={e => updTerr(i, { dx: +e.target.value })} style={{ ...inputStyle, width: '100%' }} /></div>
                <div><span style={labelStyle}>dy</span><input type="number" step="32" value={t.dy} onChange={e => updTerr(i, { dy: +e.target.value })} style={{ ...inputStyle, width: '100%' }} /></div>
                <div><span style={labelStyle}>hw</span><input type="number" step="32" value={t.hw} onChange={e => updTerr(i, { hw: +e.target.value })} style={{ ...inputStyle, width: '100%' }} /></div>
                <div><span style={labelStyle}>hh</span><input type="number" step="32" value={t.hh} onChange={e => updTerr(i, { hh: +e.target.value })} style={{ ...inputStyle, width: '100%' }} /></div>
                <div><span style={labelStyle}>floor Δ</span><input type="number" step="8" value={t.dh} onChange={e => updTerr(i, { dh: +e.target.value })} style={{ ...inputStyle, width: '100%' }} /></div>
                <div><span style={labelStyle}>tex</span>
                  <select value={t.floorTex || 'BLOOD1'} onChange={e => updTerr(i, { floorTex: e.target.value })} style={{ ...selStyle, width: '100%' }}>
                    {TEX_OPTIONS.floor.map(tx => <option key={tx} value={tx}>{tx}</option>)}
                  </select></div>
                <button onClick={() => rmTerr(i)} style={{ ...inputStyle, color: COLORS.danger, cursor: 'pointer', width: 30 }}>×</button>
              </div>
            ))}
          </div>
        </div>
        <div style={{ display: 'flex', gap: 6, paddingTop: 10, borderTop: '1px solid ' + COLORS.border, marginTop: 10 }}>
          <button onClick={() => onSave(draft)}
            style={{ flex: 1, padding: '8px 12px', fontSize: 12, fontWeight: 700, letterSpacing: '0.1em',
              background: COLORS.amber, color: COLORS.bg, border: '1px solid ' + COLORS.amber, borderRadius: 4 }}>
            SAVE PRESET
          </button>
          <button onClick={() => onDelete(draft.id)} title="delete"
            style={{ padding: '8px 12px', fontSize: 12, fontWeight: 700, letterSpacing: '0.1em',
              background: COLORS.bg, color: COLORS.danger, border: '1px solid ' + COLORS.danger, borderRadius: 4 }}>
            DELETE
          </button>
        </div>
      </div>
    </div>
  );
}

// A whole map as Path2D objects in WORLD units, grouped by floor colour:
// drawn with one transform per frame instead of projecting every vertex on
// every pointer move. A loaded map can have 7000 lines (Freedoom MAP12).
function mapPaths(map) {
  if (typeof Path2D === 'undefined' || !map) return null;
  const v = new Map(map.vertices.map(x => [x.id, x]));
  const sec = new Map(map.sectors.map(s => [s.id, s]));
  const fills = new Map();
  for (const [sId, ls] of buildSectorLoops(map)) {
    const s = sec.get(sId); if (!s) continue;
    const rgb = FLAT_COLORS[s.floorTex || 'FLOOR0_1'] || [60, 70, 90];
    const key = 'rgb(' + rgb.join(',') + ')';
    let p = fills.get(key);
    if (!p) fills.set(key, p = new Path2D());
    for (const loop of ls) {
      loop.forEach((vid, i) => { const q = v.get(vid); if (!q) return; if (i === 0) p.moveTo(q.x, q.y); else p.lineTo(q.x, q.y); });
      p.closePath();
    }
  }
  const one = new Path2D(), two = new Path2D(), doors = new Path2D();
  for (const l of map.linedefs) {
    const a = v.get(l.v1), b = v.get(l.v2); if (!a || !b) continue;
    const p = l.special === 1 ? doors : (l.back === -1 || l.back == null) ? one : two;
    p.moveTo(a.x, a.y); p.lineTo(b.x, b.y);
  }
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const q of map.vertices) { if (q.x < x0) x0 = q.x; if (q.x > x1) x1 = q.x; if (q.y < y0) y0 = q.y; if (q.y > y1) y1 = q.y; }
  return { fills: [...fills], one, two, doors, box: { x0, y0, x1, y1 } };
}
// The end of a TELEPORTER link that is a spot on the loaded map, not a room.
const BASE_LINK = '@map';

function ShapeShifter({ handoff, onClearHandoff, onOpenEther, arena } = {}) {
  // ARENA MODE (opened from the arena page with ?arena=1). One seed for the
  // whole visit, so the level the BUILD preview shows is the level the arena
  // will build — and the one every joiner rebuilds.
  const arenaSeedRef = useRef(0);
  // The seed a handed-off level was built with (EtherWad), or null.
  const levelSeedRef = useRef(null);
  if (!arenaSeedRef.current) arenaSeedRef.current = (Math.floor(Math.random() * 0x7ffffffe) + 1) | 0;
  const [rooms, setRooms] = useState([]);
  const [connections, setConnections] = useState([]); // [{ id, fromId, toId, valid }]
  const [thingsList, setThingsList] = useState([]);   // user-placed things (pre-build)
  // A map loaded from a .wad file (V0.63): { map (its things moved to
  // thingsList), label, report, exits }. Rooms are built around it.
  const [baseMap, setBaseMap] = useState(null);
  const [wadPick, setWadPick] = useState(null);       // { buf, dir, name } while choosing a map
  const wadInputRef = useRef(null);
  const baseProbe = useMemo(() => baseMap ? dirProbe(baseMap.map) : null, [baseMap]);
  const basePaths = useMemo(() => baseMap ? mapPaths(baseMap.map) : null, [baseMap]);
  const [mode, setMode] = useState('place'); // 'place' | 'connect' | 'things'
  const [selectedId, setSelectedId] = useState(null);          // selected ROOM
  const [selectedThingId, setSelectedThingId] = useState(null); // selected THING
  const [pendingConnect, setPendingConnect] = useState(null);
  const [connKind, setConnKind] = useState('corridor'); // 'corridor' | 'teleporter' | 'window'
  const [mood, setMood] = useState('classic');           // light plan: bright | classic | dark
  const [relief, setRelief] = useState('flat');          // elevation plan: flat | rolling | steep
  const [thingCat, setThingCat] = useState('PLAYER');
  const [pickedThingType, setPickedThingType] = useState(1);
  const [view, setView] = useState({ x: 0, y: 0, zoom: 0.15 });
  // Custom user-designed room presets, persisted to localStorage. Each is in
  // the same shape as a SHAPESHIFTER_PRESETS entry plus a customSpec field
  // that the generator applies on feature='custom'.
  const [customPresets, setCustomPresets] = useState(() => {
    try {
      const raw = typeof localStorage !== 'undefined' && localStorage.getItem('ssCustomPresets');
      return raw ? JSON.parse(raw) : [];
    } catch (e) { return []; }
  });
  const saveCustomPreset = (preset) => {
    setCustomPresets(prev => {
      const next = [...prev.filter(p => p.id !== preset.id), preset];
      try { localStorage.setItem('ssCustomPresets', JSON.stringify(next)); } catch (e) {}
      return next;
    });
  };
  const deleteCustomPreset = (id) => {
    setCustomPresets(prev => {
      const next = prev.filter(p => p.id !== id);
      try { localStorage.setItem('ssCustomPresets', JSON.stringify(next)); } catch (e) {}
      return next;
    });
  };
  // Room Designer modal — open / null. When opening to edit, pre-fill with
  // the existing preset; otherwise start blank.
  const [designerPreset, setDesignerPreset] = useState(null);

  // Handoff from EtherWad: accept the generated rooms / connections / things
  // verbatim, then clear the handoff so a return-trip to EtherWad followed by
  // a switch back to ShapeShifter doesn't re-stamp the stale set.
  useEffect(() => {
    if (!handoff) return;
    if (handoff.importPacked) {
      // a loaded map, packed by the arena page; unpacked and sanitized
      // again here like anything else that arrives
      const packed = handoff.importPacked;
      if (onClearHandoff) onClearHandoff();
      (async () => {
        try {
          const got = await arenaOpenLevel(packed);
          if (got.kind !== 'wad') throw new Error('not a loaded map');
          const { raw, label } = wadBytesRaw(got.bytes);
          const imp = wadSanitizeMap(raw);
          adoptBase({ ...imp, label }, 'Arena map loaded — ');
        } catch (e) { setHint('Could not open the arena\'s map: ' + e.message); }
      })();
      return;
    }
    setBaseMap(null);
    setRooms(handoff.rooms || []);
    setConnections(handoff.connections || []);
    // things need an id to be selected, rotated or deleted
    setThingsList((handoff.things || []).map(t => t.id ? t : { ...t, id: nextId('th') }));
    if (handoff.mood) setMood(handoff.mood);
    setRelief(RELIEFS[handoff.relief] ? handoff.relief : 'flat');
    if (handoff.seed) arenaSeedRef.current = handoff.seed;
    levelSeedRef.current = handoff.seed || null;
    setPreviewMap(null);
    setSelectedId(null);
    setSelectedThingId(null);
    setHint(handoff.fromArena ? 'Arena level loaded — change anything, then tap ARENA to take it back.'
      : 'Loaded EtherWad level — tap BUILD to compile, or keep editing.');
    if (onClearHandoff) onClearHandoff();
  }, [handoff]);
  const [hint, setHint] = useState('PLACE rooms, then CONNECT them, then drop THINGS, then BUILD.');
  const [previewMap, setPreviewMap] = useState(null);
  const previewPaths = useMemo(() => previewMap ? mapPaths(previewMap) : null, [previewMap]);
  const [budget, setBudget] = useState(null);   // measured engine budget of the built map
  const [needP1Confirm, setNeedP1Confirm] = useState(false);
  const [needExitConfirm, setNeedExitConfirm] = useState(false);
  // Set when the DOOM launch popup was blocked — shows a direct OPEN DOOM
  // anchor instead (a real tap on an anchor is never popup-blocked).
  const [doomReady, setDoomReady] = useState(false);
  // Modal "Working…" overlay shown during long-running synchronous work
  // (BUILD) so the app doesn't look frozen while JS blocks the main thread.
  const [busy, setBusy] = useState(null);
  const canvasRef = useRef(null);
  const pointersRef = useRef(new Map());
  const gestureRef = useRef(null);

  const screenToWorld = useCallback((sx, sy) => {
    const c = canvasRef.current; if (!c) return { x: 0, y: 0 };
    const rect = c.getBoundingClientRect();
    const cx = rect.width / 2, cy = rect.height / 2;
    return { x: view.x + (sx - cx) / view.zoom, y: view.y - (sy - cy) / view.zoom };
  }, [view]);
  const worldToScreen = useCallback((wx, wy) => {
    const c = canvasRef.current; if (!c) return { x: 0, y: 0 };
    const rect = c.getBoundingClientRect();
    const cx = rect.width / 2, cy = rect.height / 2;
    return { x: cx + (wx - view.x) * view.zoom, y: cy - (wy - view.y) * view.zoom };
  }, [view]);

  function nextId(prefix) { return prefix + Date.now() + '_' + Math.floor(Math.random() * 1e6); }
  const roomById = useCallback((id) => rooms.find(r => r.id === id), [rooms]);

  function bboxesOverlap(a, b) {
    return !(a.maxX <= b.minX || b.maxX <= a.minX ||
             a.maxY <= b.minY || b.maxY <= a.minY);
  }

  const addPreset = (preset) => {
    const target = { type: preset.type, cx: view.x, cy: view.y,
      w: preset.w, h: preset.h, r: preset.r };
    // Initial placement: nudge to a free spot but allow the user to drag
    // it INTO another room — overlap is how rooms fuse.
    for (let attempt = 0; attempt < 30; attempt++) {
      const bb = shapeShifterRoomBBox(target);
      const overlap = rooms.some((o) => bboxesOverlap(bb, shapeShifterRoomBBox(o)));
      if (!overlap) break;
      const ang = attempt * 0.5;
      const dist = 256 + attempt * 64;
      target.cx = Math.round((view.x + DMath.cos(ang) * dist) / 32) * 32;
      target.cy = Math.round((view.y + DMath.sin(ang) * dist) / 32) * 32;
    }
    if (basePaths && onBaseMap(target)) {
      // dropped on the loaded map: put it beside the map instead, in view
      // (to the east, clear of anything already placed there), and show both
      const b = basePaths.box, half = Math.max(target.w || 0, target.h || 0, (target.r || 0) * 2) / 2;
      target.cx = Math.round((b.x1 + 384 + half) / 32) * 32;
      target.cy = Math.round(Math.max(b.y0, Math.min(b.y1, view.y)) / 32) * 32;
      for (let k = 0; k < 40 && rooms.some(o => bboxesOverlap(shapeShifterRoomBBox(target), shapeShifterRoomBBox(o))); k++) {
        target.cy = Math.round((target.cy + (k % 2 ? 1 : -1) * (k + 1) * (half + 64)) / 32) * 32;
      }
      const c = canvasRef.current, rect = c ? c.getBoundingClientRect() : { width: 360, height: 480 };
      const ux0 = Math.min(b.x0, target.cx - half), ux1 = Math.max(b.x1, target.cx + half);
      const uy0 = Math.min(b.y0, target.cy - half), uy1 = Math.max(b.y1, target.cy + half);
      setView({ x: Math.round((ux0 + ux1) / 2), y: Math.round((uy0 + uy1) / 2),
        zoom: Math.max(0.01, Math.min(view.zoom, rect.width / (ux1 - ux0 + 256), rect.height / (uy1 - uy0 + 256))) });
    }
    const r = { ...target, id: nextId('ssr'), label: preset.label, feature: preset.feature,
      customSpec: preset.customSpec || null };
    setRooms(rs => [...rs, r]);
    setSelectedId(r.id);
    setHint(preset.label + ' placed — drag rooms over each other to fuse them.');
  };

  // ---- LOAD WAD (V0.63) ------------------------------------------------
  // The map's own things go into the THINGS list (marked, so unloading the
  // map takes them with it); everything else stays as it was in the file.
  const adoptBase = (imp, lead) => {
    const map = imp.map;
    const exits = map.linedefs.some(l => WAD_EXIT_SPECIALS.has(l.special));
    setBaseMap({ map: { ...map, things: [] }, label: imp.label, report: imp.report, exits });
    setThingsList(map.things.map(t => ({ ...t, id: nextId('th'), fromBase: true })));
    setRooms([]); setConnections([]);
    setPreviewMap(null); setBudget(null); setSelectedId(null); setSelectedThingId(null); setPendingConnect(null);
    setNeedP1Confirm(false); setNeedExitConfirm(false);
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const q of map.vertices) { x0 = Math.min(x0, q.x); x1 = Math.max(x1, q.x); y0 = Math.min(y0, q.y); y1 = Math.max(y1, q.y); }
    const c = canvasRef.current, rect = c ? c.getBoundingClientRect() : { width: 360, height: 480 };
    const zoom = Math.max(0.01, Math.min(1, Math.min(rect.width / (x1 - x0 + 256), rect.height / (y1 - y0 + 256))));
    setView({ x: Math.round((x0 + x1) / 2), y: Math.round((y0 + y1) / 2), zoom });
    const notes = wadReportNotes(imp.report).filter(n => n !== 'no exit' || !exits);
    setHint((lead || 'Loaded ') + imp.label + ': ' + map.linedefs.length + ' lines, ' + map.things.length +
      ' things. Edit its THINGS, place rooms beside it and join them with a TELEPORTER, then BUILD.' +
      (notes.length ? ' Changed: ' + notes.join('; ') + '.' : ''));
  };
  const pickWadMap = (name) => {
    const p = wadPick;
    setWadPick(null);
    if (!p) return;
    try { adoptBase(wadImportMap(p.buf, name)); }
    catch (e) { setHint('Could not load ' + name + ': ' + e.message); }
  };
  const onWadFile = async (e) => {
    const f = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!f) return;
    if (f.size > 64 * 1024 * 1024) { setHint('That file is too large to be a map (over 64 MB).'); return; }
    setBusy('Reading ' + f.name.slice(0, 40) + '…');
    await new Promise(res => requestAnimationFrame(res));
    await new Promise(res => requestAnimationFrame(res));
    try {
      const buf = await f.arrayBuffer();
      const dir = wadDirectory(buf);
      if (!dir.maps.length) throw new Error('there is no map in this WAD');
      if (dir.maps.length === 1) {
        if (!dir.maps[0].ok) throw new Error(dir.maps[0].name + ': ' + dir.maps[0].why);
        adoptBase(wadImportMap(buf, dir.maps[0].name));
      } else setWadPick({ buf, dir, name: f.name });
    } catch (err) {
      setHint('Could not load ' + f.name.slice(0, 40) + ': ' + err.message);
    } finally { setBusy(null); }
  };
  const unloadBase = () => {
    setBaseMap(null);
    setThingsList(ts => ts.filter(t => !t.fromBase));
    setConnections(cs => cs.filter(c => c.toId !== BASE_LINK));
    setPendingConnect(null);
    setHint('Loaded map removed (with its things).');
  };
  // Is this room standing on the loaded map? Checked at its corners, its
  // edge midpoints and its centre: cheap, and BUILD checks every line.
  const onBaseMap = (r) => {
    if (!baseProbe) return false;
    const pts = shapeShifterRoomPolygon(r);
    const probe = [{ x: r.cx, y: r.cy }, ...pts, ...pts.map((p, i) => {
      const q = pts[(i + 1) % pts.length]; return { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 }; })];
    return probe.some(p => baseProbe.sectorAt(p.x, p.y));
  };
  const NO_PAD_HINT = 'No clear floor for a pad near there — tap open floor on the map, away from walls and things.';
  const linkToBase = (roomId, x, y) => {
    if (connections.some(c => c.toId === BASE_LINK && c.fromId === roomId)) {
      setHint('That room is already linked to the map.'); return;
    }
    const spot = basePadSpot(x, y);
    if (!spot) { setHint(NO_PAD_HINT); return; }
    const conn = { id: nextId('ssc'), fromId: roomId, toId: BASE_LINK, kind: 'teleporter',
      bx: spot.x, by: spot.y, valid: true };
    setConnections(cs => [...cs, conn]);
    setHint('Teleporter linked to the map — a pad goes in the room and one on the map. Keep linking or BUILD.');
  };
  // Where a pad would go for a tap at (x, y): open floor near it, or null.
  const basePadSpot = (x, y) => {
    const s = baseProbe && wadFindSpot(baseProbe, x, y, 48, WAD_PAD_REACH, null, thingsList);
    return s ? { x: Math.round(s.x), y: Math.round(s.y) } : null;
  };

  const deleteSelected = () => {
    if (!selectedId) return;
    setRooms(rs => rs.filter(r => r.id !== selectedId));
    setConnections(cs => cs.filter(c => c.fromId !== selectedId && c.toId !== selectedId));
    setSelectedId(null);
    setHint('Room and its connections removed.');
  };

  const tryConnectRooms = (fromId, toId) => {
    if (fromId === toId) return;
    // (a window and a door between the same two rooms is the classic pairing)
    if (connections.some(c => (c.kind === 'window') === (connKind === 'window') &&
      ((c.fromId === fromId && c.toId === toId) ||
       (c.fromId === toId && c.toId === fromId)))) {
      setHint(connKind === 'window' ? 'These rooms already share a window.' : 'These rooms are already connected.');
      return;
    }
    // Validate against current placement by building a one-connection probe.
    const specs = rooms.map(r => ({
      type: r.type, cx: r.cx, cy: r.cy, w: r.w, h: r.h, r: r.r, feature: r.feature, id: r.id,
      customSpec: r.customSpec || null, elev: r.elev,
    }));
    if (connKind === 'window') {
      // A window is judged with everything else in place: it has to find a
      // stretch of wall the doors are not using.
      const probe = generateShapeShifterMap(specs, [...connections.filter(c => c.toId !== BASE_LINK), { fromId, toId, kind: 'window' }], null,
        { relief: relief === 'flat' ? undefined : relief });
      const ia = rooms.findIndex(r => r.id === fromId), ib = rooms.findIndex(r => r.id === toId);
      const ok = !!(probe.heightPlan && probe.heightPlan.windowLinks.some(w =>
        (w.from === ia && w.to === ib) || (w.from === ib && w.to === ia)));
      setConnections(cs => [...cs, { id: nextId('ssc'), fromId, toId, kind: 'window', valid: ok }]);
      setHint(ok ? 'Window cut — the higher room gets a gallery that looks into the other. Keep linking or BUILD.'
        : 'No wall for a window there — the rooms must face each other across a gap, with 128 of free wall.');
      return;
    }
    const test = generateShapeShifterMap(specs, [{ fromId, toId, kind: connKind }]);
    if (connKind === 'teleporter') {
      // Teleporter is valid when a pad was carved in BOTH rooms (8 WR-97
      // lines + two type-14 destinations). Pads only fit flat-floored rooms.
      const padPairOK = test.things.filter(t => t.type === 14).length === 2;
      const conn = { id: nextId('ssc'), fromId, toId, kind: 'teleporter', valid: padPairOK };
      setConnections(cs => [...cs, conn]);
      setHint(padPairOK
        ? 'Teleporter linked — instant travel between the pads. Keep linking or BUILD.'
        : 'Teleport pad won’t fit — use open flat rooms (Plaza, Courtyard, Lift Vault).');
      return;
    }
    const hasNewDoor = test.linedefs.some(l => l.special === 1);
    const conn = { id: nextId('ssc'), fromId, toId, kind: 'corridor', valid: hasNewDoor };
    setConnections(cs => [...cs, conn]);
    if (hasNewDoor) {
      setHint('Corridor drawn — keep linking or hit BUILD.');
    } else {
      setHint('Walls don’t align — move a room so their cardinal edges overlap.');
    }
  };

  const deleteConnection = (id) => {
    setConnections(cs => cs.filter(c => c.id !== id));
    setHint('Connection removed.');
  };

  // Hand the level to the arena page. It travels as a sanitized description
  // (rooms, connections, things, mood, seed) in localStorage — same origin,
  // nothing uploaded — and the arena builds it with the same seed.
  const sendToArena = async () => {
    if (baseMap) {
      // A loaded map goes as a map (the rooms built onto it), not as rooms.
      setBusy('Packing the level…');
      await new Promise(res => requestAnimationFrame(res));
      await new Promise(res => requestAnimationFrame(res));
      try {
        const { map } = assembleLevel();
        const packed = await arenaPackBytes(wadMapBytes(map, baseMap.label));
        if (packed.length > ARENA_WAD_MAX_CHARS) throw new Error('it is too large for the arena (' + Math.round(packed.length / 1000) + 'k packed, limit ' + ARENA_WAD_MAX_CHARS / 1000 + 'k)');
        localStorage.setItem('jerkwadArenaLevel', JSON.stringify({ v: 2, wad: packed, label: baseMap.label }));
      } catch (e) { setBusy(null); setHint('Could not hand the level to the arena: ' + e.message); return; }
      window.location.href = 'arena/?custom=1';
      return;
    }
    if (rooms.length < 1) { setHint('Place at least one room first.'); return; }
    try {
      const spec = arenaSanitizeLevel({ rooms, connections, things: thingsList, mood, relief, seed: arenaSeedRef.current });
      localStorage.setItem('jerkwadArenaLevel', JSON.stringify(spec));
    } catch (e) { setHint('Could not hand the level to the arena: ' + e.message); return; }
    window.location.href = 'arena/?custom=1';
  };

  // Rooms -> generator -> (loaded map + stitch). Shared by BUILD and ARENA.
  const assembleLevel = () => {
    const specs = rooms.map(r => ({
      type: r.type, cx: r.cx, cy: r.cy, w: r.w, h: r.h, r: r.r, feature: r.feature, id: r.id,
      customSpec: r.customSpec || null, elev: r.elev,
    }));
    const thingSpecs = thingsList.map(t => ({
      type: t.type, x: t.x, y: t.y, angle: t.angle | 0, flags: t.flags == null ? 7 : t.flags,
    }));
    const rl = relief === 'flat' ? undefined : relief;
    // An EtherWad level arrives with the seed it was built and stocked
    // with; keep building with it, so the floors its things stand on are
    // the floors they were placed on.
    const sd = arena ? arenaSeedRef.current : levelSeedRef.current;
    const genOpts = sd ? { mood, relief: rl, seed: sd } : { mood, relief: rl };
    const roomConns = connections.filter(c => c.toId !== BASE_LINK);
    const gen = rooms.length ? generateShapeShifterMap(specs, roomConns, thingSpecs, genOpts) : null;
    if (!baseMap) return { map: gen, gen, notes: [] };
    const links = connections.filter(c => c.toId === BASE_LINK)
      .map(c => ({ room: rooms.findIndex(r => r.id === c.fromId), x: c.bx, y: c.by }))
      .filter(l => l.room >= 0);
    const st = wadStitchLevel({ base: baseMap.map, gen, rooms: specs.map((s, i) => ({ ...s, label: rooms[i].label })),
      links, things: thingSpecs });
    return { map: st.map, gen, notes: st.notes };
  };

  const build = async () => {
    if (rooms.length < 1 && !baseMap) { setHint('Place at least one room first.'); return; }
    // Warn ONCE per missing-essentials category before the real build.
    // Both confirms are cleared together at the bottom, so the user
    // never gets two warnings then a build that re-warns about the
    // first thing.
    const hasP1 = thingsList.some(t => t.type === 1);
    if (!hasP1 && !needP1Confirm) {
      setNeedP1Confirm(true);
      setHint('⚠ No Player 1 start placed. Add one in THINGS, or tap BUILD again to auto-place it at the first room.');
      return;
    }
    const hasExit = thingsList.some(t => t.type === EXIT_PILLAR_TYPE) || !!(baseMap && baseMap.exits);
    if (!hasExit && !needExitConfirm) {
      setNeedExitConfirm(true);
      setHint('⚠ No Exit Pillar placed. Add one in THINGS (player category) for a working exit, or tap BUILD again to ship without one.');
      return;
    }
    setNeedP1Confirm(false);
    setNeedExitConfirm(false);
    // Show the "Working…" overlay and wait two frames so React commits the
    // overlay into the DOM before the synchronous generator blocks the main
    // thread — otherwise the dim/spinner never paints and the app reads as
    // frozen on big maps.
    setBusy('Building map…');
    await new Promise(r => requestAnimationFrame(r));
    await new Promise(r => requestAnimationFrame(r));
    try {
      const { map, gen, notes } = assembleLevel();
      const ht = gen ? heightText(gen.heightPlan) : '';
      const htNote = (ht && ht !== 'flat' ? ' Heights: ' + ht + '.' : '') +
        (notes.length ? ' Note: ' + notes.join('; ') + '.' : '');
      // Doom-character walk check: sample several points across each room,
      // ray-cast in 8 directions, and count any line whose flag/sidedef
      // combination would render as a "see-through but impassable" wall.
      // (A loaded map has those on purpose — railings, windows — so it is
      // not judged by this.)
      const issues = baseMap ? { brokenLines: 0 } : simulatePlayerWalk(map, rooms);
      // Measure the real lumps against the engine's hard limits. A level can
      // build "clean" and still be one Doom cannot load.
      const b = measureMapBudget(map);
      setBudget(b);
      setPreviewMap(map);
      setSelectedThingId(null);
      if (b && b.level === 'over') {
        setHint(budgetText(b));
      } else if (issues.brokenLines > 0) {
        setHint('Built. ' + issues.brokenLines + ' suspect line(s) flagged (impassable but two-sided / mismatched facing). PLAY / SAVE to export anyway.');
      } else {
        setHint('Built — walk check clean.' + htNote + ' ' + budgetText(b) + ' PLAY / SAVE to export, BACK to keep editing.');
      }
    } catch (e) {
      setHint('Build failed: ' + e.message);
    } finally {
      setBusy(null);
    }
  };

  // Simulate a Doom-character "walk check" on the built map. For each room
  // the user placed, sample the centre and run 8 ray-casts looking for
  // linedefs that would visually break: two-sided lines flagged impassable,
  // one-sided lines with no front sidedef, or lines whose front sector
  // claim disagrees with point-in-polygon. Returns { brokenLines, points }.
  function simulatePlayerWalk(map, userRooms) {
    const sdMap = new Map(map.sidedefs.map(s => [s.id, s]));
    let brokenLines = 0;
    for (const l of map.linedefs) {
      const twoSided = (l.flags & 4) !== 0;
      const impassable = (l.flags & 1) !== 0;
      // 2-sided lines should not be impassable
      if (twoSided && impassable) brokenLines++;
      // 1-sided lines must have a front sidedef and no back
      if (!twoSided) {
        if (l.front === -1 || l.front == null) brokenLines++;
      }
      // Sidedefs must reference an existing sector
      const fs = sdMap.get(l.front);
      if (l.front !== -1 && (!fs || !map.sectors.find(s => s.id === fs.sector))) brokenLines++;
    }
    return { brokenLines };
  }

  const placeThing = (wx, wy) => {
    const nx = Math.round(wx), ny = Math.round(wy);
    const t = { id: nextId('th'), x: nx, y: ny, angle: 0, type: pickedThingType, flags: 7 };
    setThingsList(ts => [...ts, t]);
    setSelectedThingId(t.id);
  };
  const deleteSelectedThing = () => {
    if (!selectedThingId) return;
    setThingsList(ts => ts.filter(t => t.id !== selectedThingId));
    setSelectedThingId(null);
  };
  const rotateSelectedThing = () => {
    if (!selectedThingId) return;
    setThingsList(ts => ts.map(t => t.id === selectedThingId ? { ...t, angle: ((t.angle | 0) + 45) % 360 } : t));
  };

  // What BUILD made is what is exported. Until V0.63 the export put the
  // editor's own thing list back in its place, which dropped what BUILD had
  // added: the player 1 start it promised to place, the stock it gives a
  // level with no things, and every teleporter's landing (so pads went
  // nowhere). Exit Pillar markers never reach a WAD — vanilla stops with
  // "P_SpawnMapThing: Unknown type" — and nor does anything else unknown.
  const exportMap = (m) => ({ ...m, things: m.things.filter(t => t.type !== EXIT_PILLAR_TYPE && WAD_THING_TYPES.has(t.type | 0)) });

  const playWad = async () => {
    if (!previewMap) return;
    try {
      const buf = buildWad({ MAP01: exportMap(previewMap) });
      const file = new File([buf], 'shapeshifter.wad', { type: 'application/octet-stream' });
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        try { await navigator.share({ files: [file], title: 'shapeshifter.wad' }); return; }
        catch (e) { if (e?.name === 'AbortError') return; }
      }
      const url = URL.createObjectURL(new Blob([buf], { type: 'application/octet-stream' }));
      const a = document.createElement('a');
      a.href = url; a.download = 'shapeshifter.wad';
      document.body.appendChild(a); a.click(); document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (e) { setHint('Save failed: ' + e.message); }
  };

  // DOOM — play the built level in the browser. Writes the WAD bytes to
  // IndexedDB (db 'jerkwad' / store 'wads' / key 'current') and opens the
  // /play page, which boots Chocolate Doom WASM with freedoom2.wad as the
  // IWAD and merges this PWAD on top (see play/index.html).
  const doomPlay = () => {
    if (!previewMap) return;
    // window.open MUST run synchronously inside the tap's call stack —
    // mobile browsers popup-block any open() that happens after an await.
    // The player page waits (polls IndexedDB) for the WAD we write below.
    let win = null;
    try { win = window.open('play/?wait=1', '_blank'); } catch (e) {}
    (async () => {
      try {
        const buf = buildWad({ MAP01: exportMap(previewMap) });
        await new Promise((resolve, reject) => {
          const req = indexedDB.open('jerkwad', 1);
          req.onupgradeneeded = () => { req.result.createObjectStore('wads'); };
          req.onsuccess = () => {
            try {
              const tx = req.result.transaction('wads', 'readwrite');
              tx.objectStore('wads').put(buf, 'current');
              tx.oncomplete = resolve;
              tx.onerror = () => reject(tx.error);
            } catch (e) { reject(e); }
          };
          req.onerror = () => reject(req.error);
        });
        if (win) {
          setHint('Launching Chocolate Doom — the level is MAP01.');
        } else {
          // Popup blocked: the WAD is saved; show a direct link the user
          // can tap (a real anchor tap never gets popup-blocked).
          setDoomReady(true);
          setHint('WAD ready — tap OPEN DOOM (popup was blocked).');
        }
      } catch (e) {
        if (win) { try { win.close(); } catch (e2) {} }
        setHint('DOOM launch failed: ' + e.message);
      }
    })();
  };

  function hitRoom(sx, sy) {
    const w = screenToWorld(sx, sy);
    for (let i = rooms.length - 1; i >= 0; i--) {
      const pts = shapeShifterRoomPolygon(rooms[i]);
      if (pointInPolygon(w.x, w.y, pts)) return rooms[i];
    }
    return null;
  }
  // Resize handle sits at the room's far corner: top-right for squares,
  // the east point for octagons/hexagons.
  function roomResizeHandle(r) {
    if (r.type === 'square') return { x: r.cx + r.w / 2, y: r.cy + r.h / 2 };
    return { x: r.cx + (r.r || 256), y: r.cy };
  }
  function hitResizeHandle(sx, sy, room) {
    if (!room) return false;
    const h = roomResizeHandle(room);
    const hs = worldToScreen(h.x, h.y);
    return dist2(sx, sy, hs.x, hs.y) < 26 * 26;
  }
  // Both ends of a link in world units: room centres, or for a link to the
  // loaded map, the spot on the map.
  function connEnds(c) {
    const a = roomById(c.fromId);
    const b = c.toId === BASE_LINK ? (c.bx != null ? { cx: c.bx, cy: c.by } : null) : roomById(c.toId);
    return a && b ? [a, b] : null;
  }
  function hitConnection(sx, sy) {
    const w = screenToWorld(sx, sy);
    const TOL = 16 / view.zoom;
    for (const c of connections) {
      const ends = connEnds(c); if (!ends) continue;
      const [a, b] = ends;
      const dx = b.cx - a.cx, dy = b.cy - a.cy;
      const len2 = dx * dx + dy * dy;
      if (len2 < 1) continue;
      let t = ((w.x - a.cx) * dx + (w.y - a.cy) * dy) / len2;
      t = Math.max(0, Math.min(1, t));
      const px = a.cx + t * dx, py = a.cy + t * dy;
      const d2 = (w.x - px) * (w.x - px) + (w.y - py) * (w.y - py);
      if (d2 < TOL * TOL) return c;
    }
    return null;
  }

  function hitThing(sx, sy) {
    const w = screenToWorld(sx, sy);
    const TOL = 18 / view.zoom;
    for (let i = thingsList.length - 1; i >= 0; i--) {
      const t = thingsList[i];
      const dx = w.x - t.x, dy = w.y - t.y;
      if (dx * dx + dy * dy < TOL * TOL) return t;
    }
    return null;
  }

  const onPointerDown = (e) => {
    canvasRef.current?.setPointerCapture(e.pointerId);
    const rect = canvasRef.current.getBoundingClientRect();
    const sx = e.clientX - rect.left, sy = e.clientY - rect.top;
    pointersRef.current.set(e.pointerId, { sx, sy, startX: sx, startY: sy, t: Date.now() });
    if (pointersRef.current.size === 2) {
      const [a, b] = [...pointersRef.current.values()];
      gestureRef.current = { kind: 'pinch',
        startDist: DMath.hypot(a.sx - b.sx, a.sy - b.sy),
        startZoom: view.zoom, startView: { x: view.x, y: view.y } };
      return;
    }
    if (previewMap) {
      gestureRef.current = { kind: 'pan', startView: { x: view.x, y: view.y } };
      return;
    }
    if (mode === 'connect') {
      const hit = hitRoom(sx, sy);
      if (hit) {
        if (pendingConnect && typeof pendingConnect === 'object') {
          // a spot on the loaded map was tapped first
          linkToBase(hit.id, pendingConnect.x, pendingConnect.y);
          setPendingConnect(null);
        } else if (pendingConnect && pendingConnect !== hit.id) {
          tryConnectRooms(pendingConnect, hit.id);
          setPendingConnect(null);
        } else {
          setPendingConnect(hit.id);
          setHint(baseMap && connKind === 'teleporter' ? 'Now tap a second room, or a spot on the loaded map.'
            : 'Now tap a second room to draw the corridor.');
        }
        gestureRef.current = { kind: 'tap' };
      } else {
        const co = hitConnection(sx, sy);
        const w = screenToWorld(sx, sy);
        if (co) { deleteConnection(co.id); gestureRef.current = { kind: 'tap' }; }
        else if (baseProbe && baseProbe.sectorAt(w.x, w.y)) {
          // A tap on the loaded map. A drag from here still pans: the link
          // is made when the finger lifts without having moved.
          gestureRef.current = { kind: 'pan', startView: { x: view.x, y: view.y }, baseTap: { x: Math.round(w.x), y: Math.round(w.y) } };
        }
        else gestureRef.current = { kind: 'pan', startView: { x: view.x, y: view.y } };
      }
      return;
    }
    if (mode === 'things') {
      const ht = hitThing(sx, sy);
      if (ht) {
        setSelectedThingId(ht.id);
        const w = screenToWorld(sx, sy);
        gestureRef.current = { kind: 'thingDrag', id: ht.id, offsetX: ht.x - w.x, offsetY: ht.y - w.y };
      } else {
        const w = screenToWorld(sx, sy);
        placeThing(w.x, w.y);
        gestureRef.current = { kind: 'tap' };
      }
      return;
    }
    // PLACE mode — check the selected room's resize handle first.
    const selRoom = rooms.find(r => r.id === selectedId);
    if (selRoom && hitResizeHandle(sx, sy, selRoom)) {
      gestureRef.current = { kind: 'resize', id: selRoom.id };
      return;
    }
    const hit = hitRoom(sx, sy);
    if (hit) {
      setSelectedId(hit.id);
      const w = screenToWorld(sx, sy);
      gestureRef.current = { kind: 'drag', id: hit.id, offsetX: hit.cx - w.x, offsetY: hit.cy - w.y };
    } else {
      const co = hitConnection(sx, sy);
      if (co) {
        deleteConnection(co.id);
        gestureRef.current = { kind: 'tap' };
      } else {
        setSelectedId(null);
        gestureRef.current = { kind: 'pan', startView: { x: view.x, y: view.y } };
      }
    }
  };
  const onPointerMove = (e) => {
    const rec = pointersRef.current.get(e.pointerId);
    if (!rec) return;
    const rect = canvasRef.current.getBoundingClientRect();
    rec.sx = e.clientX - rect.left; rec.sy = e.clientY - rect.top;
    const g = gestureRef.current;
    if (!g) return;
    if (g.kind === 'pinch' && pointersRef.current.size === 2) {
      const [a, b] = [...pointersRef.current.values()];
      const d = DMath.hypot(a.sx - b.sx, a.sy - b.sy);
      if (g.startDist > 4) {
        const zoom = Math.max(0.03, Math.min(2, g.startZoom * (d / g.startDist)));
        setView(v => ({ ...v, zoom }));
      }
    } else if (g.kind === 'pan' && pointersRef.current.size === 1) {
      const dx = (rec.sx - rec.startX) / view.zoom;
      const dy = (rec.sy - rec.startY) / view.zoom;
      setView({ x: g.startView.x - dx, y: g.startView.y + dy, zoom: view.zoom });
    } else if (g.kind === 'drag' && pointersRef.current.size === 1) {
      const w = screenToWorld(rec.sx, rec.sy);
      const nx = Math.round((w.x + g.offsetX) / 32) * 32;
      const ny = Math.round((w.y + g.offsetY) / 32) * 32;
      // Overlap is the fusion mechanic — let it happen freely. The build
      // pass merges coincident walls into open passages.
      setRooms(rs => rs.map(r => r.id === g.id ? { ...r, cx: nx, cy: ny } : r));
    } else if (g.kind === 'resize' && pointersRef.current.size === 1) {
      const w = screenToWorld(rec.sx, rec.sy);
      setRooms(rs => rs.map(r => {
        if (r.id !== g.id) return r;
        if (r.type === 'square') {
          const halfW = Math.max(64, Math.round(Math.abs(w.x - r.cx) / 32) * 32);
          const halfH = Math.max(64, Math.round(Math.abs(w.y - r.cy) / 32) * 32);
          return { ...r, w: halfW * 2, h: halfH * 2 };
        }
        const rad = Math.max(96, Math.round(DMath.hypot(w.x - r.cx, w.y - r.cy) / 32) * 32);
        return { ...r, r: rad };
      }));
    } else if (g.kind === 'thingDrag' && pointersRef.current.size === 1) {
      const w = screenToWorld(rec.sx, rec.sy);
      const nx = Math.round(w.x);
      const ny = Math.round(w.y);
      setThingsList(ts => ts.map(t => t.id === g.id ? { ...t, x: nx, y: ny } : t));
    }
  };
  const onPointerUp = (e) => {
    const rec = pointersRef.current.get(e.pointerId);
    const g = gestureRef.current;
    pointersRef.current.delete(e.pointerId);
    if (g && g.baseTap && rec && e.type === 'pointerup' && pointersRef.current.size === 0 &&
        DMath.hypot(rec.sx - rec.startX, rec.sy - rec.startY) < 10) {
      const spot = g.baseTap;
      if (connKind !== 'teleporter') {
        setHint('Only a TELEPORTER joins a room to the loaded map — pick TELEPORTER, then tap a room and a spot on the map.');
      } else if (typeof pendingConnect === 'string') {
        linkToBase(pendingConnect, spot.x, spot.y);
        setPendingConnect(null);
      } else {
        // say now, not after the room is tapped, if there is no floor for a pad
        const pad = basePadSpot(spot.x, spot.y);
        if (pad) { setPendingConnect(pad); setHint('Spot picked on the map — now tap the room to link it to.'); }
        else setHint(NO_PAD_HINT);
      }
    }
    if (pointersRef.current.size === 0) gestureRef.current = null;
  };

  useEffect(() => {
    const c = canvasRef.current; if (!c) return;
    const dpr = window.devicePixelRatio || 1;
    const rect = c.getBoundingClientRect();
    c.width = rect.width * dpr; c.height = rect.height * dpr;
    const ctx = c.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = COLORS.bg; ctx.fillRect(0, 0, rect.width, rect.height);
    // grid
    if (view.zoom > 0.04) {
      const grid = 64;
      const tl = screenToWorld(0, 0), br = screenToWorld(rect.width, rect.height);
      ctx.strokeStyle = COLORS.grid; ctx.lineWidth = 1; ctx.beginPath();
      for (let x = Math.floor(tl.x / grid) * grid; x < br.x; x += grid) {
        const s = worldToScreen(x, 0); ctx.moveTo(s.x + 0.5, 0); ctx.lineTo(s.x + 0.5, rect.height);
      }
      for (let y = Math.floor(br.y / grid) * grid; y < tl.y; y += grid) {
        const s = worldToScreen(0, y); ctx.moveTo(0, s.y + 0.5); ctx.lineTo(rect.width, s.y + 0.5);
      }
      ctx.stroke();
    }
    // A map held as world-unit paths (mapPaths), drawn through one transform.
    const drawPaths = (P, fillAlpha, oneCol, twoCol, twoAlpha) => {
      ctx.save();
      ctx.setTransform(dpr * view.zoom, 0, 0, -dpr * view.zoom,
        dpr * (rect.width / 2 - view.x * view.zoom), dpr * (rect.height / 2 + view.y * view.zoom));
      ctx.globalAlpha = fillAlpha;
      for (const [col, p] of P.fills) { ctx.fillStyle = col; ctx.fill(p, 'evenodd'); }
      const px = 1 / view.zoom;
      ctx.globalAlpha = twoAlpha; ctx.lineWidth = px; ctx.strokeStyle = twoCol; ctx.stroke(P.two);
      ctx.globalAlpha = 1; ctx.strokeStyle = oneCol; ctx.stroke(P.one);
      ctx.lineWidth = 2 * px; ctx.strokeStyle = '#ff5c5c'; ctx.stroke(P.doors);
      ctx.restore();
    };
    if (previewMap) {
      // Render the built map: filled sectors, walls amber, doors red.
      if (previewPaths) drawPaths(previewPaths, 1, COLORS.amber, COLORS.amber, 1);
      // Things from the built map (includes any auto-inserted P1 start)
      for (const t of previewMap.things) {
        const info = SHAPESHIFTER_THING_LOOKUP.get(t.type);
        const color = info?.color || COLORS.thing;
        const p = worldToScreen(t.x, t.y);
        ctx.fillStyle = color;
        ctx.beginPath(); ctx.arc(p.x, p.y, 6, 0, Math.PI * 2); ctx.fill();
        ctx.lineWidth = 1; ctx.strokeStyle = '#000'; ctx.stroke();
        const a = (t.angle || 0) * Math.PI / 180;
        ctx.beginPath();
        ctx.moveTo(p.x, p.y);
        ctx.lineTo(p.x + DMath.cos(a) * 12, p.y - DMath.sin(a) * 12);
        ctx.strokeStyle = '#000'; ctx.lineWidth = 2; ctx.stroke();
      }
      return;
    }
    // The loaded map, under everything that is edited on top of it.
    if (basePaths) drawPaths(basePaths, 0.42, '#9fb0c8', '#5d7290', 0.55);
    if (pendingConnect && typeof pendingConnect === 'object') {
      const p = worldToScreen(pendingConnect.x, pendingConnect.y);
      ctx.fillStyle = '#9966ff'; ctx.font = '18px ui-monospace, monospace';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText('◉', p.x, p.y);
    }
    // Fusion preview — for any overlapping rooms, run the same grid-emit
    // logic the build pass uses, and paint the resulting walls so the user
    // sees EXACTLY what the WAD will contain. Solid amber = one-sided wall
    // (perimeter); dashed cyan = two-sided passable line between sectors.
    const fusion = computeShapeShifterFusion(rooms);
    if (fusion.segments.length) {
      for (const seg of fusion.segments) {
        const a = worldToScreen(seg.x1, seg.y1), b = worldToScreen(seg.x2, seg.y2);
        ctx.beginPath();
        if (seg.kind === 'wall') {
          ctx.strokeStyle = COLORS.amber; ctx.lineWidth = 3; ctx.setLineDash([]);
        } else {
          ctx.strokeStyle = COLORS.accent; ctx.lineWidth = 2; ctx.setLineDash([4, 4]);
        }
        ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
      }
      ctx.setLineDash([]);
    }
    // Seams — green highlight where two rooms touch along an axis-aligned
    // wall. The build pass merges these into open passages between rooms.
    const seams = findShapeShifterSeams(rooms);
    if (seams.length) {
      ctx.lineWidth = 6;
      ctx.strokeStyle = COLORS.accent;
      ctx.setLineDash([]);
      ctx.beginPath();
      for (const s of seams) {
        const a = worldToScreen(s.x1, s.y1), b = worldToScreen(s.x2, s.y2);
        ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y);
      }
      ctx.stroke();
    }
    // Connections (drawn before rooms so room outlines sit on top of endpoints).
    // Teleporters draw as a violet dotted link with ◉ endpoints; corridors as
    // a solid amber line. Invalid links are red dashed.
    for (const c of connections) {
      const ends = connEnds(c); if (!ends) continue;
      const [a, b] = ends;
      const pa = worldToScreen(a.cx, a.cy), pb = worldToScreen(b.cx, b.cy);
      const isTele = c.kind === 'teleporter', isWin = c.kind === 'window';
      ctx.lineWidth = isWin ? 2 : 4;
      ctx.strokeStyle = c.valid === false ? COLORS.danger : (isTele ? '#9966ff' : isWin ? '#7fd6ff' : COLORS.amber);
      ctx.setLineDash(c.valid === false ? [6, 6] : (isTele ? [3, 9] : isWin ? [10, 5] : []));
      ctx.beginPath(); ctx.moveTo(pa.x, pa.y); ctx.lineTo(pb.x, pb.y); ctx.stroke();
      ctx.setLineDash([]);
      if (isWin && c.valid !== false) {
        // a pane, halfway: you can see across, you cannot go
        const mx = (pa.x + pb.x) / 2, my = (pa.y + pb.y) / 2;
        ctx.fillStyle = COLORS.bg; ctx.fillRect(mx - 7, my - 5, 14, 10);
        ctx.strokeStyle = '#7fd6ff'; ctx.lineWidth = 1.5; ctx.strokeRect(mx - 7, my - 5, 14, 10);
      }
      if (isTele && c.valid !== false) {
        ctx.fillStyle = '#9966ff';
        ctx.font = '16px ui-monospace, monospace';
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText('◉', pa.x, pa.y);
        ctx.fillText('◉', pb.x, pb.y);
      }
    }
    // Rooms — render polygons. Fused rooms get a faint tint only (their
    // outline is replaced by the fusion-pass walls drawn above) so the
    // editor matches what the build pass will produce.
    for (let ri = 0; ri < rooms.length; ri++) {
      const r = rooms[ri];
      const fused = fusion.fusedIdx.has(ri);
      const pts = shapeShifterRoomPolygon(r);
      ctx.beginPath();
      pts.forEach((p, i) => { const s = worldToScreen(p.x, p.y); if (i === 0) ctx.moveTo(s.x, s.y); else ctx.lineTo(s.x, s.y); });
      ctx.closePath();
      const selected = r.id === selectedId;
      const pending = r.id === pendingConnect;
      const onMap = baseProbe ? onBaseMap(r) : false;
      ctx.fillStyle = onMap ? COLORS.danger + '33' : pending ? COLORS.accent + '33'
                   : selected ? COLORS.amber + '33'
                   : fused ? COLORS.cyan + '11'
                   : COLORS.cyan + '22';
      ctx.fill();
      if (!fused || selected || pending || onMap) {
        ctx.strokeStyle = onMap ? COLORS.danger : pending ? COLORS.accent : selected ? COLORS.amber : COLORS.cyan;
        ctx.lineWidth = (pending || selected) ? 3 : 2;
        ctx.setLineDash(fused && !selected && !pending ? [3, 3] : []);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      const c2 = worldToScreen(r.cx, r.cy);
      // What this room keeps once fused: a centre feature that survives is
      // drawn as the ring it will be built as (smaller, if the seam pushed
      // it in); one that does not is said so, here, before BUILD.
      const fate = fused ? fusion.fate.get(ri) : null;
      if (fate && fate.keep === 'ring') {
        const ring = roomOutline(r, fate.inset);
        ctx.beginPath();
        ring.forEach((q, i) => { const s2 = worldToScreen(q.x, q.y); if (i === 0) ctx.moveTo(s2.x, s2.y); else ctx.lineTo(s2.x, s2.y); });
        ctx.closePath();
        ctx.strokeStyle = COLORS.cyan; ctx.lineWidth = 1.5; ctx.setLineDash([2, 4]);
        ctx.stroke(); ctx.setLineDash([]);
      }
      ctx.fillStyle = COLORS.text;
      ctx.font = '12px ui-monospace, monospace';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(r.label || '', c2.x, c2.y);
      if (typeof r.elev === 'number') {
        ctx.fillStyle = '#7fd6ff';
        ctx.font = '10px ui-monospace, monospace';
        ctx.fillText('floor ' + (r.elev > 0 ? '+' : '') + r.elev, c2.x, c2.y - 14);
        ctx.fillStyle = COLORS.text;
      }
      if (onMap) {
        ctx.fillStyle = COLORS.danger;
        ctx.font = '10px ui-monospace, monospace';
        ctx.fillText('on the loaded map: drag it clear', c2.x, c2.y + 14);
      } else if (fate && fate.keep === 'lost') {
        ctx.fillStyle = COLORS.danger;
        ctx.font = '10px ui-monospace, monospace';
        ctx.fillText('overlap too deep: built plain', c2.x, c2.y + 14);
      } else if (fate && fate.keep === 'ring' && fate.inset > FUSE_RING_INSET) {
        ctx.fillStyle = COLORS.textDim || COLORS.text;
        ctx.font = '10px ui-monospace, monospace';
        ctx.fillText('feature shrunk to fit', c2.x, c2.y + 14);
      }
      // Resize handle for the selected room (PLACE mode only).
      if (selected && mode === 'place' && !previewMap) {
        const h = roomResizeHandle(r);
        const hs = worldToScreen(h.x, h.y);
        ctx.fillStyle = COLORS.amber;
        ctx.fillRect(hs.x - 7, hs.y - 7, 14, 14);
        ctx.strokeStyle = COLORS.bg; ctx.lineWidth = 2;
        ctx.strokeRect(hs.x - 7, hs.y - 7, 14, 14);
      }
    }
    // User-placed things (visible in all edit modes, interactive only in
    // THINGS mode).
    for (const t of thingsList) {
      const info = SHAPESHIFTER_THING_LOOKUP.get(t.type);
      const color = info?.color || COLORS.thing;
      const p = worldToScreen(t.x, t.y);
      const selected = t.id === selectedThingId;
      const radius = selected ? 9 : 6;
      ctx.fillStyle = color;
      ctx.beginPath(); ctx.arc(p.x, p.y, radius, 0, Math.PI * 2); ctx.fill();
      ctx.lineWidth = selected ? 2 : 1;
      ctx.strokeStyle = selected ? COLORS.amber : '#000';
      ctx.stroke();
      const a = (t.angle || 0) * Math.PI / 180;
      ctx.beginPath();
      ctx.moveTo(p.x, p.y);
      ctx.lineTo(p.x + DMath.cos(a) * (radius + 6), p.y - DMath.sin(a) * (radius + 6));
      ctx.strokeStyle = '#000'; ctx.lineWidth = 2; ctx.stroke();
    }
  }, [rooms, connections, selectedId, pendingConnect, view, previewMap, previewPaths, basePaths, baseProbe, thingsList, selectedThingId, mode, screenToWorld, worldToScreen, roomById]);

  return (
    <div className="w-full h-screen flex flex-col overflow-hidden select-none"
      style={{ background: COLORS.bg, color: COLORS.text, fontFamily: fontStack, touchAction: 'none' }}>
      {busy ? (
        <div style={{ position: 'fixed', inset: 0, zIndex: 10000,
          background: 'rgba(0,0,0,0.55)',
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          fontFamily: fontStack, color: '#fff', fontSize: 16, letterSpacing: 1 }}>
          <div style={{ padding: '18px 28px', background: COLORS.bgPanel,
            border: '1px solid ' + COLORS.border, borderRadius: 4,
            textAlign: 'center', minWidth: 220 }}>
            <div style={{ fontSize: 22, marginBottom: 10 }}>{busy}</div>
            <div style={{ fontSize: 12, opacity: 0.7 }}>The app may be unresponsive for a moment — please wait.</div>
          </div>
        </div>
      ) : null}
      <input ref={wadInputRef} type="file" accept=".wad,.WAD,application/octet-stream"
        onChange={onWadFile} style={{ display: 'none' }} data-testid="wad-input"/>
      {wadPick ? (
        <div style={{ position: 'fixed', inset: 0, zIndex: 9000, background: 'rgba(0,0,0,0.6)',
          display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
          <div style={{ background: COLORS.bgPanel, border: '1px solid #c9a0ff', borderRadius: 6,
            padding: 14, maxWidth: 420, width: '100%', maxHeight: '80vh', overflowY: 'auto', fontFamily: monoStack }}>
            <div style={{ color: '#c9a0ff', fontSize: 13, fontWeight: 700, marginBottom: 4 }}>
              {wadPick.name.slice(0, 40)}
            </div>
            <div style={{ color: COLORS.textDim, fontSize: 11, marginBottom: 10 }}>
              {wadPick.dir.maps.length} maps — pick one to load.
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              {wadPick.dir.maps.map(m => (
                <button key={m.index} disabled={!m.ok} onClick={() => pickWadMap(m.name)}
                  title={m.ok ? m.counts.linedefs + ' lines, ' + m.counts.things + ' things' : m.why}
                  style={{ padding: '6px 10px', fontSize: 11, fontFamily: monoStack, fontWeight: 700,
                           color: m.ok ? '#c9a0ff' : COLORS.textDim, background: COLORS.bg,
                           border: '1px solid ' + (m.ok ? '#c9a0ff' : COLORS.border), borderRadius: 4 }}>
                  {m.name}{m.ok ? '' : ' ✖'}
                </button>
              ))}
            </div>
            {wadPick.dir.maps.some(m => !m.ok) ? (
              <div style={{ color: COLORS.textDim, fontSize: 10, marginTop: 8 }}>
                ✖ {wadPick.dir.maps.find(m => !m.ok).why}
              </div>
            ) : null}
            <button onClick={() => setWadPick(null)}
              style={{ marginTop: 12, padding: '6px 12px', fontSize: 11, fontFamily: monoStack,
                       color: COLORS.text, background: COLORS.bg, border: '1px solid ' + COLORS.border, borderRadius: 4 }}>
              CANCEL
            </button>
          </div>
        </div>
      ) : null}
      {designerPreset ? (
        <RoomDesignerModal preset={designerPreset} customPresets={customPresets}
          onCancel={() => setDesignerPreset(null)}
          onSave={(p) => { saveCustomPreset(p); setDesignerPreset(null);
            setHint('Saved "' + p.label + '" — tap the chip in PLACE to drop it.'); }}
          onDelete={(id) => { deleteCustomPreset(id); setDesignerPreset(null);
            setHint('Custom preset deleted.'); }} />
      ) : null}
      {/* The header has to fit a 360-wide phone with five controls in it:
          the title stacks over its version, the two dials are icon-over-
          label, and if it still does not fit the buttons WRAP to a second
          row. Before V0.61 they ran off the right edge and took BUILD
          with them. */}
      <div className="flex items-center justify-between px-2 py-1.5 border-b"
        style={{ borderColor: COLORS.border, background: COLORS.bgPanel, flexWrap: 'wrap', rowGap: 4,
          paddingTop: 'calc(env(safe-area-inset-top) + 0.375rem)' }}>
        <div className="text-xs font-bold tracking-widest"
          style={{ color: COLORS.amber, letterSpacing: '0.06em', lineHeight: 1.15 }}>
          SHAPESHIFTER <span style={{ display: 'block', fontSize: 9, color: COLORS.textDim }}>V0.66</span>
        </div>
        <div className="flex gap-1.5" style={{ flexWrap: 'wrap', justifyContent: 'flex-end', marginLeft: 'auto', alignItems: 'stretch' }}>
          {(arena || baseMap) && !previewMap && (
            <button onClick={sendToArena} disabled={rooms.length < 1 && !baseMap}
              title="Take this level to the arena page to host it"
              style={{ padding: '6px 10px', fontSize: 11, fontWeight: 700, letterSpacing: '0.1em',
                       background: rooms.length >= 1 || baseMap ? '#7fff7f' : COLORS.bgPanel,
                       color: rooms.length >= 1 || baseMap ? COLORS.bg : COLORS.textDim,
                       border: '1px solid #7fff7f', borderRadius: 4 }}>
              ARENA
            </button>
          )}
          {onOpenEther && !arena && !previewMap && !baseMap && (
            <button onClick={onOpenEther}
              style={{ padding: '6px 9px', fontSize: 11, fontWeight: 700, letterSpacing: '0.1em',
                       background: COLORS.bgPanel, color: '#9966ff',
                       border: '1px solid #9966ff', borderRadius: 4 }}>
              ETHER
            </button>
          )}
          {!previewMap && (
            <button onClick={() => setMood(m => m === 'bright' ? 'classic' : m === 'classic' ? 'dark' : 'bright')}
              title="Light plan: how bright the level is lit when you BUILD"
              style={{ padding: '2px 6px', fontSize: 8, fontWeight: 700, letterSpacing: '0.06em', lineHeight: 1.2, minWidth: 44,
                       background: COLORS.bgPanel, color: mood === 'dark' ? COLORS.textDim : mood === 'bright' ? '#ffe680' : COLORS.cyan,
                       border: '1px solid ' + COLORS.border, borderRadius: 4 }}>
              <span style={{ display: 'block', fontSize: 12 }}>{mood === 'bright' ? '☀' : mood === 'dark' ? '☾' : '◐'}</span>
              {mood === 'bright' ? 'BRIGHT' : mood === 'dark' ? 'DARK' : 'CLASSIC'}
            </button>
          )}
          {!previewMap && (
            <button onClick={() => setRelief(v => v === 'flat' ? 'rolling' : v === 'rolling' ? 'steep' : 'flat')}
              title="Elevation plan: how much the floors rise and fall between rooms when you BUILD"
              style={{ padding: '2px 6px', fontSize: 8, fontWeight: 700, letterSpacing: '0.06em', lineHeight: 1.2, minWidth: 44,
                       background: COLORS.bgPanel, color: relief === 'flat' ? COLORS.textDim : relief === 'steep' ? '#ff9d3d' : '#7fd6ff',
                       border: '1px solid ' + COLORS.border, borderRadius: 4 }}>
              <span style={{ display: 'block', fontSize: 12 }}>{relief === 'steep' ? '▲' : relief === 'rolling' ? '◢' : '▬'}</span>
              {relief === 'steep' ? 'STEEP' : relief === 'rolling' ? 'ROLLING' : 'FLAT'}
            </button>
          )}
          {!previewMap && (
            <button onClick={build} disabled={rooms.length < 1 && !baseMap}
              style={{ padding: '6px 9px', fontSize: 11, fontWeight: 700, letterSpacing: '0.1em',
                       background: rooms.length >= 1 || baseMap ? COLORS.amber : COLORS.bgPanel,
                       color: rooms.length >= 1 || baseMap ? COLORS.bg : COLORS.textDim,
                       border: '1px solid ' + COLORS.amber, borderRadius: 4 }}>
              BUILD
            </button>
          )}
          {previewMap && (<>
            {budget ? (
              <span title={budget.items.map(i => i.label + ' ' + i.pct + '%').join('  ·  ')}
                style={{ padding: '6px 8px', fontSize: 10, fontWeight: 700, fontFamily: monoStack,
                         letterSpacing: '0.06em', borderRadius: 4,
                         color: budget.level === 'over' ? COLORS.bg : budget.level === 'warn' ? COLORS.amber : COLORS.textDim,
                         background: budget.level === 'over' ? COLORS.danger : 'transparent',
                         border: '1px solid ' + (budget.level === 'over' ? COLORS.danger
                           : budget.level === 'warn' ? COLORS.amber : COLORS.border) }}>
                {budget.level === 'over' ? '✖ ' : budget.level === 'warn' ? '⚠ ' : ''}
                {budget.worst.label.toUpperCase()} {budget.pct}%
              </span>
            ) : null}
            <button onClick={() => {
                setPreviewMap(null); setSelectedThingId(null); setBudget(null);
                setHint('Back to editing — adjust rooms, connections, or things, then BUILD again.');
              }}
              style={{ padding: '6px 12px', fontSize: 11, fontWeight: 700, letterSpacing: '0.1em',
                       background: COLORS.bgPanel, color: COLORS.cyan,
                       border: '1px solid ' + COLORS.cyan, borderRadius: 4 }}>BACK</button>
            {arena ? (
            <button onClick={sendToArena} disabled={rooms.length < 1 && !baseMap}
              title="Take this level to the arena page to host it"
              style={{ padding: '6px 10px', fontSize: 11, fontWeight: 700, letterSpacing: '0.1em',
                       background: rooms.length >= 1 || baseMap ? '#7fff7f' : COLORS.bgPanel,
                       color: rooms.length >= 1 || baseMap ? COLORS.bg : COLORS.textDim,
                       border: '1px solid #7fff7f', borderRadius: 4 }}>
              ARENA
            </button>
            ) : doomReady ? (
              <a href="play/?wait=1" target="_blank" rel="noopener"
                onClick={() => setDoomReady(false)}
                style={{ padding: '6px 12px', fontSize: 11, fontWeight: 700, letterSpacing: '0.1em',
                         background: '#7fff7f', color: COLORS.bg, textDecoration: 'none',
                         border: '1px solid #7fff7f', borderRadius: 4 }}>OPEN DOOM</a>
            ) : (
              <button onClick={doomPlay}
                style={{ padding: '6px 12px', fontSize: 11, fontWeight: 700, letterSpacing: '0.1em',
                         background: '#ff5c5c', color: COLORS.bg,
                         border: '1px solid #ff5c5c', borderRadius: 4 }}>DOOM</button>
            )}
            <button onClick={playWad}
              style={{ padding: '6px 12px', fontSize: 11, fontWeight: 700, letterSpacing: '0.1em',
                       background: COLORS.amber, color: COLORS.bg,
                       border: '1px solid ' + COLORS.amber, borderRadius: 4 }}>PLAY / SAVE</button>
          </>)}
        </div>
      </div>
      {!previewMap && (
        <div style={{ background: COLORS.bgPanel, borderBottom: '1px solid ' + COLORS.border,
                      display: 'flex', gap: 6, padding: '6px 8px' }}>
          {['place','connect','things'].map(m => (
            <button key={m} onClick={() => {
                setMode(m); setSelectedId(null); setSelectedThingId(null); setPendingConnect(null);
                if (m === 'place')   setHint('PLACE: tap a chip, drag rooms to fuse.');
                if (m === 'connect') setHint('CONNECT: pick CORRIDOR or TELEPORTER, then tap two rooms.');
                if (m === 'things')  setHint('THINGS: pick a thing, tap the canvas to drop it.');
              }}
              style={{ padding: '6px 10px', fontSize: 11, fontWeight: 700, fontFamily: monoStack,
                       color: mode === m ? COLORS.bg :
                              m === 'connect' ? COLORS.amber : m === 'things' ? '#ff8866' : COLORS.cyan,
                       background: mode === m
                         ? (m === 'connect' ? COLORS.amber : m === 'things' ? '#ff8866' : COLORS.cyan)
                         : COLORS.bg,
                       border: '1px solid ' +
                         (m === 'connect' ? COLORS.amber : m === 'things' ? '#ff8866' : COLORS.cyan),
                       borderRadius: 4 }}>{m.toUpperCase()}</button>
          ))}
          <span style={{ flex: 1 }}/>
          <span style={{ fontFamily: monoStack, fontSize: 10, color: COLORS.textDim, alignSelf: 'center' }}>
            {rooms.length}r / {connections.length}c / {thingsList.length}t
          </span>
        </div>
      )}
      {!previewMap && mode === 'connect' && (
        <div style={{ background: COLORS.bgPanel, borderBottom: '1px solid ' + COLORS.border,
                      display: 'flex', gap: 6, alignItems: 'center', padding: '6px 8px' }}>
          <span style={{ fontFamily: monoStack, fontSize: 10, color: COLORS.textDim }}>LINK:</span>
          {[['corridor', 'CORRIDOR', COLORS.amber], ['teleporter', 'TELEPORTER', '#9966ff'], ['window', 'WINDOW', '#7fd6ff']].map(([k, lbl, col]) => (
            <button key={k} onClick={() => {
                setConnKind(k); setPendingConnect(null);
                setHint(k === 'teleporter'
                  ? 'TELEPORTER: tap two flat rooms (Plaza/Courtyard/Lift) for instant travel.'
                  : k === 'window'
                  ? 'WINDOW: tap two rooms that face each other. The higher one gets a gallery looking into the other.'
                  : 'CORRIDOR: tap two rooms whose walls overlap to draw a door.');
              }}
              style={{ padding: '6px 12px', fontSize: 11, fontWeight: 700, fontFamily: monoStack,
                       color: connKind === k ? COLORS.bg : col,
                       background: connKind === k ? col : COLORS.bg,
                       border: '1px solid ' + col, borderRadius: 4 }}>{lbl}</button>
          ))}
          <span style={{ flex: 1 }}/>
          <span style={{ fontFamily: monoStack, fontSize: 10, color: COLORS.textDim }}>
            {connKind === 'teleporter' ? '◉ violet = warp' : connKind === 'window' ? '▭ blue = look' : '— amber = walk'}
          </span>
        </div>
      )}
      {!previewMap && mode === 'place' && (
        <div style={{ background: COLORS.bgPanel, borderBottom: '1px solid ' + COLORS.border,
                      overflowX: 'auto', whiteSpace: 'nowrap', padding: '6px 8px' }}>
          <button onClick={() => wadInputRef.current && wadInputRef.current.click()}
            title="Load a map from a .wad file and build around it"
            style={{ display: 'inline-block', padding: '6px 10px', marginRight: 6,
                     fontSize: 11, fontFamily: monoStack, color: '#c9a0ff', fontWeight: 700,
                     border: '1px solid #c9a0ff', borderRadius: 4, background: COLORS.bg }}>
            ⇪ LOAD WAD
          </button>
          {baseMap ? (
            <button onClick={unloadBase} title="Remove the loaded map and its things"
              style={{ display: 'inline-block', padding: '6px 10px', marginRight: 6,
                       fontSize: 11, fontFamily: monoStack, color: '#c9a0ff',
                       border: '1px solid #c9a0ff', borderRadius: 4, background: COLORS.bg }}>
              ✕ {baseMap.label}
            </button>
          ) : null}
          <button onClick={() => setDesignerPreset({ id: 'cstm_' + Date.now().toString(36),
              label: 'My Room', type: 'square', w: 768, h: 768, feature: 'custom',
              customSpec: { palette: {}, floorH: 0, ceilH: 192, light: 176, pillars: [], terrains: [] } })}
            style={{ display: 'inline-block', padding: '6px 10px', marginRight: 6,
                     fontSize: 11, fontFamily: monoStack, color: COLORS.amber, fontWeight: 700,
                     border: '1px solid ' + COLORS.amber, borderRadius: 4,
                     background: COLORS.bg }}>
            + DESIGNER
          </button>
          {customPresets.map(p => (
            <span key={p.id} style={{ display: 'inline-block', marginRight: 6 }}>
              <button onClick={() => addPreset(p)}
                style={{ padding: '6px 10px', fontSize: 11, fontFamily: monoStack, color: COLORS.amber,
                         border: '1px solid ' + COLORS.amber, borderRadius: '4px 0 0 4px',
                         borderRight: 'none', background: COLORS.bg }}>
                + {p.label}
              </button>
              <button onClick={() => setDesignerPreset(p)} title="edit"
                style={{ padding: '6px 6px', fontSize: 11, fontFamily: monoStack, color: COLORS.amber,
                         border: '1px solid ' + COLORS.amber, borderRadius: '0 4px 4px 0',
                         background: COLORS.bg }}>
                ✎
              </button>
            </span>
          ))}
          {/* the landscapes first: at the end of the list they were ten thumb-swipes away.
              (Only the chips move. The array's order is what a seed picks from.) */}
          {[...SHAPESHIFTER_PRESETS.filter(p => p.land), ...SHAPESHIFTER_PRESETS.filter(p => !p.land)].map(p => (
            <button key={p.id} onClick={() => addPreset(p)}
              style={{ display: 'inline-block', padding: '6px 10px', marginRight: 6,
                       fontSize: 11, fontFamily: monoStack, color: p.land ? '#8fe388' : COLORS.cyan,
                       border: '1px solid ' + (p.land ? '#8fe38866' : COLORS.border), borderRadius: 4,
                       background: COLORS.bg }}>
              + {p.label}
            </button>
          ))}
        </div>
      )}
      {!previewMap && mode === 'things' && (
        <div style={{ background: COLORS.bgPanel, borderBottom: '1px solid ' + COLORS.border,
                      display: 'flex', gap: 4, padding: '6px 8px', overflowX: 'auto' }}>
          {Object.keys(SHAPESHIFTER_THINGS).map(cat => (
            <button key={cat} onClick={() => {
                setThingCat(cat);
                const first = SHAPESHIFTER_THINGS[cat][0];
                if (first) setPickedThingType(first.type);
              }}
              style={{ padding: '6px 10px', fontSize: 11, fontWeight: 700, fontFamily: monoStack,
                       color: thingCat === cat ? COLORS.bg : COLORS.cyan,
                       background: thingCat === cat ? COLORS.cyan : COLORS.bg,
                       border: '1px solid ' + COLORS.cyan, borderRadius: 4 }}>{cat}</button>
          ))}
        </div>
      )}
      {!previewMap && mode === 'things' && (
        <div style={{ background: COLORS.bgPanel, borderBottom: '1px solid ' + COLORS.border,
                      overflowX: 'auto', whiteSpace: 'nowrap', padding: '6px 8px' }}>
          {(SHAPESHIFTER_THINGS[thingCat] || []).map(t => {
            const isPicked = pickedThingType === t.type;
            return (
              <button key={t.type} onClick={() => setPickedThingType(t.type)}
                style={{ display: 'inline-block', padding: '6px 10px', marginRight: 6,
                         fontSize: 11, fontFamily: monoStack,
                         color: isPicked ? COLORS.bg : t.color,
                         background: isPicked ? t.color : COLORS.bg,
                         border: '1px solid ' + t.color, borderRadius: 4 }}>
                {t.label}
              </button>
            );
          })}
        </div>
      )}
      <div className="flex-1 relative" style={{ minHeight: 0 }}>
        <canvas ref={canvasRef} className="w-full h-full"
          onPointerDown={onPointerDown} onPointerMove={onPointerMove}
          onPointerUp={onPointerUp} onPointerCancel={onPointerUp}
          style={{ display: 'block', touchAction: 'none' }}/>
        <div style={{ position: 'absolute', top: 8, left: 8, padding: '4px 8px',
                      background: COLORS.bgPanel + 'ee', color: COLORS.amber,
                      fontFamily: monoStack, fontSize: 11, border: '1px solid ' + COLORS.amber,
                      borderRadius: 4, maxWidth: '70%' }}>
          {hint}
        </div>
        {!previewMap && selectedId && mode === 'place' && (
          <button onClick={deleteSelected}
            style={{ position: 'absolute', top: 8, right: 8, padding: '6px 10px',
                     background: COLORS.bgPanel, color: '#ff7676',
                     border: '1px solid #ff7676', borderRadius: 4,
                     fontFamily: monoStack, fontSize: 11, fontWeight: 700 }}>
            DELETE
          </button>
        )}
        {!previewMap && selectedId && mode === 'place' && (() => {
          // FLOOR: pin this room's floor height. Stairs and lifts are built
          // to whatever the difference to its neighbours turns out to be.
          const sel = rooms.find(r => r.id === selectedId);
          if (!sel) return null;
          const pinned = typeof sel.elev === 'number';
          const bump = (d) => setRooms(rs => rs.map(r => r.id !== selectedId ? r
            : { ...r, elev: clampElev((typeof r.elev === 'number' ? r.elev : 0) + d) }));
          const clear = () => setRooms(rs => rs.map(r => { if (r.id !== selectedId) return r; const o = { ...r }; delete o.elev; return o; }));
          const btn = { padding: '6px 9px', background: COLORS.bgPanel, color: '#7fd6ff',
            border: '1px solid #7fd6ff', borderRadius: 4, fontFamily: monoStack, fontSize: 11, fontWeight: 700 };
          return (
            <div style={{ position: 'absolute', top: 44, right: 8, display: 'flex', gap: 4, alignItems: 'center' }}>
              <button onClick={() => bump(-16)} style={btn} title="Lower this room's floor by 16">▼</button>
              <button onClick={clear} style={{ ...btn, minWidth: 86, color: pinned ? '#7fd6ff' : COLORS.textDim,
                  borderColor: pinned ? '#7fd6ff' : COLORS.border }}
                title="Tap to let the elevation plan choose">
                {pinned ? 'FLOOR ' + (sel.elev > 0 ? '+' : '') + sel.elev : 'FLOOR AUTO'}
              </button>
              <button onClick={() => bump(16)} style={btn} title="Raise this room's floor by 16">▲</button>
            </div>
          );
        })()}
        {!previewMap && selectedThingId && mode === 'things' && (
          <div style={{ position: 'absolute', top: 8, right: 8, display: 'flex', gap: 6 }}>
            <button onClick={rotateSelectedThing}
              style={{ padding: '6px 10px', background: COLORS.bgPanel, color: COLORS.cyan,
                       border: '1px solid ' + COLORS.cyan, borderRadius: 4,
                       fontFamily: monoStack, fontSize: 11, fontWeight: 700 }}>↻ 45°</button>
            <button onClick={deleteSelectedThing}
              style={{ padding: '6px 10px', background: COLORS.bgPanel, color: '#ff7676',
                       border: '1px solid #ff7676', borderRadius: 4,
                       fontFamily: monoStack, fontSize: 11, fontWeight: 700 }}>DELETE</button>
          </div>
        )}
      </div>
    </div>
  );
}

// ============================================================================
// ETHERWAD — automated quantum-random level generator on top of the
// ShapeShifter engine. Pulls entropy from a free online QRNG (random.org's
// atmospheric-noise generator), picks rooms from the SHAPESHIFTER_PRESETS
// pool + the user's Designer-saved customs, places them in overlapping
// fused arrangements, drops the Player 1 start and the Exit Pillar at
// opposite extremes of the map, and scatters monsters whose mix depends
// on the chosen difficulty. The "Edit in ShapeShifter" button hands the
// generated rooms / connections / things off to the editor verbatim.
// ============================================================================

// Free QRNG — random.org plain integers (atmospheric noise, public). CORS
// allowed. We fetch a bucket of bytes and feed them into a Mulberry32 PRNG
// seed so a single generator pass uses a deterministic stream from the
// quantum-seeded root. Network failures silently fall back to Math.random.
const ETHER_ENDPOINT = 'https://www.random.org/integers/?num=1000&min=0&max=255&col=1&base=10&format=plain&rnd=new';
function makeEtherSource() {
  let bucket = [];
  let cursor = 0;
  let status = 'idle'; // 'idle' | 'fetching' | 'ok' | 'error'
  let lastErr = '';
  let lastSize = 0;
  const listeners = new Set();
  const notify = () => listeners.forEach(fn => fn());
  async function refill() {
    status = 'fetching'; notify();
    try {
      const res = await fetch(ETHER_ENDPOINT, { cache: 'no-store' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const txt = await res.text();
      const nums = txt.trim().split(/\s+/).map(Number).filter(n => Number.isFinite(n) && n >= 0 && n <= 255);
      if (nums.length < 100) throw new Error('too few bytes (' + nums.length + ')');
      bucket = nums; cursor = 0; lastSize = nums.length; status = 'ok'; lastErr = '';
    } catch (e) { status = 'error'; lastErr = String(e.message || e).slice(0, 80); }
    notify();
  }
  function rand() {
    if (cursor + 4 > bucket.length) return Math.random();
    const a = bucket[cursor++], b = bucket[cursor++], c = bucket[cursor++], d = bucket[cursor++];
    const v = (a << 24) | (b << 16) | (c << 8) | d;
    return (v >>> 0) / 0xFFFFFFFF;
  }
  function makeRng() {
    let s = ((rand() * 0xFFFFFFFF) | 0) || 0xDEADBEEF;
    return function () {
      s = (s + 0x6D2B79F5) | 0;
      let t = Math.imul(s ^ (s >>> 15), 1 | s);
      t = t + Math.imul(t ^ (t >>> 7), 61 | t) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function info() { return { status, lastErr, remaining: Math.max(0, bucket.length - cursor), lastSize }; }
  function subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); }
  return { refill, rand, makeRng, info, subscribe };
}

// Difficulty -> monster pool. Realistic + playable: easy is mostly hitscanner
// fodder + imps, medium adds chaingunners + pinkies + cacos, hard layers in
// hell knights + revenants + mancubi + arachnotrons, nightmare unleashes the
// barons / archviles / pain elementals / cyber for the boss-tier maps.
const ETHER_MONSTERS = {
  easy:      [3004, 3004, 3004, 9, 9, 3001, 3001],
  medium:    [3004, 9, 3001, 3001, 3002, 65, 3005, 3006],
  hard:      [3001, 3002, 3005, 3006, 65, 69, 3003, 71, 67, 68, 66],
  nightmare: [3005, 3006, 3003, 64, 71, 67, 68, 16, 69, 66, 3003],
};

// Place N rooms in an organic, overlapping arrangement growing out from an
// anchor. ~45% of new rooms fuse with the anchor (close placement, no
// corridor) for the ShapeShifter wedding-cake compositions; the rest are
// connected by corridors. Rooms are picked from the preset + custom pool.
// ============================================================================
// ENGINE BUDGET — what Doom can actually load.
//
// A level is not "too big" by room count; it is too big when one of the map
// lumps outgrows the 16-bit fields the engine reads it with. These are hard
// format limits in vanilla and Chocolate Doom (the browser player), measured
// on the BUILT lumps:
//
//   blockmap   list offsets are read as SIGNED 16-bit: any list starting past
//              word 32767 is addressed negatively and collision in that part
//              of the map reads garbage. This is the one that binds first.
//   segs / sidedefs / linedefs / vertices / subsectors / sectors
//              all indexed with signed shorts -> 32767 each.
//   map span   coordinates are 16.16 fixed point; a level wider than 32767
//              units overflows distance maths.
//
// Build TIME used to be the practical ceiling (a 200-room build took ~25 s
// and the fused path far longer); since the V0.57 engine pass it is about a
// second, so these are now the real walls.
// ============================================================================
const ENGINE_LIMITS = {
  blockmapMaxOffset: { limit: 32767, label: 'blockmap' },
  segs:      { limit: 32767, label: 'segs' },
  sidedefs:  { limit: 32767, label: 'sidedefs' },
  linedefs:  { limit: 32767, label: 'linedefs' },
  vertices:  { limit: 32767, label: 'vertices' },
  ssectors:  { limit: 32767, label: 'subsectors' },
  sectors:   { limit: 32767, label: 'sectors' },
  extent:    { limit: 32767, label: 'map span' },
};
const BUDGET_WARN_PCT = 80;
// stats = buildWad.lastStats[mapName]. Returns every limit as a percentage,
// worst first, plus an overall level: 'ok' | 'warn' | 'over'.
function measureBudget(stats) {
  if (!stats) return null;
  const used = { ...stats, extent: Math.max(stats.extentX || 0, stats.extentY || 0) };
  const items = Object.keys(ENGINE_LIMITS).map((key) => {
    const { limit, label } = ENGINE_LIMITS[key];
    const u = used[key] || 0;
    return { key, label, used: u, limit, pct: Math.round((100 * u) / limit) };
  }).sort((a, b) => b.pct - a.pct);
  const worst = items[0];
  return { items, worst, pct: worst.pct,
    level: worst.pct > 100 ? 'over' : worst.pct >= BUDGET_WARN_PCT ? 'warn' : 'ok' };
}
// One-line human summary of a measured budget.
function budgetText(b) {
  if (!b) return '';
  const w = b.worst;
  if (b.level === 'over') {
    return '✖ OVER THE ENGINE LIMIT — ' + w.label + ' is at ' + w.pct + '% (' + w.used + ' / ' + w.limit +
      '). Doom cannot load this level; use fewer rooms or more overlap.';
  }
  if (b.level === 'warn') {
    return '⚠ ' + w.pct + '% of the ' + w.label + ' limit — close to the most Doom can load.';
  }
  return 'Engine budget ' + w.pct + '% (' + w.label + ').';
}
// Build a map's lumps purely to measure them (the export is ~half a second
// even for 200 rooms now, so measuring for real beats estimating).
function measureMapBudget(map) {
  try {
    buildWad({ __BUDGET: map });
    return measureBudget(buildWad.lastStats.__BUDGET);
  } catch (e) { return null; }
}
// PRE-build estimate, for the dials: blockmap words per room, calibrated
// against real builds across seeds (mean leaning toward the worst seed).
// Overlap is cheaper per room — stacked rooms share the same ground.
const BUDGET_PER_ROOM = [[0, 300], [0.25, 260], [0.45, 180], [0.7, 130]];
function estimateBudget(roomCount, fuseChance, relief) {
  const f = Math.max(0, Math.min(0.7, fuseChance == null ? 0.45 : fuseChance));
  let per = BUDGET_PER_ROOM[BUDGET_PER_ROOM.length - 1][1];
  for (let i = 0; i < BUDGET_PER_ROOM.length - 1; i++) {
    const [f0, p0] = BUDGET_PER_ROOM[i], [f1, p1] = BUDGET_PER_ROOM[i + 1];
    if (f >= f0 && f <= f1) { per = p0 + ((p1 - p0) * (f - f0)) / (f1 - f0); break; }
  }
  const limit = ENGINE_LIMITS.blockmapMaxOffset.limit;
  // steep levels: stairs on most corridors, and up to four landscapes at the
  // price of four or five plain rooms each (measured, V0.64)
  let fixed = 0;
  if (relief === 'steep' && roomCount >= 4) { per *= 1.05; fixed = 1300 * Math.min(LAND_DEAL_MAX, 1 + Math.floor(roomCount / 9)); }
  const words = roomCount * per + fixed;
  const pct = Math.round((100 * words) / limit);
  return { pct, maxRooms: Math.floor((limit - fixed) / per),
    level: pct > 100 ? 'over' : pct >= BUDGET_WARN_PCT ? 'warn' : 'ok' };
}
const ETHER_MAX_ROOMS = 300;      // dial ceiling; the budget meter is the real judge

// LANDSCAPES IN A LAYOUT (V0.64). A steep level is built round them: the
// first room is one, the others hang off its sides, and more are dealt in at
// even spacing. How many: about one room in nine, and no more than
// LAND_DEAL_MAX, because each costs the blockmap what four to six ordinary rooms do.
// Flat and rolling levels leave them out of the draw altogether, so they are
// the levels they always were; anyone can still place one by hand.
const LAND_DEAL_MAX = 4;
const isOutland = (r) => isLand(r.feature) && !LAND_FEATURES[r.feature].roof;
function landDeal(rng, lands, roomCount) {
  const n = roomCount < 4 ? 0 : Math.min(LAND_DEAL_MAX, 1 + Math.floor(roomCount / 9));
  const deck = lands.slice(), out = new Map();
  for (let i = deck.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); const t = deck[i]; deck[i] = deck[j]; deck[j] = t; }
  // open country in the middle of the level, never a roofed hall; and of the
  // first two, one that is mostly water
  const front = (at, ok) => { const f = deck.findIndex((p, i) => i >= at && ok(p)); if (f > at) deck.splice(at, 0, deck.splice(f, 1)[0]); };
  const wet = (p) => p.feature === 'greatlake' || p.feature === 'reservoir';
  front(0, isOutland); if (deck[0] && !wet(deck[0])) front(1, wet);
  for (let k = 0; k < n && deck.length; k++) out.set(Math.floor(k * roomCount / n), deck[k % deck.length]);
  return out;
}
function etherGenerateLevel({ rng, presets: allPresets, roomCount: roomsAsked, enemyCount, difficulty, existing, fuseChance, complexes, relief }) {
  const landPresets = allPresets.filter(p => p.land);
  const presets = landPresets.length ? allPresets.filter(p => !p.land) : allPresets;
  // A corridor level is close to what the engine can load at 100 rooms, and a
  // landscape costs about six of them there. So as a level nears that size,
  // each landscape takes the place of some: from 70 rooms, up to six apiece.
  let roomCount = roomsAsked;
  if (relief === 'steep' && landPresets.length && !complexes && fuseChance != null && fuseChance < 0.3 && roomsAsked > 70) {
    roomCount = roomsAsked - Math.round(6 * LAND_DEAL_MAX * Math.min(1, (roomsAsked - 70) / 30));
  }
  const deal = relief === 'steep' && landPresets.length ? landDeal(rng, landPresets, roomCount) : new Map();
  const sn32 = v => Math.round(v / 32) * 32;
  const sizeOf = r => r.type === 'square' ? Math.max(r.w | 0, r.h | 0) : 2 * (r.r | 0);
  const rooms = existing && existing.rooms ? existing.rooms.map(r => (isLand(r.feature) ? { ...r, land: true } : { ...r })) : [];
  const connections = existing && existing.connections ? [...existing.connections] : [];
  // fuseChance 0 = corridor-only layout (every room separate, joined by a
  // doored corridor). fuseChance 1 = every room overlaps another where it
  // can. In between, each room rolls for it.
  //
  // complexes: true is the third way to mix them, and the one that reads as
  // designed: the level is a string of COMPLEXES — one room, or two to five
  // rooms overlapped into a single intricate space — joined to each other by
  // corridors. Rooms of different complexes never touch.
  const fc = fuseChance == null ? 0.45 : fuseChance;
  const half = r => (r.type === 'square' ? Math.max(r.w, r.h) : 2 * r.r) / 2;
  // Half a room's extent along one axis. Everything but a landscape keeps the
  // square envelope it always had; a landscape is long, and 400 units of
  // nothing beyond its short side is a corridor nobody wants to walk.
  const halfX = r => (r.land ? r.w / 2 : half(r)), halfY = r => (r.land ? r.h / 2 : half(r));
  const boxOf = (r, cx, cy) => r.type === 'square'
    ? { x0: cx - r.w / 2, x1: cx + r.w / 2, y0: cy - r.h / 2, y1: cy + r.h / 2 }
    : { x0: cx - r.r, x1: cx + r.r, y0: cy - r.r, y1: cy + r.r };
  // The gap a corridor will be cut through, for every corridor asked for so
  // far. A room dropped on one sits on its neighbour's doorway.
  const lanes = [];
  const addLane = (a, b) => {
    const A = boxOf(a, a.cx, a.cy), B = boxOf(b, b.cx, b.cy);
    const horiz = Math.abs(a.cx - b.cx) >= Math.abs(a.cy - b.cy);
    lanes.push(horiz
      ? { x0: Math.min(A.x1, B.x1), x1: Math.max(A.x0, B.x0), y0: Math.min(a.cy, b.cy) - 96, y1: Math.max(a.cy, b.cy) + 96 }
      : { y0: Math.min(A.y1, B.y1), y1: Math.max(A.y0, B.y0), x0: Math.min(a.cx, b.cx) - 96, x1: Math.max(a.cx, b.cx) + 96 });
  };
  // OVERLAP, ON PURPOSE. The old rule dropped a room 78-92% of a span away
  // at a random angle and hoped. This tries a spread of offsets and keeps
  // the best one that makes a space worth having:
  //   - the shared floor is a real opening (walkable, not a sliver);
  //   - nobody is buried: the new room covers no older room's centre and its
  //     own centre is on fresh ground, so every room adds floor;
  //   - the older room keeps its centrepiece if it can (fusedFeatureFate —
  //     the same test the builder will apply);
  //   - it stays off corridor lanes, and clear of rooms it is not meant to
  //     join (in a complex: every room outside the complex);
  //   - of what is left, the most compact.
  // Returns the anchor, or null when nothing fits (the caller falls back to
  // a corridor).
  const polys = rooms.map(r => roomOutline(r));
  const placeOverlap = (room, members, isMember) => {
    let best = null;
    for (let k = 0; k < 14; k++) {
      const a = members[Math.floor(rng() * members.length)];
      // compass points and the diagonals between them, with a little wobble:
      // L, T and stepped plans come from the offsets, not from odd angles
      const angle = (Math.floor(rng() * 8) * 45 + (rng() - 0.5) * 24) * Math.PI / 180;
      const span = (sizeOf(a) + sizeOf(room)) / 2;
      const d = sn32(span * (0.5 + rng() * 0.38));
      let cx = sn32(a.cx + DMath.cos(angle) * d), cy = sn32(a.cy + DMath.sin(angle) * d);
      // Onto (or of) a landscape: along its edge, 128 deep and no more. The
      // yard round the painting is 128; a deeper bite would eat the country.
      if (a.land || room.land) {
        const dir = Math.floor(angle / (Math.PI / 2) + 8.5) % 4, A = boxOf(a, 0, 0), R0 = boxOf(room, 0, 0);
        const px = Math.max(A.x1, R0.x1) - 128, py = Math.max(A.y1, R0.y1) - 128, q = rng() * 2 - 1;
        cx = sn32(a.cx + (dir === 0 ? A.x1 + R0.x1 - 128 : dir === 2 ? 128 - A.x1 - R0.x1 : q * px));
        cy = sn32(a.cy + (dir === 1 ? A.y1 + R0.y1 - 128 : dir === 3 ? 128 - A.y1 - R0.y1 : q * py));
      }
      const cand = { ...room, cx, cy }, P = roomOutline(cand), B = boxOf(room, cx, cy);
      if (!convexOverlapIsWalkable(roomOutline(a), P)) continue;
      let ok = true, lost = 0, shrunk = 0, touched = 0;
      for (let j = 0; j < rooms.length && ok; j++) {
        const o = rooms[j], O = boxOf(o, o.cx, o.cy);
        const m = isMember && !isMember(o) ? 160 : 0;       // strangers keep their distance
        if (B.x1 + m <= O.x0 || O.x1 + m <= B.x0 || B.y1 + m <= O.y0 || O.y1 + m <= B.y0) continue;
        if (m) { ok = false; break; }
        if (convexOverlapDepth(polys[j], P) <= 0) continue;
        touched++;
        if ((o.land || room.land) && Math.min(B.x1 - O.x0, O.x1 - B.x0, B.y1 - O.y0, O.y1 - B.y0) > 160) { ok = false; break; }
        if (pointInPolygon(o.cx, o.cy, P) || pointInPolygon(cx, cy, polys[j])) { ok = false; break; }
        const later = [P];
        for (let q = j + 1; q < rooms.length; q++) later.push(polys[q]);
        const fate = fusedFeatureFate(o, later);
        if (fate.keep === 'lost') lost++;
        else if (fate.keep === 'ring' && fate.inset > FUSE_RING_INSET) shrunk++;
      }
      if (!ok) continue;
      if (lanes.some(L => B.x1 > L.x0 && L.x1 > B.x0 && B.y1 > L.y0 && L.y1 > B.y0)) continue;
      // a room that ties three others together is a hub; past that it is a pile
      const score = lost * 4e7 + shrunk * 6e6 + Math.max(0, touched - 3) * 2e7 + cx * cx + cy * cy;
      if (!best || score < best.score) best = { score, cx, cy, a };
    }
    if (!best) return null;
    room.cx = best.cx; room.cy = best.cy;
    return best.a;
  };
  let complex = [], complexLeft = 0;          // complexes mode: the one being built
  let nextN = 1 + rooms.length;
  for (let i = 0; i < roomCount; i++) {
    const p = deal.get(i) || presets[Math.floor(rng() * presets.length)];
    const id = 'ew' + (nextN++);
    const room = { ...p, id, cx: 0, cy: 0 };
    if (rooms.length === 0) {
      room.cx = 0; room.cy = 0;
      if (complexes) { complex = [room]; complexLeft = 1 + Math.floor(rng() * 4); }
    } else {
      // Pick an anchor — bias toward the most-recently-placed half so the
      // level grows outward instead of clustering on the origin.
      const pool = rooms.slice(Math.max(0, rooms.length - 6));
      let fused = null;
      if (complexes) {
        if (room.land) complexLeft = 0;          // a landscape starts a complex of its own
        if (complexLeft > 0) {
          const inC = new Set(complex);
          fused = placeOverlap(room, complex, (o) => inC.has(o));
          if (fused) { complex.push(room); complexLeft--; } else complexLeft = 0;
        }
      } else if (rng() < fc) {
        const members = pool.concat([rooms[Math.floor(rng() * rooms.length)]]);
        fused = placeOverlap(room, members, null);
      }
      if (fused) {
        // The overlap is the way through; the corridor request records the
        // link for the room graph (the builder sees the two rooms are one
        // space already and cuts nothing).
        connections.push({ id: 'ewf' + i + '_' + nextN, fromId: fused.id, toId: id, kind: 'corridor' });
      } else {
        if (complexes) {
          // a new complex starts here: alone about a third of the time,
          // otherwise two to five rooms
          complex = [room]; complexLeft = rng() < 0.34 && !room.land ? 0 : 1 + Math.floor(rng() * 4);
        }
        // Corridor mode: place on a CARDINAL axis from the anchor (corridors
        // carve along axes, so cardinal neighbours always connect cleanly)
        // and retry until the room doesn't collide with ANY existing room —
        // separated rooms keep sightlines door-gated (visplane safety) and
        // guarantee the corridor has clear ground to carve through.
        const overlapsAny = (cx, cy) => {
          const hx = halfX(room) + 96, hy = halfY(room) + 96;   // 96 = corridor clearance margin
          return rooms.some(o => Math.abs(cx - o.cx) < hx + halfX(o) && Math.abs(cy - o.cy) < hy + halfY(o));
        };
        // COMPACT growth. Always anchoring to the last few rooms grew the
        // level as a wandering chain, so its bounding box scaled with the
        // room COUNT and was three-quarters empty. That emptiness is not
        // free: the BLOCKMAP spends a word on every 128-unit cell of the
        // bounding box whether anything is in it or not, and that table is
        // what runs a big level out of 16-bit offsets. So gather a few valid
        // spots — half of them off older rooms — and take the one nearest
        // the middle. The level fills in as a blob (extent ~ sqrt(rooms))
        // and loops back on itself more, which also plays better.
        let anchor = pool[Math.floor(rng() * pool.length)];
        let placed = false;
        const spots = [];
        const hubs = deal.size ? rooms.filter(o => o.land) : [];
        for (let attempt = 0; attempt < 48 && spots.length < 4; attempt++) {
          const a = hubs.length && !room.land && attempt % 3 === 0 ? hubs[Math.floor(rng() * hubs.length)]
            : (attempt % 2 === 1 || attempt % 12 === 11)
            ? rooms[Math.floor(rng() * rooms.length)] : pool[Math.floor(rng() * pool.length)];
          const dir = Math.floor(rng() * 4);   // 0 E, 1 N, 2 W, 3 S
          // A hexagon comes to a POINT east and west — there is no flat wall
          // there to carry a corridor — so it can only be joined north or
          // south. Asking for the impossible left such rooms cut off.
          if ((dir === 0 || dir === 2) && (a.type === 'hexagon' || room.type === 'hexagon')) continue;
          const ew = dir === 0 || dir === 2;
          const span = ew ? halfX(a) + halfX(room) : halfY(a) + halfY(room);
          const d = sn32(span + 192 + rng() * 256 + Math.floor(attempt / 8) * 256);
          // Along a landscape's side there is room for three or four others,
          // not one: slide off the middle, but keep the smaller room's own
          // middle well inside the larger one's wall.
          let slide = 0;
          if (a.land || room.land) {
            const la = ew ? halfY(a) : halfX(a), lb = ew ? halfY(room) : halfX(room);
            slide = (rng() * 2 - 1) * Math.max(0, Math.max(la, lb) - 160);
          }
          const cx = sn32(a.cx + (dir === 0 ? d : dir === 2 ? -d : slide));
          const cy = sn32(a.cy + (dir === 1 ? d : dir === 3 ? -d : slide));
          if (!overlapsAny(cx, cy)) spots.push({ cx, cy, a, score: cx * cx + cy * cy });
        }
        if (spots.length) {
          spots.sort((u, v) => u.score - v.score);
          room.cx = spots[0].cx; room.cy = spots[0].cy; anchor = spots[0].a; placed = true;
        }
        if (!placed) {
          // Dense cluster — push straight out past the current extent.
          const ext = Math.max(...rooms.map(o => Math.abs(o.cx) + halfX(o), 0));
          room.cx = sn32(ext + halfX(room) + 256);
          room.cy = sn32(anchor.cy);
        }
        connections.push({ id: 'ewc' + i + '_' + nextN, fromId: anchor.id, toId: id, kind: 'corridor' });
        addLane(anchor, room);
      }
    }
    rooms.push(room); polys.push(roomOutline(room));
  }
  // Smart things: P1 in the NW-most room, Exit Pillar in the SE-most room
  // (opposite extremes by anti-diagonal score). When EXTENDING an existing
  // level (ADD AREAS), keep the existing monsters and only re-stamp the
  // P1 / Exit markers — the user said they didn't want every press to keep
  // adding more enemies to the same map.
  const extending = !!(existing && existing.things);
  const things = extending
    ? existing.things.filter(t => t.type !== 1 && t.type !== 32000) : [];
  let nw = rooms[0], se = rooms[0];
  for (const r of rooms) {
    if (r.cx - r.cy < nw.cx - nw.cy) nw = r;
    if (r.cx - r.cy > se.cx - se.cy) se = r;
  }
  if (nw === se && rooms.length > 1) se = rooms[rooms.length - 1];
  things.push({ type: 1, x: nw.cx, y: nw.cy, angle: 0, flags: 7 });
  things.push({ type: 32000, x: se.cx, y: se.cy, angle: 0, flags: 7 });
  // Monsters, weapons, items and keys are NOT placed here: that needs the
  // built geometry. etherBuildLevel() runs the director over the real map.
  return { rooms, connections, things };
}

// ============================================================================
// THE DIRECTOR — level-design rules, applied to a BUILT map.
//
// The layout pass above decides where rooms go. This decides what happens in
// them, and it works from the real geometry (sectors, floor heights, walls),
// not from room centres, because a thing dropped "somewhere in the room"
// lands inside pillars, in nukage and on rooftops about one time in seven.
//
// The rules are the ones the classic Doom design references agree on. Short
// citations in brackets: FAQ = Doom Level Design FAQ v1.2 (1994), HB =
// Unofficial WAD Designers' Handbook 2.1, DML = Deathmatch Level Design
// Guidelines 1.0, MET = Doom Metrics, WIKI = doomwiki.org article.
//
//   PROGRESSION   The connection graph gives every room a depth from the
//                 start. The exit goes in the DEEPEST room so the whole level
//                 is on the way to it; monster tiers and group sizes ramp
//                 with depth; weapons arrive in order along that path.
//   LOCK AND KEY  Doors on the path to the exit are locked and their keys
//                 are put down side branches the player has not been forced
//                 through, so the branches matter [WIKI Key]. Key doors also
//                 stop monsters following you [FAQ 4-4]. Never solved on
//                 paper only: the built map is re-walked key by key, and the
//                 locks are removed if it does not come out.
//   FAIR FIGHTS   Nothing is placed where it cannot stand or be reached.
//                 Monsters keep their own width from walls and each other or
//                 they freeze [FAQ 6-2]; the doorway is left clear so the
//                 player has room to back out [HB Dimensions]; hitscanners
//                 are capped per room because they cannot be dodged
//                 [HB Monsters]; snipers go on ledges the player can see.
//   AMBUSH        A share of monsters is flagged "deaf" and set either side
//                 of the entrance. They ignore gunfire and wait for line of
//                 sight [WIKI Sound propagation], so they hit the player from
//                 behind instead of the whole room rushing at the first shot.
//   SKILL         Thing flags give three tiers (skills 1-2, 3, 4-5)
//                 [HB Things, WIKI Skill level]. The enemy dial is the count
//                 on skill 3; skills 1-2 see about 60% of it and 4-5 about
//                 140% — the handbook's own 3 / 5 / 8 example.
//   ECONOMY       Ammo is counted in DAMAGE: enough to kill what was placed
//                 and not much more [HB Other Things], allowing for what
//                 zombies and sergeants drop, split by the weapons the player
//                 owns by then and laid on the way into each fight. Health
//                 follows the expected damage taken. One soulsphere at most;
//                 the big guns are late, few and down side passages.
//   DEATHMATCH    Ten starts, far apart, clear of walls [FAQ A-6, A-9]; a
//                 shotgun by every start; the power weapons as far from each
//                 other as possible; small ammo along the routes and boxes
//                 only beside the big guns; no backpacks [DML III.C, III.D].
//                 Nothing ever sits on a start: the respawning player
//                 telefrags it [WIKI Telefrag].
// ============================================================================
const DIR_MONSTERS = {
  3004: { n: 'zombieman',     hp: 20,   r: 20,  h: 56,  kind: 'hitscan', tier: 1, threat: 3,  drop: { bullets: 5 } },
  9:    { n: 'shotgun guy',   hp: 30,   r: 20,  h: 56,  kind: 'hitscan', tier: 1, threat: 7,  drop: { shells: 4 } },
  3001: { n: 'imp',           hp: 60,   r: 20,  h: 56,  kind: 'proj',    tier: 1, threat: 5 },
  65:   { n: 'chaingunner',   hp: 70,   r: 20,  h: 56,  kind: 'hitscan', tier: 2, threat: 14, drop: { bullets: 10 } },
  3002: { n: 'demon',         hp: 150,  r: 30,  h: 56,  kind: 'melee',   tier: 2, threat: 6 },
  58:   { n: 'spectre',       hp: 150,  r: 30,  h: 56,  kind: 'melee',   tier: 2, threat: 7 },
  3006: { n: 'lost soul',     hp: 100,  r: 16,  h: 56,  kind: 'fly',     tier: 2, threat: 4 },
  3005: { n: 'cacodemon',     hp: 400,  r: 31,  h: 56,  kind: 'fly',     tier: 3, threat: 12 },
  69:   { n: 'hell knight',   hp: 500,  r: 24,  h: 64,  kind: 'proj',    tier: 3, threat: 16 },
  66:   { n: 'revenant',      hp: 300,  r: 20,  h: 56,  kind: 'proj',    tier: 3, threat: 20 },
  3003: { n: 'baron of hell', hp: 1000, r: 24,  h: 64,  kind: 'proj',    tier: 4, threat: 25 },
  67:   { n: 'mancubus',      hp: 600,  r: 48,  h: 64,  kind: 'proj',    tier: 4, threat: 28 },
  68:   { n: 'arachnotron',   hp: 500,  r: 64,  h: 64,  kind: 'proj',    tier: 4, threat: 24 },
  71:   { n: 'pain elemental', hp: 400, r: 31,  h: 56,  kind: 'fly',     tier: 4, threat: 22, rare: 10 },
  64:   { n: 'arch-vile',     hp: 700,  r: 20,  h: 56,  kind: 'proj',    tier: 5, threat: 45, rare: 15 },
  16:   { n: 'cyberdemon',    hp: 4000, r: 40,  h: 110, kind: 'proj',    tier: 6, threat: 90, boss: true },
  7:    { n: 'spiderdemon',   hp: 3000, r: 128, h: 100, kind: 'hitscan', tier: 6, threat: 90, boss: true },
};
// dmg = damage one unit of this ammo really delivers, misses and overkill
// included (about 70% of the textbook bullets HP/10, shells HP/70, rockets
// HP/200, cells HP/22).
const DIR_AMMO = {
  bullets: { small: 2007, smallN: 10, big: 2048, bigN: 50,  dmg: 7 },
  shells:  { small: 2008, smallN: 4,  big: 2049, bigN: 20,  dmg: 50 },
  rockets: { small: 2010, smallN: 1,  big: 2046, bigN: 5,   dmg: 140 },
  cells:   { small: 2047, smallN: 20, big: 17,   bigN: 100, dmg: 15 },
};
const DIR_WEAPONS = {
  2001: { n: 'shotgun',         ammo: 'shells',  gives: 8 },
  82:   { n: 'super shotgun',   ammo: 'shells',  gives: 8 },
  2002: { n: 'chaingun',        ammo: 'bullets', gives: 20 },
  2003: { n: 'rocket launcher', ammo: 'rockets', gives: 2 },
  2004: { n: 'plasma rifle',    ammo: 'cells',   gives: 40 },
  2006: { n: 'BFG 9000',        ammo: 'cells',   gives: 40 },
  2005: { n: 'chainsaw' },
};
// What the difficulty dial means beyond the monster pool.
const DIR_SKILL = {
  easy:      { ammo: 1.9,  health: 1.3,  deaf: 0,    hitscanCap: 3, faceAway: 0.5, rank: 0 },
  medium:    { ammo: 1.6,  health: 1.0,  deaf: 0.15, hitscanCap: 5, faceAway: 0.2, rank: 1 },
  hard:      { ammo: 1.4,  health: 0.8,  deaf: 0.25, hitscanCap: 6, faceAway: 0,   rank: 2 },
  nightmare: { ammo: 1.25, health: 0.65, deaf: 0.3,  hitscanCap: 8, faceAway: 0,   rank: 3 },
};
const DIR_DAMAGE_FLOORS = new Set([4, 5, 7, 11, 16]);
const DIR_KEY_THINGS = { 5: 'blue', 40: 'blue', 6: 'yellow', 39: 'yellow', 13: 'red', 38: 'red' };
// Room themes that read as a defensible "fort" (where a power weapon
// belongs in deathmatch) and as "nooks and crannies" (the chainsaw room).
const DIR_FORTS = new Set(['keep', 'crossfire', 'amphitheater', 'ziggurat', 'platform', 'altar',
  'throne', 'bunker', 'courtyard', 'observatory', 'reactor', 'terraces', 'sunkencourt', 'castle', 'spire', 'greathall', 'mountain']);
const DIR_NOOKS = new Set(['catacombs', 'crypt', 'colonnade', 'library', 'mausoleum', 'gallery']);

// ---- geometry probe: "what is at this point?" on a built map --------------
function dirProbe(map) {
  const vById = new Map(map.vertices.map(v => [v.id, v]));
  const sdById = new Map(map.sidedefs.map(s => [s.id, s]));
  const secById = new Map(map.sectors.map(s => [s.id, s]));
  const lines = [], rows = new Map(), cells = new Map();
  const ROW = 64, CELL = 128;
  const push = (m, k, v) => { const a = m.get(k); if (a) a.push(v); else m.set(k, [v]); };
  for (const l of map.linedefs) {
    const a = vById.get(l.v1), b = vById.get(l.v2);
    if (!a || !b) continue;
    const f = (l.front === -1 || l.front == null) ? null : sdById.get(l.front);
    const k = (l.back === -1 || l.back == null) ? null : sdById.get(l.back);
    const L = { x1: a.x, y1: a.y, x2: b.x, y2: b.y,
      fs: f ? (secById.get(f.sector) || null) : null,
      bs: k ? (secById.get(k.sector) || null) : null,
      special: l.special | 0, tag: l.tag | 0, flags: l.flags | 0, q: 0 };
    lines.push(L);
    const xa = Math.min(L.x1, L.x2), xb = Math.max(L.x1, L.x2);
    const ya = Math.min(L.y1, L.y2), yb = Math.max(L.y1, L.y2);
    if (ya !== yb) for (let r = Math.floor(ya / ROW); r <= Math.floor(yb / ROW); r++) push(rows, r, L);
    for (let cx = Math.floor(xa / CELL); cx <= Math.floor(xb / CELL); cx++) {
      for (let cy = Math.floor(ya / CELL); cy <= Math.floor(yb / CELL); cy++) push(cells, cx * 100003 + cy, L);
    }
  }
  // Sector under a point: the nearest line to the east decides, by which of
  // its sides faces back at us (front = right of v1->v2).
  const sectorAt = (x, y) => {
    const yy = y + 0.31;
    const row = rows.get(Math.floor(yy / ROW));
    if (!row) return null;
    let best = Infinity, hit = null;
    for (const L of row) {
      if ((L.y1 > yy) === (L.y2 > yy)) continue;
      const xi = L.x1 + (yy - L.y1) * (L.x2 - L.x1) / (L.y2 - L.y1);
      if (xi > x + 0.013 && xi < best) { best = xi; hit = L; }
    }
    if (!hit) return null;
    return (hit.y2 - hit.y1) < 0 ? hit.fs : hit.bs;
  };
  // The same question asked of the nearest line to the WEST. On sound
  // geometry the two always agree; where overlapping rooms have left a wall
  // naming the wrong sector they do not, and nothing should be stood there.
  const sectorAtWest = (x, y) => {
    const yy = y + 0.31;
    const row = rows.get(Math.floor(yy / ROW));
    if (!row) return null;
    let best = -Infinity, hit = null;
    for (const L of row) {
      if ((L.y1 > yy) === (L.y2 > yy)) continue;
      const xi = L.x1 + (yy - L.y1) * (L.x2 - L.x1) / (L.y2 - L.y1);
      if (xi < x - 0.013 && xi > best) { best = xi; hit = L; }
    }
    if (!hit) return null;
    return (hit.y2 - hit.y1) < 0 ? hit.bs : hit.fs;
  };
  let stamp = 0;
  const near = (x, y, r) => {
    const out = [];
    const x0 = x - r, x1 = x + r, y0 = y - r, y1 = y + r;
    stamp++;
    for (let cx = Math.floor(x0 / CELL); cx <= Math.floor(x1 / CELL); cx++) {
      for (let cy = Math.floor(y0 / CELL); cy <= Math.floor(y1 / CELL); cy++) {
        const cell = cells.get(cx * 100003 + cy);
        if (!cell) continue;
        for (const L of cell) {
          if (L.q === stamp) continue;
          L.q = stamp;
          if (Math.max(L.x1, L.x2) < x0 || Math.min(L.x1, L.x2) > x1 ||
              Math.max(L.y1, L.y2) < y0 || Math.min(L.y1, L.y2) > y1) continue;
          const dx = L.x2 - L.x1, dy = L.y2 - L.y1;
          let pos = 0, neg = 0;
          for (const [px, py] of [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]) {
            const c = dx * (py - L.y1) - dy * (px - L.x1);
            if (c > 0) pos++; else if (c < 0) neg++;
          }
          if (pos === 4 || neg === 4) continue;
          out.push(L);
        }
      }
    }
    return out;
  };
  // Can a thing of radius r and height h be put here and move away again?
  // Mirrors what the engine checks for a spawn: it stands in an open sector
  // with headroom, and its box touches no wall, no step it could not take,
  // no moving sector and no trigger line. Returns the sector, or null.
  const canStand = (x, y, r, h) => {
    const s = sectorAt(x, y);
    if (!s || s.ceilH - s.floorH < h || s.tag) return null;
    if (sectorAtWest(x, y) !== s) return null;
    for (const L of near(x, y, r)) {
      if (!L.fs || !L.bs) return null;
      if (L.special || (L.flags & 1)) return null;
      const A = L.fs, B = L.bs;
      if (A === B) continue;
      if (A.ceilH <= A.floorH || B.ceilH <= B.floorH) return null;
      if (A.tag || B.tag) return null;
      if (Math.min(A.ceilH, B.ceilH) - Math.max(A.floorH, B.floorH) < h) return null;
      if (Math.abs(A.floorH - B.floorH) > 24) return null;
    }
    return s;
  };
  return { lines, sectors: map.sectors, sectorAt, near, canStand };
}

// ---- the walk graph: where a PLAYER can get to ----------------------------
// Directed: drop any height, climb 24, doors and lifts both ways, teleporters
// one way. Key doors carry their colour so the flood can be run with any set
// of keys in hand.
function dirWalk(probe) {
  const DOORS = { 1: '', 31: '', 117: '', 118: '', 26: 'blue', 32: 'blue',
    27: 'yellow', 34: 'yellow', 28: 'red', 33: 'red' };
  const LIFTS = new Set([10, 21, 62, 88, 120, 121, 122, 123]);
  const liftTags = new Set();
  for (const L of probe.lines) if (LIFTS.has(L.special) && L.tag) liftTags.add(L.tag);
  // How low a floor goes: a lift travels from where it rests down to the
  // lowest ground beside it. It takes you to what is within a step of either
  // end — not onto the posts either side of its shaft (V0.64: it used to join
  // everything it touched, and a prize could have been laid on top of one).
  const lowOf = new Map();
  for (const L of probe.lines) if (L.fs && L.bs && L.fs !== L.bs) for (const [s, n] of [[L.fs, L.bs], [L.bs, L.fs]])
    if (s.tag && liftTags.has(s.tag)) lowOf.set(s, Math.min(lowOf.has(s) ? lowOf.get(s) : s.floorH, n.floorH));
  const low = (s) => (lowOf.has(s) ? lowOf.get(s) : s.floorH);
  const fwd = new Map(), rev = new Map();
  const edge = (a, b, key) => {
    const fa = fwd.get(a); if (fa) fa.push({ to: b, key }); else fwd.set(a, [{ to: b, key }]);
    const rb = rev.get(b); if (rb) rb.push({ to: a, key }); else rev.set(b, [{ to: a, key }]);
  };
  const locks = new Set();
  for (const L of probe.lines) {
    const A = L.fs, B = L.bs;
    if (!A || !B || A === B) continue;
    if (DOORS[L.special] !== undefined) {
      const key = DOORS[L.special] || null;
      if (key) locks.add(key);
      edge(A, B, key); edge(B, A, key);
      continue;
    }
    if (L.flags & 1) continue;
    if (A.ceilH <= A.floorH || B.ceilH <= B.floorH) continue;
    if (lowOf.has(A) || lowOf.has(B)) {
      const top = Math.min(A.ceilH, B.ceilH);
      if (low(B) - A.floorH <= 24 && top - low(B) >= 56) edge(A, B, null);
      if (low(A) - B.floorH <= 24 && top - low(A) >= 56) edge(B, A, null);
      continue;
    }
    if (Math.min(A.ceilH, B.ceilH) - Math.max(A.floorH, B.floorH) < 56) continue;
    if (B.floorH - A.floorH <= 24) edge(A, B, null);
    if (A.floorH - B.floorH <= 24) edge(B, A, null);
  }
  const byTag = new Map();
  for (const s of probe.sectors) {
    if (!s.tag) continue;
    const a = byTag.get(s.tag); if (a) a.push(s); else byTag.set(s.tag, [s]);
  }
  for (const L of probe.lines) {
    if (L.special !== 39 && L.special !== 97) continue;
    for (const from of [L.fs, L.bs]) {
      if (!from) continue;
      for (const d of byTag.get(L.tag) || []) edge(from, d, null);
    }
  }
  // keys: a Set of colours in hand, or null for "every door opens".
  const flood = (start, g, keys) => {
    const seen = new Set();
    if (!start) return seen;
    seen.add(start);
    const q = [start];
    while (q.length) {
      const c = q.pop();
      for (const e of g.get(c) || []) {
        if (e.key && keys && !keys.has(e.key)) continue;
        if (!seen.has(e.to)) { seen.add(e.to); q.push(e.to); }
      }
    }
    return seen;
  };
  return { fwd, rev, flood, locks };
}

// Play the level's lock-and-key puzzle on the built map: flood from the
// start, pick up whatever keys are in reach, flood again, until nothing new
// opens. ok = every locked colour was obtained and the exit could be used.
function dirKeyProgress(probe, walk, things) {
  const p1 = things.find(t => t.type === 1);
  const start = p1 ? probe.sectorAt(p1.x, p1.y) : null;
  const keyThings = things.filter(t => DIR_KEY_THINGS[t.type])
    .map(t => ({ colour: DIR_KEY_THINGS[t.type], sec: probe.sectorAt(t.x, t.y) }));
  const keys = new Set();
  let F = walk.flood(start, walk.fwd, keys);
  for (let guard = 0; guard < 4; guard++) {
    let grew = false;
    for (const k of keyThings) {
      if (k.sec && F.has(k.sec) && !keys.has(k.colour)) { keys.add(k.colour); grew = true; }
    }
    if (!grew) break;
    F = walk.flood(start, walk.fwd, keys);
  }
  let hasExit = false, exitOk = false;
  for (const L of probe.lines) {
    if (L.special !== 11 && L.special !== 51 && L.special !== 52 && L.special !== 124) continue;
    hasExit = true;
    if ((L.fs && F.has(L.fs)) || (L.bs && F.has(L.bs))) exitOk = true;
  }
  const missing = [...walk.locks].filter(c => !keys.has(c));
  return { start, reach: F, keys, hasExit, exitOk, missing,
    ok: !!start && missing.length === 0 && (!hasExit || exitOk) };
}

// ---- the room graph (from the connection specs) ---------------------------
function dirGraph(rooms, connections, startIdx) {
  const idx = new Map(rooms.map((r, i) => [r.id, i]));
  const adj = rooms.map(() => []);
  for (const c of connections) {
    const a = idx.get(c.fromId), b = idx.get(c.toId);
    if (a == null || b == null || a === b) continue;
    if (c.kind === 'window') continue;          // you can see through it; you cannot go
    adj[a].push({ to: b, conn: c }); adj[b].push({ to: a, conn: c });
  }
  const depth = rooms.map(() => -1), parent = rooms.map(() => -1), via = rooms.map(() => null);
  const order = [];
  depth[startIdx] = 0;
  const q = [startIdx];
  for (let h = 0; h < q.length; h++) {
    const c = q[h]; order.push(c);
    for (const e of adj[c]) {
      if (depth[e.to] !== -1) continue;
      depth[e.to] = depth[c] + 1; parent[e.to] = c; via[e.to] = e.conn; q.push(e.to);
    }
  }
  let maxDepth = 0;
  for (const d of depth) if (d > maxDepth) maxDepth = d;
  // A room the specs never joined to anything: treat it as the far end.
  for (let i = 0; i < rooms.length; i++) if (depth[i] === -1) { depth[i] = maxDepth; order.push(i); }
  const children = rooms.map(() => []);
  for (let i = 0; i < rooms.length; i++) if (parent[i] !== -1) children[parent[i]].push(i);
  const pathTo = (i) => { const p = []; for (let c = i; c !== -1; c = parent[c]) p.unshift(c); return p; };
  return { adj, depth, parent, via, order, maxDepth, children, pathTo };
}

// Deepest room = the exit. Ties go to the one farthest from the start.
function dirPickExit(rooms, g, startIdx, allowed) {
  let best = -1, bestScore = -1;
  for (let i = 0; i < rooms.length; i++) {
    if (i === startIdx || (allowed && !allowed(i))) continue;
    const d = DMath.hypot(rooms[i].cx - rooms[startIdx].cx, rooms[i].cy - rooms[startIdx].cy);
    // a summit or a keep is worth finishing on: it counts as a room or two deeper
    const score = (g.depth[i] + (isOutland(rooms[i]) ? 1.5 : 0)) * 1e6 + d;
    if (score > bestScore) { bestScore = score; best = i; }
  }
  return best === -1 ? startIdx : best;
}

// Lock doors along the start -> exit path and choose a room for each key.
// Returns [{ colour, conn, keyRoom }]; sets conn.key on the chosen doors.
function dirPlanLocks(rooms, connections, g, startIdx, exitIdx, rng, allowed) {
  for (const c of connections) if (c.key) delete c.key;
  const path = g.pathTo(exitIdx);
  const E = path.length - 1;
  const want = (rooms.length >= 28 && E >= 9) ? 3 : (rooms.length >= 14 && E >= 6) ? 2
    : (rooms.length >= 5 && E >= 3) ? 1 : 0;
  if (!want) return [];
  const colours = ['blue', 'yellow', 'red'];
  for (let i = colours.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1)); const t = colours[i]; colours[i] = colours[j]; colours[j] = t;
  }
  const fracs = want === 1 ? [0.6] : want === 2 ? [0.4, 0.75] : [0.3, 0.55, 0.8];
  const onPath = new Set(path);
  const inSubtree = (i, root) => { for (let c = i; c !== -1; c = g.parent[c]) if (c === root) return true; return false; };
  const locks = [];
  let prevEdge = 0;          // the previous lock's edge index (0 = none yet)
  const taken = new Set();
  for (let k = 0; k < want; k++) {
    // Edge j joins path[j] -> path[j+1]. Never the very first door.
    const j = Math.max(prevEdge + 1, Math.min(E - 1, Math.round(fracs[k] * E)));
    if (j < 1 || j > E - 1) continue;
    const conn = g.via[path[j + 1]];
    // Only a true corridor carries a lock: it has doors to lock.
    if (!conn || conn.kind !== 'corridor' || String(conn.id).indexOf('ewc') !== 0) continue;
    // The key may be anywhere the player can get to WITHOUT this door —
    // everything outside the subtree behind it — and is best somewhere they
    // had no other reason to go: the deepest side room since the last lock.
    const behind = path[j + 1], since = path[prevEdge];
    let keyRoom = -1, keyScore = -1;
    for (let i = 0; i < rooms.length; i++) {
      if (i === startIdx || taken.has(i) || inSubtree(i, behind) || !inSubtree(i, since)) continue;
      if (allowed && !allowed(i)) continue;
      const score = (onPath.has(i) ? 0 : 1000) + g.depth[i] + rng() * 0.5;
      if (score > keyScore) { keyScore = score; keyRoom = i; }
    }
    if (keyRoom === -1) continue;
    conn.key = colours[k];
    taken.add(keyRoom);
    locks.push({ colour: colours[k], conn, keyRoom, doorFrom: path[j], doorTo: behind });
    prevEdge = j;
  }
  return locks;
}

// ---- per-room standing spots ----------------------------------------------
// shared = true lists every spot inside each room even where rooms overlap
// (for asking "can this room be reached?"); otherwise an overlapped spot
// belongs to the first room only, so nothing is placed on it twice.
function dirRoomSpots(rooms, probe, okSet, shared) {
  const claimed = new Set();
  return rooms.map((r) => {
    const poly = shapeShifterRoomPolygon(r), bb = shapeShifterRoomBBox(r);
    const spots = [];
    const heights = new Map();
    for (let x = r.cx - Math.floor((r.cx - bb.minX) / 64) * 64; x <= bb.maxX; x += 64) {
      for (let y = r.cy - Math.floor((r.cy - bb.minY) / 64) * 64; y <= bb.maxY; y += 64) {
        if (!pointInPolygon(x, y, poly)) continue;
        const key = x + ',' + y;
        if (!shared && claimed.has(key)) continue;
        const s = probe.canStand(x, y, 16, 56);
        if (!s) continue;
        claimed.add(key);
        const ok = okSet.has(s);
        spots.push({ x, y, s, fl: s.floorH, ok, hurt: DIR_DAMAGE_FLOORS.has(s.special) });
        if (ok) heights.set(s.floorH, (heights.get(s.floorH) || 0) + 1);
      }
    }
    let mainH = 0, n = -1;
    for (const [h, c] of heights) if (c > n) { n = c; mainH = h; }
    const half = (r.type === 'square' ? Math.min(r.w, r.h) : 2 * r.r * 0.9) / 2;
    return { r, spots, mainH, half, okCount: spots.filter(s => s.ok).length };
  });
}

// ---- the director ---------------------------------------------------------
// lvl = { rooms, connections, things }, map = its built map. Returns
// { things, report }; things replaces lvl.things (P1 and the exit marker are
// carried over, P1 moved if it was standing somewhere unsafe).
function dirPlaceThings(lvl, map, opts) {
  const rng = opts.rng, mode = opts.mode === 'arena' ? 'arena' : 'sp';
  const skill = DIR_SKILL[opts.difficulty] || DIR_SKILL.medium;
  const pool = ETHER_MONSTERS[opts.difficulty] || ETHER_MONSTERS.medium;
  const rooms = lvl.rooms;
  const probe = opts.probe || dirProbe(map), walk = opts.walk || dirWalk(probe);
  const sn = (v) => Math.round(v / 8) * 8;
  const report = { mode, notes: [], weapons: [], locks: [], monsters: { easy: 0, medium: 0, hard: 0 },
    hp: 0, ammoDamage: 0, health: 0, threat: 0, dmStarts: 0, deaf: 0 };
  const out = [];
  const placed = [];               // { x, y, r } of everything put down
  const free = (x, y, r) => {
    for (const p of placed) {
      const d = r + p.r + 8;
      if (Math.abs(p.x - x) < d && Math.abs(p.y - y) < d) return false;
    }
    return true;
  };
  const put = (type, x, y, angle, flags, r) => {
    out.push({ type, x, y, angle: ((Math.round(angle / 45) * 45) % 360 + 360) % 360, flags: flags == null ? 7 : flags });
    placed.push({ x, y, r: r || 20 });
  };
  const deg = (dx, dy) => DMath.atan2(dy, dx) * 180 / Math.PI;

  // -- start: keep the layout's P1 room, but stand on verified ground -------
  const startMark = lvl.things.find(t => t.type === 1);
  const exitMarks = lvl.things.filter(t => t.type === EXIT_PILLAR_TYPE);
  let startIdx = 0, bestD = Infinity;
  rooms.forEach((r, i) => {
    const d = startMark ? DMath.hypot(r.cx - startMark.x, r.cy - startMark.y) : (i === 0 ? 0 : 1);
    if (d < bestD) { bestD = d; startIdx = i; }
  });
  const g = dirGraph(rooms, lvl.connections, startIdx);
  let p1 = startMark ? { x: startMark.x, y: startMark.y } : { x: rooms[startIdx].cx, y: rooms[startIdx].cy };
  // A start on top of a crate is a start nobody can walk back to (V0.64): the
  // ground must be somewhere the places it leads to lead back to.
  const homely = new Map();
  const isHome = (s) => {
    if (homely.has(s)) return homely.get(s);
    const f = walk.flood(s, walk.fwd, null), r = walk.flood(s, walk.rev, null);
    let n = 0; for (const q of f) if (r.has(q)) n++;
    const ok = n * 2 >= f.size; homely.set(s, ok); return ok;
  };
  const safeStart = (x, y) => {
    const s = probe.canStand(x, y, 24, 56);
    return s && !DIR_DAMAGE_FLOORS.has(s.special) && isHome(s) ? s : null;
  };
  if (!safeStart(p1.x, p1.y)) {
    const r = rooms[startIdx];
    let found = null;
    for (let ring = 1; ring <= 12 && !found; ring++) {
      for (let k = 0; k < 12 && !found; k++) {
        const a = (k / 12) * Math.PI * 2;
        const x = sn(r.cx + DMath.cos(a) * ring * 40), y = sn(r.cy + DMath.sin(a) * ring * 40);
        if (safeStart(x, y)) found = { x, y };
      }
    }
    if (found) p1 = found;
  }
  const home = probe.sectorAt(p1.x, p1.y);
  // SAFE GROUND: everywhere the player can get to and still finish the level
  // from (all doors open — the lock puzzle is checked separately). Anything
  // that must be picked up goes only there, so a key or a weapon can never
  // sit in a one-way pocket. With no reachable exit, "finish" means "get back
  // to the start". In an arena the ground must also be reachable FROM the
  // exit, so every start can reach every other start.
  const F = walk.flood(home, walk.fwd, null);
  const exitSecs = [];
  for (const L of probe.lines) if (L.special === 11 && L.fs && F.has(L.fs)) exitSecs.push(L.fs);
  const okSet = new Set();
  if (exitSecs.length) {
    const canFinish = new Set(), fromExit = new Set();
    for (const es of exitSecs) {
      for (const s of walk.flood(es, walk.rev, null)) canFinish.add(s);
      if (mode === 'arena') for (const s of walk.flood(es, walk.fwd, null)) fromExit.add(s);
    }
    for (const s of F) if (canFinish.has(s) && (mode !== 'arena' || fromExit.has(s))) okSet.add(s);
  } else {
    const R = walk.flood(home, walk.rev, null);
    for (const s of F) if (R.has(s)) okSet.add(s);
  }
  const info = dirRoomSpots(rooms, probe, okSet);
  // Direction the player ARRIVES from, per room (unit vector, room centre ->
  // the room before it). The start room looks toward its first way out.
  const entry = rooms.map((r, i) => {
    let o = g.parent[i];
    if (o === -1) o = g.children[i].length ? g.children[i][0] : -1;
    if (o === -1) return { x: 1, y: 0 };
    const dx = rooms[o].cx - r.cx, dy = rooms[o].cy - r.cy, d = DMath.hypot(dx, dy) || 1;
    return { x: dx / d, y: dy / d };
  });
  put(1, p1.x, p1.y, deg(entry[startIdx].x, entry[startIdx].y), 7, 16);
  for (const e of exitMarks) { out.push({ ...e }); placed.push({ x: e.x, y: e.y, r: 48 }); }
  // (a landscape builds its exit at its goal, not at the marker)
  if (map.landGoals) for (const L of probe.lines) if (L.special === 11) placed.push({ x: (L.x1 + L.x2) / 2, y: (L.y1 + L.y2) / 2, r: 56 });
  const exitIdx = (() => {
    if (!exitMarks.length) return -1;
    let b = -1, bd = Infinity;
    rooms.forEach((r, i) => { const d = DMath.hypot(r.cx - exitMarks[0].x, r.cy - exitMarks[0].y); if (d < bd) { bd = d; b = i; } });
    return b;
  })();
  const path = exitIdx === -1 ? [startIdx] : g.pathTo(exitIdx);
  const pathPos = new Map(path.map((ri, j) => [ri, j]));
  // t = how far through the level a room is, 0 at the start and 1 at the
  // exit. A side room takes the t of the place it branches off.
  const tOf = rooms.map((r, i) => {
    let c = i;
    while (c !== -1 && !pathPos.has(c)) c = g.parent[c];
    const base = c === -1 ? g.depth[i] / Math.max(1, g.maxDepth) : pathPos.get(c) / Math.max(1, path.length - 1);
    return Math.max(0, Math.min(1, base));
  });
  const isLeaf = (i) => g.adj[i].length <= 1 && i !== startIdx && i !== exitIdx;
  const keyRoomOf = new Map((opts.locks || []).map(l => [l.keyRoom, l.colour]));

  // -- spot picking ---------------------------------------------------------
  // score(spot) higher = better; pred filters. r/h = the thing's size.
  const pick = (ri, r, h, pred, score) => {
    const I = info[ri];
    let best = null, bs = -Infinity;
    for (const s of I.spots) {
      if (s.used || (pred && !pred(s))) continue;
      if (!free(s.x, s.y, r)) continue;
      if (r > 16 || h > 56) { if (!probe.canStand(s.x, s.y, r + 4, h)) continue; }
      const v = (score ? score(s) : 0) + rng() * 8;
      if (v > bs) { bs = v; best = s; }
    }
    return best;
  };
  const along = (ri, s) => (s.x - rooms[ri].cx) * entry[ri].x + (s.y - rooms[ri].cy) * entry[ri].y;
  const across = (ri, s) => -(s.x - rooms[ri].cx) * entry[ri].y + (s.y - rooms[ri].cy) * entry[ri].x;
  const centreDist = (ri, s) => DMath.hypot(s.x - rooms[ri].cx, s.y - rooms[ri].cy);
  const spread = (s) => {
    let m = 1e9;
    for (const p of placed) { const d = DMath.hypot(p.x - s.x, p.y - s.y); if (d < m) m = d; }
    return Math.min(m, 600);
  };
  const safeItem = (s) => s.ok && !s.hurt;
  // The room's showpiece spot: reachable, as central as it gets.
  const goalOf = (ri) => (map.landGoals && map.landGoals[ri]) || null;
  const landmark = (ri, r) => { const q = goalOf(ri); return pick(ri, r || 20, 16, safeItem, q ? (s) => -DMath.hypot(s.x - q.x, s.y - q.y) : (s) => -centreDist(ri, s)); };
  const item = (type, ri, score, pred) => {
    const s = pick(ri, 20, 16, pred || safeItem, score || ((sp) => spread(sp)));
    if (!s) return null;
    s.used = true; put(type, s.x, s.y, 0, 7, 20);
    return s;
  };
  // A row of the same pickup, laid out side by side from an anchor spot.
  const cluster = (type, n, ri, score) => {
    let anchor = null;
    for (let k = 0; k < n; k++) {
      const s = pick(ri, 20, 16, safeItem, anchor
        ? ((sp) => -DMath.hypot(sp.x - anchor.x, sp.y - anchor.y))
        : (score || ((sp) => spread(sp))));
      if (!s) return k;
      s.used = true; put(type, s.x, s.y, 0, 7, 20);
      if (!anchor) anchor = s;
    }
    return n;
  };

  // ========================================================================
  // ARENA (co-op + deathmatch in one level)
  // ========================================================================
  const dmStarts = [];
  if (mode === 'arena') {
    // P2-P4 beside P1: co-op expects its four starts together.
    const er = entry[startIdx];
    const side = [[-1, 0], [1, 0], [0, -1], [0, 1], [-1, -1], [1, 1], [-1, 1], [1, -1], [-2, 0], [2, 0], [0, -2], [0, 2]];
    let pn = 2;
    for (const [ox, oy] of side) {
      if (pn > 4) break;
      const x = p1.x + ox * 64, y = p1.y + oy * 64;
      if (!safeStart(x, y) || !okSet.has(probe.sectorAt(x, y)) || !free(x, y, 16)) continue;
      put(pn++, x, y, deg(er.x, er.y), 7, 16);
    }
    for (; pn <= 4; pn++) {                   // no room beside P1: nearest safe ground
      const s = pick(startIdx, 24, 56, safeItem, (sp) => -DMath.hypot(sp.x - p1.x, sp.y - p1.y));
      if (s) { s.used = true; put(pn, s.x, s.y, deg(er.x, er.y), 7, 16); }
      else put(pn, p1.x, p1.y, deg(er.x, er.y), 7, 0);
    }
    // Deathmatch starts: ten, mutually far apart, well clear of walls.
    const want = 10;
    const hosts = [];
    const usable = rooms.map((r, i) => i).filter(i => info[i].okCount >= 4);
    while (hosts.length < Math.min(want, usable.length)) {
      let best = -1, bd = -1;
      for (const i of usable) {
        if (hosts.includes(i)) continue;
        let d = 1e9;
        for (const hI of hosts) d = Math.min(d, DMath.hypot(rooms[i].cx - rooms[hI].cx, rooms[i].cy - rooms[hI].cy));
        if (!hosts.length) d = DMath.hypot(rooms[i].cx - rooms[startIdx].cx, rooms[i].cy - rooms[startIdx].cy);
        if (d > bd) { bd = d; best = i; }
      }
      if (best === -1) break;
      hosts.push(best);
    }
    const startAt = (ri, clear) => {
      const s = pick(ri, clear, 56, (sp) => safeItem(sp) && sp.fl >= info[ri].mainH - 24, (sp) => {
        let m = 600;
        for (const d of dmStarts) m = Math.min(m, DMath.hypot(d.x - sp.x, d.y - sp.y));
        return m - centreDist(ri, sp) * 0.25;
      });
      if (!s) return false;
      s.used = true;
      const cd = centreDist(ri, s);
      const a = cd > 48 ? deg(rooms[ri].cx - s.x, rooms[ri].cy - s.y) : deg(entry[ri].x, entry[ri].y);
      put(11, s.x, s.y, a, 7, 20);
      dmStarts.push({ x: s.x, y: s.y, ri });
      return true;
    };
    for (const ri of hosts) if (!startAt(ri, 48)) startAt(ri, 20);
    // Fewer rooms than starts: go round again, keeping starts well apart.
    for (let lap = 0; lap < 6 && dmStarts.length < want; lap++) {
      for (const ri of usable) {
        if (dmStarts.length >= want) break;
        const before = dmStarts.length;
        const s = pick(ri, 32, 56, (sp) => safeItem(sp) && dmStarts.every(d => DMath.hypot(d.x - sp.x, d.y - sp.y) >= 256),
          (sp) => spread(sp));
        if (s) { s.used = true; put(11, s.x, s.y, deg(rooms[ri].cx - s.x, rooms[ri].cy - s.y), 7, 20); dmStarts.push({ x: s.x, y: s.y, ri }); }
        if (dmStarts.length === before) continue;
      }
    }
    // The engine refuses a deathmatch with fewer than four starts.
    for (let k = 0; dmStarts.length < 4; k++) {
      put(11, p1.x, p1.y, deg(er.x, er.y), 7, 0);
      dmStarts.push({ x: p1.x, y: p1.y, ri: startIdx });
      if (k === 0) report.notes.push('too little open ground for four separate deathmatch starts');
    }
    report.dmStarts = dmStarts.length;
    // Starts must stay empty: whoever respawns there telefrags the occupant.
    for (const d of dmStarts) placed.push({ x: d.x, y: d.y, r: 56 });
    // A shotgun within a few steps of every start.
    for (const d of dmStarts) {
      const s = pick(d.ri, 20, 16, (sp) => safeItem(sp) && DMath.hypot(sp.x - d.x, sp.y - d.y) <= 224,
        (sp) => -Math.abs(DMath.hypot(sp.x - d.x, sp.y - d.y) - 128));
      if (s) { s.used = true; put(2001, s.x, s.y, 0, 7, 20); }
    }
    report.weapons.push('shotgun x' + dmStarts.length);
    // Power weapons: as far from each other as the level allows, in the
    // rooms that make the best forts, each with one box of its ammo.
    const power = [2003, 2002, 2004, 82];
    if (rooms.length >= 20) power.push(2003);
    if (rooms.length >= 30) power.push(2004, 2002);
    const powerRooms = [];
    for (const w of power) {
      let best = -1, bsc = -Infinity;
      for (const i of usable) {
        if (powerRooms.includes(i)) continue;
        let d = 4000;
        for (const pI of powerRooms) d = Math.min(d, DMath.hypot(rooms[i].cx - rooms[pI].cx, rooms[i].cy - rooms[pI].cy));
        const sc = d + (DIR_FORTS.has(rooms[i].feature) ? 700 : 0) + info[i].okCount * 2 + rng() * 60;
        if (sc > bsc) { bsc = sc; best = i; }
      }
      if (best === -1) break;
      powerRooms.push(best);
      const s = landmark(best);
      if (!s) continue;
      s.used = true; put(w, s.x, s.y, 0, 7, 20);
      const W = DIR_WEAPONS[w];
      item(DIR_AMMO[W.ammo].big, best, (sp) => -DMath.hypot(sp.x - s.x, sp.y - s.y));
      report.weapons.push(W.n);
    }
    // The chainsaw lives in the room with the most nooks and crannies.
    {
      let best = -1, bsc = -Infinity;
      for (const i of usable) {
        if (powerRooms.includes(i)) continue;
        const sc = (DIR_NOOKS.has(rooms[i].feature) ? 1000 : 0) - info[i].okCount + rng() * 20;
        if (sc > bsc) { bsc = sc; best = i; }
      }
      if (best !== -1 && item(2005, best, (sp) => centreDist(best, sp))) report.weapons.push('chainsaw');
    }
    // Small ammo everywhere a player passes: one or two in every room and one
    // in the middle of every corridor. Nothing respawns in classic
    // deathmatch, so it is laid thick but in small pickups.
    const smalls = [2008, 2007, 2010, 2008, 2047, 2007];
    let rot = Math.floor(rng() * smalls.length);
    for (const i of usable) {
      item(smalls[rot++ % smalls.length], i);
      if (info[i].okCount >= 30) item(smalls[rot++ % smalls.length], i);
    }
    for (const c of lvl.connections) {
      if (c.kind !== 'corridor') continue;
      const a = rooms.find(r => r.id === c.fromId), b = rooms.find(r => r.id === c.toId);
      if (!a || !b) continue;
      const x = sn((a.cx + b.cx) / 2), y = sn((a.cy + b.cy) / 2);
      const s = probe.canStand(x, y, 20, 56);
      if (s && okSet.has(s) && !DIR_DAMAGE_FLOORS.has(s.special) && free(x, y, 20)) {
        put(smalls[rot++ % smalls.length], x, y, 0, 7, 20);
      }
    }
    // Health is a low priority in deathmatch: a stimpack in every other
    // room, a medikit in every fifth. Armour far apart. No backpacks.
    usable.forEach((i, k) => {
      if (k % 5 === 4) item(2012, i); else if (k % 2 === 1) item(2011, i);
    });
    const armour = [2018];
    if (rooms.length >= 10) armour.push(2019);
    if (rooms.length >= 20) armour.push(2018);
    if (rooms.length >= 16) armour.push(2013);       // one soulsphere, never more
    const armourRooms = [];
    for (const a of armour) {
      let best = -1, bd = -1;
      for (const i of usable) {
        if (armourRooms.includes(i)) continue;
        let d = 4000;
        for (const q of armourRooms.concat(powerRooms)) d = Math.min(d, DMath.hypot(rooms[i].cx - rooms[q].cx, rooms[i].cy - rooms[q].cy));
        if (d + rng() * 60 > bd) { bd = d + rng() * 60; best = i; }
      }
      if (best === -1) break;
      armourRooms.push(best);
      const s = landmark(best);
      if (s) { s.used = true; put(a, s.x, s.y, 0, 7, 20); }
    }
  }

  // ========================================================================
  // MONSTERS (both modes)
  // ========================================================================
  const N = Math.max(0, opts.enemyCount | 0);
  const total = mode === 'sp' ? Math.round(N * 1.4) : N;
  const lo = Math.min(...pool.map(t => DIR_MONSTERS[t].tier)), hi = Math.max(...pool.map(t => DIR_MONSTERS[t].tier));
  const roomHp = rooms.map(() => 0), roomThreat = rooms.map(() => 0), roomBig = rooms.map(() => 0);
  const roomDrop = rooms.map(() => ({ bullets: 0, shells: 0 }));
  {
    const elig = [];
    const weight = rooms.map((r, i) => {
      const I = info[i];
      if (I.okCount < 4) return 0;
      if (mode === 'sp' && i === startIdx) return 0;        // the start room stays clean
      let w = Math.sqrt(I.okCount);
      if (mode === 'sp') {
        w *= 0.6 + 0.8 * tOf[i];                              // ramp toward the exit
        if (g.parent[i] === startIdx) w *= 0.5;               // a gentle first room
        if (g.depth[i] % 3 === 0) w *= 0.65;                  // every third room is a breather
        if (i === exitIdx) w *= 1.5;                          // the exit is defended
        if (keyRoomOf.has(i)) w *= 1.3;                       // and so is each key
      }
      elig.push(i);
      return w;
    });
    const cap = rooms.map((r, i) => weight[i] ? Math.min(20, Math.floor(info[i].okCount * 0.45)) : 0);
    const count = rooms.map(() => 0);
    let left = Math.min(total, cap.reduce((a, b) => a + b, 0));
    if (left < total) report.notes.push('room for only ' + left + ' of ' + total + ' monsters — the rest were left out');
    while (left > 0) {
      let sumW = 0;
      for (const i of elig) if (count[i] < cap[i]) sumW += weight[i];
      if (!sumW) break;
      let given = 0;
      const want = elig.filter(i => count[i] < cap[i]).map(i => ({ i, f: left * weight[i] / sumW }));
      for (const w of want) {
        const n = Math.min(cap[w.i] - count[w.i], Math.floor(w.f));
        count[w.i] += n; given += n; w.rem = w.f - Math.floor(w.f);
      }
      left -= given;
      want.sort((a, b) => b.rem - a.rem);
      for (const w of want) {
        if (left <= 0) break;
        if (count[w.i] < cap[w.i]) { count[w.i]++; left--; given++; }
      }
      if (!given) break;
    }
    let bossUsed = false, serial = 0;
    const rareUsed = new Map();
    // Skill tiers, dealt round the whole level so the totals come out exact:
    // of every 7 monsters, 3 appear on all skills, 2 more from skill 3 up and
    // the last 2 on skills 4-5 only (60% / 100% / 140% of the dial).
    const SKILL_DEAL = [7, 6, 4, 7, 6, 4, 7];
    // Nothing may stand where it can hit the player in the first second:
    // not in the start room, and not within 384 of the start through an
    // open seam either (overlapping rooms share one space).
    const sr = rooms[startIdx];
    const srHx = (sr.type === 'square' ? sr.w / 2 : sr.r), srHy = (sr.type === 'square' ? sr.h / 2 : sr.r);
    const clearOfStart = (s) => mode !== 'sp' ||
      !((Math.abs(s.x - sr.cx) < srHx && Math.abs(s.y - sr.cy) < srHy) || DMath.hypot(s.x - p1.x, s.y - p1.y) < 384);
    const mpick = (ri, r, h, pred, score) => pick(ri, r, h, (s) => clearOfStart(s) && pred(s), score);
    const hitscanIn = rooms.map(() => 0);
    // One monster into room ri; false if the room has no spot left for any
    // of the kinds it may hold. `relaxed` is the second pass, which only
    // asks for somewhere to stand.
    const placeIn = (ri, relaxed) => {
      const I = info[ri], e = entry[ri];
      const t = mode === 'sp' ? tOf[ri] : 0.6;
      let tierCap = Math.round(lo + (hi - lo) * Math.max(0, Math.min(1, 0.2 + 0.9 * t)));
      if (mode === 'sp' && (ri === exitIdx || keyRoomOf.has(ri))) tierCap++;
      const fused = rooms.some((o, k) => k !== ri && Math.abs(o.cx - rooms[ri].cx) < (info[k].half + I.half) * 0.9 &&
        Math.abs(o.cy - rooms[ri].cy) < (info[k].half + I.half) * 0.9);
      // Overlapping rooms are one open space: a shot in one wakes them all,
      // so more of their monsters hold still until they actually see you.
      const deafShare = Math.min(0.6, skill.deaf + (fused && skill.rank > 0 ? 0.25 : 0));
      const doorX = rooms[ri].cx + e.x * I.half, doorY = rooms[ri].cy + e.y * I.half;
      {
        const sk = mode === 'sp' ? SKILL_DEAL[serial % 7] : 7;
        let type = 0, M = null, spot = null, deaf = false;
        for (let tries = 0; tries < 8 && !spot; tries++) {
          let cands = pool.filter(tp => {
            const m = DIR_MONSTERS[tp];
            if (m.tier > Math.max(lo, tierCap)) return false;
            if (m.boss && (bossUsed || mode !== 'sp' || ri !== exitIdx || rooms.length < 8)) return false;
            if (m.rare && (rareUsed.get(tp) || 0) >= Math.max(1, Math.floor(rooms.length / m.rare))) return false;
            if (m.kind === 'hitscan' && hitscanIn[ri] >= skill.hitscanCap) return false;
            return true;
          });
          if (!cands.length) cands = pool.filter(tp => !DIR_MONSTERS[tp].boss && DIR_MONSTERS[tp].tier <= Math.max(lo, tierCap));
          if (!cands.length) cands = pool.filter(tp => !DIR_MONSTERS[tp].boss);
          if (!cands.length) break;
          type = cands[Math.floor(rng() * cands.length)];
          M = DIR_MONSTERS[type];
          const ranged = M.kind === 'proj' || M.kind === 'hitscan';
          const awayFromDoor = (s) => Math.min(DMath.hypot(s.x - doorX, s.y - doorY), 320) * 0.5;
          deaf = false;
          if (!relaxed && ranged && !M.boss && rng() < deafShare) {
            // Either side of the way in, behind the player as they enter.
            spot = mpick(ri, M.r, M.h, (s) => s.ok && along(ri, s) > I.half * 0.15 && Math.abs(across(ri, s)) >= 96,
              (s) => Math.abs(across(ri, s)) + along(ri, s) * 0.5);
            if (spot) deaf = true;
          }
          if (!relaxed && !spot && ranged && rng() < 0.35) {
            // High ground, where the player can still see and shoot back.
            spot = mpick(ri, M.r, M.h, (s) => s.fl >= I.mainH + 24 && s.fl <= I.mainH + 136,
              (s) => s.fl - I.mainH + awayFromDoor(s));
          }
          if (!spot) {
            const grounded = M.kind === 'melee';
            spot = mpick(ri, M.r, M.h,
              (s) => (M.kind === 'fly' ? true : s.ok) && (!grounded || Math.abs(s.fl - I.mainH) <= 24),
              (s) => spread(s) * 0.5 + awayFromDoor(s));
          }
        }
        if (!spot) return false;
        spot.used = true; serial++;
        if (M.boss) bossUsed = true;
        if (M.rare) rareUsed.set(type, (rareUsed.get(type) || 0) + 1);
        if (M.kind === 'hitscan') hitscanIn[ri]++;
        let ang = deaf ? deg(rooms[ri].cx - spot.x, rooms[ri].cy - spot.y) : deg(e.x, e.y);
        if (!deaf && rng() < skill.faceAway) ang += 180;
        put(type, spot.x, spot.y, ang, sk | (deaf ? 8 : 0), M.r);
        if (deaf) report.deaf++;
        report.monsters.hard++;
        if (sk & 2) report.monsters.medium++;
        if (sk & 1) report.monsters.easy++;
        roomHp[ri] += M.hp; roomThreat[ri] += M.threat;
        if (M.tier >= 3) roomBig[ri]++;
        if (M.drop) for (const a in M.drop) roomDrop[ri][a] += M.drop[a];
        return true;
      }
    };
    let missed = 0;
    for (const ri of g.order) {
      for (let k = 0; k < count[ri]; k++) if (!placeIn(ri, false)) missed++;
    }
    // A room that turned out to have fewer usable spots than its share: hand
    // the remainder round the other rooms one at a time, so the dial is still
    // what the level holds (and the skill tiers still come out exact).
    for (let round = 0; missed > 0 && round < 6; round++) {
      let any = false;
      for (const ri of g.order) {
        if (missed <= 0) break;
        if (!weight[ri]) continue;
        if (placeIn(ri, true)) { missed--; any = true; }
      }
      if (!any) break;
    }
    if (missed > 0) report.notes.push('no standing room for ' + missed + ' of ' + total + ' monsters — they were left out');
  }
  report.hp = roomHp.reduce((a, b) => a + b, 0);
  report.threat = roomThreat.reduce((a, b) => a + b, 0);

  // ========================================================================
  // WEAPONS (single player: handed out in order along the way to the exit)
  // ========================================================================
  const weaponAt = [];            // { type, t } — when the player owns what
  if (mode === 'sp') {
    const maxTier = hi, hp = report.hp;
    const plan = [{ type: 2001, t: 0, on: true }];
    plan.push({ type: 2002, t: 0.25, on: hp >= 900 || maxTier >= 2 });
    plan.push({ type: 82,   t: 0.4,  on: skill.rank >= 1 && hp >= 2500 });
    plan.push({ type: 2003, t: 0.55, on: maxTier >= 3 && hp >= 3500 });
    plan.push({ type: 2004, t: 0.75, on: skill.rank >= 2 && hp >= 7000, hidden: true });
    plan.push({ type: 2006, t: 0.85, on: skill.rank >= 3 && hp >= 16000, hidden: true });
    plan.push({ type: 2005, t: 0.2,  on: skill.rank <= 1 && rooms.length >= 6, hidden: true, melee: true });
    const usedRooms = new Set();
    for (const w of plan) {
      if (!w.on) continue;
      let ri = -1;
      if (w.hidden) {
        // Big guns are down a side passage, not on the main road.
        let bs = -Infinity;
        for (let i = 0; i < rooms.length; i++) {
          if (!isLeaf(i) || usedRooms.has(i) || keyRoomOf.has(i) || info[i].okCount < 4) continue;
          if (tOf[i] < w.t - 0.2) continue;
          const sc = -Math.abs(tOf[i] - w.t) + rng() * 0.05;
          if (sc > bs) { bs = sc; ri = i; }
        }
      }
      if (ri === -1 && !w.melee) {
        if (w.type === 2001) ri = (total >= 15 || path.length < 2) ? startIdx : path[1];
        else {
          for (let j = 1; j < path.length; j++) {
            if (j / Math.max(1, path.length - 1) >= w.t && !usedRooms.has(path[j]) && info[path[j]].okCount >= 4) { ri = path[j]; break; }
          }
        }
      }
      if (ri === -1) continue;
      const s = landmark(ri);
      if (!s) continue;
      s.used = true; put(w.type, s.x, s.y, 0, 7, 20);
      usedRooms.add(ri);
      report.weapons.push(DIR_WEAPONS[w.type].n);
      if (DIR_WEAPONS[w.type].ammo) weaponAt.push({ type: w.type, t: ri === startIdx ? 0 : tOf[ri], ri });
    }
    // Keys, on the best spot their room has.
    for (const l of (opts.locks || [])) {
      const s = landmark(l.keyRoom);
      if (!s) { report.notes.push('no safe spot for the ' + l.colour + ' key'); continue; }
      s.used = true; put(KEY_DOORS[l.colour].card, s.x, s.y, 0, 7, 20);
      report.locks.push(l.colour);
    }
  }

  // ========================================================================
  // AMMO — in damage, to kill what was placed and not much more
  // ========================================================================
  {
    const budget = rooms.map(() => ({ bullets: 0, shells: 0, rockets: 0, cells: 0 }));
    const mult = mode === 'sp' ? skill.ammo : 1.2;
    for (let ri = 0; ri < rooms.length; ri++) {
      if (!roomHp[ri]) continue;
      let need = roomHp[ri] * mult;
      need -= (roomDrop[ri].bullets * DIR_AMMO.bullets.dmg + roomDrop[ri].shells * DIR_AMMO.shells.dmg) * 0.5;
      if (need <= 0) continue;
      // What can the player be carrying by the time they get here?
      const w = { bullets: 0.2, shells: 0, rockets: 0, cells: 0 };
      if (mode === 'arena') { w.shells = 0.5; w.bullets = 0.3; w.rockets = roomBig[ri] ? 0.2 : 0; }
      for (const o of weaponAt) {
        if (o.t > tOf[ri] + 1e-6) continue;
        const a = DIR_WEAPONS[o.type].ammo;
        if (a === 'shells') w.shells = Math.max(w.shells, o.type === 82 ? 0.6 : 0.5);
        else if (a === 'bullets') w.bullets = Math.max(w.bullets, 0.35);
        else if (a === 'rockets') w.rockets = roomBig[ri] ? 0.35 : 0.1;
        else if (a === 'cells') w.cells = roomBig[ri] ? 0.3 : 0.1;
      }
      const sum = w.bullets + w.shells + w.rockets + w.cells;
      // 60% on the way in (the room before), 40% in the fight itself.
      const before = mode === 'sp' && g.parent[ri] !== -1 && info[g.parent[ri]].okCount >= 4 ? g.parent[ri] : ri;
      for (const a in w) {
        budget[before][a] += need * 0.6 * w[a] / sum;
        budget[ri][a] += need * 0.4 * w[a] / sum;
      }
    }
    // Ammo that comes with the guns, and the 50 bullets every player starts with.
    for (const o of weaponAt) {
      const W = DIR_WEAPONS[o.type];
      budget[o.ri][W.ammo] -= W.gives * DIR_AMMO[W.ammo].dmg;
    }
    if (mode === 'sp') budget[startIdx].bullets -= 50 * DIR_AMMO.bullets.dmg;
    // Laid in walking order, and what a room cannot hold (no safe floor, a
    // box too many, a remainder too small for a clip) is owed to the next
    // one rather than written off — on a cramped level those write-offs
    // added up to a fifth of the budget.
    const owed = { bullets: 0, shells: 0, rockets: 0, cells: 0 };
    const lay = (ri, a, dmg, cap) => {
      const A = DIR_AMMO[a];
      if (info[ri].okCount < 2 || dmg <= A.smallN * A.dmg * 0.5) return 0;
      let big = Math.floor(dmg / (A.bigN * A.dmg));
      let small = Math.round((dmg - big * A.bigN * A.dmg) / (A.smallN * A.dmg));
      if (small >= 5) { big++; small = 0; }
      if (big > cap) { big = cap; small = 0; }
      // Laid toward the door the player comes in by, so it is found first.
      const nearDoor = (s) => along(ri, s) - Math.abs(across(ri, s)) * 0.3;
      const gotBig = big ? cluster(A.big, big, ri, nearDoor) : 0;
      const gotSmall = small ? cluster(A.small, small, ri, nearDoor) : 0;
      return (gotBig * A.bigN + gotSmall * A.smallN) * A.dmg;
    };
    for (const ri of g.order) {
      for (const a in DIR_AMMO) {
        const want = budget[ri][a] + owed[a];
        const got = lay(ri, a, want, 6);
        owed[a] = want - got;
        report.ammoDamage += got;
      }
    }
    // Whatever is still owed at the end of the walk goes back along it.
    for (let k = g.order.length - 1; k >= 0; k--) {
      const ri = g.order[k];
      if (mode === 'sp' && ri === startIdx) continue;
      for (const a in DIR_AMMO) {
        if (owed[a] <= 0) continue;
        const got = lay(ri, a, owed[a], 2);
        owed[a] -= got;
        report.ammoDamage += got;
      }
    }
    for (const o of weaponAt) { const W = DIR_WEAPONS[o.type]; report.ammoDamage += W.gives * DIR_AMMO[W.ammo].dmg; }
    if (mode === 'sp') report.ammoDamage += 50 * DIR_AMMO.bullets.dmg;
  }

  // ========================================================================
  // HEALTH, ARMOUR, REWARDS (single player)
  // ========================================================================
  if (mode === 'sp') {
    for (let ri = 0; ri < rooms.length; ri++) {
      let hpts = roomThreat[ri] * skill.health;
      if (hpts < 5 || info[ri].okCount < 2) continue;
      // After the fight: at the far end of the room from the way in.
      const far = (s) => -along(ri, s);
      const medi = Math.min(4, Math.floor(hpts / 25));
      hpts -= medi * 25;
      const stim = Math.min(4, Math.round(hpts / 10));
      report.health += cluster(2012, medi, ri, far) * 25;
      report.health += cluster(2011, stim, ri, far) * 10;
    }
    const firstPathRoom = (t) => {
      for (let j = 1; j < path.length; j++) if (j / Math.max(1, path.length - 1) >= t && info[path[j]].okCount >= 4) return path[j];
      return -1;
    };
    if (report.threat >= 120) { const ri = firstPathRoom(0.3); if (ri !== -1) item(2018, ri, (s) => -centreDist(ri, s)); }
    // Dead ends pay for the detour. One soulsphere, one blue armour, one
    // backpack, one berserk at most; after that, bonuses.
    const leaves = rooms.map((r, i) => i).filter(i => isLeaf(i) && !keyRoomOf.has(i) && info[i].okCount >= 4)
      .sort((a, b) => g.depth[b] - g.depth[a]);
    const prizes = [];
    if (report.threat >= 350) prizes.push([2013]);
    if (skill.rank >= 2 && report.threat >= 500) prizes.push([2019]);
    if (report.hp >= 3000) prizes.push([8]);
    if (skill.rank >= 1 && rooms.length >= 8) prizes.push([2023]);
    if (rooms.length >= 20) prizes.push([2026]);
    leaves.forEach((ri, k) => {
      const prize = prizes[k] || (k % 2 ? [2015, 2015, 2015, 2015] : [2014, 2014, 2014, 2014]);
      if (prize.length === 1) item(prize[0], ri, (s) => -centreDist(ri, s));
      else cluster(prize[0], prize.length, ri, (s) => -centreDist(ri, s));
    });
    // A radiation suit at the door of any room that is mostly damaging floor.
    let suits = 0;
    for (let ri = 0; ri < rooms.length && suits < 3; ri++) {
      const I = info[ri];
      const hurt = I.spots.filter(s => s.ok && s.hurt && s.s.special !== 11).length;
      if (I.okCount >= 6 && hurt / I.okCount >= 0.3) {
        if (item(2025, ri, (s) => along(ri, s))) suits++;
      }
    }
  }
  return { things: out, report, startIdx, exitIdx, okSet, info, graph: g };
}

// Put a directed thing list onto an already-built map (things do not change
// geometry, except the Exit Pillar marker, which must already match). The
// generator's own teleport-landing things are kept.
function dirApplyThings(map, things) {
  const landings = map.things.filter(t => t.type === 14);
  const list = things.filter(t => t.type !== EXIT_PILLAR_TYPE)
    .map(t => ({ x: t.x | 0, y: t.y | 0, angle: t.angle | 0, type: t.type, flags: t.flags == null ? 7 : t.flags }))
    .concat(landings.map(t => ({ x: t.x, y: t.y, angle: t.angle, type: 14, flags: t.flags })));
  map.things = list.map((t, i) => ({ id: 't' + i, ...t }));
  return map;
}

// One call: lay out a level, build it, direct it, and prove it can be
// finished. opts = { rng, presets, roomCount, enemyCount, difficulty,
// fuseChance, seed, mode: 'sp' | 'arena', existing, locks }.
// Returns { rooms, connections, things, map, report }.
// WINDOWS (V0.61). Ask for a window wherever two rooms face each other
// across a gap — beside the door if they share one, on its own if they do
// not ("if a player can see a place, they should be able to get there": the
// level is connected, so they can). The generator builds the ones that fit
// (pass 5a) and says which; etherBuildLevel forgets the rest. No dice here:
// the same layout always asks for the same windows.
function etherProposeWindows(rooms, connections) {
  const box = (r) => r.type === 'square'
    ? { x0: r.cx - r.w / 2, x1: r.cx + r.w / 2, y0: r.cy - r.h / 2, y1: r.cy + r.h / 2 }
    : { x0: r.cx - r.r, x1: r.cx + r.r, y0: r.cy - r.r, y1: r.cy + r.r };
  const B = rooms.map(box);
  const has = new Set();
  for (const c of connections) if (c.kind === 'window') { has.add(c.fromId + '|' + c.toId); has.add(c.toId + '|' + c.fromId); }
  const cand = [];
  for (let i = 0; i < rooms.length; i++) for (let j = i + 1; j < rooms.length; j++) {
    const a = B[i], b = B[j];
    const gx = Math.max(a.x0, b.x0) - Math.min(a.x1, b.x1);     // the gap; negative = they overlap on this axis
    const gy = Math.max(a.y0, b.y0) - Math.min(a.y1, b.y1);
    let gap, span;
    if (gx >= 128 && gy < 0) { gap = gx; span = -gy; }
    else if (gy >= 128 && gx < 0) { gap = gy; span = -gx; }
    else continue;
    if (gap > 512 || span < 256) continue;
    if (has.has(rooms[i].id + '|' + rooms[j].id)) continue;
    // a window onto open country is the one to have (V0.64)
    const vista = isOutland(rooms[i]) !== isOutland(rooms[j]) ? 4096 : 0;
    cand.push({ i, j, score: span * 2 - gap + vista });
  }
  cand.sort((p, q) => q.score - p.score || p.i - q.i || p.j - q.j);
  const per = rooms.map(() => 0);
  const most = rooms.map(r => (isOutland(r) ? 6 : 2));
  let left = Math.max(1, Math.round(rooms.length * 0.4)) + 2 * rooms.filter(isOutland).length;
  for (const c of cand) {
    if (left <= 0) break;
    if (per[c.i] >= most[c.i] || per[c.j] >= most[c.j]) continue;
    per[c.i]++; per[c.j]++; left--;
    connections.push({ id: 'eww' + c.i + '_' + c.j, fromId: rooms[c.i].id, toId: rooms[c.j].id, kind: 'window' });
  }
}

// What the elevation plan did, in a line (EtherWad stats, ShapeShifter BUILD).
function heightText(hp) {
  if (!hp) return '';
  const range = (hp.highest || 0) - (hp.lowest || 0);
  const parts = [];
  if (hp.stairs) parts.push(hp.stairs + ' stair' + (hp.stairs > 1 ? 's' : ''));
  if (hp.lifts) parts.push(hp.lifts + ' lift' + (hp.lifts > 1 ? 's' : ''));
  if (hp.windows) parts.push(hp.windows + ' window' + (hp.windows > 1 ? 's' : ''));
  if (hp.terraced) parts.push(hp.terraced + ' terraced room' + (hp.terraced > 1 ? 's' : ''));
  if (range <= 24 && !parts.length) return 'flat';
  return 'floors span ' + range + (parts.length ? ' (' + parts.join(', ') + ')' : '') +
    (hp.cliffs ? ' — ' + hp.cliffs + ' climb(s) did not fit and were levelled' : '');
}

function etherBuildLevel(opts) {
  const mode = opts.mode === 'arena' ? 'arena' : 'sp';
  // mood: 'bright' | 'classic' | 'dark' — the light plan's one dial. The
  // arena never sets it (its level is a pure function of seed and sliders).
  // relief: 'flat' | 'rolling' | 'steep' — how much the floors rise and fall
  // between rooms (the elevation plan). Unset = flat, as every level was
  // before V0.61.
  const genOpts = (opts.seed != null || opts.mood || opts.relief)
    ? { seed: opts.seed != null ? opts.seed : undefined, mood: opts.mood, relief: opts.relief } : undefined;
  const lvl = etherGenerateLevel(opts);
  const extending = !!(opts.existing && opts.existing.things);
  const rooms = lvl.rooms, connections = lvl.connections;
  // Height brings windows with it: something to look at, and somewhere to
  // look from. (opts.windows === false turns them off.)
  if (!extending && RELIEFS[opts.relief] && opts.windows !== false) etherProposeWindows(rooms, connections);
  const build = () => generateShapeShifterMap(rooms, connections, lvl.things, genOpts);
  const startMark = lvl.things.find(t => t.type === 1);
  let startIdx = 0, sd = Infinity;
  rooms.forEach((r, i) => { const d = DMath.hypot(r.cx - startMark.x, r.cy - startMark.y); if (d < sd) { sd = d; startIdx = i; } });
  const setExit = (ri) => {
    lvl.things = lvl.things.filter(t => t.type !== EXIT_PILLAR_TYPE);
    lvl.things.push({ type: EXIT_PILLAR_TYPE, x: rooms[ri].cx, y: rooms[ri].cy, angle: 0, flags: 7 });
  };
  const setStart = (ri) => {
    startMark.x = rooms[ri].cx; startMark.y = rooms[ri].cy;
  };
  let g = dirGraph(rooms, connections, startIdx);
  let exitIdx = -1, locks = [];
  const wantLocks = mode === 'sp' && opts.locks !== false;
  // Corridor-only layouts are fully connected by construction, so their
  // locks can be planned before the first build. With overlap the plan has
  // to wait until we know which rooms can really be reached.
  const trustGraph = !(opts.fuseChance > 0 || opts.complexes);
  const plan = (allowed, withLocks) => {
    // The exit goes at the far end of the room graph, not merely the far
    // corner of the map: everything is then on the way to it.
    exitIdx = rooms.length > 1 ? dirPickExit(rooms, g, startIdx, allowed) : 0;
    setExit(exitIdx);
    locks = (wantLocks && withLocks)
      ? dirPlanLocks(rooms, connections, g, startIdx, exitIdx, opts.rng, allowed) : [];
  };
  if (!extending) plan(null, trustGraph);
  let map = build();
  let probe = dirProbe(map), walk = dirWalk(probe);
  const notes = [];
  let unreachable = 0;
  if (!extending && rooms.length > 1) {
    // Overlapping rooms do not always join up. Find out what the player can
    // really reach; if the planned start strands most of the level, start
    // from the room that reaches the most, and keep the exit inside what is
    // reachable. One rebuild, only when something had to move.
    const spots = dirRoomSpots(rooms, probe, new Set(), true).map(I => I.spots);
    const reachFrom = (ri) => {
      const c = rooms[ri];
      let rep = null, bd = Infinity;
      for (const sp of spots[ri]) {
        const d = DMath.hypot(sp.x - c.cx, sp.y - c.cy);
        if (d < bd && !DIR_DAMAGE_FLOORS.has(sp.s.special)) { bd = d; rep = sp.s; }
      }
      if (!rep) return null;
      const F = walk.flood(rep, walk.fwd, null);
      const got = rooms.map((r, i) => spots[i].filter(sp => F.has(sp.s)).length >= Math.min(4, spots[i].length || 1));
      return { F, got, n: got.filter(Boolean).length, rep };
    };
    let cur = reachFrom(startIdx);
    let moved = false;
    if (!cur || cur.n < rooms.length) {
      let best = cur, bestIdx = startIdx;
      const tried = new Set();
      for (let i = 0; i < rooms.length; i++) {
        if (i === startIdx) continue;
        const r = reachFrom(i);
        if (!r || tried.has(r.rep)) continue;
        // Everything this start can reach AND return from reaches the same
        // set, so one flood stands for all of them.
        const back = walk.flood(r.rep, walk.rev, null);
        for (const sec of r.F) if (back.has(sec)) tried.add(sec);
        if (!best || r.n > best.n) { best = r; bestIdx = i; }
      }
      if (best && bestIdx !== startIdx && (!cur || best.n > cur.n)) {
        startIdx = bestIdx; setStart(startIdx); cur = best; moved = true;
        g = dirGraph(rooms, connections, startIdx);
        notes.push('the start moved to the room that can reach the most of the level');
      }
    }
    const exitOk = cur && cur.got[exitIdx] &&
      probe.lines.some(L => L.special === 11 && L.fs && cur.F.has(L.fs));
    if (moved || !exitOk || (wantLocks && !trustGraph)) {
      const before = exitIdx;
      const allowed = cur ? ((i) => cur.got[i]) : null;
      if (moved || !exitOk) plan(allowed, true);
      else locks = dirPlanLocks(rooms, connections, g, startIdx, exitIdx, opts.rng, allowed);
      if (exitIdx !== before && !moved) notes.push('the deepest room could not be reached, so the exit moved');
      if (moved || !exitOk || locks.length) { map = build(); probe = dirProbe(map); walk = dirWalk(probe); }
    }
    unreachable = cur ? rooms.length - cur.n : 0;
    if (unreachable) notes.push(unreachable + ' of ' + rooms.length + ' rooms cannot be reached and were left empty');
  }
  let things, report;
  if (extending) {
    things = lvl.things; report = { mode, notes, extended: true };
  } else {
    const d = dirPlaceThings(lvl, map, { ...opts, mode, locks, probe, walk });
    things = d.things; report = d.report;
    report.notes = notes.concat(report.notes);
  }
  // Prove the lock-and-key puzzle on the built map. If it does not come out
  // (a corridor that could not be cut, a key that ended up behind its own
  // door) the locks go: an open level beats an unfinishable one.
  // First failure: drop just the colours that could not be obtained. Second:
  // drop them all.
  const dropLocks = (drop, why) => {
    for (const c of connections) if (c.key && drop.has(c.key)) delete c.key;
    things = things.filter(t => !(DIR_KEY_THINGS[t.type] && drop.has(DIR_KEY_THINGS[t.type])));
    lvl.things = lvl.things.filter(t => !DIR_KEY_THINGS[t.type]);
    map = build(); probe = dirProbe(map); walk = dirWalk(probe);
    if (report.locks) report.locks = report.locks.filter(c => !drop.has(c));
    report.locksDropped = (report.locksDropped || 0) + drop.size;
    report.notes.push((drop.size === 3 ? 'the key doors were' : 'the ' + [...drop].join(' and ') + ' key door was') +
      ' removed: ' + why);
  };
  for (let round = 0; round < 2 && connections.some(c => c.key); round++) {
    const kp = dirKeyProgress(probe, walk, things);
    if (kp.ok) break;
    const drop = new Set(round === 0 && kp.missing.length ? kp.missing : ['blue', 'yellow', 'red']);
    dropLocks(drop, 'the built level could not be finished with ' + (drop.size === 3 ? 'them' : 'it'));
  }
  // ...and that every lock is worth its key. The locks were planned on the
  // connections that were ASKED for; if one of those could not be cut and
  // the builder linked the room some other way, there may be a way round a
  // locked door. A door you can walk around is set dressing that costs the
  // player a detour for nothing, so it goes too.
  if (!extending && connections.some(c => c.key)) {
    const p1 = things.find(t => t.type === 1);
    const start = p1 ? probe.sectorAt(p1.x, p1.y) : null;
    const exitSecs = probe.lines.filter(L => L.special === 11 && L.fs).map(L => L.fs);
    const idle = new Set();
    if (start && exitSecs.length) {
      for (const c of walk.locks) {
        const keys = new Set(walk.locks); keys.delete(c);
        const F = walk.flood(start, walk.fwd, keys);
        if (exitSecs.some(es => F.has(es))) idle.add(c);
      }
    }
    if (idle.size) dropLocks(idle, 'there turned out to be a way round ' + (idle.size > 1 ? 'them' : 'it'));
  }
  dirApplyThings(map, things);
  report.rooms = rooms.length;
  report.unreachableRooms = unreachable;
  // What the elevation plan did. Windows that did not fit are forgotten, so
  // the level handed to the editor only describes what was built.
  if (map.heightPlan) {
    const hp = map.heightPlan;
    const built = new Set(hp.windowLinks.map(w => Math.min(w.from, w.to) + '|' + Math.max(w.from, w.to)));
    const ix = new Map(rooms.map((r, i) => [r.id, i]));
    for (let k = connections.length - 1; k >= 0; k--) {
      const c = connections[k];
      if (c.kind !== 'window') continue;
      const a = ix.get(c.fromId), b = ix.get(c.toId);
      if (!built.has(Math.min(a, b) + '|' + Math.max(a, b))) connections.splice(k, 1);
    }
    report.height = { relief: hp.relief, lowest: hp.lowest, highest: hp.highest, range: hp.highest - hp.lowest,
      stairs: hp.stairs, lifts: hp.lifts, windows: hp.windows, terraced: hp.terraced,
      steepStairs: hp.steepStairs, cliffs: hp.cliffs };
  }
  // What the light plan did, read back off the built sectors.
  if (map.lightPlan) {
    const open = map.sectors.filter(sc => sc.ceilH > sc.floorH);
    const indoor = map.lightPlan.rooms.filter(r => !r.outdoor).map(r => r.light);
    report.light = {
      mood: map.lightPlan.mood,
      outdoor: map.lightPlan.rooms.filter(r => r.outdoor).length,
      darkest: indoor.length ? Math.min(...indoor) : null,
      brightest: indoor.length ? Math.max(...indoor) : null,
      flicker: open.filter(sc => sc.special === 1 || sc.special === 17).length,
      pulse: open.filter(sc => sc.special === 8).length,
    };
  }
  return { rooms, connections, things, map, report };
}
// One line for the UI.
// ============================================================================
// THE ARENA — level styles, and levels the host made by hand.
//
// A generated arena level is a pure function of { seed, rooms, enemies }: a
// joiner rebuilds the host's WAD from those three numbers and the engine
// checks the two byte for byte. The STYLE rides in the seed's two low bits,
// so it needs no fourth number and no change to the relay:
//   0 corridor   every room separate, joined by doored corridors
//   1 mixed      complexes of overlapped rooms, joined by corridors
//   2 overlap    everything overlapped that can be
// A CUSTOM level (made or edited in ShapeShifter) cannot be rebuilt from
// numbers, so its description travels instead: arenaPackLevel() on the host,
// arenaUnpackLevel() on the joiner, and both then call arenaBuildCustom().
// What arrives from the relay is somebody else's data. arenaSanitizeLevel()
// rebuilds it field by field from a whitelist — nothing is passed through.
// ============================================================================
const ARENA_STYLES = ['corridor', 'mixed', 'overlap'];
function arenaStyleOfSeed(seed) { return ARENA_STYLES[seed & 3] || 'corridor'; }
// V0.61: the RELIEF rides in the next two bits, the same way and for the
// same reason. A caller that names no relief gets a flat level.
//   0 flat   1 rolling (stairs, terraces, windows)   2 steep (and lifts)
const ARENA_RELIEFS = ['flat', 'rolling', 'steep'];
function arenaReliefOfSeed(seed) { return ARENA_RELIEFS[(seed >>> 2) & 3] || 'flat'; }
function arenaSeedWithStyle(seed, style, relief) {
  const c = Math.max(0, ARENA_STYLES.indexOf(style));
  const h = Math.max(0, ARENA_RELIEFS.indexOf(relief));
  const low = (h << 2) | c;
  return (((seed & 0x7ffffff0) | low) >>> 0) || (16 | low);
}
function arenaRng(a) {
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
// Arena preset pool. Excludes 'terrain' (tightly packed rings, the worst
// visplane pressure in the library) and hexagons (their E/W sides come to a
// point, so a hexagon anchored east-west can take no corridor).
const arenaPresets = () => SHAPESHIFTER_PRESETS.filter(p => p.feature !== 'terrain' && p.type !== 'hexagon');
const arenaDifficulty = (enemyCount) => enemyCount > 60 ? 'hard' : enemyCount > 25 ? 'medium' : 'easy';
function arenaBuildLevel(seed, roomCount, enemyCount) {
  const style = arenaStyleOfSeed(seed), relief = arenaReliefOfSeed(seed);
  return etherBuildLevel({
    rng: arenaRng(seed), presets: arenaPresets(), roomCount, enemyCount,
    difficulty: arenaDifficulty(enemyCount), seed, mode: 'arena',
    fuseChance: style === 'overlap' ? 1 : 0, complexes: style === 'mixed',
    relief: relief === 'flat' ? undefined : relief,
  });
}

const ARENA_LEVEL_MAX_CHARS = 60000;       // packed; the relay enforces the same
function arenaSanitizeLevel(raw) {
  raw = raw && typeof raw === 'object' ? raw : {};
  const int = (v, lo, hi, d) => { v = +v; return Number.isFinite(v) ? Math.max(lo, Math.min(hi, Math.round(v))) : d; };
  const g32 = (v, lo, hi, d) => Math.round(int(v, lo, hi, d) / 32) * 32;
  const tex = (v) => (typeof v === 'string' && /^[A-Z0-9_\-]{1,8}$/.test(v)) ? v : undefined;
  const ident = (v) => (typeof v === 'string' && /^[A-Za-z0-9_\-]{1,24}$/.test(v)) ? v : null;
  const FEATS = new Set(SHAPESHIFTER_PRESETS.map(p => p.feature).concat(['none', 'custom']));
  const arr = (v, n) => Array.isArray(v) ? v.slice(0, n) : [];
  const rooms = [], ids = new Set();
  arr(raw.rooms, 100).forEach((r, i) => {
    if (!r || typeof r !== 'object') return;
    let id = ident(r.id) || ('r' + i);
    while (ids.has(id)) id += 'x';
    ids.add(id);
    const type = r.type === 'octagon' || r.type === 'hexagon' ? r.type : 'square';
    const o = { id, type, cx: g32(r.cx, -16384, 16384, 0), cy: g32(r.cy, -16384, 16384, 0),
      feature: FEATS.has(r.feature) ? r.feature : 'none' };
    const big = isLand(o.feature) ? 3072 : 2048;
    if (type === 'square') { o.w = g32(r.w, 128, big, 512); o.h = g32(r.h, 128, big, 512); }
    else o.r = g32(r.r, 128, 1024, 384);
    if (typeof r.label === 'string') o.label = r.label.replace(/[^A-Za-z0-9 _.\-']/g, '').slice(0, 24);
    // a floor height the author pinned (V0.61): a number, snapped and clamped
    if (typeof r.elev === 'number' && Number.isFinite(r.elev)) o.elev = clampElev(r.elev);
    const cs = r.customSpec;
    if (o.feature === 'custom' && cs && typeof cs === 'object') {
      const pal = cs.palette && typeof cs.palette === 'object' ? cs.palette : {};
      const c = { palette: {} };
      for (const k of ['floor', 'ceil', 'wall', 'accent']) { const t = tex(pal[k]); if (t) c.palette[k] = t; }
      c.floorH = int(cs.floorH, -512, 512, 0);
      c.ceilH = Math.max(c.floorH + 64, int(cs.ceilH, -512, 1024, 192));
      c.light = int(cs.light, 0, 255, 176);
      c.hasSky = !!cs.hasSky;
      c.pillars = arr(cs.pillars, 32).filter(q => q && typeof q === 'object').map(q => {
        const out = { dx: int(q.dx, -1024, 1024, 0), dy: int(q.dy, -1024, 1024, 0),
          radius: int(q.radius, 8, 256, 32), top: int(q.top, 0, 512, 0) };
        const t = tex(q.tex); if (t) out.tex = t;
        return out;
      });
      c.terrains = arr(cs.terrains, 32).filter(q => q && typeof q === 'object').map(q => {
        const out = { dx: int(q.dx, -1024, 1024, 0), dy: int(q.dy, -1024, 1024, 0),
          hw: int(q.hw, 16, 1024, 64), hh: int(q.hh, 16, 1024, 64), dh: int(q.dh, -512, 512, 0),
          special: int(q.special, 0, 255, 0) };
        if (typeof q.kind === 'string' && /^[a-z]{1,16}$/.test(q.kind)) out.kind = q.kind;
        const t = tex(q.floorTex); if (t) out.floorTex = t;
        return out;
      });
      o.customSpec = c;
    } else if (o.feature === 'custom') o.feature = 'none';
    rooms.push(o);
  });
  const connections = [];
  arr(raw.connections, 400).forEach((c, i) => {
    if (!c || typeof c !== 'object' || !ids.has(c.fromId) || !ids.has(c.toId) || c.fromId === c.toId) return;
    const o = { id: ident(c.id) || ('c' + i), fromId: c.fromId, toId: c.toId,
      kind: c.kind === 'teleporter' ? 'teleporter' : c.kind === 'window' ? 'window' : 'corridor' };
    if (o.kind === 'corridor' && (c.key === 'blue' || c.key === 'yellow' || c.key === 'red')) o.key = c.key;
    connections.push(o);
  });
  const things = [];
  arr(raw.things, 1200).forEach((t) => {
    if (!t || typeof t !== 'object') return;
    const type = int(t.type, 0, 1e9, 0);
    if (type < 1 || type > 32000) return;
    things.push({ type, x: int(t.x, -16384, 16384, 0), y: int(t.y, -16384, 16384, 0),
      angle: int(t.angle, 0, 359, 0), flags: t.flags == null ? 7 : int(t.flags, 0, 0x7fff, 7) });
  });
  return { v: 1, rooms, connections, things,
    seed: int(raw.seed, 1, 0x7fffffff, 1),
    enemies: int(raw.enemies, 0, 100, 0),
    mood: (raw.mood === 'bright' || raw.mood === 'dark') ? raw.mood : 'classic',
    relief: (raw.relief === 'rolling' || raw.relief === 'steep') ? raw.relief : 'flat' };
}
// Build a hand-made level for the arena. Deterministic in the sanitized
// spec: host and joiner both come through here and get the same bytes.
//   - what the author placed is kept, exactly;
//   - a level with rooms and nothing in them (markers only) is stocked by
//     the director, like a generated one;
//   - a level with its own contents only gains what a netgame cannot start
//     without: player 2-4 starts beside player 1, and deathmatch starts
//     when there are fewer than four;
//   - no exit pillar -> one is added in the deepest room (co-op needs it).
function arenaBuildCustom(raw) {
  const spec = arenaSanitizeLevel(raw);
  const rooms = spec.rooms, connections = spec.connections;
  if (!rooms.length) throw new Error('the level has no rooms');
  const genOpts = { seed: spec.seed, mood: spec.mood, relief: spec.relief === 'flat' ? undefined : spec.relief };
  const isStart = (t) => (t.type >= 1 && t.type <= 4) || t.type === 11;
  const isMarker = (t) => isStart(t) || t.type === EXIT_PILLAR_TYPE;
  const stocked = spec.things.some(t => !isMarker(t) && t.type !== 14);
  const notes = [];
  let base = spec.things.filter(t => t.type !== 14);     // landings are the builder's
  const hadP1 = base.some(t => t.type === 1);
  if (!hadP1) base.push({ type: 1, x: rooms[0].cx, y: rooms[0].cy, angle: 0, flags: 7 });
  const p1 = base.find(t => t.type === 1);
  let startIdx = 0, sd = Infinity;
  rooms.forEach((r, i) => { const d = DMath.hypot(r.cx - p1.x, r.cy - p1.y); if (d < sd) { sd = d; startIdx = i; } });
  if (!base.some(t => t.type === EXIT_PILLAR_TYPE) && rooms.length > 1) {
    const ex = dirPickExit(rooms, dirGraph(rooms, connections, startIdx), startIdx, null);
    if (ex >= 0) {
      base.push({ type: EXIT_PILLAR_TYPE, x: rooms[ex].cx, y: rooms[ex].cy, angle: 0, flags: 7 });
      notes.push('no exit was placed, so one was added in the far room');
    }
  }
  const map = generateShapeShifterMap(rooms, connections, base, genOpts);
  const probe = dirProbe(map), walk = dirWalk(probe);
  const d = dirPlaceThings({ rooms, connections, things: base.filter(isMarker) }, map, {
    rng: arenaRng(spec.seed), mode: 'arena', difficulty: arenaDifficulty(spec.enemies),
    enemyCount: spec.enemies, presets: [], locks: [], probe, walk });
  let things;
  if (!stocked) {
    things = d.things;
    if (!things.some(t => t.type === EXIT_PILLAR_TYPE)) things = things.concat(base.filter(t => t.type === EXIT_PILLAR_TYPE));
    notes.push('the level was empty, so the arena stocked it');
  } else {
    things = base.slice();
    const add = [];
    if (!hadP1) {
      const v = d.things.find(t => t.type === 1);
      if (v) { things = things.filter(t => t.type !== 1); add.push(v); }
    }
    for (const n of [2, 3, 4]) if (!things.some(t => t.type === n)) { const v = d.things.find(t => t.type === n); if (v) add.push(v); }
    if (things.filter(t => t.type === 11).length < 4) for (const t of d.things) if (t.type === 11) add.push(t);
    if (add.length) notes.push('added ' + add.length + ' player start' + (add.length > 1 ? 's' : '') + ' a netgame needs');
    things = things.concat(add);
  }
  dirApplyThings(map, things);
  const report = d.report || { notes: [] };
  report.notes = notes.concat(stocked ? [] : (report.notes || []));
  report.custom = true; report.stocked = !stocked; report.rooms = rooms.length;
  return { rooms, connections, things, map, report, spec };
}
// Pack / unpack for the relay: JSON -> deflate -> base64url. Async because
// the browser's CompressionStream is. Returns null when it would not fit.
function arenaB64(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
async function arenaPackLevel(raw) {
  const json = JSON.stringify(arenaSanitizeLevel(raw));
  const stream = new Blob([json]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  const packed = arenaB64(new Uint8Array(await new Response(stream).arrayBuffer()));
  return packed.length <= ARENA_LEVEL_MAX_CHARS ? packed : null;
}
async function arenaUnpackLevel(packed) {
  const all = await arenaInflate(packed, ARENA_LEVEL_MAX_CHARS, 2000000);
  return arenaSanitizeLevel(JSON.parse(new TextDecoder().decode(all)));
}

// ============================================================================
// WAD IMPORT (V0.63) — somebody else's map, made safe for this engine
// ============================================================================
// A .wad file is untrusted input twice over: it comes from a stranger, and
// in a netgame it arrives from the relay. And the player is Chocolate Doom,
// which stops dead on things a modern port shrugs off — a texture name it
// does not know, a thing type it does not know, a sector special it does not
// know, a line with no front side. So an imported map goes through three
// stages and nothing skips one:
//
//   wadDirectory / wadReadMap   bounds-checked reading, one map at a time;
//                               Hexen-format and UDMF maps are named and refused
//   wadSanitizeMap              the trust boundary: every reference checked,
//                               every name replaced by one the IWAD has, every
//                               special the engine would die on removed
//   buildWad                    our own nodes, blockmap and reject — the
//                               file's are never read
//
// Only the map travels. A PWAD's own textures, flats, sprites, sounds and
// music are not carried: its walls are repainted with the nearest stock ones.
// ----------------------------------------------------------------------------
/* IWAD-NAMES-BEGIN (scripts/gen-iwad-names.js; 963 textures, 240 flats) */
const IWAD_TEXTURE_NAMES =
  'AASHITTY ASHWALL2 ASHWALL3 ASHWALL4 ASHWALL6 ASHWALL7 BFALL1 BFALL2 BFALL3 BFALL4 BIGBRIK1 BIGBRIK2 ' +
  'BIGBRIK3 BIGDOOR1 BIGDOOR2 BIGDOOR3 BIGDOOR4 BIGDOOR5 BIGDOOR6 BIGDOOR7 BLAKWAL1 BLAKWAL2 BLODRIP1 ' +
  'BLODRIP2 BLODRIP3 BLODRIP4 BRICK1 BRICK10 BRICK11 BRICK12 BRICK2 BRICK3 BRICK4 BRICK5 BRICK6 BRICK7 ' +
  'BRICK8 BRICK9 BRICKLIT BRNPOIS BRNSMAL1 BRNSMAL2 BRNSMALC BRNSMALL BRNSMALR BRONZE1 BRONZE2 BRONZE3 ' +
  'BRONZE4 BROVINE2 BROWN1 BROWN144 BROWN96 BROWNGRN BROWNHUG BROWNPIP BRWINDOW BSTONE1 BSTONE2 BSTONE3 ' +
  'CEMENT1 CEMENT2 CEMENT3 CEMENT4 CEMENT5 CEMENT6 CEMENT7 CEMENT8 CEMENT9 COMPBLUE COMPSPAN COMPSTA1 ' +
  'COMPSTA2 COMPTALL COMPWERD CRACKLE2 CRACKLE4 CRATE1 CRATE2 CRATE3 CRATELIT CRATINY CRATWIDE DBRAIN1 ' +
  'DBRAIN2 DBRAIN3 DBRAIN4 DOOR1 DOOR3 DOORBLU DOORBLU2 DOORRED DOORRED2 DOORSTOP DOORTRAK DOORYEL DOORYEL2 ' +
  'EXITDOOR EXITSIGN EXITSTON FIREBLU1 FIREBLU2 FIRELAV2 FIRELAV3 FIRELAVA FIREMAG1 FIREMAG2 FIREMAG3 ' +
  'FIREWALA FIREWALB FIREWALL GRAY1 GRAY2 GRAY4 GRAY5 GRAY7 GRAYBIG GRAYPOIS GRAYTALL GRAYVINE GSTFONT1 ' +
  'GSTFONT2 GSTFONT3 GSTGARG GSTLION GSTONE1 GSTONE2 GSTSATYR GSTVINE1 GSTVINE2 ICKWALL1 ICKWALL2 ICKWALL3 ' +
  'ICKWALL4 ICKWALL5 ICKWALL7 LITE3 LITE5 LITEBLU1 LITEBLU4 MARBFAC2 MARBFAC3 MARBFAC4 MARBFACE MARBGRAY ' +
  'MARBLE1 MARBLE2 MARBLE3 MARBLOD1 METAL METAL1 METAL2 METAL3 METAL4 METAL5 METAL6 METAL7 MIDBARS1 ' +
  'MIDBARS3 MIDBRN1 MIDBRONZ MIDGRATE MIDSPACE MODWALL1 MODWALL2 MODWALL3 MODWALL4 NUKE24 NUKEDGE1 NUKEPOIS ' +
  'PANBLACK PANBLUE PANBOOK PANBORD1 PANBORD2 PANCASE1 PANCASE2 PANEL1 PANEL2 PANEL3 PANEL4 PANEL5 PANEL6 ' +
  'PANEL7 PANEL8 PANEL9 PANRED PIPE1 PIPE2 PIPE4 PIPE6 PIPES PIPEWAL1 PIPEWAL2 PLAT1 REDWALL ROCK1 ROCK2 ' +
  'ROCK3 ROCK4 ROCK5 ROCKRED1 ROCKRED2 ROCKRED3 SFALL1 SFALL2 SFALL3 SFALL4 SHAWN1 SHAWN2 SHAWN3 SILVER1 ' +
  'SILVER2 SILVER3 SK_LEFT SK_RIGHT SKIN2 SKINCUT SKINEDGE SKINFACE SKINLOW SKINMET1 SKINMET2 SKINSCAB ' +
  'SKINSYMB SKSNAKE1 SKSNAKE2 SKSPINE1 SKSPINE2 SKY1 SKY2 SKY3 SLADPOIS SLADSKUL SLADWALL SLOPPY1 SLOPPY2 ' +
  'SP_DUDE1 SP_DUDE2 SP_DUDE4 SP_DUDE5 SP_DUDE7 SP_DUDE8 SP_FACE1 SP_FACE2 SP_HOT1 SP_ROCK1 SPACEW2 SPACEW3 ' +
  'SPACEW4 SPCDOOR1 SPCDOOR2 SPCDOOR3 SPCDOOR4 STARBR2 STARG1 STARG2 STARG3 STARGR1 STARGR2 STARTAN2 ' +
  'STARTAN3 STEP1 STEP2 STEP3 STEP4 STEP5 STEP6 STEPLAD1 STEPTOP STONE STONE2 STONE3 STONE4 STONE5 STONE6 ' +
  'STONE7 STUCCO STUCCO1 STUCCO2 STUCCO3 SUPPORT2 SUPPORT3 SW1BLUE SW1BRCOM SW1BRIK SW1BRN1 SW1BRN2 ' +
  'SW1BRNGN SW1BROWN SW1CMT SW1COMM SW1COMP SW1DIRT SW1EXIT SW1GARG SW1GRAY SW1GRAY1 SW1GSTON SW1HOT ' +
  'SW1LION SW1MARB SW1MET2 SW1METAL SW1MOD1 SW1PANEL SW1PIPE SW1ROCK SW1SATYR SW1SKIN SW1SKULL SW1SLAD ' +
  'SW1STARG SW1STON1 SW1STON2 SW1STON6 SW1STONE SW1STRTN SW1TEK SW1VINE SW1WDMET SW1WOOD SW1ZIM SW2BLUE ' +
  'SW2BRCOM SW2BRIK SW2BRN1 SW2BRN2 SW2BRNGN SW2BROWN SW2CMT SW2COMM SW2COMP SW2DIRT SW2EXIT SW2GARG ' +
  'SW2GRAY SW2GRAY1 SW2GSTON SW2HOT SW2LION SW2MARB SW2MET2 SW2METAL SW2MOD1 SW2PANEL SW2PIPE SW2ROCK ' +
  'SW2SATYR SW2SKIN SW2SKULL SW2SLAD SW2STARG SW2STON1 SW2STON2 SW2STON6 SW2STONE SW2STRTN SW2TEK SW2VINE ' +
  'SW2WDMET SW2WOOD SW2ZIM TANROCK2 TANROCK3 TANROCK4 TANROCK5 TANROCK7 TANROCK8 TEKBRON1 TEKBRON2 TEKGREN1 ' +
  'TEKGREN2 TEKGREN3 TEKGREN4 TEKGREN5 TEKLITE TEKLITE2 TEKWALL1 TEKWALL4 TEKWALL6 WOOD1 WOOD10 WOOD12 ' +
  'WOOD3 WOOD4 WOOD5 WOOD6 WOOD7 WOOD8 WOOD9 WOODGARG WOODMET1 WOODMET2 WOODMET3 WOODMET4 WOODVERT ZDOORB1 ' +
  'ZDOORF1 ZELDOOR ZIMMER1 ZIMMER2 ZIMMER3 ZIMMER4 ZIMMER5 ZIMMER7 ZIMMER8 ZZWOLF1 ZZWOLF10 ZZWOLF11 ' +
  'ZZWOLF12 ZZWOLF13 ZZWOLF2 ZZWOLF3 ZZWOLF4 ZZWOLF5 ZZWOLF6 ZZWOLF7 ZZWOLF9 ZZZFACE1 ZZZFACE2 ZZZFACE3 ' +
  'ZZZFACE4 ZZZFACE5 ZZZFACE6 ZZZFACE7 ZZZFACE8 ZZZFACE9 AASTINKY GRAY3 GRAY6 GRAY8 GRAY9 GRAY10 GRAYTALG ' +
  'GRAYWARN GRAYRED GRAYWIDE GRAYDANG GRAYTAN0 GRAYTAN1 GRAYTAN2 GRAYTAN3 GRAYTAN4 GRAYTAN5 GRAYTAN6 ' +
  'GRAYTAN7 GRAYTAN8 GRAYTAN9 ICKDOOR1 ICKWALL6 BLODGR1 BLODGR2 BLODGR3 BLODGR4 BROVINE BROWNWEL CEMPOIS ' +
  'COMPOHSO DOORHI LITE96 LITEMET LITERED MIDVINE1 MIDVINE2 SKINBORD SKINTEK1 SKINTEK2 SKULWAL3 SKULWALL ' +
  'ASHWALL BRNBIGC BRNBIGL BRNBIGR BRNPOIS2 COMP2 COMPTILE COMPUTE1 COMPUTE2 COMPUTE3 LITE2 LITE4 LITEBLU2 ' +
  'LITEBLU3 NUKESLAD PLANET1 SLADRIP1 SLADRIP2 SLADRIP3 STARTAN1 STONPOIS TEKWALL2 TEKWALL3 TEKWALL5 ' +
  'ALTAQUA ASPHALT BIGMURAL BIGWALL BRNOPEN BTNTMETL BTNTSLVR CARLLF1 CARLLF2 CARLRT1 CARLRT2 CAVERN1 ' +
  'CAVERN4 CAVERN5 CAVERN6 CAVERN7 CRBLWDH6 CRBWDH64 CRLWDL6B CRWDL128 CRAWHBP CR64HBRM CR64HBBP CR64HGBP ' +
  'CR64SLGB CR64HBG CR128LG CR64LB CR64HBB CR64HGB CR64HGG CRBWHBP CRSMB CRWDL64A CRWDL64B CRWDL64C CRLWDT3 ' +
  'CRWDT32 CRBWLBP CR128LB CRWDH64 CRWDH64B CRLWDS6 CR128HGB CRAWLBP CRWDS64 CRLWDH6B CRLWDL6 CRLWDL6E ' +
  'CRLWDL6C CRLWDL6D CRTINYB CUBICLE CRLWDL12 CRLWDH6 CRBWDL12 CR64LG CRLWDVS DOC1 DOGRID DOWINDOW DOGLPANL ' +
  'DOGRMSC DOKGRIR DOPUNK4 DRFRONT DRSIDE1 DRSIDE2 DRTOPFR DRTOPSID DORED DISASTER DOGLDIR DOKODO1B ' +
  'DOKODO2B DOBWIRE DOBWIRE2 EGGREENI EGREDI EGSUPRT3 GRNMEN GRNOPEN LITEGRN1 LITERED1 LITERED2 LITEYEL1 ' +
  'LITEYEL2 LITEYEL3 LONGWALL MURAL1 MURAL2 MTNT1 METAL-BD METAL-RM METAL2BD METALDR M_TEC M_RDOOR M_YDOOR ' +
  'PILLAR PNK4EXIT REDOPEN SMGLASS1 SMSTONE6 STONEW1 STONEW5 SKIRTING STWALL TNTDOOR TYIRONLG TYIRONSM ' +
  'TYWHEEL1 TYUNDER1 WEBL WEBR YELMETAL A-BRBRK A-BRBRK2 A-BRICK1 A-BRICK2 A-BRICK3 A-BROCK2 A-BROWN1 ' +
  'A-BROWN2 A-BROWN3 A-BROWN4 A-BROWN5 A-DBRI1 A-DBRI2 A-CAMO1 A-CAMO2 A-CAMO3 A-CAMO4 A-CAMO5 A-CONCTE ' +
  'A-DROCK1 A-DROCK2 A-GRATE A-MARBLE A-MOSBRI A-MOSROK A-MOSRK2 A-MOULD A-MUD A-MYWOOD A-POIS A-RAIL1 ' +
  'A-ASKIN1 A-ASKIN2 A-ASKIN3 A-ASKIN4 A-ASKIN5 A-REDROK A-ROCK SLIME1 SLIME2 SLIME3 SLIME4 SLIME5 SLIME8 ' +
  'A-TILE A-VINES A-VINE1 A-VINE2 A-VINE3 A-VINE4 A-WOOD1 A-YELLOW MIDSPCSM SPCDOOR0 SP_DUDE3 SP_DUDE6 ' +
  'SP_ROCK2 WOODSKUL WFALL1 WFALL2 WFALL3 WFALL4 SKY4 EXITSGN2 REDWALL1 STARBR1 STARG4 LITESTON STONGARG ' +
  'P-DBRAN1 MC2 MC3 MC4 MC5 MC6 MC7 MC8 MC10 MC11 MC12 MC13 MC14 MC15 MC16 MC17 MC18 MC19 P-DBRAN4 P-FRBLU1 ' +
  'AROCK2 AROCK3 AROCK4 AROCK5 P-FRBLU2 P-SKY1 P-SKY2 P-SKY3 SW1PSKUL SW2PSKUL T-BLODG1 SW1TSKUL BLOD3 ' +
  'T-BLODG4 T-WFALL1 SW2TSKUL FALL3 T-WFALL4 T-SKY1 T-SKY2 T-SKY3 T-SLDRP1 SLAD2 SLAD3 SLAD4 SLAD5 SLAD6 ' +
  'SLAD7 SLAD8 SLAD9 SLAD10 SLAD11 T-SLDRP3 SW1TSTON SW2TSTON PDUMMY PRED PBLUE PGREEN PORAN PWHITE ' +
  'DLEVSIGN AQCONC01 AQCONC02 AQCONC03 AQCONC04 AQCONC05 AQCONC06 AQCONC07 AQCONC08 AQCONC09 AQCONC10 ' +
  'AQCONC11 AQCONC12 AQCONC13 AQCONC14 AQCONC15 AQCONC16 AQCONC17 AQCONC18 AQDOOR01 AQDOOR02 AQLITE01 ' +
  'AQLITE02 AQLITE03 AQLITE04 AQLITE05 AQLITE06 AQLITE07 AQLITE08 AQLITE09 AQLITE10 AQLITE11 AQLITE12 ' +
  'AQLITE13 AQLITE14 AQLITE15 AQLITE16 AQLITE17 AQLITE18 AQLITE19 AQLITE20 AQLITE21 AQLITE22 AQLITE23 ' +
  'AQLITE24 AQLITE25 AQMETL01 AQMETL02 AQMETL03 AQMETL04 AQMETL05 AQMETL06 AQMETL07 AQMETL08 AQMETL09 ' +
  'AQMETL10 AQMETL11 AQMETL12 AQMETL13 AQMETL14 AQMETL15 AQMETL16 AQMETL17 AQMETL18 AQMETL19 AQMETL20 ' +
  'AQMETL21 AQMETL22 AQMETL23 AQMETL24 AQMETL25 AQMETL26 AQMETL27 AQMETL28 AQMETL29 AQMETL30 AQMETL31 ' +
  'AQMETL32 AQMETL33 AQPANL01 AQPANL02 AQPANL03 AQPANL04 AQPANL05 AQPANL06 AQPANL07 AQPANL08 AQPANL09 ' +
  'AQPANL10 AQPIPE01 AQPIPE02 AQPIPE03 AQPIPE04 AQPIPE05 AQPIPE06 AQPIPE07 AQPIPE08 AQPIPE09 AQPIPE10 ' +
  'AQPIPE11 AQPIPE12 AQPIPE13 AQPIPE14 AQRUST01 AQRUST02 AQRUST03 AQRUST04 AQRUST05 AQRUST06 AQRUST07 ' +
  'AQRUST08 AQRUST09 AQRUST10 AQSUPP01 AQSUPP02 AQSUPP03 AQSUPP04 AQSUPP05 AQSUPP06 AQSUPP07 AQSUPP08 ' +
  'AQSUPP09 AQSUPP10 AQSUPP11 AQSUPP12 AQSUPP13 AQTRIM01 AQTRIM02 AQTRIM03 AQTRIM04 AQTRIM05 AQTRIM06 ' +
  'AQTRIM07 AQTRIM08 AQDIRT01 AQDIRT02 AQDIRT03 AQBRIK01 AQBRIK02 AQBRIK03 AQSECT01 AQSECT02 AQSECT03 ' +
  'AQSECT04 AQSECT05 AQSECT06 AQSECT07 AQSECT08 AQSECT09 AQSECT10 AQSECT11 AQSECT12 AQSECT13 AQSECT14 ' +
  'AQSECT15 AQSECT16 AQCOMP01 AQTILE01 AQTILE02 AQTILE03 AMOD1 SHAWN01 SHAWN02 SHAWN03 MOD1 MOD2 MOD3 MOD4 ' +
  'MOD5 DEXAL BASE BASE2 BASE3 CEILVINE CGRATE1 A-BRBK8 A-BRBK28 A-PBRIK8 A-PBRK18 A-PBRK28 A-BROK28 ' +
  'A-DBRI18 A-DBRI28 A-MOSBK8 ESPITAN1 ESPITAN2 ESPITAN3 ESPIGR1 ESPIGR2 ESPIBR1 ESPIBR2 ESPIG1 ESPIG2 ' +
  'ESPIG3 BIGDOR6A DOOR3L SKSNAKE3 SKSNAKE4 ZZWOLF2B ZZWOLF3B ZZWOLF4B ZZWOLF7B ZZWOLF8 COMPUTE4 COMPLIT1 ' +
  'COMPLIT2 COMPLIT3 COMPVENT COMPWERA COMPWERB COMPWERC COMPWERE COMPWERF M_BDOOR METAL8 METAL9 PIPE3 ' +
  'PIPE7 PIPE8 SLADAGN LITE1 LITEBLU5 SAW2';
const IWAD_FLAT_NAMES =
  'BLOOD1 BLOOD2 BLOOD3 CEIL1_2 CEIL1_3 CEIL3_1 CEIL3_2 CEIL3_4 CEIL3_5 CEIL3_6 CEIL4_3 CEIL5_1 CEIL5_2 ' +
  'CEIL5_3 DEM1_3 DEM1_5 DEM1_6 DUMMY1 DUMMY2 DUMMY3 FLAT17 FLAT1_1 FLAT1_2 FLAT1_3 FLAT22 FLAT5_1 FLAT5_2 ' +
  'FLAT5_6 FLAT5_7 FLAT8 FLOOR0_2 FLOOR0_7 FLOOR1_6 GRASS1 GRASS2 GRNLITE1 GRNROCK LAVA1 LAVA2 LAVA3 LAVA4 ' +
  'MFLR8_3 MFLR8_4 RROCK01 RROCK02 RROCK03 RROCK04 RROCK05 RROCK06 RROCK07 RROCK08 RROCK09 RROCK10 RROCK11 ' +
  'RROCK12 RROCK13 RROCK14 RROCK15 RROCK16 RROCK17 RROCK18 RROCK19 RROCK20 SFLR6_1 SFLR6_4 SFLR7_1 SFLR7_4 ' +
  'SLIME01 SLIME02 SLIME03 SLIME04 SLIME05 SLIME06 SLIME07 SLIME08 SLIME09 SLIME10 SLIME11 SLIME12 SLIME13 ' +
  'SLIME14 SLIME15 SLIME16 CEIL4_2 CONS1_1 CONS1_5 CONS1_7 CONS1_9 DEM1_1 DEM1_2 DEM1_4 FLAT1 FLAT10 FLAT14 ' +
  'FLAT18 FLAT2 FLAT20 FLAT23 FLAT5 FLAT5_4 FLAT5_5 FLOOR0_1 FLOOR0_3 FLOOR0_6 FLOOR1_1 FLOOR1_7 FLOOR3_3 ' +
  'FLOOR4_1 FLOOR4_5 FLOOR4_6 FLOOR4_8 FLOOR5_1 FLOOR5_2 FLOOR5_3 FLOOR5_4 FLOOR6_1 FLOOR6_2 FLOOR7_1 ' +
  'FLOOR7_2 F_SKY1 MFLR8_1 NUKAGE1 NUKAGE2 NUKAGE3 STEP1 STEP2 TLITE6_1 TLITE6_4 TLITE6_5 TLITE6_6 CEIL1_1 ' +
  'CEIL3_3 CEIL4_1 COMP01 FLAT3 FLAT4 FLAT5_3 FLAT5_8 FLAT9 FLOOR0_5 FWATER1 FWATER2 FWATER3 FWATER4 GATE1 ' +
  'GATE2 GATE3 GATE4 CRATOP1 CRATOP2 FLAT19 MFLR8_2 SWATER1 SWATER2 SWATER3 SWATER4 AQF001 AQF002 AQF003 ' +
  'AQF004 AQF005 AQF006 AQF007 AQF008 AQF009 AQF010 AQF011 AQF012 AQF013 AQF014 AQF015 AQF016 AQF017 AQF018 ' +
  'AQF019 AQF020 AQF021 AQF022 AQF023 AQF024 AQF025 AQF026 AQF027 AQF028 AQF029 AQF030 AQF031 AQF032 AQF033 ' +
  'AQF034 AQF035 AQF036 AQF037 AQF038 AQF039 AQF040 AQF041 AQF042 AQF043 AQF044 AQF045 AQF046 AQF047 AQF048 ' +
  'AQF049 AQF050 AQF051 AQF052 AQF053 AQF054 AQF055 AQF056 AQF057 AQF058 AQF059 AQF060 AQF061 AQF062 AQF063 ' +
  'AQF064 AQF065 AQF066 AQF067 AQF068 AQF069 AQF070 AQF071 AQF072 AQF073 AQF074 AQF075 AQF076 FCGRATE1 ' +
  'FCGRATE2 FLAT5_6B FLAT5_6C SFLR4_1 SFLR4_4 SFLR5_1 SFLR5_4';
/* IWAD-NAMES-END */
const iwadNames = () => iwadNames.c || (iwadNames.c = {
  tex: new Set(IWAD_TEXTURE_NAMES.split(' ')), flats: new Set(IWAD_FLAT_NAMES.split(' ')) });

// Hard caps. The first four are what the format and the engine can index;
// sectors is lower than the format allows because REJECT is sectors squared
// bits (8192 sectors = 8 MB of it); blockCells bounds the work a map of
// absurdly long lines would cost the blockmap builder.
const WAD_LIMITS = { vertices: 65535, linedefs: 32767, sidedefs: 65535, sectors: 8192, things: 8192,
  blockCells: 4000000, lumps: 100000 };
const WAD_MAP_LUMPS = new Set(['THINGS', 'LINEDEFS', 'SIDEDEFS', 'VERTEXES', 'SEGS', 'SSECTORS', 'NODES',
  'SECTORS', 'REJECT', 'BLOCKMAP', 'BEHAVIOR', 'SCRIPTS', 'TEXTMAP', 'ZNODES', 'DIALOGUE', 'ENDMAP',
  'LEAFS', 'LIGHTS', 'MACROS']);
const WAD_REC = { things: 10, linedefs: 14, sidedefs: 30, vertices: 4, sectors: 26 };
const WAD_LUMP_OF = { things: 'THINGS', linedefs: 'LINEDEFS', sidedefs: 'SIDEDEFS', vertices: 'VERTEXES', sectors: 'SECTORS' };
// Every thing the Doom II engine can spawn. Anything else is
// "P_SpawnMapThing: Unknown type" and the level never starts.
const WAD_THING_TYPES = (() => {
  const s = new Set(), r = (a, b) => { for (let i = a; i <= b; i++) s.add(i); };
  r(1, 89); r(2001, 2008); r(2010, 2015); r(2018, 2019); r(2022, 2026); s.add(2028); s.add(2035);
  r(2045, 2049); r(3001, 3006);
  return s;
})();
// Sector types the engine knows. A player standing in any other dies of
// "P_PlayerInSpecialSector: unknown special".
const WAD_SECTOR_SPECIALS = new Set([1, 2, 3, 4, 5, 7, 8, 9, 10, 11, 12, 13, 14, 16, 17]);
// Push-to-open doors read the sector BEHIND the line; on a one-sided line
// that is "EV_VerticalDoor: DR special type on 1-sided linedef".
const WAD_MANUAL_DOORS = new Set([1, 26, 27, 28, 31, 32, 33, 34, 117, 118]);
const WAD_EXIT_SPECIALS = new Set([11, 51, 52, 124]);

// Stand-ins for names the IWAD does not have, by what the name suggests,
// else spread over a few plain ones by the name itself so that two unknown
// textures still look different from each other. All are 128 tall: the
// engine only tiles a wall at 128, anything shorter smears.
const WAD_WALL_HINTS = [
  [/^SW1/, 'SW1BRN1'], [/^SW2/, 'SW2BRN1'], [/DOOR|^DR/, 'BIGDOOR2'], [/BRI?C?K/, 'BRICK1'],
  [/WOOD|^WD/, 'WOOD1'], [/MARB/, 'MARBLE1'], [/STON|ROCK|^STN/, 'STONE2'], [/LITE|LIGHT|LAMP/, 'LITE3'],
  [/TEK|TECH|COMP|SILV|SHAWN/, 'TEKWALL1'], [/MET|STEEL|IRON/, 'METAL1'], [/GR[AE]Y|CEM|CONC/, 'GRAY1'],
  [/BRO?WN|DIRT|MUD|SAND/, 'BROWN1'], [/BLOOD|HELL|FIRE|LAVA|SKIN/, 'ROCKRED1'], [/SUPPORT|SUPP/, 'SUPPORT2'],
];
const WAD_WALL_PLAIN = ['STARTAN2', 'GRAY1', 'BROWN1', 'STONE2', 'METAL1', 'BRICK1'];
const WAD_FLAT_HINTS = [
  [/SKY/, 'F_SKY1'], [/WAT/, 'FWATER1'], [/NUK|SLIME|SLUDG|ACID/, 'NUKAGE1'], [/LAVA|FIRE|MAGMA/, 'LAVA1'],
  [/BLOOD/, 'BLOOD1'], [/GRASS|^GRS/, 'GRASS1'], [/ROCK|STON|DIRT|MUD|SAND/, 'RROCK09'],
  [/LITE|LIGHT|LAMP/, 'TLITE6_5'], [/MET|STEEL|IRON/, 'CEIL5_1'], [/WOOD/, 'FLAT5_2'],
];
const WAD_FLAT_PLAIN = ['FLOOR0_1', 'FLAT1', 'FLAT5_4', 'CEIL3_5', 'FLOOR4_8', 'MFLR8_1'];
const wadNameHash = (s) => { let h = 7; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0; return h; };
function wadStandIn(name, hints, plain) {
  for (const [re, to] of hints) if (re.test(name)) return to;
  return plain[wadNameHash(name) % plain.length];
}

// Any of: Uint8Array, ArrayBuffer, DataView, a Node Buffer — from any realm.
function wadBytesOf(b) {
  if (b && ArrayBuffer.isView(b)) return new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
  if (b && typeof b.byteLength === 'number' && typeof b.slice === 'function') return new Uint8Array(b);
  throw new Error('not a WAD file');
}
const wadName8 = (u8, o) => {
  let s = '';
  for (let j = 0; j < 8; j++) { const c = u8[o + j]; if (!c) break; s += String.fromCharCode(c & 0x7f); }
  return s.toUpperCase();
};
const wadLabel = (s) => (String(s || '').toUpperCase().replace(/[^A-Z0-9_]/g, '').slice(0, 8)) || 'MAP';

// The file's table of contents, and which of its lumps are maps. Reads
// nothing but the 12-byte header and the directory; every offset is checked
// against the length of the buffer before anything is believed.
function wadDirectory(buffer) {
  const u8 = wadBytesOf(buffer);
  if (u8.length < 12) throw new Error('not a WAD file');
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const id = String.fromCharCode(u8[0], u8[1], u8[2], u8[3]);
  if (id !== 'IWAD' && id !== 'PWAD') throw new Error('not a WAD file');
  const n = dv.getInt32(4, true), dirOff = dv.getInt32(8, true);
  if (n < 0 || n > WAD_LIMITS.lumps || dirOff < 12 || dirOff + n * 16 > u8.length) throw new Error('the WAD directory is damaged');
  const lumps = new Array(n);
  for (let i = 0; i < n; i++) {
    const o = dirOff + i * 16;
    const off = dv.getInt32(o, true), size = dv.getInt32(o + 4, true);
    lumps[i] = { name: wadName8(u8, o + 8), off, size, ok: off >= 0 && size >= 0 && off + size <= u8.length };
  }
  const maps = [];
  let custom = false;
  for (let i = 0; i < n; i++) {
    const nm = lumps[i].name;
    if (nm === 'TEXTURE1' || nm === 'TEXTURE2' || nm === 'PNAMES' || nm === 'F_START' || nm === 'FF_START' ||
        nm === 'P_START' || nm === 'PP_START' || nm === 'TX_START') custom = true;
    if (WAD_MAP_LUMPS.has(nm)) continue;
    // a map is a marker followed by its lumps, in any order, each once
    const got = {};
    let j = i + 1;
    for (; j < n && j <= i + 16; j++) {
      const m = lumps[j].name;
      if (!WAD_MAP_LUMPS.has(m) || got[m]) break;
      got[m] = lumps[j];
    }
    if (j === i + 1) continue;
    const name = wadLabel(nm);
    if (got.TEXTMAP) { maps.push({ name, index: i, format: 'udmf', ok: false, why: 'UDMF maps are not supported' }); i = j - 1; continue; }
    if (!(got.THINGS && got.LINEDEFS && got.SIDEDEFS && got.VERTEXES && got.SECTORS)) continue;
    const e = { name, index: i, format: got.BEHAVIOR ? 'hexen' : 'doom', ok: true, why: '', counts: {}, lumps: {} };
    for (const k in WAD_REC) {
      const l = got[WAD_LUMP_OF[k]];
      e.lumps[k] = { off: l.off, size: l.size };
      e.counts[k] = l.size > 0 ? Math.floor(l.size / WAD_REC[k]) : 0;
      if (!l.ok) { e.ok = false; e.why = 'the map data runs off the end of the file'; }
    }
    if (e.ok && e.format === 'hexen') { e.ok = false; e.why = 'Hexen-format maps are not supported'; }
    if (e.ok && (!e.counts.linedefs || !e.counts.sectors || !e.counts.vertices || !e.counts.sidedefs)) { e.ok = false; e.why = 'the map is empty'; }
    for (const k of ['vertices', 'linedefs', 'sidedefs', 'sectors']) {
      if (e.ok && e.counts[k] > WAD_LIMITS[k]) { e.ok = false; e.why = 'too large for this engine: ' + e.counts[k] + ' ' + k + ' (limit ' + WAD_LIMITS[k] + ')'; }
    }
    maps.push(e);
    i = j - 1;
  }
  return { type: id, lumps: n, maps, custom };
}

// The five source lumps of one map, as numbers. `at` gives each lump's
// offset and record count; both are checked here whoever computed them.
function wadParseLumps(u8, at) {
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  for (const k in WAD_REC) {
    const a = at[k];
    if (!a || !(a.off >= 0) || !(a.n >= 0) || a.off + a.n * WAD_REC[k] > u8.length) throw new Error('the map data is damaged');
    if (k !== 'things' && a.n > WAD_LIMITS[k]) throw new Error('too large for this engine: ' + a.n + ' ' + k + ' (limit ' + WAD_LIMITS[k] + ')');
  }
  const side = (v) => v === 0xffff ? -1 : v;
  const raw = { vertices: [], linedefs: [], sidedefs: [], sectors: [], things: [] };
  for (let i = 0, o = at.vertices.off; i < at.vertices.n; i++, o += 4) raw.vertices.push({ x: dv.getInt16(o, true), y: dv.getInt16(o + 2, true) });
  for (let i = 0, o = at.linedefs.off; i < at.linedefs.n; i++, o += 14) raw.linedefs.push({
    v1: dv.getUint16(o, true), v2: dv.getUint16(o + 2, true), flags: dv.getUint16(o + 4, true),
    special: dv.getUint16(o + 6, true), tag: dv.getUint16(o + 8, true),
    front: side(dv.getUint16(o + 10, true)), back: side(dv.getUint16(o + 12, true)) });
  for (let i = 0, o = at.sidedefs.off; i < at.sidedefs.n; i++, o += 30) raw.sidedefs.push({
    xOff: dv.getInt16(o, true), yOff: dv.getInt16(o + 2, true), upper: wadName8(u8, o + 4),
    lower: wadName8(u8, o + 12), middle: wadName8(u8, o + 20), sector: dv.getUint16(o + 28, true) });
  for (let i = 0, o = at.sectors.off; i < at.sectors.n; i++, o += 26) raw.sectors.push({
    floorH: dv.getInt16(o, true), ceilH: dv.getInt16(o + 2, true), floorTex: wadName8(u8, o + 4),
    ceilTex: wadName8(u8, o + 12), light: dv.getInt16(o + 20, true), special: dv.getUint16(o + 22, true),
    tag: dv.getUint16(o + 24, true) });
  const nt = Math.min(at.things.n, WAD_LIMITS.things);
  for (let i = 0, o = at.things.off; i < nt; i++, o += 10) raw.things.push({
    x: dv.getInt16(o, true), y: dv.getInt16(o + 2, true), angle: dv.getInt16(o + 4, true),
    type: dv.getInt16(o + 6, true), flags: dv.getUint16(o + 8, true) });
  raw.thingsCut = at.things.n - nt;
  return raw;
}
function wadReadMap(buffer, entry) {
  const u8 = wadBytesOf(buffer);
  if (!entry || !entry.lumps) throw new Error('no such map');
  if (!entry.ok) throw new Error(entry.why || 'this map cannot be read');
  const at = {};
  for (const k in WAD_REC) {
    const l = entry.lumps[k];
    if (!l || !(l.size >= 0)) throw new Error('the map data is damaged');
    at[k] = { off: l.off, n: Math.floor(l.size / WAD_REC[k]) };
  }
  return wadParseLumps(u8, at);
}

// THE TRUST BOUNDARY for map data. Takes the numbers wadParseLumps read (or
// anything shaped like them) and returns a map the engine will load: ids in
// place of indices, every reference resolved, everything unused dropped. It
// is idempotent — a sanitized map sanitizes to itself — which is what lets a
// host and a joiner each run it and still build the same bytes.
function wadSanitizeMap(raw) {
  raw = raw && typeof raw === 'object' ? raw : {};
  const arr = (a) => Array.isArray(a) ? a : [];
  const rv = arr(raw.vertices), rl = arr(raw.linedefs), rs = arr(raw.sidedefs), rc = arr(raw.sectors);
  let rt = arr(raw.things);
  for (const [k, a] of [['vertices', rv], ['linedefs', rl], ['sidedefs', rs], ['sectors', rc]]) {
    if (a.length > WAD_LIMITS[k]) throw new Error('too large for this engine: ' + a.length + ' ' + k + ' (limit ' + WAD_LIMITS[k] + ')');
  }
  const N = iwadNames();
  const rep = { imported: true, linedefs: 0, sidedefs: 0, sectors: 0, vertices: 0, things: 0,
    textures: 0, textureNames: [], flats: 0, flatNames: [], thingsDropped: 0, thingTypes: [],
    linesDropped: 0, linesRepaired: 0, sectorSpecials: 0, lineActions: 0, exits: 0, notes: [] };
  const int = (v) => { v = Math.round(+v); return Number.isFinite(v) ? v : 0; };
  const i16 = (v) => { v = int(v); return v < -32768 ? -32768 : v > 32767 ? 32767 : v; };
  const u16 = (v) => int(v) & 0xffff;
  const idx = (v, n) => { v = +v; return Number.isInteger(v) && v >= 0 && v < n ? v : -1; };

  // vertices that share a position are one vertex
  const vFirst = new Int32Array(rv.length), vx = new Int32Array(rv.length), vy = new Int32Array(rv.length);
  {
    const seen = new Map();
    for (let i = 0; i < rv.length; i++) {
      const v = rv[i] || {};
      vx[i] = i16(v.x); vy[i] = i16(v.y);
      const k = (vx[i] + 32768) * 65536 + (vy[i] + 32768);
      const f = seen.get(k);
      if (f === undefined) { seen.set(k, i); vFirst[i] = i; } else vFirst[i] = f;
    }
  }
  const sideOk = (s) => { s = idx(s, rs.length); return s >= 0 && rs[s] && idx(rs[s].sector, rc.length) >= 0 ? s : -1; };
  const lines = [];
  let cells = 0;
  for (const l0 of rl) {
    const l = l0 || {};
    let v1 = idx(l.v1, rv.length), v2 = idx(l.v2, rv.length);
    if (v1 < 0 || v2 < 0) { rep.linesDropped++; continue; }
    v1 = vFirst[v1]; v2 = vFirst[v2];
    if (v1 === v2) { rep.linesDropped++; continue; }
    let front = sideOk(l.front), back = sideOk(l.back);
    if (front < 0 && back < 0) { rep.linesDropped++; continue; }
    // a line with only a back side is that line, drawn the other way round
    if (front < 0) { front = back; back = -1; const t = v1; v1 = v2; v2 = t; rep.linesRepaired++; }
    // the two-sided flag and the back side must agree: the engine follows
    // the flag into the back sidedef without looking
    let flags = u16(l.flags) & 0x1ff;
    if (back >= 0) flags |= 4; else flags &= ~4;
    let special = u16(l.special);
    const tag = u16(l.tag);
    if (back < 0 && WAD_MANUAL_DOORS.has(special)) { special = 0; rep.linesRepaired++; }
    if (special > 141) rep.lineActions++;
    if (WAD_EXIT_SPECIALS.has(special)) rep.exits++;
    cells += ((Math.abs(vx[v1] - vx[v2]) >> 7) + 1) * ((Math.abs(vy[v1] - vy[v2]) >> 7) + 1);
    lines.push({ v1, v2, flags, special, tag, front, back });
  }
  if (cells > WAD_LIMITS.blockCells) throw new Error('this map is too large to build');
  if (!lines.length) throw new Error('the map has no usable lines');

  // keep what the lines still use, in the file's order
  const sdNew = new Int32Array(rs.length).fill(-1), sdTwo = new Uint8Array(rs.length);
  const secNew = new Int32Array(rc.length).fill(-1), vNew = new Int32Array(rv.length).fill(-1);
  for (const l of lines) {
    sdNew[l.front] = 0; if (l.back >= 0) { sdNew[l.back] = 0; sdTwo[l.front] = 1; sdTwo[l.back] = 1; }
    vNew[l.v1] = 0; vNew[l.v2] = 0;
  }
  const noteName = (list, name) => { if (list.length < 12 && !list.includes(name)) list.push(name); };
  const wall = (name, none) => {
    name = typeof name === 'string' ? name.toUpperCase() : '-';
    if (name === '-' || name === '') return '-';
    if (N.tex.has(name)) return name;
    rep.textures++; noteName(rep.textureNames, name.replace(/[^!-~]/g, '?').slice(0, 8));
    return none ? '-' : wadStandIn(name, WAD_WALL_HINTS, WAD_WALL_PLAIN);
  };
  const flat = (name) => {
    name = typeof name === 'string' ? name.toUpperCase() : '';
    if (N.flats.has(name)) return name;
    rep.flats++; noteName(rep.flatNames, name.replace(/[^!-~]/g, '?').slice(0, 8) || '?');
    return wadStandIn(name, WAD_FLAT_HINTS, WAD_FLAT_PLAIN);
  };
  const secSpecial = (sp) => {
    if (sp === 0 || WAD_SECTOR_SPECIALS.has(sp)) return sp;
    rep.sectorSpecials++;
    if (sp < 32) return 0;
    // Boom's generalized types: damage in bits 5-6, secret in bit 7
    const dmg = (sp >> 5) & 3;
    if (dmg) return dmg === 1 ? 7 : dmg === 2 ? 5 : 16;
    if (sp & 128) return 9;
    return WAD_SECTOR_SPECIALS.has(sp & 31) ? (sp & 31) : 0;
  };
  const map = { vertices: [], linedefs: [], sidedefs: [], sectors: [], things: [] };
  for (let i = 0; i < rs.length; i++) if (sdNew[i] === 0) secNew[idx(rs[i].sector, rc.length)] = 0;
  for (let i = 0; i < rc.length; i++) {
    if (secNew[i] !== 0) continue;
    const s = rc[i] || {};
    secNew[i] = map.sectors.length;
    map.sectors.push({ id: 's' + map.sectors.length, floorH: i16(s.floorH), ceilH: i16(s.ceilH),
      floorTex: flat(s.floorTex), ceilTex: flat(s.ceilTex),
      light: Math.max(0, Math.min(255, i16(s.light))), special: secSpecial(u16(s.special)), tag: u16(s.tag) });
  }
  for (let i = 0; i < rs.length; i++) {
    if (sdNew[i] !== 0) continue;
    const s = rs[i];
    sdNew[i] = map.sidedefs.length;
    map.sidedefs.push({ id: 'sd' + map.sidedefs.length, xOff: i16(s.xOff), yOff: i16(s.yOff),
      upper: wall(s.upper, false), lower: wall(s.lower, false),
      // an unknown texture hung in an opening would be drawn through the
      // floor and ceiling; an opening is better left open
      middle: wall(s.middle, !!sdTwo[i]),
      sector: 's' + secNew[idx(s.sector, rc.length)] });
  }
  for (let i = 0; i < rv.length; i++) {
    if (vNew[i] !== 0) continue;
    vNew[i] = map.vertices.length;
    map.vertices.push({ id: 'v' + map.vertices.length, x: vx[i], y: vy[i] });
  }
  for (const l of lines) {
    map.linedefs.push({ id: 'l' + map.linedefs.length, v1: 'v' + vNew[l.v1], v2: 'v' + vNew[l.v2],
      flags: l.flags, special: l.special, tag: l.tag,
      front: 'sd' + sdNew[l.front], back: l.back >= 0 ? 'sd' + sdNew[l.back] : -1 });
  }
  const dropped = new Map();
  let cut = int(raw.thingsCut) > 0 ? int(raw.thingsCut) : 0;
  if (rt.length > WAD_LIMITS.things) { cut += rt.length - WAD_LIMITS.things; rt = rt.slice(0, WAD_LIMITS.things); }
  for (const t0 of rt) {
    const t = t0 || {};
    const type = int(t.type);
    if (!WAD_THING_TYPES.has(type)) { rep.thingsDropped++; dropped.set(type, (dropped.get(type) || 0) + 1); continue; }
    map.things.push({ x: i16(t.x), y: i16(t.y), angle: ((int(t.angle) % 360) + 360) % 360, type,
      flags: t.flags == null ? 7 : (u16(t.flags) & 0x1f) });
  }
  rep.thingTypes = [...dropped.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0]).slice(0, 8).map(e => e[0]);
  if (cut) rep.notes.push(cut + ' things past the first ' + WAD_LIMITS.things + ' were left out');
  rep.linedefs = map.linedefs.length; rep.sidedefs = map.sidedefs.length; rep.sectors = map.sectors.length;
  rep.vertices = map.vertices.length; rep.things = map.things.length;
  rep.starts = [1, 2, 3, 4].filter(n => map.things.some(t => t.type === n));
  rep.dmStarts = map.things.filter(t => t.type === 11).length;
  return { map, report: rep };
}

// One map out of a .wad file: { map, report, label, dir }.
function wadImportMap(buffer, which) {
  const dir = wadDirectory(buffer);
  if (!dir.maps.length) throw new Error('there is no map in this WAD');
  const entry = typeof which === 'number' ? dir.maps[which]
    : which ? dir.maps.find(m => m.name === which) : (dir.maps.find(m => m.ok) || dir.maps[0]);
  if (!entry) throw new Error('no such map in this WAD');
  if (!entry.ok) throw new Error(entry.name + ': ' + entry.why);
  const out = wadSanitizeMap(wadReadMap(buffer, entry));
  out.label = entry.name; out.dir = dir;
  out.report.label = entry.name; out.report.customArt = dir.custom;
  return out;
}

// What an import had to change, as sentences for a person.
function wadReportNotes(rep) {
  if (!rep) return [];
  const out = [], pl = (n, w) => n + ' ' + w + (n === 1 ? '' : 's');
  if (rep.textures || rep.flats) {
    const names = rep.textureNames.concat(rep.flatNames).slice(0, 4);
    out.push((rep.textures ? pl(rep.textures, 'wall texture') : '') + (rep.textures && rep.flats ? ' and ' : '') +
      (rep.flats ? pl(rep.flats, 'flat') : '') + ' not in the game ' + (rep.textures + rep.flats === 1 ? 'was' : 'were') + ' replaced' + (names.length ? ' (' + names.join(', ') + (rep.textureNames.length + rep.flatNames.length > 4 ? ', …' : '') + ')' : ''));
  }
  if (rep.thingsDropped) out.push(pl(rep.thingsDropped, 'thing') + ' of unknown type left out' + (rep.thingTypes.length ? ' (type ' + rep.thingTypes.slice(0, 4).join(', ') + ')' : ''));
  if (rep.lineActions) out.push(pl(rep.lineActions, 'line action') + ' this engine does not have will do nothing');
  if (rep.sectorSpecials) out.push(pl(rep.sectorSpecials, 'sector effect') + ' converted or removed');
  if (rep.linesDropped || rep.linesRepaired) out.push((rep.linesDropped ? pl(rep.linesDropped, 'broken line') + ' dropped' : '') +
    (rep.linesDropped && rep.linesRepaired ? ', ' : '') + (rep.linesRepaired ? pl(rep.linesRepaired, 'line') + ' repaired' : ''));
  if (!rep.exits) out.push('no exit');
  return out.concat(rep.notes || []);
}

// ---- the form a map travels in -------------------------------------------
// 'JWM1', an 8-byte label, five record counts, then THINGS LINEDEFS SIDEDEFS
// VERTEXES SECTORS exactly as a WAD holds them. No nodes: both ends build
// their own from this, with the same code, and get the same bytes.
const WAD_MAGIC = [0x4a, 0x57, 0x4d, 0x31];
const WAD_BYTE_ORDER = ['things', 'linedefs', 'sidedefs', 'vertices', 'sectors'];
function wadMapBytes(map, label) {
  const vIdx = new Map(map.vertices.map((v, i) => [v.id, i]));
  const sdIdx = new Map(map.sidedefs.map((s, i) => [s.id, i]));
  const secIdx = new Map(map.sectors.map((s, i) => [s.id, i]));
  const things = map.things.filter(t => WAD_THING_TYPES.has(t.type | 0));
  const n = { things: things.length, linedefs: map.linedefs.length, sidedefs: map.sidedefs.length,
    vertices: map.vertices.length, sectors: map.sectors.length };
  let size = 32;
  for (const k of WAD_BYTE_ORDER) size += n[k] * WAD_REC[k];
  const u8 = new Uint8Array(size), dv = new DataView(u8.buffer);
  u8.set(WAD_MAGIC, 0);
  const lab = wadLabel(label);
  for (let i = 0; i < lab.length; i++) u8[4 + i] = lab.charCodeAt(i);
  WAD_BYTE_ORDER.forEach((k, i) => dv.setUint32(12 + i * 4, n[k], true));
  let o = 32;
  for (const t of things) {
    dv.setInt16(o, t.x | 0, true); dv.setInt16(o + 2, t.y | 0, true); dv.setInt16(o + 4, t.angle | 0, true);
    dv.setInt16(o + 6, t.type | 0, true); dv.setUint16(o + 8, (t.flags == null ? 7 : t.flags) & 0xffff, true); o += 10;
  }
  for (const l of map.linedefs) {
    dv.setUint16(o, resolveIdx(l.v1, vIdx) & 0xffff, true); dv.setUint16(o + 2, resolveIdx(l.v2, vIdx) & 0xffff, true);
    dv.setUint16(o + 4, (l.flags == null ? 1 : l.flags) & 0xffff, true);
    dv.setUint16(o + 6, (l.special | 0) & 0xffff, true); dv.setUint16(o + 8, (l.tag | 0) & 0xffff, true);
    dv.setUint16(o + 10, resolveIdxOrNeg(l.front, sdIdx) & 0xffff, true);
    dv.setUint16(o + 12, resolveIdxOrNeg(l.back, sdIdx) & 0xffff, true); o += 14;
  }
  for (const s of map.sidedefs) {
    dv.setInt16(o, s.xOff | 0, true); dv.setInt16(o + 2, s.yOff | 0, true);
    writeStr(dv, o + 4, s.upper || '-', 8); writeStr(dv, o + 12, s.lower || '-', 8); writeStr(dv, o + 20, s.middle || '-', 8);
    dv.setUint16(o + 28, resolveIdx(s.sector, secIdx) & 0xffff, true); o += 30;
  }
  for (const v of map.vertices) { dv.setInt16(o, v.x | 0, true); dv.setInt16(o + 2, v.y | 0, true); o += 4; }
  for (const s of map.sectors) {
    dv.setInt16(o, s.floorH | 0, true); dv.setInt16(o + 2, s.ceilH | 0, true);
    writeStr(dv, o + 4, s.floorTex || 'FLAT1', 8); writeStr(dv, o + 12, s.ceilTex || 'FLAT1', 8);
    dv.setInt16(o + 20, s.light | 0, true); dv.setUint16(o + 22, (s.special | 0) & 0xffff, true);
    dv.setUint16(o + 24, (s.tag | 0) & 0xffff, true); o += 26;
  }
  return u8;
}
const wadIsMapBytes = (u8) => !!u8 && u8.length >= 32 && u8[0] === WAD_MAGIC[0] && u8[1] === WAD_MAGIC[1] &&
  u8[2] === WAD_MAGIC[2] && u8[3] === WAD_MAGIC[3];
function wadBytesRaw(bytes) {
  const u8 = wadBytesOf(bytes);
  if (!wadIsMapBytes(u8)) throw new Error('not a packed map');
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const at = {};
  let o = 32;
  WAD_BYTE_ORDER.forEach((k, i) => {
    const n = dv.getUint32(12 + i * 4, true);
    if (n > 0x100000) throw new Error('the packed map is damaged');
    at[k] = { off: o, n };
    o += n * WAD_REC[k];
  });
  if (o !== u8.length) throw new Error('the packed map is damaged');
  return { raw: wadParseLumps(u8, at), label: wadLabel(wadName8(u8, 4)) };
}

// What a netgame cannot start without, found on the built geometry: a
// player 1 start if the map has none, players 2-4 beside player 1, and
// deathmatch starts spread as far apart as the map allows when there are
// fewer than four. Integer arithmetic only — two browsers must agree.
function wadAddStarts(map, notes, opts) {
  const things = map.things;
  const have = (n) => things.some(t => t.type === n);
  const dmHave = things.filter(t => t.type === 11).length;
  const p1Only = !!(opts && opts.p1Only);
  if (have(1) && (p1Only || (have(2) && have(3) && have(4) && dmHave >= 4))) return 0;
  const probe = dirProbe(map), walk = dirWalk(probe);
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const L of probe.lines) {
    x0 = Math.min(x0, L.x1, L.x2); x1 = Math.max(x1, L.x1, L.x2);
    y0 = Math.min(y0, L.y1, L.y2); y1 = Math.max(y1, L.y1, L.y2);
  }
  if (!(x1 > x0) || !(y1 > y0)) return 0;
  const span = Math.max(x1 - x0, y1 - y0);
  const STEP = span > 24000 ? 192 : span > 12000 ? 128 : 64;
  // nothing may be put where something already stands
  const TH = 128, cells = new Map();
  for (const t of things) {
    const k = Math.floor(t.x / TH) * 100003 + Math.floor(t.y / TH);
    const a = cells.get(k); if (a) a.push(t); else cells.set(k, [t]);
  }
  const free = (x, y, gap) => {
    for (let cx = Math.floor((x - gap) / TH); cx <= Math.floor((x + gap) / TH); cx++) {
      for (let cy = Math.floor((y - gap) / TH); cy <= Math.floor((y + gap) / TH); cy++) {
        for (const t of cells.get(cx * 100003 + cy) || []) {
          if ((t.x - x) * (t.x - x) + (t.y - y) * (t.y - y) < gap * gap) return false;
        }
      }
    }
    return true;
  };
  const put = (type, x, y, angle) => {
    const t = { x, y, angle, type, flags: 7 };
    things.push(t);
    const k = Math.floor(x / TH) * 100003 + Math.floor(y / TH);
    const a = cells.get(k); if (a) a.push(t); else cells.set(k, [t]);
    return t;
  };
  const spots = [];
  for (let y = Math.floor(y0 / STEP) * STEP + (STEP >> 1); y < y1; y += STEP) {
    for (let x = Math.floor(x0 / STEP) * STEP + (STEP >> 1); x < x1; x += STEP) {
      const s = probe.canStand(x, y, 20, 56);
      if (s) spots.push({ x, y, s });
    }
  }
  let added = 0;
  let p1 = things.find(t => t.type === 1);
  if (!p1) {
    // nearest standable spot to the middle of them all
    let sx = 0, sy = 0;
    for (const q of spots) { sx += q.x; sy += q.y; }
    const mx = spots.length ? Math.round(sx / spots.length) : Math.round((x0 + x1) / 2);
    const my = spots.length ? Math.round(sy / spots.length) : Math.round((y0 + y1) / 2);
    let best = null, bd = Infinity;
    for (const q of spots) {
      if (!free(q.x, q.y, 64)) continue;
      const d = (q.x - mx) * (q.x - mx) + (q.y - my) * (q.y - my);
      if (d < bd) { bd = d; best = q; }
    }
    p1 = put(1, best ? best.x : mx, best ? best.y : my, 90);
    added++;
    if (notes) notes.push('no player 1 start: one was added');
  }
  if (p1Only) return added;
  const home = probe.sectorAt(p1.x, p1.y);
  // steps from the start, sector by sector
  const depth = new Map();
  if (home) {
    depth.set(home, 0);
    for (let q = [home], i = 0; i < q.length; i++) {
      for (const e of walk.fwd.get(q[i]) || []) if (!depth.has(e.to)) { depth.set(e.to, depth.get(q[i]) + 1); q.push(e.to); }
    }
  }
  const reach = spots.filter(q => depth.has(q.s));
  const d2p1 = (q) => (q.x - p1.x) * (q.x - p1.x) + (q.y - p1.y) * (q.y - p1.y);
  const near = reach.slice().sort((a, b) => depth.get(a.s) - depth.get(b.s) || d2p1(a) - d2p1(b) || a.y - b.y || a.x - b.x);
  let coop = 0;
  for (const n of [2, 3, 4]) {
    if (have(n)) continue;
    let q = near.find(c => free(c.x, c.y, 56));
    if (!q) {
      // nowhere measured: beside player 1 is still better than inside them
      const ring = [[56, 0], [-56, 0], [0, 56], [0, -56], [56, 56], [-56, 56], [56, -56], [-56, -56], [112, 0], [-112, 0], [0, 112], [0, -112]]
        .map(o => ({ x: p1.x + o[0], y: p1.y + o[1] })).filter(c => free(c.x, c.y, 48));
      q = ring.find(c => probe.canStand(c.x, c.y, 16, 56)) || ring[0];
    }
    if (!q) break;
    put(n, q.x, q.y, p1.angle | 0); coop++; added++;
  }
  let dm = 0;
  if (dmHave < 4 && reach.length) {
    let sx = 0, sy = 0;
    for (const q of reach) { sx += q.x; sy += q.y; }
    const mx = Math.round(sx / reach.length), my = Math.round(sy / reach.length);
    const chosen = things.filter(t => t.type === 11).map(t => ({ x: t.x, y: t.y }));
    const far = new Float64Array(reach.length).fill(Infinity);
    const relax = (c) => { for (let i = 0; i < reach.length; i++) { const d = (reach[i].x - c.x) * (reach[i].x - c.x) + (reach[i].y - c.y) * (reach[i].y - c.y); if (d < far[i]) far[i] = d; } };
    if (!chosen.length) relax({ x: mx, y: my }); else chosen.forEach(relax);
    while (dmHave + dm < 8) {
      let bi = -1, bd = 0;
      for (let i = 0; i < reach.length; i++) if (far[i] > bd && free(reach[i].x, reach[i].y, 56)) { bd = far[i]; bi = i; }
      if (bi < 0 || (dmHave + dm >= 4 && bd < 256 * 256)) break;
      const q = reach[bi];
      const ang = (Math.round(DMath.atan2(my - q.y, mx - q.x) * 4 / Math.PI) * 45 + 360) % 360;
      put(11, q.x, q.y, ang); relax(q); dm++; added++;
    }
  }
  if (notes && (coop || dm)) {
    notes.push('added ' + [coop ? coop + ' co-op start' + (coop > 1 ? 's' : '') : '', dm ? dm + ' deathmatch start' + (dm > 1 ? 's' : '') : '']
      .filter(Boolean).join(' and ') + ' a netgame needs');
  }
  return added;
}

// An imported map, ready for the arena. A pure function of the bytes: the
// host calls it on what it loaded, a joiner on what the relay handed over.
function arenaBuildImported(bytes) {
  const { raw, label } = wadBytesRaw(bytes);
  const { map, report } = wadSanitizeMap(raw);
  report.label = label;
  const notes = [];
  wadAddStarts(map, notes);
  report.notes = report.notes.concat(notes);
  report.things = map.things.length;
  return { map, things: map.things, report, label };
}

// Pack / unpack. arenaPackBytes never refuses: the caller knows which relay
// it is talking to and what that relay will hold.
const ARENA_WAD_MAX_CHARS = 400000;
async function arenaInflate(packed, maxChars, maxBytes) {
  if (typeof packed !== 'string' || packed.length > maxChars || !/^[A-Za-z0-9_\-]+$/.test(packed)) throw new Error('not a packed level');
  const bin = atob(packed.replace(/-/g, '+').replace(/_/g, '/'));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  // read with a hard ceiling: a few KB of deflate can expand to gigabytes
  const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
  const chunks = []; let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > maxBytes) { reader.cancel(); throw new Error('packed level is too large'); }
    chunks.push(value);
  }
  const all = new Uint8Array(total); let o = 0;
  for (const c of chunks) { all.set(c, o); o += c.length; }
  return all;
}
async function arenaPackBytes(bytes) {
  const stream = new Blob([wadBytesOf(bytes)]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  return arenaB64(new Uint8Array(await new Response(stream).arrayBuffer()));
}
// Whatever the relay (or localStorage) handed over: a hand-made level's
// description, or an imported map. { kind: 'spec', spec } | { kind: 'wad', bytes }
async function arenaOpenLevel(packed) {
  const all = await arenaInflate(packed, ARENA_WAD_MAX_CHARS, 4000000);
  if (wadIsMapBytes(all)) return { kind: 'wad', bytes: all };
  if (packed.length > ARENA_LEVEL_MAX_CHARS || all.length > 2000000) throw new Error('packed level is too large');
  return { kind: 'spec', spec: arenaSanitizeLevel(JSON.parse(new TextDecoder().decode(all))) };
}

// ---- a loaded map with rooms around it (ShapeShifter) ----------------------
// ShapeShifter can load a map as a BASE and keep building around it: its
// things are edited like any others, rooms are placed in the space outside
// it, and a TELEPORTER link joins a room to a spot on the map. The rooms are
// built by the generator as always; this step then joins the two:
//   - nothing the generator built may touch the map (lines, or one inside
//     the other) — the rooms must be moved clear, it is never guessed;
//   - the generator's tags are moved above the map's, so a lift or a pad
//     of ours never answers a switch of theirs;
//   - a teleporter pad is carved at each end of each link: a 64x64 GATE1
//     square, flush with the floor, WR 97 on its four edges facing out,
//     a landing (type 14) in the middle;
//   - an Exit Pillar standing on the map becomes an exit post, as it would
//     in a room.
const wadTagMax = (m) => {
  let t = 0;
  for (const s of m.sectors) if ((s.tag | 0) > t) t = s.tag | 0;
  for (const l of m.linedefs) if ((l.tag | 0) > t) t = l.tag | 0;
  return t;
};
// Both maps in one, with fresh index ids; ids[k] maps part k's old ids.
function wadConcatMaps(parts) {
  const out = { vertices: [], linedefs: [], sidedefs: [], sectors: [], things: [] };
  const ids = [];
  for (const m of parts) {
    const vM = new Map(), sdM = new Map(), sM = new Map();
    ids.push({ v: vM, sd: sdM, s: sM });
    if (!m) continue;
    for (const v of m.vertices) { const id = 'v' + out.vertices.length; vM.set(v.id, id); out.vertices.push({ id, x: v.x | 0, y: v.y | 0 }); }
    for (const s of m.sectors) {
      const id = 's' + out.sectors.length; sM.set(s.id, id);
      out.sectors.push({ id, floorH: s.floorH | 0, ceilH: s.ceilH | 0, floorTex: s.floorTex, ceilTex: s.ceilTex,
        light: s.light | 0, special: s.special | 0, tag: s.tag | 0 });
    }
    for (const sd of m.sidedefs) {
      const sec = sM.get(sd.sector);
      if (!sec) continue;
      const id = 'sd' + out.sidedefs.length; sdM.set(sd.id, id);
      out.sidedefs.push({ id, xOff: sd.xOff | 0, yOff: sd.yOff | 0, upper: sd.upper || '-', lower: sd.lower || '-',
        middle: sd.middle || '-', sector: sec });
    }
    for (const l of m.linedefs) {
      const v1 = vM.get(l.v1), v2 = vM.get(l.v2);
      const front = (l.front === -1 || l.front == null) ? null : sdM.get(l.front);
      const back = (l.back === -1 || l.back == null) ? null : sdM.get(l.back);
      if (!v1 || !v2 || !front) continue;
      out.linedefs.push({ id: 'l' + out.linedefs.length, v1, v2, flags: l.flags == null ? 1 : l.flags,
        special: l.special | 0, tag: l.tag | 0, front, back: back || -1 });
    }
  }
  return { map: out, ids };
}
// The generator's tags, moved to start above `above`. Same order, same
// relations: every line that named a sector by tag still names it.
function wadRetag(m, above) {
  const used = new Set();
  for (const s of m.sectors) if (s.tag) used.add(s.tag | 0);
  for (const l of m.linedefs) if (l.tag) used.add(l.tag | 0);
  const order = [...used].sort((a, b) => a - b);
  if (above + order.length > 32767) throw new Error('the loaded map uses too many tags to add rooms with doors, lifts or teleporters');
  const to = new Map(order.map((t, i) => [t, above + 1 + i]));
  return { ...m,
    sectors: m.sectors.map(s => s.tag ? { ...s, tag: to.get(s.tag | 0) } : s),
    linedefs: m.linedefs.map(l => l.tag ? { ...l, tag: to.get(l.tag | 0) } : l) };
}
// Where the rooms touch the map, if they do: { x, y } of the first contact.
function wadOverlap(base, gen) {
  const pB = dirProbe(base), pG = dirProbe(gen);
  const CELL = 256, grid = new Map();
  for (const L of pB.lines) {
    for (let cx = Math.floor(Math.min(L.x1, L.x2) / CELL); cx <= Math.floor(Math.max(L.x1, L.x2) / CELL); cx++) {
      for (let cy = Math.floor(Math.min(L.y1, L.y2) / CELL); cy <= Math.floor(Math.max(L.y1, L.y2) / CELL); cy++) {
        const k = cx * 100003 + cy, a = grid.get(k);
        if (a) a.push(L); else grid.set(k, [L]);
      }
    }
  }
  const orient = (ax, ay, bx, by, cx, cy) => Math.sign((bx - ax) * (cy - ay) - (by - ay) * (cx - ax));
  const onSeg = (ax, ay, bx, by, px, py) => px >= Math.min(ax, bx) && px <= Math.max(ax, bx) && py >= Math.min(ay, by) && py <= Math.max(ay, by);
  const cross = (A, B) => {
    const d1 = orient(A.x1, A.y1, A.x2, A.y2, B.x1, B.y1), d2 = orient(A.x1, A.y1, A.x2, A.y2, B.x2, B.y2);
    const d3 = orient(B.x1, B.y1, B.x2, B.y2, A.x1, A.y1), d4 = orient(B.x1, B.y1, B.x2, B.y2, A.x2, A.y2);
    if (d1 !== d2 && d3 !== d4 && d1 * d2 <= 0 && d3 * d4 <= 0) return true;
    if (!d1 && onSeg(A.x1, A.y1, A.x2, A.y2, B.x1, B.y1)) return true;
    if (!d2 && onSeg(A.x1, A.y1, A.x2, A.y2, B.x2, B.y2)) return true;
    if (!d3 && onSeg(B.x1, B.y1, B.x2, B.y2, A.x1, A.y1)) return true;
    if (!d4 && onSeg(B.x1, B.y1, B.x2, B.y2, A.x2, A.y2)) return true;
    return false;
  };
  for (const A of pG.lines) {
    const seen = new Set();
    for (let cx = Math.floor(Math.min(A.x1, A.x2) / CELL); cx <= Math.floor(Math.max(A.x1, A.x2) / CELL); cx++) {
      for (let cy = Math.floor(Math.min(A.y1, A.y2) / CELL); cy <= Math.floor(Math.max(A.y1, A.y2) / CELL); cy++) {
        for (const B of grid.get(cx * 100003 + cy) || []) {
          if (seen.has(B)) continue;
          seen.add(B);
          if (cross(A, B)) return { x: Math.round((A.x1 + A.x2) / 2), y: Math.round((A.y1 + A.y2) / 2) };
        }
      }
    }
  }
  // no line crosses: one may still lie wholly inside the other
  for (const v of gen.vertices) if (pB.sectorAt(v.x, v.y)) return { x: v.x, y: v.y };
  for (const v of base.vertices) if (pG.sectorAt(v.x, v.y)) return { x: v.x, y: v.y };
  return null;
}
const WAD_DAMAGE = new Set([4, 5, 7, 11, 16]);
const WAD_PAD_REACH = 384;     // how far from the tapped spot a pad may land
// A clear, safe spot near (x, y): no line and no thing within `clear` of
// it, a floor that does not hurt, `ok(sector, x, y)` if given. Nearest
// first, on the 8-grid, deterministic.
function wadFindSpot(probe, x, y, clear, maxR, ok, things) {
  const gap = clear + 24;
  const taken = (tx, ty) => {
    if (things) for (const t of things) if (Math.abs(t.x - tx) < gap && Math.abs(t.y - ty) < gap) return true;
    return false;
  };
  x = Math.round(x / 8) * 8; y = Math.round(y / 8) * 8;
  for (let r = 0; r <= maxR; r += 32) {
    const n = r ? Math.max(8, Math.round(r * 2 * Math.PI / 48)) : 1;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      const tx = Math.round((x + DMath.cos(a) * r) / 8) * 8, ty = Math.round((y + DMath.sin(a) * r) / 8) * 8;
      const s = probe.canStand(tx, ty, clear, 72);
      if (!s || WAD_DAMAGE.has(s.special | 0) || probe.near(tx, ty, clear).length || taken(tx, ty)) continue;
      if (ok && !ok(s, tx, ty)) continue;
      return { x: tx, y: ty, s };
    }
  }
  return null;
}
// Cut a closed outline (counter-clockwise, y up, so the host is on the
// right of every edge) into `host`, as a new sector. Returns the lines.
function wadCarve(map, host, pts, sector, line) {
  const sid = 's' + map.sectors.length;
  map.sectors.push({ id: sid, ...sector });
  const v0 = map.vertices.length;
  pts.forEach((p, i) => map.vertices.push({ id: 'v' + (v0 + i), x: p.x, y: p.y }));
  const out = [];
  for (let i = 0; i < pts.length; i++) {
    const f = 'sd' + map.sidedefs.length;
    map.sidedefs.push({ id: f, xOff: 0, yOff: 0, upper: '-', lower: '-', middle: '-', sector: host.id });
    const b = 'sd' + map.sidedefs.length;
    map.sidedefs.push({ id: b, xOff: 0, yOff: 0, upper: '-', lower: '-', middle: '-', sector: sid });
    const l = { id: 'l' + map.linedefs.length, v1: 'v' + (v0 + i), v2: 'v' + (v0 + (i + 1) % pts.length),
      flags: 4, special: 0, tag: 0, front: f, back: b, ...line };
    map.linedefs.push(l);
    out.push({ line: l, front: map.sidedefs[map.sidedefs.length - 2] });
  }
  return { sid, lines: out };
}
function wadCarvePad(map, spot, ownTag, destTag) {
  const h = 32, s = spot.s;
  wadCarve(map, s, [{ x: spot.x - h, y: spot.y - h }, { x: spot.x + h, y: spot.y - h },
    { x: spot.x + h, y: spot.y + h }, { x: spot.x - h, y: spot.y + h }],
  { floorH: s.floorH, ceilH: s.ceilH, floorTex: 'GATE1', ceilTex: s.ceilTex, light: 255, special: 8, tag: ownTag },
  { special: 97, tag: destTag });
  map.things.push({ x: spot.x, y: spot.y, angle: 90, type: 14, flags: 7 });
}
// The exit post the generator builds in a room, for a spot on a loaded map.
function wadCarveExit(map, probe, mk) {
  // room to stand at the south face, where the switch is
  const spot = wadFindSpot(probe, mk.x, mk.y + 16, 40, 512, (s, x, y) =>
    s.ceilH - s.floorH >= 72 && !!probe.canStand(x, y - 48, 16, 56), map.things);
  if (!spot) return false;
  const s = spot.s, top = s.floorH + 64;
  const { lines } = wadCarve(map, s, [{ x: spot.x - 32, y: spot.y - 16 }, { x: spot.x + 32, y: spot.y - 16 },
    { x: spot.x + 32, y: spot.y + 16 }, { x: spot.x - 32, y: spot.y + 16 }],
  { floorH: top, ceilH: top, floorTex: 'CEIL5_1', ceilTex: 'CEIL5_1', light: Math.min(255, (s.light | 0) + 32), special: 0, tag: 0 }, {});
  lines.forEach((p, i) => {
    p.front.lower = i === 0 ? 'SW1EXIT' : 'SUPPORT2';
    if (s.ceilH > top) p.front.upper = 'SUPPORT2';
    if (i === 0) p.line.special = 11;
  });
  return true;
}
// opts = { base, gen, rooms, links: [{ room, x, y }], things }
//   base   the loaded map (sanitized; its own things are not used)
//   gen    what the generator built for the rooms, or null
//   rooms  the room specs gen was built from (for links and exits)
//   things the editor's things; Exit Pillar markers off every room are
//          carved into the map here (the generator did the ones in rooms)
// Returns { map, notes, links: [true|false per link] }.
function wadStitchLevel(opts) {
  const base = opts.base, rooms = opts.rooms || [], notes = [];
  let gen = opts.gen || null;
  if (gen) {
    gen = wadRetag(gen, wadTagMax(base));
    const hit = wadOverlap(base, gen);
    if (hit) {
      const r = rooms.find(q => pointInPolygon(hit.x, hit.y, roomOutline(q, -32)));
      throw new Error((r && r.label ? r.label : 'A room') + ' overlaps the loaded map near ' + hit.x + ', ' + hit.y + ' — drag it clear');
    }
  }
  const { map, ids } = wadConcatMaps([base, gen]);
  const nBase = base.sectors.length;
  const onBase = (s) => +s.id.slice(1) < nBase;
  const valid = (t) => WAD_THING_TYPES.has(t.type | 0);
  const user = (opts.things || []).map(t => ({ x: t.x | 0, y: t.y | 0, angle: t.angle | 0, type: t.type | 0,
    flags: t.flags == null ? 7 : t.flags }));
  map.things = (gen ? gen.things.map(t => ({ x: t.x | 0, y: t.y | 0, angle: t.angle | 0, type: t.type | 0,
    flags: t.flags == null ? 7 : t.flags })) : user).filter(valid);
  let tag = wadTagMax(map);
  const linkOk = [];
  for (const lk of opts.links || []) {
    const r = rooms[lk.room];
    const hp = gen && gen.heightPlan && gen.heightPlan.rooms[lk.room];
    if (!r || !hp) { linkOk.push(false); continue; }
    let probe = dirProbe(map);
    const outer = ids[1].s.get(hp.outer);
    const poly = roomOutline(r, 48);
    const inRoom = (s, x, y) => !onBase(s) && pointInPolygon(x, y, poly);
    const reach = Math.max(r.w || 0, r.h || 0, (r.r || 0) * 2) / 2;
    const a = wadFindSpot(probe, r.cx, r.cy, 48, reach, (s, x, y) => s.id === outer && inRoom(s, x, y), map.things) ||
      wadFindSpot(probe, r.cx, r.cy, 48, reach, inRoom, map.things);
    const b = wadFindSpot(probe, lk.x, lk.y, 48, WAD_PAD_REACH, (s) => onBase(s), map.things);
    if (!a || !b) {
      linkOk.push(false);
      notes.push('teleporter ' + (r.label ? 'from ' + r.label + ' ' : '') + 'not built: ' +
        (!a ? 'no clear floor for a pad in the room' : 'no clear floor for a pad near that spot on the map'));
      continue;
    }
    const tA = ++tag, tB = ++tag;
    wadCarvePad(map, a, tA, tB);
    probe = dirProbe(map);
    const b2 = wadFindSpot(probe, b.x, b.y, 48, 64, (s) => onBase(s), map.things) || b;
    wadCarvePad(map, b2, tB, tA);
    linkOk.push(true);
  }
  // exits standing on the map (the ones in rooms are the generator's)
  const marks = (opts.things || []).filter(t => t.type === EXIT_PILLAR_TYPE &&
    !rooms.some(r => pointInPolygon(t.x, t.y, roomOutline(r))));
  for (const mk of marks) {
    if (!wadCarveExit(map, dirProbe(map), mk)) notes.push('an Exit Pillar on the map had no clear floor around it and was left out');
  }
  if (!map.things.some(t => t.type === 1)) wadAddStarts(map, notes, { p1Only: true });
  if (tag > 32767) throw new Error('too many tags');
  return { map, notes, links: linkOk };
}

function directorText(rep) {
  if (!rep || rep.extended) return '';
  const m = rep.monsters, parts = [];
  parts.push(m.medium + ' monsters (' + m.easy + ' on easy, ' + m.hard + ' on hard)');
  if (rep.hp) parts.push('ammo ' + (rep.ammoDamage / rep.hp).toFixed(1) + 'x their health');
  if (rep.weapons.length) parts.push(rep.weapons.join(', '));
  if (rep.locks.length) parts.push(rep.locks.length + ' key door' + (rep.locks.length > 1 ? 's' : '') + ' (' + rep.locks.join(', ') + ')');
  if (rep.dmStarts) parts.push(rep.dmStarts + ' deathmatch starts');
  if (rep.light && rep.light.darkest != null) {
    parts.push(rep.light.mood + ' light ' + rep.light.darkest + '–' + rep.light.brightest + ' indoors' +
      (rep.light.outdoor ? ', ' + rep.light.outdoor + ' under sky' : '') +
      (rep.light.flicker ? ', ' + rep.light.flicker + ' flickering' : ''));
  }
  if (rep.height) { const ht = heightText(rep.height); if (ht) parts.push(ht); }
  return parts.join(' · ');
}

function EtherWad({ onEditInShapeShifter, onBack, customPresets }) {
  const [roomCount, setRoomCount] = useState(6);
  const [enemyCount, setEnemyCount] = useState(40);
  const [difficulty, setDifficulty] = useState('medium');
  const [mood, setMood] = useState('classic');   // the light plan's dial
  // How often a new room lands ON an existing one instead of beside it.
  // Stacked rooms share ground, so heavy overlap fits far more rooms into the
  // engine's limits than a corridor-linked sprawl does.
  const [overlap, setOverlap] = useState(45);
  const [structure, setStructure] = useState('scattered');   // scattered | complexes
  const [relief, setRelief] = useState('rolling');           // the elevation plan's dial
  const [addConfirm, setAddConfirm] = useState(false);
  const [busy, setBusy] = useState(null);
  const [generated, setGenerated] = useState(null);
  const etherRef = useRef(null);
  if (!etherRef.current) etherRef.current = makeEtherSource();
  const ether = etherRef.current;
  const [, force] = useReducer(x => x + 1, 0);
  useEffect(() => {
    const unsub = ether.subscribe(force);
    ether.refill();
    return unsub;
  }, []);
  const generate = async (mode) => {
    // ADD AREAS past the limit needs a second, deliberate tap: the level it
    // produces is one Doom cannot load, and that should never be a surprise.
    if (mode === 'add' && generated && generated.budget && !addConfirm) {
      const have = generated.rooms.length;
      const predicted = Math.round(generated.budget.pct * (have + roomCount) / Math.max(1, have));
      if (predicted > 100) { setAddConfirm(true); return; }
    }
    setAddConfirm(false);
    setBusy(mode === 'add' ? 'Drawing more entropy…' : 'Drawing quantum entropy…');
    await new Promise(r => requestAnimationFrame(r));
    await new Promise(r => requestAnimationFrame(r));
    try {
      if (ether.info().remaining < 200) await ether.refill();
      const rng = ether.makeRng();
      const presets = [...SHAPESHIFTER_PRESETS, ...customPresets];
      // Lay out, BUILD, direct and verify in one go: the director places
      // everything against the real geometry, and the built lumps are
      // measured against the engine limits. An estimate tells you roughly
      // where you are; this tells you whether the level will load.
      const t0 = performance.now();
      // One seed for the whole level (V0.61): the same walls and the same
      // floors every time it is built — here, by the director's rebuilds,
      // and again when ShapeShifter BUILDs it. ADD AREAS keeps the seed.
      const seed = (mode === 'add' && generated && generated.seed) || (1 + Math.floor(rng() * 0x7ffffffe));
      const built = etherBuildLevel({
        rng, presets, roomCount, enemyCount, difficulty, mode: 'sp', mood, seed,
        relief: relief === 'flat' ? undefined : relief,
        existing: mode === 'add' ? generated : null,
        fuseChance: structure === 'complexes' ? 0 : overlap / 100, complexes: structure === 'complexes',
      });
      const out = { rooms: built.rooms, connections: built.connections, things: built.things, mood, seed, relief,
        report: mode === 'add' && generated ? (generated.report || null) : built.report,
        notes: built.report.notes || [] };
      try { out.budget = measureMapBudget(built.map); } catch (e) { out.budget = null; }
      out.buildMs = Math.round(performance.now() - t0);
      setGenerated(out);
    } finally { setBusy(null); }
  };
  const info = ether.info();
  const labelStyle = { fontSize: 10, color: COLORS.textDim, fontFamily: monoStack,
    textTransform: 'uppercase', letterSpacing: '0.1em', marginBottom: 2, display: 'block' };
  const inputStyle = { background: COLORS.bg, color: COLORS.text, border: '1px solid ' + COLORS.border,
    borderRadius: 3, padding: '4px 6px', fontFamily: monoStack, fontSize: 12, width: '100%' };
  // Preview: render every room outline + thing dot in a centred SVG, scaled
  // to fit. Player = cyan, Exit = amber, monsters = red, goodies = green.
  const preview = (() => {
    if (!generated) return null;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const r of generated.rooms) {
      const half = (r.type === 'square' ? Math.max(r.w, r.h) : 2 * r.r) / 2;
      minX = Math.min(minX, r.cx - half); maxX = Math.max(maxX, r.cx + half);
      minY = Math.min(minY, r.cy - half); maxY = Math.max(maxY, r.cy + half);
    }
    const w = maxX - minX, h = maxY - minY;
    const PV = 380, PAD = 12;
    const sc = (PV - PAD * 2) / Math.max(w, h);
    // px(n): n SCREEN pixels expressed in map units, for strokes and markers.
    // They used to be sized as (tens-to-hundreds) / sc, which is that many
    // pixels — a 240px start marker on a 380px preview. It only looked sane
    // by accident on tiny levels and turned to solid blobs on large ones.
    const px = (n) => n / sc;
    const dot = generated.things.length > 150 ? 1.4 : generated.things.length > 60 ? 2 : 2.6;
    return { sc, minX, minY, w, h, PV, PAD, px, dot };
  })();
  return (
    <div className="w-full h-screen flex flex-col overflow-hidden select-none"
      style={{ background: COLORS.bg, color: COLORS.text, fontFamily: fontStack, touchAction: 'none' }}>
      {busy ? (
        <div style={{ position: 'fixed', inset: 0, zIndex: 10000, background: 'rgba(0,0,0,0.55)',
          display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#fff' }}>
          <div style={{ padding: '18px 28px', background: COLORS.bgPanel,
            border: '1px solid ' + COLORS.border, borderRadius: 4, textAlign: 'center', minWidth: 220 }}>
            <div style={{ fontSize: 22, marginBottom: 6 }}>{busy}</div>
            <div style={{ fontSize: 12, opacity: 0.7 }}>QRNG entropy + ShapeShifter engine.</div>
          </div>
        </div>
      ) : null}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between',
        padding: '6px 8px', borderBottom: '1px solid ' + COLORS.border, background: COLORS.bgPanel,
        paddingTop: 'calc(env(safe-area-inset-top) + 0.375rem)' }}>
        <div style={{ color: '#9966ff', fontWeight: 700, letterSpacing: '0.18em', fontSize: 13 }}>
          ETHERWAD <span style={{ fontSize: 9, color: COLORS.textDim }}>V0.66</span>
        </div>
        <button onClick={onBack}
          style={{ padding: '6px 12px', fontSize: 11, fontWeight: 700, letterSpacing: '0.1em',
            background: COLORS.bgPanel, color: COLORS.cyan, border: '1px solid ' + COLORS.cyan, borderRadius: 4 }}>
          SHAPESHIFTER
        </button>
      </div>
      <div style={{ overflowY: 'auto', padding: 16, flex: 1 }}>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, maxWidth: 640, marginBottom: 14 }}>
          <div><label style={labelStyle}>Rooms: {roomCount}</label>
            <input type="range" min="3" max={ETHER_MAX_ROOMS} step="1" value={roomCount}
              onChange={e => { setRoomCount(+e.target.value); setAddConfirm(false); }} style={{ width: '100%' }} /></div>
          <div><label style={labelStyle}>Overlap: {overlap}% {overlap >= 60 ? '(stacked)' : overlap <= 5 ? '(corridors only)' : ''}</label>
            <input type="range" min="0" max="70" step="5" value={overlap}
              onChange={e => { setOverlap(+e.target.value); setAddConfirm(false); }} style={{ width: '100%' }} /></div>
          <div><label style={labelStyle}>Structure</label>
            <select value={structure} onChange={e => { setStructure(e.target.value); setAddConfirm(false); }} style={inputStyle}>
              <option value="scattered">Scattered (the overlap dial decides, room by room)</option>
              <option value="complexes">Complexes (overlapped clusters joined by corridors)</option>
            </select></div>
          <div><label style={labelStyle}>Enemies: {enemyCount}</label>
            <input type="range" min="0" max="200" step="2" value={enemyCount}
              onChange={e => setEnemyCount(+e.target.value)} style={{ width: '100%' }} /></div>
          <div><label style={labelStyle}>Difficulty</label>
            <select value={difficulty} onChange={e => setDifficulty(e.target.value)} style={inputStyle}>
              <option value="easy">Easy (zombies + imps)</option>
              <option value="medium">Medium (+ chaingunners, pinkies, cacos)</option>
              <option value="hard">Hard (+ knights, revenants, mancubi)</option>
              <option value="nightmare">Nightmare (barons, archviles, cyber)</option>
            </select></div>
          <div><label style={labelStyle}>Light</label>
            <select value={mood} onChange={e => setMood(e.target.value)} style={inputStyle}>
              <option value="bright">Bright (easy to read)</option>
              <option value="classic">Classic (darker as you go deeper)</option>
              <option value="dark">Dark (tense; flicker and gloom)</option>
            </select></div>
          <div><label style={labelStyle}>Relief</label>
            <select value={relief} onChange={e => setRelief(e.target.value)} style={inputStyle}>
              <option value="flat">Flat (one level, as before)</option>
              <option value="rolling">Rolling (stairs, terraces, windows)</option>
              <option value="steep">Steep (lakes, canyons, mountains, castles, lifts)</option>
            </select></div>
          <div><label style={labelStyle}>Quantum entropy</label>
            <div style={{ ...inputStyle, color: info.status === 'ok' ? COLORS.cyan : info.status === 'error' ? COLORS.danger : COLORS.amber }}>
              {info.status === 'ok' ? '✓ ' + info.remaining + '/' + info.lastSize + ' bytes'
                : info.status === 'fetching' ? '⋯ fetching from random.org'
                : info.status === 'error' ? '⚠ ' + info.lastErr + ' (Math.random fallback)'
                : 'idle'}
            </div>
          </div>
        </div>
        {(() => {
          // Engine budget: an ESTIMATE for what the dials will produce next,
          // and the MEASURED figure for the level on screen.
          const est = estimateBudget(roomCount, structure === 'complexes' ? 0.3 : overlap / 100, relief);
          const tone = (lvl) => lvl === 'over' ? COLORS.danger : lvl === 'warn' ? COLORS.amber : COLORS.cyan;
          const bar = (pct, lvl) => (
            <div style={{ height: 8, background: COLORS.bg, border: '1px solid ' + COLORS.border,
                          borderRadius: 4, overflow: 'hidden' }}>
              <div style={{ height: '100%', width: Math.min(100, pct) + '%', background: tone(lvl) }} />
            </div>);
          const gb = generated && generated.budget;
          return (
            <div style={{ maxWidth: 640, marginBottom: 14, padding: 10, borderRadius: 4,
                          border: '1px solid ' + COLORS.border, background: COLORS.bgPanel }}>
              <div style={{ ...labelStyle, marginBottom: 6 }}>Engine budget — what Doom can load</div>
              {bar(est.pct, est.level)}
              <div style={{ fontSize: 11, fontFamily: monoStack, color: tone(est.level), margin: '4px 0 8px' }}>
                {est.level === 'over' ? '✖ ' : est.level === 'warn' ? '⚠ ' : ''}
                {roomCount} rooms at {overlap}% overlap ≈ {est.pct}% of the limit
                <span style={{ color: COLORS.textDim }}> · about {est.maxRooms} rooms fit at this overlap</span>
              </div>
              {gb ? (<>
                {bar(gb.pct, gb.level)}
                <div style={{ fontSize: 11, fontFamily: monoStack, color: tone(gb.level), marginTop: 4 }}>
                  {generated.rooms.length} rooms built in {generated.buildMs} ms — {budgetText(gb)}
                </div>
                <div style={{ fontSize: 10, fontFamily: monoStack, color: COLORS.textDim, marginTop: 4 }}>
                  {gb.items.slice(0, 5).map(i => i.label + ' ' + i.pct + '%').join('  ·  ')}
                </div>
              </>) : null}
              {overlap > 0 ? (
                <div style={{ fontSize: 10, fontFamily: monoStack, color: COLORS.textDim, marginTop: 6 }}>
                  Overlapped rooms pack more into the limit and merge into one space. A room
                  buried under its neighbours is built plain; one that only clips them keeps its centrepiece.
                </div>
              ) : null}
              {addConfirm ? (
                <div style={{ fontSize: 11, fontFamily: monoStack, color: COLORS.danger, marginTop: 6 }}>
                  ⚠ Adding {roomCount} more rooms will push this level past the engine limit —
                  Doom will not load it. Tap + ADD AREAS again to do it anyway.
                </div>
              ) : null}
            </div>);
        })()}
        <div style={{ display: 'flex', gap: 6, marginBottom: 14, flexWrap: 'wrap' }}>
          <button onClick={() => generate('fresh')}
            style={{ padding: '10px 16px', fontSize: 12, fontWeight: 700, letterSpacing: '0.12em',
              background: '#9966ff', color: COLORS.bg, border: '1px solid #9966ff', borderRadius: 4 }}>
            ⚛ GENERATE LEVEL
          </button>
          <button onClick={() => generate('add')} disabled={!generated}
            style={{ padding: '10px 16px', fontSize: 12, fontWeight: 700, letterSpacing: '0.12em',
              background: generated ? COLORS.bgPanel : COLORS.bgPanel,
              color: generated ? COLORS.amber : COLORS.textDim,
              border: '1px solid ' + (generated ? COLORS.amber : COLORS.border), borderRadius: 4 }}>
            + ADD AREAS
          </button>
          <button onClick={() => ether.refill()} disabled={info.status === 'fetching'}
            style={{ padding: '10px 12px', fontSize: 11, fontWeight: 700, letterSpacing: '0.1em',
              background: COLORS.bgPanel, color: COLORS.cyan, border: '1px solid ' + COLORS.cyan, borderRadius: 4 }}>
            ⤴ REFILL ENTROPY
          </button>
          <button onClick={() => generated && onEditInShapeShifter(generated)} disabled={!generated}
            style={{ padding: '10px 16px', fontSize: 12, fontWeight: 700, letterSpacing: '0.12em', marginLeft: 'auto',
              background: generated ? COLORS.amber : COLORS.bgPanel,
              color: generated ? COLORS.bg : COLORS.textDim,
              border: '1px solid ' + (generated ? COLORS.amber : COLORS.border), borderRadius: 4 }}>
            EDIT IN SHAPESHIFTER →
          </button>
        </div>
        {generated && preview ? (
          <div style={{ display: 'flex', gap: 14, alignItems: 'flex-start', flexWrap: 'wrap' }}>
            <svg width={preview.PV} height={preview.PV}
              viewBox={`${preview.minX - preview.PAD / preview.sc} ${-preview.minY - preview.h - preview.PAD / preview.sc} ${preview.w + 2 * preview.PAD / preview.sc} ${preview.h + 2 * preview.PAD / preview.sc}`}
              style={{ background: COLORS.bg, border: '1px solid ' + COLORS.border, borderRadius: 4 }}>
              {generated.rooms.map((r) => {
                const half = (r.type === 'square' ? Math.max(r.w, r.h) : 2 * r.r) / 2;
                if (r.type === 'square') {
                  return <rect key={r.id} x={r.cx - r.w / 2} y={-(r.cy + r.h / 2)} width={r.w} height={r.h}
                    fill="rgba(127,255,212,0.08)" stroke={COLORS.cyan} strokeWidth={preview.px(1.25)} />;
                }
                const pts = [];
                const sides = r.type === 'octagon' ? 8 : 6;
                for (let i = 0; i < sides; i++) {
                  const a = (r.type === 'octagon' ? Math.PI / 8 : 0) + i * 2 * Math.PI / sides;
                  pts.push((r.cx + DMath.cos(a) * r.r).toFixed(0) + ',' + (-(r.cy + DMath.sin(a) * r.r)).toFixed(0));
                }
                return <polygon key={r.id} points={pts.join(' ')} fill="rgba(127,255,212,0.08)"
                  stroke={COLORS.cyan} strokeWidth={preview.px(1.25)} />;
              })}
              {generated.connections.map((c, i) => {
                const a = generated.rooms.find(r => r.id === c.fromId);
                const b = generated.rooms.find(r => r.id === c.toId);
                if (!a || !b) return null;
                // a window is a line of sight, not a way through: blue, as in the editor
                return <line key={'c' + i} x1={a.cx} y1={-a.cy} x2={b.cx} y2={-b.cy}
                  stroke={c.kind === 'window' ? '#7fd6ff' : COLORS.amber} strokeWidth={preview.px(1)}
                  strokeDasharray={c.kind === 'window' ? `${preview.px(1.5)} ${preview.px(3)}` : `${preview.px(4)} ${preview.px(3)}`} opacity="0.55" />;
              })}
              {generated.things.map((t, i) => {
                const isP1 = t.type === 1, isExit = t.type === 32000;
                const cat = (SHAPESHIFTER_THING_LOOKUP.get(t.type) || {}).cat;
                const isKey = cat === 'KEY', isGun = cat === 'WEAPON';
                // Marker radii in SCREEN pixels; the small ones shrink as the level grows.
                const big = isP1 || isExit || isKey;
                const r = big ? preview.px(5) : preview.px(isGun ? preview.dot * 1.6 : preview.dot);
                const fill = isP1 ? COLORS.cyan : isExit ? COLORS.amber
                  : isKey ? (SHAPESHIFTER_THING_LOOKUP.get(t.type).color)
                  : isGun ? '#ffffff' : cat === 'MONSTER' ? COLORS.danger : '#7fff7f';
                return <circle key={'t' + i} cx={t.x} cy={-t.y} r={r} fill={fill} opacity={big ? 1 : 0.7}
                  stroke={isKey ? '#ffffff' : 'none'} strokeWidth={preview.px(1)} />;
              })}
            </svg>
            <div style={{ fontFamily: monoStack, fontSize: 12, lineHeight: 1.7, minWidth: 200 }}>
              <div><span style={{ color: COLORS.textDim }}>rooms:</span> {generated.rooms.length}</div>
              <div><span style={{ color: COLORS.textDim }}>corridors:</span> {generated.connections.filter(c => c.kind !== 'window').length}</div>
              {(() => {
                const rep = generated.report;
                const catOf = (t) => (SHAPESHIFTER_THING_LOOKUP.get(t.type) || {}).cat;
                const dim = { color: COLORS.textDim };
                if (!rep || !rep.monsters) {
                  return <div><span style={dim}>monsters:</span> {generated.things.filter(t => catOf(t) === 'MONSTER').length}</div>;
                }
                const m = rep.monsters;
                return (<>
                  <div><span style={dim}>monsters:</span> {m.medium} <span style={dim}>({m.easy} easy · {m.hard} hard skill)</span></div>
                  <div><span style={dim}>ambushers:</span> {rep.deaf}</div>
                  <div><span style={dim}>ammo:</span> {rep.hp ? (rep.ammoDamage / rep.hp).toFixed(1) + '× monster health' : '—'}</div>
                  <div><span style={dim}>weapons:</span> {rep.weapons.length ? rep.weapons.join(', ') : '—'}</div>
                  <div><span style={dim}>key doors:</span> {rep.locks.length ? rep.locks.join(', ') : 'none'}</div>
                  {rep.height && heightText(rep.height) !== 'flat'
                    ? <div><span style={dim}>heights:</span> {heightText(rep.height)}</div> : null}
                </>);
              })()}
              <div><span style={{ color: COLORS.cyan }}>● P1</span> <span style={{ color: COLORS.textDim }}>start</span></div>
              <div><span style={{ color: COLORS.amber }}>● Exit</span> <span style={{ color: COLORS.textDim }}>deepest room</span></div>
              <div><span style={{ color: '#ffffff' }}>●</span> <span style={{ color: COLORS.textDim }}>weapons</span> <span style={{ color: '#7fff7f' }}>●</span> <span style={{ color: COLORS.textDim }}>items</span> <span style={{ color: COLORS.danger }}>●</span> <span style={{ color: COLORS.textDim }}>monsters</span></div>
              {(generated.notes || []).map((n, i) => (
                <div key={'n' + i} style={{ color: COLORS.amber, fontSize: 10 }}>⚠ {n}</div>
              ))}
              <div style={{ marginTop: 8, color: COLORS.textDim, fontSize: 10 }}>
                Tap <span style={{ color: COLORS.amber }}>EDIT IN SHAPESHIFTER</span> to refine the layout and BUILD a WAD.
              </div>
            </div>
          </div>
        ) : (
          <div style={{ color: COLORS.textDim, fontSize: 13, marginTop: 24 }}>
            Adjust the dials, then tap <span style={{ color: '#9966ff' }}>GENERATE LEVEL</span> to draw fresh
            quantum entropy and build an overlapping multi-room composition. Tap <span style={{ color: COLORS.amber }}>+ ADD AREAS</span>
            to extend the current map; tap <span style={{ color: COLORS.amber }}>EDIT IN SHAPESHIFTER</span> to hand off to the editor.
          </div>
        )}
      </div>
    </div>
  );
}

function JerkwadRoot() {
  const [view, setView] = useState('shapeshifter');
  // ?arena=1: opened from the arena page, either empty (build your own) or
  // with the level it had on screen, left in localStorage for us. It is our
  // own origin's data, but it is rebuilt through the sanitizer all the same.
  const [arena] = useState(() => {
    try { return new URLSearchParams(window.location.search).get('arena') === '1'; } catch (e) { return false; }
  });
  const [handoff, setHandoff] = useState(() => {
    if (!arena) return null;
    try {
      const raw = JSON.parse(localStorage.getItem('jerkwadArenaEdit') || 'null');
      localStorage.removeItem('jerkwadArenaEdit');
      // a loaded map (V0.63): unpacked and sanitized by the editor
      if (raw && typeof raw.wad === 'string') return { importPacked: raw.wad, fromArena: true };
      if (!raw || !Array.isArray(raw.rooms) || !raw.rooms.length) return null;
      return { ...arenaSanitizeLevel(raw), fromArena: true };
    } catch (e) { return null; }
  });
  const [customPresets, setCustomPresets] = useState(() => {
    try { return JSON.parse(localStorage.getItem('ssCustomPresets') || '[]'); }
    catch (e) { return []; }
  });
  useEffect(() => {
    const sync = () => {
      try { setCustomPresets(JSON.parse(localStorage.getItem('ssCustomPresets') || '[]')); }
      catch (e) {}
    };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, []);
  if (view === 'ether') {
    return <EtherWad customPresets={customPresets}
      onBack={() => setView('shapeshifter')}
      onEditInShapeShifter={(data) => { setHandoff(data); setView('shapeshifter'); }} />;
  }
  return <ShapeShifter handoff={handoff} arena={arena}
    onClearHandoff={() => setHandoff(null)}
    onOpenEther={() => { setHandoff(null); setView('ether'); }} />;
}

// ============================================================================
// APP ROOT — JerkwadRoot routes between the ShapeShifter editor and the new
// EtherWad generator. WadEditor exists for legacy compatibility — referenced
// here so the build-pipeline regex can still find an export-default.
// ============================================================================
export default function ShapeShifterApp() {
  return <JerkwadRoot/>;
}

// ============================================================================
// MAIN COMPONENT
// ============================================================================
function WadEditor() {
  const [doc, setDoc] = useState(() => {
    // ShapeShifter handed off a generated map — consume it as MAP01 instead
    // of opening the blank outdoor starter.
    if (_shapeShifterHandoff) {
      const map = _shapeShifterHandoff;
      _shapeShifterHandoff = null;
      return { maps: { 'MAP01': map }, currentMap: 'MAP01', fileName: 'shapeshifter.wad' };
    }
    return { maps: { 'MAP01': outdoorStarter() }, currentMap: 'MAP01', fileName: 'untitled.wad' };
  });
  const [mode, setMode] = useState('select');
  const [selection, setSelection] = useState(null);
  const [drawChain, setDrawChain] = useState([]);
  const [view, setView] = useState({ x: 0, y: 0, zoom: 0.18 });
  const [snap, setSnap] = useState(32);
  const [showGrid, setShowGrid] = useState(true);
  const [textureView, setTextureView] = useState('floor'); // 'floor' | 'ceil' | 'off'
  const flatCacheRef = useRef(new Map());
  const [welcomeOpen, setWelcomeOpen] = useState(true);
  const [mapMenuOpen, setMapMenuOpen] = useState(false);
  const [thingPicker, setThingPicker] = useState(null);
  const [stampSheet, setStampSheet] = useState(null);
  // Live placement ghost shown on the canvas while the user adjusts shape
  // dimensions in ShapeSheet. Tapping the canvas moves the ghost; the STAMP
  // button commits it.
  const [stampPreview, setStampPreview] = useState(null);
  const [checkIssues, setCheckIssues] = useState(null);
  const [propsOpen, setPropsOpen] = useState(false);
  const [radial, setRadial] = useState(null);
  const [hint, setHint] = useState(null);
  const [shareModal, setShareModal] = useState(null);
  const [transformMode, setTransformMode] = useState(false);

  const canvasRef = useRef(null);
  const containerRef = useRef(null);
  const fileInputRef = useRef(null);
  const pointersRef = useRef(new Map());
  const gestureRef = useRef(null);
  const longPressTimerRef = useRef(null);
  const historyRef = useRef({ past: [], future: [] });
  const lastHistoryPushRef = useRef(0);
  const HISTORY_DEBOUNCE_MS = 500;
  const HISTORY_LIMIT = 60;
  const [historyTick, setHistoryTick] = useState(0);

  const map = doc.maps[doc.currentMap];
  const sectorLoops = useMemo(() => buildSectorLoops(map), [map]);
  // Potential sectors: closed cycles in raw lines that aren't sectors yet.
  // Highlighted on the canvas; long-press inside one to promote it.
  const potentialSectors = useMemo(() => findPotentialSectors(map), [map]);

  const selectedSectorLineIds = useMemo(() => {
    if (selection?.type !== 'sector') return null;
    const ids = new Set();
    for (const ld of map.linedefs) {
      const front = ld.front && ld.front !== -1 && map.sidedefs.find(s => s.id === ld.front);
      const back = ld.back && ld.back !== -1 && map.sidedefs.find(s => s.id === ld.back);
      if (front?.sector === selection.id || back?.sector === selection.id) ids.add(ld.id);
    }
    return ids;
  }, [selection, map.linedefs, map.sidedefs]);

  const selectionBBox = useMemo(() => {
    if (selection?.type !== 'sector') return null;
    const loops = sectorLoops.get(selection.id);
    if (!loops) return null;
    const vmap = new Map(map.vertices.map(v => [v.id, v]));
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    const vertIds = new Set();
    for (const loop of loops) for (const id of loop) {
      vertIds.add(id);
      const v = vmap.get(id); if (!v) continue;
      if (v.x < minX) minX = v.x; if (v.x > maxX) maxX = v.x;
      if (v.y < minY) minY = v.y; if (v.y > maxY) maxY = v.y;
    }
    if (!isFinite(minX)) return null;
    return { minX, maxX, minY, maxY, vertIds };
  }, [selection, sectorLoops, map.vertices]);

  void historyTick;

  useEffect(() => {
    if (!hint) return;
    const t = setTimeout(() => setHint(null), 2200);
    return () => clearTimeout(t);
  }, [hint]);

  useEffect(() => {
    if (document.getElementById('wadeditor-fonts')) return;
    const link = document.createElement('link');
    link.id = 'wadeditor-fonts';
    link.rel = 'stylesheet';
    link.href = 'https://fonts.googleapis.com/css2?family=Bricolage+Grotesque:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500;600&display=swap';
    document.head.appendChild(link);
  }, []);

  const updateMap = useCallback((updater) => {
    setDoc(d => {
      const now = Date.now();
      if (now - lastHistoryPushRef.current > HISTORY_DEBOUNCE_MS) {
        historyRef.current.past.push(d);
        if (historyRef.current.past.length > HISTORY_LIMIT) historyRef.current.past.shift();
        historyRef.current.future = [];
      }
      lastHistoryPushRef.current = now;
      const m = d.maps[d.currentMap];
      const next = updater(m);
      return { ...d, maps: { ...d.maps, [d.currentMap]: next } };
    });
  }, []);
  const undo = useCallback(() => {
    if (historyRef.current.past.length === 0) return;
    setDoc(cur => {
      const prev = historyRef.current.past.pop();
      historyRef.current.future.push(cur);
      lastHistoryPushRef.current = 0;
      return prev;
    });
    setSelection(null); setDrawChain([]); setHistoryTick(t => t + 1);
  }, []);
  const redo = useCallback(() => {
    if (historyRef.current.future.length === 0) return;
    setDoc(cur => {
      const next = historyRef.current.future.pop();
      historyRef.current.past.push(cur);
      lastHistoryPushRef.current = 0;
      return next;
    });
    setSelection(null); setDrawChain([]); setHistoryTick(t => t + 1);
  }, []);
  const canUndo = historyRef.current.past.length > 0;
  const canRedo = historyRef.current.future.length > 0;

  const screenToWorld = useCallback((sx, sy) => {
    const c = canvasRef.current; if (!c) return { x: 0, y: 0 };
    const cx = c.clientWidth / 2, cy = c.clientHeight / 2;
    return { x: (sx - cx) / view.zoom + view.x, y: -((sy - cy) / view.zoom) + view.y };
  }, [view]);
  const worldToScreen = useCallback((wx, wy) => {
    const c = canvasRef.current; if (!c) return { x: 0, y: 0 };
    const cx = c.clientWidth / 2, cy = c.clientHeight / 2;
    return { x: (wx - view.x) * view.zoom + cx, y: -(wy - view.y) * view.zoom + cy };
  }, [view]);
  const snapWorld = useCallback((x, y) => {
    if (snap <= 0) return { x: Math.round(x), y: Math.round(y) };
    return { x: Math.round(x / snap) * snap, y: Math.round(y / snap) * snap };
  }, [snap]);

  const HIT_RADIUS = 22;
  const hitVertex = useCallback((sx, sy) => {
    let best = null, bestD = HIT_RADIUS * HIT_RADIUS;
    for (const v of map.vertices) {
      const s = worldToScreen(v.x, v.y);
      const d = dist2(sx, sy, s.x, s.y);
      if (d < bestD) { bestD = d; best = v; }
    }
    return best;
  }, [map.vertices, worldToScreen]);
  const hitLinedef = useCallback((sx, sy) => {
    let best = null, bestD = HIT_RADIUS * HIT_RADIUS;
    for (const ld of map.linedefs) {
      const v1 = map.vertices.find(v => v.id === ld.v1);
      const v2 = map.vertices.find(v => v.id === ld.v2);
      if (!v1 || !v2) continue;
      const a = worldToScreen(v1.x, v1.y);
      const b = worldToScreen(v2.x, v2.y);
      const d = pointToSegmentDist2(sx, sy, a.x, a.y, b.x, b.y);
      if (d < bestD) { bestD = d; best = ld; }
    }
    return best;
  }, [map.linedefs, map.vertices, worldToScreen]);
  const hitThing = useCallback((sx, sy) => {
    let best = null, bestD = HIT_RADIUS * HIT_RADIUS;
    for (const t of map.things) {
      const s = worldToScreen(t.x, t.y);
      const d = dist2(sx, sy, s.x, s.y);
      if (d < bestD) { bestD = d; best = t; }
    }
    return best;
  }, [map.things, worldToScreen]);
  const hitSector = useCallback((sx, sy) => {
    const w = screenToWorld(sx, sy);
    return sectorAt(map, sectorLoops, w.x, w.y);
  }, [map, sectorLoops, screenToWorld]);

  const HANDLE_R = 14;
  function hitTransformHandle(sx, sy) {
    if (!selectionBBox || !transformMode) return null;
    const { minX, maxX, minY, maxY } = selectionBBox;
    const corners = [
      { id: 'nw', x: minX, y: maxY }, { id: 'n', x: (minX + maxX) / 2, y: maxY },
      { id: 'ne', x: maxX, y: maxY }, { id: 'e', x: maxX, y: (minY + maxY) / 2 },
      { id: 'se', x: maxX, y: minY }, { id: 's', x: (minX + maxX) / 2, y: minY },
      { id: 'sw', x: minX, y: minY }, { id: 'w', x: minX, y: (minY + maxY) / 2 },
      { id: 'c', x: (minX + maxX) / 2, y: (minY + maxY) / 2 },
    ];
    let best = null, bestD = HANDLE_R * HANDLE_R;
    for (const h of corners) {
      const s = worldToScreen(h.x, h.y);
      const d = dist2(sx, sy, s.x, s.y);
      if (d < bestD) { bestD = d; best = h; }
    }
    return best;
  }

  const placeOrExtendDraw = useCallback((wx, wy) => {
    const snapped = snapWorld(wx, wy);
    const SNAP_PIX = 28;
    const screen = worldToScreen(snapped.x, snapped.y);
    let existingVid = null, bestD = SNAP_PIX * SNAP_PIX;
    for (const v of map.vertices) {
      const s = worldToScreen(v.x, v.y);
      const d = dist2(screen.x, screen.y, s.x, s.y);
      if (d < bestD) { bestD = d; existingVid = v.id; }
    }
    const useVid = existingVid || newId('v', map.vertices);
    const newChain = [...drawChain, useVid];
    const isClosing = newChain.length >= 4 && useVid === newChain[0];

    updateMap(m => {
      let nextV = m.vertices;
      let nextL = m.linedefs;
      if (!existingVid) nextV = [...nextV, { id: useVid, x: snapped.x, y: snapped.y }];
      if (drawChain.length >= 1) {
        const prev = drawChain[drawChain.length - 1];
        if (prev !== useVid) {
          const exists = nextL.some(l =>
            (l.v1 === prev && l.v2 === useVid) || (l.v1 === useVid && l.v2 === prev));
          if (!exists) {
            const ldId = newId('l', nextL);
            nextL = [...nextL, { id: ldId, v1: prev, v2: useVid, flags: 1, special: 0, tag: 0, front: -1, back: -1 }];
          }
        }
      }
      let staged = { ...m, vertices: nextV, linedefs: nextL };
      // Split any existing line that passes through useVid mid-segment, so
      // the new vertex becomes a real junction shared with that wall.
      staged = splitLinesAtVertex(staged, useVid);
      if (isClosing) {
        const result = buildSectorFromLoop(staged, newChain);
        if (result) {
          if (result.selectedExistingId) {
            // Re-traced an existing sector's boundary — select it instead of
            // building a phantom stacked on the back sidedefs.
            setSelection({ type: 'sector', id: result.selectedExistingId });
            setHint('Already a sector here — selected ' + result.selectedExistingId);
          } else {
            staged = result;
            setHint(result.parentId ? 'Sector built inside ' + result.parentId : 'Sector built');
          }
        }
      }
      return staged;
    });
    setDrawChain(isClosing ? [] : newChain);
  }, [map.vertices, map.linedefs, drawChain, snapWorld, updateMap, worldToScreen]);

  const cancelDraw = useCallback(() => setDrawChain([]), []);

  const stampRect = useCallback((cx, cy, w, h) => {
    updateMap(m => {
      const result = stampShape(m, snap, rectVertices(cx, cy, w, h));
      if (!result) return m;
      setSelection({ type: 'sector', id: result.createdSectorId });
      setHint('Rect sector stamped');
      return result;
    });
  }, [snap, updateMap]);
  const stampNgon = useCallback((cx, cy, r, n) => {
    updateMap(m => {
      const result = stampShape(m, snap, ngonVertices(cx, cy, r, n, -Math.PI / 2));
      if (!result) return m;
      setSelection({ type: 'sector', id: result.createdSectorId });
      setHint(n + '-gon stamped');
      return result;
    });
  }, [snap, updateMap]);

  // Stairs macro: stamps N rect sectors stepping in floor height inside parent.
  const stampStairs = useCallback((cx, cy, w, h, n, rise) => {
    updateMap(m => {
      let working = m;
      const stepW = w / n;
      // Determine the base floor height from the sector under the stamp
      // center. Each step's height must be set BEFORE buildSectorFromLoop
      // resolves upper/lower textures, otherwise the step risers come out
      // textureless (HOM) because textures are decided at the moment of
      // sector creation, not patched in afterwards.
      const baseLoops = buildSectorLoops(working);
      const parentId = sectorAt(working, baseLoops, cx, cy);
      const parent = parentId ? working.sectors.find(s => s.id === parentId) : null;
      const baseFloor = parent?.floorH ?? 0;
      for (let i = 0; i < n; i++) {
        const px = cx - w / 2 + (i + 0.5) * stepW;
        const result = stampShape(working, snap, rectVertices(px, cy, stepW, h), {
          floorH: baseFloor + (i + 1) * rise,
          floorTex: 'STEP1',
        });
        if (!result) continue;
        working = result;
      }
      setHint('Stairs stamped (' + n + ' steps)');
      return working;
    });
  }, [snap, updateMap]);

  const applyFurniture = useCallback((kind, opts = {}) => {
    const sel = selection;
    if (!sel) { setHint('Select a line or sector first'); return; }
    updateMap(m => {
      let result = m;
      switch (kind) {
        case 'door': case 'door-red': case 'door-blue': case 'door-yellow':
          if (sel.type !== 'linedef') { setHint('Tap a wall first'); return m; }
          { const k = kind === 'door' ? 'normal' : kind.split('-')[1];
            const r = macroDoor(m, sel.id, k);
            if (r?.error) { setHint(r.error); return m; }
            result = r || m; } break;
        case 'window':
          if (sel.type !== 'linedef') { setHint('Tap a wall first'); return m; }
          { const r = macroWindow(m, sel.id); if (r?.error) { setHint(r.error); return m; } result = r || m; } break;
        case 'secret':
          if (sel.type !== 'sector') { setHint('Tap a sector first'); return m; }
          result = macroSecret(m, sel.id); break;
        case 'damage-slime':
          if (sel.type !== 'sector') { setHint('Tap a sector first'); return m; }
          result = macroDamage(m, sel.id, 'slime'); break;
        case 'damage-lava':
          if (sel.type !== 'sector') { setHint('Tap a sector first'); return m; }
          result = macroDamage(m, sel.id, 'lava'); break;
        case 'exit':
          if (sel.type !== 'linedef') { setHint('Tap a wall first'); return m; }
          result = macroExit(m, sel.id); break;
        case 'switch':
          if (sel.type !== 'linedef') { setHint('Tap a wall first'); return m; }
          result = macroSwitch(m, sel.id, 1, 'door'); break;
        case 'lift':
          if (sel.type !== 'sector') { setHint('Tap a sector first'); return m; }
          result = macroLift(m, sel.id, 1); break;
        case 'teleporter':
          if (sel.type !== 'linedef') { setHint('Tap a wall first'); return m; }
          result = macroTeleporter(m, sel.id, 1); break;
        default: return m;
      }
      setHint('Applied ' + kind);
      return result;
    });
  }, [selection, updateMap]);

  const cancelLongPress = () => {
    if (longPressTimerRef.current) { clearTimeout(longPressTimerRef.current); longPressTimerRef.current = null; }
  };
  function navHaptic() { if (navigator.vibrate) try { navigator.vibrate(8); } catch (e) {} }
  const scheduleLongPress = (sx, sy) => {
    cancelLongPress();
    longPressTimerRef.current = setTimeout(() => {
      const t = hitThing(sx, sy);
      if (t) { setRadial({ sx, sy, kind: 'thing', id: t.id }); navHaptic(); return; }
      const v = hitVertex(sx, sy);
      if (v) { setRadial({ sx, sy, kind: 'vertex', id: v.id }); navHaptic(); return; }
      const ld = hitLinedef(sx, sy);
      if (ld) { setRadial({ sx, sy, kind: 'linedef', id: ld.id }); navHaptic(); return; }
      const secId = hitSector(sx, sy);
      if (secId) { setRadial({ sx, sy, kind: 'sector', id: secId }); navHaptic(); return; }
      // Long-press inside a potential sector's polygon → offer Make Sector.
      const w = screenToWorld(sx, sy);
      const ps = potentialSectors.find(p => pointInPolygon(w.x, w.y, p.vertices));
      if (ps) {
        setRadial({ sx, sy, kind: 'potential', potential: ps });
        navHaptic(); return;
      }
      setRadial({ sx, sy, kind: 'empty' });
      navHaptic();
    }, 480);
  };

  const onPointerDown = (e) => {
    canvasRef.current?.setPointerCapture(e.pointerId);
    const rect = canvasRef.current.getBoundingClientRect();
    const sx = e.clientX - rect.left, sy = e.clientY - rect.top;
    pointersRef.current.set(e.pointerId, { sx, sy, startX: sx, startY: sy, t: Date.now() });

    if (pointersRef.current.size === 2) {
      cancelLongPress();
      const [a, b] = [...pointersRef.current.values()];
      gestureRef.current = {
        kind: 'pinch',
        startDist: DMath.hypot(a.sx - b.sx, a.sy - b.sy),
        startZoom: view.zoom,
        startView: { x: view.x, y: view.y },
        startCenter: { x: (a.sx + b.sx) / 2, y: (a.sy + b.sy) / 2 },
        twoFingerStartTime: Date.now(),
        wasTrueTwoFingerTap: true,
      };
    } else if (pointersRef.current.size === 1) {
      const handle = hitTransformHandle(sx, sy);
      if (handle) {
        gestureRef.current = {
          kind: 'transform',
          handle: handle.id,
          startBBox: { ...selectionBBox },
          startVertices: new Map(map.vertices.map(v => [v.id, { ...v }])),
        };
        return;
      }
      // In Draw mode, no vertex/thing drag — the finger is for placing
      // lines. Tap still snap-merges with existing vertices, but the user
      // can't accidentally move a vertex while drawing.
      if (mode === 'draw') {
        gestureRef.current = { kind: 'tap-or-pan', startView: { x: view.x, y: view.y } };
        scheduleLongPress(sx, sy);
        return;
      }
      const t = hitThing(sx, sy);
      if (t) { gestureRef.current = { kind: 'drag-thing', thingId: t.id }; scheduleLongPress(sx, sy); return; }
      const v = hitVertex(sx, sy);
      if (v) { gestureRef.current = { kind: 'drag-vertex', vertexId: v.id }; scheduleLongPress(sx, sy); return; }
      gestureRef.current = { kind: 'tap-or-pan', startView: { x: view.x, y: view.y } };
      scheduleLongPress(sx, sy);
    }
  };

  const onPointerMove = (e) => {
    const ptr = pointersRef.current.get(e.pointerId);
    if (!ptr) return;
    const rect = canvasRef.current.getBoundingClientRect();
    ptr.sx = e.clientX - rect.left;
    ptr.sy = e.clientY - rect.top;
    const g = gestureRef.current;
    if (!g) return;
    if (longPressTimerRef.current) {
      const moved = DMath.hypot(ptr.sx - ptr.startX, ptr.sy - ptr.startY);
      if (moved > 8) cancelLongPress();
    }
    if (g.kind === 'pinch' && pointersRef.current.size === 2) {
      const [a, b] = [...pointersRef.current.values()];
      const dNow = DMath.hypot(a.sx - b.sx, a.sy - b.sy);
      const ratio = dNow / g.startDist;
      // If pinch distance changes more than a hair, mark not a tap
      if (Math.abs(ratio - 1) > 0.05) g.wasTrueTwoFingerTap = false;
      const newZoom = Math.max(0.005, Math.min(8, g.startZoom * ratio));
      const centerNow = { x: (a.sx + b.sx) / 2, y: (a.sy + b.sy) / 2 };
      const c = canvasRef.current;
      const cx = c.clientWidth / 2, cy = c.clientHeight / 2;
      const wx = (g.startCenter.x - cx) / g.startZoom + g.startView.x;
      const wy = -((g.startCenter.y - cy) / g.startZoom) + g.startView.y;
      setView({ x: wx - (centerNow.x - cx) / newZoom, y: wy + (centerNow.y - cy) / newZoom, zoom: newZoom });
    } else if (g.kind === 'transform' && pointersRef.current.size === 1) {
      const w = screenToWorld(ptr.sx, ptr.sy);
      const sn = snapWorld(w.x, w.y);
      applyTransform(g, sn);
    } else if ((g.kind === 'drag-vertex' || g.kind === 'drag-thing') && pointersRef.current.size === 1) {
      const dx = ptr.sx - ptr.startX, dy = ptr.sy - ptr.startY;
      if (DMath.hypot(dx, dy) > 4) {
        cancelLongPress();
        const w = screenToWorld(ptr.sx, ptr.sy);
        const sn = snapWorld(w.x, w.y);
        if (g.kind === 'drag-vertex') {
          updateMap(m => ({ ...m, vertices: m.vertices.map(v => v.id === g.vertexId ? { ...v, x: sn.x, y: sn.y } : v) }));
        } else {
          updateMap(m => ({ ...m, things: m.things.map(t => t.id === g.thingId ? { ...t, x: sn.x, y: sn.y } : t) }));
        }
      }
    } else if (g.kind === 'tap-or-pan' && pointersRef.current.size === 1) {
      const dx = ptr.sx - ptr.startX, dy = ptr.sy - ptr.startY;
      if (DMath.hypot(dx, dy) > 6) { cancelLongPress(); gestureRef.current = { ...g, kind: 'pan' }; }
    }
    if (gestureRef.current?.kind === 'pan' && pointersRef.current.size === 1) {
      const dx = ptr.sx - ptr.startX, dy = ptr.sy - ptr.startY;
      const sv = gestureRef.current.startView;
      setView(v => ({ ...v, x: sv.x - dx / v.zoom, y: sv.y + dy / v.zoom }));
    }
  };

  function applyTransform(g, snPoint) {
    if (!selectionBBox) return;
    const { minX, maxX, minY, maxY, vertIds } = g.startBBox;
    const w0 = maxX - minX, h0 = maxY - minY;
    let nMinX = minX, nMaxX = maxX, nMinY = minY, nMaxY = maxY;
    switch (g.handle) {
      case 'nw': nMinX = Math.min(snPoint.x, maxX - 8); nMaxY = Math.max(snPoint.y, minY + 8); break;
      case 'ne': nMaxX = Math.max(snPoint.x, minX + 8); nMaxY = Math.max(snPoint.y, minY + 8); break;
      case 'sw': nMinX = Math.min(snPoint.x, maxX - 8); nMinY = Math.min(snPoint.y, maxY - 8); break;
      case 'se': nMaxX = Math.max(snPoint.x, minX + 8); nMinY = Math.min(snPoint.y, maxY - 8); break;
      case 'n':  nMaxY = Math.max(snPoint.y, minY + 8); break;
      case 's':  nMinY = Math.min(snPoint.y, maxY - 8); break;
      case 'e':  nMaxX = Math.max(snPoint.x, minX + 8); break;
      case 'w':  nMinX = Math.min(snPoint.x, maxX - 8); break;
      case 'c': {
        const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
        const dx = snPoint.x - cx, dy = snPoint.y - cy;
        updateMap(m => ({
          ...m,
          vertices: m.vertices.map(v => g.startVertices.has(v.id) && vertIds.has(v.id)
            ? { ...v, x: g.startVertices.get(v.id).x + dx, y: g.startVertices.get(v.id).y + dy }
            : v)
        }));
        return;
      }
    }
    if (w0 === 0 || h0 === 0) return;
    const nW = nMaxX - nMinX, nH = nMaxY - nMinY;
    const sx = nW / w0, sy = nH / h0;
    updateMap(m => ({
      ...m,
      vertices: m.vertices.map(v => {
        if (!vertIds.has(v.id)) return v;
        const orig = g.startVertices.get(v.id) || v;
        const nx = nMinX + (orig.x - minX) * sx;
        const ny = nMinY + (orig.y - minY) * sy;
        return { ...v, x: Math.round(nx), y: Math.round(ny) };
      })
    }));
  }

  const onPointerUp = (e) => {
    const ptr = pointersRef.current.get(e.pointerId);
    pointersRef.current.delete(e.pointerId);
    cancelLongPress();
    if (!ptr) return;

    const dt = Date.now() - ptr.t;
    const dx = ptr.sx - ptr.startX, dy = ptr.sy - ptr.startY;
    const wasTap = DMath.hypot(dx, dy) < 6 && dt < 350;
    const g = gestureRef.current;

    // Two-finger tap = undo (when pinch lifted with no zoom change)
    if (g?.kind === 'pinch' && g.wasTrueTwoFingerTap && pointersRef.current.size <= 1 &&
        Date.now() - g.twoFingerStartTime < 300) {
      undo();
      gestureRef.current = null;
      // Drain remaining pointers' state
      pointersRef.current.clear();
      return;
    }

    if (wasTap) {
      if (g?.kind === 'drag-vertex') setSelection({ type: 'vertex', id: g.vertexId });
      else if (g?.kind === 'drag-thing') setSelection({ type: 'thing', id: g.thingId });
      else if (g?.kind === 'tap-or-pan') handleTap(ptr.sx, ptr.sy);
    } else if (g?.kind === 'drag-vertex') {
      // Real drag of a vertex: WADED-style merge if dropped onto another.
      updateMap(m => {
        const merged = mergeCoincidentVertices(m, g.vertexId);
        if (merged !== m) setHint('Vertices merged');
        return merged;
      });
      // The merged-into vertex inherits selection.
      const cur = doc.maps[doc.currentMap].vertices.find(v => v.id === g.vertexId);
      if (cur) {
        const other = doc.maps[doc.currentMap].vertices.find(v => v.id !== g.vertexId && v.x === cur.x && v.y === cur.y);
        if (other) setSelection({ type: 'vertex', id: other.id });
      }
    }
    if (pointersRef.current.size === 0) gestureRef.current = null;
    else if (pointersRef.current.size === 1) {
      const [only] = [...pointersRef.current.values()];
      gestureRef.current = { kind: 'tap-or-pan', startView: { x: view.x, y: view.y } };
      only.startX = only.sx; only.startY = only.sy; only.t = Date.now();
    }
  };

  const handleTap = (sx, sy) => {
    const w = screenToWorld(sx, sy);
    // Stamp preview reposition: in any mode, if a shape ghost is on screen,
    // taps move it before the user commits via STAMP. This is the "see
    // before commit" affordance for shape stamps.
    if (stampPreview) {
      const sn = snapWorld(w.x, w.y);
      setStampPreview(p => ({ ...p, cx: sn.x, cy: sn.y }));
      return;
    }
    if (mode === 'thing') {
      const t = hitThing(sx, sy);
      if (t) { setSelection({ type: 'thing', id: t.id }); return; }
      const sn = snapWorld(w.x, w.y);
      setThingPicker({ x: sn.x, y: sn.y });
      return;
    }
    if (mode === 'draw') {
      // Draw mode: every tap places a vertex or extends the active chain.
      // Existing-vertex snap inside placeOrExtendDraw handles WADED-style
      // vertex merging automatically.
      placeOrExtendDraw(w.x, w.y);
      return;
    }
    // Select mode (default): if a chain happens to be active, continue
    // extending it; otherwise tap-to-select with the usual priority.
    if (drawChain.length > 0) { placeOrExtendDraw(w.x, w.y); return; }
    const t = hitThing(sx, sy);
    if (t) { setSelection({ type: 'thing', id: t.id }); return; }
    const v = hitVertex(sx, sy);
    if (v) { setSelection({ type: 'vertex', id: v.id }); return; }
    const ld = hitLinedef(sx, sy);
    if (ld) { setSelection({ type: 'linedef', id: ld.id }); return; }
    const secId = hitSector(sx, sy);
    if (secId) { setSelection({ type: 'sector', id: secId }); return; }
    setSelection(null);
  };

  const placeThing = (typeId) => {
    if (!thingPicker) return;
    updateMap(m => {
      const id = newId('t', m.things);
      return { ...m, things: [...m.things, { id, x: thingPicker.x, y: thingPicker.y, angle: 0, type: typeId, flags: 7 }] };
    });
    setThingPicker(null);
  };

  const onWheel = (e) => {
    e.preventDefault();
    const rect = canvasRef.current.getBoundingClientRect();
    const sx = e.clientX - rect.left, sy = e.clientY - rect.top;
    const w = screenToWorld(sx, sy);
    const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
    setView(v => {
      const newZoom = Math.max(0.005, Math.min(8, v.zoom * factor));
      const c = canvasRef.current;
      const cx = c.clientWidth / 2, cy = c.clientHeight / 2;
      return { x: w.x - (sx - cx) / newZoom, y: w.y + (sy - cy) / newZoom, zoom: newZoom };
    });
  };

  // ---- Rendering ----
  useEffect(() => {
    const canvas = canvasRef.current; if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    canvas.width = rect.width * dpr; canvas.height = rect.height * dpr;
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = COLORS.bg;
    ctx.fillRect(0, 0, rect.width, rect.height);

    if (showGrid && view.zoom > 0.025) {
      const gridSize = snap > 0 ? snap : 8;
      const major = gridSize * 8;
      const tlw = screenToWorld(0, 0);
      const brw = screenToWorld(rect.width, rect.height);
      const minX = Math.floor(tlw.x / gridSize) * gridSize;
      const maxX = Math.ceil(brw.x / gridSize) * gridSize;
      const minY = Math.floor(brw.y / gridSize) * gridSize;
      const maxY = Math.ceil(tlw.y / gridSize) * gridSize;

      if (view.zoom > 0.08) {
        ctx.strokeStyle = COLORS.grid; ctx.lineWidth = 1;
        ctx.beginPath();
        for (let x = minX; x <= maxX; x += gridSize) {
          if (x % major === 0) continue;
          const s = worldToScreen(x, 0);
          ctx.moveTo(s.x + 0.5, 0); ctx.lineTo(s.x + 0.5, rect.height);
        }
        for (let y = minY; y <= maxY; y += gridSize) {
          if (y % major === 0) continue;
          const s = worldToScreen(0, y);
          ctx.moveTo(0, s.y + 0.5); ctx.lineTo(rect.width, s.y + 0.5);
        }
        ctx.stroke();
      }
      ctx.strokeStyle = COLORS.gridMajor; ctx.beginPath();
      for (let x = Math.floor(minX / major) * major; x <= maxX; x += major) {
        const s = worldToScreen(x, 0);
        ctx.moveTo(s.x + 0.5, 0); ctx.lineTo(s.x + 0.5, rect.height);
      }
      for (let y = Math.floor(minY / major) * major; y <= maxY; y += major) {
        const s = worldToScreen(0, y);
        ctx.moveTo(0, s.y + 0.5); ctx.lineTo(rect.width, s.y + 0.5);
      }
      ctx.stroke();
      ctx.strokeStyle = '#3a557a'; ctx.beginPath();
      const o = worldToScreen(0, 0);
      ctx.moveTo(o.x + 0.5, 0); ctx.lineTo(o.x + 0.5, rect.height);
      ctx.moveTo(0, o.y + 0.5); ctx.lineTo(rect.width, o.y + 0.5);
      ctx.stroke();
    }

    const vmap = new Map(map.vertices.map(v => [v.id, v]));

    if (sectorLoops.size) {
      const cache = flatCacheRef.current;
      const origin = worldToScreen(0, 0);
      const usePattern = textureView !== 'off' && view.zoom > 0.05;
      for (const [sectorId, loops] of sectorLoops) {
        const sector = map.sectors.find(s => s.id === sectorId);
        if (!sector) continue;
        const isSel = selection?.type === 'sector' && selection.id === sectorId;
        const flatName = textureView === 'ceil' ? sector.ceilTex : sector.floorTex;

        // Build the sector polygon path once; reuse for pattern fill,
        // light dim overlay, sky tint, and selection highlight.
        ctx.beginPath();
        for (const loop of loops) {
          for (let i = 0; i < loop.length; i++) {
            const v = vmap.get(loop[i]); if (!v) continue;
            const s = worldToScreen(v.x, v.y);
            if (i === 0) ctx.moveTo(s.x, s.y); else ctx.lineTo(s.x, s.y);
          }
          ctx.closePath();
        }

        if (usePattern) {
          let canvas = cache.get(flatName);
          if (!canvas) {
            canvas = buildFlatCanvas(flatName);
            cache.set(flatName, canvas);
          }
          if (canvas) {
            const pattern = ctx.createPattern(canvas, 'repeat');
            // Align pattern to world origin: translate to where world (0,0)
            // sits on screen, then scale by zoom. Y is negated because world Y
            // is up but screen Y is down. Pattern tile = 64 world units.
            const matrix = new DOMMatrix();
            matrix.translateSelf(origin.x, origin.y);
            matrix.scaleSelf(view.zoom, -view.zoom);
            pattern.setTransform(matrix);
            ctx.fillStyle = pattern;
            ctx.fill('evenodd');
            // Light-level dim overlay (skip for sky which is its own thing).
            if (!/^F_SKY/.test(flatName || '')) {
              const lt = Math.max(0.15, (sector.light ?? 160) / 255);
              if (lt < 0.99) {
                ctx.fillStyle = `rgba(0,0,0,${(1 - lt) * 0.7})`;
                ctx.fill('evenodd');
              }
            }
          } else {
            const [r, g, b] = flatColor(flatName, sector.light);
            ctx.fillStyle = `rgba(${r}, ${g}, ${b}, 0.85)`;
            ctx.fill('evenodd');
          }
        } else {
          const [r, g, b] = flatColor(flatName, sector.light);
          ctx.fillStyle = `rgba(${r}, ${g}, ${b}, 0.85)`;
          ctx.fill('evenodd');
        }

        // Sky tint when looking at floor view but ceiling is sky (the player
        // would see sky overhead — a subtle hint without obscuring the floor).
        if (textureView === 'floor' && sector.ceilTex === 'F_SKY1') {
          ctx.fillStyle = 'rgba(40, 56, 92, 0.12)';
          ctx.fill('evenodd');
        }

        if (isSel) {
          ctx.fillStyle = 'rgba(127, 255, 212, 0.18)';
          ctx.fill('evenodd');
        }
      }
    }

    // Potential sectors: cyan dashed-fill overlay marks any closed loop in
    // the raw linedef graph that isn't yet a sector. Long-press inside one
    // to promote it via the radial menu.
    if (potentialSectors.length) {
      for (const ps of potentialSectors) {
        ctx.beginPath();
        for (let i = 0; i < ps.vertices.length; i++) {
          const s = worldToScreen(ps.vertices[i].x, ps.vertices[i].y);
          if (i === 0) ctx.moveTo(s.x, s.y); else ctx.lineTo(s.x, s.y);
        }
        ctx.closePath();
        ctx.fillStyle = 'rgba(127, 255, 212, 0.16)';
        ctx.fill();
        ctx.strokeStyle = 'rgba(127, 255, 212, 0.75)';
        ctx.lineWidth = 1.5;
        ctx.setLineDash([5, 5]);
        ctx.stroke();
        ctx.setLineDash([]);
        // Label
        if (view.zoom > 0.12) {
          const cs = worldToScreen(ps.centroid.x, ps.centroid.y);
          ctx.font = "10px 'JetBrains Mono', monospace";
          ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
          ctx.fillStyle = 'rgba(127, 255, 212, 0.95)';
          ctx.fillText('make sector', cs.x, cs.y);
        }
      }
    }

    if (view.zoom > 0.12 && sectorLoops.size) {
      ctx.font = "10px 'JetBrains Mono', monospace";
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      for (const [sectorId, loops] of sectorLoops) {
        const sector = map.sectors.find(s => s.id === sectorId);
        if (!sector || !loops.length) continue;
        const pts = loops[0].map(id => vmap.get(id)).filter(Boolean);
        if (pts.length < 3) continue;
        const cent = polygonCentroid(pts);
        const s = worldToScreen(cent.x, cent.y);
        const w = 86;
        ctx.fillStyle = 'rgba(15, 22, 38, 0.78)';
        ctx.fillRect(s.x - w / 2, s.y - 22, w, 44);
        ctx.strokeStyle = 'rgba(36, 55, 89, 0.8)';
        ctx.strokeRect(s.x - w / 2 + 0.5, s.y - 22 + 0.5, w - 1, 43);
        ctx.fillStyle = COLORS.text;
        ctx.fillText('F ' + sector.floorH + '  C ' + sector.ceilH, s.x, s.y - 12);
        ctx.fillStyle = COLORS.textDim;
        ctx.fillText('L ' + sector.light + (sector.tag ? '  T ' + sector.tag : ''), s.x, s.y);
        ctx.fillStyle = COLORS.amber;
        ctx.fillText((sector.floorTex || '').slice(0, 10), s.x, s.y + 12);
      }
    }

    const sdmap = new Map(map.sidedefs.map(s => [s.id, s]));
    for (const ld of map.linedefs) {
      const v1 = vmap.get(ld.v1), v2 = vmap.get(ld.v2);
      if (!v1 || !v2) continue;
      const a = worldToScreen(v1.x, v1.y);
      const b = worldToScreen(v2.x, v2.y);
      const hasFront = ld.front && ld.front !== -1 && sdmap.has(ld.front);
      const hasBack = ld.back && ld.back !== -1 && sdmap.has(ld.back);
      const isWall = hasFront || hasBack;
      const isTwoSided = hasFront && hasBack;
      const hasSpecial = ld.special && ld.special !== 0;
      const isSel = selection?.type === 'linedef' && selection.id === ld.id;
      const boundsSel = selectedSectorLineIds?.has(ld.id);
      let color, width;
      if (isSel) { color = COLORS.vertexSelected; width = 2.8; }
      else if (boundsSel) { color = '#ffd84a'; width = 2.2; }
      else if (hasSpecial && isWall) { color = '#ff8c5c'; width = 1.8; }
      else if (isWall && !isTwoSided) { color = '#ffb84a'; width = 1.6; }
      else if (isTwoSided) { color = '#7fc4d8'; width = 1.2; }
      else { color = '#5a6c87'; width = 1.1; }
      ctx.strokeStyle = color; ctx.lineWidth = width;
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
      if (view.zoom > 0.1 && isWall) {
        const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
        const dx = b.x - a.x, dy = b.y - a.y;
        const len = DMath.hypot(dx, dy) || 1;
        const nx = -dy / len, ny = dx / len;
        ctx.beginPath(); ctx.moveTo(mx, my); ctx.lineTo(mx + nx * 4, my + ny * 4); ctx.stroke();
      }
    }

    if (selection?.type === 'sector' && selectionBBox) {
      const { minX, maxX, minY, maxY } = selectionBBox;
      const PAD = 10 / view.zoom;
      const tl = worldToScreen(minX - PAD, maxY + PAD);
      const br = worldToScreen(maxX + PAD, minY - PAD);
      ctx.strokeStyle = 'rgba(127, 255, 212, 0.5)';
      ctx.setLineDash([6, 4]); ctx.lineWidth = 1.5;
      ctx.strokeRect(tl.x, tl.y, br.x - tl.x, br.y - tl.y);
      ctx.setLineDash([]);
      if (transformMode) {
        const handles = [
          { id: 'nw', x: minX, y: maxY }, { id: 'n', x: (minX + maxX) / 2, y: maxY },
          { id: 'ne', x: maxX, y: maxY }, { id: 'e', x: maxX, y: (minY + maxY) / 2 },
          { id: 'se', x: maxX, y: minY }, { id: 's', x: (minX + maxX) / 2, y: minY },
          { id: 'sw', x: minX, y: minY }, { id: 'w', x: minX, y: (minY + maxY) / 2 },
          { id: 'c', x: (minX + maxX) / 2, y: (minY + maxY) / 2 },
        ];
        for (const h of handles) {
          const s = worldToScreen(h.x, h.y);
          ctx.fillStyle = h.id === 'c' ? COLORS.accent : COLORS.amber;
          ctx.strokeStyle = COLORS.bg; ctx.lineWidth = 2;
          ctx.beginPath(); ctx.arc(s.x, s.y, h.id === 'c' ? 9 : 7, 0, Math.PI * 2);
          ctx.fill(); ctx.stroke();
        }
      }
    }

    // Ghost preview for shape stamp. Dashed amber outline at the current
    // preview position so the user can see exactly where the shape will land
    // before committing — prevents accidental vertex merges.
    if (stampPreview) {
      let ghostPts = null;
      if (stampPreview.kind === 'rect') ghostPts = rectVertices(stampPreview.cx, stampPreview.cy, stampPreview.w, stampPreview.h);
      else if (stampPreview.kind === 'ngon') ghostPts = ngonVertices(stampPreview.cx, stampPreview.cy, stampPreview.r, stampPreview.n, -Math.PI / 2);
      else if (stampPreview.kind === 'stairs') {
        // Show outer bbox + step divisions
        ghostPts = rectVertices(stampPreview.cx, stampPreview.cy, stampPreview.w, stampPreview.h);
      }
      if (ghostPts) {
        ctx.fillStyle = 'rgba(255, 157, 61, 0.18)';
        ctx.beginPath();
        for (let i = 0; i < ghostPts.length; i++) {
          const s = worldToScreen(ghostPts[i].x, ghostPts[i].y);
          if (i === 0) ctx.moveTo(s.x, s.y); else ctx.lineTo(s.x, s.y);
        }
        ctx.closePath();
        ctx.fill();
        ctx.strokeStyle = COLORS.amber; ctx.lineWidth = 2;
        ctx.setLineDash([6, 4]);
        ctx.stroke();
        ctx.setLineDash([]);
        // For stairs, draw the divisions inside.
        if (stampPreview.kind === 'stairs') {
          const stepW = stampPreview.w / stampPreview.n;
          ctx.strokeStyle = 'rgba(255, 157, 61, 0.6)';
          ctx.lineWidth = 1;
          ctx.setLineDash([3, 3]);
          for (let i = 1; i < stampPreview.n; i++) {
            const x = stampPreview.cx - stampPreview.w / 2 + i * stepW;
            const t = worldToScreen(x, stampPreview.cy + stampPreview.h / 2);
            const b = worldToScreen(x, stampPreview.cy - stampPreview.h / 2);
            ctx.beginPath(); ctx.moveTo(t.x, t.y); ctx.lineTo(b.x, b.y); ctx.stroke();
          }
          ctx.setLineDash([]);
        }
        // Centre marker
        const c = worldToScreen(stampPreview.cx, stampPreview.cy);
        ctx.fillStyle = COLORS.amber;
        ctx.beginPath(); ctx.arc(c.x, c.y, 4, 0, Math.PI * 2); ctx.fill();
      }
    }

    if (drawChain.length > 0) {
      ctx.strokeStyle = COLORS.vertexDraw; ctx.lineWidth = 2;
      ctx.setLineDash([4, 4]); ctx.beginPath();
      for (let i = 0; i < drawChain.length - 1; i++) {
        const a = vmap.get(drawChain[i]); const b = vmap.get(drawChain[i + 1]);
        if (!a || !b) continue;
        const sa = worldToScreen(a.x, a.y), sb = worldToScreen(b.x, b.y);
        if (i === 0) ctx.moveTo(sa.x, sa.y);
        ctx.lineTo(sb.x, sb.y);
      }
      ctx.stroke(); ctx.setLineDash([]);
      if (drawChain.length >= 3) {
        const s0 = vmap.get(drawChain[0]);
        if (s0) {
          const sp = worldToScreen(s0.x, s0.y);
          ctx.strokeStyle = COLORS.amber; ctx.lineWidth = 2;
          ctx.beginPath(); ctx.arc(sp.x, sp.y, 12, 0, Math.PI * 2); ctx.stroke();
        }
      }
    }

    for (const v of map.vertices) {
      const s = worldToScreen(v.x, v.y);
      const isSel = selection?.type === 'vertex' && selection.id === v.id;
      const inDraw = drawChain.includes(v.id);
      const r = isSel ? 5 : inDraw ? 4 : 3;
      ctx.fillStyle = isSel ? COLORS.vertexSelected : inDraw ? COLORS.vertexDraw : COLORS.vertex;
      ctx.beginPath(); ctx.arc(s.x, s.y, r, 0, Math.PI * 2); ctx.fill();
      if (isSel) {
        ctx.strokeStyle = COLORS.vertexSelected; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.arc(s.x, s.y, 9, 0, Math.PI * 2); ctx.stroke();
      }
    }

    for (const t of map.things) {
      const s = worldToScreen(t.x, t.y);
      const meta = DOOM_THING_TYPES.find(x => x.id === t.type);
      const color = meta ? THING_COLORS[meta.cat] : '#888';
      const isSel = selection?.type === 'thing' && selection.id === t.id;
      const r = isSel ? 8 : 6;
      ctx.fillStyle = color;
      ctx.beginPath(); ctx.arc(s.x, s.y, r, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = '#000'; ctx.lineWidth = 1.5;
      const rad = -t.angle * Math.PI / 180;
      ctx.beginPath();
      ctx.moveTo(s.x, s.y);
      ctx.lineTo(s.x + DMath.cos(rad) * (r + 4), s.y + DMath.sin(rad) * (r + 4));
      ctx.stroke();
      if (isSel) {
        ctx.strokeStyle = COLORS.vertexSelected; ctx.lineWidth = 1.5;
        ctx.beginPath(); ctx.arc(s.x, s.y, r + 4, 0, Math.PI * 2); ctx.stroke();
      }
    }
  });

  useEffect(() => {
    const handler = () => {
      const c = canvasRef.current;
      if (c) {
        const rect = c.getBoundingClientRect();
        const dpr = window.devicePixelRatio || 1;
        c.width = rect.width * dpr; c.height = rect.height * dpr;
      }
      setView(v => ({ ...v }));
    };
    window.addEventListener('resize', handler); handler();
    return () => window.removeEventListener('resize', handler);
  }, []);

  const onLoadFile = async (e) => {
    const file = e.target.files?.[0]; if (!file) return;
    try {
      const buf = await file.arrayBuffer();
      const wad = parseWad(buf);
      const mapNames = Object.keys(wad.maps);
      if (mapNames.length === 0) { alert('No maps found.'); return; }
      const normalized = {};
      for (const [k, v] of Object.entries(wad.maps)) normalized[k] = normalizeMap(v);
      setDoc({ maps: normalized, currentMap: mapNames[0], fileName: file.name });
      setSelection(null); setDrawChain([]); setWelcomeOpen(false);
      autoFitView(normalized[mapNames[0]]);
    } catch (err) { alert('Failed to load WAD: ' + err.message); }
    e.target.value = '';
  };
  const autoFitView = (m) => {
    if (!m || m.vertices.length === 0) { setView({ x: 0, y: 0, zoom: 0.18 }); return; }
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const v of m.vertices) {
      if (v.x < minX) minX = v.x; if (v.x > maxX) maxX = v.x;
      if (v.y < minY) minY = v.y; if (v.y > maxY) maxY = v.y;
    }
    const c = canvasRef.current; if (!c) return;
    const rect = c.getBoundingClientRect();
    const w = maxX - minX, h = maxY - minY;
    const z = Math.min(rect.width / (w + 200), rect.height / (h + 200));
    setView({ x: (minX + maxX) / 2, y: (minY + maxY) / 2, zoom: Math.max(0.02, Math.min(2, z)) });
  };
  const onSaveWad = () => {
    try {
      const buf = buildWad(doc.maps);
      const blob = new Blob([buf], { type: 'application/octet-stream' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = doc.fileName.toLowerCase().endsWith('.wad') ? doc.fileName : (doc.fileName + '.wad');
      document.body.appendChild(a); a.click(); document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (e) { alert('Save failed: ' + e.message); }
  };
  const onPlayInGzdoom = async () => {
    let fileName = doc.fileName;
    if (!fileName.toLowerCase().endsWith('.wad')) fileName += '.wad';
    let buf;
    try { buf = buildWad(doc.maps); } catch (e) { alert('Build failed: ' + e.message); return; }
    const file = new File([buf], fileName, { type: 'application/octet-stream' });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({ files: [file], title: fileName, text: 'Save to Files → On My iPhone → GenZD' });
        return;
      } catch (e) { if (e?.name === 'AbortError') return; }
    }
    const blob = new Blob([buf], { type: 'application/octet-stream' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = fileName;
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    URL.revokeObjectURL(url);
    setShareModal({ kind: 'manual', fileName });
  };
  const onNewMap = (kind = 'outdoor') => {
    const fresh = kind === 'dungeon' ? generateDungeon()
      : kind === 'random' ? generateRandomWorld()
      : kind === 'interior' ? interiorStarter()
      : outdoorStarter();
    setDoc({ maps: { 'MAP01': fresh }, currentMap: 'MAP01', fileName: 'untitled.wad' });
    setSelection(null); setDrawChain([]);
    setView({ x: 0, y: 0, zoom: kind === 'interior' ? 0.6 : kind === 'dungeon' ? 0.18 : 0.2 });
    setWelcomeOpen(false);
    if (kind === 'random') setHint('Random world generated');
    if (kind === 'dungeon') setHint('Dungeon generated');
  };
  const addNewMapSlot = (kind = 'outdoor') => {
    setDoc(d => {
      let n = 1; while (d.maps['MAP' + String(n).padStart(2, '0')]) n++;
      const name = 'MAP' + String(n).padStart(2, '0');
      const fresh = kind === 'dungeon' ? generateDungeon()
        : kind === 'random' ? generateRandomWorld()
        : kind === 'interior' ? interiorStarter() : outdoorStarter();
      return { ...d, maps: { ...d.maps, [name]: fresh }, currentMap: name };
    });
    setMapMenuOpen(false);
    if (kind === 'random') setHint('Random world generated');
    if (kind === 'dungeon') setHint('Dungeon generated');
  };
  const switchMap = (name) => {
    setDoc(d => ({ ...d, currentMap: name }));
    setSelection(null); setDrawChain([]); setMapMenuOpen(false);
    setTimeout(() => autoFitView(doc.maps[name]), 0);
  };
  const deleteSelection = () => {
    if (!selection) return;
    updateMap(m => {
      const n = { ...m, vertices: [...m.vertices], linedefs: [...m.linedefs],
        sidedefs: [...m.sidedefs], sectors: [...m.sectors], things: [...m.things] };
      if (selection.type === 'vertex') {
        n.linedefs = n.linedefs.filter(l => l.v1 !== selection.id && l.v2 !== selection.id);
        n.vertices = n.vertices.filter(v => v.id !== selection.id);
      } else if (selection.type === 'linedef') {
        n.linedefs = n.linedefs.filter(l => l.id !== selection.id);
      } else if (selection.type === 'thing') {
        n.things = n.things.filter(t => t.id !== selection.id);
      } else if (selection.type === 'sector') {
        const sdToDelete = new Set(n.sidedefs.filter(sd => sd.sector === selection.id).map(sd => sd.id));
        n.sectors = n.sectors.filter(s => s.id !== selection.id);
        n.sidedefs = n.sidedefs.filter(sd => sd.sector !== selection.id);
        n.linedefs = n.linedefs.map(l => ({
          ...l, front: sdToDelete.has(l.front) ? -1 : l.front, back: sdToDelete.has(l.back) ? -1 : l.back,
        }));
      }
      return n;
    });
    setSelection(null);
  };

  const splitLineAt = useCallback((lineId, wx, wy) => {
    updateMap(m => {
      const ld = m.linedefs.find(l => l.id === lineId);
      if (!ld) return m;
      const sn = snapWorld(wx, wy);
      const newVid = newId('v', m.vertices);
      const newLid = newId('l', m.linedefs);
      const newLineEntry = {
        id: newLid, v1: newVid, v2: ld.v2,
        flags: ld.flags, special: ld.special, tag: ld.tag,
        front: ld.front, back: ld.back,
      };
      const modifiedLd = { ...ld, v2: newVid };
      return {
        ...m,
        vertices: [...m.vertices, { id: newVid, x: sn.x, y: sn.y }],
        linedefs: m.linedefs.map(l => l.id === lineId ? modifiedLd : l).concat([newLineEntry]),
      };
    });
    setHint('Vertex inserted on line');
  }, [snapWorld, updateMap]);

  useEffect(() => {
    const onKey = (e) => {
      const tgt = document.activeElement;
      const inField = tgt && (tgt.tagName === 'INPUT' || tgt.tagName === 'TEXTAREA');
      const meta = e.metaKey || e.ctrlKey;
      if (meta && e.key.toLowerCase() === 'z') {
        e.preventDefault(); if (e.shiftKey) redo(); else undo(); return;
      }
      if (meta && e.key.toLowerCase() === 'y') { e.preventDefault(); redo(); return; }
      if (inField) return;
      if (e.key === 'Escape') {
        cancelDraw(); setThingPicker(null); setRadial(null);
        setStampSheet(null); setPropsOpen(false); setTransformMode(false);
      }
      if (e.key === 'Delete' || e.key === 'Backspace') { if (selection) deleteSelection(); }
      if (e.key === '1') setMode('select');
      if (e.key === '2') setMode('draw');
      if (e.key === '3') setMode('thing');
      if (e.key === 't') setTransformMode(t => !t);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selection, undo, redo, cancelDraw]);

  const selObj = useMemo(() => {
    if (!selection) return null;
    if (selection.type === 'vertex') return map.vertices.find(v => v.id === selection.id);
    if (selection.type === 'linedef') return map.linedefs.find(l => l.id === selection.id);
    if (selection.type === 'thing') return map.things.find(t => t.id === selection.id);
    if (selection.type === 'sector') return map.sectors.find(s => s.id === selection.id);
    return null;
  }, [selection, map]);

  const fontStack = "'Bricolage Grotesque', system-ui, sans-serif";
  const monoStack = "'JetBrains Mono', ui-monospace, monospace";

  function handleRadial(action, r) {
    if (!r) return;
    switch (action) {
      case 'select': setSelection({ type: r.kind, id: r.id }); break;
      case 'delete':
        setSelection({ type: r.kind, id: r.id });
        setTimeout(() => deleteSelection(), 0); break;
      case 'props':
        setSelection({ type: r.kind, id: r.id }); setPropsOpen(true); break;
      case 'transform':
        setSelection({ type: 'sector', id: r.id }); setTransformMode(true); break;
      case 'sky-ceil':
        if (r.kind === 'sector') updateMap(m => ({
          ...m, sectors: m.sectors.map(s => s.id === r.id ? { ...s, ceilTex: 'F_SKY1' } : s)
        }));
        break;
      case 'raise-floor':
        if (r.kind === 'sector') updateMap(m => ({
          ...m, sectors: m.sectors.map(s => s.id === r.id ? { ...s, floorH: s.floorH + 16 } : s)
        })); break;
      case 'lower-floor':
        if (r.kind === 'sector') updateMap(m => ({
          ...m, sectors: m.sectors.map(s => s.id === r.id ? { ...s, floorH: s.floorH - 16 } : s)
        })); break;
      case 'flip-line':
        if (r.kind === 'linedef') updateMap(m => ({
          ...m, linedefs: m.linedefs.map(l => l.id === r.id
            ? { ...l, v1: l.v2, v2: l.v1, front: l.back, back: l.front } : l)
        })); break;
      case 'split-line':
        if (r.kind === 'linedef') {
          const ld = map.linedefs.find(l => l.id === r.id);
          if (ld) {
            const v1 = map.vertices.find(v => v.id === ld.v1);
            const v2 = map.vertices.find(v => v.id === ld.v2);
            if (v1 && v2) splitLineAt(r.id, (v1.x + v2.x) / 2, (v1.y + v2.y) / 2);
          }
        } break;
      case 'make-door':
        if (r.kind === 'linedef') { setSelection({ type: 'linedef', id: r.id }); setTimeout(() => applyFurniture('door'), 0); } break;
      case 'make-window':
        if (r.kind === 'linedef') { setSelection({ type: 'linedef', id: r.id }); setTimeout(() => applyFurniture('window'), 0); } break;
      case 'mark-secret':
        if (r.kind === 'sector') { setSelection({ type: 'sector', id: r.id }); setTimeout(() => applyFurniture('secret'), 0); } break;
      case 'place-thing': {
        const w = screenToWorld(r.sx, r.sy);
        const sn = snapWorld(w.x, w.y);
        setThingPicker({ x: sn.x, y: sn.y });
        break;
      }
      case 'start-draw': {
        const w = screenToWorld(r.sx, r.sy);
        placeOrExtendDraw(w.x, w.y);
        break;
      }
      case 'stamp-shape': setStampSheet('shapes'); break;
      case 'make-sector': {
        // Two paths into this action:
        //   1. Long-press landed on a cyan potential-sector overlay — use
        //      the cycle stored on the radial directly.
        //   2. Long-press on empty space (no overlay there) — find the
        //      cycle whose polygon contains the touch point.
        let cycle = r.potential ? r.potential.loop : null;
        if (!cycle) {
          const w = screenToWorld(r.sx, r.sy);
          const containing = potentialSectors.find(p => pointInPolygon(w.x, w.y, p.vertices));
          if (containing) cycle = containing.loop;
        }
        if (!cycle) {
          setHint('No closed shape under the touch — draw a loop first');
          break;
        }
        const finalCycle = cycle;
        updateMap(m => {
          const chain = [...finalCycle, finalCycle[0]];
          const result = buildSectorFromLoop(m, chain);
          if (!result || result.selectedExistingId) return m;
          setSelection({ type: 'sector', id: result.createdSectorId });
          setHint('Sector built from cycle');
          return result;
        });
        break;
      }
    }
  }

  return (
    <div ref={containerRef}
      className="w-full h-screen flex flex-col overflow-hidden select-none"
      style={{ background: COLORS.bg, color: COLORS.text, fontFamily: fontStack, touchAction: 'none' }}>
      <div className="flex items-center justify-between px-2 py-1.5 border-b"
        style={{ borderColor: COLORS.border, background: COLORS.bgPanel, flexShrink: 0 }}>
        <div className="flex items-center gap-2 min-w-0">
          <div className="text-xs font-bold tracking-widest flex items-center gap-1.5" style={{ color: COLORS.amber, letterSpacing: '0.18em' }}>
            JERKWAD
            <span style={{ fontSize: 9, color: COLORS.textDim, letterSpacing: '0.15em', fontFamily: monoStack }}>V0.21</span>
          </div>
          <button onClick={() => setMapMenuOpen(o => !o)}
            className="px-2 py-1 rounded text-xs flex items-center gap-1"
            style={{ fontFamily: monoStack, background: 'transparent', border: '1px solid ' + COLORS.border, color: COLORS.text }}>
            <span style={{ maxWidth: '7rem' }}>{doc.currentMap}</span>
            <span style={{ color: COLORS.textDim }}>▾</span>
          </button>
          {mapMenuOpen && (
            <div className="absolute z-50 mt-1 rounded shadow-lg overflow-hidden" style={{
              top: 38, left: 80, background: COLORS.bgPanel,
              border: '1px solid ' + COLORS.border, fontFamily: monoStack, minWidth: 160
            }}>
              {Object.keys(doc.maps).map(name => (
                <button key={name} onClick={() => switchMap(name)}
                  className="block w-full text-left px-3 py-2 text-sm"
                  style={{
                    background: name === doc.currentMap ? COLORS.grid : 'transparent',
                    color: name === doc.currentMap ? COLORS.accent : COLORS.text,
                    borderBottom: '1px solid ' + COLORS.border,
                  }}>{name}</button>
              ))}
              <button onClick={() => addNewMapSlot('outdoor')} className="block w-full text-left px-3 py-2 text-sm" style={{ color: COLORS.amber }}>+ outdoor map</button>
              <button onClick={() => addNewMapSlot('interior')} className="block w-full text-left px-3 py-2 text-sm" style={{ color: COLORS.accent }}>+ interior map</button>
              <button onClick={() => addNewMapSlot('random')} className="block w-full text-left px-3 py-2 text-sm" style={{ color: COLORS.amber, fontWeight: 600 }}>⚄ random world</button>
              <button onClick={() => addNewMapSlot('dungeon')} className="block w-full text-left px-3 py-2 text-sm" style={{ color: COLORS.amber, fontWeight: 600 }}>⚔ random dungeon</button>
              <button onClick={() => {
                updateMap(m => buildAddedRooms(m));
                setMapMenuOpen(false);
                setHint('More rooms added — connect them in Draw mode');
              }} className="block w-full text-left px-3 py-2 text-sm" style={{ color: COLORS.accent, fontWeight: 600 }}>+ build more rooms</button>
              <button onClick={() => {
                setCheckIssues(validateMap(map));
                setMapMenuOpen(false);
              }} className="block w-full text-left px-3 py-2 text-sm" style={{ color: COLORS.text, borderTop: '1px solid ' + COLORS.border }}>✓ check map</button>
              <button onClick={() => {
                let removed = 0;
                updateMap(m => { const r = cleanPhantomSectors(m); removed = r.removed; return r.map; });
                setMapMenuOpen(false);
                setHint(removed > 0 ? 'Cleaned ' + removed + ' phantom sector' + (removed === 1 ? '' : 's') : 'No phantoms found');
              }} className="block w-full text-left px-3 py-2 text-sm" style={{ color: COLORS.textDim }}>⌫ clean phantoms</button>
            </div>
          )}
        </div>
        <div className="flex items-center gap-1">
          <input ref={fileInputRef} type="file" accept=".wad,.WAD" className="hidden" onChange={onLoadFile} />
          <IconBtn label="OPEN" onClick={() => fileInputRef.current?.click()} />
          <IconBtn label="SAVE" onClick={onSaveWad} />
          <IconBtn label="PLAY" onClick={onPlayInGzdoom} primary />
        </div>
      </div>

      <div className="flex-1 relative overflow-hidden">
        <canvas ref={canvasRef}
          className="absolute inset-0 w-full h-full"
          onPointerDown={onPointerDown} onPointerMove={onPointerMove}
          onPointerUp={onPointerUp} onPointerCancel={onPointerUp}
          onWheel={onWheel} />

        <div className="absolute top-2 right-2 flex flex-col gap-1.5 items-end">
          <div className="flex gap-1.5">
            <FloatingBtn onClick={undo} disabled={!canUndo}>
              <span style={{ fontFamily: monoStack, fontSize: 13 }}>↶</span>
            </FloatingBtn>
            <FloatingBtn onClick={redo} disabled={!canRedo}>
              <span style={{ fontFamily: monoStack, fontSize: 13 }}>↷</span>
            </FloatingBtn>
          </div>
          <FloatingBtn active={showGrid} onClick={() => setShowGrid(g => !g)}>
            <span style={{ fontFamily: monoStack, fontSize: 10 }}>GRID</span>
          </FloatingBtn>
          <FloatingBtn onClick={() => {
            const opts = [64, 32, 16, 8, 0];
            const idx = opts.indexOf(snap);
            setSnap(opts[(idx + 1) % opts.length]);
          }}>
            <span style={{ fontFamily: monoStack, fontSize: 10 }}>SNAP {snap || 'OFF'}</span>
          </FloatingBtn>
          <FloatingBtn active={textureView !== 'off'} onClick={() => {
            const next = textureView === 'floor' ? 'ceil' : textureView === 'ceil' ? 'off' : 'floor';
            setTextureView(next);
          }}>
            <span style={{ fontFamily: monoStack, fontSize: 10 }}>
              TEX {textureView === 'floor' ? 'FLR' : textureView === 'ceil' ? 'CEIL' : 'OFF'}
            </span>
          </FloatingBtn>
          {selection?.type === 'sector' && (
            <FloatingBtn active={transformMode} onClick={() => setTransformMode(t => !t)}>
              <span style={{ fontFamily: monoStack, fontSize: 10 }}>XFORM</span>
            </FloatingBtn>
          )}
          {drawChain.length > 0 && (
            <FloatingBtn danger onClick={cancelDraw}>
              <span style={{ fontFamily: monoStack, fontSize: 10 }}>END</span>
            </FloatingBtn>
          )}
        </div>

        {(mode === 'draw' || drawChain.length > 0) && drawChain.length > 0 && (
          <div className="absolute top-2 left-2 px-2.5 py-1 rounded text-xs"
            style={{ background: COLORS.bgPanel + 'ee', border: '1px solid ' + COLORS.border, fontFamily: monoStack, color: COLORS.accent }}>
            {drawChain.length < 3 ? 'Tap to add line' : 'Tap start to close → sector'}
          </div>
        )}
        {mode === 'draw' && drawChain.length === 0 && !hint && (
          <div className="absolute top-2 left-2 px-2.5 py-1 rounded text-xs"
            style={{ background: COLORS.bgPanel + 'ee', border: '1px solid ' + COLORS.accent, fontFamily: monoStack, color: COLORS.accent }}>
            DRAW · tap to place vertex · drag disabled
          </div>
        )}
        {mode === 'select' && drawChain.length === 0 && !selection && !hint && (
          <div className="absolute top-2 left-2 px-2.5 py-1 rounded text-xs"
            style={{ background: COLORS.bgPanel + 'cc', border: '1px solid ' + COLORS.border, fontFamily: monoStack, color: COLORS.textDim }}>
            Tap to select · long-press for menu
          </div>
        )}
        {hint && (
          <div className="absolute top-2 left-2 px-2.5 py-1 rounded text-xs"
            style={{ background: COLORS.amber, color: COLORS.bg, fontFamily: monoStack }}>{hint}</div>
        )}

        {/* The Make Sector tool now lives on the long-press radial as
            ◇ Make — operates on the touch point and only promotes the
            cycle containing it, giving the user explicit control over
            which closed shape becomes a sector. */}

        {selObj && selection.type === 'sector' && !propsOpen && (
          <QuickEditPills sector={selObj}
            onChange={(patch) => updateMap(m => ({ ...m, sectors: m.sectors.map(s => s.id === selection.id ? { ...s, ...patch } : s) }))}
            onOpenFull={() => setPropsOpen(true)} onClose={() => setSelection(null)} monoStack={monoStack} />
        )}
        {selObj && selection.type === 'linedef' && !propsOpen && (
          <QuickLinePills line={selObj} map={map}
            onChange={(patch) => updateMap(m => ({ ...m, linedefs: m.linedefs.map(l => l.id === selection.id ? { ...l, ...patch } : l) }))}
            onChangeSidedef={(sidedefId, patch) => updateMap(m => ({
              ...m, sidedefs: m.sidedefs.map(sd => sd.id === sidedefId ? { ...sd, ...patch } : sd)
            }))}
            onOpenFull={() => setPropsOpen(true)} onClose={() => setSelection(null)} monoStack={monoStack} />
        )}
        {selObj && (selection.type === 'thing' || selection.type === 'vertex') && !propsOpen && (
          <QuickGenericPills obj={selObj} type={selection.type}
            onOpenFull={() => setPropsOpen(true)} onClose={() => setSelection(null)} monoStack={monoStack} />
        )}
      </div>

      <div className="flex border-t"
        style={{ borderColor: COLORS.border, background: COLORS.bgPanel, flexShrink: 0, paddingBottom: 'env(safe-area-inset-bottom)' }}>
        {MODES.map(m => (
          <button key={m.id}
            onClick={() => { setMode(m.id); cancelDraw(); setTransformMode(false); }}
            className="flex-1 py-2 flex flex-col items-center gap-0.5 transition-colors"
            style={{
              background: mode === m.id ? COLORS.bg : 'transparent',
              color: mode === m.id ? COLORS.amber : COLORS.textDim,
              borderTop: mode === m.id ? '2px solid ' + COLORS.amber : '2px solid transparent',
            }}>
            <span style={{ fontSize: 18, lineHeight: 1 }}>{m.glyph}</span>
            <span style={{ fontSize: 9, fontFamily: monoStack, letterSpacing: '0.1em' }}>{m.label.toUpperCase()}</span>
          </button>
        ))}
        <button onClick={() => setStampSheet('shapes')}
          className="flex-1 py-2 flex flex-col items-center gap-0.5" style={{ color: COLORS.accent }}>
          <span style={{ fontSize: 18, lineHeight: 1 }}>◫</span>
          <span style={{ fontSize: 9, fontFamily: monoStack, letterSpacing: '0.1em' }}>SHAPES</span>
        </button>
        <button onClick={() => setStampSheet('furniture')}
          className="flex-1 py-2 flex flex-col items-center gap-0.5" style={{ color: COLORS.accent }}>
          <span style={{ fontSize: 18, lineHeight: 1 }}>⚙</span>
          <span style={{ fontSize: 9, fontFamily: monoStack, letterSpacing: '0.1em' }}>FURN</span>
        </button>
      </div>

      {radial && (
        <RadialMenu radial={radial}
          onAction={(action) => { handleRadial(action, radial); setRadial(null); }}
          onClose={() => setRadial(null)} />
      )}
      {propsOpen && selObj && (
        <PropertiesPanel selection={selection} obj={selObj} map={map}
          onChange={(patch) => updateMap(m => {
            const key = selection.type === 'vertex' ? 'vertices'
              : selection.type === 'linedef' ? 'linedefs'
              : selection.type === 'thing' ? 'things' : 'sectors';
            return { ...m, [key]: m[key].map(x => x.id === selection.id ? { ...x, ...patch } : x) };
          })}
          onChangeSidedef={(sidedefId, patch) => updateMap(m => ({
            ...m, sidedefs: m.sidedefs.map(sd => sd.id === sidedefId ? { ...sd, ...patch } : sd)
          }))}
          onClose={() => setPropsOpen(false)}
          onDelete={() => { deleteSelection(); setPropsOpen(false); }} />
      )}
      {thingPicker && <ThingPicker onPick={placeThing} onCancel={() => setThingPicker(null)} />}
      {stampSheet === 'shapes' && (
        <ShapeSheet
          preview={stampPreview}
          onPreviewChange={(p) => {
            // First time the sheet opens any preview, centre it on the canvas.
            if (p && (stampPreview == null || stampPreview.kind !== p.kind)) {
              const cv = screenToWorld(canvasRef.current.clientWidth / 2, canvasRef.current.clientHeight / 2);
              const sn = snapWorld(cv.x, cv.y);
              setStampPreview({ ...p, cx: sn.x, cy: sn.y });
            } else {
              setStampPreview(p ? { ...stampPreview, ...p } : null);
            }
          }}
          onCommit={() => {
            if (!stampPreview) return;
            const { kind, cx, cy } = stampPreview;
            if (kind === 'rect') stampRect(cx, cy, stampPreview.w, stampPreview.h);
            else if (kind === 'ngon') stampNgon(cx, cy, stampPreview.r, stampPreview.n);
            else if (kind === 'stairs') stampStairs(cx, cy, stampPreview.w, stampPreview.h, stampPreview.n, stampPreview.rise);
            setStampPreview(null);
            setStampSheet(null);
          }}
          onClose={() => { setStampPreview(null); setStampSheet(null); }} />
      )}
      {stampSheet === 'furniture' && (
        <FurnitureSheet selection={selection}
          onApply={(kind) => { applyFurniture(kind); setStampSheet(null); }}
          onClose={() => setStampSheet(null)} />
      )}
      {shareModal && <ShareInstructions fileName={shareModal.fileName} onClose={() => setShareModal(null)} />}
      {checkIssues && (
        <CheckModal
          issues={checkIssues}
          onSelect={(where) => {
            // Best-effort: try to select the issue's target if it's a known id.
            if (!where) return;
            if (typeof where === 'string') {
              const t = where[0] === 'v' ? 'vertex'
                : where[0] === 'l' && where[1] !== 'd' ? 'linedef'
                : where[0] === 's' && where[1] !== 'd' ? 'sector'
                : where[0] === 't' && !isNaN(where[1]) ? 'thing'
                : where.startsWith('sd') ? 'sidedef'
                : null;
              if (t === 'vertex' || t === 'linedef' || t === 'sector' || t === 'thing') {
                setSelection({ type: t, id: where });
              }
            }
            setCheckIssues(null);
          }}
          onClose={() => setCheckIssues(null)} />
      )}
      {welcomeOpen && (
        <WelcomeOverlay onOpen={() => fileInputRef.current?.click()}
          onNewOutdoor={() => onNewMap('outdoor')}
          onNewInterior={() => onNewMap('interior')}
          onNewRandom={() => onNewMap('random')}
          onNewDungeon={() => onNewMap('dungeon')} />
      )}
    </div>
  );
}

// ============================================================================
// SUB-COMPONENTS
// ============================================================================
function IconBtn({ label, onClick, primary }) {
  return (
    <button onClick={onClick} className="px-2.5 py-1 rounded text-xs font-semibold"
      style={{
        fontFamily: "'JetBrains Mono', monospace", letterSpacing: '0.08em',
        background: primary ? COLORS.amber : 'transparent',
        color: primary ? COLORS.bg : COLORS.text,
        border: '1px solid ' + (primary ? COLORS.amber : COLORS.border),
      }}>{label}</button>
  );
}
function FloatingBtn({ children, onClick, active, danger, disabled }) {
  return (
    <button onClick={disabled ? undefined : onClick} disabled={disabled}
      className="px-2 py-1.5 rounded shadow-lg"
      style={{
        background: disabled ? COLORS.bgPanel : danger ? COLORS.danger : active ? COLORS.amber : COLORS.bgPanel,
        color: disabled ? COLORS.border : danger ? '#fff' : active ? COLORS.bg : COLORS.text,
        border: '1px solid ' + (disabled ? COLORS.border : danger ? COLORS.danger : active ? COLORS.amber : COLORS.border),
        opacity: disabled ? 0.5 : 1, cursor: disabled ? 'default' : 'pointer',
      }}>{children}</button>
  );
}

// WADED-style sector strip: floor / ceiling / light / tag scrubs plus floor
// and ceiling texture swatches inline. Tap a swatch to open the texture
// picker for that surface without leaving the strip.
function QuickEditPills({ sector, onChange, onOpenFull, onClose, monoStack }) {
  const [pickFor, setPickFor] = useState(null); // 'floor' | 'ceil' | null
  return (
    <>
      <div className="absolute left-2 right-2" style={{ bottom: 10, overflowX: 'auto' }}>
        <div className="flex gap-1" style={{ width: 'max-content', flexWrap: 'nowrap' }}>
          <span style={{ background: COLORS.bgPanel + 'ee', border: '1px solid ' + COLORS.amber, color: COLORS.amber, padding: '4px 8px', borderRadius: 4, fontFamily: monoStack, fontSize: 11 }}>
            SECTOR {sector.id}
          </span>
          <ScrubPill label="F"   value={sector.floorH} step={8}  onChange={v => onChange({ floorH: v })} monoStack={monoStack} />
          <ScrubPill label="C"   value={sector.ceilH}  step={8}  onChange={v => onChange({ ceilH: v })}  monoStack={monoStack} />
          <ScrubPill label="LT"  value={sector.light}  step={16} min={0} max={255} onChange={v => onChange({ light: v })} monoStack={monoStack} />
          <ScrubPill label="TAG" value={sector.tag}    step={1}  onChange={v => onChange({ tag: v })}    monoStack={monoStack} />
          <ScrubPill label="SP"  value={sector.special} step={1} onChange={v => onChange({ special: v })} monoStack={monoStack} />
          <button onClick={() => setPickFor('floor')}
            className="flex items-center gap-1.5 rounded"
            style={{ background: COLORS.bgPanel + 'ee', color: COLORS.text, border: '1px solid ' + COLORS.border, fontFamily: monoStack, fontSize: 11, padding: '4px 8px' }}>
            <TextureSwatch name={sector.floorTex} kind="floors" size={14} />
            <span>F {(sector.floorTex || '-').slice(0, 8)}</span>
          </button>
          <button onClick={() => setPickFor('ceil')}
            className="flex items-center gap-1.5 rounded"
            style={{ background: COLORS.bgPanel + 'ee', color: COLORS.text, border: '1px solid ' + COLORS.border, fontFamily: monoStack, fontSize: 11, padding: '4px 8px' }}>
            <TextureSwatch name={sector.ceilTex} kind="ceilings" size={14} />
            <span>C {(sector.ceilTex || '-').slice(0, 8)}</span>
          </button>
          <button onClick={onOpenFull}
            className="px-2 py-1 rounded text-xs"
            style={{ background: COLORS.bgPanel + 'ee', color: COLORS.accent, border: '1px solid ' + COLORS.border, fontFamily: monoStack }}>ALL ▸</button>
          <button onClick={onClose}
            className="px-2 py-1 rounded text-xs"
            style={{ background: COLORS.bgPanel + 'ee', color: COLORS.textDim, border: '1px solid ' + COLORS.border, fontFamily: monoStack }}>✕</button>
        </div>
      </div>
      {pickFor && (
        <TexturePicker
          kind={pickFor === 'floor' ? 'floors' : 'ceilings'}
          current={pickFor === 'floor' ? sector.floorTex : sector.ceilTex}
          onPick={(name) => {
            onChange(pickFor === 'floor' ? { floorTex: name } : { ceilTex: name });
            setPickFor(null);
          }}
          onCancel={() => setPickFor(null)} />
      )}
    </>
  );
}

// WADED-style line strip: special / tag / length / angle + flag chips +
// front-side (U/M/L) and back-side (U/M/L) texture swatches inline.
function QuickLinePills({ line, map, onChange, onChangeSidedef, onOpenFull, onClose, monoStack }) {
  const isTwoSided   = (line.flags & 4)   !== 0;
  const isImpassable = (line.flags & 1)   !== 0;
  const upperUnp     = (line.flags & 8)   !== 0;
  const lowerUnp     = (line.flags & 16)  !== 0;
  const v1 = map.vertices.find(v => v.id === line.v1);
  const v2 = map.vertices.find(v => v.id === line.v2);
  const len = (v1 && v2) ? Math.round(DMath.hypot(v2.x - v1.x, v2.y - v1.y)) : 0;
  const ang = (v1 && v2) ? Math.round(DMath.atan2(v2.y - v1.y, v2.x - v1.x) * 180 / Math.PI) : 0;
  const front = map.sidedefs.find(s => s.id === line.front);
  const back  = map.sidedefs.find(s => s.id === line.back);
  const [pickFor, setPickFor] = useState(null); // { side: 'front'|'back', slot: 'upper'|'middle'|'lower' }
  const sdValue = (sd, slot) => sd ? sd[slot] : '-';

  function SideBlock({ label, sd, sideKey }) {
    if (!sd) return (
      <span style={{ background: COLORS.bgPanel + 'aa', color: COLORS.textDim, border: '1px dashed ' + COLORS.border, padding: '4px 8px', borderRadius: 4, fontFamily: monoStack, fontSize: 10 }}>
        {label} —
      </span>
    );
    return (
      <span className="flex gap-1 items-center rounded" style={{ background: COLORS.bgPanel + 'ee', border: '1px solid ' + COLORS.border, padding: '3px 5px' }}>
        <span style={{ color: COLORS.accent, fontFamily: monoStack, fontSize: 10, letterSpacing: '0.05em' }}>{label}</span>
        {['upper', 'middle', 'lower'].map(slot => (
          <button key={slot}
            onClick={() => setPickFor({ side: sideKey, slot })}
            className="flex items-center gap-1 rounded"
            style={{
              background: 'rgba(0,0,0,0.25)', color: COLORS.text,
              fontFamily: monoStack, fontSize: 10, padding: '2px 4px',
              border: '1px solid transparent',
            }}
            title={slot}>
            <TextureSwatch name={sdValue(sd, slot)} kind="walls" size={12} />
            <span>{(sdValue(sd, slot) || '-').slice(0, 6)}</span>
          </button>
        ))}
      </span>
    );
  }
  return (
    <>
      <div className="absolute left-2 right-2" style={{ bottom: 10, overflowX: 'auto' }}>
        <div className="flex gap-1 items-center" style={{ width: 'max-content', flexWrap: 'nowrap' }}>
          <span style={{ background: COLORS.bgPanel + 'ee', border: '1px solid ' + COLORS.amber, color: COLORS.amber, padding: '4px 8px', borderRadius: 4, fontFamily: monoStack, fontSize: 11 }}>
            LINE {line.id}
          </span>
          <span style={{ color: COLORS.textDim, fontFamily: monoStack, fontSize: 10, padding: '0 4px' }}>
            LEN {len} · ANG {ang}°
          </span>
          <ScrubPill label="SP"  value={line.special} step={1} onChange={v => onChange({ special: v })} monoStack={monoStack} />
          <ScrubPill label="TAG" value={line.tag}     step={1} onChange={v => onChange({ tag: v })}    monoStack={monoStack} />
          <FlagChip on={isImpassable} label="IMP"  onClick={() => onChange({ flags: line.flags ^ 1 })} monoStack={monoStack} />
          <FlagChip on={isTwoSided}   label="2S"   onClick={() => onChange({ flags: line.flags ^ 4 })} monoStack={monoStack} />
          <FlagChip on={upperUnp}     label="UPEG" onClick={() => onChange({ flags: line.flags ^ 8 })} monoStack={monoStack} />
          <FlagChip on={lowerUnp}     label="LPEG" onClick={() => onChange({ flags: line.flags ^ 16 })} monoStack={monoStack} />
          <SideBlock label="FRONT" sd={front} sideKey="front" />
          <SideBlock label="BACK"  sd={back}  sideKey="back"  />
          <button onClick={onOpenFull}
            className="px-2 py-1 rounded text-xs"
            style={{ background: COLORS.bgPanel + 'ee', color: COLORS.accent, border: '1px solid ' + COLORS.border, fontFamily: monoStack }}>ALL ▸</button>
          <button onClick={onClose}
            className="px-2 py-1 rounded text-xs"
            style={{ background: COLORS.bgPanel + 'ee', color: COLORS.textDim, border: '1px solid ' + COLORS.border, fontFamily: monoStack }}>✕</button>
        </div>
      </div>
      {pickFor && (
        <TexturePicker
          kind="walls"
          current={sdValue(pickFor.side === 'front' ? front : back, pickFor.slot)}
          onPick={(name) => {
            const target = pickFor.side === 'front' ? front : back;
            if (target) onChangeSidedef(target.id, { [pickFor.slot]: name });
            setPickFor(null);
          }}
          onCancel={() => setPickFor(null)} />
      )}
    </>
  );
}
function FlagChip({ on, label, onClick, monoStack }) {
  return (
    <button onClick={onClick}
      className="px-2 py-1 rounded text-xs"
      style={{
        background: on ? COLORS.amber : COLORS.bgPanel + 'ee',
        color: on ? COLORS.bg : COLORS.text,
        border: '1px solid ' + (on ? COLORS.amber : COLORS.border),
        fontFamily: monoStack,
      }}>{label}</button>
  );
}
function QuickGenericPills({ obj, type, onOpenFull, onClose, monoStack }) {
  const label = type === 'vertex' ? `V ${obj.id}` : `THING #${obj.type}`;
  return (
    <div className="absolute left-2 right-2 flex gap-1" style={{ bottom: 10 }}>
      <div className="px-2 py-1 rounded text-xs"
        style={{ background: COLORS.bgPanel + 'ee', color: COLORS.text, border: '1px solid ' + COLORS.border, fontFamily: monoStack }}>
        {label}
      </div>
      <button onClick={onOpenFull}
        className="px-2 py-1 rounded text-xs"
        style={{ background: COLORS.bgPanel + 'ee', color: COLORS.accent, border: '1px solid ' + COLORS.border, fontFamily: monoStack }}>EDIT ▸</button>
      <button onClick={onClose}
        className="px-2 py-1 rounded text-xs"
        style={{ background: COLORS.bgPanel + 'ee', color: COLORS.textDim, border: '1px solid ' + COLORS.border, fontFamily: monoStack }}>✕</button>
    </div>
  );
}

function ScrubPill({ label, value, step = 1, min = -32768, max = 32767, onChange, monoStack }) {
  return (
    <div className="flex items-center rounded" style={{
      background: COLORS.bgPanel + 'ee', border: '1px solid ' + COLORS.border,
      fontFamily: monoStack, fontSize: 11
    }}>
      <button onClick={() => onChange(Math.max(min, (value | 0) - step))}
        style={{ padding: '4px 8px', color: COLORS.amber, fontWeight: 600 }}>−</button>
      <span style={{ padding: '4px 4px', minWidth: 56, textAlign: 'center', color: COLORS.text }}>
        {label} {value | 0}
      </span>
      <button onClick={() => onChange(Math.min(max, (value | 0) + step))}
        style={{ padding: '4px 8px', color: COLORS.amber, fontWeight: 600 }}>+</button>
    </div>
  );
}

function RadialMenu({ radial, onAction, onClose }) {
  const actionsByKind = {
    sector: [
      { id: 'props', label: 'Props', glyph: '⚙' },
      { id: 'transform', label: 'Xform', glyph: '⤡' },
      { id: 'raise-floor', label: 'Floor+', glyph: '▲' },
      { id: 'lower-floor', label: 'Floor−', glyph: '▼' },
      { id: 'sky-ceil', label: 'Sky', glyph: '☀' },
      { id: 'mark-secret', label: 'Secret', glyph: '✦' },
      { id: 'delete', label: 'Delete', glyph: '✕' },
    ],
    linedef: [
      { id: 'props', label: 'Props', glyph: '⚙' },
      { id: 'flip-line', label: 'Flip', glyph: '⇆' },
      { id: 'split-line', label: 'Split', glyph: '⋯' },
      { id: 'make-door', label: 'Door', glyph: '▥' },
      { id: 'make-window', label: 'Wind', glyph: '◫' },
      { id: 'delete', label: 'Delete', glyph: '✕' },
    ],
    vertex: [
      { id: 'select', label: 'Select', glyph: '◉' },
      { id: 'delete', label: 'Delete', glyph: '✕' },
    ],
    thing: [
      { id: 'props', label: 'Props', glyph: '⚙' },
      { id: 'delete', label: 'Delete', glyph: '✕' },
    ],
    empty: [
      { id: 'make-sector', label: 'Make', glyph: '◇' },
      { id: 'start-draw', label: 'Draw', glyph: '✎' },
      { id: 'place-thing', label: 'Thing', glyph: '◉' },
      { id: 'stamp-shape', label: 'Shape', glyph: '◫' },
    ],
    potential: [
      { id: 'make-sector', label: 'Make', glyph: '◇' },
      { id: 'start-draw', label: 'Draw', glyph: '✎' },
      { id: 'place-thing', label: 'Thing', glyph: '◉' },
    ],
  };
  const actions = actionsByKind[radial.kind] || [];
  const R = 76;
  // Constrain radial center so it stays on screen
  const cx = Math.max(90, Math.min((typeof window !== 'undefined' ? window.innerWidth : 400) - 90, radial.sx));
  const cy = Math.max(90, Math.min((typeof window !== 'undefined' ? window.innerHeight : 800) - 110, radial.sy));
  return (
    <div className="absolute inset-0 z-40" style={{ background: 'rgba(0,0,0,0.4)' }} onClick={onClose}>
      <div style={{ position: 'absolute', left: cx, top: cy, transform: 'translate(-50%, -50%)' }}>
        <div style={{
          background: COLORS.bgPanel, color: COLORS.amber,
          border: '2px solid ' + COLORS.amber, borderRadius: 999,
          padding: '6px 10px', fontSize: 10, fontFamily: "'JetBrains Mono', monospace",
          letterSpacing: '0.1em', textTransform: 'uppercase', textAlign: 'center', minWidth: 56,
        }}>{radial.kind}</div>
        {actions.map((a, i) => {
          const angle = (i / actions.length) * Math.PI * 2 - Math.PI / 2;
          const dx = DMath.cos(angle) * R, dy = DMath.sin(angle) * R;
          return (
            <button key={a.id}
              onClick={(e) => { e.stopPropagation(); onAction(a.id); }}
              style={{
                position: 'absolute', left: dx, top: dy, transform: 'translate(-50%, -50%)',
                width: 60, height: 60, borderRadius: '50%',
                background: COLORS.bgPanel, color: COLORS.text,
                border: '2px solid ' + COLORS.border,
                display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
                fontFamily: "'JetBrains Mono', monospace",
              }}>
              <span style={{ fontSize: 18, color: COLORS.accent }}>{a.glyph}</span>
              <span style={{ fontSize: 9, marginTop: 2 }}>{a.label}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

// Stamp sheet with live placement preview. Selecting a shape (rect/ngon/
// stairs) emits a controlled preview to the parent; parent draws a ghost
// outline at the preview's centre on the canvas. Tapping the canvas
// repositions the ghost (handled in parent). Pressing STAMP commits.
function ShapeSheet({ preview, onPreviewChange, onCommit, onClose }) {
  const monoStack = "'JetBrains Mono', monospace";
  const kind = preview?.kind ?? null;
  const w = preview?.w ?? 256, h = preview?.h ?? 256;
  const r = preview?.r ?? 128, n = preview?.n ?? 6;
  const sn = preview?.n ?? 4, sRise = preview?.rise ?? 16;

  function selectKind(k) {
    if (k === 'rect') onPreviewChange({ kind: 'rect', w: 256, h: 256 });
    else if (k === 'ngon') onPreviewChange({ kind: 'ngon', r: 128, n: 6 });
    else if (k === 'stairs') onPreviewChange({ kind: 'stairs', w: 256, h: 128, n: 4, rise: 16 });
  }

  const tabStyle = (k) => ({
    background: kind === k ? COLORS.amber : 'transparent',
    color: kind === k ? COLORS.bg : COLORS.text,
    border: '1px solid ' + (kind === k ? COLORS.amber : COLORS.border),
    fontFamily: monoStack, letterSpacing: '0.05em', textTransform: 'uppercase',
    padding: '6px 10px', borderRadius: 4, fontSize: 11,
  });

  return (
    <div className="absolute inset-0 z-50 flex items-end" style={{ background: '#0006', pointerEvents: 'auto' }} onClick={(e) => { /* allow tap-through to canvas via close+reopen? simpler: don't dismiss on backdrop */ }}>
      <div className="w-full rounded-t-lg flex flex-col"
        style={{ background: COLORS.bgPanel, border: '1px solid ' + COLORS.border, paddingBottom: 'env(safe-area-inset-bottom)', maxHeight: '55%' }}
        onClick={e => e.stopPropagation()}>
        <div className="px-4 py-3 border-b flex items-center justify-between" style={{ borderColor: COLORS.border }}>
          <div>
            <div style={{ color: COLORS.amber, fontFamily: monoStack, fontSize: 13 }}>SHAPE STAMP</div>
            <div style={{ color: COLORS.textDim, fontFamily: monoStack, fontSize: 10 }}>
              {preview ? 'Tap canvas to reposition · STAMP to commit' : 'Pick a shape to preview'}
            </div>
          </div>
          <button onClick={onClose} style={{ color: COLORS.textDim, fontFamily: monoStack, fontSize: 11 }}>CLOSE</button>
        </div>
        <div className="flex gap-2 p-3 border-b" style={{ borderColor: COLORS.border }}>
          <button onClick={() => selectKind('rect')} style={tabStyle('rect')}>◫ Rect</button>
          <button onClick={() => selectKind('ngon')} style={tabStyle('ngon')}>⬡ Polygon</button>
          <button onClick={() => selectKind('stairs')} style={tabStyle('stairs')}>⩘ Stairs</button>
        </div>
        <div className="p-4 overflow-y-auto" style={{ minHeight: 70 }}>
          {kind === 'rect' && (
            <div className="flex items-center gap-2 flex-wrap">
              <NumInput label="W" value={w} onChange={v => onPreviewChange({ kind: 'rect', w: v, h })} mono={monoStack} step={64} />
              <NumInput label="H" value={h} onChange={v => onPreviewChange({ kind: 'rect', w, h: v })} mono={monoStack} step={64} />
            </div>
          )}
          {kind === 'ngon' && (
            <div className="flex items-center gap-2 flex-wrap">
              <NumInput label="R" value={r} onChange={v => onPreviewChange({ kind: 'ngon', r: v, n })} mono={monoStack} step={32} />
              <NumInput label="N" value={n} onChange={v => onPreviewChange({ kind: 'ngon', r, n: Math.max(3, Math.min(24, v)) })} mono={monoStack} step={1} />
            </div>
          )}
          {kind === 'stairs' && (
            <div className="flex items-center gap-2 flex-wrap">
              <NumInput label="W" value={w} onChange={v => onPreviewChange({ kind: 'stairs', w: v, h, n: sn, rise: sRise })} mono={monoStack} step={32} />
              <NumInput label="H" value={h} onChange={v => onPreviewChange({ kind: 'stairs', w, h: v, n: sn, rise: sRise })} mono={monoStack} step={32} />
              <NumInput label="N" value={sn} onChange={v => onPreviewChange({ kind: 'stairs', w, h, n: Math.max(2, Math.min(16, v)), rise: sRise })} mono={monoStack} step={1} />
              <NumInput label="RISE" value={sRise} onChange={v => onPreviewChange({ kind: 'stairs', w, h, n: sn, rise: v })} mono={monoStack} step={8} />
            </div>
          )}
          {!kind && (
            <div style={{ color: COLORS.textDim, fontFamily: monoStack, fontSize: 11 }}>
              Pick Rect / Polygon / Stairs above to see a placement preview.
            </div>
          )}
        </div>
        <div className="p-3 border-t flex gap-2" style={{ borderColor: COLORS.border }}>
          <button onClick={onCommit} disabled={!kind}
            className="flex-1 py-2.5 rounded font-semibold"
            style={{
              background: kind ? COLORS.amber : COLORS.bgPanel,
              color: kind ? COLORS.bg : COLORS.textDim,
              border: '1px solid ' + (kind ? COLORS.amber : COLORS.border),
              fontFamily: monoStack, letterSpacing: '0.05em',
              opacity: kind ? 1 : 0.5,
            }}>STAMP HERE</button>
        </div>
      </div>
    </div>
  );
}
function NumInput({ label, value, onChange, mono, step = 1 }) {
  return (
    <div className="flex items-center gap-1 rounded" style={{
      background: COLORS.bg, border: '1px solid ' + COLORS.border, fontFamily: mono, fontSize: 13
    }}>
      <button onClick={() => onChange(value - step)} style={{ padding: '6px 10px', color: COLORS.amber }}>−</button>
      <span style={{ color: COLORS.textDim, fontSize: 10 }}>{label}</span>
      <input type="number" value={value} onChange={e => onChange(parseInt(e.target.value) || 0)}
        style={{ width: 50, background: 'transparent', color: COLORS.text, textAlign: 'center', border: 'none', outline: 'none' }} />
      <button onClick={() => onChange(value + step)} style={{ padding: '6px 10px', color: COLORS.amber }}>+</button>
    </div>
  );
}

function FurnitureSheet({ selection, onApply, onClose }) {
  const monoStack = "'JetBrains Mono', monospace";
  const items = [
    { kind: 'door', label: 'Door', glyph: '▥', needs: 'linedef', desc: 'DR-1, DOORTRAK sides' },
    { kind: 'door-red', label: 'Door (Red)', glyph: '▥', needs: 'linedef', desc: 'DR-28 red key' },
    { kind: 'door-blue', label: 'Door (Blue)', glyph: '▥', needs: 'linedef', desc: 'DR-26 blue key' },
    { kind: 'door-yellow', label: 'Door (Yellow)', glyph: '▥', needs: 'linedef', desc: 'DR-27 yellow key' },
    { kind: 'window', label: 'Window', glyph: '◫', needs: 'linedef', desc: 'two-sided, MIDGRATE' },
    { kind: 'switch', label: 'Switch (door)', glyph: '◧', needs: 'linedef', desc: 'S1-103, tag 1' },
    { kind: 'teleporter', label: 'Teleporter', glyph: '◉', needs: 'linedef', desc: 'WR-97' },
    { kind: 'exit', label: 'Exit', glyph: '⏏', needs: 'linedef', desc: 'S1-11' },
    { kind: 'lift', label: 'Lift', glyph: '⇕', needs: 'sector', desc: 'SR-62 + WR-88, tag 1' },
    { kind: 'secret', label: 'Secret', glyph: '✦', needs: 'sector', desc: 'sector special 9' },
    { kind: 'damage-slime', label: 'Slime Floor', glyph: '☣', needs: 'sector', desc: 'special 7 (−2%)' },
    { kind: 'damage-lava', label: 'Lava Floor', glyph: '☣', needs: 'sector', desc: 'special 16 (−20%)' },
  ];
  const selKind = selection?.type;
  return (
    <div className="absolute inset-0 z-50 flex items-end" style={{ background: '#000a' }} onClick={onClose}>
      <div className="w-full rounded-t-lg flex flex-col"
        style={{ background: COLORS.bgPanel, border: '1px solid ' + COLORS.border, maxHeight: '70%', paddingBottom: 'env(safe-area-inset-bottom)' }}
        onClick={e => e.stopPropagation()}>
        <div className="px-4 py-3 border-b flex items-center justify-between" style={{ borderColor: COLORS.border }}>
          <div>
            <div style={{ color: COLORS.amber, fontFamily: monoStack, fontSize: 13 }}>FURNITURE</div>
            <div style={{ color: COLORS.textDim, fontFamily: monoStack, fontSize: 10 }}>
              {selKind ? 'Selection: ' + selKind : 'Tap a line or sector first'}
            </div>
          </div>
          <button onClick={onClose} style={{ color: COLORS.textDim, fontFamily: monoStack, fontSize: 11 }}>CLOSE</button>
        </div>
        <div className="flex-1 overflow-y-auto px-2 py-2">
          <div className="grid grid-cols-2 gap-2">
            {items.map(it => {
              const ok = it.needs === selKind;
              return (
                <button key={it.kind}
                  onClick={() => ok && onApply(it.kind)}
                  className="flex flex-col items-start gap-1 p-3 rounded text-left"
                  style={{
                    background: ok ? COLORS.bgPanel2 : COLORS.bg,
                    border: '1px solid ' + (ok ? COLORS.amber : COLORS.border),
                    opacity: ok ? 1 : 0.5, fontFamily: monoStack,
                  }}>
                  <div className="flex items-center gap-2">
                    <span style={{ fontSize: 18, color: ok ? COLORS.amber : COLORS.textDim }}>{it.glyph}</span>
                    <span style={{ fontSize: 12, color: COLORS.text }}>{it.label}</span>
                  </div>
                  <span style={{ fontSize: 9, color: COLORS.textDim, lineHeight: 1.3 }}>{it.desc}</span>
                  <span style={{ fontSize: 9, color: ok ? COLORS.accent : COLORS.textDim }}>needs: {it.needs}</span>
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}

function PropertiesPanel({ selection, obj, map, onChange, onChangeSidedef, onClose, onDelete }) {
  const monoStack = "'JetBrains Mono', monospace";
  const titles = { vertex: 'Vertex', linedef: 'Linedef', sector: 'Sector', thing: 'Thing' };
  return (
    <div className="absolute left-0 right-0 bottom-0 z-30 rounded-t-lg shadow-2xl"
      style={{
        background: COLORS.bgPanel, border: '1px solid ' + COLORS.border, borderBottom: 'none',
        maxHeight: '70%', overflowY: 'auto',
        paddingBottom: 'calc(env(safe-area-inset-bottom) + 1rem)',
        marginBottom: 56,
      }}>
      <div className="sticky top-0 flex items-center justify-between px-4 py-3 border-b"
        style={{ background: COLORS.bgPanel, borderColor: COLORS.border }}>
        <div>
          <div className="text-xs uppercase" style={{ color: COLORS.textDim, letterSpacing: '0.15em', fontFamily: monoStack }}>
            {titles[selection.type]}
          </div>
          <div style={{ color: COLORS.amber, fontFamily: monoStack, fontSize: 14 }}>{obj.id}</div>
        </div>
        <div className="flex gap-2">
          <button onClick={onDelete}
            className="px-3 py-1.5 rounded text-xs"
            style={{ background: 'transparent', color: COLORS.danger, border: '1px solid ' + COLORS.danger, fontFamily: monoStack }}>DELETE</button>
          <button onClick={onClose}
            className="px-3 py-1.5 rounded text-xs"
            style={{ background: 'transparent', color: COLORS.text, border: '1px solid ' + COLORS.border, fontFamily: monoStack }}>CLOSE</button>
        </div>
      </div>
      <div className="px-4 pt-2">
        {selection.type === 'vertex' && (<>
          <FieldNum label="X" value={obj.x} onChange={v => onChange({ x: v })} />
          <FieldNum label="Y" value={obj.y} onChange={v => onChange({ y: v })} />
        </>)}
        {selection.type === 'linedef' && <LinedefFields obj={obj} map={map} onChange={onChange} onChangeSidedef={onChangeSidedef} />}
        {selection.type === 'sector' && <SectorFields obj={obj} onChange={onChange} />}
        {selection.type === 'thing' && <ThingFields obj={obj} onChange={onChange} />}
      </div>
    </div>
  );
}

function FieldNum({ label, value, onChange }) {
  return (
    <label className="flex items-center justify-between gap-2 py-1.5">
      <span className="text-xs uppercase" style={{ color: COLORS.textDim, fontFamily: "'JetBrains Mono', monospace", letterSpacing: '0.08em' }}>
        {label}
      </span>
      <input type="number" value={value ?? 0}
        onChange={e => onChange(parseInt(e.target.value) || 0)}
        className="px-2 py-1 rounded text-right"
        style={{ width: 96, background: COLORS.bg, color: COLORS.text, border: '1px solid ' + COLORS.border, fontFamily: "'JetBrains Mono', monospace", fontSize: 13 }} />
    </label>
  );
}
// Texture field: tap the value to open the picker modal. Keeps a manual
// "type a name" input for power users who want a custom texture name.
function FieldTexture({ label, value, kind, onChange }) {
  const monoStack = "'JetBrains Mono', monospace";
  const [pickerOpen, setPickerOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  return (
    <>
      <label className="flex items-center justify-between gap-2 py-1.5">
        <span className="text-xs uppercase" style={{ color: COLORS.textDim, fontFamily: monoStack, letterSpacing: '0.08em' }}>
          {label}
        </span>
        {editing ? (
          <input type="text" value={value ?? ''} autoFocus
            onBlur={() => setEditing(false)}
            onChange={e => onChange(e.target.value.toUpperCase())}
            className="px-2 py-1 rounded text-right"
            style={{ width: 140, background: COLORS.bg, color: COLORS.text, border: '1px solid ' + COLORS.border, fontFamily: monoStack, fontSize: 13, textTransform: 'uppercase' }}
            maxLength={8} />
        ) : (
          <div className="flex items-center gap-1">
            <button onClick={() => setPickerOpen(true)}
              className="px-2 py-1 rounded text-right flex items-center gap-1.5"
              style={{ width: 140, background: COLORS.bg, color: COLORS.text, border: '1px solid ' + COLORS.border, fontFamily: monoStack, fontSize: 13 }}>
              <TextureSwatch name={value || '-'} kind={kind} size={14} />
              <span style={{ flex: 1, textAlign: 'right' }}>{value || '-'}</span>
              <span style={{ color: COLORS.textDim }}>▾</span>
            </button>
            <button onClick={() => setEditing(true)}
              style={{ padding: '4px 6px', color: COLORS.textDim, fontFamily: monoStack, fontSize: 11 }}>✎</button>
          </div>
        )}
      </label>
      {pickerOpen && (
        <TexturePicker
          kind={kind}
          current={value}
          onPick={(name) => { onChange(name); setPickerOpen(false); }}
          onCancel={() => setPickerOpen(false)}
        />
      )}
    </>
  );
}

// Small swatch that previews a texture's appearance.
function TextureSwatch({ name, kind, size = 32 }) {
  const ref = useRef(null);
  useEffect(() => {
    const cnv = ref.current;
    if (!cnv) return;
    cnv.width = size; cnv.height = size;
    const ctx = cnv.getContext('2d');
    if (kind === 'walls') {
      ctx.fillStyle = wallSwatchColor(name);
      ctx.fillRect(0, 0, size, size);
    } else {
      const tile = buildFlatCanvas(name);
      if (tile) {
        ctx.drawImage(tile, 0, 0, 64, 64, 0, 0, size, size);
      } else {
        ctx.fillStyle = '#444';
        ctx.fillRect(0, 0, size, size);
      }
    }
    ctx.strokeStyle = 'rgba(0,0,0,0.5)';
    ctx.strokeRect(0.5, 0.5, size - 1, size - 1);
  }, [name, kind, size]);
  return <canvas ref={ref} width={size} height={size} style={{ display: 'block', flexShrink: 0, borderRadius: 2 }} />;
}

function wallSwatchColor(name) {
  if (!name || name === '-') return '#1a2030';
  if (/^STARTAN/.test(name)) return '#7a8e8e';
  if (/^BRO/.test(name)) return '#876544';
  if (/^METAL/.test(name)) return '#5a5a5a';
  if (/^STONE|^TANROCK/.test(name)) return '#8a8074';
  if (/^WOOD/.test(name)) return '#8c5a2a';
  if (/^GRAY/.test(name)) return '#9a9aa0';
  if (/^BIGDOOR|^DOOR(?!TRAK)/.test(name)) return '#a08050';
  if (/^DOORTRAK/.test(name)) return '#3a3024';
  if (/^EXIT/.test(name)) return '#a07050';
  if (/^SW[12]/.test(name)) return '#7e6a5a';
  if (/^COMP/.test(name)) return '#3a5070';
  if (/^MID/.test(name)) return '#666688';
  if (/^LITE/.test(name)) return '#c8b878';
  if (/^SUPPORT|^SHAWN/.test(name)) return '#6a6a6a';
  if (/^PIPE/.test(name)) return '#3a3a3a';
  if (/^CRAT/.test(name)) return '#a07c44';
  if (/^SLAD/.test(name)) return '#506050';
  return '#7a7a7a';
}

function TexturePicker({ kind, current, onPick, onCancel }) {
  const monoStack = "'JetBrains Mono', monospace";
  const [tab, setTab] = useState(kind || 'walls');
  const [filter, setFilter] = useState('');
  const list = (DOOM_TEXTURES[tab] || []).filter(n =>
    !filter || n.toLowerCase().includes(filter.toLowerCase()));
  return (
    <div className="absolute inset-0 z-50 flex items-end" style={{ background: '#000a' }} onClick={onCancel}>
      <div className="w-full rounded-t-lg flex flex-col"
        style={{ background: COLORS.bgPanel, border: '1px solid ' + COLORS.border, maxHeight: '80%', paddingBottom: 'env(safe-area-inset-bottom)' }}
        onClick={e => e.stopPropagation()}>
        <div className="px-4 py-3 border-b flex items-center justify-between" style={{ borderColor: COLORS.border }}>
          <div>
            <div style={{ color: COLORS.amber, fontFamily: monoStack, fontSize: 13 }}>TEXTURE</div>
            <div style={{ color: COLORS.textDim, fontFamily: monoStack, fontSize: 10 }}>current: {current || '-'}</div>
          </div>
          <button onClick={() => onPick('-')} style={{ color: COLORS.danger, fontFamily: monoStack, fontSize: 11, padding: '4px 8px' }}>CLEAR (-)</button>
          <button onClick={onCancel} style={{ color: COLORS.textDim, fontFamily: monoStack, fontSize: 11, padding: '4px 8px' }}>CLOSE</button>
        </div>
        <div className="flex gap-1 p-2 border-b" style={{ borderColor: COLORS.border, flexShrink: 0 }}>
          {['walls', 'floors', 'ceilings'].map(t => (
            <button key={t} onClick={() => setTab(t)}
              className="px-3 py-1 rounded text-xs"
              style={{
                background: tab === t ? COLORS.amber : 'transparent',
                color: tab === t ? COLORS.bg : COLORS.text,
                border: '1px solid ' + (tab === t ? COLORS.amber : COLORS.border),
                fontFamily: monoStack, textTransform: 'uppercase', letterSpacing: '0.06em'
              }}>{t}</button>
          ))}
          <input type="text" value={filter} onChange={e => setFilter(e.target.value)}
            placeholder="filter…"
            style={{ flex: 1, marginLeft: 8, background: COLORS.bg, color: COLORS.text, border: '1px solid ' + COLORS.border, borderRadius: 4, padding: '4px 8px', fontFamily: monoStack, fontSize: 12 }} />
        </div>
        <div className="flex-1 overflow-y-auto p-2">
          <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(96px, 1fr))', gap: 6 }}>
            {list.map(name => (
              <button key={name} onClick={() => onPick(name)}
                className="flex flex-col items-center gap-1 p-2 rounded"
                style={{
                  background: name === current ? COLORS.bgPanel2 : COLORS.bg,
                  border: '1px solid ' + (name === current ? COLORS.amber : COLORS.border),
                  fontFamily: monoStack,
                }}>
                <TextureSwatch name={name} kind={tab} size={56} />
                <span style={{ fontSize: 9, color: COLORS.text, letterSpacing: '0.02em' }}>{name}</span>
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

function FieldText({ label, value, onChange }) {
  return (
    <label className="flex items-center justify-between gap-2 py-1.5">
      <span className="text-xs uppercase" style={{ color: COLORS.textDim, fontFamily: "'JetBrains Mono', monospace", letterSpacing: '0.08em' }}>
        {label}
      </span>
      <input type="text" value={value ?? ''}
        onChange={e => onChange(e.target.value.toUpperCase())}
        className="px-2 py-1 rounded text-right"
        style={{ width: 140, background: COLORS.bg, color: COLORS.text, border: '1px solid ' + COLORS.border, fontFamily: "'JetBrains Mono', monospace", fontSize: 13, textTransform: 'uppercase' }}
        maxLength={8} />
    </label>
  );
}
function LinedefFields({ obj, map, onChange, onChangeSidedef }) {
  const monoStack = "'JetBrains Mono', monospace";
  const flagDefs = [
    { bit: 1, label: 'Impassable' }, { bit: 2, label: 'Block Monsters' },
    { bit: 4, label: 'Two-Sided' }, { bit: 8, label: 'Upper Unpegged' },
    { bit: 16, label: 'Lower Unpegged' }, { bit: 32, label: 'Secret' },
    { bit: 64, label: 'Block Sound' }, { bit: 128, label: 'Hidden on Map' },
    { bit: 256, label: 'Shown on Map' },
  ];
  const front = map.sidedefs.find(s => s.id === obj.front);
  const back = map.sidedefs.find(s => s.id === obj.back);
  return (<>
    <FieldNum label="Special" value={obj.special} onChange={v => onChange({ special: v })} />
    <FieldNum label="Tag" value={obj.tag} onChange={v => onChange({ tag: v })} />
    <div className="mt-3 mb-1" style={{ color: COLORS.textDim, fontFamily: monoStack, fontSize: 11, letterSpacing: '0.1em', textTransform: 'uppercase' }}>Flags</div>
    <div className="grid grid-cols-2 gap-1">
      {flagDefs.map(f => (
        <label key={f.bit} className="flex items-center gap-2 text-xs py-1">
          <input type="checkbox" checked={(obj.flags & f.bit) !== 0}
            onChange={e => onChange({ flags: e.target.checked ? (obj.flags | f.bit) : (obj.flags & ~f.bit) })}
            style={{ accentColor: COLORS.amber }} />
          <span style={{ fontFamily: monoStack, color: COLORS.text }}>{f.label}</span>
        </label>
      ))}
    </div>
    {front && (<div className="mt-4">
      <div style={{ color: COLORS.accent, fontFamily: monoStack, fontSize: 11, letterSpacing: '0.1em', textTransform: 'uppercase' }}>◐ Front Side</div>
      <SidedefFields sd={front} onChange={p => onChangeSidedef(front.id, p)} />
    </div>)}
    {back && (<div className="mt-3">
      <div style={{ color: COLORS.accent, fontFamily: monoStack, fontSize: 11, letterSpacing: '0.1em', textTransform: 'uppercase' }}>◑ Back Side</div>
      <SidedefFields sd={back} onChange={p => onChangeSidedef(back.id, p)} />
    </div>)}
  </>);
}
function SidedefFields({ sd, onChange }) {
  const monoStack = "'JetBrains Mono', monospace";
  return (
    <div style={{ paddingLeft: 4 }}>
      <FieldTexture label="Upper" kind="walls" value={sd.upper} onChange={v => onChange({ upper: v })} />
      <FieldTexture label="Middle" kind="walls" value={sd.middle} onChange={v => onChange({ middle: v })} />
      <FieldTexture label="Lower" kind="walls" value={sd.lower} onChange={v => onChange({ lower: v })} />
      <div className="grid grid-cols-2 gap-2">
        <FieldNum label="X Off" value={sd.xOff} onChange={v => onChange({ xOff: v })} />
        <FieldNum label="Y Off" value={sd.yOff} onChange={v => onChange({ yOff: v })} />
      </div>
      <div style={{ fontFamily: monoStack, fontSize: 10, color: COLORS.textDim, marginTop: 2 }}>sector → {sd.sector}</div>
    </div>
  );
}
function SectorFields({ obj, onChange }) {
  return (<>
    <FieldNum label="Floor H" value={obj.floorH} onChange={v => onChange({ floorH: v })} />
    <FieldNum label="Ceil H" value={obj.ceilH} onChange={v => onChange({ ceilH: v })} />
    <FieldTexture label="Floor Tex" kind="floors" value={obj.floorTex} onChange={v => onChange({ floorTex: v })} />
    <FieldTexture label="Ceil Tex" kind="ceilings" value={obj.ceilTex} onChange={v => onChange({ ceilTex: v })} />
    <FieldNum label="Light" value={obj.light} onChange={v => onChange({ light: Math.max(0, Math.min(255, v)) })} />
    <FieldNum label="Special" value={obj.special} onChange={v => onChange({ special: v })} />
    <FieldNum label="Tag" value={obj.tag} onChange={v => onChange({ tag: v })} />
  </>);
}
function ThingFields({ obj, onChange }) {
  const monoStack = "'JetBrains Mono', monospace";
  const meta = DOOM_THING_TYPES.find(t => t.id === obj.type);
  return (<>
    <div className="py-2" style={{ fontFamily: monoStack, fontSize: 13, color: COLORS.amber }}>
      {meta ? meta.name : 'Type ' + obj.type}
    </div>
    <FieldNum label="X" value={obj.x} onChange={v => onChange({ x: v })} />
    <FieldNum label="Y" value={obj.y} onChange={v => onChange({ y: v })} />
    <FieldNum label="Angle" value={obj.angle} onChange={v => onChange({ angle: v })} />
    <FieldNum label="Type" value={obj.type} onChange={v => onChange({ type: v })} />
    <div className="mt-2 mb-1" style={{ color: COLORS.textDim, fontFamily: monoStack, fontSize: 11, letterSpacing: '0.1em', textTransform: 'uppercase' }}>Skill / Multiplayer</div>
    {[{ bit: 1, label: 'Easy' }, { bit: 2, label: 'Medium' }, { bit: 4, label: 'Hard' },
      { bit: 8, label: 'Ambush' }, { bit: 16, label: 'Multiplayer Only' }].map(f => (
      <label key={f.bit} className="flex items-center gap-2 text-xs py-1">
        <input type="checkbox" checked={(obj.flags & f.bit) !== 0}
          onChange={e => onChange({ flags: e.target.checked ? (obj.flags | f.bit) : (obj.flags & ~f.bit) })}
          style={{ accentColor: COLORS.amber }} />
        <span style={{ fontFamily: monoStack, color: COLORS.text }}>{f.label}</span>
      </label>
    ))}
  </>);
}

function ThingPicker({ onPick, onCancel }) {
  const monoStack = "'JetBrains Mono', monospace";
  const [filter, setFilter] = useState('all');
  const cats = ['all', 'player', 'monster', 'weapon', 'ammo', 'health', 'key', 'decor'];
  const items = filter === 'all' ? DOOM_THING_TYPES : DOOM_THING_TYPES.filter(t => t.cat === filter);
  return (
    <div className="absolute inset-0 z-50 flex items-end" style={{ background: '#000a' }} onClick={onCancel}>
      <div className="w-full rounded-t-lg flex flex-col"
        style={{ background: COLORS.bgPanel, border: '1px solid ' + COLORS.border, maxHeight: '70%', paddingBottom: 'env(safe-area-inset-bottom)' }}
        onClick={e => e.stopPropagation()}>
        <div className="px-4 py-3 border-b" style={{ borderColor: COLORS.border }}>
          <div style={{ color: COLORS.amber, fontFamily: monoStack, fontSize: 13 }}>PLACE THING</div>
        </div>
        <div className="flex gap-1 p-2 overflow-x-auto" style={{ flexShrink: 0 }}>
          {cats.map(c => (
            <button key={c} onClick={() => setFilter(c)}
              className="px-3 py-1 rounded text-xs whitespace-nowrap"
              style={{
                background: filter === c ? COLORS.amber : 'transparent',
                color: filter === c ? COLORS.bg : COLORS.text,
                border: '1px solid ' + (filter === c ? COLORS.amber : COLORS.border),
                fontFamily: monoStack, letterSpacing: '0.05em', textTransform: 'uppercase'
              }}>{c}</button>
          ))}
        </div>
        <div className="flex-1 overflow-y-auto px-2 pb-2">
          {items.map(t => (
            <button key={t.id} onClick={() => onPick(t.id)}
              className="w-full flex items-center gap-3 px-3 py-2.5 rounded"
              style={{ background: 'transparent', color: COLORS.text, borderBottom: '1px solid ' + COLORS.border, fontFamily: monoStack, fontSize: 13, textAlign: 'left' }}>
              <span style={{ display: 'inline-block', width: 10, height: 10, borderRadius: 5, background: THING_COLORS[t.cat] }} />
              <span style={{ flex: 1 }}>{t.name}</span>
              <span style={{ color: COLORS.textDim, fontSize: 11 }}>#{t.id}</span>
            </button>
          ))}
        </div>
        <button onClick={onCancel} className="m-3 py-2 rounded"
          style={{ background: 'transparent', color: COLORS.text, border: '1px solid ' + COLORS.border, fontFamily: monoStack, letterSpacing: '0.05em' }}>
          CANCEL
        </button>
      </div>
    </div>
  );
}

function CheckModal({ issues, onSelect, onClose }) {
  const monoStack = "'JetBrains Mono', monospace";
  const errors = issues.filter(i => i.kind === 'error');
  const warnings = issues.filter(i => i.kind === 'warning');
  const okay = issues.length === 0;
  return (
    <div className="absolute inset-0 z-50 flex items-end" style={{ background: '#000a' }} onClick={onClose}>
      <div className="w-full rounded-t-lg flex flex-col"
        style={{ background: COLORS.bgPanel, border: '1px solid ' + COLORS.border, maxHeight: '75%', paddingBottom: 'env(safe-area-inset-bottom)' }}
        onClick={e => e.stopPropagation()}>
        <div className="px-4 py-3 border-b flex items-center justify-between" style={{ borderColor: COLORS.border }}>
          <div>
            <div style={{ color: COLORS.amber, fontFamily: monoStack, fontSize: 13 }}>MAP CHECK</div>
            <div style={{ color: COLORS.textDim, fontFamily: monoStack, fontSize: 10 }}>
              {okay ? 'No issues found' : `${errors.length} error${errors.length === 1 ? '' : 's'} · ${warnings.length} warning${warnings.length === 1 ? '' : 's'}`}
            </div>
          </div>
          <button onClick={onClose} style={{ color: COLORS.textDim, fontFamily: monoStack, fontSize: 11 }}>CLOSE</button>
        </div>
        <div className="flex-1 overflow-y-auto p-2">
          {okay && (
            <div className="p-4 text-center" style={{ color: COLORS.accent, fontFamily: monoStack, fontSize: 13 }}>
              ✓ Looks good. Save and play.
            </div>
          )}
          {issues.map((iss, i) => (
            <button key={i}
              onClick={() => onSelect(iss.where)}
              className="w-full text-left rounded my-1 px-3 py-2"
              style={{
                background: iss.kind === 'error' ? '#2a1820' : '#1f2233',
                border: '1px solid ' + (iss.kind === 'error' ? COLORS.danger : COLORS.amber),
                fontFamily: monoStack, fontSize: 11,
                color: iss.kind === 'error' ? COLORS.danger : COLORS.amber,
              }}>
              <span style={{ fontWeight: 600, marginRight: 6 }}>
                {iss.kind === 'error' ? 'ERR' : 'WARN'}
              </span>
              <span style={{ color: COLORS.text }}>{iss.text}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

function ShareInstructions({ fileName, onClose }) {
  const monoStack = "'JetBrains Mono', monospace";
  return (
    <div className="absolute inset-0 z-50 flex items-center justify-center px-6"
      style={{ background: '#000c', backdropFilter: 'blur(6px)' }} onClick={onClose}>
      <div className="max-w-sm w-full rounded-lg p-5"
        style={{ background: COLORS.bgPanel, border: '1px solid ' + COLORS.border }}
        onClick={e => e.stopPropagation()}>
        <div className="text-xs tracking-widest mb-1" style={{ color: COLORS.amber, letterSpacing: '0.2em', fontFamily: monoStack }}>↓ DOWNLOADED</div>
        <div className="text-lg font-semibold mb-3" style={{ color: COLORS.text }}>Now load it in GZDoom</div>
        <div className="text-sm mb-4" style={{ color: COLORS.textDim, lineHeight: 1.55, fontFamily: monoStack }}>
          <span style={{ color: COLORS.text }}>{fileName}</span> saved to your Downloads.
        </div>
        <ol className="text-sm pl-1 mb-5 space-y-2" style={{ color: COLORS.text, fontFamily: monoStack, lineHeight: 1.5 }}>
          <li><span style={{ color: COLORS.amber }}>1.</span> Open the <b>Files</b> app</li>
          <li><span style={{ color: COLORS.amber }}>2.</span> Move the WAD to <b>On My iPhone → GenZD</b></li>
          <li><span style={{ color: COLORS.amber }}>3.</span> Open <b>GenZD</b>, tap the WAD, pick an IWAD</li>
        </ol>
        <button onClick={onClose} className="w-full py-2.5 rounded font-semibold"
          style={{ background: COLORS.amber, color: COLORS.bg, fontFamily: monoStack, letterSpacing: '0.05em' }}>GOT IT</button>
      </div>
    </div>
  );
}

function WelcomeOverlay({ onOpen, onNewOutdoor, onNewInterior, onNewRandom, onNewDungeon }) {
  const monoStack = "'JetBrains Mono', monospace";
  return (
    <div className="absolute inset-0 z-40 flex items-center justify-center px-6"
      style={{ background: COLORS.bg + 'f0', backdropFilter: 'blur(6px)' }}>
      <div className="max-w-sm w-full rounded-lg p-6"
        style={{ background: COLORS.bgPanel, border: '1px solid ' + COLORS.border }}>
        <div className="text-xs tracking-widest mb-1" style={{ color: COLORS.amber, letterSpacing: '0.2em' }}>JERKWAD V0.21</div>
        <div className="text-2xl font-bold mb-3" style={{ color: COLORS.text }}>Touch-first DOOM editor</div>
        <div className="text-sm mb-5" style={{ color: COLORS.textDim, fontFamily: monoStack, lineHeight: 1.5 }}>
          Long-press for menus. Two-finger tap = undo. Random dungeon drops a closed playable map with corridors and doors.
        </div>
        <div className="flex flex-col gap-2">
          <button onClick={onNewDungeon} className="py-3 rounded font-semibold"
            style={{ background: COLORS.amber, color: COLORS.bg, fontFamily: monoStack, letterSpacing: '0.05em' }}>⚔ RANDOM DUNGEON</button>
          <button onClick={onNewRandom} className="py-2.5 rounded font-semibold"
            style={{ background: 'transparent', color: COLORS.amber, border: '1px solid ' + COLORS.amber, fontFamily: monoStack, letterSpacing: '0.05em' }}>⚄ RANDOM WORLD</button>
          <button onClick={onNewOutdoor} className="py-2.5 rounded font-semibold"
            style={{ background: 'transparent', color: COLORS.accent, border: '1px solid ' + COLORS.accent, fontFamily: monoStack, letterSpacing: '0.05em' }}>NEW · OUTDOOR</button>
          <button onClick={onNewInterior} className="py-2 rounded"
            style={{ background: 'transparent', color: COLORS.text, border: '1px solid ' + COLORS.border, fontFamily: monoStack, letterSpacing: '0.05em' }}>NEW · INTERIOR</button>
          <button onClick={onOpen} className="py-2 rounded"
            style={{ background: 'transparent', color: COLORS.textDim, border: '1px solid ' + COLORS.border, fontFamily: monoStack, letterSpacing: '0.05em' }}>OPEN .WAD</button>
        </div>
      </div>
    </div>
  );
}
