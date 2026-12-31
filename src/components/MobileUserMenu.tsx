import { useBackLayer } from '../lib/useBackLayer'
import { useEffect, useRef, useState } from 'react'
import type { AuthUser } from '../types'
import type { PushState } from '../hooks/usePWA'
import { useLanguage, LanguageToggle } from '../i18n/Language'
import { Icon } from './ui/Icon'
import PlanNote from './PlanNote'
import { accountsUrl, switchCompanyUrl } from '../services/launchSource'
import { ThemeToggle, SinhalaFontPicker } from './ui/Primitives'
import type { MobileNavItem } from './MobileNav'

// ─── Avatar menu in the mobile header ───
// Everything that is not needed at a glance lives here so the header keeps
// only the notifications bell and this menu.
export default function MobileUserMenu({ user, roleLabel, onProfile, onSettings, onLogout, onRefresh, launcher, onInstall, push, onEnablePush, onUserUpdate, links = [], onNavigate }: {
  user: AuthUser
  roleLabel: string
  onProfile: () => void
  onSettings?: () => void
  onLogout: () => void
  onRefresh?: () => void
  launcher?: { href: string; label: string }
  onInstall?: () => void
  push?: PushState
  onEnablePush?: () => void
  onUserUpdate?: (value: Partial<AuthUser>) => void
  /** Extra pages reachable from this menu (instead of a "More" tab) */
  links?: MobileNavItem[]
  onNavigate?: (item: MobileNavItem) => void
}) {
  const { t } = useLanguage()
  const [open, setOpen] = useState(false)
  useBackLayer(open, () => setOpen(false))
  const ref = useRef<HTMLDivElement>(null)
  const initials = user.name.split(' ').map((w: string) => w[0]).join('').toUpperCase().slice(0, 2)

  useEffect(() => {
    const handler = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false) }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [])

  const row = 'w-full flex items-center gap-3 px-4 py-3 text-sm text-tw-text hover:bg-tw-hover transition-colors'
  const act = (fn: () => void) => () => { fn(); setOpen(false) }
  const showPush = push && push !== 'unsupported' && !user.impersonation

  return (
    <div ref={ref} className="relative md:hidden">
      <button onClick={() => setOpen(o => !o)} aria-label={t('Account')} aria-expanded={open}
        className="flex items-center gap-1 pl-1 pr-1.5 py-1 rounded-xl border border-tw-border bg-tw-surface hover:bg-tw-hover transition-colors">
        {user.avatarUrl
          ? <img src={user.avatarUrl} alt="" className="w-7 h-7 rounded-lg object-cover" />
          : <div className="w-7 h-7 rounded-lg bg-gradient-to-br from-[#3d9bff] to-tw-purple flex items-center justify-center text-white text-[11px] font-bold">{initials}</div>
        }
        <Icon name="chevronDown" className={`w-3.5 h-3.5 text-tw-text-secondary transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && (
        <div className="absolute right-0 top-full mt-2 w-80 max-w-[calc(100vw-1.5rem)] max-h-[calc(100dvh-6rem)] overflow-y-auto bg-tw-surface rounded-2xl shadow-panel border border-tw-border z-50 animate-pop-in">
          <div className="px-4 py-3.5 flex items-center gap-3 border-b border-tw-border">
            {user.avatarUrl
              ? <img src={user.avatarUrl} alt="" className="w-9 h-9 rounded-full object-cover" />
              : <div className="w-9 h-9 rounded-full bg-gradient-to-br from-[#3d9bff] to-tw-purple flex items-center justify-center text-white text-xs font-bold">{initials}</div>}
            <div className="min-w-0">
              <div className="font-semibold text-tw-text text-sm truncate">{user.name}</div>
              <div className="text-xs text-tw-text-secondary">{t(roleLabel)}</div>
            </div>
          </div>
          <button onClick={act(onProfile)} className={row}>
            <Icon name="user" className="w-4 h-4 text-tw-text-secondary" />
            {t('My Profile')}
          </button>
          {links.map(item => (
            <button key={item.view} onClick={act(() => onNavigate?.(item))} className={row}>
              <Icon name={item.icon} className="w-4 h-4 text-tw-text-secondary" />
              <span className="flex-1 text-left">{t(item.label)}</span>
              {!!item.badge && <span className="badge badge-danger">{item.badge}</span>}
            </button>
          ))}
          {onSettings && (
            <button onClick={act(onSettings)} className={row}>
              <Icon name="settings" className="w-4 h-4 text-tw-text-secondary" />
              {t('Settings')}
            </button>
          )}
          {onRefresh && (
            <button onClick={act(onRefresh)} className={row}>
              <Icon name="refresh" className="w-4 h-4 text-tw-text-secondary" />
              {t('Refresh')}
            </button>
          )}
          {showPush && (
            <button onClick={push === 'off' && onEnablePush ? act(onEnablePush) : undefined} disabled={push !== 'off'} className={`${row} disabled:hover:bg-transparent disabled:cursor-default`}>
              <Icon name="bell" className="w-4 h-4 text-tw-text-secondary" />
              <span className="flex-1 text-left">{t('Push notifications')}</span>
              {push === 'on' && <span className="badge badge-success">{t('On')}</span>}
              {push === 'off' && <span className="text-xs font-semibold text-tw-primary-text">{t('Turn on')}</span>}
              {push === 'blocked' && <span className="text-[11px] text-tw-text-secondary text-right leading-tight max-w-[7rem]">{t('Blocked in browser settings')}</span>}
            </button>
          )}
          {onInstall && (
            <button onClick={act(onInstall)} className={row}>
              <Icon name="download" className="w-4 h-4 text-tw-text-secondary" />
              {t('Install app')}
            </button>
          )}
          {launcher && (
            <a href={launcher.href} className={row}>
              <Icon name="grid" className="w-4 h-4 text-tw-text-secondary" />
              {t(launcher.label)}
            </a>
          )}
          <div className="px-3 pt-3 pb-3.5 border-t border-tw-border space-y-3">
            <div className="section-label px-1">{t('Appearance')}</div>
            <ThemeToggle />
            {onUserUpdate && (
              <div>
                <div className="text-[11px] font-medium text-tw-text-secondary px-1 mb-1.5">{t('Language')}</div>
                <LanguageToggle user={user} onUserUpdate={onUserUpdate} full />
              </div>
            )}
            <div>
              <div className="text-[11px] font-medium text-tw-text-secondary px-1 mb-1.5">{t('Sinhala font')}</div>
              <SinhalaFontPicker compact />
            </div>
          </div>
          {user.companyPlan && user.companyPlan.plan !== 'subscribed' && <div className="px-4 py-3 border-t border-tw-border"><PlanNote user={user} /></div>}
          {user.accountsCompanyId && !user.impersonation && <a href={accountsUrl(user.accountsCompanyId)} data-testid="open-accounts-phone"
            className="w-full flex items-center gap-3 px-4 py-3 text-sm text-tw-text hover:bg-tw-hover transition-colors border-t border-tw-border">
            <Icon name="scale" className="w-4 h-4" />
            {t('Accounts')}
          </a>}
          {!user.impersonation && <a href={switchCompanyUrl()}
            className="w-full flex items-center gap-3 px-4 py-3 text-sm text-tw-text hover:bg-tw-hover transition-colors border-t border-tw-border">
            <Icon name="swap" className="w-4 h-4" />
            {t('Switch company')}
          </a>}
          <button onClick={act(onLogout)}
            className="w-full flex items-center gap-3 px-4 py-3 text-sm text-tw-danger hover:bg-tw-danger-light transition-colors border-t border-tw-border">
            <Icon name="logout" className="w-4 h-4" />
            {t('Sign out')}
          </button>
        </div>
      )}
    </div>
  )
}
