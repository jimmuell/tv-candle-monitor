# CLAUDE.md — agent briefing

This file is read by AI coding agents (Claude Code, Cursor, etc.) when they open this repo. Keep it up to date as the project evolves; it's the single fastest way to get a fresh agent into context.

---

## What this project is

An automated continuous-coaching panel for active futures traders. The user previously got trade analysis by pasting TradingView screenshots into ChatGPT; this app does the same kind of analysis automatically on every closed bar, surfacing only the actionable moments. Reads a live TradingView Desktop chart over CDP, runs a deterministic engine (candle classification, trend, MA events, level/zone interaction) over the bars + auto-detected levels, gates with an actionability filter, and produces a structured trader-style read via Claude. Journals every event for post-trade review and pattern learning. Long-term goal is to become a sellable product or fold into the user's TradingGYM app.

The user is **Jim** (`jamesloganmueller@gmail.com`). He trades primarily MES futures and uses the panel as both a live coach and a learning tool. Trading window is 08:30–11:00 Chicago time.

---

## Source of truth

- `ROADMAP.md` — phased plan, feature checklist per phase, acceptance criteria. **Read this before starting any work.** It tells you what's in scope right now and what's deferred.
- `docs/handoff/` — dated session handoff documents. The latest ones capture the current state more comprehensively than CLAUDE.md or ROADMAP.md alone. **Always read the most recent handoff first.** As of this writing, the most recent is `docs/handoff/2026-05-10-evening-handoff.md` (Phase 2.5 + 4a + 4b.1 sign-offs, multi-agent setup, six bug fixes, Phase 4b.2 queued for Monday). Earlier: `docs/handoff/2026-05-10-phase-4b-design.md` (combined 4b design — 4b.2 still active), `docs/handoff/2026-05-10-phase-4a-orb-design.md` (ORB design + acceptance reply + Cowork postscript), `docs/handoff/2026-05-09-evening-handoff.md` (Phase 1.6 menu-bar shell), `docs/handoff/2026-05-09-handoff.md` (full project context, TVCM Protocol, Phase 2.5/4 original plans).
- `README.md` — install / run / config instructions for humans.
- This file (`CLAUDE.md`) — context for agents.

If you're tempted to add a feature that isn't in the current phase, **stop and ask** before you do. The phasing is deliberate.

---

## Current status (as of 2026-05-10)

- **Phase 0 / 1 / 1.5 / 1.6 / 2a / 2b / 2.5 / 4a / 4b.1:** signed off. Real-data extraction works against Jim's MES 5m replay chart. Menu-bar shell shipped. TVCM Protocol v1 base indicator end-to-end verified. Phase 4a ORB strategy verified end-to-end. Phase 4b.1 trade-plan callout shipped + visually confirmed (colored callout at top of every event card with entry/stop/target/RR for active setups, or color-dotted key-levels list with explicit per-level actions for no-trade verdicts).
- **Phase 4b.2 (level-suggestion + drawing-persistence loop):** queued for VS Claude on Monday. Design already written in `docs/handoff/2026-05-10-phase-4b-design.md` § "Sub-sprint 4b.2". Goal: swing-pivot detector finds emerging levels → app fires "💡 suggest a level" event → Jim draws line in TV → app persists to SQLite as tracked level → level participates in future commentary across sessions. Closes the loop on Jim's "continuous coach" workflow.
- **Phase 4b.3 (chart annotations via createShape):** pending after 4b.2. Requires `createShape` API probe via `tools/probe-create-shape.js` first.
- **Architectural pivot for Phase 4:** detected levels (auto-found by the app) are the primary input path; the manual TVCM Base Levels indicator stays supported but is now secondary. Phase 4 splits into 4a (ORB), 4b (level-suggestion + drawing persistence loop), 4c (broader detector library: liquidity sweeps, accumulation, consolidation, trend reversal). See ROADMAP.md.
  - Pine indicator at `tv-pine/base-levels.pine` (6 level slots, 3 zone slots; v6 syntax).
  - `src/tv-reader.js` reads inputs via the verified `study.properties().inputs.state()` path, applies a hardcoded positional `BASE_V1_LAYOUT` array to map `in_N` → protocol field names. See the "live verified" note in Recent decisions for the API shape.
  - `src/context.js` `normalizeZones()` consumes TVCM data alongside drawings, with `source: 'tvcm'` provenance tagging.
  - `tools/dump-tv.js` prints a TVCM section so the gate is observable from CLI.
  - `tools/probe-tvcm.js` and `tools/probe-properties.js` were the discovery probes that landed the property-tree access path; keep them around for any future Charting Library shape changes.
  - Install steps in `docs/pine/install.md`. README updated.
- **Phase 4 (ORB strategy):** not started. Pick up after Phase 2.5 acceptance.
- **Phases 3 / 5 / 6 / 7:** see ROADMAP.md.

---

## Architecture in one screen

```
TV Desktop ──CDP──▶  src/tv-reader.js ────▶  src/context.js  ──▶  src/filter.js  ──▶  src/commentary.js  ──▶ Anthropic API
   (or MockTvReader)    (OHLC, drawings,        (trend, zones,        (actionability         (structured
                          MAs, replay)            MA events)            gating + cooldowns)    JSON breakdown)
                                                                                                      │
                                                                                                      ▼
                                                                                          src/journal.js  (SQLite)
                                                                                                      │
                                                                                                      ▼
                                                                                          electron/main.js
                                                                                          (orchestrator + IPC)
                                                                                                      │
                                                                                                      ▼
                                                                                          electron/renderer/
                                                                                          (always-on-top panel)
```

`src/monitor.js` is the orchestrator EventEmitter that ties everything together. The Electron main process subscribes to it and forwards events to the renderer over `contextBridge` IPC.

### Module responsibilities

| File | Responsibility | Notes |
| --- | --- | --- |
| `src/patterns.js` | Deterministic candle classifier (single, pair, triple). Pure functions. | No external state. Has unit tests in `test/`. |
| `src/tv-reader.js` | CDP client + `MockTvReader`. Returns `{ symbol, timeframe, candles, drawings, indicators, tvcm, replayMode }`. | OHLC + drawings + replay extraction verified against TV Desktop (Phase 2b). TVCM input extraction verified (Phase 2.5) — uses `study.properties().inputs.state()` + positional `BASE_V1_LAYOUT`. |
| `src/context.js` | Trend, zone state, MA events. Wraps patterns. | Tick size and MA period are configurable. |
| `src/filter.js` | Decides whether a context fires. Per-zone + global cooldowns. | Tunable in `config.filter.*`. |
| `src/commentary.js` | Calls Anthropic with a structured prompt; returns typed JSON breakdown. | Falls back to a stub if no API key. |
| `src/journal.js` | SQLite-backed events + trades + post-trade evals. | DB lives in Electron's `userData` dir. |
| `src/schema.sql` | Idempotent schema applied on startup. | Edit here, never with raw `ALTER`. |
| `src/monitor.js` | Polls reader → context → filter → commentary → journal → emit event. | Also exposes CLI mode. |
| `electron/main.js` | Hosts monitor + journal; creates the slide-out panel, the floating button window, and the macOS Tray; IPC handlers for all three. | All native work happens here. |
| `electron/preload.js` | `contextBridge` surface for the panel renderer. Whitelist of IPC channels. | Don't expose anything else through here. |
| `electron/button-preload.js` | `contextBridge` surface for the floating button renderer (click + drag + indicator). | Mirrors `preload.js`'s whitelist pattern. |
| `electron/renderer/*` | Panel UI. No node, no fs, no SQLite. | Subscribes to `window.api.on(...)`. |
| `electron/button/*` | Floating button UI (round 48px, draggable, pulses on unseen events). Hides/shows the panel via `button:click` IPC. | All-spaces, on top of fullscreen apps. Position persisted to `userData/button-position.json`. |
| `tv-pine/base-levels.pine` | TVCM Protocol v1 base indicator. User configures levels/zones via the indicator's settings dialog; the app reads them as inputs. | Phase 2.5. 6 level slots, 3 zone slots. `kind = "none"` disables a slot. Install per `docs/pine/install.md`. **Input declaration order is contract** — any reorder requires updating `BASE_V1_LAYOUT` in `src/tv-reader.js`. |
| `tools/dump-tv.js` | Prints a live chart snapshot to stdout — bars, drawings, studies, TVCM section. | Run via `npm run tv:dump`. The fastest way to see what the reader is pulling. |
| `tools/probe-tv.js` | Original CDP discovery probe (Phase 2a). Dumps TV's globals + `TradingViewApi` surface. | Run via `npm run tv:probe` → writes `probe.json`. Use when starting a new Charting Library investigation. |
| `tools/probe-tvcm.js` | TVCM-specific probe — walks every study, tries multiple input-extraction shapes, reports which return a `tvcm_version` marker. | Run via `npm run tv:probe-tvcm` → `probe-tvcm.json`. First thing to run if `tv:dump` shows `TVCM studies: 0` despite an indicator being on the chart. |
| `tools/probe-properties.js` | Drills into `study.properties()` (the TV reactive Property tree where Pine inputs live). Reports `state()` keys, `_childs`, and the actual input values. | Run via `npm run tv:probe-properties` → `probe-properties.json`. The probe that landed the verified `properties().inputs.state()` path on 2026-05-10. |
| `tools/generate-layout.js` | Parses a TVCM Pine indicator and emits the positional input layout array. Has `--check` mode that diffs the parsed Pine layout against the hardcoded `BASE_V1_LAYOUT` in `src/tv-reader.js` and exits 1 on drift. | Default Pine file is `tv-pine/base-levels.pine`; pass a path arg for strategy indicators (Phase 4). Backed by `test/layout-drift.test.js` and the `npm run test:layout` script — run after any Pine or reader edit. |
| `test/layout-drift.test.js` | 5-assertion test that reuses `generate-layout.js`'s parsers to confirm Pine and reader stay in sync. | Run via `npm run test:layout` or `node test/layout-drift.test.js`. Plain-`assert` style, same as `test/patterns.test.js`. |

---

## Conventions

- **CommonJS** (`require` / `module.exports`) throughout. Don't introduce ESM unless we discuss it — better-sqlite3 + Electron stay simpler with CJS.
- **No build step** for the renderer — vanilla HTML/CSS/JS served from disk. If we need a bundler, that's a separate decision.
- **TypeScript is deferred.** When we adopt it, do the data-source layer first (it has the most surface area for type contracts).
- **No emojis** in source files unless the user explicitly asks. UI uses unicode glyphs (× — ▲ ▼ ↔) which are fine.
- **Tests:** `test/*.test.js` are plain `node` scripts using `assert`. No Jest, no Mocha. If a test grows complex enough to need a framework, that's a discussion.
- **SQLite:** schema changes go through `src/schema.sql` and rely on `IF NOT EXISTS`. We do not have migrations yet; talk to the user before introducing them.
- **Anthropic model:** `claude-sonnet-4-6` is the default. Don't switch without asking.
- **Pine Script:** use `//@version=6`. Pine v6 is the convention for this repo (was bumped from v5 on 2026-05-10). Most v5 syntax works unchanged in v6 — just bump the pragma.
- **Phase discipline:** if work spans multiple phases, do the current one cleanly and add a stub / TODO for the next phase. Don't half-build a future phase.

---

## Useful commands

```bash
# install (builds better-sqlite3 natively; needs xcode-select)
npm install

# run the panel
npm start

# run with the Node inspector attached (debug mode)
npm run dev

# CLI mode (no UI; prints events to stdout — useful for tuning the filter)
npm run monitor:cli

# rebuild native modules against Electron's ABI (fixes NODE_MODULE_VERSION errors)
npm run rebuild

# run pattern tests
npm run test:patterns
# or
node test/patterns.test.js

# verify the Pine layout and BASE_V1_LAYOUT haven't drifted
npm run test:layout

# inspect the journal
sqlite3 ~/Library/Application\ Support/TV\ Candle\ Monitor/journal.db \
  "select id, ts, symbol, json_extract(commentary, '$.headline') from events order by ts desc limit 20;"
```

TradingView CDP commands (Phase 2 onward):

```bash
# launch TV Desktop with the debug port exposed (kills any running instance first)
npm run tv:launch
# manual equivalent:
/Applications/TradingView.app/Contents/MacOS/TradingView --remote-debugging-port=9222

# verify CDP is reachable
curl http://localhost:9222/json/version

# print a live chart snapshot to stdout — the most useful debug command;
# includes the TVCM section so you can see what the reader is pulling
npm run tv:dump

# discovery probes — keep around for future Charting Library shape changes
npm run tv:probe              # Phase 2a: dumps TV globals + TradingViewApi → probe.json
npm run tv:probe-tvcm         # Phase 2.5: dumps each study's input extraction surface → probe-tvcm.json
npm run tv:probe-properties   # Phase 2.5: drills into study.properties() tree → probe-properties.json
```

---

## Known issues / TODOs at the top of the stack

- **TVCM input mapping is positional, not by title.** `src/tv-reader.js` has a hardcoded `BASE_V1_LAYOUT` array that mirrors the input declaration order in `tv-pine/base-levels.pine`. Any reorder, insert, or delete in the Pine inputs MUST be matched by the layout array or the reader will pull wrong values. **Drift is now caught automatically** by `npm run test:layout` (and `node tools/generate-layout.js --check`) — run either after any Pine or reader edit. To regenerate the layout from a Pine file, `node tools/generate-layout.js [path]` prints the array ready to paste. Phase 4 strategy indicators will each need their own layout array (e.g. `ORB_V1_LAYOUT`) plus a parameterized `--check` extension or per-strategy test.
- `better-sqlite3` is a native module and must be compiled against Electron's Node ABI, not the system Node. `package.json` has a `postinstall` script that runs `electron-rebuild` to handle this. If you ever see `NODE_MODULE_VERSION` errors at startup, run `npm run rebuild`. Same fix is needed any time the Electron major version changes.
- Notification permission needs to be granted by macOS the first time the panel fires one. If you don't see notifications, check System Settings → Notifications → Electron / TV Candle Monitor.
- **Floating button cursor cue is inconsistent on macOS — pre-launch polish, defer to Phase 7.** The `cursor: grab`/`grabbing` styles only render in parts of the 80×80 button window. Root cause is two long-standing Electron bugs: [#8730](https://github.com/electron/electron/issues/8730) (top ~24px of frameless windows suppresses CSS cursor styles) and [#10431](https://github.com/electron/electron/issues/10431) (`cursor: grab`/`grabbing` are silently dropped by Chromium on frameless windows). Workaround applied: `titleBarStyle: 'customButtonsOnHover'` on the button BrowserWindow, which makes it _kinda_ work but not perfectly. The drag itself works fine — only the visual cursor cue is affected. Fix options to try before any commercial release: (a) `roundedCorners: false` per the same threads, (b) drop `transparent: true` on the button window and use an opaque rounded design, (c) replace cursor cue with a hover effect (subtle ring glow) that doesn't depend on cursor styling.

---

## Working agreement with Jim

- Cowork (the Anthropic desktop app) holds the strategy / planning thread. Updates to the roadmap, scope discussions, and architectural decisions happen there.
- Claude Code (in a VS Code terminal in this repo) handles file-level work, debugging, runs, and tight iteration loops.
- Both surfaces share this repo. Keep `ROADMAP.md` and this file current so context flows between sessions.
- Verify before claiming done. "I built it" is not "it works." Run the relevant command (`node --check`, `npm test`, the actual app) before marking a task complete.
- Phases gate. End of each phase: demo, walk the checklist, agree on Phase N+1 scope before any code is written for it.

### Multi-agent setup

Jim runs (at least) two Claude agents in parallel on this project. They have personified names so handoffs in chat are unambiguous:

- **Cowork** — Claude in the Anthropic desktop app. Holds the strategy / planning thread, owns `ROADMAP.md` and `CLAUDE.md`, walks Jim through multi-step procedures (Pine install, acceptance gates, etc.). When Cowork needs the shell or fast file iteration, it can hand off to VS Claude.
- **VS Claude** — Claude Code running in a terminal inside Jim's VS Code. Owns file-level work, debugging, shell loops, large refactors, running the app and tools. When VS Claude needs a strategy/scope decision or a doc change Cowork owns, it produces a handoff document and Jim relays it to Cowork.

Conventions:
- **Doc-level changes** (CLAUDE.md, ROADMAP.md, handoff docs) route through Cowork. VS Claude proposes changes via a handoff document; Cowork reviews, possibly amends, and writes the file. This keeps a single coherent voice in the long-lived docs.
- **Code-level changes** can originate from either, but the agent making the change should re-read the file immediately before editing (the other agent or Jim may have touched it).
- **Naming new agents:** if Jim adds a third Claude (e.g. a Cursor instance, a different VS Code window, a CI agent), give it a distinct name and add a row to this list. Avoid bare "Claude" — it's ambiguous.
- **Handoff documents** between agents live in `docs/handoff/` alongside session handoffs. Use the same `YYYY-MM-DD-<short-name>.md` naming pattern.

### Division of labor

Both agents can do anything, but each has a sweet spot. Defaulting to the right agent for the job removes Jim from the loop on routine work and keeps him in the loop on decisions.

**Cowork owns:**
- `ROADMAP.md`, `CLAUDE.md`, handoff document structure and prose
- System and user prompt design (`src/commentary.js` system prompt, the message format)
- TVCM Protocol design — versions, layouts, kinds, future revisions
- User-facing flows: panel UX, install walkthroughs, onboarding copy
- Phase planning and acceptance-criteria authoring
- Conversational, multi-step procedures with Jim where state lives in chat

**VS Claude owns:**
- Tests — writing, running, expanding the suite (`test/*.test.js`)
- Code refactors and cleanups across multiple files
- Debugging sessions — reproducing, isolating, fixing
- Build / package work, native module rebuilds, dependency upgrades
- Git operations when we add them (commits, branches, rebases)
- Verification runs (`node --check`, `npm test`, `npm run tv:dump`) on changes either agent makes
- Direct codebase exploration via Grep/Glob/Read at native speed

**Joint:**
- Independent code review of each other's work before "done"
- Architectural decisions worth an ADR — both weigh in; Cowork writes it up

**Async handoff workflow.** When agent A wants agent B to do something, agent A writes a single-task handoff doc to `docs/handoff/YYYY-MM-DD-<topic>.md` containing: purpose, context, what's been tried, expected outcome, files to touch, verification steps. Agent B reads it, executes, appends a `## Reply from <Agent>` section to the same doc with results and any follow-ups. Jim only enters the loop on the final result, not the intermediate steps. This is the default mode for cross-agent work starting Phase 4.

**Verification ownership.** When Cowork makes a code change, instead of asking Jim to paste output, Cowork writes a short handoff: "I just changed X, please run Y and confirm Z." VS Claude runs it directly and either signs off or files a follow-up. Same in reverse — when VS Claude makes a doc-level proposal, Cowork reviews and applies it without making Jim relay each draft.

**Things VS Claude should surface proactively** (without waiting to be asked):
- Doc drift — code says X but `CLAUDE.md` / `ROADMAP.md` says Y. File a handoff to Cowork with the diff.
- Test regressions — when the suite goes red after any change, diagnose and either fix (if obvious) or file a handoff with the failing case.
- Phase status drift — if the work materially advances or recedes a phase's status, propose a `ROADMAP.md` edit via handoff.
- Architectural smells — duplicated logic, brittle hardcoded paths, anything that would be easier to fix now than later. Surface as handoff drafts; Cowork accepts or amends.
- Mistakes that should have been caught at review — like the backtick-in-a-comment that silently terminated a JS template literal on 2026-05-10. Treat each such miss as a hint that VS Claude should add it to a verification checklist for similar files.

**Things Cowork should surface proactively:**
- Phase planning before VS Claude touches new-phase code.
- Protocol revisions when a strategy indicator forces a v2.
- User flow gaps — when a feature lands without a clear path through the UI for Jim.
- Prompt drift — when commentary quality degrades, propose prompt changes.

**Open questions live in `docs/open-questions.md`.** A short living list of "things we don't know yet, who's investigating, when we'll know." Either agent appends, either resolves. Prevents knowledge from getting stranded in one agent's session.

### Jim's dev environment

- **Editor:** VS Code. Jim edits files directly in VS Code while Cowork is running, so a Cowork agent should always re-read a file before editing if there's any chance Jim has touched it since the last read (he may have made changes in VS Code that aren't reflected in the agent's last-seen state).
- **VS Claude (Claude Code in a terminal)** is available inside this repo for shell-heavy work. Cowork should propose handing off to VS Claude when appropriate, e.g.: "want me to write this up as a handoff so you can hand it to VS Claude?"
- **Terminal commands** Jim runs himself (he's comfortable with the CLI). When a step requires running something on the live machine (TV launched, CDP probe, the app itself), Cowork should give him the exact command to paste rather than trying to drive it.

---

## Recent decisions

- **2026-05-09:** Adopted phased build (`ROADMAP.md`) instead of building everything at once. Phase 1 chosen as MVP-on-mock-data so Jim can validate the architecture without depending on TV-Desktop introspection.
- **2026-05-09:** UI scope for Phase 1 is intentionally limited — open-trades is a placeholder, trade-entry modals come in Phase 3. Existing modal markup was removed to avoid shipping dead buttons.
- **2026-05-09:** Data source decided as TradingView via CDP for Phases 1-6. Phase 7 explicitly replaces this with broker-native (Tradovate / Rithmic / IBKR) for ToS reasons before any commercial release.
- **2026-05-09:** Secrets via `.env` (loaded by `dotenv` at the top of `electron/main.js` and `src/monitor.js`). Template lives at `.env.example`; the real `.env` is git-ignored. Keys must never be hardcoded or written into `config/config.json`.
- **2026-05-09:** Phase 1.5 — Session controls. App boots in `idle` state; user explicitly Starts a session. `Stop` sets `ended_at` on the row; `Resume` is a one-shot that clears `ended_at` on the most recently stopped session. Schema has `events.session_id` (additive migration handles old DBs). On app quit, `Monitor.finalizeOnQuit()` ends any running session.
- **2026-05-09:** Phase 2a/2b — Real TV reader. CDP probes confirmed `window.TradingViewApi.activeChart()` (NOT `window.tvWidget`) is the entry point on TV Desktop's web app. Bar shape `[time, open, high, low, close, volume]` via `series.data().m_bars.valueAt(i)`. Verified extraction matches the chart in replay mode.
- **2026-05-09:** **TVCM Protocol v1 locked.** Levels/zones come from Pine indicator inputs read via `chart.getStudyById(id).getInputValues()`, NOT from drawing extraction. Drawing extraction remains a best-effort fallback. Base indicator (Phase 2.5) and ORB strategy (Phase 4) are the planned implementations. Full spec lives in `docs/handoff/2026-05-09-handoff.md`.
- **2026-05-09:** Phase 1.6 — Menu-bar utility shell. Panel is no longer always-visible; it's a slide-out from the right edge, hidden by default. Always-on-top floating button (round 48px, draggable, position persisted) toggles it. macOS Tray icon `● TVCM` carries `Show/Hide Panel` + `Quit`. Dock icon hidden by default (`ui.hideDockIcon`); pin button on the panel is now a no-op (slide-out is always on top by design). New IPC namespaces: `panel:*` (toggle/show/hide/state), `button:*` (click/drag-start/drag-move/drag-end). New files: `electron/button-preload.js`, `electron/button/{index.html,styles.css,app.js}`.
- **2026-05-10:** Phase 2.5 — TVCM Protocol v1 base indicator + reader integration. Pine inputs are the canonical channel for levels/zones; drawings are now best-effort fallback only. Snapshot gains a `tvcm: { studies: [...] }` field; `normalizeZones()` merges TVCM-derived entries with `source: 'tvcm'` provenance.
- **2026-05-10 (live verified):** TV Desktop exposes Pine inputs at `study.properties().inputs.state()` — a flat object keyed POSITIONALLY (`in_0`, `in_1`, ...) in Pine declaration order, NOT by title. The earlier defensive title-based lookup was wrong; reader now uses a hardcoded `BASE_V1_LAYOUT` array in `src/tv-reader.js` mapping positions to protocol field names. Two TV-internal keys `__fast_calc` and `__profile` are stripped. **CRITICAL:** any change to input declaration order in `tv-pine/base-levels.pine` requires a matching update to `BASE_V1_LAYOUT`. Phase 4 strategy indicators each need their own layout entry. Future task: a `tools/generate-layout.js` that parses the Pine source and emits the layout to keep the two in sync mechanically.
- **2026-05-10:** Pine convention bumped to `//@version=6` from v5. Most v5 syntax works unchanged in v6 — just bump the pragma in any new `.pine` file.
- **2026-05-10:** Multi-agent setup formalized. Two named Claude agents work on this repo: **Cowork** (Anthropic desktop app, owns docs and planning) and **VS Claude** (Claude Code in a VS Code terminal, owns shell + file iteration). Doc-level changes route through Cowork via handoff documents; code-level changes can originate from either. See "Multi-agent setup" subsection in the working agreement.
- **2026-05-10:** Pine layout drift detection landed (VS Claude — first task under the new multi-agent mode). `tools/generate-layout.js` parses any TVCM Pine indicator with a regex on `input.<type>(<default>, "<title>", ...)` and emits the positional layout array. `--check` mode diffs the parsed Pine layout against the hardcoded `BASE_V1_LAYOUT` in `src/tv-reader.js` and exits 1 on drift. Backed by `test/layout-drift.test.js` (5 assertions) and `npm run test:layout`. The tool is generic — pass any Pine path for Phase 4 strategy indicators. Caveat: the input-default regex assumes no internal commas in default values; not a problem for current Pine but worth noting before any Pine that uses something like `input.float(math.max(0, x), ...)`.
- **2026-05-10:** Phase 4 restructured. Project's actual goal clarified: automate Jim's prior workflow of pasting TradingView screenshots into ChatGPT for trade analysis. Detected levels (auto-found by the app) become the primary input path; manual TVCM Base Levels stays supported but secondary. Phase 4 splits sequentially: 4a = ORB strategy (first dynamic detector, design at `docs/handoff/2026-05-10-phase-4a-orb-design.md`), 4b = level-suggestion + drawing persistence loop (the "continuous coach" closure), 4c = broader detector library (liquidity sweeps, accumulation, consolidation, trend reversal). Commentary schema gets two new fields in 4a (`steps_what_happened`, `bottom_line`) to capture the structure of the ChatGPT-style read without the verbosity.
- **2026-05-10:** Phase 4a (ORB strategy) signed off live. Six bugs found and fixed during the same-session acceptance pass: (1) Pine `time()` rejects colon-format session strings; (2) Pine string-math wrap bug producing 105 instead of 45; (3) Pine `var` accumulators must reset per session; (4) session strings need `:23456` weekday filter; (5) commentary `max_tokens` budget overridden by config and needed bump 700→2500 to fit the new schema; (6) JSON parser needed to handle markdown-fenced output, smart quotes, em-dashes. **Most important lesson:** Pine indicators MUST be smoke-tested on a live TV chart before any sprint claims done — JS unit tests cannot catch Pine-runtime bugs. Adding to the standing verification checklist for any future Pine work.
- **2026-05-10:** Phase 4b.1 (trade-plan callout in panel) shipped + visually confirmed. `commentary.js` schema gained `trade_plan` and `key_levels_to_watch` fields with detailed RULES; renderer shows colored callout at top of every event card (entry/stop/target/RR for active setups, color-dotted key-levels list with per-level actions for no-trade verdicts). Two follow-up polish items also fixed in-place during visual review: panel auto-clears event history on Start Session, and key-levels rows switched from flex-with-truncation to CSS-grid-with-wrap (action text now legible and not clipped).
