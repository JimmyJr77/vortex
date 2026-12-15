import { sendEmail } from './sendEmail.js'
import { emailButtonHtml, escapeHtml, preheaderHtml } from './emailHtml.js'
import { publicAppUrl } from './publicAppUrl.js'

export function billingPayerRequestUrl(request, token) {
  return `${publicAppUrl()}/billing/request?request=${request.id}&token=${encodeURIComponent(token)}`
}

export async function sendBillingPayerRequestEmail({ request, token, password, payerName, send = sendEmail }) {
  const url = billingPayerRequestUrl(request, token)
  const amount = `$${(request.amount_cents / 100).toFixed(2)}`
  const expires = new Date(request.expires_at).toLocaleString('en-US', { timeZone: 'America/New_York', timeZoneName: 'short' })
  const instructions = 'Use the temporary login below to open this billing request. Choose your permanent username and a new password, verify your family information, then add a payment card and review and submit your payment. Your existing password keeps working until you complete this setup.'
  const terms = `Requested payment: ${amount}. You will see the current amount before paying. This temporary login expires ${expires} and only opens this billing request.`
  const message=String(request.admin_message||'')
  const coverage=(request.charge_selection||[]).map(row=>`${new Date(`${row.billingMonth}-01T12:00:00Z`).toLocaleDateString('en-US',{month:'long',year:'numeric',timeZone:'UTC'})} · ${row.memberName} · ${row.description}${row.creditAppliedCents ? ` · Existing credit applied: $${(row.creditAppliedCents/100).toFixed(2)}` : ''}`)
  const coverageText=coverage.length ? ['Selected bills:',...coverage.map(line=>`- ${line}`),'Payments apply only to these bills, in service-date order. Any unpaid remainder stays on your account.'].join('\n') : ''
  return send({ to: request.recipient_email, category: 'billing_payer_request', templateVersion: 'billing_payer_setup_v2',
    memberId: request.payer_member_id,
    subject: `Set up your account and pay ${amount} — Vortex Athletics`,
    idempotencyKey: `billing-payer-request:${request.id}`,
    text: [`Hi ${payerName},`, '', ...(message ? ['Message from Vortex:',message,''] : []),
      ...(coverageText ? [coverageText,''] : []),instructions, '', `Temporary login: ${request.login_identifier}`,
      `Temporary password: ${password}`, `Open billing request: ${url}`, '', terms, '', 'Vortex Athletics'].join('\n'),
    html: `${preheaderHtml(`Verify your family account and review your ${amount} payment.`)}
      <p>Hi ${escapeHtml(payerName)},</p>
      ${message ? `<p><strong>Message from Vortex</strong></p><p>${escapeHtml(message).replace(/\r?\n/g,'<br>')}</p>` : ''}
      ${coverage.length ? `<p><strong>Selected bills</strong></p><ul>${coverage.map(line=>`<li>${escapeHtml(line)}</li>`).join('')}</ul><p>Payments apply only to these bills, in service-date order. Any unpaid remainder stays on your account.</p>` : ''}
      <p>${escapeHtml(instructions)}</p>
      <p><strong>Temporary login:</strong> ${escapeHtml(request.login_identifier)}<br>
      <strong>Temporary password:</strong> ${escapeHtml(password)}</p>
      ${emailButtonHtml('Review account and payment', url)}<p>${escapeHtml(terms)}</p>` })
}
