import { HUB_ORIGIN } from '../utils/seo'

export const JOB_APPLICATION_URL = `${HUB_ORIGIN}/jobs`
export const JOB_RESUME_MAX_BYTES = 5 * 1024 * 1024
export const JOB_RESUME_ACCEPT = '.pdf,.doc,.docx,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document'

export function validateResume(file: File): string | null {
  return file.size === 0 || file.size > JOB_RESUME_MAX_BYTES || !/\.(pdf|doc|docx)$/i.test(file.name)
    ? 'Upload your résumé as a PDF, DOC, or DOCX file, up to 5 MB.'
    : null
}

export function readResume(file: File): Promise<{ name: string; contentBase64: string }> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error('Unable to read your résumé. Please select the file again.'))
    reader.onload = () => resolve({ name: file.name, contentBase64: String(reader.result).split(',')[1] })
    reader.readAsDataURL(file)
  })
}

export const JOB_ROLES = [
  { value: 'gymnastics', label: 'Gymnastics & Tumbling Coach' },
  { value: 'gymnastics_director', label: 'Gymnastics Program Director / Head Coach' },
  { value: 'youth_fitness', label: 'Youth fitness' },
  { value: 'both', label: 'Both' },
] as const

export const JOB_AGE_GROUPS = [
  { value: 'under_5', label: 'Under 5' },
  { value: '5_7', label: '5–7' },
  { value: '8_11', label: '8–11' },
  { value: '12_15', label: '12–15' },
  { value: '16_17', label: '16–17' },
] as const

export const JOB_COACHING_DURATIONS = ['<6mo', '>6mo', '1+ years', '2+ years', '3+ years', '4+ years', '5–10 years', '10+ years'] as const

export const JOB_EXPERIENCE_SCALE = [
  { value: 1, description: 'No experience or only passing familiarity' },
  { value: 2, description: 'Base proficiency only' },
  { value: 3, description: 'Proficiency with an ability to instruct kids in basic skills' },
  { value: 4, description: 'Advanced practitioner or coach with an ability to instruct moderate difficulty skills with technical accuracy' },
  { value: 5, description: 'Advanced practitioner or coach with an ability to instruct advanced skills with technical mastery' },
] as const

export const JOB_DISCIPLINES = [
  { value: 'plyometrics', label: 'Plyometrics' },
  { value: 'strengthTraining', label: 'Strength training' },
  { value: 'speedAgility', label: 'Speed & agility' },
  { value: 'hiit', label: 'HIIT' },
  { value: 'tumbling', label: 'Tumbling' },
  { value: 'trampoline', label: 'Trampoline' },
  { value: 'beam', label: 'Beam' },
  { value: 'bar', label: 'Bar' },
  { value: 'parallelBars', label: 'Parallel Bars' },
  { value: 'unevenBars', label: 'Uneven Bars' },
  { value: 'vault', label: 'Vault' },
  { value: 'rings', label: 'Rings' },
  { value: 'pommelHorse', label: 'Pommel Horse' },
  { value: 'floor', label: 'Floor' },
  { value: 'parkour', label: 'Parkour' },
  { value: 'ninja', label: 'Ninja' },
  { value: 'acro', label: 'Acro' },
  { value: 'dance', label: 'Dance' },
] as const

export const JOB_EMPLOYMENT_TYPES = [
  { value: 'part_time', label: 'Part time' },
  { value: 'full_time', label: 'Full time' },
  { value: 'either', label: 'Either' },
] as const

export const JOB_CERTIFICATIONS = [
  { value: 'cpr_aed', label: 'CPR/AED' },
  { value: 'first_aid', label: 'First Aid' },
  { value: 'safesport', label: 'U.S. Center for SafeSport training' },
  { value: 'usag_u100', label: 'USA Gymnastics U100: Fundamentals of Gymnastics Instruction' },
  { value: 'usag_u101', label: 'USA Gymnastics U101: Safety and Risk Management' },
  { value: 'usag_coaching', label: 'USA Gymnastics University coaching certificate' },
  { value: 'personal_trainer', label: 'Certified Personal Trainer (CPT)' },
  { value: 'group_fitness', label: 'Certified Group Fitness Instructor' },
  { value: 'youth_fitness', label: 'Youth fitness specialization' },
  { value: 'cscs', label: 'NSCA Certified Strength and Conditioning Specialist (CSCS)' },
] as const

export type JobRole = typeof JOB_ROLES[number]['value']
export type JobAgeGroup = typeof JOB_AGE_GROUPS[number]['value']
export type JobDiscipline = typeof JOB_DISCIPLINES[number]['value']
export type JobEmploymentType = typeof JOB_EMPLOYMENT_TYPES[number]['value']
export type JobCertification = typeof JOB_CERTIFICATIONS[number]['value']
