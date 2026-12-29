import { useEffect, useRef, useState, type FormEvent } from 'react'
import { MessageSquare, Send } from 'lucide-react'
import { formatPhoneForDisplay } from '../../utils/phoneUtils'
import { request, useRead } from './api'
import { button, Dialog, Empty, ErrorNotice, input, Loading, primary } from './shared'
import { cardPath, jsonBody, type SalesCard, type SalesSmsPreference } from './leadSalesTypes'

interface TextMessage {
  id: string
  body: string
  date: string
  direction: 'inbound' | 'outbound'
  status: string
  source?: 'KIN' | 'Twilio'
}

interface TextThread {
  contactId: string | null
  contactName: string
  phone: string
  blocked: boolean
  items: TextMessage[]
  seenThrough?: {conversationId: string; messageAt: number} | null
  seenMarkers?: {conversationId: string; messageAt: number}[]
  sendingEnabled: boolean
  smsPreference?: SalesSmsPreference
  canReplyByText?: boolean
  smsBodyLimit?: number
  smsOptOutFooter?: string
  historyWarning?: string
  next: string | null
}

export default function LeadSalesTexts({ card, connected, mayText, openEmail, close, onChanged }: {
  card: Pick<SalesCard, 'row' | 'title'>; connected: boolean; mayText: boolean; openEmail?: () => void; close: () => void; onChanged: () => void;
}) {
  const [revision, refresh] = useState(0)
  const [message, setMessage] = useState('')
  const [consentConfirmed, setConsentConfirmed] = useState(false)
  const [sending, setSending] = useState(false)
  const [optingOut, setOptingOut] = useState(false)
  const [loadingOlder, setLoadingOlder] = useState(false)
  const [older, setOlder] = useState<TextMessage[]>([])
  const [cursor, setCursor] = useState<string | null | undefined>()
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState('')
  const sendRequest = useRef<string | null>(null)
  const markedSeen = useRef('')
  const inFlight = useRef(false)
  const path = cardPath(card) + '/texts'
  const thread = useRead<TextThread>(connected && mayText ? path : null, revision)
  const current = thread.data
  const optedOut = current?.smsPreference === 'opted_out' || current?.smsPreference === 'carrier_blocked'
  const canSend = current?.smsPreference === 'opted_in' || current?.canReplyByText === true
  const seenThrough = current?.seenMarkers ?? (current?.seenThrough ? [current.seenThrough] : null)
  const before = cursor === undefined ? current?.next : cursor
  const texts = [...new Map([...(current?.items || []), ...older].map(item => [item.id, item])).values()]
    .sort((a, b) => Date.parse(a.date) - Date.parse(b.date))
  useEffect(() => {
    if (!seenThrough) return
    const marker = JSON.stringify(seenThrough)
    if (!seenThrough.length || markedSeen.current === marker) return
    markedSeen.current = marker
    void Promise.all(seenThrough.map(item => request(path, jsonBody('PATCH', item)))).then(onChanged)
      .catch(issue => setError(issue instanceof Error ? issue.message : 'Unable to mark the text as seen.'))
  }, [seenThrough,path,onChanged])

  async function loadOlder() {
    if (!before || loadingOlder) return
    setError(null)
    setLoadingOlder(true)
    try {
      const olderPage = await request<TextThread>(path + '?' + new URLSearchParams({ before }))
      if (olderPage.contactId !== current?.contactId) throw new Error('The KIN contact changed. Reopen this conversation.')
      setOlder(items => [...items, ...olderPage.items])
      setCursor(olderPage.next)
    } catch (issue) { setError(issue instanceof Error ? issue.message : 'Unable to load older texts.') }
    finally { setLoadingOlder(false) }
  }

  async function send(event: FormEvent) {
    event.preventDefault()
    if (!current || !canSend || current.blocked || !current.sendingEnabled || !consentConfirmed || inFlight.current || !message.trim()) return
    inFlight.current = true
    sendRequest.current ||= crypto.randomUUID()
    setSending(true)
    setError(null)
    setNotice('')
    try {
      const receipt = await request<{ messageId: string; status: string }>(path, jsonBody('POST', {
        phone: current.phone, message, consentConfirmed, requestId: sendRequest.current,
      }))
      setMessage('')
      setConsentConfirmed(false)
      sendRequest.current = null
      setNotice(receipt.status === 'failed' ? 'Twilio reported that the text failed.' : 'Text submitted to Twilio.')
      refresh(value => value + 1)
      if (receipt.status !== 'failed') onChanged()
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : 'Unable to submit this text.')
      refresh(value => value + 1)
      onChanged()
    }
    finally { inFlight.current = false; setSending(false) }
  }

  async function recordOptOut() {
    if (!current || optingOut || sending) return
    setOptingOut(true)
    setError(null)
    setNotice('')
    try {
      await request(cardPath(card) + '/text-preference', jsonBody('PATCH', { phone: current.phone, optedIn: false }))
      setNotice('SMS opt-out saved.')
      refresh(value => value + 1)
      onChanged()
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : 'Unable to save the SMS opt-out.')
    } finally {
      setOptingOut(false)
    }
  }

  return <Dialog title={'Conversations · ' + card.title} onClose={() => { if (!sending) close() }}>
    <div className="sales-texts space-y-4">
      {openEmail && <button type="button" className={button} disabled={sending} onClick={openEmail}>Open team email</button>}
      {!connected && <Empty>Connect a messaging provider to view text history.</Empty>}
      {connected && !mayText && <Empty>A verified primary phone and texting access are required to open this conversation.</Empty>}
      <ErrorNotice message={thread.error} onRetry={() => refresh(value => value + 1)} />
      <ErrorNotice message={error} />
      {notice && <p role="status" className="text-sm font-medium">{notice}</p>}
      {thread.loading && <Loading label="Loading texts…" />}
      {current && <>
        <ErrorNotice message={current.historyWarning ?? null} />
        <div className="flex flex-wrap items-center gap-2 text-sm text-slate-700">
          <MessageSquare size={18} aria-hidden="true" /><strong>{current.contactName}</strong>
          <span>{formatPhoneForDisplay(current.phone) || current.phone}</span>
        </div>
        {before && <button type="button" className={button} disabled={loadingOlder} onClick={() => void loadOlder()}>Load older texts</button>}
        {texts.length > 0 ? <ol className="sales-text-history">
          {texts.map(text => <li key={text.id} data-direction={text.direction}>
            <p>{text.body || 'Text attachment'}</p>
            <small>{Number.isFinite(Date.parse(text.date)) ? new Date(text.date).toLocaleString() : ''} {[text.source, text.status].filter(Boolean).join(' · ')}</small>
          </li>)}
        </ol> : <Empty>No texts for this lead.</Empty>}
        {current.smsPreference && !optedOut && <button type="button" className={button} disabled={optingOut || sending}
          onClick={() => void recordOptOut()}>Record SMS opt-out</button>}
        {optedOut ? <p className="text-sm font-medium">This number opted out of Vortex texts.</p>
          : current.blocked ? <p className="text-sm font-medium">SMS is blocked or the linked KIN contact could not be verified.</p>
          : !current.sendingEnabled ? <p className="text-sm">Connect the Vortex Twilio sender to send texts.</p>
          : !canSend ? <p className="text-sm">Send an email or wait for the contact to opt in or text Vortex first.</p>
          : <form className="space-y-3" onSubmit={send}>
            <label>Text message<textarea className={input} value={message} maxLength={current.smsBodyLimit} rows={3} disabled={sending}
              onChange={e => { setMessage(e.target.value); sendRequest.current = null }} /></label>
            {current.smsOptOutFooter && <p className="text-sm text-slate-600">{current.smsOptOutFooter} appears on every text.</p>}
            <label className="flex items-center gap-2"><input type="checkbox" checked={consentConfirmed} disabled={sending}
              onChange={e => setConsentConfirmed(e.target.checked)} />{current.smsPreference === 'opted_in' ? 'This text is about the inquiry or trial.' : 'This is a direct reply to the incoming text.'}</label>
            <button type="submit" className={primary} disabled={sending || !consentConfirmed || !message.trim()}><Send size={16} />{sending ? 'Submitting…' : 'Send text'}</button>
          </form>}
      </>}
    </div>
  </Dialog>
}
