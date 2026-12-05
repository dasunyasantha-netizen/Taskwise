import { useEffect, useState } from 'react'
import { api } from '../services/apiService'

/**
 * In the Play closed-test company: says it is shared and who else is in it now, so a
 * tester isn't surprised by tasks someone else adds. Also the caller's heartbeat.
 */
export default function TestingNowBanner() {
  const [state, setState] = useState<{ closedTest: boolean; others: string[] } | null>(null)
  useEffect(() => {
    let stopped = false
    const beat = () => api.get<{ closedTest: boolean; others: string[] }>('/auth/testing-now')
      .then(data => { if (!stopped) setState(data) }).catch(() => null)
    beat()
    const timer = setInterval(beat, 60_000)
    return () => { stopped = true; clearInterval(timer) }
  }, [])
  if (!state?.closedTest) return null
  return <div className="px-4 py-2 text-[12.5px] leading-snug bg-sky-50 text-sky-900 border-b border-sky-200 dark:bg-sky-950/40 dark:text-sky-100 dark:border-sky-900">
    <b>Test company</b> · shared by Pickiti testers.{' '}
    {state.others.length
      ? `Also testing now: ${state.others.join(', ')}. Tasks they add or change will show up here too.`
      : 'Nobody else is testing right now.'}
  </div>
}
