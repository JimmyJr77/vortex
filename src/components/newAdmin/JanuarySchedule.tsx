import { useRead } from './api'
import { ErrorNotice, Loading, cell } from './shared'

type Time = { day: number; start: string; end: string; title: string }
type Placement = Time & {
  member: number; family: number | null; name: string; age: number | null; status: string
  id: number; form: number; groupId: number; slotId: number; since: string
  program: string; reason: string
}
type Review = { applied: boolean; waiting: Placement[]; total: number; schedule: Time[] }

const clock = (time: string) => {
  const [hour, minute] = time.split(':')
  return `${Number(hour) % 12 || 12}:${minute} ${Number(hour) < 12 ? 'am' : 'pm'}`
}
const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const times = (row: Time) => row.start && row.end ? `${clock(row.start)} – ${clock(row.end)}` : 'Time unavailable'

export default function JanuarySchedule({ revision, onMember }: { revision: number; onMember: (id: number) => void }) {
  const { data, error, loading } = useRead<Review | null>('/api/admin/new-admin/january-schedule', revision)
  if (loading) return <Loading label="Loading January placements…" />
  if (error) return <ErrorNotice message={error} />
  if (!data) return <p>No January schedule is pending.</p>
  const people = new Map<number, Placement[]>()
  for (const row of data.waiting) {
    const slots = people.get(row.member) ?? []
    slots.push(row)
    people.set(row.member, slots)
  }
  const families = new Set(data.waiting.map(row => row.family).filter(Boolean))
  return <section aria-label="January Orphan schedule" className="space-y-4">
    <div>
      <p className="text-xs font-bold tracking-widest text-red-700">{data.applied ? 'ACTIVE' : 'PREVIEW'} · JANUARY 1, 2027</p>
      <h2 className="text-2xl font-bold">January Orphan schedule</h2>
      <p className="my-2 font-semibold">{data.waiting.length} weekly spots · {people.size} athletes · {families.size} families</p>
      <p className="text-sm text-slate-600">These athletes need a new time. The schedule change preserves their enrollment and billing status. Ages are as of January 1. All times are Eastern.</p>
    </div>
    {!people.size && <p>All weekly spots have a time.</p>}
    {[...people.values()].sort(([a],[b]) => a.name.localeCompare(b.name)).map(rows => {
      const athlete = rows[0]
      return <article key={athlete.member} className="rounded-xl border border-slate-200 bg-white p-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h3 className="font-bold"><button type="button" className="text-red-700 underline" onClick={() => onMember(athlete.member)}>{athlete.name}</button> · Age {athlete.age ?? 'unknown'}</h3>
          <strong>{rows.length} weekly {rows.length === 1 ? 'spot' : 'spots'}</strong>
        </div>
        <p className="text-sm text-slate-600">Member #{athlete.member} · Family #{athlete.family ?? '—'}</p>
        {rows.sort((a,b) => a.day-b.day).map(row => <div key={row.id} className="mt-3 border-t border-slate-200 pt-3 text-sm">
          <p className="font-semibold">{row.program} · {row.title}{row.form === 9 ? ' (Beginner)' : row.form === 22 ? ' (Intermediate)' : ''} · {days[row.day]} {times(row)}</p>
          <p>{row.reason}</p>
          <p className="text-slate-600">Enrollment #{row.id} · {row.status} since {row.since} · Form #{row.form} · Group #{row.groupId} · Slot #{row.slotId}</p>
        </div>)}
      </article>
    })}
    <details><summary className="cursor-pointer font-semibold">January weekly schedule · {data.schedule.length} times</summary>
      <div className="overflow-x-auto"><table className="w-full text-left text-sm"><thead><tr>{['Class', 'Day', 'Time'].map(label => <th key={label} className={cell}>{label}</th>)}</tr></thead>
        <tbody>{data.schedule.map(row => <tr key={[row.title,row.day,row.start].join('-')}><td className={cell}>{row.title}</td><td className={cell}>{days[row.day]}</td><td className={cell}>{times(row)}</td></tr>)}</tbody>
      </table></div>
    </details>
  </section>
}
