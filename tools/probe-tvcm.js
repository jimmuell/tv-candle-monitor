#!/usr/bin/env node
// tools/probe-tvcm.js
// Focused probe: walk every study on the active TV chart and dump enough of
// its surface that we can figure out (a) whether the TVCM Base Levels indicator
// is on the chart, and (b) what shape its inputs actually come back in.
//
// Usage:
//   node tools/probe-tvcm.js [--port 9222] [--out probe-tvcm.json]
//
// The page-eval expression is heavily try-wrapped because Charting Library
// study objects often have throwing getters and circular prototype chains.
// If the whole probe still crashes you'll see a `__topError` field in the JSON.

const fs = require("fs");
const path = require("path");

let CDP;
try { CDP = require("chrome-remote-interface"); }
catch (e) {
  console.error("chrome-remote-interface not installed. From the project root:");
  console.error("  npm install");
  process.exit(2);
}

const argv = process.argv.slice(2);
let port = 9222;
let host = "localhost";
let outPath = null;
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === "--port") port = +argv[++i];
  else if (a === "--host") host = argv[++i];
  else if (a === "--out") outPath = argv[++i];
}

// The expression below runs in the page context. Every operation is wrapped
// so a single throwing getter on one study doesn't kill the whole probe.
// The final result is forced through JSON.stringify/parse to guarantee CDP
// can serialize it.
const EXPR = `
(() => {
  const out = { error: null, chartFound: false, studies: [], summary: {} };
  try {
    // ---- depth- and breadth-limited safe preview ----
    const MAX_DEPTH = 3;
    const MAX_KEYS = 30;
    const MAX_STR = 200;
    const seen = new WeakSet();
    const preview = (v, depth) => {
      try {
        if (v == null) return v;
        const t = typeof v;
        if (t === "string") return v.length > MAX_STR ? v.slice(0, MAX_STR) + "…" : v;
        if (t === "number" || t === "boolean") return v;
        if (t === "function") return "[fn:" + (v.name || "anon") + "]";
        if (t !== "object") return String(v).slice(0, MAX_STR);
        if (depth >= MAX_DEPTH) return "[depth-limit]";
        if (seen.has(v)) return "[circular]";
        seen.add(v);
        if (Array.isArray(v)) {
          const arr = [];
          for (let i = 0; i < Math.min(v.length, 4); i++) arr.push(preview(v[i], depth + 1));
          return { __arr: true, len: v.length, sample: arr };
        }
        const obj = {};
        let keys;
        try { keys = Object.keys(v); } catch { return "[unkeyable]"; }
        for (const k of keys.slice(0, MAX_KEYS)) {
          try { obj[k] = preview(v[k], depth + 1); }
          catch (e) { obj[k] = "[getter-threw:" + (e && e.message || e) + "]"; }
        }
        if (keys.length > MAX_KEYS) obj.__truncated = keys.length - MAX_KEYS;
        return obj;
      } catch (e) {
        return "[preview-error:" + (e && e.message || e) + "]";
      }
    };

    const safeCall = (label, fn) => {
      try { return { ok: true, value: fn() }; }
      catch (e) { return { ok: false, error: (e && e.message) || String(e), label }; }
    };
    const safeKeys = (o) => {
      try { return Object.getOwnPropertyNames(o || {}); } catch { return []; }
    };

    const api = window.TradingViewApi;
    if (!api || typeof api.activeChart !== "function") {
      out.error = "window.TradingViewApi.activeChart not available";
      return JSON.parse(JSON.stringify(out));
    }
    const chartCall = safeCall("activeChart", () => api.activeChart());
    if (!chartCall.ok) { out.error = "activeChart threw: " + chartCall.error; return JSON.parse(JSON.stringify(out)); }
    const chart = chartCall.value;
    if (!chart) { out.error = "activeChart returned null"; return JSON.parse(JSON.stringify(out)); }
    out.chartFound = true;

    const studyListCall = safeCall("getAllStudies", () => chart.getAllStudies());
    const studyList = (studyListCall.ok && Array.isArray(studyListCall.value)) ? studyListCall.value : [];
    out.summary.studyCount = studyList.length;
    if (!studyListCall.ok) out.summary.studyListError = studyListCall.error;

    for (let si = 0; si < studyList.length; si++) {
      const sMeta = studyList[si];
      const entry = {
        idx: si,
        id: sMeta && sMeta.id,
        name: sMeta && sMeta.name,
        hasTvcmMarker: false,
        tvcmMarkerVia: [],
      };
      try {
        const studyCall = safeCall("getStudyById", () => chart.getStudyById(sMeta.id));
        if (!studyCall.ok || !studyCall.value) {
          entry.studyResolved = false;
          entry.studyByIdError = studyCall.ok ? "returned null" : studyCall.error;
          out.studies.push(entry);
          continue;
        }
        const study = studyCall.value;
        entry.studyResolved = true;

        // Method surface
        entry.ownKeys = safeKeys(study).slice(0, 60);
        let proto = null;
        try { proto = Object.getPrototypeOf(study); } catch {}
        entry.protoKeys = safeKeys(proto).slice(0, 60);

        // ---- Path 1: getInputs() — array of descriptors ----
        if (typeof study.getInputs === "function") {
          const r = safeCall("getInputs", () => study.getInputs());
          if (!r.ok) entry.getInputs = { error: r.error };
          else if (Array.isArray(r.value)) {
            const v = r.value;
            entry.getInputs = {
              count: v.length,
              sampleKeys: v.length ? safeKeys(v[0]).slice(0, 20) : [],
              firstDescriptor: v.length ? preview(v[0], 0) : null,
              allTitles: v.map((d) => { try { return d ? (d.title || d.name || d.label || null) : null; } catch { return null; } }),
              allIds: v.map((d) => { try { return d ? (d.id || d.input_id || d.key || null) : null; } catch { return null; } }),
              allValues: v.map((d) => { try { return d ? (d.value !== undefined ? d.value : (d.defval !== undefined ? d.defval : null)) : null; } catch { return null; } }),
            };
            for (let i = 0; i < v.length; i++) {
              const d = v[i] || {};
              const t = d.title || d.name || d.id;
              if (typeof t === "string" && t === "tvcm_version") {
                entry.hasTvcmMarker = true;
                entry.tvcmMarkerVia.push("getInputs[" + i + "].title=tvcm_version value=" + (d.value !== undefined ? d.value : d.defval));
              }
            }
          } else {
            entry.getInputs = { __nonArray: true, value: preview(r.value, 0) };
          }
        } else {
          entry.getInputs = { __notFunction: typeof study.getInputs };
        }

        // ---- Path 2: getInputsValues() — map by id ----
        if (typeof study.getInputsValues === "function") {
          const r = safeCall("getInputsValues", () => study.getInputsValues());
          if (!r.ok) entry.getInputsValues = { error: r.error };
          else {
            entry.getInputsValues = preview(r.value, 0);
            if (r.value && typeof r.value === "object" && "tvcm_version" in r.value) {
              entry.hasTvcmMarker = true;
              entry.tvcmMarkerVia.push("getInputsValues['tvcm_version']=" + r.value.tvcm_version);
            }
          }
        } else {
          entry.getInputsValues = { __notFunction: typeof study.getInputsValues };
        }

        // ---- Path 3: study.inputs direct property ----
        try {
          if (study.inputs !== undefined) {
            entry.inputsProperty = preview(study.inputs, 0);
            if (study.inputs && typeof study.inputs === "object" && !Array.isArray(study.inputs) && "tvcm_version" in study.inputs) {
              entry.hasTvcmMarker = true;
              entry.tvcmMarkerVia.push("inputsProperty['tvcm_version']=" + study.inputs.tvcm_version);
            }
          }
        } catch (e) { entry.inputsPropertyError = e.message; }

        // ---- Path 4: a few other common stashes ----
        for (const k of ["metainfo", "properties", "options", "_inputs", "_metainfo", "model"]) {
          try {
            if (k in study) {
              const v = (typeof study[k] === "function") ? safeCall(k, () => study[k]()) : { ok: true, value: study[k] };
              entry["probe_" + k] = v.ok ? preview(v.value, 0) : { error: v.error };
            }
          } catch (e) { entry["probe_" + k + "_err"] = e.message; }
        }
      } catch (e) {
        entry.fatal = (e && e.message) || String(e);
      }
      out.studies.push(entry);
    }

    out.summary.studiesWithTvcmMarker = out.studies.filter((s) => s.hasTvcmMarker).length;
    return JSON.parse(JSON.stringify(out));
  } catch (e) {
    return { __topError: (e && e.message) || String(e), __stack: (e && e.stack) ? String(e.stack).slice(0, 500) : null, partial: out };
  }
})()
`;

(async () => {
  console.log(`Probing TVCM input shape on ${host}:${port} ...\n`);

  let targets;
  try { targets = await CDP.List({ host, port }); }
  catch (e) {
    console.error(`Could not reach CDP at ${host}:${port}. Is TV Desktop running with --remote-debugging-port=${port}?`);
    console.error(`  ${e.message}`);
    process.exit(1);
  }

  const candidate = targets.find(t =>
    t.type === "page" && (
      (t.url && t.url.toLowerCase().includes("tradingview")) ||
      (t.title && t.title.toLowerCase().includes("tradingview"))
    )
  ) || targets.find(t => t.type === "page");

  if (!candidate) {
    console.error("No TV chart page found. Aborting.");
    process.exit(1);
  }
  console.log(`Attaching to: ${candidate.title || candidate.url}\n`);

  const client = await CDP({ host, port, target: candidate });
  await client.Runtime.enable();

  const { result, exceptionDetails } = await client.Runtime.evaluate({
    expression: EXPR, returnByValue: true, awaitPromise: false,
  });
  await client.close();

  if (exceptionDetails) {
    console.error("Probe threw at the eval boundary:", JSON.stringify(exceptionDetails, null, 2));
    process.exit(1);
  }
  const data = result.value;

  if (data && data.__topError) {
    console.error("Probe threw inside the page expression:", data.__topError);
    if (data.__stack) console.error(data.__stack);
    if (outPath) fs.writeFileSync(path.resolve(outPath), JSON.stringify(data, null, 2));
    process.exit(1);
  }

  // ---- printable summary ----
  console.log("====================================================");
  console.log("SUMMARY");
  console.log("====================================================");
  if (data.error) {
    console.log("ERROR:", data.error);
    process.exit(1);
  }
  console.log(`Studies on chart: ${data.summary.studyCount}`);
  console.log(`Studies with a tvcm_version marker: ${data.summary.studiesWithTvcmMarker}`);
  console.log("");

  for (const s of data.studies) {
    console.log("----------------------------------------------------");
    console.log(`[${s.idx}] "${s.name}"  id=${s.id}`);
    if (!s.studyResolved) {
      console.log(`    (could not resolve via getStudyById: ${s.studyByIdError || "null"})`);
      continue;
    }
    if (s.fatal) {
      console.log(`    (fatal during probe: ${s.fatal})`);
      continue;
    }
    console.log(`    TVCM marker: ${s.hasTvcmMarker ? "YES — " + s.tvcmMarkerVia.join("; ") : "no"}`);

    if (s.getInputs && s.getInputs.count !== undefined) {
      console.log(`    getInputs(): ${s.getInputs.count} descriptors`);
      console.log(`      keys per descriptor: ${JSON.stringify(s.getInputs.sampleKeys)}`);
      console.log(`      titles seen (first 14): ${JSON.stringify((s.getInputs.allTitles || []).slice(0, 14))}`);
      console.log(`      ids seen (first 14):    ${JSON.stringify((s.getInputs.allIds || []).slice(0, 14))}`);
      console.log(`      values seen (first 6):  ${JSON.stringify((s.getInputs.allValues || []).slice(0, 6))}`);
    } else {
      console.log(`    getInputs(): ${JSON.stringify(s.getInputs)}`);
    }

    if (s.getInputsValues !== undefined) {
      const v = s.getInputsValues;
      if (v && typeof v === "object" && !v.__notFunction && !v.error) {
        const k = Object.keys(v).slice(0, 14);
        console.log(`    getInputsValues(): object with ${Object.keys(v).length} keys, first 14: ${JSON.stringify(k)}`);
      } else {
        console.log(`    getInputsValues(): ${JSON.stringify(v)}`);
      }
    }

    if (s.inputsProperty !== undefined) {
      console.log(`    .inputs property: ${JSON.stringify(s.inputsProperty).slice(0, 200)}`);
    }
    for (const k of ["metainfo", "properties", "options", "_inputs", "_metainfo"]) {
      const pk = "probe_" + k;
      if (s[pk] !== undefined) {
        console.log(`    .${k}: ${JSON.stringify(s[pk]).slice(0, 200)}`);
      }
    }
  }

  if (outPath) {
    const abs = path.resolve(outPath);
    fs.writeFileSync(abs, JSON.stringify(data, null, 2));
    console.log(`\nFull structured output written to ${abs}`);
  } else {
    console.log(`\n(Pass --out probe-tvcm.json to save full structured output to a file.)`);
  }
})().catch(e => { console.error("\nProbe failed:", e); process.exit(1); });
