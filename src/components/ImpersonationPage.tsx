import React, { useEffect, useMemo, useState } from 'react'
import { startAuthentication } from '@simplewebauthn/browser'
import type { AuthUser, ImpersonationSession } from '../types'
import { authApi } from '../services/apiService'
import { PageHeader, LoadingBlock } from './ui/Primitives'
import { Icon } from './ui/Icon'
import { STAGING_LAUNCHER_ORIGIN } from '../services/launchSource'

interface Props {
  user: AuthUser
  onSessionStarted: (token: string, impersonatedUser: AuthUser) => void
}

interface AccessTarget {
  id: string
  actorType: 'director' | 'personnel'
  name: string
  phone: string
  email?: string
  loginId: string
  workspaceId: string
  role: string
  accessLabel: string
  assignedPhone: string | null
  assignedEmail: string | null
  companyName: string
  companyPrefix?: string | null
}

// The live testing company; a page on staging shares staging's own copy instead.
const testingOrigin = window.location.origin === STAGING_LAUNCHER_ORIGIN ? STAGING_LAUNCHER_ORIGIN : 'https://syswise.lk'
const testingUrl = `${testingOrigin}/taskwise/?legacy=1&testing=1`
const testingMessage = `Please test Taskwise using this link:
${testingUrl}

Select a role from the Test role dropdown and sign in with password test@123.
Accounts: TESTCHAIRMAN, TESTDIRECTOR, TESTDD, TESTPD, TESTADHO, TESTAD, TESTYSO, TESTYSO2, TESTLOGGER, TESTASSIGNER.

Try creating, assigning, submitting, returning and approving tasks, and test letters and YSO activities. For example, submit as TESTYSO and review as TESTAD. Sign out to try another role. Please also test on your phone.

Use Feedback in the top banner to record what happened, what you expected and what should change.
This is a separate test company. Sample data is restored daily at midnight Sri Lanka time. Testing changes are temporary; feedback is retained.`

export default function ImpersonationPage({ user, onSessionStarted }: Props) {
  const [activeTab, setActiveTab] = useState<'start' | 'history'>('start')
  const [targets, setTargets] = useState<AccessTarget[]>([])
  const [directoryLoading, setDirectoryLoading] = useState(true)
  const [search, setSearch] = useState('')
  const [selected, setSelected] = useState<AccessTarget | null>(null)
  const [reason, setReason] = useState('')
  const [starting, setStarting] = useState(false)
  const [startError, setStartError] = useState('')
  const [sessions, setSessions] = useState<ImpersonationSession[]>([])
  const [historyLoading, setHistoryLoading] = useState(false)
  const [revokingId, setRevokingId] = useState<string | null>(null)
  const [shareStatus, setShareStatus] = useState('')

  const shareTesting = async (linkOnly = false) => {
    setShareStatus('')
    try {
      if (!linkOnly && navigator.share) {
        await navigator.share({ title: 'Taskwise Role Testing', text: testingMessage })
        setShareStatus('Testing invitation shared.')
      } else {
        await navigator.clipboard.writeText(linkOnly ? testingUrl : testingMessage)
        setShareStatus(linkOnly ? 'Testing link copied.' : 'Testing invitation copied.')
      }
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') return
      setShareStatus('Could not share automatically. Select and copy the testing link below.')
    }
  }

  useEffect(() => {
    authApi.listImpersonationTargets()
      .then(data => setTargets(data as AccessTarget[]))
      .catch(err => setStartError(err instanceof Error ? err.message : 'Could not load roles'))
      .finally(() => setDirectoryLoading(false))
  }, [])

  useEffect(() => {
    if (activeTab !== 'history') return
    loadHistory()
  }, [activeTab])

  const loadHistory = () => {
    setHistoryLoading(true)
    authApi.listImpersonationSessions()
      .then(data => setSessions(data as ImpersonationSession[]))
      .finally(() => setHistoryLoading(false))
  }

  const revokeSession = async (id: string) => {
    setRevokingId(id)
    try {
      await authApi.revokeImpersonationSession(id)
      await authApi.listImpersonationSessions().then(data => setSessions(data as ImpersonationSession[]))
    } finally {
      setRevokingId(null)
    }
  }

  const filtered = useMemo(() => {
    const query = search.trim().toLowerCase()
    if (!query) return targets
    return targets.filter(target => [
      target.name,
      target.phone,
      target.email,
      target.assignedPhone,
      target.assignedEmail,
      target.loginId,
      target.role,
      target.companyName,
      target.companyPrefix,
    ].some(value => value?.toLowerCase().includes(query)))
  }, [search, targets])

  const handleStart = async (event: React.FormEvent) => {
    event.preventDefault()
    if (!selected || reason.trim().length < 5 || starting) return
    setStarting(true)
    setStartError('')
    try {
      const options = await authApi.supportVerificationOptions()
      const credential = await startAuthentication({
        optionsJSON: options as unknown as Parameters<typeof startAuthentication>[0]['optionsJSON'],
      })
      const verification = await authApi.supportVerificationVerify(credential)
      const result = await authApi.startImpersonation(
        selected.id,
        selected.actorType,
        reason.trim(),
        verification.stepUpToken,
      )
      onSessionStarted(result.token, result.user as AuthUser)
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Failed to start support session'
      if (message.toLowerCase().includes('cancel') || message.toLowerCase().includes('not allowed')) {
        setStartError('Passkey verification was cancelled')
      } else if (message.includes('No passkeys registered')) {
        setStartError('Register a passkey in Settings before using support access.')
      } else {
        setStartError(message)
      }
    } finally {
      setStarting(false)
    }
  }

  const formatDuration = (session: ImpersonationSession) => {
    const end = session.endedAt ? new Date(session.endedAt).getTime() : Date.now()
    const seconds = Math.max(0, Math.round((end - new Date(session.startedAt).getTime()) / 1000))
    return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`
  }

  return (
    <div className="page max-w-4xl space-y-6">
      <PageHeader icon="lock" tone="amber" title="Support Access" className="!mb-0"
        subtitle="System Admin only. Sessions require a passkey, expire after 15 minutes, and are fully audited." />

      {user.isSyswiseAdmin && !user.impersonation && <section className="border-y border-tw-border py-4 space-y-3" aria-labelledby="company-testing-heading">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 id="company-testing-heading" className="font-semibold text-tw-text text-sm">Company Role Testing</h2>
          <div className="flex flex-wrap items-center gap-2">
            <a href={testingUrl} target="_blank" rel="noopener noreferrer" className="btn-secondary text-sm"><Icon name="external" className="w-4 h-4" /> Open testing</a>
            <button type="button" onClick={() => void shareTesting(true)} className="btn-secondary text-sm"><Icon name="link" className="w-4 h-4" /> Copy link</button>
            <button type="button" onClick={() => void shareTesting()} className="btn-primary text-sm"><Icon name="copy" className="w-4 h-4" /> Share invitation</button>
          </div>
        </div>
        <a href={testingUrl} className="block text-sm text-tw-primary break-all">{testingUrl}</a>
        <p className="text-sm text-tw-text-secondary">All test roles: <code className="text-tw-text">test@123</code> · Sample data restored daily at midnight Sri Lanka time · Feedback retained</p>
        {shareStatus && <p role="status" className="text-sm text-tw-text-secondary">{shareStatus}</p>}
      </section>}

      <div className="seg flex w-full">
        {(['start', 'history'] as const).map(tab => (
          <button
            key={tab}
            onClick={() => setActiveTab(tab)}
            className={`seg-item flex-1 py-2 text-sm ${activeTab === tab ? 'seg-item-active' : ''}`}
          >
            {tab === 'start' ? 'Start Session' : 'Session History'}
          </button>
        ))}
      </div>

      {activeTab === 'start' && (
        <div className="space-y-4">
          <div className="alert-warning flex items-start gap-2"><Icon name="shield" className="w-4 h-4 flex-shrink-0 mt-0.5" />
            Use support access only for an approved support or administrative purpose. The target role,
            reason, administrator, IP address, session times, and write actions are recorded.
          </div>

          <div className="card p-4 space-y-3">
            <h2 className="font-semibold text-tw-text text-sm">1. Select an active role</h2>
            <input
              className="input w-full text-sm"
              placeholder="Search role, company, assigned phone, email, or role ID..."
              value={search}
              onChange={event => { setSearch(event.target.value); setSelected(null) }}
            />
            <div className="max-h-72 overflow-y-auto divide-y divide-tw-border border border-tw-border rounded-xl">
              {directoryLoading ? (
                <div className="px-4 py-8 text-center text-sm text-tw-text-secondary">Loading roles...</div>
              ) : filtered.length === 0 ? (
                <div className="px-4 py-8 text-center text-sm text-tw-text-secondary">No roles found</div>
              ) : filtered.map(target => (
                <button
                  type="button"
                  key={`${target.actorType}:${target.id}`}
                  onClick={() => { setSelected(target); setStartError('') }}
                  className={`w-full text-left px-4 py-3 flex items-center gap-3 hover:bg-tw-hover transition-colors ${
                    selected?.id === target.id && selected.actorType === target.actorType
                      ? 'bg-tw-primary/5 border-l-2 border-tw-primary'
                      : ''
                  }`}
                >
                  <div className="w-9 h-9 rounded-full bg-tw-primary/10 text-tw-primary font-bold flex items-center justify-center text-xs flex-shrink-0">
                    {target.name.charAt(0).toUpperCase()}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-semibold text-tw-text truncate">{target.name}</span>
                      <span className="text-[10px] uppercase font-bold px-1.5 py-0.5 rounded bg-tw-hover text-tw-text-secondary">
                        {target.accessLabel}
                      </span>
                    </div>
                    <div className="text-xs text-tw-text-secondary truncate">
                      {target.companyName} · {target.assignedPhone || 'No mobile number assigned'} · Role ID: {target.loginId}
                    </div>
                  </div>
                </button>
              ))}
            </div>
          </div>

          {selected && (
            <form onSubmit={handleStart} className="card p-4 space-y-4">
              <h2 className="font-semibold text-tw-text text-sm">2. Record the reason and verify your passkey</h2>
              <div className="bg-tw-hover rounded-xl px-4 py-3">
                <div className="text-sm font-bold text-tw-text">{selected.name}</div>
                <div className="text-xs text-tw-text-secondary">
                  {selected.companyName} · {selected.assignedPhone || 'No mobile number assigned'} · Role ID: {selected.loginId}
                </div>
              </div>
              <div>
                <label className="block text-xs font-semibold text-tw-text-secondary mb-1.5 uppercase tracking-wide">
                  Support reason
                </label>
                <textarea
                  className="input w-full text-sm min-h-24 resize-y"
                  placeholder="Example: Investigating ticket TW-1042 with company approval"
                  maxLength={500}
                  value={reason}
                  onChange={event => { setReason(event.target.value); setStartError('') }}
                />
                <div className="text-xs text-tw-text-secondary mt-1 text-right">{reason.length}/500</div>
              </div>

              {startError && (
                <div className="bg-red-50 border border-red-200 rounded-lg px-3 py-2 text-sm text-red-700">
                  {startError}
                </div>
              )}

              <button
                type="submit"
                disabled={reason.trim().length < 5 || starting}
                className="w-full py-3 rounded-xl bg-amber-500 text-white font-bold text-sm hover:bg-amber-600 active:scale-[0.99] disabled:opacity-50 transition-all"
              >
                {starting ? 'Verifying and starting...' : `Verify passkey and access as ${selected.name}`}
              </button>
            </form>
          )}
        </div>
      )}

      {activeTab === 'history' && (
        <div className="card overflow-hidden">
          {historyLoading ? (
            <LoadingBlock />
          ) : sessions.length === 0 ? (
            <div className="p-8 text-center text-sm text-tw-text-secondary">No support-access sessions yet.</div>
          ) : (
            <div className="divide-y divide-tw-border">
              {sessions.map(session => (
                <div key={session.id} className="px-4 py-4 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <span className="text-sm font-semibold text-tw-text">{session.targetName}</span>
                      <span className="text-xs text-tw-text-secondary ml-2">(role)</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className={`text-xs font-semibold px-2 py-0.5 rounded-full ${
                        session.endedAt ? 'bg-gray-100 text-gray-600' : 'bg-amber-100 text-amber-700'
                      }`}>
                        {session.endReason || (session.endedAt ? 'ended' : 'active')}
                      </span>
                      {!session.endedAt && (
                        <button
                          type="button"
                          onClick={() => revokeSession(session.id)}
                          disabled={revokingId === session.id}
                          className="text-xs font-bold px-2 py-1 rounded-lg bg-red-50 text-red-700 hover:bg-red-100 disabled:opacity-50"
                        >
                          {revokingId === session.id ? 'Revoking...' : 'Revoke'}
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="text-xs text-tw-text-secondary">
                    Admin: {session.adminName || 'System Admin'} · Started {new Date(session.startedAt).toLocaleString()} · {formatDuration(session)}
                  </div>
                  <div className="text-sm text-tw-text">{session.reason || 'Legacy session (no reason recorded)'}</div>
                  <div className="text-xs text-tw-text-secondary">IP: {session.ipAddress || 'unknown'}</div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
