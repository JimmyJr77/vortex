import { useState, type FormEvent } from 'react'
import { request, useRead } from './api'
import { button, ErrorNotice, input, Loading, primary } from './shared'
import { formatMailTime, sameEmail, type Recipient } from './leadMailboxApi'

type PreferenceStatus = 'opted_in' | 'opted_out' | 'unknown' | 'suppressed'
type SaveStatus = Extract<PreferenceStatus, 'opted_in' | 'opted_out'>
type Preference = {
  status: PreferenceStatus
  source: 'staff' | 'unsubscribe' | 'inquiry_form' | 'legacy_inquiry_form' | 'suppression' | null
  at: string | null
  evidence?: string | null
  recordedBy?: string | null
}
export type EmailPreferences = {email: string | null; preference: Preference; preferences: Preference[]}

const preferences: Record<PreferenceStatus, string> = { opted_in: 'Opted in', opted_out: 'Opted out', unknown: 'No preference recorded', suppressed: 'Email blocked' }
const sources: Record<NonNullable<Preference['source']>, string> = {
  staff: 'Recorded by staff', unsubscribe: 'Unsubscribe link', inquiry_form: 'Inquiry form',
  legacy_inquiry_form: 'Older inquiry form', suppression: 'Email suppression list',
}
const preferenceTone: Record<PreferenceStatus, string> = {
  opted_in: 'bg-emerald-50 text-emerald-800', opted_out: 'bg-red-50 text-red-800', unknown: 'bg-slate-100 text-slate-700', suppressed: 'bg-red-50 text-red-800',
}

function PreferenceBadge({ status }: { status: PreferenceStatus }) {
  return <span className={`inline-flex rounded-full px-2.5 py-1 text-xs font-semibold ${preferenceTone[status]}`}>{preferences[status]}</span>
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
  const details = [entry.source && sources[entry.source], entry.recordedBy, entry.at && formatMailTime(entry.at)].filter(Boolean)
  return <div>
    <PreferenceBadge status={entry.status} />
    {details.length > 0 && <p className="mt-1 text-slate-600">{details.join(' · ')}</p>}
    {entry.evidence && <p className="mt-1 whitespace-pre-wrap break-words text-slate-700">{entry.evidence}</p>}
  </div>
}

export function EmailPreferencePanel({ data, path, canManage, changed }: {
  data: EmailPreferences | null; path: string; canManage: boolean; changed: () => void
}) {
  const [editing, setEditing] = useState<SaveStatus | null>(null)
  const [notice, setNotice] = useState('')
  if (!data) return null
  return <div className="space-y-3 text-sm">
    {notice && <p role="status" className="text-sm font-medium text-emerald-800">{notice}</p>}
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
  </div>
}

export function ContactEmailPreferences({ contact, revision, onChanged }: {
  contact: Recipient; revision: number; onChanged: () => void
}) {
  const path = `/api/admin/new-admin/crm/${contact.kind}/${contact.id}/communications`
  const { data, loading, error } = useRead<EmailPreferences>(path, revision)
  if (loading) return <Loading label="Loading preferences…" />
  if (error) return <ErrorNotice message={error} onRetry={onChanged} />
  if (!data?.preference || !sameEmail(contact.email, data.email)) return <ErrorNotice message="The saved address has changed. Refresh this conversation." onRetry={onChanged} />
  return <EmailPreferencePanel data={data} path={path} canManage changed={onChanged} />
}
