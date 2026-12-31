/**
 * Builder: sections and questions of an application. The server cleans and re-checks the
 * schema on save (server/src/helpers/recruitment.ts sanitizeSchema).
 */
import { useBackLayer } from '../../lib/useBackLayer'
import { useEffect, useRef, useState } from 'react'
import { useLanguage } from '../../i18n/Language'
import { Icon } from '../ui/Icon'
import { LoadingBlock } from '../ui/Primitives'
import { useConfirm } from '../ConfirmDialog'
import { applicationsApi } from './api'
import ApplicationForm from './ApplicationForm'
import {
  QUESTION_TYPE_LABEL, newId, type FileKind, type FormOption, type FormQuestion, type FormSchema, type FormSection, type QuestionType, type ListRole,
} from './types'

const TYPES = Object.keys(QUESTION_TYPE_LABEL) as QuestionType[]
const HAS_OPTIONS: QuestionType[] = ['choice', 'checkboxes', 'dropdown']
const CAN_BE_UNIQUE: QuestionType[] = ['short', 'email', 'lk_mobile', 'lk_nic', 'number']
const CAN_HAVE_PATTERN: QuestionType[] = ['short', 'paragraph']

function blankQuestion(type: QuestionType = 'short'): FormQuestion {
  const q: FormQuestion = { id: newId('q'), type, label: '' }
  if (HAS_OPTIONS.includes(type)) q.options = [{ id: newId('o'), label: 'Option 1' }]
  if (type === 'file') { q.maxFiles = 1; q.maxMb = 10; q.accept = ['pdf', 'image'] }
  return q
}
const blankSection = (n: number): FormSection => ({ id: newId('s'), title: `Section ${n}`, questions: [blankQuestion()] })

/** Guess list columns (name / phone / email) when the owner has not chosen them. */
function guessRoles(schema: FormSchema): FormSchema {
  const all = schema.sections.flatMap(s => s.questions)
  const has = (r: ListRole) => all.some(q => q.listRole === r)
  if (!has('phone')) { const q = all.find(x => x.type === 'lk_mobile' && !x.listRole); if (q) q.listRole = 'phone' }
  if (!has('email')) { const q = all.find(x => x.type === 'email' && !x.listRole); if (q) q.listRole = 'email' }
  if (!has('name')) { const q = all.find(x => x.type === 'short' && /name/i.test(x.label) && !x.listRole); if (q) q.listRole = 'name' }
  return schema
}

function move<T>(list: T[], from: number, to: number): T[] {
  if (to < 0 || to >= list.length) return list
  const copy = list.slice(); const [x] = copy.splice(from, 1); copy.splice(to, 0, x); return copy
}

function OptionsEditor({ q, onChange }: { q: FormQuestion; onChange: (q: FormQuestion) => void }) {
  const { t } = useLanguage()
  const options = q.options || []
  const set = (opts: FormOption[]) => onChange({ ...q, options: opts })
  return (
    <div className="space-y-2">
      <p className="label">{t('Options')}</p>
      {options.map((o, i) => (
        <div key={o.id} className="rounded-xl border border-tw-border p-2 space-y-2">
          <div className="flex items-center gap-1.5">
            <input className="input flex-1 min-w-0" value={o.label} aria-label={t('Option {n}', { n: i + 1 })} maxLength={200}
              onChange={e => set(options.map(x => x.id === o.id ? { ...x, label: e.target.value } : x))} />
            <button type="button" className="icon-btn w-9 h-9" aria-label={t('Move up')} disabled={i === 0} onClick={() => set(move(options, i, i - 1))}><Icon name="arrowUp" className="w-4 h-4" /></button>
            <button type="button" className="icon-btn w-9 h-9" aria-label={t('Move down')} disabled={i === options.length - 1} onClick={() => set(move(options, i, i + 1))}><Icon name="arrowDown" className="w-4 h-4" /></button>
            <button type="button" className="icon-btn w-9 h-9" aria-label={t('Remove option')} disabled={options.length === 1} onClick={() => set(options.filter(x => x.id !== o.id))}><Icon name="x" className="w-4 h-4" /></button>
          </div>
          {q.type === 'choice' && (
            <div>
              <label className="flex items-center gap-2 text-sm text-tw-text-secondary">
                <input type="checkbox" checked={o.endMessage !== undefined}
                  onChange={e => set(options.map(x => x.id === o.id ? (e.target.checked ? { ...x, endMessage: x.endMessage || t('Thank you for your interest. You are not eligible for this application.') } : { id: x.id, label: x.label }) : x))} />
                {t('End the form here when this is chosen')}
              </label>
              {o.endMessage !== undefined && (
                <textarea className="input mt-2 text-sm" rows={2} maxLength={1000} aria-label={t('Message shown when the form ends')} value={o.endMessage}
                  onChange={e => set(options.map(x => x.id === o.id ? { ...x, endMessage: e.target.value } : x))} />
              )}
            </div>
          )}
        </div>
      ))}
      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn-secondary btn-sm" disabled={options.length >= 100}
          onClick={() => set([...options, { id: newId('o'), label: `Option ${options.length + 1}` }])}><Icon name="plus" className="w-4 h-4" /> {t('Add option')}</button>
        <button type="button" className="btn-ghost btn-sm" onClick={() => {
          const text = window.prompt(t('Paste options, one per line'))
          if (!text) return
          const added = text.split(/\r?\n/).map(s => s.trim()).filter(Boolean).slice(0, 100 - options.length).map(label => ({ id: newId('o'), label }))
          set([...options.filter(o => !/^Option \d+$/.test(o.label)), ...added])
        }}>{t('Paste a list')}</button>
      </div>
    </div>
  )
}

function QuestionEditor({ q, onChange }: { q: FormQuestion; onChange: (q: FormQuestion) => void }) {
  const { t } = useLanguage()
  const setType = (type: QuestionType) => {
    const next: FormQuestion = { id: q.id, type, label: q.label, help: q.help, required: q.required, listRole: q.listRole }
    if (HAS_OPTIONS.includes(type)) next.options = q.options?.length ? q.options.map(o => type === 'choice' ? o : { id: o.id, label: o.label }) : [{ id: newId('o'), label: 'Option 1' }]
    if (type === 'file') { next.maxFiles = q.maxFiles || 1; next.maxMb = q.maxMb || 10; next.accept = q.accept || ['pdf', 'image'] }
    if (CAN_BE_UNIQUE.includes(type)) next.unique = q.unique
    if (CAN_HAVE_PATTERN.includes(type)) { next.pattern = q.pattern; next.patternMessage = q.patternMessage }
    onChange(next)
  }
  const accept = q.accept || ['pdf', 'image']
  return (
    <div className="space-y-3">
      <div>
        <label className="label" htmlFor={`label-${q.id}`}>{t('Question')}</label>
        <textarea id={`label-${q.id}`} className="input" rows={2} maxLength={500} value={q.label} onChange={e => onChange({ ...q, label: e.target.value })} />
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label className="label" htmlFor={`type-${q.id}`}>{t('Type')}</label>
          <select id={`type-${q.id}`} className="input" value={q.type} onChange={e => setType(e.target.value as QuestionType)}>
            {TYPES.map(type => <option key={type} value={type}>{t(QUESTION_TYPE_LABEL[type])}</option>)}
          </select>
        </div>
        <div>
          <label className="label" htmlFor={`role-${q.id}`}>{t('Show in the submissions list as')}</label>
          <select id={`role-${q.id}`} className="input" value={q.listRole || ''} onChange={e => onChange({ ...q, listRole: (e.target.value || undefined) as ListRole | undefined })}>
            <option value="">{t('Not shown')}</option>
            <option value="name">{t("Applicant's name")}</option>
            <option value="phone">{t("Applicant's phone")}</option>
            <option value="email">{t("Applicant's email")}</option>
            <option value="extra">{t('Extra detail (e.g. district, role)')}</option>
          </select>
        </div>
      </div>
      <div>
        <label className="label" htmlFor={`help-${q.id}`}>{t('Help text (optional)')}</label>
        <input id={`help-${q.id}`} className="input" maxLength={1000} value={q.help || ''} onChange={e => onChange({ ...q, help: e.target.value || undefined })} />
      </div>
      {HAS_OPTIONS.includes(q.type) && <OptionsEditor q={q} onChange={onChange} />}
      {q.type === 'number' && (
        <div className="grid grid-cols-2 gap-3">
          <div><label className="label" htmlFor={`min-${q.id}`}>{t('Lowest allowed')}</label>
            <input id={`min-${q.id}`} className="input" inputMode="decimal" value={q.min ?? ''} onChange={e => onChange({ ...q, min: e.target.value === '' || Number.isNaN(Number(e.target.value)) ? undefined : Number(e.target.value) })} /></div>
          <div><label className="label" htmlFor={`max-${q.id}`}>{t('Highest allowed')}</label>
            <input id={`max-${q.id}`} className="input" inputMode="decimal" value={q.max ?? ''} onChange={e => onChange({ ...q, max: e.target.value === '' || Number.isNaN(Number(e.target.value)) ? undefined : Number(e.target.value) })} /></div>
        </div>
      )}
      {q.type === 'file' && (
        <div className="grid gap-3 sm:grid-cols-3">
          <div><label className="label" htmlFor={`mf-${q.id}`}>{t('Most files')}</label>
            <select id={`mf-${q.id}`} className="input" value={q.maxFiles || 1} onChange={e => onChange({ ...q, maxFiles: Number(e.target.value) })}>
              {Array.from({ length: 10 }, (_, i) => i + 1).map(n => <option key={n} value={n}>{n}</option>)}</select></div>
          <div><label className="label" htmlFor={`mb-${q.id}`}>{t('Largest file (MB)')}</label>
            <select id={`mb-${q.id}`} className="input" value={q.maxMb || 10} onChange={e => onChange({ ...q, maxMb: Number(e.target.value) })}>
              {[1, 2, 3, 5, 10].map(n => <option key={n} value={n}>{n}</option>)}</select></div>
          <fieldset><legend className="label">{t('Accepted files')}</legend>
            {(['pdf', 'image'] as FileKind[]).map(k => (
              <label key={k} className="flex items-center gap-2 text-sm text-tw-text">
                <input type="checkbox" checked={accept.includes(k)} disabled={accept.includes(k) && accept.length === 1}
                  onChange={e => onChange({ ...q, accept: e.target.checked ? [...accept, k] : accept.filter(x => x !== k) })} />
                {k === 'pdf' ? 'PDF' : t('Images (JPG, PNG, WebP)')}
              </label>))}
          </fieldset>
        </div>
      )}
      <div className="flex flex-wrap gap-x-5 gap-y-2">
        <label className="flex items-center gap-2 text-sm text-tw-text"><input type="checkbox" checked={!!q.required} onChange={e => onChange({ ...q, required: e.target.checked || undefined })} /> {t('Required')}</label>
        {CAN_BE_UNIQUE.includes(q.type) && (
          <label className="flex items-center gap-2 text-sm text-tw-text"><input type="checkbox" checked={!!q.unique} onChange={e => onChange({ ...q, unique: e.target.checked || undefined })} /> {t('Must be unique (one application per answer)')}</label>
        )}
      </div>
      {CAN_HAVE_PATTERN.includes(q.type) && (
        <details className="rounded-xl border border-tw-border px-3 py-2" open={!!q.pattern}>
          <summary className="cursor-pointer text-sm font-semibold text-tw-text-secondary">{t('Advanced: answer pattern')}</summary>
          <div className="mt-2 grid gap-3 sm:grid-cols-2">
            <div><label className="label" htmlFor={`pat-${q.id}`}>{t('Pattern (regular expression)')}</label>
              <input id={`pat-${q.id}`} className="input font-mono text-sm" maxLength={200} placeholder="^[0-9]{4}$" value={q.pattern || ''} onChange={e => onChange({ ...q, pattern: e.target.value || undefined })} /></div>
            <div><label className="label" htmlFor={`patm-${q.id}`}>{t('Message when it does not match')}</label>
              <input id={`patm-${q.id}`} className="input" maxLength={200} value={q.patternMessage || ''} onChange={e => onChange({ ...q, patternMessage: e.target.value || undefined })} /></div>
          </div>
        </details>
      )}
    </div>
  )
}

export default function ApplicationBuilder({ id, onDone, companyName }: { id?: string; onDone: (id?: string) => void; companyName: string }) {
  const { t } = useLanguage()
  const { confirm, dialog } = useConfirm()
  const [loading, setLoading] = useState(!!id)
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [closingMessage, setClosingMessage] = useState('')
  const [schema, setSchema] = useState<FormSchema>({ sections: [blankSection(1)] })
  const [submissions, setSubmissions] = useState(0)
  const [open, setOpen] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [preview, setPreview] = useState(false)

  useEffect(() => {
    if (!id) return
    applicationsApi.get(id).then(f => {
      setTitle(f.title); setDescription(f.description); setClosingMessage(f.closingMessage)
      setSchema(f.schema); setSubmissions(f.counts.total); setLoading(false)
    }).catch(e => { setError(e.message); setLoading(false) })
  }, [id])

  // The phone's Back button: preview, then the builder. Unsaved changes ask first.
  const now = JSON.stringify([title, description, closingMessage, schema])
  const saved = useRef(now)
  useEffect(() => { if (!loading) saved.current = now }, [loading]) // eslint-disable-line react-hooks/exhaustive-deps
  const leave = async () => {
    if (now !== saved.current && !(await confirm({ title: 'Leave without saving?', message: 'What you typed will be lost.', confirmLabel: 'Leave', tone: 'danger' }))) return
    onDone(id)
  }
  useBackLayer(true, () => { void leave(); return false })
  useBackLayer(preview, () => setPreview(false))

  const setSections = (sections: FormSection[]) => setSchema({ sections })
  const updateSection = (sid: string, patch: Partial<FormSection>) => setSections(schema.sections.map(s => s.id === sid ? { ...s, ...patch } : s))
  const updateQuestion = (sid: string, q: FormQuestion) => updateSection(sid, { questions: schema.sections.find(s => s.id === sid)!.questions.map(x => x.id === q.id ? q : x) })
  const moveQuestion = (si: number, qi: number, dir: -1 | 1) => {
    const sections = schema.sections.map(s => ({ ...s, questions: s.questions.slice() }))
    const list = sections[si].questions
    const target = qi + dir
    if (target >= 0 && target < list.length) { sections[si].questions = move(list, qi, target) }
    else if (sections[si + dir]) {
      // Past the end of the section: move into the neighbouring section.
      const [q] = list.splice(qi, 1)
      if (dir === 1) sections[si + 1].questions.unshift(q); else sections[si - 1].questions.push(q)
    }
    setSections(sections)
  }

  const save = async () => {
    setError('')
    if (!title.trim()) { setError(t('Give the application a title')); return }
    const empty = schema.sections.flatMap(s => s.questions).find(q => !q.label.trim())
    if (empty) { setOpen(empty.id); setError(t('Every question needs text')); return }
    setSaving(true)
    try {
      const body = { title, description, closingMessage, schema: guessRoles(JSON.parse(JSON.stringify(schema))) }
      if (id) { await applicationsApi.update(id, body); onDone(id) }
      else { const r = await applicationsApi.create(body); onDone(r.id) }
    } catch (e) { setError(e instanceof Error ? t(e.message) : String(e)) }
    finally { setSaving(false) }
  }

  if (loading) return <div className="page"><LoadingBlock /></div>

  if (preview) return (
    <div className="page">
      <div className="mx-auto max-w-2xl">
        <div className="alert-info mb-4 flex flex-wrap items-center justify-between gap-2">
          <span>{t('Preview as applicant. Nothing you enter here is sent or saved.')}</span>
          <button type="button" className="btn-secondary btn-sm" onClick={() => setPreview(false)}><Icon name="arrowLeft" className="w-4 h-4" /> {t('Back to the builder')}</button>
        </div>
        <ApplicationForm preview title={title || t('Untitled application')} description={description} companyName={companyName} logoSrc={null}
          schema={schema} onExitPreview={() => setPreview(false)}
          submit={async () => ({ reference: 'APP-PREVIEW', closingMessage })} />
      </div>
    </div>
  )

  let number = 0
  return (
    <div className="page pb-24 md:pb-8">
      {dialog}
      <div className="sticky top-0 z-20 -mx-1 px-1 py-2 mb-3 bg-tw-bg/95 backdrop-blur">
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className="btn-ghost" onClick={leave}><Icon name="arrowLeft" className="w-4 h-4" /> {t('Back')}</button>
          <h1 className="page-title flex-1 min-w-[8rem] truncate">{id ? t('Edit application') : t('New application')}</h1>
          <button type="button" className="btn-secondary" onClick={() => setPreview(true)}><Icon name="eye" className="w-4 h-4" /> {t('Preview as applicant')}</button>
          <button type="button" className="btn-primary" disabled={saving} onClick={save}><Icon name="check" className="w-4 h-4" /> {saving ? t('Saving…') : t('Save application')}</button>
        </div>
        {error && <p className="mt-2 alert-error" role="alert">{error}</p>}
      </div>
      {id && submissions > 0 && (
        <div className="alert-info mb-4">{t('{n} applications already received. They keep the questions as they were when sent; removing a question never deletes stored answers.', { n: submissions })}</div>
      )}
      <div className="card p-4 md:p-5 space-y-3 mb-4">
        <div><label className="label" htmlFor="app-title">{t('Title')}</label>
          <input id="app-title" className="input text-lg font-semibold" maxLength={200} value={title} onChange={e => setTitle(e.target.value)} /></div>
        <div><label className="label" htmlFor="app-desc">{t('Description shown at the top')}</label>
          <textarea id="app-desc" className="input" rows={3} maxLength={5000} value={description} onChange={e => setDescription(e.target.value)} /></div>
        <div><label className="label" htmlFor="app-closing">{t('Thank-you message (after sending)')}</label>
          <textarea id="app-closing" className="input" rows={2} maxLength={2000} value={closingMessage} onChange={e => setClosingMessage(e.target.value)} /></div>
      </div>

      <div className="space-y-5">
        {schema.sections.map((s, si) => (
          <section key={s.id} className="card p-3 md:p-4 border-l-4 border-l-tw-primary" aria-label={t('Section {x} of {y}', { x: si + 1, y: schema.sections.length })}>
            <div className="flex items-center gap-1.5 mb-2">
              <span className="badge-primary">{t('Section {x} of {y}', { x: si + 1, y: schema.sections.length })}</span>
              <span className="flex-1" />
              <button type="button" className="icon-btn w-9 h-9" aria-label={t('Move section up')} disabled={si === 0} onClick={() => setSections(move(schema.sections, si, si - 1))}><Icon name="arrowUp" className="w-4 h-4" /></button>
              <button type="button" className="icon-btn w-9 h-9" aria-label={t('Move section down')} disabled={si === schema.sections.length - 1} onClick={() => setSections(move(schema.sections, si, si + 1))}><Icon name="arrowDown" className="w-4 h-4" /></button>
              <button type="button" className="icon-btn w-9 h-9 text-tw-danger" aria-label={t('Delete section')} disabled={schema.sections.length === 1}
                onClick={async () => { if (await confirm({ title: t('Delete this section and its {n} questions?', { n: s.questions.length }), confirmLabel: t('Delete'), tone: 'danger' })) setSections(schema.sections.filter(x => x.id !== s.id)) }}>
                <Icon name="trash" className="w-4 h-4" /></button>
            </div>
            <input className="input font-semibold" aria-label={t('Section title')} maxLength={200} value={s.title} onChange={e => updateSection(s.id, { title: e.target.value })} />
            <textarea className="input mt-2 text-sm" rows={2} aria-label={t('Section description')} placeholder={t('Section description (optional)')} maxLength={5000}
              value={s.description || ''} onChange={e => updateSection(s.id, { description: e.target.value || undefined })} />
            <div className="mt-3 space-y-2">
              {s.questions.map((q, qi) => {
                number++
                const isOpen = open === q.id
                return (
                  <div key={q.id} className={`rounded-2xl border ${isOpen ? 'border-tw-primary' : 'border-tw-border'} bg-tw-surface`}>
                    <div className="flex items-start gap-1 p-2">
                      <button type="button" className="flex-1 min-w-0 text-left px-1 py-1" aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : q.id)}>
                        <span className="block text-sm font-semibold text-tw-text break-words">{number}. {q.label || <em className="text-tw-text-muted">{t('Untitled question')}</em>}{q.required && <span className="text-tw-danger"> *</span>}</span>
                        <span className="block text-xs text-tw-text-secondary">{t(QUESTION_TYPE_LABEL[q.type])}{q.unique ? ` · ${t('unique')}` : ''}{q.options?.some(o => o.endMessage) ? ` · ${t('can end the form')}` : ''}{q.listRole ? ` · ${t('in list')}` : ''}</span>
                      </button>
                      <button type="button" className="icon-btn w-9 h-9" aria-label={t('Move up')} disabled={si === 0 && qi === 0} onClick={() => moveQuestion(si, qi, -1)}><Icon name="arrowUp" className="w-4 h-4" /></button>
                      <button type="button" className="icon-btn w-9 h-9" aria-label={t('Move down')} disabled={si === schema.sections.length - 1 && qi === s.questions.length - 1} onClick={() => moveQuestion(si, qi, 1)}><Icon name="arrowDown" className="w-4 h-4" /></button>
                    </div>
                    {isOpen && (
                      <div className="border-t border-tw-border p-3">
                        <QuestionEditor q={q} onChange={nq => updateQuestion(s.id, nq)} />
                        <div className="mt-3 flex flex-wrap gap-2 justify-end">
                          <button type="button" className="btn-ghost btn-sm" onClick={() => {
                            const copy: FormQuestion = { ...JSON.parse(JSON.stringify(q)), id: newId('q'), listRole: undefined }
                            copy.options = copy.options?.map(o => ({ ...o, id: newId('o') }))
                            const qs = s.questions.slice(); qs.splice(qi + 1, 0, copy); updateSection(s.id, { questions: qs }); setOpen(copy.id)
                          }}><Icon name="copy" className="w-4 h-4" /> {t('Duplicate')}</button>
                          <button type="button" className="btn-ghost btn-sm text-tw-danger" onClick={async () => {
                            if (await confirm({ title: t('Delete this question?'), message: submissions ? t('Answers already received are kept.') : undefined, confirmLabel: t('Delete'), tone: 'danger' }))
                              updateSection(s.id, { questions: s.questions.filter(x => x.id !== q.id) })
                          }}><Icon name="trash" className="w-4 h-4" /> {t('Delete')}</button>
                          <button type="button" className="btn-secondary btn-sm" onClick={() => setOpen(null)}>{t('Done')}</button>
                        </div>
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
              <button type="button" className="btn-secondary btn-sm" onClick={() => { const q = blankQuestion(); updateSection(s.id, { questions: [...s.questions, q] }); setOpen(q.id) }}>
                <Icon name="plus" className="w-4 h-4" /> {t('Add question')}</button>
            </div>
          </section>
        ))}
        <button type="button" className="btn-secondary w-full" onClick={() => setSections([...schema.sections, blankSection(schema.sections.length + 1)])}>
          <Icon name="plus" className="w-4 h-4" /> {t('Add section')}</button>
      </div>

      <div className="mt-6 flex flex-wrap items-center justify-end gap-2">
        <button type="button" className="btn-ghost" onClick={leave}>{t('Cancel')}</button>
        <button type="button" className="btn-primary" disabled={saving} onClick={save}>{saving ? t('Saving…') : t('Save application')}</button>
      </div>
    </div>
  )
}
