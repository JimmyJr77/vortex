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
  return send({ to: request.recipient_email, category: 'billing_payer_request', templateVersion: 'billing_payer_setup_v1',
    memberId: request.payer_member_id,
    subject: `Set up your account and pay ${amount} — Vortex Athletics`,
    idempotencyKey: `billing-payer-request:${request.id}`,
    text: [`Hi ${payerName},`, '', instructions, '', `Temporary login: ${request.login_identifier}`,
      `Temporary password: ${password}`, `Open billing request: ${url}`, '', terms, '', 'Vortex Athletics'].join('\n'),
    html: `${preheaderHtml(`Verify your family account and review your ${amount} payment.`)}
      <p>Hi ${escapeHtml(payerName)},</p><p>${escapeHtml(instructions)}</p>
      <p><strong>Temporary login:</strong> ${escapeHtml(request.login_identifier)}<br>
      <strong>Temporary password:</strong> ${escapeHtml(password)}</p>
      ${emailButtonHtml('Review account and payment', url)}<p>${escapeHtml(terms)}</p>` })
}
