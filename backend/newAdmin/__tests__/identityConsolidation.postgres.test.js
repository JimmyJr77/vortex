import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import pg from 'pg'
import {randomUUID} from 'node:crypto'
import {validateRehearsalDatabaseUrl} from '../migrationAudit.js'
import {listLeads,leadNotes} from '../leads.js'
import {loadCanonicalLeadGroup} from '../leadDeduplication.js'

const connectionString=process.env.NEW_ADMIN_TEST_DATABASE_URL
if(connectionString)validateRehearsalDatabaseUrl(connectionString,{nodeEnv:'development'})
test('reviewed consolidations keep source history, hide superseded child slots and protect retired profiles',{skip:!connectionString},async()=>{
  const db=new pg.Client({connectionString});await db.connect()
  const one=async(sql,args=[])=>(await db.query(sql,args)).rows[0]
  try {
    await db.query('BEGIN')
    for(const filename of ['882_lead_trial_contact_identity.sql','883_lead_last_contacted_date.sql','895_account_identity_consolidation.sql']) {
      await db.query(await fs.readFile(new URL(`../../migrations/${filename}`,import.meta.url),'utf8'))
    }
    const facility=(await one("INSERT INTO facility(name) VALUES('Identity merge regression') RETURNING id")).id
    const member=(await one("INSERT INTO member(facility_id,first_name,last_name) VALUES($1,'Parent','Test') RETURNING id",[facility])).id
    const email=`${randomUUID()}@example.test`
    const original=(await one(`INSERT INTO registrations(facility_id,first_name,last_name,email,campers,trial_contact_member_id)
      VALUES($1,'Parent','Test',$2,$3::jsonb,$4) RETURNING id`,[facility,email,JSON.stringify([{memberId:123,firstName:'Actual child',dateOfBirth:'2017-01-01',gender:'male'}]),member])).id
    const duplicate=(await one(`INSERT INTO registrations(facility_id,first_name,last_name,email,campers,trial_contact_member_id,archived,merged_into_registration_id,message)
      VALUES($1,'Parent','Test',$2,$3::jsonb,$4,TRUE,$5,'Keep the original inquiry text') RETURNING id`,[facility,email,JSON.stringify([{gender:'male'}]),member,original])).id
    const list=await listLeads(db,facility,{includeMembers:'true'})
    assert.equal(list.total,1)
    assert.deepEqual(list.rows[0].inquiry.campers,[{memberId:123,firstName:'Actual child',dateOfBirth:'2017-01-01',gender:'male'}])
    assert.deepEqual(list.rows[0].relatedRegistrationIds.map(Number).sort((a,b)=>a-b),[Number(original),Number(duplicate)])
    assert.equal((await listLeads(db,facility,{includeMembers:'true',archived:'true'})).total,0)
    assert.equal((await loadCanonicalLeadGroup(db,facility,duplicate)).canonicalId,Number(original))
    assert.ok((await leadNotes(db,facility,original)).some(x=>x.body==='Keep the original inquiry text'))
    const otherMember=(await one("INSERT INTO member(facility_id,first_name,last_name) VALUES($1,'Other','Parent') RETURNING id",[facility])).id
    await db.query("UPDATE registrations SET phone='202-555-0101' WHERE id=$1",[original])
    const unrelated=(await one(`INSERT INTO registrations(facility_id,first_name,last_name,email,phone,trial_contact_member_id)
      VALUES($1,'Other','Parent',$2,'202-555-0101',$3) RETURNING id`,[facility,`other-${email}`,otherMember])).id
    const unrelatedInquiry=(await one(`INSERT INTO registrations(facility_id,first_name,last_name,email,phone)
      VALUES($1,'Other','Parent',$2,'202-555-0101') RETURNING id`,[facility,`other-${email}`])).id
    const separate=await listLeads(db,facility,{includeMembers:'true'})
    assert.equal(separate.total,2,'Shared phones never combine different verified households')
    assert.deepEqual((await loadCanonicalLeadGroup(db,facility,unrelatedInquiry)).registrationIds.map(Number).sort((a,b)=>a-b),[Number(unrelated),Number(unrelatedInquiry)])
    const retired=(await one("INSERT INTO member(facility_id,first_name,last_name,is_active) VALUES($1,'Retired','Test',FALSE) RETURNING id",[facility])).id
    const runId=randomUUID()
    await db.query("INSERT INTO identity_consolidation_run(id,purpose) VALUES($1,'Regression')",[runId])
    await db.query('INSERT INTO member_identity_merge(retired_member_id,canonical_member_id,run_id) VALUES($1,$2,$3)',[retired,member,runId])
    for(const sql of ['UPDATE member SET is_active=TRUE WHERE id=$1','DELETE FROM member WHERE id=$1']) {
      await db.query('SAVEPOINT blocked')
      await assert.rejects(()=>db.query(sql,[retired]))
      await db.query('ROLLBACK TO SAVEPOINT blocked')
    }
  }finally{await db.query('ROLLBACK');await db.end()}
})
