import { api } from '../../services/apiService'
import type { Answers, Counts, FormSchema, Status, UploadedFile } from './types'

const BASE_URL = import.meta.env.VITE_API_URL || '/api'

// ── Public (no sign-in; never sends the TaskWise token) ──
export interface PublicForm {
  title: string
  description: string
  company: { name: string; hasLogo: boolean; logoUrl: string | null }
  schema: FormSchema
  limits: { fileMaxMb: number; submissionMb: number }
  version: string
}
export class PublicError extends Error {
  constructor(public status: number, message: string, public errors: Record<string, string> = {}, public duplicate = false) { super(message) }
}
async function publicJson<T>(res: Response): Promise<T> {
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new PublicError(res.status, data.error || 'Something went wrong. Please try again.', data.errors || {}, !!data.duplicate)
  return data as T
}
export const publicApi = {
  logoUrl: (token: string) => `${BASE_URL}/public/applications/${token}/logo`,
  get: async (token: string) => publicJson<PublicForm>(await fetch(`${BASE_URL}/public/applications/${token}`, { credentials: 'omit' })),
  submit: async (token: string, answers: Answers, website: string) => {
    // Files go as { id, secret } only.
    const payload: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(answers)) {
      payload[k] = Array.isArray(v) && v.length && typeof v[0] === 'object' ? (v as UploadedFile[]).map(f => ({ id: f.id, secret: f.secret })) : v
    }
    const res = await fetch(`${BASE_URL}/public/applications/${token}/submit`, {
      method: 'POST', credentials: 'omit', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ answers: payload, website }),
    })
    return publicJson<{ reference?: string; closingMessage?: string; stopped?: boolean; message?: string }>(res)
  },
  /** One file per request, raw body, with upload progress. */
  upload: (token: string, questionId: string, file: File, onProgress: (pct: number) => void) =>
    new Promise<UploadedFile>((resolve, reject) => {
      const xhr = new XMLHttpRequest()
      xhr.open('POST', `${BASE_URL}/public/applications/${token}/files?q=${encodeURIComponent(questionId)}&name=${encodeURIComponent(file.name.slice(0, 120))}`)
      xhr.setRequestHeader('Content-Type', 'application/octet-stream')
      xhr.upload.onprogress = e => { if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100)) }
      xhr.onload = () => {
        let data: any = {}
        try { data = JSON.parse(xhr.responseText) } catch { /* not JSON */ }
        if (xhr.status === 201) resolve(data as UploadedFile)
        else reject(new PublicError(xhr.status, data.error || (xhr.status === 413 ? 'This file is too large.' : 'Could not upload this file. Please try again.')))
      }
      xhr.onerror = () => reject(new PublicError(0, 'Could not upload this file. Check your connection and try again.'))
      xhr.send(file)
    }),
}

// ── Owner (signed in) ──
export interface FormCard { id: string; title: string; createdAt: string; updatedAt: string; templateKey: string | null; counts: Counts; newCount: number }
export interface FormDetail {
  id: string; title: string; description: string; closingMessage: string; schema: FormSchema; publicToken: string; publicSlug?: string
  templateKey: string | null; createdAt: string; updatedAt: string; createdByName: string | null; counts: Counts; previousViewedAt: string | null
}
export interface ResponseRow {
  id: string; reference: string; name: string | null; phone: string | null; email: string | null; listExtra: string | null
  submittedAt: string; status: Status; nicMasked: string | null; isNew: boolean
}
export interface ResponseEvent { id: string; kind: string; fromStatus: Status | null; toStatus: Status | null; note: string | null; actorName: string | null; actorType: string; at: string }
export interface ResponseDetail {
  id: string; reference: string; status: Status; submittedAt: string; name: string | null; phone: string | null; email: string | null
  listExtra: string | null; answers: Record<string, unknown>; schema: FormSchema
  files: Array<{ id: string; questionId: string; originalName: string; mime: string; size: number }>
  events: ResponseEvent[]
}
export interface FormInput { title: string; description: string; closingMessage: string; schema: FormSchema }

async function authorizedBlob(path: string): Promise<{ blob: Blob; name: string }> {
  const token = localStorage.getItem('taskwise_token')
  const res = await fetch(`${BASE_URL}${path}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} })
  if (!res.ok) {
    const err = await res.json().catch(() => ({}))
    throw new Error(err.error || `HTTP ${res.status}`)
  }
  const cd = res.headers.get('content-disposition') || ''
  const m = /filename\*=UTF-8''([^;]+)/.exec(cd)
  return { blob: await res.blob(), name: m ? decodeURIComponent(m[1]) : 'download' }
}

export const applicationsApi = {
  list: () => api.get<{ forms: FormCard[]; templates: Array<{ key: string; name: string }> }>('/applications'),
  create: (body: Partial<FormInput> & { templateKey?: string }) => api.post<{ id: string }>('/applications', body),
  get: (id: string) => api.get<FormDetail>(`/applications/${id}`),
  update: (id: string, body: FormInput) => api.put<{ ok: true }>(`/applications/${id}`, body),
  remove: async (id: string, confirmTitle: string) => {
    const token = localStorage.getItem('taskwise_token')
    const res = await fetch(`${BASE_URL}/applications/${id}`, {
      method: 'DELETE', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify({ confirmTitle }),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`)
    return data as { ok: true; purgeAfterDays: number }
  },
  regenerateLink: (id: string) => api.post<{ publicToken: string }>(`/applications/${id}/regenerate-link`),
  responses: (id: string, params: { status?: Status; q?: string; page?: number; since?: string | null }) => {
    const qs = new URLSearchParams()
    if (params.status) qs.set('status', params.status)
    if (params.q) qs.set('q', params.q)
    if (params.page) qs.set('page', String(params.page))
    if (params.since) qs.set('since', params.since)
    return api.get<{ total: number; page: number; pageSize: number; counts: Counts; items: ResponseRow[] }>(`/applications/${id}/responses?${qs}`)
  },
  response: (id: string, rid: string) => api.get<ResponseDetail>(`/applications/${id}/responses/${rid}`),
  setStatus: (id: string, ids: string[], status: Status, note?: string) =>
    api.post<{ changed: number; counts: Counts }>(`/applications/${id}/responses/status`, { ids, status, note }),
  file: (id: string, rid: string, fid: string, mode: 'view' | 'download') =>
    authorizedBlob(`/applications/${id}/responses/${rid}/files/${fid}${mode === 'view' ? '?mode=view' : ''}`),
  exportCsv: (id: string, status?: Status) => authorizedBlob(`/applications/${id}/export${status ? `?status=${status}` : ''}`),
}

export function saveBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url; a.download = name; a.rel = 'noopener'
  document.body.appendChild(a); a.click(); a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 30_000)
}
