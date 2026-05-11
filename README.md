# TV Candle Monitor

A floating, always-on-top desktop panel that watches your TradingView chart, narrates only when something is *actionable*, and journals your trades for post-trade review. Built as a learning tool for futures traders.

This repo is being built in phases — see [`ROADMAP.md`](./ROADMAP.md) for what's done, what's in progress, and what's deferred. We're currently in **Phase 1: MVP Loop on Mock Data**, which means the panel runs end-to-end against synthetic candles. Real TradingView integration lands in Phase 2.

## Requirements

- macOS (the panel uses macOS-native notifications and titlebar styling)
- Node.js 18+
- An Anthropic API key (set in `ANTHROPIC_API_KEY`); commentary falls back to a stub if missing
- TradingView Desktop — *optional in Phase 1* (mock reader is on by default)

## Install

From the project root:

```bash
npm install
```

`better-sqlite3` builds a native binary and may need Xcode command-line tools the first time:

```bash
xcode-select --install
```

It also has to be rebuilt against Electron's Node ABI (not the system Node ABI). `package.json` has a `postinstall` step that does this automatically via `@electron/rebuild`. If you ever see a `NODE_MODULE_VERSION` mismatch error at startup, run:

```bash
npm run rebuild
```

## Configure

Copy the example config and edit if you like:

```bash
cp config/config.example.json config/config.json
```

Defaults are tuned for the Phase 1 mock-data demo. Things you may want to flip:

| Field | What it does |
| --- | --- |
| `tv.useMockReader` | `true` to use the synthetic feed (Phase 1). Set `false` when you've completed Phase 2 setup. |
| `tv.pollIntervalMs` | How often the reader polls. 1000 (1s) is fine. |
| `anthropic.enabled` | `false` to skip Claude calls and use stubbed commentary. |
| `anthropic.model` | Defaults to `claude-sonnet-4-6`. |
| `session.mode` | `paper` / `live` / `replay`. Surfaced in the panel header. |
| `filter.perZoneCooldownSec` | Suppresses repeat fires on the same zone. |
| `ui.alwaysOnTop` | Keep the panel above other windows. |

Set your API key by copying the env template and filling it in:

```bash
cp .env.example .env
# then edit .env and paste your key into ANTHROPIC_API_KEY=
```

`.env` is git-ignored so the key won't be committed. The app reads it automatically on startup (Electron and CLI). If `ANTHROPIC_API_KEY` is blank or missing, commentary falls back to stubs — the rest of the loop still runs.

## Run

Floating panel (Electron):

```bash
npm start
```

CLI mode (no UI, prints events to stdout — handy for tuning the filter):

```bash
npm run monitor:cli
```

When the panel opens, you should see:

- The header showing `MES1!` / `2m` / `PAPER` (mock symbol/timeframe).
- A connection dot turning green within a couple of seconds.
- The price ticking and the "last updated" timestamp advancing.
- Within the first ~30 seconds, the synthetic script triggers a rejection at the 7358–60 zone — the commentary card fills in and a macOS notification fires.

## Phase 2 — moving to real TV data

Phase 2 replaces the mock reader with live extraction from your running TradingView Desktop via Chrome DevTools Protocol. Don't flip `useMockReader` to `false` until you've completed step 3 below — until then the extraction expressions in `src/tv-reader.js` are unverified guesses.

### Step 1 — Launch TradingView Desktop with CDP exposed

The packaged shortcut:

```bash
npm run tv:launch
```

That kills any running TV instance and relaunches it with `--remote-debugging-port=9222`. (Manual equivalent: `open -n -a TradingView --args --remote-debugging-port=9222`.)

Confirm CDP is reachable — open <http://localhost:9222/json> in a browser. You should see a JSON list of targets, with a "page" entry for the chart.

### Step 2 — Open your usual chart and decorate it

So the probe (next step) sees something interesting:

- Pick the symbol / timeframe you want to monitor (e.g. MES1! 2m).
- Draw at least one horizontal line and one rectangle / zone — give them text labels (right-click the drawing → Edit → Text).
- Add at least one moving average so we can see how indicator values are exposed.

### Step 3 — Probe the chart

```bash
npm run tv:probe
```

This connects to TV Desktop, walks a battery of safe probes against `window.tvWidget` and the active chart object, and prints a human-readable report. It also writes `probe.json` to the project root with the full structured result. **Send the contents of `probe.json` back over chat** — that's what we use to write the real extraction code.

### Step 4 — Update `src/tv-reader.js` and flip the switch

After we've matched the extraction expressions to what your TV install actually exposes:

1. Set `tv.useMockReader: false` in `config/config.json`.
2. Run `npm start`. The reader attaches to your chart page.

If something doesn't extract correctly, run `npm run tv:probe` again to see what changed.

### Step 5 — Install the TVCM Base Pine indicator (Phase 2.5)

Levels and zones the app uses for context come from a Pine indicator you paste into TradingView's Pine Editor — not from chart drawings. The indicator's user inputs are the contract; the app reads them via the TV Charting Library API.

Follow [`docs/pine/install.md`](./docs/pine/install.md) to:

1. Paste `tv-pine/base-levels.pine` into TV's Pine Editor and add it to your chart.
2. Configure your support / resistance / zones in the indicator's settings dialog.
3. Verify with `npm run tv:dump` — you should see a `TVCM studies` section listing what you configured.

Drawings still get extracted as a best-effort fallback, but the Pine path is the supported one going forward.

## What lives where

```
tv-candle-monitor/
├── ROADMAP.md
├── README.md
├── package.json
├── config/
│   ├── config.example.json
│   └── config.json              # gitignored, your local overrides
├── src/
│   ├── patterns.js              # deterministic candle classifier
│   ├── tv-reader.js             # CDP client + MockTvReader
│   ├── context.js               # trend, zones, MA events
│   ├── filter.js                # actionability gating + cooldown
│   ├── commentary.js            # Anthropic API wrapper
│   ├── journal.js               # SQLite event + trade journal
│   ├── schema.sql               # SQLite schema (idempotent)
│   └── monitor.js               # orchestrator EventEmitter
├── electron/
│   ├── main.js                  # main process; hosts monitor + journal
│   ├── preload.js               # contextBridge IPC surface
│   └── renderer/
│       ├── index.html
│       ├── styles.css
│       └── app.js               # subscribes to IPC, renders panel
└── test/
    └── patterns.test.js         # fixture-based pattern engine tests
```

The journal SQLite file is created in Electron's per-user data directory:

- macOS: `~/Library/Application Support/TV Candle Monitor/journal.db`

(Older installs from before Phase 1.5 may have a stale `~/Library/Application Support/tv-candle-monitor/` folder — it's a leftover, not the active database.)

You can inspect it directly:

```bash
sqlite3 ~/Library/Application\ Support/TV\ Candle\ Monitor/journal.db "select id, ts, symbol, json_extract(commentary, '$.headline') from events order by ts desc limit 10;"
```

## Tests

```bash
npm run test:patterns
```

Runs a small set of hand-built candle fixtures through the pattern engine and asserts the expected tags.

## Status

See [`ROADMAP.md`](./ROADMAP.md) for the phase-by-phase plan and what's currently in progress.
