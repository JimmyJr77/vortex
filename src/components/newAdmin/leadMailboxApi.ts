import type { CRMCommunicationTarget } from './CRMCommunication'

export const mailbox = '/api/admin/new-admin/lead-mailbox'
export type MailboxConnection = {
  canManage: boolean; configured: boolean; clientReady: boolean; connected: boolean; address: string
  label: string; connectedAt: string | null; autoSync: boolean; sendingEnabled: boolean
  mode: 'oauth' | 'environment' | 'none'; redirectUri: string
}
export type Target = CRMCommunicationTarget
export type Contact = Target & { name: string; email: string }
export type Recipient = Contact & { preference: 'opted_in' | 'opted_out' | 'unknown' | 'suppressed'; eligible: boolean; reason: string | null }
export type Attachment = { id: number; name: string; type: string; size: number }
export type Template = {
  id: number; name: string; subject: string; body: string; version: number
  status: 'draft' | 'approved' | 'retired'; attachments: Attachment[]; builtIn: boolean
}
export type TemplateList = { rows: Template[]; canApprove: boolean }
export type Thread = {
  id: number; subject: string; contactEmail: string; updatedAt: string; unread: boolean; needsReply: boolean
  reviewStatus: 'linked' | 'review' | 'ignored'; target: Target | null; snippet: string
}
export type Folder = 'inbox' | 'sent' | 'unmatched' | 'all'
export type ThreadPage = {
  configured: boolean; sendingEnabled: boolean; canTriage: boolean; lastSyncAt: string | null; syncError: string | null; address: string
  rows: Thread[]; total: number; page: number; pageSize: number; recipients: Recipient[]
}
export type Message = {
  id: number; direction: 'incoming' | 'outgoing'; status: 'sent' | 'received' | 'sending' | 'failed' | 'uncertain'
  occurredAt: string; fromEmail: string; toEmail: string; actorName: string | null; subject: string; body: string; attachments: Attachment[]
}
export type Conversation = { thread: Thread; messages: Message[]; recipients: Recipient[] }
export type Delivery = { threadId: number; messageId: number; status: Message['status'] }
export type ThreadAction = { unread?: boolean; needsReply?: boolean; seenThrough?: string; action?: 'link' | 'ignore' | 'create_lead'; target?: Target; firstName?: string; lastName?: string; adultConfirmed?: boolean }
export const targetRef = ({kind, id}: Target) => ({kind, id})
export const labelKey = ({kind, id}: Target) => `${kind}:${id}`
export const sameEmail = (a?: string | null, b?: string | null) => !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase()
export const threadUrl = (folder: Folder, target?: Target, page = 1, search = '') => {
  const query = new URLSearchParams({ folder, page: String(page) })
  if (target) { query.set('kind', target.kind); query.set('id', String(target.id)) }
  if (search) query.set('search', search)
  return `${mailbox}/threads?${query}`
}
const timestamp = new Intl.DateTimeFormat('en-US', {dateStyle: 'medium', timeStyle: 'short'})
export const formatMailTime = (value?: string | null) => value && Number.isFinite(Date.parse(value)) ? timestamp.format(new Date(value)) : '—'
export function attachmentProblem(files: File[], existing: Attachment[] = []) {
  const all = [...files, ...existing]
  if (all.length > 3 || all.reduce((sum, file) => sum + file.size, 0) > 4 * 1024 * 1024) return 'Choose up to three files totaling 4 MB, including any files in the template.'
  if (files.some(file => !file.size || !['application/pdf','image/jpeg','image/png','text/plain'].includes(file.type))) return 'Choose a nonempty PDF, PNG, JPEG or text file.'
  return null
}
export async function encodeFiles(files: File[]) {
  return Promise.all(files.map(async file => {
    const base64 = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result).split(',')[1])
      reader.onerror = reader.onabort = () => reject(new Error(`Unable to read ${file.name}.`))
      reader.readAsDataURL(file)
    })
    return {name: file.name, type: file.type, base64}
  }))
}
