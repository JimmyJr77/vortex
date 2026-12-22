import { useEffect, useState } from 'react'
import { formatPhoneForDisplay } from '../../utils/phoneUtils'

type Fetcher = (endpoint: string, options?: RequestInit) => Promise<unknown>
type Preference = { phone: string | null; sender: string | null; status: 'unknown' | 'opted_in' | 'opted_out' | 'carrier_blocked' }
const path = '/api/member/preferences/inquiry-texts'

export default function InquiryTextPreferences({ fetcher }: { fetcher: Fetcher }) {
  const [preference, setPreference] = useState<Preference | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)

  useEffect(() => {
    let active = true
    void fetcher(path).then(value => { if (active) setPreference(value as Preference) })
      .catch(() => { if (active) setError('Unable to load text preferences.') })
    return () => { active = false }
  }, [fetcher])

  async function save(optedIn: boolean) {
    if (!preference?.phone || busy) return
    setBusy(true)
    setError('')
    setSaved(false)
    try {
      const result = await fetcher(path, { method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: preference.phone, optedIn }) })
      setPreference(result as Preference)
      setSaved(true)
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : 'Unable to save text preferences.')
    } finally {
      setBusy(false)
    }
  }

  const blocked = preference?.status === 'carrier_blocked'
  return (
    <section className="rounded-xl border border-gray-200 bg-white p-5 shadow-sm space-y-3" aria-label="Inquiry text messages">
      <h3 className="text-base font-semibold text-gray-900">Inquiry text messages</h3>
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      {!preference && !error && <p className="text-sm text-gray-600">Loading text preferences…</p>}
      {preference && !preference.phone && <p className="text-sm text-gray-600">Add your mobile number to your profile to manage inquiry texts.</p>}
      {preference?.phone && <>
        <p className="text-sm text-gray-800">
          {formatPhoneForDisplay(preference.phone)} · {blocked || preference.status === 'opted_out'
            ? 'Opted out' : preference.status === 'opted_in' ? 'Opted in' : 'No account preference saved'}
        </p>
        {blocked ? <p className="text-sm text-gray-700">Text START to {preference.sender ? formatPhoneForDisplay(preference.sender) : 'the Vortex texting number'} to resume messages after a text opt-out.</p> :
          <p className="text-sm text-gray-700">
            Opt in if you’re 18 or older and want Vortex Athletics to text your number about your inquiries and trial scheduling.
            Message frequency varies. Msg &amp; data rates may apply. Reply HELP for help or CANCEL or STOP to opt out.
            {' '}<a href="/terms-of-service#inquiry-texts" className="underline">SMS terms</a>
            {' · '}<a href="/privacy-policy#sms-privacy" className="underline">Privacy policy</a>
          </p>}
        <div className="flex flex-wrap gap-3">
          {!blocked && preference.status !== 'opted_in' && <button type="button" disabled={busy} onClick={() => void save(true)}
            className="rounded-md bg-gray-900 px-3 py-2 text-sm font-medium text-white disabled:opacity-50">Opt in to inquiry texts</button>}
          {!blocked && preference.status !== 'opted_out' && <button type="button" disabled={busy} onClick={() => void save(false)}
            className="rounded-md border border-gray-300 px-3 py-2 text-sm font-medium disabled:opacity-50">Opt out of inquiry texts</button>}
        </div>
      </>}
      {saved && <p role="status" className="text-sm font-medium text-gray-700">Text preference saved.</p>}
    </section>
  )
}
