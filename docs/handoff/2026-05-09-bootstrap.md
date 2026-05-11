# TV Candle Monitor — New Session Bootstrap
**Use this when starting a fresh chat (Cowork, Claude Code, or other).**
**Paste the entire file contents into the new chat.**

---

## STEP 1 — Get access to the code (do this FIRST)

The project lives at **`/Users/jameslmueller/Projects/tv-candle-monitor`** on Jim's Mac. Before doing any work, you must be able to read those files. Pick the path that matches your environment:

**If you're Cowork (Anthropic desktop app):** call your `request_cowork_directory` tool with `path: "/Users/jameslmueller/Projects"`. Jim approves the prompt; you can then Read/Write/Edit/Bash files in that folder. Confirm by running `ls /Users/jameslmueller/Projects/tv-candle-monitor` — you should see `config/`, `electron/`, `src/`, `test/`, `tools/`, `docs/`, `package.json`, `ROADMAP.md`, `CLAUDE.md`, `README.md`.

**If you're Claude Code (CLI in a terminal):** Jim runs `cd ~/Projects/tv-candle-monitor && claude` and you'll have access automatically. You'll also auto-read `CLAUDE.md` on entry, which points at the same docs this bootstrap references.

**If you're a chat without any file access (claude.ai web, etc.):** you'll be limited. Ask Jim to either (a) move to Cowork or Claude Code, or (b) paste specific files when needed (`ROADMAP.md`, `docs/handoff/2026-05-09-handoff.md`, the specific source file you need to edit). You can plan and discuss without file access; you can't ship code changes without it.

**Do not proceed past Step 1 until you've confirmed file access**, OR you've explicitly agreed with Jim that you're in plan-only mode for this conversation.

---

## STEP 2 — Read the canonical docs

Once you have file access, read in this order:

1. **`ROADMAP.md`** — phased plan, current status, what's done vs in progress vs deferred. Ground truth for what's in scope right now.
2. **`docs/handoff/2026-05-09-handoff.md`** — comprehensive session handoff. ~350 lines. Architecture, all recent decisions, full TVCM Protocol v1 spec, Phase 2.5 plan, Phase 4 ORB plan, known issues, resume instructions. **This is more detailed than the bootstrap you're reading now.**
3. **`CLAUDE.md`** — agent briefing. Conventions, working agreement, file responsibilities table, common commands. Read after the handoff.
4. **`README.md`** — install/run/config for humans.

If anything in this bootstrap disagrees with `ROADMAP.md` or the comprehensive handoff doc, those win.

---

## STEP 3 — Verify the environment is healthy before changing anything

Run these in order. Any failure means stop and diagnose, don't add new code.

```bash
cd ~/Projects/tv-candle-monitor

# Project files present?
ls -la                                   # expect ROADMAP.md, CLAUDE.md, README.md, config/, src/, electron/, tools/, docs/, etc.

# Tests pass?
node test/patterns.test.js               # expect "12 passed, 0 failed"

# Env file present (for Anthropic key)?
test -f .env && echo "ok" || echo "MISSING .env"

# Config exists with real-data flag?
cat config/config.json | grep useMockReader
# expect: "useMockReader": false

# Native module compatible with Electron's ABI?
node --check src/journal.js              # expect "OK" (only checks syntax; ABI failures show on `npm start`)

# All source files syntactically clean?
for f in src/*.js electron/*.js electron/renderer/app.js test/*.js tools/*.js; do node --check "$f" || break; done && echo "all OK"

# TradingView Desktop running with CDP exposed?
curl -s http://localhost:9222/json/version | head -1
# if it errors: ask Jim to run `npm run tv:launch`

# What is the reader actually pulling from TV right now?
npm run tv:dump
# expect: real symbol (e.g. CME_MINI:MES1!), real timeframe, real bars matching the chart
```

If `npm install` was never run (e.g. fresh clone), do that first — it auto-runs `electron-rebuild` via the postinstall hook. If you see a `NODE_MODULE_VERSION` mismatch on startup, run `npm run rebuild`.

---

## STEP 4 — Understand what's done and what's next

**Phase 0** (foundation) — done.
**Phase 1** (MVP loop on mock data) — done and signed off.
**Phase 1.5** (session controls — Start/Stop/Resume) — done and signed off.
**Phase 2a** (CDP discovery via probe) — done. Identified `window.TradingViewApi.activeChart()` as the entry point on TV Desktop's web app. NOT `window.tvWidget`.
**Phase 2b** (real TV reader extraction) — done. Bars verified end-to-end against Jim's MES 5m replay chart (exact match).
**Phase 2c** (drawings + indicators) — partial. ~2 of ~7 visible drawings detected. **Deliberately deprioritized** because of the next decision.

**Phase 2.5 — Pine TVCM Protocol v1 + base indicator — IS THE NEXT SPRINT.**

**Phase 4 (ORB strategy)** comes after Phase 2.5 ships.
**Phase 7** is productization (broker-native data instead of TV scraping).

---

## STEP 5 — The TVCM Protocol v1 (locked this session)

**The decision:** levels and zones are communicated from TradingView to our app via **Pine indicator inputs** (read with `chart.getStudyById(id).getInputValues()`), not via drawing extraction. Drawings remain best-effort fallback.

**Why:** TradingView's drawing API only exposes a subset of "drawings." Many things that look like drawings on the chart are actually alerts, study outputs, or `long_position` line tools that don't come back from `getAllShapes()`. Indicator inputs are first-class, stable, and well-documented.

**Layered design:**
- A **base indicator** carries Jim's manual support/resistance/zones via inputs.
- **Strategy indicators** (Phase 4+) implement the same protocol to expose strategy-specific levels and signals (e.g., ORB high/low, breakout signal).
- The app reads any study with `tvcm_version === 1`, regardless of which indicator it is. Studies are merged into one context.

### Required inputs (every TVCM indicator)

| Input | Type | Notes |
| --- | --- | --- |
| `tvcm_version` | int | Must be `1`. |
| `tvcm_role` | string | `"base"` or `"strategy"`. |
| `tvcm_strategy_name` | string | For strategies, e.g. `"ORB"`. Empty for base. |

### Levels (numbered 1..N)

| Input | Type | Notes |
| --- | --- | --- |
| `tvcm_level_<N>_kind` | string | `"support"` / `"resistance"` / `"vwap"` / `"prior_high"` / `"prior_low"` / `"prior_close"` / `"opening"` / `"premarket_high"` / `"premarket_low"` / `"ma"` / `"custom"` |
| `tvcm_level_<N>_price` | float | The price level. |
| `tvcm_level_<N>_label` | string | Optional. Short label. |
| `tvcm_level_<N>_color` | color | Optional. |

### Zones (numbered 1..N)

| Input | Type | Notes |
| --- | --- | --- |
| `tvcm_zone_<N>_kind` | string | `"rejection"` / `"demand"` / `"supply"` / `"fvg"` / `"order_block"` / `"opening_range"` / `"custom"` |
| `tvcm_zone_<N>_low` | float | Lower bound. |
| `tvcm_zone_<N>_high` | float | Upper bound. |
| `tvcm_zone_<N>_label` | string | Optional. |
| `tvcm_zone_<N>_color` | color | Optional. |

### Strategy signals (only for `role="strategy"`)

| Input | Type | Notes |
| --- | --- | --- |
| `tvcm_signal_active` | bool | True when actively signaling. |
| `tvcm_signal_direction` | string | `"long"` / `"short"` / `"none"` |
| `tvcm_signal_entry` | float | Optional. |
| `tvcm_signal_stop` | float | Optional. |
| `tvcm_signal_target` | float | Optional. |
| `tvcm_signal_reason` | string | Optional. Short human-readable. |

### Open design question for dynamic strategies

Pine inputs are user-set, not Pine-computed. So static config (e.g. ORB session times) goes cleanly into inputs, but **dynamically-computed values like ORB high/low at session open need a different path.** Three candidates, decided per-strategy in Phase 4:

1. **Plot-output reading** — Pine `plot()`s the value, app reads via study data (uncertain — needs investigation).
2. **App-side computation** — Pine renders visuals; app re-computes the logic in JS from bars. Cleanest for v1; duplicates logic.
3. **Webhook alerts (Phase 6)** — `alert()` fires on signal; webhook receiver passes it to the app. Production-grade.

Phase 4 starts with **approach #2** for ORB. #1 is investigated in parallel; #3 is Phase 6.

---

## STEP 6 — Phase 2.5 plan (your immediate next sprint)

Estimated effort: one focused build session.

### Files to create

- **NEW: `tv-pine/base-levels.pine`** — base Pine indicator implementing TVCM Protocol v1. User-editable inputs for levels and zones. Renders visuals AND exposes `tvcm_*` inputs.
- **NEW: `docs/pine/install.md`** — step-by-step on installing the indicator in TV's Pine Editor.

### Files to modify

- **`src/tv-reader.js`** — in `readSnapshot()`, walk `chart.getAllStudies()`, find studies with `tvcm_version === 1`, read inputs via `getStudyById(id).getInputValues()`, normalize into the snapshot's drawings/zones (or a new `tvcm[]` field with provenance preserved).
- **`src/context.js`** — `normalizeZones()` consumes TVCM-derived levels/zones in addition to drawings. Tag with provenance.
- **`README.md`** — Phase 2 section gets a "Install the base Pine indicator" step.
- **`ROADMAP.md`** — mark Phase 2.5 done at end of sprint.

### Sketch of the base indicator

```pine
//@version=5
indicator("TVCM Base Levels", overlay=true)

// === Required protocol fields ===
tvcm_version       = input.int(1,        "TVCM Protocol Version", group="TVCM Protocol")
tvcm_role          = input.string("base","TVCM Role",             group="TVCM Protocol")
tvcm_strategy_name = input.string("",    "Strategy Name (blank for base)", group="TVCM Protocol")

// === Level 1 ===
tvcm_level_1_kind  = input.string("support",      "L1 — kind",  group="Level 1", options=["support","resistance","vwap","prior_high","prior_low","prior_close","opening","premarket_high","premarket_low","ma","custom"])
tvcm_level_1_price = input.float(7350.0,          "L1 — price", group="Level 1")
tvcm_level_1_label = input.string("Support",      "L1 — label", group="Level 1")
tvcm_level_1_color = input.color(color.green,     "L1 — color", group="Level 1")

// (repeat for Level 2, Level 3, ... up to maybe 5)

// === Zone 1 ===
tvcm_zone_1_kind  = input.string("rejection", "Z1 — kind",  group="Zone 1", options=["rejection","demand","supply","fvg","order_block","opening_range","custom"])
tvcm_zone_1_low   = input.float(7358.0,        "Z1 — low",   group="Zone 1")
tvcm_zone_1_high  = input.float(7360.0,        "Z1 — high",  group="Zone 1")
tvcm_zone_1_label = input.string("Rejection",  "Z1 — label", group="Zone 1")
tvcm_zone_1_color = input.color(color.new(color.red, 80), "Z1 — color", group="Zone 1")

// (repeat for Zone 2, Zone 3, ...)

// === Visual rendering ===
hline(tvcm_level_1_price, tvcm_level_1_label, color=tvcm_level_1_color)
bgcolor(close > tvcm_zone_1_low and close < tvcm_zone_1_high ? color.new(color.red, 90) : na)
```

### Reader change sketch

```js
// in src/tv-reader.js readSnapshot's expression, after existing extraction:
const studies = chart.getAllStudies() || [];
const tvcmStudies = [];
for (const s of studies) {
  const study = chart.getStudyById(s.id);
  const inputs = study?.getInputValues?.() || {};
  if (inputs.tvcm_version === 1) {
    tvcmStudies.push({ id: s.id, name: s.name, role: inputs.tvcm_role, inputs });
  }
}
// Normalize tvcm levels/zones into snapshot.drawings (or snapshot.tvcm) so context.js sees them.
```

### Acceptance for Phase 2.5

1. Jim pastes `base-levels.pine` into TV's Pine Editor (Pine → New Indicator), saves it, adds to his MES 5m chart.
2. He configures 3 levels (e.g., 7350, 7367.50, 7422) and 1 zone (7358-60) via the indicator's settings dialog.
3. `npm run tv:dump` shows those levels/zone in the snapshot output (with `kind` from the inputs).
4. Panel runs, fires events that *reference the TVCM-supplied levels by label* in the commentary. (E.g., headline mentions "Rejection zone 7358-60" because it came from a labeled TVCM zone.)

### Out of scope for Phase 2.5

- Strategy indicators (Phase 4 — ORB is the first one)
- Webhook alert delivery (Phase 6)
- Reading dynamic plot values from indicators (Phase 4 investigation)

---

## STEP 7 — Critical context to remember

- **TV Desktop** wraps `tradingview.com/chart/...` in Electron. The licensed Charting Library global `window.tvWidget` is **NOT** present. The working entry point is `window.TradingViewApi.activeChart()`.
- **`config/config.json` is git-ignored** (per `.gitignore`); `config/config.example.json` is committed. If a fresh install loads with `useMockReader: true`, it's because no `config/config.json` exists and the example default is the safe Phase-1 default. Create the override file.
- **`.env` is git-ignored**; `.env.example` is committed. Real `ANTHROPIC_API_KEY` lives in `.env`. Never put it elsewhere.
- **Renderer process can't access node, fs, or the database.** All long-running work happens in the main process; renderer reaches in via `window.api.*` from `electron/preload.js`.
- **Pattern engine (`src/patterns.js`) is pure-functional.** Don't add LLM calls there. LLM is only invoked in `src/commentary.js` after `src/filter.js` decides an event is actionable.
- **Phase discipline matters.** If you're tempted to add a feature that isn't in the current phase, stop and ask. Acceptance gates between phases are real. We don't blow past them.
- **Verify before claiming done.** "I built it" is not "it works." Run `node --check`, `npm run test:patterns`, the actual app, before marking a task complete.
- **Notification name** in macOS System Settings → Notifications still says "Electron" until Phase 7 packaging assigns a real bundle ID. Notification *titles* already say "TV Candle Monitor" because of `app.setName()` — don't fix this further now.
- **Drawings only return ~2 of ~7** of Jim's actual chart drawings. This is acknowledged and routed around by the TVCM Protocol decision. Don't get sucked into chasing the missing ones; that work is Phase 4 backlog.

---

## STEP 8 — Working agreement

- **Cowork (Anthropic desktop app)** holds the strategy / planning thread. Updates to the roadmap, scope discussions, architectural decisions happen there.
- **Claude Code (in a VS Code terminal in this repo)** handles file-level work, debugging, runs, tight iteration loops.
- Both surfaces share the same repo. `ROADMAP.md` + `CLAUDE.md` + `docs/handoff/*.md` are the bridge between sessions.
- **Phases gate.** End of each phase: demo, walk the checklist, agree on phase N+1 scope before any code is written.

---

## STEP 9 — Project identity (for reference)

- **User:** Jim — `jamesloganmueller@gmail.com`. Trades MES futures primarily, 5m chart, paper-broker mode in TV Desktop.
- **Repo:** `/Users/jameslmueller/Projects/tv-candle-monitor`
- **Stack:** Node 18+, Electron 32, better-sqlite3, chrome-remote-interface, @anthropic-ai/sdk, dotenv. CommonJS throughout. Vanilla HTML/CSS/JS renderer with no build step.
- **Editor:** Jim uses VS Code (his `code` command may point at Cursor — that's fine, both work the same for our purposes).
- **OS:** macOS.
- **Goals:** personal trading coach + journal first, productize / fold into Jim's existing TradingGYM app later.

---

## STEP 10 — When you've confirmed environment is healthy and read the docs

Pick up at **Phase 2.5 — write `tv-pine/base-levels.pine`** as described in Step 6. **Do not start Phase 4 (ORB) until Phase 2.5's acceptance gate passes.**

Before writing any code, confirm with Jim that you're starting Phase 2.5 — he may have changes to discuss first.

---

*End of bootstrap. Comprehensive details in `docs/handoff/2026-05-09-handoff.md`.*
