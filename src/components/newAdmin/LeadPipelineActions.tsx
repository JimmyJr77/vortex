import { useState, type FormEvent } from 'react'
import { ChevronRight, CircleAlert, Ellipsis } from 'lucide-react'
import { allowed, request, useRead, useSearch, type Access, type Page } from './api'
import { followUpTemplateLabels, type FollowUpVariant } from './CRMCommunication'
import { button, Dialog, Empty, ErrorNotice, input, Loading, Pager, primary } from './shared'
import { archivedFamily, contactTarget, pipelinePath, pipelineDate, recruitmentClosed, type PipelineActionOptions, type PipelineRow } from './leadPipelineTypes'

const titles = {
  note: 'Add internal note', call: 'Log phone call', text: 'Log text message', visit: 'Log visit',
  attempt: 'Log contact attempt', stage: 'Update stage', no_show: 'Record trial no-show',
  assign: 'Assign staff', schedule: 'Schedule follow-up', complete: 'Complete task', lost: 'Mark lost',
  reopen: 'Reopen opportunity', link: 'Link to existing family',
}
export type WriteAction = keyof typeof titles
export type LeadAction = WriteAction | 'menu' | 'history' | 'lifecycle' | 'inquiry' | 'family' | 'member' | 'email' | 'preferences' | 'trial' | 'invite'
  | 'email_inquiry' | 'email_trial' | 'texts'
export type SelectAction = (row: PipelineRow, action: LeadAction) => void

function openForFollowUp(row: PipelineRow) {
  return !row.lostReason && row.segment !== 'lost' && !recruitmentClosed(row)
}

export function canReviewFollowUp(row: PipelineRow, access: Access) {
  return openForFollowUp(row) && !row.review && allowed(access, 'members.edit') && allowed(access, 'marketing.manage')
}

export function ActionTrigger({ row, onSelect }: { row: PipelineRow; onSelect: SelectAction }) {
  return <button type="button" className={button} aria-haspopup="dialog" aria-label={'Actions for ' + row.name}
    onClick={() => onSelect(row, 'menu')}><Ellipsis aria-hidden="true" className="h-5 w-5" /></button>
}

export function ActionMenu({ row, access, today, onSelect, onClose }: {
  row: PipelineRow; access: Access; today: string; onSelect: SelectAction; onClose: () => void
}) {
  const editable = allowed(access, 'members.edit') && !archivedFamily(row)
  const canSchedule = allowed(access, 'scheduling.manage')
  const target = contactTarget(row)
  const open = openForFollowUp(row)
  const hasAccount = Boolean(row.familyId || row.memberId)
  const item = (action: LeadAction, label?: string) => <button type="button" className={button + ' w-full !justify-between text-left'}
    onClick={() => onSelect(row, action)}>{label ?? titles[action as WriteAction]}<ChevronRight className="h-4 w-4 shrink-0" aria-hidden="true" /></button>
  return <Dialog title={'Actions · ' + row.name} onClose={onClose}>
    <div className="mb-5 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-slate-600">
      <strong className="text-slate-900">{row.stage}</strong>
      <span>{row.ownerName || 'Front desk (unassigned)'}</span>
      {row.nextAction && <span>{row.nextAction}{row.dueOn && ' · ' + pipelineDate(row.dueOn)}</span>}
    </div>
    {row.review && <p role="status" className="mb-4 flex gap-2 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
      <CircleAlert className="h-5 w-5 shrink-0" />Check the family match and history before contacting anyone.
    </p>}
    <div className="grid gap-5 md:grid-cols-3">
      <section className="space-y-2">
        <h3 className="font-semibold">Family record</h3>
        {item('history', 'View timeline')}
        {row.familyId && item('family', 'Open family account')}
        {row.memberId && item('member', 'Open member account')}
        {row.leadId && item('inquiry', 'Inquiry & notes')}
        {target && item('lifecycle', 'Trials & enrollment history')}
        {editable && !hasAccount && (row.key.startsWith('lead:') || row.key.startsWith('booking:')) && item('link')}
      </section>
      {(editable || target) && <section className="space-y-2">
        <h3 className="font-semibold">Communication</h3>
        {editable && row.phone && !(row.identityReview ?? row.review) && allowed(access, 'marketing.manage') && item('texts', 'Text conversation')}
        {target && editable && !row.review && allowed(access, 'marketing.manage') && item('email', row.needsReply ? 'Reply to family' : 'Team email')}
        {target && canReviewFollowUp(row, access) && <>
          {item('email_inquiry', `${followUpTemplateLabels.inquiry} email`)}
          {item('email_trial', `${followUpTemplateLabels.trial} email`)}
        </>}
        {target && item('preferences', 'Email preferences')}
        {editable && <>{item('note')}{item('call')}{item('text')}{item('visit')}{item('attempt')}</>}
      </section>}
      {editable && <section className="space-y-2">
        <h3 className="font-semibold">Follow-up</h3>
        {open && <>
          {item('assign')}{!row.needsReply && item('schedule')}
          {row.nextAction && !row.needsReply && item('complete')}
          {item('stage')}
          {!row.review && row.leadId && (!hasAccount || canSchedule) && item('trial', hasAccount ? 'Book free trial' : 'Offer free trial')}
          {!row.review && row.leadId && !hasAccount && item('invite', 'Send enrollment invitation')}
          {row.trialDate && row.trialDate <= today && ['Trial scheduled', 'Attendance pending'].includes(row.stage) && canSchedule && item('no_show')}
          {item('lost')}
        </>}
        {(row.lostReason || row.segment === 'lost') && !recruitmentClosed(row) && item('reopen')}
        {recruitmentClosed(row) && <p className="text-sm text-slate-600">{row.segment === 'converted' ? 'Confirmed enrollment has closed recruitment tasks for this family.' : 'Recruitment tasks are on hold for this family.'}</p>}
      </section>}
    </div>
  </Dialog>
}

type FamilyMatch = { id: number; name: string; peopleCount: number; enrolled: boolean }
function FamilyPicker({ value, onChange }: { value: FamilyMatch | null; onChange: (family: FamilyMatch | null) => void }) {
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(1)
  const search = useSearch(query)
  const result = useRead<Page<FamilyMatch>>(search.length >= 2 && !value && query.trim() === search
    ? '/api/admin/new-admin/families?' + new URLSearchParams({ search, record: 'active', page: String(page), pageSize: '8' }) : null)
  return <div className="space-y-3">
    <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-950">Verify the household with the guardian before linking. This joins lead history to the family. Login and guardian permissions stay unchanged.</p>
    {value ? <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3">
      <strong>{value.name} · Family #{value.id}</strong><button type="button" className={button} onClick={() => onChange(null)}>Change family</button>
    </div> : <>
      <label className="block text-sm font-medium">Find family
        <input type="search" className={input} placeholder="Name, email, or phone" value={query} onChange={event => {setQuery(event.target.value); setPage(1)}} />
      </label>
      <ErrorNotice message={result.error} />
      {result.loading && <Loading label="Finding families…" />}
      {result.data && (result.data.rows.length ? <div className="divide-y rounded-lg border">
        {result.data.rows.map(family => <div key={family.id} className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm">
          <span><strong>{family.name}</strong> · #{family.id} · {family.peopleCount} people · {family.enrolled ? 'Enrolled' : 'No active enrollment'}</span>
          <button type="button" className={button} onClick={() => onChange(family)}>Select family #{family.id}</button>
        </div>)}
        {result.data.totalPages > 1 && <div onClick={event => event.preventDefault()}><Pager data={result.data} onPage={setPage} /></div>}
      </div> : <Empty>No families match this search.</Empty>)}
    </>}
  </div>
}

export function ActionForm({ row, action, options, reminderTemplate, onClose, onSaved, onRefresh }: {
  row: PipelineRow; action: WriteAction; options: PipelineActionOptions; reminderTemplate?: FollowUpVariant; onClose: () => void
  onSaved: (result: PipelineRow) => void; onRefresh: () => void
}) {
  const [owner, setOwner] = useState(row.ownerId == null ? '' : String(row.ownerId))
  const [stage, setStage] = useState(options.stages.includes(row.stage) ? row.stage : '')
  const [nextAction, setNextAction] = useState(reminderTemplate ? `Review ${followUpTemplateLabels[reminderTemplate].toLowerCase()} email`
    : action === 'schedule' ? row.nextAction || '' : '')
  const [dueOn, setDueOn] = useState(action === 'schedule' && row.dueOn && row.dueOn >= options.today ? row.dueOn : options.today)
  const [reason, setReason] = useState('')
  const [family, setFamily] = useState<FamilyMatch | null>(null)
  const [occurredOn, setOccurredOn] = useState(action === 'no_show' && row.trialDate && row.trialDate <= options.today ? row.trialDate : options.today)
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [stale, setStale] = useState(false)
  const log = ['call', 'visit', 'text', 'attempt', 'no_show'].includes(action)
  const needsNote = action === 'note' || action === 'link' || log || (action === 'lost' && reason.toLowerCase() === 'other')
  const reset = () => { if (!busy) onClose() }
  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (busy || stale || (needsNote && !note.trim()) || (action === 'link' && !family)) return
    setBusy(true)
    setError(null)
    const payload = {
      version: row.version, action,
      ...(note.trim() && { note: note.trim() }),
      ...(log && { occurredOn }),
      ...(action === 'stage' && { stage }),
      ...(action === 'schedule' && { nextAction: nextAction.trim(), dueOn }),
      ...(action === 'assign' && { ownerId: owner ? Number(owner) : null }),
      ...(action === 'lost' && { reason }),
      ...(action === 'link' && { familyId: family!.id }),
    }
    try {
      const saved = await request<PipelineRow>(pipelinePath + '/' + encodeURIComponent(row.key) + '/actions', {
        method: 'POST', body: JSON.stringify(payload),
      })
      onSaved(saved)
    } catch (caught) {
      setStale(caught instanceof Error && 'status' in caught && caught.status === 409)
      setError(caught instanceof Error ? caught.message : 'Unable to save this action.')
    } finally { setBusy(false) }
  }
  return <Dialog title={`${reminderTemplate ? 'Schedule staff reminder' : titles[action]} · ${row.name}`} onClose={reset}>
    <form onSubmit={submit} className="max-w-2xl space-y-4">
      <ErrorNotice message={error} />
      {reminderTemplate && <p className="text-sm text-slate-600">This sets the family’s next action in Action Center. Sending the email requires a separate review.</p>}
      {action === 'complete' && <p><strong>{row.nextAction}</strong>{row.dueOn && ' · Due ' + pipelineDate(row.dueOn)}</p>}
      {action === 'link' && <FamilyPicker value={family} onChange={setFamily} />}
      {action === 'note' && <p className="text-sm text-slate-600">Internal notes stay on the timeline and leave the last contact date unchanged.</p>}
      {action === 'lost' && <>
        <p className="text-sm text-slate-600">This will close the opportunity and stop recruitment reminders. The family history and email preferences stay on file.</p>
        <label className="block text-sm font-medium">Reason for loss
          <select className={input} required value={reason} onChange={event => setReason(event.target.value)}>
            <option value="">Choose a reason</option>{options.reasons.map(reason => <option key={reason}>{reason}</option>)}
          </select>
        </label>
      </>}
      {action === 'reopen' && <p className="text-sm text-slate-600">The previous loss reason will remain on the timeline. Email preferences stay unchanged.</p>}
      {action === 'stage' && <label className="block text-sm font-medium">Opportunity stage
        <select className={input} required value={stage} onChange={event => setStage(event.target.value)}>
          <option value="">Choose a stage</option>{options.stages.map(stage => <option key={stage}>{stage}</option>)}
        </select>
      </label>}
      {action === 'assign' && <label className="block text-sm font-medium">Assigned to
        <select className={input} value={owner} onChange={event => setOwner(event.target.value)}>
          <option value="">Front desk (unassigned)</option>{options.owners.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
      </label>}
      {action === 'schedule' && <>
        <label className="block text-sm font-medium">Next action<input className={input} required maxLength={200} value={nextAction} onChange={event => setNextAction(event.target.value)} /></label>
        <label className="block text-sm font-medium">Due date<input className={input} type="date" required min={options.today} value={dueOn} onChange={event => setDueOn(event.target.value)} /></label>
      </>}
      {log && <label className="block text-sm font-medium">Activity date<input type="date" className={input} required max={options.today} value={occurredOn} onChange={event => setOccurredOn(event.target.value)} /></label>}
      <label className="block text-sm font-medium">{action === 'link' ? 'How did you verify the family?' : action === 'note' ? 'Internal note' : needsNote ? 'Details' : 'Details (optional)'}
        <textarea className={input} required={needsNote} rows={4} maxLength={4000} value={note} onChange={event => setNote(event.target.value)} />
      </label>
      <div className="flex flex-wrap gap-2">
        {stale ? <button type="button" className={primary} onClick={onRefresh}>Refresh family</button>
          : <button type="submit" className={primary} disabled={busy || (needsNote && !note.trim()) || (action === 'link' && !family) || (action === 'schedule' && !nextAction.trim())}>
            {busy ? 'Saving…' : reminderTemplate ? 'Save reminder' : action === 'lost' ? 'Mark lost' : action === 'link' ? 'Confirm family link' : 'Save action'}
          </button>}
        <button type="button" className={button} onClick={reset} disabled={busy}>Cancel</button>
      </div>
    </form>
  </Dialog>
}
