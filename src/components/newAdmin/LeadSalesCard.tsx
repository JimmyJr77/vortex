import { useState, type FormEvent, type ReactNode } from 'react'
import { CalendarDays, ClipboardCheck, GripVertical, MessageSquare, NotebookPen, Phone, Tags } from 'lucide-react'
import { formatPhoneForDisplay } from '../../utils/phoneUtils'
import { allowed, useRead, type Access } from './api'
import { button, Dialog, Empty, ErrorNotice, input, Loading, primary } from './shared'
import { archivedFamily, contactTarget, pipelineDate, trialTime, pipelinePath, recruitmentClosed, type PipelineDetail } from './leadPipelineTypes'
import type { LeadAction } from './LeadPipelineActions'
import { salesFields, salesStatuses, type ReplyState, type SalesBoard, type SalesCard, type SalesPreferences } from './leadSalesTypes'

export type CardAction = 'details' | 'texts' | 'tags' | 'notes' | 'tasks' | 'appointment'
export type OpenCard = (card: SalesCard, action: CardAction) => void

export function PaymentFlag({ card }: { card: SalesCard }) {
  if (card.status !== 'won' || card.paymentRecorded !== false) return null
  return <span className="inline-flex rounded bg-amber-100 px-2 py-1 text-xs font-semibold text-amber-950"
    title="No tuition payment found for a current or upcoming enrollment in Vortex">No payment recorded</span>
}

export function KinMatch({ match }: { match: SalesCard['kinMatch'] }) {
  if (!match) return null
  return <span className="sales-kin-match">
    KIN match{match.matchedBy && ' by ' + match.matchedBy} · {match.vortexFirst ? 'Vortex first' : 'Review origin'}
  </span>
}

export function KinOrigin({ origin }: { origin: SalesCard['kinOrigin'] }) {
  if (!origin) return null
  return <span className="sales-kin-source">{origin === 'imported' ? 'From KIN' : 'Linked to KIN'}</span>
}

export function SalesIndicators({ card, textReply }: { card: SalesCard; textReply?: ReplyState }) {
  const unread = card.emailReply==='unread' || textReply==='unread'
  const reply = unread ? 'Unread message awaiting reply' : 'Seen message awaiting reply'
  return <>
    {(card.smsPreference === 'opted_out' || card.smsPreference === 'carrier_blocked') &&
      <span className="sales-sms-opt-out">SMS opted out</span>}
    {card.followUp && <span className="sales-indicator" data-indicator="follow-up" role="img"
      aria-label="Follow-up flagged" title="Follow-up flagged" />}
    {(card.emailReply || textReply) && <span className="sales-indicator" data-indicator={unread ? 'unread' : 'seen'}
      role="img" aria-label={reply} title={reply} />}
  </>
}

export function appointmentLabel(appointment: NonNullable<SalesCard['appointment']>) {
  return [appointment.source === 'kin' && 'KIN', pipelineDate(appointment.day),
    appointment.time && trialTime(appointment.time)].filter(Boolean).join(' · ')
}

export function CardFields({ card, settings }: { card: SalesCard; settings: SalesPreferences }) {
  const { row } = card
  const smartTags = row.flags.filter(flag => !(card.followUp && flag==='Follow-up requested') && !(card.emailReply && flag==='Needs reply'))
  const fields: Record<keyof typeof salesFields, ReactNode> = {
    smartTags: smartTags.length ? <div className="sales-smart-tags">{smartTags.map(flag => <span key={flag}>{flag}</span>)}</div> : null,
    owner: row.ownerName, business: card.businessName, source: card.source, lostReason: card.lostReason,
    contact: card.primaryContact, email: row.email, phone: formatPhoneForDisplay(row.phone) || row.phone,
    children: row.children.join(', '), closeDate: card.closeDate && pipelineDate(card.closeDate),
  }
  return <dl className="sales-card-fields">
    {card.startDate && <div><dt>Start date</dt><dd>{pipelineDate(card.startDate)}</dd></div>}
    {settings.fields.map(key => fields[key] && <div key={key}>
      <dt className={key === 'smartTags' || settings.layout === 'unlabeled' ? 'sr-only' : ''}>{salesFields[key]}</dt>
      <dd>{fields[key]}</dd>
    </div>)}
  </dl>
}

export function LeadCard({ card, settings, open, draggable, disabled, startDrag, endDrag, textReply }: {
  card: SalesCard; settings: SalesPreferences; open: OpenCard; draggable: boolean; disabled: boolean;
  startDrag: () => void; endDrag: () => void; textReply?: ReplyState;
}) {
  const { row } = card
  const quickButton = (action: CardAction, label: string, icon: ReactNode, count = 0) =>
    <button type="button" aria-label={label} title={label} onClick={() => open(card, action)}>
      {icon}{count > 0 && <span>{count}</span>}
    </button>
  return <article className="sales-card" data-layout={settings.layout} data-testid="sales-card" aria-label={card.title} aria-busy={disabled}
    draggable={draggable && !disabled} onDragStart={event => {
      if (!draggable || disabled) { event.preventDefault(); return }
      event.dataTransfer.effectAllowed = 'move'
      event.dataTransfer.setData('text/plain', row.key)
      startDrag()
    }} onDragEnd={endDrag}>
    <header>
      <div className="sales-card-heading">
        <button type="button" className="sales-card-title" onClick={() => open(card, 'details')}>{card.title}</button>
        <SalesIndicators card={card} textReply={textReply} />
        <KinOrigin origin={card.kinOrigin} />
        {card.kinOrigin && card.status !== 'open' && <span className="text-xs font-medium">{salesStatuses[card.status]}</span>}
      </div>
      {draggable && <GripVertical size={17} className="sales-card-grip" aria-hidden="true" />}
    </header>
    <KinMatch match={card.kinMatch} />
    <PaymentFlag card={card} />
    <CardFields card={card} settings={settings} />
    {settings.actions.length > 0 && <div className="sales-card-actions">
      {settings.actions.map(key => {
        if (key === 'call') return row.phone && !row.review && !archivedFamily(row) && <a key={key} href={'tel:' + row.phone.replace(/[^+\d]/g, '')} title="Call" aria-label="Call"><Phone size={15} /></a>
        if (key === 'conversations') return <div key={key}>{quickButton('texts', 'Conversations', <MessageSquare size={15} />)}</div>
        if (key === 'tags') return <div key={key}>{quickButton('tags', 'Tags', <Tags size={15} />, card.tags.length)}</div>
        if (key === 'notes') return <div key={key}>{quickButton('notes', 'Notes', <NotebookPen size={15} />, card.notes)}</div>
        if (key === 'tasks') return <div key={key}>{quickButton('tasks', 'Tasks', <ClipboardCheck size={15} />, row.nextAction ? 1 : 0)}</div>
        return card.appointment && <div className="sales-appointment" key={key}><button type="button" onClick={() => open(card, 'appointment')}
          title="Next confirmed appointment"><CalendarDays size={15} />{appointmentLabel(card.appointment)}</button></div>
      })}
    </div>}
  </article>
}

type SaveCard = (patch: Record<string, unknown>) => Promise<void>
type OpenAction = (action: LeadAction) => void

export function LeadCardDialog({ card, mode, board, access, onClose, onSave, onAction, onNavigate }: {
  card: SalesCard; mode: Exclude<CardAction, 'texts'>; board: SalesBoard; access: Access;
  onClose: () => void; onSave: SaveCard; onAction: OpenAction; onNavigate: (action: CardAction) => void;
}) {
  const { row } = card
  const canEdit = allowed(access, 'members.edit')
  const mayManageTasks = canEdit && !recruitmentClosed(row) && !row.lostReason && !row.needsReply
  const trial = [card.appointment, card.otherAppointment].find(item => item?.source === 'kin')
  const originalTime = trial?.time ? trial.day + 'T' + trial.time.slice(0, 5) : ''
  const [trialTimeInput, setTrialTimeInput] = useState(originalTime)
  const [confirmCancel, setConfirmCancel] = useState(false)
  const [stage, setStage] = useState(card.stage)
  const [status, setStatus] = useState(card.status)
  const [title, setTitle] = useState(card.title)
  const [business, setBusiness] = useState(card.businessName)
  const [source, setSource] = useState(card.source)
  const [closeDate, setCloseDate] = useState(card.closeDate)
  const [followUpFlag, setFollowUpFlag] = useState(card.followUpFlag ?? false)
  const [tags, setTags] = useState(card.tags.join(', '))
  const [reason, setReason] = useState(card.lostReason)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const detail = useRead<PipelineDetail>(['details', 'notes'].includes(mode) ? pipelinePath + '/' + encodeURIComponent(row.key) : null)
  const stageLabel = (id: string) => board.columns.find(column => column.id === id)?.label || id
  const summary = detail.data
  const notes = summary?.events.filter(event => ['Internal note', 'Account note', 'Original message'].includes(event.label)) || []
  async function save(patch: Record<string, unknown>) {
    if (busy) return
    setBusy(true)
    setError(null)
    try { await onSave(patch) }
    catch (issue) { setError(issue instanceof Error ? issue.message : 'Unable to save this card.') }
    finally { setBusy(false) }
  }
  function changeStage(next: string) {
    setStage(next)
    setStatus(next === 'student' ? 'won' : next === 'lost' ? 'lost' : status === 'abandoned' ? status : 'open')
  }
  function submit(event: FormEvent) {
    event.preventDefault()
    const stageChanged = card.movable && (stage !== card.stage || status !== card.status || reason !== card.lostReason)
    const patch = mode === 'tags' ? { tags: tags.split(',').map(tag => tag.trim()).filter(Boolean) }
      : { title, businessName: business, source, closeDate,
          ...(followUpFlag !== (card.followUpFlag ?? false) && { followUp: followUpFlag }), ...(stageChanged && { stage, status, lostReason: reason }) }
    void save(patch)
  }
  return <Dialog title={mode === 'details' ? card.title : ({
    tags: 'Tags', notes: 'Notes', tasks: 'Tasks', appointment: 'Appointments',
  })[mode] + ' · ' + card.title} onClose={() => { if (!busy) onClose() }}>
    <ErrorNotice message={error || detail.error} />
    <nav aria-label="Opportunity sections" className="mb-4 flex flex-wrap gap-2">
      {(['details', 'appointment', 'tasks', 'notes', 'tags', 'texts'] as const).map(action =>
        <button type="button" key={action} className={button} disabled={busy} aria-pressed={mode === action}
          onClick={() => onNavigate(action)}>{({
            details: 'Opportunity details', appointment: 'Appointments', tasks: 'Tasks', notes: 'Notes',
            tags: 'Tags', texts: 'Conversations',
          })[action]}</button>)}
    </nav>
    {mode === 'details' && <form onSubmit={submit} className="sales-detail">
      <section className="sales-detail-section">
        <h3>Contact details</h3>
        {card.kinMatch && <div className="space-y-1 text-sm">
          <KinMatch match={card.kinMatch} />
          <p><strong>{card.kinMatch.title || 'KIN opportunity'}</strong> · {stageLabel(card.kinMatch.stage)} · {salesStatuses[card.kinMatch.status]}</p>
          <p>Edits to this Vortex lead stay in Vortex.</p>
        </div>}
        <dl className="sales-detail-contact">
          <dt>Primary contact</dt><dd>{card.primaryContact}</dd>
          {!!row.email && <><dt>Primary email</dt><dd>{row.email}</dd></>}
          {!!row.phone && <><dt>Primary phone</dt><dd>{formatPhoneForDisplay(row.phone) || row.phone}</dd></>}
          {!!row.children.length && <><dt>Athletes</dt><dd>{row.children.join(', ')}</dd></>}
          {!!summary?.programs.length && <><dt>Programs</dt><dd>{summary.programs.join(', ')}</dd></>}
        </dl>
        {!!summary?.contacts.filter(contact => contact.name !== card.primaryContact).length && <details>
          <summary>Additional contacts</summary>
          <ul className="space-y-2 pt-2">{summary.contacts.filter(contact => contact.name !== card.primaryContact).map((contact, index) =>
            <li key={index}><strong>{contact.name}</strong><br />{[contact.email, formatPhoneForDisplay(contact.phone) || contact.phone].filter(Boolean).join(' · ')}</li>)}</ul>
        </details>}
        <div className="flex flex-wrap gap-2">
          <button type="button" className={button} onClick={() => onAction('history')}>Family activity</button>
          {row.familyId && <button type="button" className={button} onClick={() => onAction('family')}>Open family</button>}
          {!row.familyId && row.memberId && <button type="button" className={button} onClick={() => onAction('member')}>Open member</button>}
          {row.leadId && <button type="button" className={button} onClick={() => onAction('inquiry')}>Inquiry &amp; notes</button>}
        </div>
      </section>
      <section className="sales-detail-section">
        <h3>Opportunity details</h3>
        <PaymentFlag card={card} />
        {card.kinOrigin && card.movable && <p className="text-sm">Stage and status changes update KIN. Edit the linked contact in Inquiry &amp; notes.</p>}
        <fieldset disabled={!canEdit || busy} className="sales-field-grid">
          <label className="sales-wide">Opportunity name<input className={input} value={title} maxLength={200} required onChange={e => setTitle(e.target.value)} /></label>
          <label>Stage<select className={input} value={stage} disabled={!card.movable} onChange={e => changeStage(e.target.value)}>
            {board.columns.filter(column => column.manual || column.id === card.stage).map(column => <option key={column.id} value={column.id}>{column.label}</option>)}
          </select></label>
          <label>Status<select className={input} value={status} disabled={!card.movable}
            onChange={e => {
              if (e.target.value === 'lost') setStage('lost')
              else if (e.target.value === 'won') setStage('student')
              else if (stage === 'lost' || stage === 'student') setStage('new')
              setStatus(e.target.value as SalesCard['status'])
            }}>
            {Object.entries(salesStatuses).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select></label>
          <label>Business name<input className={input} value={business} maxLength={200} onChange={e => setBusiness(e.target.value)} /></label>
          <label>Source<input className={input} value={source} maxLength={160} onChange={e => setSource(e.target.value)} /></label>
          <label>Expected close date<input className={input} type="date" value={closeDate} onChange={e => setCloseDate(e.target.value)} /></label>
          {card.movable && <label className="sales-follow-up"><input type="checkbox" checked={followUpFlag}
            onChange={e => setFollowUpFlag(e.target.checked)} />Flag for follow-up</label>}
          {card.startDate && <p>Start date · {pipelineDate(card.startDate)}</p>}
          {status === 'lost' && <label>Lost reason<input className={input} value={reason} maxLength={200} onChange={e => setReason(e.target.value)} /></label>}
        </fieldset>
        <div className="flex flex-wrap items-center gap-2">
          <span>Owner · {row.ownerName || 'Unassigned'}</span>
          {mayManageTasks && <button type="button" className={button} onClick={() => onAction('assign')}>Assign owner</button>}
        </div>
        {card.manual && canEdit && <button type="button" className={button} disabled={busy} onClick={() => void save({ stage: '' })}>
          Use automatic stage · {stageLabel(card.autoStage)}
        </button>}
        {canEdit && <button type="submit" className={primary} disabled={busy}>{busy ? 'Saving…' : 'Save opportunity'}</button>}
      </section>
    </form>}
    {mode === 'tags' && <form className="space-y-4" onSubmit={submit}>
      {canEdit ? <><label>Tags (separate with commas)<input className={input} value={tags} onChange={e => setTags(e.target.value)} /></label>
        <button type="submit" className={primary} disabled={busy}>Save tags</button></>
        : <p>{card.tags.join(', ') || 'No tags'}</p>}
      {row.flags.length > 0 && <p className="text-sm text-slate-600">Smart tags · {row.flags.join(', ')}</p>}
    </form>}
    {mode === 'notes' && <section className="space-y-4">
      {canEdit && <button type="button" className={primary} onClick={() => onAction('note')}>Add internal note</button>}
      {detail.loading && <Loading label="Loading notes…" />}
      {summary && (notes.length ? <ul className="space-y-3">{notes.map(note => <li key={note.id} className="rounded-lg border p-3">
        <p className="whitespace-pre-wrap">{note.detail || note.label}</p>
        <p className="mt-1 text-xs text-slate-600">{[note.actor, pipelineDate(note.at)].filter(Boolean).join(' · ')}</p>
      </li>)}</ul> : <Empty>No notes yet.</Empty>)}
    </section>}
    {mode === 'tasks' && <section className="space-y-4">
      {row.nextAction ? <div><strong>{row.nextAction}</strong><p className="text-sm text-slate-600">{row.dueOn && 'Due ' + pipelineDate(row.dueOn)}</p></div> : <Empty>No open task.</Empty>}
      <div className="flex flex-wrap gap-2">
        {mayManageTasks && <button type="button" className={button} onClick={() => onAction('schedule')}>Schedule follow-up</button>}
        {mayManageTasks && row.nextAction && <button type="button" className={button} onClick={() => onAction('complete')}>Complete task</button>}
        <button type="button" className={button} onClick={() => onAction('history')}>View activity</button>
      </div>
    </section>}
    {mode === 'appointment' && <section className="space-y-4">
      {card.appointment ? <p><strong>{card.appointment.program}</strong> · {appointmentLabel(card.appointment)}</p> : <Empty>No upcoming confirmed trial.</Empty>}
      {card.otherAppointment && <p><strong>{card.otherAppointment.program}</strong> · {appointmentLabel(card.otherAppointment)}</p>}
      {trial && canEdit && allowed(access, 'scheduling.manage') && <fieldset className="space-y-3" disabled={busy}>
        <legend className="font-semibold">Update KIN appointment</legend>
        <p className="text-sm">Changes apply to this KIN trial in both apps. Any separate Vortex class booking stays unchanged.</p>
        {confirmCancel ? <>
          <p>Cancel {appointmentLabel(trial)} in KIN?</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={button} onClick={() => setConfirmCancel(false)}>Keep appointment</button>
            <button type="button" className={primary} onClick={() => void save({ appointment: { id: trial.id, cancel: true } })}>Confirm cancellation</button>
          </div>
        </> : <>
          <label className="block">New trial time ({board.timezone || 'facility time'})
            <input className={input} type="datetime-local" value={trialTimeInput} onChange={e => setTrialTimeInput(e.target.value)} />
          </label>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={primary} disabled={!trialTimeInput || trialTimeInput === originalTime}
              onClick={() => void save({ appointment: { id: trial.id, start: trialTimeInput } })}>Reschedule in KIN</button>
            <button type="button" className={button} onClick={() => setConfirmCancel(true)}>Cancel KIN appointment</button>
          </div>
        </>}
      </fieldset>}
      <div className="flex flex-wrap gap-2">
        {contactTarget(row) && <button type="button" className={button} onClick={() => onAction('lifecycle')}>Trials &amp; enrollment history</button>}
        {canEdit && !row.review && !row.lostReason && !recruitmentClosed(row) && row.leadId
          && ((!row.memberId && !row.familyId) || allowed(access, 'scheduling.manage')) &&
          <button type="button" className={button} onClick={() => onAction('trial')}>{row.memberId ? 'Book a trial' : 'Offer a trial'}</button>}
      </div>
    </section>}
  </Dialog>
}
