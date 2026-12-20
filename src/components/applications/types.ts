// Applications (recruitment forms). Mirrors server/src/helpers/recruitment.ts.
export type QuestionType =
  | 'short' | 'paragraph' | 'choice' | 'checkboxes' | 'dropdown' | 'date' | 'number'
  | 'email' | 'lk_mobile' | 'lk_nic' | 'file' | 'consent'
export type FileKind = 'pdf' | 'image'
export type ListRole = 'name' | 'phone' | 'email' | 'extra'

export interface FormOption { id: string; label: string; endMessage?: string }
export interface FormQuestion {
  id: string
  type: QuestionType
  label: string
  help?: string
  required?: boolean
  pattern?: string
  patternMessage?: string
  options?: FormOption[]
  unique?: boolean
  listRole?: ListRole
  maxFiles?: number
  maxMb?: number
  accept?: FileKind[]
  min?: number
  max?: number
  sensitive?: boolean
}
export interface FormSection { id: string; title: string; description?: string; questions: FormQuestion[] }
export interface FormSchema { sections: FormSection[] }

export type Status = 'SUBMITTED' | 'NEXT_STAGE' | 'SELECTED' | 'REJECTED'
export const STATUSES: Status[] = ['SUBMITTED', 'NEXT_STAGE', 'SELECTED', 'REJECTED']
export const STATUS_LABEL: Record<Status, string> = {
  SUBMITTED: 'Waiting for review',
  NEXT_STAGE: 'Ready for next stage',
  SELECTED: 'Selected',
  REJECTED: 'Rejected',
}
export const STATUS_BADGE: Record<Status, string> = {
  SUBMITTED: 'badge-warning',
  NEXT_STAGE: 'badge-indigo',
  SELECTED: 'badge-success',
  REJECTED: 'badge-danger',
}
export type Counts = Record<Status | 'total', number>

export const QUESTION_TYPE_LABEL: Record<QuestionType, string> = {
  short: 'Short answer',
  paragraph: 'Paragraph',
  choice: 'Multiple choice',
  checkboxes: 'Checkboxes',
  dropdown: 'Dropdown',
  date: 'Date',
  number: 'Number',
  email: 'Email',
  lk_mobile: 'Sri Lankan mobile',
  lk_nic: 'Sri Lankan NIC',
  file: 'File upload',
  consent: 'Consent checkbox',
}

export const NIC_PATTERN = /^([0-9]{9}[vVxX]|[0-9]{12})$/
export const LK_MOBILE_PATTERN = /^(0|\+94)7[0-9]{8}$/
export const EMAIL_PATTERN = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,63}$/

/** An uploaded file as the applicant's browser knows it. The secret proves this browser uploaded it. */
export interface UploadedFile { id: string; secret: string; name: string; size: number; mime: string }
export type AnswerValue = string | string[] | boolean | UploadedFile[]
export type Answers = Record<string, AnswerValue>

export const newId = (prefix: string) =>
  `${prefix}_${Array.from(crypto.getRandomValues(new Uint8Array(6)), b => 'abcdefghijklmnopqrstuvwxyz0123456789'[b % 36]).join('')}`

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`
  return `${(n / 1024 / 1024).toFixed(1)} MB`
}

/** Path of the public form, relative to the app base (dev '/', live '/taskwise/'). */
export function publicFormUrl(token: string, slug?: string): string {
  const base = import.meta.env.BASE_URL.replace(/\/$/, '')
  return `${window.location.origin}${base}/apply/${slug ? `${slug}/` : ''}${token}`
}

/** `/apply/[company-name/]<token>` (optionally under /taskwise) → token. The name part is decorative. */
export function applyTokenFromPath(pathname: string): string | null {
  const m = /^(?:\/taskwise)?\/apply\/(?:[A-Za-z0-9-]{1,60}\/)?([A-Za-z0-9_-]{8,80})\/?$/.exec(pathname)
  return m ? m[1] : null
}
