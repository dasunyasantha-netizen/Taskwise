import { OverlayBack } from './ui/OverlayBack'
import { BackLayer } from '../lib/useBackLayer'
import React, { useState, useEffect } from 'react'
import type { Task, TaskComment, AuditLog, Personnel, TaskProgressLog, DeadlineExtension } from '../types'
import { taskApi, workspaceApi } from '../services/apiService'
import DatePicker from './DatePicker'
import Select from './Select'
import ProgressUpdateSheet from './ProgressUpdateSheet'
import { Icon } from './ui/Icon'

interface Props {
  task: Task
  actorId: string
  departmentId?: string
  mySupervisorId?: string | null
  onSupervisorSet?: (supervisorId: string) => void
  personnel: Personnel[]
  parentTask?: Task
  onBack?: () => Promise<void>
  onSubtaskOpen?: (s: Task) => Promise<void>
  onClose: () => void
  onRefresh: () => Promise<void>
}

const priorityColors: Record<string, string> = {
  CRITICAL: 'badge-danger', HIGH: 'badge-warning', MEDIUM: 'badge-primary', LOW: 'badge-gray',
}
const statusColors: Record<string, string> = {
  PENDING: 'badge-gray', ASSIGNED: 'badge-gray', IN_PROGRESS: 'badge-warning',
  BLOCKED: 'badge-teal',
  SUBMITTED: 'badge-purple', APPROVED: 'badge-success',
  RETURNED:  'badge-danger',  REJECTED: 'badge-danger', CANCELLED: 'badge-gray',
}
const displayStatus = (s: string) => s.replace('_', ' ')
const eventLabels: Record<string, string> = {
  TASK_CREATED:      'Task created',    TASK_ASSIGNED:   'Task assigned',
  TASK_ACCEPTED:     'Task accepted',   TASK_REASSIGNED: 'Task reassigned',
  TASK_UPDATED:      'Task updated',    TASK_STARTED:    'Work started',
  TASK_SUBMITTED:    'Submitted for approval',
  TASK_APPROVED:     'Task approved',   TASK_REJECTED:   'Task rejected',
  TASK_RETURNED:     'Task returned',   TASK_CANCELLED:  'Task cancelled',
  SUBTASK_CREATED:   'Subtask created', COMMENT_ADDED:   'Comment added',
  DEADLINE_EXTENDED: 'Deadline extended',
  ASSIGNEES_CHANGED: 'Assignees changed',
}

type TabKey = 'details' | 'updates' | 'subtasks' | 'history'

export default function PersonnelTaskModal({ task, actorId, departmentId, mySupervisorId, onSupervisorSet, personnel, parentTask, onBack, onSubtaskOpen, onClose, onRefresh }: Props) {
  const [tab, setTab]           = useState<TabKey>('details')
  const [subtasks, setSubtasks] = useState<Task[]>([])
  const [comments, setComments] = useState<TaskComment[]>([])
  const [history,  setHistory]  = useState<AuditLog[]>([])
  const [progressLogs, setProgressLogs] = useState<TaskProgressLog[]>([])
  const [progressNote, setProgressNote] = useState('')
  const [progressLoading, setProgressLoading] = useState(false)

  // ── Supervisor selection state
  type SupervisorOption = { id: string; name: string; department?: { name: string } }
  const [showSupervisorModal, setShowSupervisorModal] = useState(false)
  const [supervisorOptions, setSupervisorOptions]     = useState<SupervisorOption[]>([])
  const [supervisorType, setSupervisorType]           = useState<'directors' | 'personnel'>('personnel')
  const [selectedSupervisor, setSelectedSupervisor]   = useState('')
  const [supervisorSaving, setSupervisorSaving]       = useState(false)
  const [supervisorError, setSupervisorError]         = useState('')

  // ── Edit mode
  const [editMode, setEditMode] = useState(false)
  const [titleExpanded, setTitleExpanded] = useState(false)
  const [editForm, setEditForm] = useState({ title: task.title, description: task.description || '', deadline: task.deadline ? new Date(task.deadline).toISOString().slice(0, 10) : '' })

  // Modals / overlays
  const [showReturn,   setShowReturn]   = useState(false)
  const [showReassign, setShowReassign] = useState(false)
  const [showSubtask,  setShowSubtask]  = useState(false)
  const [showSubmitConfirm, setShowSubmitConfirm] = useState(false)

  // Form state
  const [returnReason,   setReturnReason]   = useState('')
  const [reassignTarget, setReassignTarget] = useState('')
  const [reassignReason, setReassignReason] = useState('')
  const [subtaskForm,    setSubtaskForm]    = useState({ title: '', description: '', priority: 'MEDIUM', deadline: '', assignTo: '' })
  const [newComment,     setNewComment]     = useState('')
  const [blockingList,   setBlockingList]   = useState<{ id: string; title: string; status: string }[]>([])

  const [loading,      setLoading]      = useState(false)
  const [actionError,  setActionError]  = useState('')

  // Change assignees state
  const [showChangeAssignees, setShowChangeAssignees] = useState(false)
  const [caAdded,   setCaAdded]   = useState<string[]>([])
  const [caRemoved, setCaRemoved] = useState<string[]>([])
  const [caReason,  setCaReason]  = useState('')
  const [caSaving,  setCaSaving]  = useState(false)
  const [caError,   setCaError]   = useState('')
  const [caSubtaskWarning, setCaSubtaskWarning] = useState<{ personnelId: string; name: string; count: number }[]>([])

  // Extend deadline state
  const [showExtendModal,   setShowExtendModal]   = useState(false)
  const [extendForm,        setExtendForm]        = useState({ newDeadline: '', reason: '', note: '' })
  const [extendSaving,      setExtendSaving]      = useState(false)
  const [extendError,       setExtendError]       = useState('')
  const [deadlineExtensions, setDeadlineExtensions] = useState<DeadlineExtension[]>([])

  const returnBannerKey = `tw_return_banner_${task.id}`
  const isReturnedByDirector = task.status === 'RETURNED' && task.actedByType === 'director'
  const [showReturnBanner, setShowReturnBanner] = useState(() =>
    isReturnedByDirector && !localStorage.getItem(returnBannerKey)
  )
  const dismissReturnBanner = () => {
    localStorage.setItem(returnBannerKey, '1')
    setShowReturnBanner(false)
  }

  // ── Derived permissions ───────────────────────────────────────────────────
  // Is this task assigned to my department (not yet accepted by anyone)?
  const isDeptPending = task.assignments?.some(a => a.departmentId === departmentId)
    && !task.assignments?.some(a => a.personnelId)

  // Am I the personally assigned actor?
  const isMyTask = task.assignments?.some(a => a.personnelId === actorId)

  // Am I the person who created this subtask (the approvalById = creator)?
  const isCreator = task.approvalById === actorId && task.approvalByType === 'personnel'

  // Subtask with no assignment yet — personnel can self-assign to take ownership
  const isUnassigned = task.status === 'PENDING' && !task.assignments?.some(a => a.personnelId || a.departmentId)
  const canSelfAssign = isUnassigned && !!actorId

  const canAccept   = (isDeptPending && task.status === 'ASSIGNED') || canSelfAssign
  const canReturn   = (isDeptPending || isMyTask) && ['ASSIGNED', 'IN_PROGRESS'].includes(task.status)
  const canReopen   = isMyTask && task.status === 'REJECTED'
  const canSubmit   = (isMyTask || canSelfAssign) && ['PENDING', 'ASSIGNED', 'IN_PROGRESS'].includes(task.status)
  const canEdit     = isCreator && !['APPROVED', 'CANCELLED'].includes(task.status)
  const canReassign = (isMyTask || isCreator) && ['PENDING', 'ASSIGNED', 'IN_PROGRESS'].includes(task.status)
  const canSubtask  = (isMyTask || isCreator) && ['ASSIGNED', 'IN_PROGRESS'].includes(task.status)

  // ── Data loading ──────────────────────────────────────────────────────────
  useEffect(() => {
    if (tab === 'subtasks') loadSubtasks()
    if (tab === 'updates')  loadProgressLogs()
    if (tab === 'history')  { loadHistory(); loadDeadlineExtensions() }
  }, [tab, task.id])

  useEffect(() => {
    setTab('details')
    setActionError('')
    setSupervisorError('')
    setSelectedSupervisor('')

    // Show supervisor-selection modal only for subtasks in a personnel chain.
    // Top-level tasks assigned by the director go straight back to the director — no chain needed.
    // Subtasks assigned by personnel need the chain built upward.
    // Only prompt for supervisor when the person opens a subtask they need to work on
    // (not when viewing already-submitted/approved work, and not for tasks assigned directly by the director)
    const isSubtask = !!task.parentTaskId
    const isActiveMine = isSubtask && (isMyTask || canSelfAssign) && ['IN_PROGRESS', 'ASSIGNED', 'PENDING', 'BLOCKED', 'RETURNED', 'REJECTED'].includes(task.status)
    if (isActiveMine && mySupervisorId === null) {
      workspaceApi.getPersonnelAboveMe()
        .then(result => {
          setSupervisorOptions(result.items)
          setSupervisorType(result.type)
          setShowSupervisorModal(true)
        })
        .catch(() => {})
    }

    // Auto-transition to IN_PROGRESS when personnel opens an ASSIGNED task or self-assigns an unassigned subtask
    if (task.status === 'ASSIGNED' && (isMyTask || isDeptPending)) {
      taskApi.accept(task.id).then(() => onRefresh()).catch(() => onRefresh())
    } else if (canSelfAssign) {
      taskApi.assign(task.id, { personnelId: actorId })
        .then(() => taskApi.accept(task.id))
        .then(() => onRefresh())
        .catch(() => {})
    }
  }, [task.id])

  const handleSaveSupervisor = async () => {
    if (!selectedSupervisor) return
    setSupervisorSaving(true)
    setSupervisorError('')
    try {
      await workspaceApi.updatePersonnel(actorId, { supervisorId: selectedSupervisor })
      onSupervisorSet?.(selectedSupervisor)
      setShowSupervisorModal(false)
    } catch (e: unknown) {
      setSupervisorError(e instanceof Error ? e.message : 'Failed to save supervisor')
    }
    setSupervisorSaving(false)
  }

  const loadSubtasks = async () => {
    try { setSubtasks(await taskApi.subtasks(task.id) as Task[]) } catch { /* no-op */ }
  }
  const loadComments = async () => {
    try { setComments(await taskApi.comments(task.id) as TaskComment[]) } catch { /* no-op */ }
  }
  const loadHistory = async () => {
    try { setHistory(await taskApi.history(task.id) as AuditLog[]) } catch { /* no-op */ }
  }
  const loadProgressLogs = async () => {
    try { setProgressLogs(await taskApi.progressLogs(task.id) as TaskProgressLog[]) } catch { /* no-op */ }
  }
  const loadDeadlineExtensions = async () => {
    try { setDeadlineExtensions(await taskApi.deadlineExtensions(task.id) as DeadlineExtension[]) } catch { /* no-op */ }
  }

  const handleAddProgressLog = async () => {
    if (!progressNote.trim()) return
    setProgressLoading(true)
    try {
      await taskApi.addProgressLog(task.id, progressNote)
      setProgressNote('')
      await loadProgressLogs()
    } catch (e: unknown) { setActionError(e instanceof Error ? e.message : 'Failed to save update') }
    setProgressLoading(false)
  }

  const doAction = async (fn: () => Promise<unknown>, afterClose = false) => {
    setLoading(true)
    setActionError('')
    try {
      await fn()
      await onRefresh()
      if (afterClose) onClose()
    } catch (e: unknown) {
      setActionError(e instanceof Error ? e.message : 'Action failed')
    }
    setLoading(false)
  }

  // ── Accept ────────────────────────────────────────────────────────────────
  const handleAccept = () => doAction(async () => {
    if (canSelfAssign) await taskApi.assign(task.id, { personnelId: actorId })
    await taskApi.accept(task.id)
  })

  // ── Return ────────────────────────────────────────────────────────────────
  const handleReturn = () => {
    if (!returnReason.trim()) return
    doAction(() => taskApi.return(task.id, returnReason), true)
    setShowReturn(false)
    setReturnReason('')
  }

  // ── Reassign ──────────────────────────────────────────────────────────────
  const handleReassign = () => {
    const reasonRequired = task.status !== 'PENDING'
    if (!reassignTarget || (reasonRequired && !reassignReason.trim())) return
    doAction(() => taskApi.reassign(task.id, reassignTarget, reassignReason), true)
    setShowReassign(false)
    setReassignTarget('')
    setReassignReason('')
  }

  // ── Submit (with subtask pre-check) ──────────────────────────────────────
  const handleSubmitAttempt = async () => {
    const loaded = subtasks
    const blocking = loaded.filter(s => !['APPROVED', 'SUBMITTED', 'CANCELLED'].includes(s.status))
    if (blocking.length > 0) {
      setBlockingList(blocking.map(s => ({ id: s.id, title: s.title, status: s.status })))
      setShowSubmitConfirm(true)
      return
    }
    doAction(async () => {
      if (canSelfAssign) {
        await taskApi.assign(task.id, { personnelId: actorId })
        await taskApi.accept(task.id)
      } else if (['PENDING', 'ASSIGNED'].includes(task.status)) {
        await taskApi.accept(task.id)
      }
      await taskApi.submit(task.id)
    })
  }

  // ── Create subtask ────────────────────────────────────────────────────────
  const handleCreateSubtask = async () => {
    if (!subtaskForm.title.trim()) return
    if (!subtaskForm.assignTo) { setActionError('Please select a person to assign this subtask to'); return }
    // Client-side deadline guard
    if (subtaskForm.deadline && task.deadline) {
      if (new Date(subtaskForm.deadline) > new Date(task.deadline)) {
        setActionError(`Subtask deadline cannot be after the parent task deadline (${new Date(task.deadline).toLocaleDateString()})`)
        return
      }
    }
    setLoading(true)
    setActionError('')
    try {
      const { assignTo, ...rest } = subtaskForm
      const created = await taskApi.create({
        ...rest,
        projectId: task.projectId,
        parentTaskId: task.id,
        deadline: rest.deadline || undefined,
      }) as Task
      // Immediately assign to selected personnel
      await taskApi.assign(created.id, { personnelId: assignTo })
      setSubtaskForm({ title: '', description: '', priority: 'MEDIUM', deadline: '', assignTo: '' })
      setShowSubtask(false)
      setTab('subtasks')
      await loadSubtasks()
      await onRefresh()
    } catch (e: unknown) { setActionError(e instanceof Error ? e.message : 'Failed to create subtask') }
    setLoading(false)
  }

  // ── Comment ───────────────────────────────────────────────────────────────
  const handleComment = async () => {
    if (!newComment.trim()) return
    try {
      await taskApi.addComment(task.id, newComment)
      setNewComment('')
      await loadComments()
    } catch (e: unknown) { setActionError(e instanceof Error ? e.message : 'Failed to send') }
  }

  // ── Save edit ─────────────────────────────────────────────────────────────
  const handleSaveEdit = async () => {
    if (!editForm.title.trim()) return
    await doAction(async () => {
      await taskApi.update(task.id, {
        title: editForm.title.trim(),
        description: editForm.description.trim() || undefined,
        deadline: editForm.deadline || undefined,
      })
      setEditMode(false)
    })
  }

  const isOverdue       = !!task.deadline && new Date(task.deadline) < new Date() && !['APPROVED', 'CANCELLED'].includes(task.status)
  const isTaskCreator   = task.createdByPersonnelId === actorId
  const canExtend       = isTaskCreator && isOverdue
  const canChangeAssignees = isCreator && !['APPROVED', 'CANCELLED'].includes(task.status)

  const handleExtendDeadline = async () => {
    if (!extendForm.newDeadline || !extendForm.reason.trim()) return
    setExtendSaving(true)
    setExtendError('')
    try {
      await taskApi.extendDeadline(task.id, {
        newDeadline: extendForm.newDeadline,
        reason: extendForm.reason.trim(),
        note: extendForm.note.trim() || undefined,
      })
      setShowExtendModal(false)
      setExtendForm({ newDeadline: '', reason: '', note: '' })
      await onRefresh()
    } catch (e: unknown) {
      setExtendError(e instanceof Error ? e.message : 'Failed to extend deadline')
    }
    setExtendSaving(false)
  }

  const openChangeAssignees = async () => {
    setCaAdded([])
    setCaRemoved([])
    setCaReason('')
    setCaError('')
    // Check which current assignees have subtasks
    const current = task.assignments?.filter(a => a.personnelId) ?? []
    if (current.length > 0) {
      const subs = await taskApi.subtasks(task.id) as Task[]
      const warnings: { personnelId: string; name: string; count: number }[] = []
      for (const a of current) {
        if (!a.personnelId) continue
        const owned = subs.filter(s => s.assignments?.some(sa => sa.personnelId === a.personnelId) && !['APPROVED','CANCELLED'].includes(s.status))
        if (owned.length > 0) warnings.push({ personnelId: a.personnelId, name: a.personnel?.name ?? '?', count: owned.length })
      }
      setCaSubtaskWarning(warnings)
    } else {
      setCaSubtaskWarning([])
    }
    setShowChangeAssignees(true)
  }

  const handleChangeAssignees = async () => {
    if (!caReason.trim()) { setCaError('Reason is required'); return }
    if (caAdded.length === 0 && caRemoved.length === 0) { setCaError('No changes made'); return }
    setCaSaving(true)
    setCaError('')
    try {
      await taskApi.changeAssignees(task.id, { add: caAdded, remove: caRemoved, reason: caReason })
      setShowChangeAssignees(false)
      await onRefresh()
    } catch (e: unknown) {
      setCaError(e instanceof Error ? e.message : 'Failed to update assignees')
    }
    setCaSaving(false)
  }

  const otherPersonnel = personnel.filter(p => p.id !== actorId)

  // ── Render ────────────────────────────────────────────────────────────────
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 pt-[calc(var(--tw-banner-h,0px)+0.75rem)] sm:pt-[calc(var(--tw-banner-h,0px)+1rem)] bg-[#0b1220]/50 backdrop-blur-[3px] animate-fade-in">
      <OverlayBack onBack={() => { if (onBack) { void onBack(); return false } onClose() }} />
      <div className="modal-panel w-full max-w-2xl max-h-[calc(100dvh-var(--tw-banner-h,0px)-1.5rem)] sm:max-h-[calc(100dvh-var(--tw-banner-h,0px)-2rem)] flex flex-col overflow-y-auto overscroll-contain">

        {/* ── Return-from-chairman banner ───────────────────────────────── */}
        {showReturnBanner && (
          <div className="bg-gradient-to-r from-[#e2445c] to-[#c9304a] text-white px-5 py-3.5 flex items-start gap-3 flex-shrink-0">
            <Icon name="alert" className="w-5 h-5 flex-shrink-0 mt-0.5" />
            <div className="flex-1 min-w-0">
              <p className="text-sm font-bold leading-snug">This task has been returned to you by the Chairman's office.</p>
              <p className="text-xs mt-1 text-white/80 leading-relaxed">
                If you are unsure why it was returned, review the Progress Updates tab for context or contact the Chairman's office directly.
              </p>
              {task.returnReason && (
                <p className="text-xs mt-1.5 bg-black/20 rounded-lg px-3 py-2 leading-relaxed">
                  <span className="font-semibold">Reason: </span>{task.returnReason}
                </p>
              )}
            </div>
            <button
              onClick={dismissReturnBanner}
              className="flex-shrink-0 w-7 h-7 rounded-lg bg-white/15 hover:bg-white/25 flex items-center justify-center transition-colors mt-0.5"
              title="Dismiss"
            >
              <Icon name="x" className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* ── Header ───────────────────────────────────────────────────── */}
        <div className="flex-shrink-0 px-4 sm:px-6 py-4 sm:py-5 border-b border-tw-border bg-gradient-to-br from-tw-primary/[0.07] via-tw-surface to-tw-purple/[0.06]">
          {onBack && parentTask && (
            <button onClick={onBack}
              className="flex items-center gap-1.5 text-xs text-tw-text-secondary hover:text-tw-primary mb-3 transition-colors group">
              <Icon name="arrowLeft" className="w-3.5 h-3.5 group-hover:-translate-x-0.5 transition-transform" />
              Back to: <span className="font-medium text-tw-text group-hover:text-tw-primary truncate max-w-xs">{parentTask.title}</span>
            </button>
          )}
          <div className="flex items-start justify-between gap-3">
            <div className="flex-1 min-w-0">
              <div className="flex flex-wrap items-center gap-2 mb-2">
                <span className={`badge ${statusColors[task.status]}`}>{displayStatus(task.status)}</span>
                <span className={`badge ${priorityColors[task.priority]}`}>{task.priority}</span>
                {task.project && <span className="text-xs text-tw-text-secondary inline-flex items-center gap-1"><Icon name="project" className="w-3.5 h-3.5" /> {task.project.name}</span>}
                {isOverdue && <span className="badge badge-danger"><Icon name="alert" className="w-3 h-3" /> OVERDUE</span>}
              </div>
              {editMode ? (
                <input className="input text-base font-bold w-full" autoFocus
                  value={editForm.title} onChange={e => setEditForm(f => ({ ...f, title: e.target.value }))} />
              ) : (
                <>
                  <h2 className={`text-base sm:text-lg font-bold text-tw-text leading-snug tracking-tight break-words ${titleExpanded ? '' : 'line-clamp-4'}`}>{task.title}</h2>
                  {task.title.length > 120 && (
                    <button onClick={() => setTitleExpanded(v => !v)} className="mt-1 text-xs font-semibold text-tw-primary-text hover:underline">
                      {titleExpanded ? 'Show less' : 'Show more'}
                    </button>
                  )}
                </>
              )}
            </div>
            <div className="flex items-center gap-1 flex-shrink-0">
              {canEdit && !editMode && (
                <button onClick={() => { setEditForm({ title: task.title, description: task.description || '', deadline: task.deadline ? new Date(task.deadline).toISOString().slice(0, 10) : '' }); setEditMode(true) }}
                  className="btn-ghost btn-sm" title="Edit task">
                  <Icon name="edit" className="w-3.5 h-3.5" /> Edit
                </button>
              )}
              <button onClick={onClose} className="icon-btn border-tw-border bg-tw-surface" title="Close">
                <Icon name="x" className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* Quick meta row */}
          <div className="flex flex-wrap gap-4 mt-3 text-xs text-tw-text-secondary">
            {task.deadline && (
              <span className={`inline-flex items-center gap-1 ${isOverdue ? 'text-tw-danger font-semibold' : ''}`}>
                <Icon name="calendar" className="w-3.5 h-3.5" /> {new Date(task.deadline).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' })}
              </span>
            )}
            {task.assignments?.map(a => (
              <span key={a.id} className="inline-flex items-center gap-1">
                <Icon name="user" className="w-3.5 h-3.5" /> {a.personnel?.name || a.department?.name}
                {a.departmentId && ' (dept)'}
              </span>
            ))}
          </div>

          {/* Error banner */}
          {actionError && (
            <div className="mt-3 alert-error text-xs flex items-center justify-between">
              {actionError}
              <button onClick={() => setActionError('')} className="ml-2"><Icon name="x" className="w-3.5 h-3.5" /></button>
            </div>
          )}

          {/* ── Primary action buttons ─────────────────────────────────── */}
          <div className="grid grid-cols-2 sm:flex sm:flex-wrap gap-2 mt-4 [&>button]:w-full sm:[&>button]:w-auto">
            {canAccept && !canSelfAssign && (
              <button disabled={loading} onClick={handleAccept}
                className="btn-primary">
                <Icon name="check" className="w-4 h-4" /> Accept Task
              </button>
            )}
            {canSubmit && (
              <button disabled={loading} onClick={handleSubmitAttempt}
                className="btn-success">
                <Icon name="check" className="w-4 h-4" /> Complete
              </button>
            )}
            {canSubtask && (
              <button onClick={() => { setShowSubtask(true); setActionError('') }}
                className="btn-secondary">
                <Icon name="plus" className="w-4 h-4" /> Create Subtask
              </button>
            )}
            {canReopen && (
              <button disabled={loading} onClick={() => doAction(() => taskApi.reopen(task.id))}
                className="btn-secondary">
                <Icon name="refresh" className="w-4 h-4" /> Reopen
              </button>
            )}
            {canExtend && (
              <button onClick={() => { setExtendForm({ newDeadline: '', reason: '', note: '' }); setExtendError(''); setShowExtendModal(true) }}
                className="btn-secondary text-amber-700 border-amber-300 hover:bg-amber-50">
                <Icon name="calendar" className="w-4 h-4" /> Extend Deadline
              </button>
            )}
            {canChangeAssignees && (
              <button onClick={openChangeAssignees}
                className="btn-secondary">
                <Icon name="users" className="w-4 h-4" /> Change Assignees
              </button>
            )}
            {canReturn && (
              <button disabled={loading} onClick={() => setShowReturn(true)}
                className="btn-outline-danger">
                <Icon name="sendBack" className="w-4 h-4" /> Return
              </button>
            )}
            {canReassign && (
              <button disabled={loading} onClick={() => setShowReassign(true)}
                className="btn-secondary">
                {task.status === 'PENDING' ? <><Icon name="user" className="w-4 h-4" /> Assign</> : <><Icon name="swap" className="w-4 h-4" /> Reassign</>}
              </button>
            )}
          </div>
        </div>

        {/* ── Tabs ─────────────────────────────────────────────────────── */}
        <div className="sticky top-0 z-10 flex-shrink-0 flex gap-1 border-b border-tw-border px-3 sm:px-5 overflow-x-auto bg-tw-surface">
          {(['details', 'updates', 'subtasks', 'history'] as TabKey[]).map(t => (
            <button key={t} onClick={() => setTab(t)}
              className={`py-3 px-3 text-sm font-medium border-b-2 -mb-px transition-colors capitalize whitespace-nowrap
                ${tab === t ? 'border-tw-primary text-tw-primary-text' : 'border-transparent text-tw-text-secondary hover:text-tw-text'}`}>
              {t}
              {t === 'subtasks' && task._count?.subtasks ? ` (${task._count.subtasks})` : ''}
              {t === 'updates' && progressLogs.length > 0 ? ` (${progressLogs.length})` : ''}
            </button>
          ))}
        </div>

        {/* ── Tab content ──────────────────────────────────────────────── */}
        <div className="p-4 sm:p-6">

          {/* DETAILS */}
          {tab === 'details' && (
            <div className="space-y-5">
              {editMode ? (
                <div className="space-y-3 panel-muted p-4">
                  <div>
                    <label className="label">Description</label>
                    <textarea className="input resize-none w-full" rows={4}
                      placeholder="Task description…"
                      value={editForm.description} onChange={e => setEditForm(f => ({ ...f, description: e.target.value }))} />
                  </div>
                  <div>
                    <label className="label">Deadline</label>
                    <DatePicker value={editForm.deadline} onChange={val => setEditForm(f => ({ ...f, deadline: val }))} />
                  </div>
                  <div className="flex gap-2 justify-end pt-1">
                    <button onClick={() => setEditMode(false)} className="btn-secondary text-sm">Cancel</button>
                    <button disabled={!editForm.title.trim() || loading} onClick={handleSaveEdit} className="btn-primary text-sm disabled:opacity-50">
                      {loading ? 'Saving…' : <><Icon name="check" className="w-4 h-4" /> Save Changes</>}
                    </button>
                  </div>
                </div>
              ) : task.description ? (
                <div>
                  <div className="section-label mb-2">Description</div>
                  <p className="text-sm text-tw-text leading-relaxed whitespace-pre-wrap">{task.description}</p>
                </div>
              ) : (
                <p className="text-sm text-tw-text-secondary italic">No description provided.</p>
              )}

              {/* Assigned to */}
              {task.assignments?.length > 0 && (
                <div>
                  <div className="section-label mb-2">Assigned To</div>
                  <div className="space-y-1.5">
                    {task.assignments.map(a => (
                      <div key={a.id} className="flex items-center gap-2">
                        <div className="w-7 h-7 rounded-full bg-tw-primary flex items-center justify-center text-white text-xs font-bold">
                          {(a.personnel?.name || a.department?.name || '?').charAt(0)}
                        </div>
                        <span className="text-sm text-tw-text font-medium">{a.personnel?.name || a.department?.name}</span>
                        <span className="text-xs text-tw-text-secondary">{a.personnel ? 'Person' : 'Department'}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Ownership */}
              {task.actedById && (
                <div className="bg-blue-50 border border-blue-100 rounded-xl px-4 py-3">
                  <div className="text-xs font-semibold text-tw-primary-text mb-0.5">Accepted by</div>
                  <p className="text-sm text-tw-text">
                    {task.actedByName || (task.actedByType === 'director' ? 'Director' : 'Personnel')}
                  </p>
                </div>
              )}

              {/* Deadline */}
              {task.deadline && (
                <div>
                  <div className="text-xs font-semibold text-tw-text-secondary uppercase tracking-wide mb-1">Deadline</div>
                  <span className={`text-sm font-medium ${isOverdue ? 'text-tw-danger' : 'text-tw-text'}`}>
                    {new Date(task.deadline).toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}
                    {isOverdue && ' — OVERDUE'}
                  </span>
                </div>
              )}

              {/* Return reason */}
              {(task.returnReason || task.cancelReason) && (
                <div className="rounded-xl p-3 bg-red-50 border border-red-200">
                  <div className="text-xs font-semibold mb-1 text-tw-danger">
                    {task.status === 'RETURNED' ? 'Returned reason' : 'Rejection reason'}
                  </div>
                  <p className="text-sm text-tw-text">{task.returnReason || task.cancelReason}</p>
                </div>
              )}

              {/* Subtask progress summary */}
              {(task._count?.subtasks ?? 0) > 0 && (
                <div className="panel-muted px-4 py-3">
                  <div className="text-xs font-semibold text-tw-text-secondary uppercase tracking-wide mb-1">Subtasks</div>
                  <button onClick={() => setTab('subtasks')} className="text-sm text-tw-primary-text hover:underline inline-flex items-center gap-1">
                    View {task._count!.subtasks} subtask{task._count!.subtasks !== 1 ? 's' : ''} <Icon name="arrowRight" className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

              {/* Dept-pending notice */}
              {canAccept && !canSelfAssign && (
                <div className="bg-amber-50 border border-amber-200 rounded-xl px-4 py-3">
                  <p className="text-sm text-amber-800 font-medium">
                    This task is assigned to your department. Accept it to take personal ownership and start working.
                  </p>
                </div>
              )}
            </div>
          )}

          {/* UPDATES */}
          {tab === 'updates' && (
            <div className="space-y-4">
              {/* Add update row */}
              {isMyTask && !['APPROVED', 'CANCELLED'].includes(task.status) && (
                <ProgressUpdateSheet
                  value={progressNote}
                  onChange={setProgressNote}
                  onSubmit={handleAddProgressLog}
                  loading={progressLoading}
                  placeholder="What did you work on today?"
                  label="Progress Update"
                />
              )}

              {/* Progress log table */}
              {progressLogs.length === 0 ? (
                <div className="text-center py-10 text-tw-text-secondary text-sm">
                  No updates logged yet.
                </div>
              ) : (
                <div className="border border-tw-border rounded-xl overflow-hidden">
                  <table className="table-modern">
                    <thead>
                      <tr>
                        <th className="px-4 py-2.5 text-left text-[11px] font-semibold text-tw-text-secondary uppercase tracking-[0.08em] w-24">Date</th>
                        <th className="px-4 py-2.5 text-left text-[11px] font-semibold text-tw-text-secondary uppercase tracking-[0.08em] w-20">Time</th>
                        <th className="px-4 py-2.5 text-left text-[11px] font-semibold text-tw-text-secondary uppercase tracking-[0.08em]">Update</th>
                        <th className="px-4 py-2.5 text-left text-[11px] font-semibold text-tw-text-secondary uppercase tracking-[0.08em] w-28">By</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-tw-border">
                      {progressLogs.map(log => {
                        const d = new Date(log.logDate)
                        return (
                          <tr key={log.id} className="hover:bg-tw-hover transition-colors">
                            <td className="px-4 py-3 text-xs text-tw-text-secondary whitespace-nowrap">
                              {d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}
                            </td>
                            <td className="px-4 py-3 text-xs text-tw-text-secondary whitespace-nowrap">
                              {d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' })}
                            </td>
                            <td className="px-4 py-3 text-sm text-tw-text leading-relaxed whitespace-pre-wrap">{log.note}</td>
                            <td className="px-4 py-3 text-xs text-tw-text-secondary whitespace-nowrap">{log.authorName}</td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
              )}

              {/* Complete button at bottom of progress tab */}
              {canSubmit && (
                <div className="pt-2 border-t border-tw-border">
                  <button
                    disabled={loading}
                    onClick={handleSubmitAttempt}
                    className="btn-success w-full py-2.5">
                    <Icon name="check" className="w-4 h-4" /> Mark as Complete
                  </button>
                </div>
              )}
            </div>
          )}

          {/* SUBTASKS */}
          {tab === 'subtasks' && (
            <div>
              {canSubtask && (
                <button onClick={() => { setShowSubtask(true); setActionError('') }}
                  className="mb-4 btn-secondary">
                  <Icon name="plus" className="w-4 h-4" /> Create Subtask
                </button>
              )}
              {subtasks.length === 0 ? (
                <div className="text-center py-10 text-tw-text-secondary text-sm">
                  {canSubtask ? 'No subtasks yet. Create one above.' : 'No subtasks.'}
                </div>
              ) : (
                <div className="space-y-2">
                  {subtasks.map(s => {
                    const assigneeName = s.assignments?.[0]?.personnel?.name || s.assignments?.[0]?.department?.name || '—'
                    const clickable = !!onSubtaskOpen
                    return (
                      <div key={s.id}
                        className={`card p-3 ${clickable ? 'cursor-pointer card-hover' : ''}`}
                        onClick={clickable ? () => onSubtaskOpen!(s) : undefined}>
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex-1 min-w-0">
                            <div className="text-sm font-medium text-tw-text">{s.title}</div>
                            {s.description && <div className="text-xs text-tw-text-secondary mt-0.5 truncate">{s.description}</div>}
                          </div>
                          <div className="flex items-center gap-2 flex-shrink-0">
                            <span className={`badge ${statusColors[s.status]} text-xs`}>{displayStatus(s.status)}</span>
                            {clickable && <Icon name="chevronRight" className="w-4 h-4 text-tw-text-muted" />}
                          </div>
                        </div>
                        <div className="flex items-center gap-3 mt-2 flex-wrap">
                          <span className={`badge ${priorityColors[s.priority]} text-xs`}>{s.priority}</span>
                          <span className="text-xs text-tw-text-secondary inline-flex items-center gap-1"><Icon name="arrowRight" className="w-3 h-3" /> {assigneeName}</span>
                          {s.deadline && (
                            <span className="text-xs text-tw-text-secondary inline-flex items-center gap-1">
                              <Icon name="calendar" className="w-3 h-3" /> {new Date(s.deadline).toLocaleDateString()}
                            </span>
                          )}
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
          )}

          {/* HISTORY */}
          {tab === 'history' && (() => {
            type TimelineEntry =
              | { kind: 'audit'; entry: AuditLog }
              | { kind: 'extension'; entry: DeadlineExtension }
            const combined: TimelineEntry[] = [
              ...history.map(e => ({ kind: 'audit' as const, entry: e })),
              ...deadlineExtensions.map(e => ({ kind: 'extension' as const, entry: e })),
            ].sort((a, b) => new Date(a.entry.createdAt).getTime() - new Date(b.entry.createdAt).getTime())

            return (
              <div className="space-y-0">
                {combined.length === 0 && (
                  <div className="text-center py-10 text-tw-text-secondary text-sm">No history yet.</div>
                )}
                {combined.map(item => {
                  if (item.kind === 'extension') {
                    const ext = item.entry as DeadlineExtension
                    return (
                      <div key={`ext-${ext.id}`} className="flex items-start gap-3 py-3 border-b border-tw-border last:border-0">
                        <div className="w-2 h-2 rounded-full mt-1.5 flex-shrink-0 bg-amber-500" />
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-xs font-semibold text-tw-text">Deadline extended</span>
                            <span className="text-xs text-amber-700 font-medium">{ext.extendedByName}</span>
                          </div>
                          <div className="text-xs text-tw-text-secondary mt-0.5">
                            {new Date(ext.oldDeadline).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}
                            <Icon name="arrowRight" className="inline w-3 h-3 mx-1" />
                            {new Date(ext.newDeadline).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}
                          </div>
                          <div className="text-xs text-tw-text-secondary mt-0.5 italic">Reason: "{ext.reason}"</div>
                          {ext.note && <div className="text-xs text-tw-text-secondary mt-0.5">Note: {ext.note}</div>}
                          <div className="text-xs text-tw-text-secondary mt-0.5">{new Date(ext.createdAt).toLocaleString()}</div>
                        </div>
                      </div>
                    )
                  }
                  const log = item.entry as AuditLog
                  return (
                    <div key={`log-${log.id}`} className="flex items-start gap-3 py-3 border-b border-tw-border last:border-0">
                      <div className={`w-2 h-2 rounded-full mt-1.5 flex-shrink-0 ${
                        log.event.includes('APPROVED') ? 'bg-tw-success' :
                        log.event.includes('REJECTED') || log.event.includes('CANCELLED') ? 'bg-tw-danger' :
                        'bg-tw-primary'
                      }`} />
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-xs font-semibold text-tw-text">
                            {eventLabels[log.event] || log.event.replace(/_/g, ' ')}
                          </span>
                          <span className="text-xs text-tw-primary font-medium">
                            {log.actorName || log.actorType}
                          </span>
                        </div>
                        {log.event === 'ASSIGNEES_CHANGED' && (() => {
                          const added   = Array.isArray(log.payload?.added)   ? (log.payload!.added   as unknown as string[]) : []
                          const removed = Array.isArray(log.payload?.removed) ? (log.payload!.removed as unknown as string[]) : []
                          return (
                            <div className="text-xs text-tw-text-secondary mt-0.5 space-y-0.5">
                              {added.length   > 0 && <div>+ Added: {added.join(', ')}</div>}
                              {removed.length > 0 && <div>− Removed: {removed.join(', ')}</div>}
                              {log.payload?.reason && <div className="italic">Reason: "{log.payload.reason}"</div>}
                            </div>
                          )
                        })()}
                        {log.event !== 'ASSIGNEES_CHANGED' && log.payload?.reason && (
                          <div className="text-xs text-tw-text-secondary mt-0.5 italic">"{log.payload.reason}"</div>
                        )}
                        <div className="text-xs text-tw-text-secondary mt-0.5">{new Date(log.createdAt).toLocaleString()}</div>
                      </div>
                    </div>
                  )
                })}
              </div>
            )
          })()}
        </div>
      </div>

      {/* ── Extend Deadline modal ───────────────────────────────────────── */}
      {showExtendModal && (
        <div className="fixed inset-0 flex items-center justify-center z-[60] p-4 bg-[#0b1220]/50 backdrop-blur-[3px] animate-fade-in">
          <OverlayBack onBack={() => { setShowExtendModal(false); setExtendForm({ newDeadline: '', reason: '', note: '' }); setExtendError('') }} />
          <div className="modal-panel w-full max-w-sm">
            <div className="px-5 py-4 border-b border-tw-border">
              <h3 className="font-semibold text-tw-text">Extend Deadline</h3>
              <p className="text-xs text-tw-text-secondary mt-0.5">
                Current deadline: <span className="font-medium text-tw-danger">
                  {task.deadline ? new Date(task.deadline).toLocaleDateString('en-US', { weekday: 'short', year: 'numeric', month: 'short', day: 'numeric' }) : '—'}
                </span>
              </p>
            </div>
            <div className="px-5 py-4 space-y-3">
              <div>
                <label className="label">New Deadline <span className="text-tw-danger">*</span></label>
                <DatePicker
                  value={extendForm.newDeadline}
                  onChange={val => setExtendForm(f => ({ ...f, newDeadline: val }))}
                />
              </div>
              <div>
                <label className="label">Reason <span className="text-tw-danger">*</span></label>
                <textarea className="input resize-none" rows={2} autoFocus
                  placeholder="Why is the deadline being extended?"
                  value={extendForm.reason}
                  onChange={e => setExtendForm(f => ({ ...f, reason: e.target.value }))} />
              </div>
              <div>
                <label className="label">Note <span className="text-tw-text-secondary font-normal">(optional)</span></label>
                <textarea className="input resize-none" rows={2}
                  placeholder="Additional context for records…"
                  value={extendForm.note}
                  onChange={e => setExtendForm(f => ({ ...f, note: e.target.value }))} />
              </div>
              {extendError && (
                <div className="alert-error text-xs">{extendError}</div>
              )}
              <div className="flex gap-2 justify-end pt-1">
                <button onClick={() => { setShowExtendModal(false); setExtendForm({ newDeadline: '', reason: '', note: '' }); setExtendError('') }} className="btn-secondary">
                  Cancel
                </button>
                <button
                  disabled={!extendForm.newDeadline || !extendForm.reason.trim() || extendSaving}
                  onClick={handleExtendDeadline}
                  className="btn text-white bg-gradient-to-b from-amber-400 to-amber-500 shadow-[0_4px_14px_-4px_rgba(245,158,11,0.7)] hover:brightness-105">
                  {extendSaving ? 'Saving…' : 'Extend Deadline'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ── Return modal ────────────────────────────────────────────────── */}
      {showReturn && (
        <div className="fixed inset-0 flex items-center justify-center z-[60] p-4 bg-[#0b1220]/50 backdrop-blur-[3px] animate-fade-in">
          <OverlayBack onBack={() => { setShowReturn(false); setReturnReason('') }} />
          <div className="modal-panel w-full max-w-sm">
            <div className="px-5 py-4 border-b border-tw-border">
              <h3 className="font-semibold text-tw-text">Return Task</h3>
              <p className="text-xs text-tw-text-secondary mt-0.5">This task will be returned to the assigning authority with your reason.</p>
            </div>
            <div className="px-5 py-4 space-y-3">
              <textarea className="input resize-none" rows={3}
                placeholder="Reason for returning (e.g. outside my scope, missing information…)"
                value={returnReason} onChange={e => setReturnReason(e.target.value)} autoFocus />
              <div className="flex gap-2 justify-end">
                <button onClick={() => { setShowReturn(false); setReturnReason('') }} className="btn-secondary">Cancel</button>
                <button disabled={!returnReason.trim() || loading} onClick={handleReturn}
                  className="btn-danger">
                  Return Task
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ── Reassign modal ──────────────────────────────────────────────── */}
      {showReassign && (
        <div className="fixed inset-0 flex items-center justify-center z-[60] p-4 bg-[#0b1220]/50 backdrop-blur-[3px] animate-fade-in">
          <OverlayBack onBack={() => { setShowReassign(false); setReassignTarget(''); setReassignReason('') }} />
          <div className="modal-panel w-full max-w-sm">
            <div className="px-5 py-4 border-b border-tw-border">
              <h3 className="font-semibold text-tw-text">{task.status === 'PENDING' ? 'Assign Task' : 'Reassign Task'}</h3>
              <p className="text-xs text-tw-text-secondary mt-0.5">{task.status === 'PENDING' ? 'Choose a person to assign this task to.' : 'Transfer ownership to another team member. A reason is required.'}</p>
            </div>
            <div className="px-5 py-4 space-y-3">
              <Select value={reassignTarget} onChange={setReassignTarget}
                placeholder="Select person…"
                options={otherPersonnel.map(p => ({ value: p.id, label: p.name }))} />
              <textarea className="input resize-none" rows={2}
                placeholder={task.status === 'PENDING' ? 'Note (optional)…' : 'Reason for reassigning…'}
                value={reassignReason} onChange={e => setReassignReason(e.target.value)} />
              <div className="flex gap-2 justify-end">
                <button onClick={() => { setShowReassign(false); setReassignTarget(''); setReassignReason('') }} className="btn-secondary">Cancel</button>
                <button disabled={!reassignTarget || (task.status !== 'PENDING' && !reassignReason.trim()) || loading} onClick={handleReassign}
                  className="btn-primary disabled:opacity-50">
                  Reassign
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ── Submit / Mark Complete confirm ──────────────────────────────── */}
      {showSubmitConfirm && (
        <div className="fixed inset-0 flex items-center justify-center z-[60] p-4 bg-[#0b1220]/50 backdrop-blur-[3px] animate-fade-in">
          <BackLayer onBack={() => setShowSubmitConfirm(false)} />
          <div className="modal-panel w-full max-w-sm">
            <div className="px-5 py-4 border-b border-tw-border">
              <h3 className="font-semibold text-tw-text inline-flex items-center gap-2"><span className="icon-tile tile-amber w-8 h-8 rounded-lg"><Icon name="alert" className="w-4 h-4" /></span> Incomplete Subtasks</h3>
            </div>
            <div className="px-5 py-4 space-y-3">
              <p className="text-sm text-tw-text">The following subtasks are not yet approved:</p>
              <ul className="space-y-1">
                {blockingList.map(s => (
                  <li key={s.id} className="text-xs text-tw-text-secondary flex items-center gap-2">
                    <span className="w-2 h-2 rounded-full bg-tw-warning flex-shrink-0" />
                    {s.title} — <span className="text-tw-warning font-medium">{displayStatus(s.status)}</span>
                  </li>
                ))}
              </ul>
              <p className="text-xs text-tw-text-secondary">All subtasks must be completed (submitted or approved) before marking this task complete.</p>
              <div className="flex gap-2 justify-end">
                <button onClick={() => setShowSubmitConfirm(false)} className="btn-secondary">Go Back</button>
                <button disabled={loading} onClick={() => { setShowSubmitConfirm(false); doAction(() => taskApi.submit(task.id)) }}
                  className="btn-primary disabled:opacity-50">
                  Submit Anyway
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ── Supervisor selection modal ───────────────────────────────────── */}
      {showSupervisorModal && (
        <div className="fixed inset-0 flex items-center justify-center z-[70] p-4 bg-[#0b1220]/50 backdrop-blur-[3px] animate-fade-in">
          <BackLayer onBack={() => setShowSupervisorModal(false)} />
          <div className="modal-panel w-full max-w-sm">
            <div className="px-5 py-4 border-b border-tw-border">
              <h3 className="font-bold text-tw-text text-base">Select Your Supervisor</h3>
              <p className="text-xs text-tw-text-secondary mt-1">
                To route this task for approval, you must select your supervising officer.
                {supervisorType === 'directors'
                  ? ' Choose the director who oversees your work.'
                  : ' Choose the person one level above you in the hierarchy.'}
              </p>
            </div>
            <div className="px-5 py-4 space-y-4">
              <div>
                <label className="label mb-2">
                  {supervisorType === 'directors' ? 'Director' : 'Supervising Officer'}
                </label>
                {supervisorOptions.length === 0 ? (
                  <p className="text-sm text-tw-text-secondary italic">No personnel found in the level above you. Contact your director to set up the hierarchy.</p>
                ) : (
                  <div className="space-y-2 max-h-48 overflow-y-auto">
                    {supervisorOptions.map(opt => (
                      <label key={opt.id}
                        className={`flex items-center gap-3 p-3 rounded-lg border cursor-pointer transition-colors
                          ${selectedSupervisor === opt.id
                            ? 'border-tw-primary/50 bg-tw-primary/[0.07]'
                            : 'border-tw-border hover:border-tw-primary/50 hover:bg-tw-hover'}`}>
                        <input type="radio" name="supervisor" value={opt.id}
                          checked={selectedSupervisor === opt.id}
                          onChange={() => setSelectedSupervisor(opt.id)}
                          className="accent-tw-primary" />
                        <div className="min-w-0">
                          <div className="text-sm font-semibold text-tw-text">{opt.name}</div>
                          {opt.department && (
                            <div className="text-xs text-tw-text-secondary">{opt.department.name}</div>
                          )}
                        </div>
                      </label>
                    ))}
                  </div>
                )}
              </div>
              {supervisorError && (
                <div className="alert-error text-xs">{supervisorError}</div>
              )}
              <div className="flex gap-2 justify-end pt-1">
                <button onClick={() => setShowSupervisorModal(false)} className="btn-secondary text-sm">
                  Skip for now
                </button>
                <button
                  disabled={!selectedSupervisor || supervisorSaving || supervisorOptions.length === 0}
                  onClick={handleSaveSupervisor}
                  className="btn-primary text-sm disabled:opacity-50">
                  {supervisorSaving ? 'Saving…' : 'Confirm Supervisor'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ── Change Assignees modal ──────────────────────────────────────── */}
      {showChangeAssignees && (() => {
        const currentAssignees = task.assignments?.filter(a => a.personnelId) ?? []
        const currentIds = new Set(currentAssignees.map(a => a.personnelId!))
        // Personnel not currently assigned and not already queued to add
        const available = personnel.filter(p => !currentIds.has(p.id) && !caAdded.includes(p.id))
        // Effective assignee list after pending changes
        const effectiveAssignees = [
          ...currentAssignees.filter(a => !caRemoved.includes(a.personnelId!)),
          ...caAdded.map(id => ({ personnelId: id, personnel: personnel.find(p => p.id === id) }))
        ]
        return (
          <div className="fixed inset-0 flex items-center justify-center z-[60] p-4 bg-[#0b1220]/50 backdrop-blur-[3px] animate-fade-in">
            <OverlayBack onBack={() => setShowChangeAssignees(false)} />
            <div className="modal-panel w-full max-w-md">
              <div className="px-5 py-4 border-b border-tw-border">
                <h3 className="font-semibold text-tw-text">Change Assignees</h3>
                <p className="text-xs text-tw-text-secondary mt-0.5">Add or remove people assigned to this task. Removing someone will cancel their subtasks.</p>
              </div>
              <div className="px-5 py-4 space-y-4 max-h-[70vh] overflow-y-auto">

                {/* Subtask warning */}
                {caSubtaskWarning.length > 0 && (
                  <div className="bg-amber-50 border border-amber-200 rounded-xl px-3 py-2.5 text-xs">
                    <div className="font-semibold text-amber-800 mb-1 inline-flex items-center gap-1.5"><Icon name="alert" className="w-3.5 h-3.5" /> Subtask Warning</div>
                    {caSubtaskWarning.map(w => (
                      <div key={w.personnelId} className="text-amber-700">
                        {w.name} has {w.count} active subtask{w.count !== 1 ? 's' : ''} — removing them will cancel {w.count !== 1 ? 'those subtasks' : 'that subtask'} permanently.
                      </div>
                    ))}
                  </div>
                )}

                {/* Current + pending assignees */}
                <div>
                  <div className="section-label mb-2">Current Assignees</div>
                  {effectiveAssignees.length === 0 ? (
                    <p className="text-xs text-tw-text-secondary italic">No assignees after changes.</p>
                  ) : (
                    <div className="space-y-1.5">
                      {effectiveAssignees.map(a => {
                        const pid = a.personnelId!
                        const name = a.personnel?.name ?? pid
                        const isNew = caAdded.includes(pid)
                        return (
                          <div key={pid} className={`flex items-center justify-between gap-2 px-3 py-2 rounded-lg border ${isNew ? 'border-emerald-300 bg-emerald-50' : 'border-tw-border bg-tw-surface-2'}`}>
                            <div className="flex items-center gap-2">
                              <div className="w-6 h-6 rounded-full bg-tw-primary flex items-center justify-center text-white text-xs font-bold flex-shrink-0">
                                {name.charAt(0)}
                              </div>
                              <span className="text-sm text-tw-text font-medium">{name}</span>
                              {isNew && <span className="text-xs text-green-600 font-medium">+ Adding</span>}
                            </div>
                            <button
                              onClick={() => {
                                if (isNew) {
                                  setCaAdded(prev => prev.filter(id => id !== pid))
                                } else {
                                  setCaRemoved(prev => [...prev, pid])
                                }
                              }}
                              className="text-xs font-medium text-tw-danger hover:bg-tw-danger-light px-2 py-1 rounded-lg transition-colors">
                              Remove
                            </button>
                          </div>
                        )
                      })}
                    </div>
                  )}
                </div>

                {/* Add new assignees */}
                {available.length > 0 && (
                  <div>
                    <div className="section-label mb-2">Add People</div>
                    <div className="space-y-1 max-h-40 overflow-y-auto">
                      {available.map(p => (
                        <button key={p.id}
                          onClick={() => setCaAdded(prev => [...prev, p.id])}
                          className="w-full flex items-center gap-2 px-3 py-2 rounded-lg border border-tw-border hover:border-tw-primary hover:bg-tw-primary/[0.05] transition-colors text-left">
                          <div className="w-6 h-6 rounded-full bg-tw-primary/15 flex items-center justify-center text-tw-primary-text text-xs font-bold flex-shrink-0">
                            {p.name.charAt(0)}
                          </div>
                          <span className="text-sm text-tw-text">{p.name}</span>
                          <span className="ml-auto text-xs text-tw-primary-text font-medium inline-flex items-center gap-0.5"><Icon name="plus" className="w-3 h-3" /> Add</span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {/* Reason */}
                <div>
                  <label className="label">
                    Reason <span className="text-tw-danger">*</span>
                  </label>
                  <textarea className="input resize-none" rows={2}
                    placeholder="Why are assignees being changed?"
                    value={caReason}
                    onChange={e => setCaReason(e.target.value)} />
                </div>

                {caError && (
                  <div className="alert-error text-xs">{caError}</div>
                )}

                <div className="flex gap-2 justify-end pt-1">
                  <button onClick={() => setShowChangeAssignees(false)} className="btn-secondary">Cancel</button>
                  <button
                    disabled={caSaving || (caAdded.length === 0 && caRemoved.length === 0) || !caReason.trim()}
                    onClick={handleChangeAssignees}
                    className="btn-primary disabled:opacity-50">
                    {caSaving ? 'Saving…' : 'Save Changes'}
                  </button>
                </div>
              </div>
            </div>
          </div>
        )
      })()}

      {/* ── Create subtask modal ─────────────────────────────────────────── */}
      {showSubtask && (
        <div className="fixed inset-0 flex items-center justify-center z-[60] p-4 bg-[#0b1220]/50 backdrop-blur-[3px] animate-fade-in">
          <OverlayBack onBack={() => { setShowSubtask(false); setActionError('') }} />
          <div className="modal-panel w-full max-w-md">
            <div className="px-5 py-4 border-b border-tw-border">
              <h3 className="font-semibold text-tw-text">Create Subtask</h3>
              <p className="text-xs text-tw-text-secondary mt-0.5">Under: {task.title}</p>
            </div>
            <div className="px-5 py-4 space-y-3">
              <input className="input" placeholder="Subtask title *" autoFocus
                value={subtaskForm.title} onChange={e => setSubtaskForm(f => ({ ...f, title: e.target.value }))} />
              <textarea className="input resize-none" rows={2} placeholder="Description (optional)…"
                value={subtaskForm.description} onChange={e => setSubtaskForm(f => ({ ...f, description: e.target.value }))} />
              <div>
                <label className="label">Assign to *</label>
                <Select
                  value={subtaskForm.assignTo}
                  onChange={val => setSubtaskForm(f => ({ ...f, assignTo: val }))}
                  placeholder="Select a person…"
                  options={personnel.map(p => ({ value: p.id, label: p.name }))}
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="label">Priority</label>
                  <Select value={subtaskForm.priority} onChange={val => setSubtaskForm(f => ({ ...f, priority: val }))}
                    options={[
                      { value: 'LOW', label: 'Low' }, { value: 'MEDIUM', label: 'Medium' },
                      { value: 'HIGH', label: 'High' }, { value: 'CRITICAL', label: 'Critical' },
                    ]} />
                </div>
                <div>
                  <label className="label">
                    Deadline
                    {task.deadline && (
                      <span className="ml-1 font-normal text-tw-text-secondary">
                        (max {new Date(task.deadline).toLocaleDateString()})
                      </span>
                    )}
                  </label>
                  <DatePicker value={subtaskForm.deadline} onChange={val => setSubtaskForm(f => ({ ...f, deadline: val }))} />
                </div>
              </div>
              {actionError && (
                <div className="alert-error text-xs">{actionError}</div>
              )}
              <div className="flex gap-2 justify-end pt-1">
                <button onClick={() => { setShowSubtask(false); setActionError('') }} className="btn-secondary">Cancel</button>
                <button onClick={handleCreateSubtask} disabled={loading || !subtaskForm.title.trim() || !subtaskForm.assignTo} className="btn-primary disabled:opacity-50">
                  {loading ? 'Creating…' : 'Create & Assign'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
