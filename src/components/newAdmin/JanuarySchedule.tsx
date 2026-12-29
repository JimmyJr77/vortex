import { useState } from 'react'
import { request, useRead } from './api'
import { button, cell, Dialog, ErrorNotice, input, Loading, primary } from './shared'

type Time = { day: number; start: string; end: string; title: string }
type Slot = Time & {
  form: number | string; code: string; section?: number; sectionLimit?: number; capacity: number; remaining: number; reserved: number; fit: boolean
}
type Placement = Time & {
  member: number; family: number | null; name: string; age: number | null; status: string
  id: number; form: number; groupId: number; slotId: number; since: string
  program: string; reason: string; blocked: Record<string, string>; manual?: string
  ageOverrideCodes?: string[]; overrideAge?: boolean
}
type Visit = Pick<Time, 'start' | 'end' | 'title'> & {
  id: number; member: number | null; name: string; date: string
  trial: boolean; swapped: boolean; exception: boolean; fit: boolean
}
type Review = { applied: boolean; appliedAt?: string; oneTime?: Visit[]; waiting: Placement[]; placed?: Placement[]; total: number; schedule: Slot[] }
type Props = { revision: number; onMember: (id: number) => void; canMove: boolean }

const path = '/api/admin/new-admin/january-schedule'
const clock = (time: string) => {
  const [hour, minute] = time.split(':')
  return `${Number(hour) % 12 || 12}:${minute} ${Number(hour) < 12 ? 'am' : 'pm'}`
}
const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const times = (row: Pick<Time, 'start' | 'end'>) => row.start && row.end ? `${clock(row.start)} – ${clock(row.end)}` : 'Time unavailable'
const when = (row: Time) => days[row.day] + ' ' + times(row)
const title = (slot: Slot) => (slot.fit ? 'Fit & Flip · ' : '') + slot.title
const sectionLabel = (slot: Slot) => slot.section ? ' · Section ' + slot.section + ' of ' + slot.sectionLimit : ''
const spaces = (slot: Slot) => slot.remaining ? `${slot.remaining} of ${slot.capacity} spots left` : 'Full · 0 of ' + slot.capacity + ' left'
const source = (row: Placement) => row.title + (row.form === 9 ? ' (Beginner)' : row.form === 22 ? ' (Intermediate)' : '')

const easternDate = (value: string) => new Date(value).toLocaleDateString('en-US', {
  timeZone: 'America/New_York', weekday: 'short', month: 'short', day: 'numeric', year: 'numeric',
})

function OneTimeEnrollments({ visits, onMember }: { visits: Visit[]; onMember: Props['onMember'] }) {
  const exceptions = visits.filter(v => v.exception).length
  return <section aria-label="One-time enrollments" className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-amber-950">
    <h3 className="text-lg font-bold">One-time enrollments · {visits.length}</h3>
    <p className="mt-1 text-sm">Confirmed trials and drop-ins from today onward, separate from weekly placements. {exceptions} outside the weekly schedule.</p>
    <ul className="mt-3 divide-y divide-amber-200">
      {visits.map(v => <li key={v.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
        <div>{v.member != null
          ? <button className="font-bold underline" type="button" onClick={() => onMember(v.member!)}>{v.name}</button>
          : <strong>{v.name}</strong>} · {v.trial ? 'Free trial' : 'Drop-in'} #{v.id}
          <p>{v.fit ? 'Fit & Flip · ' : ''}{v.title}</p>
        </div>
        <div><p className="font-semibold">{easternDate(v.date + 'T12:00:00Z')} · {times(v)} ET</p>
          {v.swapped && <span className="mr-2 font-semibold">Class swap</span>}
          {v.exception && <strong className="inline-block rounded bg-amber-200 px-2 py-0.5">Outside weekly schedule</strong>}
        </div>
      </li>)}
    </ul>
  </section>
}

function Picker({ row, review, busy, close, save }: {
  row: Placement; review: Review; busy: boolean; close: () => void; save: (slot: Slot, overrideAge: boolean) => void
}) {
  const [overrideAge, setOverrideAge] = useState(false)
  const needsOverride = (s: Slot) => row.ageOverrideCodes?.includes(s.code) === true
  const options = review.schedule.filter(s => s.remaining > 0 && row.manual !== s.code && (!row.blocked[s.code] || needsOverride(s)))
  const classes = Array.from(new Map(review.schedule.map(s => [s.form, s])).values())
  const eligible = options.filter(s => !needsOverride(s))
  const sameProgram = (s: Slot) => s.fit === [30,31].includes(row.form)
  const initial = eligible.find(s => s.form === row.form) ?? eligible.find(sameProgram)
    ?? options.find(s => s.form === row.form) ?? options.find(sameProgram) ?? eligible[0] ?? options[0]
  const [form, setForm] = useState(String(initial?.form ?? classes[0]?.form))
  const [code, setCode] = useState('')
  const slots = review.schedule.filter(s => String(s.form) === form).sort((a,b) => a.day-b.day || a.start.localeCompare(b.start))
  const restricted = slots.find(needsOverride)
  const available = (s: Slot) => options.includes(s) && (!needsOverride(s) || overrideAge)
  const chosen = slots.find(s => s.code === code && available(s))
  return <Dialog title="Choose a January class" onClose={() => { if (!busy) close() }}>
    <p className="text-lg font-bold">{row.name} · Age {row.age ?? 'unknown'}</p>
    <p className="mb-4 text-sm text-slate-600">Original enrollment #{row.id} · {row.program} · {source(row)} · {when(row)}</p>
    <label className="block text-sm font-semibold">January class
      <select className={input} value={form} disabled={busy} onChange={e => { setForm(e.target.value); setCode(''); setOverrideAge(false) }}>
        {classes.map(s => {
          const times = options.filter(slot => slot.form === s.form)
          const count = times.length
          const requiresOverride = times.some(needsOverride)
          return <option value={s.form} key={s.form}>{title(s)} · {count} {count === 1 ? 'time' : 'times'} {requiresOverride ? 'with age override' : 'available'}</option>
        })}
      </select>
    </label>
    {restricted && <div className="mt-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">
      <p>{row.name} · Age {row.age} as of January 1. This class is for {row.blocked[restricted.code].toLowerCase()}.</p>
      <label className="mt-2 flex cursor-pointer items-center gap-2 font-semibold">
        <input type="checkbox" checked={overrideAge} disabled={busy} onChange={e => {
          setOverrideAge(e.target.checked)
          setCode('')
        }} />
        Override age restriction for this placement only
      </label>
    </div>}
    <fieldset disabled={busy} className="my-4">
      <legend className="mb-2 text-sm font-semibold">Weekly time · Eastern</legend>
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {slots.map(s => <label key={s.code} className={`flex items-center gap-3 rounded-xl border p-3 text-sm ${!available(s) ? 'bg-slate-50 text-slate-500' : s.code === code ? 'cursor-pointer border-vortex-red bg-red-50' : 'cursor-pointer hover:border-slate-500'}`}>
          <input type="radio" name="january-time" value={s.code} disabled={!available(s)} checked={code === s.code} onChange={() => setCode(s.code)} />
          <span><strong className="block">{when(s)}{sectionLabel(s)}</strong>
            <span className={available(s) ? 'font-semibold text-emerald-800' : ''}>{spaces(s)}</span>
            {s.code === row.manual ? ' · Saved' : !available(s) && s.remaining > 0 && row.blocked[s.code] ? ' · ' + row.blocked[s.code] : null}
          </span>
        </label>)}
      </div>
    </fieldset>
    {!options.length && <p role="status">No eligible times are available. Check the athlete’s birthdate and other enrollments.</p>}
    {chosen && <p className="mb-2 font-semibold">{row.name} → {title(chosen)} · {when(chosen)}{sectionLabel(chosen)}</p>}
    <p className="text-sm text-slate-600">{review.applied ? 'This moves the weekly enrollment immediately.' : 'This saves a January 1 placement. December stays unchanged.'} No family notification will be sent.</p>
    <div className="mt-4 flex flex-wrap justify-end gap-2">
      <button className={button} onClick={close} disabled={busy}>Cancel</button>
      <button className={primary} disabled={!chosen || busy} onClick={() => chosen && save(chosen, overrideAge && needsOverride(chosen))}>
        {busy ? 'Saving…' : review.applied ? 'Move enrollment' : 'Save January placement'}
      </button>
    </div>
  </Dialog>
}

export default function JanuarySchedule({ revision, onMember, canMove }: Props) {
  const [version, setVersion] = useState(0)
  const [editing, setEditing] = useState<Placement | null>(null)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [failure, setFailure] = useState('')
  const { data, error, loading } = useRead<Review | null>(path, revision + version, true)
  const refresh = () => setVersion(n => n + 1)
  if (loading && !data) return <Loading label="Loading January placements…" />
  if (error) return <ErrorNotice message={error} onRetry={refresh} />
  if (!data) return <p>No January schedule is pending.</p>
  const people = new Map<number, Placement[]>()
  for (const row of data.waiting) {
    const slots = people.get(row.member) ?? []
    slots.push(row)
    people.set(row.member, slots)
  }
  const families = new Set(data.waiting.map(row => row.family).filter(Boolean))
  const edit = (row: Placement) => { setEditing(row); setNotice(''); setFailure('') }
  const save = async (slot: Slot, overrideAge: boolean) => {
    if (!editing || busy) return
    const { id, member, groupId, slotId, manual } = editing
    setBusy(true)
    try {
      await request(path + '/' + id + '/move', { method: 'POST', headers: { 'Content-Type':'application/json' },
        body: JSON.stringify({ member, groupId, slotId, previous:manual, code:slot.code, applied:data.applied, overrideAge:overrideAge || undefined }) })
      setNotice(editing.name + (data.applied ? ' moved to ' : ' saved for January · ') + title(slot) + ' · ' + when(slot) + sectionLabel(slot) + (overrideAge ? ' · Age override' : ''))
    } catch (e) {
      setFailure(e instanceof Error ? e.message : 'Unable to move this enrollment.')
    } finally {
      setBusy(false)
      setEditing(null)
      refresh()
    }
  }
  return <section aria-label="January Orphan schedule" className="space-y-4">
    <div>
      <p className="text-xs font-bold tracking-widest text-red-700">{data.applied ? 'ACTIVE · JANUARY SCHEDULE' : 'PREVIEW · JANUARY 1, 2027'}{data.appliedAt && ' · Since ' + easternDate(data.appliedAt)}</p>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-2xl font-bold">January Orphan schedule</h2>
        <button className={button} disabled={loading || busy} onClick={refresh}>{loading ? 'Refreshing…' : 'Refresh availability'}</button>
      </div>
      <p className="my-2 font-semibold">{data.waiting.length} weekly spots · {people.size} athletes · {families.size} families</p>
      <p className="text-sm text-slate-600">These athletes need a new time. The schedule change preserves their enrollment and billing status. Ages are as of January 1. All times are Eastern.</p>
    </div>
    {notice && <p role="status" className="rounded-lg bg-emerald-50 p-3 font-semibold text-emerald-900">{notice}</p>}
    <ErrorNotice message={failure} />
    <details><summary className="cursor-pointer font-semibold">January weekly schedule · {data.schedule.length} times</summary>
      <p className="my-2 text-sm">Open seats account for assigned athletes, registration holds and the busiest booked trial or drop-in date. At 3 PM on weekdays and 9:30 AM on Saturdays, confirmed bookings open the next section when four seats fill. Each day has up to three Dirt Devils sections and two Little Twisters sections.</p>
      <div className="overflow-x-auto"><table className="w-full text-sm"><thead><tr>{['Class', 'Day', 'Time', 'Availability'].map(label => <th key={label} className={cell}>{label}</th>)}</tr></thead>
        <tbody>{data.schedule.map(s => <tr key={s.code} className="border-t"><td className={cell}>{title(s)}</td><td className={cell}>{days[s.day]}</td><td className={cell}>{times(s)}{sectionLabel(s)}</td><td className={cell}>{spaces(s)}</td></tr>)}</tbody>
      </table></div>
    </details>
    {!!data.placed?.length && <details><summary className="cursor-pointer font-semibold">Saved January placements · {data.placed.length}</summary>
      {data.placed.map(row => {
        const target = data.schedule.find(s => s.code === row.manual)
        return <div key={row.id} className="flex flex-wrap items-center justify-between gap-3 border-b py-3 text-sm">
          <div><strong>{row.name} · #{row.id}</strong> · {source(row)} · {when(row)}
            {target && <p className="font-semibold text-emerald-800">→ {title(target)} · {when(target)}{row.overrideAge && ' · Age override'}</p>}</div>
          {canMove && <button className={button} disabled={loading || busy} onClick={() => edit(row)}>Change placement</button>}
        </div>
      })}
    </details>}
    {data.oneTime && <OneTimeEnrollments visits={data.oneTime} onMember={onMember} />}
    <h3 className="text-lg font-bold">Weekly placements needed · {people.size} athletes</h3>
    {!people.size && <p>All weekly spots have a time.</p>}
    {[...people.values()].sort(([a],[b]) => a.name.localeCompare(b.name)).map(rows => {
      const athlete = rows[0]
      return <article key={athlete.member} className="rounded-xl border border-slate-200 bg-white p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-bold"><button type="button" className="text-vortex-red underline" onClick={() => onMember(athlete.member)}>{athlete.name}</button> · Age {athlete.age ?? 'unknown'}</h3>
          <strong>{rows.length} weekly {rows.length === 1 ? 'spot' : 'spots'}</strong>
        </div>
        <p className="text-sm text-slate-600">Member #{athlete.member} · Family #{athlete.family ?? '—'}</p>
        {rows.sort((a,b) => a.day-b.day).map(row => <div key={row.id} className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 pt-3 text-sm">
          <div>
            <p className="font-semibold">{row.program} · {source(row)} · {when(row)}</p>
            <p>{row.reason}</p>
            <p className="text-slate-600">Enrollment #{row.id} · {row.status} since {row.since} · Form #{row.form} · Group #{row.groupId} · Slot #{row.slotId}</p>
          </div>
          {canMove && <button className={primary} disabled={loading || busy || !data.schedule[0]?.code} onClick={() => edit(row)}>Choose January class</button>}
        </div>)}
      </article>
    })}
    {editing && <Picker row={editing} review={data} busy={busy} close={() => setEditing(null)} save={save} />}
  </section>
}
