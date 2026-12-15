import { useEffect, useState } from 'react'
import { ExternalLink } from 'lucide-react'
import { request, useRead } from './api'
import { mailbox, formatMailTime, type MailboxConnection } from './leadMailboxApi'
import { button, Dialog, ErrorNotice, primary } from './shared'

export default function LeadMailboxConnection({ revision, onRefresh }: { revision: number; onRefresh: () => void }) {
  const { data, loading, error } = useRead<MailboxConnection>(mailbox + '/connection', revision)
  const [confirm, setConfirm] = useState(false)
  const [busy, setBusy] = useState(false)
  const [pending, setPending] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const [notice, setNotice] = useState('')

  useEffect(() => {
    if (!pending) return
    const recheck = () => {
      if (document.visibilityState !== 'visible') return
      setPending(false)
      onRefresh()
    }
    window.addEventListener('focus', recheck)
    document.addEventListener('visibilitychange', recheck)
    return () => {
      window.removeEventListener('focus', recheck)
      document.removeEventListener('visibilitychange', recheck)
    }
  }, [pending, onRefresh])

  async function connect() {
    if (busy || !data?.canManage || !data.clientReady || data.mode === 'environment') return
    setProblem(null)
    setNotice('')
    // Open synchronously while the click still has user activation. Detach
    // the opener before navigating and never relay credentials via postMessage.
    const tab = window.open('about:blank', '_blank')
    if (!tab) {
      setProblem('Allow pop-ups for this site and try connecting again.')
      return
    }
    tab.opener = null
    setBusy(true)
    try {
      const { url } = await request<{ url: string }>(mailbox + '/authorize', { method: 'POST', body: '{}' })
      const destination = new URL(url)
      if (destination.origin !== 'https://accounts.google.com' || !/^\/o\/oauth2\/(v2\/)?auth$/.test(destination.pathname)
        || destination.username || destination.password || tab.closed) {
        throw new Error('Unable to open Google authorization. Please try again.')
      }
      setPending(true)
      tab.location.replace(destination.href)
    } catch (cause) {
      tab.close()
      setPending(false)
      setProblem(cause instanceof Error ? cause.message : 'Unable to start Google authorization.')
    } finally { setBusy(false) }
  }

  async function disconnect() {
    if (busy || !data?.canManage || data.mode !== 'oauth') return
    setBusy(true)
    setProblem(null)
    setNotice('')
    setConfirm(false)
    try {
      const result = await request<{ disconnected: boolean; revoked: boolean }>(mailbox + '/disconnect', { method: 'POST', body: '{}' })
      if (!result.disconnected) throw new Error('Gmail could not be disconnected. Check the connection and try again.')
      setNotice(result.revoked ? 'Gmail disconnected. Saved conversations are still available.'
        : 'Gmail disconnected from Vortex. Remove the remaining app access in your Google Account settings.')
      setPending(false)
      onRefresh()
    } catch (cause) {
      setProblem(cause instanceof Error ? cause.message : 'Unable to disconnect Gmail.')
    } finally { setBusy(false) }
  }

  if (loading) return <p role="status" className="text-slate-600">Checking Gmail connection…</p>
  if (error) return <ErrorNotice message={error} onRetry={onRefresh} />
  if (!data) return null
  if (!data.canManage && data.mode !== 'environment') {
    return <p className="rounded-lg bg-slate-100 p-3 text-slate-700">
      {data.configured ? 'Gmail connected.' : 'The team mailbox is disconnected. Saved conversations and message previews are available.'}
    </p>
  }
  const connected = data.connected || (data.mode === 'environment' && data.configured)
  return <section aria-label="Gmail connection" className="space-y-2 rounded-xl border border-slate-200 bg-slate-50 p-4">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="min-w-0 space-y-1">
        <h4 className="font-semibold text-slate-950">{connected ? 'Gmail connected' : data.clientReady ? 'Google authorization required' : 'Google setup required'}</h4>
        {connected ? <>
          <p className="text-slate-700">{data.autoSync ? 'Automatic sync on' : 'Manual sync only'} · {data.sendingEnabled ? 'Sending enabled' : 'Sending disabled'}
            {data.connectedAt && ' · Connected ' + formatMailTime(data.connectedAt)}</p>
          {data.mode === 'environment' && <p>Manage this connection in the server settings.</p>}
        </> : data.clientReady
          ? <p className="max-w-2xl break-words text-slate-700">Sign in as <strong>{data.address}</strong> in the Google tab and allow Vortex to read and send mail. Then return here to check the connection.</p>
          : <p className="max-w-2xl text-slate-700">Set up the Google OAuth web client on the server before connecting the team account.</p>}
      </div>
      <div className="flex flex-wrap gap-2">
        {data.canManage && data.clientReady && data.mode !== 'environment' && <button type="button" className={connected ? button : primary}
          disabled={busy || pending} onClick={() => void connect()}>
          <ExternalLink className="h-4 w-4" aria-hidden="true" />{connected ? 'Reconnect Gmail' : 'Connect Google account'}
        </button>}
        {data.canManage && data.mode === 'oauth' && <button type="button" className={button} disabled={busy || pending} onClick={() => setConfirm(true)}>Disconnect Gmail</button>}
        {(!connected || pending || !data.sendingEnabled || !data.autoSync) && <button type="button" className={button} disabled={busy}
          onClick={() => { setPending(false); setProblem(null); onRefresh() }}>Check connection</button>}
      </div>
    </div>
    {!data.clientReady && data.mode !== 'environment' && <details>
      <summary className="cursor-pointer font-medium">Google setup details</summary>
      <p className="mt-2">Enable the Gmail API and register the following authorized redirect URI for the web client.</p>
      <code className="block break-all py-2">{data.redirectUri}</code>
      <p>Save the client ID and secret as <code>LEAD_MAIL_CLIENT_ID</code> and <code>LEAD_MAIL_CLIENT_SECRET</code> in Render. Redeploy the backend, then check the connection here.</p>
    </details>}
    {connected && <p className="text-slate-600">Use the <strong>{data.label}</strong> label in Gmail for new lead conversations. Vortex also follows replies to connected threads.</p>}
    {pending && <p role="status">Waiting for Google authorization. If you closed the tab, check the connection to try again.</p>}
    {notice && <p role="status" className="font-medium">{notice}</p>}
    <ErrorNotice message={problem} />
    {confirm && <Dialog title="Disconnect Gmail?" onClose={() => setConfirm(false)}>
      <p className="break-words">This stops sync and sending through {data.address} for everyone in Vortex. Saved messages and attachments will remain available.</p>
      <div className="mt-4 flex flex-wrap gap-2">
        <button type="button" className={button} onClick={() => setConfirm(false)}>Cancel</button>
        <button type="button" className={primary} onClick={() => void disconnect()}>Confirm disconnect</button>
      </div>
    </Dialog>}
  </section>
}
