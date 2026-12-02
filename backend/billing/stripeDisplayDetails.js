function clean(value) {
  return typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : ''
}

/** Only use the canonical payer/household identity loaded from the database. */
export function stripeCustomerDisplayName(account) {
  return (clean(account?.payer_name) || clean(account?.family_name)
    || `Vortex household #${account?.family_id ?? account?.id}`).slice(0, 256)
}

export function stripeBillingPaymentDescription(label, accountId) {
  const subject = clean(label) || 'Account payment'
  return `Vortex Athletics · ${subject} · Account #${accountId}`.slice(0, 500)
}
