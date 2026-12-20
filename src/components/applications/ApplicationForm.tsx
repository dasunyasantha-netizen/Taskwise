/**
 * The applicant's form: one section per step, progress bar, Back/Next, inline validation.
 * Used by the public link page and by the owner's "Preview as applicant".
 * Every applicant/owner text is rendered as plain text (React escapes it); never as HTML.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { Icon } from '../ui/Icon'
import { Spinner } from '../ui/Primitives'
import { useLanguage } from '../../i18n/Language'
import {
  type Answers, type AnswerValue, type FormQuestion, type FormSchema, type UploadedFile,
  EMAIL_PATTERN, LK_MOBILE_PATTERN, NIC_PATTERN, formatBytes,
} from './types'
import { PublicError } from './api'

export type SubmitResult = { reference?: string; closingMessage?: string; stopped?: boolean; message?: string }

type T = (text: string, vars?: Record<string, string | number>) => string

export function validateQuestion(q: FormQuestion, value: AnswerValue | undefined, t: T): string | null {
  const empty = value === undefined || value === '' || value === false || (Array.isArray(value) && value.length === 0)
  if (empty) return q.required ? (q.type === 'consent' ? t('Please tick this box to continue') : t('This question is required')) : null
  const text = typeof value === 'string' ? value.trim() : ''
  switch (q.type) {
    case 'email': if (!EMAIL_PATTERN.test(text)) return t('Enter a valid email address'); break
    case 'lk_mobile': if (!LK_MOBILE_PATTERN.test(text.replace(/[\s-]+/g, ''))) return t('Enter a Sri Lankan mobile number, e.g. 0771234567'); break
    case 'lk_nic': if (!NIC_PATTERN.test(text.replace(/\s+/g, ''))) return t('Enter a valid NIC number (9 digits and V/X, or 12 digits)'); break
    case 'number': {
      if (!/^-?\d+(\.\d+)?$/.test(text)) return t('Enter a number')
      const n = Number(text)
      if (q.min !== undefined && n < q.min) return t('Enter {n} or more', { n: q.min })
      if (q.max !== undefined && n > q.max) return t('Enter {n} or less', { n: q.max })
      break
    }
    case 'date': if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return t('Enter a valid date'); break
    case 'short': case 'paragraph':
      if (text.length > (q.type === 'paragraph' ? 5000 : 500)) return t('Please keep this under {n} characters', { n: q.type === 'paragraph' ? 5000 : 500 })
      break
    case 'file':
      if (Array.isArray(value) && value.length > (q.maxFiles || 1)) return t('Upload at most {n} file(s)', { n: q.maxFiles || 1 })
      break
  }
  if (q.pattern && typeof value === 'string' && text) {
    let ok = true
    try { ok = new RegExp(q.pattern).test(text) } catch { ok = true }
    if (!ok) return q.patternMessage || t('This answer is not in the expected format')
  }
  return null
}

/** The first "End the form here" option chosen in these questions. */
function endChoice(questions: FormQuestion[], answers: Answers): string | null {
  for (const q of questions) {
    if (q.type !== 'choice') continue
    const opt = q.options?.find(o => o.id === answers[q.id])
    if (opt?.endMessage) return opt.endMessage
  }
  return null
}

const ACCEPT: Record<string, string> = { pdf: 'application/pdf,.pdf', image: 'image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp' }

function FileField({ q, value, onChange, upload, invalid }: {
  q: FormQuestion; value: UploadedFile[]; onChange: (v: UploadedFile[]) => void
  upload?: (questionId: string, file: File, onProgress: (pct: number) => void) => Promise<UploadedFile>; invalid: boolean
}) {
  const { t } = useLanguage()
  const [busy, setBusy] = useState<{ name: string; pct: number } | null>(null)
  const [error, setError] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const max = q.maxFiles || 1
  const maxMb = q.maxMb || 10
  const accept = (q.accept || ['pdf', 'image']).map(k => ACCEPT[k]).join(',')
  const kinds = (q.accept || ['pdf', 'image']).map(k => (k === 'pdf' ? 'PDF' : t('image (JPG, PNG, WebP)'))).join(t(' or '))
  const pick = async (files: FileList | null) => {
    if (!files || !upload) return
    setError('')
    let current = value
    for (const file of Array.from(files)) {
      if (current.length >= max) { setError(t('Upload at most {n} file(s)', { n: max })); break }
      if (file.size > maxMb * 1024 * 1024) { setError(t('{name} is larger than {n} MB.', { name: file.name, n: maxMb })); continue }
      setBusy({ name: file.name, pct: 0 })
      try {
        const up = await upload(q.id, file, pct => setBusy({ name: file.name, pct }))
        current = [...current, up]
        onChange(current)
      } catch (e) {
        setError(e instanceof Error ? t(e.message) : t('Could not upload this file. Please try again.'))
      } finally { setBusy(null) }
    }
    if (input.current) input.current.value = ''
  }
  return (
    <div className="space-y-2">
      {value.map(f => (
        <div key={f.id} className="flex items-center gap-2 rounded-xl border border-tw-border bg-tw-surface-2 px-3 py-2">
          <Icon name={f.mime === 'application/pdf' ? 'file' : 'image'} className="w-4 h-4 shrink-0 text-tw-text-secondary" />
          <span className="min-w-0 flex-1 break-all text-sm text-tw-text">{f.name}</span>
          <span className="shrink-0 text-xs text-tw-text-muted">{formatBytes(f.size)}</span>
          <button type="button" className="icon-btn w-9 h-9 shrink-0" aria-label={t('Remove {name}', { name: f.name })}
            onClick={() => onChange(value.filter(x => x.id !== f.id))}><Icon name="x" className="w-4 h-4" /></button>
        </div>
      ))}
      {busy && (
        <div className="rounded-xl border border-tw-border px-3 py-2" role="status">
          <div className="flex items-center gap-2 text-sm text-tw-text"><Spinner className="w-4 h-4" /><span className="break-all">{t('Uploading {name}…', { name: busy.name })}</span></div>
          <div className="mt-2 h-1.5 rounded-full bg-tw-surface-2 overflow-hidden"><div className="h-full bg-tw-primary transition-all" style={{ width: `${busy.pct}%` }} /></div>
        </div>
      )}
      {value.length < max && (
        <label className={`btn-secondary w-full sm:w-auto cursor-pointer ${!upload || busy ? 'opacity-60 pointer-events-none' : ''} ${invalid ? 'ring-2 ring-tw-danger/60' : ''}`}>
          <Icon name="upload" className="w-4 h-4" /> {value.length ? t('Add another file') : t('Choose file')}
          <input ref={input} type="file" className="sr-only" accept={accept} multiple={max > 1} disabled={!upload || !!busy}
            onChange={e => pick(e.target.files)} />
        </label>
      )}
      <p className="text-xs text-tw-text-muted">
        {t('{kinds}, up to {n} MB each, at most {max} file(s).', { kinds, n: maxMb, max })}{' '}
        {upload ? t('If you reload this page, choose your files again.') : t('File uploads are switched off in the preview.')}
      </p>
      {error && <p className="text-sm text-tw-danger" role="alert">{error}</p>}
    </div>
  )
}

function QuestionField({ q, value, error, onChange, upload, number }: {
  q: FormQuestion; value: AnswerValue | undefined; error?: string; onChange: (v: AnswerValue) => void
  upload?: (questionId: string, file: File, onProgress: (pct: number) => void) => Promise<UploadedFile>; number: number
}) {
  const { t } = useLanguage()
  const id = `q-${q.id}`
  const describedBy = [q.help ? `${id}-help` : '', error ? `${id}-error` : ''].filter(Boolean).join(' ') || undefined
  const common = { id, 'aria-invalid': !!error, 'aria-describedby': describedBy, 'aria-required': !!q.required }
  const inputClass = `input ${error ? 'border-tw-danger focus:ring-tw-danger/30' : ''}`
  const text = typeof value === 'string' ? value : ''
  const label = (
    <span className="block font-semibold text-tw-text leading-snug whitespace-pre-wrap break-words">
      <span className="sr-only">{t('Question {n}', { n: number })}: </span>{q.label}
      {q.required && <span className="text-tw-danger ml-1" aria-hidden="true">*</span>}
    </span>
  )
  let control: React.ReactNode
  switch (q.type) {
    case 'paragraph':
      control = <textarea {...common} className={`${inputClass} min-h-[7rem]`} rows={4} maxLength={5000} value={text} onChange={e => onChange(e.target.value)} />
      break
    case 'choice':
      control = (
        <div role="radiogroup" aria-labelledby={`${id}-label`} aria-describedby={describedBy} className="space-y-2">
          {q.options!.map(o => (
            <label key={o.id} className={`flex items-start gap-3 rounded-xl border px-3 py-3 cursor-pointer transition-colors ${value === o.id ? 'border-tw-primary bg-tw-primary-light/40' : 'border-tw-border hover:bg-tw-hover'}`}>
              <input type="radio" name={id} className="mt-1 h-4 w-4 shrink-0 accent-[rgb(var(--tw-primary))]" checked={value === o.id} onChange={() => onChange(o.id)} />
              <span className="text-tw-text break-words">{o.label}</span>
            </label>
          ))}
          {!q.required && value && <button type="button" className="btn-ghost btn-sm" onClick={() => onChange('')}>{t('Clear selection')}</button>}
        </div>
      )
      break
    case 'checkboxes': {
      const list = Array.isArray(value) ? value as string[] : []
      control = (
        <div role="group" aria-labelledby={`${id}-label`} aria-describedby={describedBy} className="grid gap-2 sm:grid-cols-2">
          {q.options!.map(o => (
            <label key={o.id} className={`flex items-start gap-3 rounded-xl border px-3 py-3 cursor-pointer transition-colors ${list.includes(o.id) ? 'border-tw-primary bg-tw-primary-light/40' : 'border-tw-border hover:bg-tw-hover'}`}>
              <input type="checkbox" className="mt-1 h-4 w-4 shrink-0 accent-[rgb(var(--tw-primary))]" checked={list.includes(o.id)}
                onChange={e => onChange(e.target.checked ? [...list, o.id] : list.filter(x => x !== o.id))} />
              <span className="text-tw-text break-words">{o.label}</span>
            </label>
          ))}
        </div>
      )
      break
    }
    case 'dropdown':
      control = (
        <select {...common} className={inputClass} value={text} onChange={e => onChange(e.target.value)}>
          <option value="">{t('Choose…')}</option>
          {q.options!.map(o => <option key={o.id} value={o.id}>{o.label}</option>)}
        </select>
      )
      break
    case 'date':
      control = <input {...common} type="date" className={inputClass} value={text} onChange={e => onChange(e.target.value)} />
      break
    case 'consent':
      control = (
        <label className={`flex items-start gap-3 rounded-xl border px-3 py-3 cursor-pointer ${value === true ? 'border-tw-primary bg-tw-primary-light/40' : 'border-tw-border'}`}>
          <input {...common} type="checkbox" className="mt-1 h-5 w-5 shrink-0 accent-[rgb(var(--tw-primary))]" checked={value === true} onChange={e => onChange(e.target.checked)} />
          <span className="text-tw-text">{t('I agree')}</span>
        </label>
      )
      break
    case 'file':
      control = <FileField q={q} value={Array.isArray(value) ? value as UploadedFile[] : []} onChange={onChange} upload={upload} invalid={!!error} />
      break
    default: {
      const kind = q.type === 'email' ? { type: 'email', inputMode: 'email' as const, autoComplete: 'email' }
        : q.type === 'lk_mobile' ? { type: 'tel', inputMode: 'tel' as const, autoComplete: 'tel', placeholder: '07XXXXXXXX' }
        : q.type === 'lk_nic' ? { type: 'text', autoCapitalize: 'characters', autoComplete: 'off', spellCheck: false }
        : q.type === 'number' ? { type: 'text', inputMode: 'decimal' as const }
        : { type: 'text' }
      control = <input {...common} {...kind} className={inputClass} maxLength={500} value={text} onChange={e => onChange(e.target.value)} />
    }
  }
  return (
    <div className="card p-4 md:p-5" data-question={q.id}>
      {q.type === 'choice' || q.type === 'checkboxes'
        ? <div id={`${id}-label`} className="mb-3">{label}</div>
        : <label htmlFor={q.type === 'file' ? undefined : id} id={`${id}-label`} className="block mb-3">{label}</label>}
      {q.help && <p id={`${id}-help`} className="-mt-2 mb-3 text-sm text-tw-text-secondary whitespace-pre-wrap break-words">{q.help}</p>}
      {control}
      {error && <p id={`${id}-error`} className="mt-2 text-sm font-medium text-tw-danger flex items-start gap-1.5" role="alert"><Icon name="alert" className="w-4 h-4 mt-0.5 shrink-0" />{error}</p>}
    </div>
  )
}

export default function ApplicationForm({ title, description, companyName, logoSrc, schema, storageKey, version, submit, upload, preview = false, onExitPreview }: {
  title: string
  description: string
  companyName: string
  logoSrc: string | null
  schema: FormSchema
  storageKey?: string
  version?: string
  submit: (answers: Answers, website: string) => Promise<SubmitResult>
  upload?: (questionId: string, file: File, onProgress: (pct: number) => void) => Promise<UploadedFile>
  preview?: boolean
  onExitPreview?: () => void
}) {
  const { t } = useLanguage()
  const sections = schema.sections
  const allQuestions = useMemo(() => sections.flatMap(s => s.questions), [sections])
  const restored = useMemo(() => {
    if (!storageKey) return null
    try {
      const saved = JSON.parse(sessionStorage.getItem(storageKey) || 'null')
      if (!saved || typeof saved !== 'object') return null
      const answers: Answers = {}
      for (const q of allQuestions) if (q.type !== 'file' && saved.answers?.[q.id] !== undefined) answers[q.id] = saved.answers[q.id]
      return { answers, step: Math.min(Number(saved.step) || 0, sections.length - 1), hadFiles: !!saved.hadFiles }
    } catch { return null }
  }, [storageKey, allQuestions, sections.length])
  const [answers, setAnswers] = useState<Answers>(restored?.answers || {})
  const [step, setStep] = useState(restored?.step || 0)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [screen, setScreen] = useState<'form' | 'stopped' | 'done'>('form')
  const [message, setMessage] = useState('')
  const [reference, setReference] = useState('')
  const [closing, setClosing] = useState('')
  const [busy, setBusy] = useState(false)
  const [formError, setFormError] = useState('')
  const [website, setWebsite] = useState('') // honeypot
  const [copied, setCopied] = useState(false)
  const top = useRef<HTMLDivElement>(null)

  // Keep typed answers for this tab (files are not kept: they must be chosen again after a reload).
  useEffect(() => {
    if (!storageKey || screen !== 'form') return
    try {
      const plain: Answers = {}
      let hadFiles = false
      for (const [k, v] of Object.entries(answers)) {
        if (Array.isArray(v) && v.length && typeof v[0] === 'object') { hadFiles = true; continue }
        plain[k] = v
      }
      sessionStorage.setItem(storageKey, JSON.stringify({ answers: plain, step, version, hadFiles }))
    } catch { /* storage full or off */ }
  }, [answers, step, storageKey, version, screen])

  const clearSaved = () => { if (storageKey) try { sessionStorage.removeItem(storageKey) } catch { /* ignore */ } }
  const scrollTop = () => requestAnimationFrame(() => top.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }))
  const focusFirst = (ids: string[]) => requestAnimationFrame(() => {
    const el = document.querySelector<HTMLElement>(`[data-question="${ids[0]}"]`)
    el?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    el?.querySelector<HTMLElement>('input,textarea,select')?.focus({ preventScroll: true })
  })

  const setAnswer = (id: string, v: AnswerValue) => {
    setAnswers(a => ({ ...a, [id]: v }))
    if (errors[id]) setErrors(e => { const n = { ...e }; delete n[id]; return n })
  }
  const checkSection = (i: number) => {
    const found: Record<string, string> = {}
    for (const q of sections[i].questions) { const e = validateQuestion(q, answers[q.id], t); if (e) found[q.id] = e }
    return found
  }

  const next = () => {
    const end = endChoice(sections[step].questions, answers)
    if (end) { setMessage(end); setScreen('stopped'); clearSaved(); scrollTop(); return }
    const found = checkSection(step)
    setErrors(found)
    if (Object.keys(found).length) { focusFirst(Object.keys(found)); return }
    setStep(s => s + 1); setFormError(''); scrollTop()
  }
  const back = () => { setStep(s => Math.max(0, s - 1)); setErrors({}); setFormError(''); scrollTop() }

  const send = async () => {
    const end = endChoice(allQuestions, answers)
    if (end) { setMessage(end); setScreen('stopped'); clearSaved(); scrollTop(); return }
    for (let i = 0; i < sections.length; i++) {
      const found = checkSection(i)
      if (Object.keys(found).length) { setStep(i); setErrors(found); focusFirst(Object.keys(found)); return }
    }
    setBusy(true); setFormError('')
    try {
      const r = await submit(answers, website)
      if (r.stopped) { setMessage(r.message || ''); setScreen('stopped') }
      else { setReference(r.reference || ''); setClosing(r.closingMessage || ''); setScreen('done') }
      clearSaved(); scrollTop()
    } catch (e) {
      if (e instanceof PublicError) {
        const keys = Object.keys(e.errors)
        if (keys.length) {
          const i = sections.findIndex(s => s.questions.some(q => keys.includes(q.id)))
          const translated = Object.fromEntries(Object.entries(e.errors).map(([k, v]) => [k, t(v)]))
          if (i >= 0) { setStep(i); setErrors(translated); focusFirst(keys) }
        }
        setFormError(e.status === 404 ? t('This application link is no longer available.') : t(e.message))
      } else setFormError(t('Could not send your application. Please try again.'))
    } finally { setBusy(false) }
  }

  const header = (
    <div className="card p-5 md:p-6 border-t-4 border-t-tw-primary">
      <div className="flex items-center gap-3 mb-3">
        {logoSrc && <img src={logoSrc} alt="" className="w-12 h-12 rounded-xl object-contain bg-white border border-tw-border shrink-0" />}
        <p className="text-sm font-semibold text-tw-text-secondary break-words">{companyName}</p>
      </div>
      <h1 className="text-xl md:text-2xl font-bold text-tw-text break-words">{title}</h1>
      {step === 0 && screen === 'form' && description && <p className="mt-3 text-tw-text-secondary whitespace-pre-wrap break-words">{description}</p>}
      {step === 0 && screen === 'form' && (
        <p className="mt-3 text-xs text-tw-text-muted">
          <span className="text-tw-danger" aria-hidden="true">* </span>{t('Required question')}. {t('Your answers are kept on this device until you send the form. Files must be chosen again if you reload the page.')}
        </p>
      )}
      {restored?.hadFiles && step > 0 && screen === 'form' && (
        <p className="mt-3 alert-warning text-sm">{t('The page was reloaded: please choose your files again.')}</p>
      )}
    </div>
  )

  if (screen === 'stopped') return (
    <div ref={top} className="space-y-4">
      {header}
      <div className="card p-5 md:p-6" role="status">
        <div className="flex items-start gap-3">
          <span className="icon-tile tile-amber w-10 h-10 shrink-0"><Icon name="info" className="w-5 h-5" /></span>
          <p className="text-tw-text whitespace-pre-wrap break-words">{message}</p>
        </div>
        <p className="mt-4 text-sm text-tw-text-secondary">{t('Nothing has been sent.')}</p>
        <button type="button" className="btn-secondary mt-4" onClick={() => { setScreen('form'); setStep(0); scrollTop() }}>
          <Icon name="undo" className="w-4 h-4" /> {t('Change my answers')}
        </button>
      </div>
    </div>
  )

  if (screen === 'done') return (
    <div ref={top} className="space-y-4">
      {header}
      <div className="card p-5 md:p-6 text-center" role="status">
        <span className="icon-tile tile-green w-14 h-14 rounded-2xl mx-auto"><Icon name="check" className="w-7 h-7" /></span>
        <h2 className="mt-4 text-lg font-bold text-tw-text">{preview ? t('Preview: nothing was sent') : t('Application sent')}</h2>
        {reference && <>
          <p className="mt-3 text-sm text-tw-text-secondary">{t('Your reference number')}</p>
          <p data-reference className="mt-1 text-2xl font-bold tracking-wider text-tw-text font-mono break-all">{reference}</p>
          <button type="button" className="btn-ghost btn-sm mt-2" onClick={() => { navigator.clipboard?.writeText(reference).then(() => setCopied(true)).catch(() => {}) }}>
            <Icon name={copied ? 'check' : 'copy'} className="w-4 h-4" /> {copied ? t('Copied') : t('Copy')}
          </button>
          <p className="mt-2 text-xs text-tw-text-muted">{t('Keep this number. Quote it if you contact us about your application.')}</p>
        </>}
        {closing && <p className="mt-4 text-tw-text whitespace-pre-wrap break-words text-left sm:text-center">{closing}</p>}
        {preview && onExitPreview && <button type="button" className="btn-primary mt-5" onClick={onExitPreview}>{t('Back to the builder')}</button>}
      </div>
    </div>
  )

  const section = sections[step]
  const last = step === sections.length - 1
  const pct = Math.round(((step + 1) / sections.length) * 100)
  let numberBefore = 0
  for (let i = 0; i < step; i++) numberBefore += sections[i].questions.length
  return (
    <div ref={top} className="space-y-4">
      {header}
      <div className="px-1" aria-live="polite">
        <div className="flex items-center justify-between gap-2 text-sm text-tw-text-secondary">
          <span className="font-semibold">{t('Section {x} of {y}', { x: step + 1, y: sections.length })}</span>
          <span>{pct}%</span>
        </div>
        <div className="mt-2 h-2 rounded-full bg-tw-surface-2 border border-tw-border overflow-hidden" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label={t('Progress')}>
          <div className="h-full bg-tw-primary transition-all" style={{ width: `${pct}%` }} />
        </div>
      </div>
      <form noValidate onSubmit={e => { e.preventDefault(); if (last) send(); else next() }} className="space-y-4">
        <div className="card p-4 md:p-5 bg-tw-primary-light/30">
          <h2 className="text-lg font-bold text-tw-text break-words">{section.title}</h2>
          {section.description && <p className="mt-2 text-sm text-tw-text-secondary whitespace-pre-wrap break-words">{section.description}</p>}
        </div>
        {section.questions.map((q, i) => (
          <QuestionField key={q.id} q={q} number={numberBefore + i + 1} value={answers[q.id]} error={errors[q.id]} onChange={v => setAnswer(q.id, v)} upload={upload} />
        ))}
        {/* Honeypot: hidden from people and screen readers; bots fill it in. */}
        <div aria-hidden="true" style={{ position: 'absolute', left: '-10000px', width: 1, height: 1, overflow: 'hidden' }}>
          <label>Website<input type="text" name="website" tabIndex={-1} autoComplete="off" value={website} onChange={e => setWebsite(e.target.value)} /></label>
        </div>
        {Object.keys(errors).length > 0 && <div className="alert-error" role="alert">{t('Please check the highlighted answers.')}</div>}
        {formError && <div className="alert-error" role="alert">{formError}</div>}
        <div className="flex items-center justify-between gap-3 pt-1 pb-6">
          {step > 0
            ? <button type="button" className="btn-secondary" onClick={back}><Icon name="arrowLeft" className="w-4 h-4" /> {t('Back')}</button>
            : <span />}
          <button type="submit" className="btn-primary min-w-[8rem]" disabled={busy}>
            {busy ? <><Spinner className="w-4 h-4" /> {t('Sending…')}</> : last ? <>{t('Submit')} <Icon name="send" className="w-4 h-4" /></> : <>{t('Next')} <Icon name="arrowRight" className="w-4 h-4" /></>}
          </button>
        </div>
      </form>
    </div>
  )
}
