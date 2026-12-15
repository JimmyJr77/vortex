import { useEffect, useRef, useState } from 'react'
import { adminApiRequest } from '../../utils/api'
import { money } from './format'

interface Preview { payerMemberId: number; payerName: string; recipientEmail: string; amountCents: number; payerRevision: number }
export default function BillingPayerRequestModal({ familyId, onClose, onSent }: { familyId: number; onClose: () => void; onSent: (message: string) => void }) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const trigger = document.activeElement as HTMLElement | null
    const dialog = dialogRef.current
    dialog?.showModal()
    return () => { dialog?.close(); trigger?.focus() }
  }, [])
  const [preview, setPreview] = useState<Preview | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [requestKey] = useState(() => `payer-request-${crypto.randomUUID()}`)
  useEffect(() => {
    let active = true
    adminApiRequest(`/api/admin/customer-billing/families/${familyId}/payer-request-preview`).then(async response => {
      const body = await response.json()
      if (!response.ok) throw new Error(body.message || 'Unable to prepare billing request.')
      if (active) setPreview(body.data)
    }).catch(caught => { if (active) setError(caught instanceof Error ? caught.message : 'Unable to prepare billing request.') })
    return () => { active = false }
  }, [familyId])
  const send = async () => {
    if (!preview) return
    setBusy(true); setError('')
    try {
      const response = await adminApiRequest(`/api/admin/customer-billing/families/${familyId}/payer-requests`, {
        method: 'POST', headers: { 'Idempotency-Key': requestKey }, body: JSON.stringify(preview),
      })
      const body = await response.json()
      if (!response.ok) throw new Error(body.message || 'Billing request could not be sent.')
      onSent(`Billing setup and payment request sent to ${body.data.recipientEmail} for ${money(body.data.amountCents)}.`)
    } catch (caught) { setError(caught instanceof Error ? caught.message : 'Billing request could not be sent.') }
    finally { setBusy(false) }
  }
  return <dialog ref={dialogRef} aria-labelledby="payer-request-title" onCancel={event => { event.preventDefault(); if (!busy) onClose() }} className="w-[calc(100%-2rem)] max-w-lg rounded-2xl border-0 bg-white p-6 text-gray-950 shadow-xl backdrop:bg-black/60">
    <h2 id="payer-request-title" className="text-xl font-bold">Send billing request</h2>
    {preview ? <><dl className="my-5 space-y-2"><div><dt className="text-sm text-gray-500">Family payer</dt><dd className="font-semibold">{preview.payerName}</dd></div><div><dt className="text-sm text-gray-500">Email recipient</dt><dd>{preview.recipientEmail}</dd></div><div><dt className="text-sm text-gray-500">Requested payment</dt><dd className="text-2xl font-bold">{money(preview.amountCents)}</dd></div></dl><p className="text-sm text-gray-600">The email includes temporary credentials. The payer must choose a permanent login, verify family information, add a card, and review and submit payment. Sending creates no charge or payment attempt.</p><p className="mt-3 text-sm text-gray-600">Access expires in 7 days. A new request replaces earlier incomplete requests. Change the family payer or their email in Billing contact before sending if needed.</p></> : !error ? <p className="my-4" role="status">Preparing request…</p> : null}
    {error ? <p role="alert" className="my-4 rounded-lg bg-red-50 p-3 text-red-800">{error}</p> : null}
    <div className="mt-6 flex justify-end gap-3"><button type="button" disabled={busy} onClick={onClose} className="rounded-lg border px-4 py-2">Close</button><button type="button" disabled={busy || !preview} onClick={() => void send()} className="rounded-lg bg-vortex-red px-4 py-2 font-semibold text-white disabled:opacity-50">{busy ? 'Sending…' : 'Send setup and payment request'}</button></div>
  </dialog>
}
