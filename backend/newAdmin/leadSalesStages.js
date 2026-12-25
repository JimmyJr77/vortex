export const salesStages = [
  ['new', 'New Leads'],
  ['booked', 'Appointment Booked'], ['needs_update', 'Needs Update'],
  ['missed', 'No Showed/Cancelled'],
  ['pending', 'Pending Sign-Up'], ['student', 'New Student'],
  ['nurture', 'Cold Lead | Lead Nurturing'], ['lost', 'Lost'],
  ['waitlisted', 'Waitlisted'], ['former', 'Former Families'],
].map(([id, label]) => ({ id, label, manual: true }))

const replacedStages = new Map([
  ['showed', 'pending'], ['lost_qualified', 'lost'], ['lost_no_sale', 'lost'],
])
export const normalizeSalesStage = id => replacedStages.get(id) ?? id

const lifecycleStages = {
  'New': 'new', 'Contact attempted': 'new', 'Connected': 'new', 'Qualified': 'new',
  'Trial offered': 'new', 'Trial scheduled': 'booked', 'Attendance pending': 'needs_update',
  'Trial no-show': 'missed', 'Trial cancelled': 'missed', 'Trial attended': 'pending',
  'Enrollment pending': 'pending', 'Signup assistance': 'pending', 'Waitlisted': 'waitlisted',
  'Confirmed future start': 'student', 'Enrolled': 'student', 'Reactivated': 'student',
  'Former family': 'former', 'Returning interest': 'former',
}

export const salesStatuses = ['open', 'won', 'lost', 'abandoned']
export function statusForStage(stage) {
  if (stage === 'student') return 'won'
  if (stage === 'lost') return 'lost'
  return 'open'
}

export function automaticSalesStage({ row }) {
  if (['Archived', 'Paused'].includes(row.stage) || row.segment === 'archived' || row.flags.includes('Archived account')) return null
  if (row.lostReason) return 'lost'
  if (row.review && row.stage !== 'Trial attended' && !['converted', 'former'].includes(row.segment)) return 'needs_update'
  return lifecycleStages[row.stage] || 'needs_update'
}

// Existing manual placements are keyed to the automatic stage that was in use
// when they were saved. Match its old ID only for the equivalent lifecycle state.
export function legacySalesBasisStages(row, stage) {
  if (['new', 'former'].includes(stage) && ['Qualified', 'Returning interest'].includes(row.stage)) return ['hot']
  if (stage === 'new' && ['Contact attempted', 'Connected', 'Trial offered'].includes(row.stage)) return ['follow_up']
  if (stage === 'pending' && row.stage === 'Trial attended') return ['showed']
  if (stage === 'lost') return ['lost_qualified', 'lost_no_sale']
  return []
}

// Either field can close a deal. When the two terminal outcomes conflict,
// honor the more recent change, with explicit status breaking a tie.
export function salesOutcome({ stage, status, stageChangedAt, statusChangedAt }) {
  const lane = statusForStage(stage)
  if (lane !== 'open' && (!['won','lost'].includes(status)
    || (Date.parse(stageChangedAt) || 0) > (Date.parse(statusChangedAt) || 0))) status = lane
  if (status === 'won') stage = 'student'
  if (status === 'lost') stage = 'lost'
  return { stage, status }
}
