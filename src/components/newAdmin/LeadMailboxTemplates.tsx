import { useState, type FormEvent } from 'react'
import { Check, FilePlus2, Pencil } from 'lucide-react'
import { request, useRead } from './api'
import { button, Empty, ErrorNotice, input, Loading, primary, Status } from './shared'
import { AttachedFiles, FileInput } from './LeadMailboxFiles'
import { attachmentProblem, encodeFiles, mailbox, type Template, type TemplateList } from './leadMailboxApi'

function TemplateEditor({ base, onCancel, onSave }: {
  base?: Template; onCancel: () => void; onSave: (draft: Template) => void
}) {
  const [name, setName] = useState(base?.name || '')
  const [subject, setSubject] = useState(base?.subject || '')
  const [body, setBody] = useState(base?.body || '')
  const [files, setFiles] = useState<File[]>([])
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  async function save(event: FormEvent) {
    event.preventDefault()
    if (busy || attachmentProblem(files)) return
    setBusy(true); setProblem(null)
    try {
      const data = await request<{template: Template}>(`${mailbox}/templates`, {method:'POST', body:JSON.stringify({
        templateId: base?.id, name: name.trim(), subject: subject.trim(), body: body.trim(), attachments: await encodeFiles(files),
      })})
      onSave(data.template)
    } catch (error) {
      setProblem(error instanceof Error ? error.message : 'Could not save this draft.')
    } finally { setBusy(false) }
  }
  return <form onSubmit={save} aria-label="Template editor" className="space-y-4 rounded-xl border border-slate-200 bg-white p-4">
    <h4 className="text-base font-semibold">{base ? 'Create a new version' : 'Create a template'}</h4>
    <fieldset className="grid gap-3" disabled={busy}>
      <label className="font-medium">Template name<input className={input} required maxLength={100} value={name} onChange={e=>setName(e.target.value)} /></label>
      <label className="font-medium">Subject<input className={input} required maxLength={200} value={subject} onChange={e=>setSubject(e.target.value)} /></label>
      <label className="font-medium">Email body<textarea className={input} required rows={9} maxLength={16000} value={body} onChange={e=>setBody(e.target.value)} /></label>
      <p className="text-xs text-slate-600">Personalize with {'{{firstName}}'}, {'{{name}}'} or {'{{email}}'}. Vortex adds the team signature and email preferences link.</p>
      {!!base?.attachments?.length && <p className="text-sm font-medium text-amber-800">Attach the files for this version. Previous files stay with the older version.</p>}
      <FileInput files={files} onChange={setFiles} />
    </fieldset>
    <ErrorNotice message={problem} />
    <div className="flex flex-wrap gap-2">
      <button type="submit" className={primary} disabled={busy || !name.trim() || !subject.trim() || !body.trim()}>{busy ? 'Saving…' : 'Save draft'}</button>
      <button type="button" className={button} disabled={busy} onClick={onCancel}>Cancel</button>
    </div>
  </form>
}

export default function LeadMailboxTemplates({ revision }: { revision: number }) {
  const [version, setVersion] = useState(0)
  const [editing, setEditing] = useState<Template | 'new' | null>(null)
  const [selected, setSelected] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const [notice, setNotice] = useState('')
  const [showRetired, setShowRetired] = useState(false)
  const {data, loading, error} = useRead<TemplateList>(`${mailbox}/templates`, revision + version)
  const templates = data?.rows?.filter(t => showRetired || t.status !== 'retired') || []
  const current = templates.find(t => t.id === selected) ?? templates[0]
  const refresh = () => setVersion(v => v + 1)
  async function update(template: Template, status: 'approved' | 'retired') {
    if (busy || !data?.canApprove) return
    if (status === 'retired' && !window.confirm(`Retire “${template.name}” version ${template.version}? It will no longer appear in new messages.`)) return
    setProblem(null); setNotice(''); setBusy(true)
    try {
      await request(`${mailbox}/templates/${template.id}`, {method:'PATCH', body: JSON.stringify({status})})
      setNotice(status === 'approved' ? 'Version approved for team use.' : 'Version retired.')
      refresh()
    } catch (error) {
      setProblem(error instanceof Error ? error.message : 'Could not change the template status.')
    } finally { setBusy(false) }
  }
  return <section aria-label="Email template library" className="space-y-4 text-sm">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div><h3 className="text-lg font-semibold">Email templates</h3>
        <p className="text-slate-600">Only approved versions are available when writing to a family.</p>
      </div>
      {!editing && <div className="flex flex-wrap items-center gap-4">
        <label className="flex items-center gap-2"><input type="checkbox" checked={showRetired} onChange={event=>setShowRetired(event.target.checked)} />Show retired</label>
        <button type="button" className={primary} onClick={() => {setEditing('new'); setNotice('')}}><FilePlus2 className="h-4 w-4" aria-hidden="true" />New template</button>
      </div>}
    </div>
    {notice && <p role="status" className="font-medium text-emerald-800">{notice}</p>}
    <ErrorNotice message={problem || error} onRetry={error ? refresh : undefined} />
    {editing ? <TemplateEditor base={editing === 'new' ? undefined : editing} onCancel={() => setEditing(null)} onSave={draft => {
      setEditing(null); setSelected(draft.id); setNotice('Draft saved for approval.'); refresh()
    }} /> : loading ? <Loading label="Loading templates…" /> : current ? <div className="grid min-w-0 items-start gap-4 lg:grid-cols-[minmax(15rem,30%)_minmax(0,1fr)]">
      <div className="min-w-0 divide-y overflow-hidden rounded-xl border border-slate-200 bg-white">
        {templates.map(t => <button key={t.id} type="button" aria-pressed={current.id===t.id} disabled={busy}
          className="block w-full p-3 text-left hover:bg-slate-50 aria-pressed:bg-slate-100" onClick={() => {setSelected(t.id); setProblem(null); setNotice('')}}>
          <span className="block break-words font-semibold text-slate-950">{t.name}</span>
          <span className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-600"><Status value={t.status} />Version {t.version}</span>
        </button>)}
      </div>
      <article aria-label="Template preview" className="min-w-0 space-y-4 rounded-xl border border-slate-200 bg-white p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0"><h4 className="break-words text-base font-semibold">{current.name}</h4>
            <p className="mt-1 text-xs text-slate-600">{current.builtIn ? 'Vortex template · ' : ''}Version {current.version} · {current.status}</p></div>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={button} disabled={busy} onClick={() => {setEditing(current); setNotice('')}}><Pencil className="h-4 w-4" aria-hidden="true" />New version</button>
            {data?.canApprove && current.status === 'draft' && <button type="button" className={primary} disabled={busy} onClick={()=>void update(current, 'approved')}><Check className="h-4 w-4" aria-hidden="true" />Approve version</button>}
            {data?.canApprove && !current.builtIn && current.status !== 'retired' && <button type="button" className={button} disabled={busy} onClick={()=>void update(current, 'retired')}>Retire</button>}
          </div>
        </div>
        <h5 className="break-words border-t pt-4 font-semibold">{current.subject}</h5>
        <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{current.body}</p>
        <AttachedFiles files={current.attachments} template />
      </article>
    </div> : !error && <Empty>There are no templates in this view.</Empty>}
  </section>
}
