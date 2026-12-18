import { useEffect, useRef, useState, type FormEvent } from 'react'
import { MessageSquare, Send } from 'lucide-react'
import { formatPhoneForDisplay } from '../../utils/phoneUtils'
import { request, useRead } from './api'
import { button, Dialog, Empty, ErrorNotice, input, Loading, primary } from './shared'
import { cardPath, jsonBody, type SalesCard } from './leadSalesTypes'

interface TextMessage {
  id: string
  body: string
  date: string
  direction: 'inbound' | 'outbound'
  status: string
}

interface TextThread {
  contactId: string
  contactName: string
  phone: string
  blocked: boolean
  items: TextMessage[]
  seenThrough?: {conversationId: string; messageAt: number} | null
  next: string | null
}

export default function LeadSalesTexts({ card, connected, mayText, openEmail, close, onChanged }: {
  card: SalesCard; connected: boolean; mayText: boolean; openEmail?: () => void; close: () => void; onChanged: () => void;
}) {
  const [revision, refresh] = useState(0)
  const [message, setMessage] = useState('')
  const [sending, setSending] = useState(false)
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
  const seenThrough = current?.seenThrough
  const before = cursor === undefined ? current?.next : cursor
  const texts = [...new Map([...(current?.items || []), ...older].map(item => [item.id, item])).values()]
    .sort((a, b) => Date.parse(a.date) - Date.parse(b.date))
  useEffect(() => {
    if (!seenThrough) return
    const marker = seenThrough.conversationId + ':' + seenThrough.messageAt
    if (markedSeen.current===marker) return
    markedSeen.current=marker
    void request(path,jsonBody('PATCH',seenThrough)).then(onChanged)
      .catch(issue=>setError(issue instanceof Error ? issue.message : 'Unable to mark the text as seen.'))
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
    if (!current || current.blocked || inFlight.current || !message.trim()) return
    inFlight.current = true
    sendRequest.current ||= crypto.randomUUID()
    setSending(true)
    setError(null)
    setNotice('')
    try {
      const receipt = await request<{ messageId: string; status: string }>(path, jsonBody('POST', {
        phone: current.phone, contactId: current.contactId, message, requestId: sendRequest.current,
      }))
      setMessage('')
      sendRequest.current = null
      setNotice(receipt.status === 'failed' ? 'KIN reported that the text failed.' : 'Text submitted to KIN.')
      refresh(value => value + 1)
      if (receipt.status !== 'failed') onChanged()
    } catch (issue) { setError(issue instanceof Error ? issue.message : 'Unable to submit this text.') }
    finally { inFlight.current = false; setSending(false) }
  }

  return <Dialog title={'Conversations · ' + card.title} onClose={() => { if (!sending) close() }}>
    <div className="sales-texts space-y-4">
      {openEmail && <button type="button" className={button} disabled={sending} onClick={openEmail}>Open team email</button>}
      {!connected && <Empty>Texting becomes available when the KIN Private Integration is connected.</Empty>}
      {connected && !mayText && <Empty>A verified primary phone and texting access are required to open this conversation.</Empty>}
      <ErrorNotice message={thread.error} onRetry={() => refresh(value => value + 1)} />
      <ErrorNotice message={error} />
      {notice && <p role="status" className="text-sm font-medium">{notice}</p>}
      {thread.loading && <Loading label="Loading KIN texts…" />}
      {current && <>
        <div className="flex flex-wrap items-center gap-2 text-sm text-slate-700">
          <MessageSquare size={18} aria-hidden="true" /><strong>{current.contactName}</strong>
          <span>{formatPhoneForDisplay(current.phone) || current.phone}</span>
        </div>
        {before && <button type="button" className={button} disabled={loadingOlder} onClick={() => void loadOlder()}>Load older texts</button>}
        {texts.length > 0 ? <ol className="sales-text-history">
          {texts.map(text => <li key={text.id} data-direction={text.direction}>
            <p>{text.body || 'Text attachment'}</p>
            <small>{Number.isFinite(Date.parse(text.date)) ? new Date(text.date).toLocaleString() : ''} {text.status}</small>
          </li>)}
        </ol> : <Empty>No texts in this KIN conversation.</Empty>}
        {current.blocked ? <p className="text-sm font-medium">KIN has blocked outgoing SMS for this contact.</p>
          : <form className="space-y-3" onSubmit={send}>
            <label>Text message<textarea className={input} value={message} maxLength={1600} rows={3} disabled={sending}
              onChange={e => { setMessage(e.target.value); sendRequest.current = null }} /></label>
            <button type="submit" className={primary} disabled={sending || !message.trim()}><Send size={16} />{sending ? 'Submitting…' : 'Send text'}</button>
          </form>}
      </>}
    </div>
  </Dialog>
}
