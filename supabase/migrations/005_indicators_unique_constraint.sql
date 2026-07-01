-- Add unique constraint on indicators so watch() can upsert without duplicates
ALTER TABLE indicators
  ADD CONSTRAINT indicators_team_endpoint_method_unique
  UNIQUE (team_id, endpoint, method);

-- Allow the runtime SDK (using anon key) to insert/update indicators
DROP POLICY IF EXISTS "Users can insert team indicators" ON indicators;
CREATE POLICY "Indicators are insertable" ON indicators
  FOR INSERT WITH CHECK (true);

CREATE POLICY "Indicators are updatable" ON indicators
  FOR UPDATE USING (true);
