import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import pg from 'pg'
import { validateRehearsalDatabaseUrl } from '../migrationAudit.js'
import { syncLeadMailbox } from '../leadMailboxGmail.js'
import { mailboxThreads, readConversation, sendMailboxMessage, updateConversation } from '../leadMailbox.js'
import { approveTemplate, newTemplate, listTemplates } from '../leadMailboxContent.js'
import { findContacts } from '../leadMailboxContacts.js'
import { registerEmailPool } from '../../email/emailDeliveryStore.js'
import { applyUnsubscribe, makeUnsubscribeToken } from '../../email/marketingUnsubscribe.js'

const connectionString=process.env.NEW_ADMIN_TEST_DATABASE_URL
if (connectionString) validateRehearsalDatabaseUrl(connectionString,{nodeEnv:'development'})
const actor={facilityId:1,userId:4,canTriage:true}
const options={configured:true,sendingEnabled:true,address:'team@example.test',label:'Label_123'}
const contact='guardian@example.test'
function inbound(threadId,from,id=threadId) {
  return {threadId,id,internalDate:String(Date.now()-60000),labelIds:[options.label,'UNREAD'],payload:{
    headers:[{name:'From',value:from},{name:'To',value:options.address},{name:'Subject',value:'Class opening'},
      {name:'Message-ID',value:`<${id}@example.test>`}],
    parts:[{mimeType:'text/plain',body:{data:Buffer.from('Tell me more').toString('base64url')}},
      {mimeType:'text/plain',filename:'Question.txt',body:{size:5,attachmentId:'id'}}],
  }}
}

test('team mailbox sync, review, family scope, replay safety, recipient checks and template versions',{skip:!connectionString},async t=>{
  const schema='mailbox_'+randomUUID().replaceAll('-','')
  const admin=new pg.Pool({connectionString})
  await admin.query(`CREATE SCHEMA ${schema}`)
  const db=new pg.Pool({connectionString,options:`-c search_path=${schema}`})
  t.after(async()=>{ registerEmailPool(null);await db.end();await admin.query(`DROP SCHEMA ${schema} CASCADE`);await admin.end() })
  await db.query(`CREATE TABLE facility(id bigint PRIMARY KEY,timezone text);
    CREATE TABLE app_user(id bigint PRIMARY KEY,facility_id bigint,full_name text,email text,username text,is_active boolean);
    CREATE TABLE family(id bigint PRIMARY KEY,facility_id bigint,archived boolean);
    CREATE TABLE family_member(member_id bigint,family_id bigint,is_active boolean);
    CREATE TABLE member_identity_merge(retired_member_id bigint PRIMARY KEY,canonical_member_id bigint);
    CREATE TABLE member(id bigint PRIMARY KEY,facility_id bigint,family_id bigint,date_of_birth date,
      first_name text,last_name text,email text,is_active boolean,app_user_id bigint);
    CREATE TABLE registrations(id bigserial PRIMARY KEY,facility_id bigint,email text,first_name text,last_name text,
      submitter_role text,athlete_age integer,converted_member_id bigint,member_id bigint,newsletter_opt_in boolean,archived boolean,
      merged_into_registration_id bigint,trial_contact_member_id bigint,created_at timestamptz DEFAULT now(),
      phone text,admin_notes text,message text,lead_status text,contacted boolean,follow_up boolean,
      first_contacted_at timestamptz,interests_array text[],interests text,class_types text[],campers jsonb,
      inquiry_source text,interest text,child_ages int[],submitted_by_user_id bigint,submitted_by_name text,last_contacted_date date);
    CREATE TABLE newsletter_subscribers(email text UNIQUE);
    CREATE TABLE lead_pipeline_event(id bigserial PRIMARY KEY,facility_id bigint,subject_key text,action text,link_family_id bigint);
    INSERT INTO facility VALUES(1,'America/New_York'),(2,'America/New_York');
    INSERT INTO app_user VALUES(4,1,'Staff A','team@example.test');
    INSERT INTO family VALUES(9,1,false),(10,2,false);
    INSERT INTO member VALUES(3,1,9,'1980-01-01','First','Guardian','adult@example.test',true,NULL),
      (5,1,9,'2020-03-20','Child','Example','minor@example.test',true,NULL),
      (6,2,10,'1980-01-01','Other','Family','foreign@example.test',true,NULL);
    INSERT INTO family_member VALUES(3,9,true),(5,9,true),(6,10,true);
    INSERT INTO registrations(facility_id,email,first_name,last_name,submitter_role) VALUES
      (1,'guardian@example.test','Second','Guardian','Parent/Guardian'),
      (1,'other@example.test','New','Person','Parent/Guardian')`)
  for (const file of ['044_email_deliverability.sql','891_crm_follow_up.sql','899_lead_mailbox.sql','899_lead_mailbox.sql'])
    await db.query(await readFile(new URL(`../../migrations/${file}`,import.meta.url),'utf8'))
  const saved={a:inbound('a',contact),b:inbound('b','stranger@example.test'),c:inbound('c','other@example.test')}
  const starters=(await listTemplates(db,1,true)).rows
  assert.equal(starters.length,14)
  assert.ok(starters.every(item=>item.status==='draft'))
  let sent=0,history=[],requested=[]
  const provider={
    historyId:'1',list:async()=>({threads:Object.keys(saved).map(id=>({id}))}),
    thread:async key=>{requested.push(key);return {messages:[saved[key]]}},
    file:async()=>Buffer.from('hello'),
    send:async payload=>{sent++;assert.equal(payload.threadId,'a');return {id:'abc',threadId:'a'}},
    history:async()=>({history,historyId:'2'}),
  }
  const setup={options,connect:async()=>provider}
  assert.equal((await syncLeadMailbox(db,1,setup)).imported,3)
  assert.equal((await syncLeadMailbox(db,1,setup)).imported,0)
  const page=await mailboxThreads(db,actor,{folder:'inbox'})
  assert.equal(page.total,2)
  const inbox=page.rows.find(item=>item.contactEmail===contact)
  assert.ok(inbox.needsReply)
  const thread=await readConversation(db,actor,inbox.id)
  assert.equal(thread.thread.unread,true)
  const priorMessage=new Date(new Date(inbox.updatedAt).getTime()-1).toISOString()
  assert.equal((await updateConversation(db,actor,inbox.id,{unread:false,seenThrough:priorMessage})).thread.unread,true)
  const viewed=await updateConversation(db,actor,inbox.id,{unread:false,seenThrough:new Date(inbox.updatedAt).toISOString()})
  assert.equal(viewed.thread.unread,false)
  assert.equal(viewed.thread.needsReply,true)
  await updateConversation(db,actor,inbox.id,{unread:true})
  saved.a.labelIds=[options.label]
  history=[{labelsRemoved:[{message:{id:'a',threadId:'a'},labelIds:['UNREAD']}]}]
  assert.equal((await syncLeadMailbox(db,1,setup)).imported,0)
  assert.equal((await readConversation(db,actor,inbox.id)).thread.unread,false)
  assert.equal(thread.messages[0].attachments[0].name,'Question.txt')
  assert.equal(thread.recipients[0].preference,'unknown')
  assert.ok(thread.recipients[0].eligible)
  assert.equal((await mailboxThreads(db,actor,{kind:'lead',id:1})).recipients[0].eligible,false)
  await assert.rejects(readConversation(db,{...actor,facilityId:2},inbox.id),{statusCode:404})
  const unmatched=(await mailboxThreads(db,actor,{folder:'unmatched'})).rows[0]
  await assert.rejects(readConversation(db,{...actor,canTriage:false},unmatched.id),{statusCode:404})
  await assert.rejects(updateConversation(db,actor,unmatched.id,{action:'link',target:{kind:'member',id:3}}),{statusCode:409})
  await updateConversation(db,actor,unmatched.id,{action:'create_lead',firstName:'New',lastName:'Lead',adultConfirmed:true})
  assert.equal((await db.query('SELECT count(*)::int FROM registrations')).rows[0].count,3)
  assert.equal((await db.query('SELECT count(*)::int FROM member')).rows[0].count,3)
  await assert.rejects(updateConversation(db,actor,unmatched.id,{action:'create_lead',firstName:'New',lastName:'Lead',adultConfirmed:true}),{statusCode:409})
  assert.equal((await findContacts(db,1,'foreign')).rows.length,0)
  assert.equal((await findContacts(db,1,'stranger')).rows.length,1)
  await db.query(`INSERT INTO lead_pipeline_event(facility_id,subject_key,action,link_family_id) VALUES(1,'lead:1','link',9);
    UPDATE registrations SET trial_contact_member_id=3 WHERE id=2`)
  const family=await mailboxThreads(db,actor,{kind:'family',id:9,folder:'all'})
  assert.equal(family.total,2)
  assert.equal(family.recipients.length,1)
  assert.equal(family.recipients[0].email,'adult@example.test')
  const input={threadId:inbox.id,target:{kind:'lead',id:1},requestId:randomUUID(),email:contact,subject:'Class opening',body:'Our class is Saturday.'}
  await assert.rejects(sendMailboxMessage(db,actor,{...input,templateId:-1},setup),{statusCode:409})
  await assert.rejects(sendMailboxMessage(db,actor,{...input,email:'elsewhere@example.test'},setup),{statusCode:409})
  const receipt=await sendMailboxMessage(db,actor,input,setup)
  assert.equal(receipt.status,'sent')
  assert.deepEqual(await sendMailboxMessage(db,actor,input,setup),receipt)
  assert.equal(sent,1)
  assert.equal((await readConversation(db,actor,inbox.id)).thread.needsReply,false)
  history=[{messagesAdded:[{message:{id:'d',threadId:'a'}},{message:{id:'s',threadId:'unrelated'}}]}]
  saved.a=inbound('a',contact,'d');saved.a.labelIds=['INBOX'];saved.a.internalDate=String(Date.now()+1000)
  requested=[]
  assert.equal((await syncLeadMailbox(db,1,setup)).imported,1)
  assert.deepEqual(requested,['a'])
  assert.equal((await readConversation(db,actor,inbox.id)).thread.needsReply,true)
  registerEmailPool(db)
  assert.equal((await applyUnsubscribe(makeUnsubscribeToken(contact))).ok,true)
  const revoked=await readConversation(db,actor,inbox.id)
  assert.equal(revoked.recipients[0].preference,'opted_out')
  await assert.rejects(sendMailboxMessage(db,actor,{...input,requestId:randomUUID()},setup),{statusCode:409})
  assert.equal(sent,1)
  const draft={name:'Schedule',subject:'Times',body:'Please confirm.',attachments:[{name:'hours.txt',type:'text/plain',base64:'SGk='}]}
  const original=(await newTemplate(db,actor,draft)).template
  assert.equal(original.attachments.length,1)
  assert.equal(original.status,'draft')
  await approveTemplate(db,actor,original.id,'approved')
  const next=(await newTemplate(db,actor,{...draft,templateId:original.id})).template
  assert.equal(next.version,2)
  await approveTemplate(db,actor,next.id,'approved')
  assert.equal((await listTemplates(db,1,true)).rows.find(x=>x.id===original.id).status,'retired')
  assert.equal((await listTemplates(db,2,false)).rows.some(x=>x.id===next.id),false)

  // The provider can accept an initial send just before the network drops.
  // The next sync finds its unique RFC message ID without mailing again.
  const pending=(await db.query(`INSERT INTO lead_mail_thread(facility_id,subject,contact_email,registration_id,
    review_status,unread,needs_reply) VALUES(1,'Question','other@example.test',2,'linked',false,false) RETURNING id`)).rows[0]
  await db.query(`INSERT INTO lead_mail_message(facility_id,thread_id,direction,status,rfc_message_id,
    from_email,to_email,subject,body,occurred_at) VALUES(1,$1,'outgoing','uncertain','<recovery@example.test>',
      'team@example.test','other@example.test','Question','Message',now()-interval '10 minutes')`,[pending.id])
  saved.recovered=inbound('recovered',options.address,'recovery')
  saved.recovered.labelIds=['SENT']
  saved.recovered.payload.headers[1].value='other@example.test'
  provider.sent=async ids=>{
    assert.deepEqual(ids,['<recovery@example.test>'])
    return [{id:'recovery',threadId:'recovered'}]
  }
  assert.equal((await syncLeadMailbox(db,1,setup)).imported,1)
  const recovered=await readConversation(db,actor,pending.id)
  assert.deepEqual(recovered.messages.map(m=>m.status),['sent'])
  assert.equal(sent,1)

  // A later verified owner wins over an earlier staff link for display, and
  // that disagreement blocks even a direct reply until the record is reviewed.
  await db.query(`INSERT INTO family VALUES(11,1,false);
    INSERT INTO lead_pipeline_event(facility_id,subject_key,action,link_family_id) VALUES(1,'lead:2','link',11)`)
  const verified=await mailboxThreads(db,actor,{kind:'family',id:9,folder:'all'})
  const old=await mailboxThreads(db,actor,{kind:'family',id:11,folder:'all'})
  const question=verified.rows.find(row=>row.contactEmail==='other@example.test' && row.needsReply)
  assert.ok(question)
  assert.equal(old.total,0)
  const conflict=(await readConversation(db,actor,question.id)).recipients[0]
  assert.equal(conflict.eligible,false)
  assert.match(conflict.reason,/conflicting household/)
  await assert.rejects(sendMailboxMessage(db,actor,{...input,target:{kind:'lead',id:2},email:question.contactEmail,
    threadId:question.id,requestId:randomUUID()},setup),/conflicting household/)
  assert.equal(sent,1)
})
