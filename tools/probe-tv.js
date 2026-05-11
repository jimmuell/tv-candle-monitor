#!/usr/bin/env node
// tools/probe-tv.js
// Phase 2a — CDP discovery probe.
//
// Connects to TradingView Desktop via Chrome DevTools Protocol (default
// localhost:9222), finds the chart page, and prints a structured map of what
// JS objects and methods are actually reachable. Output is the raw material we
// use to write the real chart-state extractor in src/tv-reader.js.
//
// Prereqs:
//   1. Quit TradingView Desktop if it's running.
//   2. Launch it with the debugging port exposed:
//        open -n -a "TradingView" --args --remote-debugging-port=9222
//   3. Open your usual chart (e.g., MES1! 2m) and draw a couple of zones and
//      add at least one indicator (a moving average is ideal).
//   4. Run:
//        node tools/probe-tv.js [--port 9222] [--out probe.json]
//
// What it does:
//   - Lists all CDP targets, picks the one that looks like the TV chart.
//   - Evaluates a series of safe probes inside that page.
//   - Prints a readable report to stdout.
//   - Optionally writes the full structured result to a JSON file.

const fs = require("fs");
const path = require("path");

let CDP;
try { CDP = require("chrome-remote-interface"); }
catch (e) {
  console.error("chrome-remote-interface is not installed. From the project root run:");
  console.error("  npm install");
  process.exit(2);
}

// --- arg parsing ---
const argv = process.argv.slice(2);
let port = 9222;
let host = "localhost";
let outPath = null;
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === "--port") { port = +argv[++i]; }
  else if (a === "--host") { host = argv[++i]; }
  else if (a === "--out") { outPath = argv[++i]; }
  else if (a === "-h" || a === "--help") {
    console.log("Usage: node tools/probe-tv.js [--host HOST] [--port PORT] [--out FILE]");
    process.exit(0);
  }
}

// --- probe expressions ---
// Each entry runs as an IIFE in the page context. Shape: { label, expr }.
// The probe wraps each in try/catch so a failure in one doesn't kill the run.
//
// V2 NOTE: TV Desktop wraps tradingview.com's public chart page; the Charting
// Library's `window.tvWidget` is NOT exposed there. We instead need to look:
//   - inside same-origin iframes (the chart canvas often lives in one)
//   - at TradingView.onWidget-style callback hooks
//   - at hidden globals (chart engines often stash a reference under a
//     non-obvious name)
//   - at the network layer (TV's WebSocket data feed)
const PROBES = [
  {
    label: "window.tvWidget exists",
    expr: `typeof window.tvWidget`,
  },
  {
    label: "window.TradingView keys",
    expr: `(window.TradingView ? Object.keys(window.TradingView).slice(0, 50) : null)`,
  },
  {
    label: "tvWidget shape (top-level keys / method names)",
    expr: `
      (() => {
        const w = window.tvWidget;
        if (!w) return null;
        const keys = [];
        for (const k of Object.getOwnPropertyNames(w)) keys.push(k);
        for (const k of Object.getOwnPropertyNames(Object.getPrototypeOf(w) || {})) keys.push("proto:" + k);
        return keys.slice(0, 80);
      })()
    `,
  },
  {
    label: "activeChart() result type + keys",
    expr: `
      (() => {
        if (!window.tvWidget || !window.tvWidget.activeChart) return null;
        const c = window.tvWidget.activeChart();
        if (!c) return null;
        const keys = [];
        for (const k of Object.getOwnPropertyNames(c)) keys.push(k);
        for (const k of Object.getOwnPropertyNames(Object.getPrototypeOf(c) || {})) keys.push("proto:" + k);
        return { typeofChart: typeof c, keys: keys.slice(0, 120) };
      })()
    `,
  },
  {
    label: "active chart symbol + resolution",
    expr: `
      (() => {
        const w = window.tvWidget;
        if (!w || !w.activeChart) return null;
        const c = w.activeChart();
        const out = {};
        try { out.symbol = c.symbol(); } catch(e) { out.symbolErr = e.message; }
        try { out.resolution = c.resolution(); } catch(e) { out.resolutionErr = e.message; }
        try { out.symbolExt = c.symbolExt && c.symbolExt(); } catch(e) {}
        try { out.priceFormatter = !!(c.priceFormatter && c.priceFormatter()); } catch(e) {}
        return out;
      })()
    `,
  },
  {
    label: "drawing access pattern (getAllShapes / shapes / etc)",
    expr: `
      (() => {
        const w = window.tvWidget;
        if (!w || !w.activeChart) return null;
        const c = w.activeChart();
        const probes = ["getAllShapes", "shapes", "getAllDrawings", "selection"];
        const out = {};
        for (const p of probes) out[p] = typeof c[p];
        try {
          if (typeof c.getAllShapes === "function") {
            const all = c.getAllShapes();
            out.getAllShapes_sample = (all || []).slice(0, 3).map(s => ({
              keys: Object.keys(s || {}),
              id: s && s.id, name: s && s.name,
            }));
            out.getAllShapes_count = (all || []).length;
          }
        } catch(e) { out.getAllShapes_err = e.message; }
        return out;
      })()
    `,
  },
  {
    label: "indicators / studies access",
    expr: `
      (() => {
        const w = window.tvWidget;
        if (!w || !w.activeChart) return null;
        const c = w.activeChart();
        const probes = ["getAllStudies", "studies", "createStudy", "getStudyById"];
        const out = {};
        for (const p of probes) out[p] = typeof c[p];
        try {
          if (typeof c.getAllStudies === "function") {
            const all = c.getAllStudies();
            out.getAllStudies_sample = (all || []).slice(0, 5).map(s => ({
              keys: Object.keys(s || {}),
              name: s && s.name, id: s && s.id,
            }));
          }
        } catch(e) { out.getAllStudies_err = e.message; }
        return out;
      })()
    `,
  },
  {
    label: "main series / OHLC access",
    expr: `
      (() => {
        const w = window.tvWidget;
        if (!w || !w.activeChart) return null;
        const c = w.activeChart();
        const out = {};
        const seriesProbes = ["mainSeries", "getSeries", "series"];
        for (const p of seriesProbes) out[p] = typeof c[p];
        try {
          const s = (typeof c.getSeries === "function" ? c.getSeries() :
                     typeof c.mainSeries === "function" ? c.mainSeries() : null);
          if (s) {
            out.series_keys = Object.keys(s).slice(0, 50);
            out.series_proto_keys = Object.getOwnPropertyNames(Object.getPrototypeOf(s) || {}).slice(0, 50);
            const dataProbes = ["bars", "data", "getBars", "history"];
            for (const p of dataProbes) out["series_" + p] = typeof s[p];
          }
        } catch(e) { out.series_err = e.message; }
        return out;
      })()
    `,
  },
  {
    label: "replay-mode hooks",
    expr: `
      (() => {
        const w = window.tvWidget;
        if (!w || !w.activeChart) return null;
        const c = w.activeChart();
        const out = {};
        const probes = ["isInReplayMode", "getReplayState", "replay"];
        for (const p of probes) out[p] = typeof c[p];
        try { out.isInReplayMode_call = typeof c.isInReplayMode === "function" ? c.isInReplayMode() : null; } catch(e) { out.replay_err = e.message; }
        return out;
      })()
    `,
  },
  {
    label: "DOM legend (last-resort fallback)",
    expr: `
      (() => {
        const sel = document.querySelector('[class*="legendMainSourceItem"]') ||
                    document.querySelector('[class*="valueItem"]') ||
                    document.querySelector('[data-name="legend-source-item"]');
        if (!sel) return null;
        return { text: sel.textContent.slice(0, 200), classList: Array.from(sel.classList).slice(0, 5) };
      })()
    `,
  },

  // ---- v2: deeper discovery ----
  {
    label: "iframe inventory in the page",
    expr: `
      (() => {
        const ifs = Array.from(document.querySelectorAll("iframe"));
        return ifs.map(f => ({
          src: (f.src || "").slice(0, 200),
          name: f.name || null,
          id: f.id || null,
          classList: Array.from(f.classList).slice(0, 5),
          // Same-origin? If yes we can poke at contentWindow from here.
          sameOrigin: (() => { try { return !!(f.contentWindow && f.contentWindow.location && f.contentWindow.location.href); } catch { return false; } })(),
        }));
      })()
    `,
  },
  {
    label: "iframe contents — look for tvWidget in any same-origin frame",
    expr: `
      (() => {
        const out = [];
        const ifs = Array.from(document.querySelectorAll("iframe"));
        for (let i = 0; i < ifs.length; i++) {
          const f = ifs[i];
          try {
            const w = f.contentWindow;
            if (!w) continue;
            const probe = {
              src: (f.src || "").slice(0, 200),
              has_tvWidget: typeof w.tvWidget,
              tvWidget_keys: w.tvWidget ? Object.keys(w.tvWidget).slice(0, 30) : null,
              has_TradingView: typeof w.TradingView,
              TradingView_keys: w.TradingView ? Object.keys(w.TradingView).slice(0, 30) : null,
            };
            out.push(probe);
          } catch (e) {
            out.push({ src: (f.src || "").slice(0, 200), error: e.message });
          }
        }
        return out;
      })()
    `,
  },
  {
    label: "TradingView.onWidget — what is it?",
    expr: `
      (() => {
        const tv = window.TradingView;
        if (!tv) return null;
        return {
          onWidget_type: typeof tv.onWidget,
          onWidget_str: typeof tv.onWidget === "function" ? tv.onWidget.toString().slice(0, 300) : null,
          onChartPage_type: typeof tv.onChartPage,
          onChartPage_str: typeof tv.onChartPage === "function" ? tv.onChartPage.toString().slice(0, 300) : null,
        };
      })()
    `,
  },
  {
    label: "global window properties matching /chart|tv|tradingview|widget/i",
    expr: `
      (() => {
        const re = /chart|tv|tradingview|widget/i;
        const props = [];
        for (const k of Object.getOwnPropertyNames(window)) {
          if (re.test(k)) {
            let typ = typeof window[k];
            let preview = null;
            try {
              if (typ === "object" && window[k] !== null) {
                preview = Object.keys(window[k]).slice(0, 6);
              } else if (typ === "function") {
                preview = "fn:" + (window[k].name || "anon");
              } else {
                preview = String(window[k]).slice(0, 60);
              }
            } catch {}
            props.push({ key: k, type: typ, preview });
          }
        }
        return props.slice(0, 60);
      })()
    `,
  },
  {
    label: "WebSocket connections snapshot (helps identify TV data feed)",
    expr: `
      (() => {
        // We hook WebSocket to record any future connections, but we can also
        // try to find existing ones via PerformanceObserver-ish techniques.
        // For now just confirm the WebSocket constructor is normal.
        if (window.__tvProbe_wsHooked) return { hookedAlready: true, count: window.__tvProbe_wsList.length };
        window.__tvProbe_wsList = [];
        const Orig = window.WebSocket;
        window.WebSocket = function(url, protocols) {
          window.__tvProbe_wsList.push({ url: String(url).slice(0, 200), at: Date.now() });
          const ws = new Orig(url, protocols);
          return ws;
        };
        window.WebSocket.prototype = Orig.prototype;
        window.__tvProbe_wsHooked = true;
        return { justHooked: true, note: "Run this probe again in 5-10s after interacting with the chart to capture URLs." };
      })()
    `,
  },
  {
    label: "DOM chart canvas + nearby React fiber hints",
    expr: `
      (() => {
        const canvases = Array.from(document.querySelectorAll("canvas"));
        const sample = canvases.slice(0, 4).map(c => ({
          width: c.width, height: c.height,
          parentClass: c.parentElement && Array.from(c.parentElement.classList).slice(0, 5),
          // React 18 stores fiber on a __reactFiber$ key
          reactFiberKey: Object.keys(c).find(k => k.startsWith("__reactFiber")),
        }));
        return { canvasCount: canvases.length, sample };
      })()
    `,
  },

  // ---- v3: deep-dive on the actual exposed objects we found in v2 ----
  {
    label: "_exposed_chartWidgetCollection — top-level shape",
    expr: `
      (() => {
        const c = window._exposed_chartWidgetCollection;
        if (!c) return null;
        const own = Object.getOwnPropertyNames(c);
        const proto = Object.getOwnPropertyNames(Object.getPrototypeOf(c) || {});
        return {
          ownKeys: own.slice(0, 80),
          protoKeys: proto.slice(0, 80),
          activeChartStyleType: typeof c.activeChartStyle,
          activeChartWidget_typeof: typeof c.activeChartWidget,
        };
      })()
    `,
  },
  {
    label: "activeChartWidget — top-level shape (own + proto)",
    expr: `
      (() => {
        const c = window._exposed_chartWidgetCollection;
        const w = c && c.activeChartWidget;
        if (!w) return null;
        const own = Object.getOwnPropertyNames(w);
        const proto = Object.getOwnPropertyNames(Object.getPrototypeOf(w) || {});
        return {
          ownKeys: own.slice(0, 120),
          protoKeys: proto.slice(0, 120),
        };
      })()
    `,
  },
  {
    label: "activeChartWidget — try common method calls (symbol/resolution/etc)",
    expr: `
      (() => {
        const c = window._exposed_chartWidgetCollection;
        const w = c && c.activeChartWidget;
        if (!w) return null;
        const tryCall = (name, ...args) => {
          if (typeof w[name] !== "function") return { type: typeof w[name] };
          try {
            const v = w[name](...args);
            const t = typeof v;
            let preview = null;
            if (v && t === "object") preview = Object.keys(v).slice(0, 12);
            else if (t !== "undefined") preview = String(v).slice(0, 80);
            return { type: t, preview };
          } catch (e) { return { error: e.message }; }
        };
        return {
          activeChart: tryCall("activeChart"),
          symbol: tryCall("symbol"),
          resolution: tryCall("resolution"),
          mainSeries: tryCall("mainSeries"),
          getSeries: tryCall("getSeries"),
          getAllShapes: tryCall("getAllShapes"),
          getAllStudies: tryCall("getAllStudies"),
          isInReplayMode: tryCall("isInReplayMode"),
          chart: tryCall("chart"),
          model: tryCall("model"),
        };
      })()
    `,
  },
  {
    label: "activeChartWidget.activeChart() — drill into the chart object",
    expr: `
      (() => {
        const w = window._exposed_chartWidgetCollection && window._exposed_chartWidgetCollection.activeChartWidget;
        if (!w || typeof w.activeChart !== "function") return null;
        let chart;
        try { chart = w.activeChart(); } catch (e) { return { error: "activeChart() threw: " + e.message }; }
        if (!chart) return { error: "activeChart() returned falsy" };
        const own = Object.getOwnPropertyNames(chart);
        const proto = Object.getOwnPropertyNames(Object.getPrototypeOf(chart) || {});
        const tryCall = (name, ...args) => {
          if (typeof chart[name] !== "function") return { type: typeof chart[name] };
          try {
            const v = chart[name](...args);
            const t = typeof v;
            let preview = null;
            if (v && t === "object") preview = Array.isArray(v) ? { array: true, len: v.length, sample: v.slice(0, 2) } : Object.keys(v).slice(0, 14);
            else if (t !== "undefined") preview = String(v).slice(0, 80);
            return { type: t, preview };
          } catch (e) { return { error: e.message }; }
        };
        return {
          ownKeys: own.slice(0, 120),
          protoKeys: proto.slice(0, 120),
          symbol: tryCall("symbol"),
          symbolExt: tryCall("symbolExt"),
          resolution: tryCall("resolution"),
          getAllShapes: tryCall("getAllShapes"),
          getAllStudies: tryCall("getAllStudies"),
          getSeries: tryCall("getSeries"),
          mainSeries: tryCall("mainSeries"),
          isInReplayMode: tryCall("isInReplayMode"),
          getSymbolInfo: tryCall("getSymbolInfo"),
          getVisibleRange: tryCall("getVisibleRange"),
        };
      })()
    `,
  },
  {
    label: "main series — drill into bar history access",
    expr: `
      (() => {
        const w = window._exposed_chartWidgetCollection && window._exposed_chartWidgetCollection.activeChartWidget;
        if (!w) return null;
        let chart;
        try { chart = (typeof w.activeChart === "function") ? w.activeChart() : null; } catch { chart = null; }
        if (!chart) return { error: "no chart" };
        const seriesProbe = (sName) => {
          let s;
          try { s = (typeof chart[sName] === "function") ? chart[sName]() : null; } catch (e) { return { error: "chart." + sName + "() threw: " + e.message }; }
          if (!s) return null;
          const own = Object.getOwnPropertyNames(s).slice(0, 60);
          const proto = Object.getOwnPropertyNames(Object.getPrototypeOf(s) || {}).slice(0, 60);
          const result = { ownKeys: own, protoKeys: proto };
          // Try a battery of names that *might* yield bars.
          for (const m of ["bars", "data", "history", "getBars", "barsData", "getData", "barsCount", "priceScale"]) {
            if (typeof s[m] === "function") {
              try {
                const v = s[m]();
                result[m] = { type: typeof v, preview: Array.isArray(v) ? { array: true, len: v.length, last2: v.slice(-2) } : (v && typeof v === "object" ? Object.keys(v).slice(0, 10) : String(v).slice(0, 60)) };
              } catch (e) { result[m] = { error: e.message }; }
            } else if (s[m] !== undefined) {
              result[m] = { value_type: typeof s[m] };
            }
          }
          return result;
        };
        return {
          getSeries: seriesProbe("getSeries"),
          mainSeries: seriesProbe("mainSeries"),
        };
      })()
    `,
  },
  {
    label: "ChartApiInstance — top-level shape",
    expr: `
      (() => {
        const a = window.ChartApiInstance;
        if (!a) return null;
        const own = Object.getOwnPropertyNames(a);
        const proto = Object.getOwnPropertyNames(Object.getPrototypeOf(a) || {});
        return { ownKeys: own.slice(0, 80), protoKeys: proto.slice(0, 80) };
      })()
    `,
  },
  {
    label: "TradingViewApi — top-level shape",
    expr: `
      (() => {
        const a = window.TradingViewApi;
        if (!a) return null;
        const own = Object.getOwnPropertyNames(a);
        const proto = Object.getOwnPropertyNames(Object.getPrototypeOf(a) || {});
        return { ownKeys: own.slice(0, 80), protoKeys: proto.slice(0, 80) };
      })()
    `,
  },

  // ---- v4: resolve the actual chart object via two paths and probe it ----
  {
    label: "PATH A — TradingViewApi.activeChart() return value",
    expr: `
      (() => {
        const api = window.TradingViewApi;
        if (!api || typeof api.activeChart !== "function") return { error: "no TradingViewApi.activeChart" };
        let chart;
        try { chart = api.activeChart(); } catch (e) { return { error: "threw: " + e.message }; }
        if (!chart) return { result: "null" };
        const own = Object.getOwnPropertyNames(chart);
        const proto = Object.getOwnPropertyNames(Object.getPrototypeOf(chart) || {});
        return { ownKeys: own.slice(0, 120), protoKeys: proto.slice(0, 120) };
      })()
    `,
  },
  {
    label: "PATH A — chart method calls (real values, not just types)",
    expr: `
      (() => {
        const api = window.TradingViewApi;
        const chart = api && typeof api.activeChart === "function" ? api.activeChart() : null;
        if (!chart) return null;
        const tryCall = (name, ...args) => {
          if (typeof chart[name] !== "function") return { not_a_function: typeof chart[name] };
          try {
            const v = chart[name](...args);
            const t = typeof v;
            if (v == null) return { type: t, value: v };
            if (t === "object") {
              return Array.isArray(v)
                ? { type: "array", length: v.length, sample: v.slice(0, 2) }
                : { type: "object", keys: Object.keys(v).slice(0, 14), proto: Object.getOwnPropertyNames(Object.getPrototypeOf(v) || {}).slice(0, 30) };
            }
            return { type: t, value: String(v).slice(0, 100) };
          } catch (e) { return { error: e.message }; }
        };
        return {
          symbol: tryCall("symbol"),
          symbolExt: tryCall("symbolExt"),
          resolution: tryCall("resolution"),
          getSeries: tryCall("getSeries"),
          mainSeries: tryCall("mainSeries"),
          getAllShapes: tryCall("getAllShapes"),
          getAllStudies: tryCall("getAllStudies"),
          isInReplayMode: tryCall("isInReplayMode"),
          getVisibleRange: tryCall("getVisibleRange"),
          getVisiblePriceRange: tryCall("getVisiblePriceRange"),
          dataReady: tryCall("dataReady"),
        };
      })()
    `,
  },
  {
    label: "PATH B — _exposed_chartWidgetCollection.activeChartWidget.value() unwrap",
    expr: `
      (() => {
        const c = window._exposed_chartWidgetCollection;
        const wv = c && c.activeChartWidget;
        if (!wv || typeof wv.value !== "function") return { error: "no WatchedValue" };
        let widget;
        try { widget = wv.value(); } catch (e) { return { error: "value() threw: " + e.message }; }
        if (!widget) return { result: "null after .value()" };
        return {
          ownKeys: Object.getOwnPropertyNames(widget).slice(0, 120),
          protoKeys: Object.getOwnPropertyNames(Object.getPrototypeOf(widget) || {}).slice(0, 120),
          activeChartType: typeof widget.activeChart,
          chartType: typeof widget.chart,
        };
      })()
    `,
  },
  {
    label: "PATH B — call activeChart() on unwrapped widget",
    expr: `
      (() => {
        const wv = window._exposed_chartWidgetCollection && window._exposed_chartWidgetCollection.activeChartWidget;
        const widget = wv && typeof wv.value === "function" ? wv.value() : null;
        if (!widget) return null;
        let chart;
        try {
          if (typeof widget.activeChart === "function") chart = widget.activeChart();
          else if (typeof widget.chart === "function") chart = widget.chart();
        } catch (e) { return { error: e.message }; }
        if (!chart) return { result: "null" };
        return {
          ownKeys: Object.getOwnPropertyNames(chart).slice(0, 120),
          protoKeys: Object.getOwnPropertyNames(Object.getPrototypeOf(chart) || {}).slice(0, 120),
        };
      })()
    `,
  },
  {
    label: "Bar history — find the method that returns OHLC array",
    expr: `
      (() => {
        const api = window.TradingViewApi;
        const chart = api && typeof api.activeChart === "function" ? api.activeChart() : null;
        if (!chart) return null;
        const series = (typeof chart.getSeries === "function") ? chart.getSeries() :
                       (typeof chart.mainSeries === "function") ? chart.mainSeries() : null;
        if (!series) return { error: "no series" };

        const result = {
          seriesOwnKeys: Object.getOwnPropertyNames(series).slice(0, 80),
          seriesProtoKeys: Object.getOwnPropertyNames(Object.getPrototypeOf(series) || {}).slice(0, 80),
        };

        const candidates = ["bars", "data", "history", "barsData", "getBars", "getData", "barSet", "ohlc"];
        for (const m of candidates) {
          if (m in series) {
            const t = typeof series[m];
            if (t === "function") {
              try {
                const v = series[m]();
                if (Array.isArray(v)) {
                  result[m] = { type: "function->array", length: v.length, last2: v.slice(-2), first1: v.slice(0, 1) };
                } else if (v && typeof v === "object") {
                  result[m] = { type: "function->object", keys: Object.keys(v).slice(0, 14) };
                } else {
                  result[m] = { type: "function->" + typeof v, value: String(v).slice(0, 80) };
                }
              } catch (e) { result[m] = { error: e.message }; }
            } else {
              result[m] = { type: t };
            }
          }
        }
        return result;
      })()
    `,
  },
  {
    label: "Replay API surface (TradingViewApi.replayApi)",
    expr: `
      (() => {
        const r = window.TradingViewApi && window.TradingViewApi.replayApi;
        if (!r) return null;
        const t = typeof r;
        if (t === "function") {
          // It might be a getter or factory.
          let val;
          try { val = r(); } catch (e) { return { type: "function", error: e.message }; }
          if (!val) return { type: "function", returns: "null" };
          return {
            type: "function",
            returnedKeys: Object.getOwnPropertyNames(val).slice(0, 40),
            returnedProto: Object.getOwnPropertyNames(Object.getPrototypeOf(val) || {}).slice(0, 40),
          };
        }
        return {
          type: t,
          ownKeys: Object.getOwnPropertyNames(r).slice(0, 40),
          protoKeys: Object.getOwnPropertyNames(Object.getPrototypeOf(r) || {}).slice(0, 40),
        };
      })()
    `,
  },

  // ---- v5: drill into the three remaining unknowns ----
  {
    label: "OHLC — actual shape of series.data().m_bars",
    expr: `
      (() => {
        const chart = window.TradingViewApi && window.TradingViewApi.activeChart && window.TradingViewApi.activeChart();
        if (!chart) return null;
        const series = chart.getSeries && chart.getSeries();
        if (!series || typeof series.data !== "function") return { error: "no series.data()" };
        const d = series.data();
        if (!d) return { error: "data() returned null" };
        const m_bars = d.m_bars;
        if (!m_bars) return { dataKeys: Object.keys(d), error: "no m_bars" };

        const out = {
          m_bars_typeof: typeof m_bars,
          m_bars_isArray: Array.isArray(m_bars),
          m_bars_keys_sample: Object.keys(m_bars).slice(0, 12),
          m_bars_proto: Object.getOwnPropertyNames(Object.getPrototypeOf(m_bars) || {}).slice(0, 30),
        };
        // Try common bar-collection access patterns:
        for (const m of ["size", "length", "first", "last", "at", "valueAt", "rows", "values", "_arr", "_items"]) {
          if (m in m_bars) {
            const t = typeof m_bars[m];
            if (t === "function") {
              try {
                const v = m_bars[m]();
                if (Array.isArray(v)) out[m] = { ret: "array", len: v.length, last2: v.slice(-2) };
                else if (v && typeof v === "object") out[m] = { ret: "object", keys: Object.keys(v).slice(0, 10), preview: JSON.stringify(v).slice(0, 200) };
                else out[m] = { ret: typeof v, value: String(v).slice(0, 80) };
              } catch (e) { out[m] = { error: e.message }; }
            } else {
              if (Array.isArray(m_bars[m])) out[m] = { type: "array", len: m_bars[m].length, last2: m_bars[m].slice(-2) };
              else out[m] = { type: t };
            }
          }
        }
        // If size() is a function, try at(size-1) and at(0):
        try {
          if (typeof m_bars.size === "function") {
            const n = m_bars.size();
            if (typeof m_bars.valueAt === "function") {
              out.valueAt_lastIdx = JSON.stringify(m_bars.valueAt(Math.max(0, n - 1))).slice(0, 250);
              out.valueAt_zero = JSON.stringify(m_bars.valueAt(0)).slice(0, 250);
            }
            if (typeof m_bars.at === "function") {
              out.at_lastIdx = JSON.stringify(m_bars.at(Math.max(0, n - 1))).slice(0, 250);
            }
          }
        } catch (e) { out.access_err = e.message; }

        return out;
      })()
    `,
  },
  {
    label: "Drawing detail — getShapeById(firstShape).{points,properties}",
    expr: `
      (() => {
        const chart = window.TradingViewApi && window.TradingViewApi.activeChart && window.TradingViewApi.activeChart();
        if (!chart) return null;
        const all = (typeof chart.getAllShapes === "function") ? chart.getAllShapes() : [];
        if (!all.length) return { error: "no shapes drawn" };

        const first = all[0];
        const out = { firstId: first.id, firstName: first.name };

        // Inspect the chart's methods for shape access:
        const methods = ["getShapeById", "getShapePoints", "getShapeProperties"];
        for (const m of methods) {
          out["chart_" + m] = typeof chart[m];
        }
        try {
          if (typeof chart.getShapeById === "function") {
            const s = chart.getShapeById(first.id);
            if (s) {
              out.shape_typeof = typeof s;
              out.shape_keys = Object.getOwnPropertyNames(s).slice(0, 60);
              out.shape_proto = Object.getOwnPropertyNames(Object.getPrototypeOf(s) || {}).slice(0, 60);
              // Try common shape methods:
              for (const m of ["points", "getPoints", "properties", "getProperties", "name", "id"]) {
                if (m in s) {
                  const t = typeof s[m];
                  if (t === "function") {
                    try {
                      const v = s[m]();
                      out["shape_" + m] = JSON.stringify(v).slice(0, 250);
                    } catch (e) { out["shape_" + m] = { error: e.message }; }
                  } else {
                    out["shape_" + m + "_value"] = JSON.stringify(s[m]).slice(0, 200);
                  }
                }
              }
            } else {
              out.shape_err = "getShapeById returned null";
            }
          }
        } catch (e) { out.error = e.message; }
        return out;
      })()
    `,
  },
  {
    label: "Study detail — getStudyById(firstStudy).{getLastValue,points,properties}",
    expr: `
      (() => {
        const chart = window.TradingViewApi && window.TradingViewApi.activeChart && window.TradingViewApi.activeChart();
        if (!chart) return null;
        const all = (typeof chart.getAllStudies === "function") ? chart.getAllStudies() : [];
        if (!all.length) return { error: "no studies on chart" };

        // Find a moving-average-like study if possible (for value extraction).
        const ma = all.find(s => /MA|Moving Average|EMA|SMA|WMA/i.test(s.name)) || all[0];
        const out = { tryingStudy: ma };

        try {
          if (typeof chart.getStudyById === "function") {
            const s = chart.getStudyById(ma.id);
            if (s) {
              out.study_typeof = typeof s;
              out.study_keys = Object.getOwnPropertyNames(s).slice(0, 60);
              out.study_proto = Object.getOwnPropertyNames(Object.getPrototypeOf(s) || {}).slice(0, 80);
              for (const m of ["getLastValue", "lastValue", "data", "name", "metainfo", "getInputs", "values", "isVisible"]) {
                if (m in s) {
                  const t = typeof s[m];
                  if (t === "function") {
                    try {
                      const v = s[m]();
                      out["study_" + m] = (v && typeof v === "object")
                        ? { keys: Object.keys(v).slice(0, 12), preview: JSON.stringify(v).slice(0, 220) }
                        : { type: typeof v, value: String(v).slice(0, 80) };
                    } catch (e) { out["study_" + m] = { error: e.message }; }
                  } else {
                    out["study_" + m + "_value"] = JSON.stringify(s[m]).slice(0, 180);
                  }
                }
              }
            } else {
              out.study_err = "getStudyById returned null";
            }
          }
        } catch (e) { out.error = e.message; }
        return out;
      })()
    `,
  },
];

(async () => {
  console.log(`Probing TradingView Desktop on ${host}:${port} ...\n`);

  let targets;
  try { targets = await CDP.List({ host, port }); }
  catch (e) {
    console.error(`Could not reach CDP at ${host}:${port}. Is TV Desktop running with --remote-debugging-port=${port}?`);
    console.error(`  ${e.message}`);
    process.exit(1);
  }

  console.log(`Found ${targets.length} CDP target(s). Looking for the chart page...`);
  for (const t of targets) {
    console.log(`  - [${t.type}] ${t.title || "(no title)"}  ${t.url || ""}`);
  }
  const candidate = targets.find(t =>
    t.type === "page" && (
      (t.url && t.url.toLowerCase().includes("tradingview")) ||
      (t.title && t.title.toLowerCase().includes("tradingview")) ||
      (t.title && /chart/i.test(t.title))
    )
  ) || targets.find(t => t.type === "page");

  if (!candidate) {
    console.error("\nNo page-type target found. Aborting.");
    process.exit(1);
  }
  console.log(`\nAttaching to: ${candidate.title || candidate.url}\n`);

  const client = await CDP({ host, port, target: candidate });
  await client.Runtime.enable();

  const results = {
    targetUrl: candidate.url,
    targetTitle: candidate.title,
    probedAt: new Date().toISOString(),
    probes: {},
  };

  for (const p of PROBES) {
    process.stdout.write(`• ${p.label} ... `);
    try {
      const wrapped = `(() => { try { return ${p.expr.trim()}; } catch (e) { return { __error: e.message }; } })()`;
      const { result, exceptionDetails } = await client.Runtime.evaluate({
        expression: wrapped, returnByValue: true, awaitPromise: false,
      });
      if (exceptionDetails) {
        console.log(`THREW: ${exceptionDetails.text}`);
        results.probes[p.label] = { error: exceptionDetails.text };
      } else {
        results.probes[p.label] = result.value;
        const preview = JSON.stringify(result.value);
        console.log(preview && preview.length < 240 ? preview : (preview ? preview.slice(0, 220) + "..." : "(undefined)"));
      }
    } catch (e) {
      console.log(`FAILED: ${e.message}`);
      results.probes[p.label] = { error: e.message };
    }
  }

  await client.close();

  if (outPath) {
    const abs = path.resolve(outPath);
    fs.writeFileSync(abs, JSON.stringify(results, null, 2));
    console.log(`\nFull results written to ${abs}`);
  } else {
    console.log(`\n(Pass --out probe.json to save full structured results to a file.)`);
  }
})().catch(e => { console.error("\nProbe failed:", e); process.exit(1); });
