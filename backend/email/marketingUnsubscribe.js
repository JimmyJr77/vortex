/**
 * Marketing one-click unsubscribe (RFC 8058).
 *
 * Tokens are opaque, scoped, and do NOT contain the recipient's email in the URL — the
 * address is AES-GCM encrypted inside the token. Unsubscribing adds a `marketing`-scope
 * suppression only; it never disables account-security/transactional mail.
 *
 * A GET is a confirmation page only. Mailbox scanners must never opt out a family.
 */

import crypto from 'crypto'
import { addSuppression } from './emailDeliveryStore.js'
import { normalizeEmail, isValidEmail } from './emailAddress.js'
import { escapeHtml } from './emailHtml.js'

const developmentSecret = crypto.randomBytes(32).toString('hex')

function key() {
  const secret = process.env.JWT_SECRET || developmentSecret
  return crypto.createHash('sha256').update(`unsub:${secret}`).digest()
}

/** Build an opaque token encoding { email, scope }. */
export function makeUnsubscribeToken(email, scope = 'marketing') {
  const payload = JSON.stringify({ e: normalizeEmail(email), s: scope })
  const iv = crypto.randomBytes(12)
  const cipher = crypto.createCipheriv('aes-256-gcm', key(), iv)
  const enc = Buffer.concat([cipher.update(payload, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return Buffer.concat([iv, tag, enc]).toString('base64url')
}

/** Decode an opaque token. Returns null on tamper/invalid. */
export function readUnsubscribeToken(token) {
  try {
    const buf = Buffer.from(String(token || ''), 'base64url')
    const iv = buf.subarray(0, 12)
    const tag = buf.subarray(12, 28)
    const enc = buf.subarray(28)
    const decipher = crypto.createDecipheriv('aes-256-gcm', key(), iv)
    decipher.setAuthTag(tag)
    const out = Buffer.concat([decipher.update(enc), decipher.final()]).toString('utf8')
    const obj = JSON.parse(out)
    if (!obj?.e || !isValidEmail(obj.e) || obj.s !== 'marketing') return null
    return { email: obj.e, scope: obj.s || 'marketing' }
  } catch {
    return null
  }
}

export function unsubscribeUrl(email, scope = 'marketing') {
  const origin = new URL(process.env.CRM_FOLLOW_UP_API_ORIGIN || 'https://vortex-backend-qybl.onrender.com')
  if (origin.protocol !== 'https:') throw new Error('Email preferences require an HTTPS API origin.')
  return `${origin.origin}/email/unsubscribe/${makeUnsubscribeToken(email, scope)}`
}

export function addPreferenceFooter({ text, html }, url) {
  const label = 'Unsubscribe from optional Vortex emails'
  const footer = `<p style="font:13px/1.5 Arial,sans-serif"><a href="${escapeHtml(url)}">${label}</a>. Account and service notices continue.</p>`
  const marker = '<!-- vortex-email-footer:end -->'
  const result = html.includes(marker) ? html.replace(marker, marker + footer)
    : /<\/body>/i.test(html) ? html.replace(/<\/body>/i, footer + '</body>') : html + footer
  return { text: `${text}\n\n${label}: ${url}\nAccount and service notices continue.`, html: result }
}

/**
 * Idempotent unsubscribe. Returns { ok } regardless of whether already suppressed
 * (idempotent by design). Never throws to the caller for a known token.
 */
export async function applyUnsubscribe(token) {
  const decoded = readUnsubscribeToken(token)
  if (!decoded) return { ok: false, reason: 'invalid_token' }
  const result = await addSuppression(decoded.email.toLowerCase(), {
    scope: 'marketing',
    reason: 'unsubscribe',
    source: 'one_click',
    detail: null,
  })
  return result.ok || result.skipped ? { ok: true } : { ok: false, reason: 'unavailable' }
}

/**
 * Register the one-click unsubscribe endpoints.
 * POST performs the unsubscribe directly (no login, no second confirmation).
 */
export function registerEmailUnsubscribeRoutes(app) {
  app.use('/email/unsubscribe/:token', (req,res,next) => {
    res.set({ 'Cache-Control':'private, no-store', 'Referrer-Policy':'same-origin', 'X-Robots-Tag':'noindex, nofollow' })
    next()
  })
  // RFC 8058 one-click POST target.
  app.post('/email/unsubscribe/:token', async (req, res) => {
    const result = await applyUnsubscribe(req.params.token)
    if (result.reason === 'unavailable') return res.status(503).send('Temporarily unavailable. Please try again.')
    res.status(result.ok ? 200 : 400).send(result.ok ? 'You have been unsubscribed from optional Vortex emails. Account and service notices continue.' : 'Unsubscribe link is invalid.')
  })

  app.get('/email/unsubscribe/:token', (req, res) => {
    if (!readUnsubscribeToken(req.params.token)) return res.status(400).send('Unsubscribe link is invalid.')
    res.type('html').send(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
      <title>Vortex email preferences</title><main><h1>Vortex email preferences</h1>
      <p>Account and service notices will continue.</p><form method="post"><button type="submit">Unsubscribe from optional Vortex emails</button></form></main></html>`)
  })
}
