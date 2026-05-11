---
name: Phase status
description: Current phase completion status and what's next
type: project
---

Phase 4a (ORB strategy) signed off live on 2026-05-10 — journal event 15 ("ORB long unconfirmed, congestion zone rejecting") proved the full pipeline. Six live bugs fixed during acceptance (3 Pine bugs, token budget, parser robustness). ROADMAP + CLAUDE.md updated by Cowork.

**Why:** Lesson logged — Pine indicators MUST be smoke-tested on a live TV chart before any sprint claims done. JS unit tests cannot catch Pine-runtime bugs.

**How to apply:** Before marking any Pine work done, run it on a live chart and confirm the visual renders and `npm run tv:dump` shows the correct inputs.

Phase 4b (level-suggestion + drawing persistence loop) is next. Design handoff from Cowork incoming. Goals: app suggests "consider marking a horizontal line at X" → Jim draws it → app persists to SQLite as tracked level → level participates in future commentary across sessions.

Open questions tracked in `docs/open-questions.md`: CSS polish for steps/bottom-line fields, body-ratio enrichment in commentary, retest entry signal, Pine string-math fragility in orb.pine range-end visual.

Test baseline heading into 4b: 35/35 (patterns 12/12, layout-drift 10/10, orb 13/13).
