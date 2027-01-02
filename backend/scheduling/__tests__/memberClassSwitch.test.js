import test from 'node:test'
import assert from 'node:assert/strict'
import pg from 'pg'
import { switchWeeklyTime, validChoices } from '../memberClassSwitch.js'

const source = { member:1, age:8, min:6, max:12, day:1, start:'16:00', end:'17:00' }
const target = { group:2, slot:20, day:2, start:'16:00', end:'17:00', remaining:2 }

test('members see one open section per distinct time, excluding full, overlapping and age-restricted times', () => {
  const slots = [{...target,day:1},{...target,group:1,remaining:0},target,{...target,group:3,slot:30}]
  assert.deepEqual(validChoices(source,slots,[]),[target])
  assert.deepEqual(validChoices({...source,age:13},slots,[]),[])
  assert.deepEqual(validChoices({...source,age:null},slots,[]),[])
  assert.deepEqual(validChoices(source,slots,[{member:1,target:{...target,start:'16:30'}}]),[])
  assert.deepEqual(validChoices(source,slots,[{member:1,target:{...target,start:'17:00'}}]),[target])
})

test('member placement keeps the paid enrollment and rejects invalid, stale or unauthorized changes', {
  skip: !process.env.MEMBER_SWITCH_TEST_DATABASE_URL,
}, async () => {
  const client = new pg.Client({connectionString:process.env.MEMBER_SWITCH_TEST_DATABASE_URL})
  await client.connect()
  const pool = { connect: async () => ({query:client.query.bind(client),release() {}}) }
  try {
    await client.query(`
      CREATE TEMP TABLE facility(id int,timezone text);
      CREATE TEMP TABLE family(id int,facility_id int,archived boolean default false);
      CREATE TEMP TABLE family_member(family_id int,member_id int,is_active boolean default true);
      CREATE TEMP TABLE member(id int,family_id int,facility_id int,date_of_birth date,is_active boolean default true);
      CREATE TEMP TABLE parent_guardian_authority(child_member_id int,parent_member_id int,has_legal_authority boolean);
      CREATE TEMP TABLE family_billing_account(id int,family_id int,payer_member_id int,is_active boolean default true);
      CREATE TEMP TABLE billing_subscription(id int,source_type text,source_id text,status text,family_billing_account_id int);
      CREATE TEMP TABLE billing_account_activity(event_key text unique,family_billing_account_id int,member_id int,signup_id int,
        related_charge_id int,related_payment_id int,related_refund_id int,event_type text,summary text,before_value jsonb,
        after_value jsonb,details jsonb,stripe_object_id text,actor_user_id int,actor_type text,occurred_at timestamptz);
      CREATE TEMP TABLE billing_charge(source_id text,source_type text,billing_interval text);
      CREATE TEMP TABLE enrollment_cancellation_request(signup_id int,status text);
      CREATE TEMP TABLE enrollment_action(id int,signup_id int,status text,requested_status text,previous_status text,effective_date date);
      CREATE TEMP TABLE program(id int,facility_id int,display_name text,age_min int,age_max int,is_active boolean default true,
        archived boolean default false,is_trial_assessment boolean default false);
      CREATE TEMP TABLE scheduling_form(id int,program_id int,start_date date,end_date date,is_active boolean default true,deleted_at date);
      CREATE TEMP TABLE scheduling_offering(id int,form_id int,is_selected boolean default true,start_date date,end_date date);
      CREATE TEMP TABLE scheduling_slot_group(id int,form_id int,offering_id int,is_active boolean,dates_tbd boolean,
        max_participants int default 1,schedule_mode text default 'day',active_start date,active_end date);
      CREATE TEMP TABLE scheduling_time_slot(id int,slot_group_id int,form_id int,day_of_week int,
        start_time time default '16:00',end_time time default '17:00',max_participants int default 1,
        schedule_mode text default 'day',is_active boolean default true,dates_tbd boolean default false,specific_date date,
        week_letter text default 'A',active_start date,active_end date);
      CREATE TEMP TABLE scheduling_signup(id int,member_id int,form_id int,slot_group_id int,time_slot_id int,status text default 'confirmed',
        pricing_breakdown jsonb,archived_at date,orphaned_at date,cancel_effective_date date,pause_effective_date date,completed_at date,
        reserved_until timestamptz,enrollment_start_date date default current_date);
      CREATE TEMP TABLE scheduling_class_swap(source_id int,source_type text,source_slot_group_id int,target_slot_group_id int,
        source_time_slot_id int,target_time_slot_id int,source_date date,target_date date,source_form_id int,facility_id int);
      CREATE TEMP TABLE drop_in_registration(id int,member_id int,slot_group_id int,class_date date,status text,expires_at timestamptz,form_id int);
      INSERT INTO facility VALUES (1,'America/New_York');
      INSERT INTO family VALUES (1,1),(2,1);
      INSERT INTO member VALUES (1,1,1,current_date-3000),(2,1,1,current_date-14000),(3,2,1,current_date-14000),(4,1,1,current_date-14000);
      INSERT INTO family_member VALUES (1,1),(1,2),(2,3),(1,4);
      INSERT INTO family_billing_account VALUES (51,1,2),(52,2,3);
      INSERT INTO program VALUES (1,1,'Beginner',6,12),(2,1,'Other',6,12);
      INSERT INTO scheduling_form VALUES (1,1),(2,2);
      INSERT INTO scheduling_offering VALUES (1,1),(2,2),(3,1);
      INSERT INTO scheduling_slot_group VALUES (1,1,1,false,true),(2,1,1,true,false),(3,1,1,true,false),(4,1,1,false,false),
        (5,2,2,true,false),(6,1,3,true,false);
      INSERT INTO scheduling_time_slot VALUES (20,2,1,2),(30,3,1,3),(40,4,1,4),(50,5,2,5),(60,6,1,6);
      INSERT INTO scheduling_signup VALUES (9,1,1,1,NULL);
      INSERT INTO billing_subscription VALUES (11,'scheduling_signup','9','active',51);
    `)
    const move = (body,memberId=2) => switchWeeklyTime(pool,{memberId,userId:22,facilityId:1},9,body)
    const {from,choices} = await move()
    assert.equal(from.slot,null)
    assert.deepEqual(choices.map(c=>c.slot),[20,30])
    for (const outsider of [3,4]) {
      await assert.rejects(move(undefined,outsider),{statusCode:404})
      await assert.rejects(move({from,to:choices[0]},outsider),{statusCode:404})
    }
    for (const group of [4,5,6]) {
      await assert.rejects(move({from,to:{...choices[0],group,slot:group*10,day:group}}),{statusCode:409})
    }
    const request = {from,to:choices[0]}
    await client.query("INSERT INTO drop_in_registration VALUES (7,3,2,current_date+5,'confirmed')")
    await assert.rejects(move(request),{statusCode:409})
    await client.query("DELETE FROM drop_in_registration; INSERT INTO scheduling_signup VALUES (10,3,1,2,20,'pending_setup',NULL,NULL,NULL,NULL,NULL,NULL,now()+interval '5 minutes')")
    await assert.rejects(move(request),{statusCode:409})
    await client.query("DELETE FROM scheduling_signup WHERE id=10; UPDATE program SET age_min=10 WHERE id=1")
    assert.match((await move()).message,/age requirements/)
    await assert.rejects(move({...request,overrideAge:true}),{statusCode:409})
    await client.query('UPDATE program SET age_min=6 WHERE id=1')
    await move(request)
    await assert.rejects(move({from,to:choices[1]}),{statusCode:409})
    const refreshed = await move()
    assert.equal(refreshed.from.slot,20)
    assert.equal(refreshed.choices.length,1)
    await move({from:refreshed.from,to:refreshed.choices[0]})
    assert.deepEqual((await client.query('SELECT id,form_id,slot_group_id,time_slot_id,status FROM scheduling_signup')).rows,
      [{id:9,form_id:1,slot_group_id:3,time_slot_id:30,status:'confirmed'}])
    assert.deepEqual((await client.query('SELECT id,source_id,status FROM billing_subscription')).rows,[{id:11,source_id:'9',status:'active'}])
    assert.equal((await client.query('SELECT * FROM billing_account_activity')).rows.length,2)
    await client.query("INSERT INTO enrollment_cancellation_request VALUES (9,'pending')")
    await assert.rejects(move(),{statusCode:404})
  } finally {
    await client.end()
  }
})
