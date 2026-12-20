import express, { Router } from 'express'
import { authenticateToken, requireDirector } from '../middleware/authMiddleware'
import { FEATURES, requireFeature } from '../helpers/features'
import { LIMITS } from '../helpers/recruitment'
import {
  publicGetForm, publicGetLogo, publicUpload, publicSubmit,
  listForms, createForm, getForm, updateForm, deleteForm, regenerateLink,
  listResponses, getResponse, changeStatus, getFile, exportCsv,
} from '../controllers/recruitmentController'

const safe = (fn: (req: express.Request, res: express.Response) => Promise<void>) =>
  (req: express.Request, res: express.Response) => {
    fn(req, res).catch(e => {
      console.error('Recruitment public API error', e instanceof Error ? e.name : 'error')
      if (!res.headersSent) res.status(500).json({ error: 'Something went wrong. Please try again.' })
    })
  }

/** No sign-in. Mounted before the global JSON parser so its own small limits apply. */
export const recruitmentPublicRoutes = Router()
recruitmentPublicRoutes.get('/:token', safe(publicGetForm))
recruitmentPublicRoutes.get('/:token/logo', safe(publicGetLogo))
// One file per request, raw body. The question's own limit (<= 10 MB) is checked after.
recruitmentPublicRoutes.post('/:token/files',
  express.raw({ type: () => true, limit: `${LIMITS.fileMaxMb}mb` }), safe(publicUpload))
recruitmentPublicRoutes.post('/:token/submit', express.json({ limit: '256kb' }), safe(publicSubmit))
recruitmentPublicRoutes.use((err: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  if (err?.type === 'entity.too.large') { res.status(413).json({ error: `Each file must be ${LIMITS.fileMaxMb} MB or smaller.` }); return }
  if (err?.type === 'entity.parse.failed') { res.status(400).json({ error: 'Invalid request' }); return }
  res.status(500).json({ error: 'Something went wrong. Please try again.' })
})

/** Director/Chairman of a company with the Applications feature. */
const router = Router()
router.use(authenticateToken, requireDirector, requireFeature(FEATURES.RECRUITMENT_APPLICATIONS))
router.get('/', listForms)
router.post('/', createForm)
router.get('/:id', getForm)
router.put('/:id', updateForm)
router.delete('/:id', deleteForm)
router.post('/:id/regenerate-link', regenerateLink)
router.get('/:id/responses', listResponses)
router.post('/:id/responses/status', changeStatus)
router.get('/:id/responses/:rid', getResponse)
router.get('/:id/responses/:rid/files/:fid', getFile)
router.get('/:id/export', exportCsv)

export default router
