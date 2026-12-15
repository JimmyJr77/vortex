import { useState } from 'react'
import { Download, Paperclip, X } from 'lucide-react'
import { adminApiRequest } from '../../utils/api'
import { button, ErrorNotice } from './shared'
import { attachmentProblem, mailbox, type Attachment } from './leadMailboxApi'

const sizeLabel = (size: number) => size >= 1024 * 1024 ? `${(size / 1024 / 1024).toFixed(1)} MB` : `${Math.ceil(size / 1024)} KB`

export function AttachedFiles({ files, template = false }: { files: Attachment[]; template?: boolean }) {
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  async function download(file: Attachment) {
    setProblem(null)
    setBusy(true)
    try {
      const response = await adminApiRequest(`${mailbox}/attachments/${file.id}${template ? '?template=1' : ''}`, {cache: 'no-store'})
      if (!response.ok) throw new Error('This file could not be downloaded.')
      const link = document.createElement('a')
      link.download = file.name.replace(/[\\/]/g, '_')
      link.href = URL.createObjectURL(await response.blob())
      link.click()
      window.setTimeout(() => URL.revokeObjectURL(link.href), 30_000)
    } catch (error) {
      setProblem(error instanceof Error ? error.message : 'Could not download the attachment.')
    } finally { setBusy(false) }
  }
  if (!files?.length) return null
  return <div className="mt-2 flex flex-wrap gap-2">
    {files.map(file => <button type="button" key={file.id} className={`${button} max-w-full`} onClick={() => void download(file)} disabled={busy}>
      <Download aria-hidden="true" className="h-4 w-4 shrink-0" />
      <span className="break-all">{file.name}</span><span className="shrink-0 text-xs text-slate-500">{sizeLabel(file.size)}</span>
    </button>)}
    <ErrorNotice message={problem} />
  </div>
}

export function FileInput({ files, onChange, attached = [], disabled = false }: {
  files: File[]; onChange: (files: File[]) => void; attached?: Attachment[]; disabled?: boolean
}) {
  const [error, setError] = useState<string | null>(null)
  return <div className="space-y-2">
    <AttachedFiles files={attached} template />
    {files.map((file, index) => <div key={index} className="flex items-center gap-3 break-all text-sm">
      <Paperclip aria-hidden="true" className="h-4 w-4 shrink-0" />{file.name} · {sizeLabel(file.size)}
      {!disabled && <button type="button" aria-label={`Remove ${file.name}`} className={button} onClick={() => {
        onChange(files.filter((_, i) => i !== index)); setError(null)
      }}><X className="h-4 w-4" aria-hidden="true" /></button>}
    </div>)}
    {!disabled && <div className="flex flex-wrap items-center gap-2">
      <label className="relative flex min-w-0 max-w-full cursor-pointer items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-800 focus-within:ring-2 focus-within:ring-red-500">
        <Paperclip aria-hidden="true" className="h-4 w-4" />Attach files
        <input className="absolute inset-0 w-full cursor-pointer opacity-0" type="file" multiple accept=".pdf,.png,.jpg,.jpeg,.txt" onChange={event => {
          const next = [...files, ...Array.from(event.target.files || [])]
          event.target.value = ''
          const problem = attachmentProblem(next, attached)
          setError(problem)
          if (!problem) onChange(next)
        }} />
      </label>
      <p className="text-xs text-slate-600">PDF, PNG, JPEG or TXT · 3 files · 4 MB total</p>
    </div>}
    <ErrorNotice message={error || attachmentProblem(files, attached)} />
  </div>
}
