import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { escapeHtml, htmlText } from '../email/emailHtml.js'

export const followUpCategory = 'lead_follow_up'
const apiPath = '/api/crm-follow-up'
const defaultApiOrigin = 'https://vortex-backend-qybl.onrender.com'
const followUpHost = 'https://email-assets.vortexathletics.com'

export function followUpApiOrigin() {
  const url = new URL(process.env.CRM_FOLLOW_UP_API_ORIGIN || defaultApiOrigin)
  if (url.protocol !== 'https:' || url.href !== `${url.origin}/`) {
    throw new Error('CRM_FOLLOW_UP_API_ORIGIN must be an HTTPS origin.')
  }
  return url.origin
}

function destination(href, variant) {
  const url = new URL(href.replaceAll('&amp;', '&'))
  const isFlyer = url.origin === followUpHost && /^\/email\/follow-up-[\d-]+\/vortex-info-packet-[a-f0-9]+\.pdf$/.test(url.pathname)
  if (isFlyer) return { key: 'flyer', url: url.href }
  const isVortex = ['https://vortexathletics.com', 'https://www.vortexathletics.com'].includes(url.origin)
  const sameCampaign = url.searchParams.get('utm_campaign') === `post_${variant}_follow_up`
  const content = url.searchParams.get('utm_content')
  if (!isVortex || !sameCampaign || !/^link_\d{2}$/.test(content || '')) return null
  const key = url.pathname === '/enroll' ? 'enrollment'
    : url.hash === '#open-free-trial-from-navigation' ? 'free_trial'
    : url.pathname === '/' && !url.hash ? 'website' : null
  return key ? { key: `${key}_${content.slice(-2)}`, url: url.href } : null
}

function makeTemplate(variant) {
  const html = readFileSync(new URL(`../email/templates/crm-follow-up/${variant}.html`, import.meta.url), 'utf8')
  const subject = html.match(/<title>([^<]+)<\/title>/)?.[1]
  if (!subject) throw new Error(`Missing CRM follow-up subject: ${variant}`)
  const links = Object.fromEntries(Array.from(html.matchAll(/<a\b[^>]*\bhref="([^"]+)"/g))
    .map(([, href]) => destination(href, variant)).filter(Boolean).map(link => [link.key, link.url]))
  const version = createHash('sha256').update(html).digest('hex').slice(0, 16)
  return Object.freeze({ html, subject, links: Object.freeze(links), version })
}

export const followUpTemplates = Object.freeze({ inquiry: makeTemplate('inquiry'), trial: makeTemplate('trial') })

export function renderFollowUp(variant, token) {
  const template = followUpTemplates[variant]
  const unsubscribeUrl = token ? `${followUpApiOrigin()}${apiPath}/unsubscribe/${token}` : null
  const html = template.html.replace('<body ', '<body data-vortex-newsletter="follow-up" ')
    .replace(/<a\b[^>]*\bhref="([^"]+)"/g, (tag, href) => {
    const link = destination(href, variant)
    if (!token || !link) return tag
    return tag.replace(href, `${followUpApiOrigin()}${apiPath}/click/${token}/${link.key}`)
  }).replace('</body>', () => {
    const preference = unsubscribeUrl ? `<a href="${escapeHtml(unsubscribeUrl)}" style="color:#555555;">Unsubscribe from Vortex follow-up emails</a>`
      : 'Unsubscribe from Vortex follow-up emails'
    return `<p style="margin:0;padding:4px 16px 24px;color:#555555;font:13px/20px Arial,sans-serif;text-align:center;">${preference}</p>\n</body>`
  })
  return { subject: template.subject, templateVersion: template.version, html, text: htmlText(html), unsubscribeUrl }
}
