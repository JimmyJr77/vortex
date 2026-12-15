import { useState, type FormEvent } from 'react'
import { Mail } from 'lucide-react'
import { request, useRead } from './api'
import { button, cell, Dialog, ErrorNotice, input, Loading, primary } from './shared'

const crmPath = '/api/admin/new-admin/crm'
export const CRM_FOLLOW_UP_LIMIT = 10
export type CRMCommunicationTarget = { kind: 'lead' | 'member' | 'family'; id: number }

type Variant = 'inquiry' | 'trial'
type PreferenceStatus = 'opted_in' | 'opted_out' | 'unknown' | 'suppressed'
type DeliveryStatus = 'queued' | 'sending' | 'sent' | 'accepted' | 'deferred' | 'failed' | 'skipped' | 'uncertain' | 'bounced' | 'complaint' | 'suppressed'
type SaveStatus = Extract<PreferenceStatus, 'opted_in' | 'opted_out'>
type ReviewRecipient = CRMCommunicationTarget & { name: string; email: string | null; eligible: boolean; reason?: string | null }
type Review = {
  reviewId: string | null
  variant: Variant
  subject: string
  html: string
  recipients: ReviewRecipient[]
  expiresAt: string | null
  sendingEnabled: boolean
}
type SendResult = { recipients: Array<CRMCommunicationTarget & { email: string | null; status: DeliveryStatus; error?: string | null }> }
type Preference = {
  status: PreferenceStatus
  source: 'staff' | 'unsubscribe' | 'inquiry_form' | 'legacy_inquiry_form' | 'suppression' | null
  at: string | null
  evidence?: string | null
  recordedBy?: string | null
}
type HistoryItem = {
  id: number | string
  variant: Variant | null
  subject: string
  email: string | null
  status: DeliveryStatus
  sentAt: string | null
  createdAt: string
  updatedAt?: string | null
  sentBy: string | null
  messageId?: string | null
  clicks: Array<{ key: string; at: string }>
}
type FollowUpOutcome = { id: string; type: 'trial_booked' | 'trial_attended' | 'signed_up'; occurredAt: string; memberName: string | null; label: string }
type Communications = {
  email: string | null; preference: Preference; preferences: Preference[]; history: HistoryItem[]
  outcomes?: FollowUpOutcome[]; outcomeTimeZone?: string
}

const variants: Record<Variant, string> = { inquiry: 'Post-inquiry', trial: 'Post-trial' }
const preferences: Record<PreferenceStatus, string> = { opted_in: 'Opted in', opted_out: 'Opted out', unknown: 'No preference recorded', suppressed: 'Email blocked' }
const sources: Record<NonNullable<Preference['source']>, string> = {
  staff: 'Recorded by staff', unsubscribe: 'Unsubscribe link', inquiry_form: 'Inquiry form',
  legacy_inquiry_form: 'Older inquiry form', suppression: 'Email suppression list',
}
const deliveries: Record<DeliveryStatus, string> = {
  queued: 'Queued', sending: 'Sending', sent: 'Sent', accepted: 'Accepted by mail service', deferred: 'Deferred',
  failed: 'Failed', skipped: 'Skipped', uncertain: 'Send status uncertain', bounced: 'Bounced', complaint: 'Reported as spam', suppressed: 'Suppressed',
}
const linkLabels: Record<string, string> = { website: 'Website', enrollment: 'Enrollment', free_trial: 'Free trial', flyer: 'Flyer download' }
const timestamp = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short' })
const timestampLabel = (value?: string | null) => value && Number.isFinite(Date.parse(value)) ? timestamp.format(new Date(value)) : '—'
const outcomeLabels: Record<FollowUpOutcome['type'], string> = { trial_booked: 'Trial booked', trial_attended: 'Trial attended', signed_up: 'Enrollment recorded' }
const targetKey = ({ kind, id }: CRMCommunicationTarget) => `${kind}:${id}`
const preferenceTone: Record<PreferenceStatus, string> = {
  opted_in: 'bg-emerald-50 text-emerald-800', opted_out: 'bg-red-50 text-red-800', unknown: 'bg-slate-100 text-slate-700', suppressed: 'bg-red-50 text-red-800',
}

function PreferenceBadge({ status }: { status: PreferenceStatus }) {
  return <span className={`inline-flex rounded-full px-2.5 py-1 text-xs font-semibold ${preferenceTone[status]}`}>{preferences[status]}</span>
}

function SendStatus({ status }: { status: DeliveryStatus }) {
  const tone = status === 'accepted' ? 'bg-emerald-50 text-emerald-800'
    : status === 'failed' || status === 'bounced' ? 'bg-red-50 text-red-800' : 'bg-slate-100 text-slate-700'
  return <span className={`inline-flex rounded-full px-2.5 py-1 text-xs font-semibold ${tone}`}>{deliveries[status] ?? status}</span>
}

function FollowUpComposer({ targets, onSent }: { targets: CRMCommunicationTarget[]; onSent?: () => void }) {
  const [variant, setVariant] = useState<Variant>('inquiry')
  const [review, setReview] = useState<Review | null>(null)
  const [result, setResult] = useState<SendResult | null>(null)
  const [busy, setBusy] = useState<'review' | 'send' | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [preview, setPreview] = useState(false)
  const eligible = review?.recipients.filter(recipient => recipient.eligible) ?? []

  const prepare = async (event: FormEvent) => {
    event.preventDefault()
    setReview(null)
    setResult(null)
    setProblem(null)
    setPreview(false)
    setBusy('review')
    try {
      const next = await request<Review>(`${crmPath}/follow-up/review`, {
        method: 'POST', body: JSON.stringify({ variant, targets }),
      })
      setReview(next)
    } catch (error) {
      setProblem(error instanceof Error ? error.message : 'Could not review these recipients.')
    } finally {
      setBusy(null)
    }
  }

  const send = async () => {
    if (!review?.reviewId || !review.sendingEnabled || !eligible.length) return
    setProblem(null)
    setBusy('send')
    try {
      const receipt = await request<SendResult>(`${crmPath}/follow-up/send`, {
        method: 'POST', body: JSON.stringify({ reviewId: review.reviewId }),
      })
      setResult(receipt)
      onSent?.()
    } catch (error) {
      setProblem(error instanceof Error ? error.message : 'The send status could not be confirmed. Check email history before starting a new review.')
    } finally {
      setBusy(null)
    }
  }

  return <div className="space-y-4 text-sm">
    <form className="flex flex-wrap items-end gap-3" onSubmit={prepare}>
      <label className="min-w-48 font-medium text-slate-800">Email template
        <select className={input} value={variant} disabled={busy !== null} onChange={event => {
          setVariant(event.target.value as Variant)
          setReview(null)
          setResult(null)
          setProblem(null)
          setPreview(false)
        }}>
          <option value="inquiry">Post-inquiry follow-up</option>
          <option value="trial">Post-trial follow-up</option>
        </select>
      </label>
      <button type="submit" className={button} disabled={busy !== null || targets.length === 0 || targets.length > CRM_FOLLOW_UP_LIMIT}>
        {busy === 'review' ? 'Reviewing…' : 'Review recipients'}
      </button>
      <span className="pb-2 text-slate-600">{targets.length} {targets.length === 1 ? 'record' : 'records'} selected</span>
    </form>
    <ErrorNotice message={problem} />
    {review && <div className="space-y-4 rounded-lg border border-slate-200 p-4" aria-label="Recipient review">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div><p className="text-xs font-semibold text-slate-500">Subject</p><p className="mt-1 font-semibold text-slate-950">{review.subject}</p></div>
        <button type="button" className={button} aria-expanded={preview} onClick={() => setPreview(value => !value)}>{preview ? 'Hide email preview' : 'Preview email'}</button>
      </div>
      {preview && <iframe className="h-[32rem] w-full rounded-lg border border-slate-200 bg-white" title={`${variants[review.variant]} email preview`} srcDoc={review.html} sandbox="" />}
      <ul className="divide-y divide-slate-100" aria-label="Reviewed recipients">
        {review.recipients.map(recipient => <li key={targetKey(recipient)} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2">
          <div className="min-w-0"><span className="font-medium text-slate-950">{recipient.name}</span><span className="ml-2 break-all text-slate-600">{recipient.email || 'No email address'}</span></div>
          {recipient.eligible ? <span className="text-sm font-medium text-emerald-800">Ready</span> : <span className="text-sm text-slate-700">{recipient.reason || 'Ineligible'}</span>}
        </li>)}
      </ul>
      {result ? <div className="rounded-md bg-slate-50 p-3" role="status">
        <p className="font-semibold text-slate-950">Send results</p>
        <ul className="mt-2 space-y-2">
          {result.recipients.map(recipient => <li key={targetKey(recipient)}>
            <div className="flex flex-wrap items-center gap-2"><span className="break-all">{recipient.email || 'No email address'}</span><SendStatus status={recipient.status} /></div>
            {recipient.error && <p className="mt-1 text-slate-700">{recipient.error}</p>}
          </li>)}
        </ul>
      </div> : <div className="flex flex-wrap items-center gap-3">
        <button type="button" className={primary} disabled={busy !== null || !eligible.length || !review.reviewId || !review.sendingEnabled} onClick={() => void send()}>
          <Mail className="h-4 w-4" aria-hidden="true" />{busy === 'send' ? 'Sending…' : `Send to ${eligible.length} ${eligible.length === 1 ? 'recipient' : 'recipients'}`}
        </button>
        {!review.sendingEnabled && <p className="text-slate-600">Follow-up sending is disabled. You can still review the email and recipients.</p>}
        {review.sendingEnabled && !eligible.length && <p className="text-slate-600">No recipients are eligible for this follow-up.</p>}
      </div>}
    </div>}
  </div>
}

export function CRMFollowUpDialog({ targets, onClose, onSent }: { targets: CRMCommunicationTarget[]; onClose: () => void; onSent?: () => void }) {
  return <Dialog title="Review follow-up email" onClose={onClose}>
    <FollowUpComposer key={targets.map(targetKey).join(',')} targets={targets} onSent={onSent} />
  </Dialog>
}

function PreferenceForm({ path, email, status, onSaved, onCancel }: { path: string; email: string; status: SaveStatus; onSaved: () => void; onCancel: () => void }) {
  const [evidence, setEvidence] = useState('')
  const [saving, setSaving] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const save = async (event: FormEvent) => {
    event.preventDefault()
    if (!evidence.trim()) return
    setSaving(true)
    setProblem(null)
    try {
      await request(path, { method: 'PATCH', body: JSON.stringify({ email, status, evidence: evidence.trim() }) })
      onSaved()
    } catch (error) {
      setProblem(error instanceof Error ? error.message : 'Could not save this preference.')
    } finally {
      setSaving(false)
    }
  }
  return <form className="max-w-xl space-y-3 rounded-md bg-slate-50 p-4" onSubmit={save}>
    <p className="font-semibold">{status === 'opted_in' ? 'Record an opt-in' : 'Record an opt-out'}</p>
    <label className="block font-medium">How did the recipient give this preference?
      <input className={input} value={evidence} onChange={event => setEvidence(event.target.value)} maxLength={240} required disabled={saving} placeholder="For example, their email reply or phone call" />
    </label>
    <ErrorNotice message={problem} />
    <div className="flex flex-wrap gap-2">
      <button type="submit" className={primary} disabled={saving || !evidence.trim()}>{saving ? 'Saving…' : 'Save preference'}</button>
      <button type="button" className={button} disabled={saving} onClick={onCancel}>Cancel</button>
    </div>
  </form>
}

function PreferenceDetails({ entry }: { entry: Preference }) {
  const details = [entry.source && sources[entry.source], entry.recordedBy, entry.at && timestampLabel(entry.at)].filter(Boolean)
  return <div>
    <PreferenceBadge status={entry.status} />
    {details.length > 0 && <p className="mt-1 text-slate-600">{details.join(' · ')}</p>}
    {entry.evidence && <p className="mt-1 whitespace-pre-wrap break-words text-slate-700">{entry.evidence}</p>}
  </div>
}

function afterSend(outcome: FollowUpOutcome, sentAt: string, timeZone: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(outcome.occurredAt)) return Date.parse(outcome.occurredAt) > Date.parse(sentAt)
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(new Date(sentAt))
  const byType = Object.fromEntries(parts.map(({ type, value }) => [type, value]))
  return outcome.occurredAt > `${byType.year}-${byType.month}-${byType.day}`
}

function EmailHistory({ history, outcomes, timeZone }: { history: HistoryItem[]; outcomes: FollowUpOutcome[]; timeZone: string }) {
  if (!history.length) return <p className="text-slate-600">No emails recorded.</p>
  return <div className="overflow-x-auto">
    <table className="w-full min-w-[42rem] text-left text-sm">
      <thead className="bg-slate-50 text-xs text-slate-700"><tr>{['Email', 'Recipient', 'Send time', 'Status', 'Link activity', 'Recorded after send'].map(label => <th key={label} scope="col" className={cell}>{label}</th>)}</tr></thead>
      <tbody className="divide-y divide-slate-100">
        {history.map(email => {
          const sentAt = email.sentAt
          const activity = sentAt && email.variant ? outcomes.filter(outcome =>
            (email.variant === 'inquiry' || outcome.type === 'signed_up') && afterSend(outcome, sentAt, timeZone)) : []
          return <tr key={email.id}>
          <td className={cell}><p className="font-semibold">{email.subject}</p>{email.variant ? <p className="text-slate-600">{variants[email.variant]}</p> : null}{email.sentBy && <p className="text-slate-600">By {email.sentBy}</p>}</td>
          <td className={`${cell} break-all`}>{email.email || 'Address unavailable'}</td>
          <td className={cell}><p>{timestampLabel(email.sentAt)}</p>{!email.sentAt && <p className="text-xs text-slate-600">Attempted {timestampLabel(email.createdAt)}</p>}</td>
          <td className={cell}><SendStatus status={email.status} />{email.messageId && <details className="mt-2 text-xs text-slate-600"><summary className="cursor-pointer">Message ID</summary><p className="mt-1 break-all">{email.messageId}</p></details>}</td>
          <td className={`${cell} text-slate-600`}>{email.clicks.length ? <details>
            <summary className="cursor-pointer font-medium text-slate-800">{email.clicks.length} {email.clicks.length === 1 ? 'link requested' : 'links requested'}</summary>
            <ul className="mt-1 space-y-1">{email.clicks.map((click, index) => <li key={`${click.key}:${click.at}:${index}`}>
              {linkLabels[click.key.replace(/_\d+$/, '')] ?? 'Email link'} · {timestampLabel(click.at)}
            </li>)}</ul>
          </details> : 'No link requests'}</td>
          <td className={cell}>{activity.length ? <details>
            <summary className="cursor-pointer font-medium">{activity.length} {activity.length === 1 ? 'event' : 'events'}</summary>
            <ul className="mt-1 space-y-2">{activity.map(event => <li key={event.id}>
              <p className="font-medium">{outcomeLabels[event.type]}</p>
              <p className="text-slate-600">{[event.memberName, event.label].filter(Boolean).join(' · ')}</p>
              <time dateTime={event.occurredAt} className="text-xs text-slate-600">
                {event.occurredAt.length === 10 ? event.occurredAt : timestampLabel(event.occurredAt)}
              </time>
            </li>)}</ul>
          </details> : '—'}</td>
        </tr>})}
      </tbody>
    </table>
  </div>
}

export default function CRMCommunication({ target, revision, canManage, onChanged }: { target: CRMCommunicationTarget; revision: number; canManage: boolean; onChanged?: () => void }) {
  const [localRevision, setLocalRevision] = useState(0)
  const [editing, setEditing] = useState<SaveStatus | null>(null)
  const [compose, setCompose] = useState(false)
  const [notice, setNotice] = useState('')
  const path = `${crmPath}/${target.kind}/${target.id}/communications`
  const state = useRead<Communications>(path, revision + localRevision)
  const data = state.data?.preference && Array.isArray(state.data.preferences) && Array.isArray(state.data.history) ? state.data : null
  const refresh = () => setLocalRevision(value => value + 1)
  const changed = () => { refresh(); onChanged?.() }

  return <section className="space-y-4 rounded-xl border border-slate-200 p-4" aria-label="Email and preferences">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h3 className="font-semibold text-slate-950">Email and preferences</h3>
      {canManage && data?.email && <button type="button" className={button} aria-expanded={compose} onClick={() => setCompose(value => !value)}>
        <Mail className="h-4 w-4" aria-hidden="true" />{compose ? 'Close follow-up' : 'Prepare follow-up'}
      </button>}
    </div>
    {notice && <p role="status" className="text-sm font-medium text-emerald-800">{notice}</p>}
    <ErrorNotice message={state.error} onRetry={refresh} />
    {state.loading && <Loading label="Loading email history…" />}
    {data && <div className="space-y-3 text-sm">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 space-y-2">
          <p className="break-all font-medium">{data.email || 'No contact email recorded'}</p>
          <PreferenceDetails entry={data.preference} />
        </div>
        {canManage && data.email && editing === null && <div className="flex flex-wrap gap-2">
          {data.preference.status !== 'opted_in' && data.preference.status !== 'suppressed' && <button type="button" className={button} onClick={() => { setNotice(''); setEditing('opted_in') }}>Record opt-in</button>}
          {data.preference.status !== 'opted_out' && <button type="button" className={button} onClick={() => { setNotice(''); setEditing('opted_out') }}>Record opt-out</button>}
        </div>}
      </div>
      {editing && data.email && <PreferenceForm path={path} email={data.email} status={editing} onCancel={() => setEditing(null)} onSaved={() => { setEditing(null); setNotice('Email preference saved.'); changed() }} />}
      {data.preferences.length > 0 && <details>
        <summary className="cursor-pointer font-medium text-slate-800">Preference history</summary>
        <ul className="mt-2 divide-y divide-slate-100">{data.preferences.map((entry, index) => <li className="py-2" key={`${entry.status}:${entry.at}:${index}`}><PreferenceDetails entry={entry} /></li>)}</ul>
      </details>}
    </div>}
    {canManage && compose && <div className="rounded-lg border border-slate-200 p-3 sm:p-4">
      <FollowUpComposer targets={[target]} onSent={changed} />
    </div>}
    {data && <div className="space-y-2 border-t border-slate-200 pt-3 text-sm">
      <h4 className="font-semibold text-slate-950">Email history</h4>
      <EmailHistory history={data.history} outcomes={data.outcomes ?? []} timeZone={data.outcomeTimeZone ?? 'America/New_York'} />
      {data.history.length > 0 && <p className="text-xs text-slate-600">Mail service acceptance records submission. A link request can come from an email security scan. Bookings and enrollments are listed by when Vortex recorded them. A family may have acted through another channel.</p>}
    </div>}
  </section>
}
