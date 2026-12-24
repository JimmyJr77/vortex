import assert from 'node:assert/strict'
import test from 'node:test'
import { checkoutFingerprint } from '../checkoutIdempotency.js'
import { recoverPurchaseCheckout } from '../purchaseCheckoutRecovery.js'

function fixture(kind = 'annual_membership') {
  const annual = kind === 'annual_membership'
  const snapshot = { version: 1, expectedAmountCents: 8500, currency: 'usd',
    members: [{ memberId: 4, feeId: 5, grossCents: 8500, discountCents: 0, netCents: 8500 }] }
  const row = { id: 7, current_payer: 2, family_billing_account_id: 3, stripe_customer_id: 'cus_test',
    stripe_checkout_session_id: 'cs_test', member_id: 4, checkout_mode: 'payment', due_now_cents: 8500,
    payer_member_id: 2, pricing_snapshot: snapshot, pricing_snapshot_hash: checkoutFingerprint(snapshot),
    expected_amount_cents: 8500, currency: 'usd' }
  const session = { id: 'cs_test', mode: 'payment', customer: 'cus_test', amount_total: 8500,
    currency: 'usd', payment_status: 'unpaid', status: 'open', payment_intent: null,
    metadata: { checkoutType: kind, familyBillingAccountId: '3', payerMemberId: '2', memberId: '4',
      ...(annual ? { annualMembershipCheckoutRequestId: '7', memberIds: '4', feeId: '5',
        pricingSnapshotHash: row.pricing_snapshot_hash, amountCents: '8500' } : { pendingEnrollmentId: '7' }) } }
  const events = []
  const db = { async query(sql, args) {
    if (sql.includes('SELECT purchase.*')) {
      assert.match(sql, /purchase.status = 'pending'/)
      assert.match(sql, /FOR UPDATE OF account, purchase/)
      assert.deepEqual(args, [7, 3, 2])
      return { rows: [row] }
    }
    if (sql.startsWith('UPDATE')) {
      if (sql.includes('promo_reservation')) events.push('release promo')
      else {
        assert.ok(sql.includes(annual ? 'annual_membership_checkout_request' : 'stripe_pending_enrollment'))
        assert.deepEqual(args, [7, 3, session.id])
        events.push('release')
      }
      return { rowCount: 1 }
    }
    if (sql === 'ROLLBACK' || sql === 'COMMIT') events.push(sql)
    return { rows: [{}] }
  } }
  const sessions = {
    async retrieve(id) { assert.equal(id, 'cs_test'); events.push('read'); return { ...session } },
    async expire(id) { assert.equal(id, 'cs_test'); events.push('expire'); session.status = 'expired' },
  }
  const recover = (options = {}) => recoverPurchaseCheckout(db, { checkout: { sessions } }, {
    accountId: 3, payerId: 2, kind, id: 7, amountCents: 8500, ...options,
  })
  return { recover, row, session, sessions, events }
}

for (const kind of ['annual_membership', 'enrollment']) {
  test(`${kind}: inspect without closing, then expire and verify the exact unpaid checkout`, async () => {
    const { recover, events } = fixture(kind)
    assert.deepEqual(await recover(), { state: 'open', kind, id: 7, amountCents: 8500 })
    assert.deepEqual(events, ['read', 'COMMIT'])
    events.length = 0
    assert.deepEqual(await recover({ close: true }), { state: 'released' })
    assert.deepEqual(events, ['read', 'expire', 'read', 'release',
      ...(kind === 'annual_membership' ? ['release promo'] : []), 'COMMIT'])
  })

  test(`${kind}: automatically clear a verified expired checkout without Stripe writes`, async () => {
    const { recover, events, session } = fixture(kind)
    session.status = 'expired'
    assert.equal((await recover()).state, 'released')
    assert.ok(!events.includes('expire'))
    assert.ok(events.includes('release'))
  })

  test(`${kind}: mismatches and payments in progress keep the collection guard`, async () => {
    for (const changes of [{ id: 'cs_other' }, { customer: 'cus_other' }, { amount_total: 1 },
      { status: 'complete' }, { payment_status: 'paid' }, { mode: 'subscription' },
      { payment_intent: { status: 'processing' } }, { payment_intent: 'pi_unknown' }]) {
      const { recover, session, events } = fixture(kind)
      Object.assign(session, changes)
      await assert.rejects(recover({ close: true }))
      assert.deepEqual(events, ['read', 'ROLLBACK'])
    }
    const { recover, events, session } = fixture(kind)
    session.metadata.payerMemberId = '9'
    await assert.rejects(recover({ close: true }))
    await assert.rejects(recover({ close: true, amountCents: 99 }))
    assert.deepEqual(events, ['read', 'ROLLBACK', 'ROLLBACK'])
  })

  test(`${kind}: a concurrent payment or inconclusive expiration prevents retry`, async () => {
    for (const status of ['open', 'complete', 'timeout']) {
      const { recover, events, session, sessions } = fixture(kind)
      sessions.expire = async () => {
        if (status === 'timeout') throw new Error('Stripe timeout')
        Object.assign(session, { status, payment_status: status === 'complete' ? 'paid' : 'unpaid' })
      }
      await assert.rejects(recover({ close: true }))
      assert.equal(events.at(-1), 'ROLLBACK')
      assert.ok(!events.includes('release'))
    }
  })
}
