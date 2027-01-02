import { useEffect, useState } from 'react'
import { ArrowLeftRight, CalendarDays, CheckCircle2, CirclePlus } from 'lucide-react'
import { getApiUrl } from '../../utils/api'
import { getEasternDateString } from '../../utils/dateUtils'
import type { MemberEnrollmentRow } from './MemberEnrollmentsPanel'

const views = [
  { id: 'current', label: 'Current Classes', icon: CalendarDays },
  { id: 'signup', label: 'Additional Sign-ups', icon: CirclePlus },
  { id: 'switch', label: 'Switch Classes', icon: ArrowLeftRight },
] as const

export type ClassView = typeof views[number]['id']

export function ClassNavigation({ view, onChange }: { view: ClassView; onChange: (view: ClassView) => void }) {
  return <nav aria-label="Class options" className="portal-section-tabs grid shrink-0 grid-cols-3 gap-1 rounded-xl border border-gray-200 bg-white p-1">
    {views.map(({ id, label, icon: Icon }) => (
      <button key={id} type="button" aria-pressed={view === id} onClick={() => onChange(id)}
        className={`flex min-w-0 flex-col items-center justify-center gap-1 rounded-lg border px-1 py-3 text-center text-sm font-semibold leading-tight focus-visible:outline-vortex-red sm:flex-row sm:gap-2 ${view === id ? 'border-red-200 bg-red-50 text-vortex-red' : 'border-transparent text-gray-700 hover:bg-gray-50'}`}>
        <Icon aria-hidden="true" className="h-5 w-5 shrink-0" />
        <span className="min-w-0 [overflow-wrap:anywhere]">{label}</span>
      </button>
    ))}
  </nav>
}

type Time = { day: number; start: string; end: string }
type Choice = Time & { slot: number; group: number; remaining: number }
type Options = {
  from: { member: number; form: number; slot: number | null; group: number } & (Time | { day: null; start: null; end: null })
  choices: Choice[]
  message?: string
}
type Props = {
  enrollments: MemberEnrollmentRow[]
  manageableMemberIds: number[]
  token: string
  onChanged: (message: string) => void
}
const weekdays = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
function clock(time: string) {
  const [hour, minute] = time.split(':')
  return `${Number(hour) % 12 || 12}:${minute} ${Number(hour) < 12 ? 'AM' : 'PM'}`
}
const label = (t: Time) => `${weekdays[t.day]} ${clock(t.start)}–${clock(t.end)}`
const athlete = (row: MemberEnrollmentRow) => [row.member_first_name, row.member_last_name].join(' ').trim()

async function api<T>(token: string, signupId: number, body?: { from: Options['from']; to: Choice }, signal?: AbortSignal): Promise<T> {
  const response = await fetch(`${getApiUrl()}/api/members/enrollments/${signupId}/switch`, {
    method: body ? 'POST' : 'GET', signal, cache: 'no-store',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: body && JSON.stringify(body),
  })
  const data = await response.json()
  if (!response.ok || !data.success || !data.data) throw new Error(data.message || 'Unable to check this enrollment.')
  return data.data
}

function currentWeekly(row: MemberEnrollmentRow) {
  const kind = row.enrollment_type ?? row.enrollmentType
  return row.status === 'confirmed' && row.source !== 'drop_in' && kind !== 'one_time' && kind !== 'drop_in'
    && (row.billing_type ?? row.billingType) !== 'one_time' && !row.cancel_effective_date
    && !row.attendance_date && !row.attendanceDate
    && (!row.offering_end_date || row.offering_end_date >= getEasternDateString())
}

export default function MemberClassSwitch({ enrollments, manageableMemberIds, token, onChanged }: Props) {
  const rows = enrollments.filter(r => currentWeekly(r) && manageableMemberIds.includes(r.member_id))
  const [selected, setSelected] = useState<number | null>(null)
  const row = rows.find(r => r.id === selected) ?? rows[0]
  const [saving, setSaving] = useState(false)
  return <section className="portal-panel space-y-5 rounded-xl border border-gray-200 bg-white p-4 md:p-6">
    <header>
      <h2 className="text-2xl font-bold text-gray-900">Switch Classes</h2>
      <p className="mt-1 text-sm text-gray-600">Choose a new weekly time for the same class and level. Your billing stays the same.</p>
    </header>
    {!row ? <p className="text-sm text-gray-700">You have no recurring classes available to switch. One-time visits and waitlist spots cannot be switched here.</p> : <>
      <label className="block text-sm font-semibold text-gray-800">Athlete and enrollment
        <select value={row.id} disabled={saving} onChange={event => setSelected(Number(event.target.value))}
          className="mt-2 block min-h-11 w-full min-w-0 max-w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm font-normal">
          {rows.map(r => <option key={r.id} value={r.id}>
            {athlete(r)} — {r.program_name} {r.class_name} — {r.slot_label || 'Unassigned'} (#{r.id})
          </option>)}
        </select>
      </label>
      <ReplacementTimes key={row.id} row={row} token={token} saving={saving} setSaving={setSaving} onChanged={onChanged} />
    </>}
  </section>
}

function ReplacementTimes({ row, token, saving, setSaving, onChanged }: Pick<Props, 'token' | 'onChanged'> & {
  row: MemberEnrollmentRow; saving: boolean; setSaving: (busy: boolean) => void
}) {
  const [options, setOptions] = useState<Options | null>(null)
  const [choice, setChoice] = useState<Choice | null>(null)
  const [error, setError] = useState('')
  const [revision, setRevision] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    api<Options>(token, row.id, undefined, controller.signal).then(result => {
      if (!controller.signal.aborted) setOptions(result)
    }).catch(err => {
      if (!controller.signal.aborted) setError(err.message || 'Could not load available times.')
    })
    return () => controller.abort()
  }, [row.id, token, revision])

  if (error) return <div role="alert" className="rounded-lg bg-amber-50 p-4 text-sm text-amber-950">
    {error} <button type="button" className="font-semibold underline" onClick={() => {
      setOptions(null); setChoice(null); setError(''); setRevision(n => n + 1)
    }}>Refresh times</button>
  </div>
  if (!options) return <p role="status">Checking available times…</p>
  const { from, choices, message } = options
  const current = from.day == null ? 'No time assigned' : label(from)
  const save = async () => {
    if (!choice || saving) return
    setSaving(true)
    try {
      const result = await api<{ to: Choice }>(token, row.id, { from, to: choice })
      onChanged(`${athlete(row)} now attends ${row.class_name} on ${label(result.to)} ET.`)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save the change.')
    } finally { setSaving(false) }
  }
  return <>
    <div className="rounded-lg bg-gray-50 p-4">
      <h3 className="font-bold text-gray-900">{athlete(row)} — {row.class_name}</h3>
      <p className="text-sm text-gray-700">{row.program_name} · {current}</p>
    </div>
    {!choices.length ? <p role="status">{message || 'No other weekly times are available for this enrollment right now.'}</p> :
      <fieldset disabled={saving}>
        <legend className="mb-3 font-semibold">Available weekly times (Eastern)</legend>
        <div className="grid gap-2 md:grid-cols-2">
          {choices.map(time => <label key={time.slot}
            className={`flex cursor-pointer items-center gap-3 rounded-lg border p-3 text-sm ${choice === time ? 'border-vortex-red bg-red-50' : 'border-gray-200 hover:border-gray-400'}`}>
            <input type="radio" name="replacement-time" className="h-4 w-4 accent-vortex-red" checked={choice === time} onChange={() => setChoice(time)} />
            <span><strong className="block">{weekdays[time.day]}</strong>{clock(time.start)}–{clock(time.end)}</span>
            <span className="ml-auto text-xs text-gray-600">{time.remaining} open</span>
          </label>)}
        </div>
      </fieldset>}
    {choice && <div className="space-y-3 border-t border-gray-200 pt-4">
      <p className="text-sm text-gray-800">Confirm <strong>{label(choice)}</strong> for {athlete(row)}. The change takes effect immediately{from.day != null ? ' and releases the old spot' : ''}.</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={saving} className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-vortex-red px-4 font-semibold text-white disabled:opacity-60" onClick={() => void save()}>
          <CheckCircle2 className="h-4 w-4" aria-hidden="true" />{saving ? 'Saving…' : from.day == null ? 'Confirm time' : 'Confirm switch'}
        </button>
        <button type="button" disabled={saving} onClick={() => setChoice(null)} className="rounded-lg border px-4">Cancel</button>
      </div>
    </div>}
  </>
}
