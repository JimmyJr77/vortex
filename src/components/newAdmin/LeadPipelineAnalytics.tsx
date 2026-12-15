import { useState } from 'react'
import { Empty } from './shared'
import type { Breakdown, PipelineMetrics } from './leadPipelineTypes'

const numberFormat = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 })
const percentFormat = new Intl.NumberFormat('en-US', { style: 'percent', maximumFractionDigits: 1 })
const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })
const breakdowns = { bySource: 'Acquisition source', byProgram: 'Program', byAge: 'Age group', byLoss: 'Loss reason', byStaff: 'Staff activity' }
type GroupKey = keyof typeof breakdowns
const ratio = (count: number, total: number) => total ? percentFormat.format(count / total) : '—'
const duration = (number: number | null, unit: string) => number == null ? '—' : numberFormat.format(number) + ' ' + unit

function BreakdownTable({ rows, group }: { rows: Breakdown; group: GroupKey }) {
  const staff = group === 'byStaff'
  const losses = group === 'byLoss'
  if (!rows.length) return <Empty>No records available for this breakdown.</Empty>
  return <div className="overflow-x-auto">
    <table className="w-full text-right text-sm tabular-nums" aria-label={breakdowns[group]}>
      <thead className="bg-slate-50 text-xs text-slate-600"><tr>
        <th scope="col" className="p-3 text-left">{breakdowns[group]}</th>
        <th scope="col" className="p-3">{staff ? 'Assigned' : losses ? 'Losses' : 'Families'}</th>
        {!losses && <><th scope="col" className="p-3">{staff ? 'Completed' : 'Converted'}</th><th scope="col" className="p-3">Rate</th></>}
      </tr></thead>
      <tbody className="divide-y divide-slate-100">{rows.map(item => <tr key={item.name}>
        <th scope="row" className="p-3 text-left font-medium [overflow-wrap:anywhere]">{item.name || 'Unspecified'}</th>
        <td className="p-3">{item.count.toLocaleString()}</td>
        {!losses && <><td className="p-3">{item.converted.toLocaleString()}</td><td className="p-3">{ratio(item.converted, item.count)}</td></>}
      </tr>)}</tbody>
    </table>
  </div>
}

export default function LeadAnalytics({ metrics, showRevenue }: { metrics: PipelineMetrics; showRevenue: boolean }) {
  const [group, setGroup] = useState<GroupKey>('bySource')
  const rates: [string, number, number][] = [
    ['Lead to enrollment', metrics.leadConversions, metrics.prospectFamilies],
    ['Inquiry to trial', metrics.inquiryToTrial, metrics.inquiries],
    ['Trial attendance', metrics.trialsAttended, metrics.trialsBooked],
    ['Attended trial to enrollment', metrics.trialConversions, metrics.trialsAttended],
  ]
  const facts: [string, number | string][] = [
    ['Total families', metrics.families], ['Confirmed enrollments by family', metrics.converted],
    ['Direct enrollments', metrics.direct], ['Reactivated families', metrics.reactivated],
    ['Incomplete signups', metrics.signupIncomplete], ['Overdue tasks', metrics.overdue],
    ['Average first response', duration(metrics.firstResponseHours, 'hours')],
    ['Average time to enrollment', duration(metrics.daysToConversion, 'days')],
  ]
  if (showRevenue && metrics.revenue != null) facts.push(['Net payments from converted families', money.format(metrics.revenue)])
  return <section aria-label="Lead analytics" className="space-y-5">
    <div>
      <h3 className="text-lg font-semibold">Family conversion · All time</h3>
      <p className="text-sm text-slate-600">Counts use each family’s enrollment history. Direct enrollments are tracked separately from lead conversion.</p>
    </div>
    <div className="grid gap-4 xl:grid-cols-2">
      <dl className="space-y-4 rounded-xl border bg-white p-5">
        {rates.map(([name, count, total]) => <div key={name}>
          <div className="flex flex-wrap items-baseline justify-between gap-1 text-sm">
            <dt className="font-medium">{name}</dt>
            <dd className="flex items-baseline gap-3 tabular-nums"><span className="text-xs text-slate-600">{count} of {total}</span>
              <strong className="text-lg">{ratio(count, total)}</strong></dd>
          </div>
          <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-slate-100" aria-hidden="true">
            <div className="h-full rounded-full bg-emerald-700" style={{ width: total ? Math.min(100, count * 100 / total) + '%' : 0 }} />
          </div>
        </div>)}
      </dl>
      <dl className="grid grid-cols-2 gap-4 rounded-xl border bg-white p-5 sm:grid-cols-3">
        {facts.map(([title, value]) => <div key={title} className="min-w-0">
          <dt className="text-xs text-slate-600">{title}</dt><dd className="mt-1 text-lg font-semibold tabular-nums [overflow-wrap:anywhere]">{value.toLocaleString()}</dd>
        </div>)}
      </dl>
    </div>
    <div className="rounded-xl border bg-white">
      <div className="lead-queues mx-4 pt-1" role="group" aria-label="Breakdown">
        {(Object.keys(breakdowns) as GroupKey[]).map(key => <button key={key} type="button" aria-pressed={key === group} onClick={() => setGroup(key)}>{breakdowns[key]}</button>)}
      </div>
      <BreakdownTable rows={metrics[group]} group={group} />
    </div>
  </section>
}
