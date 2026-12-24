import { parsePhoneNumberFromString } from 'libphonenumber-js/min'
import { normalizePhoneNumber } from '../phoneNumbers.js'

export const JOB_PHONE_FORMAT_ERROR = 'Enter a 10-digit US phone number or an international number with + and the country code, such as +852 5123 4567.'

export function normalizeJobApplicationPhone(value) {
  if (typeof value !== 'string') return null
  const phone = value.trim()
  // Keep domestic and +1 contacts in the same format as existing applications.
  const domestic = normalizePhoneNumber(phone)
  if (domestic || !phone.startsWith('+') || phone.startsWith('+1')) return domestic

  if (!/^\+[1-9][\d().\p{Zs}-]*\d$/u.test(phone) || phone.replace(/\D/g, '').length > 15) return null
  const parsed = parsePhoneNumberFromString(phone, { extract: false })
  return parsed?.isValid() ? parsed.number : null
}
