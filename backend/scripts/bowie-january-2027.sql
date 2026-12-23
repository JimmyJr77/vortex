-- Install explicitly on the Bowie database only. This stages the cutover,
-- keeping the current schedule, billing and communications untouched.
BEGIN;
CREATE TABLE IF NOT EXISTS public.bowie_january_2027 (
  facility_id bigint PRIMARY KEY REFERENCES facility(id),
  effective_date date NOT NULL CHECK(effective_date = DATE '2027-01-01'),
  worker_seen_at timestamptz,
  applied_at timestamptz,
  assignments jsonb,
  history jsonb
);
INSERT INTO public.bowie_january_2027(facility_id,effective_date)
SELECT id, DATE '2027-01-01' FROM facility
WHERE id=1 AND name='Vortex Athletics' AND timezone='America/New_York'
  AND (CURRENT_TIMESTAMP AT TIME ZONE timezone)::date < DATE '2027-01-01'
ON CONFLICT DO NOTHING;
COMMIT;
