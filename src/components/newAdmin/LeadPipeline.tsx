import { useEffect, useState } from 'react'
import { Archive, ChartColumn, Columns3, FileText, Inbox, Plus, Search, X } from 'lucide-react'
import { formatPhoneForDisplay } from '../../utils/phoneUtils'
import { lazyWithRetry } from '../../utils/chunkLoadRecovery'
import { allowed, useRead, useSearch } from './api'
import { button, Dialog, Empty, ErrorNotice, input, Loading, Pager, primary } from './shared'
import { LeadFields } from './LeadInquiry'
import { ActionTrigger, type LeadAction, type SelectAction } from './LeadPipelineActions'
import { PipelineDialog } from './LeadPipelineDetail'
import { salesPath, type ReplyState } from './leadSalesTypes'
import {
  elapsedDays, pipelineDate, trialTime, pipelinePath, queueNames,
  type PipelineProps, type PipelineDetail, type PipelineList, type PipelineView, type PipelineRow, type Queue,
} from './leadPipelineTypes'
import './LeadPipeline.css'

const InquiryRecords = lazyWithRetry(() => import('./Leads'))
const LeadMailbox = lazyWithRetry(() => import('./LeadMailbox'))
const LeadAnalytics = lazyWithRetry(() => import('./LeadPipelineAnalytics'))
const LeadSalesBoard = lazyWithRetry(() => import('./LeadSalesBoard'))

const explanations: Record<Queue, string> = {
  actions: 'Replies, follow-ups, and outstanding tasks for the team.',
  active: 'Families with open interest and no confirmed enrollment.',
  former: 'All previously enrolled families with no active classes. Time away runs from the last day a family member was enrolled.',
  converted: 'Families with a confirmed enrollment, including upcoming starts.',
  lost: 'Closed opportunities and their reasons. Former families also stay in their historical list.',
  review: 'Check uncertain family matches and incomplete history before following up.',
  all: 'One record per family, including archived history and records awaiting a match.',
}
const aging = [
  ['', 'All time'], ['0-30', '0–30 days'], ['31-60', '31–60 days'], ['61-90', '61–90 days'],
  ['91-180', '91–180 days'], ['181-365', '181–365 days'], ['366-730', '366–730 days'], ['731-', 'Over 2 years'],
]
const initialFilters = { query: '', source: '', owner: '', stage: '', age: '' }
const preferenceLabels = { opted_in: 'Opted in', opted_out: 'Opted out', suppressed: 'Email blocked', unknown: 'Permission unknown' }

function FamilyRow({ row, today, onSelect, textReply }: { row: PipelineRow; today: string; onSelect: SelectAction; textReply?: ReplyState }) {
  const overdue = Boolean(row.dueOn && row.dueOn < today)
  const flags = row.flags.filter(flag => !['Needs review', 'Needs reply', 'Overdue', 'Unassigned', row.stage].includes(flag))
  return <li className="lead-grid lead-family" data-queue={row.segment}>
    <div className="lead-identity min-w-0">
      <button type="button" onClick={() => onSelect(row, 'history')} className="text-left text-base font-semibold underline decoration-slate-300 underline-offset-4 hover:decoration-current">{row.name}</button>
      {textReply && <button type="button" className="ml-2 inline-flex p-1" aria-label={textReply === 'unread' ? 'Unread text awaiting reply' : 'Seen text awaiting reply'}
        title={textReply === 'unread' ? 'Unread text awaiting reply' : 'Seen text awaiting reply'} onClick={() => onSelect(row, 'texts')}>
        <span aria-hidden="true" className={'h-3 w-3 rounded-full ' + (textReply === 'unread' ? 'bg-green-600' : 'bg-blue-600')} />
      </button>}
      <p className="mt-1 text-xs text-slate-600">{row.source || 'Unknown source'}{row.firstContactOn && ' · ' + pipelineDate(row.firstContactOn)}</p>
      {row.children.length > 0 && <p className="mt-1 text-sm text-slate-700">{row.children.join(' · ')}</p>}
    </div>
    <div className="lead-contact min-w-0 space-y-1">
      <p>{row.email || 'No email recorded'}</p>
      {row.phone && <p>{formatPhoneForDisplay(row.phone) || row.phone}</p>}
      {(row.smsPreference === 'opted_out' || row.smsPreference === 'carrier_blocked') && <span className="lead-attention">SMS opted out</span>}
      {row.email && <span className={'lead-preference ' + row.preference}>{preferenceLabels[row.preference]}</span>}
    </div>
    <div className="lead-stage min-w-0 space-y-1">
      <div className="flex flex-wrap gap-1">
        <span className="lead-stage-badge">{row.stage}</span>
        {row.needsReply && <span className="lead-attention">Needs reply</span>}
        {row.review && <span className="lead-attention">Needs review</span>}
      </div>
      {flags.length > 0 && <p className="text-xs text-slate-600">{flags.join(' · ')}</p>}
      {row.lostReason && <p>Lost · {row.lostReason}</p>}
      {row.segment === 'former' && <>
        <p className="font-medium">{elapsedDays(row.daysSinceActive)}</p>
        {row.lastActiveOn && <p className="text-xs text-slate-600">Last active {pipelineDate(row.lastActiveOn)}</p>}
      </>}
      {row.segment === 'converted' && row.convertedOn && <p>Converted {pipelineDate(row.convertedOn)}</p>}
      {row.trialDate && <p className="text-xs text-slate-600">Trial · {pipelineDate(row.trialDate)}{row.kinTrialTime && ' · ' + trialTime(row.kinTrialTime) + ' KIN'}</p>}
    </div>
    <div className="lead-task min-w-0 space-y-1">
      {row.nextAction && <p className="font-medium">{row.nextAction}</p>}
      {row.dueOn && <p className={overdue ? 'text-xs font-semibold text-red-800' : 'text-xs font-semibold'}>
        {overdue ? 'Overdue · ' + pipelineDate(row.dueOn) : row.dueOn === today ? 'Due today' : 'Due ' + pipelineDate(row.dueOn)}
      </p>}
      <p className="text-xs text-slate-600">{row.ownerName || 'Front desk (unassigned)'}</p>
      <p className="text-xs text-slate-600">{row.lastContactOn ? 'Last contact · ' + pipelineDate(row.lastContactOn) : 'No recorded contact'}</p>
    </div>
    <div className="lead-more"><ActionTrigger row={row} onSelect={onSelect} /></div>
  </li>
}

export default function LeadPipeline(props: PipelineProps) {
  const { access, revision, onOpenMember, onOpenFamily } = props
  const [initialKey, setInitialKey] = useState(props.initialKey)
  const [view, setView] = useState<PipelineView>(initialKey ? 'all' : 'actions')
  const [filters, setFilters] = useState(initialFilters)
  const [page, setPage] = useState(1)
  const [refreshKey, setRefreshKey] = useState(0)
  const [selection, setSelection] = useState<{ row: PipelineRow; action: LeadAction; options: PipelineList } | null>(null)
  const [adding, setAdding] = useState(false)
  const [notice, setNotice] = useState('')
  const [smsPoll, setSmsPoll] = useState(0)
  const [min, max] = filters.age.split('-')
  const search = useSearch(filters.query)
  const queue = view in queueNames ? view as Queue : null
  const params = new URLSearchParams({
    view: queue || 'all', page: String(page), pageSize: '25', search,
    owner: filters.owner, source: filters.source, stage: filters.stage,
    ...(view === 'former' && min && { ageMinDays: min }), ...(view === 'former' && max && { ageMaxDays: max }),
  })
  const state = useRead<PipelineList>(queue || view === 'analytics' ? pipelinePath + '?' + params : null, revision + refreshKey)
  const data = state.data?.rows ? state.data : null
  const linked = useRead<PipelineDetail>(initialKey ? pipelinePath + '/' + encodeURIComponent(initialKey) : null, revision + refreshKey)
  const activeDialog = selection ?? (initialKey && linked.data && data ? { row: linked.data, action: 'history' as const, options: data } : null)
  const canEdit = allowed(access, 'members.edit')
  const canMail = canEdit && allowed(access, 'marketing.manage')
  const textReplies = useRead<Record<string, ReplyState>>(canMail && queue ? salesPath + '/text-replies' : null, revision + refreshKey + smsPoll, true)
  useEffect(() => {
    if (!queue || activeDialog || !canMail) return
    const interval = window.setInterval(() => { if (document.visibilityState === 'visible') setSmsPoll(n => n + 1) }, 60_000)
    return () => window.clearInterval(interval)
  }, [queue, activeDialog, canMail])
  const refresh = () => setRefreshKey(n => n + 1)
  const updateFilters = (patch: Partial<typeof initialFilters>) => {
    setFilters(previous => ({ ...previous, ...patch }))
    setPage(1)
    setNotice('')
  }
  const switchTo = (next: PipelineView) => {
    if (view === next) return
    setInitialKey(null)
    setView(next)
    updateFilters(initialFilters)
    setSelection(null)
  }
  const select: SelectAction = (row, action) => {
    if (action === 'family' && row.familyId) return onOpenFamily(row.familyId)
    if (action === 'member' && row.memberId) return onOpenMember(row.memberId)
    const options = data ?? selection?.options
    if (options) { setInitialKey(null); setSelection({ row, action, options }) }
  }
  const saved = (savedRow: PipelineRow) => {
    setSelection(null)
    setNotice('Action saved for ' + savedRow.name + '.')
    if (page > 1 && data?.rows.length === 1) setPage(page - 1)
    refresh()
  }
  return <section className="lead-workspace space-y-5" aria-label="Leads">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h2 className="text-2xl font-bold">Leads</h2>
      <div role="group" aria-label="Lead tools" className="flex flex-wrap items-center gap-2">
        {canMail && <>
          <button type="button" className={button} aria-pressed={view === 'inbox'} onClick={() => switchTo('inbox')}><Inbox className="h-4 w-4" />Inbox</button>
          <button type="button" className={button} aria-pressed={view === 'templates'} onClick={() => switchTo('templates')}><FileText className="h-4 w-4" />Email templates</button>
        </>}
        <button type="button" className={button} aria-pressed={view === 'analytics'} onClick={() => switchTo('analytics')}><ChartColumn className="h-4 w-4" />Analytics</button>
        <button type="button" className={button} aria-pressed={view === 'sales'} onClick={() => switchTo('sales')}><Columns3 className="h-4 w-4" />Pipeline</button>
        <button type="button" className={button} aria-pressed={view === 'inquiries'} onClick={() => switchTo('inquiries')}><Archive className="h-4 w-4" />Inquiry records</button>
        {canEdit && view !== 'inquiries' && <button type="button" className={primary} onClick={() => setAdding(true)}><Plus className="h-4 w-4" />Add lead</button>}
      </div>
    </div>
    <div role="group" aria-label="Family lists" className="lead-queues">
      {(Object.keys(queueNames) as Queue[]).map(key => <button key={key} type="button"
        aria-label={queueNames[key]} aria-pressed={view === key} onClick={() => switchTo(key)}>
        {queueNames[key]}{data?.counts?.[key] != null && <span>{data.counts[key].toLocaleString()}</span>}
      </button>)}
    </div>
    {notice && <div role="status" className="flex items-center justify-between gap-2 rounded-lg bg-emerald-50 px-4 py-2 text-sm text-emerald-900">
      {notice}<button type="button" className="p-2" aria-label="Dismiss message" onClick={() => setNotice('')}><X className="h-4 w-4" /></button>
    </div>}
    {view === 'sales' && <LeadSalesBoard {...props} revision={revision + refreshKey} onChanged={refresh} />}
    {view === 'inquiries' && <InquiryRecords access={access} revision={revision + refreshKey} onOpenMember={onOpenMember} />}
    {canMail && (view === 'inbox' || view === 'templates') && <LeadMailbox key={view} access={access} revision={revision} view={view} onChanged={refresh} />}
    {queue && <>
      <p className="text-sm text-slate-600">{explanations[queue]}</p>
      <div className="lead-filters flex flex-wrap items-end gap-3 text-sm">
        <label className="min-w-0 flex-[2_1_14rem] font-medium">
          <span className="flex items-center gap-2"><Search className="h-4 w-4" />Find a family</span>
          <input className={input} type="search" value={filters.query} placeholder="Name, email, or phone" onChange={event => updateFilters({ query: event.target.value })} />
        </label>
        <label>Stage<select className={input} value={filters.stage} onChange={event => updateFilters({ stage: event.target.value })}>
          <option value="">All stages</option>{[...new Set([...(data?.filterStages ?? data?.stages ?? []), filters.stage])].filter(Boolean).map(stage => <option key={stage}>{stage}</option>)}
        </select></label>
        <label>Owner<select className={input} value={filters.owner} onChange={event => updateFilters({ owner: event.target.value })}>
          <option value="">All staff</option><option value="me">My families</option><option value="unassigned">Front desk (unassigned)</option>
          {data?.owners.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select></label>
        <label>Source<select className={input} value={filters.source} onChange={event => updateFilters({ source: event.target.value })}>
          <option value="">All sources</option>{data?.sources.map(source => <option key={source}>{source}</option>)}
        </select></label>
        {queue === 'former' && <label>Time since active<select className={input} value={filters.age} onChange={event => updateFilters({ age: event.target.value })}>
          {aging.map(([range, label]) => <option key={range} value={range}>{label}</option>)}
        </select></label>}
        {Object.values(filters).some(Boolean) && <button type="button" className={button} onClick={() => updateFilters(initialFilters)}>Clear filters</button>}
      </div>
    </>}
    <ErrorNotice message={linked.error} onRetry={refresh} />
    <ErrorNotice message={state.error} onRetry={refresh} />
    {state.loading && <Loading label="Loading families…" />}
    {data && queue && <section aria-label={queueNames[queue]} className="rounded-xl border border-slate-200 bg-white">
      {data.rows.length ? <>
        <div className="lead-grid lead-head" aria-hidden="true">
          <span>Family & source</span><span>Contact</span><span>Stage & history</span><span>Next action & owner</span><span>Actions</span>
        </div>
        <ul className="divide-y divide-slate-200">{data.rows.map(row => <FamilyRow key={row.key} row={row} today={data.today} onSelect={select} textReply={textReplies.data?.[row.key]} />)}</ul>
      </> : <Empty>{Object.values(filters).some(Boolean) ? 'No families match these filters.' : queue === 'actions' ? 'No outstanding follow-ups.' : 'No families in this list.'}</Empty>}
      <Pager data={data} onPage={setPage} />
    </section>}
    {data && view === 'analytics' && <LeadAnalytics metrics={data.analytics} showRevenue={allowed(access, 'billing.view')} />}
    {adding && <Dialog title="Add lead" onClose={() => setAdding(false)}>
      <LeadFields lead={null} onCancel={() => setAdding(false)} onSaved={() => {
        setAdding(false); if (view !== 'sales') switchTo('all'); updateFilters(initialFilters); setNotice('Inquiry saved. Matching submissions share one family record.'); refresh()
      }} />
    </Dialog>}
    {activeDialog && <PipelineDialog key={activeDialog.row.key + '-' + activeDialog.action} {...props}
      {...activeDialog} revision={revision + refreshKey} onSelect={select} onClose={() => {setInitialKey(null); setSelection(null)}}
      onRefresh={refresh} onSaved={saved} />}
  </section>
}
