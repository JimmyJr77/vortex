const clean = value => String(value ?? '').trim()
const name = value => clean(value).normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
const memberId = child => Number(child.memberId || child.member_id) || null
const snapshot = member => ({ memberId: Number(member.id), firstName: clean(member.first_name), lastName: clean(member.last_name),
  dateOfBirth: clean(member.date_of_birth).slice(0, 10), ...(member.gender ? { gender: member.gender } : {}) })
const filled = value => Object.fromEntries(Object.entries(value).filter(([, field]) => field != null && field !== ''))

/** Merge only children from an explicitly verified household. Raw submissions
 * are retained separately; incomplete slots never overwrite identified people. */
export function consolidateLeadChildren(submissions, householdChildren, { adultMemberIds = [] } = {}) {
  const known = householdChildren.map(snapshot)
  const adults = new Set(adultMemberIds.map(Number))
  const extras = new Map()
  for (const submission of submissions) {
    const used = new Set(), counts = new Map()
    // Resolve identifiable children first so placeholders cannot consume them.
    const children = [...(Array.isArray(submission) ? submission : [])].sort((a,b) =>
      Number(Boolean(memberId(b) || b.dateOfBirth || b.firstName)) - Number(Boolean(memberId(a) || a.dateOfBirth || a.firstName)))
    for (const raw of children) {
      if (adults.has(memberId(raw))) continue
      const child = Object.fromEntries(Object.entries(raw).map(([key,value]) => [key, typeof value === 'string' ? clean(value) : value]))
      const matches = known.filter(candidate => memberId(child) ? candidate.memberId === memberId(child)
        : child.dateOfBirth ? candidate.dateOfBirth === child.dateOfBirth && (!child.firstName || name(candidate.firstName) === name(child.firstName))
          : child.firstName ? name(candidate.firstName) === name(child.firstName) && (!child.lastName || name(candidate.lastName) === name(child.lastName))
            : !used.has(candidate.memberId) && (!child.gender || candidate.gender === child.gender))
      if (matches.length === 1) {
        const candidate = matches[0]
        // The current member profile owns populated identity fields; preserve
        // additional non-conflicting submitted fields on the consolidated child.
        Object.assign(candidate, filled(child), filled(snapshot(householdChildren.find(m => Number(m.id) === candidate.memberId))))
        used.add(candidate.memberId)
        continue
      }
      const key = JSON.stringify(Object.fromEntries(Object.entries(filled(child)).sort(([a],[b]) => a.localeCompare(b))))
      const count = (counts.get(key) || 0) + 1
      counts.set(key, count)
      const prior = extras.get(key)
      if (!prior || count > prior.count) extras.set(key, { child, count })
    }
  }
  return [...known, ...[...extras.values()].flatMap(({ child, count }) => Array.from({ length: count }, () => ({ ...child }))) ]
}

/** Current enrollment identity wins; fill absent profile details from the
 * retired record. Historical conflicting values remain in the repair audit. */
export function consolidateMemberDetails(source, target) {
  const fields = ['phone','email','address','billing_street','billing_city','billing_state','billing_zip','gender',
    'medical_notes','medical_concerns','internal_flags','graduation_year','experience',
    'injury_history_date','injury_history_notes','injury_history_body_part']
  const changes = {}
  for (const field of fields) {
    if ((target[field] == null || target[field] === '') && source[field] != null && source[field] !== '') changes[field] = source[field]
    else if (['medical_notes','medical_concerns','internal_flags','injury_history_notes'].includes(field)
      && source[field] && target[field] && clean(source[field]) !== clean(target[field])) {
      changes[field] = `${target[field]}\n\nEarlier profile: ${source[field]}`
    }
  }
  return changes
}
