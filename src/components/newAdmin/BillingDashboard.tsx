import { useState } from 'react'
import { Bar, CartesianGrid, ComposedChart, Legend, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { useRead, type BillingTarget } from './api'
import { ErrorNotice, Loading, button } from './shared'
import { MetricCard } from './EnrollmentPopulation'
import { money, monthName } from './enrollmentTypes'

type Breakdown = 'class' | 'gender' | 'age'
interface RevenueMonth {
  key: string; partial: boolean; receiptsCents: number; refundsCents: number; netCents: number
  breakdowns: Record<Breakdown, Record<string, number>>
}
interface RevenueForecast {
  key: string; expectedCents: number; monthlyTuitionCents: number; excludedCents: number
  enrollmentCount: number; unscheduledEnrollmentCount: number
  breakdowns: Record<Breakdown, Record<string, number>>
}
interface RevenueQuarter { start: string; end: string; partial: boolean; netCents: number | null }
interface AccountBalance {
  accountId: number; familyId: number; familyName: string; balanceCents: number
  overdueCents: number; currentCents: number; futureCents: number; creditCents: number
}
interface BillingData {
  asOf: string; months: RevenueMonth[]; forecast?: RevenueForecast | null; quarters?: RevenueQuarter[]; notes: string[]
  summary: { twelveMonthIncomeCents: number; averageMonthlyIncomeCents: number; threeMonthIncomeCents: number; threeMonthAverageCents: number; lastMonthIncomeCents: number; sixMonthAverageCents?: number; nineMonthAverageCents?: number }
  unpaid: AccountBalance[]; credits: AccountBalance[]
}
const VIEWS = ['Timeline', 'Bar graph', 'Table'] as const
const COLORS = ['#2563eb', '#059669', '#d97706', '#9333ea', '#dc2626', '#0891b2', '#4f46e5', '#be185d']
const panel = 'mt-5 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-6'

export default function BillingDashboard({ revision, onBilling }: { revision: number; onBilling: (target: BillingTarget) => void }) {
  const [retry, setRetry] = useState(0)
  const result = useRead<BillingData>('/api/admin/new-admin/billing-dashboard', revision + retry)
  return <section aria-label="Billing & Revenue" className="mt-10 border-t border-slate-200 pt-8">
    <p className="text-xs font-bold uppercase tracking-widest text-red-700">Income &amp; account balances</p>
    <h2 className="mt-1 text-2xl font-bold">Billing &amp; Revenue</h2>
    <p className="mt-2 text-sm text-slate-600">Collected income, next month’s expected revenue, outstanding bills and available account credits.</p>
    {result.loading ? <Loading label="Loading revenue and account balances…" /> : null}
    <ErrorNotice message={result.error} onRetry={() => setRetry(value => value + 1)} />
    {result.data ? <BillingContent data={result.data} onBilling={onBilling} /> : null}
  </section>
}

function BillingContent({ data, onBilling }: { data: BillingData; onBilling: (target: BillingTarget) => void }) {
  const completed = data.months.filter(row => !row.partial), summary = data.summary
  const period = `${monthName(completed[0].key)} – ${monthName(completed.at(-1)!.key)}`
  const monthOffset = (offset: number) => new Date(Date.UTC(Number(data.asOf.slice(0, 4)), Number(data.asOf.slice(5, 7)) - 1 + offset, 1)).toISOString().slice(0, 7)
  const quarterOffset = (Number(data.asOf.slice(5, 7)) - 1) % 3
  // An older API has only 13 months. Never label a truncated oldest quarter as a full total.
  const quarters = data.quarters ?? Array.from({length:5}, (_, index) => {
    const offset = -12 - quarterOffset + index * 3
    const start = monthOffset(offset), end = monthOffset(index === 4 ? 0 : offset + 2)
    const rows = data.months.filter(row => row.key >= start && row.key <= end)
    return { start, end, partial: index === 4,
      netCents: rows.length === (index === 4 ? quarterOffset + 1 : 3) ? rows.reduce((sum, row) => sum + row.netCents, 0) : null }
  })
  const average = (count: number) => completed.slice(-count).reduce((sum, row) => sum + row.netCents, 0) / count
  return <>
    <p className="mt-5 text-sm text-slate-500">Net collected revenue · Payments minus refunds · Current periods shown to date</p>
    <RevenueCards title="Quarterly revenue" cards={quarters.map(row => ({
      label: `CY ${row.start.slice(0, 4)} Q${Math.ceil(Number(row.start.slice(5, 7)) / 3)}${row.partial ? ' to date' : ''}`,
      value: row.netCents, detail: `${monthName(row.start)} – ${monthName(row.end)}${row.partial ? ` · As of ${data.asOf}` : ''}`,
    }))} />
    <RevenueCards title="Monthly revenue" cards={data.months.slice(-5).map(row => ({
      label: `${monthName(row.key)}${row.partial ? ' to date' : ''}`, value: row.netCents,
      detail: row.partial ? `Month to date · As of ${data.asOf}` : 'Completed month',
    }))} />
    <RevenueCards title="Revenue averages & total" cards={[
      ...[
        {count:3,value:summary.threeMonthAverageCents}, {count:6,value:summary.sixMonthAverageCents ?? average(6)},
        {count:9,value:summary.nineMonthAverageCents ?? average(9)}, {count:12,value:summary.averageMonthlyIncomeCents},
      ].map(({count, value}) => ({label:`${count}-month average revenue`,value,
        detail:`${monthName(completed.at(-count)!.key)} – ${monthName(completed.at(-1)!.key)} · Net revenue ÷ ${count} completed months`})),
      {label:'Total revenue previous 12 months',value:summary.twelveMonthIncomeCents,detail:period},
    ]} />
    <RevenueTrend months={data.months} forecast={data.forecast} />
    <AccountBalances data={data} onBilling={onBilling} />
    <details className="mt-5 text-xs leading-relaxed text-slate-600"><summary className="cursor-pointer font-semibold">Revenue and balance calculation details</summary>
      <ul className="mt-3 list-disc space-y-2 pl-5">{data.notes.map(note => <li key={note}>{note}</li>)}</ul>
    </details>
  </>
}

function RevenueCards({ title, cards }: {title: string; cards: Array<{label: string; value: number | null; detail: string}>}) {
  return <section aria-label={title} className="mt-5">
    <h3 className="mb-2 font-semibold">{title}</h3>
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
      {cards.map(card => <MetricCard key={card.label} label={card.label} value={money(card.value)} detail={card.detail} />)}
    </div>
  </section>
}

function RevenueTrend({ months, forecast }: { months: RevenueMonth[]; forecast?: RevenueForecast | null }) {
  const [view, setView] = useState<typeof VIEWS[number]>('Timeline')
  const [group, setGroup] = useState<'all' | Breakdown>('all')
  const [segment, setSegment] = useState('')
  const rows = [...months.map(row => ({ ...row, forecast: false })), ...(forecast ? [{
    key: forecast.key, partial: false, forecast: true, netCents: forecast.expectedCents, receiptsCents: 0, refundsCents: 0, breakdowns: forecast.breakdowns,
  }] : [])]
  const labels = group === 'all' ? [] : [...new Set(rows.flatMap(row => Object.keys(row.breakdowns[group])))]
    .filter(label => !['Unassigned', 'Unspecified', 'Other / unspecified'].includes(label))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
  const series = group === 'all' ? ['All revenue'] : segment && labels.includes(segment) ? [segment] : labels
  const value = (row: RevenueMonth, label: string) => group === 'all' ? row.netCents : row.breakdowns[group][label] ?? 0
  return <div role="group" aria-label="Revenue trend" className={panel}>
    <div className="flex flex-wrap items-start justify-between gap-4">
      <div><h3 className="font-bold">Revenue trend</h3><p className="mt-1 text-sm text-slate-500">Previous 12 months, this month to date{forecast ? ', and next month expected' : ''}</p></div>
      <div role="group" aria-label="Revenue trend view" className="flex rounded-xl bg-slate-100 p-1">
        {VIEWS.map(option => <button key={option} type="button" aria-pressed={view === option} onClick={() => setView(option)} className={`rounded-lg px-3 py-2 text-sm font-semibold focus-visible:outline-red-600 ${view === option ? 'bg-white shadow-sm' : 'text-slate-600'}`}>{option}</button>)}
      </div>
    </div>
    <div className="mt-4 flex flex-wrap gap-3">
      <label className="text-sm font-medium">View revenue<select aria-label="Revenue breakdown" value={group} onChange={event => { setGroup(event.target.value as typeof group); setSegment('') }} className="ml-2 rounded-lg border border-slate-300 bg-white px-3 py-2">
        <option value="all">All</option><option value="class">By class</option><option value="gender">By gender</option><option value="age">By age</option>
      </select></label>
      {group !== 'all' ? <label className="text-sm font-medium">Show<select aria-label="Revenue segment" value={segment} onChange={event => setSegment(event.target.value)} className="ml-2 max-w-full rounded-lg border border-slate-300 bg-white px-3 py-2">
        <option value="">All {group === 'class' ? 'classes' : group === 'gender' ? 'genders' : 'ages'}</option>{labels.map(label => <option key={label} value={label}>{label}</option>)}
      </select></label> : null}
    </div>
    {forecast ? <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50 p-4">
      <p className="text-sm font-semibold text-amber-900">{monthName(forecast.key)} expected revenue{group !== 'all' ? ` · ${segment || `By ${group}`}` : ''}</p>
      <p className="mt-1 text-2xl font-bold text-amber-950">{money(series.reduce((total, label) => total + value(rows.at(-1)!, label), 0))}</p>
      <p className="mt-1 text-xs leading-relaxed text-amber-900">Estimated recurring tuition after discounts, scheduled enrollment changes and canceled sessions. Canceled sessions reduce the monthly rate in proportion to scheduled sessions. Expected service revenue; collection timing may differ. Excludes annual memberships, one-time fees, drop-ins and new signups.</p>
      {forecast.unscheduledEnrollmentCount > 0 ? <p className="mt-2 text-xs text-amber-900">{forecast.unscheduledEnrollmentCount} enrollment(s) have no dated schedule; full monthly tuition is assumed.</p> : null}
    </div> : <p role="status" className="mt-4 text-sm text-slate-500">Next month’s revenue estimate is currently unavailable.</p>}
    {!series.length ? <p className="py-12 text-center text-sm text-slate-500">No revenue has a recorded {group} for this period.</p> : view === 'Table' ? <div className="mt-5 overflow-x-auto"><table className="w-full whitespace-nowrap text-left text-sm">
      <caption className="sr-only">Monthly revenue {group === 'all' ? 'totals' : `by ${group}`}</caption>
      <thead className="border-b text-xs text-slate-500"><tr><th scope="col" className="p-3">Month</th>{group === 'all' ? <><th scope="col" className="p-3">Payments</th><th scope="col" className="p-3">Refunds</th></> : null}{series.map(label => <th scope="col" key={label} className="p-3">{label}</th>)}</tr></thead>
      <tbody className="divide-y divide-slate-100">{rows.map(row => <tr key={row.key} className={row.forecast ? 'bg-amber-50' : undefined}><th scope="row" className="p-3">{monthName(row.key)}{row.forecast ? ' (expected)' : row.partial ? ' (month to date)' : ''}</th>
        {group === 'all' ? <><td className="p-3">{row.forecast ? '—' : money(row.receiptsCents)}</td><td className="p-3">{row.forecast ? '—' : money(row.refundsCents)}</td></> : null}
        {series.map(label => <td key={label} className="p-3 font-semibold">{money(value(row, label))}</td>)}</tr>)}</tbody>
    </table></div> : <div className="mt-5 h-96" role="img" aria-label={`${view} of monthly revenue ${group === 'all' ? 'for all accounts' : `by ${group}`}${forecast ? ', including next month’s estimate' : ''}. Exact values are available in Table view.`}>
      <ResponsiveContainer width="100%" height={384} minWidth={0}><ComposedChart data={rows} stackOffset="sign" margin={{ top: 12, right: 8, bottom: 8, left: 0 }} accessibilityLayer>
        <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e2e8f0" />
        <XAxis dataKey="key" tickFormatter={key => `${monthName(key)}${key === forecast?.key ? ' *' : ''}`} minTickGap={25} tick={{ fontSize: 11 }} />
        <YAxis tickFormatter={cents => `$${Number(cents) / 100}`} width={80} tick={{ fontSize: 11 }} />
        <Tooltip formatter={(cents, label) => [money(Number(cents)), label]} labelFormatter={key => `${monthName(String(key))}${key === forecast?.key ? ' (expected)' : ''}`} />
        <Legend wrapperStyle={{ fontSize: 12, maxHeight: 72, overflowY: 'auto' }} />
        {series.map((label, index) => view === 'Bar graph'
          ? <Bar key={label} dataKey={row => row.forecast ? null : value(row as RevenueMonth, label)} name={label} stackId="revenue" fill={COLORS[index % COLORS.length]} maxBarSize={36} isAnimationActive={false} />
          : <Line key={label} dataKey={row => row.forecast ? null : value(row as RevenueMonth, label)} name={label} stroke={COLORS[index % COLORS.length]} strokeWidth={2.5} dot={{ r: 3 }} isAnimationActive={false} />)}
        {forecast ? series.map((label, index) => view === 'Bar graph'
          ? <Bar key={`expected-${label}`} dataKey={row => row.forecast ? value(row as RevenueMonth, label) : null} name={`${label} (expected)`} stackId="revenue" fill={COLORS[index % COLORS.length]} fillOpacity={0.45} stroke={COLORS[index % COLORS.length]} strokeDasharray="4 3" maxBarSize={36} isAnimationActive={false} />
          : <Line key={`expected-${label}`} dataKey={row => row.forecast || row.key === months.at(-1)?.key ? value(row as RevenueMonth, label) : null} name={`${label} (expected)`} stroke={COLORS[index % COLORS.length]} strokeDasharray="6 4" strokeWidth={2.5} dot={{ r: 4, fill: '#fff' }} isAnimationActive={false} />) : null}
      </ComposedChart></ResponsiveContainer>
    </div>}
    <p className="mt-3 text-xs text-slate-500">Next month’s estimate uses dashed lines or outlined bars. Breakdowns show revenue with recorded class or student details. All includes the full income total. Age is measured on the transaction date, or the first of next month for estimates.</p>
  </div>
}

function AccountBalances({ data, onBilling }: { data: BillingData; onBilling: (target: BillingTarget) => void }) {
  const [period, setPeriod] = useState<'currentCents' | 'overdueCents'>('currentCents')
  const [search, setSearch] = useState('')
  const owing = data.unpaid.filter(row => row[period] > 0)
  const visible = owing.filter(row => row.familyName.toLowerCase().includes(search.trim().toLowerCase()))
  const total = owing.reduce((value, row) => value + row[period], 0)
  const accountLink = (row: AccountBalance) => <button type="button" onClick={() => onBilling({ familyId: row.familyId, memberId: null })} className="text-left font-semibold text-blue-700 underline decoration-blue-200 underline-offset-4 hover:decoration-blue-700">{row.familyName}</button>
  return <>
    <section aria-label="Unpaid accounts" className={panel}>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div><h3 className="text-lg font-bold">Who still owes</h3><p className="mt-1 text-sm text-slate-500">{owing.length} families · <span className="font-semibold text-red-700">{money(total)}</span> remaining · As of {data.asOf}</p></div>
        <div role="group" aria-label="Unpaid billing period" className="flex flex-wrap gap-2">
          <button type="button" aria-pressed={period === 'currentCents'} className={button} onClick={() => setPeriod('currentCents')}>This month</button>
          <button type="button" aria-pressed={period === 'overdueCents'} className={button} onClick={() => setPeriod('overdueCents')}>Last month +</button>
        </div>
      </div>
      <p className="mt-2 text-xs text-slate-500">{period === 'currentCents' ? `Unpaid bills for ${monthName(data.asOf.slice(0, 7))}.` : 'Unpaid bills from last month and all earlier months.'} Select a family to open its billing account.</p>
      <label className="mt-4 block text-sm font-medium">Find a family<input type="search" value={search} onChange={event => setSearch(event.target.value)} className="ml-3 max-w-full rounded-lg border border-slate-300 px-3 py-2" /></label>
      {visible.length ? <div className="mt-4 overflow-x-auto"><table className="w-full text-left text-sm"><caption className="sr-only">Families with unpaid bills {period === 'currentCents' ? 'this month' : 'last month or earlier'}</caption>
        <thead className="border-b text-xs text-slate-500"><tr><th scope="col" className="p-3">Family</th><th scope="col" className="p-3">{period === 'currentCents' ? 'This month owed' : 'Last month + owed'}</th><th scope="col" className="p-3">Total owed through this month</th></tr></thead>
        <tbody className="divide-y divide-slate-100">{visible.map(row => <tr key={row.accountId}><th scope="row" className="p-3">{accountLink(row)}</th><td className="p-3 font-semibold text-red-700">{money(row[period])}</td><td className="p-3">{money(row.overdueCents + row.currentCents)}</td></tr>)}</tbody>
      </table></div> : <p className="mt-4 rounded-lg bg-slate-50 p-4 text-sm text-slate-600">{owing.length ? 'No families match your search.' : 'No unpaid bills for this period.'}</p>}
    </section>
    <section aria-label="Account credits" className={panel}>
      <h3 className="text-lg font-bold">Account credits</h3><p className="mt-1 text-sm text-slate-500">{data.credits.length} families · <span className="font-semibold text-emerald-700">{money(data.credits.reduce((value, row) => value + row.creditCents, 0))}</span> in available credit</p>
      {data.credits.length ? <div className="mt-4 overflow-x-auto"><table className="w-full text-left text-sm"><caption className="sr-only">Families with available account credit</caption><thead className="border-b text-xs text-slate-500"><tr><th scope="col" className="p-3">Family</th><th scope="col" className="p-3">Credit balance</th></tr></thead>
        <tbody className="divide-y divide-slate-100">{data.credits.map(row => <tr key={row.accountId}><th scope="row" className="p-3">{accountLink(row)}</th><td className="p-3 font-semibold text-emerald-700">{money(row.creditCents)}</td></tr>)}</tbody>
      </table></div> : <p className="mt-4 rounded-lg bg-slate-50 p-4 text-sm text-slate-600">No accounts have an available credit balance.</p>}
    </section>
  </>
}
