import { getPhoneDigits } from '../phoneNumbers.js'

// A contact link alone is not permission to export a Vortex lead. Imported
// records are inherently KIN-first. For a pre-existing registration, require
// evidence of an earlier KIN record and an unambiguous contact match.
export const kinFirstSql = "(k.imported OR k.sales_snapshot->>'leadOrigin'='kin')"

export function identifyOrigin(sales, profile, lead, previous) {
  const earliest = [previous?.firstKinAt, sales.firstKinAt].filter(Boolean).sort()[0] || null
  const email = String(lead.email || '').trim().toLowerCase()
  const phone = getPhoneDigits(lead.phone)
  const emailMatch = !!email && email === profile.email
  const phoneMatch = !!phone && phone === getPhoneDigits(profile.phone)
  const matchedBy = lead.imported ? null : previous?.matchedBy || (emailMatch && phoneMatch ? 'email and phone' :
    emailMatch ? 'email' : phoneMatch ? 'phone' : null)
  const conflict = (email && profile.email && !emailMatch) || (phone && profile.phone && !phoneMatch)
  const kinTime = Date.parse(earliest)
  const localTime = lead.created_at ? new Date(lead.created_at).getTime() : NaN
  let leadOrigin = 'review'
  if (lead.imported || previous?.leadOrigin === 'kin') leadOrigin = 'kin'
  else if (matchedBy && localTime < kinTime) leadOrigin = 'vortex'
  else if ((emailMatch || phoneMatch) && !conflict && kinTime < localTime) leadOrigin = 'kin'
  return { ...sales, firstKinAt:earliest, leadOrigin, matchedBy }
}
