-- The mailbox keeps only opted-in team conversations and their staff actions.
-- A thread is correspondence, never authority to access a family account.
CREATE TABLE IF NOT EXISTS lead_mail_sync (
  facility_id bigint PRIMARY KEY REFERENCES facility(id),
  address text NOT NULL UNIQUE,
  history_id text,
  synced_at timestamptz,
  last_attempt_at timestamptz,
  error text
);

CREATE TABLE IF NOT EXISTS lead_mail_thread (
  id bigserial PRIMARY KEY,
  facility_id bigint NOT NULL REFERENCES facility(id),
  provider_thread_id text,
  contact_email text NOT NULL CHECK(contact_email = lower(btrim(contact_email))),
  subject text NOT NULL,
  family_id bigint REFERENCES family(id) ON DELETE SET NULL,
  registration_id bigint REFERENCES registrations(id) ON DELETE SET NULL,
  member_id bigint REFERENCES member(id) ON DELETE SET NULL,
  review_status text NOT NULL DEFAULT 'review' CHECK(review_status IN ('review','linked','ignored')),
  unread boolean NOT NULL DEFAULT true,
  needs_reply boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(facility_id,provider_thread_id,contact_email),
  UNIQUE(facility_id,id)
);
CREATE INDEX IF NOT EXISTS lead_mail_thread_folder_idx ON lead_mail_thread(facility_id,review_status,updated_at DESC);
CREATE INDEX IF NOT EXISTS lead_mail_thread_family_idx ON lead_mail_thread(facility_id,family_id);
CREATE INDEX IF NOT EXISTS lead_mail_thread_lead_idx ON lead_mail_thread(facility_id,registration_id);

CREATE TABLE IF NOT EXISTS lead_mail_template (
  id bigserial PRIMARY KEY,
  facility_id bigint NOT NULL REFERENCES facility(id),
  name text NOT NULL,
  subject text NOT NULL,
  body text NOT NULL,
  version integer NOT NULL DEFAULT 1 CHECK(version>0),
  root_id bigint REFERENCES lead_mail_template(id),
  status text NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','approved','retired')),
  starter_key text,
  created_by bigint REFERENCES app_user(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  approved_by bigint REFERENCES app_user(id) ON DELETE SET NULL,
  approved_at timestamptz,
  retired_by bigint REFERENCES app_user(id) ON DELETE SET NULL,
  retired_at timestamptz,
  UNIQUE(facility_id,root_id,version),
  UNIQUE(facility_id,starter_key),
  UNIQUE(facility_id,id)
);

-- These are drafts until a manager approves the copy. Preserve approval and
-- retirement decisions if migrations are rehearsed more than once.
INSERT INTO lead_mail_template(facility_id,starter_key,name,subject,body)
SELECT f.id,t.starter_key,t.name,t.subject,t.body FROM facility f CROSS JOIN (VALUES
  ('starter-1','First inquiry','Welcome to Vortex Athletics','Hi {{firstName}},

Thanks for reaching out. Which program interests your family, and what days and times work best? We’ll help you find a class.'),
  ('starter-2','Programs and pricing','Finding a class at Vortex','Hi {{firstName}},

We can help compare classes, tuition and availability for your family. Which ages and programs should we include?'),
  ('starter-3','Free trial invitation','Try a class at Vortex','Hi {{firstName}},

Would you like to try a class? Reply with the days and times that work for you, or visit https://vortexathletics.com/#open-free-trial-from-navigation to get started.'),
  ('starter-4','Trial confirmation','Your Vortex trial','Hi {{firstName}},

Your trial is scheduled. Please check your booking confirmation for your class time and arrive a few minutes early. Let us know if you need to reschedule.'),
  ('starter-5','Trial reminder','See you at your Vortex trial','Hi {{firstName}},

We look forward to seeing you at your trial. Please reply if you have any questions before your visit.'),
  ('starter-6','Missed trial','Would another trial time work?','Hi {{firstName}},

We missed you at the trial. Would a different day or time be easier for your family?'),
  ('starter-7','After the trial','How was your Vortex trial?','Hi {{firstName}},

Thanks for visiting Vortex. How did the class feel? We can answer questions or help you enroll at https://vortexathletics.com/enroll.'),
  ('starter-8','Class recommendation','Your next class at Vortex','Hi {{firstName}},

We’d like to help find a class that fits your goals. Please reply with any scheduling questions or preferences.'),
  ('starter-9','Enrollment instructions','Enroll at Vortex','Hi {{firstName}},

Visit https://vortexathletics.com/enroll and sign in with your existing account. Choose your class and complete enrollment. Reply if you need assistance.'),
  ('starter-10','Signup assistance','Help with your Vortex account','Hi {{firstName}},

Please use the email already associated with your family to sign in. You can reset your password from the sign-in screen. If you still need help, reply with the step where you got stuck. Please never email your password.'),
  ('starter-11','Waitlist availability','Checking your class availability','Hi {{firstName}},

Are you still interested in the class on your waitlist? Please reply so we can check current availability and discuss next steps.'),
  ('starter-12','Returning family','Welcome back to Vortex','Hi {{firstName}},

We’d love to help your family find a new class. Which days and programs interest you this season?'),
  ('starter-13','Seasonal programs','A new season at Vortex','Hi {{firstName}},

Our team can help you explore seasonal classes and programs. Reply for current schedules and availability.'),
  ('starter-14','Final follow-up','Checking in one last time','Hi {{firstName}},

We’ll pause our follow-up for now. If you have questions or want to explore classes later, just reply to this email.')
) t(starter_key,name,subject,body) ON CONFLICT (facility_id,starter_key) DO NOTHING;

CREATE TABLE IF NOT EXISTS lead_mail_message (
  id bigserial PRIMARY KEY,
  facility_id bigint NOT NULL REFERENCES facility(id),
  thread_id bigint NOT NULL,
  direction text NOT NULL CHECK(direction IN ('incoming','outgoing')),
  status text NOT NULL CHECK(status IN ('received','sent','sending','failed','uncertain')),
  provider_message_id text,
  rfc_message_id text,
  request_id uuid,
  from_email text NOT NULL,
  to_email text NOT NULL,
  subject text NOT NULL,
  body text NOT NULL,
  actor_user_id bigint REFERENCES app_user(id) ON DELETE SET NULL,
  actor_name text,
  template_id bigint,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(facility_id,provider_message_id),
  UNIQUE(facility_id,request_id),
  UNIQUE(facility_id,id),
  FOREIGN KEY(facility_id,thread_id) REFERENCES lead_mail_thread(facility_id,id),
  FOREIGN KEY(facility_id,template_id) REFERENCES lead_mail_template(facility_id,id)
);
CREATE INDEX IF NOT EXISTS lead_mail_message_time_idx ON lead_mail_message(facility_id,thread_id,occurred_at DESC,id DESC);

CREATE TABLE IF NOT EXISTS lead_mail_attachment (
  id bigserial PRIMARY KEY,
  facility_id bigint NOT NULL REFERENCES facility(id),
  message_id bigint,
  template_id bigint,
  filename text NOT NULL,
  content_type text NOT NULL,
  content bytea NOT NULL CHECK(octet_length(content) BETWEEN 1 AND 4194304),
  FOREIGN KEY(facility_id,message_id) REFERENCES lead_mail_message(facility_id,id),
  FOREIGN KEY(facility_id,template_id) REFERENCES lead_mail_template(facility_id,id),
  CHECK (num_nonnulls(message_id,template_id)=1)
);
CREATE INDEX IF NOT EXISTS lead_mail_attachment_message_idx ON lead_mail_attachment(message_id);
CREATE INDEX IF NOT EXISTS lead_mail_attachment_template_idx ON lead_mail_attachment(template_id);

CREATE TABLE IF NOT EXISTS lead_mail_audit (
  id bigserial PRIMARY KEY,
  facility_id bigint NOT NULL REFERENCES facility(id),
  thread_id bigint NOT NULL,
  actor_user_id bigint REFERENCES app_user(id) ON DELETE SET NULL,
  action text NOT NULL,
  target_kind text,
  target_id bigint,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(facility_id,thread_id) REFERENCES lead_mail_thread(facility_id,id)
);

-- Honor earlier CRM opt-outs in all marketing send paths without removing
-- subscriptions, log entries or earlier consent decisions.
INSERT INTO email_suppression(email,scope,reason,source)
SELECT DISTINCT recipient_email,'marketing','unsubscribe','crm'
FROM (
  SELECT DISTINCT ON (facility_id,recipient_email) recipient_email,status
  FROM crm_email_preference ORDER BY facility_id,recipient_email,created_at DESC,id DESC
) latest WHERE status='opted_out'
ON CONFLICT (lower(email),scope) WHERE released_at IS NULL DO NOTHING;
