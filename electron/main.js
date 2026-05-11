// electron/main.js
// Electron main process. Hosts the monitor pipeline plus three UI surfaces:
// the slide-out panel (hidden by default), the always-on-top floating button,
// and the macOS tray (menu bar) icon. All long-running work — CDP polling,
// SQLite writes, Anthropic calls — happens here; renderers only present.

const path = require("path");

// Load .env from the project root before anything else reads process.env.
require("dotenv").config({ path: path.join(__dirname, "..", ".env") });

const {
  app, BrowserWindow, ipcMain, screen, Notification, Tray, Menu, nativeImage,
} = require("electron");
const fs = require("fs");

const { Monitor } = require("../src/monitor");
const { Journal } = require("../src/journal");

// Silence the EGL/GPU log spam Chromium emits on some macOS / GPU combos. Our
// UI is plain DOM; it doesn't need hardware accel.
app.disableHardwareAcceleration();

// Friendly name for menus, dock, and notification titles.
app.setName("TV Candle Monitor");

function loadConfig() {
  const cfgPath = path.join(__dirname, "..", "config", "config.json");
  const examplePath = path.join(__dirname, "..", "config", "config.example.json");
  const finalPath = fs.existsSync(cfgPath) ? cfgPath : examplePath;
  return JSON.parse(fs.readFileSync(finalPath, "utf8"));
}

// ---------- Global state ----------
let panelWindow = null;
let buttonWindow = null;
let tray = null;
let monitor = null;
let journal = null;

let _quitting = false;          // true once we're in the quit pipeline
let _panelShown = false;        // intent flag (separate from isVisible mid-anim)
let _hasUnseenEvent = false;    // dot indicator on the floating button

const SLIDE_DURATION_MS = 240;  // matches NSWindow's default animator duration
const BUTTON_SIZE = 80;         // window size; visible button is 48px, the
                                // remaining ~16px ring is the drag handle
const BUTTON_MARGIN = 16;       // default offset from screen edge

// ---------- Panel window (slide-out from right) ----------
function createPanelWindow(config) {
  const display = screen.getPrimaryDisplay();
  const workArea = display.workArea;
  const w = config.ui.width || 380;
  const h = Math.min(config.ui.height || 720, workArea.height - 20);
  const targetY = workArea.y + Math.max(0, Math.floor((workArea.height - h) / 2));
  const offscreenX = workArea.x + workArea.width; // entirely past the right edge

  panelWindow = new BrowserWindow({
    width: w,
    height: h,
    x: offscreenX,
    y: targetY,
    minWidth: 320,
    minHeight: 480,
    show: false,                  // hidden by default — toggled via button/tray
    alwaysOnTop: true,
    frame: false,
    transparent: false,
    hasShadow: true,
    backgroundColor: "#0e1116",
    titleBarStyle: "hidden",
    title: "TV Candle Monitor",
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  // Visible on every macOS Space and on top of fullscreen apps.
  panelWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  panelWindow.setAlwaysOnTop(true, "floating");

  panelWindow.loadFile(path.join(__dirname, "renderer", "index.html"));

  // The panel's close (X) button = hide. Only the tray's Quit item quits.
  panelWindow.on("close", (e) => {
    if (!_quitting) {
      e.preventDefault();
      hidePanel();
    }
  });
  panelWindow.on("closed", () => { panelWindow = null; });
}

function panelTargetBounds() {
  if (!panelWindow) return null;
  const display = screen.getPrimaryDisplay();
  const workArea = display.workArea;
  const cur = panelWindow.getBounds();
  return {
    x: workArea.x + workArea.width - cur.width,
    y: cur.y,
    width: cur.width,
    height: cur.height,
  };
}

function panelOffscreenBounds() {
  if (!panelWindow) return null;
  const display = screen.getPrimaryDisplay();
  const workArea = display.workArea;
  const cur = panelWindow.getBounds();
  return {
    x: workArea.x + workArea.width,
    y: cur.y,
    width: cur.width,
    height: cur.height,
  };
}

function showPanel() {
  if (!panelWindow || panelWindow.isDestroyed()) return;
  // Snap to offscreen first (no animation), then show, then animate in.
  panelWindow.setBounds(panelOffscreenBounds(), false);
  panelWindow.show();
  panelWindow.setBounds(panelTargetBounds(), true);
  _panelShown = true;
  _hasUnseenEvent = false;
  sendButton("button:set-indicator", { unseen: false });
  sendButton("button:set-active", { active: true });
  refreshTrayMenu();
}

function hidePanel() {
  if (!panelWindow || panelWindow.isDestroyed()) return;
  if (!panelWindow.isVisible() && !_panelShown) return;
  // Animate offscreen, then hide() once the animator catches up.
  panelWindow.setBounds(panelOffscreenBounds(), true);
  _panelShown = false;
  setTimeout(() => {
    if (panelWindow && !panelWindow.isDestroyed() && !_panelShown) {
      panelWindow.hide();
    }
  }, SLIDE_DURATION_MS + 40);
  sendButton("button:set-active", { active: false });
  refreshTrayMenu();
}

function togglePanel() {
  if (!panelWindow) return;
  if (_panelShown) hidePanel();
  else showPanel();
}

function isPanelOpen() {
  return _panelShown;
}

function send(channel, payload) {
  if (panelWindow && !panelWindow.isDestroyed()) {
    panelWindow.webContents.send(channel, payload);
  }
}

// ---------- Floating button window ----------
function buttonPositionPath() {
  return path.join(app.getPath("userData"), "button-position.json");
}

function loadButtonPosition() {
  try {
    const p = JSON.parse(fs.readFileSync(buttonPositionPath(), "utf8"));
    if (typeof p.x !== "number" || typeof p.y !== "number") return null;
    // Validate against the WORK area (not full display bounds) so saved
    // positions that fall under the Dock or menu bar get rejected — those
    // come from earlier debug builds and would render the button invisible.
    const display = screen.getDisplayNearestPoint({ x: p.x, y: p.y });
    if (!display) return null;
    const wa = display.workArea;
    const fits =
      p.x >= wa.x &&
      p.y >= wa.y &&
      p.x + BUTTON_SIZE <= wa.x + wa.width &&
      p.y + BUTTON_SIZE <= wa.y + wa.height;
    if (!fits) {
      console.warn(
        `[tvcm] saved button position ${p.x},${p.y} outside workArea ${JSON.stringify(wa)} — using default`,
      );
      return null;
    }
    return p;
  } catch (_) {}
  return null;
}

function saveButtonPosition(x, y) {
  try {
    fs.mkdirSync(path.dirname(buttonPositionPath()), { recursive: true });
    fs.writeFileSync(buttonPositionPath(), JSON.stringify({ x, y }), "utf8");
  } catch (_) {}
}

function createButtonWindow() {
  const display = screen.getPrimaryDisplay();
  const workArea = display.workArea;
  const saved = loadButtonPosition();
  const x = saved ? saved.x : workArea.x + workArea.width - BUTTON_SIZE - BUTTON_MARGIN;
  const y = saved ? saved.y : workArea.y + workArea.height - BUTTON_SIZE - BUTTON_MARGIN;
  console.log(`[tvcm] button window will be placed at ${x},${y} (${BUTTON_SIZE}x${BUTTON_SIZE}); workArea=${JSON.stringify(workArea)}`);

  buttonWindow = new BrowserWindow({
    width: BUTTON_SIZE,
    height: BUTTON_SIZE,
    x, y,
    show: false,                  // shown on ready-to-show, per TradingGYM pattern
    frame: false,
    // titleBarStyle: 'customButtonsOnHover' fixes the long-standing macOS
    // frameless-window cursor bug (electron/electron#8730 + #10431). Without
    // this, the top ~24px of a frameless window suppresses CSS cursor
    // styles entirely, and `cursor: grab`/`grabbing` are silently dropped
    // even outside that band. With it, the OS relinquishes cursor control
    // to our renderer.
    titleBarStyle: "customButtonsOnHover",
    transparent: true,
    hasShadow: false,
    resizable: false,
    movable: true,
    skipTaskbar: true,
    alwaysOnTop: true,
    title: "TV Candle Monitor",
    backgroundColor: "#00000000",
    webPreferences: {
      preload: path.join(__dirname, "button-preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  // Show only after first paint to avoid an empty-frame flash, and use the
  // 'screen-saver' z-level so the button floats above even other always-on-top
  // windows (TradingGYM uses the same level).
  buttonWindow.once("ready-to-show", () => {
    buttonWindow.show();
  });
  buttonWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  buttonWindow.setAlwaysOnTop(true, "screen-saver");
  buttonWindow.loadFile(path.join(__dirname, "button", "index.html"));
  buttonWindow.on("closed", () => { buttonWindow = null; });

  // Debug aid: TVCM_DEBUG_BUTTON=1 npm start  → opens devtools detached so
  // you can confirm the CSS / HTML is what you expect (especially the
  // -webkit-app-region: drag on the ring).
  if (process.env.TVCM_DEBUG_BUTTON === "1") {
    buttonWindow.webContents.once("did-finish-load", () => {
      buttonWindow.webContents.openDevTools({ mode: "detach" });
    });
  }

  // Drag is done OS-natively via -webkit-app-region in the renderer; we just
  // persist the new position when the user finishes a drag.
  let _moveSaveTimer = null;
  buttonWindow.on("moved", () => {
    if (_moveSaveTimer) clearTimeout(_moveSaveTimer);
    _moveSaveTimer = setTimeout(() => {
      if (!buttonWindow || buttonWindow.isDestroyed()) return;
      const [x, y] = buttonWindow.getPosition();
      saveButtonPosition(x, y);
    }, 200);
  });
}

function sendButton(channel, payload) {
  if (buttonWindow && !buttonWindow.isDestroyed()) {
    buttonWindow.webContents.send(channel, payload);
  }
}

// ---------- Tray (menu bar icon) ----------
function buildTrayMenu() {
  return Menu.buildFromTemplate([
    {
      label: isPanelOpen() ? "Hide Panel" : "Show Panel",
      click: () => togglePanel(),
    },
    { type: "separator" },
    {
      label: "Quit TV Candle Monitor",
      accelerator: "Cmd+Q",
      click: () => { app.quit(); },
    },
  ]);
}

function refreshTrayMenu() {
  if (tray && !tray.isDestroyed()) tray.setContextMenu(buildTrayMenu());
}

function createTray() {
  // Empty image + setTitle keeps us off the asset-pipeline treadmill. The
  // bullet glyph reads cleanly in both light and dark menu bars on macOS.
  tray = new Tray(nativeImage.createEmpty());
  tray.setTitle("● TVCM");
  tray.setToolTip("TV Candle Monitor");
  tray.setContextMenu(buildTrayMenu());
}

// ---------- Notifications ----------
function fireNotification(title, body) {
  try {
    const n = new Notification({ title, body, silent: false });
    n.show();
  } catch (_) {}
}

// ---------- Boot ----------
app.whenReady().then(async () => {
  const config = loadConfig();

  // Behave like a true menu-bar utility: hide the dock icon unless explicitly
  // disabled in config. Must happen before window creation so the dock icon
  // never briefly appears on launch.
  if (process.platform === "darwin" && config.ui?.hideDockIcon !== false) {
    try { app.dock.hide(); } catch (_) {}
  }

  const dbPath = path.join(app.getPath("userData"), "journal.db");
  journal = new Journal(dbPath, console);
  monitor = new Monitor(config, journal, console);

  createPanelWindow(config);
  createButtonWindow();
  createTray();

  // ---------- Forward monitor events to the panel renderer ----------
  monitor.on("status", (s) => send("monitor:status", s));
  monitor.on("snapshot", (s) => send("monitor:snapshot", {
    symbol: s.symbol,
    timeframe: s.timeframe,
    lastClose: s.candles?.[s.candles.length - 1]?.close,
    fetchedAt: s.fetchedAt,
    replayMode: s.replayMode,
  }));
  monitor.on("close", (ctx) => send("monitor:close", {
    symbol: ctx.symbol,
    timeframe: ctx.timeframe,
    closedBar: ctx.closedBar,
    tags: ctx.classification.tags,
    trend: ctx.trend.trend,
  }));
  monitor.on("event", (e) => {
    send("monitor:event", e);
    fireNotification(`${e.ctx.symbol} ${e.ctx.timeframe}m`, e.commentary.headline || "Setup detected");
    // Light up the floating button when there's an event the user hasn't seen
    // because the panel is currently hidden.
    if (!isPanelOpen()) {
      _hasUnseenEvent = true;
      sendButton("button:set-indicator", { unseen: true });
    }
  });
  monitor.on("skipped", (s) => send("monitor:skipped", {
    tags: s.ctx.classification.tags,
    reason: s.fire.suppressedBy || "not-actionable",
  }));
  monitor.on("error", (err) => send("monitor:error", { message: err.message }));
  monitor.on("session", (info) => send("session:status", info));

  // ---------- IPC: state + monitor + sessions + trades (unchanged) ----------
  ipcMain.handle("app:get-state", () => ({
    config,
    openTrades: journal.openTrades(),
    recentTrades: journal.recentTrades(25),
    recentEvents: journal.recentEvents(25),
    monitorRunning: !!(monitor && monitor._running),
    session: monitor ? monitor.sessionInfo() : { state: "idle" },
    lastSnapshot: monitor && monitor._lastSnapshot
      ? {
          symbol: monitor._lastSnapshot.symbol,
          timeframe: monitor._lastSnapshot.timeframe,
          lastClose: monitor._lastSnapshot.candles?.[monitor._lastSnapshot.candles.length - 1]?.close,
          fetchedAt: monitor._lastSnapshot.fetchedAt,
          replayMode: monitor._lastSnapshot.replayMode,
        }
      : null,
  }));
  ipcMain.handle("monitor:start", async () => { await monitor.start(); return { ok: true }; });
  ipcMain.handle("monitor:stop", async () => { await monitor.stop(); return { ok: true }; });
  ipcMain.handle("session:start", async (_e, args = {}) => await monitor.startSession(args));
  ipcMain.handle("session:stop", async () => await monitor.stopSession());
  ipcMain.handle("session:resume", async () => await monitor.resumeSession());
  ipcMain.handle("session:info", () => monitor.sessionInfo());
  ipcMain.handle("trade:open", (_e, args) => monitor.openTrade(args));
  ipcMain.handle("trade:close", (_e, { id, ...args }) => monitor.closeTrade(id, args));
  ipcMain.handle("trade:evaluate", async (_e, { id }) => await monitor.evaluateTrade(id));

  // ---------- IPC: panel window controls (rerouted for slide-out) ----------
  // The panel renderer's existing close/minimize buttons now both hide the
  // slide-out — the app keeps running in the menu bar. setAlwaysOnTop is a
  // no-op now (the panel is always on top by design) but we accept the call
  // so the existing pin button doesn't error.
  ipcMain.handle("window:close", () => { hidePanel(); });
  ipcMain.handle("window:minimize", () => { hidePanel(); });
  ipcMain.handle("window:set-always-on-top", (_e, v) => v);

  // ---------- IPC: panel toggle (called from button + tray) ----------
  ipcMain.handle("panel:toggle", () => { togglePanel(); return isPanelOpen(); });
  ipcMain.handle("panel:show", () => { showPanel(); });
  ipcMain.handle("panel:hide", () => { hidePanel(); });
  ipcMain.handle("panel:state", () => isPanelOpen());

  // ---------- IPC: floating button ----------
  // Drag is handled OS-natively via -webkit-app-region in the button renderer
  // (see electron/button/{index.html,styles.css}). The drag-start/move/end
  // handlers are kept as no-ops so the existing preload surface keeps working
  // without errors if anything still calls them.
  ipcMain.handle("button:click", () => { togglePanel(); });
  ipcMain.handle("button:drag-start", () => {});
  ipcMain.handle("button:drag-move", () => {});
  ipcMain.handle("button:drag-end", () => {});

  // Initial session status to renderer once it has loaded.
  panelWindow.webContents.once("did-finish-load", () => {
    send("session:status", monitor.sessionInfo());
  });
});

// ---------- Quit lifecycle ----------
let _quittingFinalized = false;
app.on("before-quit", async (event) => {
  _quitting = true;
  if (_quittingFinalized || !monitor) return;
  event.preventDefault();
  _quittingFinalized = true;
  try { await monitor.finalizeOnQuit(); } catch (_) {}
  if (journal) { try { journal.close(); } catch (_) {} }
  app.quit();
});

// We're a menu-bar utility — never auto-quit just because windows are hidden.
app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

// On macOS reactivation (Cmd-Tab back, etc.), bring up the slide-out.
app.on("activate", () => {
  if (panelWindow && !_panelShown) showPanel();
});
