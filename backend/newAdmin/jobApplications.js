import express from 'express'
import rateLimit from 'express-rate-limit'
import Joi from 'joi'
import { isValidCalendarDate } from '../members/dateOnlyAge.js'
import { normalizeJobApplicationPhone, JOB_PHONE_FORMAT_ERROR } from './jobApplicationPhone.js'
import { id, inputError, pagination, pageResult } from './common.js'
import { jobApplicationResume, MAX_RESUME_BASE64_LENGTH } from './jobApplicationResume.js'

const roles = ['gymnastics_director', 'gymnastics', 'youth_fitness', 'both']
const ageGroups = ['under_5', '5_7', '8_11', '12_15', '16_17']
const certificationKeys = [
  'cpr_aed', 'first_aid', 'safesport', 'usag_u100', 'usag_u101', 'usag_coaching',
  'personal_trainer', 'group_fitness', 'youth_fitness', 'cscs',
]
const statuses = ['new', 'in_review', 'interview', 'closed']
const sharedDisciplines = {
  plyometrics: 'Plyometrics',
  strengthTraining: 'Strength training',
  speedAgility: 'Speed & agility',
  hiit: 'HIIT',
  tumbling: 'Tumbling',
  trampoline: 'Trampoline',
  acro: 'Acro',
  dance: 'Dance',
}

function ratingCatalog(additionalDisciplines) {
  const disciplines = { ...sharedDisciplines, ...additionalDisciplines }
  return Joi.object(Object.fromEntries(Object.entries(disciplines).map(([key, label]) => [
    key, Joi.number().integer().min(1).max(5).strict().required().label(label),
  ]))).unknown(false)
}

const currentRatings = ratingCatalog({
  beam: 'Beam',
  bar: 'Bar',
  parallelBars: 'Parallel Bars',
  unevenBars: 'Uneven Bars',
  vault: 'Vault',
  rings: 'Rings',
  pommelHorse: 'Pommel Horse',
  floor: 'Floor',
  parkour: 'Parkour',
  ninja: 'Ninja',
})

// Accept complete submissions from a previous application page during rollout.
const legacyRatings = ratingCatalog({
  womensArtisticGymnastics: 'Women’s artistic gymnastics',
  mensArtisticGymnastics: 'Men’s artistic gymnastics',
})

function text(label, max) {
  return Joi.string().trim().max(max).pattern(/\x00/, { invert: true }).label(label)
}

function optionalText(label, max) {
  return text(label, max).empty('').allow(null).default(null)
}

function selections(keys, label) {
  return Joi.array().items(Joi.string().valid(...keys)).unique().max(keys.length).label(label)
}

const applicationFields = {
  requestId: Joi.string().guid({ version: 'uuidv4' }).required().label('Application reference'),
  firstName: text('First name', 100).required(),
  lastName: text('Last name', 100).required(),
  email: text('Email', 254).email().required(),
  phone: text('Phone', 30).custom((value, helpers) => normalizeJobApplicationPhone(value) ?? helpers.error('any.invalid'))
    .messages({ 'any.invalid': JOB_PHONE_FORMAT_ERROR }).required(),
  role: Joi.string().valid(...roles).required().label('Coaching role'),
  workExperience: optionalText('Work experience', 3000),
  certifications: optionalText('Other certifications', 1500),
  resumeFile: Joi.object({
    name: text('Résumé filename', 250).required(),
    contentBase64: Joi.string().max(MAX_RESUME_BASE64_LENGTH).required().label('Résumé file'),
  }).allow(null).default(null),
  additionalInfo: optionalText('Additional information', 1500),
}

const emailedApplicationSchema = Joi.object({
  ...applicationFields,
  availability: optionalText('Availability', 1000),
  receivedDate: optionalText('Date received', 10).pattern(/^\d{4}-\d{2}-\d{2}$/)
    .custom((value, helpers) => isValidCalendarDate(value) ? value : helpers.error('any.invalid'))
    .messages({ 'any.invalid': 'Enter a valid date received.' }),
  directorOpening: Joi.when('role', {
    is: 'gymnastics_director',
    then: Joi.string().valid('experienced', 'developing').empty(''),
    otherwise: Joi.forbidden(),
  }),
  coachedChildren: Joi.boolean().strict().allow(null).default(null),
  youthCoachingDetails: optionalText('Youth coaching experience', 2000),
}).required()

const submissionSchema = Joi.object({
  ...applicationFields,
  availability: text('Availability', 1000).required(),
  coachedChildren: Joi.boolean().strict().required().label('Experience training children'),
  ageGroups: selections(ageGroups, 'Age groups coached').when('coachedChildren', {
    is: true,
    then: Joi.array().min(1).required(),
    otherwise: Joi.array().length(0).default([]),
  }),
  youthCoachingDetails: text('Youth coaching experience', 2000).when('coachedChildren', {
    is: true,
    then: Joi.required(),
    otherwise: Joi.valid(null).empty('').default(null),
  }),
  ratings: Joi.alternatives().try(currentRatings, legacyRatings).required().label('Experience ratings'),
  employmentType: Joi.string().valid('part_time', 'full_time', 'either').empty('').allow(null).default(null).label('Employment preference'),
  earliestStartDate: optionalText('Earliest start date', 10).pattern(/^\d{4}-\d{2}-\d{2}$/)
    .custom((value, helpers) => isValidCalendarDate(value) ? value : helpers.error('any.invalid'))
    .messages({ 'any.invalid': 'Enter a valid earliest start date.' }),
  certificationKeys: selections(certificationKeys, 'Certifications').default([]),
  resumeUrl: optionalText('Résumé link', 2048).uri({ scheme: ['http', 'https'] }).custom((value, helpers) => {
    const url = new URL(value)
    return !url.hostname || url.username || url.password || url.href.length > 2048
      ? helpers.error('any.invalid')
      : url.href
  }).messages({ 'any.invalid': 'Enter a valid http or https résumé link without embedded credentials.' }),
}).required()

export function jobApplicationInput(body) {
  const { error, value } = submissionSchema.validate(body)
  if (error) throw inputError(error.details[0].message)
  return {
    ...value,
    ageGroups: ageGroups.filter(key => value.ageGroups.includes(key)),
    certificationKeys: certificationKeys.filter(key => value.certificationKeys.includes(key)),
  }
}

export async function submitJobApplication(db, body) {
  const input = jobApplicationInput(body)
  const resume = jobApplicationResume(input.resumeFile)
  const { rows: [facility] } = await db.query(`SELECT facility_id FROM new_admin_public_lead_facility WHERE singleton = TRUE`)
  if (!facility) throw inputError('Job applications are temporarily unavailable. Please try again later.', 503)
  return saveJobApplication(db, facility.facility_id, input, resume)
}

export async function recordEmailedApplication(db, facilityId, body, recordedByUserId = null) {
  const { error, value } = emailedApplicationSchema.validate(body)
  if (error) throw inputError(error.details[0].message)
  // Empty collections keep older reviewers compatible without inventing any answers.
  const input = {
    ...value, source: 'email', recordedByUserId, ratings: {}, ageGroups: [], certificationKeys: [],
    employmentType: null, earliestStartDate: null, resumeUrl: null,
  }
  return saveJobApplication(db, id(facilityId, 'facility'), input, jobApplicationResume(value.resumeFile))
}

async function saveJobApplication(db, facilityId, input, resume) {
  const { requestId, firstName, lastName, email, phone, role, resumeFile, ...details } = input
  // Store only metadata in JSON. The original bytes use the protected download route.
  if (resume.metadata) details.resumeFile = resume.metadata
  const values = [facilityId, requestId, firstName, lastName, email, phone, role, JSON.stringify(details)]
  const { rows: [application] } = await db.query(`INSERT INTO job_application
    (facility_id, request_id, first_name, last_name, email, phone, role, details, resume_data)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9)
    ON CONFLICT (facility_id, request_id) DO NOTHING RETURNING id`, [...values, resume.bytes])
  if (application) return { id: Number(application.id) }

  // An exact replay can safely return the original receipt without updating it.
  const { rows: [prior] } = await db.query(`SELECT id FROM job_application
    WHERE facility_id=$1 AND request_id=$2 AND first_name=$3 AND last_name=$4 AND email=$5
      AND phone=$6 AND role=$7 AND details=$8::jsonb`, values)
  if (!prior) throw inputError('This application was already submitted with different information.', 409)
  return { id: Number(prior.id) }
}

const summaryColumns = "id, created_at, first_name, last_name, email, phone, role, status, details->>'source' AS source"

function applicationSummary(row) {
  return {
    id: Number(row.id), createdAt: row.created_at, firstName: row.first_name,
    lastName: row.last_name, email: row.email, phone: row.phone, role: row.role, status: row.status,
    source: row.source ?? 'online',
  }
}

function applicationDetail(row) {
  if (!row) throw inputError('Job application not found.', 404)
  return { ...row.details, ...applicationSummary(row) }
}

export async function listJobApplications(db, facilityId, query) {
  const facility = id(facilityId, 'facility')
  const paging = pagination(query)
  const [applications, count] = await Promise.all([
    db.query(`SELECT ${summaryColumns} FROM job_application WHERE facility_id=$1
      ORDER BY created_at DESC, id DESC LIMIT $2 OFFSET $3`, [facility, paging.pageSize, paging.offset]),
    db.query('SELECT COUNT(*) AS total FROM job_application WHERE facility_id=$1', [facility]),
  ])
  return pageResult(applications.rows.map(applicationSummary), count.rows[0].total, paging)
}

export async function getJobApplication(db, facilityId, applicationId) {
  const { rows: [application] } = await db.query(`SELECT ${summaryColumns}, details FROM job_application
    WHERE facility_id=$1 AND id=$2`, [id(facilityId, 'facility'), id(applicationId, 'application')])
  return applicationDetail(application)
}

export async function downloadJobApplicationResume(db, facilityId, applicationId, res) {
  const { rows: [application] } = await db.query(`SELECT resume_data, details->'resumeFile' AS resume_file
    FROM job_application WHERE facility_id=$1 AND id=$2`,
  [id(facilityId, 'facility'), id(applicationId, 'application')])
  if (!application?.resume_data || !application.resume_file) throw inputError('Résumé not found.', 404)
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('Content-Type', application.resume_file.type)
  res.attachment(application.resume_file.name)
  res.send(application.resume_data)
}

export async function updateJobApplication(db, facilityId, applicationId, body) {
  const { error, value } = Joi.object({ status: Joi.string().valid(...statuses).required().label('Status') }).required().validate(body)
  if (error) throw inputError(error.details[0].message)
  const { rows: [application] } = await db.query(`UPDATE job_application SET status=$3 WHERE facility_id=$1 AND id=$2
    RETURNING ${summaryColumns}, details`, [id(facilityId, 'facility'), id(applicationId, 'application'), value.status])
  return applicationDetail(application)
}

export function setApplicationCacheControl(_req, res, next) {
  res.setHeader('Cache-Control', 'private, no-store')
  next()
}

export function registerPublicJobApplicationRoutes(app, db) {
  const limit = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 10,
    standardHeaders: true,
    legacyHeaders: false,
    message: { success: false, message: 'Too many application attempts. Please try again later.' },
  })
  const parse = express.json({ limit: '8mb' })
  app.post('/api/public/job-applications', setApplicationCacheControl, limit, (req, res, next) => {
    parse(req, res, error => {
      if (!error) return next()
      if (error.status === 413) return res.status(413).json({ success: false, message: 'The application is too large. Résumés must be 5 MB or smaller.' })
      return res.status(400).json({ success: false, message: 'Unable to read the application.' })
    })
  }, async (req, res) => {
    try {
      const data = await submitJobApplication(db, req.body)
      return res.json({ success: true, data })
    } catch (error) {
      if (error.statusCode) return res.status(error.statusCode).json({ success: false, message: error.message })
      console.error('[job-applications] Unable to save application:', error.code || error.name)
      return res.status(500).json({ success: false, message: 'Unable to submit your application. Please try again.' })
    }
  })
}
