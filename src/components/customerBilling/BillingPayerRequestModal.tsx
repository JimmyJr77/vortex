import { useEffect, useRef, useState } from 'react'
import { adminApiRequest } from '../../utils/api'
import { money } from './format'
import { requestMonthLabel, type BillingRequestCharge } from './billingPayerRequestTypes'

interface Preview {
  payerMemberId: number; payerName: string; recipientEmail: string; amountCents: number; payerRevision: number
  charges: BillingRequestCharge[]; availableAmountCents: number; selectionRevision: string
  credits?: { creditId: number; description: string; availableCents: number }[]
  availableCreditCents?: number
}
export default function BillingPayerRequestModal({ familyId, onClose, onSent, onCreditApplied }: { familyId: number; onClose: () => void; onSent: (message: string) => void; onCreditApplied?: (message: string) => void }) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const trigger = document.activeElement as HTMLElement | null
    const dialog = dialogRef.current
    dialog?.showModal()
    return () => { dialog?.close(); trigger?.focus() }
  }, [])
  const [preview, setPreview] = useState<Preview | null>(null)
  const [months, setMonths] = useState<string[]>([])
  const [classes, setClasses] = useState<string[]>([])
  const [excluded, setExcluded] = useState<number[]>([])
  const [amount, setAmount] = useState('')
  const [adminMessage, setAdminMessage] = useState('Please review the selected bills and complete your payment. Thank you!')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [creditId, setCreditId] = useState<number | null>(null)
  const [creditAmount, setCreditAmount] = useState('')
  const [creditSuccess, setCreditSuccess] = useState('')
  const [creditNeedsRefresh, setCreditNeedsRefresh] = useState(false)
  const creditAction = useRef<{ signature: string; key: string } | null>(null)
  const [requestKey] = useState(() => `payer-request-${crypto.randomUUID()}`)
  useEffect(() => {
    let active = true
    adminApiRequest(`/api/admin/customer-billing/families/${familyId}/payer-request-preview`).then(async response => {
      const body = await response.json()
      if (!response.ok) throw new Error(body.message || 'Unable to prepare billing request.')
      if (active) {
        const data: Preview = body.data
        if (!Array.isArray(data.charges)) throw new Error('Billing request options are updating. Close this window and refresh in a few minutes.')
        setPreview(data); setMonths([...new Set(data.charges.map(row => row.billingMonth))]); setClasses([...new Set(data.charges.map(row => row.classKey))])
        setAmount((data.availableAmountCents / 100).toFixed(2))
        setCreditId(data.credits?.[0]?.creditId ?? null)
      }
    }).catch(caught => { if (active) setError(caught instanceof Error ? caught.message : 'Unable to prepare billing request.') })
    return () => { active = false }
  }, [familyId])
  const matching = (preview?.charges ?? []).filter(row => months.includes(row.billingMonth) && classes.includes(row.classKey))
  const selected = matching.filter(row => !excluded.includes(row.chargeId))
  const selectedTotal = selected.reduce((sum, row) => sum + row.availableCents, 0)
  const sourceCredit = preview?.credits?.find(row => row.creditId === creditId)
  const creditMaximum = Math.min(sourceCredit?.availableCents ?? 0, selectedTotal)
  const creditCents = /^\d+(\.\d{1,2})?$/.test(creditAmount) ? Math.round(Number(creditAmount) * 100) : 0
  const validCredit = Number.isSafeInteger(creditCents) && creditCents > 0 && creditCents <= creditMaximum && !creditNeedsRefresh
  const maximum = Math.min(preview?.availableAmountCents ?? 0, selected.reduce((sum, row) => sum + row.availableCents, 0))
  const amountCents = /^\d+(\.\d{1,2})?$/.test(amount) ? Math.round(Number(amount) * 100) : 0
  const valid = selected.length > 0 && Number.isSafeInteger(amountCents) && amountCents > 0 && amountCents <= maximum && creditAmount === '' && !creditNeedsRefresh
  const updateSelection = (nextMonths: string[], nextClasses: string[], nextExcluded: number[]) => {
    setMonths(nextMonths); setClasses(nextClasses); setExcluded(nextExcluded)
    const total = (preview?.charges ?? []).filter(row => nextMonths.includes(row.billingMonth) && nextClasses.includes(row.classKey) && !nextExcluded.includes(row.chargeId)).reduce((sum, row) => sum + row.availableCents, 0)
    setAmount((Math.min(total, preview?.availableAmountCents ?? 0) / 100).toFixed(2))
  }
  const toggle = <T,>(items: T[], item: T) => items.includes(item) ? items.filter(value => value !== item) : [...items, item]
  const refreshCreditPreview = async () => {
    const response = await adminApiRequest(`/api/admin/customer-billing/families/${familyId}/payer-request-preview`)
    const body = await response.json()
    if (!response.ok) throw new Error('Close this window and refresh the account before continuing.')
    const fresh: Preview = body.data
    if (!Array.isArray(fresh.charges)) throw new Error('Billing request options are updating. Close this window and refresh in a few minutes.')
    setPreview(fresh)
    const remaining = fresh.charges.filter(row => months.includes(row.billingMonth) && classes.includes(row.classKey) && !excluded.includes(row.chargeId)).reduce((sum, row) => sum + row.availableCents, 0)
    setAmount((Math.min(remaining, fresh.availableAmountCents) / 100).toFixed(2))
    setCreditId(fresh.credits?.find(row => row.creditId === creditId)?.creditId ?? fresh.credits?.[0]?.creditId ?? null)
    setCreditAmount(''); creditAction.current = null; setCreditNeedsRefresh(false)
  }
  const applyCredit = async () => {
    if (!preview || !sourceCredit || !validCredit) return
    setBusy(true); setError(''); setCreditSuccess(''); setCreditNeedsRefresh(true)
    const input = { creditId: sourceCredit.creditId, amountCents: creditCents, selectedChargeIds: selected.map(row => row.chargeId) }
    const signature = JSON.stringify(input)
    if (creditAction.current?.signature !== signature) creditAction.current = { signature, key: `apply-credit-${crypto.randomUUID()}` }
    try {
      const response = await adminApiRequest(`/api/admin/customer-billing/families/${familyId}/apply-existing-credit`, {
        method: 'POST', headers: { 'Idempotency-Key': creditAction.current.key }, body: JSON.stringify(input),
      })
      const body = await response.json()
      if (!response.ok) throw new Error(body.message || 'Existing credit could not be applied.')
      await refreshCreditPreview()
      const message = `${money(body.data.amountCents)} existing credit applied to the selected bills.`
      setCreditSuccess(message); onCreditApplied?.(message)
    } catch (caught) { setError(caught instanceof Error ? caught.message : 'Existing credit could not be applied.') }
    finally { setBusy(false) }
  }
  const send = async () => {
    if (!preview || !valid) return
    setBusy(true); setError('')
    try {
      const response = await adminApiRequest(`/api/admin/customer-billing/families/${familyId}/payer-requests`, {
        method: 'POST', headers: { 'Idempotency-Key': requestKey }, body: JSON.stringify({
          payerMemberId: preview.payerMemberId, payerRevision: preview.payerRevision, recipientEmail: preview.recipientEmail,
          selectionRevision: preview.selectionRevision, selectedChargeIds: selected.map(row => row.chargeId), amountCents, adminMessage,
        }),
      })
      const body = await response.json()
      if (!response.ok) throw new Error(body.message || 'Billing request could not be sent.')
      onSent(`Billing setup and payment request sent to ${body.data.recipientEmail} for ${money(body.data.amountCents)}.`)
    } catch (caught) { setError(caught instanceof Error ? caught.message : 'Billing request could not be sent.') }
    finally { setBusy(false) }
  }
  return <dialog ref={dialogRef} aria-labelledby="payer-request-title" onCancel={event => { event.preventDefault(); if (!busy) onClose() }} className="max-h-[90dvh] w-[calc(100%-2rem)] max-w-3xl overflow-y-auto rounded-2xl border-0 bg-white p-6 text-gray-950 shadow-xl backdrop:bg-black/60">
    <h2 id="payer-request-title" className="text-xl font-bold">Send billing request</h2>
    {preview ? <form onSubmit={event => { event.preventDefault(); void send() }} className="mt-5 space-y-5">
      <dl className="grid gap-3 sm:grid-cols-2"><div><dt className="text-sm text-gray-500">Family payer</dt><dd className="font-semibold">{preview.payerName}</dd></div><div><dt className="text-sm text-gray-500">Email recipient</dt><dd>{preview.recipientEmail}</dd></div></dl>
      {preview.charges.length > 0 ? <>
        <fieldset disabled={busy} className="space-y-2"><legend className="font-semibold">Months to include</legend><div className="flex flex-wrap gap-3">{[...new Set(preview.charges.map(row => row.billingMonth))].sort().map(month => <label key={month} className="flex items-center gap-2 rounded-lg border px-3 py-2 text-sm"><input type="checkbox" checked={months.includes(month)} onChange={() => updateSelection(toggle(months, month), classes, [])} />{requestMonthLabel(month)}</label>)}</div></fieldset>
        <fieldset disabled={busy} className="space-y-2"><legend className="font-semibold">Classes and fees to include</legend><div className="grid gap-2 sm:grid-cols-2">{[...new Map(preview.charges.map(row => [row.classKey, row])).values()].map(row => <label key={row.classKey} className="flex items-start gap-2 rounded-lg border p-3 text-sm"><input type="checkbox" checked={classes.includes(row.classKey)} onChange={() => updateSelection(months, toggle(classes, row.classKey), [])} className="mt-1" /><span>{row.description}{row.classKey.startsWith('subscription:') ? <span className="block text-gray-500">{row.memberName}</span> : null}</span></label>)}</div></fieldset>
        <fieldset disabled={busy} className="space-y-2"><legend className="font-semibold">Selected bills</legend><div className="max-h-56 overflow-y-auto rounded-lg border">{matching.length ? matching.map(row => <label key={row.chargeId} className="flex items-start gap-3 border-b p-3 text-sm last:border-0"><input type="checkbox" checked={!excluded.includes(row.chargeId)} onChange={() => updateSelection(months, classes, toggle(excluded, row.chargeId))} className="mt-1" /><span className="min-w-0 flex-1"><strong>{row.description}</strong><span className="block text-gray-500">{row.memberName} · {requestMonthLabel(row.billingMonth)}</span>{row.creditAppliedCents ? <span className="block text-emerald-800">Credit applied: {money(row.creditAppliedCents)}</span> : null}</span><span>{money(row.availableCents)}</span></label>) : <p className="p-3 text-sm text-gray-600">Choose a month and a class or fee.</p>}</div></fieldset>
        {preview.credits ? <section aria-labelledby="existing-credit-title" className="space-y-3 rounded-xl border border-emerald-200 bg-emerald-50 p-4">
          <h3 id="existing-credit-title" className="font-semibold">Apply existing account credit</h3>
          <p className="text-sm">Available credit assigned to this account: <strong>{money(preview.availableCreditCents ?? 0)}</strong></p>
          {preview.credits.length ? <><label className="block text-sm font-semibold">Account credit<select disabled={busy} value={creditId ?? ''} onChange={event => { setCreditId(Number(event.target.value)); setCreditAmount('') }} className="mt-1 block w-full rounded-lg border bg-white px-3 py-2">{preview.credits.map(row => <option key={row.creditId} value={row.creditId}>{row.description} · {money(row.availableCents)} available</option>)}</select></label>
            <label className="block text-sm font-semibold">Credit to apply ($)<input disabled={busy} type="number" min="0.01" max={(creditMaximum / 100).toFixed(2)} step="0.01" inputMode="decimal" value={creditAmount} onChange={event => setCreditAmount(event.target.value)} className="mt-1 block w-full rounded-lg border bg-white px-3 py-2" /><span className="mt-1 block font-normal">Up to {money(creditMaximum)} for the selected bills.</span></label>
            <button type="button" disabled={busy || !validCredit} onClick={() => void applyCredit()} className="rounded-lg bg-emerald-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">Apply credit to selected bills</button>
            <p className="text-sm">Applying credit updates these bills immediately and lowers the payment you can request. It remains applied if you close this window. No email is sent by this action.</p>
          </> : <p className="text-sm">There is no unused credit assigned to this account.</p>}
        </section> : null}
        <label className="block font-semibold">Requested payment amount ($)<input required disabled={busy} type="number" inputMode="decimal" min="0.01" max={(maximum / 100).toFixed(2)} step="0.01" value={amount} onChange={event => setAmount(event.target.value)} className="mt-1 block w-full rounded-lg border border-gray-300 px-3 py-2" /><span className="mt-1 block text-sm font-normal text-gray-600">Up to {money(maximum)} available for the selected bills. You can request a partial payment.</span></label>
        {amountCents > maximum ? <p role="alert" className="text-sm text-red-800">The amount cannot exceed {money(maximum)} for these bills.</p> : null}
      </> : <p role="status" className="rounded-lg bg-amber-50 p-3 text-sm">{preview.amountCents <= 0 ? 'No unpaid bills remain for a payment request.' : 'There are no available bills for a customized request. Bills already on a monthly invoice or an active payment link must be paid or resolved there first.'}</p>}
      {creditSuccess ? <p role="status" className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-900">{creditSuccess}</p> : null}
      {creditAmount !== '' ? <p className="text-sm text-gray-600">Apply the entered credit or clear the credit amount before sending the request.</p> : null}
      {creditNeedsRefresh && !busy ? <button type="button" className="rounded-lg border px-4 py-2 text-sm font-semibold" onClick={() => {
        setBusy(true); setError('')
        void refreshCreditPreview().then(() => onCreditApplied?.('Account bills and available credit refreshed.')).catch(caught => setError(caught instanceof Error ? caught.message : 'Unable to refresh account credit.')).finally(() => setBusy(false))
      }}>Refresh bills and available credit</button> : null}
      <label className="block font-semibold">Message to payer<textarea disabled={busy} maxLength={4000} rows={4} value={adminMessage} onChange={event => setAdminMessage(event.target.value)} className="mt-1 block w-full rounded-lg border border-gray-300 px-3 py-2 font-normal" /><span className="mt-1 block text-sm font-normal text-gray-600">Included in the email and payment page. {adminMessage.length}/4,000 characters.</span></label>
      <p className="text-sm text-gray-600">Payments apply only to the selected bills, in service-date order. Any unpaid remainder stays owed. Bills on an existing monthly invoice or active payment link are unavailable here.</p>
      <p className="text-sm text-gray-600">The email includes temporary credentials and expires in 7 days. The payer verifies family information, adds a card, and confirms payment. Sending creates no charge or payment attempt.</p>
      {error ? <p role="alert" className="rounded-lg bg-red-50 p-3 text-red-800">{error}</p> : null}
      <div className="flex justify-end gap-3"><button type="button" disabled={busy} onClick={onClose} className="rounded-lg border px-4 py-2">Close</button><button type="submit" disabled={busy || !valid} className="rounded-lg bg-vortex-red px-4 py-2 font-semibold text-white disabled:opacity-50">{busy ? 'Sending…' : `Send setup and payment request${valid ? ` · ${money(amountCents)}` : ''}`}</button></div>
    </form> : <><p className="my-4" role={error ? 'alert' : 'status'}>{error || 'Preparing request…'}</p><button type="button" onClick={onClose} className="rounded-lg border px-4 py-2">Close</button></>}
  </dialog>
}
