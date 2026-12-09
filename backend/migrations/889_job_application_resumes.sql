ALTER TABLE job_application ADD COLUMN IF NOT EXISTS resume_data BYTEA;

ALTER TABLE job_application DROP CONSTRAINT IF EXISTS job_application_role_check;
ALTER TABLE job_application ADD CONSTRAINT job_application_role_check
  CHECK (role IN ('gymnastics_director', 'gymnastics', 'youth_fitness', 'both'));

ALTER TABLE job_application DROP CONSTRAINT IF EXISTS job_application_resume_size_check;
ALTER TABLE job_application ADD CONSTRAINT job_application_resume_size_check
  CHECK (resume_data IS NULL OR octet_length(resume_data) BETWEEN 1 AND 5242880);
