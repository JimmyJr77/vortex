import { useEffect, useState } from 'react'
import { getApiUrl } from '../../utils/api'
import { saveFamilyCheckoutSelections, type PendingFamilyEnrollment } from '../../utils/familyEnrollmentCheckout'
import WaiverSigningBlock from '../signup/WaiverSigningBlock'
import { validateWaiverSigning, type PublicWaiverTemplate } from '../signup/waiverSigningUtils'

interface Person { id: number; first_name: string; last_name: string; date_of_birth: string; address: string | null; phone: string | null; email: string | null; billing_street: string | null; billing_city: string | null; billing_state: string | null; billing_zip: string | null; can_edit: boolean; is_adult: boolean }
interface Catalog { programs_id: number; program_name: string; class_id: number; class_name: string; form_id: number; group_id: number; slot_id: number; day_of_week: number; specific_date: string | null; start_time: string; end_time: string }
interface Packet { people: Person[]; payerMemberId: number | null; viewerMemberId: number; canReview: boolean; waivers: Array<PublicWaiverTemplate & { member_id: number }>; catalog: Catalog[]; request: { id: number; status: string; revision: number; selections: PendingFamilyEnrollment[] } }
const field = 'mt-1 block w-full rounded-lg border border-gray-300 bg-white p-2'
const action = 'rounded-lg bg-vortex-red px-4 py-2 font-semibold text-white disabled:opacity-50'
const secondary = 'rounded-lg border border-gray-300 bg-white px-4 py-2 font-semibold disabled:opacity-50'
const schedule = (c: Catalog) => `${c.specific_date || ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'][c.day_of_week]} ${c.start_time?.slice(0,5)}–${c.end_time?.slice(0,5)}`

async function api<T>(token: string, path: string, body?: unknown, method = 'POST'): Promise<T> {
  const response = await fetch(`${getApiUrl()}/api/members/enrollment-requests${path}`, {
    method: body === undefined ? 'GET' : method,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  const result = await response.json()
  if (!response.ok || result.success === false) throw new Error(result.message || 'Unable to load enrollment.')
  return result.data as T
}

export default function FamilyEnrollmentReview({ token }: { token: string }) {
  const [requestId, setRequestId] = useState(() => Number(new URLSearchParams(window.location.search).get('enrollmentRequest')) || null)
  const [requests, setRequests] = useState<Array<{ id: number; status: string }>>([])
  const [packet, setPacket] = useState<Packet | null>(null)
  const [people, setPeople] = useState<Person[]>([])
  const [selections, setSelections] = useState<PendingFamilyEnrollment[]>([])
  const [confirmed, setConfirmed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const load = async (id: number) => {
    const next = await api<Packet>(token, `/${id}`)
    setPacket(next); setPeople(next.people); setSelections(next.request.selections); setConfirmed(false)
  }
  useEffect(() => {
    let active = true
    setLoading(true); setError(''); setPacket(null)
    void (async () => {
      if (requestId) {
        const params = new URLSearchParams(window.location.search)
        const sessionId = params.get('session_id')
        if (params.get('cardSetup') === 'returned' && sessionId?.startsWith('cs_')) {
          await api(token, `/${requestId}/confirm-card`, { sessionId })
          const url = new URL(window.location.href)
          url.searchParams.delete('cardSetup'); url.searchParams.delete('session_id')
          window.history.replaceState({}, '', url.pathname + url.search + url.hash)
        }
        const next = await api<Packet>(token, `/${requestId}`)
        if (active) { setPacket(next); setPeople(next.people); setSelections(next.request.selections); setConfirmed(false) }
      } else {
        const next = await api<Array<{ id: number; status: string }>>(token, '')
        if (active) setRequests(next)
      }
    })().catch(e => { if (active) setError(e instanceof Error ? e.message : 'Unable to load enrollment.') })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [token, requestId, attempt])

  const run = async (work: () => Promise<void>) => {
    if (busy) return
    setBusy(true); setError(''); setNotice('')
    try { await work() } catch (e) { setError(e instanceof Error ? e.message : 'Unable to complete this step.') }
    finally { setBusy(false) }
  }
  if (!requestId && !requests.length && !error) return null
  const remaining = packet?.waivers.filter(w => w.is_required !== false && !w.acceptance_id) ?? []
  const unsaved = packet && (JSON.stringify(people) !== JSON.stringify(packet.people) || JSON.stringify(selections) !== JSON.stringify(packet.request.selections))
  return <section aria-label="Complete family enrollment" className="portal-panel m-4 space-y-5 rounded-xl border bg-white p-5">
    <div className="flex flex-wrap items-center justify-between gap-3"><h2 className="text-xl font-bold">Complete family enrollment</h2>
      {requestId && <button className={secondary} disabled={busy} onClick={() => {
        const url = new URL(window.location.href)
        url.searchParams.delete('enrollmentRequest'); url.searchParams.delete('cardSetup'); url.searchParams.delete('session_id')
        window.history.replaceState({}, '', url.pathname + url.search + url.hash)
        setRequestId(null); setPacket(null); setError(''); setNotice('')
      }}>Close review</button>}
    </div>
    {error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-red-800">{error} <button className="underline" disabled={busy} onClick={() => setAttempt(a => a + 1)}>Reload</button></p>}
    {notice && <p role="status" className="rounded-lg bg-green-50 p-3 text-green-900">{notice}</p>}
    {loading && <p role="status">Loading enrollment…</p>}
    {!requestId ? requests.map(r => <button key={r.id} className={`${secondary} mr-3`} onClick={() => setRequestId(r.id)}>Review enrollment #{r.id}</button>) : packet ? <>
      <p>Review the information below, correct anything that needs changing, or accept it as entered. Class places are confirmed through checkout.</p>
      {!packet.canReview && <p className="rounded-lg bg-blue-50 p-3">The invited parent reviews family details and classes. You can sign your own releases and supply a payment card.</p>}
      <fieldset disabled={busy || !packet.canReview} className="space-y-4">
        {people.map((person, index) => <fieldset key={person.id} disabled={!person.can_edit} className="rounded-lg border p-4">
          <legend className="px-2 font-semibold">{person.first_name} {person.last_name}{!person.can_edit ? ' · Reviewed by this adult or their guardian' : ''}</legend>
          <div className="grid gap-3 sm:grid-cols-2">{(['first_name','last_name','date_of_birth','email','phone','billing_street','billing_city','billing_state','billing_zip'] as const).map(key => <label key={key} className="text-sm">{{ first_name: 'First name', last_name: 'Last name', date_of_birth: 'Date of birth', email: 'Email', phone: 'Phone', billing_street: 'Street address', billing_city: 'City', billing_state: 'State', billing_zip: 'ZIP code' }[key]}
            <input className={field} type={key === 'date_of_birth' ? 'date' : key === 'phone' ? 'tel' : key === 'email' ? 'email' : 'text'} value={person[key] ?? (key === 'billing_street' ? person.address ?? '' : '')} onChange={e => setPeople(current => current.map((p, i) => i === index ? { ...p, [key]: e.target.value, ...(key === 'billing_street' ? { address: e.target.value } : {}) } : p))} />
          </label>)}</div>
        </fieldset>)}
        <h3 className="font-semibold">Classes and class times</h3>
        {selections.map((s, index) => <div key={index} className="grid gap-3 rounded-lg border p-4 sm:grid-cols-2">
          <label className="text-sm">Family member<select className={field} value={s.memberId} onChange={e => setSelections(items => items.map((item, i) => i === index ? { ...item, memberId: Number(e.target.value) } : item))}>{people.filter(p => p.can_edit).map(p => <option key={p.id} value={p.id}>{p.first_name} {p.last_name}</option>)}</select></label>
          <label className="text-sm">Class and time<select className={field} value={`${s.formId}:${s.timeSlotId}`} onChange={e => {
            const c = packet.catalog.find(c => `${c.form_id}:${c.slot_id}` === e.target.value)
            if (c) setSelections(items => items.map((item, i) => i === index ? { ...item, programsId: Number(c.programs_id), classEventId: Number(c.class_id), formId: Number(c.form_id), slotGroupId: Number(c.group_id), timeSlotId: Number(c.slot_id), classLabel: c.class_name, scheduleLabel: schedule(c), selectedPricingOptionKey: undefined } : item))
          }}><option value={`${s.formId}:${s.timeSlotId}`}>{s.classLabel} · {s.scheduleLabel}</option>{packet.catalog.filter(c => c.slot_id != null && `${c.form_id}:${c.slot_id}` !== `${s.formId}:${s.timeSlotId}`).map(c => <option key={`${c.form_id}:${c.slot_id}`} value={`${c.form_id}:${c.slot_id}`}>{c.program_name} / {c.class_name} · {schedule(c)}</option>)}</select></label>
          <label className="text-sm">Start date<input className={field} type="date" value={s.enrollmentStartDate} onChange={e => setSelections(items => items.map((item, i) => i === index ? { ...item, enrollmentStartDate: e.target.value } : item))} /></label>
          <button className={secondary} disabled={selections.length === 1} onClick={() => setSelections(items => items.filter((_, i) => i !== index))}>Remove class</button>
        </div>)}
        <button className={secondary} disabled={!selections.length || selections.length >= 40} onClick={() => setSelections(items => [...items, { ...items[0] }])}>Add another class</button>
        <label className="flex items-start gap-2"><input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} />I have reviewed the family information, classes and times and accept these details.</label>
        <button className={action} disabled={!confirmed} onClick={() => void run(async () => {
          await api(token, `/${requestId}`, { revision: packet.request.revision, confirmed, people: people.filter(p => p.can_edit), selections }, 'PUT')
          await load(requestId); setNotice('Your family details and class selections are saved. Complete the releases and payment below.')
        })}>Accept details and continue</button>
      </fieldset>
      <section className="space-y-4"><h3 className="font-semibold">Family releases</h3>
        <p className="text-sm">Each adult signs their own releases. An authorized parent or guardian signs for a child. Existing signatures are kept.</p>
        {people.map(p => {
          const waivers = packet.waivers.filter(w => Number(w.member_id) === p.id)
          return <div key={p.id} className="rounded-lg border p-4"><h4 className="mb-3 font-semibold">{p.first_name} {p.last_name}</h4>
            {waivers.some(w => !w.acceptance_id && w.is_required !== false) ? p.can_edit ? <ReleaseForm token={token} personId={p.id} waivers={waivers} disabled={busy || Boolean(unsaved)} onSigned={() => void run(async () => { await load(requestId) })} /> : <p>Waiting for this adult or an authorized guardian to sign.</p> : <p>Required releases complete.</p>}
          </div>
        })}
        {unsaved && <p className="text-sm text-amber-800">Accept and save your corrections before signing releases or setting up payment.</p>}
        {remaining.some(w => !people.find(p => p.id === Number(w.member_id))?.can_edit) && packet.canReview && <button className={secondary} disabled={busy} onClick={() => void run(async () => { const result = await api<{ sent: number }>(token, `/${requestId}/remind-adults`, {}); setNotice(`Release reminders sent to ${result.sent} adult family member(s).`) })}>Email adults to sign their releases</button>}
        <button className={secondary} disabled={busy} onClick={() => void run(async () => { await load(requestId) })}>Refresh release status</button>
      </section>
      <section className="space-y-3"><h3 className="font-semibold">Payment and family payer</h3>
        <p>Current payer: {people.find(p => p.id === packet.payerMemberId)?.first_name || 'Not assigned'}. The parent who supplies the payment card becomes the payer after the card is successfully saved.</p>
        <button className={secondary} disabled={busy || Boolean(unsaved)} onClick={() => void run(async () => { const result = await api<{ url: string }>(token, `/${requestId}/payment-method`, {}); window.location.assign(result.url) })}>Add my card and become payer</button>
        <button className={`${action} ml-3`} disabled={busy || Boolean(unsaved) || packet.request.status !== 'reviewed' || remaining.length > 0 || packet.payerMemberId !== packet.viewerMemberId} onClick={() => void run(async () => {
          const result = await api<{ payerMemberId: number; pendingEnrollments: PendingFamilyEnrollment[] }>(token, `/${requestId}/checkout`, {})
          saveFamilyCheckoutSelections(result.payerMemberId, result.pendingEnrollments)
          window.location.assign('/?enrollment=checkout')
        })}>Review order and complete enrollment</button>
        {remaining.length > 0 && <p className="text-sm text-amber-800">Complete outstanding family releases to continue to checkout.</p>}
        {packet.request.status !== 'reviewed' && <p className="text-sm">The invited parent must accept the family details before checkout.</p>}
      </section>
    </> : null}
  </section>
}

function ReleaseForm({ token, personId, waivers, disabled, onSigned }: { token: string; personId: number; waivers: PublicWaiverTemplate[]; disabled: boolean; onSigned: () => void }) {
  const [checked, setChecked] = useState<number[]>([])
  const [agree, setAgree] = useState(false)
  const [signature, setSignature] = useState('')
  const [comments, setComments] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  return <form onSubmit={e => {
    e.preventDefault()
    if (busy || disabled) return
    const invalid = validateWaiverSigning({ waivers, checkedTemplateIds: checked, agreeAll: agree, signatureName: signature })
    if (invalid) { setError(invalid); return }
    setBusy(true); setError('')
    void fetch(`${getApiUrl()}/api/members/waivers/accept-all`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ memberIds: [personId], signatureName: signature, comments, acceptedTemplateIds: checked, paymentPolicyAcknowledged: agree && waivers.some(w => checked.includes(w.id) && w.waiver_type === 'PAYMENT_POLICY') }) })
      .then(async response => { const result = await response.json(); if (!response.ok || !result.success) throw new Error(result.message || 'Unable to sign releases.'); onSigned() })
      .catch(e => setError(e instanceof Error ? e.message : 'Unable to sign releases.')).finally(() => setBusy(false))
  }}><fieldset disabled={disabled || busy} className="space-y-4">
    <WaiverSigningBlock waivers={waivers} checkedTemplateIds={checked} onToggleTemplate={(id, selected) => setChecked(ids => selected ? [...new Set([...ids,id])] : ids.filter(value => value !== id))} agreeAll={agree} onAgreeAllChange={setAgree} signatureName={signature} onSignatureNameChange={setSignature} comments={comments} onCommentsChange={setComments} />
    {error && <p role="alert" className="text-red-800">{error}</p>}
    <button className={action} type="submit">{busy ? 'Saving…' : 'Sign releases'}</button>
  </fieldset></form>
}
