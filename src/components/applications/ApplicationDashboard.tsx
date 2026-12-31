/**
 * One application: share box (link, copy, share, QR, new link), status cards, submissions list,
 * submission detail (side panel on desktop, sheet on phone), bulk status change, CSV export, delete.
 * Applicant answers are always rendered as text.
 */
import { OverlayBack } from '../ui/OverlayBack'
import { BackLayer } from '../../lib/useBackLayer'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { AuthUser } from '../../types'
import { useLanguage, displayDate } from '../../i18n/Language'
import { Icon, type IconName } from '../ui/Icon'
import { LoadingBlock, Spinner } from '../ui/Primitives'
import { useConfirm } from '../ConfirmDialog'
import { applicationsApi, saveBlob, type FormDetail, type ResponseDetail, type ResponseRow } from './api'
import { QrCode, qrPngBlob } from './QrCode'
import { STATUSES, STATUS_BADGE, STATUS_LABEL, formatBytes, publicFormUrl, type Counts, type FormQuestion, type Status } from './types'

type Filter = Status | 'ALL'

function ShareBox({ form, onRegenerated }: { form: FormDetail; onRegenerated: (token: string) => void }) {
  const { t } = useLanguage()
  const { confirm, dialog } = useConfirm()
  const [copied, setCopied] = useState(false)
  const [showQr, setShowQr] = useState(false)
  const [busy, setBusy] = useState(false)
  const url = publicFormUrl(form.publicToken, form.publicSlug)
  const copy = () => navigator.clipboard?.writeText(url).then(() => { setCopied(true); setTimeout(() => setCopied(false), 2000) }).catch(() => {})
  const share = async () => {
    try { await navigator.share({ title: form.title, text: form.title, url }) } catch { /* cancelled */ }
  }
  const regenerate = async () => {
    if (!await confirm({ title: t('Create a new link?'), message: t('The current link stops working at once. Anyone who has it will see "not available". Share the new link again.'), confirmLabel: t('Create new link'), tone: 'danger' })) return
    setBusy(true)
    try { const r = await applicationsApi.regenerateLink(form.id); onRegenerated(r.publicToken) } finally { setBusy(false) }
  }
  return (
    <div className="card p-4 md:p-5">
      {dialog}
      <p className="section-label mb-2">{t('Public link')}</p>
      <div className="flex flex-col sm:flex-row gap-2">
        <input readOnly className="input font-mono text-sm min-w-0 flex-1" value={url} aria-label={t('Public link')} onFocus={e => e.currentTarget.select()} />
        <div className="flex flex-wrap gap-2">
          <button type="button" className="btn-primary" onClick={copy}><Icon name={copied ? 'check' : 'copy'} className="w-4 h-4" /> {copied ? t('Copied') : t('Copy link')}</button>
          {typeof navigator.share === 'function' && <button type="button" className="btn-secondary" onClick={share}><Icon name="send" className="w-4 h-4" /> {t('Share')}</button>}
          <button type="button" className="btn-secondary" onClick={() => setShowQr(true)}><Icon name="grid" className="w-4 h-4" /> {t('QR code')}</button>
        </div>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1">
        <a href={url} target="_blank" rel="noopener noreferrer" className="text-sm text-tw-primary-text font-semibold inline-flex items-center gap-1"><Icon name="external" className="w-4 h-4" /> {t('Open the form')}</a>
        <button type="button" className="text-sm text-tw-text-secondary hover:text-tw-danger inline-flex items-center gap-1 min-h-9" disabled={busy} onClick={regenerate}><Icon name="refresh" className="w-4 h-4" /> {t('Create a new link')}</button>
      </div>
      {showQr && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label={t('QR code')} onClick={() => setShowQr(false)}>
          <BackLayer onBack={() => setShowQr(false)} />
          <div className="modal-panel max-w-sm" onClick={e => e.stopPropagation()}>
            <div className="modal-header"><p className="modal-title break-words">{form.title}</p></div>
            <div className="modal-body flex flex-col items-center gap-3">
              <QrCode text={url} title={t('QR code for the application link')} />
              <p className="text-xs text-tw-text-secondary text-center">{t('Scan with a phone camera to open the form. Made on this device; no outside service is used.')}</p>
            </div>
            <div className="modal-footer">
              <button type="button" className="btn-ghost" onClick={() => setShowQr(false)}>{t('Close')}</button>
              <button type="button" className="btn-primary" onClick={async () => { const b = await qrPngBlob(url); if (b) saveBlob(b, 'application-qr.png') }}><Icon name="download" className="w-4 h-4" /> {t('Download PNG')}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

const CARDS: Array<{ key: Filter; label: string; icon: IconName; tone: string; count: (c: Counts) => number }> = [
  { key: 'ALL', label: 'Submitted', icon: 'inbox', tone: 'tile-blue', count: c => c.total },
  { key: 'SUBMITTED', label: 'Waiting for review', icon: 'hourglass', tone: 'tile-amber', count: c => c.SUBMITTED },
  { key: 'NEXT_STAGE', label: 'Ready for next stage', icon: 'arrowRight', tone: 'tile-indigo', count: c => c.NEXT_STAGE },
  { key: 'SELECTED', label: 'Selected', icon: 'check', tone: 'tile-green', count: c => c.SELECTED },
  { key: 'REJECTED', label: 'Rejected', icon: 'xCircle', tone: 'tile-red', count: c => c.REJECTED },
]

function answerLines(q: FormQuestion, value: unknown, files: ResponseDetail['files'], t: (s: string) => string): string[] {
  if (value === undefined || value === null || value === '') return []
  if (q.type === 'consent') return value === true ? [t('Yes, agreed')] : []
  if (q.type === 'choice' || q.type === 'dropdown') return [q.options?.find(o => o.id === value)?.label ?? String(value)]
  if (q.type === 'checkboxes') return (Array.isArray(value) ? value : []).map(id => q.options?.find(o => o.id === id)?.label ?? String(id))
  if (q.type === 'file') return []
  return [String(value)]
}

function StatusButtons({ current, onPick, busy }: { current?: Status; onPick: (s: Status) => void; busy: boolean }) {
  const { t } = useLanguage()
  return (
    <div className="grid grid-cols-[repeat(auto-fit,minmax(min(10rem,100%),1fr))] gap-2">
      {STATUSES.map(s => (
        <button key={s} type="button" disabled={busy || s === current} aria-pressed={s === current} onClick={() => onPick(s)}
          className={`btn-sm rounded-xl border px-3 py-2 text-sm font-semibold transition-colors ${s === current ? 'border-tw-primary bg-tw-primary-light/50 text-tw-text' : 'border-tw-border text-tw-text-secondary hover:bg-tw-hover'}`}>
          {t(STATUS_LABEL[s])}
        </button>
      ))}
    </div>
  )
}

function DetailPanel({ formId, responseId, onClose, onChanged }: { formId: string; responseId: string; onClose: () => void; onChanged: (counts: Counts) => void }) {
  const { t, language } = useLanguage()
  const [detail, setDetail] = useState<ResponseDetail | null>(null)
  const [error, setError] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [fileBusy, setFileBusy] = useState<string | null>(null)
  const panel = useRef<HTMLDivElement>(null)
  const load = useCallback(() => applicationsApi.response(formId, responseId).then(setDetail).catch(e => setError(e.message)), [formId, responseId])
  useEffect(() => { setDetail(null); load() }, [load])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    panel.current?.focus()
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  const setStatus = async (s: Status) => {
    setBusy(true); setError('')
    try { const r = await applicationsApi.setStatus(formId, [responseId], s, note.trim() || undefined); setNote(''); onChanged(r.counts); await load() }
    catch (e) { setError(e instanceof Error ? e.message : String(e)) }
    finally { setBusy(false) }
  }
  const openFile = async (fid: string, mode: 'view' | 'download') => {
    setFileBusy(fid + mode)
    // Open the tab first (inside the tap) so phone browsers don't block it.
    const tab = mode === 'view' ? window.open('', '_blank') : null
    try {
      const { blob, name } = await applicationsApi.file(formId, responseId, fid, mode)
      if (mode === 'view' && tab) {
        const url = URL.createObjectURL(blob)
        tab.location.href = url
        setTimeout(() => URL.revokeObjectURL(url), 60_000)
      } else saveBlob(blob, name)
      load()
    } catch (e) { tab?.close(); setError(e instanceof Error ? e.message : String(e)) }
    finally { setFileBusy(null) }
  }
  return (
    <div className="fixed inset-0 z-50 flex justify-end" role="dialog" aria-modal="true" aria-label={t('Application details')}>
      <OverlayBack onBack={onClose} />
      <button type="button" tabIndex={-1} aria-hidden="true" className="absolute inset-0 bg-[#0b1220]/40 cursor-default" onClick={onClose} />
      <div ref={panel} tabIndex={-1} className="relative mt-auto md:mt-0 w-full md:w-[34rem] max-h-[92dvh] md:max-h-none md:h-full overflow-y-auto overscroll-contain bg-tw-surface border-t md:border-t-0 md:border-l border-tw-border rounded-t-3xl md:rounded-none shadow-panel outline-none">
        <div className="sticky top-0 z-10 bg-tw-surface/95 backdrop-blur border-b border-tw-border px-4 py-3 flex flex-wrap items-center gap-2">
          <div className="min-w-[8rem] flex-1">
            <p className="font-mono font-bold text-tw-text">{detail?.reference || '…'}</p>
            {detail && <p className="text-xs text-tw-text-secondary">{t('Sent {date}', { date: displayDate(detail.submittedAt, language, true) })}</p>}
          </div>
          {detail && <span className={STATUS_BADGE[detail.status]}>{t(STATUS_LABEL[detail.status])}</span>}
          <button type="button" className="icon-btn w-10 h-10" aria-label={t('Close')} onClick={onClose}><Icon name="x" className="w-5 h-5" /></button>
        </div>
        {!detail && !error && <LoadingBlock />}
        {error && <div className="alert-error m-4">{t(error)}</div>}
        {detail && (
          <div className="p-4 space-y-5">
            <div className="card p-3 space-y-3">
              <p className="section-label">{t('Change status')}</p>
              <textarea className="input text-sm" rows={2} maxLength={1000} placeholder={t('Note (optional)')} aria-label={t('Note (optional)')} value={note} onChange={e => setNote(e.target.value)} />
              <StatusButtons current={detail.status} onPick={setStatus} busy={busy} />
            </div>
            {detail.schema.sections.map(s => (
              <section key={s.id}>
                <h3 className="text-sm font-bold text-tw-text border-b border-tw-border pb-1 mb-2 break-words">{s.title}</h3>
                <dl className="space-y-3">
                  {s.questions.map(q => {
                    const lines = answerLines(q, detail.answers[q.id], detail.files, t)
                    const files = q.type === 'file' ? detail.files.filter(f => f.questionId === q.id) : []
                    return (
                      <div key={q.id}>
                        <dt className="text-xs font-semibold text-tw-text-secondary break-words">{q.label}</dt>
                        <dd className="mt-0.5 text-sm text-tw-text">
                          {lines.length === 0 && files.length === 0 && <span className="text-tw-text-muted">—</span>}
                          {lines.length === 1 && <p className="whitespace-pre-wrap break-words">{lines[0]}</p>}
                          {lines.length > 1 && <ul className="list-disc pl-5">{lines.map((l, i) => <li key={i} className="break-words">{l}</li>)}</ul>}
                          {files.map(f => (
                            <div key={f.id} className="mt-1 flex flex-wrap items-center gap-2 rounded-xl border border-tw-border px-2 py-1.5">
                              <Icon name={f.mime === 'application/pdf' ? 'file' : 'image'} className="w-4 h-4 text-tw-text-secondary" />
                              <span className="min-w-0 flex-1 break-all">{f.originalName}</span>
                              <span className="text-xs text-tw-text-muted">{formatBytes(f.size)}</span>
                              <button type="button" className="btn-ghost btn-sm" disabled={!!fileBusy} onClick={() => openFile(f.id, 'view')}>
                                {fileBusy === f.id + 'view' ? <Spinner className="w-4 h-4" /> : <Icon name="eye" className="w-4 h-4" />} {t('View')}</button>
                              <button type="button" className="btn-ghost btn-sm" disabled={!!fileBusy} onClick={() => openFile(f.id, 'download')}>
                                {fileBusy === f.id + 'download' ? <Spinner className="w-4 h-4" /> : <Icon name="download" className="w-4 h-4" />} {t('Download')}</button>
                            </div>
                          ))}
                        </dd>
                      </div>
                    )
                  })}
                </dl>
              </section>
            ))}
            <section>
              <h3 className="text-sm font-bold text-tw-text border-b border-tw-border pb-1 mb-2">{t('History')}</h3>
              <ol className="space-y-2">
                {detail.events.slice().reverse().map(e => (
                  <li key={e.id} className="text-sm">
                    <p className="text-tw-text">
                      {e.kind === 'SUBMITTED' ? t('Application received')
                        : e.kind === 'STATUS_CHANGED' ? `${t(STATUS_LABEL[e.fromStatus!])} → ${t(STATUS_LABEL[e.toStatus!])}`
                        : e.kind === 'FILE_VIEWED' ? t('File viewed') : e.kind === 'FILE_DOWNLOADED' ? t('File downloaded') : e.kind}
                    </p>
                    <p className="text-xs text-tw-text-secondary">{displayDate(e.at, language, true)}{e.actorName ? ` · ${e.actorName}` : ''}</p>
                    {e.note && <p className="mt-1 text-sm text-tw-text-secondary whitespace-pre-wrap break-words border-l-2 border-tw-border pl-2">{e.note}</p>}
                  </li>
                ))}
              </ol>
            </section>
          </div>
        )}
      </div>
    </div>
  )
}

function DeleteDialog({ form, onClose, onDeleted }: { form: FormDetail; onClose: () => void; onDeleted: () => void }) {
  const { t } = useLanguage()
  const [typed, setTyped] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const ok = typed.trim().toLowerCase() === form.title.trim().toLowerCase()
  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label={t('Delete application')}>
      <OverlayBack onBack={onClose} />
      <div className="modal-panel max-w-md">
        <div className="modal-header"><p className="modal-title">{t('Delete application')}</p></div>
        <div className="modal-body space-y-3">
          <p className="text-sm text-tw-text">{t('The public link stops working at once. Submissions and files are kept for 30 days and then deleted for good.')}</p>
          <label className="label" htmlFor="del-title">{t('Type the title to confirm')}: <span className="font-semibold text-tw-text break-words">{form.title}</span></label>
          <input id="del-title" className="input" value={typed} onChange={e => setTyped(e.target.value)} autoComplete="off" />
          {error && <p className="alert-error">{t(error)}</p>}
        </div>
        <div className="modal-footer">
          <button type="button" className="btn-ghost" onClick={onClose}>{t('Cancel')}</button>
          <button type="button" className="btn-danger" disabled={!ok || busy} onClick={async () => {
            setBusy(true); setError('')
            try { await applicationsApi.remove(form.id, typed); onDeleted() } catch (e) { setError(e instanceof Error ? e.message : String(e)) } finally { setBusy(false) }
          }}>{t('Delete')}</button>
        </div>
      </div>
    </div>
  )
}

export default function ApplicationDashboard({ id, user, onBack, onEdit }: { id: string; user: AuthUser; onBack: () => void; onEdit: () => void }) {
  const { t, language } = useLanguage()
  const { confirm, dialog } = useConfirm()
  const [form, setForm] = useState<FormDetail | null>(null)
  const [error, setError] = useState('')
  const [filter, setFilter] = useState<Filter>('ALL')
  const [query, setQuery] = useState('')
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const [rows, setRows] = useState<{ total: number; pageSize: number; items: ResponseRow[] } | null>(null)
  const [counts, setCounts] = useState<Counts | null>(null)
  const [selected, setSelected] = useState<string[]>([])
  const [openId, setOpenId] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [deleting, setDeleting] = useState(false)

  useEffect(() => {
    applicationsApi.get(id).then(f => { setForm(f); setCounts(f.counts) }).catch(e => setError(e.message))
  }, [id])
  useEffect(() => { const h = setTimeout(() => { setSearch(query.trim()); setPage(1) }, 300); return () => clearTimeout(h) }, [query])
  const loadRows = useCallback(() => {
    if (!form) return
    applicationsApi.responses(id, { status: filter === 'ALL' ? undefined : filter, q: search, page, since: form.previousViewedAt })
      .then(r => { setRows(r); setCounts(r.counts) }).catch(e => setError(e.message))
  }, [id, filter, search, page, form])
  useEffect(loadRows, [loadRows])
  useEffect(() => setSelected([]), [filter, search, page])

  const bulk = async (s: Status) => {
    if (!await confirm({ title: t('Mark {n} applications as "{status}"?', { n: selected.length, status: t(STATUS_LABEL[s]) }), confirmLabel: t('Change status'), tone: 'primary' })) return
    setBusy(true)
    try { const r = await applicationsApi.setStatus(id, selected, s); setCounts(r.counts); setSelected([]); loadRows() }
    catch (e) { setError(e instanceof Error ? e.message : String(e)) }
    finally { setBusy(false) }
  }
  const exportCsv = async () => {
    setExporting(true)
    try { const { blob, name } = await applicationsApi.exportCsv(id, filter === 'ALL' ? undefined : filter); saveBlob(blob, name) }
    catch (e) { setError(e instanceof Error ? e.message : String(e)) }
    finally { setExporting(false) }
  }

  const pageIds = useMemo(() => rows?.items.map(r => r.id) || [], [rows])
  const allOnPage = pageIds.length > 0 && pageIds.every(x => selected.includes(x))

  if (error && !form) return <div className="page"><div className="alert-error">{t(error)}</div><button type="button" className="btn-ghost mt-3" onClick={onBack}>{t('Back')}</button></div>
  if (!form || !counts) return <div className="page"><LoadingBlock /></div>

  const from = rows && rows.total ? (page - 1) * rows.pageSize + 1 : 0
  const to = rows ? Math.min(rows.total, page * rows.pageSize) : 0
  return (
    <div className="page space-y-4">
      {dialog}
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className="btn-ghost" onClick={onBack}><Icon name="arrowLeft" className="w-4 h-4" /> {t('Applications')}</button>
        <span className="flex-1" />
        <button type="button" className="btn-secondary" onClick={onEdit}><Icon name="edit" className="w-4 h-4" /> {t('Edit')}</button>
        <button type="button" className="btn-outline-danger" onClick={() => setDeleting(true)}><Icon name="trash" className="w-4 h-4" /> {t('Delete')}</button>
      </div>
      <div>
        <h1 className="page-title break-words">{form.title}</h1>
        <p className="page-subtitle">{t('Created {date}', { date: displayDate(form.createdAt, language, true) })}{form.createdByName ? ` · ${form.createdByName}` : ''}</p>
      </div>
      <ShareBox form={form} onRegenerated={token => setForm({ ...form, publicToken: token })} />

      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
        {CARDS.map(c => (
          <button key={c.key} type="button" aria-pressed={filter === c.key} onClick={() => { setFilter(c.key); setPage(1) }}
            className={`card card-hover p-3 text-left flex flex-col gap-2 ${filter === c.key ? 'ring-2 ring-tw-primary' : ''} ${c.key === 'ALL' ? 'col-span-2 sm:col-span-1' : ''}`}>
            <span className={`icon-tile ${c.tone} w-9 h-9`}><Icon name={c.icon} className="w-4 h-4" /></span>
            <span className="text-2xl font-bold text-tw-text">{c.count(counts)}</span>
            <span className="text-xs font-semibold text-tw-text-secondary leading-tight">{t(c.label)}</span>
          </button>
        ))}
      </div>

      <div className="card p-3 md:p-4">
        <div className="flex flex-col sm:flex-row gap-2 sm:items-center">
          <div className="relative flex-1 min-w-0">
            <Icon name="search" className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-tw-text-muted" />
            <input className="input pl-9" type="search" value={query} onChange={e => setQuery(e.target.value)}
              placeholder={t('Search name, phone, email, reference or NIC')} aria-label={t('Search applications')} />
          </div>
          <button type="button" className="btn-secondary" disabled={exporting} onClick={exportCsv}>
            {exporting ? <Spinner className="w-4 h-4" /> : <Icon name="download" className="w-4 h-4" />} {t('Export CSV')}
          </button>
        </div>
        {filter !== 'ALL' && <p className="mt-2 text-sm text-tw-text-secondary">{t('Showing')}: <span className={STATUS_BADGE[filter]}>{t(STATUS_LABEL[filter])}</span> <button type="button" className="text-tw-primary-text font-semibold ml-2" onClick={() => setFilter('ALL')}>{t('Show all')}</button></p>}
        {selected.length > 0 && (
          <div data-bulk className="mt-3 rounded-2xl border border-tw-primary bg-tw-primary-light/30 p-3">
            <p className="text-sm font-semibold text-tw-text mb-2">{t('{n} selected', { n: selected.length })} · {t('Change status to')}</p>
            <StatusButtons onPick={bulk} busy={busy} />
          </div>
        )}
        {error && <div className="alert-error mt-3">{t(error)}</div>}
        {!rows && <LoadingBlock />}
        {rows && rows.items.length === 0 && <p className="py-10 text-center text-sm text-tw-text-secondary">{search ? t('No applications match this search.') : t('No applications here yet. Share the link to start receiving them.')}</p>}
        {rows && rows.items.length > 0 && <>
          <label className="mt-3 flex items-center gap-2 text-sm text-tw-text-secondary">
            <input type="checkbox" checked={allOnPage} onChange={e => setSelected(e.target.checked ? Array.from(new Set([...selected, ...pageIds])) : selected.filter(x => !pageIds.includes(x)))} />
            {t('Select all on this page')}
          </label>
          <ul className="mt-2 divide-y divide-tw-border">
            {rows.items.map(r => (
              <li key={r.id} className="flex items-start gap-3 py-3">
                <input type="checkbox" className="mt-1.5 h-4 w-4 shrink-0" aria-label={t('Select {ref}', { ref: r.reference })} checked={selected.includes(r.id)}
                  onChange={e => setSelected(e.target.checked ? [...selected, r.id] : selected.filter(x => x !== r.id))} />
                <button type="button" className="min-w-0 flex-1 text-left rounded-xl -m-1 p-1 hover:bg-tw-hover" onClick={() => setOpenId(r.id)}>
                  <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="font-semibold text-tw-text break-words">{r.name || t('(no name)')}</span>
                    {r.isNew && <span className="badge-primary">{t('New')}</span>}
                    <span className={STATUS_BADGE[r.status]}>{t(STATUS_LABEL[r.status])}</span>
                  </span>
                  <span className="mt-0.5 block text-xs text-tw-text-secondary break-words">
                    <span className="font-mono">{r.reference}</span>
                    {r.phone && <> · {r.phone}</>}
                    {r.listExtra && <> · {r.listExtra}</>}
                    {r.nicMasked && <> · {t('NIC')} <span className="font-mono">{r.nicMasked}</span></>}
                  </span>
                  <span className="block text-xs text-tw-text-muted">{displayDate(r.submittedAt, language, true)}</span>
                </button>
              </li>
            ))}
          </ul>
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-sm text-tw-text-secondary">
            <span>{t('{from}–{to} of {total}', { from, to, total: rows.total })}</span>
            <span className="flex gap-2">
              <button type="button" className="btn-secondary btn-sm" disabled={page === 1} onClick={() => setPage(p => p - 1)}><Icon name="chevronLeft" className="w-4 h-4" /> {t('Previous')}</button>
              <button type="button" className="btn-secondary btn-sm" disabled={to >= rows.total} onClick={() => setPage(p => p + 1)}>{t('Next')} <Icon name="chevronRight" className="w-4 h-4" /></button>
            </span>
          </div>
        </>}
      </div>
      {user.impersonation && <p className="text-xs text-tw-text-muted">{t('Support Access: viewing does not clear the owner’s “new” badges.')}</p>}
      {openId && <DetailPanel formId={id} responseId={openId} onClose={() => setOpenId(null)} onChanged={c => { setCounts(c); loadRows() }} />}
      {deleting && <DeleteDialog form={form} onClose={() => setDeleting(false)} onDeleted={onBack} />}
    </div>
  )
}
