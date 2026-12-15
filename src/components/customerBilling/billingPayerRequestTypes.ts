export interface BillingRequestCharge {
  chargeId: number
  memberName: string
  description: string
  billingMonth: string
  classKey: string
  availableCents: number
  creditAppliedCents?: number
}

export function requestMonthLabel(month: string) {
  return new Date(`${month}-01T12:00:00Z`).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' })
}
