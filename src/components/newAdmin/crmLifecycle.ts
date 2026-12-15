export const lifecycleLabels = {
  inquiry: 'Inquiry',
  trial_booked: 'Trial booked',
  trial_attended: 'Trial attended',
  signed_up: 'Signed up',
  active: 'Currently enrolled',
  paused: 'Paused',
  cancelled: 'Canceled',
  reactivated: 'Reactivated',
  ended: 'Class ended',
} as const

export type Lifecycle = keyof typeof lifecycleLabels
