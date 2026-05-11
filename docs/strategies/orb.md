# Opening Range Breakout (ORB) — strategy guide

## What it is

The Opening Range Breakout watches the first N minutes of the trading session (default 15 minutes, 08:30–08:45 CT), records the high and low of that window, and fires a panel event when a subsequent candle closes beyond either bound with a configurable buffer. A second confirmation event fires if the very next bar continues in the same direction.

This is a classic futures day-trading strategy with well-known behavior on MES: the first 15-minute range captures the initial push after the 09:30 ET open. A clean break — especially with volume — tends to follow through to the first significant level beyond the range.

## Why the app handles signal logic (not Pine)

TradingView's Pine Script computes values at render time inside TV and doesn't expose dynamic computed values via the Charting Library API the app uses. So the Pine indicator (`tv-pine/strategies/orb.pine`) does two things only: renders the ORB box and high/low lines visually, and exposes the user's config (session window, range minutes, direction filter, buffer) via indicator inputs. The app reads those inputs, reconstructs the ORB from the same bar data it already has, and fires signals from JS. This is TVCM Protocol v1 approach #2 ("app-side computation").

## Panel events

### Breakout event
Fires on the first bar that closes beyond the ORB high (or low) plus the buffer. Headline will include "ORB" by name, e.g.:
> MES breaks ORB high — possible long, watch for confirmation

`setup_verdict` will be `valid_long` or `valid_short`. Confidence is moderate — the confirmation hasn't arrived yet.

### Confirmation event
Fires on the very next bar if it closes further in the breakout direction (close > breakout bar's close for longs). Headline:
> ORB long confirmed by follow-through

Confidence is higher. This is the actionable event if you're trading the ORB.

### No second breakout per session
Once an ORB long fires, no further ORB long signals fire for the rest of the session. Same rule for shorts independently. The confirmation event is always allowed. This is handled by the app's filter cooldown and resets when the app restarts.

## Trading window

Signals only fire between `orb_session_start` + `orb_range_minutes` (default 08:45 CT) and `orb_session_end` (default 11:00 CT). Nothing fires after 11:00, even if price breaks the ORB level.

## Panel card fields (Phase 4a additions)

Two new fields appear on every commentary card (not just ORB events):

- **Steps** (numbered list above the NOW/AVOID rows): 2-4 short sentences walking through the price action in order. On an ORB breakout this reads like a play-by-play of the session.
- **Bottom line** (italicized footer): 1-3 sentence summary — what happened, where we are now, the single most important thing to watch next. This is the "hallway explanation" version of the full read.

## Installing the ORB Pine indicator

See `docs/pine/install.md` → "Adding strategy indicators".

## Configuring the ORB indicator

Open the indicator's settings dialog (gear icon in the legend):

| Input | Default | Notes |
|---|---|---|
| `orb_session_start` | `08:30` | CT wall-clock time. Range begins here. |
| `orb_session_end` | `11:00` | CT wall-clock time. No signals after this. |
| `orb_range_minutes` | `15` | Minutes from session start to range end. 15 = 08:30-08:45. |
| `orb_direction_filter` | `both` | `long_only`, `short_only`, or `both`. |
| `orb_breakout_buffer_ticks` | `1` | Ticks beyond ORB level needed for a breakout. 0 = exact level. |
| `orb_timezone` | `America/Chicago` | Keep as-is for MES. |

Protocol metadata (`tvcm_version`, `tvcm_role`, `tvcm_strategy_name`) should not be changed — they identify this study to the app.

## Verifying the app sees the ORB indicator

With TradingView Desktop running (CDP on port 9222):

```bash
npm run tv:dump
```

Look for a second TVCM study entry with `role=strategy` and `strategy=ORB`:

```
TVCM studies:    2
  - "TVCM Base Levels" (id=...) role=base strategy=
      Levels: ...
  - "TVCM ORB Strategy" (id=...) role=strategy strategy=ORB
      inputs: orb_session_start=08:30 orb_range_minutes=15 ...
```

If you see `TVCM studies: 1` with only the base indicator, confirm the ORB Pine was added to the chart.

## Disabling ORB

Remove the `TVCM ORB Strategy` indicator from the chart (click `×` in the legend). ORB events will stop; base-level events continue unaffected.

## Layout drift guard

The positional input map for ORB lives in `ORB_V1_LAYOUT` inside `src/tv-reader.js`. If you edit the Pine file's input order, the reader will silently pull wrong values. Run after any Pine edit:

```bash
npm run test:layout
```

This compares the Pine file's input order against `ORB_V1_LAYOUT` and fails loudly on any drift.
