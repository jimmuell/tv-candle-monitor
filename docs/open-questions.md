# Open questions

Living list of things we don't know yet, who's looking into it, and when we'll know. Either agent (Cowork or VS Claude) can append, either can resolve. When a question is answered, move it to the **Resolved** section at the bottom with the answer and the date.

Format per entry:

```
- **<short title>** — <one-paragraph description of the unknown and why it matters>
  - Who: <Cowork | VS Claude | Jim>
  - Status: <open | investigating | blocked-on-X>
  - Expected resolution: <when, or what unblocks it>
```

Convention: keep this file short. If a question grows beyond a few lines, spin it off into a focused handoff doc under `docs/handoff/` and link to it here.

---

## Open

- **Pine layout drift detection** — ~~open~~ **RESOLVED** — see Resolved section below.

- **Reading dynamic Pine plot values** — TVCM Protocol's "open design question" (see `docs/handoff/2026-05-09-handoff.md` § Open design question for strategies). Approach #2 (app-side computation in JS) is the v1 plan, but if approach #1 (read latest plot value from study data) works cleanly, future strategies could compute everything in Pine and the app just reads. Probably needs a one-shot probe similar to `probe-properties.js`.
  - Who: deferred to Phase 4b/4c
  - Status: open (Phase 4a ORB shipped successfully with approach #2; approach #1 investigation deferred since it's no longer blocking)
  - Expected resolution: during Phase 4c when adding multiple strategies starts to feel painful

- **CSS polish for new commentary fields** — `steps_what_happened` is rendered as `<ol class="steps">`, `bottom_line` as `<p class="bottom-line">`. Both classes exist in markup but haven't been styled in `electron/renderer/styles.css` (lighter color, slight indent for steps; muted footer treatment for bottom-line per the Phase 4a spec).
  - Who: Cowork or VS Claude (small CSS task)
  - Status: open
  - Expected resolution: pre-Phase-4a-acceptance polish, or punt to a dedicated UX pass

- **Pine string-math for ORB range-end label is fragile** — `tv-pine/strategies/orb.pine` computes the range-end "HH:MM" label from `orb_session_start + orb_range_minutes` via `str.substring`/`str.tonumber`. Works for the default 08:30+15 case; produces visually wrong labels if a session crosses midnight or uses unusual range minutes. Not a functional bug — only the visual label is affected. (The earlier severe form of this bug — feeding the bad string to `time()` — was fixed 2026-05-10; what remains is just the label-display fragility.)
  - Who: VS Claude (defer)
  - Status: open
  - Expected resolution: pre-Phase-7 (commercial release) polish, or whenever we add non-standard session support

- **Enrich ORB breakout signals with body-ratio + close-position metrics** — the reference ES ORB strategy reviewed on 2026-05-10 computes (a) body as fraction of total range and (b) close position within the bar (top/middle/bottom third). Used there as a hard filter; for our coaching app these are valuable DATA for commentary to describe breakout quality ("strong breakout — full body, closed at top of range" vs "weak breakout — small body, closed mid-range"). Add to `src/strategies/orb.js` `computeOrbState` output, surface in the prompt's ORB context block. No filter — fire on every breakout, let Claude describe the quality.
  - Who: VS Claude (Phase 4a addendum or 4b)
  - Status: open
  - Expected resolution: small handoff doc; ~30 min of work plus a couple of test fixtures

- **Retest entry as a third ORB signal type** — the reference strategy enters not on the breakout itself but on a retest of the broken level (price pulls back to ORB high within tolerance, then closes above). Maps directly to "wait for another pullback into the zone" play in Jim's ChatGPT example. Currently we fire breakout + confirmation; adding retest would round out the pattern and match the discretionary trader's natural cadence (break → wait → re-enter on retest).
  - Who: VS Claude (Phase 4b candidate)
  - Status: open
  - Expected resolution: design handoff during Phase 4b; should reuse the breakout cooldown pattern

- **TVCM Base Levels role going forward — pre-session prep only?** Decided 2026-05-10 to keep the manual TVCM Base Levels indicator (Phase 2.5) supported but narrow its role to "pre-session conviction levels." After Phase 4b.2 ships the drawn-and-persisted workflow, Jim wants to live with both for a few sessions and then decide which workflow he actually uses. Possible outcomes: (a) keep both as-is, with TVCM Base Levels for pre-session prep and drawn-and-persisted for in-session levels; (b) deprecate TVCM Base Levels entirely if the drawn-and-persisted flow covers all use cases; (c) merge the two — make TVCM Base Levels a quick-edit UI for the same SQLite-backed tracked levels the drawn-and-persisted flow uses. Don't decide before 4b.2 ships and Jim has lived with it for a couple of sessions.
  - Who: Jim (decides), Cowork (proposes options)
  - Status: open
  - Expected resolution: 1-2 weeks after 4b.2 ships and is in real use

## Resolved

- **Pine layout drift detection** — `tools/generate-layout.js` parses `tv-pine/base-levels.pine` with a regex and emits the `BASE_V1_LAYOUT` array. `test/layout-drift.test.js` (5 assertions) compares the parsed layout against the hardcoded array in `src/tv-reader.js` and fails loudly if they drift. `npm run test:layout` added to package.json. Both `--check` flag and the test ran clean against the current 33-input BASE v1 layout. — Resolved 2026-05-10, VS Claude.

- **TVCM input access shape on TV Desktop** — How does `getStudyById(id)` expose Pine input values?
  - Resolved 2026-05-10: `study.properties()` is a function returning a TV reactive Property tree. Inputs live at `study.properties().inputs.state()` as a flat object keyed POSITIONALLY (`in_0`, `in_1`, ...) in Pine declaration order. Two TV-internal keys `__fast_calc` and `__profile` are stripped. The reader uses a hardcoded `BASE_V1_LAYOUT` array to map positions to protocol field names. Probes that landed this: `npm run tv:probe-tvcm` and `npm run tv:probe-properties`.
