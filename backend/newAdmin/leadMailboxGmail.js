import { randomUUID } from 'node:crypto'
import MailComposer from 'nodemailer/lib/mail-composer/index.js'
import addressParser from 'nodemailer/lib/addressparser/index.js'
import { inputError } from './common.js'
import { htmlText, EMAIL_LOGO_CID, EMAIL_LOGO_URL, normalizeOutboundEmailHtml, normalizeOutboundEmailText } from '../email/emailHtml.js'
import { addPreferenceFooter, unsubscribeUrl } from '../email/marketingUnsubscribe.js'
import { activeMailbox, mailboxCredential, teamLabelName } from './leadMailboxOAuth.js'
export { mailboxOptions } from './leadMailboxOAuth.js'
import { addressKey, validAddress, matchContact } from './leadMailboxContacts.js'
import { transactionOnClient, maxSize, validatedFile, storeFiles } from './leadMailboxContent.js'

// Client credentials never reach the browser. Disable automatic retry of a send
// because an interrupted POST may already have been accepted by the mailbox.
export async function openGmail(options,db) {
  if (!options.configured) throw inputError('Team mailbox synchronization is not configured for this facility.',409)
  try {
    const {google}=await import('googleapis')
    const auth = new google.auth.OAuth2(process.env.LEAD_MAIL_CLIENT_ID,process.env.LEAD_MAIL_CLIENT_SECRET)
    auth.setCredentials({refresh_token:await mailboxCredential(db,options)})
    const gmail = google.gmail({version:'v1',auth,timeout:15000})
    const profile = (await gmail.users.getProfile({userId:'me'})).data
    if (addressKey(profile.emailAddress)!==options.address) throw new Error('Unexpected mailbox')
    const source=(await gmail.users.labels.get({userId:'me',id:options.label})).data
    if (options.grantId && (source.name!==teamLabelName || source.type!=='user' || source.id!==options.label))
      throw new Error('The lead label changed')
    return {
      historyId:profile.historyId,
      list:async pageToken=>(await gmail.users.threads.list({userId:'me',labelIds:[options.label],maxResults:100,pageToken})).data,
      history:async (startHistoryId,pageToken)=>(await gmail.users.history.list({userId:'me',startHistoryId,
        historyTypes:['messageAdded','labelAdded','labelRemoved'],maxResults:200,pageToken})).data,
      sent:async ids=>(await gmail.users.messages.list({userId:'me',maxResults:100,
        q:`in:sent {${ids.map(value=>'rfc822msgid:'+value.slice(1,-1)).join(' ')}}`})).data.messages || [],
      thread:async id=>(await gmail.users.threads.get({userId:'me',id,format:'full'})).data,
      file:async(messageId,id)=>Buffer.from((await gmail.users.messages.attachments.get({userId:'me',messageId,id})).data.data,'base64url'),
      send:async requestBody=>(await gmail.users.messages.send({userId:'me',requestBody},{retry:false,timeout:20000})).data,
    }
  } catch {
    throw inputError('Unable to connect to the configured team mailbox. Check authorization and the lead label.',409)
  }
}

const rfcId = value=>/^<[^<>\s,]{1,900}>$/.test(value || '') ? value : null
export const outboundMessageId = address => `<${randomUUID()}@${address.split('@').at(-1)}>`
export async function gmailBody({address,to,subject,body,files,thread,messageId,actorName}) {
  const url=unsubscribeUrl(to)
  const content=`${body}\n\n${actorName || 'Vortex Athletics'}`
  const normalized=normalizeOutboundEmailHtml('',{text:content}).replaceAll(`cid:${EMAIL_LOGO_CID}`,EMAIL_LOGO_URL)
  const footer=addPreferenceFooter({text:normalizeOutboundEmailText(content),html:normalized},url)
  const original=rfcId(thread?.last_rfc_id)
  if (thread?.provider_thread_id && !original) throw inputError('The original message is missing its reply headers. Start a new conversation.',409)
  const mail=new MailComposer({
    from:{name:'Vortex Athletics',address},to:{address:to},replyTo:address,subject,...footer,messageId,
    ...(original ? {inReplyTo:original,references:original} : {}),
    headers:{'List-Unsubscribe':`<${url}>`,'List-Unsubscribe-Post':'List-Unsubscribe=One-Click'},
    attachments:files.map(f=>({filename:f.filename,content:f.content,contentType:f.content_type})),
    disableFileAccess:true,disableUrlAccess:true,
  })
  const raw=await mail.compile().build()
  return {raw:raw.toString('base64url'),...(original ? {threadId:thread.provider_thread_id} : {})}
}

function singleAddress(header) {
  const parsed=addressParser(header || '',{flatten:true})
  return parsed.length===1 && validAddress(parsed[0].address) ? addressKey(parsed[0].address) : null
}
const clean=text=>String(text||'').replaceAll('\0','').trim()

// Restrict synchronization to individual customer conversations. Sending a
// message to additional people is never authority to expose that thread.
export async function parseGmailMessage(mail,options,provider) {
  if (!mail?.payload || mail.labelIds?.some(label=>['SPAM','TRASH','DRAFT'].includes(label))) return null
  const header=name=>mail.payload.headers?.find(h=>h.name.toLowerCase()===name)?.value || ''
  const from=singleAddress(header('from')),to=singleAddress(header('to'))
  if (!from || !to || from===to || header('cc') || header('bcc')) return null
  const outgoing=from===options.address && mail.labelIds?.includes('SENT')
  if (!outgoing && to!==options.address) return null
  const contact=outgoing ? to : from
  const parts=[],plain=[],html=[],files=[]
  let skipped=0,size=0
  const visit=(part)=>{ if (part?.parts?.length) part.parts.forEach(visit);else if (part) parts.push(part) }
  visit(mail.payload)
  for (const part of parts) {
    if (part.filename) {
      const type=String(part.mimeType||'').toLowerCase()
      if (!['text/plain','image/jpeg','image/png','application/pdf'].includes(type)
        || part.body?.size > maxSize-size || files.length>=3) {skipped++;continue}
      const data=part.body?.attachmentId ? await provider.file(mail.id,part.body.attachmentId) : Buffer.from(part.body?.data || '','base64url')
      if (data.length>maxSize-size) {skipped++;continue}
      try { files.push(validatedFile(part.filename,type,data));size+=data.length }
      catch {skipped++}
    } else if (part.mimeType==='text/plain' || part.mimeType==='text/html') {
      const content=Buffer.from(part.body?.data || '','base64url').toString('utf8')
      if (content) (part.mimeType==='text/plain'?plain:html).push(content)
    }
  }
  const date = new Date(Number(mail.internalDate))
  if (!Number.isFinite(date.getTime())) throw inputError('A message is missing its date.',409)
  const body=clean(plain.join('\n') || htmlText(html.join('\n')) || mail.snippet)
  const subject=clean(header('subject')).replace(/[\r\n]+/g,' ').slice(0,998) || '(No subject)'
  return {providerId:mail.id,providerThreadId:mail.threadId,rfcId:rfcId(header('message-id')),contact,from,to,outgoing,date,subject,
    unread:!outgoing && mail.labelIds?.includes('UNREAD')===true,
    body:body.slice(0,150000)+(body.length>150000?'\n[Read the full message in the team mailbox.]':'')
      +(skipped?`\n[${skipped} unsupported or oversized attachment(s) available in the original mailbox.]`:''),files}
}

async function importMessage(db,facilityId,item,known) {
  const exact=await db.query(`SELECT id FROM lead_mail_message WHERE facility_id=$1 AND provider_message_id=$2`,[facilityId,item.providerId])
  if (exact.rowCount) return false
  // A response can be lost between provider acceptance and local persistence.
  // Match our unique Message-ID only on verified Sent messages.
  if (item.outgoing && item.rfcId) {
    const recovered=(await db.query(`UPDATE lead_mail_message SET provider_message_id=$2,status='sent'
      WHERE facility_id=$1 AND rfc_message_id=$3 AND provider_message_id IS NULL AND to_email=$4
      AND direction='outgoing' AND status IN ('sending','uncertain') RETURNING thread_id`,[facilityId,item.providerId,item.rfcId,item.to])).rows[0]
    if (recovered) {
      await db.query(`UPDATE lead_mail_thread SET provider_thread_id=$3,updated_at=greatest(updated_at,$4),
        needs_reply=CASE WHEN updated_at<=$4 THEN false ELSE needs_reply END
        WHERE facility_id=$1 AND id=$2`,[facilityId,recovered.thread_id,item.providerThreadId,item.date])
      return true
    }
  }
  const match=known ? null : await matchContact(db,facilityId,item.contact)
  const thread=(await db.query(`INSERT INTO lead_mail_thread(facility_id,provider_thread_id,contact_email,subject,
      family_id,member_id,registration_id,review_status,unread,needs_reply,updated_at)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
    ON CONFLICT(facility_id,provider_thread_id,contact_email) DO UPDATE SET
      unread=CASE WHEN excluded.updated_at>=lead_mail_thread.updated_at THEN excluded.unread ELSE lead_mail_thread.unread END,
      needs_reply=CASE WHEN excluded.updated_at>=lead_mail_thread.updated_at THEN excluded.needs_reply ELSE lead_mail_thread.needs_reply END,
      updated_at=greatest(excluded.updated_at,lead_mail_thread.updated_at)
    RETURNING id,review_status`,[facilityId,item.providerThreadId,item.contact,item.subject,match?.family_id,match?.member_id,
      match?.registration_id,match?'linked':'review',item.unread,!item.outgoing,item.date])).rows[0]
  const saved=(await db.query(`INSERT INTO lead_mail_message
    (facility_id,thread_id,provider_message_id,rfc_message_id,from_email,to_email,subject,body,direction,status,occurred_at)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,[facilityId,thread.id,item.providerId,item.rfcId,
      item.from,item.to,item.subject,item.body,item.outgoing?'outgoing':'incoming',item.outgoing?'sent':'received',item.date])).rows[0]
  await storeFiles(db,facilityId,item.files,{messageId:saved.id})
  return true
}

async function changes(provider,options,history,known) {
  const ids=new Set(), read=new Set()
  let pageToken,cursor=provider.historyId
  if (history) {
    try {
      do {
        const page=await provider.history(history,pageToken)
        for (const change of page.history || []) {
          for (const entry of [...(change.messagesAdded || []),...(change.labelsAdded || [])]) {
            const m=entry.message
            if (known.has(m.threadId) || m.labelIds?.includes(options.label) || entry.labelIds?.includes(options.label)) ids.add(m.threadId)
          }
          for (const {message,labelIds} of change.labelsRemoved || []) {
            if (known.has(message.threadId) && labelIds?.includes('UNREAD')) {
              ids.add(message.threadId)
              read.add(message.id)
            }
          }
        }
        pageToken=page.nextPageToken
        cursor=page.historyId || cursor
      } while (pageToken)
      return {ids,cursor,read}
    } catch (error) {
      if (Number(error.code ?? error.response?.status)!==404) throw error
      pageToken=undefined
      cursor=provider.historyId
    }
  }
  for (const key of known.keys()) ids.add(key)
  do {
    const page=await provider.list(pageToken)
    for (const t of page.threads || []) ids.add(t.id)
    pageToken=page.nextPageToken
  } while (pageToken)
  return {ids,cursor,read}
}

// Recover an interrupted portal send even when Gmail accepted it before the
// first thread identifier was stored. Earlier SMTP campaigns can also collect
// replies here. Never search a general mailbox by customer name or address.
async function sentReferences(db,facilityId,provider,since) {
  const matched=new Map()
  if (!provider.sent) return matched
  const {rows}=await db.query(`SELECT rfc_message_id AS rfc,to_email AS email FROM lead_mail_message
      WHERE facility_id=$1 AND direction='outgoing' AND status IN ('sending','uncertain')
        AND provider_message_id IS NULL AND occurred_at<now()-interval '1 minute'
    UNION SELECT s.provider_message_id,s.recipient_key FROM crm_follow_up_send s
      WHERE s.facility_id=$1 AND s.status='accepted' AND s.provider_message_id IS NOT NULL
        AND ($2::timestamptz IS NULL OR s.sent_at>=$2::timestamptz-interval '30 minutes')
        AND NOT EXISTS(SELECT 1 FROM lead_mail_message m WHERE m.facility_id=$1
          AND m.rfc_message_id=s.provider_message_id AND m.direction='outgoing')`,[facilityId,since])
  const eligible=rows.filter(r=>/^<[a-zA-Z0-9._+=-]{1,150}@[a-zA-Z0-9.-]{1,100}>$/.test(r.rfc))
  for (let i=0;i<eligible.length;i+=10) {
    const group=eligible.slice(i,i+10)
    for (const message of await provider.sent(group.map(r=>r.rfc))) {
      matched.set(message.threadId,{id:message.id,addresses:new Map(group.map(r=>[r.rfc,r.email]))})
    }
  }
  return matched
}

export async function syncLeadMailbox(pool,facilityId,{options,connect=openGmail}={}) {
  options ||= await activeMailbox(pool,facilityId)
  if (!options.configured) throw inputError('Team mailbox synchronization is not configured for this facility.',409)
  const db=await pool.connect()
  let locked=false
  try {
    locked=(await db.query('SELECT pg_try_advisory_lock(846899,$1) AS ok',[facilityId])).rows[0].ok
    if (!locked) return {busy:true}
    const prior=(await db.query(`INSERT INTO lead_mail_sync(facility_id,address,last_attempt_at) VALUES($1,$2,now())
      ON CONFLICT (facility_id) DO UPDATE SET last_attempt_at=now() WHERE lead_mail_sync.address=excluded.address
      RETURNING history_id,synced_at`,[facilityId,options.address])).rows[0]
    if (!prior) throw new Error('Mailbox ownership changed')
    const provider=await connect(options,db)
    const threads=(await db.query(`SELECT provider_thread_id,contact_email,review_status FROM lead_mail_thread
      WHERE facility_id=$1 AND provider_thread_id IS NOT NULL`,[facilityId])).rows
    const known=new Map(threads.map(t=>[t.provider_thread_id,t]))
    const {ids,cursor,read}=await changes(provider,options,prior.history_id,known)
    const sent=await sentReferences(db,facilityId,provider,prior.synced_at)
    for (const key of sent.keys()) ids.add(key)
    let imported=0
    for (const threadId of ids) {
      const tracked=known.get(threadId)
      if (tracked?.review_status==='ignored') continue
      let thread
      try {thread=await provider.thread(threadId)}
      catch (error) { if (Number(error.code ?? error.response?.status)===404) continue; throw error }
      let address=tracked?.contact_email
      if (!address && !thread.messages?.some(m=>m.labelIds?.includes(options.label))) {
        const origin=sent.get(threadId)
        const original=thread.messages?.find(m=>m.id===origin?.id && m.labelIds?.includes('SENT'))
        if (!original) continue
        const headers=original.payload?.headers || []
        const header=name=>headers.find(h=>h.name.toLowerCase()===name)?.value
        address=origin.addresses.get(header('message-id'))
        if (!address || singleAddress(header('to'))!==address || singleAddress(header('from'))!==options.address) continue
      }
      for (const mail of thread.messages || []) {
        if ((await db.query('SELECT id FROM lead_mail_message WHERE facility_id=$1 AND provider_message_id=$2',[facilityId,mail.id])).rowCount) continue
        const parsed=await parseGmailMessage(mail,options,provider)
        if (!parsed || (address && parsed.contact!==address)) continue
        address ||= parsed.contact
        if (await transactionOnClient(db,tx=>importMessage(tx,facilityId,parsed,tracked))) imported++
      }
      const readIds=(thread.messages || []).filter(m=>read.has(m.id) && !m.labelIds?.includes('UNREAD')).map(m=>m.id)
      if (readIds.length) await db.query(`UPDATE lead_mail_thread t SET unread=false
        WHERE t.facility_id=$1 AND t.provider_thread_id=$2 AND t.needs_reply AND t.unread
        AND (SELECT m.provider_message_id FROM lead_mail_message m
          WHERE m.facility_id=t.facility_id AND m.thread_id=t.id AND m.status IN ('sent','received')
          ORDER BY m.occurred_at DESC,m.id DESC LIMIT 1)=ANY($3::text[])`,[facilityId,threadId,readIds])
    }
    await db.query(`UPDATE lead_mail_sync SET synced_at=now(),history_id=$2,error=NULL WHERE facility_id=$1`,[facilityId,cursor])
    return {imported}
  } catch {
    const reason='Mailbox synchronization failed. Check the team mailbox authorization and lead label, then retry.'
    await db.query('UPDATE lead_mail_sync SET error=$2 WHERE facility_id=$1',[facilityId,reason])
    throw inputError(reason,409)
  } finally {
    try { if (locked) await db.query('SELECT pg_advisory_unlock(846899,$1)',[facilityId]) }
    finally {db.release()}
  }
}
