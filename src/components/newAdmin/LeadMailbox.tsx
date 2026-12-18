import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { ArrowLeft, Check, MailPlus, RefreshCw, Reply } from 'lucide-react'
import { allowed, request, useRead, useSearch, type Access } from './api'
import { button, Empty, ErrorNotice, input, Loading, Pager, primary, Status } from './shared'
import { ContactEmailPreferences } from './LeadEmailPreferences'
import LeadMailboxComposer, { ContactPicker } from './LeadMailboxComposer'
import { AttachedFiles } from './LeadMailboxFiles'
import LeadMailboxTemplates from './LeadMailboxTemplates'
import LeadMailboxConnection from './LeadMailboxConnection'
import { formatMailTime, labelKey, mailbox, sameEmail, targetRef, threadUrl, type Contact, type Conversation,
  type Delivery, type Folder, type Recipient, type Target, type Thread, type ThreadAction, type ThreadPage } from './leadMailboxApi'

type MailboxProps = { revision: number; target?: Target; compose?: boolean; onChanged?: () => void }
const folders: [Folder,string][] = [['inbox','Inbox'],['sent','Sent'],['unmatched','Needs review'],['all','All linked']]
const preference = { opted_in:'Opted in', opted_out:'Opted out', unknown:'No opt-in', suppressed:'Email blocked' }

function RecipientPreferences({ recipients, revision, onChanged }: { recipients: Recipient[]; revision: number; onChanged: () => void }) {
  const [active, setActive] = useState<string | null>(null)
  return <div className="space-y-2">
    {recipients.map(recipient => {
      const key = labelKey(recipient)
      return <div key={key} className="rounded-lg border border-slate-200 bg-white p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <p className="font-semibold text-slate-900">{recipient.name} · {preference[recipient.preference]}</p>
            <p className="break-all text-slate-600">{recipient.email}</p>
          </div>
          <button type="button" className={button} aria-expanded={active===key} onClick={()=>setActive(active===key ? null : key)}>
            {active===key ? 'Hide preferences' : 'Email preferences'}
          </button>
        </div>
        {active===key && <div className="mt-3 border-t pt-3"><ContactEmailPreferences contact={recipient} revision={revision} onChanged={onChanged} /></div>}
      </div>
    })}
  </div>
}

function Triage({ thread, onAction, busy }: { thread: Thread; onAction: (action: ThreadAction) => void; busy: boolean }) {
  const [mode, setMode] = useState<'link' | 'create' | 'ignore'>('link')
  const [candidate, setCandidate] = useState<Contact | null>(null)
  const [firstName, setFirst] = useState('')
  const [lastName, setLast] = useState('')
  const [adult, setAdult] = useState(false)
  function create(event: FormEvent) {
    event.preventDefault()
    if (adult && firstName.trim() && lastName.trim()) onAction({action:'create_lead', firstName:firstName.trim(), lastName:lastName.trim(), adultConfirmed:true})
  }
  return <section className="space-y-3 rounded-lg border border-amber-200 bg-amber-50 p-3" aria-label="Review conversation">
    <h5 className="font-semibold text-amber-950">Check the sender before sharing this conversation with staff.</h5>
    <div className="flex flex-wrap gap-2">
      <button type="button" className={mode==='link' ? primary : button} disabled={busy} onClick={()=>setMode('link')}>Find existing record</button>
      <button type="button" className={mode==='create' ? primary : button} disabled={busy} onClick={()=>setMode('create')}>New inquiry</button>
      <button type="button" className={mode==='ignore' ? primary : button} disabled={busy} onClick={()=>setMode('ignore')}>Unrelated</button>
    </div>
    {mode==='link' && (candidate ? <div className="space-y-2">
      <p className="break-words">Link this thread to <strong>{candidate.name}</strong> · {candidate.kind} #{candidate.id} · {candidate.email}?</p>
      <div className="flex flex-wrap gap-2"><button className={primary} type="button" disabled={busy} onClick={()=>onAction({action:'link',target:targetRef(candidate)})}>Link conversation</button>
        <button className={button} type="button" disabled={busy} onClick={()=>setCandidate(null)}>Choose another</button></div>
    </div> : <ContactPicker key={thread.id} initialEmail={thread.contactEmail} onPick={setCandidate} busy={busy} />)}
    {mode==='create' && <form className="space-y-3" onSubmit={create}>
      <p>Record an inquiry from <strong className="break-all">{thread.contactEmail}</strong>. This keeps their email preference unchanged.</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="font-medium">First name<input className={input} value={firstName} onChange={e=>setFirst(e.target.value)} required maxLength={50} /></label>
        <label className="font-medium">Last name<input className={input} value={lastName} onChange={e=>setLast(e.target.value)} required maxLength={50} /></label>
      </div>
      <label className="flex items-center gap-2"><input type="checkbox" required checked={adult} onChange={e=>setAdult(e.target.checked)} />I verified this sender is an adult contact or guardian.</label>
      <button type="submit" className={primary} disabled={!adult || busy || !firstName.trim() || !lastName.trim()}>Create lead from inquiry</button>
    </form>}
    {mode==='ignore' && <button type="button" className={button} disabled={busy} onClick={()=>onAction({action:'ignore'})}>Remove from lead review</button>}
  </section>
}

function Messages({ data, canTriage, onAction, busy, onReply, revision, onChanged }: {
  data: Conversation; canTriage: boolean; onAction: (action: ThreadAction) => void; busy: boolean
  onReply: () => void; revision: number; onChanged: () => void
}) {
  const {thread, messages, recipients} = data
  const contacts = recipients.filter(contact=>sameEmail(contact.email, thread.contactEmail))
  const linked = thread.reviewStatus === 'linked' && !!thread.target
  return <article aria-label="Email conversation" className="min-w-0 space-y-4 rounded-xl border bg-white p-4">
    <header className="space-y-2">
      <h4 className="break-words text-base font-semibold text-slate-950">{thread.subject || '(No subject)'}</h4>
      <p className="break-all text-slate-600">{thread.contactEmail}</p>
      <div className="flex flex-wrap gap-2">
        {linked && <button className={primary} type="button" onClick={onReply} disabled={busy || !contacts.length}><Reply className="h-4 w-4" aria-hidden="true" />Reply</button>}
        <button className={button} type="button" disabled={busy} onClick={()=>onAction(thread.unread
          ? {unread:false,seenThrough:thread.updatedAt} : {unread:true})}>{thread.unread ? 'Mark read' : 'Mark unread'}</button>
        {linked && <button className={button} type="button" disabled={busy} onClick={()=>onAction({needsReply:!thread.needsReply})}>
          {thread.needsReply ? <><Check className="h-4 w-4" aria-hidden="true" />Mark answered</> : 'Flag for reply'}
        </button>}
      </div>
    </header>
    {!linked && canTriage && <Triage thread={thread} onAction={onAction} busy={busy} />}
    {linked && (contacts.length ? <RecipientPreferences recipients={contacts} revision={revision} onChanged={onChanged} />
      : <p className="rounded-lg bg-amber-50 p-3 text-amber-900">No matching adult email was found. Verify this contact before replying.</p>)}
    <ol aria-label="Messages" className="space-y-3">
      {messages.map(message => {
        const sent = message.direction === 'outgoing'
        return <li key={message.id} className={`space-y-3 rounded-lg border p-3 ${sent ? 'border-blue-100 bg-blue-50/60' : 'border-slate-200 bg-slate-50'}`}>
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0"><p className="break-all font-semibold">{sent ? message.actorName || 'Team' : message.fromEmail}</p>
              <p className="break-all text-xs text-slate-600">To {message.toEmail}</p>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
              <time dateTime={message.occurredAt}>{formatMailTime(message.occurredAt)}</time>
              <Status value={message.status} />
            </div>
          </div>
          <p dir="auto" className="whitespace-pre-wrap [overflow-wrap:anywhere]">{message.body || 'No plain text was available.'}</p>
          <AttachedFiles files={message.attachments} />
        </li>
      })}
    </ol>
  </article>
}

function Inbox({ revision, target, compose = false, onChanged, canManageConnection = false }: MailboxProps & { canManageConnection?: boolean }) {
  const [version, setVersion] = useState(0)
  const [folder, setFolder] = useState<Folder>(target ? 'all' : 'inbox')
  const [page, setPage] = useState(1)
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<number | null>(null)
  const [writing, setWriting] = useState<'new'|'reply'|null>(compose ? 'new' : null)
  const [notice, setNotice] = useState('')
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const openedThread = useRef<number | null>(null)
  const search = useSearch(query)
  const list = useRead<ThreadPage>(threadUrl(folder, target, page, search), revision + version)
  const detail = useRead<Conversation>(selected ? `${mailbox}/threads/${selected}` : null, revision + version)
  const data = list.data
  const refresh = useCallback(() => setVersion(v=>v+1), [])
  const changed = useCallback(() => { refresh(); onChanged?.() }, [refresh,onChanged])
  const opened = detail.data?.thread
  useEffect(() => {
    if (!data || writing || !opened || opened.id!==selected || opened.reviewStatus!=='linked' || openedThread.current===opened.id) return
    openedThread.current=opened.id
    if (!opened.unread) return
    const action: ThreadAction = {unread:false,seenThrough:opened.updatedAt}
    void request(`${mailbox}/threads/${opened.id}`,{method:'PATCH',body:JSON.stringify(action)})
      .then(changed)
      .catch(error=>setProblem(error instanceof Error ? error.message : 'The conversation could not be marked as read.'))
  }, [data,writing,opened,selected,changed])
  function navigate(next: Folder) {
    setFolder(next); setSelected(null); setPage(1); setQuery(''); setProblem(null); setNotice('')
  }
  async function act(action?: ThreadAction) {
    if (busy || (action && !selected)) return
    setBusy(true); setProblem(null); setNotice('')
    try {
      if (action) {
        const result = await request<{thread: Thread}>(`${mailbox}/threads/${selected}`,{method:'PATCH',body:JSON.stringify(action)})
        if (action.action) {
          navigate('inbox')
          if (action.action !== 'ignore') setSelected(result.thread.id)
          setNotice(action.action === 'ignore' ? 'Removed from lead review.' : 'Conversation linked.')
        }
      } else {
        await request(`${mailbox}/sync`, {method:'POST'})
        setNotice('Mailbox synchronized.')
      }
      changed()
    } catch (error) {
      setProblem(error instanceof Error ? error.message : 'The mailbox could not be updated.')
    } finally { setBusy(false) }
  }
  function sent(result: Delivery) {
    setWriting(null); navigate(target ? 'all' : 'sent')
    setSelected(result.threadId)
    if (result.status === 'sent') setNotice('Email sent from the team mailbox.')
    else if (result.status === 'failed') setProblem('The mail service could not send this message. Review the conversation before retrying.')
    else setProblem('Delivery is unconfirmed. Check the conversation and Sent mailbox before trying again.')
    changed()
  }
  const reply = writing==='reply' ? detail.data : null
  const inbox = !writing && !selected
  return <section className="min-w-0 space-y-4 text-sm" aria-label="Team mailbox">
    <header className="flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0"><h3 className="break-all text-base font-semibold text-slate-950">{data?.address || 'Team mailbox'}</h3>
        {data?.configured && <p className="text-xs text-slate-600">{data.lastSyncAt ? `Last sync · ${formatMailTime(data.lastSyncAt)}` : 'No sync yet'}</p>}
      </div>
      {!writing && data && <div className="flex flex-wrap gap-2">
        {data.configured && !target && <button type="button" className={button} disabled={busy} onClick={()=>void act()}>
          <RefreshCw aria-hidden="true" className="h-4 w-4" />Sync mailbox
        </button>}
        <button type="button" className={primary} disabled={busy} onClick={() => {setWriting('new'); setNotice(''); setProblem(null)}}>
          <MailPlus aria-hidden="true" className="h-4 w-4" />Compose
        </button>
      </div>}
    </header>
    {!target && inbox && canManageConnection ? <LeadMailboxConnection revision={revision + version} onRefresh={refresh} />
      : data && (!data.configured || !data.sendingEnabled) && <p className="rounded-lg bg-slate-100 p-3 text-slate-700">
      {!data.configured ? 'The team mailbox is disconnected. Saved conversations and message previews are available.' : 'Sending is disabled. You can review messages and prepare a preview.'}
    </p>}
    {notice && <p role="status" className="font-medium text-emerald-800">{notice}</p>}
    <ErrorNotice message={problem || list.error || detail.error || data?.syncError || null} onRetry={list.error || detail.error ? refresh : undefined} />
    {selected && !writing && <button type="button" className={button} disabled={busy} onClick={()=>{setSelected(null); setNotice(''); setProblem(null)}}>
      <ArrowLeft aria-hidden="true" className="h-4 w-4" />Back to conversations
    </button>}
    {inbox && <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex flex-wrap gap-1" role="group" aria-label="Mailbox folders">
        {folders.filter(([key])=>key!=='unmatched' || (data?.canTriage && !target)).map(([key,label])=>
          <button type="button" key={key} className={key===folder ? primary : button} aria-pressed={key===folder} onClick={()=>navigate(key)}>{label}</button>)}
      </div>
      <input className={`${input} !mt-0 max-w-sm`} type="search" aria-label="Search conversations" placeholder="Search conversations" maxLength={200} value={query} onChange={e=>{setQuery(e.target.value); setPage(1)}} />
    </div>}
    {(list.loading || detail.loading) && <Loading label="Loading team mail…" />}
    {data && writing && (writing==='new' || reply) && <div className="space-y-4 rounded-xl border bg-white p-4">
      <h4 className="font-semibold">{reply ? 'Reply to conversation' : 'New email'}</h4>
      <LeadMailboxComposer target={target} recipients={reply?.recipients || data.recipients || []} thread={reply?.thread}
        enabled={data.configured && data.sendingEnabled} onSent={sent} onCancel={()=>setWriting(null)} />
    </div>}
    {data && !writing && detail.data && <Messages key={detail.data.thread.id} data={detail.data} revision={revision + version}
      canTriage={data.canTriage} onAction={action=>void act(action)} busy={busy} onChanged={changed}
      onReply={()=>{setWriting('reply'); setNotice(''); setProblem(null)}} />}
    {data && inbox && <>
      {target && <RecipientPreferences recipients={data.recipients || []} revision={revision + version} onChanged={changed} />}
      {data.rows?.length ? <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
        <ul aria-label="Conversations" className="divide-y divide-slate-100">
          {data.rows.map(thread=><li key={thread.id}>
            <button type="button" className="block w-full p-4 text-left hover:bg-slate-50" disabled={busy} onClick={()=>{
              openedThread.current=null; setSelected(thread.id); setProblem(null); setNotice('')
            }}>
              <span className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
                <span className="break-all font-semibold">{thread.contactEmail}</span>
                <time dateTime={thread.updatedAt} className="text-xs text-slate-600">{formatMailTime(thread.updatedAt)}</time>
              </span>
              <span className="mt-1 flex flex-wrap items-center gap-2">
                {thread.unread && <span className="rounded-full bg-blue-50 px-2 py-1 text-xs font-semibold text-blue-900">Unread</span>}
                {thread.needsReply && <span className="rounded-full bg-amber-50 px-2 py-1 text-xs font-semibold text-amber-900">Needs reply</span>}
                <span className={`break-words [overflow-wrap:anywhere] ${thread.unread ? 'font-semibold' : ''}`}>{thread.subject || '(No subject)'}</span>
              </span>
              <span className="mt-1 line-clamp-2 break-words text-slate-600">{thread.snippet}</span>
            </button>
          </li>)}
        </ul>
        {data.total > data.pageSize && <Pager data={{...data,totalPages:Math.ceil(data.total / data.pageSize)}} onPage={setPage} />}
      </div> : <Empty>{search ? 'No conversations match this search.' : folder==='unmatched' ? 'No conversations need review.' : 'No conversations in this folder.'}</Empty>}
    </>}
  </section>
}

// CRM gates this scoped entry point with its existing email manager permissions.
export function ContactMailbox(props: MailboxProps & {target: Target}) {
  return <Inbox key={labelKey(props.target)} {...props} />
}

export default function LeadMailbox({access, view = 'inbox', ...props}: MailboxProps & {access: Access; view?: 'inbox'|'templates'}) {
  if (!['members.view', 'members.edit', 'marketing.manage'].every(permission=>allowed(access,permission))) return <Empty>Team email access is required.</Empty>
  return view==='templates' ? <LeadMailboxTemplates revision={props.revision} />
    : <Inbox key={props.target ? labelKey(props.target) : 'team'} {...props} canManageConnection={allowed(access, 'admin_access.manage')} />
}
