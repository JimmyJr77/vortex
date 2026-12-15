import { canonicalActiveHouseholdMemberPredicate } from './householdMembership.js'
import { recordBillingActivity } from './billingActivity.js'

export async function activeAdultPayer(db, accountId, memberId) {
  return (await db.query(`SELECT m.id,m.email,m.phone,a.payer_revision FROM family_billing_account a
    JOIN family f ON f.id=a.family_id JOIN facility loc ON loc.id=f.facility_id
    JOIN member m ON m.id=$2 AND m.facility_id=f.facility_id
    WHERE a.id=$1 AND a.is_active=TRUE AND f.archived=FALSE
    AND m.date_of_birth <= ((now() AT TIME ZONE COALESCE(loc.timezone,'America/New_York'))::date - INTERVAL '18 years')::date
    AND ${canonicalActiveHouseholdMemberPredicate({ memberAlias: 'm', familyIdReference: 'a.family_id' })}`, [accountId, memberId])).rows[0] ?? null
}

export async function cardProviderSetupIsCurrent(db, { sessionId, accountId, memberId }) {
  const receipt = (await db.query(`SELECT s.*,s.payer_revision=a.payer_revision AS current
    FROM family_payer_card_setup s JOIN family_billing_account a ON a.id=s.account_id
    WHERE s.session_id=$1 AND s.account_id=$2 AND s.member_id=$3`, [sessionId, accountId, memberId])).rows[0]
  if (!receipt) throw new Error('Card setup is not bound to this parent.')
  if (receipt.completed_at || !receipt.current) return false
  if (receipt.billing_payer_request_id) {
    const request = (await db.query(`SELECT id FROM billing_payer_request WHERE id=$1
      AND family_billing_account_id=$2 AND payer_member_id=$3 AND revoked_at IS NULL
      AND expires_at>now() AND profile_verified_at IS NOT NULL AND card_consent_at IS NOT NULL`,
    [receipt.billing_payer_request_id,accountId,memberId])).rows[0]
    if (!request) return false
  }
  if (!await activeAdultPayer(db, accountId, memberId)) throw new Error('The card provider is no longer an adult in this family.')
  return true
}

// A receipt makes webhook replay harmless. A subsequent payer switch wins over
// an older card setup, even if its webhook arrives late.
export async function promoteCardProvider(db, { sessionId, accountId, memberId }) {
  await db.query('BEGIN')
  try {
    const receipt = (await db.query('SELECT * FROM family_payer_card_setup WHERE session_id=$1 AND account_id=$2 AND member_id=$3 FOR UPDATE', [sessionId, accountId, memberId])).rows[0]
    if (!receipt) throw new Error('Card setup is not bound to this parent.')
    if (!receipt.completed_at) {
      const parent = await activeAdultPayer(db, accountId, memberId)
      if (!parent) throw new Error('The card provider is no longer an adult in this family.')
      const changed = (await db.query(`UPDATE family_billing_account SET payer_member_id=$2,billing_email=$3,billing_phone=$4,
        payer_revision=payer_revision+1,updated_at=now() WHERE id=$1 AND payer_revision=$5 RETURNING id`,
      [accountId, memberId, parent.email, parent.phone, receipt.payer_revision])).rows[0]
      if (changed) await recordBillingActivity(db, { accountId, memberId, eventType: 'billing_contact_updated',
        summary: 'The parent who supplied the payment card became the family payer.', actorType: 'member',
        eventKey: `card-provider-payer:${sessionId}`, afterValue: { payerMemberId: memberId } })
      if (changed && receipt.billing_payer_request_id) await db.query(`UPDATE billing_payer_request
        SET payer_revision=$2,card_verified_at=now()
        WHERE id=$1 AND family_billing_account_id=$3 AND payer_member_id=$4
          AND payer_revision=$5 AND revoked_at IS NULL AND expires_at>now()`,
      [receipt.billing_payer_request_id,Number(receipt.payer_revision)+1,accountId,memberId,receipt.payer_revision])
      await db.query('UPDATE family_payer_card_setup SET completed_at=now() WHERE session_id=$1', [sessionId])
    }
    await db.query('COMMIT')
  } catch (error) { await db.query('ROLLBACK'); throw error }
}
