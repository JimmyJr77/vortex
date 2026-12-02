import { useState, type FormEvent } from 'react'
import { Bar, CartesianGrid, ComposedChart, Legend, Line, ResponsiveContainer, Symbols, Tooltip, XAxis, YAxis } from 'recharts'
import { useRead } from './api'
import { ErrorNotice, Loading } from './shared'

const SERIES = [
  { key: 'inquiries', label: 'Inquiries', color: '#0072B2', symbol: 'circle' },
  { key: 'freeTrials', label: 'Free trials', color: '#B45309', symbol: 'triangle' },
  { key: 'dropIns', label: 'Non-member drop-ins', color: '#A21CAF', symbol: 'square' },
  { key: 'directSignups', label: 'Direct sign-ups', color: '#111827', symbol: 'diamond' },
  { key: 'conversions', label: 'Conversions', color: '#005A32', symbol: 'cross' },
  { key: 'totalLeads', label: 'Total leads', color: '#6D28D9', symbol: 'star' },
  { key: 'conversionRate', label: 'Conversion rate', color: '#DC2626', symbol: 'wye' },
] as const
type Series = typeof SERIES[number]
type Measure = typeof SERIES[number]['key']
type Counts = Record<Exclude<Measure, 'totalLeads' | 'conversionRate'>, number> & {
  totalLeads?: number; convertedLeads?: number; conversionRate?: number | null
}
interface ConversionTrend {
  start: string; end: string; today: string; timezone: string; interval: string; totals: Counts
  buckets: (Counts & { key: string; start: string; end: string })[]
}
const VIEWS = ['Timeline', 'Bar graph', 'Table'] as const
const dayLabel = (value: string) => new Date(`${value}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
const seriesValue = (counts: Counts, key: Measure) => {
  const value = counts[key]
  if (value == null) return key === 'conversionRate' && counts.totalLeads === 0 ? '—' : 'Unavailable'
  return key === 'conversionRate' ? `${value.toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%` : value.toLocaleString()
}
const dashed = (key: Measure) => key === 'conversionRate' ? '6 4' : undefined

function SeriesSwatch({ series }: { series: Series }) {
  return <svg aria-hidden="true" width={40} height={18} className="shrink-0">
    <line x1={1} y1={9} x2={39} y2={9} stroke={series.color} strokeWidth={2.5} strokeDasharray={dashed(series.key)} />
    <Symbols cx={20} cy={9} type={series.symbol} size={48} fill={series.color} stroke="white" strokeWidth={1} />
  </svg>
}

function SeriesPoint({ cx, cy, index, series, every = 1, lastIndex }: {
  cx?: number; cy?: number; index?: number; series: Series; every?: number; lastIndex?: number
}) {
  if (cx == null || cy == null || (index != null && index !== lastIndex && index % every !== 0)) return null
  return <Symbols cx={cx} cy={cy} type={series.symbol} size={48} fill={series.color} stroke="white" strokeWidth={1} />
}

function SeriesLegend({ series }: { series: Series[] }) {
  return <div className="flex flex-wrap justify-center gap-x-4 gap-y-2 text-xs text-slate-700">
    {series.map(item => <span key={item.key} className="inline-flex items-center gap-1.5"><SeriesSwatch series={item} />{item.label}</span>)}
  </div>
}

export default function LeadConversionDashboard({ revision }: { revision: number }) {
  const [retry, setRetry] = useState(0)
  const [range, setRange] = useState({ start: '', end: '', interval: 'month' })
  const [view, setView] = useState<typeof VIEWS[number]>('Timeline')
  const [selected, setSelected] = useState<Measure[]>(SERIES.map(series => series.key))
  const params = new URLSearchParams({ interval: range.interval })
  if (range.start) params.set('start', range.start)
  if (range.end) params.set('end', range.end)
  const result = useRead<ConversionTrend>(`/api/admin/new-admin/lead-conversion-trend?${params}`, revision + retry)
  const data = result.data
  const totalLeads = data?.totals.totalLeads
  const visible = SERIES.filter(series => selected.includes(series.key))
  function applyDates(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const fields = new FormData(event.currentTarget)
    setRange({ start: String(fields.get('start')), end: String(fields.get('end')), interval: String(fields.get('interval')) })
  }
  return <section aria-label="Leads & conversions" className="mb-8 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-6">
    <div className="flex flex-wrap items-start justify-between gap-4">
      <div><p className="text-xs font-bold uppercase tracking-widest text-red-700">Lead activity & membership growth</p><h2 className="mt-1 text-2xl font-bold">Leads &amp; conversions</h2>
        <p className="mt-2 max-w-3xl text-sm text-slate-600">Track unique family leads and conversions credited to when each family first reached out.</p></div>
      <div role="group" aria-label="Lead conversion view" className="flex flex-wrap rounded-xl bg-slate-100 p-1">
        {VIEWS.map(option => <button key={option} type="button" aria-pressed={view === option} onClick={() => setView(option)}
          className={`rounded-lg px-3 py-2 text-sm font-semibold focus-visible:outline-red-600 ${view === option ? 'bg-white shadow-sm' : 'text-slate-600'}`}>{option}</button>)}
      </div>
    </div>
    {result.loading ? <Loading label="Loading lead and conversion history…" /> : null}
    <ErrorNotice message={result.error} onRetry={() => setRetry(value => value + 1)} />
    {(data || range.start) ? <form key={`${data?.start ?? range.start}:${data?.end ?? range.end}:${range.interval}`} onSubmit={applyDates} className="mt-5 flex flex-wrap items-end gap-3" aria-label="Lead conversion dates">
      <label className="text-sm font-semibold">From<input name="start" type="date" required max={data?.today} defaultValue={data?.start ?? range.start} className="mt-1 block rounded-lg border border-slate-300 px-3 py-2" /></label>
      <label className="text-sm font-semibold">Through<input name="end" type="date" required max={data?.today} defaultValue={data?.end ?? range.end} className="mt-1 block rounded-lg border border-slate-300 px-3 py-2" /></label>
      <label className="text-sm font-semibold">Group by<select aria-label="Group by" name="interval" defaultValue={range.interval} className="mt-1 block rounded-lg border border-slate-300 bg-white px-3 py-2"><option value="day">Day</option><option value="week">Week</option><option value="month">Month</option></select></label>
      <button type="submit" className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white">Apply dates</button>
      <button type="button" onClick={() => setRange({ start: '', end: '', interval: 'month' })} className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-semibold">Last 12 months</button>
    </form> : null}
    {data ? <>
      <p className="mt-3 text-xs text-slate-500">{dayLabel(data.start)} – {dayLabel(data.end)} · {data.timezone} · Weeks start Monday</p>
      <div className="mt-5 grid grid-cols-2 gap-3 xl:grid-cols-4">
        {SERIES.filter(series => series.key !== 'conversionRate').map(series => <div key={series.key} className="rounded-xl border border-slate-200 p-4"><p className="text-sm text-slate-600">{series.label}</p><p className="mt-1 text-3xl font-bold tabular-nums" style={{ color: series.color }}>{seriesValue(data.totals, series.key)}</p>{series.key === 'directSignups' ? <p className="mt-1 text-xs text-slate-500">No prior inquiry, trial or drop-in · Included in conversions</p> : series.key === 'totalLeads' ? <p className="mt-1 text-xs text-slate-500">Each family counted once</p> : series.key === 'inquiries' ? <p className="mt-1 text-xs text-slate-500">Includes trial-only and drop-in-only leads</p> : null}</div>)}
        <div role="group" aria-label="Conversion rate" className="rounded-xl border border-slate-200 p-4">
          <p className="text-sm text-slate-600">Conversion rate</p>
          <p className="mt-1 text-3xl font-bold tabular-nums text-emerald-700">{seriesValue(data.totals, 'conversionRate')}</p>
          <p className="mt-1 text-xs text-slate-500">{totalLeads == null || data.totals.convertedLeads == null ? 'Lead conversion totals are unavailable.' : `${data.totals.convertedLeads.toLocaleString()} converted leads ÷ ${totalLeads.toLocaleString()} total leads`}</p>
          <p className="mt-1 text-xs text-slate-500">Leads first recorded in this range who signed up by {dayLabel(data.today)}</p>
          {totalLeads === 0 ? <p className="mt-1 text-xs text-slate-500">No new leads in this range.</p> : null}
        </div>
      </div>
      <p className="mt-4 text-xs text-slate-600">Total leads combines inquiries, free trials, non-member drop-ins and direct sign-ups. Each family counts once. Conversions are credited to the first lead date, with sign-ups counted through {dayLabel(data.today)}.</p>
      <fieldset className="mt-5"><legend className="mb-2 text-sm font-semibold">Show on chart or table</legend><div className="flex flex-wrap gap-x-5 gap-y-3">
        {SERIES.map(series => <label key={series.key} className="flex items-center gap-2 text-sm"><input type="checkbox" checked={selected.includes(series.key)} onChange={event => setSelected(current => event.target.checked ? [...current, series.key] : current.filter(key => key !== series.key))} className="h-4 w-4 accent-red-700" /><SeriesSwatch series={series} /><span className="text-slate-700">{series.label}</span></label>)}
      </div></fieldset>
      {view !== 'Table' && visible.length ? <p className="mt-3 text-xs text-slate-500">{visible.some(series => series.key !== 'conversionRate') ? 'Left axis: families (count).' : ''}{selected.includes('conversionRate') ? ' Right axis: conversion rate (0–100%).' : ''}</p> : null}
      {!visible.length ? <p className="py-12 text-center text-sm text-slate-500">Select at least one series to display.</p> : view === 'Table' ? <div className="mt-5 overflow-x-auto"><table className="w-full whitespace-nowrap text-left text-sm">
        <caption className="sr-only">Lead activity and conversions credited to the first lead period</caption>
        <thead className="border-b text-xs text-slate-500"><tr><th scope="col" className="px-3 py-3">Period</th>{visible.map(series => <th scope="col" className="px-3 py-3 text-right" key={series.key}>{series.label}</th>)}</tr></thead>
        <tbody className="divide-y divide-slate-100">{data.buckets.map(row => <tr key={row.key}><th scope="row" className="px-3 py-3 font-semibold">{dayLabel(row.start)}{row.end !== row.start ? ` – ${dayLabel(row.end)}` : ''}</th>{visible.map(series => <td key={series.key} className="px-3 py-3 text-right tabular-nums">{seriesValue(row, series.key)}</td>)}</tr>)}</tbody>
        <tfoot className="border-t font-bold"><tr><th scope="row" className="px-3 py-3">Total</th>{visible.map(series => <td key={series.key} className="px-3 py-3 text-right">{seriesValue(data.totals, series.key)}</td>)}</tr></tfoot>
      </table></div> : <div className="mt-5 h-80 w-full" role="img" aria-label={`${view} of lead activity and conversions. Exact values are available in Table view.`}>
        <ResponsiveContainer width="100%" height={320} minWidth={0}><ComposedChart data={data.buckets} accessibilityLayer margin={{ top: 12, right: 12, left: 0, bottom: 8 }}>
          <CartesianGrid vertical={false} stroke="#e2e8f0" /><XAxis dataKey="start" tickFormatter={dayLabel} tick={{ fontSize: 11 }} minTickGap={30} />
          {visible.some(series => series.key !== 'conversionRate') ? <YAxis yAxisId="count" allowDecimals={false} width={32} /> : null}
          {selected.includes('conversionRate') ? <YAxis yAxisId="rate" orientation="right" domain={[0, 100]} tickFormatter={value => `${value}%`} width={48} tick={{ fill: '#DC2626', fontSize: 11 }} /> : null}
          <Tooltip formatter={(value, name) => [name === 'Conversion rate' ? `${Number(value).toFixed(1)}%` : Number(value).toLocaleString(), name]}
            labelFormatter={(_, payload) => { const row = payload?.[0]?.payload as ConversionTrend['buckets'][number] | undefined; return row ? `${dayLabel(row.start)} – ${dayLabel(row.end)}` : '' }} /><Legend content={<SeriesLegend series={visible} />} />
          {visible.map(series => view === 'Bar graph' && series.key !== 'conversionRate' ? <Bar key={series.key} yAxisId="count" dataKey={series.key} name={series.label} fill={series.color} radius={[3, 3, 0, 0]} maxBarSize={28} isAnimationActive={false} />
            : <Line key={series.key} yAxisId={series.key === 'conversionRate' ? 'rate' : 'count'} dataKey={series.key} name={series.label} stroke={series.color} strokeWidth={series.key === 'conversions' || series.key === 'conversionRate' ? 3 : 2.5} strokeDasharray={dashed(series.key)} connectNulls={false}
              dot={<SeriesPoint series={series} every={Math.max(1, Math.ceil(data.buckets.length / 24))} lastIndex={data.buckets.length - 1} />} activeDot={<SeriesPoint series={series} />} isAnimationActive={false} />)}
        </ComposedChart></ResponsiveContainer>
      </div>}
      {Object.values(data.totals).every(value => value == null || value === 0) ? <p className="mt-4 text-sm text-slate-500">No recorded lead or conversion activity in this date range.</p> : null}
      <details className="mt-5 border-t border-slate-100 pt-4 text-xs leading-relaxed text-slate-600"><summary className="cursor-pointer font-semibold">How these numbers are counted</summary>
        <ul className="mt-3 list-disc space-y-2 pl-5"><li>Conversions count each family’s first recorded annual membership purchase once and credit it to the family’s first inquiry, trial request or drop-in request. A November inquiry followed by a December sign-up counts as a November conversion. Renewals and additional siblings do not add conversions; a direct sign-up uses the purchase date as its first lead date.</li>
          <li>Inquiries count each family once at its first inquiry, trial request or drop-in request before signing up. An inquiry followed by a trial or drop-in remains one inquiry; a booking request without an inquiry also supplies one inquiry, including requests later canceled or left pending.</li>
          <li>Free trials and non-member drop-ins show each family’s first confirmed or attended booking of that type, on the date booked. Cancelled and pending bookings are excluded. Non-member status is checked for the class date. These breakdowns can overlap; they are not added together to calculate total leads.</li>
          <li>Direct sign-ups count families whose first annual membership purchase happened before any recorded inquiry, trial request or drop-in booking from that family. This checks all recorded history, including canceled or pending requests and contacts before the selected date range. Contact after the purchase does not change a direct sign-up. Direct sign-ups are included in conversions.</li>
          <li>Total leads count each family on its first recorded inquiry, booking request or annual purchase, including direct sign-ups. Family links and email addresses associated with just one family combine repeat contacts and bookings. Unlinked contacts with the same email count once; contacts without a family or email remain separate.</li>
          <li>Conversion rate is converted leads ÷ total leads, from 0% to 100%. Each day, week or month follows the families first recorded in that period and counts how many purchased their first annual membership as of today, including sign-ups after the selected Through date. An inquiry → trial → sign-up is one lead and one converted lead (100%). No leads means no rate.</li>
          <li>The From and Through dates select when families first became leads. Later sign-ups update the original lead period’s conversions and conversion rate. The total rate uses all converted leads ÷ all leads, rather than averaging period percentages.</li>
          <li>Dates use the facility’s timezone. Only recorded history and verified family links are used; missing historical records can limit attribution.</li></ul>
      </details>
    </> : null}
  </section>
}
