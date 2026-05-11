#!/usr/bin/env node
// tools/probe-properties.js
// Follow-up probe: the TV Charting Library on Jim's build doesn't expose
// study.getInputs() / getInputsValues(); inputs live inside study.properties
// (a reactive Property tree). This probe drills into that tree to find the
// inputs branch and the actual current values, so we can fix tv-reader.js.
//
// Usage:
//   node tools/probe-properties.js [--port 9222] [--out probe-properties.json]

const fs = require("fs");
const path = require("path");

let CDP;
try { CDP = require("chrome-remote-interface"); }
catch (e) {
  console.error("chrome-remote-interface not installed. Run npm install first.");
  process.exit(2);
}

const argv = process.argv.slice(2);
let port = 9222, host = "localhost", outPath = null;
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === "--port") port = +argv[++i];
  else if (a === "--host") host = argv[++i];
  else if (a === "--out") outPath = argv[++i];
}

const EXPR = `
(() => {
  const out = { error: null, candidates: [] };
  try {
    const safe = (fn, fb) => { try { return fn(); } catch (e) { return { __error: e.message || String(e) }; } };
    const safeKeys = (o) => { try { return Object.getOwnPropertyNames(o || {}); } catch { return []; } };

    const api = window.TradingViewApi;
    if (!api || typeof api.activeChart !== "function") { out.error = "no TradingViewApi.activeChart"; return JSON.parse(JSON.stringify(out)); }
    const chart = api.activeChart();
    if (!chart) { out.error = "activeChart null"; return JSON.parse(JSON.stringify(out)); }

    const studies = (typeof chart.getAllStudies === "function") ? (chart.getAllStudies() || []) : [];

    // Pretty-print primitive / leaf values, with depth and length cap.
    const MAX_DEPTH = 6;
    const MAX_KEYS = 40;
    const seen = new WeakSet();
    const dump = (v, depth) => {
      if (v == null) return v;
      const t = typeof v;
      if (t === "string") return v.length > 200 ? v.slice(0, 200) + "…" : v;
      if (t === "number" || t === "boolean") return v;
      if (t === "function") return "[fn:" + (v.name || "") + "]";
      if (t !== "object") return String(v).slice(0, 200);
      if (depth >= MAX_DEPTH) return "[depth-limit]";
      if (seen.has(v)) return "[circular]";
      seen.add(v);
      if (Array.isArray(v)) {
        return { __arr: true, len: v.length, sample: v.slice(0, 4).map((x) => dump(x, depth + 1)) };
      }
      const keys = safeKeys(v);
      const obj = {};
      for (const k of keys.slice(0, MAX_KEYS)) {
        try { obj[k] = dump(v[k], depth + 1); }
        catch (e) { obj[k] = "[getter-threw:" + (e && e.message) + "]"; }
      }
      if (keys.length > MAX_KEYS) obj.__truncated = keys.length - MAX_KEYS;
      return obj;
    };

    // Walk a Property tree and pull anything that smells like an input value.
    // TV's Property class typically exposes:
    //   p.value()       — current value
    //   p.state()       — flat snapshot of the whole subtree
    //   p.childs()      — child Property map
    //   p._childs       — same map (private)
    //   p._value        — current value (private)
    //   p._title        — input title (private)
    const probeProperty = (prop) => {
      const r = { ownKeys: safeKeys(prop), protoKeys: safeKeys(Object.getPrototypeOf(prop) || {}) };
      r.has_value_method = typeof prop.value === "function";
      r.has_state_method = typeof prop.state === "function";
      r.has_childs_method = typeof prop.childs === "function";
      // Try .state() — common one-shot dump on TV Property objects
      if (r.has_state_method) {
        r.state = safe(() => dump(prop.state(), 0), null);
      }
      // Try .value() — single value if this is a leaf
      if (r.has_value_method) {
        r.value = safe(() => dump(prop.value(), 0), null);
      }
      // Walk private _childs for the input names + their nested _value
      try {
        const _childs = prop._childs || (typeof prop.childs === "function" ? prop.childs() : null);
        if (_childs && typeof _childs === "object") {
          const childKeys = safeKeys(_childs);
          r.childKeys = childKeys.slice(0, 80);
          // For each child, peek at .value() and ._value
          const sample = {};
          for (const k of childKeys.slice(0, 40)) {
            const c = _childs[k];
            if (!c) continue;
            const entry = {};
            entry._value = (c._value !== undefined) ? dump(c._value, 0) : undefined;
            entry._title = c._title || c._name || undefined;
            entry.value_method = typeof c.value === "function" ? safe(() => dump(c.value(), 0), null) : undefined;
            sample[k] = entry;
          }
          r.childSample = sample;
        }
      } catch (e) { r.childWalkErr = e.message; }
      return r;
    };

    for (const sMeta of studies) {
      const c = { id: sMeta && sMeta.id, name: sMeta && sMeta.name };
      try {
        const study = chart.getStudyById(sMeta.id);
        if (!study) { c.studyByIdNull = true; out.candidates.push(c); continue; }
        c.studyOwnKeys = safeKeys(study).slice(0, 60);
        c.studyProtoKeys = safeKeys(Object.getPrototypeOf(study) || {}).slice(0, 60);

        // Path A: study.properties — but on this build it's a FUNCTION, so
        // call it to get the actual property object.
        c.properties_typeof = typeof study.properties;
        let propsObj = null;
        if (typeof study.properties === "function") {
          propsObj = safe(() => study.properties(), null);
          c.properties_callResult = propsObj && !propsObj.__error
            ? { ok: true, ownKeys: safeKeys(propsObj).slice(0, 60), protoKeys: safeKeys(Object.getPrototypeOf(propsObj) || {}).slice(0, 60) }
            : { ok: false, error: propsObj && propsObj.__error };
        } else if (study.properties && typeof study.properties === "object") {
          propsObj = study.properties;
        }

        if (propsObj && !propsObj.__error) {
          c.properties = probeProperty(propsObj);
          try {
            const inputsChild = (propsObj._childs && propsObj._childs.inputs)
              || (typeof propsObj.childs === "function" ? safe(() => propsObj.childs().inputs, null) : null)
              || (typeof propsObj.child === "function" ? safe(() => propsObj.child("inputs"), null) : null);
            if (inputsChild && !inputsChild.__error) {
              c.propertiesInputsBranch = probeProperty(inputsChild);
            }
          } catch (e) { c.propertiesInputsErr = e.message; }
        }

        // Path B: study._study — the underlying TV model. Look for inputs there.
        const _s = study._study;
        if (_s && typeof _s === "object") {
          c.underScore_study_keys = safeKeys(_s).slice(0, 60);
          c.underScore_study_protoKeys = safeKeys(Object.getPrototypeOf(_s) || {}).slice(0, 60);
          // Look for a properties() function or .properties / ._properties
          if (typeof _s.properties === "function") {
            const sp = safe(() => _s.properties(), null);
            if (sp && !sp.__error) {
              c.underScore_study_properties = probeProperty(sp);
              try {
                const ic = (sp._childs && sp._childs.inputs)
                  || (typeof sp.childs === "function" ? safe(() => sp.childs().inputs, null) : null);
                if (ic && !ic.__error) c.underScore_study_inputsBranch = probeProperty(ic);
              } catch (e) {}
            }
          } else if (_s.properties) {
            c.underScore_study_properties = probeProperty(_s.properties);
          }
          // Sometimes inputs are directly accessible
          for (const k of ["inputs", "_inputs", "metainfo", "_metainfo", "model", "_model"]) {
            if (_s[k] !== undefined) {
              const v = (typeof _s[k] === "function") ? safe(() => _s[k](), null) : _s[k];
              c["underScore_study_" + k] = dump(v, 0);
            }
          }
        }

        // Some installs put inputs under .props or .options or .model on the
        // outer study (we already probe _study above).
        for (const k of ["props", "options", "model", "metainfo"]) {
          try {
            if (study[k] !== undefined) {
              const v = (typeof study[k] === "function") ? safe(() => study[k](), null) : study[k];
              c["alt_" + k] = dump(v, 0);
            }
          } catch (e) { c["alt_" + k + "_err"] = e.message; }
        }
      } catch (e) {
        c.fatal = e.message || String(e);
      }
      out.candidates.push(c);
    }

    return JSON.parse(JSON.stringify(out));
  } catch (e) {
    return { __topError: (e && e.message) || String(e), partial: out };
  }
})()
`;

(async () => {
  console.log(`Probing study.properties tree on ${host}:${port} ...\n`);
  let targets;
  try { targets = await CDP.List({ host, port }); }
  catch (e) { console.error("CDP unreachable:", e.message); process.exit(1); }

  const t = targets.find(t => t.type === "page" && (t.url || "").toLowerCase().includes("tradingview")) || targets.find(t => t.type === "page");
  if (!t) { console.error("No chart page found."); process.exit(1); }
  console.log(`Attaching to: ${t.title || t.url}\n`);

  const client = await CDP({ host, port, target: t });
  await client.Runtime.enable();
  const { result, exceptionDetails } = await client.Runtime.evaluate({
    expression: EXPR, returnByValue: true, awaitPromise: false,
  });
  await client.close();

  if (exceptionDetails) { console.error("Eval boundary error:", JSON.stringify(exceptionDetails, null, 2)); process.exit(1); }
  const data = result.value;
  if (data.__topError) { console.error("Inner error:", data.__topError); process.exit(1); }

  console.log("====================================================");
  console.log("STUDIES & PROPERTY TREES");
  console.log("====================================================");
  for (const c of data.candidates) {
    console.log("\n" + "—".repeat(60));
    console.log(`STUDY: "${c.name}"  id=${c.id}`);
    if (c.studyByIdNull) { console.log("  (getStudyById returned null)"); continue; }
    if (c.fatal) { console.log("  fatal:", c.fatal); continue; }

    console.log(`  study.properties typeof: ${c.properties_typeof}`);
    if (c.properties_callResult) {
      console.log(`  study.properties() called: ${c.properties_callResult.ok ? "ok" : "FAILED " + c.properties_callResult.error}`);
      if (c.properties_callResult.ok) {
        console.log(`    result.ownKeys:   ${JSON.stringify(c.properties_callResult.ownKeys)}`);
        console.log(`    result.protoKeys: ${JSON.stringify(c.properties_callResult.protoKeys)}`);
      }
    }
    if (c.properties) {
      const p = c.properties;
      console.log(`  probed properties object:`);
      console.log(`    has value():  ${p.has_value_method}`);
      console.log(`    has state():  ${p.has_state_method}`);
      console.log(`    has childs(): ${p.has_childs_method}`);
      if (p.childKeys) console.log(`    _childs keys (first 30): ${JSON.stringify(p.childKeys.slice(0, 30))}`);
      if (p.state && !p.state.__error) {
        const stateKeys = (typeof p.state === "object" && !Array.isArray(p.state)) ? Object.keys(p.state).slice(0, 30) : null;
        console.log(`    state() top keys: ${JSON.stringify(stateKeys)}`);
        if (typeof p.state === "object" && p.state.inputs) {
          console.log(`    state().inputs keys: ${JSON.stringify(Object.keys(p.state.inputs).slice(0, 20))}`);
          if (p.state.inputs.tvcm_version !== undefined) {
            console.log(`    >>> FOUND: state().inputs.tvcm_version = ${p.state.inputs.tvcm_version}`);
          }
        }
      }
    }
    if (c.underScore_study_keys) {
      console.log(`  study._study keys (first 30): ${JSON.stringify(c.underScore_study_keys.slice(0, 30))}`);
      console.log(`  study._study protoKeys (first 30): ${JSON.stringify(c.underScore_study_protoKeys.slice(0, 30))}`);
    }
    if (c.underScore_study_properties) {
      const p = c.underScore_study_properties;
      console.log(`  study._study.properties() probed:`);
      console.log(`    has state(): ${p.has_state_method}`);
      if (p.childKeys) console.log(`    _childs keys (first 30): ${JSON.stringify(p.childKeys.slice(0, 30))}`);
      if (p.state && typeof p.state === "object") {
        console.log(`    state() top keys: ${JSON.stringify(Object.keys(p.state).slice(0, 30))}`);
        if (p.state.inputs) {
          console.log(`    state().inputs keys: ${JSON.stringify(Object.keys(p.state.inputs).slice(0, 20))}`);
          if (p.state.inputs.tvcm_version !== undefined) {
            console.log(`    >>> FOUND: _study state().inputs.tvcm_version = ${p.state.inputs.tvcm_version}`);
          }
        }
      }
    }
    if (c.underScore_study_inputsBranch) {
      const ib = c.underScore_study_inputsBranch;
      console.log(`  study._study.properties().inputs branch:`);
      if (ib.childKeys) console.log(`    inputs._childs keys (first 30): ${JSON.stringify(ib.childKeys.slice(0, 30))}`);
      if (ib.childSample) {
        const sk = Object.keys(ib.childSample);
        console.log(`    sample input values:`);
        for (const k of sk.slice(0, 12)) {
          const v = ib.childSample[k];
          console.log(`      ${k}: _value=${JSON.stringify(v._value)}  value()=${JSON.stringify(v.value_method)}  _title=${JSON.stringify(v._title)}`);
        }
      }
    }
    for (const k of ["underScore_study_inputs", "underScore_study__inputs", "underScore_study_metainfo", "underScore_study__metainfo"]) {
      if (c[k] !== undefined) {
        const s = JSON.stringify(c[k]).slice(0, 300);
        console.log(`  ${k}: ${s}${s.length === 300 ? "…" : ""}`);
      }
    }

    if (c.propertiesInputsBranch) {
      const ib = c.propertiesInputsBranch;
      console.log(`  properties().inputs branch found`);
      console.log(`    its _childs keys (first 30): ${JSON.stringify((ib.childKeys || []).slice(0, 30))}`);
      if (ib.childSample) {
        const sk = Object.keys(ib.childSample);
        console.log(`    sample input values (first 12):`);
        for (const k of sk.slice(0, 12)) {
          const v = ib.childSample[k];
          console.log(`      ${k}: _value=${JSON.stringify(v._value)}  value()=${JSON.stringify(v.value_method)}  _title=${JSON.stringify(v._title)}`);
        }
      }
      if (ib.state) {
        console.log(`    inputs.state(): ${JSON.stringify(ib.state).slice(0, 400)}`);
      }
    }

    for (const k of ["alt_metainfo", "alt_model", "alt_props", "alt_options"]) {
      if (c[k] !== undefined) {
        const s = JSON.stringify(c[k]).slice(0, 200);
        console.log(`  ${k}: ${s}${s.length === 200 ? "…" : ""}`);
      }
    }
  }

  if (outPath) {
    const abs = path.resolve(outPath);
    fs.writeFileSync(abs, JSON.stringify(data, null, 2));
    console.log(`\nFull structured output written to ${abs}`);
  }
})().catch(e => { console.error("Probe failed:", e); process.exit(1); });
