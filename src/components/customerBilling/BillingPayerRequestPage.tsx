import { useEffect, useState, type FormEvent } from 'react'
import { Helmet } from 'react-helmet-async'
import { useSearchParams } from 'react-router-dom'
import { Loader2, LockKeyhole, CheckCircle2 } from 'lucide-react'
import { getApiUrl } from '../../utils/api'
import TextInput from '../common/TextInput'
import { money } from './format'
import { requestMonthLabel, type BillingRequestCharge } from './billingPayerRequestTypes'

interface FamilyMember {
  id: number
  can_edit: boolean
  first_name: string
  last_name: string
  email: string | null
  phone: string | null
  date_of_birth: string
  gender: string | null
  address: string | null
  billing_street: string | null
  billing_city: string | null
  billing_state: string | null
  billing_zip: string | null
  medical_concerns: string | null
  no_injury_history: boolean | null
  injury_history_body_part: string | null
  injury_history_notes: string | null
}
interface BillingRequest {
  id: number
  familyName: string
  payerMemberId: number
  recipientEmail: string
  username: string
  members: FamilyMember[]
  amountCents: number
  requestedAmountCents: number
  profileVerified: boolean
  cardVerified: boolean
  completed: boolean
  chargeSelection: BillingRequestCharge[] | null
  adminMessage: string
}
const inputClass = 'mt-1 block w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-gray-950'
const buttonClass = 'inline-flex items-center justify-center gap-2 rounded-lg bg-vortex-red px-5 py-3 font-semibold text-white disabled:opacity-50'

export default function BillingPayerRequestPage() {
  const [params] = useSearchParams()
  const requestId = params.get('request') || ''
  const storageKey = `vortex-billing-request:${requestId}`
  const [sessionToken, setSessionToken] = useState(() => sessionStorage.getItem(storageKey) || '')
  const [login, setLogin] = useState('')
  const [temporaryPassword, setTemporaryPassword] = useState('')
  const [data, setData] = useState<BillingRequest | null>(null)
  const [members, setMembers] = useState<FamilyMember[]>([])
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [confirmed, setConfirmed] = useState(false)
  const [cardConsent, setCardConsent] = useState(false)
  const [paymentConfirmed, setPaymentConfirmed] = useState(false)
  const [paid, setPaid] = useState(false)
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(!!sessionToken)
  const [error, setError] = useState('')

  const api = async (path: string, body?: unknown, bearer = sessionToken) => {
    const response = await fetch(`${getApiUrl()}/api/billing/payer-requests/${encodeURIComponent(requestId)}${path}`, {
      method: body === undefined ? 'GET' : 'POST', cache: 'no-store',
      headers: { 'Content-Type': 'application/json', ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
    const result = await response.json()
    if (!response.ok) throw new Error(result.message || 'This billing request could not be completed.')
    return result.data
  }
  const refresh = async () => {
    const result: BillingRequest = await api('')
    setData(result)
    setPaid(result.completed)
    if (!result.profileVerified) { setMembers(result.members); setUsername(result.username) }
    setPaymentConfirmed(false)
    return result
  }
  useEffect(() => {
    if (!sessionToken) return
    let active = true
    const load = async () => {
      try {
        const result: BillingRequest = await api('')
        if (!active) return
        setData(result); setMembers(result.members); setUsername(result.username); setPaid(result.completed)
        if (params.get('cardSetup') === 'returned' && result.profileVerified) {
          await api('/card', { action: 'confirm' })
          if (active) setData(current => current ? { ...current, cardVerified: true } : current)
        }
        if (params.get('payment') === 'returned' && result.profileVerified) {
          const payment = await api('/confirm-payment', {})
          if (active) setPaid(payment.paid)
        }
      } catch (caught) {
        if (active) setError(caught instanceof Error ? caught.message : 'Unable to load billing request.')
      } finally { if (active) setLoading(false) }
    }
    void load()
    return () => { active = false }
    // Session and Stripe return parameters define this request's lifecycle.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestId, sessionToken])

  const run = async (work: () => Promise<void>) => {
    setBusy(true); setError('')
    try { await work() } catch (caught) { setError(caught instanceof Error ? caught.message : 'Please try again.') }
    finally { setBusy(false) }
  }
  const signIn = (event: FormEvent) => {
    event.preventDefault()
    void run(async () => {
      const result = await api('/authenticate', { linkToken: params.get('token'), login, password: temporaryPassword }, '')
      sessionStorage.setItem(storageKey, result.sessionToken)
      setTemporaryPassword(''); setSessionToken(result.sessionToken); setLoading(true)
      window.history.replaceState(null, '', `/billing/request?request=${encodeURIComponent(requestId)}`)
    })
  }
  const updateMember = (id: number, field: keyof FamilyMember, value: string | boolean) => {
    setConfirmed(false)
    setMembers(current => current.map(member => member.id === id ? { ...member, [field]: value } : member))
  }
  const saveProfile = (event: FormEvent) => {
    event.preventDefault()
    void run(async () => {
      await api('/profile', { username, password, confirmPassword, confirmed, members })
      setPassword(''); setConfirmPassword(''); await refresh()
    })
  }
  const addCard = () => void run(async () => {
    const result = await api('/card', { action: 'start', consent: cardConsent })
    if (result.needsConfirmation) { await api('/card', { action: 'confirm' }); await refresh() }
    else window.location.assign(result.url)
  })
  const pay = () => void run(async () => {
    try {
      const result = await api('/checkout', { confirmed: paymentConfirmed, amountCents: data?.amountCents })
      if (result.noBalance) await refresh()
      else if (result.paid) setPaid(true)
      else window.location.assign(result.url)
    } catch (caught) { await refresh(); throw caught }
  })

  return <main className="mx-auto max-w-3xl px-4 py-10 text-gray-950">
    <Helmet><title>Family billing request | Vortex Athletics</title><meta name="robots" content="noindex,nofollow" /><meta name="referrer" content="no-referrer" /></Helmet>
    <div className="rounded-2xl border border-gray-200 bg-white p-6 shadow-sm sm:p-8">
      <div className="flex items-center gap-2 text-sm font-semibold text-gray-600"><LockKeyhole className="h-4 w-4" /> Vortex Athletics · Secure family billing</div>
      <h1 className="mt-3 text-3xl font-black">Review your account and payment</h1>
      <p className="mt-2 text-gray-600">Set your login, verify your family information, add a card, and review your payment.</p>
      {error ? <p role="alert" className="mt-5 rounded-lg bg-red-50 p-4 text-red-800">{error}</p> : null}
      {loading ? <p role="status" className="mt-6 flex items-center gap-2"><Loader2 className="h-5 w-5 animate-spin" /> Loading your billing request…</p> : !sessionToken ? <form onSubmit={signIn} className="mt-6 space-y-4">
        <h2 className="text-xl font-bold">Sign in with your temporary credentials</h2>
        <p className="text-sm text-gray-600">Use the temporary login and password in your billing request email. They only open this setup request.</p>
        <label className="block font-medium">Temporary login<input required autoComplete="username" value={login} onChange={event => setLogin(event.target.value)} className={inputClass} /></label>
        <label className="block font-medium">Temporary password<input required type="password" autoComplete="current-password" value={temporaryPassword} onChange={event => setTemporaryPassword(event.target.value)} className={inputClass} /></label>
        <button className={buttonClass} disabled={busy || !requestId || !params.get('token')}>{busy ? 'Signing in…' : 'Open billing request'}</button>
      </form> : data ? <div className="mt-6 space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-gray-50 p-4"><div><strong>{data.familyName}</strong><p className="text-sm text-gray-600">{data.recipientEmail}</p></div><div className="text-right"><span className="block text-sm text-gray-600">Current requested payment</span><strong className="text-2xl">{money(data.amountCents)}</strong></div></div>
        {data.adminMessage ? <section className="rounded-xl border border-gray-200 p-4"><h2 className="font-bold">Message from Vortex</h2><p className="mt-2 whitespace-pre-wrap">{data.adminMessage}</p></section> : null}
        {data.chargeSelection ? <section className="rounded-xl border border-gray-200 p-4"><h2 className="font-bold">Bills covered by this request</h2><ul className="mt-3 space-y-2">{data.chargeSelection.map(row => <li key={row.chargeId} className="text-sm"><strong>{row.description}</strong><span className="block text-gray-600">{row.memberName} · {requestMonthLabel(row.billingMonth)}</span>{row.creditAppliedCents ? <span className="block text-emerald-800">Existing account credit applied: {money(row.creditAppliedCents)}</span> : null}</li>)}</ul><p className="mt-3 text-sm text-gray-600">Payments apply only to these bills, in service-date order. Any unpaid remainder stays owed.</p>{data.amountCents < data.requestedAmountCents && !paid ? <p className="mt-2 text-sm text-gray-600">The original request was {money(data.requestedAmountCents)}. Payments or adjustments have reduced the amount available to collect.</p> : null}</section> : null}
        {paid ? <div role="status" className="rounded-xl bg-emerald-50 p-5 text-emerald-950"><CheckCircle2 className="mb-2 h-7 w-7" /><h2 className="text-xl font-bold">Payment received</h2><p className="mt-2">Your payment has been confirmed. Your family billing account will update as the payment is recorded.</p><a className="mt-4 inline-block font-semibold underline" href="/?billing=update">Sign in to your Member Portal</a></div> : data.amountCents <= 0 ? <p role="status" className="rounded-xl bg-emerald-50 p-5">There is no outstanding payment to collect. Your balance has been paid or adjusted.</p> : !data.profileVerified ? <form onSubmit={saveProfile} className="space-y-6">
          <section className="space-y-4"><h2 className="text-xl font-bold">1. Set your permanent login</h2><p className="text-sm text-gray-600">Your new password replaces any previous password when you save your verified information.</p>
            <label className="block font-medium">Permanent username<input required maxLength={50} autoComplete="username" value={username} onChange={event => setUsername(event.target.value)} className={inputClass} /></label>
            <div className="grid gap-4 sm:grid-cols-2"><label className="block font-medium">New password<input required minLength={8} type="password" autoComplete="new-password" value={password} onChange={event => setPassword(event.target.value)} className={inputClass} /></label><label className="block font-medium">Confirm new password<input required minLength={8} type="password" autoComplete="new-password" value={confirmPassword} onChange={event => setConfirmPassword(event.target.value)} className={inputClass} /></label></div>
          </section>
          <section className="space-y-4"><h2 className="text-xl font-bold">2. Verify your family information</h2><p className="text-sm text-gray-600">Check the information entered by staff and fill in missing details. Contact Vortex to correct an existing birth date or login email.</p>
            {members.map(member => !member.can_edit ? <section key={member.id} className="rounded-xl border border-gray-200 p-4"><h3 className="font-bold">{member.first_name} {member.last_name}</h3><p className="mt-1 text-sm text-gray-600">This family member must correct their own profile. Contact Vortex if any information needs correction.</p><dl className="mt-3 grid gap-3 text-sm sm:grid-cols-2">{([['Date of birth', member.date_of_birth], ['Gender', member.gender], ['Email', member.email], ['Phone', member.phone], ['Address', member.address], ['Medical concerns', member.medical_concerns]] as const).map(([label, value]) => <div key={label}><dt className="text-gray-500">{label}</dt><dd>{value || 'Not entered'}</dd></div>)}</dl></section> : <fieldset key={member.id} className="space-y-4 rounded-xl border border-gray-200 p-4"><legend className="px-1 font-bold">{member.id === data.payerMemberId ? 'Family payer' : `${member.first_name} ${member.last_name}`}</legend>
              <div className="grid gap-4 sm:grid-cols-2">
                <label className="block text-sm font-medium">First name<input required value={member.first_name} onChange={event => updateMember(member.id, 'first_name', event.target.value)} className={inputClass} /></label>
                <label className="block text-sm font-medium">Last name<input required value={member.last_name} onChange={event => updateMember(member.id, 'last_name', event.target.value)} className={inputClass} /></label>
                <label className="block text-sm font-medium">Date of birth<input required type="date" max={new Date().toISOString().slice(0, 10)} readOnly={!!data.members.find(item => item.id === member.id)?.date_of_birth} value={member.date_of_birth} onChange={event => updateMember(member.id, 'date_of_birth', event.target.value)} className={inputClass} /></label>
                <label className="block text-sm font-medium">Gender<input required value={member.gender || ''} onChange={event => updateMember(member.id, 'gender', event.target.value)} className={inputClass} /></label>
                <label className="block text-sm font-medium">Email<input readOnly type="email" value={member.email || ''} className={inputClass} /></label>
                <label className="block text-sm font-medium">Phone<TextInput type="tel" required={member.id === data.payerMemberId} value={member.phone || ''} onChange={event => updateMember(member.id, 'phone', event.target.value)} className={inputClass} /></label>
                <label className="block text-sm font-medium sm:col-span-2">Address<input value={member.address || ''} onChange={event => updateMember(member.id, 'address', event.target.value)} className={inputClass} /></label>
              </div>
              {member.id === data.payerMemberId ? <div className="grid gap-4 sm:grid-cols-2">{(['billing_street', 'billing_city', 'billing_state', 'billing_zip'] as const).map(field => <label key={field} className="block text-sm font-medium">{({ billing_street: 'Billing street', billing_city: 'Billing city', billing_state: 'Billing state', billing_zip: 'Billing ZIP' })[field]}<input required value={member[field] || ''} onChange={event => updateMember(member.id, field, event.target.value)} className={inputClass} /></label>)}</div> : null}
              <label className="block text-sm font-medium">Medical concerns (enter “None” if none)<textarea required value={member.medical_concerns || ''} onChange={event => updateMember(member.id, 'medical_concerns', event.target.value)} className={inputClass} /></label>
              <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={member.no_injury_history === true} onChange={event => updateMember(member.id, 'no_injury_history', event.target.checked)} /> No injury history</label>
              {!member.no_injury_history ? <div className="grid gap-4 sm:grid-cols-2"><label className="text-sm font-medium">Injury body part<input required value={member.injury_history_body_part || ''} onChange={event => updateMember(member.id, 'injury_history_body_part', event.target.value)} className={inputClass} /></label><label className="text-sm font-medium">Injury details<textarea required value={member.injury_history_notes || ''} onChange={event => updateMember(member.id, 'injury_history_notes', event.target.value)} className={inputClass} /></label></div> : null}
            </fieldset>)}
            <label className="flex items-start gap-3 rounded-lg bg-blue-50 p-4 text-sm"><input type="checkbox" required checked={confirmed} onChange={event => setConfirmed(event.target.checked)} className="mt-1" />I reviewed all family information and confirm it is accurate.</label>
          </section>
          <button disabled={busy || !confirmed} className={buttonClass}>{busy ? 'Saving…' : 'Save verified information and continue'}</button>
        </form> : !data.cardVerified ? <section className="space-y-4"><h2 className="text-xl font-bold">3. Add your payment card</h2><p className="text-gray-600">Stripe securely collects and saves your card. You will return here to review your payment.</p>
          <label className="flex items-start gap-3 rounded-lg bg-blue-50 p-4 text-sm"><input type="checkbox" checked={cardConsent} onChange={event => setCardConsent(event.target.checked)} className="mt-1" />I authorize saving my card for family billing and automatic payments under my enrollment and membership terms.</label>
          <button type="button" disabled={busy || !cardConsent} onClick={addCard} className={buttonClass}>Add card securely</button>
        </section> : <section className="space-y-4"><h2 className="text-xl font-bold">4. Review and pay</h2><p className="text-gray-600">Your family details and payment card are verified. Complete your payment on Stripe.</p>
          <label className="flex items-start gap-3 rounded-lg bg-blue-50 p-4 text-sm"><input type="checkbox" checked={paymentConfirmed} onChange={event => setPaymentConfirmed(event.target.checked)} className="mt-1" />I authorize payment of {money(data.amountCents)} toward my family’s outstanding bill.</label>
          <button type="button" disabled={busy || !paymentConfirmed} onClick={pay} className={buttonClass}>Continue to pay {money(data.amountCents)}</button>
          <button type="button" disabled={busy} onClick={() => void run(async () => { const result = await api('/confirm-payment', {}); if (result.paid) setPaid(true); else setError('Payment has not been confirmed yet. Complete Stripe checkout or check again shortly.') })} className="ml-4 text-sm font-semibold underline">Check payment status</button>
        </section>}
      </div> : <p className="mt-6">Open the billing request from your email to continue.</p>}
    </div>
  </main>
}
