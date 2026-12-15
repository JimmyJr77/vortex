import { isValidEmail } from '../email/emailAddress.js'

// These identities are used for staff workflow only. They never authorize access
// to accounts. Every source keeps its own key when its household changes.
const normalized = value => String(value || '').trim().toLowerCase()
const emailKey = value => isValidEmail(value)?normalized(value):''
const nameKey = value => normalized(value).replace(/\s+/g,' ')
const fullName = row => [row.first_name,row.last_name].filter(Boolean).join(' ')
const distinct = list => [...new Set(list.filter(Boolean))]
const byId = (a,b) => a.id-b.id

export function groupLeadHouseholds(data) {
  const groups = new Map(), sourceKeys = new Map(), candidates = new Map(), phones = new Map()
  const families = new Map(data.families.map(f => [f.id,f]))
  const merged = new Map(data.aliases.map(x => [x.retired_member_id,x.canonical_member_id]))
  const links = new Map(data.actions.filter(a => a.action==='link' && families.has(a.link_family_id))
    .map(a => [a.subject_key,'family:'+a.link_family_id]))
  const remember = (key, kind, row, review = false) => {
    if (!groups.has(key)) groups.set(key, {key, family:null, members:[], leads:[], bookings:[], enrollments:[],
      requests:[], invites:[], actions:[], mail:[], sends:[], review:false})
    const group=groups.get(key)
    if(kind==='family') group.family=row
    else group[kind].push(row)
    if(review) group.review=true
    return group
  }
  const mark = (index, value, key) => {
    if (!value) return
    if (!index.has(value)) index.set(value,new Set())
    index.get(value).add(key)
  }
  const memberKey = id => sourceKeys.get('member:'+Number(id))
  for (const f of data.families) {
    const key='family:'+f.id
    sourceKeys.set(key,key)
    remember(key,'family',f)
  }
  for (const m of data.members) {
    const household=m.families.length===1 && families.get(m.families[0])
    const source='member:'+m.id
    if (m.staff && !household && !m.signup_source) continue
    const key=household?'family:'+household.id:source
    sourceKeys.set(source,key)
    remember(key,'members',m,m.families.length>1)
    mark(candidates,emailKey(m.email),key)
  }
  for (const [retired,canonical] of merged) {
    let current=canonical,depth=0
    while(merged.has(current) && depth++<merged.size) current=merged.get(current)
    const key=memberKey(current)
    if(key) sourceKeys.set('member:'+retired,key)
  }
  const known = new Map(), leadsById=new Map(data.leads.map(r=>[r.id,r]))
  const leads=data.leads.filter(r=>!leadsById.has(r.merged_into_registration_id)).sort(byId)
  const bookings=[...data.bookings].sort(byId)
  const evidence=new Map()
  // A booking can be the only verified use of a guardian's second email.
  // Index all owners before resolving any unlinked source, regardless of order.
  function indexOwners(row,source,ids) {
    const references=distinct(ids).map(memberKey)
    if(row.family_id) references.push(sourceKeys.get('family:'+row.family_id))
    const owners=distinct(references)
    const manual=links.get(source)
    const missing=references.includes(undefined)
    const conflicting=owners.length>1 || (manual && owners.length===1 && owners[0]!==manual)
    // A later member link outranks a staff association. Several different
    // verified households cannot be reconciled by the staff link alone.
    const key=owners.length===1?owners[0]:!owners.length && !missing?manual:null
    evidence.set(source,{key,review:!!(missing || conflicting)})
    const email=emailKey(row.email)
    for(const owner of owners)mark(candidates,email,owner)
    if(!owners.length && key)mark(candidates,email,key)
  }
  for (const r of leads) {
    indexOwners(r,'lead:'+r.id,[r.trial_contact_member_id,r.converted_member_id,r.member_id,
      ...(Array.isArray(r.campers)?r.campers.map(c=>c?.memberId || c?.member_id):[])])
  }
  for(const b of bookings)indexOwners(b,'booking:'+b.id,[b.member_id])

  // Group repeat submissions by normalized email only in the absence of
  // conflicting ownership. A phone match alone is only a review hint.
  function resolve(row,source,owner=null) {
    const email=emailKey(row.email)
    const matches=candidates.get(email)
    const identity=evidence.get(source)
    let key=owner || identity?.key
    let review=!!(identity?.review || matches?.size>1 || (!key && !email && normalized(row.email)))
    if (!key && !review && matches?.size===1) {
      const [candidate]=matches
      const people=groups.get(candidate)?.members.filter(m=>emailKey(m.email)===email)
      const name=nameKey(fullName(row))
      if (source.startsWith('lead:') && name && people?.length && !people.some(m=>nameKey(m.name)===name))
        review=true
      else key=candidate
    }
    if(!key && !review && email) key=known.get(email)
    key ||= source
    if (email && !review) known.set(email,key)
    sourceKeys.set(source,key)
    return {key,review}
  }
  for (const r of leads) {
    const {key,review}=resolve(r,'lead:'+r.id)
    remember(key,'leads',r,review)
    const phone=String(r.phone || '').replace(/\D/g,'').replace(/^1(?=\d{10}$)/,'')
    if(phone.length===10) mark(phones,phone,key)
  }
  for(const r of data.leads) if(!sourceKeys.has('lead:'+r.id)) {
    let target=r,depth=0
    while(target?.merged_into_registration_id && depth++<data.leads.length) target=leadsById.get(target.merged_into_registration_id)
    const key=sourceKeys.get('lead:'+target?.id)
    sourceKeys.set('lead:'+r.id,key || 'lead:'+r.id)
    remember(key || 'lead:'+r.id,'leads',r,!key)
  }
  for(const matching of phones.values()) if(matching.size>1) {
    for(const key of matching) if(key.startsWith('lead:')) groups.get(key).review=true
  }
  for (const row of bookings) {
    const result=resolve(row,'booking:'+row.id)
    remember(result.key,'bookings',row,result.review)
  }
  for (const row of data.enrollments) {
    const source='signup:'+row.id
    const owner=families.has(row.family_id)?'family:'+row.family_id:memberKey(row.member_id)
    // A confirmed enrollment with no known owner can never convert an
    // unrelated household by matching a free-text email.
    const unowned=!owner && !['pending_setup','waitlisted'].includes(row.status)
    const result=unowned ? {key:source,review:true}:resolve(row,source,owner)
    if(unowned) sourceKeys.set(source,source)
    remember(result.key,'enrollments',row,result.review)
  }
  for(const [kind,rows] of [['requests',data.requests],['invites',data.invites],['mail',data.mail],['sends',data.sends],['actions',data.actions]]) {
    for (const row of rows) {
      const key=sourceKeys.get(row.subject_key) || sourceKeys.get('family:'+row.family_id)
        || sourceKeys.get('lead:'+row.registration_id) || memberKey(row.member_id)
      if(key) remember(key,kind,row)
    }
  }
  for(const group of groups.values()) {
    group.members.sort((a,b)=>Number(b.id===group.family?.payer_id)-Number(a.id===group.family?.payer_id) || a.id-b.id)
    group.leads.sort((a,b)=>Number(Boolean(a.merged_into_registration_id))-Number(Boolean(b.merged_into_registration_id))
      || Number(!!a.archived)-Number(!!b.archived) || Number(a.inquiry_source==='free_trial')-Number(b.inquiry_source==='free_trial') || a.id-b.id)
  }
  return {groups,sourceKeys}
}
