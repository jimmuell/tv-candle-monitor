# Installing the TVCM Base Levels Pine indicator

The TV Candle Monitor app reads your chart's static levels and zones via a Pine indicator that you paste into TradingView's Pine Editor. This routes around TradingView's brittle drawing API — the indicator's inputs are the contract.

This doc walks you through installing `tv-pine/base-levels.pine`, configuring it for the Phase 2.5 acceptance test, and verifying the app picks it up.

The full protocol spec lives in [`docs/handoff/2026-05-09-handoff.md`](../handoff/2026-05-09-handoff.md) under "TVCM Protocol v1 — LOCKED".

---

## Step 1 — Open the Pine Editor in TradingView Desktop

1. Open the chart you want to monitor (e.g. `MES1!` on the 5m timeframe).
2. Click **Pine Editor** at the bottom of the TradingView window. (If it isn't visible, open it via the bottom-toolbar `>` menu or press `Alt-E`.)
3. In the editor's toolbar, click **Open** → **New blank indicator**. Delete the placeholder code so the editor is empty.

## Step 2 — Paste the indicator code

1. Open the file `tv-pine/base-levels.pine` in this repo.
2. Select all (`Cmd-A`), copy.
3. In TradingView's Pine Editor, paste the entire file.
4. Click **Save** (the disk icon, or `Cmd-S`). Name it `TVCM Base Levels` — the name doesn't matter for the protocol; identification happens via the `tvcm_version` input.
5. Click **Add to chart** (the button next to Save).

You should now see a fresh indicator on the chart with no levels visible yet — that's normal, every slot defaults to `kind = "none"`.

## Step 3 — Configure the acceptance-test levels and zone

For the Phase 2.5 acceptance gate (3 levels + 1 zone, on MES 5m):

1. Hover the indicator's row in the legend (top-left of the chart) → click the **gear icon** to open Settings.
2. Set the **Protocol** group's defaults if needed (you should not need to change them — `tvcm_version=1`, `tvcm_role=base`, `tvcm_strategy_name=` empty).
3. **Level 1** (a support):
   - `tvcm_level_1_kind` → `support`
   - `tvcm_level_1_price` → `7350`
   - `tvcm_level_1_label` → `Major support`
4. **Level 2** (a resistance):
   - `tvcm_level_2_kind` → `resistance`
   - `tvcm_level_2_price` → `7367.50`
   - `tvcm_level_2_label` → `Day resistance`
5. **Level 3** (a prior-day high):
   - `tvcm_level_3_kind` → `prior_high`
   - `tvcm_level_3_price` → `7422`
   - `tvcm_level_3_label` → `Prior day high`
6. **Zone 1** (a rejection zone):
   - `tvcm_zone_1_kind` → `rejection`
   - `tvcm_zone_1_low` → `7358`
   - `tvcm_zone_1_high` → `7360`
   - `tvcm_zone_1_label` → `Rejection 7358-60`
7. Click **OK** to apply.

The chart should now show 3 horizontal lines (color-coded by kind: support=green, resistance=red, prior_high=fuchsia) and a translucent box for the rejection zone. Each has a small label at the right edge.

## Step 4 — Verify the app sees the data

With TradingView Desktop running (launched via `npm run tv:launch` so CDP is exposed on port 9222):

```bash
npm run tv:dump
```

The output should include a **TVCM** section that lists the indicator and its parsed levels and zones, e.g.:

```
TVCM studies:    1
  - "TVCM Base Levels" (id=...) role=base strategy=
      Levels:
        - [support] 7350 — "Major support"
        - [resistance] 7367.5 — "Day resistance"
        - [prior_high] 7422 — "Prior day high"
      Zones:
        - [rejection] 7358-7360 — "Rejection 7358-60"
```

If you see the indicator but no levels/zones, double-check:
- The kind dropdowns aren't on `none`.
- Prices are non-zero (zero is the protocol's "empty" sentinel for prices).
- For zones, both `low` and `high` are set and `high > low`.

If you don't see the indicator at all in the dump:
- Confirm it's added to the chart (check the legend top-left).
- Confirm `chart.getAllStudies()` returns it — open Chrome DevTools at `localhost:9222`, attach to the chart page, and run `window.TradingViewApi.activeChart().getAllStudies()` in the console.
- If the study is present but its inputs aren't being parsed by the reader, that's a reader bug — paste the console output into chat and we'll diagnose.

## Step 5 — Run a session and look for label references

Start the app (`npm start`), open the panel, click **Start Session**. As the chart updates, look for commentary that references the labels you configured (e.g., a fire near 7358 should produce a headline mentioning "Rejection 7358-60" by name rather than just "rejection zone").

That's the Phase 2.5 acceptance gate — once you see a TVCM-labeled commentary fire on a real bar close, we can mark Phase 2.5 done and start on Phase 4 (ORB).

---

## Adding more levels later

The base indicator ships with 6 level slots and 3 zone slots. If you need more, you can:

- Add a **second** instance of the indicator to the same chart and configure another set of slots there. The app aggregates levels across every TVCM-participating study, so two copies effectively give you 12 levels and 6 zones.
- Or wait for v2 of the protocol, which will likely raise the per-indicator slot counts.

## Adding strategy indicators

Strategy indicators (like ORB) are separate Pine scripts that layer onto the base indicator. Add them alongside `TVCM Base Levels` — they don't conflict and can both be on the chart simultaneously.

### Installing the ORB strategy indicator

1. Open the Pine Editor (same as Step 1 above).
2. Click **Open** → **New blank indicator** and clear the editor.
3. Open `tv-pine/strategies/orb.pine` in this repo, select all, and paste it into the editor.
4. Click **Save** (`Cmd-S`). Name it `TVCM ORB Strategy` (the name is cosmetic; the app identifies it by the `tvcm_role=strategy` and `tvcm_strategy_name=ORB` inputs).
5. Click **Add to chart**.

You should now see the ORB box and high/low dashed lines once a session's opening range is complete. Before 08:45 CT the box won't render — that's normal.

**Verify the app sees both indicators:**

```bash
npm run tv:dump
```

Look for two TVCM entries:

```
TVCM studies:    2
  - "TVCM Base Levels" (id=...) role=base strategy=
      Levels: ...
  - "TVCM ORB Strategy" (id=...) role=strategy strategy=ORB
      inputs: orb_session_start=08:30 orb_range_minutes=15 ...
```

If you see `TVCM studies: 1`, the ORB Pine was not added to the chart (check the legend).

**Configuring ORB inputs** — open the indicator's settings (gear icon in the legend):

| Input | Default | Notes |
|---|---|---|
| `orb_session_start` | `08:30` | CT wall-clock time. Range begins here. |
| `orb_session_end` | `11:00` | CT wall-clock time. No signals after this. |
| `orb_range_minutes` | `15` | Minutes from session start to range end. |
| `orb_direction_filter` | `both` | `long_only`, `short_only`, or `both`. |
| `orb_breakout_buffer_ticks` | `1` | Ticks beyond ORB level needed for a breakout. |
| `orb_timezone` | `America/Chicago` | Keep as-is for MES. |

The protocol metadata inputs (`tvcm_version`, `tvcm_role`, `tvcm_strategy_name`) should not be changed — they identify this study to the app.

**Disabling ORB** — click `×` next to `TVCM ORB Strategy` in the chart legend. ORB events stop; base-level events continue unaffected.

---

## Updating the indicator after editing the Pine file

If you change `tv-pine/base-levels.pine` (e.g. fixing a bug or adding a slot):

1. In TV's Pine Editor, **delete** the existing indicator from the chart (click the `×` next to its name in the legend).
2. Open the saved indicator in the editor (use the **Open** dropdown).
3. Replace its body with the new contents of the file.
4. Save (`Cmd-S`), then **Add to chart**.
5. Re-configure your levels (Pine doesn't preserve input values across script edits).
