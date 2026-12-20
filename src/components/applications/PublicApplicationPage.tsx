/**
 * /taskwise/apply/<token>: the public application form. No sign-in, never reads or changes the
 * TaskWise/Pickiti session (App.tsx renders this before any auth logic).
 */
import { useEffect, useState } from 'react'
import { LANGUAGES, LanguageProvider, toLanguage, useLanguage, type Language } from '../../i18n/Language'
import { ThemeToggle, LoadingBlock } from '../ui/Primitives'
import { Icon } from '../ui/Icon'
import PickitiHomeLink from '../PickitiHomeLink'
import ApplicationForm from './ApplicationForm'
import { publicApi, PublicError, type PublicForm } from './api'

const LANGUAGE_KEY = 'tw_apply_language'

function LanguageSwitch({ value, onChange }: { value: Language; onChange: (l: Language) => void }) {
  const { t } = useLanguage()
  return (
    <div className="seg" role="group" aria-label={t('Language')}>
      {LANGUAGES.map(l => (
        <button key={l.value} type="button" lang={l.value} aria-pressed={value === l.value}
          className={`seg-item ${value === l.value ? 'seg-item-active' : ''}`} onClick={() => onChange(l.value)}>
          {l.value === 'en' ? 'EN' : l.label}
        </button>
      ))}
    </div>
  )
}

function Page({ token, language, setLanguage }: { token: string; language: Language; setLanguage: (l: Language) => void }) {
  const { t } = useLanguage()
  const [form, setForm] = useState<PublicForm | null>(null)
  const [error, setError] = useState<'missing' | 'failed' | null>(null)
  useEffect(() => {
    document.title = 'Application'
    let alive = true
    publicApi.get(token)
      .then(f => { if (alive) { setForm(f); document.title = f.title } })
      .catch(e => { if (alive) setError(e instanceof PublicError && e.status === 404 ? 'missing' : 'failed') })
    return () => { alive = false }
  }, [token])

  return (
    <div className="min-h-screen bg-tw-bg">
      {/* Not sticky: on a phone with the keyboard open (or at 200% text) every pixel goes to the form. */}
      <header className="border-b border-tw-border bg-tw-surface/90">
        <div className="mx-auto max-w-2xl px-3 py-2 flex items-center gap-2 flex-wrap">
          <PickitiHomeLink />
          <ThemeToggle compact />
          <span className="flex-1" />
          <LanguageSwitch value={language} onChange={setLanguage} />
        </div>
      </header>
      <main className="mx-auto max-w-2xl px-3 sm:px-4 py-4 md:py-6">
        {!form && !error && <div data-pk-hold><LoadingBlock label={t('Loading…')} /></div>}
        {error && (
          <div className="card p-6 text-center" role="alert">
            <span className="icon-tile tile-gray w-14 h-14 rounded-2xl mx-auto"><Icon name="link" className="w-6 h-6" /></span>
            <h1 className="mt-4 text-lg font-bold text-tw-text">
              {error === 'missing' ? t('This application link is not available') : t('Could not open the form')}
            </h1>
            <p className="mt-2 text-sm text-tw-text-secondary">
              {error === 'missing' ? t('The link may be wrong, or the form is no longer taking applications. Ask the organisation for a new link.') : t('Check your connection and try again.')}
            </p>
            {error === 'failed' && <button type="button" className="btn-primary mt-4" onClick={() => window.location.reload()}>{t('Try again')}</button>}
          </div>
        )}
        {form && (
          <ApplicationForm
            title={form.title}
            description={form.description}
            companyName={form.company.name}
            logoSrc={form.company.hasLogo ? publicApi.logoUrl(token) : form.company.logoUrl}
            schema={form.schema}
            storageKey={`tw_apply_${token}`}
            version={form.version}
            submit={(answers, website) => publicApi.submit(token, answers, website)}
            upload={(qid, file, onProgress) => publicApi.upload(token, qid, file, onProgress)}
          />
        )}
        <p className="pb-6 text-center text-xs text-tw-text-muted">{t('Form by TaskWise · Created by SysWise')}</p>
      </main>
    </div>
  )
}

export default function PublicApplicationPage({ token }: { token: string }) {
  const [language, setLanguageState] = useState<Language>(() => {
    try { return toLanguage(localStorage.getItem(LANGUAGE_KEY)) } catch { return 'en' }
  })
  const setLanguage = (l: Language) => {
    setLanguageState(l)
    try { localStorage.setItem(LANGUAGE_KEY, l) } catch { /* storage off */ }
  }
  useEffect(() => { document.documentElement.lang = language }, [language])
  return (
    <LanguageProvider language={language}>
      <Page token={token} language={language} setLanguage={setLanguage} />
    </LanguageProvider>
  )
}
