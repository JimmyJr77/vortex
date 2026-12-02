import { useState } from 'react'
import { request, useRead } from '../api'
import { amount } from './format'
import { button } from '../shared'

interface Account {
  id: number
  name: string
}
interface Result {
  accountId: number
  name: string
  status: string
  reason?: string
  token?: string
  amount?: number
  lastAttempt?: string
  lastFailure?: string
  scheduledDate?: string
  balance?: {
    openingCredit: number
    arrears: number
    currentDue: number
    credit: number
    lines: Array<{
      id: number
      description: string
      billed: number
      adjustment: number
      paid: number
      householdFunds: number
      appliedCredit: number
      remaining: number
    }>
  }
}
export default function MonthlyCollection({ timezone }: { timezone: string }) {
  const [open, setOpen] = useState(false)
  const accounts = useRead<Account[]>(open ? '/api/admin/customer-billing/collection-households' : null)
  const [month, setMonth] = useState(() =>
    new Intl.DateTimeFormat('sv-SE', { timeZone: timezone }).format(new Date()).slice(0, 7),
  )
  const [ids, setIds] = useState<number[]>([])
  const [reason, setReason] = useState('')
  const [rows, setRows] = useState<Result[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const eligible = rows.filter((row) => row.status === 'Eligible' && row.token)
  async function run(action: 'preview' | 'collect' | 'hold' | 'release') {
    setBusy(true)
    setError('')
    const selections =
      action === 'collect'
        ? eligible.map(({ accountId, token }) => ({ accountId, token }))
        : ids.map((accountId) => ({ accountId }))
    try {
      setRows(
        await request<Result[]>('/api/admin/customer-billing/monthly-collection', {
          method: 'POST',
          body: JSON.stringify({ action, month, selections, reason }),
        }),
      )
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Collection review unavailable.')
      setRows([])
    } finally {
      setBusy(false)
    }
  }
  return (
    <details
      className="rounded-xl border bg-white p-4"
      open={open}
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      <summary className="cursor-pointer font-semibold">Monthly collection</summary>
      <fieldset disabled={busy} className="mt-4 space-y-3">
        <label className="block">
          Service month{' '}
          <input
            type="month"
            value={month}
            onChange={(e) => {
              setMonth(e.target.value)
              setRows([])
            }}
          />
        </label>
        <label className="block">
          Households{' '}
          <select
            multiple
            className="block w-full rounded border p-2"
            value={ids.map(String)}
            onChange={(e) => {
              setIds(Array.from(e.target.selectedOptions, (o) => Number(o.value)))
              setRows([])
            }}
          >
            {accounts.data?.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name} (#{a.id})
              </option>
            ))}
          </select>
        </label>
        <button className={button} disabled={!ids.length || !month} onClick={() => void run('preview')}>
          Preview selected households
        </button>
        <details>
          <summary>Manage collection holds</summary>
          <label className="block">
            Reason{' '}
            <input
              className="rounded border p-1"
              maxLength={500}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </label>
          {(['hold', 'release'] as const).map((a) => (
            <button
              key={a}
              className={button}
              disabled={!ids.length || !reason.trim() || !month}
              onClick={() => void run(a)}
            >
              {a === 'hold' ? 'Hold selected households' : 'Release selected holds'}
            </button>
          ))}
        </details>
        {(error || accounts.error) && <p role="alert">{error || accounts.error}</p>}
        {busy && <p role="status">Checking selected households…</p>}
        <ul>
          {rows.map((row) => (
            <li key={row.accountId} className="border-t py-2">
              <strong>{row.name}</strong> · {row.status}
              {row.amount != null && ' · ' + amount(row.amount)}
              {row.reason && <p>{row.reason}</p>}
              {row.lastFailure && <p>{row.lastFailure}</p>}
              {row.scheduledDate && <p>Scheduled collection day {row.scheduledDate}</p>}
              {row.lastAttempt && <p>Last attempt {new Date(row.lastAttempt).toLocaleDateString()}</p>}
              {row.balance && (
                <details>
                  <summary>Balance details</summary>
                  <p>
                    Opening credit {amount(row.balance.openingCredit)} · Prior arrears{' '}
                    {amount(row.balance.arrears)} · Current due {amount(row.balance.currentDue)} · Credit
                    remaining {amount(row.balance.credit)}
                  </p>
                  {row.balance.lines.map((l) => (
                    <p key={l.id}>
                      {l.description} · Billed {amount(l.billed)} · Adjustments {amount(l.adjustment)} ·
                      Payments {amount(l.paid)} · Applied household funds{' '}
                      {amount(l.householdFunds + l.appliedCredit)} · Remaining {amount(l.remaining)}
                    </p>
                  ))}
                </details>
              )}
            </li>
          ))}
        </ul>
        {eligible.length > 0 && (
          <button className={button} onClick={() => void run('collect')}>
            Collect {amount(eligible.reduce((n, r) => n + (r.amount ?? 0), 0))} from {eligible.length}{' '}
            eligible household(s)
          </button>
        )}
      </fieldset>
    </details>
  )
}
