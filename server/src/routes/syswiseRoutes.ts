import { Router } from 'express'
import { deletionRequestValid, handleDeletion, type DeletionEvent } from '../helpers/accountDeletion'
import { mergeAccounts, mergeRequestValid, parseMergeBody } from '../helpers/accountMerge'

const router = Router()
const EVENTS: DeletionEvent[] = ['account.closed', 'account.purged']

// Called by SysWise only (server to server, X-Deletion-Key). Idempotent.
router.post('/account-deleted', async (req, res) => {
  const userId = Number(req.body?.syswiseUserId)
  const event = req.body?.event as DeletionEvent
  if (!Number.isSafeInteger(userId) || userId <= 0 || !EVENTS.includes(event)) {
    res.status(400).json({ error: 'Invalid deletion request' }); return
  }
  if (!deletionRequestValid(req.headers as Record<string, unknown>, userId, event)) {
    res.status(401).json({ error: 'Invalid deletion key' }); return
  }
  try {
    await handleDeletion(userId, event)
    res.json({ ok: true })
  } catch (error) {
    console.error('account deletion failed', userId, event, error)
    res.status(500).json({ error: 'Deletion failed' })
  }
})

// SysWise folded account B into A (one person, two phone numbers). Signed with
// X-Merge-Signature; idempotent, so SysWise may retry until it gets a 2xx.
router.post('/account-merged', async (req, res) => {
  const merge = parseMergeBody(req.body)
  if (!merge) { res.status(400).json({ error: 'Invalid merge request' }); return }
  if (!mergeRequestValid(req.headers as Record<string, unknown>, merge)) {
    res.status(401).json({ error: 'Invalid merge signature' }); return
  }
  try {
    const moved = await mergeAccounts(merge.fromUserId, merge.intoUserId)
    console.log(`[account-merge] merge=${merge.mergeId} from=${merge.fromUserId} into=${merge.intoUserId} moved=${JSON.stringify(moved)}`)
    res.json({ ok: true, moved })
  } catch (error) {
    console.error(`[account-merge] merge=${merge.mergeId} from=${merge.fromUserId} into=${merge.intoUserId} failed`, error)
    res.status(500).json({ error: 'Merge failed' })
  }
})

export default router
