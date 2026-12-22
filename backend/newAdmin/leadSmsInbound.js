import { createHmac, timingSafeEqual } from 'node:crypto'
import express from 'express'
import { changeSmsPreference, smsKeyword, smsPhone } from './leadSmsConsent.js'
import { leadTwilioConnection } from './leadSalesTwilio.js'

export const leadSmsInboundPath = '/api/twilio/lead-sms'

export function validLeadSmsSignature(url, params, signature, token) {
  if (!url || !token || typeof signature !== 'string' ||
    !params || Object.values(params).some(value => typeof value !== 'string')) return false
  const signed = Object.keys(params).sort().reduce((value, key) => value + key + params[key], url)
  const expected = Buffer.from(createHmac('sha1', token).update(signed).digest('base64'))
  const actual = Buffer.from(signature)
  return actual.length === expected.length && timingSafeEqual(actual, expected)
}

export function registerLeadSmsInbound(app, pool, env = process.env) {
  app.post(leadSmsInboundPath, express.urlencoded({ extended: false, limit: '32kb', parameterLimit: 100 }), async (req, res) => {
    const facilityId = Number(env.LEAD_TWILIO_FACILITY_ID)
    const connection = Number.isSafeInteger(facilityId) && facilityId > 0 && leadTwilioConnection(facilityId, env)
    const expectedUrl = env.LEAD_TWILIO_INBOUND_URL
    const callback = URL.canParse(expectedUrl || '') ? new URL(expectedUrl) : null
    if (!connection || callback?.protocol !== 'https:' || !env.TWILIO_AUTH_TOKEN) return res.sendStatus(503)
    if (req.originalUrl !== callback.pathname + callback.search) return res.sendStatus(403)
    const params = req.body
    if (!validLeadSmsSignature(expectedUrl, params, req.get('x-twilio-signature'), env.TWILIO_AUTH_TOKEN) ||
      params.AccountSid !== connection.accountSid || smsPhone(params.To) !== connection.fromNumber ||
      !/^(SM|MM)[a-f0-9]{32}$/i.test(params.MessageSid || '')) return res.sendStatus(403)

    const phone = smsPhone(params.From)
    const keyword = ['STOP', 'START', 'HELP'].includes(params.OptOutType) ? params.OptOutType : smsKeyword(params.Body)
    try {
      if (phone && phone !== connection.fromNumber && (keyword === 'STOP' || keyword === 'START')) {
        await changeSmsPreference(pool, {
          facilityId, phone, optedIn: keyword === 'START', source: 'twilio', messageSid: params.MessageSid,
        })
      }
      return res.type('text/xml').send('<Response/>')
    } catch (error) {
      console.error('[lead-sms] preference webhook failed:', error.code)
      return res.sendStatus(500)
    }
  })
}
