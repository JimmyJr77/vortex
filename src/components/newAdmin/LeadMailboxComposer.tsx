import { useState, type FormEvent } from 'react'
import { Send } from 'lucide-react'
import { request, useRead, useSearch } from './api'
import { ReadRequestError } from './readRetry'
import { button, ErrorNotice, input, Loading, primary } from './shared'
import { FileInput } from './LeadMailboxFiles'
import {
  attachmentProblem, encodeFiles, labelKey, mailbox, sameEmail, targetRef, threadUrl,
  type Contact, type Delivery, type Recipient, type Target, type TemplateList, type Thread, type ThreadPage,
} from './leadMailboxApi'

export function ContactPicker({ onPick, initialEmail = '', busy = false }: {
  onPick: (contact: Contact) => void; initialEmail?: string; busy?: boolean
}) {
  const [term, setTerm] = useState(initialEmail)
  const search = useSearch(term)
  const {data, error, loading} = useRead<{rows: Contact[]}>(search.length >= 2 ? `${mailbox}/contacts?search=${encodeURIComponent(search)}` : null)
  return <div className="space-y-2">
    <label className="block font-medium">Find a contact
      <input className={input} type="search" value={term} onChange={event => setTerm(event.target.value)} placeholder="Name or email" maxLength={200} disabled={busy} />
    </label>
    <ErrorNotice message={error} />
    {loading && <Loading label="Finding contacts…" />}
    {search === term.trim() && data?.rows && (data.rows.length ? <ul className="divide-y rounded-lg border" aria-label="Matching contacts">
      {data.rows.map(contact => <li key={labelKey(contact)}>
        <button type="button" className="w-full p-3 text-left hover:bg-slate-50 disabled:opacity-60" disabled={busy || (!!initialEmail && !sameEmail(initialEmail, contact.email))} onClick={() => onPick(contact)}>
          <span className="font-semibold">{contact.name}</span> · <span className="capitalize">{contact.kind}</span> #{contact.id}
          <span className="block break-all text-slate-600">{contact.email}</span>
        </button>
      </li>)}
    </ul> : <p className="text-sm text-slate-600">No contacts match this search.</p>)}
  </div>
}

function personalize(value: string, contact: Contact) {
  const fields: Record<string, string> = {name:contact.name, firstName:contact.name?.trim().split(/\s+/)[0] || '', email:contact.email}
  return value.replace(/\{\{(firstName|name|email)\}\}/g, (_, key) => fields[key] || '')
}

function Editor({ recipient, thread, enabled, onCancel, onSent }: {
  recipient: Recipient; thread?: Thread; enabled: boolean; onCancel: () => void; onSent: (result: Delivery) => void
}) {
  const [subject, setSubject] = useState(thread?.subject || '')
  const [body, setBody] = useState('')
  const [files, setFiles] = useState<File[]>([])
  const [templateId, setTemplateId] = useState<number | null>(null)
  const [reviewId, setReviewId] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const [retryOnly, setRetryOnly] = useState(false)
  const repliesOnly = recipient.preference === 'unknown' && !!thread
  const library = useRead<TemplateList>(repliesOnly ? null : `${mailbox}/templates`)
  const templates = library.data?.rows?.filter(t => t.status === 'approved') || []
  const template = templates.find(t => t.id === templateId)
  const canSend = recipient.eligible && recipient.preference !== 'opted_out' && recipient.preference !== 'suppressed'
    && (recipient.preference === 'opted_in' || (thread?.needsReply && sameEmail(thread.contactEmail,recipient.email)))
  const valid = !!subject.trim() && !!body.trim() && (thread != null || subject.length <= 200) && body.length <= 16000
    && !attachmentProblem(files, template?.attachments) && (!templateId || !!template)
  function insertTemplate(id: number) {
    if (body.trim() && !window.confirm('Replace the current message with this template?')) return
    const selected = templates.find(t => t.id === id)
    setTemplateId(selected?.id ?? null)
    if (!thread) setSubject(personalize(selected?.subject || '', recipient))
    setBody(personalize(selected?.body || '', recipient))
  }
  function review(event: FormEvent) {
    event.preventDefault()
    if (!reviewId && valid && !busy) setReviewId(crypto.randomUUID())
  }
  async function send() {
    if (!reviewId || !valid || busy || !enabled || !canSend) return
    setProblem(null); setBusy(true)
    try {
      const data = await request<Delivery>(`${mailbox}/send`, {method:'POST', body:JSON.stringify({
        requestId: reviewId, threadId: thread?.id, target: targetRef(recipient), email: recipient.email,
        subject: subject.trim(), body: body.trim(), templateId: template?.id, attachments: await encodeFiles(files),
      })})
      onSent(data)
    } catch (error) {
      // Keep the original request key on retries, including when the response was lost.
      setProblem(error instanceof Error ? error.message : 'Delivery could not be confirmed. Check Sent before starting another email.')
      setRetryOnly(!(error instanceof ReadRequestError && error.status >= 400 && error.status < 500 && error.status !== 408))
    } finally { setBusy(false) }
  }
  return <form className="space-y-3" aria-label="Team email composer" onSubmit={review}>
    <ErrorNotice message={problem} />
    {canSend && repliesOnly && <p className="rounded-lg bg-amber-50 p-3 text-amber-900">Reply only to the question in this conversation. This address has no marketing opt-in.</p>}
    {!canSend && <p role="status" className="rounded-lg bg-amber-50 p-3 text-amber-900">{recipient.reason || 'Sending is unavailable for this contact. Check their email preference.'}</p>}
    {reviewId ? <article className="space-y-3 rounded-lg border bg-slate-50 p-4" aria-label="Review email">
      <h4 className="break-words font-semibold">{subject}</h4>
      <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{body}</p>
    </article> : <>
      {!repliesOnly && <label className="block font-medium">Approved template
        <select className={input} value={templateId ?? ''} onChange={event=>insertTemplate(Number(event.target.value))}>
          <option value="">Write a message</option>
          {templates.map(item => <option key={item.id} value={item.id}>{item.name} · v{item.version}</option>)}
        </select>
      </label>}
      <ErrorNotice message={library.error} />
      <label className="block font-medium">Subject
        <input className={input} required maxLength={thread ? undefined : 200} value={subject} readOnly={!!thread} onChange={event=>setSubject(event.target.value)} />
      </label>
      <label className="block font-medium">Message
        <textarea className={input} required rows={8} maxLength={16000} value={body} onChange={event=>setBody(event.target.value)} />
      </label>
      {!thread && subject.length > 200 && <p role="alert">Shorten the subject to 200 characters.</p>}
      {body.length > 16000 && <p role="alert">Shorten the message to 16,000 characters.</p>}
    </>}
    <p className="text-xs text-slate-600">The team signature and email preferences link are added automatically.</p>
    <FileInput files={files} onChange={setFiles} attached={template?.attachments} disabled={!!reviewId} />
    <div className="flex flex-wrap items-center gap-2">
      {reviewId ? <>
        <button type="button" className={primary} disabled={busy || !valid || !canSend || !enabled} onClick={()=>void send()}>
          <Send className="h-4 w-4" aria-hidden="true" />{busy ? 'Sending…' : retryOnly ? 'Retry same request' : 'Send email'}
        </button>
        {!retryOnly && <button type="button" className={button} disabled={busy} onClick={()=>{setProblem(null); setReviewId(null)}}>Edit message</button>}
      </> : <button type="submit" className={primary} disabled={!valid}>Review email</button>}
      <button type="button" className={button} disabled={busy} onClick={onCancel}>Cancel</button>
    </div>
  </form>
}

export default function LeadMailboxComposer({ target, recipients, thread, enabled, onSent, onCancel }: {
  target?: Target; recipients: Recipient[]; thread?: Thread; enabled: boolean; onSent: (result: Delivery) => void; onCancel: () => void
}) {
  const [contact, setContact] = useState<Contact | null>(null)
  const [selected, setSelected] = useState('')
  const lookup = useRead<ThreadPage>(contact ? threadUrl('all', contact) : null)
  const choices = (contact ? lookup.data?.recipients || [] : recipients)
    .filter(r => r.email && (!thread || sameEmail(thread.contactEmail,r.email)))
  const key = (r: Recipient) => `${labelKey(r)}:${r.email}`
  const recipient = selected ? choices.find(r=>key(r)===selected) : contact ? choices.find(r=>sameEmail(r.email,contact.email)) : choices.length===1 ? choices[0] : undefined
  if (!target && !thread && !contact) return <div className="space-y-3">
    <ContactPicker onPick={setContact} />
    <button type="button" className={button} onClick={onCancel}>Cancel</button>
  </div>
  if (lookup.loading) return <Loading label="Checking the recipient…" />
  return <div className="space-y-3">
    <ErrorNotice message={lookup.error} />
    {choices.length > 1 && !recipient ? <label className="block font-medium">Choose the adult recipient
      <select className={input} value="" onChange={event=>setSelected(event.target.value)}>
        <option value="">Select an adult contact</option>
        {choices.map(r => <option value={key(r)} key={key(r)}>{r.name} · {r.email}</option>)}
      </select>
    </label> : recipient ? <>
      <div className="min-w-0 border-b pb-3 text-sm"><span className="text-slate-600">To </span><strong>{recipient.name}</strong> · <span className="break-all">{recipient.email}</span></div>
      <Editor key={key(recipient)} recipient={recipient} thread={thread} enabled={enabled} onSent={onSent} onCancel={onCancel} />
    </> : <p>No matching adult email is available. Check the family contact and guardian details.</p>}
    {!recipient && <button type="button" className={button} onClick={onCancel}>Cancel</button>}
  </div>
}
