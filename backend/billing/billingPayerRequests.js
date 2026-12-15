import crypto from 'node:crypto'
import bcrypt from 'bcryptjs'
import { normalizeSignupEmail } from '../auth/memberLoginIdentifiers.js'
import { updateMemberPassword, refreshMemberProfileComplete } from '../members/createMemberStub.js'
import { encryptAccountInviteToken, decryptAccountInviteToken } from '../email/accountInviteTokens.js'
import { sendBillingPayerRequestEmail } from '../email/billingPayerRequestEmail.js'
import { publicAppUrl } from '../email/publicAppUrl.js'
import { normalizePhoneNumber } from '../phoneNumbers.js'
import { isAdultOnDate, validateSignupUsername, assertUsernameIsNotReserved } from '../platform/familySignup.js'
import { canonicalActiveHouseholdMemberPredicate } from './householdMembership.js'
import { withBillingAccountCollectionLock } from './billingAccountCollectionLock.js'
import { loadCanonicalFinancialSnapshot } from './canonicalBillingAccount.js'
import { loadCustomerBillingAccount, loadTransactionClassDisplay } from './customerBillingQueries.js'
import { loadBillingPaymentCandidates, normalizeBillingChargeSelection } from './paymentAttemptReservations.js'
import { createCustomerBalanceCheckoutSession } from './customerBillingPayments.js'
import { createPaymentMethodSetupSession, completePaymentMethodSetupSession, getStripeClient } from './stripeBilling.js'
import { recordBillingActivity } from './billingActivity.js'
import { loadExistingAccountCredits } from './existingAccountCredit.js'

const digest = value => crypto.createHash('sha256').update(String(value ?? '')).digest('hex')
const error = (message, statusCode = 400) => Object.assign(new Error(message), { statusCode })
const denied = () => error('This billing request is invalid, expired, or no longer belongs to the current family payer. Ask Vortex for a new request.', 401)
const date = value => value instanceof Date ? value.toISOString().slice(0,10) : String(value || '').slice(0,10)
const token = () => crypto.randomBytes(32).toString('hex')

async function requestChoices(db, accountId, snapshotLoader = loadCanonicalFinancialSnapshot) {
  const candidates = await loadBillingPaymentCandidates(db,{accountId})
  const display = await loadTransactionClassDisplay(db,candidates.map(row=>row.id))
  const members = (await db.query(`SELECT id,first_name,last_name FROM member WHERE id=ANY($1::bigint[])`,
    [candidates.map(row=>row.member_id).filter(Boolean)])).rows
  const memberNames=new Map(members.map(m=>[Number(m.id),`${m.first_name} ${m.last_name}`.trim()]))
  const charges = candidates.map(row=>({chargeId:row.id,
    memberName:memberNames.get(Number(row.member_id))||'Family',
    description:display.get(row.id)?.description||row.description,
    billingMonth:date(row.service_period_start||row.created_at).slice(0,7),
    classKey:row.subscription_id ? `subscription:${row.subscription_id}` : `fee:${row.description}`,
    availableCents:row.available_cents,creditAppliedCents:Number(row.credit_applied_cents||0)}))
  const availableAmountCents=Math.max(0,Math.min(charges.reduce((sum,row)=>sum+row.availableCents,0),
    (await snapshotLoader(db,{accountId})).collectibleBalanceCents))
  const credits=await loadExistingAccountCredits(db,accountId)
  return {charges,credits,availableCreditCents:credits.reduce((sum,row)=>sum+row.availableCents,0),availableAmountCents,
    selectionRevision:digest(JSON.stringify({charges,availableAmountCents,credits}))}
}

function requestSelection(input, preview) {
  let ids
  try { ids=normalizeBillingChargeSelection(input.selectedChargeIds) } catch(e) { throw error(e.message) }
  if(input.adminMessage!=null && typeof input.adminMessage!=='string')throw error('Enter a text message to the payer.')
  const adminMessage=String(input.adminMessage??'').trim()
  if(adminMessage.length>4000)throw error('The message must be 4,000 characters or fewer.')
  if(!ids)return {chargeSelection:null,amountCents:preview.amountCents,adminMessage}
  if(input.selectionRevision!==preview.selectionRevision)throw error('The available bills changed. Refresh the request before sending.',409)
  const chargeSelection=ids.map(id=>preview.charges.find(row=>row.chargeId===id))
  if(chargeSelection.some(row=>!row))throw error('A selected bill is no longer available for this family.',409)
  const maximum=Math.min(preview.availableAmountCents,chargeSelection.reduce((sum,row)=>sum+row.availableCents,0))
  if(!Number.isSafeInteger(input.amountCents)||input.amountCents<=0||input.amountCents>maximum) {
    throw error('Enter a positive payment amount no greater than the selected unpaid bills and available family balance.')
  }
  return {chargeSelection,amountCents:input.amountCents,adminMessage}
}

async function payerContext(db, accountId) {
  const row = (await db.query(`SELECT a.*,f.facility_id,f.family_name,loc.timezone AS facility_timezone,
      m.id AS member_id,m.first_name,m.last_name,m.email AS payer_email,m.date_of_birth,
      m.username AS member_username,m.app_user_id,u.username AS login_username,
      (u.id IS NOT NULL AND (NOT u.is_active OR NOT u.member_portal_access_active
        OR u.role::text IN ('MASTER_ADMIN','ADMIN','COACH') OR loc.owner_user_id=u.id
        OR EXISTS(SELECT 1 FROM app_user_role r WHERE r.user_id=u.id AND r.role::text IN ('MASTER_ADMIN','ADMIN','COACH')))) AS restricted_login
    FROM family_billing_account a JOIN family f ON f.id=a.family_id
    JOIN facility loc ON loc.id=f.facility_id
    JOIN member m ON m.id=a.payer_member_id AND m.facility_id=f.facility_id
    LEFT JOIN app_user u ON u.id=m.app_user_id AND u.facility_id=m.facility_id
    WHERE a.id=$1 AND a.is_active AND NOT f.archived
      AND ${canonicalActiveHouseholdMemberPredicate({ memberAlias:'m', familyIdReference:'a.family_id' })}`, [accountId])).rows[0]
  if (!row) throw error('Select an active family payer before sending a billing request.',409)
  if (row.restricted_login) throw error('This payer has a staff or disabled login. Use a regular payment request and their existing sign-in.',409)
  if (row.date_of_birth && !isAdultOnDate(date(row.date_of_birth))) throw error('The family payer must be an adult.',409)
  return row
}

export async function payerRequestAmount(db, accountId, snapshotLoader = loadCanonicalFinancialSnapshot, request = null) {
  if(request?.completed_at)return Number(request.checkout_amount_cents||request.amount_cents)
  if(request?.charge_selection) {
    // The reservation may commit before the request's Checkout ID is saved.
    // Its deterministic key recovers that collector after a dropped response.
    const attempt=(await db.query(`SELECT amount_cents FROM billing_payment_attempt
      WHERE family_billing_account_id=$1 AND attempt_type='member_balance_checkout'
        AND (stripe_checkout_session_id=$2 OR request_key=$3)
        AND (status IN ('pending','processing','reconciliation_required') OR (status='reserved' AND expires_at>now()))
      ORDER BY id DESC LIMIT 1`,[accountId,request.checkout_id,
      `payer-request:${request.id}:${request.checkout_id||'initial'}`])).rows[0]
    if(attempt)return Number(attempt.amount_cents)
    const {charges,availableAmountCents}=await requestChoices(db,accountId,snapshotLoader)
    const available=request.charge_selection.reduce((sum,selected)=>sum+Math.min(selected.availableCents,
      charges.find(row=>row.chargeId===selected.chargeId)?.availableCents||0),0)
    return Math.min(Number(request.amount_cents),availableAmountCents,available)
  }
  const invoice = (await db.query(`SELECT total_cents FROM billing_monthly_invoice
    WHERE family_billing_account_id=$1 AND status IN ('draft','open','failed','payment_method_required')
    ORDER BY billing_month,id LIMIT 1`,[accountId])).rows[0]
  if (invoice) return Number(invoice.total_cents)
  if(request?.checkout_id?.startsWith('cs_')) {
    const attempt=(await db.query(`SELECT amount_cents FROM billing_payment_attempt
      WHERE family_billing_account_id=$1 AND stripe_checkout_session_id=$2
        AND (status IN ('pending','processing','reconciliation_required') OR (status='reserved' AND expires_at>now()))
      ORDER BY id DESC LIMIT 1`,[accountId,request.checkout_id])).rows[0]
    if(attempt)return Number(attempt.amount_cents)
  }
  return Math.max(0,(await snapshotLoader(db,{accountId})).collectibleBalanceCents)
}

export async function previewBillingPayerRequest(db,{familyId,facilityId},dependencies={}) {
  const account = await loadCustomerBillingAccount(db,familyId,facilityId)
  if (!account) throw error('Family billing account not found.',404)
  const payer = await payerContext(db,account.id)
  const email = normalizeSignupEmail(payer.payer_email)
  if (!email) throw error('Add a valid email address to the family payer before sending.',409)
  const amountCents = await payerRequestAmount(db,account.id,dependencies.snapshotLoader)
  const choices=await requestChoices(db,account.id,dependencies.snapshotLoader)
  if (!Number.isSafeInteger(amountCents)) throw error('The payment balance is unavailable. Refresh the account.',409)
  return { accountId:Number(account.id), payerMemberId:Number(payer.member_id),
    payerName:`${payer.first_name} ${payer.last_name}`.trim(), recipientEmail:email, amountCents,
    loginIdentifier:payer.login_username || payer.member_username || email, payerRevision:Number(payer.payer_revision),
    ...choices }
}

export async function sendBillingPayerRequest(pool,input,{send=sendBillingPayerRequestEmail,...dependencies}={}) {
  if (!/^[A-Za-z0-9_.:-]{8,120}$/.test(String(input.requestKey||''))) throw error('A valid Idempotency-Key is required.')
  const initial = await previewBillingPayerRequest(pool,input,dependencies)
  return withBillingAccountCollectionLock(pool,initial.accountId,async db=>{
    await db.query('BEGIN')
    try {
      await db.query('SELECT id FROM family_billing_account WHERE id=$1 FOR UPDATE',[initial.accountId])
      const preview = await previewBillingPayerRequest(db,input,dependencies)
      if (preview.payerMemberId!==Number(input.payerMemberId) || preview.payerRevision!==Number(input.payerRevision)
        || preview.recipientEmail!==input.recipientEmail || (input.selectedChargeIds==null && preview.amountCents!==input.amountCents)) {
        throw error('The payer or amount changed. Refresh the request before sending.',409)
      }
      const selection=requestSelection(input,preview)
      if(selection.amountCents<=0)throw error('There is no remaining payment to request. Apply existing credit to the selected bills first.',409)
      const result={...preview,amountCents:selection.amountCents,chargeSelection:selection.chargeSelection,adminMessage:selection.adminMessage}
      let request = (await db.query('SELECT * FROM billing_payer_request WHERE family_billing_account_id=$1 AND request_key=$2 FOR UPDATE',[preview.accountId,input.requestKey])).rows[0]
      if (request?.revoked_at || request && new Date(request.expires_at)<=new Date()) throw error('This request has expired. Send a new request.',409)
      if(request && (Number(request.amount_cents)!==selection.amountCents
        || request.admin_message!==selection.adminMessage
        || JSON.stringify(request.charge_selection?.map(row=>row.chargeId)??null)!==JSON.stringify(selection.chargeSelection?.map(row=>row.chargeId)??null))) {
        throw error('This send was already used for different request details. Close and prepare a new request.',409)
      }
      if (!request) {
        const secret=token(),password=crypto.randomBytes(12).toString('base64url')
        request=(await db.query(`INSERT INTO billing_payer_request(family_billing_account_id,payer_member_id,payer_revision,
          recipient_email,login_identifier,amount_cents,request_key,token_hash,token_ciphertext,temporary_password_hash,password_ciphertext,expires_at,created_by_user_id,charge_selection,admin_message)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,now()+interval '7 days',$12,$13::jsonb,$14) RETURNING *`,
        [preview.accountId,preview.payerMemberId,preview.payerRevision,preview.recipientEmail,preview.loginIdentifier,selection.amountCents,input.requestKey,
          digest(secret),encryptAccountInviteToken(secret),await bcrypt.hash(password,10),encryptAccountInviteToken(password),input.actorUserId,
          selection.chargeSelection ? JSON.stringify(selection.chargeSelection) : null,selection.adminMessage])).rows[0]
      }
      if (request.delivery_status==='sent') { await db.query('COMMIT');return {id:Number(request.id),...result,expiresAt:request.expires_at,replayed:true} }
      const delivery=await send({request,token:decryptAccountInviteToken(request.token_ciphertext),password:decryptAccountInviteToken(request.password_ciphertext),payerName:preview.payerName})
      if (!delivery?.sent) throw error('The billing request email could not be delivered. No login credentials were changed.',503)
      await db.query(`UPDATE billing_payer_request SET delivery_status='sent',sent_at=now() WHERE id=$1`,[request.id])
      // A newer delivered request invalidates older links and their setup sessions.
      await db.query('UPDATE billing_payer_request SET revoked_at=now() WHERE family_billing_account_id=$1 AND id<>$2 AND completed_at IS NULL AND revoked_at IS NULL',[preview.accountId,request.id])
      await recordBillingActivity(db,{eventKey:`billing-payer-request-sent:${request.id}`,accountId:preview.accountId,
        memberId:preview.payerMemberId,eventType:'billing_payer_request_sent',summary:'Billing account setup and payment request emailed to the family payer.',
        details:{requestId:Number(request.id),recipientEmail:preview.recipientEmail,amountCents:selection.amountCents,
          selectedChargeIds:selection.chargeSelection?.map(row=>row.chargeId),adminMessage:selection.adminMessage},actorUserId:input.actorUserId})
      await db.query('COMMIT')
      return {id:Number(request.id),...result,expiresAt:request.expires_at,replayed:false}
    } catch(e){await db.query('ROLLBACK');throw e}
  })
}

async function activeRequest(db,id,check=null) {
  if (!Number.isSafeInteger(Number(id)) || Number(id)<=0) throw denied()
  const request=(await db.query('SELECT * FROM billing_payer_request WHERE id=$1',[id])).rows[0]
  if (!request || request.delivery_status!=='sent' || request.revoked_at || new Date(request.expires_at)<=new Date() || check&&!check(request)) throw denied()
  const payer=await payerContext(db,request.family_billing_account_id)
  if (Number(payer.member_id)!==Number(request.payer_member_id) || Number(payer.payer_revision)!==Number(request.payer_revision)
    || normalizeSignupEmail(payer.payer_email)!==request.recipient_email) throw denied()
  return {request,payer}
}

async function authorizedRequest(db,{requestId,sessionToken}) {
  if (!/^[a-f0-9]{64}$/.test(String(sessionToken||''))) throw denied()
  return activeRequest(db,requestId,request=>request.session_hash===digest(sessionToken)
    && request.session_expires_at && new Date(request.session_expires_at)>new Date())
}

export async function authenticateBillingPayerRequest(pool,{requestId,linkToken,login,password}) {
  const client=await pool.connect()
  try {
    await client.query('BEGIN')
    await client.query('SELECT id FROM billing_payer_request WHERE id=$1 FOR UPDATE',[requestId])
    const {request}=await activeRequest(client,requestId)
    if (request.authenticated_at || !/^[a-f0-9]{64}$/.test(String(linkToken||'')) || request.token_hash!==digest(linkToken)
      || String(login||'').trim().toLowerCase()!==request.login_identifier.toLowerCase()
      || typeof password!=='string' || password.length>200 || !await bcrypt.compare(password,request.temporary_password_hash)) throw denied()
    const sessionToken=token()
    await client.query(`UPDATE billing_payer_request SET session_hash=$2,session_expires_at=LEAST(expires_at,now()+interval '2 hours'),authenticated_at=now() WHERE id=$1`,[request.id,digest(sessionToken)])
    await client.query('COMMIT')
    return {sessionToken}
  }catch(e){await client.query('ROLLBACK');throw e}finally{client.release()}
}

async function familyMembers(db,payer,lock=false) {
  return (await db.query(`SELECT m.id,m.first_name,m.last_name,m.email,m.phone,m.date_of_birth,m.gender,m.address,
      m.billing_street,m.billing_city,m.billing_state,m.billing_zip,m.medical_concerns,m.no_injury_history,
      m.injury_history_body_part,m.injury_history_notes,
      (m.id=$3 OR ((m.date_of_birth IS NULL OR m.date_of_birth>
        ((now() AT TIME ZONE $4)::date-interval '18 years')::date)
        AND EXISTS(SELECT 1 FROM parent_guardian_authority g WHERE g.parent_member_id=$3
          AND g.child_member_id=m.id AND g.has_legal_authority=TRUE))) AS can_edit
    FROM member m WHERE m.facility_id=$2 AND ${canonicalActiveHouseholdMemberPredicate({memberAlias:'m',familyIdReference:'$1'})}
    ORDER BY m.id ${lock ? 'FOR UPDATE OF m' : ''}`,[payer.family_id,payer.facility_id,payer.member_id,payer.facility_timezone||'America/New_York'])).rows.map(m=>({...m,id:Number(m.id),date_of_birth:date(m.date_of_birth)}))
}

export async function loadBillingPayerRequest(pool,auth,dependencies={}) {
  const {request,payer}=await authorizedRequest(pool,auth)
  return {id:Number(request.id),familyName:payer.family_name,payerMemberId:Number(payer.member_id),
    recipientEmail:request.recipient_email,username:payer.login_username||payer.member_username||'',
    members:await familyMembers(pool,payer),amountCents:await payerRequestAmount(pool,payer.id,dependencies.snapshotLoader,request),
    requestedAmountCents:request.amount_cents,profileVerified:!!request.profile_verified_at,
    chargeSelection:request.charge_selection,adminMessage:request.admin_message,
    cardVerified:!!request.card_verified_at,completed:!!request.completed_at,expiresAt:request.expires_at}
}

function checkedDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value))) throw error('Enter a valid date of birth for each family member.')
  const parsed=new Date(`${value}T12:00:00Z`)
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0,10)!==value || value>date(new Date())) throw error('Enter a valid date of birth in the past.')
  return value
}

export async function completeBillingPayerProfile(pool,auth,input) {
  const initial=await authorizedRequest(pool,auth)
  return withBillingAccountCollectionLock(pool,initial.payer.id,async db=>{
    await db.query('BEGIN')
    try {
      await db.query('SELECT id FROM family_billing_account WHERE id=$1 FOR UPDATE',[initial.payer.id])
      await db.query('SELECT id FROM billing_payer_request WHERE id=$1 FOR UPDATE',[auth.requestId])
      const {request,payer}=await authorizedRequest(db,auth)
      if(request.profile_verified_at){await db.query('COMMIT');return {verified:true,replayed:true}}
      if(input.confirmed!==true) throw error('Confirm that you reviewed all family information.')
      const username=validateSignupUsername(input.username)
      if(!username)throw error('Choose a permanent username.')
      if(typeof input.password!=='string'||input.password.length<8||Buffer.byteLength(input.password)>72||input.password!==input.confirmPassword)throw error('Choose a matching password of 8 characters or more, up to 72 bytes.')
      if(await bcrypt.compare(input.password,request.temporary_password_hash)) throw error('Choose a new password different from your temporary password.')
      const members=await familyMembers(db,payer,true)
      if(!Array.isArray(input.members)||input.members.length!==members.length||new Set(input.members.map(m=>Number(m.id))).size!==members.length)throw error('Review every current family member before continuing.',409)
      await assertUsernameIsNotReserved(db,username)
      const conflict=(await db.query(`SELECT id FROM app_user WHERE (LOWER(BTRIM(username))=LOWER($1) OR LOWER(BTRIM(email))=LOWER($1)) AND id IS DISTINCT FROM $2::bigint
        UNION ALL SELECT id FROM member WHERE LOWER(BTRIM(username))=LOWER($1) AND id<>$3 LIMIT 1`,[username,payer.app_user_id,payer.member_id])).rows[0]
      if(conflict) throw error('That username is already in use.',409)
      const emailConflict=(await db.query('SELECT id FROM app_user WHERE LOWER(BTRIM(email))=LOWER($1) AND id IS DISTINCT FROM $2::bigint LIMIT 1',[request.recipient_email,payer.app_user_id])).rows[0]
      if(emailConflict)throw error('This email is linked to another login. Ask Vortex to link the correct existing account.',409)
      for(const member of members){
        const supplied=input.members.find(m=>Number(m.id)===member.id)
        if(!supplied) throw error('Family membership changed. Review the family again.',409)
        if(!member.can_edit){
          const unchanged=Object.keys(member).filter(key=>!['id','can_edit'].includes(key)).every(key=>
            String(supplied[key]??'').trim()===String(member[key]??'').trim())
          if(!unchanged)throw error('You may correct your own information and children for whom you have legal authority. Other adults must update their own profiles.',403)
          continue
        }
        const firstName=String(supplied.first_name||'').trim(),lastName=String(supplied.last_name||'').trim()
        if(!firstName||!lastName||firstName.length>100||lastName.length>100) throw error('Enter each family member’s first and last name.')
        const dob=checkedDate(supplied.date_of_birth)
        if(member.date_of_birth&&member.date_of_birth!==dob) throw error('Ask Vortex to correct an existing date of birth before continuing.',409)
        if(member.id!==Number(payer.member_id)&&isAdultOnDate(dob)) throw error('Ask Vortex to correct a birth date that changes adult or guardian authorization.',409)
        if(member.id===Number(payer.member_id)&&!isAdultOnDate(dob)) throw error('The family payer must be 18 or older.')
        const phone=supplied.phone?normalizePhoneNumber(supplied.phone):null
        if((member.id===Number(payer.member_id)||supplied.phone)&&!phone) throw error('Enter a complete 10-digit phone number.')
        const gender=String(supplied.gender||'').trim()
        const medical=String(supplied.medical_concerns||'').trim()
        const bodyPart=String(supplied.injury_history_body_part||'').trim(),notes=String(supplied.injury_history_notes||'').trim()
        if(!gender||!medical||(!supplied.no_injury_history&&(!bodyPart||!notes))) throw error('Complete each family member’s gender, medical concerns (or “None”), and injury history.')
        const address=String(supplied.address||'').trim()
        const street=String(supplied.billing_street||'').trim(),city=String(supplied.billing_city||'').trim(),state=String(supplied.billing_state||'').trim(),zip=String(supplied.billing_zip||'').trim()
        if(member.id===Number(payer.member_id)&&(!street||!city||!state||!zip)) throw error('Enter your complete billing address.')
        const fields=[firstName,lastName,gender,medical,bodyPart,notes,address,street,city,state,zip]
        if(fields.some(value=>value.length>2000))throw error('Family information fields must be 2,000 characters or fewer.')
        await db.query(`UPDATE member SET first_name=$2,last_name=$3,date_of_birth=$4,phone=$5,gender=$6,
          address=$7,billing_street=$8,billing_city=$9,billing_state=$10,billing_zip=$11,medical_concerns=$12,
          no_injury_history=$13,injury_history_body_part=$14,injury_history_notes=$15,updated_at=now() WHERE id=$1`,
        [member.id,firstName,lastName,dob,phone,gender,address,street,city,state,zip,medical,supplied.no_injury_history===true,bodyPart,notes])
        await refreshMemberProfileComplete(db,member.id)
        if(member.id===Number(payer.member_id)){
          await db.query('UPDATE member SET username=$2 WHERE id=$1',[member.id,username])
          const updated=await updateMemberPassword(db,member.id,input.password,{allowStaffPasswordChange:false})
          await db.query(`UPDATE app_user SET username=$2,full_name=$3,phone=$4,address=$5,email=$6,updated_at=now() WHERE id=$1`,[updated.app_user_id,username,`${firstName} ${lastName}`,phone,address,request.recipient_email])
          await db.query(`UPDATE family_billing_account SET billing_email=$2,billing_phone=$3,billing_street=$4,
            billing_city=$5,billing_state=$6,billing_zip=$7,updated_at=now() WHERE id=$1`,[payer.id,request.recipient_email,phone,street,city,state,zip])
        }
      }
      await db.query('UPDATE billing_payer_request SET profile_verified_at=now() WHERE id=$1',[request.id])
      await recordBillingActivity(db,{eventKey:`billing-payer-profile:${request.id}`,accountId:payer.id,memberId:payer.member_id,
        eventType:'billing_payer_profile_verified',summary:'The family payer set permanent credentials and verified family information.',actorType:'member',details:{requestId:Number(request.id)}})
      await db.query('COMMIT');return {verified:true}
    }catch(e){await db.query('ROLLBACK');throw e}
  })
}

export async function billingPayerRequestCard(pool,auth,input,dependencies={}) {
  const initial=await authorizedRequest(pool,auth)
  return withBillingAccountCollectionLock(pool,initial.payer.id,async db=>{
    const {request,payer}=await authorizedRequest(db,auth)
    if(!request.profile_verified_at)throw error('Set your permanent credentials and verify family information first.',409)
    const stripe=dependencies.stripe??await getStripeClient()
    if(!stripe)throw error('Online card setup is unavailable.',503)
    if(input.action==='confirm'){
      if(!request.setup_session_id)throw error('Start card setup before confirming it.',409)
      const session=await stripe.checkout.sessions.retrieve(request.setup_session_id)
      if(session.id!==request.setup_session_id || session.mode!=='setup'
        || Number(session.metadata?.familyBillingAccountId)!==Number(payer.id)
        || Number(session.metadata?.cardProviderMemberId)!==Number(payer.member_id)) throw error('Card setup does not belong to this family payer.',409)
      if(session.status!=='complete')throw error('Card setup has not completed. Add your card to continue.',409)
      await (dependencies.completeSetup??completePaymentMethodSetupSession)(db,{session,stripe})
      const current=await authorizedRequest(db,auth)
      const receipt=(await db.query('SELECT completed_at FROM family_payer_card_setup WHERE session_id=$1 AND billing_payer_request_id=$2',[request.setup_session_id,request.id])).rows[0]
      if(!receipt?.completed_at)throw error('Card setup needs confirmation before payment.',409)
      await db.query('UPDATE billing_payer_request SET card_verified_at=now() WHERE id=$1 AND payer_revision=$2',[request.id,current.payer.payer_revision])
      return {verified:true}
    }
    if(input.action!=='start'||input.consent!==true)throw error('Authorize saving your payment card before continuing.')
    if(request.setup_session_id){
      const existing=await stripe.checkout.sessions.retrieve(request.setup_session_id)
      if(existing.status==='open')return {url:existing.url}
      if(existing.status==='complete')return {needsConfirmation:true}
    }
    await db.query("UPDATE billing_payer_request SET card_consent_at=now(),card_consent_version='family_billing_v1' WHERE id=$1",[request.id])
    const session=await (dependencies.createSetup??createPaymentMethodSetupSession)(db,{account:payer,
      cardProviderMemberId:Number(payer.member_id),billingPayerRequestId:Number(request.id),
      returnUrl:`${publicAppUrl()}/billing/request?request=${request.id}&cardSetup=returned&session_id={CHECKOUT_SESSION_ID}`})
    if(!session?.url)throw error('Card setup could not be opened.',503)
    await db.query('UPDATE billing_payer_request SET setup_session_id=$2,card_verified_at=NULL WHERE id=$1',[request.id,session.id])
    return {url:session.url}
  })
}

export async function billingPayerRequestCheckout(pool,auth,input,dependencies={}) {
  const initial=await authorizedRequest(pool,auth)
  return withBillingAccountCollectionLock(pool,initial.payer.id,async db=>{
    const {request,payer}=await authorizedRequest(db,auth)
    if(!request.profile_verified_at||!request.card_verified_at)throw error('Verify your family information and add your payment card first.',409)
    const amountCents=await payerRequestAmount(db,payer.id,dependencies.snapshotLoader,request)
    if(amountCents<=0)return {noBalance:true,amountCents:0}
    if(input.confirmed!==true||input.amountCents!==amountCents)throw error('The amount changed. Review the current payment amount and confirm it.',409)
    let generation='initial'
    if(request.checkout_id){
      if(request.checkout_id.startsWith('in_')) {
        const previous=await confirmBillingPayerRequestPayment(db,auth,dependencies)
        if(previous.paid)return previous
      }
    }
    if(request.checkout_id?.startsWith('cs_')){
      const stripe=dependencies.stripe??await getStripeClient()
      const prior=await stripe.checkout.sessions.retrieve(request.checkout_id)
      if(prior.payment_status==='paid')return confirmBillingPayerRequestPayment(db,auth,dependencies)
      if(prior.status==='expired')generation=request.checkout_id
    }
    const checkout=await (dependencies.createCheckout??createCustomerBalanceCheckoutSession)(db,{account:payer,
      successUrl:`${publicAppUrl()}/billing/request?request=${request.id}&payment=returned`,
      cancelUrl:`${publicAppUrl()}/billing/request?request=${request.id}&payment=cancelled`,
      idempotencyKey:`payer-request:${request.id}:${generation}`,savePaymentMethodForAutopay:false,
      ...(request.charge_selection ? {amountCents,selectedChargeIds:request.charge_selection.map(row=>row.chargeId)} : {})})
    if(checkout.amountCents!==amountCents)throw error('The payable amount changed. Refresh this request before paying.',409)
    await db.query('UPDATE billing_payer_request SET checkout_id=$2,checkout_amount_cents=$3 WHERE id=$1',[request.id,checkout.id,checkout.amountCents])
    return {url:checkout.url,amountCents:checkout.amountCents,paid:checkout.status==='succeeded'}
  })
}

export async function confirmBillingPayerRequestPayment(pool,auth,dependencies={}) {
  const initial=await authorizedRequest(pool,auth)
  return withBillingAccountCollectionLock(pool,initial.payer.id,async db=>{
    const {request,payer}=await authorizedRequest(db,auth)
    if(!request.checkout_id)return {paid:false}
    const stripe=dependencies.stripe??await getStripeClient()
    if(!stripe)throw error('Payment confirmation is temporarily unavailable.',503)
    const invoice=request.checkout_id.startsWith('in_')
    const remote=invoice?await stripe.invoices.retrieve(request.checkout_id):await stripe.checkout.sessions.retrieve(request.checkout_id)
    const customerId=typeof remote.customer==='string'?remote.customer:remote.customer?.id
    if(remote.id!==request.checkout_id||customerId!==payer.stripe_customer_id||remote.currency!=='usd'
      ||(invoice?remote.total:remote.amount_total)!==request.checkout_amount_cents)throw error('The payment does not match this billing request.',409)
    const paid=invoice?remote.status==='paid':remote.payment_status==='paid'
    if(paid)await db.query('UPDATE billing_payer_request SET completed_at=COALESCE(completed_at,now()) WHERE id=$1',[request.id])
    return {paid,amountCents:request.checkout_amount_cents}
  })
}
