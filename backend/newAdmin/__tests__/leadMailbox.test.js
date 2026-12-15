import test from 'node:test'
import assert from 'node:assert/strict'
import { mailboxOptions, gmailBody, parseGmailMessage } from '../leadMailboxGmail.js'
import { readFiles } from '../leadMailboxContent.js'
import { addPreferenceFooter, readUnsubscribeToken, unsubscribeUrl } from '../../email/marketingUnsubscribe.js'

const sample={name:'Class times.txt',type:'text/plain',base64:Buffer.from('Saturday groups').toString('base64')}
const address='team@example.test', to='contact@example.test'

test('team mailbox requires the configured facility, allowlisted label, and explicit sending switch',()=>{
  const env={LEAD_MAIL_ADDRESS:address,LEAD_MAIL_FACILITY_ID:'3',LEAD_MAIL_CLIENT_ID:'local',LEAD_MAIL_CLIENT_SECRET:'secret',
    LEAD_MAIL_REFRESH_TOKEN:'fixture',LEAD_MAIL_LABEL_ID:'Label_1234'}
  assert.equal(mailboxOptions(3,env).configured,true)
  assert.equal(mailboxOptions(3,env).sendingEnabled,false)
  assert.equal(mailboxOptions(2,env).configured,false)
  assert.equal(mailboxOptions(3,{...env,LEAD_MAIL_LABEL_ID:'INBOX'}).configured,false)
})

test('attachments reject traversal, MIME spoofing, active PDFs and oversize uploads',()=>{
  assert.equal(readFiles([sample])[0].filename,sample.name)
  for (const file of [{...sample,name:'../notes.txt'},{...sample,type:'image/png'},
    {...sample,name:'script.pdf',type:'application/pdf',base64:Buffer.from('%PDF-1.7 /JavaScript %%EOF').toString('base64')},
    {...sample,base64:Buffer.alloc(4194305).toString('base64')}]) assert.throws(()=>readFiles([file]),{statusCode:400})
  assert.throws(()=>readFiles([sample,sample,sample,sample]),{statusCode:400})
})

test('Gmail reply MIME preserves reply headers, attachment, signature and unsubscribe links',async()=>{
  const result=await gmailBody({address,to,subject:'Class inquiry',body:'Hello <friend>.',files:readFiles([sample]),
    thread:{provider_thread_id:'g1',last_rfc_id:'<question@example.test>'},messageId:'<reply@example.test>',actorName:'Team member'})
  assert.equal(result.threadId,'g1')
  const raw=Buffer.from(result.raw,'base64url').toString().replace(/=\r\n/g,'')
  assert.match(raw,/References: <question@example.test>/)
  assert.match(raw,/In-Reply-To: <question@example.test>/)
  assert.match(raw,/List-Unsubscribe-Post: List-Unsubscribe=One-Click/)
  assert.match(raw,/Saturday groups|U2F0dXJkYXkgZ3JvdXBz/)
  assert.match(raw,/filename="Class times.txt"/)
  assert.match(raw,/Unsubscribe from optional Vortex emails/)
  assert.match(raw,/&lt;friend&gt;/)
  await assert.rejects(gmailBody({address,to,subject:'Reply',body:'Hi',files:[],thread:{provider_thread_id:'g1',last_rfc_id:'<x>\r\nCc: someone@example.test'}}),{statusCode:409})
})

test('optional preference footer keeps plain and HTML copies, human GET token expires only on key rotation',()=>{
  const url=unsubscribeUrl(to)
  assert.equal(readUnsubscribeToken(url.split('/').at(-1)).email,to)
  const result=addPreferenceFooter({text:'Receipt',html:'<body>Receipt</body>'},url)
  assert.ok(result.html.includes(url));assert.ok(result.text.includes(url))
  assert.ok(!url.includes(to))
})

test('mailbox never imports spam, drafts or multi-party mail and omits unsafe files without losing the original',async()=>{
  const headers=[{name:'From',value:to},{name:'To',value:address},{name:'Subject',value:'Question'}]
  const mail={id:'m',threadId:'t',internalDate:'1770000000000',payload:{headers,parts:[
    {mimeType:'text/plain',body:{data:Buffer.from('Hi there!').toString('base64url')}},
    {mimeType:'application/x-executable',filename:'sample.exe',body:{data:'abc'}},
  ]}}
  const result=await parseGmailMessage(mail,{address},{})
  assert.equal(result.contact,to)
  assert.match(result.body,/Hi there!/)
  assert.match(result.body,/unsupported/)
  assert.equal(result.files.length,0)
  for (const tag of ['TRASH','SPAM','DRAFT']) assert.equal(await parseGmailMessage({...mail,labelIds:[tag]},{address},{}),null)
  headers.push({name:'Cc',value:'third@example.test'})
  assert.equal(await parseGmailMessage(mail,{address},{}),null)
})
