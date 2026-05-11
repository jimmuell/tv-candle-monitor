#!/usr/bin/env node
// tools/dump-tv.js
// One-shot debug dump of what tv-reader.js is pulling from the live TV chart.
// Useful when the panel shows numbers that don't match the chart on screen.
//
// Usage:
//   node tools/dump-tv.js
//   node tools/dump-tv.js --bars 5

const path = require("path");
require("dotenv").config({ path: path.join(__dirname, "..", ".env") });

const fs = require("fs");
const { createReader } = require("../src/tv-reader");

const argv = process.argv.slice(2);
let nBars = 5;
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === "--bars") nBars = +argv[++i];
}

function loadConfig() {
  const p1 = path.join(__dirname, "..", "config", "config.json");
  const p2 = path.join(__dirname, "..", "config", "config.example.json");
  return JSON.parse(fs.readFileSync(fs.existsSync(p1) ? p1 : p2, "utf8"));
}

function fmtTs(s) {
  if (s == null) return "—";
  return new Date(s * 1000).toLocaleString();
}

(async () => {
  const cfg = loadConfig();
  console.log(`config.tv.useMockReader = ${cfg.tv.useMockReader}`);
  console.log(`config.tv.cdpPort = ${cfg.tv.cdpPort}`);
  console.log("");

  const reader = createReader(cfg, console);
  await reader.connect();

  // Take two snapshots ~1.5s apart, so we can tell if anything's moving.
  const snap1 = await reader.readSnapshot({ barCount: 200 });
  await new Promise(r => setTimeout(r, 1500));
  const snap2 = await reader.readSnapshot({ barCount: 200 });

  console.log("====================================================");
  console.log("SNAPSHOT 1");
  console.log("====================================================");
  printSnap(snap1, nBars);

  console.log("");
  console.log("====================================================");
  console.log("SNAPSHOT 2 (1.5s later)");
  console.log("====================================================");
  printSnap(snap2, nBars);

  // Diff
  const last1 = snap1.candles[snap1.candles.length - 1];
  const last2 = snap2.candles[snap2.candles.length - 1];
  console.log("");
  console.log("====================================================");
  console.log("DIFF");
  console.log("====================================================");
  if (last1 && last2) {
    if (last1.time === last2.time) {
      console.log(`Last bar same time (${fmtTs(last1.time)}): close ${last1.close} → ${last2.close}`);
      if (last1.close !== last2.close) console.log(`  → live bar updating ✓`);
      else console.log(`  → no movement (chart paused / replay paused?)`);
    } else {
      console.log(`Last bar time advanced: ${fmtTs(last1.time)} → ${fmtTs(last2.time)} (new candle closed)`);
    }
  }
  console.log("");
  console.log(`Total bars: ${snap1.candles.length}`);
  console.log(`Replay mode: ${snap1.replayMode}`);
  console.log(`Symbol: ${snap1.symbol}   Timeframe: ${snap1.timeframe}m   dataReady: ${snap1.dataReady}`);

  await reader.disconnect();
})().catch(e => { console.error("dump failed:", e); process.exit(1); });

function printSnap(snap, nBars) {
  console.log(`Symbol:        ${snap.symbol}`);
  console.log(`Timeframe:     ${snap.timeframe}`);
  console.log(`Data ready:    ${snap.dataReady}`);
  console.log(`Replay mode:   ${snap.replayMode}`);
  console.log(`Total bars:    ${snap.candles.length}`);
  console.log(`Drawings:      ${snap.drawings.length}`);
  console.log(`Studies:       ${snap.indicators.length}`);
  const tvcmStudies = (snap.tvcm && Array.isArray(snap.tvcm.studies)) ? snap.tvcm.studies : [];
  console.log(`TVCM studies:  ${tvcmStudies.length}`);
  console.log(`Fetched at:    ${new Date(snap.fetchedAt).toLocaleString()}`);
  console.log("");
  console.log(`Last ${nBars} bars (newest at bottom):`);
  console.log(`  ${"time".padEnd(22)}  ${"open".padStart(9)}  ${"high".padStart(9)}  ${"low".padStart(9)}  ${"close".padStart(9)}  ${"volume".padStart(9)}`);
  const last = snap.candles.slice(-nBars);
  for (const b of last) {
    console.log(
      `  ${fmtTs(b.time).padEnd(22)}  ${String(b.open).padStart(9)}  ${String(b.high).padStart(9)}  ${String(b.low).padStart(9)}  ${String(b.close).padStart(9)}  ${String(b.volume ?? "—").padStart(9)}`
    );
  }
  if (snap.drawings.length) {
    console.log("");
    console.log("Drawings:");
    for (const d of snap.drawings) {
      const ps = (d.points || []).map(p => `${p.price}@${fmtTs(p.time)}`).join("  →  ");
      console.log(`  - [${d.type}] ${d.text || "(no label)"}  ${ps}`);
    }
  }
  if (tvcmStudies.length) {
    console.log("");
    console.log("TVCM studies:");
    for (const s of tvcmStudies) {
      const strat = s.strategyName ? ` strategy=${s.strategyName}` : "";
      console.log(`  - "${s.name}" (id=${s.id}) role=${s.role}${strat}`);
      if (s.levels && s.levels.length) {
        console.log(`      Levels:`);
        for (const lvl of s.levels) {
          const lbl = lvl.label ? ` — "${lvl.label}"` : "";
          console.log(`        - [${lvl.kind}] ${lvl.price}${lbl}`);
        }
      }
      if (s.zones && s.zones.length) {
        console.log(`      Zones:`);
        for (const z of s.zones) {
          const lbl = z.label ? ` — "${z.label}"` : "";
          console.log(`        - [${z.kind}] ${z.low}-${z.high}${lbl}`);
        }
      }
      if (s.signal) {
        const sig = s.signal;
        console.log(`      Signal: active=${sig.active} dir=${sig.direction || "-"} entry=${sig.entry ?? "-"} stop=${sig.stop ?? "-"} target=${sig.target ?? "-"}${sig.reason ? ` reason="${sig.reason}"` : ""}`);
      }
    }
  }
}
