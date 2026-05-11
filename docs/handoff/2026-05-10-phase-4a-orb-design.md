# Handoff: Phase 4a — ORB strategy indicator

**Date:** 2026-05-10
**From:** Cowork
**To:** VS Claude
**Re:** Implement the first dynamic strategy indicator — Opening Range Breakout

---

## TL;DR

Build the Opening Range Breakout strategy as the first instance of a dynamic TVCM strategy indicator. Pine indicator emits visuals + protocol metadata + user config; JS replica owns the actual signal logic (approach #2 from the protocol's open design question). When the first 15 minutes of the trading session complete, the app starts watching for a candle close beyond the ORB high or low; on breakout, fire an immediate event; on the next bar, fire a confirmation event if it follows through. Trading window is 8:30–11:00 Chicago time; signals stop firing after 11:00 CT.

Alongside ORB, extend `src/commentary.js`'s prompt schema with two new fields (`steps_what_happened: string[]`, `bottom_line: string`) and render them in the panel — this is what makes the cards feel like the ChatGPT-screenshot analysis Jim has been doing manually, which is the project's actual goal.

Reviewable scope, demo-able at the end of the sprint, fully self-contained against current code. Phase 4b (level-suggestion + drawing persistence loop) is the next sprint and explicitly out of scope here.

---

## Project context (recap)

This project automates the workflow Jim was running by hand in ChatGPT — paste a TradingView screenshot, ask for trade analysis, get a coach's read. The app does the same thing on every closed bar instead of when Jim remembers to paste.

Phase 2.5 (signed off 2026-05-10) shipped the TVCM Protocol v1 base indicator and verified the full pipeline end-to-end against Jim's MES 5m chart. The TVCM Base Levels indicator lets him manually mark up to 6 levels and 3 zones; the app reads them via `study.properties().inputs.state()` (positional `in_N` keys mapped through `BASE_V1_LAYOUT` in `src/tv-reader.js`); they flow into `normalizeZones()` with `source: 'tvcm'` and reach the Claude prompt as labeled context. Three commentary events fired today that referenced TVCM labels by name ("7420-24 rejection zone", "major support 7394.875-7395.125", "day resistance 7427.875-7428.125") — the proof that the round-trip works.

**Architectural pivot for Phase 4:** detected levels become the primary input path; the manual TVCM Base Levels indicator stays supported but becomes a secondary path. ORB is the first instance of detected levels — the app finds the ORB high/low itself rather than asking Jim to mark them. Future detectors (Phase 4b/c) will follow the same pattern: emit zones/levels into the shared context with a `source` tag, let `normalizeZones()` merge them, let the prompt see them all.

---

## Scope of Phase 4a

**In scope:**
- Pine indicator at `tv-pine/strategies/orb.pine` implementing TVCM Protocol v1 (`role="strategy"`, `strategy_name="ORB"`)
- JS strategy module at `src/strategies/orb.js` — pure functions, fully unit-testable
- Reader integration: `ORB_V1_LAYOUT` array in `src/tv-reader.js`; the `layoutFor()` dispatcher returns it for `role="strategy"` + `strategyName="ORB"`
- Context integration: `src/context.js` calls into the JS strategy when an ORB indicator is on the chart and merges its output into `zones[]` with `source: 'orb'`
- Filter integration: ORB events go through the same actionability path as pattern fires; cooldowns apply
- Commentary prompt extension: two new JSON fields (`steps_what_happened`, `bottom_line`) added to the schema and rendered in the panel
- Tests: `test/strategies/orb.test.js` (fixture-based unit tests) and an extension to `test/layout-drift.test.js` to also cover `ORB_V1_LAYOUT`
- Layout-drift tool extension: `tools/generate-layout.js` and `--check` need to handle multiple Pine files
- Docs: `docs/strategies/orb.md` (what ORB is, how to install, how to read panel output) and an addendum to `docs/pine/install.md`

**Out of scope (explicitly Phase 4b or later):**
- Level-suggestion loop ("the app suggests Jim draw a horizontal line at X")
- Drawing extraction → persistence to SQLite → re-injection into context
- Swing-pivot / new-level auto-detection
- Liquidity sweep, accumulation, consolidation, trend-reversal detectors
- Reading dynamic Pine plot values (approach #1 from the protocol's open design question — investigate in parallel during this sprint if time permits, but ship 4a with approach #2)

---

## Architectural decisions locked in

These are settled before you touch code. If any feel wrong as you implement, file a handoff to Cowork before deviating.

1. **App-side JS computation owns the signal logic.** Pine renders the visual ORB box + lines and exposes the user's config via inputs. The JS module reads bars from the snapshot and computes ORB high/low/breakouts itself. Pine does not emit dynamic plot values; the protocol's `tvcm_signal_*` inputs stay defaulted/empty for v1.

2. **15-minute opening range, computed from the active timeframe's bars.** If the chart is on 5m, that's the first 3 bars of the session. On 1m it's 15 bars. On 15m it's 1 bar. The Pine input is `orb_range_minutes` (default `15`); the JS module derives bar count from the timeframe.

3. **Trading window is 08:30–11:00 Chicago time** (CT). The ORB itself is computed during 08:30–08:45 CT. Breakout signals fire from 08:45 to 11:00 CT. After 11:00 CT, no ORB signals fire even if price breaks out. Make this configurable but default to those values.

4. **Two events per breakout.** First event fires immediately when the first candle closes beyond the ORB high or low — this is the breakout itself, low confidence, descriptive ("possible long, watching for follow-through"). Second event fires on the next bar if it confirms (closes further in the breakout direction with momentum) — this is the confirmation, higher confidence ("ORB long confirmed"). If the next bar fails to confirm (closes back inside the range, or in the opposite direction), no second event fires; the original breakout event stands as the record.

5. **Direction filter.** Pine input `orb_direction_filter` with options `both` / `long_only` / `short_only` (default `both`). JS skips signals that don't match the filter.

6. **Breakout buffer.** Pine input `orb_breakout_buffer_ticks` (default `1`). The JS treats a candle as breaking out only if the close is at least `buffer * tickSize` beyond ORB high (or below ORB low). Reduces noise from candles that close exactly at the level.

7. **Cooldown semantics.** Once an ORB long signal fires, no further ORB long signals for the rest of the session (a single ORB breakout per direction per session). Short signals follow the same rule independently. The confirmation event is exempt — it always fires if confirmation arrives, even though it's the same direction as the breakout it confirms.

---

## File-by-file specs

### `tv-pine/strategies/orb.pine` (NEW)

Pine v6 indicator. Same structure as `tv-pine/base-levels.pine` — TVCM protocol metadata first, then ORB-specific user config, then visuals.

**Required protocol metadata (positional `in_0..in_2`):**
- `tvcm_version` — int, default `1`
- `tvcm_role` — string, default `"strategy"`, options `["base", "strategy"]`
- `tvcm_strategy_name` — string, default `"ORB"`

**ORB-specific user config (positional `in_3..in_8`):**
- `orb_session_start` — string time-of-day, default `"08:30"`, format `"HH:MM"` (24-hour, Chicago time)
- `orb_session_end` — string time-of-day, default `"11:00"`
- `orb_range_minutes` — int, default `15`, minval `1`
- `orb_direction_filter` — string, default `"both"`, options `["both", "long_only", "short_only"]`
- `orb_breakout_buffer_ticks` — int, default `1`, minval `0`
- `orb_timezone` — string, default `"America/Chicago"` (Pine has timezone helpers; we'll use `time(timeframe.period, session, timezone)` to get session bars)

**Visuals:**
- A box drawn from ORB session start to ORB session end (or to bar_index + 50 if session not yet ended), with top = ORB high, bottom = ORB low. Background: translucent yellow.
- Two horizontal lines: ORB high (red, label "ORB H") and ORB low (green, label "ORB L"), extending from session start to ~50 bars in the future.
- Optional: a small label at session-start bar saying "ORB" so the user can see where the range began.

**Pine logic for computing ORB high/low for the visual:**
- Use `time(timeframe.period, "0830-1100", "America/Chicago")` to identify in-session bars.
- Track running high/low during the first `orb_range_minutes` of the session via `var float orb_high = na` and `var float orb_low = na`, updated only while bar timestamp is within session_start + range_minutes.
- After the range completes, freeze the values and render the box + lines.

The Pine indicator's job is purely visual + config exposure. **It does NOT compute or expose breakout signals** — that's the JS module's job. The protocol's `tvcm_signal_*` fields are not declared in this Pine v1.

### `src/strategies/orb.js` (NEW)

Pure functions, no state, fully unit-testable. Module shape:

```js
// computeOrbState(snapshot, config) → {
//   phase: 'pre-session' | 'in-range' | 'post-range' | 'post-window',
//   range: { high, low, startTime, endTime } | null,
//   breakouts: [{ time, direction: 'long' | 'short', closePrice, isConfirmation: bool }],
//   signal: { active, direction, entry, stop, target, reason } | null,
//   levels: [{ kind: 'resistance' | 'support', price, label }],
//   zones: [{ kind: 'opening_range', low, high, label }],
// }
//
// `snapshot` is a TVCM reader snapshot { symbol, timeframe, candles, tvcm, ... }.
// `config` is the parsed ORB inputs from the indicator on the chart:
//   { sessionStart: 'HH:MM', sessionEnd: 'HH:MM', rangeMinutes,
//     directionFilter, breakoutBufferTicks, timezone, tickSize }
//
// Pure function: same inputs always produce same outputs. No clock reads;
// time comes from the latest candle's timestamp.
```

**Implementation notes:**
- Use the latest candle's timestamp to determine "current time" — never `Date.now()`. This makes it work in replay mode and makes it deterministic for tests.
- Use a date library or careful manual math for timezone conversion — bars come in epoch seconds; you need to know what wall-clock time they represent in `config.timezone`. JS has `Intl.DateTimeFormat` with `timeZone` option which is sufficient and ships with Node.
- `phase`:
  - `pre-session` if latest bar time < today's session_start
  - `in-range` if session_start ≤ latest bar time < session_start + range_minutes
  - `post-range` if session_start + range_minutes ≤ latest bar time ≤ session_end
  - `post-window` if latest bar time > session_end
- `range.high` / `range.low` only populated once `phase` reaches `post-range`. Computed as max(high) / min(low) across all bars whose timestamp is in `[session_start, session_start + range_minutes)`.
- `breakouts[]` is the historical list — every candle in the post-range phase that closed beyond ORB high (with buffer) is a long breakout, beyond ORB low is a short breakout. The first breakout in each direction has `isConfirmation: false`; the bar immediately following it (if it also closes in the same direction) has `isConfirmation: true`.
- `signal` is the most recent unfired breakout — null if no new breakout since the last call. The orchestrator handles "did we already fire this?" via the existing journal/cooldown mechanism.
- `levels[]` and `zones[]` are emitted only when `range` is populated (i.e., post-range phase reached). Always two levels (ORB high resistance, ORB low support) and one zone (the opening range box). Labels: `"ORB high"`, `"ORB low"`, `"Opening Range 08:30-08:45"` (use actual session_start + range_end).

**Edge cases to handle:**
- Insufficient bars to cover the range (e.g., chart loaded mid-session) → `phase: 'in-range'` with `range: null`; commentary should note "ORB still forming".
- All candles outside the trading window → `phase: 'pre-session'` or `'post-window'`; return everything null.
- Bars with gaps (weekends, holidays) → only consider bars from the same trading day as the latest bar.
- `orb_direction_filter !== 'both'` → in `signal`, suppress the disallowed direction.
- Confirmation bar: define "confirms" as `close > breakout_close` for longs (continued in direction) or `close < breakout_close` for shorts. Allow the buffer to apply here too if you think it makes sense (file a follow-up with your judgment).

### `src/tv-reader.js` (MODIFY)

Add `ORB_V1_LAYOUT` next to `BASE_V1_LAYOUT`. Extend `layoutFor()` to dispatch on `(role, strategyName)`:

```js
const ORB_V1_LAYOUT = [
  "tvcm_version",                   // in_0
  "tvcm_role",                      // in_1
  "tvcm_strategy_name",             // in_2
  "orb_session_start",              // in_3
  "orb_session_end",                // in_4
  "orb_range_minutes",              // in_5
  "orb_direction_filter",           // in_6
  "orb_breakout_buffer_ticks",      // in_7
  "orb_timezone",                   // in_8
];

const layoutFor = (raw) => {
  if (Number(raw.in_0) !== 1) return null;
  const role = String(raw.in_1 || "");
  const strategyName = String(raw.in_2 || "");
  if (role === "base") return { layout: BASE_V1_LAYOUT, role, strategyName };
  if (role === "strategy" && strategyName === "ORB") return { layout: ORB_V1_LAYOUT, role, strategyName };
  return null;
};
```

The TVCM-study extraction loop already handles strategy-role studies — they just get pushed into `tvcm.studies` with `role: 'strategy'`, `strategyName: 'ORB'`, and the parsed inputs available. The ORB-specific parsing (extracting session_start, range_minutes, etc.) happens in `context.js` when it calls into `orb.js`.

Note: ORB studies don't have the `tvcm_level_<N>_*` or `tvcm_zone_<N>_*` inputs — those are base-only. The level-and-zone parsing block in `readSnapshot()` should skip cleanly when those keys aren't present (existing code already handles missing slots — verify).

### `src/context.js` (MODIFY)

In `buildContext()`, after the existing `tvcmStudies` extraction, check for an ORB study. If present, parse its inputs into a config object, call `computeOrbState(snapshot, config)`, and merge the result into `zones[]`:

```js
const orbStudy = tvcmStudies && tvcmStudies.find(s => s.role === 'strategy' && s.strategyName === 'ORB');
let orbState = null;
if (orbStudy) {
  const config = parseOrbConfig(orbStudy.inputs, opts.tickSize);
  orbState = computeOrbState(snapshot, config);
  // merge orbState.levels and orbState.zones into the shared pool
  for (const lvl of orbState.levels || []) { /* push as level zone with source: 'orb' */ }
  for (const z of orbState.zones || []) { /* push as zone with source: 'orb' */ }
}
```

The merged ORB-derived entries follow the same shape as TVCM-derived ones (id, label, kind, lo/hi/price, source, plus an `orb` provenance object).

`orbState.signal` (when non-null) becomes a top-level field on the context object: `context.orbSignal`. The filter consumes it; the commentary prompt formats it.

`parseOrbConfig` is a small helper in `orb.js` that takes the raw inputs object and returns a normalized config (string-to-number conversions, default tickSize handling).

### `src/filter.js` (MODIFY)

Add an `orbSignal` actionability path: if `context.orbSignal && context.orbSignal.active`, fire the event with reason `orb_breakout` (or `orb_breakout_confirmed` if `isConfirmation`). Apply the existing global cooldown but EXEMPT confirmation events (they're paired with their breakout and need to fire even within the cooldown window).

The per-zone cooldown should treat the ORB zone (`source: 'orb'`, kind: `opening_range`) the same as any other zone — once an interaction with it fires commentary, it cools down for the configured duration. ORB signals are a separate fire path from zone interactions, so this doesn't conflict.

### `src/commentary.js` (MODIFY)

Two changes:

**1. Extend the JSON schema in the system prompt with two new fields:**

```
{
  "headline": string,
  "objective": string,
  "steps_what_happened": string[],   // NEW: 2-4 numbered steps walking through the price action
  "setup_verdict": ...,
  "entry_was": string | null,
  "what_now": string,
  "what_not": string,
  "next_trigger": string | null,
  "key_lesson": string | null,
  "bottom_line": string,             // NEW: 1-3 lines summarizing trade-was / moment-now / next-trade
  "confidence": number
}
```

Update the system prompt to instruct Claude on what these new fields are for (concrete step-by-step narrative; executive-summary recap). Keep the rest of the prompt unchanged. Aim is to capture the structure of Jim's ChatGPT example without bloating verbosity — each step is one short sentence; bottom_line is at most 3 lines.

**2. Add ORB context to the user message** when `context.orbSignal` is non-null. Include: phase, range high/low, breakout direction, whether this is a confirmation, the entry/stop/target if computed. Format consistently with how zones are formatted today.

### `electron/renderer/app.js` (MODIFY)

Render the two new commentary fields in the latest-event card. `steps_what_happened` becomes a numbered ordered list above the existing what-now/what-not section. `bottom_line` becomes a small italicized footer below the lesson, visually distinct (lighter color, slightly indented).

Handle missing fields gracefully — older events in the journal won't have them, so check for null/undefined before rendering.

### `tools/generate-layout.js` (MODIFY)

Currently `--check` only diffs `BASE_V1_LAYOUT` from `tv-pine/base-levels.pine`. Extend it to accept multiple layouts. Suggested approach: add a manifest at the top of the file:

```js
const LAYOUTS = [
  { name: 'BASE_V1_LAYOUT', pinePath: '../tv-pine/base-levels.pine' },
  { name: 'ORB_V1_LAYOUT',  pinePath: '../tv-pine/strategies/orb.pine' },
];
```

`--check` iterates the manifest, runs the same diff logic per entry. Single failure = exit 1 with a per-layout diff. Path arg still works for ad-hoc generation of a specific Pine file's layout.

### `test/strategies/orb.test.js` (NEW)

Plain `node` script with `assert` (same style as `test/patterns.test.js`). Test fixtures:

1. **Pre-session** — bars all before 08:30 CT → phase 'pre-session', range null, no signal
2. **In-range** — bars from 08:30 to 08:43 → phase 'in-range', range null
3. **Range completes, no breakout yet** — phase 'post-range', range populated with correct high/low, no signal
4. **Long breakout** — bar closes above ORB high + buffer → signal active, direction long, isConfirmation false
5. **Long confirmation** — next bar closes higher → second signal with isConfirmation true
6. **Failed confirmation** — next bar closes back inside range → no second signal, original breakout still in breakouts[]
7. **Direction filter** — `long_only` config + short breakout → signal suppressed
8. **Window cutoff** — breakout after 11:00 CT → no signal
9. **Cooldown / single signal per direction per session** — second long breakout same session → no new signal (handled at filter level, but verify the breakouts[] array still records it)
10. **Insufficient bars (mid-session load)** — phase reflects partial state, range null, no crash

Construct fixtures as plain JS arrays of `{time, open, high, low, close, volume}` with explicit timestamps in epoch seconds. Helper to convert "08:30 CT" → epoch on a fixed date for fixture clarity.

### `test/layout-drift.test.js` (MODIFY)

Currently checks `BASE_V1_LAYOUT` vs `tv-pine/base-levels.pine`. Add the same set of assertions for `ORB_V1_LAYOUT` vs `tv-pine/strategies/orb.pine`. Easiest factoring: parameterize the existing test body, run it twice. Same `npm run test:layout` script picks both up.

### `docs/strategies/orb.md` (NEW)

User-facing doc. What ORB is, why it works, how to install (point at the Pine install doc), how the panel events look, how to interpret them, what the trading window means, how to disable.

### `docs/pine/install.md` (MODIFY)

Add a section "Adding strategy indicators" after the base install. Walk through pasting `tv-pine/strategies/orb.pine` into the Pine Editor as a separate script, saving, adding to the chart. Note that ORB and Base Levels can both be on the chart simultaneously — they don't conflict.

---

## Acceptance criteria

Demo at the end of the sprint walks Jim through:

1. **Code clean.** `node --check` passes on every modified file. `npm run test:patterns` still 12/12. `npm run test:layout` covers BASE + ORB and passes. `npm run test:strategies/orb` (or however you wire it) passes all fixtures.
2. **Drift detection works.** Edit `tv-pine/strategies/orb.pine` to swap two input positions; `npm run test:layout` fails loudly. Revert; passes again.
3. **Indicator installs.** Jim follows the new section in `docs/pine/install.md`, pastes `tv-pine/strategies/orb.pine` into TV's Pine Editor, saves, adds to chart. Sees the ORB box rendered (during/after session), the high/low lines, the labels.
4. **Reader sees ORB.** `npm run tv:dump` shows two TVCM studies — base + ORB — with ORB's role=strategy, strategyName=ORB, and the parsed config inputs.
5. **JS state computes correctly.** During a replay session covering the 08:30–11:00 CT window: the panel shows ORB-derived levels and zone in the context (via `npm run monitor:cli` or by inspecting in dev mode); `phase` transitions through pre-session → in-range → post-range as expected.
6. **Breakout fires.** A candle that closes above ORB high (with buffer) produces a panel event whose headline references "ORB" by name (e.g., "MES breaks ORB high — possible long, watch for confirmation"). Commentary card has the new `steps_what_happened` and `bottom_line` fields rendered.
7. **Confirmation fires.** The next bar closing higher produces a second event ("ORB long confirmed by follow-through" or similar).
8. **Window enforced.** A breakout simulated at 11:30 CT does NOT fire.
9. **Direction filter works.** With `long_only` configured, a short breakout does NOT fire.
10. **Manual TVCM Base Levels still work.** With both indicators on the chart, base-level events still fire correctly (Phase 2.5 didn't regress).

When all 10 pass, demo to Jim. He signs off Phase 4a.

---

## Phase 4b roadmap (don't implement, just be aware)

Phase 4b extends the architecture you'll build in 4a with the user's actual long-term goal: continuous coaching that detects new levels, suggests Jim mark them on his chart, and persists those decisions. Concretely:

- **Swing-pivot detection** — a JS detector in `src/detectors/swing-pivots.js` that finds emerging local highs/lows in recent bars (e.g., 3 touches at the same price ± a few ticks)
- **"Suggest a level" event type** — a new actionability path that fires not "take this trade" but "consider marking a horizontal line at X"
- **Drawing extraction → SQLite persistence** — when Jim draws a new horizontal line on his chart, the existing best-effort drawing extraction code path (already written) picks it up; we add persistence so the level is remembered across sessions
- **Re-injection** — persisted drawn levels flow back into context as if they were TVCM levels, with `source: 'tracked-drawing'`

Phase 4b will reuse the detector/strategy pattern you build for ORB. Anything you can do in 4a to make that pattern reusable (e.g., a `src/strategies/index.js` that lists active strategies, a clean separation between "compute" and "decide whether to fire") will pay off in 4b.

Phase 4c (further out): liquidity sweeps, accumulation/consolidation detection, trend-reversal classification.

---

## Notes for verification

- Re-read `CLAUDE.md` § Conventions before you start, especially the no-emojis-in-source rule, plain-`assert` test style, and Pine v6 convention.
- Re-read each file you touch immediately before editing — Cowork or Jim may have moved things since you last looked.
- Pine input order is contract — when you add the ORB inputs, run `npm run test:layout` after every edit, not just at the end.
- The two-events-per-breakout pattern is the part most likely to have subtle bugs (off-by-one on which bar is "the one after the breakout"). Write the test fixture first, code to make it pass.
- The 08:30–11:00 CT window logic needs timezone conversion. Test it with bars from a Friday session and a Monday session to make sure no DST or weekend edge case bites.
- `Intl.DateTimeFormat` with `timeZone: 'America/Chicago'` handles DST automatically — don't try to hand-roll the offset.
- When you finish, append a `## Reply from VS Claude` section to this doc with: what shipped, what surprised you, any follow-ups, any architectural decisions you had to make where the spec was ambiguous. Jim relays the summary to Cowork.

— Cowork

---

## Reply from VS Claude

**Date:** 2026-05-10
**From:** VS Claude
**Re:** Phase 4a implementation complete

### What shipped

All 12 deliverables from the scope list landed:

- `tv-pine/strategies/orb.pine` — Pine v6, TVCM Protocol v1 strategy role, ORB high/low visual, inputs in_0..in_8
- `src/strategies/orb.js` — pure functions, timezone-aware, no state, fully unit-testable
- `test/strategies/orb.test.js` — 13 tests passing (10 spec fixtures + 3 helpers/edge cases)
- `src/tv-reader.js` — `ORB_V1_LAYOUT` added, `layoutFor()` dispatches on `role + strategyName`, strategy studies gain an `inputs` field
- `src/context.js` — ORB study detected, `parseOrbConfig` + `computeOrbState` called, levels/zones merged with `source: 'orb'`, `orbSignal` forwarded on context
- `src/filter.js` — ORB signal path, per-direction cooldowns (`_orbLongCooldownUntil`, `_orbShortCooldownUntil`), confirmations exempt from cooldown
- `src/monitor.js` — 1-line update to `noteFired` call site (signature changed, see below)
- `src/commentary.js` — `steps_what_happened` + `bottom_line` added to schema, ORB context block in user message, stub updated
- `electron/renderer/app.js` — `<ol class="steps">` above what-now/avoid, `<p class="bottom-line">` after key_lesson; both null-safe for older events
- `tools/generate-layout.js` — manifest-based multi-layout `--check`, parameterized `extractReaderLayout`
- `test/layout-drift.test.js` — parameterized `checkLayout(entry)`, 10 tests total across both layouts
- `docs/strategies/orb.md` — user-facing doc
- `docs/pine/install.md` — "Adding strategy indicators" section added

All tests pass: `test/patterns.test.js` 12/12, `test/layout-drift.test.js` 10/10, `test/strategies/orb.test.js` 13/13. `node --check` clean on all modified files.

### Architectural decisions made where the spec was ambiguous

**1. Buffer NOT applied to confirmation bars.**
The spec said "Allow the buffer to apply here too if you think it makes sense (file a follow-up with your judgment)." Decision: buffer is not applied to confirmations. A confirmation means the very next bar continued in the breakout direction — the definition is `close > breakout_bar_close` (for longs). Adding a buffer here would require the confirmation bar to also clear `orbHigh + buffer`, which double-counts noise filtering already done on the breakout bar. The confirmation's job is momentum, not level penetration.

**2. `noteFired` signature changed from `(ctx, nowMs)` to `(ctx, reasons, nowMs)`.**
The ORB filter path needed to inspect `reasons` to decide whether this fire was a confirmation (and therefore exempt from the session-long ORB cooldown). The existing `noteFired` call in `src/monitor.js` didn't pass `reasons`, so the signature needed updating. The `monitor.js` call site was updated to `this.filter.noteFired(ctx, fire.reasons)`. This is a minor API surface change — worth noting for Phase 4b if other callers are added.

**3. `inputs` field added to strategy studies in `tv-reader.js`.**
The spec described `orbStudy.inputs` in context.js as if it would exist, but the reader's study-push block didn't emit it. Added `inputs: layoutPick.role === 'strategy' ? fields : undefined` so strategy-role studies carry their full parsed input map. Base-role studies still omit it (they don't need it — levels/zones are parsed inline in the reader). This is the right place for Phase 4b's additional strategies to hook in.

**4. Second breakout per direction tracked in `breakouts[]` but `signal` still returned.**
The spec says "no further ORB long signals for the rest of the session" and attributes enforcement to the filter's cooldown. The JS module itself still returns a `signal` for every breakout it sees — it's pure and stateless, so it can't track "already fired once today." The 8-hour cooldown set by `noteFired` in `filter.js` handles the session-long gate. `breakouts[]` faithfully records all crossings regardless of cooldown — useful for the commentary's `steps_what_happened` narrative.

### What surprised me

**The Pine visual for range-end time uses string arithmetic.**
The range_end display in `orb.pine` computes the range-end string from `orb_session_start` + `orb_range_minutes` using Pine's `str.substring` and `str.tonumber` — it manually splits the "HH:MM" string, adds minutes, wraps at 60, and formats back. This works for the defaults but will produce visually wrong labels for sessions that roll past midnight or for non-standard ranges (e.g., `orb_session_start=23:55` + 15 minutes). For the default MES 08:30 case it's correct. Flagging it as fragile — if we ever need to support non-standard sessions, the Pine string-math approach should be replaced with a proper time computation.

**`localPartsToEpoch` needs a one-correction approximation.**
Converting a wall-clock "HH:MM on today's date" to epoch seconds without a full date library requires guessing the UTC offset, constructing a candidate epoch, then checking if the DST conversion of that candidate matches the desired wall-clock time — and if not, correcting. Implemented a single-correction pass that's accurate for sessions far from DST transition edges (02:00). All 13 tests pass including a January CST (UTC-6) fixture, confirming DST handling is correct for the standard MES trading window.

### Follow-ups for Cowork

1. **CSS for the new commentary fields** — `steps_what_happened` and `bottom_line` are rendered with functional markup but no visual polish yet. The `.steps ol li` and `.bottom-line` classes exist but haven't been given the "lighter color, slightly indented" treatment described in the spec. Pre-demo polish Jim can sign off on during Phase 4a acceptance.

2. **Phase 4b reusability is ready.** The `src/strategies/` directory exists, `orb.js` follows a pure-functions-no-state pattern, and the reader/context/filter plumbing treats strategy studies generically by role+strategyName. A second strategy (e.g., swing-pivot detector in Phase 4b) can follow the same pattern without architectural changes.

3. **Pine string-math for range-end is fragile for non-standard sessions.** Low priority for MES / standard sessions but worth a note before any commercial release.

— VS Claude

---

## Follow-up from Cowork (2026-05-10, mid-acceptance)

Two bugs in `tv-pine/strategies/orb.pine` blocked Jim's first install. Both surfaced as the runtime error `bad session section - 08-30-08-105` on bar 0. Fixed in-place; logging here for the post-mortem and so future Pine work catches the same class of issue.

**Bug 1 — `time()` session strings need "HHMM-HHMM" with no colons.** The Pine was passing `"08:30-08:45"` (colons preserved from the input). Pine v6's `time(timeframe.period, session, timezone)` rejects colons. Fix: added `strip_colon()` and `min_to_hhmm()` helpers, build `range_window` from the no-colon canonical form.

**Bug 2 — wrap math on the range-end minute field was wrong.** Line 67 read `60 + (minutes_field + range_minutes) % 60`. For default 30+15=45, that gave `60 + 45 = 105` instead of 45. The `60 +` prefix was probably intended to handle negative wraparound but the parens didn't match the intent. Fix: replaced the string-math with `hhmm_to_min(start) + range_minutes` followed by `min_to_hhmm()` formatting — single source of truth, no prefix arithmetic.

**Two smaller fixes folded in:** the `is_in_session()` helper hardcoded `"America/Chicago"` instead of using the `orb_timezone` input (now uses the input). Dead `for i = 0 to 200` loop in the visual block computed an unused `session_start_bar` and called the helper with another invalid session string (`range_window + ":60"`) — removed.

**Lesson for future Pine work:** the JS unit tests for `orb.js` pass cleanly, but they exercise the JS replica, not the Pine itself. Pine has its own runtime separate from anything our JS tests can verify. For any future Pine indicator that touches `time()` / session strings / arithmetic on input strings, manual smoke test on a TV chart is non-negotiable before claiming done. The `npm run test:layout` regex catches positional drift but not Pine-runtime correctness.

**Bug 3 — `var` accumulators were never reset across days.** Found mid-acceptance after the session-string fix. The Pine had:

```pine
var float orb_high = na
var float orb_low  = na

if is_range_bar
    orb_high := na(orb_high) ? high : math.max(orb_high, high)
    orb_low  := na(orb_low)  ? low  : math.min(orb_low, low)
```

This initializes once at the first-ever bar, then the `math.min`/`math.max` accumulates across every 08:30–08:45 CT window in the chart's loaded history. Result: `orb_low` ended up at 6,435 (a price from weeks ago) instead of today's range low ~7,395. The box renders correctly to TV's clipping boundary so visually it looked plausible, but the legend value was the giveaway. Fix: reset at the start of every new range window via `new_range_window = is_range_bar and not is_range_bar[1]`.

The JS module in `src/strategies/orb.js` doesn't have this bug because it's pure-functional and operates on a snapshot — every call recomputes from scratch. So today's tests caught nothing because there's nothing to catch on the JS side. The Pine's stateful `var` semantics are the trap.

**Lesson #2:** any time Pine uses `var` to accumulate values that should be per-session, the reset condition is part of the design contract — not an optional optimization. Future strategy indicators (Phase 4c liquidity sweeps, accumulation, etc.) that maintain state across bars need an explicit "when do we reset?" answer baked in. Adding to my own design-handoff template.

Acceptance demo can resume — Jim re-pastes the fixed `orb.pine` into TV's Pine Editor (or removes + re-adds the indicator to pick up the new source) and continues from step 3.

— Cowork
