// test/strategies/orb.test.js
// Fixture-based unit tests for the ORB strategy module.
// Run with: node test/strategies/orb.test.js
//
// All times are in Chicago (America/Chicago). April 2024 is CDT (UTC-5).
// Bar arrays always end with a dummy "live forming" bar so the module's
// candles.slice(0,-1) logic picks the correct latest-closed bar.

'use strict';

const assert = require('assert');
const path   = require('path');
const { computeOrbState, parseOrbConfig } = require(path.join(__dirname, '../../src/strategies/orb'));

let pass = 0, fail = 0;
function test(name, fn) {
  try   { fn(); console.log(`  ok  ${name}`); pass++; }
  catch (e) { console.error(`  FAIL ${name}\n       ${e.message}`); fail++; }
}

// Convert a wall-clock time in CDT (UTC-5, April 2024) to epoch seconds.
const ct = (hour, min, date = '2024-04-01') =>
  Math.floor(new Date(`${date}T${String(hour).padStart(2,'0')}:${String(min).padStart(2,'0')}:00-05:00`).getTime() / 1000);

// Build a simple bar.
const bar = (hour, min, open, high, low, close, date) =>
  ({ time: ct(hour, min, date), open, high, low, close, volume: 100 });

// Default config for most fixtures: 5m bars, 15min range, CDT.
const CFG = {
  sessionStart: '08:30',
  sessionEnd: '11:00',
  rangeMinutes: 15,
  directionFilter: 'both',
  breakoutBufferTicks: 1,
  timezone: 'America/Chicago',
  tickSize: 0.25,
};

// Fixtures establish an ORB of [4500, 4510] from bars at 08:30, 08:35, 08:40.
// Buffer = 1 tick × 0.25 = 0.25, so breakout if close > 4510.25 or < 4499.75.
function makeRangeBars(date) {
  return [
    bar(8, 30, 4505, 4508, 4500, 4506, date),  // low = 4500 (ORB low)
    bar(8, 35, 4506, 4510, 4503, 4507, date),  // high = 4510 (ORB high)
    bar(8, 40, 4507, 4509, 4503, 4505, date),
  ];
}

// ── Fixture 1: Pre-session ──────────────────────────────────────────────────
console.log('orb.js');

test('1. pre-session: bars before 08:30 → phase pre-session, no range, no signal', () => {
  const candles = [
    bar(7, 0,  4500, 4505, 4498, 4502),
    bar(7, 5,  4502, 4506, 4499, 4504),
    bar(7, 10, 4504, 4507, 4501, 4503),  // latest closed
    bar(7, 15, 4503, 4506, 4500, 4505),  // live forming bar
  ];
  const result = computeOrbState({ candles }, CFG);
  assert.strictEqual(result.phase, 'pre-session');
  assert.strictEqual(result.range, null);
  assert.strictEqual(result.signal, null);
  assert.deepStrictEqual(result.breakouts, []);
  assert.deepStrictEqual(result.levels, []);
  assert.deepStrictEqual(result.zones, []);
});

// ── Fixture 2: In-range ─────────────────────────────────────────────────────
test('2. in-range: bars through 08:40, range not yet complete → phase in-range', () => {
  const candles = [
    ...makeRangeBars(),
    bar(8, 45, 4505, 4508, 4502, 4506),  // live forming (08:45 is rangeEnd, still forming)
  ];
  // Latest closed = 08:40 bar. Range end = 08:45. 08:40 < 08:45 → in-range.
  const result = computeOrbState({ candles }, CFG);
  assert.strictEqual(result.phase, 'in-range');
  assert.strictEqual(result.range, null, 'range not populated until phase post-range');
  assert.strictEqual(result.signal, null);
});

// ── Fixture 3: Post-range, no breakout ─────────────────────────────────────
test('3. post-range, no breakout → range populated, signal null', () => {
  const candles = [
    ...makeRangeBars(),
    bar(8, 45, 4505, 4509, 4503, 4506),  // first post-range bar (inside ORB)
    bar(8, 50, 4506, 4508, 4502, 4504),  // inside ORB
    bar(8, 55, 4504, 4507, 4501, 4505),  // latest closed — inside ORB
    bar(9,  0, 4505, 4508, 4503, 4506),  // live forming
  ];
  const result = computeOrbState({ candles }, CFG);
  assert.strictEqual(result.phase, 'post-range');
  assert.ok(result.range !== null, 'range should be populated');
  assert.strictEqual(result.range.high, 4510);
  assert.strictEqual(result.range.low, 4500);
  assert.strictEqual(result.signal, null);
  assert.deepStrictEqual(result.breakouts, []);
  // ORB-derived levels/zones are emitted once range is known
  assert.strictEqual(result.levels.length, 2);
  assert.ok(result.levels.some(l => l.kind === 'resistance' && l.price === 4510));
  assert.ok(result.levels.some(l => l.kind === 'support' && l.price === 4500));
  assert.strictEqual(result.zones.length, 1);
  assert.strictEqual(result.zones[0].kind, 'opening_range');
});

// ── Fixture 4: Long breakout ────────────────────────────────────────────────
test('4. long breakout: close > ORB high + buffer → signal active, direction long', () => {
  const breakoutClose = 4510.50; // > 4510 + 0.25 = 4510.25
  const candles = [
    ...makeRangeBars(),
    bar(8, 45, 4505, 4509, 4503, 4506),
    bar(9, 10, 4507, 4512, 4506, breakoutClose),  // latest closed — breakout
    bar(9, 15, 4511, 4513, 4510, 4511),           // live forming
  ];
  const result = computeOrbState({ candles }, CFG);
  assert.strictEqual(result.phase, 'post-range');
  assert.ok(result.signal !== null, 'signal should be non-null on breakout bar');
  assert.strictEqual(result.signal.active, true);
  assert.strictEqual(result.signal.direction, 'long');
  assert.strictEqual(result.signal.isConfirmation, false);
  assert.strictEqual(result.signal.closePrice, breakoutClose);
  assert.strictEqual(result.breakouts.length, 1);
  assert.strictEqual(result.breakouts[0].direction, 'long');
  assert.strictEqual(result.breakouts[0].isConfirmation, false);
});

// ── Fixture 5: Long confirmation ────────────────────────────────────────────
test('5. confirmation: next bar after breakout closes higher → isConfirmation true', () => {
  const breakoutClose = 4510.50;
  const confirmClose  = 4512.00; // > breakoutClose
  const candles = [
    ...makeRangeBars(),
    bar(8, 45, 4505, 4509, 4503, 4506),
    bar(9, 10, 4507, 4512, 4506, breakoutClose),  // breakout bar
    bar(9, 15, 4511, 4514, 4510, confirmClose),   // latest closed — confirmation
    bar(9, 20, 4512, 4515, 4511, 4513),           // live forming
  ];
  const result = computeOrbState({ candles }, CFG);
  assert.ok(result.signal !== null, 'confirmation signal should fire');
  assert.strictEqual(result.signal.direction, 'long');
  assert.strictEqual(result.signal.isConfirmation, true);
  assert.strictEqual(result.signal.closePrice, confirmClose);
  // breakouts[] should have the original breakout AND the confirmation
  assert.strictEqual(result.breakouts.length, 2);
  assert.ok(result.breakouts.some(b => !b.isConfirmation && b.closePrice === breakoutClose));
  assert.ok(result.breakouts.some(b =>  b.isConfirmation && b.closePrice === confirmClose));
});

// ── Fixture 6: Failed confirmation ─────────────────────────────────────────
test('6. failed confirmation: next bar closes back inside range → no second signal', () => {
  const breakoutClose = 4510.50;
  const failClose     = 4505.00; // back inside range — no confirmation
  const candles = [
    ...makeRangeBars(),
    bar(8, 45, 4505, 4509, 4503, 4506),
    bar(9, 10, 4507, 4512, 4506, breakoutClose),  // breakout
    bar(9, 15, 4510, 4511, 4503, failClose),       // latest closed — fails to confirm
    bar(9, 20, 4505, 4508, 4502, 4506),            // live forming
  ];
  const result = computeOrbState({ candles }, CFG);
  assert.strictEqual(result.signal, null, 'no signal when next bar closes back inside range');
  // Original breakout is still recorded in breakouts[]
  assert.strictEqual(result.breakouts.length, 1);
  assert.strictEqual(result.breakouts[0].isConfirmation, false);
  assert.strictEqual(result.breakouts[0].closePrice, breakoutClose);
});

// ── Fixture 7: Direction filter ─────────────────────────────────────────────
test('7. direction filter: long_only config suppresses short breakout signal', () => {
  const shortClose = 4499.00; // < 4500 - 0.25 = 4499.75
  const candles = [
    ...makeRangeBars(),
    bar(8, 45, 4505, 4509, 4503, 4506),
    bar(9, 10, 4502, 4503, 4497, shortClose),  // latest closed — short breakout
    bar(9, 15, 4499, 4502, 4496, 4498),        // live forming
  ];
  const longOnlyCfg = { ...CFG, directionFilter: 'long_only' };
  const result = computeOrbState({ candles }, longOnlyCfg);
  assert.strictEqual(result.signal, null, 'short signal suppressed by long_only filter');
  // But breakouts[] still records the short breakout
  assert.strictEqual(result.breakouts.length, 1);
  assert.strictEqual(result.breakouts[0].direction, 'short');
});

// ── Fixture 8: Window cutoff ────────────────────────────────────────────────
test('8. window cutoff: breakout after 11:00 CT → no signal (post-window)', () => {
  const lateClose = 4511.00;
  const candles = [
    ...makeRangeBars(),
    bar(8, 45, 4505, 4509, 4503, 4506),
    bar(11, 5, 4508, 4513, 4507, lateClose),  // latest closed — after 11:00
    bar(11, 10, 4511, 4514, 4509, 4512),      // live forming
  ];
  const result = computeOrbState({ candles }, CFG);
  assert.strictEqual(result.phase, 'post-window');
  assert.strictEqual(result.signal, null, 'no signal outside trading window');
  // Range should still be populated (we can still see ORB levels after window)
  assert.ok(result.range !== null);
});

// ── Fixture 9: Second breakout same session ──────────────────────────────────
test('9. second long breakout: orb.js reports signal (filter handles suppression)', () => {
  const firstClose  = 4510.50;
  const secondClose = 4511.25;  // another long breakout bar
  const candles = [
    ...makeRangeBars(),
    bar(8, 45, 4505, 4509, 4503, 4506),
    bar(9, 10, 4507, 4512, 4506, firstClose),   // first long breakout
    bar(9, 15, 4511, 4513, 4510, 4509.00),      // pulls back — failed confirmation
    bar(9, 20, 4509, 4513, 4507, secondClose),  // latest closed — second long breakout
    bar(9, 25, 4511, 4514, 4510, 4512),         // live forming
  ];
  const result = computeOrbState({ candles }, CFG);
  // orb.js reports the current bar's signal; filter.js handles cooldown
  assert.ok(result.signal !== null, 'orb.js reports second breakout as a signal (filter suppresses it)');
  assert.strictEqual(result.signal.direction, 'long');
  assert.strictEqual(result.signal.isConfirmation, false);
  // breakouts[] has: first breakout + second breakout (confirmation was not hit, just a pullback)
  const longs = result.breakouts.filter(b => b.direction === 'long' && !b.isConfirmation);
  assert.ok(longs.length >= 2, `breakouts[] should record both long breakout bars, got ${result.breakouts.length}`);
});

// ── Fixture 10: Insufficient bars (mid-session load) ──────────────────────
test('10. insufficient bars (mid-session load): no crash, range null in-range', () => {
  // Chart loaded mid-session with only 2 bars from the range period
  const candles = [
    bar(8, 35, 4506, 4510, 4503, 4507),  // only 1 range bar (missing 08:30 bar)
    bar(8, 42, 4507, 4509, 4504, 4506),  // latest closed (still in-range)
    bar(8, 47, 4506, 4509, 4503, 4507),  // live forming
  ];
  let result;
  assert.doesNotThrow(() => { result = computeOrbState({ candles }, CFG); }, 'should not throw');
  assert.strictEqual(result.phase, 'in-range');
  assert.strictEqual(result.range, null, 'range null until phase leaves in-range');
  assert.strictEqual(result.signal, null);
});

// ── parseOrbConfig helper ───────────────────────────────────────────────────
test('parseOrbConfig: maps raw inputs to config with defaults', () => {
  const raw = {
    orb_session_start: '08:30',
    orb_session_end: '11:00',
    orb_range_minutes: 15,
    orb_direction_filter: 'both',
    orb_breakout_buffer_ticks: 1,
    orb_timezone: 'America/Chicago',
  };
  const cfg = parseOrbConfig(raw, 0.25);
  assert.strictEqual(cfg.sessionStart, '08:30');
  assert.strictEqual(cfg.rangeMinutes, 15);
  assert.strictEqual(cfg.directionFilter, 'both');
  assert.strictEqual(cfg.tickSize, 0.25);
});

test('parseOrbConfig: uses defaults for missing fields', () => {
  const cfg = parseOrbConfig({}, 0.25);
  assert.strictEqual(cfg.sessionStart, '08:30');
  assert.strictEqual(cfg.sessionEnd, '11:00');
  assert.strictEqual(cfg.rangeMinutes, 15);
  assert.strictEqual(cfg.directionFilter, 'both');
  assert.strictEqual(cfg.breakoutBufferTicks, 1);
  assert.strictEqual(cfg.timezone, 'America/Chicago');
});

// ── DST edge: different offsets don't break the range window ─────────────
test('DST coverage: CST (January, UTC-6) session parses correctly', () => {
  // 2024-01-15 is CST (UTC-6). Session start 08:30 CST = 14:30 UTC.
  const ctWinter = (hour, min) =>
    Math.floor(new Date(`2024-01-15T${String(hour).padStart(2,'0')}:${String(min).padStart(2,'0')}:00-06:00`).getTime() / 1000);
  const bW = (hour, min, o, h, l, c) =>
    ({ time: ctWinter(hour, min), open: o, high: h, low: l, close: c, volume: 100 });
  const candles = [
    bW(8, 30, 4505, 4508, 4500, 4506),
    bW(8, 35, 4506, 4510, 4503, 4507),
    bW(8, 40, 4507, 4509, 4503, 4505),
    bW(8, 45, 4505, 4509, 4503, 4506),
    bW(9, 10, 4507, 4512, 4506, 4510.50),
    bW(9, 15, 4511, 4513, 4510, 4511),
  ];
  const result = computeOrbState({ candles }, { ...CFG, timezone: 'America/Chicago' });
  assert.strictEqual(result.phase, 'post-range');
  assert.ok(result.range !== null, 'range should be populated in winter session');
  assert.ok(result.signal !== null, 'long breakout should fire in winter session');
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
