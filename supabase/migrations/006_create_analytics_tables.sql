-- Phase B: Analytics (insights) tables for the indi-runtime SDK.
-- The SDK flushes bounded, values-free snapshots here from the browser using the
-- publishable anon key, so the RLS model mirrors `violations`: anyone may INSERT,
-- a team's own user may SELECT.
--
-- NOTE ON TIMESTAMPS: window_start/window_end/started_at/ended_at are stored as
-- BIGINT epoch-milliseconds because the SDK sends raw Date.now() numbers. Convert in
-- the dashboard with to_timestamp(col / 1000.0).

-- ---------------------------------------------------------------------------
-- Endpoint stats: one row per endpoint per flush window.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS endpoint_stats (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  team_id UUID REFERENCES teams(id) ON DELETE CASCADE,
  endpoint TEXT NOT NULL,            -- templated, e.g. /api/users/:id
  method TEXT NOT NULL,
  window_start BIGINT NOT NULL,      -- epoch ms
  window_end BIGINT NOT NULL,        -- epoch ms
  call_count BIGINT NOT NULL DEFAULT 0,
  status_2xx BIGINT NOT NULL DEFAULT 0,
  status_3xx BIGINT NOT NULL DEFAULT 0,
  status_4xx BIGINT NOT NULL DEFAULT 0,
  status_5xx BIGINT NOT NULL DEFAULT 0,
  status_other BIGINT NOT NULL DEFAULT 0,
  latency_buckets JSONB NOT NULL,    -- fixed-bucket histogram counts
  latency_sum DOUBLE PRECISION NOT NULL DEFAULT 0,
  latency_max DOUBLE PRECISION NOT NULL DEFAULT 0,
  duplicate_count BIGINT NOT NULL DEFAULT 0,
  field_presence JSONB,              -- { field: { presence, types, requirement } } | null
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_endpoint_stats_team_window
  ON endpoint_stats(team_id, window_start DESC);
CREATE INDEX IF NOT EXISTS idx_endpoint_stats_endpoint
  ON endpoint_stats(team_id, endpoint, method);

-- ---------------------------------------------------------------------------
-- Session traces: one row per flush of a session's ordered API-call trace.
-- The server merges rows by session_id when mining journeys/funnels.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS session_traces (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  team_id UUID REFERENCES teams(id) ON DELETE CASCADE,
  session_id TEXT NOT NULL,          -- opaque, random; never user-derived
  started_at BIGINT NOT NULL,        -- epoch ms
  ended_at BIGINT NOT NULL,          -- epoch ms
  events JSONB NOT NULL,             -- [{ step, method, status, tOffsetMs, durMs }]
  flow_tags JSONB,                   -- [{ name, matched, converted }]
  status_summary JSONB,              -- { '2xx': n, '5xx': n, ... }
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_session_traces_team_started
  ON session_traces(team_id, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_session_traces_session
  ON session_traces(team_id, session_id);

-- ---------------------------------------------------------------------------
-- Row Level Security (mirrors the violations table model).
-- ---------------------------------------------------------------------------
ALTER TABLE endpoint_stats ENABLE ROW LEVEL SECURITY;
ALTER TABLE session_traces ENABLE ROW LEVEL SECURITY;

-- Inserts from the SDK (anon key) are allowed.
CREATE POLICY "Endpoint stats are insertable" ON endpoint_stats
  FOR INSERT WITH CHECK (true);
CREATE POLICY "Session traces are insertable" ON session_traces
  FOR INSERT WITH CHECK (true);

-- A team's authenticated user can read their own rows.
CREATE POLICY "Users can view team endpoint stats" ON endpoint_stats
  FOR SELECT USING (
    team_id IN (SELECT id FROM teams WHERE user_id = auth.uid())
    OR team_id IS NULL
  );
CREATE POLICY "Users can view team session traces" ON session_traces
  FOR SELECT USING (
    team_id IN (SELECT id FROM teams WHERE user_id = auth.uid())
    OR team_id IS NULL
  );
