import { useState } from 'react'
import { formatDateShort } from '../../utils/dateUtils'
import { request, useRead } from './api'
import { button, ErrorNotice, Loading, Pager } from './shared'
import { lifecycleLabels } from './crmLifecycle'
const eventLabels: Record<string, string> = {
  ...lifecycleLabels,
  account_created: 'Account created',
  trial_cancelled: 'Trial canceled',
}
type LifecycleEvent = {
  id: string
  type: string
  occurredAt: string | null
  memberId: number | null
  memberName: string | null
  label: string
  bookingId?: number | null
  classDate?: string | null
  canMarkAttended?: boolean
  recordedAt?: string | null
}

export type LifecycleHistory = {
  lifecycleEvents: LifecycleEvent[]
  lifecycleTotal: number
  lifecyclePageSize: number
  lifecyclePage: number
  lifecycleTimeZone?: string
}

function eventDate(value: string | null, timeZone: string) {
  if (!value) return 'Date unavailable'
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return formatDateShort(value) || 'Date unavailable'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return 'Date unavailable'
  return new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short', timeZone }).format(date)
}

export function CRMLifecycleTimeline({ recordPath, initial, revision, canMarkAttendance = false, onChanged, timeZone = 'America/New_York' }: {
  recordPath: string; initial: Partial<LifecycleHistory>; revision: number; canMarkAttendance?: boolean; onChanged?: () => void; timeZone?: string
}) {
  const [page, setPage] = useState(1)
  const [retry, setRetry] = useState(0)
  const [saving, setSaving] = useState<number | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const history = useRead<LifecycleHistory>(page > 1 ? `${recordPath}?lifecyclePage=${page}` : null, revision + retry)
  const data = page === 1 ? initial : history.data
  const events = data?.lifecycleEvents ?? []
  const total = initial.lifecycleTotal ?? 0
  const totalPages = Math.ceil(total / (initial.lifecyclePageSize || 25))
  const markAttendance = async (bookingId: number) => {
    setSaving(bookingId)
    setProblem(null)
    try {
      await request(`/api/admin/new-admin/crm/trials/${bookingId}/attendance`, { method: 'PATCH' })
      setPage(1)
      onChanged?.()
    } catch (error) {
      setProblem(error instanceof Error ? error.message : 'Could not record trial attendance.')
    } finally {
      setSaving(null)
    }
  }

  return <section aria-label="Lifecycle history" className="overflow-hidden rounded-xl border border-slate-200">
    <h3 className="px-4 pt-4 font-semibold text-slate-950">Lifecycle history</h3>
    <ErrorNotice message={history.error} onRetry={() => setRetry(value => value + 1)} />
    <ErrorNotice message={problem} />
    {history.loading ? <Loading label="Loading lifecycle history…" /> : null}
    {events.length ? <ol className="divide-y divide-slate-100 px-4 py-2">
      {events.map(event => <li key={event.id} className="flex flex-wrap justify-between gap-x-4 gap-y-1 py-3 text-sm">
        <div>
          <p className="font-semibold text-slate-950">{eventLabels[event.type] ?? event.type.replaceAll('_', ' ')}</p>
          <p className="text-slate-600">{[event.memberName, event.label].filter(Boolean).join(' · ')}</p>
          {event.type === 'trial_booked' && event.classDate ? <p className="text-xs text-slate-600">Class date {eventDate(event.classDate, timeZone)}</p> : null}
        </div>
        <div className="flex flex-wrap items-center gap-2 text-slate-600">
          <time dateTime={event.occurredAt ?? undefined}>{eventDate(event.occurredAt, timeZone)}</time>
          {event.recordedAt && event.type === 'trial_attended' ? <span className="text-xs">Recorded {eventDate(event.recordedAt, timeZone)}</span> : null}
          {canMarkAttendance && event.canMarkAttended && event.bookingId ? <button type="button" className={button}
            disabled={saving != null} onClick={() => void markAttendance(event.bookingId!)}>
            {saving === event.bookingId ? 'Recording…' : 'Mark attended'}
          </button> : null}
        </div>
      </li>)}
    </ol> : data ? <p className="p-4 text-sm text-slate-600">No lifecycle events recorded.</p> : null}
    {totalPages > 1 ? <Pager data={{ page, total, totalPages }} onPage={setPage} /> : null}
  </section>
}
