import React, { useEffect, useRef, useState } from 'react'
import { authApi } from '../services/apiService'
import type { AuthUser } from '../types'
import { launcherHomeUrl, sharedIdentityUrl } from '../services/launchSource'
import { Icon } from './ui/Icon'

type Available = Awaited<ReturnType<typeof authApi.exchangeSyswise>>

export default function SyswiseCompanySelection({ code, onLogin }: {
  code: string; onLogin: (token: string, user: AuthUser) => void;
}) {
  const started = useRef(false)
  // "Switch company" comes back here with switch=1: always show the list, never reopen the only role.
  const [switching] = useState(() => new URLSearchParams(window.location.search).get('switch') === '1')
  // A company tapped on the Pickiti Business page: open it, not the whole list.
  const [wanted] = useState(() => new URLSearchParams(window.location.search).get('company') || '')
  const [identity, setIdentity] = useState<Available | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [name, setName] = useState('')
  const [agreed, setAgreed] = useState(false)
  const [showStart, setShowStart] = useState(false)
  // The company card that is open ('' = all closed); a person's only company starts open.
  const [openCompany, setOpenCompany] = useState<string | null>(null)
  const clearSwitch = () => {
    const url = new URL(window.location.href)
    if (!url.searchParams.has('switch') && !url.searchParams.has('company')) return
    url.searchParams.delete('switch'); url.searchParams.delete('company')
    window.history.replaceState({}, '', url.pathname + url.search + url.hash)
  }
  const openRole = async (available: Available, id: string) => {
    setBusy(true); setError('')
    try {
      const result = await authApi.selectSyswiseRole(available.selectionToken, id)
      clearSwitch()
      onLogin(result.token, result.user)
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not open this company.'); setBusy(false) }
  }
  useEffect(() => {
    if (started.current) return
    started.current = true
    authApi.exchangeSyswise(code).then(async available => {
      setIdentity(available)
      if (switching) return
      if (available.roles.length === 1) { await openRole(available, available.roles[0].contactId); return }
      // One role there: straight in. Several: that company starts unfolded.
      const there = available.roles.filter(role => wanted && role.companyId === wanted)
      if (there.length === 1) await openRole(available, there[0].contactId)
      else if (there.length) setOpenCompany(wanted)
    }).catch(e => setError(e.message))
  }, [code])
  const choose = async (id: string) => {
    if (!identity || busy) return
    await openRole(identity, id)
  }
  const startCompany = async (event: React.FormEvent) => {
    event.preventDefault()
    if (!identity || busy || !agreed) return
    setBusy(true); setError('')
    try {
      const result = await authApi.createSyswiseCompany(identity.selectionToken, name.trim())
      clearSwitch()
      onLogin(result.token, result.user)
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not create your company.'); setBusy(false) }
  }
  const showChoice = Boolean(identity && (identity.roles.length !== 1 || switching))
  const companies = [...new Map((identity?.roles || []).map(role => [role.companyId, role.companyName])).entries()]
    .sort(([a], [b]) => Number(b === wanted) - Number(a === wanted))
  const noRoles = identity && identity.roles.length === 0
  // While connecting (or opening the only role) the Pickiti opening screen stays over this.
  return <main data-pk-hold={!showChoice && !error ? '' : undefined} className="min-h-screen bg-tw-bg flex items-center justify-center p-5">
    <section className="card w-full max-w-lg p-6 sm:p-8">
      <img src="/taskwise/icon-192.png" alt="TaskWise" className="h-14 w-14 rounded-xl mb-5" />
      <h1 className="page-title">{showChoice ? (noRoles ? 'Welcome to TaskWise' : 'Choose your company') : error ? 'Taskwise access' : 'Opening Taskwise'}</h1>
      <p className="mt-2 mb-6 text-sm text-tw-text-secondary">{!showChoice ? 'Connecting your account to your company role.'
        : noRoles ? `No company has given ${identity!.phone || 'your number'} a role yet. Ask your Director to add this number, or start your own company.`
        : 'Select the company and role you want to open in Taskwise.'}</p>
      {!showChoice && !error && <p role="status" className="text-sm text-tw-text-secondary">Connecting your account…</p>}
      {showChoice && companies.length > 0 && <ul className="mb-5 space-y-3">{companies.map(([id, companyName], index) => {
        const roles = identity!.roles.filter(r => r.companyId === id)
        const plan = roles[0].plan
        const several = roles.length > 1
        const open = several && (openCompany ?? (companies.length === 1 ? id : '')) === id
        const listId = `company-roles-${index}`
        return <li key={id} className="rounded-xl border border-tw-border bg-tw-surface overflow-hidden">
          {/* One role: the card opens it. Several: the card unfolds to the roles. */}
          <button type="button" disabled={busy} aria-expanded={several ? open : undefined} aria-controls={open ? listId : undefined}
            onClick={() => several ? setOpenCompany(open ? '' : id) : void choose(roles[0].contactId)}
            className="w-full flex items-center justify-between gap-3 p-4 text-left hover:bg-tw-hover transition-colors disabled:opacity-50">
            <span className="min-w-0">
              <span className="flex flex-wrap items-center gap-2 font-semibold text-tw-text">
                <span className="min-w-0 break-words">{companyName}</span>
                {plan === 'trial' && <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-700">Free trial</span>}
                {plan === 'free' && <span className="rounded-full bg-tw-hover px-2 py-0.5 text-[11px] font-medium text-tw-text-secondary">Free plan</span>}
              </span>
              <span className="mt-0.5 block break-words text-sm text-tw-text-secondary">{several ? `${roles.length} roles` : roles[0].roleName}</span>
            </span>
            <span aria-hidden="true" className="flex-none text-tw-text-muted">
              <Icon name={several ? 'chevronDown' : 'arrowRight'} className={`w-5 h-5 transition-transform motion-reduce:transition-none ${open ? 'rotate-180' : ''}`} />
            </span>
          </button>
          {open && <ul id={listId} aria-label={`Roles in ${companyName}`} className="border-t border-tw-border divide-y divide-tw-border">
            {roles.map(role => <li key={role.contactId}>
              <button type="button" disabled={busy} onClick={() => void choose(role.contactId)}
                className="w-full min-h-[48px] flex items-center justify-between gap-3 py-3 pl-6 pr-4 text-left text-tw-text hover:bg-tw-hover transition-colors disabled:opacity-50">
                <span className="min-w-0 break-words">{role.roleName}</span>
                <span aria-hidden="true" className="flex-none text-tw-text-muted"><Icon name="arrowRight" className="w-4 h-4" /></span>
              </button>
            </li>)}
          </ul>}
        </li>
      })}</ul>}
      {showChoice && identity!.canStartCompany && (!showStart && !noRoles
        ? <button type="button" onClick={() => setShowStart(true)} className="w-full flex items-center gap-2 p-4 mb-5 rounded-xl border border-dashed border-tw-primary/50 text-left text-tw-primary font-semibold hover:bg-tw-hover">
            <Icon name="plus" className="w-4 h-4" /> Start your own company
          </button>
        : <form onSubmit={startCompany} className="mb-5 rounded-xl border border-tw-border p-4">
            <h2 className="font-semibold text-tw-text">Start your own company</h2>
            <p className="mt-1 text-sm text-tw-text-secondary">You become its Director and add your team. No approval needed.</p>
            <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2.5 text-[13px] text-amber-900">
              <p className="font-semibold">Free for your first {identity!.trialMonths} months.</p>
              <p className="mt-1">After that you will need to buy a subscription to keep every feature. Without one, your company is
                capped at the Free plan: up to {identity!.freeSeats} team members. Your work stays yours either way. One free company per mobile number.</p>
            </div>
            <label className="mt-3 flex items-start gap-2 text-[13px] text-tw-text">
              <input type="checkbox" checked={agreed} onChange={e => setAgreed(e.target.checked)} className="mt-0.5" />
              <span>I understand it is free for {identity!.trialMonths} months and that after them it needs a subscription or moves to the Free plan.</span>
            </label>
            <div className="mt-3 flex gap-2">
              <input className="input flex-1" maxLength={120} required value={name} onChange={e => setName(e.target.value)} placeholder="Company name" />
              <button type="submit" className="btn-primary" disabled={busy || !agreed || name.trim().length < 2}>Start free trial</button>
            </div>
          </form>)}
      {error && <p role="alert" className="alert-error mb-4">{error}</p>}
      {error && identity?.roles.length === 1 && !switching && <button disabled={busy} onClick={() => void choose(identity.roles[0].contactId)} className="btn-primary block mb-4">Try again</button>}
      <a href={launcherHomeUrl()} className="text-sm text-tw-primary font-semibold">Back to your apps</a>
      {error && <a href={sharedIdentityUrl('logout', 'pickiti')} className="block mt-4 text-sm text-tw-text-secondary underline">Sign in with a different Pickiti account</a>}
    </section>
  </main>
}
