import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes, randomUUID } from 'node:crypto'
import { categoryDisabled } from '../email/emailPolicy.js'
import { canonicalAdminPermission } from '../platform/canonicalAdminAuth.js'
import { loadCanonicalAccessContext } from '../platform/accessContext.js'
import { inputError } from './common.js'
import { addressKey, validAddress } from './leadMailboxContacts.js'
import { inTransaction } from './leadMailboxContent.js'

const facility=1
const address='team@vortexathletics.com'
const label='Label_1'
export const teamLabelName='Vortex Leads'
const callback='/api/lead-mailbox/google/callback'
const redirectUri='https://vortex-backend-qybl.onrender.com'+callback
const scopes=['https://www.googleapis.com/auth/gmail.readonly','https://www.googleapis.com/auth/gmail.send']
const digest=value=>createHash('sha256').update(value).digest('base64url')
const clientHash=env=>digest(env.LEAD_MAIL_CLIENT_ID || '')
const keyMaterial=env=>env.LEAD_MAIL_OAUTH_KEY || env.JWT_SECRET
const eligible=(id,env)=>Number(id)===facility && !env.LEAD_MAIL_REFRESH_TOKEN
  && Number(env.LEAD_MAIL_FACILITY_ID || facility)===facility
  && addressKey(env.LEAD_MAIL_ADDRESS || address)===address && (env.LEAD_MAIL_LABEL_ID || label)===label
const clientReady=(id,env)=>eligible(id,env) && !!env.LEAD_MAIL_CLIENT_ID?.trim()
  && !!env.LEAD_MAIL_CLIENT_SECRET?.trim() && Buffer.byteLength(keyMaterial(env)?.trim() || '')>=32
const sendingEnabled=env=>env.LEAD_MAIL_SEND_ENABLED==='true' && !categoryDisabled('lead_follow_up')

function derive(env,purpose) {
  return hkdfSync('sha256',keyMaterial(env),'vortex:lead-mail:gmail:v1',purpose,32)
}
const verifier=(env,state)=>createHmac('sha256',derive(env,'pkce')).update(state).digest('base64url')
const aad=(hash,grantId)=>Buffer.from(JSON.stringify([facility,address,label,hash,grantId]))
function seal(token,env,grantId) {
  const iv=randomBytes(12)
  const cipher=createCipheriv('aes-256-gcm',derive(env,'offline-refresh'),iv)
  cipher.setAAD(aad(clientHash(env),grantId))
  const bytes=Buffer.concat([cipher.update(token,'utf8'),cipher.final()])
  return Buffer.concat([iv,cipher.getAuthTag(),bytes])
}
function unseal(row,env) {
  const data=row.token_ciphertext
  const cipher=createDecipheriv('aes-256-gcm',derive(env,'offline-refresh'),data.subarray(0,12))
  cipher.setAAD(aad(row.client_hash,row.grant_id))
  cipher.setAuthTag(data.subarray(12,28))
  return Buffer.concat([cipher.update(data.subarray(28)),cipher.final()]).toString('utf8')
}

// Legacy explicitly configured mailbox installations continue to work. A
// service-managed refresh token is never returned, replaced or revoked here.
export function mailboxOptions(facilityId,env=process.env) {
  const account=addressKey(env.LEAD_MAIL_ADDRESS || address)
  const source=String(env.LEAD_MAIL_LABEL_ID || '').trim()
  const configured=Number(env.LEAD_MAIL_FACILITY_ID)===Number(facilityId)
    && validAddress(account) && /^Label_[\w-]+$/.test(source)
    && Boolean(env.LEAD_MAIL_CLIENT_ID && env.LEAD_MAIL_CLIENT_SECRET && env.LEAD_MAIL_REFRESH_TOKEN)
  return {address:account,label:source,configured,sendingEnabled:configured && sendingEnabled(env)}
}

export async function activeMailbox(db,facilityId,env=process.env) {
  const defaults=mailboxOptions(facilityId,env)
  if (defaults.configured || !clientReady(facilityId,env)) return defaults
  const {rows:[grant]}=await db.query(`SELECT grant_id,connected_at FROM lead_mail_oauth_grant
    WHERE facility_id=$1 AND address=$2 AND label_id=$3 AND client_hash=$4`,[facility,address,label,clientHash(env)])
  return {address,label,configured:!!grant,grantId:grant?.grant_id,connectedAt:grant?.connected_at,
    sendingEnabled:!!grant && sendingEnabled(env)}
}

export async function connectionStatus(db,actor,env=process.env) {
  const info=await activeMailbox(db,actor.facilityId,env)
  const mode=info.grantId?'oauth':info.configured?'environment':'none'
  return {canManage:!!actor.canTriage && eligible(actor.facilityId,env),mode,
    configured:info.configured,connected:info.configured,clientReady:clientReady(actor.facilityId,env),
    address:info.address,label:mode==='environment'?info.label:teamLabelName,connectedAt:info.connectedAt || null,
    autoSync:info.configured && env.LEAD_MAIL_AUTO_SYNC==='true',sendingEnabled:info.sendingEnabled,redirectUri}
}

export async function mailboxCredential(db,options,env=process.env) {
  if (!options.grantId) return env.LEAD_MAIL_REFRESH_TOKEN
  if (!clientReady(facility,env) || options.address!==address || options.label!==label)
    throw inputError('Reconnect the team mailbox.',409)
  const {rows:[row]}=await db.query(`SELECT grant_id,client_hash,token_ciphertext FROM lead_mail_oauth_grant
    WHERE facility_id=$1 AND grant_id=$2 AND address=$3 AND label_id=$4 AND client_hash=$5`,
    [facility,options.grantId,address,label,clientHash(env)])
  if (!row) throw inputError('The mailbox connection changed. Refresh before continuing.',409)
  return unseal(row,env)
}

// Synchronization already holds the matching session lock. A queued send
// checks its original grant again under a shared lock before transmission.
export async function lockSendGrant(db,options) {
  if (!options.grantId) return
  await db.query('SELECT pg_advisory_xact_lock_shared(846899,$1)',[facility])
  const {rowCount}=await db.query('SELECT 1 FROM lead_mail_oauth_grant WHERE facility_id=$1 AND grant_id=$2',[facility,options.grantId])
  if (!rowCount) throw inputError('The team mailbox was disconnected before sending.',409)
}

function assertManager(actor,env) {
  if (!actor.canTriage || !eligible(actor.facilityId,env)) throw inputError('Mailbox administrator access is required.',403)
}
async function checkAccess(db,userId) {
  const access=await loadCanonicalAccessContext(db,userId)
  if (!access?.isActive || !access.portalAccess.admin || access.facilityId!==facility) return false
  for (const permission of ['members.view','members.edit','marketing.manage','admin_access.manage']) {
    if (!await canonicalAdminPermission(db,userId,permission)) return false
  }
  return true
}
const audit=(db,user,action)=>db.query(
  'INSERT INTO lead_mail_oauth_activity(facility_id,actor_id,action) VALUES($1,$2,$3)',[facility,user,action])
const client=(google,env)=>new google.auth.OAuth2(env.LEAD_MAIL_CLIENT_ID,env.LEAD_MAIL_CLIENT_SECRET,redirectUri)

export async function authorizeMailbox(pool,actor,env=process.env) {
  assertManager(actor,env)
  if (!clientReady(actor.facilityId,env)) throw inputError('Configure the Google web client on the backend first.',409)
  const {google}=await import('googleapis')
  const state=randomBytes(32).toString('base64url')
  const url=client(google,env).generateAuthUrl({
    access_type:'offline',prompt:'consent select_account',scope:scopes,login_hint:address,
    state,code_challenge:digest(verifier(env,state)),code_challenge_method:'S256',
  })
  await inTransaction(pool,async db=>{
    await db.query('SELECT pg_advisory_xact_lock(846899,$1)',[facility])
    await db.query(`INSERT INTO lead_mail_oauth_state(facility_id,state_hash,client_hash,actor_id)
      VALUES($1,$2,$3,$4) ON CONFLICT(facility_id) DO UPDATE SET state_hash=excluded.state_hash,
      client_hash=excluded.client_hash,actor_id=excluded.actor_id,issued_at=excluded.issued_at,
      expires_at=excluded.expires_at,claimed_at=NULL`,[facility,digest(state),clientHash(env),actor.userId])
    await audit(db,actor.userId,'authorize')
  })
  return {url}
}

async function exchangeCode(env,code,codeVerifier) {
  const {google}=await import('googleapis')
  const auth=client(google,env)
  const {tokens}=await auth.getToken({code,codeVerifier,redirect_uri:redirectUri})
  auth.setCredentials(tokens)
  const gmail=google.gmail({version:'v1',auth,timeout:15000})
  const profile=(await gmail.users.getProfile({userId:'me'})).data
  // Never read a label or any mail from a different account.
  const selected=addressKey(profile.emailAddress)===address
    ? (await gmail.users.labels.get({userId:'me',id:label})).data : null
  return {account:profile.emailAddress,label:selected,scope:tokens.scope,refresh:tokens.refresh_token}
}

export async function finishMailboxAuthorization(pool,query,{env=process.env,exchange=exchangeCode,allowed=checkAccess}={}) {
  if (!clientReady(facility,env) || typeof query.state!=='string' || !/^[\w-]{43}$/.test(query.state))return 'expired'
  const key=[facility,digest(query.state),clientHash(env)]
  // The claim commits before contacting Google. Even denied or failed grants
  // cannot replay, and no third-party exception is propagated to application logs.
  const {rows:[request]}=await pool.query(`UPDATE lead_mail_oauth_state SET claimed_at=clock_timestamp()
    WHERE facility_id=$1 AND state_hash=$2 AND client_hash=$3 AND expires_at>clock_timestamp()
      AND claimed_at IS NULL RETURNING actor_id`,key)
  if (!request)return 'expired'
  if (query.error || typeof query.code!=='string' || !query.code || query.code.length>4096)return 'denied'
  if (!await allowed(pool,request.actor_id))return 'expired'
  const grant=await exchange(env,query.code,verifier(env,query.state))
  if (addressKey(grant.account)!==address)return 'account'
  if (grant.label?.id!==label || grant.label?.name!==teamLabelName || grant.label?.type!=='user')return 'label'
  const granted=new Set(String(grant.scope || '').split(/\s+/))
  if (!grant.refresh || !scopes.every(scope=>granted.has(scope)))return 'permissions'
  const grantId=randomUUID()
  const encrypted=seal(grant.refresh,env,grantId)
  return inTransaction(pool,async db=>{
    await db.query('SELECT pg_advisory_xact_lock(846899,$1)',[facility])
    const current=await db.query(`DELETE FROM lead_mail_oauth_state WHERE facility_id=$1 AND state_hash=$2
      AND client_hash=$3 AND expires_at>clock_timestamp() AND claimed_at IS NOT NULL`,key)
    if (!current.rowCount || !await allowed(db,request.actor_id))return 'expired'
    await db.query(`INSERT INTO lead_mail_oauth_grant(facility_id,grant_id,client_hash,address,label_id,token_ciphertext,actor_id)
      VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(facility_id) DO UPDATE SET grant_id=excluded.grant_id,
      client_hash=excluded.client_hash,address=excluded.address,label_id=excluded.label_id,
      token_ciphertext=excluded.token_ciphertext,actor_id=excluded.actor_id,connected_at=excluded.connected_at`,
      [facility,grantId,clientHash(env),address,label,encrypted,request.actor_id])
    await audit(db,request.actor_id,'connected')
    return 'connected'
  })
}

async function revokeGoogle(token) {
  const response=await fetch('https://oauth2.googleapis.com/revoke',{method:'POST',body:new URLSearchParams({token}),
    redirect:'error',signal:AbortSignal.timeout(10000)})
  return response.ok
}

export async function disconnectMailbox(pool,actor,{env=process.env,revoke=revokeGoogle}={}) {
  assertManager(actor,env)
  return inTransaction(pool,async db=>{
    await db.query('SELECT pg_advisory_xact_lock(846899,$1)',[facility])
    await db.query('DELETE FROM lead_mail_oauth_state WHERE facility_id=$1',[facility])
    const {rows:[prior]}=await db.query('DELETE FROM lead_mail_oauth_grant WHERE facility_id=$1 RETURNING *',[facility])
    await audit(db,actor.userId,'disconnected')
    let revoked=false
    if (prior) {
      try {revoked=await revoke(unseal(prior,env))} catch { /* Disconnect locally even if Google is unavailable. */ }
    }
    return {disconnected:true,revoked}
  })
}

const notices={
  connected:'The team mailbox is connected. Close this tab and return to the Vortex inbox.',
  expired:'This connection request expired or changed. Start again from the Vortex inbox.',
  denied:'Google authorization was cancelled. You can close this tab and try again.',
  account:'Select team@vortexathletics.com when you reconnect from the Vortex inbox.',
  label:'The Vortex Leads label could not be verified. Check the team mailbox label and reconnect.',
  permissions:'Approve both Gmail read and send permissions and allow offline access to connect the mailbox.',
  failed:'Google authorization could not be completed. Check the Google client settings and try again.',
}
const resultPath='/api/lead-mailbox/google/result'
export function registerMailboxOAuthCallback(app,pool) {
  // Public GET outside /api/admin. Do not log the URL, Google response or code.
  app.get(callback,async(req,res)=>{
    res.set({'Cache-Control':'no-store','Referrer-Policy':'no-referrer'})
    let outcome='failed'
    try {outcome=await finishMailboxAuthorization(pool,req.query)} catch { /* Provider errors may contain credentials. */ }
    res.redirect(303,resultPath+'/'+outcome)
  })
  app.get(resultPath+'/:outcome',(req,res)=>{
    const outcome=Object.hasOwn(notices,req.params.outcome)?req.params.outcome:'failed'
    res.set({'Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Robots-Tag':'noindex, nofollow',
      'Content-Security-Policy':"default-src 'none'; frame-ancestors 'none'; base-uri 'none'"})
    res.type('html').send('<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Vortex team email</title></head><body><main><h1>Vortex team email</h1><p>'+notices[outcome]+'</p></main></body></html>')
  })
}
