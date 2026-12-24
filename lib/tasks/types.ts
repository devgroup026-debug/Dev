// Shared task types/enums for the API routes and the dashboard UI.

export const TASK_STATUSES = ["OPEN", "IN_PROGRESS", "PAUSED", "WAITING", "DONE", "CLOSED", "CANCELLED"] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

export const TASK_PRIORITIES = ["LOW", "NORMAL", "HIGH", "URGENT"] as const;
export type TaskPriority = (typeof TASK_PRIORITIES)[number];
// URGENT task: alert again every N minutes (work hours) until it is done.
export const URGENT_REPEAT_OPTIONS = [
  { mins: 10, label: "10 min" },
  { mins: 30, label: "30 min" },
  { mins: 60, label: "1 hr" },
  { mins: 120, label: "2 hr" },
  { mins: 300, label: "5 hr" },
] as const;
export const URGENT_REPEAT_DEFAULT = 30;
export const isUrgentRepeatMins = (n: unknown): n is number => URGENT_REPEAT_OPTIONS.some((o) => o.mins === n);

export const TASK_CATEGORIES = [
  "ORDER", "DELIVERY", "BILLING", "PAYMENT_FOLLOWUP", "BID",
  "GEM_CATALOGUE", "DOCUMENT", "PURCHASE", "ACCOUNTS", "GENERAL",
] as const;
export type TaskCategory = (typeof TASK_CATEGORIES)[number];

export const WAITING_ON = ["BUYER", "STAFF", "MATERIAL", "PAYMENT", "OTHER"] as const;
export type WaitingOn = (typeof WAITING_ON)[number];

export type TaskRole = "admin" | "manager" | "staff";

/** Statuses in which a task is still live (overdue clock runs). */
/**
 * "Seen / not seen" started on this day. Older tasks never had seenAt, so they are
 * not counted or reminded as "not seen".
 */
export const SEEN_TRACKING_SINCE = "2026-12-19T00:00:00+05:30";

export const ACTIVE_STATUSES: TaskStatus[] = ["OPEN", "IN_PROGRESS", "PAUSED", "WAITING"];

/** Statuses that no longer count as "pending" for the navbar badge: DONE = "Done (verify)",
 *  CLOSED = "Done", CANCELLED = no longer anybody's work. Edit here to change the badge rule. */
export const DONE_STATUSES: TaskStatus[] = ["DONE", "CLOSED", "CANCELLED"];

/** Single source of truth for lifecycle transitions made via the status route.
 *  DONE -> CLOSED/IN_PROGRESS go through verify/reject, CLOSED -> OPEN through reopen. */
export const ALLOWED_TRANSITIONS: Record<TaskStatus, TaskStatus[]> = {
  OPEN: ["IN_PROGRESS", "WAITING", "DONE", "CANCELLED"],
  IN_PROGRESS: ["PAUSED", "WAITING", "DONE", "CANCELLED"],
  PAUSED: ["IN_PROGRESS", "WAITING", "DONE", "CANCELLED"], // pause needs a reason; IN_PROGRESS = Resume
  WAITING: ["IN_PROGRESS", "DONE", "CANCELLED"],
  DONE: ["CLOSED", "IN_PROGRESS"],
  CLOSED: ["OPEN"],
  CANCELLED: [],
};

export interface ChecklistItemDTO {
  _id?: string;
  text: string;
  done: boolean;
  doneBy?: string;
  doneAt?: string;
}

export interface TaskDTO {
  _id: string;
  taskNo: string;
  title: string;
  description: string;
  category: TaskCategory;
  priority: TaskPriority;
  status: TaskStatus;
  firm: string;
  links: {
    sellerOrderId?: string; gemOrderNo?: string; bidId?: string; bidNo?: string;
    billId?: string; billNo?: string; buyerName?: string; buyerPhone?: string;
    sheetId?: string; sheetName?: string;
    gemClarId?: string;
  };
  assignedBy: string;
  assignee: string;
  watchers: string[];
  /** Missing / null = no due date (quick-added task). */
  dueAt?: string | null;
  startedAt?: string;
  completedAt?: string;
  closedAt?: string;
  closedBy?: string;
  requiresVerification: boolean;
  waitingOn: WaitingOn | null;
  nextFollowUpAt?: string;
  followUpCount: number;
  checklist: ChecklistItemDTO[];
  /** Shared list (task_lists _id); null = the user's own "Tasks". */
  listId?: string | null;
  /** Usernames who starred it (Important). */
  starredBy?: string[];
  /** "username|YYYY-MM-DD" entries = in that user's My Day. */
  myDay?: string[];
  /** When the assignee first opened / acknowledged it. Missing = not seen yet. */
  seenAt?: string | null;
  /** Actual working periods. The last one has no `end` while IN_PROGRESS. */
  workSessions?: WorkSessionDTO[];
  /** Sum of closed sessions (pauses + waiting excluded). */
  totalWorkSeconds?: number;
  urgentRepeatMins?: number;
  /** "RECURRING" = generated from a fixed-task template; anything else = assigned. */
  source?: string;
  recurrence?: { enabled?: boolean; rule?: "DAILY" | "WEEKLY" | "MONTHLY" | "YEARLY" | null; templateId?: string; occurrenceDate?: string };
  createdAt: string;
  updatedAt: string;
}

export interface TaskActivityDTO {
  _id: string;
  taskId: string;
  by: string | null;
  type: string;
  from?: any;
  to?: any;
  text: string;
  createdAt: string;
}

export interface TaskUserDTO {
  username: string;
  role: TaskRole;
  managerUsername: string | null;
  openCount: number;
  /** Whether the acting user may assign tasks to this person. */
  assignable: boolean;
}

export interface TaskSummaryDTO {
  open: number;
  dueToday: number;
  overdue: number;
  waiting: number;
  followUpsToday: number;
  toVerify: number;
  paused: number;
  notSeen: number;
}

export interface WorkSessionDTO {
  start: string;
  end?: string;
  /** Why the session ended (pause reason / "Waiting: BUYER" / ...). Empty for Done. */
  pauseReason?: string;
}

export interface TaskTemplateDTO {
  _id: string;
  title: string;
  description: string;
  category: TaskCategory;
  priority: TaskPriority;
  checklist: string[];
  assignees: string[];
  /** Shared list the generated tasks go into (null = "Tasks"). */
  listId: string | null;
  dueTime: string;
  requiresVerification: boolean;
  recurrence: import("./recurrence").TemplateRecurrence;
  active: boolean;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  /** May the current user edit/delete it. */
  editable: boolean;
}

export type TaskStatKey = "open" | "dueToday" | "overdue" | "waiting" | "followUpsToday" | "toVerify" | "paused" | "notSeen";

/* ------------------------------------------------- To Do style lists / views */

/** Smart lists in the left menu (Microsoft To Do style). */
export const SMART_VIEWS = ["myday", "important", "planned", "mine", "completed", "assigned", "inbox"] as const;
export type SmartView = (typeof SMART_VIEWS)[number];

export interface TaskListDTO {
  _id: string;
  name: string;
  color: string;
  owner: string;
  members: string[];
  /** Open (not done) tasks in the list. */
  openCount: number;
  /** May the current user rename / delete it and change members. */
  canManage: boolean;
}

export interface TaskCountsDTO {
  myday: number;
  important: number;
  planned: number;
  mine: number;
  assigned: number;
  inbox: number;
}
