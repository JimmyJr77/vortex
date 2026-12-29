-- Run once on the activated Bowie database. Extra sections start inactive.
-- The mapping fixes both the upper limit and which groups may be opened.
BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='15s';

CREATE TABLE public.bowie_january_sections (
  group_id bigint PRIMARY KEY REFERENCES scheduling_slot_group(id) ON DELETE CASCADE,
  slot_id bigint NOT NULL UNIQUE REFERENCES scheduling_time_slot(id) ON DELETE CASCADE,
  root_id bigint NOT NULL REFERENCES scheduling_slot_group(id) ON DELETE CASCADE,
  section_no int NOT NULL CHECK (section_no BETWEEN 1 AND 3),
  opened_at timestamptz,
  UNIQUE(root_id,section_no)
);

DO $install$
DECLARE
  plan jsonb;
  src record;
  n int;
  new_group bigint;
  new_slot bigint;
  limit_count int;
  entries jsonb := '[]'::jsonb;
BEGIN
  SELECT history INTO STRICT plan FROM public.bowie_january_2027
    WHERE facility_id=1 AND applied_at IS NOT NULL AND effective_date=DATE '2027-01-01' FOR UPDATE;
  LOCK TABLE scheduling_signup,drop_in_registration,scheduling_class_swap,
    scheduling_slot_group,scheduling_time_slot IN SHARE ROW EXCLUSIVE MODE;
  FOR src IN
    SELECT g.id AS gid, t.id AS tid, g.form_id, g.offering_id, t.day_of_week,
      t.start_time,t.end_time,t.active_start,t.exclude_from_drop_ins,t.allow_free_trials
    FROM scheduling_slot_group g JOIN scheduling_time_slot t ON t.slot_group_id=g.id AND t.form_id=g.form_id
    JOIN scheduling_form f ON f.id=g.form_id
    JOIN program p ON p.id=f.program_id AND p.facility_id=1
    JOIN scheduling_offering o ON o.id=g.offering_id AND o.form_id=f.id AND o.is_selected
    WHERE (f.id,p.id) IN ((11,26),(38,49)) AND g.is_active AND t.is_active
      AND g.schedule_mode='day' AND t.schedule_mode='day'
      AND g.active_end IS NULL AND t.active_end IS NULL
      AND g.max_participants=4 AND t.max_participants=4
      AND ((t.day_of_week BETWEEN 1 AND 5 AND t.start_time='15:00' AND t.end_time='16:00')
        OR (t.day_of_week=6 AND t.start_time='09:30' AND t.end_time='10:30'))
      AND EXISTS (SELECT 1 FROM jsonb_array_elements(plan->'slots') s WHERE (s->>'slot')::bigint=t.id)
    ORDER BY g.id
  LOOP
    limit_count := CASE WHEN src.form_id=11 THEN 3 ELSE 2 END;
    INSERT INTO public.bowie_january_sections VALUES(src.gid,src.tid,src.gid,1,now());
    FOR n IN 2..limit_count LOOP
      INSERT INTO scheduling_slot_group(form_id,offering_id,schedule_mode,max_participants,active_start,dates_tbd,is_active,inherits_offering_dates)
        VALUES(src.form_id,src.offering_id,'day',4,src.active_start,false,false,false) RETURNING id INTO new_group;
      INSERT INTO scheduling_time_slot(form_id,slot_group_id,schedule_mode,day_of_week,start_time,end_time,max_participants,
        active_start,dates_tbd,is_active,exclude_from_drop_ins,allow_free_trials)
        VALUES(src.form_id,new_group,'day',src.day_of_week,src.start_time,src.end_time,4,src.active_start,false,false,
          src.exclude_from_drop_ins,src.allow_free_trials) RETURNING id INTO new_slot;
      INSERT INTO public.bowie_january_sections VALUES(new_group,new_slot,src.gid,n,NULL);
      entries := entries || jsonb_build_array(jsonb_build_object('form',src.form_id,'group',new_group,'slot',new_slot));
    END LOOP;
  END LOOP;
  IF (SELECT count(DISTINCT (t.form_id,t.day_of_week)) FROM public.bowie_january_sections b
       JOIN scheduling_time_slot t ON t.id=b.slot_id WHERE section_no=1)<>12 OR jsonb_array_length(entries)<>18 THEN
    RAISE EXCEPTION 'Bowie class configuration changed. Expected twelve starting sections and eighteen additional sections.';
  END IF;
  SELECT jsonb_agg(CASE WHEN b.group_id IS NULL THEN e ELSE e || jsonb_build_object('section',b.section_no,
      'sectionLimit',CASE WHEN (e->>'form')::int=11 THEN 3 ELSE 2 END) END ORDER BY ord)
    INTO entries FROM jsonb_array_elements((plan->'slots') || entries) WITH ORDINALITY AS s(e,ord)
    LEFT JOIN public.bowie_january_sections b ON b.slot_id=(e->>'slot')::bigint;
  UPDATE public.bowie_january_2027 SET history=jsonb_set(plan,'{slots}',entries) WHERE facility_id=1;
END $install$;

-- A hold can expire. Only confirmed seats open a permanent new section.
-- Trial bookings on different dates do not consume seats on the same day.
CREATE FUNCTION public.bowie_open_next_section(gid bigint) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $body$
DECLARE
  nxt public.bowie_january_sections%ROWTYPE;
  cap int;
  today date := (now() AT TIME ZONE 'America/New_York')::date;
  filled boolean;
BEGIN
  SELECT b.* INTO nxt FROM public.bowie_january_sections a
    JOIN public.bowie_january_sections b ON b.root_id=a.root_id AND b.section_no=a.section_no+1
    WHERE a.group_id=gid AND a.opened_at IS NOT NULL AND b.opened_at IS NULL FOR UPDATE OF b;
  IF NOT FOUND THEN RETURN; END IF;
  -- Never reactivate a retired, edited or previously opened section.
  SELECT least(g.max_participants,t.max_participants) INTO cap
    FROM scheduling_slot_group g JOIN scheduling_time_slot t ON t.slot_group_id=g.id AND t.is_active
    JOIN scheduling_slot_group ng ON ng.id=nxt.group_id AND ng.form_id=g.form_id AND ng.offering_id=g.offering_id
    JOIN scheduling_time_slot nt ON nt.id=nxt.slot_id AND nt.slot_group_id=ng.id AND nt.form_id=t.form_id
    JOIN scheduling_form f ON f.id=g.form_id AND f.is_active AND f.deleted_at IS NULL
    JOIN program p ON p.id=f.program_id AND p.facility_id=1 AND p.is_active AND NOT p.archived
    WHERE g.id=gid AND g.is_active AND NOT ng.is_active AND NOT nt.is_active
      AND g.active_end IS NULL AND t.active_end IS NULL AND ng.active_end IS NULL AND nt.active_end IS NULL
      AND (t.day_of_week,t.start_time,t.end_time)=(nt.day_of_week,nt.start_time,nt.end_time)
      AND t.schedule_mode='day' AND nt.schedule_mode='day';
  IF cap IS NULL OR cap<=0 THEN RETURN; END IF;
  WITH weekly AS (
    SELECT id,enrollment_start_date AS starts,cancel_effective_date AS ends FROM scheduling_signup
    WHERE slot_group_id=gid AND status='confirmed' AND archived_at IS NULL AND orphaned_at IS NULL
      AND (cancel_effective_date IS NULL OR cancel_effective_date>today)
  ), changes AS (
    SELECT sw.* FROM scheduling_class_swap sw
      LEFT JOIN scheduling_signup s ON sw.source_type='scheduling' AND sw.source_id=s.id
      LEFT JOIN drop_in_registration d ON sw.source_type='drop_in' AND sw.source_id=d.id
    WHERE sw.facility_id=1 AND (sw.target_slot_group_id=gid OR sw.source_slot_group_id=gid)
      AND greatest(sw.target_date,sw.source_date)>=today
      AND ((s.status='confirmed' AND s.slot_group_id=sw.source_slot_group_id AND s.archived_at IS NULL AND s.orphaned_at IS NULL
           AND (s.cancel_effective_date IS NULL OR s.cancel_effective_date>greatest(sw.target_date,sw.source_date)))
        OR (d.status IN ('confirmed','attended') AND d.slot_group_id=sw.source_slot_group_id AND d.class_date=sw.source_date))
  ), visits AS (
    SELECT class_date AS dt,1 AS seats FROM drop_in_registration
      WHERE slot_group_id=gid AND status IN ('confirmed','attended') AND class_date>=today
    UNION ALL SELECT target_date,1 FROM changes WHERE target_slot_group_id=gid AND target_date>=today
    UNION ALL SELECT source_date,-1 FROM changes WHERE source_slot_group_id=gid AND source_date>=today
  )
  SELECT (SELECT count(*) FROM weekly)>=cap OR EXISTS(
    SELECT 1 FROM visits GROUP BY dt HAVING sum(seats) +
      (SELECT count(*) FROM weekly WHERE (starts IS NULL OR starts<=dt) AND (ends IS NULL OR ends>dt))>=cap
  ) INTO filled;
  IF NOT filled THEN RETURN; END IF;
  UPDATE scheduling_slot_group SET is_active=true,updated_at=now() WHERE id=nxt.group_id;
  UPDATE scheduling_time_slot SET is_active=true,updated_at=now() WHERE id=nxt.slot_id;
  UPDATE public.bowie_january_sections SET opened_at=now() WHERE group_id=nxt.group_id;
END $body$;

CREATE FUNCTION public.bowie_section_booking() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $body$
BEGIN
  IF TG_TABLE_NAME='scheduling_class_swap' THEN
    PERFORM public.bowie_open_next_section(NEW.target_slot_group_id);
  ELSE
    PERFORM public.bowie_open_next_section(NEW.slot_group_id);
  END IF;
  RETURN NEW;
END $body$;

CREATE TRIGGER bowie_weekly_section AFTER INSERT OR UPDATE OF status,slot_group_id,archived_at,orphaned_at,cancel_effective_date
  ON scheduling_signup FOR EACH ROW WHEN (NEW.form_id IN (11,38) AND NEW.status='confirmed'
    AND NEW.archived_at IS NULL AND NEW.orphaned_at IS NULL) EXECUTE FUNCTION public.bowie_section_booking();
CREATE TRIGGER bowie_visit_section AFTER INSERT OR UPDATE OF status,slot_group_id,class_date
  ON drop_in_registration FOR EACH ROW WHEN (NEW.form_id IN (11,38) AND NEW.status='confirmed')
  EXECUTE FUNCTION public.bowie_section_booking();
CREATE TRIGGER bowie_swap_section AFTER INSERT OR UPDATE OF target_slot_group_id,target_date
  ON scheduling_class_swap FOR EACH ROW WHEN (NEW.facility_id=1 AND NEW.target_form_id IN (11,38))
  EXECUTE FUNCTION public.bowie_section_booking();

SELECT public.bowie_open_next_section(group_id) FROM public.bowie_january_sections WHERE section_no=1;
COMMIT;
