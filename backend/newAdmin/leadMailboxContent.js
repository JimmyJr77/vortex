import { isUtf8 } from 'node:buffer'
import { id, inputError } from './common.js'

export async function inTransaction(pool, action) {
  const db = await pool.connect()
  try { return await transactionOnClient(db,action) }
  finally { db.release() }
}

export async function transactionOnClient(db, action) {
  try {
    await db.query('BEGIN')
    const result = await action(db)
    await db.query('COMMIT')
    return result
  } catch (error) {
    await db.query('ROLLBACK')
    throw error
  }
}

export function field(input, label, length, multiline = false) {
  const value = typeof input === 'string' ? input.trim() : ''
  if (!value || value.length > length || /\0/.test(value) || (!multiline && /[\r\n]/.test(value))) {
    throw inputError(`${label} must contain between 1 and ${length} characters.`)
  }
  return value
}

export const maxSize = 4 * 1024 * 1024
export function validatedFile(name, type, data) {
  const filename = field(name, 'Filename', 150)
  if (/[\x00-\x1f\x7f/\\\u202a-\u202e\u2066-\u2069]/.test(filename) || !data.length || data.length > maxSize) {
    throw inputError('Choose a safe filename and a nonempty file up to 4 MB.')
  }
  const allowed = (type === 'application/pdf' && /\.pdf$/i.test(filename) && data.subarray(0,5).toString() === '%PDF-'
      && /%%EOF\s*$/.test(data.subarray(-1024).toString('latin1'))
      && !/\/(?:JavaScript|JS|Launch|EmbeddedFile|OpenAction|RichMedia)\b/i.test(data.toString('latin1')))
    || (type === 'image/png' && /\.png$/i.test(filename) && data.subarray(0,8).toString('hex') === '89504e470d0a1a0a')
    || (type === 'image/jpeg' && /\.jpe?g$/i.test(filename) && data.subarray(0,3).toString('hex') === 'ffd8ff')
    || (type === 'text/plain' && /\.txt$/i.test(filename) && !data.includes(0) && isUtf8(data))
  if (!allowed) throw inputError('Use a standard PDF, PNG, JPEG or plain text file whose name and contents match.')
  return { filename, content_type: type, content: data }
}

export function readFiles(files = [], existing = []) {
  if (!Array.isArray(files) || files.length + existing.length > 3) throw inputError('Choose up to three attachments.')
  const all = [...existing, ...files.map(file => {
    if (typeof file?.base64 !== 'string' || file.base64.length > Math.ceil(maxSize / 3) * 4) throw inputError('Invalid or oversized file.')
    const data = Buffer.from(file.base64,'base64')
    if (data.toString('base64') !== file.base64) throw inputError('Invalid file contents.')
    return validatedFile(file.name, file.type, data)
  })]
  if (all.reduce((sum,file)=>sum+file.content.length,0) > maxSize) throw inputError('Attachments may total at most 4 MB.')
  return all
}

export async function storeFiles(db, facilityId, files, { messageId, templateId }) {
  for (const file of files) {
    await db.query(`INSERT INTO lead_mail_attachment(facility_id,message_id,template_id,filename,content_type,content)
      VALUES($1,$2,$3,$4,$5,$6)`, [facilityId,messageId,templateId,file.filename,file.content_type,file.content])
  }
}

export const attachmentList = (kind,alias) => `COALESCE((SELECT jsonb_agg(jsonb_build_object(
  'id',a.id,'name',a.filename,'type',a.content_type,'size',octet_length(a.content)) ORDER BY a.id)
  FROM lead_mail_attachment a WHERE a.facility_id=${alias}.facility_id AND a.${kind}_id=${alias}.id),'[]') AS attachments`

const templateRow = row => ({ id:Number(row.id), name:row.name, subject:row.subject, body:row.body,
  version:row.version, builtIn:false, status:row.status, attachments:row.attachments ?? [] })
export async function listTemplates(db, facilityId, canApprove) {
  const { rows } = await db.query(`SELECT t.*,${attachmentList('template','t')} FROM lead_mail_template t
    WHERE t.facility_id=$1 ORDER BY name,version DESC`,[facilityId])
  return { rows:rows.map(templateRow),canApprove }
}

export async function newTemplate(pool,{facilityId,userId},input) {
  const files = readFiles(input.attachments)
  const name = field(input.name,'Name',100)
  const subject = field(input.subject,'Subject',200)
  const body = field(input.body,'Message',16000,true)
  return inTransaction(pool, async db=>{
    let root = null
    if (input.templateId != null) {
      const source = (await db.query(`SELECT coalesce(root_id,id) AS root FROM lead_mail_template
        WHERE facility_id=$1 AND id=$2`,[facilityId,id(input.templateId)])).rows[0]
      if (!source) throw inputError('Template not found.',404)
      root=source.root
      await db.query('SELECT id FROM lead_mail_template WHERE facility_id=$1 AND id=$2 FOR UPDATE',[facilityId,root])
    }
    const saved = (await db.query(`INSERT INTO lead_mail_template(facility_id,name,subject,body,root_id,created_by,version)
      SELECT $1,$2,$3,$4,$5,$6,coalesce(max(version),0)+1 FROM lead_mail_template
      WHERE facility_id=$1 AND coalesce(root_id,id)=$5 RETURNING *`,[facilityId,name,subject,body,root,userId])).rows[0]
    await storeFiles(db,facilityId,files,{templateId:saved.id})
    return {template:(await listTemplates(db,facilityId,false)).rows.find(t=>t.id===Number(saved.id))}
  })
}

export async function approveTemplate(pool, {facilityId,userId}, templateId, status) {
  if (!['approved','retired'].includes(status)) throw inputError('Invalid template status.')
  return inTransaction(pool, async db=>{
    const previous = (await db.query(`SELECT coalesce(root_id,id) AS root FROM lead_mail_template
      WHERE facility_id=$1 AND id=$2`,[facilityId,id(templateId)])).rows[0]
    if (!previous) throw inputError('Template not found.',404)
    await db.query('SELECT id FROM lead_mail_template WHERE facility_id=$1 AND id=$2 FOR UPDATE',[facilityId,previous.root])
    const result = await db.query(`UPDATE lead_mail_template SET status=$3,
      approved_at=CASE WHEN $3='approved' THEN now() ELSE approved_at END,
      approved_by=CASE WHEN $3='approved' THEN $4 ELSE approved_by END,
      retired_at=CASE WHEN $3='retired' THEN now() ELSE retired_at END,
      retired_by=CASE WHEN $3='retired' THEN $4 ELSE retired_by END
      WHERE facility_id=$1 AND id=$2 AND (status='draft' OR (status='approved' AND $3='retired')) RETURNING *`,
    [facilityId,templateId,status,userId])
    if (!result.rowCount) throw inputError('Refresh the template list before changing this version.',409)
    if (status==='approved') await db.query(`UPDATE lead_mail_template SET status='retired',retired_at=now(),retired_by=$4
      WHERE facility_id=$1 AND id<>$2 AND coalesce(root_id,id)=$3 AND status='approved'`,[facilityId,templateId,previous.root,userId])
    return {template:templateRow(result.rows[0])}
  })
}
