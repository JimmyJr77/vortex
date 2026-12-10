import { id, inputError } from './common.js'
import { canonicalActiveHouseholdMemberPredicate } from '../billing/householdMembership.js'
import { prepareFamilyEnrollmentCheckout } from '../platform/familyEnrollmentCheckout.js'
import { leadRegistrationCatalog } from './leadRegistration.js'
import { normalizeUpdatedPhoneNumber } from '../phoneNumbers.js'
import { sendEmail } from '../email/sendEmail.js'
import { memberPortalLoginUrl } from '../email/publicAppUrl.js'
import { normalizeSignupEmail } from '../auth/memberLoginIdentifiers.js'

const household = canonicalActiveHouseholdMemberPredicate({ memberAlias: 'm', familyIdReference: '$1' })

export async function enrollmentFamily(db, familyId, facilityId, viewerId = null) {
  const family = (await db.query('SELECT id,family_name FROM family WHERE id=$1 AND facility_id=$2 AND archived=FALSE', [id(familyId), id(facilityId)])).rows[0]
  if (!family) throw inputError('Family not found.', 404)
  const people = (await db.query(`SELECT m.id,m.first_name,m.last_name,m.email,m.phone,m.address,
    m.billing_street,m.billing_city,m.billing_state,m.billing_zip,m.date_of_birth::text,m.app_user_id,
    m.date_of_birth <= ((now() AT TIME ZONE COALESCE(f.timezone,'America/New_York'))::date - INTERVAL '18 years')::date AS is_adult,
    (m.id=$3 OR ((m.date_of_birth IS NULL OR m.date_of_birth > ((now() AT TIME ZONE COALESCE(f.timezone,'America/New_York'))::date - INTERVAL '18 years')::date)
      AND EXISTS(SELECT 1 FROM parent_guardian_authority a WHERE a.child_member_id=m.id AND a.parent_member_id=$3 AND a.has_legal_authority=TRUE))) AS can_edit
    FROM member m JOIN facility f ON f.id=m.facility_id WHERE m.facility_id=$2 AND ${household} ORDER BY m.id`, [familyId, facilityId, viewerId])).rows
  if (viewerId != null && !people.some(p => Number(p.id) === Number(viewerId) && p.is_adult)) throw inputError('An adult member of this family must sign in.', 403)
  const account = (await db.query('SELECT id,payer_member_id FROM family_billing_account WHERE family_id=$1 AND is_active=TRUE', [familyId])).rows[0]
  return { family, people: people.map(p => ({ ...p, id: Number(p.id) })), payerMemberId: account?.payer_member_id == null ? null : Number(account.payer_member_id) }
}

export async function prepareRequestSelections(db, family, selections) {
  if (!Array.isArray(selections) || selections.length < 1 || selections.length > 40) throw inputError('Choose between 1 and 40 classes.')
  const prepared = []
  for (const item of selections) {
    const person = family.people.find(p => p.id === Number(item.memberId))
    if (!person) throw inputError('Choose a current family member.')
    const form = (await db.query(`SELECT sf.program_id FROM scheduling_form sf JOIN program p ON p.id=sf.program_id WHERE sf.id=$1 AND p.facility_id=$2`, [id(item.formId ?? item.schedulingFormId), family.facilityId])).rows[0]
    if (!form) throw inputError('Class not found in this facility.')
    let selection
    try {
      selection = await prepareFamilyEnrollmentCheckout(db, { memberId: person.id, facilityId: family.facilityId,
        enrollment: { ...item, classEventId: Number(form.program_id), schedulingFormId: item.formId ?? item.schedulingFormId } })
    } catch (error) { throw inputError(error.message) }
    if (prepared.some(p => p.memberId === person.id && p.slotGroupId === selection.slotGroupId)) throw inputError('This family member already has that class time selected.')
    prepared.push(selection)
  }
  return prepared
}

export async function familyRequests(pool, facilityId, familyId) {
  const data = await enrollmentFamily(pool, familyId, facilityId)
  const requests = (await pool.query('SELECT * FROM family_enrollment_request WHERE family_id=$1 AND facility_id=$2 ORDER BY id DESC LIMIT 25', [familyId, facilityId])).rows
  return { ...data, requests }
}

export async function prepareFamilyRequest(pool, { facilityId, familyId, actorUserId, selection }) {
  const db = await pool.connect()
  try {
    await db.query('BEGIN')
    await db.query('SELECT id FROM family WHERE id=$1 AND facility_id=$2 FOR UPDATE', [id(familyId), id(facilityId)])
    const family = { ...await enrollmentFamily(db, familyId, facilityId), facilityId }
    const draft = (await db.query("SELECT * FROM family_enrollment_request WHERE family_id=$1 AND facility_id=$2 AND status='draft' ORDER BY id DESC LIMIT 1 FOR UPDATE", [familyId, facilityId])).rows[0]
    const selections = await prepareRequestSelections(db, family, [...(draft?.selections ?? []), selection])
    const result = draft
      ? await db.query('UPDATE family_enrollment_request SET selections=$2,revision=revision+1,updated_at=now() WHERE id=$1 RETURNING *', [draft.id, JSON.stringify(selections)])
      : await db.query('INSERT INTO family_enrollment_request(family_id,facility_id,created_by_user_id,selections) VALUES($1,$2,$3,$4) RETURNING *', [familyId, facilityId, actorUserId, JSON.stringify(selections)])
    await db.query('COMMIT')
    return result.rows[0]
  } catch (error) { await db.query('ROLLBACK'); throw error } finally { db.release() }
}

export async function sendFamilyRequest(pool, { facilityId, familyId, requestId, recipientMemberId, revision }, deliver = sendEmail) {
  const data = await enrollmentFamily(pool, familyId, facilityId, id(recipientMemberId))
  const recipient = data.people.find(p => p.id === Number(recipientMemberId))
  if (!recipient?.email || !recipient.app_user_id) throw inputError('This parent needs an email address and a Member Portal login. Set these up under Account security first.')
  const saved = (await pool.query(`UPDATE family_enrollment_request SET recipient_member_id=$4,status='sent',revision=revision+1,updated_at=now()
    WHERE id=$1 AND family_id=$2 AND facility_id=$3 AND revision=$5 AND status IN ('draft','sent') RETURNING *`, [id(requestId), familyId, facilityId, recipient.id, revision])).rows[0]
  if (!saved) throw inputError('This request changed. Refresh and try again.', 409)
  // Links contain no bearer credential. The recipient signs into their own account.
  const url = `${memberPortalLoginUrl()}&enrollmentRequest=${saved.id}`
  const text = `Please complete your family enrollment at Vortex Athletics. Review or correct names, dates of birth, addresses, classes and class times, then complete outstanding releases. The parent who supplies the payment card becomes the family payer.\n\nSign in to review: ${url}\n\nClass places are confirmed through checkout; this request does not reserve a place.`
  const delivery = await deliver({ to: recipient.email, subject: 'Complete your Vortex family enrollment', text })
  if (delivery?.sent === false) throw inputError('The request is saved, but email was not delivered. Retry sending it.', 502)
  await pool.query('UPDATE family_enrollment_request SET sent_at=now() WHERE id=$1 AND revision=$2', [saved.id, saved.revision])
  return { ...saved, sent_at: new Date().toISOString() }
}

export async function loadMemberFamilyRequest(db, { facilityId, memberId, requestId, lock = false }) {
  const request = (await db.query(`SELECT * FROM family_enrollment_request WHERE id=$1 AND facility_id=$2 AND status<>'draft' ${lock ? 'FOR UPDATE' : ''}`, [id(requestId), id(facilityId)])).rows[0]
  if (!request) throw inputError('Enrollment request not found.', 404)
  const data = await enrollmentFamily(db, request.family_id, facilityId, memberId)
  const viewer = data.people.find(p => p.id === Number(memberId))
  // Other adults may open the packet to sign their own releases or supply a card.
  const waivers = (await db.query(`SELECT t.*,m.id AS member_id,a.id AS acceptance_id FROM waiver_template t
    JOIN member m ON m.facility_id=t.facility_id LEFT JOIN member_waiver_acceptance a ON a.member_id=m.id AND a.waiver_template_id=t.id
      AND NULLIF(BTRIM(a.signature_name),'') IS NOT NULL AND (t.waiver_type IS DISTINCT FROM 'PAYMENT_POLICY' OR a.payment_policy_acknowledged=TRUE)
    WHERE t.facility_id=$1 AND m.id=ANY($2::bigint[]) AND t.active_from<=now() AND (t.active_to IS NULL OR t.active_to>now())
    ORDER BY m.id,t.id`, [facilityId, data.people.map(p => p.id)])).rows
  return { ...data, request, waivers, viewerMemberId: viewer.id,
    canReview: Number(request.recipient_member_id) === viewer.id,
    catalog: await leadRegistrationCatalog(db, facilityId) }
}

export function correctedPerson(input, person, today) {
  const firstName = String(input.first_name ?? '').trim(), lastName = String(input.last_name ?? '').trim()
  const dob = String(input.date_of_birth ?? '')
  const parsed = new Date(`${dob}T12:00:00Z`)
  if (!firstName || !lastName || firstName.length > 100 || lastName.length > 100) throw inputError('Enter a first and last name (at most 100 characters each).')
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dob) || !Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0,10) !== dob || dob > today) throw inputError('Enter a valid date of birth that is not in the future.')
  // Crossing adulthood changes who may correct the profile and sign releases.
  const adultCutoff = `${Number(today.slice(0,4))-18}${today.slice(4)}`
  if (Boolean(person.is_adult) !== (dob <= adultCutoff)) throw inputError('Contact staff to correct a date of birth that changes adult or guardian authorization.')
  const fields = ['address','billing_street','billing_city','billing_state','billing_zip'].map(key => {
    const value = String(input[key] ?? '').trim()
    if (value.length > 500) throw inputError('Address fields must be at most 500 characters.')
    return value || null
  })
  return [firstName, lastName, dob, ...fields, normalizeUpdatedPhoneNumber(input.phone, person.phone)]
}

export async function reviewFamilyRequest(pool, context, body) {
  const db = await pool.connect()
  try {
    await db.query('BEGIN')
    const data = await loadMemberFamilyRequest(db, { ...context, lock: true })
    if (!data.canReview) throw inputError('The invited parent must review the enrollment.', 403)
    if (body.revision !== data.request.revision) throw inputError('This request changed. Refresh before continuing.', 409)
    if (body.confirmed !== true) throw inputError('Confirm you have reviewed the family information and classes.')
    if (!Array.isArray(body.people) || body.people.length > data.people.length) throw inputError('Invalid family information.')
    const today = (await db.query("SELECT (now() AT TIME ZONE COALESCE(timezone,'America/New_York'))::date::text AS today FROM facility WHERE id=$1", [context.facilityId])).rows[0].today
    for (const input of body.people) {
      const person = data.people.find(p => p.id === Number(input.id))
      if (!person?.can_edit) throw inputError('You may correct your own information and that of children for whom you have legal authority.', 403)
      const fields = correctedPerson(input, person, today)
      await db.query(`UPDATE member SET first_name=$2,last_name=$3,date_of_birth=$4,address=$5,billing_street=$6,billing_city=$7,billing_state=$8,billing_zip=$9,phone=$10,updated_at=now() WHERE id=$1 AND facility_id=$11`, [person.id, ...fields, context.facilityId])
      const email = input.email == null || input.email === '' ? null : normalizeSignupEmail(input.email)
      if (input.email && !email) throw inputError('Enter a valid email address.')
      if (person.is_adult && !email) throw inputError('An adult family member needs an email address.')
      if (email && email !== person.email && (await db.query(`SELECT id FROM member WHERE lower(email)=lower($1) AND id<>$2
        UNION ALL SELECT id FROM app_user WHERE lower(email)=lower($1) AND id IS DISTINCT FROM $3::bigint LIMIT 1`, [email, person.id, person.app_user_id])).rows.length) throw inputError('This email belongs to another account. Contact staff to link it.', 409)
      await db.query('UPDATE member SET email=$2 WHERE id=$1', [person.id, email])
      if (person.app_user_id) await db.query('UPDATE app_user SET full_name=$2,phone=$3,address=$4,email=$5,updated_at=now() WHERE id=$1 AND facility_id=$6', [person.app_user_id, `${fields[0]} ${fields[1]}`, fields[8], fields[3], email, context.facilityId])
    }
    const selections = await prepareRequestSelections(db, { ...data, facilityId: context.facilityId }, body.selections)
    if (selections.some(s => !data.people.find(p => p.id === s.memberId)?.can_edit)) throw inputError('Choose yourself or a child for whom you have legal authority.', 403)
    const saved = (await db.query(`UPDATE family_enrollment_request SET selections=$2,status='reviewed',reviewed_by_member_id=$3,reviewed_at=now(),revision=revision+1,updated_at=now() WHERE id=$1 RETURNING *`, [data.request.id, JSON.stringify(selections), context.memberId])).rows[0]
    await db.query('COMMIT')
    return saved
  } catch (error) { await db.query('ROLLBACK'); throw error } finally { db.release() }
}

export async function familyRequestCheckout(db, context) {
  const data = await loadMemberFamilyRequest(db, context)
  if (data.request.status !== 'reviewed') throw inputError('The invited parent must review the family information first.')
  if (data.payerMemberId !== context.memberId) throw inputError('Add your card to become the family payer before checkout.', 403)
  if (!data.waivers.some(w => w.is_required) || data.waivers.some(w => w.is_required && !w.acceptance_id)) throw inputError('Complete all outstanding required family releases before checkout.')
  const pendingEnrollments = await prepareRequestSelections(db, { ...data, facilityId: context.facilityId }, data.request.selections)
  return { payerMemberId: data.payerMemberId, pendingEnrollments }
}
