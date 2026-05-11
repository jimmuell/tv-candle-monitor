// commentary.js
// Calls the Anthropic API to turn a structured chart context into the kind of
// trader-style breakdown the user wants:
//   - objective state of the chart
//   - setup verdict (was/is this a valid trade)
//   - where the entry WAS, what to do NOW, what NOT to do
//   - key lesson
//
// Returns a structured object so the UI can render consistently and so the
// journal can store typed fields.

const Anthropic = require("@anthropic-ai/sdk").default || require("@anthropic-ai/sdk");

const SYSTEM_PROMPT = `You are an experienced futures price-action trader and coach.
You are reviewing a freshly-closed candle on a futures chart in real time. Your
job is to give the trader a short, decisive read on what just happened and what
to do about it. Use the same structure every time so they can scan it fast.

Format your response as STRICT JSON matching this schema:
{
  "headline": string,                 // one short line, <= 90 chars, suitable for a notification
  "objective": string,                // 2-4 short bullet sentences describing what the chart shows now
  "steps_what_happened": string[],    // 2-4 numbered steps walking through the price action in order
  "setup_verdict": "valid_long" | "valid_short" | "valid_long_was" | "valid_short_was" | "no_trade" | "wait",
  "entry_was": string | null,         // where the actual entry was (price + reason), null if no setup
  "what_now": string,                 // what to do at this moment
  "what_not": string,                 // what NOT to do
  "next_trigger": string | null,      // condition that would make a fresh trade valid
  "key_lesson": string | null,        // optional one-liner takeaway
  "bottom_line": string,              // 1-3 sentences: what happened, where we are now, what to watch next
  "trade_plan": {                     // concrete plan when a live setup exists; null otherwise
    "direction": "long" | "short" | "none",
    "entry": number | null,           // exact price to enter
    "stop": number | null,            // stop-loss price
    "target": number | null,          // first target price
    "rr": number | null,              // reward-to-risk ratio (|target-entry| / |entry-stop|)
    "confidence": "low" | "medium" | "high",
    "rationale": string | null        // one-line "why this is the play"
  } | null,
  "key_levels_to_watch": [            // prices to monitor when no live setup; optional alongside trade_plan
    {
      "label": string,                // e.g. "ORB H", "Major support", "Congestion top"
      "price": number,                // single price or zone midpoint
      "color": "green" | "red" | "yellow" | "blue" | "gray",
      "action": string                // e.g. "long on hold", "short on rejection", "wait for break"
    }
  ] | null,
  "confidence": number                // 0-1, your confidence in the read
}

RULES:
- Be honest. If the move already played out, say the trade WAS there but is
  late now. Use the *_was variants of setup_verdict for that case.
- Anchor every claim in the data given. Refer to the trader's drawn zones by
  the price band (e.g., "7358-60 zone").
- Never recommend chasing into the middle of a move.
- Never recommend a real-money action; you are coaching, not executing.
- Keep "objective" factual; keep "what_now" / "what_not" decisive.
- "steps_what_happened" should read like a play-by-play: each step one short sentence in plain English, e.g. ["Price opened at 4510 and tested the ORB high.", "Bar closed above 4510.25 with momentum.", "Volume was above average on the break."]. 2-4 steps; no step should repeat another.
- "bottom_line" is a 1-3 sentence executive summary: what the trade/moment was, where we stand now, the single most important thing to watch. Think of it as what you would say to the trader in the hallway: direct, no fluff.
- "trade_plan": populate with concrete entry/stop/target for setup_verdict "valid_long" or "valid_short". Use null for "was" verdicts (trade already passed) and "wait"/"no_trade".
- "key_levels_to_watch": populate with 2-4 actionable prices for "wait", "no_trade", or "*_was" verdicts. Each row gets a color (green = support/long, red = resistance/short, yellow = neutral/watch, blue = ORB or key structure, gray = low-priority) and a short explicit action phrase.
- IMPORTANT: Always populate at least ONE of "trade_plan" or "key_levels_to_watch". Never both null. If trade_plan is non-null, key_levels_to_watch is optional. If setup_verdict is "wait" or "no_trade", key_levels_to_watch is required (2-4 entries minimum).
- Output JSON only. No prose around it.`;

function buildUserMessage(ctx) {
  // Compress recent action.
  const recent = ctx.recent.map(c => `${c.time} O:${c.open} H:${c.high} L:${c.low} C:${c.close}`).join("\n");

  const zonesLines = ctx.zones.map(zs => {
    const z = zs.zone;
    const range = z.kind === "level" ? `level @ ${z.price}` : `${z.lo}-${z.hi}`;
    return `- ${z.label} (${z.kind} ${range}) interaction=${zs.interaction} dist=${zs.distanceTicks.toFixed(1)} ticks`;
  }).join("\n") || "(none)";

  const tags = ctx.classification.tags.join(", ") || "(none)";
  const ma = ctx.ma != null ? ctx.ma.toFixed(2) : "n/a";
  const closed = ctx.closedBar;
  const trendStr = `${ctx.trend.trend} (${ctx.trend.reason})`;
  const maEv = (ctx.maEvents || []).map(e => e.type).join(", ") || "(none)";

  let orbSection = "";
  if (ctx.orbState) {
    const orb = ctx.orbState;
    const orbLines = [`ORB phase: ${orb.phase}`];
    if (orb.range) {
      orbLines.push(`ORB range: high=${orb.range.high}  low=${orb.range.low}`);
    }
    if (ctx.orbSignal) {
      const s = ctx.orbSignal;
      orbLines.push(
        `ORB signal: direction=${s.direction}  isConfirmation=${s.isConfirmation}` +
        `  close=${s.closePrice}  entry=${s.entry}  stop=${s.stop}  target=${s.target || "n/a"}`
      );
      orbLines.push(`ORB reason: ${s.reason}`);
    }
    orbSection = `\nORB (Opening Range Breakout) context:\n${orbLines.map(l => "  " + l).join("\n")}\n`;
  }

  return `Symbol: ${ctx.symbol}  Timeframe: ${ctx.timeframe}m  Mode: ${ctx.replayMode ? "REPLAY" : "LIVE"}

Just-closed candle:
  time=${closed.time}  O=${closed.open}  H=${closed.high}  L=${closed.low}  C=${closed.close}  vol=${closed.volume}
  pattern tags: ${tags}

Trend: ${trendStr}
Moving average (close): ${ma}
MA events on this close: ${maEv}
${orbSection}
Trader's drawn zones / levels:
${zonesLines}

Recent 10 closed bars (oldest first):
${recent}
`;
}

class CommentaryEngine {
  constructor(anthropicConfig, logger) {
    this.cfg = anthropicConfig;
    this.logger = logger || console;
    const apiKey = process.env[anthropicConfig.apiKeyEnv || "ANTHROPIC_API_KEY"];
    if (!apiKey) {
      this.logger.warn(`[commentary] no API key in env ${anthropicConfig.apiKeyEnv}; commentary will be stubbed`);
      this.client = null;
    } else {
      this.client = new Anthropic({ apiKey });
    }
  }

  async analyze(ctx, reasons) {
    if (!this.cfg.enabled) return this._stub(ctx, reasons, "disabled in config");
    if (!this.client) return this._stub(ctx, reasons, "no API key");

    const userMsg = buildUserMessage(ctx) + `\nFire reasons: ${JSON.stringify(reasons)}`;
    try {
      const res = await this.client.messages.create({
        model: this.cfg.model || "claude-sonnet-4-6",
        // Bumped from 700 in Phase 4a — the new steps_what_happened (array of
        // 2-4 items) + bottom_line fields add ~200 tokens to typical responses,
        // and longer setups can run another 300+. 700 was truncating mid-string,
        // producing JSON without a closing brace and breaking _extractJson.
        max_tokens: this.cfg.maxOutputTokens || 2500,
        system: SYSTEM_PROMPT,
        messages: [{ role: "user", content: userMsg }],
      });
      const text = res.content?.[0]?.text || "";
      const json = this._extractJson(text);
      if (!json) {
        // Log a generous sample so we can diagnose without UI access. Most
        // failure modes (smart quotes, unescaped chars, malformed structure)
        // are visible in the first ~600 chars.
        const sample = text.length > 600 ? text.slice(0, 600) + "…[truncated, full length " + text.length + "]" : text;
        this.logger.warn(`[commentary] JSON parse failed; raw text follows ▼\n${sample}\n▲ end raw text`);
        return { headline: "Model output unparseable", objective: text, setup_verdict: "wait", entry_was: null, what_now: "", what_not: "", steps_what_happened: [], bottom_line: null, next_trigger: null, key_lesson: null, trade_plan: null, key_levels_to_watch: null, confidence: 0 };
      }
      return json;
    } catch (err) {
      this.logger.error(`[commentary] API call failed: ${err.message}`);
      return this._stub(ctx, reasons, `api-error: ${err.message}`);
    }
  }

  // Robustly extract a JSON object from a Claude text response.
  // Handles four patterns and a sanitize-then-retry pass:
  //   1. Raw JSON: { ... }
  //   2. Markdown-fenced JSON: ```json\n{ ... }\n``` (or just ```\n{ ... }\n```)
  //   3. Greedy outermost { ... } match (strips prose preamble/postamble)
  //   4. Fence-with-no-close-fence (truncated trailing prose)
  //   5. Sanitized retry of each candidate — replaces curly quotes with
  //      straight quotes, which are the single most common parse failure when
  //      Claude generates prose-heavy content with quoted phrases.
  _extractJson(text) {
    if (!text) return null;

    const candidates = [];
    candidates.push(text.trim());

    const fenceMatch = text.match(/```(?:json)?\s*([\s\S]*?)\s*```/);
    if (fenceMatch) candidates.push(fenceMatch[1].trim());

    const braceMatch = text.match(/\{[\s\S]*\}/);
    if (braceMatch) candidates.push(braceMatch[0]);

    const fenceOpenOnly = text.match(/```(?:json)?\s*(\{[\s\S]*\})/);
    if (fenceOpenOnly) candidates.push(fenceOpenOnly[1]);

    // Try each candidate raw, then sanitized.
    const sanitize = (s) => s
      .replace(/[“”]/g, '"')   // " "  → "
      .replace(/[‘’]/g, "'")   // ' '  → '
      .replace(/[–—]/g, "-");  // – —  → -

    for (const c of candidates) {
      try { return JSON.parse(c); } catch (_) { /* retry sanitized */ }
      try { return JSON.parse(sanitize(c)); } catch (_) { /* try next candidate */ }
    }
    return null;
  }

  _stub(ctx, reasons, why) {
    const tags = ctx.classification.tags.slice(0, 4).join(", ");
    const headline = `${ctx.symbol} ${ctx.timeframe}m close @ ${ctx.closedBar.close} — ${tags || "no pattern"}`;

    // Derive key_levels_to_watch from the zones in context so the renderer
    // can be tested without a live API call.
    const curPrice = ctx.closedBar.close;
    const keyLevels = (ctx.zones || []).slice(0, 4).map(zs => {
      const z = zs.zone;
      const price = z.kind === "level" ? z.price : ((z.lo + z.hi) / 2);
      const isAbove = price > curPrice;
      return {
        label: z.label || z.kind,
        price: Number(Number(price).toFixed(2)),
        color: isAbove ? "red" : "green",
        action: isAbove ? "short on rejection" : "long on hold",
      };
    });
    if (keyLevels.length === 0) {
      keyLevels.push({ label: "Prior close", price: curPrice, color: "gray", action: "watch" });
    }

    return {
      headline,
      objective: `Stubbed analysis (${why}). Trend: ${ctx.trend.trend}. Tags: ${tags}.`,
      steps_what_happened: [],
      setup_verdict: "wait",
      entry_was: null,
      what_now: "Wait for live commentary to enable.",
      what_not: "Don't trade off a stubbed read.",
      next_trigger: null,
      key_lesson: null,
      bottom_line: `${ctx.symbol} at ${ctx.closedBar.close}. Commentary stubbed — ${why}.`,
      trade_plan: null,
      key_levels_to_watch: keyLevels,
      confidence: 0,
    };
  }
}

module.exports = { CommentaryEngine, SYSTEM_PROMPT, buildUserMessage };
