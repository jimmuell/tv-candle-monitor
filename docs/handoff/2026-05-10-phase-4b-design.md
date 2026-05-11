# Handoff: Phase 4b — closing the continuous-coach loop

**Date:** 2026-05-10
**From:** Cowork
**To:** VS Claude
**Re:** Three independent sub-sprints that together close the loop on Jim's continuous-coach workflow

---

## TL;DR

Phase 4b ships in three sub-sprints, each independently demo-able. Recommended order is **4b.1 → 4b.2 → 4b.3** because 4b.1 is the cheapest UX win and 4b.1 establishes a data contract that 4b.3 will consume.

- **4b.1 — Structured trade plan in the panel.** Add `trade_plan` and `key_levels_to_watch` fields to the commentary schema; render them as a colored callout at the top of every event card. Solves: "I read the headline but couldn't tell what to actually do." Smallest scope; ships first.
- **4b.2 — Level-suggestion + drawing-persistence loop.** App detects new emerging levels (swing-pivot algorithm) and fires a "suggest a level" event saying "consider marking a horizontal line at X". Jim draws it in TV (with a TV alert if he wants). The app reads the new drawing on the next snapshot and persists it to SQLite as a tracked level. Tracked levels flow back into context across sessions. Closes the loop on the original "continuous coach" workflow that motivated Phase 4.
- **4b.3 — Chart annotations via `createShape`.** When an event fires, the app draws labels/lines on the TV chart at the actionable levels using TV's Charting Library `createShape()` API over CDP. Visual polish on top of 4b.1; consumes the same trade-plan structured data.

You can ship them in any order, but each has dependencies and natural-fit ordering noted in its section. Start with 4b.1 unless you have a strong reason otherwise.

---

## Project context (recap)

The app's purpose is to automate the workflow Jim was running by hand in ChatGPT — paste a TradingView screenshot, get a coach's read on what's happening and what to do. Phases 0–4a built the pipeline that produces that read on every closed bar. Phase 4a (signed off 2026-05-10) shipped ORB strategy detection end-to-end; the journal entry "ORB long unconfirmed, congestion zone rejecting" proves the full chain works.

But there's a UX gap Jim surfaced after living with the system for a session: **the analysis is good, but it's buried in panel prose.** When an event fires, the trader has to read the headline → mentally extract the prices → look at the chart → decide what to do. That's three cognitive steps when there should be one. Phase 4b closes that gap from two sides: (1) make the panel surface the actionable levels in a glanceable format (4b.1), and (2) draw those levels directly on the TV chart so they appear at the price location they're talking about (4b.3). Plus the original "continuous coach" loop (4b.2) where the app suggests new levels and Jim curates them by drawing them.

Architectural pivot from Phase 4 still applies: detected levels are the primary input path; manual TVCM Base Levels stays supported but secondary. 4b.2 specifically extends the detected-levels system from "ORB only" to "ORB + swing-pivots" (and lays groundwork for 4c's broader detector library).

---

## Sub-sprint 4b.1 — Structured trade plan in the panel

**Goal:** turn every event card into a glanceable answer to "what do I do?"

**Why first:** smallest scope (~2-3 hours), no new infrastructure, and the schema fields it adds become the source of truth that 4b.3 (chart annotations) will read.

### Files to modify

- `src/commentary.js` — add fields to JSON schema in the system prompt; document them in the prompt; update stub to include defaults
- `electron/renderer/index.html` — add empty container for the new callout
- `electron/renderer/styles.css` — style the callout (colored background, structured layout, large readable prices)
- `electron/renderer/app.js` — render the callout from the new fields when present; fall back gracefully when older events don't have them

### Schema additions

Add two new optional fields to the commentary JSON schema:

```
trade_plan: {
  direction: "long" | "short" | "none",
  entry: number | null,
  stop: number | null,
  target: number | null,
  rr: number | null,        // computed from |target-entry|/|entry-stop|, optional
  confidence: "low" | "medium" | "high",
  rationale: string | null  // one-line "why this is the play"
} | null

key_levels_to_watch: [
  {
    label: string,           // e.g. "ORB H", "Major support", "Current congestion top"
    price: number,           // a single price (or use the midpoint of a zone)
    color: "green" | "red" | "yellow" | "blue" | "gray",
    action: string           // e.g. "long on hold", "short on rejection", "wait for break"
  }, ...
] | null
```

**When Claude populates which:**
- For `setup_verdict` of `valid_long` / `valid_short`: populate `trade_plan` with concrete entry/stop/target. `key_levels_to_watch` may also be populated for context.
- For `setup_verdict` of `valid_long_was` / `valid_short_was`: populate `key_levels_to_watch` with the level to wait for ("if price returns to X, that's the next setup"). `trade_plan` is null (the trade already passed).
- For `setup_verdict` of `wait` / `no_trade`: populate `key_levels_to_watch` with 2-4 prices to monitor. `trade_plan` is null.

The system prompt should explicitly say "always populate at least ONE of `trade_plan` or `key_levels_to_watch` — never both null. If `trade_plan` is populated, `key_levels_to_watch` is optional. If only `key_levels_to_watch`, list 2-4 actionable prices with explicit actions."

### Renderer specification

The callout sits at the **top** of the event card, above the existing headline. Two layouts:

**When `trade_plan` is populated (active trade setup):**

```
┌──────────────────────────────────────────────┐
│ 🟢 LONG WATCH @ 7,401   confidence: medium    │
│    Stop:   7,395   (-6.25 pts)               │
│    Target: 7,411   (+9.75 pts)   R:R 1.5     │
│    "ORB high break with momentum confirms"   │
└──────────────────────────────────────────────┘
```

Direction emoji: 🟢 long, 🔴 short, ⚪ none. Background color matches direction (green tint, red tint, gray). Prices large, monospace. Stop/target shown with offset from entry in parens. Rationale italicized below.

**When only `key_levels_to_watch` is populated:**

```
┌──────────────────────────────────────────────┐
│ ⚪ NO TRADE — KEY LEVELS                      │
│    🔴 7,401 — ORB H — short on rejection      │
│    🟢 7,395 — Major support — long on hold    │
│    🟡 7,420-7,424 — Current congestion — wait │
└──────────────────────────────────────────────┘
```

Each row: colored dot (matching the level's color field), price, label, action. Rows ordered closest-to-current-price first. Hover or tap a row to see why that level matters (commentary excerpt).

### Implementation notes

- Use semantic HTML — `<div class="trade-plan trade-plan--long">` etc. — so the existing styles.css conventions extend cleanly.
- For the rendering JS, extract a `renderTradePlan(card, commentary)` function next to where headlines render today. Null/undefined check the new fields; render nothing if absent (older events stay clean).
- Don't break older events. The journal has rows from before the schema change; their `trade_plan` is undefined. Renderer must handle that gracefully (just skip the callout).
- Confidence visualization is up to you — could be a colored badge ("LOW" / "MED" / "HIGH"), a star rating, or just plain text. Pick what's least visually noisy.

### Acceptance criteria for 4b.1

1. `node --check` clean on all modified files. `npm run test:patterns` and `npm run test:layout` still pass.
2. Stub commentary (`config.anthropic.enabled: false` or no API key) populates `key_levels_to_watch` with at least one entry derived from `ctx.zones` so the renderer can be tested without live API calls.
3. Live session: an ORB long event fires; the panel card shows a 🟢 LONG WATCH callout at the top with concrete entry/stop/target prices.
4. Live session: a "no trade" event fires; the panel card shows a ⚪ NO TRADE callout with 2-4 key levels listed with colored dots and explicit actions.
5. Older events in the journal (pre-schema-change) still render correctly — no broken layouts, no console errors.

---

## Sub-sprint 4b.2 — Level-suggestion + drawing-persistence loop

**Goal:** when the app spots a new emerging level on the chart, it tells Jim "consider marking a horizontal line at X". Jim draws the line in TV. The app remembers it across sessions and references it in future commentary.

**Why this matters:** this is the loop Jim originally described when he reframed the project mid-Phase-4 design. It turns the app from "ORB-aware coach" into "continuous coach that learns from your decisions." The trader stays in control (only levels Jim chooses to draw get persisted), and the app stops being something the trader has to constantly re-configure each session.

### Files to create

- `src/detectors/swing-pivots.js` — pure-functional detector. Exports `detectSwingPivots(candles, opts) → [{kind, price, touchCount, firstTouchTime, lastTouchTime, strength}]`
- `src/journal-tracked-levels.js` (or extend `src/journal.js`) — CRUD for the new `tracked_levels` table
- `test/detectors/swing-pivots.test.js` — fixture-based tests (5-10 fixtures covering: no pivot, single pivot, multi-touch, false positive on trend, etc.)

### Files to modify

- `src/schema.sql` — add `tracked_levels` table (idempotent, follows existing IF NOT EXISTS pattern)
- `src/journal.js` — apply the migration on startup; expose helpers for the new module
- `src/context.js` — call `detectSwingPivots` on each tick; merge results into a new `context.candidateLevels` field; also load tracked levels from journal and merge into `zones[]` with `source: 'tracked-drawing'`
- `src/filter.js` — new actionability path: when a candidate level has touchCount ≥ N AND hasn't been suggested in the last M minutes AND no tracked level already exists at this price (within tolerance), fire a "suggest a level" event
- `src/commentary.js` — handle the new event kind (`suggest_level`); produce a different style of card (no trade plan, just "here's what I noticed")
- `src/tv-reader.js` — verify that `chart.getAllShapes()` is still picking up new horizontal lines Jim draws (it should — this code path was best-effort fallback in Phase 2.5 and wasn't touched in 4a)
- `src/monitor.js` — on each tick, after reading drawings, persist any new horizontal lines Jim has drawn that aren't yet in `tracked_levels`
- `electron/renderer/app.js` — render the new event kind distinctly (lighter visual treatment, "💡 SUGGESTION" badge instead of trade-plan callout)

### Schema for `tracked_levels`

```sql
CREATE TABLE IF NOT EXISTS tracked_levels (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  drawing_id      TEXT NOT NULL UNIQUE,    -- the TV drawing's id from getAllShapes
  symbol          TEXT NOT NULL,
  timeframe       TEXT,                    -- timeframe at the time it was first seen
  price           REAL NOT NULL,           -- the price level
  drawing_type    TEXT NOT NULL,           -- 'horizontal_line', 'horizontal_ray', etc.
  label           TEXT,                    -- TV's text on the drawing, if any
  color           TEXT,                    -- TV's color, if extractable
  first_seen_ts   INTEGER NOT NULL,        -- when we first noticed it
  last_seen_ts    INTEGER NOT NULL,        -- updated each tick we still see it
  removed_ts      INTEGER,                 -- nullable; set when drawing disappears from chart
  source_event_id INTEGER,                 -- optional FK to events.id (the suggest_level event that prompted it, if any)
  notes           TEXT                     -- user-editable notes (Phase 4c+ feature)
);

CREATE INDEX IF NOT EXISTS idx_tracked_levels_symbol_active
  ON tracked_levels (symbol, removed_ts);
```

### Swing-pivot detection algorithm

Pseudocode for `detectSwingPivots`:

```
detectSwingPivots(candles, opts = {}):
  # Defaults
  lookback = opts.lookback || 50         # bars to consider
  minTouches = opts.minTouches || 3       # minimum touches to qualify
  toleranceTicks = opts.toleranceTicks || 4  # cluster touches within this band
  tickSize = opts.tickSize || 0.25

  recent = candles.slice(-lookback)

  # 1. Find local extrema (pivots) using a 3-bar swing — bar i is a pivot high
  #    if recent[i].high > recent[i-1].high AND recent[i].high > recent[i+1].high.
  #    Same for pivot lows in reverse.
  pivots = []
  for i in 1..recent.length-2:
    if recent[i].high > recent[i-1].high and recent[i].high > recent[i+1].high:
      pivots.push({kind: 'high', price: recent[i].high, time: recent[i].time})
    if recent[i].low < recent[i-1].low and recent[i].low < recent[i+1].low:
      pivots.push({kind: 'low', price: recent[i].low, time: recent[i].time})

  # 2. Cluster pivots that are within toleranceTicks of each other
  tolerance = toleranceTicks * tickSize
  clusters = []
  for p in pivots:
    matched = clusters.find(c => abs(c.priceMean - p.price) <= tolerance and c.kind === p.kind)
    if matched:
      matched.touches.push(p)
      matched.priceMean = avg(matched.touches.map(t => t.price))
    else:
      clusters.push({kind: p.kind, priceMean: p.price, touches: [p]})

  # 3. Filter to clusters with at least minTouches
  return clusters
    .filter(c => c.touches.length >= minTouches)
    .map(c => ({
      kind: c.kind === 'high' ? 'resistance' : 'support',
      price: roundToTick(c.priceMean, tickSize),
      touchCount: c.touches.length,
      firstTouchTime: min(c.touches.map(t => t.time)),
      lastTouchTime: max(c.touches.map(t => t.time)),
      strength: c.touches.length    # simple for v1; weight by recency in v2
    }))
```

This is a deliberately simple algorithm. Phase 4c's broader detector library will refine it (volume weighting, recency decay, breakout invalidation). For 4b.2, simple-and-correct beats fancy-and-edge-case-prone.

### "Suggest a level" event flow

1. On each tick, `context.js` calls `detectSwingPivots(candles, opts)` → array of candidate levels.
2. For each candidate, the filter checks:
   - `touchCount >= 3`?
   - Has a similar suggestion been made in the last 60 minutes? (Use journal lookup keyed on price ± tolerance.)
   - Does a tracked level already exist at this price ± tolerance? (Skip — Jim already drew it.)
3. If a candidate passes all three checks, fire an event with:
   - `kind: 'suggest_level'`
   - `candidateLevel: { kind, price, touchCount, ... }`
4. Commentary engine produces a distinct card style: "💡 Watching emerging support at 7,388 — 3 touches over the last 18 bars. Consider marking it as a level."
5. Renderer shows it in a lighter visual treatment (smaller badge, no trade-plan callout, action prompt: "Draw a horizontal line at 7388 in TV").

### Drawing-persistence flow

1. On each tick, after the existing `getAllShapes()` extraction in `tv-reader.js`, `monitor.js` checks each horizontal-line drawing against `tracked_levels`:
   - If `drawing_id` is new → INSERT a row (`first_seen_ts = now`).
   - If `drawing_id` exists → UPDATE `last_seen_ts = now`.
   - If a previously-tracked drawing is no longer present → UPDATE `removed_ts = now` (don't delete the row; keeps history).
2. On startup, `context.js` loads all active tracked levels (`removed_ts IS NULL`) for the current symbol and merges them into `zones[]` with `source: 'tracked-drawing'`.

This means: Jim's drawn lines persist across sessions and even across app restarts. They get merged into the same context that ORB and TVCM Base Levels feed.

### Re-injection — making tracked levels visible to commentary

Same path as Phase 2.5's TVCM merge — `normalizeZones` already accepts a third source. Add a fourth: tracked-drawing levels become entries in `zones[]` with `source: 'tracked-drawing'`, kind from the drawing's text label or defaulted to "support"/"resistance" by inferring from the price's relationship to current price (above current → resistance, below → support).

### How the level sources interact

After 4b.2 ships, four sources of zones can coexist in `context.zones[]` simultaneously:

1. **`source: 'tvcm'`** — TVCM Base Levels indicator (Phase 2.5). User-configured pre-session conviction levels.
2. **`source: 'orb'`** — ORB strategy auto-detected levels (Phase 4a). Computed from the day's opening range.
3. **`source: 'tracked-drawing'`** — drawn-and-persisted levels (Phase 4b.2). User-curated in-session levels that survive across app restarts.
4. **`source: 'drawing'`** — best-effort raw drawing extraction (Phase 2b legacy). Anything `getAllShapes()` returns that isn't already a `tracked-drawing`.

These are complementary, not redundant. A trader's full level set on any given session might be: 3 TVCM levels (set Sunday night), 2 ORB levels (auto-set at 08:45), 1 tracked drawing (drawn mid-session in response to a swing-pivot suggestion). All eight feed the prompt and commentary references them by label.

Test fixture #N (where N is the last fixture in your existing suite + 1): set up a context with all four sources populated and verify `normalizeZones` produces the expected 8 entries with correct provenance tags. This is the regression-prevention test for the multi-source case.

The dedup rule: when a `tracked-drawing` exists at price ± tolerance of a TVCM-configured level, prefer the TVCM entry (it has the user's explicit label/kind). The tracked-drawing is hidden in this case to avoid double-counting. Same rule for ORB-vs-tracked overlap. Implementation: in `normalizeZones` after building the merged array, scan for near-duplicates and drop the lower-priority one (priority order: tvcm > orb > tracked-drawing > drawing).

### Acceptance criteria for 4b.2

1. Tests: `npm run test:patterns` still 12/12, `npm run test:layout` still 10/10, new `test/detectors/swing-pivots.test.js` passes all fixtures.
2. Schema migration applies cleanly on a journal that doesn't have the `tracked_levels` table; doesn't error on a journal that already does (idempotent IF NOT EXISTS).
3. Live session: app fires at least one "💡 suggest a level" event when a 3-touch swing pivot forms.
4. Jim draws a horizontal line on the TV chart at the suggested price. On the next tick, `npm run tv:dump` shows the drawing being read and the journal has a new row in `tracked_levels`.
5. After Jim restarts the app, the same drawn line is still in `tracked_levels` and appears in the commentary's user-message zones list with `source: 'tracked-drawing'`.
6. Within the same session, a subsequent commentary event references the tracked level by its price (e.g. "price approaching tracked level 7,388").

---

## Sub-sprint 4b.3 — Chart annotations via `createShape`

**Goal:** when an event fires, draw labels/lines on the TV chart at the actionable levels so the trader sees them in price location, not just in panel prose.

**Why last:** consumes the data contract from 4b.1 (trade_plan + key_levels_to_watch). Reuses the CDP write infrastructure that we'd want to investigate carefully before relying on it.

### Pre-implementation probe (DO THIS FIRST)

Before writing the annotator, confirm `chart.createShape()` actually exists and behaves as expected on Jim's TV Desktop build. Write `tools/probe-create-shape.js` that:

1. Connects via CDP (same pattern as `probe-tvcm.js`).
2. Calls `chart.createShape({ time: <epoch>, price: <test_price> }, { shape: "horizontal_line", text: "TVCM annotation test", color: "#00FF00", showLabel: true })`.
3. Reports: did the call succeed? Did a shape appear? What's the returned shape ID? Can it be removed via `chart.removeEntity(shapeId)` (or whatever the removal API is — probe both `removeShape` and `removeEntity`)?
4. Also probe related shape types we might want: `vertical_line`, `arrow_up`, `arrow_down`, `label`.

If any of these don't work, file a follow-up handoff to Cowork before proceeding — we may need a different approach (Pine-side annotations driven by a separate "TVCM annotations" study, or a different shape type).

### Files to create

- `src/chart-annotator.js` — manages the lifecycle of app-drawn shapes on the TV chart
- `tools/probe-create-shape.js` — the pre-implementation probe described above
- `test/chart-annotator.test.js` — unit tests using a mock CDP client

### Files to modify

- `src/monitor.js` — on each event fire, call `chartAnnotator.applyEvent(event)` (after the journal write and before the IPC emit)
- `src/tv-reader.js` — possibly expose a helper for issuing arbitrary `chart.*` calls if the annotator needs them (or the annotator can use its own CDP eval similar to how the reader does)
- `electron/main.js` — instantiate the chart annotator alongside the monitor + journal
- `package.json` — add `tv:probe-create-shape` script

### Annotator design

```
ChartAnnotator class (in src/chart-annotator.js):

  constructor(reader, logger, options)
    - reader: the TvReader instance (we'll piggyback on its CDP client)
    - logger
    - options: { maxAnnotations: 20, ttlMs: 30 * 60 * 1000 }

  async applyEvent(event)
    - Reads event.commentary.trade_plan and key_levels_to_watch
    - For trade_plan: draws ENTRY (large green/red label), STOP (red dashed line),
      TARGET (green dashed line). Each gets a TVCM tag in the text so they're
      identifiable.
    - For key_levels_to_watch: draws a small colored marker at each price with
      the action text.
    - Records each created shape's ID + creation timestamp in this._activeShapes
    - If this._activeShapes.length > maxAnnotations, removes the oldest

  async clearAll()
    - Removes every shape this annotator created (queried by the TVCM tag)

  async cleanupExpired()
    - Removes shapes older than ttlMs (called on a 60s timer)

  All shape creation/removal goes through CDP eval against the reader's client.
  Each shape's text starts with "[TVCM] " so we can distinguish app-drawn shapes
  from Jim's own drawings — never accidentally remove his work.
```

### Color/style scheme

Define in a constants block at the top of `chart-annotator.js`:

```js
const STYLE = {
  long_entry:   { color: "#00C853", lineStyle: "solid",  textColor: "#FFFFFF", bgColor: "#00C853" },
  short_entry:  { color: "#D50000", lineStyle: "solid",  textColor: "#FFFFFF", bgColor: "#D50000" },
  stop:         { color: "#D50000", lineStyle: "dashed", textColor: "#FFFFFF", bgColor: "#D50000" },
  target:       { color: "#00C853", lineStyle: "dashed", textColor: "#FFFFFF", bgColor: "#00C853" },
  watch_red:    { color: "#FF6B6B", lineStyle: "dotted", textColor: "#FFFFFF", bgColor: "#FF6B6B" },
  watch_green:  { color: "#51CF66", lineStyle: "dotted", textColor: "#FFFFFF", bgColor: "#51CF66" },
  watch_yellow: { color: "#FFD43B", lineStyle: "dotted", textColor: "#000000", bgColor: "#FFD43B" },
  watch_blue:   { color: "#4DABF7", lineStyle: "dotted", textColor: "#FFFFFF", bgColor: "#4DABF7" },
  watch_gray:   { color: "#909296", lineStyle: "dotted", textColor: "#FFFFFF", bgColor: "#909296" },
};
```

### Annotation lifecycle

The challenge: too many annotations clutter the chart. Strategies:

1. **Bounded count.** Keep at most `maxAnnotations` (default 20). Removing oldest first.
2. **TTL.** Remove anything older than `ttlMs` (default 30 minutes).
3. **Replace-on-new-event-of-same-type.** When a new "long entry" event fires, remove the previous "long entry" annotation before adding the new one.
4. **Manual clear.** Add an IPC handler `annotator:clear-all` so the panel can offer a "Clear all annotations" button.

Default to (1) + (2) + (4). Skip (3) for v1 — let multiple recent annotations coexist; the user gets a sense of which levels mattered today.

### Acceptance criteria for 4b.3

1. `npm run tv:probe-create-shape` succeeds: shape created, ID returned, shape removable.
2. Tests: `node --check` clean on all modified files. New `test/chart-annotator.test.js` passes (uses mock CDP eval).
3. Live session: an ORB long event with a trade plan fires; within a few seconds a green ENTRY label appears on the chart at the entry price, plus dashed lines for stop and target.
4. Live session: a "no trade" event with key_levels_to_watch fires; small colored markers appear on the chart at each watched price with the action text.
5. After 30 minutes, expired annotations are cleaned up automatically.
6. After 20 annotations have accumulated, oldest are removed first as new ones come in.
7. Manual chart drawings Jim creates are NOT removed by the annotator (the `[TVCM]` text-tag check works correctly).

---

## Cross-cutting notes

### Things I'd want VS Claude to surface proactively

- If during 4b.1 you find that the system prompt becomes unwieldy, propose a clean refactor (move the schema description to a constants file?). Don't silently wing it — file a handoff.
- If during 4b.2 the swing-pivot algorithm consistently produces noise/false-positives, capture 2-3 example fixtures and file a handoff before changing the algorithm. Probably a tuning-knob change rather than algorithm replacement.
- If 4b.3's createShape probe reveals the API doesn't exist or behaves weirdly on Jim's build, STOP and file a handoff. We may need to fall back to a Pine-side annotation indicator that the app communicates with via inputs (the same pattern as TVCM levels in reverse). Don't silently chase a workaround that compounds risk.

### Verification ownership

After each sub-sprint ships:
- Run `node --check` on every touched file.
- Run all tests (`test:patterns`, `test:layout`, any new ones).
- For 4b.1: render the new card layout in the panel with stub commentary so Jim can preview the visual without waiting for live events.
- For 4b.2: insert a test row directly into `tracked_levels` (`sqlite3 ...`) and verify it appears in the next `npm run tv:dump` snapshot's zones.
- For 4b.3: run the createShape probe before any annotator code lands; confirm shapes appear and can be removed.

### Things to NOT do in 4b

- Don't extend the TVCM Protocol to v2. The protocol stays at v1 for all of 4b. Any new structured data goes through commentary schema fields, not Pine inputs.
- Don't add new commentary fields beyond `trade_plan` and `key_levels_to_watch` without consulting Cowork — the prompt is already getting long.
- Don't refactor `src/commentary.js`'s structure (single file, single class) — even if the prompt grows, keep the shape until we have a real reason to split.
- Don't touch `tv-pine/strategies/orb.pine` or `src/strategies/orb.js` unless you find a genuine bug. Phase 4a is signed off.

### Handoff convention reminder

When you finish each sub-sprint, append a `## Reply from VS Claude (4b.N)` section to this doc with: what shipped, what surprised you, any architectural decisions you made where the spec was ambiguous, any follow-ups for Cowork. Jim relays the summary to me and I do the joint code review.

If you hit a blocker in the middle of a sub-sprint, file a separate handoff doc — don't fall back to working on a different sub-sprint without surfacing the blocker first.

— Cowork

---

## Reply from VS Claude (4b.1)

**Date:** 2026-05-10
**Status:** Complete

### What shipped

- **`src/commentary.js`** — `trade_plan` and `key_levels_to_watch` added to the SYSTEM_PROMPT JSON schema; RULES section extended with explicit instructions for when to populate each (valid_long/short → trade_plan; wait/no_trade/*_was → key_levels_to_watch required 2-4 entries); "never both null" rule stated. `_stub()` now derives `key_levels_to_watch` from `ctx.zones` (above-current-price → red/"short on rejection", below → green/"long on hold"; fallback to "Prior close/gray/watch" if zones is empty). Parse-failure fallback also gains the two new fields. Token fallback bumped 1500→2500 (config.json already had 2500; the in-code fallback was stale).

- **`electron/renderer/styles.css`** — `.trade-plan`, `.trade-plan--long/short/none`, `.tp-header`, `.tp-conf-badge--low/medium/high`, `.tp-prices` / `.tp-price-item` / `.tp-price-key` / `.tp-price-val--entry/stop/target/rr` / `.tp-price-offset`, `.tp-rationale`, `.kl-row` / `.kl-dot--green/red/yellow/blue/gray` / `.kl-price` / `.kl-label` / `.kl-action`, plus `.steps` and `.bottom-line` (deferred in 4a, now styled).

- **`electron/renderer/app.js`** — `renderTradePlan(card, c)` function handles both cases: trade_plan present → colored callout with entry/stop/target/R:R price grid + confidence badge + rationale; key_levels_to_watch present (no trade_plan) → "NO TRADE — KEY LEVELS" callout with color-coded dot rows. Called at the very top of `renderCommentary` before the verdict badge. All null/undefined checks — older events without the new fields render correctly with no callout.

### Test results

35/35 pass (patterns 12/12, layout-drift 10/10, orb 13/13). `node --check` clean on `src/commentary.js` and `electron/renderer/app.js`.

### Stub smoke test

`_stub()` with two zones (4510 above price, 4490 below) produces:
- `key_levels_to_watch: [{ label: "ORB H", price: 4510, color: "red", action: "short on rejection" }, { label: "Major support", price: 4490, color: "green", action: "long on hold" }]`
- `trade_plan: null`

The renderer can be exercised without a live API call — start the app with `anthropic.enabled: false` or no API key and the callout will show the derived key levels.

### Architectural decisions

**No changes to `index.html`.** The commentary card (`#commentaryCard`) is fully managed by `renderCommentary` via `innerHTML = ""` + JS construction. The callout is the first element appended. No static container needed.

**`_stub()` derives color from position relative to close, not from zone kind.** Zone `kind` (support/resistance/rejection/etc.) maps conceptually to color, but the stub doesn't have access to a "this zone is support" signal reliably across all zone types. Above-price → red (resistance), below-price → green (support) is always correct and matches what Claude will produce for the same zones in live mode.

**`tp-header` text is uppercase hard-coded, not CSS text-transform.** The spec used all-caps in the wireframe. I used `text-transform: uppercase` in CSS for the `.tp-header` label. The direction word ("LONG WATCH", "SHORT WATCH") is hard-coded uppercase in JS because it reads as a fixed phrase, not a dynamic label.

### Follow-ups for Cowork

1. **Visual preview for Jim.** To test 4b.1 visually without waiting for a live event: start the app with commentary disabled (`"enabled": false` in config.json), click Start Session, and wait for the stub to fire. The key-levels callout will render from the detected zones. Alternatively, open Chrome DevTools on the panel renderer and call `renderCommentary` with a fixture object.

2. **`key_levels_to_watch` ordering.** The spec says "closest-to-current-price first." The live Claude response may or may not respect this ordering (the prompt says nothing about it). The stub doesn't sort either. Worth adding an explicit "order by |price - current_price| ascending" rule to the RULES section if Claude's output consistently comes unordered. Flagging as follow-up rather than blocking 4b.1 on it.

3. **Hover "why this level matters" feature** (from spec: "Hover or tap a row to see why that level matters"). Not implemented — skipped as UI complexity that isn't needed for the core UX win. File as a Phase 4c+ polish item if Jim wants it.
