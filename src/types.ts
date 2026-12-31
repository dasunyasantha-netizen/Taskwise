// ─── Auth ───────────────────────────────────────────────────────────────────

export type ActorType = 'director' | 'personnel'

export interface ImpersonationInfo {
  sessionId: string
  adminId: string
  adminName: string
  startedAt: string
  expiresAt: string
  reason: string
}

export interface CompanyPlan {
  plan: 'trial' | 'free' | 'subscribed'
  trialEndsAt?: string | null
  seatsUsed?: number
  freeSeats?: number
}

export interface AuthUser {
  companyPlan?: CompanyPlan | null
  /** The owner's company in the Accountants app, when TaskWise is linked to it. */
  accountsCompanyId?: string
  roleBasedIdentity?: boolean
  isLetterAssigner?: boolean
  roleId?: string
  personnelRoleId?: string
  actorId: string
  actorType: ActorType
  workspaceId: string
  name: string
  syswiseUserId?: number
  holderName?: string   // named holder of a shared Chairman role
  phone?: string
  email?: string
  nic?: string
  avatarUrl?: string
  preferredLanguage?: 'en' | 'si' | 'ta'
  layerNumber?: number
  departmentId?: string
  companyName?: string
  companyLogo?: string
  mustChangePassword?: boolean
  isChairman?: boolean
  isSyswiseAdmin?: boolean
  isCompanyAdmin?: boolean
  loginId?: string
  companyId?: string
  companyPrefix?: string
  features?: string[]
  ysoRole?: 'YSO' | 'AD' | null
  impersonation?: ImpersonationInfo
}

// â”€â”€â”€ Fairfirst Insurance Management â”€â”€â”€

export type InsuranceType = 'MOTOR' | 'FIRE' | 'CASUALTY' | 'MARINE' | 'TRAVEL'
export type QuotationStatus = 'ACTIVE' | 'CONVERTED' | 'EXPIRED' | 'RENEWED'
export type PolicyStatus = 'ACTIVE' | 'CANCELLED' | 'EXPIRED' | 'RENEWED'
export type InsuranceBusinessType = 'NEW' | 'RENEWAL'

export interface InsuranceSubjectDetails {
  vehicleNumber?: string | null
  vehicleMakeModel?: string | null
  fuelType?: string | null
  vehicleUsage?: string | null
  propertyAddress?: string | null
  propertyType?: string | null
  propertyUsage?: string | null
  riskDescription?: string | null
  businessActivity?: string | null
  cargoDescription?: string | null
  transitFrom?: string | null
  transitTo?: string | null
  conveyance?: string | null
  passportNumber?: string | null
  destination?: string | null
  travelStartDate?: string | null
  travelEndDate?: string | null
}

export interface InsuranceQuotation extends InsuranceSubjectDetails {
  id: string
  workspaceId: string
  quotationNumber: string
  insuranceType: InsuranceType
  customerName: string
  contactNumber: string
  introducer?: string | null
  partner?: string | null
  sumInsured: number
  premium: number
  issueDate: string
  expiresAt: string
  status: QuotationStatus
  notes?: string | null
  createdByName: string
  createdAt: string
  updatedAt: string
  convertedPolicy?: { id: string; policyNumber: string } | null
  renewedFrom?: { id: string; quotationNumber: string } | null
  renewedTo?: Array<{ id: string; quotationNumber: string }>
}

export interface InsurancePolicy extends InsuranceSubjectDetails {
  id: string
  workspaceId: string
  policyNumber: string
  insuranceType: InsuranceType
  customerName: string
  contactNumber: string
  introducer?: string | null
  sumInsured: number
  premium: number
  issueDate: string
  expiryDate: string
  status: PolicyStatus
  cancelledAt?: string | null
  companyPolicyNumber?: string | null
  salesCode?: string | null
  businessType?: InsuranceBusinessType | null
  gwp: number
  paid: boolean
  paymentAmount: number
  remainingAmount: number
  paymentUpdatedAt?: string | null
  notes?: string | null
  createdByName: string
  createdAt: string
  updatedAt: string
  sourceQuotation?: { id: string; quotationNumber: string } | null
  renewedFrom?: { id: string; policyNumber: string } | null
  renewedTo?: Array<{ id: string; policyNumber: string }>
}

export interface InsuranceSummary {
  month: string
  monthLabel: string
  quotationTotals: Record<'ACTIVE' | 'EXPIRED' | 'RENEWED', { count: number; value: number }>
  policyTotals: Record<'written' | 'cancelled' | 'expired', { count: number; value: number }>
  finalPolicyGwp: number
}

export interface IncompleteInsurancePolicy {
  id: string
  policyNumber: string
  customerName: string
  status: PolicyStatus
  companyPolicyNumber?: string | null
  salesCode?: string | null
  businessType?: InsuranceBusinessType | null
  gwp: number
}

// ─── Workspace & Hierarchy ───────────────────────────────────────────────────

export interface Workspace {
  id: string
  name: string
  companyName?: string
  companyLogo?: string
  createdAt: string
}

export interface Layer {
  id: string
  workspaceId: string
  /** 1-3, plus 4 for companies with the four_level_hierarchy feature. */
  number: number
  name: string
  departments: Department[]
}

export interface Department {
  layer?: { number: number; name: string }
  id: string
  layerId: string
  workspaceId: string
  name: string
  /** HEAD_OFFICE | PROVINCIAL on levels 2 and 3; null everywhere else. */
  officeCategory?: string | null
  deletedAt: string | null
  personnel?: Personnel[]
}

export interface Personnel {
  id: string
  workspaceId: string
  departmentId: string
  department?: Department
  phone: string
  email?: string
  nic?: string
  name: string
  avatarUrl?: string
  supervisorId?: string | null
  supervisor?: { id: string; name: string } | null
  deletedAt: string | null
  createdAt: string
}

export interface TaskGroup {
  id: string
  workspaceId: string
  name: string
  description?: string
  members?: TaskGroupMember[]
  groupProjects?: TaskGroupProject[]
  deletedAt: string | null
  createdAt: string
}

export interface TaskGroupMember {
  id: string
  groupId: string
  personnelId: string
  personnel?: Personnel
  createdAt: string
}

export interface TaskGroupProject {
  id: string
  groupId: string
  projectId: string
  project?: Project
  createdAt: string
}

// ─── Project Categories ──────────────────────────────────────────────────────

export interface ProjectCategory {
  id: string
  workspaceId: string
  directorId?: string | null
  name: string
  description?: string
  color: string
  status: 'active' | 'archived'
  isSystem: boolean
  createdAt: string
  updatedAt: string
  projects?: Project[]
}

// ─── Projects ────────────────────────────────────────────────────────────────

export interface Project {
  id: string
  workspaceId: string
  name: string
  description?: string
  color: string
  status: 'active' | 'archived'
  directorId?: string | null
  categoryId?: string
  category?: { id: string; name: string; color: string; status: string }
  _count?: { tasks: number }
  deletedAt: string | null
  createdAt: string
}

// ─── Tasks ───────────────────────────────────────────────────────────────────

export type TaskStatus =
  | 'PENDING'
  | 'ASSIGNED'
  | 'IN_PROGRESS'
  | 'BLOCKED'
  | 'SUBMITTED'
  | 'APPROVED'
  | 'RETURNED'
  | 'REJECTED'
  | 'CANCELLED'

export type TaskPriority = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW'

export interface TaskAssignment {
  id: string
  taskId: string
  departmentId?: string
  department?: Department
  personnelId?: string
  personnel?: Personnel
  assignedAt: string
}

export interface DeadlineExtension {
  id: string
  taskId: string
  workspaceId: string
  oldDeadline: string
  newDeadline: string
  reason: string
  note?: string
  extendedById: string
  extendedByType: ActorType
  extendedByName: string
  pointsDeducted?: number
  penalizedPersonnelId?: string | null
  createdAt: string
}

export interface Task {
  id: string
  workspaceId: string
  projectId: string
  project?: Project
  parentTaskId?: string
  parent?: Task
  subtasks?: Task[]
  title: string
  description?: string
  priority: TaskPriority
  status: TaskStatus
  deadline?: string
  originalDeadline?: string
  deadlineSetById?: string
  deadlineSetByType?: ActorType
  createdByDirectorId?: string
  createdByPersonnelId?: string
  approvalById?: string
  approvalByType?: string
  actedById?: string
  actedByType?: ActorType
  actedByName?: string
  groupTaskId?: string
  groupTask?: Task
  groupTaskInstances?: Task[]
  startedAt?: string
  returnReason?: string
  returnedAt?: string
  cancelledAt?: string
  cancelReason?: string
  deletedAt?: string
  createdAt: string
  updatedAt: string
  assignments: TaskAssignment[]
  _count?: { subtasks: number; comments: number }
}

export interface TaskComment {
  id: string
  taskId: string
  authorPersonnelId?: string
  authorDirectorId?: string
  authorType: ActorType
  authorName?: string
  content: string
  createdAt: string
}

// ─── Progress Logs ───────────────────────────────────────────────────────────

export interface TaskProgressLog {
  id: string
  taskId: string
  workspaceId: string
  authorPersonnelId?: string
  authorDirectorId?: string
  authorType: ActorType
  authorName?: string
  note: string
  logDate: string
  createdAt: string
  editedAt?: string
}

// ─── Notifications ───────────────────────────────────────────────────────────

export type NotificationType =
  | 'letter_update'
  | 'yso_update'
  | 'task_assigned'
  | 'task_returned'
  | 'task_submitted_for_approval'
  | 'task_approved'
  | 'task_rejected'
  | 'task_deadline_warning'
  | 'subtask_created'
  | 'subtask_all_approved'
  | 'comment_added'
  | 'personnel_moved'
  | 'company_request_submitted'

export interface Notification {
  id: string
  type: NotificationType
  title: string
  message: string
  taskId?: string
  payload?: { reference?: string; [key: string]: unknown }
  isRead: boolean
  readAt?: string
  createdAt: string
}

// ─── Audit ───────────────────────────────────────────────────────────────────

export interface AuditLog {
  id: string
  workspaceId: string
  taskId?: string
  event: string
  actorType: ActorType
  actorName?: string
  payload?: { reason?: string; title?: string; action?: string; [key: string]: string | undefined }
  createdAt: string
}

// ─── UI State ────────────────────────────────────────────────────────────────

export type ViewMode =
  | 'login'
  | 'director_dashboard'
  | 'project_board'
  | 'project_list'
  | 'tasks'
  | 'hierarchy_manager'
  | 'approval_queue'
  | 'personnel_queue'
  | 'personnel_approval_queue'
  | 'audit_log'
  | 'overdue'
  | 'recent_updates'
  | 'broadcasts'
  | 'group_tasks'
  | 'reports'
  | 'impersonation'
  | 'user_analytics'
  | 'user_management'
  | 'leaderboard'
  | 'company_requests'
  | 'company_features'
  | 'insurance_management'
  | 'applications'
  | 'letters'
  | 'yso_performance'
  | 'settings'
  | 'profile'

export interface ImpersonationSession {
  id: string
  adminId: string
  targetActorId: string
  targetActorType: string
  targetName: string
  workspaceId: string
  startedAt: string
  expiresAt: string | null
  endedAt: string | null
  endReason: string | null
  reason: string | null
  adminName?: string
  ipAddress: string | null
  userAgent: string | null
}
