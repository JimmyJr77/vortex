import { useState, type FormEvent } from 'react'
import { Bar, CartesianGrid, ComposedChart, Legend, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { useRead, type BillingTarget } from './api'
import BillingDashboard from './BillingDashboard'
import EnrollmentPopulation, { MetricCard } from './EnrollmentPopulation'
import AcquisitionPanel from './AcquisitionPanel'
import LeadConversionDashboard from './LeadConversionDashboard'
import { monthName, number, type EnrollmentTrendData, type QuarterSummary } from './enrollmentTypes'
export type { EnrollmentTrendData } from './enrollmentTypes'
import { ErrorNotice, Loading } from './shared'

const VIEWS = ['Timeline', 'Bar graph', 'Table'] as const
const rate = (value: number | null | undefined) => value == null ? 'Unavailable' : `${value.toFixed(1)}%`

export default function EnrollmentDashboard({ revision, canViewBilling, onBilling }: { revision: number; canViewBilling: boolean; onBilling: (target: BillingTarget) => void }) {
  const [retry, setRetry] = useState(0)
  const result = useRead<EnrollmentTrendData>('/api/admin/new-admin/enrollment-trend', revision + retry)
  return <><LeadConversionDashboard revision={revision} /><section aria-label="Enrollment & Loss Data">
    <div className="mb-5"><p className="text-xs font-bold uppercase tracking-widest text-red-700">Family growth & retention</p><h2 className="mt-1 text-2xl font-bold">Enrollment &amp; Loss Data</h2><p className="mt-2 text-sm text-slate-600">Family growth, student enrollment, retention and marketing value.</p></div>
    {result.loading ? <Loading label="Loading family enrollment history…" /> : null}
    <ErrorNotice message={result.error} onRetry={() => setRetry(value => value + 1)} />
    {result.data ? <EnrollmentContent initialData={result.data} revision={revision} /> : null}
  </section>
    {canViewBilling ? <BillingDashboard revision={revision} onBilling={onBilling} /> : null}
  </>
}

function EnrollmentContent({ initialData, revision }: {initialData: EnrollmentTrendData; revision: number}) {
  const [data, setData] = useState(initialData)
  const [population, setPopulation] = useState<'Families' | 'Students'>('Families')
  return <>
    <EnrollmentTrend data={data} population={population} setPopulation={setPopulation} revision={revision} />
    {data.current ? <EnrollmentPopulation current={data.current} asOf={data.asOf} students={population === 'Students'} /> : null}
    {data.current && data.permissions ? <AcquisitionPanel data={data} onRefresh={setData} /> : null}
  </>
}

const quarterName = (key: string) => `CY ${key.slice(0, 4)} Q${Math.ceil(Number(key.slice(5)) / 3)}`
function QuarterlyCards({ quarters, title, noun }: { quarters: QuarterSummary[]; title: string; noun: string }) {
  return <div className="mb-5 space-y-4">
    {(['New enrollments', 'Cancellations', 'Loss rate'] as const).map(metric => {
      const additions = metric === 'New enrollments'
      const loss = metric === 'Loss rate'
      const heading = additions ? `New ${noun}` : `${title} ${loss ? 'loss rate' : 'cancellations'}`
      return <section key={metric} aria-label={heading}>
        <h3 className="mb-2 font-semibold">{heading}</h3>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
          {quarters.map((quarter, index) => {
            const total = index === 4
            const current = index === 3
            const label = total ? 'Previous 4 full quarters' : `${quarterName(quarter.start)}${current ? ' to date' : ''}`
            const averageLossRate = quarter.averageLossRate !== undefined ? quarter.averageLossRate : quarter.twelveMonthLossRate
            const average = additions ? quarter.averageNewFamilies : quarter.averageCancellations
            const recorded = loss ? quarter.lossRateMonths ?? quarter.twelveMonthRateMonths ?? 0 : additions ? quarter.newFamilyMonths : quarter.cancellationMonths
            return <MetricCard key={label} label={label} value={loss ? rate(averageLossRate) : number(additions ? quarter.newFamilies : quarter.cancellations)}
              color={loss ? 'text-red-700' : additions ? 'text-blue-700' : 'text-amber-700'} detail={<>
                <p>{loss ? 'Avg monthly loss rate' : `Monthly avg: ${number(average, 1)}`}</p>
                {total && <p>{quarterName(quarter.start)} – {quarterName(quarter.end)}</p>}
                {recorded < quarter.monthCount && <p>{recorded} of {quarter.monthCount} months with recorded data</p>}
                {current && <p>Includes the current month to date</p>}
              </>} />
          })}
        </div>
      </section>
    })}
  </div>
}

function EnrollmentTrend({ data, population, setPopulation, revision }: {
  data: EnrollmentTrendData
  population: 'Families' | 'Students'
  setPopulation: (population: 'Families' | 'Students') => void
  revision: number
}) {
  const [view, setView] = useState<typeof VIEWS[number]>('Timeline')
  const [mode, setMode] = useState<'Total' | 'Delta'>('Delta')
  const [range, setRange] = useState<{ start: string; end: string } | null>(null)
  const [dateError, setDateError] = useState<string | null>(null)
  const [retry, setRetry] = useState(0)
  const selected = useRead<EnrollmentTrendData>(range ? `/api/admin/new-admin/enrollment-trend?${new URLSearchParams(range)}` : null, revision + retry)
  const trend = range ? selected.data : data
  const start = range?.start ?? `${data.year}-01`
  const end = range?.end ?? data.asOf.slice(0, 7)
  const period = `${monthName(start)} – ${monthName(end)}`
  const multipleYears = start.slice(0, 4) !== end.slice(0, 4)
  function applyDates(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const fields = new FormData(event.currentTarget)
    const next = { start: String(fields.get('start')), end: String(fields.get('end')) }
    if (next.start > next.end) {
      setDateError('The start month must be on or before the end month.')
      return
    }
    setDateError(null)
    setRange(next)
  }
  const total = mode === 'Total'
  const students = population === 'Students'
  const noun = students ? 'students' : 'families'
  const title = students ? 'Student' : 'Family'
  const months = students ? (trend?.studentMonths ?? []).map(row => ({...row, totalFamilies: row.totalStudents, openingFamilies: row.openingStudents,
    newFamilies: row.newStudents, canceledFamilies: row.canceledStudents, lostFamilies: row.lostStudents})) : trend?.months ?? []
  const monthLabel = (row: { key: string; label: string }) => multipleYears ? monthName(row.key) : row.label
  const recorded = months.flatMap((row, index) => row.totalFamilies == null ? [] : [{ index, value: row.totalFamilies }])
  const first = recorded[0], last = recorded.at(-1)
  const averageGrowth = first && last && last.index > first.index ? (last.value - first.value) / (last.index - first.index) : null
  const totalMonths = months.map((row, index) => ({ ...row,
    growthTrend: averageGrowth != null && first && last && index >= first.index && index <= last.index
      ? first.value + averageGrowth * (index - first.index) : null,
  }))
  const hasData = total ? recorded.length > 0 : months.some(row => row.newFamilies != null)
  const latest = months.at(-1)
  const quarters = students ? data.studentQuarters : data.quarters
  return <>
    {quarters?.length ? <QuarterlyCards quarters={quarters} title={title} noun={noun} /> : null}
    <div role="group" aria-label={`${title} enrollment trend`} className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div><h3 className="font-bold">{title} enrollment trend · {multipleYears ? `${start.slice(0, 4)}–${end.slice(0, 4)}` : start.slice(0, 4)}</h3><p className="mt-1 text-sm text-slate-500">{period} · As of {data.asOf}{latest?.partial ? ' · Current month is partial' : ''}</p></div>
        <div className="flex flex-wrap gap-2">
        <div role="group" aria-label="Enrollment measure" className="flex rounded-xl bg-slate-100 p-1">
          {(['Total', 'Delta'] as const).map(option => <button key={option} type="button" aria-pressed={mode === option} onClick={() => setMode(option)} className={`rounded-lg px-3 py-2 text-sm font-semibold focus-visible:outline-red-600 ${mode === option ? 'bg-white shadow-sm' : 'text-slate-600'}`}>{option}</button>)}
        </div>
        {data.studentMonths ? <div role="group" aria-label="Enrollment population" className="flex rounded-xl bg-slate-100 p-1">
          {(['Families', 'Students'] as const).map(option => <button key={option} type="button" aria-pressed={population === option} onClick={() => setPopulation(option)} className={`rounded-lg px-3 py-2 text-sm font-semibold focus-visible:outline-red-600 ${population === option ? 'bg-white shadow-sm' : 'text-slate-600'}`}>{option}</button>)}
        </div> : null}
        <div role="group" aria-label="Enrollment trend view" className="flex rounded-xl bg-slate-100 p-1">
          {VIEWS.map(option => <button key={option} type="button" aria-pressed={view === option} onClick={() => setView(option)}
            className={`rounded-lg px-3 py-2 text-sm font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-600 ${view === option ? 'bg-white text-slate-950 shadow-sm' : 'text-slate-600 hover:text-slate-950'}`}>{option}</button>)}
        </div>
        </div>
      </div>
      <form key={`${start}:${end}`} onSubmit={applyDates} aria-label="Enrollment trend dates" className="mt-5 flex flex-wrap items-end gap-3">
        <label className="min-w-0 text-sm font-semibold">From month<input name="start" type="month" required max={data.asOf.slice(0, 7)} defaultValue={start} className="mt-1 block min-w-0 max-w-full rounded-lg border border-slate-300 px-3 py-2" /></label>
        <label className="min-w-0 text-sm font-semibold">Through month<input name="end" type="month" required max={data.asOf.slice(0, 7)} defaultValue={end} className="mt-1 block min-w-0 max-w-full rounded-lg border border-slate-300 px-3 py-2" /></label>
        <button type="submit" className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white">Apply dates</button>
        <button type="button" onClick={event => { event.currentTarget.form?.reset(); setRange(null); setDateError(null) }} className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-semibold">Year to date</button>
      </form>
      <p className="mt-2 text-xs text-slate-500">Monthly totals and activity for the selected range. Choose up to 10 years.</p>
      <ErrorNotice message={dateError} />
      {range && selected.loading ? <Loading label="Loading selected enrollment history…" /> : null}
      <ErrorNotice message={range ? selected.error : null} onRetry={() => setRetry(value => value + 1)} />
      {total ? <div className="mt-5 grid gap-3 sm:grid-cols-2">
        <MetricCard label={`Total current ${noun}`} value={number(students ? data.current?.students : data.current?.families)} color="text-blue-700" detail={`Unique currently enrolled ${noun}, including paused enrollments · As of ${data.asOf}`} />
        <MetricCard label="Average monthly growth" value={averageGrowth == null ? 'Unavailable' : `${averageGrowth > 0 ? '+' : ''}${number(averageGrowth, 1)}`} color="text-emerald-700" detail={`${noun} per month · Change from first to latest recorded total ÷ elapsed months${latest?.partial ? ' · Includes the current partial month' : ''}`} />
      </div> : null}
      {!trend ? null : !hasData ? <p className="py-12 text-center text-sm text-slate-500">{range ? 'No enrollment history is available for this date range.' : 'No enrollment history is available for this year.'}</p> : view === 'Table' ? <div className="mt-5 overflow-x-auto">
        {total ? <table className="w-full whitespace-nowrap text-left text-sm">
          <caption className="sr-only">Monthly total {noun} and average growth trend for {period}.</caption>
          <thead className="border-b border-slate-200 text-xs text-slate-500"><tr>{['Month', `Total ${noun}`, 'Average growth trend'].map(label => <th scope="col" key={label} className="px-3 py-3 font-semibold">{label}</th>)}</tr></thead>
          <tbody className="divide-y divide-slate-100">{totalMonths.map(row => <tr key={row.key}>
            <th scope="row" className="px-3 py-3 font-semibold">{monthLabel(row)}{row.partial ? ' (partial)' : ''}</th>
            <td className="px-3 py-3 font-semibold text-blue-700">{number(row.totalFamilies)}</td>
            <td className="px-3 py-3 text-emerald-700">{number(row.growthTrend, 1)}</td>
          </tr>)}</tbody>
        </table> :
        <table className="w-full whitespace-nowrap text-left text-sm">
          <caption className="sr-only">Monthly {noun} enrollment and loss rate for {period}. Cancellations include new {noun} who leave in the same month; loss rate uses only the starting cohort.</caption>
          <thead className="border-b border-slate-200 text-xs text-slate-500"><tr>{['Month', `Starting ${noun}`, `New ${noun}`, 'Cancellations', `Starting ${noun} lost`, 'Loss rate'].map(label => <th scope="col" key={label} className="px-3 py-3 font-semibold">{label}</th>)}</tr></thead>
          <tbody className="divide-y divide-slate-100">{months.map(row => <tr key={row.key}>
            <th scope="row" className="px-3 py-3 font-semibold">{monthLabel(row)}{row.partial ? ' (partial)' : ''}</th>
            <td className="px-3 py-3 text-slate-600">{row.openingFamilies ?? 'Unavailable'}</td>
            <td className="px-3 py-3 font-semibold text-blue-700">{row.newFamilies ?? 'Unavailable'}</td>
            <td className="px-3 py-3 font-semibold text-amber-700">{row.canceledFamilies ?? 'Unavailable'}</td>
            <td className="px-3 py-3 text-slate-600">{row.lostFamilies ?? 'Unavailable'}</td>
            <td className="px-3 py-3 font-semibold text-red-700">{rate(row.lossRate)}</td>
          </tr>)}</tbody>
        </table>}
      </div> : <div className="mt-5">
        <p className="mb-3 text-xs text-slate-500">{total ? `Month-end ${noun} totals · Current month is as of ${data.asOf} · Dashed line shows average monthly growth.` : `Left axis: ${noun} (count) · Right axis: loss rate (%) · Table shows exact values.`}</p>
        <div className="h-80 w-full" role="img" aria-label={total ? `${view} of monthly total ${noun} and average monthly growth. Exact values are available in the Table view.` : `${view} of monthly new ${noun}, cancellations and ${title.toLowerCase()} loss percentage. Exact values are available in the Table view.`}>
          <ResponsiveContainer width="100%" height={320} minWidth={0}>
            <ComposedChart data={total ? totalMonths : months} margin={{ top: 12, right: 0, bottom: 8, left: 0 }} accessibilityLayer>
              <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e2e8f0" />
              <XAxis dataKey="key" tickFormatter={key => multipleYears ? monthName(key) : monthName(key).split(' ')[0]} tick={{ fontSize: 12 }} minTickGap={12} />
              <YAxis yAxisId="families" allowDecimals={false} tick={{ fontSize: 12 }} width={32} domain={[0, 'auto']} />
              {!total && <YAxis yAxisId="rate" orientation="right" tickFormatter={value => `${value}%`} domain={[0, 'auto']} tick={{ fontSize: 12, fill: '#b91c1c' }} width={48} />}
              <Tooltip formatter={(value, name) => [name === 'Loss rate' ? `${Number(value).toFixed(1)}%` : `${number(Number(value), name === 'Average growth trend' ? 1 : 0)} ${noun}`, name]}
                labelFormatter={(_, payload) => {
                  const row = payload?.[0]?.payload as EnrollmentTrendData['months'][number] | undefined
                  return row ? `${monthName(row.key)}${row.partial ? ' · Partial month' : ''}` : ''
                }} />
              <Legend wrapperStyle={{ fontSize: 12 }} />
              {total ? <>
                {view === 'Bar graph'
                  ? <Bar yAxisId="families" dataKey="totalFamilies" name={`Total ${noun}`} fill="#2563eb" radius={[4, 4, 0, 0]} maxBarSize={28} isAnimationActive={false} />
                  : <Line yAxisId="families" dataKey="totalFamilies" name={`Total ${noun}`} stroke="#2563eb" strokeWidth={2.5} dot={{ r: 3 }} connectNulls={false} isAnimationActive={false} />}
                <Line yAxisId="families" dataKey="growthTrend" name="Average growth trend" stroke="#059669" strokeDasharray="6 4" strokeWidth={2.5} dot={false} connectNulls={false} isAnimationActive={false} />
              </> : view === 'Bar graph' ? <>
                <Bar yAxisId="families" dataKey="newFamilies" name={`New ${noun}`} fill="#2563eb" radius={[4, 4, 0, 0]} maxBarSize={28} isAnimationActive={false} />
                <Bar yAxisId="families" dataKey="canceledFamilies" name="Cancellations" fill="#d97706" radius={[4, 4, 0, 0]} maxBarSize={28} isAnimationActive={false} />
              </> : <>
                <Line yAxisId="families" dataKey="newFamilies" name={`New ${noun}`} stroke="#2563eb" strokeWidth={2.5} dot={{ r: 3 }} connectNulls={false} isAnimationActive={false} />
                <Line yAxisId="families" dataKey="canceledFamilies" name="Cancellations" stroke="#d97706" strokeWidth={2.5} dot={{ r: 3 }} connectNulls={false} isAnimationActive={false} />
              </>}
              {!total && <Line yAxisId="rate" dataKey="lossRate" name="Loss rate" stroke="#dc2626" strokeDasharray="6 4" strokeWidth={3} dot={{ r: 4 }} connectNulls={false} isAnimationActive={false} />}
            </ComposedChart>
          </ResponsiveContainer>
        </div>
      </div>}
      <details className="mt-5 border-t border-slate-100 pt-4 text-xs leading-relaxed text-slate-600">
        <summary className="cursor-pointer font-semibold text-slate-700">Calculation details</summary>
        <ul className="mt-3 list-disc space-y-2 pl-5">
          {total && <>
            <li>Totals count unique enrolled {noun} at month end, or the as-of date for the current month. Returning {noun} are included; multiple classes count once. Paused enrollments remain enrolled.</li>
            <li>The average growth line joins the first and latest recorded totals. Its slope is the change in enrollment divided by elapsed calendar months. At least two recorded months are required; missing totals remain unavailable.</li>
          </>}
          {(students ? data.studentNotes ?? [] : data.notes).map(note => <li key={note}>{note}</li>)}</ul>
      </details>
    </div>
  </>
}
