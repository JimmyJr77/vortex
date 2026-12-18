export const salesStages = [
  ['new', 'New Leads'], ['hot', 'Hot Leads'], ['follow_up', 'Follow-Up'],
  ['booked', 'Appointment Booked'], ['needs_update', 'Needs Update'],
  ['missed', 'No Showed/Cancelled'], ['showed', 'Appointment Showed'],
  ['pending', 'Pending Sign-Up'], ['student', 'New Student'],
  ['nurture', 'Cold Lead | Lead Nurturing'], ['lost_qualified', 'Lost | Qualified'], ['lost_no_sale', 'Lost | No Sale'],
  ['waitlisted', 'Waitlisted'], ['future', 'Confirmed Future Start'], ['paused', 'Paused'],
  ['reactivated', 'Reactivated'], ['former', 'Former Families'], ['archived', 'Archived'],
].map(([id, label]) => ({ id, label, manual: !['student', 'future', 'paused', 'reactivated', 'archived'].includes(id) }))

const lifecycleStages = {
  'New': 'new', 'Contact attempted': 'follow_up', 'Connected': 'follow_up', 'Qualified': 'hot',
  'Trial offered': 'follow_up', 'Trial scheduled': 'booked', 'Attendance pending': 'needs_update',
  'Trial no-show': 'missed', 'Trial cancelled': 'missed', 'Trial attended': 'showed',
  'Enrollment pending': 'pending', 'Signup assistance': 'pending', 'Waitlisted': 'waitlisted',
  'Confirmed future start': 'future', 'Enrolled': 'student', 'Reactivated': 'reactivated',
  'Paused': 'paused', 'Former family': 'former', 'Returning interest': 'hot', 'Archived': 'archived',
}

export const salesStatuses = ['open', 'won', 'lost', 'abandoned']
export function statusForStage(stage) {
  if (['student', 'reactivated', 'future'].includes(stage)) return 'won'
  if (stage.startsWith('lost_')) return 'lost'
  if (stage === 'archived') return 'archived'
  return 'open'
}

export function automaticSalesStage({ row, group, trial }) {
  if (row.stage === 'Archived' || row.segment === 'archived' || row.flags.includes('Archived account')) return 'archived'
  if (row.lostReason) {
    const qualified = trial?.status === 'attended' ||
      group.leads.some(lead => lead.lead_status === 'qualified') ||
      group.actions.some(action => action.action === 'stage' && ['Qualified', 'Enrollment pending'].includes(action.stage))
    return qualified ? 'lost_qualified' : 'lost_no_sale'
  }
  if (row.review && !['converted', 'former'].includes(row.segment)) return 'needs_update'
  return lifecycleStages[row.stage] || 'needs_update'
}
