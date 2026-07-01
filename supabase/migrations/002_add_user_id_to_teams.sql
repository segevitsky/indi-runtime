-- Add user_id column to teams table for linking to Supabase Auth users
ALTER TABLE teams ADD COLUMN IF NOT EXISTS user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE;

-- Create index for faster lookups
CREATE INDEX IF NOT EXISTS idx_teams_user_id ON teams(user_id);

-- Update RLS policy for teams to allow users to see their own team
DROP POLICY IF EXISTS "Teams can read own data" ON teams;
CREATE POLICY "Users can read own team" ON teams
  FOR SELECT USING (auth.uid() = user_id);

CREATE POLICY "Users can insert own team" ON teams
  FOR INSERT WITH CHECK (auth.uid() = user_id);

CREATE POLICY "Users can update own team" ON teams
  FOR UPDATE USING (auth.uid() = user_id);

-- Update violations policy to allow users to see their team's violations
DROP POLICY IF EXISTS "Violations are viewable" ON violations;
CREATE POLICY "Users can view team violations" ON violations
  FOR SELECT USING (
    team_id IN (SELECT id FROM teams WHERE user_id = auth.uid())
    OR team_id IS NULL
  );

-- Update indicators policy
DROP POLICY IF EXISTS "Indicators are viewable by team" ON indicators;
CREATE POLICY "Users can view team indicators" ON indicators
  FOR SELECT USING (
    team_id IN (SELECT id FROM teams WHERE user_id = auth.uid())
  );

DROP POLICY IF EXISTS "Indicators are insertable by team" ON indicators;
CREATE POLICY "Users can insert team indicators" ON indicators
  FOR INSERT WITH CHECK (
    team_id IN (SELECT id FROM teams WHERE user_id = auth.uid())
  );
