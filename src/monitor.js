// monitor.js
// Orchestrator. Polls the TV reader, builds context, runs the actionability
// filter, calls the commentary engine when something fires, and broadcasts
// each event to subscribed listeners (the Electron UI, log file, journal).

// Load .env when run directly (CLI mode). When loaded by Electron, main.js has
// already loaded it; this is idempotent.
require("dotenv").config({ path: require("path").join(__dirname, "..", ".env") });

const EventEmitter = require("events");
const { createReader } = require("./tv-reader");
const { buildContext } = require("./context");
const { ActionabilityFilter } = require("./filter");
const { CommentaryEngine } = require("./commentary");

class Monitor extends EventEmitter {
  constructor(config, journal, logger) {
    super();
    this.config = config;
    this.journal = journal;
    this.logger = logger || console;
    this.reader = createReader(config, logger);
    this.filter = new ActionabilityFilter(config.filter);
    this.commentary = new CommentaryEngine(config.anthropic, logger);
    this._running = false;
    this._timer = null;
    this._lastSnapshot = null;

    // Session lifecycle. `currentSession` is the running session; `pausedSession`
    // is the most recently stopped one and is the only thing Resume can target.
    // The moment a *new* session starts, `pausedSession` is cleared.
    this.currentSession = null;
    this.pausedSession = null;
  }

  // ---- Session API ----------------------------------------------------------

  sessionState() {
    if (this.currentSession) return "running";
    if (this.pausedSession) return "paused";
    return "idle";
  }

  sessionInfo() {
    return {
      state: this.sessionState(),
      current: this.currentSession,
      paused: this.pausedSession,
    };
  }

  async startSession({ mode, symbol } = {}) {
    if (this.currentSession) return this.sessionInfo();
    const sym = symbol || this._lastSnapshot?.symbol || null;
    this.currentSession = this.journal.startSession({
      mode: mode || this.config.session.mode,
      symbol: sym,
    });
    this.pausedSession = null;       // a fresh start invalidates any prior pause
    this.filter.reset && this.filter.reset();
    this.reader.resetCloseTracker && this.reader.resetCloseTracker();
    try {
      await this.start();
    } catch (err) {
      // If the engine fails to start, clean up the session record so we don't
      // leave a phantom row that can never be ended.
      this.journal.endSession(this.currentSession.id);
      this.currentSession = null;
      throw err;
    }
    this.emit("session", this.sessionInfo());
    return this.sessionInfo();
  }

  async stopSession() {
    if (!this.currentSession) return this.sessionInfo();
    this.journal.endSession(this.currentSession.id);
    this.pausedSession = this.journal.getSession(this.currentSession.id);
    this.currentSession = null;
    await this.stop();
    this.emit("session", this.sessionInfo());
    return this.sessionInfo();
  }

  async resumeSession() {
    if (this.currentSession) return this.sessionInfo();
    if (!this.pausedSession) throw new Error("no session to resume");
    this.journal.reopenSession(this.pausedSession.id);
    this.currentSession = this.journal.getSession(this.pausedSession.id);
    this.pausedSession = null;
    await this.start();
    this.emit("session", this.sessionInfo());
    return this.sessionInfo();
  }

  // Called by main.js on app quit to make sure we don't orphan a session row.
  async finalizeOnQuit() {
    if (this.currentSession) {
      this.journal.endSession(this.currentSession.id);
      this.currentSession = null;
    }
    await this.stop();
  }

  async start() {
    if (this._running) return;
    try {
      await this.reader.connect();
    } catch (err) {
      this.logger.error(`[monitor] reader connect failed: ${err.message}`);
      this.emit("status", { connected: false, error: err.message });
      throw err;
    }
    this._running = true;
    this.emit("status", { connected: true });
    this._tick();
  }

  async stop() {
    this._running = false;
    if (this._timer) { clearTimeout(this._timer); this._timer = null; }
    await this.reader.disconnect();
    this.emit("status", { connected: false });
  }

  async _tick() {
    if (!this._running) return;
    const intervalMs = this.config.tv.pollIntervalMs || 1000;
    try {
      const snap = await this.reader.readSnapshot({ barCount: 200 });
      this._lastSnapshot = snap;
      this.emit("snapshot", snap);

      if (this.reader.hasNewClose(snap)) {
        const ctx = buildContext(snap, { tickSize: 0.25, maPeriod: 20 });
        if (ctx) {
          this.emit("close", ctx);
          const fire = this.filter.evaluate(ctx);
          if (fire.fire) {
            this.emit("firing", { ctx, fire });
            // Capture sessionId BEFORE the LLM await so a Stop pressed mid-call
            // doesn't strand the resulting row with a null session_id.
            const sessionId = this.currentSession ? this.currentSession.id : null;
            const commentary = await this.commentary.analyze(ctx, fire.reasons);
            this.filter.noteFired(ctx, fire.reasons);
            const eventId = this.journal.recordEvent(ctx, fire, commentary, sessionId);
            const event = { id: eventId, ts: Date.now(), ctx, fire, commentary, sessionId };
            this.emit("event", event);
          } else {
            this.emit("skipped", { ctx, fire });
          }
        }
      }
    } catch (err) {
      this.logger.error(`[monitor] tick error: ${err.message}`);
      this.emit("error", err);
    } finally {
      if (this._running) this._timer = setTimeout(() => this._tick(), intervalMs);
    }
  }

  // Trade journaling proxies, exposed so the UI can call directly.
  openTrade(args) {
    const id = this.journal.openTrade({
      mode: this.config.session.mode,
      symbol: this._lastSnapshot?.symbol || args.symbol,
      timeframe: this._lastSnapshot?.timeframe || args.timeframe,
      ...args,
    });
    this.emit("trade-opened", { id, ...args });
    return id;
  }
  closeTrade(id, args) {
    const out = this.journal.closeTrade(id, { tickValue: this.config.session.tickValue, ...args });
    this.emit("trade-closed", out);
    return out;
  }
  async evaluateTrade(id) {
    if (!this.commentary.client) throw new Error("Anthropic client not configured");
    const evaluation = await this.journal.evaluateTrade(id, this.commentary.client, this.config.anthropic.model);
    this.emit("trade-evaluated", { id, evaluation });
    return evaluation;
  }
}

module.exports = { Monitor };

// CLI mode (for development without Electron).
if (require.main === module) {
  const fs = require("fs");
  const path = require("path");
  const { Journal } = require("./journal");

  const cfgPath = process.argv[2] || path.join(__dirname, "..", "config", "config.json");
  const cfgExample = path.join(__dirname, "..", "config", "config.example.json");
  const cfg = JSON.parse(fs.readFileSync(fs.existsSync(cfgPath) ? cfgPath : cfgExample, "utf8"));
  const journal = new Journal(path.join(__dirname, "..", "data", "journal.db"));
  const m = new Monitor(cfg, journal);

  m.on("event", (e) => {
    console.log("\n---- EVENT ----");
    console.log(`${new Date(e.ts).toLocaleTimeString()} ${e.ctx.symbol} ${e.ctx.timeframe}m close=${e.ctx.closedBar.close}`);
    console.log("Headline:", e.commentary.headline);
    console.log("Verdict:", e.commentary.setup_verdict);
    console.log("Now:", e.commentary.what_now);
    console.log("Not:", e.commentary.what_not);
    if (e.commentary.next_trigger) console.log("Next:", e.commentary.next_trigger);
  });
  m.on("error", (err) => console.error("[err]", err.message));
  m.start().catch((e) => { console.error(e); process.exit(1); });

  process.on("SIGINT", async () => { await m.stop(); journal.close(); process.exit(0); });
}
