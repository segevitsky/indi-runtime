-- Phase 3.6: Email Notification Backend (Resend + pg_cron + pg_net)

-- 1. Add last_notified_at column to notification_settings
ALTER TABLE notification_settings
  ADD COLUMN IF NOT EXISTS last_notified_at TIMESTAMPTZ;

-- 2. Create the process_notifications function
CREATE OR REPLACE FUNCTION process_notifications()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  rec RECORD;
  interval_val INTERVAL;
  violation_count INT;
  email_body TEXT;
  email_subject TEXT;
BEGIN
  FOR rec IN
    SELECT ns.*, t.name AS team_name
    FROM notification_settings ns
    JOIN teams t ON t.id = ns.team_id
    WHERE ns.enabled = true
  LOOP
    -- Determine interval from frequency setting
    CASE rec.frequency
      WHEN '30min' THEN interval_val := INTERVAL '30 minutes';
      WHEN '1hr'   THEN interval_val := INTERVAL '1 hour';
      WHEN 'daily' THEN interval_val := INTERVAL '1 day';
      ELSE interval_val := INTERVAL '1 hour';
    END CASE;

    -- Skip if not enough time has passed since last notification
    IF rec.last_notified_at IS NOT NULL
       AND rec.last_notified_at + interval_val > NOW() THEN
      CONTINUE;
    END IF;

    -- Count new violations since last notification (or all if first time)
    SELECT COUNT(*) INTO violation_count
    FROM violations
    WHERE team_id = rec.team_id
      AND created_at > COALESCE(rec.last_notified_at, NOW() - interval_val);

    -- Skip if no new violations
    IF violation_count = 0 THEN
      CONTINUE;
    END IF;

    -- Build email content
    email_subject := 'Indi Alert: ' || violation_count || ' new violation'
                     || CASE WHEN violation_count > 1 THEN 's' ELSE '' END
                     || ' for ' || rec.team_name;

    email_body := '<div style="font-family: sans-serif; max-width: 600px; margin: 0 auto;">'
      || '<div style="background: linear-gradient(135deg, #ec4899, #f43f5e); padding: 24px; border-radius: 12px 12px 0 0;">'
      || '<h1 style="color: white; margin: 0; font-size: 20px;">Indi Violation Alert</h1>'
      || '</div>'
      || '<div style="background: #fff; padding: 24px; border: 1px solid #e5e7eb; border-top: none; border-radius: 0 0 12px 12px;">'
      || '<p style="color: #374151; font-size: 16px; margin-top: 0;">'
      || '<strong>' || violation_count || '</strong> new API violation'
      || CASE WHEN violation_count > 1 THEN 's were' ELSE ' was' END
      || ' detected for team <strong>' || rec.team_name || '</strong>.</p>'
      || '<p style="color: #6b7280; font-size: 14px;">Log in to your Indi dashboard to review the details.</p>'
      || '<hr style="border: none; border-top: 1px solid #e5e7eb; margin: 16px 0;" />'
      || '<p style="color: #9ca3af; font-size: 12px; margin-bottom: 0;">You are receiving this because notifications are enabled for your team. Manage in Settings.</p>'
      || '</div></div>';

    -- Send email via Resend API using pg_net
    PERFORM net.http_post(
      url := 'https://api.resend.com/emails',
      headers := jsonb_build_object(
        'Authorization', 'Bearer re_gxrPikbo_12zThcPwbTQsTJ9pnB6b926V',
        'Content-Type', 'application/json'
      ),
      body := jsonb_build_object(
        'from', 'Indi Alerts <onboarding@resend.dev>',
        'to', rec.email,
        'subject', email_subject,
        'html', email_body
      )
    );

    -- Log the notification
    INSERT INTO notification_log (team_id, violations_count, sent_at)
    VALUES (rec.team_id, violation_count, NOW());

    -- Update last_notified_at
    UPDATE notification_settings
    SET last_notified_at = NOW()
    WHERE team_id = rec.team_id;

  END LOOP;
END;
$$;

-- 3. Schedule pg_cron job to run every 10 minutes
SELECT cron.schedule(
  'process-notifications',
  '*/10 * * * *',
  'SELECT process_notifications()'
);
