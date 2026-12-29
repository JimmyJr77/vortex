import type { Access, Page } from './api'
import type { Lead } from './leadTypes'
import type { CRMCommunicationTarget } from './CRMCommunication'

export const pipelinePath = '/api/admin/new-admin/lead-pipeline'

export const queueNames = {
  actions: 'Action Center', active: 'Active Leads', former: 'Former Families',
  converted: 'Converted', lost: 'Lost', review: 'Needs review', all: 'All families',
}
export type Queue = keyof typeof queueNames
export type PipelineView = Queue | 'inquiries' | 'inbox' | 'templates' | 'analytics' | 'sales'
export interface PipelineRow {
  key: string
  familyId: number | null
  memberId: number | null
  leadId: number | null
  name: string
  email: string | null
  phone: string | null
  children: string[]
  segment: 'active' | 'former' | 'converted' | 'lost' | 'review' | 'archived'
  stage: string
  flags: string[]
  source: string
  firstContactOn: string | null
  lastContactOn: string | null
  trialDate: string | null
  kinTrialTime?: string
  firstActiveOn: string | null
  activeDays: number | null
  lastActiveOn: string | null
  daysSinceActive: number | null
  convertedOn: string | null
  ownerId: number | null
  ownerName: string | null
  nextAction: string | null
  dueOn: string | null
  lostReason: string | null
  preference: 'opted_in' | 'opted_out' | 'unknown' | 'suppressed'
  needsReply: boolean
  review: boolean
  identityReview?: boolean
  smsPreference?: 'opted_in' | 'opted_out' | 'carrier_blocked' | 'unknown'
  version: string
}
export interface PipelineDetail extends PipelineRow {
  events: { id: string; at: string | null; label: string; detail: string | null; actor: string | null }[]
  lead: Lead | null
  contacts: { name: string; email: string | null; phone: string | null }[]
  programs: string[]
  registrationIds: number[]
}
export type Breakdown = { name: string; count: number; converted: number }[]
export interface PipelineMetrics {
  families: number
  activeToday: number
  former: number
  archivedCount: number
  unassigned: number
  leadConversions: number
  prospectFamilies: number
  inquiryToTrial: number
  inquiryConversions: number
  inquiries: number
  trialsBooked: number
  trialsAttended: number
  converted: number
  direct: number
  reactivated: number
  signupIncomplete: number
  overdue: number
  trialConversions: number
  firstResponseHours: number | null
  daysToConversion: number | null
  revenue: number | null
  bySource: Breakdown
  byProgram: Breakdown
  byAge: Breakdown
  byLoss: Breakdown
  byStaff: Breakdown
}
export interface PipelineList extends Page<PipelineRow> {
  counts: Record<Queue, number>
  today: string
  owners: { id: number; name: string }[]
  sources: string[]
  stages: string[]
  filterStages?: string[]
  reasons: string[]
  analytics: PipelineMetrics
}
export type PipelineActionOptions = Pick<PipelineList, 'today' | 'owners' | 'stages' | 'reasons'>
export interface PipelineProps {
  initialKey?: string | null
  access: Access
  revision: number
  onOpenMember: (id: number) => void
  onOpenFamily: (id: number) => void
}
export function contactTarget(row: PipelineRow): CRMCommunicationTarget | null {
  if (row.familyId) return { kind: 'family', id: row.familyId }
  if (row.memberId) return { kind: 'member', id: row.memberId }
  if (row.leadId) return { kind: 'lead', id: row.leadId }
  return null
}

const day = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
export function pipelineDate(value: string | null) {
  if (!value) return 'Unknown'
  const date = new Date(/^\d{4}-\d{2}-\d{2}$/.test(value) ? value + 'T12:00:00' : value)
  return Number.isNaN(date.valueOf()) ? 'Unknown' : day.format(date)
}
export function trialTime(time: string) {
  return new Date('2000-01-01T' + time.slice(0, 5)).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
}
export function elapsedDays(days: number | null) {
  if (days == null) return 'Last active date unknown'
  if (days === 0) return 'Last active today'
  return days.toLocaleString('en-US') + (days === 1 ? ' day since active' : ' days since active')
}

export function archivedFamily(row: PipelineRow) {
  return row.segment === 'archived' || row.flags.includes('Archived account')
}

export function recruitmentClosed(row: PipelineRow) {
  const closed = ['Paused', 'Confirmed future start', 'Archived account', 'Archived', 'Upcoming start']
  return row.segment === 'converted' || row.segment === 'archived' || closed.includes(row.stage)
    || row.flags.some(flag => closed.includes(flag))
}
