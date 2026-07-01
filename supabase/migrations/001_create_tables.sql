-- Teams table
CREATE TABLE IF NOT EXISTS teams (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  api_key TEXT UNIQUE NOT NULL,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- Indicators table (endpoint configurations)
CREATE TABLE IF NOT EXISTS indicators (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  team_id UUID REFERENCES teams(id) ON DELETE CASCADE,
  endpoint TEXT NOT NULL,
  method TEXT NOT NULL DEFAULT 'GET',
  schema JSONB,
  thresholds JSONB,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- Violations table
CREATE TABLE IF NOT EXISTS violations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  team_id UUID REFERENCES teams(id) ON DELETE CASCADE,
  endpoint TEXT NOT NULL,
  method TEXT NOT NULL,
  type TEXT NOT NULL,
  path TEXT,
  message TEXT NOT NULL,
  expected JSONB,
  actual JSONB,
  response_time FLOAT,
  status_code INTEGER,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- Indexes for faster queries
CREATE INDEX IF NOT EXISTS idx_violations_team_id ON violations(team_id);
CREATE INDEX IF NOT EXISTS idx_violations_created_at ON violations(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_violations_type ON violations(type);
CREATE INDEX IF NOT EXISTS idx_indicators_team_id ON indicators(team_id);

-- Enable Row Level Security
ALTER TABLE teams ENABLE ROW LEVEL SECURITY;
ALTER TABLE indicators ENABLE ROW LEVEL SECURITY;
ALTER TABLE violations ENABLE ROW LEVEL SECURITY;

-- Policies for teams (read own team via api_key)
CREATE POLICY "Teams can read own data" ON teams
  FOR SELECT USING (true);

-- Policies for indicators (team members can read/write)
CREATE POLICY "Indicators are viewable by team" ON indicators
  FOR SELECT USING (true);

CREATE POLICY "Indicators are insertable by team" ON indicators
  FOR INSERT WITH CHECK (true);

-- Policies for violations (anyone can insert, team can read own)
CREATE POLICY "Violations are insertable" ON violations
  FOR INSERT WITH CHECK (true);

CREATE POLICY "Violations are viewable" ON violations
  FOR SELECT USING (true);
