# TV Candle Monitor — Session Handoff (Evening)

**Date:** 2026-05-09 (evening)
**Session covered:** Phase 1.6 — Menu-bar utility shell (slide-out panel + floating button + tray)
**Outgoing surface:** Cowork desktop app
**Incoming surface (to use this doc):** any (Cowork, Claude Code, fresh chat)

---

## How to read this doc

This is the SECOND handoff from 2026-05-09. The morning handoff (`docs/handoff/2026-05-09-handoff.md`) has the full project context — read that first if you're new to the repo. This doc only covers what changed in the afternoon/evening session.

If continuing in Cowork, the project folder `~/Projects/tv-candle-monitor` should already be mounted. If not, ask to mount it.
If continuing in Claude Code, `cd ~/Projects/tv-candle-monitor && claude`.

---

## TL;DR

Phase 1.6 — **Menu-bar utility shell** — is **done**. The panel is no longer always-visible; it now slides out from the right edge on demand, toggled by a floating round button (lower-right, draggable, all-spaces) or a macOS tray menu (`● TVCM`). Dock icon is hidden by default. The whole menu-bar UX works: drag persists, panel slide-out animates, tray menu Show/Hide flips with state, Quit cleans up sessions.

**One known cosmetic issue** carried over to Phase 7 polish: the grab-cursor cue on the floating button is inconsistent on macOS due to two long-standing Electron bugs (#8730, #10431). Drag itself works perfectly — only the cursor visual is affected. Documented in CLAUDE.md and ROADMAP.md Phase 7.

**Next sprint is unchanged:** Phase 2.5 — base Pine indicator + reader integration. The morning handoff has the full plan.

---

## What changed today

### New files

- `electron/button-preload.js` — IPC surface for the floating button window
- `electron/button/index.html` — round button + visible drag ring
- `electron/button/styles.css` — dark theme, drag/click split, indicator dot
- `electron/button/app.js` — click handler + indicator subscriptions
- `docs/handoff/2026-05-09-evening-handoff.md` — this file

### Modified files

- `electron/main.js` — major rewrite:
  - Panel hidden by default; `showPanel()`/`hidePanel()` slide it in/out from the right edge via NSWindow's `setBounds(_, true)` animator (~240ms)
  - Panel set `setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })` and `setAlwaysOnTop(true, "floating")`
  - Panel close (X) and minimize buttons rerouted to `hidePanel()` (no quit)
  - New floating button BrowserWindow (80×80, transparent, frameless, all-spaces, `setAlwaysOnTop(true, "screen-saver")`)
  - New `Tray` with text `● TVCM`, dropdown: Show/Hide Panel + Quit (Cmd-Q)
  - `app.dock.hide()` by default — opt out via `ui.hideDockIcon: false` in config
  - Button position persisted to `userData/button-position.json`, validated against current display workArea on load (rejects stale positions that would land off-screen or under the dock)
  - New IPC channels: `panel:toggle/show/hide/state`, `button:click/drag-start/drag-move/drag-end` (the last three are now no-ops; drag is OS-native)
  - Env-gated devtools opener for the button window: `TVCM_DEBUG_BUTTON=1 npm start`
- `config/config.example.json` — added `ui.hideDockIcon: true`
- `ROADMAP.md` — Phase 1.6 section added and marked DONE; cursor polish added to Phase 7 backlog
- `CLAUDE.md` — module table updated to list `electron/button-preload.js` + `electron/button/*`; new recent-decision entry; cursor issue added to known issues

### Verified

- `node --check` clean on all touched JS
- `npm run test:patterns` → 12/12 still passing (no regressions in src/ logic)

---

## The drag implementation journey (lessons learned)

This took several iterations because of macOS Electron quirks. The path to the working solution:

1. **First attempt: manual pointer-event drag with renderer `pointermove` → main `setPosition`.** Failed because the cursor escapes the 60×60 button window during a fast drag, and once it does the renderer stops getting events. Also hit a `setPosition` float/int conversion error.
2. **Second attempt: main-process cursor polling with `setInterval(() => screen.getCursorScreenPoint() → setPosition, 16)`.** Worked but was overcomplicated and less smooth than OS-native.
3. **Third attempt (final, working): OS-native `-webkit-app-region: drag`.** The TradingGYM Live doc you provided was the unlock. Two-layer split: drag region on the body, `no-drag` on the inner click button. OS handles the drag.

Several details mattered for getting the final solution to work:

- **Window must be 80×80 (not 60×60)** so there's a generous drag area around the visible 48px button.
- **The drag region needs hit-testable pixels.** macOS won't drag from fully-transparent areas of a transparent window. Body needs a non-zero-alpha background (we use `rgba(0, 0, 0, 0.004)`).
- **Body is the drag region, NOT the visible ring.** Trying to make a `border-radius: 50%` element the drag region was inconsistent — circular hit-testing on a rounded element is flaky on macOS Electron transparent windows. Whole-body drag with the inner button as `no-drag` is uniform and reliable.
- **Position persistence via `buttonWindow.on("moved", ...)`** with a 200ms debounce, not per-pixel.
- **Saved positions get validated against the current display's workArea** on load — otherwise a stale position from a previous run can land the button under the Dock or off-screen on a smaller display.

### The remaining cursor-cue issue

Despite trying inline styles, JS cursor enforcement, `cursor: move` instead of `grab`, and adding `titleBarStyle: 'customButtonsOnHover'`, the grab-cursor display is still patchy on the button. Confirmed via web search to be two Electron bugs:

- **electron/electron#8730** (open since 2017) — the top ~24px of frameless macOS windows suppresses ALL CSS cursor styles. The OS overlays an invisible title bar that owns the cursor in that band.
- **electron/electron#10431** — `cursor: grab`/`grabbing` are silently dropped by Chromium on frameless windows even outside the dead zone.

Workaround applied: `titleBarStyle: 'customButtonsOnHover'` on the button BrowserWindow — this makes it _kinda_ work but not perfectly. Drag itself is unaffected; only the visual cue.

**This is documented as a Phase 7 (productization polish) item.** Not blocking. Three fix candidates noted in ROADMAP.md and CLAUDE.md:
1. Add `roundedCorners: false` to the button BrowserWindow (per the same issue threads)
2. Drop `transparent: true` and design an opaque rounded button window
3. Replace cursor cue with a hover-glow effect on the visible ring

---

## State of the project (end of 2026-05-09 evening)

Same as morning handoff plus:

- **Phase 1.6 (menu-bar utility shell):** done. App boots into menu-bar mode with no dock icon. Floating button visible lower-right. Click it (or use the tray menu's Show Panel) to slide the panel in. Click again or use Hide Panel to slide it back out. Drag the button to reposition; survives restart.
- **Phase 2.5 (base Pine indicator):** still next. Not started.
- All earlier phases (0, 1, 1.5, 2a, 2b) unchanged.

---

## Resume instructions (start here in a new session)

1. Read `docs/handoff/2026-05-09-handoff.md` (the morning doc) for full project context — TVCM Protocol v1, reader internals, Phase 2.5 plan, Phase 4 plan.
2. Skim THIS doc for what changed in the evening (Phase 1.6 + cursor known issue).
3. Confirm the menu-bar shell still works:
   - `cd ~/Projects/tv-candle-monitor && npm start`
   - You should see only the floating button (lower-right) and `● TVCM` in the menu bar — no dock icon, no panel
   - Click the button: panel slides in from the right
   - Click again: slides back out
   - Drag the button somewhere new, quit, restart — button reappears at the new spot
   - Tray menu: Show/Hide Panel toggles, Quit cleans up
4. **Pick up Phase 2.5 — base Pine indicator + reader integration.** See morning handoff "Phase 2.5 plan" section. Don't start Phase 4 (ORB) until 2.5's acceptance gate passes.

If anything in step 3 fails:
- Button not visible? Delete `~/Library/Application\ Support/TV\ Candle\ Monitor/button-position.json` (note: that's `TV Candle Monitor` with spaces, the productName, NOT `tv-candle-monitor`). Stale positions from earlier debugging can land off-screen.
- Panel doesn't slide? `node --check electron/main.js` to confirm no syntax breakage.
- Tray icon not showing? macOS sometimes hides menu-bar icons when the bar is full — try Bartender or check Hidden items.

---

## Files / structure cheat sheet (updated)

```
electron/
  main.js                   ← orchestrator, three windows, tray, IPC
  preload.js                ← panel renderer's IPC surface
  button-preload.js         ← floating button's IPC surface (NEW)
  renderer/
    index.html              ← panel UI
    styles.css
    app.js
  button/                   ← floating button UI (NEW)
    index.html
    styles.css
    app.js
src/                        ← unchanged today
config/
  config.example.json       ← added ui.hideDockIcon
  config.json               ← user's local override (git-ignored)
docs/
  handoff/
    2026-05-09-handoff.md           ← morning: TVCM Protocol, Phase 2.5/4 plans
    2026-05-09-evening-handoff.md   ← this file: Phase 1.6
```

---

## Useful commands (unchanged)

```bash
npm install
npm start
npm run monitor:cli
npm run test:patterns
npm run tv:launch
npm run tv:probe
npm run tv:dump

# debug the floating button (opens detached devtools for the button window)
TVCM_DEBUG_BUTTON=1 npm start

# inspect the journal
sqlite3 ~/Library/Application\ Support/TV\ Candle\ Monitor/journal.db \
  "select id, datetime(ts/1000,'unixepoch','localtime') as t, symbol, json_extract(commentary,'\$.headline') from events order by ts desc limit 20;"
```

---

*End of evening handoff. Next session: pick up at "Phase 2.5 plan" in the morning handoff.*
