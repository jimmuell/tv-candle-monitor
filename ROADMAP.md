# TV Candle Monitor — Build Roadmap

A phased plan for building the floating-panel TradingView monitor + trade journal. Each phase is scoped to a clear deliverable and has an approval gate before we move to the next one. Mark items `[x]` as they land.

---

## Working principles

- One phase at a time. Do not start the next phase before the current one passes its acceptance criteria.
- Mock first, real-data second. Every component should run against a synthetic feed before being wired to live TV.
- Keep the data layer swappable. Phase 7 replaces TV-CDP with broker-native data; nothing else should care.
- Every phase ends with: a working demo, updated docs, and a check-in to confirm scope for the next phase.
- Code lives in the same repo (`tv-candle-monitor/`) throughout.

---

## Phase 0 — Foundation (DONE)

Deterministic pieces and project scaffolding. No moving parts depending on TV or external APIs.

- [x] `package.json` with deps (electron, better-sqlite3, chrome-remote-interface, @anthropic-ai/sdk)
- [x] `config/config.example.json` with sensible defaults
- [x] `src/patterns.js` — deterministic candle classifier (single, pair, triple)
- [x] `src/schema.sql` — SQLite schema for events / trades / sessions
- [x] Project directory layout (`src/`, `electron/`, `config/`)

**Acceptance:** classifier passes a hand-built fixture set; project installs cleanly with `npm install`.

---

## Phase 1 — MVP Loop (Mock Data) — IN PROGRESS

Goal: end-to-end pipeline runs against the mock TV reader. You can launch the Electron panel, watch synthetic "candles close," and see Claude commentary land in the panel and as macOS notifications. No real TradingView yet.

### 1a. Pipeline plumbing (DONE)

- [x] `src/tv-reader.js` — CDP client + `MockTvReader` synthetic feed
- [x] `src/context.js` — trend, zone state, MA events on top of patterns
- [x] `src/filter.js` — actionability gating + per-zone + global cooldowns
- [x] `src/commentary.js` — Anthropic API call returning structured JSON
- [x] `src/journal.js` — SQLite event + trade + post-trade-eval module
- [x] `src/monitor.js` — orchestrator EventEmitter
- [x] `electron/main.js` + `electron/preload.js` — Electron host process

### 1b. Floating panel UI (DONE)

- [x] `electron/renderer/index.html` — frameless layout with custom drag region
- [x] `electron/renderer/styles.css` — dark theme, compact, readable at 380px wide
- [x] `electron/renderer/app.js` — IPC subscriber, renders sections
- [x] Header: symbol, timeframe, last price, LIVE/PAPER badge, pin/min/close
- [x] Connection status row (connected, last update, replay-mode indicator)
- [x] Latest commentary card (headline, objective, verdict, what now/not, lesson)
- [x] Event history scroll (last ~25 fires, click to expand)
- [x] Open-trades section (placeholder rows; full UX in phase 3)
- [x] Empty-state copy when nothing has fired yet

### 1c. End-to-end verification

- [x] `README.md` covers install + run + config
- [x] `test/patterns.test.js` — 12 hand-built fixtures, all green
- [x] All `src/`, `electron/` files pass `node --check` (no syntax errors)
- [x] `npm install` succeeds (with `electron-rebuild` postinstall)
- [x] `npm start` opens the floating panel, always-on-top
- [x] Mock reader fires events at the configured cadence
- [x] Commentary card updates in real time with structured Claude output (verdict / objective / now / avoid / next)
- [x] Cooldown filter working — bearish-engulfing observed as `skipped: global-cooldown`
- [x] macOS notification fires on each event (banner with headline, sound, badge — confirmed)
- [x] SQLite db file lives in Electron's userData dir; events visible via `sqlite3` CLI

**Acceptance:** Demo to user. Panel runs for 5+ minutes against mock data, fires events, no crashes, journal rows present.

**Out of scope (deferred):** real TV connection, trade entry/exit UX, replay practice, analytics.

---

## Phase 1.5 — Session Controls (DONE)

Goal: explicit Start / Stop / Resume so the panel doesn't auto-poll forever. Foundation for replay-mode (Phase 5) and clean live-vs-paper boundaries.

- [x] Boot in idle state (no polling until user presses Start)
- [x] Wire the existing `sessions` table — Journal exposes `startSession`, `endSession`, `reopenSession`, `getActiveSession`
- [x] Monitor exposes `startSession()` / `stopSession()` / `resumeSession()` + emits `session` events
- [x] IPC channels `session:start`, `session:stop`, `session:resume`, `session:status` exposed via `preload.js`
- [x] Session bar in the panel between status row and content
- [x] Idle state: centered `Start Session` button
- [x] Running state: `Stop` button + inline `N events · Mm elapsed` ticker
- [x] Paused state: `Resume` + `New Session` (Resume only available immediately after Stop, vanishes on a fresh Start or app restart)
- [x] Auto-end any running session cleanly on app quit
- [x] Events table gains `session_id` column so future analytics can group by session (additive `ALTER TABLE`)

**Acceptance:** start a paper session, watch a few events fire, stop, hit Resume — same session ID continues. Stop, then Start again — new session ID, prior is closed in DB.

---

## Phase 1.6 — Menu-bar utility shell (DONE)

Goal: the panel stops being an always-visible window. The app becomes a true macOS menu-bar utility — a tiny floating button + a tray (menu bar) icon — and the panel slides in from the right edge on demand.

- [x] Panel hidden by default; slides in/out from the right edge on toggle (NSWindow animator via `setBounds(_, true)`)
- [x] Panel set `setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })` and `alwaysOnTop("floating")` so it follows you across Spaces and overlays fullscreen apps
- [x] Panel close (X) and minimize buttons now hide the slide-out (don't quit)
- [x] Floating button window — round 48px button in a 60x60 transparent frameless window, lower-right of primary display by default, draggable (manual pointer-event drag so click vs drag is unambiguous), position persisted to `userData/button-position.json`
- [x] Button shows a pulsing red dot when an event fires while the panel is hidden; dot clears + button glows when panel opens
- [x] macOS Tray (menu bar) icon with text label `● TVCM` and a dropdown: `Show Panel` / `Hide Panel` (label flips with state), separator, `Quit TV Candle Monitor` (Cmd-Q)
- [x] Dock icon hidden by default (`app.dock.hide()`); set `ui.hideDockIcon: false` in config to keep it
- [x] New IPC channels in `electron/main.js`: `panel:toggle/show/hide/state`, `button:click/drag-start/drag-move/drag-end`
- [x] New files: `electron/button-preload.js`, `electron/button/{index.html,styles.css,app.js}`

**Acceptance:** Launch the app — only the floating button + menu bar icon are visible. Click the button: the panel slides in from the right. Click again (or use the menu bar): it slides back out. Drag the button across the screen: position sticks across restarts. Switch Spaces: button + panel still on top. Quit only via the menu bar item or Cmd-Q.

**Out of scope:** click-outside-to-dismiss, ESC-to-dismiss, multi-display follow-cursor (deferred — answered "primary only" in the Phase 1.6 design Q&A).

---

## Phase 2 — Real TradingView Integration

Goal: replace the mock reader with live extraction from your running TradingView Desktop. Same pipeline, real data.

### 2a. CDP discovery (DONE)

- [x] Document the exact way to launch TV Desktop with `--remote-debugging-port=9222` on macOS (`npm run tv:launch`)
- [x] Verify which target (page) hosts the chart on your installed version (the `tradingview.com/chart/...` page-type target)
- [x] Capture a probe script (`tools/probe-tv.js`) that prints what JS objects are available on the page (`npm run tv:probe`)
- [x] Identified `window.TradingViewApi.activeChart()` as the entry point. Verified bar shape, drawing access, study listing, replay-mode detection.

### 2b. Chart-state extraction (CODE WRITTEN — needs live verification)

- [x] Confirm `window.tvWidget` (or equivalent) is reachable on your build → it isn't, but `window.TradingViewApi.activeChart()` is the working entry point
- [x] Implement OHLC pull from the active series (`series.data().m_bars` via `valueAt(i)`)
- [x] Implement timeframe + symbol read (`chart.symbol()`, `chart.resolution()`)
- [x] Detect new bar closes reliably — same `_lastSeenBarTime` pattern as the mock reader
- [ ] **Live verification:** flip `tv.useMockReader: false`, restart, watch a session run against your real chart
- [ ] Fallback DOM scrape (deferred unless live verification reveals failures)

### 2c. Drawings + indicators (PARTIAL — superseded by Phase 2.5)

- [x] Pull all drawings on the active chart (`chart.getAllShapes()` + `getShapeById(id).getPoints()` / `.getProperties()`)
- [x] Read each drawing's text label (`props.text || props.title || props.string`)
- [ ] Pull MA value(s) and any visible RSI/VWAP — *deferred*: indicator values aren't directly exposed; we compute MA in `context.js` from bars instead. RSI/VWAP can be added the same way in Phase 4.
- [x] Replay-mode detection working (`series.isInReplay()`)
- [x] Verified: drawing extraction returns a subset of visible drawings (~2 of ~7 in Jim's chart). Some "drawings" on the chart are actually alert lines / study outputs / `long_position` line tools that aren't in `getAllShapes()`. Rather than chase this, **Phase 2.5 introduces the TVCM Protocol** as a cleaner data path for levels and zones. Drawings remain best-effort fallback.

---

## Phase 2.5 — Pine TVCM Protocol v1 + Base Indicator (DONE — signed off 2026-05-10)

Goal: structured, reliable level/zone communication from TV to the app via Pine indicator inputs. Routes around the brittle drawing API. Foundation for the Phase 4 strategy library.

**TVCM Protocol v1 is locked.** Full spec in `docs/handoff/2026-05-09-handoff.md`.

- [x] `tv-pine/base-levels.pine` — base Pine indicator implementing TVCM Protocol v1. 6 level slots, 3 zone slots, kind-coloured rendering, renders only when `kind != "none"`.
- [x] `src/tv-reader.js` — `readSnapshot()` walks studies, defensively reads inputs through three possible Charting Library shapes (`getInputs()` descriptors with embedded values, `getInputsValues()` map-by-id, `study.inputs` direct property), keys everything by input TITLE, filters to `tvcm_version === 1`, parses `tvcm_level_<N>_*` / `tvcm_zone_<N>_*` / `tvcm_signal_*` into structured arrays. Returns under `snapshot.tvcm`.
- [x] `src/context.js` — `normalizeZones()` extended with optional 3rd arg (TVCM studies). Each level/zone tagged with `source: 'tvcm'` + provenance (study id, name, role, slot). `buildContext()` plumbs the new field through.
- [x] `tools/dump-tv.js` — prints a `TVCM studies` section so the acceptance test is observable from CLI.
- [x] `src/tv-reader.js` `MockTvReader` — TVCM stub so the merge path is exercised in mock mode too.
- [x] `docs/pine/install.md` — step-by-step on installing the indicator and configuring the acceptance-test levels.
- [x] `README.md` Phase 2 section — added the Step 5 install pointer.

**Acceptance:** all four steps signed off live 2026-05-10. Three commentary events fired in the 08:03–08:05 window referenced the TVCM labels by name — "7420-24 rejection zone" (Current congestion), "major support 7394.875-7395.125" (Major support), and "day resistance 7427.875-7428.125" (Day resistance). The expanded prices match `level.price ± tickSize/2`, confirming the full path study.properties().inputs.state() → BASE_V1_LAYOUT → normalizeZones → prompt.

**Out of scope:** strategy indicators (Phase 4), webhook alerts (Phase 6), reading dynamic plot values (Phase 4 investigation).

---

### 2d. Hardening

- [ ] Reconnect on CDP socket drop
- [ ] Snapshot capture tool (`tools/capture-snapshot.js`) — writes one JSON snapshot to disk for tests
- [ ] Test fixtures: 3-5 captured snapshots in `test/fixtures/`
- [ ] `test/context.test.js` runs context engine against fixtures

**Acceptance:** Open TV Desktop with your MES1! 2m chart, click around, draw zones; the panel reflects what's on the chart in real time and fires real Claude commentary on candle closes.

**Out of scope:** trade entry UX, multi-timeframe, replay practice.

---

## Phase 3 — Trade Journal UX

Goal: capture trades during a session with one click and review them after. The flow that turns this into a learning tool.

### 3a. Trade entry

- [ ] "I took this trade" button on each fired event card
- [ ] Trade entry modal: direction, fill price (prefilled), stop, target, size, reasoning
- [ ] Auto-link the trade to the event that prompted it
- [ ] Snapshot full chart context at the moment of entry
- [ ] Quick-entry hotkey (e.g. `⌘L` for long, `⌘S` for short at last price)

### 3b. Live trade tracking

- [ ] Open-trades panel showing each open trade
- [ ] Live P&L using current price
- [ ] Distance-to-stop / distance-to-target indicators
- [ ] Visual flag if a new pattern fires *while* a trade is open

### 3c. Exit + post-trade eval

- [ ] Close-trade dialog: exit price, reason (stop/target/manual)
- [ ] Auto-detect stop or target hit when price crosses the level (paper mode only)
- [ ] On close: capture exit context, compute P&L
- [ ] "Evaluate" button → calls Claude with trade record + entry/exit context
- [ ] Display structured evaluation (verdict, timing grade, lesson)
- [ ] Editable user notes on the evaluation

### 3d. History view

- [ ] Recent trades list (last 25)
- [ ] Filter by mode (live/paper/replay), symbol, outcome
- [ ] Click a trade → full detail with entry/exit charts and evaluation
- [ ] Search by reasoning text

**Acceptance:** Take 5 paper trades over a session, evaluate them all, review history. End-to-end works without the user touching SQLite directly.

**Out of scope:** aggregate stats, multi-trade compare, broker auto-fill of fills.

---

## Phase 4 — Detected-level system (auto-detection + level suggestion + detector library)

Restructured 2026-05-10: the project's actual goal is to automate Jim's previous workflow of pasting TradingView screenshots into ChatGPT for trade analysis. Detected levels (auto-found by the app) are now the primary input path; the manual TVCM Base Levels indicator stays supported but secondary. Phase 4 splits into three sub-phases that build the detection capability incrementally.

### 4a. ORB strategy — first concrete dynamic detector (DONE — signed off 2026-05-10)

The first strategy that auto-detects its own levels. Full design at `docs/handoff/2026-05-10-phase-4a-orb-design.md` — VS Claude implemented; Cowork code-reviewed and patched live bugs during acceptance.

**Live verified 2026-05-10:** event 15 in the journal — "Bearish outside bar slams close to 7414 — ORB long unconfirmed, congestion zone rejecting" — proves the breakout-detection pipeline (Pine indicator → reader → ORB_V1_LAYOUT positional mapping → JS computeOrbState → context.orbSignal → filter → commentary) end-to-end. Same-session events 14 and 16 reference TVCM Base Levels by name, confirming Phase 2.5 didn't regress.

**Bugs found and fixed during acceptance (lessons for future Pine work):**
- Pine `time()` rejects colon-format session strings ("08:30-08:45") — needs "HHMM-HHMM"
- Pine string-math wrap bug in range-end minute computation (`60 + ... % 60` produced 105 instead of 45)
- Pine `var` accumulators must reset on each new session — `is_in_session and not is_in_session[1]` pattern
- Pine session strings should include `:23456` weekday filter to prevent weekend bar matching
- Commentary `max_tokens` budget needed bump (700 → 2500) when schema gained `steps_what_happened` + `bottom_line`
- Parser must handle markdown-fenced JSON, smart quotes, and em-dashes
- TV manual smoke test on the actual chart is required for any Pine indicator before claiming sign-off — JS unit tests can't catch Pine-runtime bugs

- [ ] `tv-pine/strategies/orb.pine` (Pine v6) — visual ORB box + lines + protocol metadata + user config (`orb_session_start`, `orb_session_end`, `orb_range_minutes`, `orb_direction_filter`, `orb_breakout_buffer_ticks`, `orb_timezone`).
- [ ] `src/strategies/orb.js` — pure JS module; `computeOrbState(snapshot, config)` returns `{phase, range, breakouts, signal, levels, zones}`. Approach #2 (app-side computation).
- [ ] `src/tv-reader.js` — `ORB_V1_LAYOUT` array; `layoutFor()` dispatches on `(role, strategyName)`.
- [ ] `src/context.js` — calls into `orb.js` when an ORB study is on the chart; merges ORB levels/zones into the shared zones array with `source: 'orb'`.
- [ ] `src/filter.js` — ORB events go through actionability gate; confirmation events exempt from cooldown.
- [ ] `src/commentary.js` — schema gains `steps_what_happened: string[]` and `bottom_line: string` fields; ORB context formatted in user message.
- [ ] `electron/renderer/app.js` — render new commentary fields.
- [ ] `tools/generate-layout.js` — extended to handle multiple Pine layouts via a manifest.
- [ ] `test/strategies/orb.test.js` — 10 fixture-based assertions covering all phases, breakout, confirmation, direction filter, window cutoff, edge cases.
- [ ] `test/layout-drift.test.js` — extended to cover ORB layout.
- [ ] `docs/strategies/orb.md` — user-facing doc.
- [ ] `docs/pine/install.md` — addendum for installing strategy indicators.

**Acceptance:** 10 demo steps in the design handoff, ending with a live breakout-and-confirmation event firing during the 08:30-11:00 CT window with commentary that names ORB and uses the new `steps_what_happened` + `bottom_line` fields.

**Trading window:** 08:30–11:00 Chicago time. ORB computed during 08:30–08:45 CT (default 15-min range). Breakout signals fire from 08:45–11:00 CT. After 11:00 CT, no ORB signals fire.

### 4b. Level-suggestion + drawing-persistence loop

The "continuous coach" closure of the loop. Sprint after 4a ships.

- [ ] `src/detectors/swing-pivots.js` — JS detector that finds emerging local highs/lows (e.g. 3 touches at the same price ± a few ticks); emits candidate levels with `source: 'detected:swing'`.
- [ ] New "suggest a level" event type in `src/filter.js` — fires not "take this trade" but "consider marking a horizontal line at X".
- [ ] Drawing extraction → SQLite persistence — when Jim draws a new horizontal line on his TV chart in response to a suggestion, the existing best-effort drawing extraction picks it up and we persist it as a tracked level.
- [ ] Re-injection — persisted drawn levels flow back into context with `source: 'tracked-drawing'`.
- [ ] Schema additions in `src/schema.sql` for `tracked_levels` table (idempotent migration).

**Acceptance:** in a live session, the panel produces at least one "consider marking a line at X" event; Jim draws the line in TV; on the next snapshot the app has persisted it; on the snapshot after that, commentary references the new tracked level by location.

### 4c. Broader detector framework

After 4b ships. More detector types feeding the same architecture.

- [ ] Liquidity sweep detector (price spikes through a level then reverses)
- [ ] Accumulation / consolidation classifier (low-range periods)
- [ ] Trend / trend-reversal classifier (extends current `trend` field)
- [ ] VWAP and standard-deviation bands (computed from session bars)
- [ ] Prior day H/L/C as a static daily detector
- [ ] Order block / fair value gap detection (ICT-style)

**Acceptance for Phase 4 overall:** demo where the app provides continuous coaching across a full 08:30-11:00 trading session with: (1) ORB events at the appropriate times, (2) suggested-level events when new structure forms, (3) commentary that references both auto-detected and user-tracked levels by name.

### 4d. Investigate dynamic plot-value reading (parallel to 4a/4b)

- [ ] Probe whether `chart.getStudyById(id)` can expose a study's latest plot value (approach #1 from the protocol's open design question). If yes, future strategies could compute everything in Pine and the app just reads — eliminating the JS-side duplication.
- [ ] If the plot-reading path works, document it as approach #1 and let strategies opt into it. Mostly a defer-able investigation; not a 4a blocker.

---

## Phase 5 — Replay Mode Practice

Goal: turn TV's built-in replay into a structured training session inside the panel.

- [ ] Detect replay mode is active and switch the journal into `replay` mode
- [ ] "Practice session" UI: separate from live, clearer "this is training" framing
- [ ] Step controls in the panel (start/pause/step/speed) that drive TV's replay
- [ ] "What would you do?" prompt — your call before commentary reveals
- [ ] Score your call vs. the system's recommendation
- [ ] Practice-session summary at the end (how many setups, how many you got right, common errors)
- [ ] Replay sessions stored separately so they don't pollute live stats

**Acceptance:** Run a 30-minute replay session on a saved setup, take 5 simulated trades, get a session summary at the end.

---

## Phase 6 — Aggregate Analytics & Learning Loop

Goal: the journal becomes a teacher.

- [ ] Stats dashboard view (toggleable in the panel or separate window)
- [ ] Win rate by setup tag (e.g. "engulfing-at-zone shorts")
- [ ] Win rate by symbol, by timeframe, by time of day
- [ ] "Common mistakes" surfaced from evaluations (e.g. you chase rejections 40% of the time)
- [ ] Pre-trade reminder: when a setup similar to one you've done badly on appears, show your prior lesson
- [ ] Weekly summary email/markdown export
- [ ] CSV export of all trades

**Acceptance:** After 50+ trades logged, the dashboard shows real patterns and the pre-trade reminder fires at least once correctly.

---

## Phase 7 — Productization Prep

Goal: ready for sale or for folding into TradingGYM. Removes the TradingView ToS dependency.

- [ ] Broker-native data adapter (Tradovate or Rithmic for futures)
- [ ] Drop-in `data-source` interface — TV-CDP and broker adapters implement the same shape
- [ ] Embedded charting: either build minimal candle chart in the panel or integrate TradingGYM's charts
- [ ] Multi-symbol watchlist scanning (engine runs concurrently across symbols)
- [ ] Onboarding flow (first-run wizard)
- [ ] Auth + license check (if going commercial)
- [ ] Settings UI (replaces config.json editing)
- [ ] Auto-update mechanism (electron-updater)
- [ ] Code-sign + notarize the macOS build
- [ ] Privacy/ToS documentation
- [ ] **Floating-button cursor cue polish (carryover from Phase 1.6).** The grab/grabbing cursor on the floating button is inconsistent on macOS — long-standing Electron bugs ([#8730](https://github.com/electron/electron/issues/8730), [#10431](https://github.com/electron/electron/issues/10431)) suppress CSS cursor styles on parts of frameless windows. Drag works fine; only the visual cue is affected. Try (a) `roundedCorners: false` per the same issue threads, (b) drop `transparent: true` for the button window in favor of an opaque rounded design, or (c) replace the cursor cue with a hover-glow effect that doesn't depend on cursor styling.

**Acceptance:** Run end-to-end without TradingView Desktop installed at all. App distributable as a signed .dmg.

---

## Punch list (small fixes — DONE)

- [x] **Session-id race in `_tick()`.** Capture `sessionId` BEFORE `await commentary.analyze` so Stop pressed mid-call doesn't strand the row with null session_id.
- [x] Renderer `sessionEventCount` now restores from `info.current.events_count` on session:status, so Resume picks up the existing count instead of resetting to 0.
- [x] `app.setName("TV Candle Monitor")` in `main.js` + `productName` in `package.json`. Existing macOS installs may keep showing "Electron" in System Settings → Notifications until macOS re-registers the bundle; new installs / packaged builds will pick up the friendly name.

## Phase backlog (not yet scheduled)

Ideas captured for later, not committed to a phase yet.

- [ ] Voice readout of commentary headlines (macOS `say` or ElevenLabs)
- [ ] Mobile companion app for trade alerts and journal review
- [ ] Discord/Slack mirroring of fires and trades
- [ ] Backtest mode: run the engine against bulk historical data, not just live/replay
- [ ] Pattern explorer: pick a pattern, see every historical fire and outcome
- [ ] Multi-account / multi-user (if commercial)
- [ ] Pine Script export of detected patterns so they can be alerts in TV
- [ ] LLM provider abstraction (Anthropic + OpenAI + local) so users can pick

---

## Approval gates

After each phase completes, we sit down briefly:

1. Demo what's working
2. Walk the checklist — anything `[ ]` left becomes phase backlog or pulls into the next phase
3. Reconfirm scope for the next phase before any code is written
4. Update this roadmap

If priorities change mid-phase, stop, edit the roadmap, then resume.

---

## Status snapshot

- Current phase: **Phase 4b.1 done** (signed off 2026-05-10 evening). **Phase 4b.2 queued for Monday.**
- Up next: **Phase 4b.2 — level-suggestion + drawing-persistence loop.** Design ready in `docs/handoff/2026-05-10-phase-4b-design.md` § "Sub-sprint 4b.2". VS Claude implements; both review.
- Phase 4 split into 4a (ORB) [done], 4b.1 (trade-plan callout) [done], 4b.2 (level-suggestion + drawing persistence) [next], 4b.3 (chart annotations) [pending after 4b.2], 4c (broader detector library) [future]. Architectural pivot: detected levels are primary input path; manual TVCM Base Levels stays supported but secondary.
- Today's session: Phase 2.5 + 4a + 4b.1 all signed off live. Six bugs found and fixed during acceptance. Multi-agent operating mode formalized. Full wrap-up in `docs/handoff/2026-05-10-evening-handoff.md`.
- Phase 1 / 1.5 / 1.6 / 2a / 2b: signed off. Real-data extraction verified end-to-end against Jim's MES 5m replay chart.
- Blocking issues: none.
- Verified API shape (live, 2026-05-10): TV exposes Pine inputs at `study.properties().inputs.state()` as a flat object keyed POSITIONALLY (`in_0`, `in_1`, ...) in Pine declaration order, NOT by title. Reader uses a hardcoded `BASE_V1_LAYOUT` array in `src/tv-reader.js` to map positions to protocol field names. Any change to input order in `tv-pine/base-levels.pine` MUST update that layout in lockstep. Future strategy indicators (Phase 4 ORB) will need their own layout entries.
- Last updated: 2026-05-10
