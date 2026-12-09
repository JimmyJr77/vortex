import { Suspense, useState, type KeyboardEvent } from 'react'
import { lazyWithRetry } from '../../utils/chunkLoadRecovery'
import type { BillingTarget } from './api'
import { Loading } from './shared'

const Leads = lazyWithRetry(() => import('./LeadConversionDashboard'))
const Enrollment = lazyWithRetry(() => import('./EnrollmentDashboard'))
const Billing = lazyWithRetry(() => import('./BillingDashboard'))
const TABS = [
  { id: 'leads', label: 'Leads & conversions' },
  { id: 'enrollment', label: 'Enrollment & retention' },
  { id: 'billing', label: 'Billing & revenue' },
] as const
type Tab = typeof TABS[number]['id']

export default function Dashboard({ revision, canViewBilling, onBilling }: {
  revision: number; canViewBilling: boolean; onBilling: (target: BillingTarget) => void
}) {
  const [selected, setSelected] = useState<Tab>('leads')
  const tabs = TABS.filter(tab => tab.id !== 'billing' || canViewBilling)
  const active = tabs.some(tab => tab.id === selected) ? selected : 'leads'
  function moveTab(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1
      : event.key === 'ArrowRight' ? (index + 1) % tabs.length
        : event.key === 'ArrowLeft' ? (index - 1 + tabs.length) % tabs.length : null
    if (next == null) return
    event.preventDefault()
    // Manual activation lets keyboard users browse tabs without starting reports.
    document.getElementById(`dashboard-tab-${tabs[next].id}`)?.focus()
  }
  return <>
    <div role="tablist" aria-label="Dashboard reports" className="mb-6 flex flex-wrap gap-2 border-b border-slate-200 pb-3">
      {tabs.map((tab, index) => <button key={tab.id} id={`dashboard-tab-${tab.id}`} type="button" role="tab"
        aria-selected={active === tab.id} aria-controls={`dashboard-panel-${tab.id}`} tabIndex={active === tab.id ? 0 : -1}
        onClick={() => setSelected(tab.id)} onKeyDown={event => moveTab(event, index)}
        className={`rounded-xl px-4 py-3 text-sm font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-600 ${active === tab.id ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'}`}>
        {tab.label}
      </button>)}
    </div>
    {tabs.map(tab => <div key={tab.id} id={`dashboard-panel-${tab.id}`} role="tabpanel" aria-labelledby={`dashboard-tab-${tab.id}`}
      hidden={active !== tab.id} tabIndex={0}>
      {active === tab.id ? <Suspense fallback={<Loading label={`Loading ${tab.label.toLowerCase()}…`} />}>
        {tab.id === 'leads' ? <Leads revision={revision} /> : tab.id === 'enrollment' ? <Enrollment revision={revision} />
          : <Billing revision={revision} onBilling={onBilling} />}
      </Suspense> : null}
    </div>)}
  </>
}
