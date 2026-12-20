/**
 * Applications (recruitment forms with a public link). Pure helpers shared by the public
 * and owner routes: form schema rules, answer validation, file sniffing, tokens, CSV.
 * See docs/recruitment-applications.md.
 */
import { createHash, createHmac, randomBytes } from 'crypto'

export const QUESTION_TYPES = [
  'short', 'paragraph', 'choice', 'checkboxes', 'dropdown', 'date', 'number',
  'email', 'lk_mobile', 'lk_nic', 'file', 'consent',
] as const
export type QuestionType = (typeof QUESTION_TYPES)[number]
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
  sensitive?: boolean // masked in lists (NIC, date of birth)
}
export interface FormSection { id: string; title: string; description?: string; questions: FormQuestion[] }
export interface FormSchema { sections: FormSection[] }

export const STATUSES = ['SUBMITTED', 'NEXT_STAGE', 'SELECTED', 'REJECTED'] as const
export type Status = (typeof STATUSES)[number]

export const LIMITS = {
  sections: 30,
  questionsPerSection: 60,
  questionsTotal: 300,
  options: 100,
  label: 500,
  help: 1000,
  optionLabel: 200,
  endMessage: 1000,
  title: 200,
  description: 5000,
  closingMessage: 2000,
  pattern: 200,
  short: 500,
  paragraph: 5000,
  fileMaxMb: 10,
  filesPerQuestion: 10,
  submissionBytes: 60 * 1024 * 1024,
  pendingHours: 24,
  purgeDays: 30,
} as const

export const NIC_PATTERN = /^([0-9]{9}[vVxX]|[0-9]{12})$/
export const LK_MOBILE_PATTERN = /^(0|\+94)7[0-9]{8}$/
export const EMAIL_PATTERN = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,63}$/
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/
const ID_PATTERN = /^[A-Za-z0-9_-]{1,40}$/

export class SchemaError extends Error {}

const str = (v: unknown, max: number): string => (typeof v === 'string' ? v : '').replace(/\u0000/g, '').trim().slice(0, max)
const newId = (prefix: string) => `${prefix}_${randomBytes(6).toString('base64url')}`

/** Rejects owner patterns that are invalid, too long or obviously catastrophic (nested quantifiers). */
export function checkPattern(pattern: string): string | null {
  if (pattern.length > LIMITS.pattern) return 'Pattern is too long'
  if (/\([^)]*[+*}][^)]*\)\s*[+*{]/.test(pattern)) return 'Pattern has nested repeats; simplify it'
  try { new RegExp(pattern) } catch { return 'Pattern is not a valid regular expression' }
  return null
}

/**
 * Cleans a form schema sent by the owner's builder. Keeps known fields only, fills missing
 * ids, enforces limits. Throws SchemaError with a plain message.
 */
export function sanitizeSchema(input: unknown): FormSchema {
  const raw = (input && typeof input === 'object' ? (input as any).sections : null)
  if (!Array.isArray(raw)) throw new SchemaError('The form needs at least one section')
  if (raw.length === 0) throw new SchemaError('The form needs at least one section')
  if (raw.length > LIMITS.sections) throw new SchemaError(`A form can have at most ${LIMITS.sections} sections`)
  const seen = new Set<string>()
  const uniqueId = (value: unknown, prefix: string) => {
    let id = typeof value === 'string' && ID_PATTERN.test(value) ? value : newId(prefix)
    while (seen.has(id)) id = newId(prefix)
    seen.add(id)
    return id
  }
  let total = 0
  const sections: FormSection[] = raw.map((s: any, si: number) => {
    const qs = Array.isArray(s?.questions) ? s.questions : []
    if (qs.length > LIMITS.questionsPerSection) throw new SchemaError(`A section can have at most ${LIMITS.questionsPerSection} questions`)
    total += qs.length
    const questions: FormQuestion[] = qs.map((q: any) => {
      const type = QUESTION_TYPES.includes(q?.type) ? q.type as QuestionType : null
      if (!type) throw new SchemaError('Unknown question type')
      const label = str(q.label, LIMITS.label)
      if (!label) throw new SchemaError(`Section ${si + 1}: every question needs text`)
      const out: FormQuestion = { id: uniqueId(q.id, 'q'), type, label }
      const help = str(q.help, LIMITS.help); if (help) out.help = help
      if (q.required) out.required = true
      if (['choice', 'checkboxes', 'dropdown'].includes(type)) {
        const opts = Array.isArray(q.options) ? q.options : []
        if (opts.length === 0) throw new SchemaError(`"${label}": add at least one option`)
        if (opts.length > LIMITS.options) throw new SchemaError(`"${label}": at most ${LIMITS.options} options`)
        out.options = opts.map((o: any) => {
          const optLabel = str(o?.label, LIMITS.optionLabel)
          if (!optLabel) throw new SchemaError(`"${label}": options need text`)
          const opt: FormOption = { id: uniqueId(o.id, 'o'), label: optLabel }
          const end = type === 'choice' ? str(o.endMessage, LIMITS.endMessage) : ''
          if (end) opt.endMessage = end
          return opt
        })
      }
      if (['short', 'paragraph'].includes(type)) {
        const pattern = typeof q.pattern === 'string' ? q.pattern.trim() : ''
        if (pattern) {
          const err = checkPattern(pattern)
          if (err) throw new SchemaError(`"${label}": ${err}`)
          out.pattern = pattern
          const pm = str(q.patternMessage, 200); if (pm) out.patternMessage = pm
        }
      }
      if (type === 'number') {
        if (Number.isFinite(q.min)) out.min = Number(q.min)
        if (Number.isFinite(q.max)) out.max = Number(q.max)
      }
      if (type === 'file') {
        out.maxFiles = Math.min(LIMITS.filesPerQuestion, Math.max(1, Math.floor(Number(q.maxFiles) || 1)))
        out.maxMb = Math.min(LIMITS.fileMaxMb, Math.max(1, Math.floor(Number(q.maxMb) || LIMITS.fileMaxMb)))
        const accept = Array.isArray(q.accept) ? q.accept.filter((k: unknown) => k === 'pdf' || k === 'image') : []
        out.accept = accept.length ? Array.from(new Set(accept)) as FileKind[] : ['pdf', 'image']
      }
      if (q.unique && ['short', 'email', 'lk_mobile', 'lk_nic', 'number'].includes(type)) out.unique = true
      if (['name', 'phone', 'email', 'extra'].includes(q.listRole)) out.listRole = q.listRole
      if (q.sensitive || type === 'lk_nic') out.sensitive = true
      return out
    })
    const section: FormSection = { id: uniqueId(s?.id, 's'), title: str(s?.title, LIMITS.title) || `Section ${si + 1}`, questions }
    const description = str(s?.description, LIMITS.description); if (description) section.description = description
    return section
  })
  if (total > LIMITS.questionsTotal) throw new SchemaError(`A form can have at most ${LIMITS.questionsTotal} questions`)
  if (total === 0) throw new SchemaError('Add at least one question')
  // At most one name / phone / email column; guess from types when not chosen.
  const all = sections.flatMap(s => s.questions)
  for (const role of ['name', 'phone', 'email'] as const) {
    const marked = all.filter(q => q.listRole === role)
    marked.slice(1).forEach(q => { delete q.listRole })
    if (marked.length === 0) {
      const guess = role === 'phone' ? all.find(q => q.type === 'lk_mobile' && !q.listRole)
        : role === 'email' ? all.find(q => q.type === 'email' && !q.listRole)
        : all.find(q => q.type === 'short' && /name/i.test(q.label) && !q.listRole)
      if (guess) guess.listRole = role
    }
  }
  all.filter(q => q.listRole === 'extra').slice(2).forEach(q => { delete q.listRole })
  return { sections }
}

/** NIC in one form: old 9-digit + letter numbers become the matching 12-digit number. */
export function normaliseNic(value: string): string {
  const v = value.replace(/\s+/g, '').toUpperCase()
  const old = /^(\d{2})(\d{3})(\d{3})(\d)[VX]$/.exec(v)
  return old ? `19${old[1]}${old[2]}0${old[3]}${old[4]}` : v
}
export function normaliseMobile(value: string): string {
  const v = value.replace(/[\s-]+/g, '')
  return v.startsWith('0') ? '+94' + v.slice(1) : v
}
export function normaliseUnique(type: QuestionType, value: string): string {
  if (type === 'lk_nic') return normaliseNic(value)
  if (type === 'lk_mobile') return normaliseMobile(value)
  if (type === 'email') return value.trim().toLowerCase()
  return value.trim().replace(/\s+/g, ' ').toLowerCase()
}

function hashSecret(): string {
  const secret = process.env.RECRUITMENT_HASH_SECRET || process.env.JWT_SECRET
  if (!secret) throw new Error('JWT_SECRET is not set')
  return secret
}
/** Keyed hash so the stored value can't be matched across forms or brute-forced offline. */
export function uniqueKeyHash(formId: string, questionId: string, normalised: string): string {
  return createHmac('sha256', hashSecret()).update(`rec-unique\0${formId}\0${questionId}\0${normalised}`).digest('hex')
}
export function ipHash(ip: string): string {
  return createHmac('sha256', hashSecret()).update(`rec-ip\0${ip}`).digest('hex').slice(0, 32)
}
export const sha256 = (data: string | Buffer) => createHash('sha256').update(data).digest('hex')

/**
 * Short code for the public link (Dasun 2026-12-20: long links look like spam), e.g. K7M2QX9P.
 * 8 characters from 31 easy-to-read ones (no 0/O, 1/I/L): 31^8 ≈ 8.5e11 codes, unbiased, and
 * guessing is rate-limited per IP. Links made before the change (43-char base64url) still work.
 */
export const SHORT_CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ'
export const SHORT_CODE_LENGTH = 8
export function newPublicToken(): string {
  let code = ''
  while (code.length < SHORT_CODE_LENGTH) {
    for (const b of randomBytes(16)) {
      if (b >= 248) continue // 248 = 31 * 8: reject to keep every character equally likely
      code += SHORT_CODE_ALPHABET[b % 31]
      if (code.length === SHORT_CODE_LENGTH) break
    }
  }
  return code
}
/**
 * Company name part of the public link, so people see who it's from:
 * "Sri Lanka Youth Services Private Limited" → "sri-lanka-youth-services". Decorative only: the
 * code alone finds the form, and the page always shows the real company name. '' when the name
 * has no Latin letters or digits (the link is then just /apply/<code>).
 */
export function companySlug(name: string): string {
  let s = String(name || '').toLowerCase().replace(/&/g, ' and ')
  s = s.replace(/\(?\s*(private|pvt)\.?\s*\)?\s*(limited|ltd)\.?\s*$/, '')
    .replace(/\b(limited|ltd|plc|inc|llc|company|co)\.?\s*$/, '')
  s = s.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
  if (s.length > 40) s = s.slice(0, 40).replace(/-[^-]*$/, '') || s.slice(0, 40)
  return s
}

/** A never-guessable dead token (used when an application is deleted). */
export const newDeadToken = () => randomBytes(32).toString('base64url')
export const PUBLIC_TOKEN_PATTERN = /^(?:[A-Za-z0-9_-]{43}|[2-9A-HJKMNP-Z]{8})$/
/** Short codes are case-insensitive when typed; long legacy tokens are exact. */
export const normalisePublicToken = (token: string) =>
  /^[A-Za-z0-9]{8}$/.test(token || '') ? token.toUpperCase() : token || ''
export const newUploadSecret = () => randomBytes(24).toString('base64url')

const REF_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ' // no 0/O, 1/I
export function newReference(): string {
  const bytes = randomBytes(6)
  return 'APP-' + Array.from(bytes, b => REF_ALPHABET[b % 32]).join('')
}

/** Detects the real type from the first bytes. Anything else (SVG, HTML, EXE, ZIP...) is null. */
export function sniffMime(buf: Buffer): 'application/pdf' | 'image/jpeg' | 'image/png' | 'image/webp' | null {
  if (buf.length >= 5 && buf.subarray(0, 5).toString('latin1') === '%PDF-') return 'application/pdf'
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg'
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png'
  if (buf.length >= 12 && buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp'
  return null
}
export const kindOfMime = (mime: string): FileKind => (mime === 'application/pdf' ? 'pdf' : 'image')
export const EXT_OF_MIME: Record<string, string> = { 'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' }

/** Safe display file name: no path, no control characters, extension matches the real type. */
export function safeFileName(name: string, mime: string): string {
  const base = (name || 'file').split(/[\\/]/).pop()!.replace(/[\u0000-\u001f\u007f"<>|:*?]/g, '').trim().slice(0, 120) || 'file'
  const ext = EXT_OF_MIME[mime]
  const stem = base.replace(/\.[A-Za-z0-9]{1,8}$/, '') || 'file'
  return `${stem}.${ext}`
}

export type AnswerValue = string | string[] | boolean | Array<{ id: string; secret: string }>
export type Answers = Record<string, AnswerValue>

export interface ValidationResult {
  errors: Record<string, string> // questionId -> plain message
  stop?: { questionId: string; message: string }
  clean: Answers
  files: Array<{ questionId: string; id: string; secret: string }>
  uniques: Array<{ questionId: string; normalised: string }>
}

function isRealDate(v: string): boolean {
  if (!DATE_PATTERN.test(v)) return false
  const d = new Date(v + 'T00:00:00Z')
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v
}

/**
 * Server-side check of every answer. Unknown question ids are dropped. An "End the form here"
 * option returns `stop` (the caller stores nothing).
 */
export function validateAnswers(schema: FormSchema, input: unknown): ValidationResult {
  const answers = (input && typeof input === 'object' && !Array.isArray(input) ? input : {}) as Record<string, unknown>
  const errors: Record<string, string> = {}
  const clean: Answers = {}
  const files: ValidationResult['files'] = []
  const uniques: ValidationResult['uniques'] = []
  for (const section of schema.sections) {
    for (const q of section.questions) {
      const v = Object.prototype.hasOwnProperty.call(answers, q.id) ? answers[q.id] : undefined
      const empty = v === undefined || v === null || v === '' || v === false || (Array.isArray(v) && v.length === 0)
      if (empty) {
        if (q.required) errors[q.id] = q.type === 'consent' ? 'Please tick this box to continue' : 'This question is required'
        continue
      }
      switch (q.type) {
        case 'short': case 'paragraph': case 'email': case 'lk_mobile': case 'lk_nic': case 'date': case 'number': {
          if (typeof v !== 'string' && !(q.type === 'number' && typeof v === 'number')) { errors[q.id] = 'Invalid answer'; break }
          const text = String(v).replace(/\u0000/g, '').trim()
          if (!text) { if (q.required) errors[q.id] = 'This question is required'; break }
          const max = q.type === 'paragraph' ? LIMITS.paragraph : LIMITS.short
          if (text.length > max) { errors[q.id] = `Please keep this under ${max} characters`; break }
          if (q.type === 'email' && !EMAIL_PATTERN.test(text)) { errors[q.id] = 'Enter a valid email address'; break }
          if (q.type === 'lk_mobile' && !LK_MOBILE_PATTERN.test(text.replace(/[\s-]+/g, ''))) { errors[q.id] = 'Enter a Sri Lankan mobile number, e.g. 0771234567'; break }
          if (q.type === 'lk_nic' && !NIC_PATTERN.test(text.replace(/\s+/g, ''))) { errors[q.id] = 'Enter a valid NIC number (9 digits and V/X, or 12 digits)'; break }
          if (q.type === 'date' && !isRealDate(text)) { errors[q.id] = 'Enter a valid date'; break }
          if (q.type === 'number') {
            if (!/^-?\d+(\.\d+)?$/.test(text)) { errors[q.id] = 'Enter a number'; break }
            const n = Number(text)
            if (q.min !== undefined && n < q.min) { errors[q.id] = `Enter ${q.min} or more`; break }
            if (q.max !== undefined && n > q.max) { errors[q.id] = `Enter ${q.max} or less`; break }
          }
          if (q.pattern) {
            let ok = false
            try { ok = new RegExp(q.pattern).test(text) } catch { ok = false }
            if (!ok) { errors[q.id] = q.patternMessage || 'This answer is not in the expected format'; break }
          }
          clean[q.id] = q.type === 'lk_mobile' ? text.replace(/[\s-]+/g, '') : q.type === 'lk_nic' ? text.replace(/\s+/g, '').toUpperCase() : text
          if (q.unique) uniques.push({ questionId: q.id, normalised: normaliseUnique(q.type, clean[q.id] as string) })
          break
        }
        case 'choice': case 'dropdown': {
          const opt = typeof v === 'string' ? q.options?.find(o => o.id === v) : undefined
          if (!opt) { errors[q.id] = 'Choose one of the options'; break }
          clean[q.id] = opt.id
          if (q.type === 'choice' && opt.endMessage && !errors[q.id]) {
            // The first "end here" answer in form order wins.
            return { errors: {}, stop: { questionId: q.id, message: opt.endMessage }, clean: {}, files: [], uniques: [] }
          }
          break
        }
        case 'checkboxes': {
          if (!Array.isArray(v) || v.some(x => typeof x !== 'string')) { errors[q.id] = 'Invalid answer'; break }
          const ids = Array.from(new Set(v as string[]))
          if (ids.some(id => !q.options?.some(o => o.id === id))) { errors[q.id] = 'Choose from the options shown'; break }
          // Keep the form's option order.
          clean[q.id] = q.options!.filter(o => ids.includes(o.id)).map(o => o.id)
          break
        }
        case 'consent': {
          if (v !== true) { errors[q.id] = 'Please tick this box to continue'; break }
          clean[q.id] = true
          break
        }
        case 'file': {
          if (!Array.isArray(v) || v.some(x => !x || typeof x !== 'object' || typeof (x as any).id !== 'string' || typeof (x as any).secret !== 'string')) {
            errors[q.id] = 'Invalid file'; break
          }
          const list = v as Array<{ id: string; secret: string }>
          if (list.length > (q.maxFiles || 1)) { errors[q.id] = `Upload at most ${q.maxFiles || 1} file(s)`; break }
          const ids = new Set(list.map(f => f.id))
          if (ids.size !== list.length) { errors[q.id] = 'The same file was added twice'; break }
          list.forEach(f => files.push({ questionId: q.id, id: f.id.slice(0, 64), secret: f.secret.slice(0, 64) }))
          clean[q.id] = list.map(f => f.id)
          break
        }
      }
    }
  }
  return { errors, clean, files, uniques }
}

/** Questions of the schema in order, with their section. */
export function allQuestions(schema: FormSchema): Array<FormQuestion & { sectionId: string }> {
  return schema.sections.flatMap(s => s.questions.map(q => ({ ...q, sectionId: s.id })))
}

/** Plain-text version of an answer (CSV, list columns). Files become their names. */
export function answerText(q: FormQuestion, value: AnswerValue | undefined, fileNames: Map<string, string> = new Map()): string {
  if (value === undefined || value === null) return ''
  if (q.type === 'consent') return value === true ? 'Yes' : ''
  if (q.type === 'choice' || q.type === 'dropdown') return q.options?.find(o => o.id === value)?.label ?? String(value)
  if (q.type === 'checkboxes') return (Array.isArray(value) ? value as string[] : []).map(id => q.options?.find(o => o.id === id)?.label ?? id).join('; ')
  if (q.type === 'file') return (Array.isArray(value) ? value as string[] : []).map(id => fileNames.get(String(id)) ?? 'file').join('; ')
  return String(value)
}

/** List columns copied out at submit. */
export function listColumns(schema: FormSchema, clean: Answers) {
  const all = allQuestions(schema)
  const pick = (role: ListRole) => {
    const q = all.find(x => x.listRole === role)
    return q ? answerText(q, clean[q.id]).slice(0, 200) || null : null
  }
  const extra = all.filter(q => q.listRole === 'extra').map(q => answerText(q, clean[q.id])).filter(Boolean).join(' · ').slice(0, 200)
  return { name: pick('name'), phone: pick('phone'), email: pick('email'), listExtra: extra || null }
}

export function maskNic(value: string): string {
  const v = String(value || '')
  return v.length <= 3 ? '•••' : '•'.repeat(Math.max(3, v.length - 3)) + v.slice(-3)
}
export function maskDate(value: string): string {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value.slice(0, 4)}-••-••` : '••••'
}

/** One CSV cell: quoted, and a leading = + - @ (or tab/CR) is neutralised with an apostrophe. */
export function csvCell(value: unknown): string {
  let s = value === null || value === undefined ? '' : String(value)
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s
  return '"' + s.replace(/"/g, '""') + '"'
}
export function csvDocument(rows: unknown[][]): string {
  return '﻿' + rows.map(r => r.map(csvCell).join(',')).join('\r\n') + '\r\n'
}

export const STATUS_LABEL: Record<Status, string> = {
  SUBMITTED: 'Waiting for review',
  NEXT_STAGE: 'Ready for next stage',
  SELECTED: 'Selected',
  REJECTED: 'Rejected',
}
