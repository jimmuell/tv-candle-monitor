// app.js — renderer logic for the floating panel.
// All long-running work happens in the main process; this file just
// subscribes to IPC events and renders.

const $ = (id) => document.getElementById(id);

const state = {
  config: null,
  symbol: null,
  timeframe: null,
  lastClose: null,
  trend: null,
  replayMode: false,
  connected: false,
  latestEvent: null,
  history: [],          // most-recent first
  maxHistory: 25,
  session: { state: "idle", current: null, paused: null },
  sessionEventCount: 0,
};

let _elapsedTimer = null;

// ---------- helpers ----------
function fmtTime(ts) {
  if (!ts) return "—";
  const d = new Date(ts);
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
}
function fmtElapsed(fromMs) {
  if (!fromMs) return "0s";
  const s = Math.max(0, Math.floor((Date.now() - fromMs) / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  if (m < 60) return rem === 0 ? `${m}m` : `${m}m ${rem}s`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}m`;
}
function fmtPrice(n) {
  if (n == null || isNaN(n)) return "—";
  return Number(n).toFixed(2);
}
function el(tag, attrs = {}, children = []) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") e.className = v;
    else if (k === "html") e.innerHTML = v;
    else e.setAttribute(k, v);
  }
  for (const c of [].concat(children)) {
    if (c == null) continue;
    e.appendChild(typeof c === "string" ? document.createTextNode(c) : c);
  }
  return e;
}

// ---------- header / status ----------
function renderHeader() {
  $("symbol").textContent = state.symbol || "—";
  $("timeframe").textContent = state.timeframe ? `${state.timeframe}m` : "—";
  $("price").textContent = fmtPrice(state.lastClose);

  const trendEl = $("trend");
  trendEl.className = "trend";
  if (state.trend === "up") { trendEl.classList.add("up"); trendEl.textContent = "▲ uptrend"; }
  else if (state.trend === "down") { trendEl.classList.add("down"); trendEl.textContent = "▼ downtrend"; }
  else if (state.trend === "sideways") { trendEl.classList.add("sideways"); trendEl.textContent = "↔ sideways"; }
  else { trendEl.textContent = ""; }

  // Mode badge
  const mode = state.config?.session?.mode || "paper";
  const m = $("modeBadge");
  m.textContent = mode.toUpperCase();
  m.className = "mode " + (mode === "live" ? "live" : mode === "replay" ? "replay" : "");

  // Replay tag in footer
  $("replayTag").hidden = !state.replayMode;
}

function renderStatus({ connected, error, label }) {
  const dot = $("connDot");
  const lab = $("connLabel");
  if (error) {
    dot.dataset.state = "error";
    lab.textContent = `Error — ${error}`;
  } else if (connected) {
    dot.dataset.state = "connected";
    lab.textContent = label || "Connected";
  } else {
    dot.dataset.state = "connecting";
    lab.textContent = label || "Connecting…";
  }
}

// ---------- trade plan callout ----------
function renderTradePlan(card, c) {
  const tp = c.trade_plan;
  const kl = c.key_levels_to_watch;

  if (tp && tp.direction && tp.direction !== "none") {
    const dir = tp.direction;
    const div = el("div", { class: `trade-plan trade-plan--${dir}` });

    // Header line: "LONG WATCH @ 7,401"
    const entryStr = tp.entry != null ? ` @ ${fmtPrice(tp.entry)}` : "";
    const confKey  = (tp.confidence || "low").toLowerCase();
    div.appendChild(el("div", { class: `tp-header tp-header--${dir}` }, [
      document.createTextNode(`${dir === "long" ? "LONG WATCH" : "SHORT WATCH"}${entryStr}`),
      el("span", { class: `tp-conf-badge tp-conf-badge--${confKey}` }, confKey.toUpperCase()),
    ]));

    // Price grid: entry / stop / target / R:R
    const prices = [];
    if (tp.entry  != null) {
      prices.push({ key: "Entry",  val: fmtPrice(tp.entry),  cls: "entry"  });
    }
    if (tp.stop   != null) {
      const offset = tp.entry != null ? (tp.stop - tp.entry).toFixed(2) : null;
      prices.push({ key: "Stop",   val: fmtPrice(tp.stop),   cls: "stop",   offset });
    }
    if (tp.target != null) {
      const offset = tp.entry != null ? "+" + (tp.target - tp.entry).toFixed(2) : null;
      prices.push({ key: "Target", val: fmtPrice(tp.target), cls: "target", offset });
    }
    if (tp.rr     != null) {
      prices.push({ key: "R:R",    val: Number(tp.rr).toFixed(1), cls: "rr" });
    }

    if (prices.length > 0) {
      const grid = el("div", { class: "tp-prices" });
      for (const p of prices) {
        const item = el("div", { class: "tp-price-item" });
        item.appendChild(el("span", { class: "tp-price-key" }, p.key));
        item.appendChild(el("span", { class: `tp-price-val tp-price-val--${p.cls}` }, p.val));
        if (p.offset) item.appendChild(el("span", { class: "tp-price-offset" }, p.offset));
        grid.appendChild(item);
      }
      div.appendChild(grid);
    }

    if (tp.rationale) {
      div.appendChild(el("div", { class: "tp-rationale" }, `"${tp.rationale}"`));
    }

    card.appendChild(div);

  } else if (Array.isArray(kl) && kl.length > 0) {
    const div = el("div", { class: "trade-plan trade-plan--none" });
    div.appendChild(el("div", { class: "tp-header tp-header--none" }, "NO TRADE — KEY LEVELS"));

    const list = el("div", { class: "key-levels" });
    for (const lvl of kl) {
      const color = (lvl.color || "gray").toLowerCase();
      const row = el("div", { class: "kl-row" });
      row.appendChild(el("span", { class: `kl-dot kl-dot--${color}` }));
      row.appendChild(el("span", { class: "kl-price" }, fmtPrice(lvl.price)));
      row.appendChild(el("span", { class: "kl-label" }, lvl.label || ""));
      if (lvl.action) row.appendChild(el("span", { class: "kl-action" }, lvl.action));
      list.appendChild(row);
    }
    div.appendChild(list);
    card.appendChild(div);
  }
}

// ---------- commentary card ----------
function verdictLabel(v) {
  switch (v) {
    case "valid_long": return "VALID LONG";
    case "valid_short": return "VALID SHORT";
    case "valid_long_was": return "LONG WAS HERE";
    case "valid_short_was": return "SHORT WAS HERE";
    case "no_trade": return "NO TRADE";
    case "wait": return "WAIT";
    default: return v?.toUpperCase() || "—";
  }
}

function renderCommentary(event) {
  const card = $("commentaryCard");
  card.innerHTML = "";
  if (!event) {
    card.appendChild(el("div", { class: "empty-state" }, [
      el("p", { class: "empty-title" }, "Watching for actionable setups"),
      el("p", { class: "empty-sub" }, "Commentary will appear here on each meaningful candle close."),
    ]));
    return;
  }
  const c = event.commentary || {};

  renderTradePlan(card, c);

  card.appendChild(el("div", { class: `verdict ${c.setup_verdict || "wait"}` }, verdictLabel(c.setup_verdict)));
  card.appendChild(el("h3", { class: "headline" }, c.headline || "—"));
  if (c.objective) card.appendChild(el("p", { class: "objective" }, c.objective));

  // steps_what_happened — numbered play-by-play above the action rows.
  if (Array.isArray(c.steps_what_happened) && c.steps_what_happened.length > 0) {
    const ol = el("ol", { class: "steps" });
    for (const step of c.steps_what_happened) {
      ol.appendChild(el("li", {}, step));
    }
    card.appendChild(ol);
  }

  const rows = [];
  if (c.entry_was) rows.push(["entry", "ENTRY", c.entry_was]);
  if (c.what_now)  rows.push(["now", "NOW", c.what_now]);
  if (c.what_not)  rows.push(["not", "AVOID", c.what_not]);
  if (c.next_trigger) rows.push(["next", "NEXT", c.next_trigger]);
  if (c.key_lesson) rows.push(["lesson", "LESSON", c.key_lesson]);

  for (const [cls, label, value] of rows) {
    card.appendChild(el("div", { class: `row ${cls}` }, [
      el("span", { class: "label" }, label),
      el("span", { class: "value" }, value),
    ]));
  }

  // bottom_line — executive summary footer, visually lighter than the rows.
  if (c.bottom_line) {
    card.appendChild(el("p", { class: "bottom-line" }, c.bottom_line));
  }

  // Meta row: confidence + timestamp + tags
  const conf = Math.max(0, Math.min(1, Number(c.confidence || 0)));
  const meta = el("div", { class: "meta-row" });
  meta.appendChild(el("span", {}, `${fmtTime(event.ts)} · close ${fmtPrice(event.ctx?.closedBar?.close)}`));
  meta.appendChild(el("span", { class: "confidence-bar" }, [
    el("span", { style: `width: ${(conf * 100).toFixed(0)}%` }),
  ]));
  meta.appendChild(el("span", {}, `${(conf * 100).toFixed(0)}%`));
  card.appendChild(meta);
}

// ---------- history ----------
function pushHistory(event) {
  state.history.unshift(event);
  if (state.history.length > state.maxHistory) state.history.length = state.maxHistory;
  renderHistory();
}

function renderHistory() {
  const list = $("historyList");
  list.innerHTML = "";
  $("historyMeta").textContent = String(state.history.length);

  if (state.history.length === 0) {
    list.appendChild(el("li", { class: "empty-state small" }, [
      el("p", {}, "No events yet."),
    ]));
    return;
  }

  for (const ev of state.history) {
    const c = ev.commentary || {};
    const tags = (ev.ctx?.classification?.tags || []).slice(0, 4);
    const li = el("li", { class: "history-item" }, [
      el("div", { class: "hi-top" }, [
        el("span", { class: "hi-verdict" }, verdictLabel(c.setup_verdict)),
        el("span", { class: "hi-time" }, fmtTime(ev.ts)),
      ]),
      el("div", { class: "hi-headline" }, c.headline || "—"),
      el("div", { class: "hi-tags" }, tags.map((t) => el("span", { class: "hi-tag" }, t))),
    ]);
    li.addEventListener("click", () => {
      state.latestEvent = ev;
      renderCommentary(ev);
      $("commentaryCard").scrollIntoView({ behavior: "smooth", block: "start" });
    });
    list.appendChild(li);
  }
}

// ---------- session bar ----------
function renderSessionBar() {
  const bar = $("sessionBar");
  const left = $("sessionLeft");
  const right = $("sessionRight");
  bar.dataset.state = state.session.state;
  left.innerHTML = "";
  right.innerHTML = "";

  if (state.session.state === "idle") {
    const startBtn = el("button", { class: "btn success start-big" }, "▶  Start Session");
    startBtn.addEventListener("click", onStart);
    left.appendChild(startBtn);
    return;
  }

  if (state.session.state === "running") {
    const cur = state.session.current || {};
    const elapsed = fmtElapsed(cur.started_at);
    const events = state.sessionEventCount;
    left.appendChild(el("div", { class: "session-info" }, [
      el("span", { class: "accent" }, `Session #${cur.id || "?"}`),
      document.createTextNode(`  ·  ${events} event${events === 1 ? "" : "s"}  ·  ${elapsed}`),
    ]));
    const stopBtn = el("button", { class: "btn danger" }, "⏹  Stop");
    stopBtn.addEventListener("click", onStop);
    right.appendChild(stopBtn);
    return;
  }

  if (state.session.state === "paused") {
    const p = state.session.paused || {};
    const dur = (p.ended_at && p.started_at) ? fmtElapsed(Date.now() - (p.ended_at - p.started_at)) : "?";
    left.appendChild(el("div", { class: "session-info" }, [
      el("span", { class: "accent" }, `Stopped`),
      document.createTextNode(`  ·  Session #${p.id || "?"}  ·  ${dur}`),
    ]));
    const resumeBtn = el("button", { class: "btn warn" }, "↻  Resume");
    resumeBtn.addEventListener("click", onResume);
    const newBtn = el("button", { class: "btn" }, "▶  New");
    newBtn.addEventListener("click", onStart);
    right.appendChild(resumeBtn);
    right.appendChild(newBtn);
    return;
  }
}

function ensureElapsedTimer() {
  if (state.session.state === "running") {
    if (_elapsedTimer) return;
    _elapsedTimer = setInterval(() => renderSessionBar(), 1000);
  } else {
    if (_elapsedTimer) { clearInterval(_elapsedTimer); _elapsedTimer = null; }
  }
}

async function onStart() {
  try {
    // Clear panel state so each new session starts fresh — previous session's
    // commentary card and event history shouldn't bleed into a new run.
    state.history = [];
    state.latestEvent = null;
    renderHistory();
    renderCommentary(null);

    const info = await window.api.startSession({});
    state.session = info || state.session;
    state.sessionEventCount = 0;
    renderSessionBar();
    ensureElapsedTimer();
  } catch (e) {
    renderStatus({ connected: false, error: e.message });
  }
}
async function onStop() {
  try {
    const info = await window.api.stopSession();
    state.session = info || state.session;
    renderSessionBar();
    ensureElapsedTimer();
  } catch (e) {
    renderStatus({ connected: false, error: e.message });
  }
}
async function onResume() {
  try {
    const info = await window.api.resumeSession();
    state.session = info || state.session;
    renderSessionBar();
    ensureElapsedTimer();
  } catch (e) {
    renderStatus({ connected: false, error: e.message });
  }
}

// ---------- IPC wiring ----------
async function init() {
  const initial = await window.api.getState();
  state.config = initial.config;
  // Replay any persisted recent events into the history list.
  if (Array.isArray(initial.recentEvents)) {
    state.history = initial.recentEvents
      .map((r) => ({
        id: r.id,
        ts: r.ts,
        ctx: { closedBar: { close: r.bar_close, time: r.bar_time }, classification: { tags: r.pattern_tags || [] } },
        commentary: r.commentary || {},
      }))
      .slice(0, state.maxHistory);
    if (state.history.length > 0) {
      state.latestEvent = state.history[0];
      renderCommentary(state.latestEvent);
    }
  }
  // Hydrate header/status from the snapshot the main process attached to
  // getState — covers the case where we missed live IPC events while loading.
  if (initial.lastSnapshot) {
    state.symbol = initial.lastSnapshot.symbol || state.symbol;
    state.timeframe = initial.lastSnapshot.timeframe || state.timeframe;
    state.lastClose = initial.lastSnapshot.lastClose ?? state.lastClose;
    state.replayMode = !!initial.lastSnapshot.replayMode;
    if (initial.lastSnapshot.fetchedAt) $("lastUpdate").textContent = fmtTime(initial.lastSnapshot.fetchedAt);
  }
  // Session state from main.
  if (initial.session) {
    state.session = initial.session;
  }

  renderHeader();
  renderHistory();
  renderSessionBar();
  ensureElapsedTimer();
  renderStatus({
    connected: !!initial.monitorRunning,
    label: initial.monitorRunning ? "Connected" : "Idle — press Start Session",
  });
  $("footerStatus").textContent = `mode: ${state.config?.session?.mode || "paper"} · poll: ${state.config?.tv?.pollIntervalMs || 1000}ms`;

  // Window controls
  $("pinBtn").addEventListener("click", async () => {
    const next = !$("pinBtn").classList.contains("active");
    await window.api.setAlwaysOnTop(next);
    $("pinBtn").classList.toggle("active", next);
  });
  $("pinBtn").classList.toggle("active", !!state.config?.ui?.alwaysOnTop);
  $("minBtn").addEventListener("click", () => window.api.minimize());
  $("closeBtn").addEventListener("click", () => window.api.close());

  // Subscribe to monitor events.
  window.api.on("monitor:status", (s) => {
    state.connected = !!s.connected;
    renderStatus({ connected: s.connected, error: s.error, label: s.connected ? "Connected" : "Disconnected" });
  });

  window.api.on("monitor:snapshot", (s) => {
    state.symbol = s.symbol || state.symbol;
    state.timeframe = s.timeframe || state.timeframe;
    state.lastClose = s.lastClose ?? state.lastClose;
    state.replayMode = !!s.replayMode;
    $("lastUpdate").textContent = fmtTime(s.fetchedAt);
    renderHeader();
  });

  window.api.on("monitor:close", (c) => {
    state.lastClose = c.closedBar?.close ?? state.lastClose;
    state.trend = c.trend || state.trend;
    renderHeader();
    $("footerStatus").textContent = `last close ${fmtPrice(c.closedBar?.close)} · tags: ${(c.tags || []).slice(0, 3).join(", ") || "—"}`;
  });

  window.api.on("monitor:event", (ev) => {
    state.latestEvent = ev;
    renderCommentary(ev);
    pushHistory(ev);
    if (state.session.state === "running") {
      state.sessionEventCount += 1;
      renderSessionBar();
    }
  });

  window.api.on("monitor:skipped", (s) => {
    $("footerStatus").textContent = `skipped: ${s.reason} (${(s.tags || []).slice(0, 2).join(",") || "no tags"})`;
  });

  window.api.on("monitor:error", (e) => {
    renderStatus({ connected: false, error: e.message });
  });

  window.api.on("session:status", (info) => {
    if (!info) return;
    const prevState = state.session.state;
    state.session = info;
    if (info.state === "running" && prevState !== "running") {
      // New session has events_count = 0; resumed session restores whatever
      // count was already in the DB row, so the on-screen counter survives a
      // Stop/Resume cycle.
      state.sessionEventCount = info.current?.events_count || 0;
    }
    renderSessionBar();
    ensureElapsedTimer();
  });
}

document.addEventListener("DOMContentLoaded", init);
