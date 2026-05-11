-- schema.sql
-- SQLite schema for the trade journal + event log.
-- Applied by journal.js on startup; safe to re-run (uses IF NOT EXISTS).

PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

-- One row per Claude commentary fire.
CREATE TABLE IF NOT EXISTS events (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  ts              INTEGER NOT NULL,           -- epoch ms when emitted
  symbol          TEXT NOT NULL,
  timeframe       TEXT NOT NULL,
  bar_time        INTEGER NOT NULL,           -- epoch s of closed bar
  bar_open        REAL NOT NULL,
  bar_high        REAL NOT NULL,
  bar_low         REAL NOT NULL,
  bar_close       REAL NOT NULL,
  bar_volume      REAL,
  pattern_tags    TEXT NOT NULL,              -- JSON array
  trend           TEXT,
  ma              REAL,
  fire_reasons    TEXT NOT NULL,              -- JSON
  zones_snapshot  TEXT,                       -- JSON
  commentary      TEXT NOT NULL,              -- JSON, the structured commentary
  replay_mode     INTEGER NOT NULL DEFAULT 0
  -- session_id is added by an idempotent migration in journal.js so that
  -- pre-existing databases (created before Phase 1.5) get the column too.
);

CREATE INDEX IF NOT EXISTS idx_events_symbol_ts ON events(symbol, ts);

-- One row per trade taken (live or paper).
CREATE TABLE IF NOT EXISTS trades (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  opened_at       INTEGER NOT NULL,           -- epoch ms
  closed_at       INTEGER,
  mode            TEXT NOT NULL CHECK(mode IN ('live','paper','replay')),
  symbol          TEXT NOT NULL,
  timeframe       TEXT NOT NULL,
  direction       TEXT NOT NULL CHECK(direction IN ('long','short')),
  entry_price     REAL NOT NULL,
  exit_price      REAL,
  stop_price      REAL,
  target_price    REAL,
  size            REAL,                       -- contracts
  reasoning       TEXT,                       -- user's stated thesis at entry
  context_at_entry TEXT,                      -- JSON snapshot
  context_at_exit  TEXT,                      -- JSON snapshot
  exit_reason     TEXT,                       -- 'stop','target','manual','time'
  pnl_points      REAL,
  pnl_dollars     REAL,
  evaluation      TEXT,                       -- JSON post-trade eval from Claude
  linked_event_id INTEGER,                    -- the commentary that prompted the trade
  FOREIGN KEY(linked_event_id) REFERENCES events(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_trades_symbol_opened ON trades(symbol, opened_at);
CREATE INDEX IF NOT EXISTS idx_trades_mode_opened ON trades(mode, opened_at);

-- Per-session aggregate (filled in at session close).
CREATE TABLE IF NOT EXISTS sessions (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  started_at      INTEGER NOT NULL,
  ended_at        INTEGER,
  mode            TEXT NOT NULL,
  symbol          TEXT,
  events_count    INTEGER NOT NULL DEFAULT 0,
  trades_count    INTEGER NOT NULL DEFAULT 0,
  net_pnl_dollars REAL,
  notes           TEXT
);
