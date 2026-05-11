// journal.js
// SQLite-backed event + trade journal. Captures every Claude commentary fire,
// every trade you log, and lets you ask Claude to evaluate trades after exit.

const Database = require("better-sqlite3");
const fs = require("fs");
const path = require("path");

const POST_TRADE_SYSTEM = `You are a futures trading coach evaluating a closed trade.
You will receive: the trade record (entry, exit, direction, reasoning) and the
chart context at entry plus what happened afterwards. Produce a JSON evaluation:

{
  "verdict": "good_trade" | "good_thesis_bad_execution" | "bad_thesis_lucky" | "bad_trade" | "neutral",
  "what_worked": string,
  "what_didnt": string,
  "timing_grade": "A" | "B" | "C" | "D" | "F",
  "best_alternative_action": string,
  "single_lesson": string,
  "confidence": number
}

Be specific. Reference prices and patterns. Output JSON only.`;

class Journal {
  constructor(dbPath, logger) {
    this.logger = logger || console;
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    this.db = new Database(dbPath);
    this.db.pragma("journal_mode = WAL");
    const schemaPath = path.join(__dirname, "schema.sql");
    const schema = fs.readFileSync(schemaPath, "utf8");
    this.db.exec(schema);

    // Idempotent additive migrations for older DBs that predate later columns.
    // Run AFTER the schema's CREATE TABLE IF NOT EXISTS so the table is
    // guaranteed to exist either way.
    const eventCols = this.db.prepare("PRAGMA table_info(events)").all().map((c) => c.name);
    if (!eventCols.includes("session_id")) {
      this.db.exec("ALTER TABLE events ADD COLUMN session_id INTEGER REFERENCES sessions(id) ON DELETE SET NULL");
    }
    // The index references session_id, so it must come after the column is
    // guaranteed to exist (either created above, or already present on a
    // fresh install). IF NOT EXISTS makes this safe to re-run.
    this.db.exec("CREATE INDEX IF NOT EXISTS idx_events_session ON events(session_id)");

    this._stmt = {
      insertEvent: this.db.prepare(`
        INSERT INTO events (ts, symbol, timeframe, bar_time, bar_open, bar_high, bar_low, bar_close, bar_volume,
                            pattern_tags, trend, ma, fire_reasons, zones_snapshot, commentary, replay_mode, session_id)
        VALUES (@ts, @symbol, @timeframe, @bar_time, @bar_open, @bar_high, @bar_low, @bar_close, @bar_volume,
                @pattern_tags, @trend, @ma, @fire_reasons, @zones_snapshot, @commentary, @replay_mode, @session_id)
      `),
      recentEvents: this.db.prepare(`SELECT * FROM events ORDER BY ts DESC LIMIT ?`),
      sessionStart: this.db.prepare(`INSERT INTO sessions (started_at, mode, symbol) VALUES (?, ?, ?)`),
      sessionEnd: this.db.prepare(`UPDATE sessions SET ended_at = ? WHERE id = ?`),
      sessionReopen: this.db.prepare(`UPDATE sessions SET ended_at = NULL WHERE id = ?`),
      sessionGet: this.db.prepare(`SELECT * FROM sessions WHERE id = ?`),
      sessionActive: this.db.prepare(`SELECT * FROM sessions WHERE ended_at IS NULL ORDER BY started_at DESC LIMIT 1`),
      sessionRecent: this.db.prepare(`SELECT * FROM sessions ORDER BY started_at DESC LIMIT ?`),
      sessionEventCount: this.db.prepare(`SELECT COUNT(*) AS n FROM events WHERE session_id = ?`),
      sessionBumpEvents: this.db.prepare(`UPDATE sessions SET events_count = events_count + 1 WHERE id = ?`),
      openTrade: this.db.prepare(`
        INSERT INTO trades (opened_at, mode, symbol, timeframe, direction, entry_price, stop_price, target_price,
                            size, reasoning, context_at_entry, linked_event_id)
        VALUES (@opened_at, @mode, @symbol, @timeframe, @direction, @entry_price, @stop_price, @target_price,
                @size, @reasoning, @context_at_entry, @linked_event_id)
      `),
      closeTrade: this.db.prepare(`
        UPDATE trades
           SET closed_at = @closed_at,
               exit_price = @exit_price,
               exit_reason = @exit_reason,
               pnl_points = @pnl_points,
               pnl_dollars = @pnl_dollars,
               context_at_exit = @context_at_exit
         WHERE id = @id
      `),
      saveEvaluation: this.db.prepare(`UPDATE trades SET evaluation = @evaluation WHERE id = @id`),
      getTrade: this.db.prepare(`SELECT * FROM trades WHERE id = ?`),
      openTrades: this.db.prepare(`SELECT * FROM trades WHERE closed_at IS NULL ORDER BY opened_at DESC`),
      recentTrades: this.db.prepare(`SELECT * FROM trades ORDER BY opened_at DESC LIMIT ?`),
    };
  }

  recordEvent(ctx, fire, commentary, sessionId = null) {
    const row = {
      ts: Date.now(),
      symbol: ctx.symbol,
      timeframe: String(ctx.timeframe),
      bar_time: ctx.closedBar.time,
      bar_open: ctx.closedBar.open,
      bar_high: ctx.closedBar.high,
      bar_low: ctx.closedBar.low,
      bar_close: ctx.closedBar.close,
      bar_volume: ctx.closedBar.volume,
      pattern_tags: JSON.stringify(ctx.classification.tags),
      trend: ctx.trend.trend,
      ma: ctx.ma,
      fire_reasons: JSON.stringify(fire.reasons),
      zones_snapshot: JSON.stringify(ctx.zones),
      commentary: JSON.stringify(commentary),
      replay_mode: ctx.replayMode ? 1 : 0,
      session_id: sessionId,
    };
    const info = this._stmt.insertEvent.run(row);
    if (sessionId != null) this._stmt.sessionBumpEvents.run(sessionId);
    return info.lastInsertRowid;
  }

  // ---- Session management ----
  startSession({ mode, symbol }) {
    const info = this._stmt.sessionStart.run(Date.now(), mode || "paper", symbol || null);
    return this.getSession(info.lastInsertRowid);
  }
  endSession(id) {
    if (!id) return null;
    this._stmt.sessionEnd.run(Date.now(), id);
    return this.getSession(id);
  }
  reopenSession(id) {
    if (!id) return null;
    this._stmt.sessionReopen.run(id);
    return this.getSession(id);
  }
  getSession(id) {
    if (!id) return null;
    return this._stmt.sessionGet.get(id) || null;
  }
  getActiveSession() {
    return this._stmt.sessionActive.get() || null;
  }
  recentSessions(limit = 10) {
    return this._stmt.sessionRecent.all(limit);
  }

  recentEvents(limit = 50) {
    return this._stmt.recentEvents.all(limit).map(this._hydrateEvent);
  }

  openTrade({ mode, symbol, timeframe, direction, entry_price, stop_price, target_price, size, reasoning, context, linkedEventId }) {
    const info = this._stmt.openTrade.run({
      opened_at: Date.now(),
      mode, symbol, timeframe: String(timeframe), direction,
      entry_price, stop_price, target_price, size,
      reasoning,
      context_at_entry: JSON.stringify(context || null),
      linked_event_id: linkedEventId || null,
    });
    return info.lastInsertRowid;
  }

  closeTrade(id, { exit_price, exit_reason, context, tickValue = 1 }) {
    const t = this._stmt.getTrade.get(id);
    if (!t) throw new Error(`No trade ${id}`);
    const dir = t.direction === "long" ? 1 : -1;
    const pnl_points = (exit_price - t.entry_price) * dir;
    const pnl_dollars = pnl_points * (tickValue * 4); // assume 1 point = 4 ticks; override in caller for precision
    this._stmt.closeTrade.run({
      id, closed_at: Date.now(), exit_price, exit_reason,
      pnl_points, pnl_dollars,
      context_at_exit: JSON.stringify(context || null),
    });
    return { id, pnl_points, pnl_dollars };
  }

  async evaluateTrade(id, anthropicClient, model = "claude-sonnet-4-6") {
    const t = this._stmt.getTrade.get(id);
    if (!t) throw new Error(`No trade ${id}`);
    if (!t.closed_at) throw new Error(`Trade ${id} is still open`);
    const userMsg = `Trade record:
${JSON.stringify({
  symbol: t.symbol, timeframe: t.timeframe, direction: t.direction,
  entry_price: t.entry_price, exit_price: t.exit_price,
  stop_price: t.stop_price, target_price: t.target_price,
  size: t.size, reasoning: t.reasoning, exit_reason: t.exit_reason,
  pnl_points: t.pnl_points, pnl_dollars: t.pnl_dollars,
  duration_ms: t.closed_at - t.opened_at,
}, null, 2)}

Context at entry:
${t.context_at_entry || "{}"}

Context at exit:
${t.context_at_exit || "{}"}
`;
    const res = await anthropicClient.messages.create({
      model, max_tokens: 600, system: POST_TRADE_SYSTEM,
      messages: [{ role: "user", content: userMsg }],
    });
    const text = res.content?.[0]?.text || "";
    const m = text.match(/\{[\s\S]*\}/);
    let evalJson = null;
    if (m) { try { evalJson = JSON.parse(m[0]); } catch {} }
    if (!evalJson) evalJson = { verdict: "neutral", what_worked: "", what_didnt: "", timing_grade: "C", best_alternative_action: "", single_lesson: text, confidence: 0 };
    this._stmt.saveEvaluation.run({ id, evaluation: JSON.stringify(evalJson) });
    return evalJson;
  }

  openTrades() { return this._stmt.openTrades.all().map(this._hydrateTrade); }
  recentTrades(limit = 25) { return this._stmt.recentTrades.all(limit).map(this._hydrateTrade); }

  _hydrateEvent(r) {
    return {
      ...r,
      pattern_tags: safeParse(r.pattern_tags, []),
      fire_reasons: safeParse(r.fire_reasons, []),
      zones_snapshot: safeParse(r.zones_snapshot, []),
      commentary: safeParse(r.commentary, {}),
    };
  }
  _hydrateTrade(r) {
    return {
      ...r,
      context_at_entry: safeParse(r.context_at_entry, null),
      context_at_exit: safeParse(r.context_at_exit, null),
      evaluation: safeParse(r.evaluation, null),
    };
  }

  close() { try { this.db.close(); } catch (_) {} }
}

function safeParse(s, fallback) {
  if (s == null) return fallback;
  try { return JSON.parse(s); } catch { return fallback; }
}

module.exports = { Journal, POST_TRADE_SYSTEM };
