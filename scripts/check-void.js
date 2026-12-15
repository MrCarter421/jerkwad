#!/usr/bin/env node
// ============================================================================
// "Does every wall face the sector it says it faces?"
//
// A linedef names a sector on each side. Nothing in the WAD format checks
// that the name is true. Carve a column where a building already stands, or
// a teleporter pad on top of a centre dais, and the lines still close into
// loops — check-load.js is happy — while each of them claims one floor and
// stands on another. In the game that is a floor drawn at the wrong height
// around the object, a hall-of-mirrors strip, or a thing that seems to sink.
//
// The test is independent of how the generator works: stand a hair to each
// side of every line, cast a ray west and a ray east, and see which sector
// the first line hit says is there. If both do not agree with the line's own
// claim, one of them is lying.
//
// What it found the first time it ran (all older than the check):
//   - round rooms' trim ring ran through their doorways (octagon/hexagon inset)
//   - altar and observatory columns claimed the trim ring from inside the dais
//   - catacombs columns poked through the room's corner walls
//   - teleporter pads were carved against the outer floor wherever they landed
//   - the exit switch post assumed the trim ring; it usually stands on the dais
//   - a 1408 city block grew two columns INSIDE its west and east buildings
//   - a courtyard's first building could stretch until its plinth met the next
//   - plaza planters dropped on top of each other
//
//   node scripts/check-void.js [numSeeds] [rooms]
//   FUSE=0.45 node scripts/check-void.js      # report only: fused seams are
//                                             # a known open issue (CLAUDE.md)
//   JERKWAD_ENGINE=<path> …                   # negative control
// ============================================================================
const G = require('./lib/gen.js');
const E = G.loadEngine();

const SEEDS = parseInt(process.argv[2] || '12', 10);
const ROOMS = parseInt(process.argv[3] || '14', 10);
const FUSE = parseFloat(process.env.FUSE || '0');

let levels = 0, badLevels = 0, badLines = 0, lines = 0;
for (let i = 1; i <= SEEDS; i++) {
  // Odd seeds build as a single-player level (key doors, one exit deep in
  // the map), even ones as an arena — the two paths place things differently
  // and the exit post is carved wherever the director put it.
  const mode = i % 2 ? 'sp' : 'arena';
  const seed = i * 7919 + ROOMS;
  const b = G.arenaBuild(E, { seed, rooms: ROOMS, enemies: ROOMS * 2, mode, fuse: FUSE });
  const vl = G.voidLines(b.map);
  levels++; lines += b.map.linedefs.length;
  if (vl.length) {
    badLevels++; badLines += vl.length;
    const f = vl[0];
    console.log(`  seed ${String(seed).padEnd(7)} ${mode.padEnd(5)} ${String(vl.length).padStart(3)} line(s)` +
      `  first near ${f.x},${f.y}: says ${f.claims || 'nothing'}, stands in ${f.found || 'nothing'}`);
  }
}
console.log(`\n  levels with mislabelled lines: ${badLevels}/${levels}   lines: ${badLines} of ${lines}`);
if (FUSE > 0) {
  console.log('\nREPORT ONLY (overlapping rooms) — fused seams are a known open issue.');
  process.exit(0);
}
if (badLines) { console.log('\nFAIL — some walls face a sector other than the one they name'); process.exit(1); }
console.log('\nOK — every wall faces the sector it names');
