import type { PipelineActionOptions, PipelineRow } from './leadPipelineTypes'

export const salesPath = '/api/admin/new-admin/sales-pipeline'
export const salesFields = {
  smartTags: 'Smart tags', owner: 'Opportunity owner', business: 'Business name', source: 'Source',
  lostReason: 'Lost reason', contact: 'Primary contact', email: 'Primary email', phone: 'Primary phone',
  children: 'Athletes', closeDate: 'Expected close date',
}
export const salesActions = {
  call: 'Call', conversations: 'Conversations', tags: 'Tags', notes: 'Notes', tasks: 'Tasks',
  appointment: 'Next confirmed appointment',
}
export const salesSorts = {
  created_desc: 'Created on · Newest first', created_asc: 'Created on · Oldest first',
  name_asc: 'Opportunity name · A to Z', name_desc: 'Opportunity name · Z to A',
  activity_desc: 'Last contacted · Newest first', appointment_asc: 'Next confirmed appointment',
}
export const salesStatuses = {
  open: 'Open', won: 'Won', lost: 'Lost', abandoned: 'Abandoned',
} as const
export type SalesStatus = keyof typeof salesStatuses
export type ReplyState = 'unread' | 'seen'

export interface SalesPreferences {
  layout: 'default' | 'compact' | 'unlabeled'
  fields: (keyof typeof salesFields)[]
  actions: (keyof typeof salesActions)[]
  color: 'none' | 'dot' | 'tint'
  stageOrder: string[]
  collapsed: string[]
  hiddenStages: string[]
  sort: keyof typeof salesSorts
  display: 'board' | 'list'
}

export type SalesSmsPreference = 'opted_in' | 'opted_out' | 'carrier_blocked' | 'unknown'

export interface SalesAppointment {
  id: number | string
  source?: 'kin'
  day: string
  program: string
  time: string | null
}

export interface SalesCard {
  row: PipelineRow
  title: string
  primaryContact: string
  businessName: string
  source: string
  closeDate: string
  startDate: string | null
  paymentRecorded?: boolean
  tags: string[]
  stage: string
  autoStage: string
  status: SalesStatus
  movable: boolean
  manual: boolean
  lostReason: string
  notes: number
  followUp: boolean
  followUpFlag: boolean
  emailReply: ReplyState | null
  smsPreference?: SalesSmsPreference
  kinMatch?: { title: string; matchedBy: string | null; vortexFirst: boolean; stage: string; status: SalesStatus }
  kinOrigin?: 'imported' | 'linked' | null
  appointment: SalesAppointment | null
  otherAppointment?: SalesAppointment
  createdAt: string | null
  version: string
}

export interface SalesColumn { id: string; label: string; manual: boolean; total: number; cards: SalesCard[] }
export interface SalesBoard extends PipelineActionOptions {
  timezone?: string
  columns: SalesColumn[]
  settings: SalesPreferences
  total: number
  table: SalesCard[]
  page: number
  totalPages: number
  sources: string[]
  tags: string[]
  smsConnected: boolean
}

export const cardPath = (card: Pick<SalesCard, 'row'>) => salesPath + '/cards/' + encodeURIComponent(card.row.key)
export const jsonBody = (method: 'PATCH' | 'POST' | 'PUT', body: unknown) => ({
  method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
})
