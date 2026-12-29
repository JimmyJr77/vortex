import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import pg from 'pg'
import { validateRehearsalDatabaseUrl } from '../migrationAudit.js'
import { pipelineInquiries, listPipeline, pipelineDetail, recordPipelineAction, assertPipelineOutreachAllowed, assertInvitationEligible } from '../leadPipeline.js'
import { readLeadSources } from '../leadPipelineSource.js'
import { buildLeadPipeline } from '../leadPipelineModel.js'
import { listCrm, loadCrmDetail } from '../crm.js'
import { auditLeadPipeline } from '../../scripts/audit-lead-pipeline.mjs'
import { convertLead } from '../leads.js'

const connectionString=process.env.NEW_ADMIN_TEST_DATABASE_URL
if(connectionString)validateRehearsalDatabaseUrl(connectionString,{nodeEnv:'development'})
test('family actions, real bookings, conversion and history share one identity and leave source records intact',{skip:!connectionString},async()=>{
  const db=new pg.Client({connectionString})
  await db.connect()
  const one=async(sql,values=[])=>(await db.query(sql,values)).rows[0]
  const scoped={query:(sql,values)=>db.query(({BEGIN:'SAVEPOINT staff',ROLLBACK:'ROLLBACK TO SAVEPOINT staff',COMMIT:'RELEASE SAVEPOINT staff'})[sql] || sql,values),release(){}}
  const pool={connect:async()=>scoped}
  try{
    await db.query('BEGIN')
    for(const name of ['882_lead_trial_contact_identity','883_lead_last_contacted_date','888_staff_reissued_free_trials',
      '890_family_enrollment_requests','891_crm_follow_up','892_crm_trial_attendance','895_account_identity_consolidation',
      '898_family_lead_pipeline','899_lead_mailbox','898_family_lead_pipeline','899_lead_mailbox','905_lead_sms_consent']) {
      await db.query(await readFile(new URL('../../migrations/'+name+'.sql',import.meta.url),'utf8'))
    }
    const staff=await one('SELECT user_id,facility_id FROM v_app_user_access_context WHERE is_active AND can_access_admin_portal LIMIT 1')
    const facility=Number(staff.facility_id),actor=Number(staff.user_id)
    const suffix=randomUUID(),email=suffix+'@example.test'
    const r=await one(`INSERT INTO registrations(facility_id,first_name,last_name,email,message,submitter_role)
      VALUES ($1,'Test','Parent',$2,'First inquiry','Parent/Guardian') RETURNING id`,[facility,email])
    const key='lead:'+r.id
    const find=()=>pipelineDetail(db,facility,key)
    let current=await find()
    assert.equal(current.segment,'active')
    assert.equal(current.lead.id,r.id)
    const snapshot=()=>one(`SELECT (SELECT count(*) FROM app_user) users,(SELECT count(*) FROM member) members,
      (SELECT count(*) FROM family) families,(SELECT md5(string_agg(to_jsonb(r)::text,',' ORDER BY id)) FROM registrations r) leads,
      (SELECT count(*) FROM billing_payment) payments,(SELECT count(*) FROM scheduling_signup) enrollments`)
    const before=await snapshot()
    const apply=(body,version=current.version)=>recordPipelineAction(pool,facility,actor,current.key,{version,...body})
    await assert.rejects(apply({action:'lost'}),/reason/)
    const v0=current.version
    current=await apply({action:'note',note:'Internal only'})
    assert.equal(current.lastContactOn,null)
    await assert.rejects(apply({action:'note',note:'Stale'},v0),{statusCode:409})
    current=await apply({action:'assign',ownerId:actor})
    assert.equal(current.ownerId,actor)
    current=await apply({action:'schedule',nextAction:'Call tomorrow',dueOn:'2099-01-01'})
    assert.equal(current.nextAction,'Call tomorrow')
    current=await apply({action:'complete'})
    assert.notEqual(current.nextAction,'Call tomorrow')
    current=await apply({action:'call',note:'Parent reached'})
    assert.ok(current.lastContactOn)
    await assert.rejects(apply({action:'stage',stage:'Converted'}),/stage/)
    current=await apply({action:'lost',reason:'Price'})
    assert.equal(current.segment,'lost')
    assert.equal((await listCrm(db,facility,{source:'lead',leadStatus:'closed',search:suffix})).total,1)
    assert.equal((await loadCrmDetail(db,facility,'lead',r.id)).inquiries[0].status,'closed')
    assert.equal(current.nextAction,null)
    await assert.rejects(assertPipelineOutreachAllowed(db,facility,{kind:'lead',id:r.id}),{statusCode:409})
    current=await apply({action:'reopen'})
    assert.equal(current.segment,'active')
    assert.deepEqual(await snapshot(),before)
    const foreign=await one("INSERT INTO facility(name) VALUES ('Unrelated facility') RETURNING id")
    const unrelated=await one("INSERT INTO family(facility_id,family_name) VALUES ($1,'Other') RETURNING id",[foreign.id])
    await assert.rejects(pipelineDetail(db,foreign.id,key),{statusCode:404})
    await assert.rejects(apply({action:'link',familyId:unrelated.id,note:'Wrong facility'}),{statusCode:409})
    const family=await one("INSERT INTO family(facility_id,family_name) VALUES ($1,'Family fixture') RETURNING id",[facility])
    current=await apply({action:'link',familyId:family.id,note:'Verified in person'})
    assert.equal(current.key,'family:'+family.id)
    await assert.rejects(assertInvitationEligible(db,facility,r.id,{redeeming:true}),{code:'EXISTING_ACCOUNT_LOGIN_REQUIRED'})
    await assert.rejects(convertLead(pool,{facilityId:facility,leadId:r.id,userId:actor}),{statusCode:409})
    const createMember=async(name,dob,contact)=>{
      const m=await one(`INSERT INTO member(facility_id,family_id,first_name,last_name,date_of_birth,email,is_active)
        VALUES($1,$2,$3,'Parent',$4,$5,true) RETURNING id`,[facility,family.id,name,dob,contact])
      await db.query('INSERT INTO family_member(family_id,member_id,is_active) VALUES($1,$2,true)',[family.id,m.id])
      return m.id
    }
    const parent=await createMember('Test','1984-05-01',email)
    const a=await createMember('Alex','2017-01-01',null),b=await createMember('Jamie','2018-01-01',null)
    await db.query("INSERT INTO registrations(facility_id,first_name,last_name,email,converted_member_id,lead_status) VALUES($1,'Test','Parent',$2,$3,'converted')",[facility,email.toUpperCase(),parent])
    const program=await one(`INSERT INTO program(facility_id,name,display_name,category)
      VALUES($1,$2,$2,(enum_range(NULL::program_category))[1]) RETURNING id`,[facility,suffix])
    const form=await one("INSERT INTO scheduling_form(program_id,title) VALUES($1,'Class fixture') RETURNING id",[program.id])
    const slot=await one('INSERT INTO scheduling_slot_group(form_id,max_participants,is_active) VALUES($1,12,true) RETURNING id',[form.id])
    await db.query(`INSERT INTO drop_in_registration(member_id,form_id,slot_group_id,class_date,first_name,last_name,email,benefit_type,status,amount_cents,base_price_cents)
      VALUES($1,$2,$3,current_date-1,'Alex','Parent',$4,'free_trial','confirmed',0,0)`,[a,form.id,slot.id,email])
    current=await find()
    assert.equal(current.segment,'active')
    assert.equal(current.registrationIds.length,2)
    assert.equal(current.stage,'Attendance pending')
    assert.ok((await loadCrmDetail(db,facility,'family',family.id)).inquiries.every(i=>i.status!=='converted'))
    assert.ok(current.events.some(e=>e.detail==='Internal only'))
    assert.ok(current.events.some(e=>e.detail==='First inquiry'))
    assert.ok(current.events.some(e=>e.detail==='Price'))
    const {rows}=await listPipeline(db,facility,{view:'active',search:suffix},actor,true)
    assert.equal(rows.length,1)
    assert.equal(rows[0].version,current.version)
    current=await apply({action:'no_show',note:'Missed trial'})
    current=await apply({action:'call',note:'Discussed rescheduling'})
    assert.equal(current.stage,'Trial no-show')
    await assert.rejects(apply({action:'no_show',note:'Duplicate'}),{statusCode:409})
    const unconverted=await pipelineInquiries(db,facility,{search:suffix})
    assert.equal(unconverted.total,1)
    assert.equal(unconverted.rows[0].displayStatus,'lead')
    const signup=await one(`INSERT INTO scheduling_signup(form_id,slot_group_id,member_id,first_name,last_name,email,status,enrollment_start_date)
      VALUES($1,$2,$3,'Jamie','Parent',$4,'confirmed',current_date-10) RETURNING id`,[form.id,slot.id,b,email])
    current=await find()
    assert.equal(current.segment,'converted')
    assert.equal((await loadCrmDetail(db,facility,'lead',r.id)).inquiries[0].status,'converted')
    const converted=await pipelineInquiries(db,facility,{includeMembers:'true',search:suffix,sortBy:'conversionDate'})
    assert.equal(converted.total,1)
    assert.equal(converted.rows[0].displayStatus,'converted')
    assert.equal(converted.rows[0].recruitmentClosed,true)
    assert.equal(current.nextAction,null)
    await assert.rejects(apply({action:'lost',reason:'Price'}),{statusCode:409})
    assert.equal((await listPipeline(db,facility,{view:'active',search:suffix})).total,0)
    await db.query("UPDATE scheduling_signup SET status='cancelled',cancel_effective_date=current_date-3 WHERE id=$1",[signup.id])
    current=await find()
    assert.equal(current.segment,'former')
    assert.ok(current.daysSinceActive>=3)
    const all=buildLeadPipeline(await readLeadSources(db,facility))
    assert.equal(all.entries.filter(e=>e.row.familyId===Number(family.id)).length,1)
    assert.equal(all.sourceKeys.get(key),current.key)
    // The inquiry editor must respect the same boundary as the family queue.
    await db.query("UPDATE registrations SET phone='(555) 555-0174' WHERE id=$1",[r.id])
    await db.query(`INSERT INTO registrations(facility_id,first_name,last_name,email,phone)
      VALUES($1,'Different','Household',$2,'5555550174')`,[facility,'other-'+email])
    const separate=await pipelineInquiries(db,facility,{includeMembers:'true',search:suffix})
    assert.equal(separate.total,2)
    assert.equal(separate.rows.filter(l=>l.displayStatus==='converted').length,1)
    const audit=await auditLeadPipeline(db,facility)
    assert.equal(audit.comparisons.leads.missing,0)
    assert.equal(audit.comparisons.actions.repeated,0)
    assert.equal(audit.missingFormer,0)
  }finally{await db.query('ROLLBACK');await db.end()}
})
