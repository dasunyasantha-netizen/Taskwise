/**
 * Applications (recruitment forms): list of the company's applications, and the way into the
 * builder and each application's dashboard. Director/Chairman only, feature-gated.
 */
import { useBackLayer } from '../../lib/useBackLayer'
import { BackLayer } from '../../lib/useBackLayer'
import { useCallback, useEffect, useState } from 'react'
import type { AuthUser } from '../../types'
import { useLanguage, displayDate } from '../../i18n/Language'
import { Icon } from '../ui/Icon'
import { EmptyState, LoadingBlock, PageHeader } from '../ui/Primitives'
import { applicationsApi, type FormCard } from './api'
import ApplicationBuilder from './ApplicationBuilder'
import ApplicationDashboard from './ApplicationDashboard'

type Route = { kind: 'list' } | { kind: 'builder'; id?: string } | { kind: 'dashboard'; id: string }
const ROUTE_KEY = 'tw_applications_route'

function CreateMenu({ templates, onBlank, onTemplate, busy }: {
  templates: Array<{ key: string; name: string }>; onBlank: () => void; onTemplate: (key: string) => void; busy: boolean
}) {
  const { t } = useLanguage()
  const [open, setOpen] = useState(false)
  return (
    <div className="relative">
      <button type="button" className="btn-primary" aria-expanded={open} onClick={() => setOpen(o => !o)} disabled={busy}>
        <Icon name="plus" className="w-4 h-4" /> {t('Create application')}
      </button>
      {open && <>
        <BackLayer onBack={() => setOpen(false)} />
        <button type="button" aria-label={t('Close')} className="fixed inset-0 z-30 cursor-default" onClick={() => setOpen(false)} />
        <div className="absolute right-0 z-40 mt-2 w-[min(20rem,calc(100vw-2rem))] card p-2 shadow-panel" role="menu">
          <button type="button" role="menuitem" className="w-full text-left rounded-xl px-3 py-3 hover:bg-tw-hover flex items-start gap-3" onClick={() => { setOpen(false); onBlank() }}>
            <Icon name="file" className="w-5 h-5 mt-0.5 text-tw-text-secondary" />
            <span><span className="block font-semibold text-tw-text">{t('Blank application')}</span><span className="block text-xs text-tw-text-secondary">{t('Start with an empty form')}</span></span>
          </button>
          {templates.map(tpl => (
            <button key={tpl.key} type="button" role="menuitem" className="w-full text-left rounded-xl px-3 py-3 hover:bg-tw-hover flex items-start gap-3" onClick={() => { setOpen(false); onTemplate(tpl.key) }}>
              <Icon name="clipboard" className="w-5 h-5 mt-0.5 text-tw-text-secondary" />
              <span><span className="block font-semibold text-tw-text">{t('From template')}: {t(tpl.name)}</span><span className="block text-xs text-tw-text-secondary">{t('10 sections, ready to share. You can change anything.')}</span></span>
            </button>
          ))}
        </div>
      </>}
    </div>
  )
}

function Count({ label, value, tone }: { label: string; value: number; tone: string }) {
  return (
    <div className="rounded-xl bg-tw-surface-2 px-2 py-2 text-center min-w-0">
      <p className={`text-lg font-bold ${tone}`}>{value}</p>
      <p className="text-[11px] leading-tight text-tw-text-secondary break-words">{label}</p>
    </div>
  )
}

function ApplicationsList({ onOpen, onNew }: { onOpen: (id: string) => void; onNew: (id?: string) => void }) {
  const { t, language } = useLanguage()
  const [forms, setForms] = useState<FormCard[] | null>(null)
  const [templates, setTemplates] = useState<Array<{ key: string; name: string }>>([])
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const load = useCallback(() => {
    applicationsApi.list().then(r => { setForms(r.forms); setTemplates(r.templates) }).catch(e => setError(e.message))
  }, [])
  useEffect(load, [load])
  const fromTemplate = async (key: string) => {
    setBusy(true); setError('')
    try { const r = await applicationsApi.create({ templateKey: key }); onNew(r.id) }
    catch (e) { setError(e instanceof Error ? e.message : String(e)) }
    finally { setBusy(false) }
  }
  return (
    <div className="page">
      <PageHeader title={t('Applications')} subtitle={t('Recruitment forms you share as a public link. Applicants do not need an account.')}
        icon="clipboard" tone="indigo" actions={<CreateMenu templates={templates} onBlank={() => onNew()} onTemplate={fromTemplate} busy={busy} />} />
      {error && <div className="alert-error mb-4">{t(error)}</div>}
      {!forms && !error && <LoadingBlock />}
      {forms && forms.length === 0 && (
        <div className="card"><EmptyState icon="clipboard" tone="indigo" title={t('No applications yet')}
          text={t('Create one from the Freelancer registration template or start with a blank form.')} /></div>
      )}
      {forms && forms.length > 0 && (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {forms.map(f => (
            <button key={f.id} type="button" onClick={() => onOpen(f.id)} className="card card-hover p-4 text-left flex flex-col gap-3">
              <div className="flex items-start gap-2">
                <span className="icon-tile tile-indigo w-10 h-10 shrink-0"><Icon name="clipboard" className="w-5 h-5" /></span>
                <div className="min-w-0 flex-1">
                  <p className="font-semibold text-tw-text break-words">{f.title}</p>
                  <p className="text-xs text-tw-text-secondary">{t('Created {date}', { date: displayDate(f.createdAt, language, true) })}</p>
                </div>
                {f.newCount > 0 && <span className="badge-primary shrink-0">{t('{n} new', { n: f.newCount })}</span>}
              </div>
              <div className="grid grid-cols-2 min-[420px]:grid-cols-4 gap-2">
                <Count label={t('Submitted')} value={f.counts.total} tone="text-tw-text" />
                <Count label={t('Ready for next stage')} value={f.counts.NEXT_STAGE} tone="text-tw-indigo" />
                <Count label={t('Selected')} value={f.counts.SELECTED} tone="text-tw-success" />
                <Count label={t('Rejected')} value={f.counts.REJECTED} tone="text-tw-danger" />
              </div>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

export default function ApplicationsPage({ user }: { user: AuthUser }) {
  const [route, setRouteState] = useState<Route>(() => {
    try { const saved = JSON.parse(sessionStorage.getItem(ROUTE_KEY) || 'null'); if (saved?.kind) return saved } catch { /* ignore */ }
    return { kind: 'list' }
  })
  const setRoute = (r: Route) => {
    setRouteState(r)
    try { sessionStorage.setItem(ROUTE_KEY, JSON.stringify(r)) } catch { /* ignore */ }
    window.scrollTo({ top: 0 })
  }
  useBackLayer(route.kind === 'dashboard', () => setRoute({ kind: 'list' })) // the builder has its own, it may have unsaved work
  if (route.kind === 'builder') return (
    <ApplicationBuilder key={route.id || 'new'} id={route.id} companyName={user.companyName || ''}
      onDone={id => setRoute(id ? { kind: 'dashboard', id } : { kind: 'list' })} />
  )
  if (route.kind === 'dashboard') return (
    <ApplicationDashboard key={route.id} id={route.id} user={user}
      onBack={() => setRoute({ kind: 'list' })} onEdit={() => setRoute({ kind: 'builder', id: route.id })} />
  )
  return <ApplicationsList onOpen={id => setRoute({ kind: 'dashboard', id })} onNew={id => setRoute({ kind: 'builder', id })} />
}
