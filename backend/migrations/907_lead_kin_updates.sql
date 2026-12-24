-- Keep provider state separate from staff edits and actual Vortex reservations.
ALTER TABLE lead_kin_contact
  ADD COLUMN IF NOT EXISTS contact_snapshot jsonb,
  ADD COLUMN IF NOT EXISTS sales_snapshot jsonb;
