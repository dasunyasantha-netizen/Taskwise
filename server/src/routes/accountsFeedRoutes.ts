import { Router } from 'express'
import { accountsKeyMatches, feedCompanies } from '../helpers/accountsFeed'

// Companies for the Accountants app (server to server, X-Accounts-Feed-Key). Off, and invisible,
// until ACCOUNTS_FEED_KEY is set; the owner's "Accounts" button appears with it. TaskWise records
// no money, so there are never any records to send: owners add theirs in Accountants.
const router = Router()

router.use((req, res, next) => {
  if (accountsKeyMatches(req.headers['x-accounts-feed-key'])) { next(); return }
  res.status(404).json({ error: 'Not found' })
})

router.get('/companies', async (_req, res) => {
  try {
    res.json({ companies: await feedCompanies() })
  } catch (error) {
    console.error('accounts feed failed', error)
    res.status(500).json({ error: 'Failed' })
  }
})

router.get('/companies/:id/records', (_req, res) => { res.json({ complete: true, records: [] }) })

export default router
