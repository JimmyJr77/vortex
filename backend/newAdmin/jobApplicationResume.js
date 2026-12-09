import { createHash } from 'node:crypto'
import { inputError } from './common.js'

export const MAX_RESUME_BYTES = 5 * 1024 * 1024
export const MAX_RESUME_BASE64_LENGTH = Math.ceil(MAX_RESUME_BYTES / 3) * 4

const formats = {
  pdf: { type: 'application/pdf', matches: bytes => bytes.subarray(0, 5).equals(Buffer.from('%PDF-')) },
  doc: { type: 'application/msword', matches: bytes => bytes.subarray(0, 8).equals(Buffer.from('d0cf11e0a1b11ae1', 'hex')) },
  docx: { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', matches: bytes =>
    bytes.subarray(0, 4).equals(Buffer.from('504b0304', 'hex')) &&
    bytes.includes(Buffer.from('[Content_Types].xml')) && bytes.includes(Buffer.from('word/document.xml')) },
}

export function jobApplicationResume(file) {
  if (!file) return { metadata: null, bytes: null }
  const name = file.name.replaceAll('\\', '/').split('/').pop().replace(/[\x00-\x1f\x7f"<>:|?*]/g, '_').trim()
  const format = formats[name.split('.').pop().toLowerCase()]
  if (!format || !name || name.length > 200) throw inputError('Upload a PDF, DOC, or DOCX résumé with a filename of 200 characters or fewer.')
  if (file.contentBase64.length > MAX_RESUME_BASE64_LENGTH) throw inputError('Your résumé must be 5 MB or smaller.', 413)
  const bytes = Buffer.from(file.contentBase64, 'base64')
  if (!bytes.length || bytes.length > MAX_RESUME_BYTES) throw inputError('Your résumé must be between 1 byte and 5 MB.', 413)
  if (bytes.toString('base64') !== file.contentBase64) throw inputError('Unable to read the résumé. Please select the file again.')
  if (!format.matches(bytes)) throw inputError('The résumé contents do not match its file extension. Upload a PDF, DOC, or DOCX file.')
  return { metadata: { name, type: format.type, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }, bytes }
}
