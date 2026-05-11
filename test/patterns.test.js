// test/patterns.test.js
// Tiny fixture-based test for the pattern classifier. No test framework — just
// asserts. Run with: `node test/patterns.test.js`.

const assert = require("assert");
const path = require("path");
const { classifySingle, classifyPair, classifyTriple, classifyLatest, isNotable } = require(path.join("..", "src", "patterns"));

let pass = 0, fail = 0;
function test(name, fn) {
  try { fn(); console.log(`  ok  ${name}`); pass++; }
  catch (e) { console.error(`  FAIL ${name}\n       ${e.message}`); fail++; }
}

console.log("patterns.js");

// ---- single-candle fixtures ----
test("bullish hammer is tagged correctly", () => {
  // small body near the top, long lower shadow
  const c = { time: 1, open: 100, high: 100.4, low: 97.5, close: 100.2 };
  const r = classifySingle(c);
  assert.ok(r.tags.includes("hammer"), `tags=${r.tags.join(",")}`);
  assert.ok(r.tags.includes("bullish"));
});

test("shooting star is tagged correctly", () => {
  // small bear body near the bottom, long upper shadow
  const c = { time: 2, open: 100.2, high: 103.0, low: 100.0, close: 100.05 };
  const r = classifySingle(c);
  assert.ok(r.tags.includes("shooting-star"), `tags=${r.tags.join(",")}`);
});

test("doji has tiny body relative to range", () => {
  const c = { time: 3, open: 100, high: 101, low: 99, close: 100.05 };
  const r = classifySingle(c);
  assert.ok(r.tags.includes("doji"));
});

test("bullish marubozu — full body, almost no wicks", () => {
  const c = { time: 4, open: 100, high: 101.0, low: 100.0, close: 101.0 };
  const r = classifySingle(c);
  assert.ok(r.tags.includes("bullish-marubozu") || r.tags.includes("bullish"), `tags=${r.tags.join(",")}`);
});

test("zero-range candle handled without crash", () => {
  const c = { time: 5, open: 100, high: 100, low: 100, close: 100 };
  const r = classifySingle(c);
  assert.ok(r.tags.includes("zero-range"));
});

// ---- pair fixtures ----
test("bullish engulfing detected", () => {
  const prev = { time: 10, open: 102, high: 102.5, low: 100.5, close: 100.8 };  // bear
  const curr = { time: 11, open: 100.5, high: 103.5, low: 100.4, close: 103.2 }; // big bull engulfing prev body
  const tags = classifyPair(prev, curr);
  assert.ok(tags.includes("bullish-engulfing"), `tags=${tags.join(",")}`);
});

test("bearish engulfing detected", () => {
  const prev = { time: 12, open: 100, high: 101.5, low: 99.8, close: 101.2 };   // bull
  const curr = { time: 13, open: 101.5, high: 101.8, low: 99.0, close: 99.3 };  // big bear engulfing prev body
  const tags = classifyPair(prev, curr);
  assert.ok(tags.includes("bearish-engulfing"), `tags=${tags.join(",")}`);
});

test("inside bar detected", () => {
  const prev = { time: 14, open: 100, high: 103, low: 99, close: 102 };
  const curr = { time: 15, open: 101, high: 102, low: 100, close: 101.5 };
  const tags = classifyPair(prev, curr);
  assert.ok(tags.includes("inside-bar"), `tags=${tags.join(",")}`);
});

// ---- triple fixtures ----
test("three white soldiers detected", () => {
  const c1 = { time: 20, open: 100, high: 100.8, low: 99.9, close: 100.6 };
  const c2 = { time: 21, open: 100.5, high: 101.4, low: 100.4, close: 101.2 };
  const c3 = { time: 22, open: 101.1, high: 102.0, low: 101.0, close: 101.8 };
  const tags = classifyTriple(c1, c2, c3);
  assert.ok(tags.includes("three-white-soldiers"), `tags=${tags.join(",")}`);
});

test("morning star detected", () => {
  const c1 = { time: 30, open: 110, high: 110.2, low: 105.0, close: 105.3 };  // big bear
  const c2 = { time: 31, open: 105.1, high: 105.4, low: 104.7, close: 105.0 };// small body
  const c3 = { time: 32, open: 105.2, high: 108.5, low: 105.1, close: 108.3 };// big bull closing past mid of c1
  const tags = classifyTriple(c1, c2, c3);
  assert.ok(tags.includes("morning-star"), `tags=${tags.join(",")}`);
});

// ---- latest + notable wrapper ----
test("classifyLatest combines single+pair+triple tags", () => {
  const series = [
    { time: 40, open: 110, high: 110.2, low: 105.0, close: 105.3 },
    { time: 41, open: 105.1, high: 105.4, low: 104.7, close: 105.0 },
    { time: 42, open: 105.2, high: 108.5, low: 105.1, close: 108.3 },
  ];
  const r = classifyLatest(series);
  assert.ok(r.tags.includes("morning-star"));
  assert.ok(r.tags.includes("bullish"));
});

test("isNotable flags real patterns and skips boring", () => {
  const boring = { tags: ["bullish"] };
  const notable = { tags: ["bullish", "hammer"] };
  assert.strictEqual(isNotable(boring), false);
  assert.strictEqual(isNotable(notable), true);
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
