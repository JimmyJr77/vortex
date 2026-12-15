import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import pg from 'pg'
import { validateRehearsalDatabaseUrl } from '../migrationAudit.js'
import { sendMailboxMessage, readConversation } from '../leadMailbox.js'
import { approveTemplate, listTemplates } from '../leadMailboxContent.js'
import { pipelineDetail } from '../leadPipeline.js'

const connectionString=process.env.NEW_ADMIN_TEST_DATABASE_URL
if (connectionString) validateRehearsalDatabaseUrl(connectionString,{nodeEnv:'development'})

test('approved outreach appears once in the real pipeline and consent is rechecked after connection',
  {skip:!connectionString},async()=>{
    const db = new pg.Client({connectionString})
    await db.connect()
    const one = async (sql,values=[]) => (await db.query(sql,values)).rows[0]
    const client={query:(sql,params)=>db.query(({BEGIN:'SAVEPOINT sender',ROLLBACK:'ROLLBACK TO SAVEPOINT sender',
      COMMIT:'RELEASE SAVEPOINT sender'})[sql] || sql,params),release(){}}
    const pool={connect:async()=>client,query:db.query.bind(db)}
    try {
      await db.query('BEGIN')
      for (const name of ['882_lead_trial_contact_identity','883_lead_last_contacted_date','888_staff_reissued_free_trials',
        '890_family_enrollment_requests','891_crm_follow_up','892_crm_trial_attendance','895_account_identity_consolidation',
        '898_family_lead_pipeline','899_lead_mailbox']) {
        await db.query(await readFile(new URL('../../migrations/'+name+'.sql',import.meta.url),'utf8'))
      }
      const staff=await one('SELECT user_id,facility_id FROM v_app_user_access_context WHERE is_active AND can_access_admin_portal LIMIT 1')
      const actor={userId:Number(staff.user_id),facilityId:Number(staff.facility_id),canTriage:true}
      const options={address:'team@example.test',sendingEnabled:true,configured:true}
      const create=async()=>{
        const email=randomUUID()+'@example.test'
        const lead=await one(`INSERT INTO registrations(facility_id,first_name,last_name,email,submitter_role,newsletter_consent_at,newsletter_consent_email)
          VALUES ($1,'Fixture','Family',$2::text,'Parent/Guardian',now(),$2::text) RETURNING id`,[actor.facilityId,email])
        return {target:{kind:'lead',id:Number(lead.id)},requestId:randomUUID(),body:'Here are the class times.',subject:'Class times',email}
      }
      const first=await create()
      const template=(await listTemplates(db,actor.facilityId,true)).rows.find(t=>t.status==='draft')
      let sends=0
      const gmail={send:async()=>{sends++;return {id:randomUUID(),threadId:randomUUID()}}}
      const provider={options,connect:async()=>gmail}
      first.templateId=template.id
      await assert.rejects(sendMailboxMessage(pool,actor,first,provider),/no longer approved/)
      await approveTemplate(pool,actor,template.id,'approved')
      const receipt=await sendMailboxMessage(pool,actor,first,provider)
      assert.equal(receipt.status,'sent')
      assert.deepEqual(await sendMailboxMessage(pool,actor,first,provider),receipt)
      assert.equal((await readConversation(db,actor,receipt.threadId)).messages.length,1)
      const current=await pipelineDetail(db,actor.facilityId,'lead:'+first.target.id)
      assert.ok(current.lastContactOn)
      const second=await create()
      const revoke=async()=>{
        await db.query(`INSERT INTO crm_email_preference(facility_id,recipient_email,status,source,evidence)
          VALUES($1,$2,'opted_out','staff','Requested by phone')`,[actor.facilityId,second.email])
        return gmail
      }
      await assert.rejects(sendMailboxMessage(pool,actor,second,{options,connect:revoke}),/opted out/)
      assert.equal(sends,1)
    } finally {
      await db.query('ROLLBACK')
      await db.end()
    }
  })
