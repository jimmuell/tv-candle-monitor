// test/layout-drift.test.js
// Verifies that every *_V1_LAYOUT array in src/tv-reader.js matches the input
// declaration order of its corresponding Pine indicator file.
//
// If a test fails, someone edited one file without updating the other.
// Run `node tools/generate-layout.js [pine-file]` to see the expected layout.
// Run with: node test/layout-drift.test.js

'use strict';

const assert = require('assert');
const fs     = require('fs');
const path   = require('path');
const { parseLayout, extractReaderLayout, LAYOUTS } = require('../tools/generate-layout');

let pass = 0, fail = 0;
function test(name, fn) {
  try   { fn(); console.log(`  ok  ${name}`); pass++; }
  catch (e) { console.error(`  FAIL ${name}\n       ${e.message}`); fail++; }
}

console.log('layout-drift');

const readerSrc = fs.readFileSync(path.join(__dirname, '../src/tv-reader.js'), 'utf8');

// Run the same set of assertions for every entry in the manifest.
function checkLayout(entry) {
  const pineSrc    = fs.readFileSync(path.resolve(__dirname, '../', entry.pinePath), 'utf8');
  const pineLayout = parseLayout(pineSrc);
  const readLayout = extractReaderLayout(readerSrc, entry.name);

  test(`${entry.name}: array found in tv-reader.js`, () => {
    assert.ok(readLayout !== null, `${entry.name} not found in src/tv-reader.js`);
    assert.ok(readLayout.length > 0, `${entry.name} is empty`);
  });

  test(`${entry.name}: Pine file has inputs`, () => {
    assert.ok(pineLayout.length > 0, `No input.* calls found in ${entry.pinePath}`);
  });

  test(`${entry.name}: layout lengths match`, () => {
    assert.strictEqual(
      pineLayout.length,
      readLayout.length,
      `Pine has ${pineLayout.length} inputs but ${entry.name} has ${readLayout.length} entries`
    );
  });

  test(`${entry.name}: entries match position-by-position`, () => {
    const diffs = [];
    const maxLen = Math.max(pineLayout.length, (readLayout || []).length);
    for (let i = 0; i < maxLen; i++) {
      const pine   = pineLayout[i]            || '(missing)';
      const reader = (readLayout || [])[i]    || '(missing)';
      if (pine !== reader) diffs.push(`in_${i}: Pine="${pine}" reader="${reader}"`);
    }
    assert.strictEqual(
      diffs.length, 0,
      `${entry.name} has drifted from ${entry.pinePath} (${diffs.length} diff${diffs.length === 1 ? '' : 's'}):\n  ${diffs.join('\n  ')}\n\nRun \`node tools/generate-layout.js ${entry.pinePath}\` to see expected layout.`
    );
  });

  test(`${entry.name}: all entries start with "tvcm_" or known prefix`, () => {
    const allowedPrefixes = ['tvcm_', 'orb_'];
    const bad = pineLayout.filter(t => !allowedPrefixes.some(p => t.startsWith(p)));
    assert.strictEqual(
      bad.length, 0,
      `Unexpected inputs in ${entry.pinePath}: ${bad.join(', ')}`
    );
  });
}

for (const entry of LAYOUTS) {
  checkLayout(entry);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
