import { useState } from 'react'
import { ChevronRight, MessageSquarePlus } from 'lucide-react'
import { formatPhoneForDisplay } from '../../utils/phoneUtils'
import { allowed, useRead } from './api'
import { button, Dialog, Empty, ErrorNotice, Loading, primary, Status } from './shared'
import { LeadNotesDialog } from './Leads'
import { CRMLifecycleTimeline, type LifecycleHistory } from './CRMLifecycleTimeline'
import CRMCommunication, { CRMFollowUpDialog } from './CRMCommunication'
import ConvertLead from './ConvertLead'
import TrialLead from './TrialLead'
import LeadTrialBooking from './LeadTrialBooking'
import LeadSalesTexts from './LeadSalesTexts'
import { salesPath } from './leadSalesTypes'
import { ActionForm, ActionMenu, ActionTrigger, canReviewFollowUp, type LeadAction, type SelectAction } from './LeadPipelineActions'
import { archivedFamily, contactTarget, elapsedDays, pipelineDate, pipelinePath, recruitmentClosed, type PipelineActionOptions, type PipelineDetail, type PipelineProps, type PipelineRow } from './leadPipelineTypes'
import { lazyWithRetry } from '../../utils/chunkLoadRecovery'

const LeadMailbox = lazyWithRetry(() => import('./LeadMailbox'))

interface DialogProps extends PipelineProps {
  action: LeadAction
  row: PipelineRow
  options: PipelineActionOptions
  onSelect: SelectAction
  onSaved: (result: PipelineRow) => void
  onRefresh: () => void
  onClose: () => void
}

function LeadHistory({ data, access, onSelect }: { data: PipelineDetail; access: PipelineProps['access']; onSelect: SelectAction }) {
  const [limit, setLimit] = useState(25)
  const target = contactTarget(data)
  return <div className="grid gap-6 text-sm [overflow-wrap:anywhere] lg:grid-cols-[minmax(0,1fr)_minmax(0,1.7fr)]">
    <aside className="space-y-4 rounded-xl border border-slate-200 bg-slate-50 p-4">
      <div className="flex items-center justify-between gap-2">
        <Status value={data.stage} /><ActionTrigger row={data} onSelect={onSelect} />
      </div>
      {(data.review || data.needsReply) && <p className="font-medium text-amber-800">{data.review ? 'Review this family match before contacting anyone.' : 'This family is waiting for a reply.'}</p>}
      {data.flags.length > 0 && <p className="text-slate-700">{data.flags.join(' · ')}</p>}
      <div><h3 className="font-semibold">Next action</h3>
        <p>{data.nextAction || 'No open task'}{data.dueOn && ' · Due ' + pipelineDate(data.dueOn)}</p>
        <p className="text-slate-600">{data.ownerName || 'Front desk (unassigned)'}</p>
      </div>
      <div><h3 className="font-semibold">Contacts</h3>
        {data.contacts.length ? data.contacts.map((contact, index) => <div className="mt-2" key={index}>
          <strong>{contact.name}</strong><p>{contact.email}</p><p>{formatPhoneForDisplay(contact.phone) || contact.phone}</p>
        </div>) : <><p>{data.email || 'No email recorded'}</p><p>{formatPhoneForDisplay(data.phone) || data.phone}</p></>}
      </div>
      {data.children.length > 0 && <div><h3 className="font-semibold">Children</h3><p>{data.children.join(', ')}</p></div>}
      {data.programs.length > 0 && <div><h3 className="font-semibold">Programs</h3><p>{data.programs.join(', ')}</p></div>}
      <dl className="space-y-1">
        <div><dt className="inline font-medium">Source · </dt><dd className="inline">{data.source || 'Unknown'}</dd></div>
        {data.firstContactOn && <div><dt className="inline font-medium">First contact · </dt><dd className="inline">{pipelineDate(data.firstContactOn)}</dd></div>}
        {data.lastContactOn && <div><dt className="inline font-medium">Last contact · </dt><dd className="inline">{pipelineDate(data.lastContactOn)}</dd></div>}
        {data.convertedOn && <div><dt className="inline font-medium">Converted · </dt><dd className="inline">{pipelineDate(data.convertedOn)}</dd></div>}
        {(data.firstActiveOn || data.segment === 'former' || data.segment === 'converted') && <>
          <div><dt className="inline font-medium">First active · </dt><dd className="inline">{pipelineDate(data.firstActiveOn)}</dd></div>
          <div><dt className="inline font-medium">Total enrolled · </dt><dd className="inline">{data.activeDays == null ? 'Unknown' : data.activeDays.toLocaleString() + (data.activeDays === 1 ? ' day' : ' days')}</dd></div>
          <div><dt className="inline font-medium">Last active · </dt><dd className="inline">{pipelineDate(data.lastActiveOn)}</dd></div>
          {data.segment === 'former' && data.daysSinceActive != null && <div><dt className="sr-only">Time away</dt><dd>{elapsedDays(data.daysSinceActive)}</dd></div>}
        </>}
        {data.lostReason && <div><dt className="inline font-medium">Reason lost · </dt><dd className="inline">{data.lostReason}</dd></div>}
        {data.registrationIds.length > 0 && <div><dt className="inline font-medium">Inquiry records · </dt><dd className="inline">{data.registrationIds.map(id => '#' + id).join(', ')}</dd></div>}
      </dl>
      <div className="flex flex-wrap gap-2">
        {data.familyId && <button type="button" className={button} onClick={() => onSelect(data, 'family')}>Open family account</button>}
        {!data.familyId && data.memberId && <button type="button" className={button} onClick={() => onSelect(data, 'member')}>Open member account</button>}
        {data.lead && <button type="button" className={button} onClick={() => onSelect(data, 'inquiry')}>Inquiry &amp; notes</button>}
        {target && <button type="button" className={button} onClick={() => onSelect(data, 'lifecycle')}>Trials &amp; enrollment history</button>}
        {target && <button type="button" className={button} onClick={() => onSelect(data, 'preferences')}>Email preferences</button>}
      </div>
    </aside>
    <section aria-label="Family activity">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="text-lg font-semibold">Family activity</h3>
        {!archivedFamily(data) && allowed(access, 'members.edit') && <button type="button" className={primary} onClick={() => onSelect(data, 'note')}>
          <MessageSquarePlus className="h-4 w-4" />Add internal note</button>}
      </div>
      {data.events.length > 0 ? <ol className="ml-1 mt-4 border-l border-slate-300">
        {data.events.slice(0, limit).map(event => <li key={event.id} className="relative space-y-1 pb-5 pl-5">
          <span className="absolute -left-[5px] top-1.5 h-[9px] w-[9px] rounded-full bg-slate-500 ring-4 ring-white" />
          <div className="flex flex-wrap justify-between gap-x-2">
            <strong>{event.label}</strong>
            <time className="text-xs text-slate-600" dateTime={event.at ?? undefined}>
              {event.at && event.at.includes('T') && Number.isFinite(Date.parse(event.at))
                ? new Date(event.at).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' }) : pipelineDate(event.at)}
            </time>
          </div>
          {event.actor && <p className="text-xs text-slate-600">{event.actor}</p>}
          {event.detail && <p className="whitespace-pre-wrap">{event.detail}</p>}
        </li>)}
      </ol> : <Empty>No activity recorded yet.</Empty>}
      {limit < data.events.length && <button type="button" className={button} onClick={() => setLimit(value => value + 25)}>Show older activity<ChevronRight className="h-4 w-4" /></button>}
    </section>
  </div>
}

export function PipelineDialog(props: DialogProps) {
  const { row, action, options, access, onClose, onSaved, onSelect, onRefresh, revision, onOpenMember } = props
  const [retry, setRetry] = useState(0)
  const [scheduleReminder, setScheduleReminder] = useState(false)
  const [changedLead, setChangedLead] = useState<PipelineDetail['lead']>(null)
  const target = contactTarget(row)
  const canEdit = allowed(access, 'members.edit') && !archivedFamily(row)
  const canMail = canEdit && allowed(access, 'marketing.manage')
  const canAttend = canEdit && allowed(access, 'scheduling.manage')
  const path = pipelinePath + '/' + encodeURIComponent(row.key)
  const crm = target ? '/api/admin/new-admin/crm/' + target.kind + '/' + target.id : ''
  const loadedHistory = action === 'history' && 'events' in row ? row as PipelineDetail : null
  const detail = useRead<PipelineDetail>(!loadedHistory && ['history', 'inquiry', 'trial', 'invite'].includes(action) ? path : null, retry)
  const history = useRead<LifecycleHistory>(crm && action === 'lifecycle' ? crm : null, revision + retry)
  const reload = () => setRetry(n => n + 1)
  const smsConnection = useRead<{connected: boolean}>(action === 'texts' && canMail ? salesPath + '/text-connection' : null, revision + retry)
  const unavailable = () => <Dialog title={row.name} onClose={onClose}><Empty>This action is unavailable. Refresh the family and try again.</Empty></Dialog>
  const body = loadedHistory ?? detail.data
  const lead = changedLead ?? body?.lead
  if (action === 'menu') return <ActionMenu row={row} access={access} today={options.today} onSelect={onSelect} onClose={onClose} />
  if (action === 'texts' && canMail) {
    if (!smsConnection.data) return <Dialog title={'Conversations · ' + row.name} onClose={onClose}>
      <ErrorNotice message={smsConnection.error} onRetry={reload} />
      {smsConnection.loading && <Loading label="Loading texting connection…" />}
    </Dialog>
    return <LeadSalesTexts card={{row, title:row.name}} connected={smsConnection.data.connected}
      mayText={!!row.phone && !(row.identityReview ?? row.review)} close={onClose} onChanged={onRefresh} />
  }
  if (action === 'lifecycle' && target) return <Dialog title={'Trials & enrollment · ' + row.name} onClose={onClose}>
    <ErrorNotice message={history.error} onRetry={reload} />
    {history.loading && <Loading />}
    {history.data && <CRMLifecycleTimeline recordPath={crm} initial={history.data} revision={revision + retry}
      timeZone={history.data.lifecycleTimeZone} canMarkAttendance={canAttend} onChanged={onRefresh} />}
  </Dialog>
  if (action === 'preferences' && target) return <Dialog title={'Email preferences · ' + row.name} onClose={onClose}>
    <CRMCommunication target={target} revision={revision} canManage={canMail && !row.review} onChanged={onRefresh} />
  </Dialog>
  if (action === 'email' && target && canMail && !row.review) return <Dialog title={'Team email · ' + row.name} onClose={onClose}>
    <LeadMailbox access={access} target={target} revision={revision} compose={!row.needsReply} onChanged={onRefresh} />
  </Dialog>
  if (action === 'email_inquiry' || action === 'email_trial') {
    if (!target || !canReviewFollowUp(row, access)) return unavailable()
    const template = action === 'email_inquiry' ? 'inquiry' : 'trial'
    if (scheduleReminder && !row.needsReply) return <ActionForm row={row} options={options} action="schedule" reminderTemplate={template}
      onClose={() => setScheduleReminder(false)} onSaved={onSaved} onRefresh={() => { onClose(); onRefresh() }} />
    return <CRMFollowUpDialog targets={[target]} template={template} onClose={onClose} onSent={onRefresh}
      onScheduleReminder={!row.needsReply ? () => setScheduleReminder(true) : undefined} />
  }
  if (action === 'inquiry' && lead) return <LeadNotesDialog lead={lead} revision={revision} canManage={canEdit && !lead.archived}
    canManageEmail={canMail && !row.review} canMarkAttendance={canAttend} onClose={onClose}
    onSaved={saved => { setChangedLead(saved); onRefresh() }} />
  if ((action === 'trial' || action === 'invite') && lead && body && canEdit && !body.review && !lead.archived && !body.lostReason && !recruitmentClosed(body)) {
    const contact = lead.linkedMemberId ?? lead.matchedMemberId ?? lead.convertedMemberId
    if (action === 'trial' && contact && canAttend) return <LeadTrialBooking lead={lead} onClose={onClose} onBooked={onRefresh} onOpenMember={onOpenMember} />
    if (!contact && !body.memberId && !body.familyId) {
      return action === 'trial' ? <TrialLead lead={lead} onClose={onClose} onSent={onRefresh} />
        : <ConvertLead lead={lead} access={access} onClose={onClose} onSent={onRefresh} />
    }
  }
  if (action === 'history' || action === 'inquiry' || action === 'trial' || action === 'invite') return <Dialog title={row.name} onClose={onClose}>
    <ErrorNotice message={detail.error} onRetry={reload} />
    {detail.loading && <Loading label="Loading family history…" />}
    {body && <>
      {action !== 'history' && <p role="status" className="mb-4 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">This action is unavailable for the current account. Review the latest family details before continuing.</p>}
      <LeadHistory data={body} access={access} onSelect={onSelect} />
    </>}
  </Dialog>
  if (!canEdit || action === 'member' || action === 'family' || action === 'email' || action === 'lifecycle' || action === 'preferences' || action === 'texts') {
    return unavailable()
  }
  return <ActionForm row={row} options={options} action={action} onClose={onClose} onSaved={onSaved}
    onRefresh={() => { onClose(); onRefresh() }} />
}
