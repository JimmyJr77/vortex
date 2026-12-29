import { buildFamilyEnrollmentOrderPreview } from '../../billing/familyEnrollmentOrder.js'
import { previewFamilyEnrollmentOrder, normalizeFamilyEnrollmentBatches, createAndBindEnrollmentCheckoutSession } from '../../billing/stripeEnrollmentCheckout.js'
import { issueSignupAuthToken } from '../../scheduling/signupAuth.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import bcrypt from 'bcryptjs'
import pg from 'pg'
import { createLead, saveLead, listLeads, convertLead } from '../leads.js'
import { createLeadInvitation, updateLeadInvitation, deliverLeadInvitation, openLeadRegistration, completeLeadRegistration, bookLeadInvitationTrial, nextLeadUsername } from '../leadRegistration.js'
import { insertSignupForMember } from '../../scheduling/handlers.js'
import { sendLeadRegistrationEmail } from '../../email/leadRegistrationEmail.js'
import { registerFamilySignupRoutes } from '../../platform/familySignup.js'
import { confirmPaidDropIns } from '../../scheduling/dropInCheckout.js'
import { loadDailyReportInquiries } from '../../scheduling/dailyReportInquiries.js'
import { findActiveMemberLoginCandidates } from '../../auth/memberLoginIdentifiers.js'
import { loadCanonicalAccessContext } from '../../platform/accessContext.js'
import { validateRehearsalDatabaseUrl } from '../migrationAudit.js'

// Fictional local data only. SMTP is injected and all database writes roll back.
test('lead invitations reserve shared class places, require new credentials, and hand off without billing', {skip:process.env.RUN_LEAD_REGISTRATION_LOCAL_TEST !== 'true'}, async t=>{
  process.env.STRIPE_ENABLED='false'
  process.env.SMTP_USER=''
  process.env.SMTP_PASS=''
  process.env.BILLING_HOUSEHOLD_AUTO_ACTIVATE_ENABLED='false'
  const connectionString = validateRehearsalDatabaseUrl(process.env.NEW_ADMIN_TEST_DATABASE_URL
    || `postgresql://${os.userInfo().username}@127.0.0.1:5432/vortex_new_admin_dev`, { nodeEnv: process.env.NODE_ENV })
  const db=new pg.Client({connectionString})
  await db.connect()
  let depth=0
  const adapter={release(){},async query(sql,args){
    if(sql==='BEGIN')return db.query(`SAVEPOINT lead_${++depth}`)
    if(sql==='COMMIT')return db.query(`RELEASE SAVEPOINT lead_${depth--}`)
    if(sql==='ROLLBACK'){const name=`lead_${depth--}`;await db.query(`ROLLBACK TO SAVEPOINT ${name}`);return db.query(`RELEASE SAVEPOINT ${name}`)}
    return db.query(sql,args)
  }}
  const pool={query:(...args)=>adapter.query(...args),connect:async()=>adapter}
  const rejectSql=async(sql,args,pattern)=>{await db.query('SAVEPOINT reject_sql');await assert.rejects(()=>db.query(sql,args),pattern);await db.query('ROLLBACK TO SAVEPOINT reject_sql');await db.query('RELEASE SAVEPOINT reject_sql')}
  try {
    await db.query('BEGIN')
    for(const file of ['845_dated_enrollment_actions.sql','846_lead_registration_invitations.sql','847_program_archive_guard.sql','848_class_owned_pricing.sql','853_registration_hold_start_dates.sql','857_admin_lead_submission.sql','860_trial_assessment_booking_policy.sql','882_lead_trial_contact_identity.sql','883_lead_last_contacted_date.sql','888_staff_reissued_free_trials.sql']) await db.query(await fs.readFile(new URL(`../../migrations/${file}`,import.meta.url),'utf8'))
    const owner = (await db.query(`SELECT u.id,u.facility_id FROM app_user u
      LEFT JOIN facility f ON f.owner_user_id=u.id
      WHERE u.username='admin2' OR f.id IS NOT NULL
      ORDER BY (u.username='admin2') DESC NULLS LAST,u.id LIMIT 1`)).rows[0]
    assert.ok(owner,'Requires fictional local New Admin database')
    const facilityId=Number(owner.facility_id),nonce=Date.now()
    const program=(await db.query('INSERT INTO programs(facility_id,name,display_name,is_active) VALUES($1,$2,$2,TRUE) RETURNING id',[facilityId,`Invitation test ${nonce}`])).rows[0]
    const klass=(await db.query("INSERT INTO program(facility_id,programs_id,category,name,display_name,is_active) VALUES($1,$2,(enum_range(NULL::program_category))[1],$3,$3,TRUE) RETURNING id",[facilityId,program.id,`Test class ${nonce}`])).rows[0]
    const form=(await db.query('INSERT INTO scheduling_form(program_id,programs_id,title,is_active) VALUES($1,$2,$3,TRUE) RETURNING *',[klass.id,program.id,'Invitation class'])).rows[0]
    const group=(await db.query('INSERT INTO scheduling_slot_group(form_id,max_participants,is_active) VALUES($1,2,TRUE) RETURNING id',[form.id])).rows[0]
    const slot=(await db.query("INSERT INTO scheduling_time_slot(form_id,slot_group_id,day_of_week,start_time,end_time,is_active) VALUES($1,$2,1,'16:00','17:00',TRUE) RETURNING id",[form.id,group.id])).rows[0]
    const children=[{firstName:'Casey',lastName:'Invite',dateOfBirth:'2016-06-15',gender:'female'},{firstName:'Alex',lastName:'Invite',dateOfBirth:'2018-01-20',gender:'male'}]
    const lead=await createLead(pool,facilityId,{firstName:'Testparent',lastName:'Invite',email:`lead-${nonce}@example.test`,phone:'2025550101',inquiry:{campers:children}})
    const reportThrough = new Date(Date.now() + 60 * 1000)
    const reportBounds = { since: new Date(reportThrough.getTime() - 24 * 60 * 60 * 1000), through: reportThrough }
    const enrollmentStartDate=new Date().toISOString().slice(0,10)
    const selections=children.map((_,childIndex)=>({kind:'reserved',childIndex,programsId:program.id,classEventId:klass.id,timeSlotId:slot.id,enrollmentStartDate}))
    const beforeBilling=(await db.query('SELECT (SELECT count(*) FROM billing_charge) AS charges,(SELECT count(*) FROM billing_payment) AS payments,(SELECT count(*) FROM billing_subscription) AS subscriptions')).rows[0]
    let captured,sendCount=0
    const sendInvitation=async args=>{captured=args;sendCount++;return {sent:true}}
    let invitation,session,result
    await t.test('changing trial versus registration purpose retires old links and reservations without losing inquiry provenance',async()=>{
      await db.query('SAVEPOINT invitation_purpose_case')
      try{
      const prospect=await createLead(pool,facilityId,{firstName:'Purposeparent',lastName:'Invite',email:`purpose-${nonce}@example.test`,inquiry:{campers:[children[0]]}})
      const purposeGroup=(await db.query('INSERT INTO scheduling_slot_group(form_id,max_participants,is_active) VALUES($1,2,TRUE) RETURNING id',[form.id])).rows[0]
      const purposeSlot=(await db.query("INSERT INTO scheduling_time_slot(form_id,slot_group_id,day_of_week,start_time,end_time,is_active) VALUES($1,$2,2,'18:00','19:00',TRUE) RETURNING id",[form.id,purposeGroup.id])).rows[0]
      const selected=[{kind:'reserved',childIndex:0,programsId:program.id,classEventId:klass.id,timeSlotId:purposeSlot.id,enrollmentStartDate}]
      const sends=[]
      const sender={sendInvitation:async args=>{sends.push(args);return{sent:true}}}
      const trial=await createLeadInvitation(pool,{facilityId,leadId:prospect.id,userId:owner.id,
        body:{mode:'trial',children:[children[0]],selections:[],requestKey:`purpose-trial-${nonce}`}},sender)
      assert.equal(trial.purpose,'trial')
      const trialCredentials=sends[0]
      await assert.rejects(createLeadInvitation(pool,{facilityId,leadId:prospect.id,userId:owner.id,
        body:{mode:'invite',children:[children[0]],selections:[{...selected[0],timeSlotId:999999999}],requestKey:`purpose-invalid-${nonce}`}},sender),/unavailable/)
      assert.equal((await db.query('SELECT expires_at>now() AS active FROM account_invite WHERE id=$1',[trial.id])).rows[0].active,true)
      assert.equal(sends.length,1)
      const registration=await createLeadInvitation(pool,{facilityId,leadId:prospect.id,userId:owner.id,
        body:{mode:'invite',children:[children[0]],selections:selected,requestKey:`purpose-registration-${nonce}`}},sender)
      assert.notEqual(registration.id,trial.id)
      assert.equal(registration.purpose,'registration')
      assert.equal(registration.selections.length,1)
      assert.equal(sends.length,2)
      const retired=(await db.query('SELECT expires_at<=now() AS expired,temporary_password_hash,pending_payload FROM account_invite WHERE id=$1',[trial.id])).rows[0]
      assert.equal(retired.expired,true)
      assert.equal(retired.temporary_password_hash,null)
      assert.equal(retired.pending_payload.purpose,'trial')
      assert.equal('passwordCiphertext' in retired.pending_payload,false)
      await assert.rejects(openLeadRegistration(pool,trial.id,{token:trialCredentials.token,username:trial.username,password:trialCredentials.password}),/expired/i)
      const repeated=await createLeadInvitation(pool,{facilityId,leadId:prospect.id,userId:owner.id,
        body:{mode:'invite',children:[children[0]],selections:selected,requestKey:`purpose-registration-${nonce}`}},sender)
      assert.equal(repeated.id,registration.id)
      assert.equal(sends.length,2)
      assert.deepEqual((await listLeads(pool,facilityId,{search:prospect.email})).rows[0].participationTags,['inquiry','free_trial'])
      const backToTrial=await createLeadInvitation(pool,{facilityId,leadId:prospect.id,userId:owner.id,
        body:{mode:'trial',children:[children[0]],selections:[],requestKey:`purpose-trial-again-${nonce}`}},sender)
      assert.equal(backToTrial.purpose,'trial')
      const oldHolds=(await db.query('SELECT status,reserved_until FROM scheduling_signup WHERE account_invite_id=$1',[registration.id])).rows
      assert.ok(oldHolds.length===1&&oldHolds.every(row=>row.status==='cancelled'&&row.reserved_until==null))
      assert.equal(Number((await db.query('SELECT pending_registration_holds($1) AS n',[purposeGroup.id])).rows[0].n),0)
      assert.equal((await db.query('SELECT converted_member_id FROM registrations WHERE id=$1',[prospect.id])).rows[0].converted_member_id,null)
      assert.equal(sends.length,3)
      }finally{await db.query('ROLLBACK TO SAVEPOINT invitation_purpose_case');await db.query('RELEASE SAVEPOINT invitation_purpose_case')}
    })
    await t.test('conversion sends one invitation and reserves two seats without accounts or charges',async()=>{
      invitation=await createLeadInvitation(pool,{facilityId,leadId:lead.id,userId:owner.id,body:{children,selections,requestKey:'same-request'}},{sendInvitation})
      assert.equal(invitation.status,'sent');assert.match(invitation.username,/^testparenti\d*$/)
      const holds=(await db.query('SELECT id,status,member_id FROM scheduling_signup WHERE account_invite_id=$1',[invitation.id])).rows
      assert.equal(holds.length,2);assert.ok(holds.every(row=>row.status==='pending_setup'&&row.member_id===null))
      assert.equal((await db.query('SELECT pending_registration_holds($1) AS n',[group.id])).rows[0].n,2)
      assert.equal((await db.query('SELECT converted_member_id FROM registrations WHERE id=$1',[lead.id])).rows[0].converted_member_id,null)
      const duplicate=await createLeadInvitation(pool,{facilityId,leadId:lead.id,userId:owner.id,body:{children,selections,requestKey:'same-request'}},{sendInvitation})
      assert.equal(duplicate.id,invitation.id);assert.equal(sendCount,1)
      assert.notEqual(await nextLeadUsername(db,'Testparent','Invite'),invitation.username)
      const listed=await listLeads(pool,facilityId,{search:lead.email});assert.equal(listed.rows[0].invitation.status,'sent')
    })
    await t.test('explicitly resending an invitation leaves the daily inquiry unchanged', async () => {
      const matchingInquiries = async () => (await loadDailyReportInquiries(pool, reportBounds))
        .filter(inquiry => inquiry.contactEmail === lead.email)
      const matchingRegistrations = async () => (await db.query('SELECT id, created_at FROM registrations WHERE email=$1 ORDER BY id', [lead.email])).rows
      const before = await matchingInquiries()
      const beforeRows = await matchingRegistrations()
      assert.deepEqual(before.map(inquiry => inquiry.id), [lead.id])
      assert.equal(before[0].contactType, 'Lead')
      assert.equal(beforeRows.length, 1)

      const beforeDelivery = sendCount
      await db.query("UPDATE registrations SET last_contacted_date='2001-01-01' WHERE id=$1",[lead.id])
      const lastContact = async () => (await db.query('SELECT last_contacted_date::text AS date FROM registrations WHERE id=$1',[lead.id])).rows[0].date
      await deliverLeadInvitation(pool, { facilityId, inviteId: invitation.id }, { sendInvitation })
      assert.equal(sendCount,beforeDelivery,'an idempotent read does not send another contact')
      assert.equal(await lastContact(),'2001-01-01')
      await deliverLeadInvitation(pool, { facilityId, inviteId: invitation.id, resend: true }, { sendInvitation:async()=>({sent:false}) })
      assert.equal(await lastContact(),'2001-01-01','failed delivery does not advance the last contact date')
      const resent = await deliverLeadInvitation(pool, { facilityId, inviteId: invitation.id, resend: true }, { sendInvitation })
      assert.equal(resent.id, invitation.id)
      assert.equal(sendCount, beforeDelivery + 1)
      const today=(await db.query("SELECT (CURRENT_TIMESTAMP AT TIME ZONE timezone)::date::text AS date FROM facility WHERE id=$1",[facilityId])).rows[0].date
      assert.equal(await lastContact(),today,'a real successful contact advances the date')
      assert.deepEqual(await matchingRegistrations(), beforeRows)
      assert.deepEqual(await matchingInquiries(), before)
    })
    await t.test('corrected email retries preserve holds and revoke the original credentials', async () => {
      await db.query('SAVEPOINT corrected_email')
      const original = captured
      try {
        const email = `corrected-${nonce}@example.test`
        const holds = (await db.query('SELECT id FROM scheduling_signup WHERE account_invite_id=$1 ORDER BY id', [invitation.id])).rows
        await saveLead(pool, facilityId, lead.id, { email }, { canonicalAccess: { userId: owner.id } })
        let corrected
        const resent = await deliverLeadInvitation(pool, { facilityId, inviteId: invitation.id, resend: true }, {
          sendInvitation: async args => { corrected = args; return { sent: true } },
        })
        assert.equal(resent.email, email)
        assert.equal(corrected.invite.pending_payload.guardian.email, email)
        assert.notEqual(corrected.token, original.token)
        assert.notEqual(corrected.password, original.password)
        await assert.rejects(() => openLeadRegistration(pool, invitation.id, { token: original.token, username: invitation.username, password: original.password }), /Invalid/)
        const opened = await openLeadRegistration(pool, invitation.id, { token: corrected.token, username: invitation.username, password: corrected.password })
        assert.equal(opened.guardian.email, email)
        assert.deepEqual((await db.query('SELECT id FROM scheduling_signup WHERE account_invite_id=$1 ORDER BY id', [invitation.id])).rows, holds)
        assert.ok((await db.query('SELECT email FROM scheduling_signup WHERE account_invite_id=$1', [invitation.id])).rows.every(row => row.email === email))
      } finally {
        await db.query('ROLLBACK TO SAVEPOINT corrected_email')
        await db.query('RELEASE SAVEPOINT corrected_email')
      }
    })
    await t.test('editing a sent invitation replaces details and holds, invalidates old links, and supports failed email retry', async () => {
      await db.query('SAVEPOINT edit_invitation')
      try {
        const body = { revision: 0, children: children.map(child => ({ ...child, lastName: 'Updated' })), selections,
          guardian: { firstName: 'Updated', lastName: 'Parent', email: `updated-${nonce}@example.test`, phone: '2025550102' }, instructions: 'Updated classes for your family.', holdDays: 14 }
        const old = captured
        let editedEmail
        const edited = await updateLeadInvitation(pool, { facilityId, inviteId: invitation.id, body, canReserve: true }, {
          sendInvitation: async args => { editedEmail = args; return { sent: false } },
        })
        assert.equal(edited.id, invitation.id)
        assert.equal(edited.status, 'failed')
        assert.equal(edited.revision, 1)
        assert.equal(edited.children[0].lastName, 'Updated')
        assert.equal(edited.guardian.firstName, 'Updated')
        assert.equal(edited.instructions, body.instructions)
        assert.equal((await db.query('SELECT pending_registration_holds($1) AS n', [group.id])).rows[0].n, 2)
        assert.equal((await db.query('SELECT count(*)::int AS n FROM account_invite WHERE registration_id=$1', [lead.id])).rows[0].n, 1)
        assert.ok((await db.query("SELECT last_name,email FROM scheduling_signup WHERE account_invite_id=$1 AND status='pending_setup'", [invitation.id])).rows.every(row => row.last_name === 'Updated' && row.email === body.guardian.email))
        assert.equal((await db.query('SELECT email FROM registrations WHERE id=$1', [lead.id])).rows[0].email, body.guardian.email)
        await assert.rejects(() => openLeadRegistration(pool, invitation.id, { token: old.token, username: invitation.username, password: old.password }), /Invalid registration link/)
        await assert.rejects(() => updateLeadInvitation(pool, { facilityId, inviteId: invitation.id, body, canReserve: true }), /changed/)
        const retried = await deliverLeadInvitation(pool, { facilityId, inviteId: invitation.id, resend: true }, { sendInvitation: async args => { assert.equal(args.token, editedEmail.token); return { sent: true } } })
        assert.equal(retried.status, 'sent')
        const opened = await openLeadRegistration(pool, invitation.id, { token: editedEmail.token, username: invitation.username, password: editedEmail.password })
        assert.equal(opened.instructions, body.instructions)
        assert.equal(opened.children[0].lastName, 'Updated')
        // Moving one reservation to another time releases both original places.
        const otherGroup = (await db.query('INSERT INTO scheduling_slot_group(form_id,max_participants,is_active) VALUES($1,1,TRUE) RETURNING id', [form.id])).rows[0]
        const otherSlot = (await db.query("INSERT INTO scheduling_time_slot(form_id,slot_group_id,day_of_week,start_time,end_time,is_active) VALUES($1,$2,2,'16:00','17:00',TRUE) RETURNING id", [form.id, otherGroup.id])).rows[0]
        const moved = await updateLeadInvitation(pool, { facilityId, inviteId: invitation.id, canReserve: true,
          body: { ...body, revision: 1, selections: [{ ...selections[0], timeSlotId: otherSlot.id }, { kind: 'program', programsId: program.id, childIndex: 1 }] },
        }, { sendInvitation: async () => ({ sent: true }) })
        assert.equal(moved.revision, 2)
        assert.equal((await db.query('SELECT pending_registration_holds($1) AS n', [group.id])).rows[0].n, 0)
        assert.equal((await db.query('SELECT pending_registration_holds($1) AS n', [otherGroup.id])).rows[0].n, 1)
        assert.equal(moved.selections[0].timeSlotId, Number(otherSlot.id))
      } finally {
        await db.query('ROLLBACK TO SAVEPOINT edit_invitation')
        await db.query('RELEASE SAVEPOINT edit_invitation')
      }
    })
    await t.test('invalid edits, capacity conflicts, missing permissions and closed invitations preserve the original request', async () => {
      const body = { revision: 0, children, selections, guardian: { firstName: lead.firstName, lastName: lead.lastName, email: lead.email, phone: lead.phone }, instructions: 'Do not save', holdDays: 7 }
      const before = (await db.query('SELECT * FROM account_invite WHERE id=$1', [invitation.id])).rows[0]
      const holds = (await db.query('SELECT * FROM scheduling_signup WHERE account_invite_id=$1 ORDER BY id', [invitation.id])).rows
      const noEmail = { sendInvitation: () => assert.fail('Rejected edits must not send email') }
      await assert.rejects(() => updateLeadInvitation(pool, { facilityId: -1, inviteId: invitation.id, body, canReserve: true }, noEmail), /not found/)
      await assert.rejects(() => updateLeadInvitation(pool, { facilityId, inviteId: invitation.id, body: { ...body, selections: [] } }, noEmail), /Scheduling permission/)
      await assert.rejects(() => updateLeadInvitation(pool, { facilityId, inviteId: invitation.id, canReserve: true, body: { ...body, children: [{ dateOfBirth: 'invalid' }] } }, noEmail), /birthday/)
      await assert.rejects(() => updateLeadInvitation(pool, { facilityId, inviteId: invitation.id, canReserve: true,
        body: { ...body, selections: [...selections, { ...selections[0], childIndex: null }] },
      }, noEmail), /reserved/)
      assert.deepEqual((await db.query('SELECT * FROM account_invite WHERE id=$1', [invitation.id])).rows[0], before)
      assert.deepEqual((await db.query('SELECT * FROM scheduling_signup WHERE account_invite_id=$1 ORDER BY id', [invitation.id])).rows, holds)
      for (const state of ["used_at=now()", "expires_at=now()-interval '1 day'"]) {
        await db.query('SAVEPOINT closed_edit')
        try {
          await db.query(`UPDATE account_invite SET ${state} WHERE id=$1`, [invitation.id])
          await assert.rejects(() => updateLeadInvitation(pool, { facilityId, inviteId: invitation.id, body, canReserve: true }, noEmail), /completed or expired/)
        } finally {
          await db.query('ROLLBACK TO SAVEPOINT closed_edit')
          await db.query('RELEASE SAVEPOINT closed_edit')
        }
      }
    })
    await t.test('pending seats cannot be taken by another admission path',async()=>{
      await rejectSql("INSERT INTO scheduling_signup(form_id,slot_group_id,time_slot_id,first_name,last_name,email,status) VALUES($1,$2,$3,'Other','Child','other@example.test','confirmed')",[form.id,group.id,slot.id],/reserved/)
      const invalidLead=await createLead(pool,facilityId,{firstName:'Other',lastName:'Family',email:`other-${nonce}@example.test`})
      await assert.rejects(()=>createLeadInvitation(pool,{facilityId,leadId:invalidLead.id,userId:owner.id,body:{children,selections}},{sendInvitation}),/reserved/)
    })
    await t.test('credentials and the invitation scope are required; emails contain setup links and class summaries',async()=>{
      await assert.rejects(()=>openLeadRegistration(pool,invitation.id,{token:captured.token,username:invitation.username,password:'wrong'}),/Incorrect/)
      await assert.rejects(()=>openLeadRegistration(pool,invitation.id,{token:'wrong',username:invitation.username,password:captured.password}),/Invalid/)
      session=await openLeadRegistration(pool,invitation.id,{token:captured.token,username:invitation.username,password:captured.password})
      assert.equal(session.children.length,2);assert.equal(session.waivers.length>0,true)
      let email
      await sendLeadRegistrationEmail({...captured,send:async args=>{email=args;return{sent:true}}})
      assert.equal(email.category,'parent_account_invitation')
      assert.match(email.text,/Finish your family account/);assert.match(email.text,/Coach suggested enrollment\(s\)/)
      assert.match(email.html,/Start registration/)
      assert.doesNotMatch(email.html,/selection=|Review reserved class|Review class selection/)
      assert.doesNotMatch(email.text,/selection=/)
      for (const selection of captured.invite.pending_payload.selections) {
        assert.ok(email.text.includes(`${selection.childName} · ${selection.label}`))
      }
      assert.ok(!Object.hasOwn(session,'temporary_password_hash'))
    })
    const payload=()=>({token:captured.token,session:session.session,primaryAdult:{firstName:'Testparent',lastName:'Invite',dateOfBirth:'1988-01-01',gender:'male',email:lead.email,phone:'2025550101',addressStreet:'100 Test Street',addressCity:'Albany',addressState:'NY',addressZip:'12207',username:invitation.username,password:'ReplacementPassword32!',confirmPassword:'ReplacementPassword32!'},additionalMembers:children.map(child=>({...child,emailSource:'parent',portalAccessRequested:false})),waivers:{signatureName:'Testparent Invite',acceptedTemplateIds:session.waivers.map(item=>Number(item.id)),paymentPolicyAcknowledged:true}})
    await t.test('trial setup precedes date selection, stays a lead, and books only a waived child without billing', async () => {
      await db.query('SAVEPOINT trial_invitation')
      try {
        const trialDate = (await db.query("SELECT ((clock_timestamp() AT TIME ZONE 'America/New_York')::date + 14)::text AS date")).rows[0].date
        const trialChild = { firstName: 'Trialchild', lastName: 'Invite', dateOfBirth: `${Number(trialDate.slice(0, 4)) - 10}-01-01`, gender: 'female' }
        const trialProgram = (await db.query("INSERT INTO programs(facility_id,name,display_name,is_active) VALUES($1,$2,'Fit & Flip',TRUE) RETURNING id", [facilityId, `Trial invite ${nonce}`])).rows[0]
        const trialClass = (await db.query("INSERT INTO program(facility_id,programs_id,category,name,display_name,age_min,age_max,is_active) VALUES($1,$2,(enum_range(NULL::program_category))[1],$3,'Cyclones (8-11)',8,11,TRUE) RETURNING id", [facilityId, trialProgram.id, `Trial Cyclones ${nonce}`])).rows[0]
        const trialForm = (await db.query('INSERT INTO scheduling_form(program_id,programs_id,title,is_active,start_date) VALUES($1,$2,$3,TRUE,CURRENT_DATE) RETURNING id', [trialClass.id, trialProgram.id, 'Trial invite class'])).rows[0]
        const trialGroup = (await db.query("INSERT INTO scheduling_slot_group(form_id,schedule_mode,max_participants,active_start,inherits_offering_dates,dates_tbd,is_active) VALUES($1,'date',8,CURRENT_DATE,FALSE,FALSE,TRUE) RETURNING id", [trialForm.id])).rows[0]
        await db.query("INSERT INTO scheduling_time_slot(form_id,slot_group_id,schedule_mode,specific_date,start_time,end_time,max_participants,active_start,dates_tbd,is_active,allow_free_trials) VALUES($1,$2,'date',$3,'12:00','13:00',8,CURRENT_DATE,FALSE,TRUE,TRUE)", [trialForm.id, trialGroup.id, trialDate])
        const prospect = await createLead(pool, facilityId, { firstName: 'Trialparent', lastName: 'Invite', email: `trialinvite-${nonce}@example.test`, inquiry: { campers: [trialChild] } })
        let trialMail
        const noEmail = { sendInvitation: () => assert.fail('A rejected trial invitation must not send email') }
        await assert.rejects(() => createLeadInvitation(pool, { facilityId, leadId: prospect.id, userId: owner.id,
          body: { mode: 'trial', selections } }, noEmail), /Trial dates are chosen after/)
        const invited = await createLeadInvitation(pool, { facilityId, leadId: prospect.id, userId: owner.id,
          body: { mode: 'trial', children: [trialChild] } }, { sendInvitation: async mail => { trialMail = mail; return { sent: true } } })
        assert.equal(invited.purpose, 'trial')
        assert.deepEqual(invited.selections, [])
        const proof = { token: trialMail.token, username: invited.username, password: trialMail.password }
        const opened = await openLeadRegistration(pool, invited.id, proof)
        assert.equal(opened.purpose, 'trial')
        const freeTrial = { program: 'fit-flip', slotGroupId: Number(trialGroup.id), classDate: trialDate, memberIndex: 1 }
        const bookBody = { token: proof.token, session: opened.session, freeTrial }
        await assert.rejects(() => bookLeadInvitationTrial(pool, invited.id, bookBody), /Complete your family information/)
        const completion = { ...payload(), token: proof.token, session: opened.session,
          primaryAdult: { ...payload().primaryAdult, firstName: 'Trialparent', email: prospect.email, username: invited.username },
          additionalMembers: [{ ...trialChild, emailSource: 'parent', portalAccessRequested: false }], enrollments: [] }
        await assert.rejects(() => completeLeadRegistration(pool, invited.id, { ...completion, enrollments: [{ memberIndex: 1 }] }), /Choose free trial dates after/)
        await assert.rejects(() => completeLeadRegistration(pool, invited.id, { ...completion, waivers: { ...completion.waivers, acceptedTemplateIds: [] } }), /required waivers/)
        const saved = await completeLeadRegistration(pool, invited.id, completion)
        assert.equal(saved.trialRegistration, true)
        assert.deepEqual(saved.pendingEnrollments, [])
        assert.equal(saved.trialChildren[0].memberId, saved.memberIds[1])
        assert.equal(saved.trialChildren[0].memberIndex, 1)
        const linked = (await db.query('SELECT member_id,trial_contact_member_id,converted_member_id,converted_at,lead_status,inquiry_source,campers FROM registrations WHERE id=$1', [prospect.id])).rows[0]
        assert.equal(linked.member_id, null)
        assert.equal(Number(linked.trial_contact_member_id), Number(saved.payerMemberId))
        assert.equal(linked.converted_member_id, null)
        assert.equal(linked.converted_at, null)
        assert.equal(linked.lead_status, 'qualified')
        assert.equal(linked.inquiry_source, prospect.inquiry.source)
        assert.equal(linked.campers[0].memberId, saved.memberIds[1])
        const trialLead=(await listLeads(pool, facilityId, { search: prospect.email })).rows[0]
        assert.equal(trialLead.status, 'qualified')
        assert.deepEqual(trialLead.participationTags,['inquiry','free_trial'])
        await assert.rejects(() => bookLeadInvitationTrial(pool, invited.id, { ...bookBody, token: 'bad' }), /Invalid registration link/)
        await assert.rejects(() => bookLeadInvitationTrial(pool, invited.id, { ...bookBody, session: 'bad' }), /sign in/)
        await assert.rejects(() => bookLeadInvitationTrial(pool, invited.id, { ...bookBody, freeTrial: { ...freeTrial, memberIndex: 0 } }), /Choose a child/)
        await assert.rejects(() => bookLeadInvitationTrial(pool, invited.id, { ...bookBody, freeTrial: { ...freeTrial, memberIndex: 2 } }), /from this trial invitation/)
        await db.query('SAVEPOINT trial_family_scope')
        await db.query('UPDATE member SET family_id=NULL WHERE id=$1', [saved.memberIds[1]])
        await assert.rejects(() => bookLeadInvitationTrial(pool, invited.id, bookBody), /no longer available in this family/)
        await db.query('ROLLBACK TO SAVEPOINT trial_family_scope')
        await db.query('RELEASE SAVEPOINT trial_family_scope')
        await db.query('SAVEPOINT trial_guardian_authority')
        await db.query('UPDATE parent_guardian_authority SET has_legal_authority=FALSE WHERE parent_member_id=$1 AND child_member_id=$2', [saved.payerMemberId, saved.memberIds[1]])
        await assert.rejects(() => bookLeadInvitationTrial(pool, invited.id, bookBody), /authorized parent or guardian/)
        await db.query('ROLLBACK TO SAVEPOINT trial_guardian_authority')
        await db.query('RELEASE SAVEPOINT trial_guardian_authority')
        await db.query('SAVEPOINT trial_current_waivers')
        await db.query('DELETE FROM member_waiver_acceptance WHERE member_id=$1', [saved.memberIds[1]])
        await assert.rejects(() => bookLeadInvitationTrial(pool, invited.id, bookBody), /waiver/i)
        await db.query('ROLLBACK TO SAVEPOINT trial_current_waivers')
        await db.query('RELEASE SAVEPOINT trial_current_waivers')
        const booking = await bookLeadInvitationTrial(pool, invited.id, bookBody)
        assert.equal(booking.status, 'confirmed')
        assert.equal(booking.memberId, saved.memberIds[1])
        assert.equal(booking.totalCents, 0)
        assert.equal(booking.className, 'Cyclones (8-11)')
        assert.equal(booking.trialBookings.length, 1)
        assert.equal((await bookLeadInvitationTrial(pool, invited.id, bookBody)).id, booking.id)
        const reopened = await openLeadRegistration(pool, invited.id, { ...proof, password: completion.primaryAdult.password })
        assert.equal(reopened.result.trialBookings[0].id, booking.id)
        assert.equal(reopened.result.trialBookings[0].classDate, trialDate)
        const listed = (await listLeads(pool, facilityId, { search: prospect.email })).rows[0]
        assert.equal(listed.status, 'qualified')
        assert.equal(listed.freeTrials[0].memberId, saved.memberIds[1])
        assert.equal(listed.freeTrials[0].className, 'Cyclones (8-11)')
        for (const table of ['billing_charge', 'billing_subscription', 'scheduling_signup']) {
          assert.equal((await db.query(`SELECT COUNT(*)::int AS count FROM ${table} WHERE member_id=ANY($1::bigint[])`, [saved.memberIds])).rows[0].count, 0)
        }
      } finally {
        await db.query('ROLLBACK TO SAVEPOINT trial_invitation')
        await db.query('RELEASE SAVEPOINT trial_invitation')
      }
    })
    await t.test('families add a class and reassign a reserved class while preserving both held places', async () => {
      await db.query('SAVEPOINT reassign_and_add_class')
      try {
        const extraClass = (await db.query("INSERT INTO program(facility_id,programs_id,category,name,display_name,is_active) VALUES($1,$2,(enum_range(NULL::program_category))[1],$3,$3,TRUE) RETURNING id", [facilityId, program.id, `Additional class ${nonce}`])).rows[0]
        const extraForm = (await db.query('INSERT INTO scheduling_form(program_id,programs_id,title,is_active) VALUES($1,$2,$3,TRUE) RETURNING id', [extraClass.id, program.id, 'Additional invitation class'])).rows[0]
        const extraGroup = (await db.query('INSERT INTO scheduling_slot_group(form_id,max_participants,is_active) VALUES($1,10,TRUE) RETURNING id', [extraForm.id])).rows[0]
        const extraSlot = (await db.query("INSERT INTO scheduling_time_slot(form_id,slot_group_id,day_of_week,start_time,end_time,is_active) VALUES($1,$2,2,'16:00','17:00',TRUE) RETURNING id", [extraForm.id, extraGroup.id])).rows[0]
        const originalEnrollment = { programsId: program.id, classEventId: klass.id, schedulingFormId: form.id, slotGroupId: group.id, timeSlotId: slot.id, enrollmentStartDate }
        const completed = await completeLeadRegistration(pool, invitation.id, {
          ...payload(),
          enrollments: [
            { ...originalEnrollment, memberIndex: 2 },
            { ...originalEnrollment, memberIndex: 0 },
            { programsId: program.id, classEventId: extraClass.id, schedulingFormId: extraForm.id, slotGroupId: extraGroup.id, timeSlotId: extraSlot.id, enrollmentStartDate, memberIndex: 1 },
          ],
        })
        assert.equal(completed.pendingEnrollments.length, 3)
        assert.deepEqual(completed.pendingEnrollments.map(item => item.memberId), [completed.memberIds[2], completed.memberIds[0], completed.memberIds[1]])
        assert.equal(completed.pendingEnrollments[2].classEventId, Number(extraClass.id))
        const holds = (await db.query('SELECT status,member_id,invite_child_index FROM scheduling_signup WHERE account_invite_id=$1 ORDER BY invite_child_index', [invitation.id])).rows
        assert.deepEqual(holds.map(row => ({ status: row.status, memberId: Number(row.member_id), childIndex: row.invite_child_index })), [
          { status: 'pending_setup', memberId: completed.memberIds[0], childIndex: 0 },
          { status: 'pending_setup', memberId: completed.memberIds[2], childIndex: 1 },
        ])
        assert.equal((await db.query('SELECT pending_registration_holds($1) AS n', [group.id])).rows[0].n, 2)
      } finally {
        await db.query('ROLLBACK TO SAVEPOINT reassign_and_add_class')
        await db.query('RELEASE SAVEPOINT reassign_and_add_class')
      }
    })
    await t.test('setup requires replacing the temporary password and is idempotent',async()=>{
      const same=payload();same.primaryAdult.password=captured.password;same.primaryAdult.confirmPassword=captured.password
      await assert.rejects(()=>completeLeadRegistration(pool,invitation.id,same),/new password/)
      const completion=payload()
      const chosenUsername=`testparent${nonce}`
      Object.assign(completion.primaryAdult, {username:` ${chosenUsername} `, email:` ${lead.email.toUpperCase()} `, phone:'+1 (202) 555-0101'})
      result=await completeLeadRegistration(pool,invitation.id,completion)
      assert.equal(result.memberIds.length,3);assert.equal(result.pendingEnrollments.length,2)
      assert.deepEqual(await completeLeadRegistration(pool,invitation.id,completion),JSON.parse(JSON.stringify(result)))
      await assert.rejects(() => completeLeadRegistration(pool,invitation.id,payload()), /already set up/)
      await assert.rejects(() => completeLeadRegistration(pool,invitation.id,{
        ...completion, primaryAdult:{ ...completion.primaryAdult, password:'DifferentPassword!' },
      }), /already set up/)
      assert.deepEqual((await listLeads(pool,facilityId,{search:lead.email})).rows,[])
      const linkedLead=(await listLeads(pool,facilityId,{search:lead.email,converted:'true'})).rows[0]
      assert.equal(linkedLead.convertedMemberId,Number(result.payerMemberId))
      assert.equal(linkedLead.invitation.status,'completed')
      const reportInquiries = await loadDailyReportInquiries(pool, reportBounds)
      assert.equal(reportInquiries.find(inquiry => inquiry.id === lead.id)?.contactType, 'Member')
      const login=(await db.query('SELECT u.id,u.email,u.username,u.phone FROM app_user u JOIN member m ON m.app_user_id=u.id WHERE m.id=$1',[result.payerMemberId])).rows[0]
      assert.equal(login.email,lead.email);assert.equal(login.username,chosenUsername);assert.equal(login.phone,'202-555-0101')
      for(const identifier of [chosenUsername,lead.email.toUpperCase(),'+1 (202) 555-0101']){
        const candidates = await findActiveMemberLoginCandidates(db, identifier)
        assert.deepEqual(candidates.map(candidate => candidate.id), [login.id])
        assert.equal(await bcrypt.compare(completion.primaryAdult.password, candidates[0].password_hash), true)
        assert.equal(await bcrypt.compare(captured.password, candidates[0].password_hash), false)
        const resumed=await openLeadRegistration(pool,invitation.id,{token:captured.token,username:identifier,password:completion.primaryAdult.password})
        assert.equal(resumed.completed,true)
      }
      assert.equal((await loadCanonicalAccessContext(db, login.id))?.portalAccess.member, true)
      assert.deepEqual(await findActiveMemberLoginCandidates(db, invitation.username), [])
      await assert.rejects(()=>openLeadRegistration(pool,invitation.id,{token:captured.token,username:invitation.username,password:captured.password}),/Incorrect/)
      await db.query('SAVEPOINT duplicate_phone_login')
      try {
        await db.query("INSERT INTO app_user (facility_id, role, full_name, username, phone) VALUES ($1, 'MEMBER_ATHLETE', 'Other phone user', $2, '1-202-555-0101')",[facilityId,`otherphone${nonce}`])
        await assert.rejects(()=>openLeadRegistration(pool,invitation.id,{token:captured.token,username:'2025550101',password:completion.primaryAdult.password}),/Incorrect/)
      } finally {
        await db.query('ROLLBACK TO SAVEPOINT duplicate_phone_login')
        await db.query('RELEASE SAVEPOINT duplicate_phone_login')
      }
      const holds=(await db.query('SELECT id,status,member_id FROM scheduling_signup WHERE account_invite_id=$1 ORDER BY invite_child_index',[invitation.id])).rows
      assert.deepEqual(holds.map(row=>Number(row.member_id)),result.memberIds.slice(1))
      assert.ok(holds.every(row=>row.status==='pending_setup'))
      const after=(await db.query('SELECT (SELECT count(*) FROM billing_charge) AS charges,(SELECT count(*) FROM billing_payment) AS payments,(SELECT count(*) FROM billing_subscription) AS subscriptions')).rows[0]
      assert.deepEqual(after,beforeBilling)
    })
    await t.test('family preview prices both children together and rejects the wrong payer', async () => {
      await db.query('SAVEPOINT family_preview')
      try {
        await db.query('UPDATE scheduling_form SET class_monthly_price_cents=15000 WHERE id=$1', [form.id])
        const account = (await db.query('SELECT * FROM family_billing_account WHERE payer_member_id=$1', [result.payerMemberId])).rows[0]
        const batches = result.pendingEnrollments.map(item => ({
          signupAuthToken: issueSignupAuthToken({ formId: form.id, memberId: item.memberId, email: lead.email,
            actorMemberId: result.payerMemberId, familyBillingAccountId: Number(account.id), programsId: program.id }),
          signups: [{ lineType: 'slot', formId: Number(form.id), slotGroupId: Number(group.id), timeSlotId: Number(slot.id), enrollmentStartDate }],
          responses: {},
        }))
        const combined = await previewFamilyEnrollmentOrder(pool, { account, memberId: result.payerMemberId, batches })
        assert.equal(combined.newSignups.length, 2)
        assert.equal(combined.newSignupMonthlyTotal, 300)
        assert.deepEqual(combined.familyOrders.map(order => order.memberId), result.memberIds.slice(1))
        assert.equal(new Set(combined.newSignups.map(item => item.slotKey)).size, 2)
        assert.equal(combined.firstMonth.totalCents, combined.familyOrders.reduce((total, order) => total + order.preview.firstMonth.totalCents, 0))
        assert.equal(combined.additionalFees.totalOneTimeCents, combined.familyOrders.reduce((total, order) => total + order.preview.additionalFees.totalOneTimeCents, 0))
        await assert.rejects(() => previewFamilyEnrollmentOrder(pool, { account, memberId: result.memberIds[1], batches }), /session|payer|household|authority/i)
      } finally { await db.query('ROLLBACK TO SAVEPOINT family_preview'); await db.query('RELEASE SAVEPOINT family_preview') }
    })
    await t.test('free family checkout rolls back every child on failure and completes once on retry', async () => {
      await db.query('SAVEPOINT family_atomic_checkout')
      try {
        await db.query('UPDATE scheduling_form SET class_monthly_price_cents=15000 WHERE id=$1', [form.id])
        await db.query('UPDATE additional_fee SET active=FALSE WHERE facility_id=$1 OR facility_id IS NULL', [facilityId])
        const account = (await db.query('SELECT * FROM family_billing_account WHERE payer_member_id=$1', [result.payerMemberId])).rows[0]
        await db.query(`INSERT INTO discount_rule(facility_id,name,type,amount_type,amount_value,config)
          VALUES($1,'Local free family fixture','free_classes','percent',10000,$2)`,
          [facilityId, JSON.stringify({ benefit_type: 'class_offering', lifetime_owner_waiver: true,
            eligibility_rules: [{ field: 'family_id', operator: 'in', value: [Number(account.family_id)] }] })])
        const batches = await normalizeFamilyEnrollmentBatches(pool, { account, memberId: result.payerMemberId,
          batches: result.pendingEnrollments.map(item => ({
            signupAuthToken: issueSignupAuthToken({ formId: form.id, memberId: item.memberId, email: lead.email,
              actorMemberId: result.payerMemberId, familyBillingAccountId: Number(account.id), programsId: program.id }),
            signups: [{ lineType: 'slot', formId: Number(form.id), slotGroupId: Number(group.id), timeSlotId: Number(slot.id), enrollmentStartDate }], responses: {},
          })) })
        const preview = await buildFamilyEnrollmentOrderPreview(pool, batches)
        const options = { account, enrolledMemberId: batches[0].memberId, payerMemberId: result.payerMemberId,
          batchPayload: { ...batches[0].payload, familyBatches: batches }, requestKey: `family-test-${nonce}`, requestFingerprint: 'a'.repeat(64),
          loadPreview: async () => preview }
        const invalidBatches = structuredClone(batches)
        invalidBatches[1].payload.signups[0].timeSlotId = 2147483647
        await assert.rejects(() => createAndBindEnrollmentCheckoutSession(pool, {}, { ...options,
          batchPayload: { ...options.batchPayload, familyBatches: invalidBatches } }))
        const statuses = async () => (await db.query('SELECT status FROM scheduling_signup WHERE account_invite_id=$1 ORDER BY id', [invitation.id])).rows.map(row => row.status)
        assert.deepEqual(await statuses(), ['pending_setup', 'pending_setup'])
        const saved = await createAndBindEnrollmentCheckoutSession(pool, {}, options)
        assert.equal(saved.alreadyCompleted, true)
        assert.deepEqual(await statuses(), ['confirmed', 'confirmed'])
        const replay = await createAndBindEnrollmentCheckoutSession(pool, {}, options)
        assert.equal(replay.alreadyCompleted, true)
        assert.deepEqual(await statuses(), ['confirmed', 'confirmed'])
      } finally { await db.query('ROLLBACK TO SAVEPOINT family_atomic_checkout'); await db.query('RELEASE SAVEPOINT family_atomic_checkout') }
    })
    await t.test('drop-in registration requires a settled allocation to its own tuition charge', async () => {
      await db.query('SAVEPOINT drop_in_checkout')
      try {
        const memberId = result.memberIds[1]
        const bookingDate = '2030-01-07' // The fixture class meets on Mondays.
        const account = (await db.query('SELECT id FROM family_billing_account WHERE payer_member_id=$1', [result.payerMemberId])).rows[0]
        const booking = (await db.query(`INSERT INTO drop_in_registration
          (member_id,form_id,slot_group_id,class_date,first_name,last_name,email,amount_cents,base_price_cents,status)
          VALUES($1,$2,$3,$4,'Casey','Invite',$5,3500,3500,'payment_pending') RETURNING id`,
        [memberId, form.id, group.id, bookingDate, lead.email])).rows[0]
        const charge = (await db.query(`INSERT INTO billing_charge
          (family_billing_account_id,member_id,source_type,source_id,description,amount_cents,charge_type,billing_interval)
          VALUES($1,$2,'drop_in',$3,'Test drop-in',3500,'one_time','one_time') RETURNING id`,
        [account.id, memberId, String(booking.id)])).rows[0]
        const payment = (await db.query(`INSERT INTO billing_payment (family_billing_account_id,amount_cents,external_status)
          VALUES($1,3500,'processing') RETURNING id`, [account.id])).rows[0]
        await db.query(`INSERT INTO billing_payment_application (billing_payment_id,billing_charge_id,amount_cents,application_kind)
          VALUES($1,$2,3500,'application')`, [payment.id, charge.id])
        assert.deepEqual(await confirmPaidDropIns(db, account.id, booking.id), [])
        await db.query("UPDATE billing_payment SET external_status='succeeded' WHERE id=$1", [payment.id])
        await db.query('INSERT INTO scheduling_day_cancellation(facility_id,occurrence_date) VALUES($1,$2)', [facilityId,bookingDate])
        assert.deepEqual(await confirmPaidDropIns(db, account.id, booking.id), [], 'settled money must not reopen a canceled day')
        assert.equal((await db.query('SELECT status FROM drop_in_registration WHERE id=$1',[booking.id])).rows[0].status,'payment_pending')
        assert.equal((await db.query('SELECT external_status FROM billing_payment WHERE id=$1',[payment.id])).rows[0].external_status,'succeeded')
        await db.query('DELETE FROM scheduling_day_cancellation WHERE facility_id=$1 AND occurrence_date=$2',[facilityId,bookingDate])
        await db.query('INSERT INTO scheduling_occurrence_cancellation(time_slot_id,occurrence_date) VALUES($1,$2)', [slot.id,bookingDate])
        assert.deepEqual(await confirmPaidDropIns(db, account.id, booking.id), [], 'settled money must not reopen an individually canceled session')
        await db.query('DELETE FROM scheduling_occurrence_cancellation WHERE time_slot_id=$1 AND occurrence_date=$2',[slot.id,bookingDate])
        assert.deepEqual(await confirmPaidDropIns(db, account.id, booking.id), [Number(booking.id)])
        assert.deepEqual(await confirmPaidDropIns(db, account.id, booking.id), [])
      } finally {
        await db.query('ROLLBACK TO SAVEPOINT drop_in_checkout')
        await db.query('RELEASE SAVEPOINT drop_in_checkout')
      }
    })
    await t.test('checkout adopts the held signup and uses the guardian contact for a child without email',async()=>{
      const hold=(await db.query('SELECT id FROM scheduling_signup WHERE account_invite_id=$1 AND invite_child_index=0',[invitation.id])).rows[0]
      const child=(await db.query('SELECT email FROM member WHERE id=$1',[result.memberIds[1]])).rows[0]
      assert.equal(child.email,null)
      const admission=await insertSignupForMember(db,{formId:form.id,formRow:form,slotGroupId:group.id,memberId:result.memberIds[1],responses:{first_name:'Casey',last_name:'Invite',email:child.email},firstOccurrenceId:slot.id,formTitle:form.title,mandateWaiver:false,enrollmentStartDate})
      assert.equal(Number(admission.signupId),Number(hold.id));assert.equal(admission.signupStatus,'confirmed')
      assert.equal(admission.signupRow.email,lead.email)
      assert.equal((await db.query('SELECT count(*)::int AS n FROM scheduling_signup WHERE account_invite_id=$1',[invitation.id])).rows[0].n,2)
      const again=await openLeadRegistration(pool,invitation.id,{token:captured.token,username:lead.email,password:'ReplacementPassword32!'})
      assert.equal(again.result.pendingEnrollments.length,1)
    })
    await t.test('failed delivery keeps one retryable invitation; expiration releases capacity',async()=>{
      const second=await createLead(pool,facilityId,{firstName:'Testparent',lastName:'Invite',email:`retry-${nonce}@example.test`})
      const failed=await createLeadInvitation(pool,{facilityId,leadId:second.id,userId:owner.id,body:{}},{sendInvitation:async()=>({sent:false})})
      assert.equal(failed.status,'failed');assert.notEqual(failed.username,`testparent${nonce}`)
      const correctedEmail = `retry-corrected-${nonce}@example.test`
      await saveLead(pool,facilityId,second.id,{email:correctedEmail},{canonicalAccess:{userId:owner.id}})
      const retried=await createLeadInvitation(pool,{facilityId,leadId:second.id,userId:owner.id,body:{}},{sendInvitation:async({invite})=>{assert.equal(invite.invitee_email,correctedEmail);return {sent:true}}})
      assert.equal(retried.id,failed.id);assert.equal(retried.status,'sent')
      await db.query("UPDATE scheduling_signup SET reserved_until=now()-interval '1 minute' WHERE account_invite_id=$1 AND status='pending_setup'",[invitation.id])
      assert.equal((await db.query('SELECT pending_registration_holds($1) AS n',[group.id])).rows[0].n,0)
    })
    await t.test('lead form edits preserve original notes and store birthdays',async()=>{
      await saveLead(pool,facilityId,lead.id,{inquiry:{campers:[{...children[0],dateOfBirth:'2015-06-15'}],athleteAge:8,childAges:[8,6]},message:'Updated inquiry'}, {canonicalAccess:{userId:owner.id}})
      const saved=(await listLeads(pool,facilityId,{search:lead.email,converted:'true'})).rows[0]
      assert.equal(saved.inquiry.campers[0].dateOfBirth,'2015-06-15')
      assert.equal(saved.inquiry.athleteAge,8);assert.deepEqual(saved.inquiry.childAges,[8,6])
      await assert.rejects(()=>saveLead(pool,facilityId,lead.id,{inquiry:{campers:[{dateOfBirth:'2025-02-30',gender:'female'}]}},{}),/valid birthday/)
    })
    await t.test('linking a lead to an existing member retires its invite and keeps its history', async () => {
      const prospect = await createLead(pool,facilityId,{firstName:'Existing',lastName:'Member',email:`existing-${nonce}@example.test`})
      const pending = await createLeadInvitation(pool,{facilityId,leadId:prospect.id,userId:owner.id,body:{}},{sendInvitation})
      const proof = { token: captured.token, username: pending.username, password: captured.password }
      const opened = await openLeadRegistration(pool,pending.id,proof)
      const linked = await convertLead(pool,{facilityId,leadId:prospect.id,userId:owner.id,body:{memberId:result.payerMemberId}})
      assert.equal(linked.memberId,Number(result.payerMemberId))
      assert.deepEqual((await listLeads(pool,facilityId,{search:prospect.email})).rows,[])
      assert.equal((await listLeads(pool,facilityId,{search:prospect.email,converted:'true'})).rows[0].convertedMemberId,Number(result.payerMemberId))
      await assert.rejects(() => completeLeadRegistration(pool,pending.id,{token:proof.token,session:opened.session}),/no longer open|already has an account/)
    })
    await t.test('invited parents see current class times instead of ended offerings', async () => {
      const closedVisit = (await db.query("INSERT INTO scheduling_slot_group(form_id,schedule_mode,max_participants,is_active) VALUES($1,'date',0,TRUE) RETURNING id", [form.id])).rows[0]
      await db.query("INSERT INTO scheduling_time_slot(form_id,slot_group_id,schedule_mode,specific_date,start_time,end_time,max_participants,is_active) VALUES($1,$2,'date',CURRENT_DATE+1,'14:00','15:00',0,TRUE)", [form.id, closedVisit.id])
      const expiredGroup = (await db.query('INSERT INTO scheduling_slot_group(form_id,max_participants,is_active,active_end) VALUES($1,2,TRUE,CURRENT_DATE-1) RETURNING id', [form.id])).rows[0]
      await db.query("INSERT INTO scheduling_time_slot(form_id,slot_group_id,day_of_week,start_time,end_time,is_active) VALUES($1,$2,1,'14:00','15:00',TRUE)", [form.id, expiredGroup.id])
      const routes = new Map()
      registerFamilySignupRoutes({ get: (path, handler) => routes.set(path, handler), post() {} }, pool)
      const loadCatalog = async (path, params, query) => {
        let payload
        const response = { status: () => response, json: value => { payload = value } }
        await routes.get(path)({ params, query }, response)
        assert.equal(payload.success, true, payload.message)
        return payload.data
      }
      const query = { leadRegistration: '1' }
      const classes = await loadCatalog('/api/signup/catalog/programs/:programsId/classes', { programsId: program.id }, query)
      assert.deepEqual(classes.map(item => item.id), [Number(klass.id)])
      const offerings = await loadCatalog('/api/signup/catalog/classes/:classEventId/offerings', { classEventId: klass.id }, query)
      assert.deepEqual(offerings.scheduleOptions.map(item => item.slotGroupId), [Number(group.id)])
      const all = await loadCatalog('/api/signup/catalog/classes/:classEventId/offerings', { classEventId: klass.id }, {})
      assert.ok(!all.scheduleOptions.some(item => item.slotGroupId === Number(closedVisit.id)))
    })
    await t.test('parent completes missing family, class, and date details in one invitation', async () => {
      const familyLead = await createLead(pool, facilityId, {
        firstName: 'Parent', lastName: 'Partial', email: `partial-${nonce}@example.test`,
      })
      const laterGroup = (await db.query('INSERT INTO scheduling_slot_group(form_id,max_participants,is_active) VALUES($1,4,TRUE) RETURNING id', [form.id])).rows[0]
      const laterSlot = (await db.query("INSERT INTO scheduling_time_slot(form_id,slot_group_id,day_of_week,start_time,end_time,is_active) VALUES($1,$2,2,'17:00','18:00',TRUE) RETURNING id", [form.id, laterGroup.id])).rows[0]
      const invitation = await createLeadInvitation(pool, {
        facilityId, leadId: familyLead.id, userId: owner.id,
        body: {
          children: [{ firstName: 'Casey' }],
          selections: [
            { kind: 'reserved', programsId: program.id, classEventId: klass.id, timeSlotId: laterSlot.id },
            { kind: 'class', childIndex: 0, programsId: program.id, classEventId: klass.id, enrollmentStartDate },
            { kind: 'program', programsId: program.id },
          ],
        },
      }, { sendInvitation })
      const holdBefore = (await db.query('SELECT member_id,invite_child_index,enrollment_start_date FROM scheduling_signup WHERE account_invite_id=$1', [invitation.id])).rows[0]
      assert.deepEqual(holdBefore, { member_id: null, invite_child_index: null, enrollment_start_date: null })
      assert.equal((await db.query('SELECT pending_registration_holds($1) AS n', [laterGroup.id])).rows[0].n, 1)
      await db.query('SAVEPOINT cancel_hold')
      await db.query("UPDATE scheduling_signup SET status='cancelled' WHERE account_invite_id=$1", [invitation.id])
      assert.equal((await db.query('SELECT pending_registration_holds($1) AS n', [laterGroup.id])).rows[0].n, 0)
      await db.query('ROLLBACK TO SAVEPOINT cancel_hold')
      await db.query('RELEASE SAVEPOINT cancel_hold')
      const credentials = { token: captured.token, username: invitation.username, password: captured.password }
      const opened = await openLeadRegistration(pool, invitation.id, credentials)
      assert.equal(opened.guardian.phone, '')
      assert.equal(opened.children[0].firstName, 'Casey')
      assert.equal(opened.children[0].dateOfBirth, '')
      assert.equal(opened.selections[0].childIndex, null)
      assert.equal(opened.selections[1].enrollmentStartDate, enrollmentStartDate)

      const enrollment = { programsId: program.id, classEventId: klass.id, schedulingFormId: form.id, slotGroupId: laterGroup.id, timeSlotId: laterSlot.id, enrollmentStartDate }
      const completion = {
        ...payload(), session: opened.session, primaryAdult: { ...payload().primaryAdult, firstName: 'Parent', lastName: 'Partial', email: familyLead.email, username: invitation.username },
        additionalMembers: payload().additionalMembers.map(child => ({ ...child, gender: 'prefer-not-to-say' })),
        enrollments: [0, 1, 2].map(memberIndex => ({ ...enrollment, memberIndex })),
      }
      await assert.rejects(() => completeLeadRegistration(pool, invitation.id, {
        ...completion, enrollments: [{ ...enrollment, memberIndex: 0, enrollmentStartDate: '' }, ...completion.enrollments.slice(1)],
      }), /Enter an enrollment start date/)
      await assert.rejects(() => completeLeadRegistration(pool, invitation.id, {
        ...completion, enrollments: [{ ...enrollment, memberIndex: 0, timeSlotId: slot.id }, ...completion.enrollments.slice(1)],
      }), /unavailable for the selected start date/)
      for (const memberIndex of [0, 1]) {
        const missingGender = structuredClone(completion)
        if (memberIndex === 0) missingGender.primaryAdult.gender = ''
        else missingGender.additionalMembers[0].gender = ''
        await assert.rejects(() => completeLeadRegistration(pool, invitation.id, missingGender), /Gender is required/)
      }
      for (const scenario of ['remove-all', 'change-time', 'retain-after-removal']) {
        await db.query('SAVEPOINT edit_invited_classes')
        try {
          const changed = scenario === 'remove-all' ? [] : scenario === 'change-time'
            ? [{ ...enrollment, memberIndex: 0, slotGroupId: group.id, timeSlotId: slot.id }]
            : [{ ...enrollment, memberIndex: 2 }]
          const edited = await completeLeadRegistration(pool, invitation.id, { ...completion, enrollments: changed })
          assert.equal(edited.pendingEnrollments.length, changed.length)
          const holds = (await db.query('SELECT status,member_id FROM scheduling_signup WHERE account_invite_id=$1 ORDER BY id', [invitation.id])).rows
          if (scenario === 'retain-after-removal') {
            assert.equal(holds.filter(row => row.status === 'pending_setup').length, 1)
            assert.equal(Number(holds.find(row => row.status === 'pending_setup').member_id), edited.memberIds[2])
          } else assert.ok(holds.every(row => row.status === 'cancelled'))
        } finally {
          await db.query('ROLLBACK TO SAVEPOINT edit_invited_classes')
          await db.query('RELEASE SAVEPOINT edit_invited_classes')
        }
      }
      const saved = await completeLeadRegistration(pool, invitation.id, completion)
      assert.equal(saved.enrollmentsPrepared, true)
      assert.deepEqual(saved.pendingEnrollments.map(item => item.memberId), saved.memberIds)
      const holdAfter = (await db.query('SELECT member_id,enrollment_start_date::text FROM scheduling_signup WHERE account_invite_id=$1', [invitation.id])).rows[0]
      assert.equal(Number(holdAfter.member_id), Number(saved.payerMemberId))
      assert.equal(holdAfter.enrollment_start_date, enrollmentStartDate)

      const admission = await insertSignupForMember(db, { formId: form.id, formRow: form, slotGroupId: laterGroup.id, memberId: saved.memberIds[1],
        responses: { first_name: 'Casey', last_name: 'Invite' }, firstOccurrenceId: laterSlot.id,
        formTitle: form.title, mandateWaiver: false, enrollmentStartDate })
      assert.equal(admission.signupRow.email, familyLead.email)
      const reopened = await openLeadRegistration(pool, invitation.id, { ...credentials, password: completion.primaryAdult.password })
      assert.deepEqual(reopened.result.pendingEnrollments.map(item => item.memberId), [saved.memberIds[0], saved.memberIds[2]])
    })
    await t.test('program archiving is blocked until all active classes are closed',async()=>{
      await rejectSql('UPDATE programs SET archived=TRUE WHERE id=$1',[program.id],/active classes/)
      await rejectSql('UPDATE program SET archived=TRUE,is_active=FALSE WHERE id=$1',[klass.id],/Disenroll active students/)
      await db.query("UPDATE scheduling_signup SET status='cancelled' WHERE form_id IN (SELECT id FROM scheduling_form WHERE program_id=$1) AND status IN ('confirmed','paused','waitlisted')", [klass.id])
      await db.query('UPDATE program SET archived=TRUE,is_active=FALSE WHERE id=$1',[klass.id])
      await db.query('UPDATE programs SET archived=TRUE WHERE id=$1',[program.id])
      await rejectSql('UPDATE program SET archived=FALSE,is_active=TRUE WHERE id=$1',[klass.id],/Restore the program/)
      assert.equal((await db.query('SELECT count(*)::int AS n FROM scheduling_signup WHERE account_invite_id=$1',[invitation.id])).rows[0].n,2)
    })
  } finally {await db.query('ROLLBACK');await db.end()}
})
