-- Run with psql on a disposable empty database only. No production data required.
\set ON_ERROR_STOP on
CREATE TABLE scheduling_slot_group(id bigserial PRIMARY KEY, form_id bigint,offering_id bigint,schedule_mode text,max_participants int,active_start date,active_end date,dates_tbd bool,is_active bool,inherits_offering_dates bool,updated_at timestamptz);
CREATE TABLE scheduling_time_slot(id bigserial PRIMARY KEY, form_id bigint,slot_group_id bigint,schedule_mode text,day_of_week int,start_time time,end_time time,max_participants int,active_start date,active_end date,dates_tbd bool,is_active bool,exclude_from_drop_ins bool,allow_free_trials bool,updated_at timestamptz);
CREATE TABLE scheduling_form(id bigint PRIMARY KEY,program_id bigint,is_active bool default true,deleted_at timestamptz);
CREATE TABLE program(id bigint PRIMARY KEY,facility_id bigint,is_active bool default true,archived bool default false);
CREATE TABLE scheduling_offering(id bigint,form_id bigint,is_selected bool);
CREATE TABLE scheduling_signup(id bigserial,form_id bigint,slot_group_id bigint,status text,archived_at timestamptz,orphaned_at timestamptz,cancel_effective_date date,enrollment_start_date date default current_date);
CREATE TABLE drop_in_registration(id bigserial,form_id bigint,slot_group_id bigint,status text,class_date date);
CREATE TABLE scheduling_class_swap(facility_id bigint,target_form_id bigint,target_slot_group_id bigint,source_type text,source_id bigint,source_date date,target_date date,source_slot_group_id bigint);
CREATE TABLE bowie_january_2027(facility_id bigint,applied_at timestamptz,effective_date date,history jsonb);
INSERT INTO scheduling_form(id,program_id) VALUES(11,26),(38,49);
INSERT INTO program(id,facility_id) VALUES(26,1),(49,1);
INSERT INTO scheduling_offering VALUES(11,11,true),(38,38,true);
INSERT INTO scheduling_slot_group(form_id,offering_id,schedule_mode,max_participants,active_start,is_active)
 SELECT f.id,f.id,'day',4,current_date,true FROM scheduling_form f,generate_series(1,6) d ORDER BY f.id,d;
INSERT INTO scheduling_time_slot(form_id,slot_group_id,schedule_mode,day_of_week,start_time,end_time,max_participants,active_start,is_active,allow_free_trials,exclude_from_drop_ins)
 SELECT g.form_id,g.id,'day', ((g.id-1)%6)+1, CASE WHEN g.id%6=0 THEN time '09:30' ELSE time '15:00' END,CASE WHEN g.id%6=0 THEN time '10:30' ELSE time '16:00' END,4,current_date,true,true,true FROM scheduling_slot_group g;
INSERT INTO bowie_january_2027 SELECT 1,now(),DATE '2027-01-01',jsonb_build_object('slots',jsonb_agg(jsonb_build_object('form',form_id,'slot',id,'group',slot_group_id))) FROM scheduling_time_slot;

\ir bowie-january-sections.sql
BEGIN;
-- Three recurring seats plus one visiting athlete must open just that day.
INSERT INTO scheduling_signup(form_id,slot_group_id,status)
  SELECT 11,1,'confirmed' FROM generate_series(1,3);
INSERT INTO drop_in_registration(form_id,slot_group_id,status,class_date) VALUES(11,2,'confirmed',current_date+8);
INSERT INTO scheduling_class_swap(facility_id,target_form_id,target_slot_group_id,source_type,source_id,source_date,target_date,source_slot_group_id)
  SELECT 1,11,1,'drop_in',id,class_date,current_date+7,slot_group_id FROM drop_in_registration;
DO $test$ BEGIN
  ASSERT (SELECT count(*) FROM scheduling_time_slot WHERE is_active)=13;
  ASSERT (SELECT count(*) FROM bowie_january_sections WHERE root_id=1 AND opened_at IS NOT NULL)=2;
END $test$;
ROLLBACK;
DO $test$
DECLARE first record; second_id bigint; expected int; extra bigint;
BEGIN
  ASSERT (SELECT count(*) FROM scheduling_time_slot WHERE is_active)=12;
  ASSERT (SELECT count(*) FROM scheduling_time_slot WHERE NOT is_active)=18;
  FOR first IN SELECT t.* FROM scheduling_time_slot t JOIN bowie_january_sections b ON t.id=b.slot_id WHERE b.section_no=1 LOOP
    SELECT group_id INTO second_id FROM bowie_january_sections WHERE root_id=first.slot_group_id AND section_no=2;
    INSERT INTO scheduling_signup(form_id,slot_group_id,status) SELECT first.form_id,first.slot_group_id,'confirmed' FROM generate_series(1,3);
    ASSERT NOT (SELECT is_active FROM scheduling_slot_group WHERE id=second_id);
    INSERT INTO scheduling_signup(form_id,slot_group_id,status) VALUES(first.form_id,first.slot_group_id,'pending_setup') RETURNING id INTO extra;
    ASSERT NOT (SELECT is_active FROM scheduling_slot_group WHERE id=second_id);
    UPDATE scheduling_signup SET status='confirmed' WHERE id=extra;
    ASSERT (SELECT is_active FROM scheduling_slot_group WHERE id=second_id);
    ASSERT (SELECT count(*) FROM bowie_january_sections WHERE root_id=first.slot_group_id AND opened_at IS NOT NULL)=2;
    INSERT INTO drop_in_registration(form_id,slot_group_id,status,class_date) SELECT first.form_id,second_id,'confirmed',current_date+7*i FROM generate_series(1,4) i;
    ASSERT (SELECT count(*) FROM bowie_january_sections WHERE root_id=first.slot_group_id AND opened_at IS NOT NULL)=2;
    INSERT INTO drop_in_registration(form_id,slot_group_id,status,class_date) SELECT first.form_id,second_id,'confirmed',current_date+7 FROM generate_series(1,3);
    expected:=CASE WHEN first.form_id=11 THEN 3 ELSE 2 END;
    ASSERT (SELECT count(*) FROM bowie_january_sections WHERE root_id=first.slot_group_id AND opened_at IS NOT NULL)=expected;
  END LOOP;
  ASSERT (SELECT count(*) FROM scheduling_time_slot WHERE is_active)=30;
  ASSERT (SELECT count(*) FROM scheduling_slot_group WHERE is_active)=30;
  UPDATE scheduling_signup SET status='cancelled';
  ASSERT (SELECT count(*) FROM scheduling_time_slot WHERE is_active)=30;
END $test$;
