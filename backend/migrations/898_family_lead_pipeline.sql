-- Source accounts, inquiry submissions, bookings and imported history stay in place.
-- Each staff action is appended against the stable source identity visible at that time.
CREATE TABLE IF NOT EXISTS lead_pipeline_event (
  id bigserial PRIMARY KEY,
  facility_id bigint NOT NULL REFERENCES facility(id) ON DELETE RESTRICT,
  subject_key text NOT NULL CHECK (subject_key ~ '^(family|member|lead|booking|signup):[1-9][0-9]*$'),
  action text NOT NULL CHECK (action IN ('note','call','text','visit','attempt','no_show','stage','schedule',
    'complete','assign','lost','reopen','link')),
  actor_id bigint REFERENCES app_user(id) ON DELETE SET NULL,
  actor_name text NOT NULL,
  occurred_on date NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  note text CHECK(length(note)<=10000),
  owner_id bigint REFERENCES app_user(id) ON DELETE SET NULL,
  next_action text CHECK(length(next_action)<=250),
  due_on date,
  stage text,
  reason text CHECK(length(reason)<=200),
  booking_id bigint,
  link_family_id bigint REFERENCES family(id) ON DELETE RESTRICT,
  CHECK (action <> 'lost' OR NULLIF(btrim(reason),'') IS NOT NULL),
  CHECK ((action='no_show') = (booking_id IS NOT NULL)),
  CHECK (action <> 'schedule' OR (NULLIF(btrim(next_action),'') IS NOT NULL AND due_on IS NOT NULL)),
  CHECK ((action='link') = (link_family_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS lead_pipeline_event_subject_idx ON lead_pipeline_event(facility_id,subject_key,id);
CREATE INDEX IF NOT EXISTS lead_pipeline_event_due_idx ON lead_pipeline_event(facility_id,due_on) WHERE due_on IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS lead_pipeline_event_link_once ON lead_pipeline_event(facility_id,subject_key) WHERE action='link';
-- Enrollment status comes from household coverage. Preserve existing link fields
-- for invitations and legacy CRM history without auto-updating inquiries by child.
DROP TRIGGER IF EXISTS scheduling_signup_convert_trial_lead ON scheduling_signup;

-- A hold can be created well before checkout. Record the first actual
-- confirmation separately, without creating a registration or an account.
CREATE TABLE IF NOT EXISTS lead_enrollment_confirmation (
  signup_id bigint PRIMARY KEY,
  confirmed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE OR REPLACE FUNCTION record_lead_enrollment_confirmation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status='confirmed' AND NEW.member_id IS NOT NULL AND NEW.archived_at IS NULL AND NEW.orphaned_at IS NULL THEN
    INSERT INTO lead_enrollment_confirmation(signup_id) VALUES(NEW.id) ON CONFLICT DO NOTHING;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS lead_confirmed_at ON scheduling_signup;
CREATE TRIGGER lead_confirmed_at AFTER INSERT OR UPDATE OF status,member_id ON scheduling_signup
  FOR EACH ROW EXECUTE FUNCTION record_lead_enrollment_confirmation();
