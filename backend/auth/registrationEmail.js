import { normalizeSignupEmail } from './memberLoginIdentifiers.js'

export const EXISTING_ACCOUNT_MESSAGE = 'An account with this email already exists. Sign in with your existing account or reset your password to continue.'

// Login has no facility selector. Include inactive identities and profiles
// without credentials so registration cannot create a second identity for them.
export async function registrationEmailExists(db, value) {
  const email = normalizeSignupEmail(value)
  if (!email) throw Object.assign(new Error('Enter a valid email address.'), { statusCode: 400 })
  const result = await db.query(`SELECT 1 FROM app_user
    WHERE LOWER(BTRIM(email))=$1 OR LOWER(BTRIM(username))=$1
    UNION ALL SELECT 1 FROM member WHERE LOWER(BTRIM(email))=$1 LIMIT 1`, [email])
  return result.rows.length > 0
}

export function existingRegistrationAccountError() {
  return Object.assign(new Error(EXISTING_ACCOUNT_MESSAGE), { statusCode: 409, code: 'EXISTING_ACCOUNT_LOGIN_REQUIRED' })
}

export async function assertRegistrationEmailAvailable(client, email) {
  // Share the family/invitation identity lock until the creation transaction commits.
  await client.query('SELECT pg_advisory_xact_lock(846001)')
  if (await registrationEmailExists(client, email)) throw existingRegistrationAccountError()
}

// A minor's submission creates a pending household before the guardian signs in.
// Serialize retries with ordinary signup and never hand the existing invite to a
// public caller who only knows the address.
export async function checkGuardianInvitationStart(client, parentEmail, youthEmail) {
  const guardian = normalizeSignupEmail(parentEmail)
  if (!guardian) throw Object.assign(new Error('Enter a valid parent or guardian email address.'), { statusCode: 400 })
  await assertRegistrationEmailAvailable(client, guardian)
  const pending = await client.query(`SELECT 1 FROM account_invite
    WHERE invite_type='minor_guardian' AND used_at IS NULL AND pending_family_id IS NOT NULL
      AND (expires_at IS NULL OR expires_at > now()) AND LOWER(BTRIM(invitee_email))=$1 LIMIT 1`, [guardian])
  if (pending.rows.length) {
    throw Object.assign(new Error('Ask your parent or guardian to use the invitation already sent to this address. Contact Vortex if they need help finding it.'), {
      statusCode: 409, code: 'GUARDIAN_INVITE_PENDING',
    })
  }
  const ownAddress = String(youthEmail || '').trim().toLowerCase()
  if (!ownAddress || ownAddress === guardian) return null
  if (await registrationEmailExists(client, ownAddress)) {
    throw Object.assign(existingRegistrationAccountError(), { additionalMemberIndex: 0 })
  }
  return ownAddress
}

export function registerRegistrationEmailRoute(app, pool) {
  app.post('/api/signup/check-email', async (req, res) => {
    try {
      const exists = await registrationEmailExists(pool, req.body?.email)
      return res.json({ success: true, data: { exists, loginRequired: exists } })
    } catch (error) {
      return res.status(error.statusCode || 500).json({ success: false,
        message: error.statusCode === 400 ? error.message : 'Unable to check your email. Please try again.' })
    }
  })
}
