-- Retain the public one-time trial constraint while allowing staff to issue
-- additional dates. Reservations still have unique athlete/class/date keys.
ALTER TABLE drop_in_registration
  ADD COLUMN IF NOT EXISTS staff_reissued_trial BOOLEAN NOT NULL DEFAULT FALSE;

DROP INDEX IF EXISTS uq_drop_in_lifetime_trial_member;
CREATE UNIQUE INDEX uq_drop_in_lifetime_trial_member
  ON drop_in_registration(member_id)
  WHERE benefit_type='free_trial' AND member_id IS NOT NULL
    AND status<>'cancelled' AND staff_reissued_trial IS NOT TRUE;
