import { useState } from 'react'
import { allowed, request, useRead, type Access } from './api'
import { button, ErrorNotice, input, Loading, primary } from './shared'

interface Parent { id: number; first_name: string; last_name: string; is_adult: boolean; email: string | null }
interface EnrollmentRequest { id: number; status: string; revision: number; sent_at: string | null; selections: Array<{ memberId: number; classLabel: string; scheduleLabel: string; enrollmentStartDate: string }> }
interface Data { people: Parent[]; payerMemberId: number | null; requests: EnrollmentRequest[] }

export default function FamilyEnrollmentRequests({ familyId, access, revision, onChanged }: { familyId: number; access: Access; revision: number; onChanged: () => void }) {
  const state = useRead<Data>(`/api/admin/new-admin/families/${familyId}/enrollment-requests`, revision)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState('')
  const [payer, setPayer] = useState('')
  const [recipients, setRecipients] = useState<Record<number, string>>({})
  const data = state.data
  const parents = data?.people.filter(p => p.is_adult) ?? []
  const currentPayer = parents.find(p => p.id === data?.payerMemberId)
  const perform = async (work: () => Promise<unknown>, message: string) => {
    setBusy(true); setError(null); setNotice('')
    try { await work(); setNotice(message); onChanged() }
    catch (e) { setError(e instanceof Error ? e.message : 'Unable to save.'); onChanged() }
    finally { setBusy(false) }
  }
  return <section className="space-y-4 rounded-xl border border-slate-200 bg-white p-5" aria-label="Parent completion and payer">
    <h3 className="font-bold">Parent completion and family payer</h3>
    <ErrorNotice message={error || state.error} />
    {notice && <p role="status" className="text-sm text-green-800">{notice}</p>}
    {state.loading ? <Loading /> : data ? <>
      <p className="text-sm text-slate-600">The parent who successfully adds the payment card becomes the payer. You can switch the parent payer here at any time. The saved card and existing payments stay with the family billing account.</p>
      <p className="text-sm">Current payer: <strong>{currentPayer ? `${currentPayer.first_name} ${currentPayer.last_name}` : 'Not assigned'}</strong></p>
      {allowed(access, 'family_billing.manage') ? <div className="flex flex-wrap items-end gap-3">
        <label className="text-sm font-semibold">Parent payer<select className={input} value={payer || String(data.payerMemberId ?? '')} onChange={e => setPayer(e.target.value)} disabled={busy}><option value="">Select parent</option>{parents.map(p => <option key={p.id} value={p.id}>{p.first_name} {p.last_name}</option>)}</select></label>
        <button className={button} disabled={busy || !payer || Number(payer) === data.payerMemberId} onClick={() => void perform(() => request(`/api/admin/new-admin/families/${familyId}/payer`, { method: 'PUT', body: JSON.stringify({ payerMemberId: Number(payer) }) }), 'Family payer updated.')}>Switch payer</button>
      </div> : null}
      <p className="text-sm text-slate-600">Choose “Enroll family member”, select a class and time, then enroll immediately or prepare the selection for parent completion. Prepared selections do not reserve a place or create charges.</p>
      {data.requests.map(item => <article key={item.id} className="space-y-3 rounded-lg border p-4">
        <h4 className="font-semibold">Enrollment request #{item.id} · {item.status === 'reviewed' ? 'Parent reviewed · checkout remains separate' : item.sent_at ? 'Sent to parent' : 'Awaiting delivery'}</h4>
        <ul className="text-sm">{item.selections.map((s, i) => <li key={i}>{data.people.find(p => p.id === s.memberId)?.first_name} · {s.classLabel} · {s.scheduleLabel} · Starts {s.enrollmentStartDate}</li>)}</ul>
        {item.status !== 'reviewed' && allowed(access, 'members.edit') && allowed(access, 'scheduling.manage') ? <div className="flex flex-wrap items-end gap-3">
          <label className="text-sm font-semibold">Parent to complete enrollment<select className={input} disabled={busy} value={recipients[item.id] ?? String(data.payerMemberId ?? '')} onChange={e => setRecipients(previous => ({ ...previous, [item.id]: e.target.value }))}><option value="">Select parent</option>{parents.map(p => <option key={p.id} value={p.id}>{p.first_name} {p.last_name}{p.email ? ` · ${p.email}` : ' · No email'}</option>)}</select></label>
          <button className={primary} disabled={busy || !(recipients[item.id] ?? data.payerMemberId)} onClick={() => void perform(() => request(`/api/admin/new-admin/families/${familyId}/enrollment-requests/${item.id}/send`, { method: 'POST', body: JSON.stringify({ recipientMemberId: Number(recipients[item.id] ?? data.payerMemberId), revision: item.revision }) }), 'Enrollment request emailed to the parent.')}>{item.sent_at ? 'Resend to parent' : 'Send for parent completion'}</button>
        </div> : null}
      </article>)}
    </> : null}
  </section>
}
