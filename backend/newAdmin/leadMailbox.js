import { handler, id, inputError, pagination, pageResult, searchValue } from './common.js'
import { canonicalAdminPermission } from '../platform/canonicalAdminAuth.js'
import { createLead } from './leads.js'
import { lockRecipient } from './crmFollowUp.js'
import { POLICY } from '../email/emailPolicy.js'
import { activeMailbox, authorizeMailbox, connectionStatus, disconnectMailbox, lockSendGrant, registerMailboxOAuthCallback } from './leadMailboxOAuth.js'
import { openGmail, outboundMessageId, gmailBody, syncLeadMailbox } from './leadMailboxGmail.js'
import { addressKey, conversationScope, directReply, findContacts, parseTarget, recipientInfo, recipientsFor,
  targetFor, verifiedContact } from './leadMailboxContacts.js'
import { approveTemplate, attachmentList, field, inTransaction, listTemplates,
  newTemplate, readFiles, storeFiles } from './leadMailboxContent.js'

const latestJoin = `LEFT JOIN LATERAL (
  SELECT left(body,180) AS snippet,direction AS last_direction,rfc_message_id AS last_rfc_id
  FROM lead_mail_message m WHERE m.thread_id=t.id AND m.facility_id=t.facility_id AND status IN ('sent','received')
  ORDER BY occurred_at DESC,id DESC LIMIT 1
) last_mail ON true`
const threadDto = row => ({ id:Number(row.id),subject:row.subject,contactEmail:row.contact_email,
  updatedAt:row.updated_at,unread:row.unread,needsReply:row.needs_reply,reviewStatus:row.review_status,
  target:targetFor(row),snippet:row.snippet || '' })
const forTriage = actor=>{if (!actor.canTriage) throw inputError('Mailbox review permission is required.',403)}

async function getThread(db,actor,threadId,lock=false) {
  const result=await db.query(`SELECT t.*,last_mail.* FROM lead_mail_thread t ${latestJoin}
    WHERE t.facility_id=$1 AND t.id=$2 AND (t.review_status='linked' OR ($3 AND t.review_status='review'))
    ${lock?'FOR UPDATE OF t':''}`,[actor.facilityId,id(threadId),actor.canTriage])
  if (!result.rows[0]) throw inputError('Conversation not found.',404)
  return result.rows[0]
}

export async function mailboxThreads(db,actor,query) {
  const {facilityId,canTriage}=actor
  const paging=pagination(query)
  const folder=query.folder || 'inbox'
  if (!['inbox','sent','unmatched','all'].includes(folder)) throw inputError('Unknown folder.')
  if (folder==='unmatched') forTriage(actor)
  const target=query.kind!=null || query.id!=null ? parseTarget(query) : null
  const scope=await conversationScope(db,facilityId,target)
  const filter=`t.facility_id=$1 AND t.review_status=$2
    AND ($3::bigint[] IS NULL OR (t.family_id=ANY($3) AND t.registration_id IS NULL)
      OR t.registration_id=ANY($6::bigint[]) OR (t.family_id IS NULL AND t.member_id=ANY($7::bigint[]))
      OR ($8='lead' AND t.registration_id=$9) OR ($8='member' AND t.member_id=$9))
    AND ($4='%%' OR concat_ws(' ',t.subject,t.contact_email) ILIKE $4 ESCAPE '\\'
      OR EXISTS(SELECT 1 FROM lead_mail_message m WHERE m.thread_id=t.id AND m.facility_id=t.facility_id AND m.body ILIKE $4 ESCAPE '\\'))
    AND ($5::text IS NULL OR EXISTS(SELECT 1 FROM lead_mail_message m WHERE m.thread_id=t.id
      AND m.facility_id=t.facility_id AND m.direction=$5))`
  const params=[facilityId,folder==='unmatched'?'review':'linked',scope.families,searchValue(query.search),
    folder==='inbox'?'incoming':folder==='sent'?'outgoing':null,scope.leads,scope.members,target?.kind,target?.id]
  const [threads,total,contacts,sync]=await Promise.all([
    db.query(`SELECT t.*,last_mail.* FROM lead_mail_thread t ${latestJoin} WHERE ${filter}
      ORDER BY t.updated_at DESC,t.id DESC LIMIT $10 OFFSET $11`,[...params,paging.pageSize,paging.offset]),
    db.query(`SELECT count(*) AS total FROM lead_mail_thread t WHERE ${filter}`,params),
    recipientsFor(db,facilityId,target),
    db.query('SELECT synced_at,error FROM lead_mail_sync WHERE facility_id=$1',[facilityId]),
  ])
  const {configured,address,sendingEnabled}=await activeMailbox(db,facilityId)
  return {...pageResult(threads.rows.map(threadDto),total.rows[0].total,paging),recipients:contacts,canTriage,
    configured,address,sendingEnabled,lastSyncAt:sync.rows[0]?.synced_at || null,syncError:sync.rows[0]?.error || null}
}

export async function readConversation(db,actor,threadId) {
  const thread=await getThread(db,actor,threadId)
  const messages=await db.query(`SELECT m.*,${attachmentList('message','m')} FROM lead_mail_message m
    WHERE facility_id=$1 AND thread_id=$2 ORDER BY occurred_at,id`,[actor.facilityId,thread.id])
  const recipients=await recipientsFor(db,actor.facilityId,targetFor(thread),thread)
  return {thread:threadDto(thread),recipients,messages:messages.rows.map(m=>({id:Number(m.id),direction:m.direction,
    status:m.status==='sending' && Date.now()-new Date(m.occurred_at).getTime()>900000?'uncertain':m.status,
    subject:m.subject,body:m.body,fromEmail:m.from_email,toEmail:m.to_email,actorName:m.actor_name,
    occurredAt:m.occurred_at,attachments:m.attachments}))}
}

export async function updateConversation(pool,actor,threadId,input) {
  const {facilityId,userId}=actor
  const {action,unread,needsReply,seenThrough}=input
  if ((unread!=null && typeof unread!=='boolean') || (needsReply!=null && typeof needsReply!=='boolean')
    || (seenThrough!=null && (unread!==false || action!=null || needsReply!=null
      || typeof seenThrough!=='string' || !Number.isFinite(Date.parse(seenThrough))))
    || (action!=null && !['link','create_lead','ignore'].includes(action))) throw inputError('Invalid conversation action.')
  return inTransaction(pool,async db=>{
    const thread=await getThread(db,actor,threadId,true)
    if (seenThrough!=null && (!thread.unread || new Date(thread.updated_at).getTime()>Date.parse(seenThrough))) {
      return {thread:threadDto(thread)}
    }
    let link=thread
    let status=thread.review_status
    if (action) {
      forTriage(actor)
      if (status!=='review') throw inputError('This conversation was already reviewed.',409)
      if (action==='ignore') status='ignored'
      else {
        let target=input.target
        if (action==='create_lead') {
          if (input.adultConfirmed!==true) throw inputError('Confirm that the contact is an adult or guardian.')
          await lockRecipient(db,facilityId,thread.contact_email)
          const exists=await db.query(`SELECT 1 FROM registrations WHERE facility_id=$1 AND lower(btrim(email))=$2
            UNION ALL SELECT 1 FROM member WHERE facility_id=$1 AND lower(btrim(email))=$2 LIMIT 1`,[facilityId,thread.contact_email])
          if (exists.rowCount) throw inputError('This address already exists. Link the conversation to its saved record.',409)
          const lead=await createLead(db,facilityId,{firstName:field(input.firstName,'First name',50),
            lastName:field(input.lastName,'Last name',50),email:thread.contact_email,
            inquiry:{source:'team_email',submitterRole:'Verified adult'}},{userId})
          target={kind:'lead',id:lead.id}
        }
        link=await verifiedContact(db,facilityId,target,thread.contact_email)
        status='linked'
      }
    }
    const result=await db.query(`UPDATE lead_mail_thread SET family_id=$3,member_id=$4,registration_id=$5,review_status=$6,
      unread=coalesce($7,unread),needs_reply=coalesce($8,needs_reply) WHERE facility_id=$1 AND id=$2 RETURNING *`,
    [facilityId,thread.id,link.family_id,link.member_id,link.registration_id,status,unread,needsReply])
    const value=targetFor(link)
    await db.query(`INSERT INTO lead_mail_audit(facility_id,thread_id,actor_user_id,action,target_kind,target_id)
      VALUES($1,$2,$3,$4,$5,$6)`,[facilityId,thread.id,userId,action || (needsReply==null?'read_state':needsReply?'needs_reply':'answered'),value?.kind,value?.id])
    return {thread:threadDto({...result.rows[0],snippet:thread.snippet})}
  })
}

async function checkTarget(db,actor,input) {
  const {facilityId}=actor
  const thread=input.threadId==null?null:await getThread(db,actor,input.threadId,true)
  const contact=await verifiedContact(db,facilityId,input.target,input.email)
  if (thread && (thread.review_status!=='linked' || thread.contact_email!==addressKey(input.email)
      || targetFor(thread)?.kind!==contact.kind || targetFor(thread)?.id!==Number(contact.id)
      || (thread.family_id!=null && String(thread.family_id)!==String(contact.family_id || '')))) {
    throw inputError('The linked recipient has changed. Refresh before replying.',409)
  }
  const recipient=await recipientInfo(db,facilityId,contact,thread)
  if (!recipient.eligible) throw inputError(recipient.reason,409)
  if (!directReply(thread)) {
    const {assertPipelineOutreachAllowed}=await import('./leadPipeline.js')
    await assertPipelineOutreachAllowed(db,facilityId,input.target)
    const pending=await db.query(`SELECT 1 FROM lead_mail_thread WHERE facility_id=$1 AND contact_email=$2
      AND review_status='linked' AND needs_reply LIMIT 1`,[facilityId,addressKey(input.email)])
    if (pending.rowCount) throw inputError('Reply to the open conversation before starting new outreach.',409)
  }
  if (directReply(thread) && recipient.preference!=='opted_in' && input.templateId!=null) {
    throw inputError('Use a personal reply to the current inquiry. Templates require confirmed email permission.',409)
  }
  return {thread,contact}
}

const receipt = m=>({threadId:Number(m.thread_id),messageId:Number(m.id),status:m.status})
export async function sendMailboxMessage(pool,actor,input,{options,connect=openGmail}={}) {
  options ||= await activeMailbox(pool,actor.facilityId)
  const {facilityId,userId}=actor
  if (!options.sendingEnabled) throw inputError('Team mailbox sending is disabled.',409)
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(input.requestId)) throw inputError('Missing send request ID.')
  const body=field(input.body,'Message',16000,true)
  const email=addressKey(input.email)
  const reserved=await inTransaction(pool,async db=>{
    await lockRecipient(db,facilityId,email)
    const duplicate=(await db.query('SELECT * FROM lead_mail_message WHERE facility_id=$1 AND request_id=$2',[facilityId,input.requestId])).rows[0]
    if (duplicate) {
      if (Number(duplicate.actor_user_id)!==Number(userId) || duplicate.to_email!==email || duplicate.body!==body)
        throw inputError('This request ID has already been used.',409)
      return {replay:receipt(duplicate)}
    }
    const {thread,contact}=await checkTarget(db,actor,input)
    const actorName=(await db.query(`SELECT coalesce(nullif(btrim(full_name),''),'Vortex Athletics') AS name
      FROM app_user WHERE facility_id=$1 AND id=$2`,[facilityId,userId])).rows[0]?.name
    if (!actorName) throw inputError('Staff account not found.',403)
    const subject=thread?.subject || field(input.subject,'Subject',200)
    const quota=(await db.query(`SELECT count(*) AS total,max(occurred_at) AS latest FROM lead_mail_message
      WHERE facility_id=$1 AND direction='outgoing' AND to_email=$2 AND status IN ('sending','uncertain','sent')
        AND occurred_at>=now()-interval '1 day'`,[facilityId,email])).rows[0]
    if (!directReply(thread) && (Number(quota.total)>=POLICY.dailyPerAddressMax
      || (quota.latest && Date.now()-new Date(quota.latest).getTime()<POLICY.resendCooldownSec*1000)))
      throw inputError('This contact recently received email. Check their conversation before sending again.',429)
    let templateId=null,templateFiles=[]
    if (input.templateId!=null) {
      templateId=id(input.templateId)
      if (!(await db.query(`SELECT id FROM lead_mail_template WHERE facility_id=$1 AND id=$2 AND status='approved' FOR SHARE`,
        [facilityId,templateId])).rowCount) throw inputError('This template is no longer approved.',409)
      templateFiles=(await db.query(`SELECT * FROM lead_mail_attachment WHERE facility_id=$1 AND template_id=$2`,[facilityId,templateId])).rows
    }
    const files=readFiles(input.attachments,templateFiles)
    const threadId=thread?.id || (await db.query(`INSERT INTO lead_mail_thread
      (facility_id,contact_email,subject,family_id,member_id,registration_id,review_status,unread,needs_reply)
      VALUES($1,$2,$3,$4,$5,$6,'linked',false,false) RETURNING id`,
    [facilityId,email,subject,contact.family_id,contact.member_id,contact.registration_id])).rows[0].id
    const messageId=outboundMessageId(options.address)
    const raw=await gmailBody({address:options.address,to:email,subject,body,files,thread,messageId,actorName})
    const saved=(await db.query(`INSERT INTO lead_mail_message
      (facility_id,thread_id,request_id,rfc_message_id,direction,status,from_email,to_email,subject,body,actor_user_id,actor_name,template_id)
      VALUES($1,$2,$3,$4,'outgoing','sending',$5,$6,$7,$8,$9,$10,$11) RETURNING *`,
    [facilityId,threadId,input.requestId,messageId,options.address,email,subject,body,userId,actorName,templateId])).rows[0]
    await storeFiles(db,facilityId,files,{messageId:saved.id})
    return {saved,raw,thread}
  })
  if (reserved.replay) return reserved.replay

  // Commit the idempotency reservation before any network transmission. If a
  // process exits after acceptance, identical retries can never double-send.
  const {saved,raw}=reserved
  let attempted=false
  try {
    const gmail=await connect(options,pool)
    return await inTransaction(pool,async db=>{
      await lockRecipient(db,facilityId,email)
      const {thread}=await checkTarget(db,actor,input)
      if (thread && thread.last_rfc_id!==reserved.thread.last_rfc_id) throw inputError('The conversation changed. Review the latest reply.',409)
      if (saved.template_id && !(await db.query(`SELECT 1 FROM lead_mail_template
        WHERE facility_id=$1 AND id=$2 AND status='approved' FOR SHARE`,[facilityId,saved.template_id])).rowCount)
        throw inputError('This template is no longer approved.',409)
      await lockSendGrant(db,options)
      attempted=true
      const result=await gmail.send(raw)
      if (!result.id || !result.threadId) throw new Error('Unconfirmed send')
      await db.query(`UPDATE lead_mail_thread SET provider_thread_id=$3,unread=false,needs_reply=false,updated_at=now()
        WHERE facility_id=$1 AND id=$2`,[facilityId,saved.thread_id,result.threadId])
      await db.query(`UPDATE lead_mail_message SET provider_message_id=$3,status='sent',occurred_at=now()
        WHERE facility_id=$1 AND id=$2`,[facilityId,saved.id,result.id])
      return {...receipt(saved),status:'sent'}
    })
  } catch(error) {
    const code=Number(error.response?.status)
    const status=attempted && !(code>=400 && code<500) ? 'uncertain':'failed'
    await pool.query(`UPDATE lead_mail_message SET status=$3 WHERE facility_id=$1 AND id=$2 AND status='sending'`,[facilityId,saved.id,status])
    if (!attempted && error.statusCode) throw error
    return {...receipt(saved),status}
  }
}

async function download(db,actor,attachmentId,template,res) {
  const file=(await db.query(`SELECT a.* FROM lead_mail_attachment a
    LEFT JOIN lead_mail_message m ON m.id=a.message_id AND m.facility_id=a.facility_id
    LEFT JOIN lead_mail_thread t ON t.id=m.thread_id AND t.facility_id=m.facility_id
    WHERE a.facility_id=$1 AND a.id=$2 AND (($3 AND a.template_id IS NOT NULL)
      OR (NOT $3 AND (t.review_status='linked' OR ($4 AND t.review_status='review'))))`,
  [actor.facilityId,id(attachmentId),template,actor.canTriage])).rows[0]
  if (!file) throw inputError('File not found.',404)
  res.set({'Content-Security-Policy':"default-src 'none'; sandbox",'X-Content-Type-Options':'nosniff'})
    .attachment(file.filename).type('application/octet-stream').send(file.content)
}

export function registerLeadMailboxRoutes(app,pool,{allow}) {
  registerMailboxOAuthCallback(app,pool)
  const base='/api/admin/new-admin/lead-mailbox'
  app.use(base,allow(['members.view','members.edit','marketing.manage']),(_req,res,next)=>{
    res.set('Cache-Control','private, no-store')
    next()
  })
  const route=fn=>handler(async (req,res)=>{
    const facilityId=id(req.canonicalAccess.facilityId)
    const userId=id(req.canonicalAccess.userId)
    const canTriage=await canonicalAdminPermission(pool,userId,'admin_access.manage')
    return fn({facilityId,userId,canTriage},req,res)
  })
  app.get(`${base}/connection`,route(a=>connectionStatus(pool,a)))
  app.post(`${base}/authorize`,allow('admin_access.manage'),route(a=>authorizeMailbox(pool,a)))
  app.post(`${base}/disconnect`,allow('admin_access.manage'),route(a=>disconnectMailbox(pool,a)))
  app.get(`${base}/threads`,route((a,req)=>mailboxThreads(pool,a,req.query)))
  app.get(`${base}/threads/:id`,route((a,req)=>readConversation(pool,a,req.params.id)))
  app.patch(`${base}/threads/:id`,route((a,req)=>updateConversation(pool,a,req.params.id,req.body || {})))
  app.get(`${base}/templates`,route(a=>listTemplates(pool,a.facilityId,a.canTriage)))
  app.post(`${base}/templates`,route((a,req)=>newTemplate(pool,a,req.body || {})))
  app.patch(`${base}/templates/:id`,route((a,req)=>{forTriage(a);return approveTemplate(pool,a,req.params.id,req.body?.status)}))
  app.get(`${base}/contacts`,route((a,req)=>findContacts(pool,a.facilityId,req.query.search)))
  app.get(`${base}/attachments/:id`,route((a,req,res)=>download(pool,a,req.params.id,req.query.template==='1',res)))
  app.post(`${base}/send`,route((a,req)=>sendMailboxMessage(pool,a,req.body || {})))
  app.post(`${base}/sync`,route(a=>syncLeadMailbox(pool,a.facilityId)))
  const facilityId=Number(process.env.LEAD_MAIL_FACILITY_ID || 1)
  if (Number.isSafeInteger(facilityId) && facilityId>0 && process.env.LEAD_MAIL_AUTO_SYNC==='true') {
    const run=()=>activeMailbox(pool,facilityId)
      .then(options=>options.configured && syncLeadMailbox(pool,facilityId,{options}))
      .catch(()=>console.warn('[lead-mail] sync failed, see team mailbox status'))
    setInterval(run,120000).unref()
    run()
  }
}
