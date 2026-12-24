import { withBillingAccountCollectionLock } from './billingAccountCollectionLock.js'
import { assertAnnualMembershipCheckoutSessionBinding, parseAnnualCheckoutSnapshot } from './annualMembershipCheckout.js'
import { assertEnrollmentCheckoutSessionBinding } from './stripeEnrollmentCheckout.js'

// Recovery is narrower than admission. Never release failed, processing,
// quarantined, setup, or legacy subscription checkouts through the portal.
function requireMatch(condition) {
  if (!condition) throw new Error('Unable to verify an unpaid checkout for this payer.')
}

export async function recoverPurchaseCheckout(pool, stripe, {
  accountId, payerId, kind, id, close = false, amountCents,
}) {
  const annual = kind === 'annual_membership'
  requireMatch((annual || kind === 'enrollment') && Number.isSafeInteger(id) && id > 0)
  const table = annual ? 'annual_membership_checkout_request' : 'stripe_pending_enrollment'
  return withBillingAccountCollectionLock(pool, accountId, async db => {
    await db.query('BEGIN')
    try {
      const { rows: [row] } = await db.query(
        `SELECT purchase.*, account.stripe_customer_id, account.payer_member_id AS current_payer
           FROM ${table} purchase
           JOIN family_billing_account account ON account.id = purchase.family_billing_account_id
          WHERE purchase.id = $1 AND account.id = $2 AND account.payer_member_id = $3
            AND account.is_active AND purchase.status = 'pending'
            AND purchase.stripe_checkout_session_id IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM family_billing_account other
                             WHERE other.stripe_customer_id = account.stripe_customer_id AND other.id <> account.id)
            AND NOT EXISTS (SELECT 1 FROM billing_payment payment
                             WHERE payment.stripe_checkout_session_id = purchase.stripe_checkout_session_id)
          FOR UPDATE OF account, purchase`,
        [id, accountId, payerId],
      )
      requireMatch(row?.stripe_customer_id && Number(row.current_payer) === payerId)
      const total = Number(annual ? row.expected_amount_cents : row.due_now_cents)
      requireMatch(total > 0 && (!close || amountCents === total))
      requireMatch(annual
        ? Number(row.payer_member_id) === payerId && !row.completed_at
        : row.checkout_mode === 'payment' && !row.error_message)
      const sessionId = row.stripe_checkout_session_id
      // Bound provider waits while the billing account is locked. A later
      // inspection can safely finish expiration after a network interruption.
      const requestOptions = { timeout: 6000, maxNetworkRetries: 0 }
      const readSession = async () => {
        const session = await stripe.checkout.sessions.retrieve(sessionId, { expand: ['payment_intent'] }, requestOptions)
        requireMatch(session.id === sessionId && session.mode === 'payment' &&
          session.payment_status === 'unpaid' && !session.subscription && !session.invoice &&
          (!session.payment_intent || session.payment_intent.status === 'canceled'))
        if (annual) {
          assertAnnualMembershipCheckoutSessionBinding(session, row, parseAnnualCheckoutSnapshot(row), {
            expectedCustomerId: row.stripe_customer_id,
          })
        } else {
          assertEnrollmentCheckoutSessionBinding({ ...row, payer_member_id: payerId }, session)
        }
        return session
      }
      let session = await readSession()
      if (session.status === 'open') {
        if (!close) {
          await db.query('COMMIT')
          return { state: 'open', kind, id, amountCents: total }
        }
        // A concurrent payment can win at Stripe. Re-read after expiration
        // and retain the local guard on any uncertain result.
        await stripe.checkout.sessions.expire(sessionId, {}, {
          ...requestOptions, idempotencyKey: `close-unpaid:${accountId}:${kind}:${id}`,
        })
        session = await readSession()
      }
      requireMatch(session.status === 'expired')
      const result = await db.query(
        `UPDATE ${table}
            SET status = 'expired', stripe_checkout_session_url = NULL, updated_at = now(),
                error_message = 'Stripe Checkout Session expired.'
          WHERE id = $1 AND family_billing_account_id = $2 AND status = 'pending'
            AND stripe_checkout_session_id = $3`,
        [id, accountId, sessionId],
      )
      requireMatch(result.rowCount === 1)
      if (annual) {
        await db.query(
          `UPDATE annual_membership_checkout_promo_reservation SET released_at = now()
            WHERE checkout_request_id = $1 AND consumed_at IS NULL AND released_at IS NULL`, [id],
        )
      }
      await db.query('COMMIT')
      return { state: 'released' }
    } catch (error) {
      await db.query('ROLLBACK')
      throw error
    }
  })
}
