// tools/generate-layout.js
// Parses TVCM Pine indicator files and emits or verifies their positional
// input layouts (the *_V1_LAYOUT arrays that tv-reader.js uses to map in_N
// keys to protocol field names).
//
// Usage:
//   node tools/generate-layout.js [pine-file]
//       Prints the layout array for one Pine file. Default: tv-pine/base-levels.pine
//
//   node tools/generate-layout.js --check
//       Runs the manifest below, comparing each Pine file's parsed layout
//       against its named array in src/tv-reader.js. Exits 1 on any drift.
//       Run this (or `npm run test:layout`) after any Pine edit or reader edit.
//
// Regex caveat: [^,]+ matches the input default up to the first comma.
// Safe as long as no default string contains a literal comma (e.g. "a, b").
// All TVCM defaults are numbers or simple strings without commas. If a future
// indicator breaks this assumption the regex will silently skip that input —
// run the tool and count entries to catch it.

'use strict';

const fs   = require('fs');
const path = require('path');

// Manifest: every TVCM Pine indicator and its corresponding layout constant
// in src/tv-reader.js. Add a row here whenever a new strategy indicator lands.
// pinePath values are relative to the project root (the directory containing
// this tools/ folder), not relative to this file.
const PROJECT_ROOT = path.resolve(__dirname, '..');

const LAYOUTS = [
  { name: 'BASE_V1_LAYOUT', pinePath: 'tv-pine/base-levels.pine'       },
  { name: 'ORB_V1_LAYOUT',  pinePath: 'tv-pine/strategies/orb.pine'    },
];

// Extract input titles from a Pine source in declaration order.
// Returns an array of title strings, one per input.* call.
function parseLayout(pineSource) {
  return [...pineSource.matchAll(/input\.\w+\s*\([^,]+,\s*"([^"]+)"/g)]
    .map(m => m[1]);
}

// Extract a named *_LAYOUT array from tv-reader.js source text.
// The array lives inside a template literal, so we can't require() it.
// Returns an array of field-name strings, or null if the array is not found.
function extractReaderLayout(tvReaderSource, layoutName) {
  const re = new RegExp(`const ${layoutName} = \\[([\\s\\S]*?)\\];`);
  const block = tvReaderSource.match(re);
  if (!block) return null;
  return [...block[1].matchAll(/"([^"]+)"/g)].map(m => m[1]);
}

// Diff two layout arrays. Returns an array of human-readable difference lines.
function diffLayouts(pineLayout, readerLayout) {
  const diffs = [];
  const maxLen = Math.max(pineLayout.length, readerLayout.length);
  for (let i = 0; i < maxLen; i++) {
    const pine   = pineLayout[i]   || '(missing)';
    const reader = readerLayout[i] || '(missing)';
    if (pine !== reader) diffs.push(`  in_${i}: Pine="${pine}" vs reader="${reader}"`);
  }
  return diffs;
}

if (require.main === module) {
  const positional = process.argv.slice(2).filter(a => !a.startsWith('--'));
  const flags      = new Set(process.argv.slice(2).filter(a => a.startsWith('--')));

  if (flags.has('--check')) {
    // Run the manifest and check every layout.
    const readerPath = path.resolve(__dirname, '../src/tv-reader.js');
    if (!fs.existsSync(readerPath)) {
      console.error(`File not found: ${readerPath}`);
      process.exit(1);
    }
    const readerSrc = fs.readFileSync(readerPath, 'utf8');
    let anyDrift = false;

    for (const entry of LAYOUTS) {
      const pinePath = path.resolve(PROJECT_ROOT, entry.pinePath);
      if (!fs.existsSync(pinePath)) {
        console.error(`[${entry.name}] Pine file not found: ${pinePath}`);
        anyDrift = true;
        continue;
      }
      const pineLayout   = parseLayout(fs.readFileSync(pinePath, 'utf8'));
      const readerLayout = extractReaderLayout(readerSrc, entry.name);
      if (!readerLayout) {
        console.error(`[${entry.name}] Array not found in src/tv-reader.js`);
        anyDrift = true;
        continue;
      }
      const diffs = diffLayouts(pineLayout, readerLayout);
      if (diffs.length > 0) {
        console.error(`DRIFT: ${entry.name} (${entry.pinePath})`);
        diffs.forEach(d => console.error(d));
        anyDrift = true;
      } else {
        console.log(`OK    ${entry.name} — ${pineLayout.length} inputs, no drift.`);
      }
    }

    if (anyDrift) {
      console.error('\nRun `node tools/generate-layout.js [pine-file]` to see the expected layout.');
      process.exit(1);
    }
    process.exit(0);
  }

  // Default: print the layout for a single Pine file.
  const pinePath = path.resolve(
    positional[0] || path.join(__dirname, '../tv-pine/base-levels.pine')
  );
  if (!fs.existsSync(pinePath)) {
    console.error(`File not found: ${pinePath}`);
    process.exit(1);
  }
  const pineLayout = parseLayout(fs.readFileSync(pinePath, 'utf8'));
  const layoutName = positional[0]
    ? path.basename(positional[0], '.pine').toUpperCase().replace(/-/g, '_') + '_LAYOUT'
    : 'BASE_V1_LAYOUT';

  const padTo = pineLayout.reduce((n, t) => Math.max(n, t.length), 0) + 3;
  console.log(`const ${layoutName} = [`);
  pineLayout.forEach((name, i) => {
    const entry = `"${name}",`;
    console.log(`  ${entry.padEnd(padTo)}// in_${i}`);
  });
  console.log('];');
}

module.exports = { parseLayout, extractReaderLayout, diffLayouts, LAYOUTS };
