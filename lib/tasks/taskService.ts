import mongoose from "mongoose";
import Task from "@/models/Task";
import TaskActivity from "@/models/TaskActivity";
import TaskList from "@/models/TaskList";
import { generateTaskNo } from "./taskNumber";
import { alertNote, notifyNewTask, notifyTaskEvent, notifyUrgent } from "@/lib/notify/taskAlerts";
import { istDateKey, istDayBounds } from "./ist";
import {
  TaskActor, TaskError, canAssignTo, canViewTask, canWorkOn, getTaskRole, isManagerOrAdmin, usersCollection, visibilityFilter,
} from "./permissions";
import {
  ACTIVE_STATUSES, ALLOWED_TRANSITIONS, DONE_STATUSES, SEEN_TRACKING_SINCE, TASK_CATEGORIES, TASK_PRIORITIES, TASK_STATUSES, WAITING_ON,
  TaskStatKey, TaskStatus, URGENT_REPEAT_DEFAULT, isUrgentRepeatMins,
} from "./types";

// All lifecycle rules, permission checks and activity logging live here so the
// route files stay thin (spec section 3 / 5).

const CONFLICT_MSG = "Someone else updated this task - please refresh";
const LINK_KEYS = ["sellerOrderId", "gemOrderNo", "bidId", "bidNo", "billId", "billNo", "buyerName", "buyerPhone", "sheetId", "sheetName", "gemClarId"] as const;

/* ------------------------------------------------------------------ helpers */

const str = (v: any, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");

function parseDate(v: any, label: string): Date {
  const d = v ? new Date(v) : null;
  if (!d || isNaN(d.getTime())) throw new TaskError(400, `${label} is not a valid date`);
  return d;
}

function cleanLinks(raw: any): Record<string, string> {
  const out: Record<string, string> = {};
  if (raw && typeof raw === "object") {
    for (const k of LINK_KEYS) {
      const v = str(raw[k], 200);
      if (v) out[k] = v;
    }
  }
  return out;
}

export async function existingUsernames(names: string[]): Promise<Set<string>> {
  const unique = [...new Set(names.filter(Boolean))];
  if (!unique.length) return new Set();
  const found = await usersCollection().find({ username: { $in: unique } }, { projection: { username: 1 } }).toArray();
  const set = new Set<string>(found.map((u: any) => u.username));
  // hardcoded admins may not be stored in the users collection
  for (const n of unique) if (["admin", "chintan", "hitesh"].includes(n.toLowerCase())) set.add(n);
  return set;
}

async function assertUserExists(username: string) {
  if (!(await existingUsernames([username])).has(username)) {
    throw new TaskError(400, `User "${username}" not found`);
  }
}

export async function logActivity(taskId: any, by: string | null, type: string, text = "", from?: any, to?: any) {
  await TaskActivity.create({ taskId: String(taskId), by, type, text, from, to });
}

async function loadTask(actor: TaskActor, id: string) {
  if (!mongoose.isValidObjectId(id)) throw new TaskError(404, "Task not found");
  const task: any = await Task.findOne({ _id: id, isDeleted: { $ne: true } }).lean();
  if (!task) throw new TaskError(404, "Task not found");
  if (!canViewTask(actor, task)) throw new TaskError(403, "You do not have permission to view this task");
  return task;
}

/** Update guarded by the loaded updatedAt, so concurrent edits give a 409 instead of overwriting. */
async function applyUpdate(task: any, set: Record<string, any>, unset: string[] = []) {
  const update: any = { $set: set };
  if (unset.length) update.$unset = Object.fromEntries(unset.map((k) => [k, 1]));
  const updated: any = await Task.findOneAndUpdate(
    { _id: task._id, updatedAt: task.updatedAt, isDeleted: { $ne: true } },
    update,
    { new: true }
  ).lean();
  if (!updated) throw new TaskError(409, CONFLICT_MSG);
  return updated;
}

/** A shared list the actor may put tasks in (member, or admin). null = no list ("Tasks"). */
async function resolveList(actor: TaskActor, raw: any): Promise<any | null> {
  const id = typeof raw === "string" ? raw.trim() : "";
  if (!id) return null;
  if (!mongoose.isValidObjectId(id)) throw new TaskError(400, "List not found");
  const list: any = await TaskList.findOne({ _id: id, isDeleted: { $ne: true } }).lean();
  if (!list) throw new TaskError(400, "List not found");
  if (actor.role !== "admin" && !(list.members || []).includes(actor.username)) {
    throw new TaskError(403, "You are not a member of this list");
  }
  return list;
}

/** "username|YYYY-MM-DD" key for My Day (IST). */
export const myDayKey = (username: string, now: Date = new Date()) => `${username}|${istDateKey(now)}`;

function requireReason(body: any, what: string): string {
  const reason = str(body?.reason, 1000);
  if (!reason) throw new TaskError(400, `A reason is required for ${what}`);
  return reason;
}

/* ------------------------------------------------- seen + work sessions */

/** The assignee acting on a task has obviously seen it: fields to merge into the update. */
function seenPatch(actor: TaskActor, task: any, now: Date): Record<string, any> {
  return task.assignee === actor.username && !task.seenAt ? { seenAt: now } : {};
}

const hasOpenSession = (task: any) => {
  const s = task.workSessions || [];
  return s.length > 0 && !s[s.length - 1].end;
};

/** Start/Resume: begin a working period (no-op if one is already running). */
function openSession(task: any, now: Date): Record<string, any> {
  if (hasOpenSession(task)) return {};
  return { workSessions: [...(task.workSessions || []), { start: now }] };
}

/** Pause/Waiting/Done/Cancel: end the running period and add it to totalWorkSeconds. */
function closeSession(task: any, now: Date, reason = ""): Record<string, any> {
  if (!hasOpenSession(task)) return {};
  const sessions = [...task.workSessions];
  const last = { ...sessions[sessions.length - 1], end: now, ...(reason ? { pauseReason: reason.slice(0, 300) } : {}) };
  sessions[sessions.length - 1] = last;
  const secs = Math.max(0, Math.round((now.getTime() - new Date(last.start).getTime()) / 1000));
  return { workSessions: sessions, totalWorkSeconds: (task.totalWorkSeconds || 0) + secs };
}

/* --------------------------------------------------------------- urgent flow */

export interface AutoPaused { taskId: string; taskNo: string; assignee: string }

// An urgent task in one of these states interrupts the assignee's running work.
const URGENT_TRIGGER_STATUSES = ["OPEN", "IN_PROGRESS", "PAUSED"];

/**
 * `urgent` just became URGENT for its assignee (created / priority raised /
 * reassigned / reopened): auto-pause whatever non-urgent task that person has
 * IN_PROGRESS, with reason "Urgent task came in: <taskNo>". Never throws - an
 * auto-pause problem must not fail the create/update that triggered it.
 */
export async function pauseForUrgent(urgent: any, by: string | null = null): Promise<AutoPaused[]> {
  const paused: AutoPaused[] = [];
  if (urgent?.priority !== "URGENT" || urgent.isDeleted || !URGENT_TRIGGER_STATUSES.includes(urgent.status)) return paused;
  try {
    const running: any[] = await Task.find({
      assignee: urgent.assignee,
      status: "IN_PROGRESS",
      priority: { $ne: "URGENT" }, // one urgent never pauses another urgent
      isDeleted: { $ne: true },
      _id: { $ne: urgent._id },
    }).lean();
    const reason = `Urgent task came in: ${urgent.taskNo}`;
    const now = new Date();
    for (const t of running) {
      // Same optimistic lock as applyUpdate; if it changed meanwhile, leave it alone.
      const ok = await Task.findOneAndUpdate(
        { _id: t._id, updatedAt: t.updatedAt, status: "IN_PROGRESS", isDeleted: { $ne: true } },
        { $set: { status: "PAUSED", ...closeSession(t, now, reason) } },
        { new: true }
      ).lean();
      if (!ok) continue;
      await logActivity(t._id, null, "PAUSED", `Auto-pause: ${reason}`, "IN_PROGRESS", "PAUSED");
      paused.push({ taskId: String(t._id), taskNo: t.taskNo, assignee: t.assignee });
    }
    if (paused.length) {
      await logActivity(urgent._id, null, "EDITED", `Urgent: paused ${urgent.assignee}'s running work (${paused.map((p) => p.taskNo).join(", ")})`);
    }
  } catch (e) {
    console.error(`Urgent auto-pause failed (${urgent?.taskNo}):`, e);
  }
  // Instant alert (push) to the assignee (skipped if they made it urgent themselves).
  await notifyUrgent(urgent, by, paused);
  return paused;
}

/* ------------------------------------------------------------------- create */

export async function createTask(actor: TaskActor, body: any) {
  const title = str(body.title, 200);
  if (!title) throw new TaskError(400, "Title is required");
  if (typeof body.title === "string" && body.title.trim().length > 200) throw new TaskError(400, "Title cannot be longer than 200 characters");

  const description = str(body.description, 5000);
  const list = await resolveList(actor, body.listId);
  const assignee = str(body.assignee, 100) || actor.username;
  // In a shared list anybody may hand a task to another member of that list.
  const listMate = !!list && (list.members || []).includes(assignee);
  if (!canAssignTo(actor, assignee) && !listMate) throw new TaskError(403, "Choose an assignee");
  await assertUserExists(assignee);

  // Due date is optional (quick "Add a task" line).
  const dueAt = body.dueAt ? parseDate(body.dueAt, "Due date") : null;
  let warning: string | undefined;
  if (dueAt && dueAt.getTime() < Date.now() - 60 * 1000) {
    if (actor.role !== "admin") throw new TaskError(400, "Due date cannot be in the past");
    warning = "Due date is in the past - the task will show as overdue right away";
  }

  const priority = body.priority ?? "NORMAL";
  if (!TASK_PRIORITIES.includes(priority)) throw new TaskError(400, "Invalid priority");
  const urgentRepeatMins = body.urgentRepeatMins === undefined ? URGENT_REPEAT_DEFAULT : Number(body.urgentRepeatMins);
  if (!isUrgentRepeatMins(urgentRepeatMins)) throw new TaskError(400, "Invalid urgent reminder interval");
  const category = body.category ?? "GENERAL";
  if (!TASK_CATEGORIES.includes(category)) throw new TaskError(400, "Invalid category");

  const watcherNames: string[] = Array.isArray(body.watchers) ? body.watchers.map((w: any) => str(w, 100)) : [];
  const knownWatchers = await existingUsernames(watcherNames);
  const watchers = [...new Set(watcherNames)].filter((w) => w && w !== assignee && knownWatchers.has(w));

  const checklist = (Array.isArray(body.checklist) ? body.checklist : [])
    .map((c: any) => str(typeof c === "string" ? c : c?.text, 300))
    .filter(Boolean)
    .slice(0, 50)
    .map((text: string) => ({ text, done: false }));

  const task = await Task.create({
    taskNo: await generateTaskNo(),
    title,
    description,
    category,
    priority,
    urgentRepeatMins,
    firm: str(body.firm, 100),
    links: cleanLinks(body.links),
    assignedBy: actor.username,
    assignee,
    watchers,
    dueAt,
    requiresVerification: typeof body.requiresVerification === "boolean" ? body.requiresVerification : true,
    checklist,
    listId: list ? String(list._id) : null,
    starredBy: body.important === true ? [actor.username] : [],
    myDay: body.myDay === true ? [myDayKey(actor.username)] : [],
    source: "WEB",
    // A task you give yourself is seen by definition.
    ...(assignee === actor.username ? { seenAt: new Date() } : {}),
  });

  await logActivity(
    task._id, actor.username, "CREATED",
    assignee === actor.username ? "Task created" : `Task created, assigned to ${assignee}`,
    null, { assignee, dueAt, priority }
  );
  const created = task.toObject();
  const autoPaused = priority === "URGENT" ? await pauseForUrgent(created, actor.username) : [];
  if (priority !== "URGENT") await notifyNewTask(created, actor.username);
  const note = await alertNote([assignee], actor.username, priority);
  return { task: created, autoPaused, alertNote: note, ...(warning ? { warning } : {}) };
}

/* --------------------------------------------------------------------- list */

/** Tasks that concern the user: own, given by them, watched, or in their shared lists. */
function relatedTo(actor: TaskActor): Record<string, any> {
  return {
    $or: [
      { assignee: actor.username },
      { assignedBy: actor.username },
      { watchers: actor.username },
      ...(actor.lists.length ? [{ listId: { $in: actor.lists } }] : []),
    ],
  };
}

function viewFilter(actor: TaskActor, view: string, listId?: string | null): Record<string, any> {
  switch (view) {
    // Microsoft To Do style smart lists
    case "myday":
      return { myDay: myDayKey(actor.username) };
    case "important":
      return { starredBy: actor.username };
    case "planned":
      return { $and: [relatedTo(actor), { dueAt: { $ne: null } }] };
    case "mine":
    case "completed":
      return relatedTo(actor);
    case "assigned":
      return { assignee: actor.username, assignedBy: { $ne: actor.username } };
    case "inbox":
      return { listId: null, $or: [{ assignee: actor.username }, { assignedBy: actor.username }] };
    case "list":
      if (!listId || !mongoose.isValidObjectId(listId)) throw new TaskError(400, "List not found");
      if (actor.role !== "admin" && !actor.lists.includes(listId)) throw new TaskError(403, "You are not a member of this list");
      return { listId };
    case "byme":
      return { assignedBy: actor.username };
    case "watching":
      return { watchers: actor.username };
    case "team":
      if (actor.role === "staff") throw new TaskError(403, "Team view is only for managers/admins");
      return {};
    case "all":
      if (actor.role === "staff") throw new TaskError(403, "All view is only for managers/admins");
      return {};
    default: // "my" - tasks I own; tasks I only watch live under "watching"
      return { assignee: actor.username };
  }
}

function statFilter(key: TaskStatKey, now: Date): Record<string, any> {
  const { start, end } = istDayBounds(now);
  switch (key) {
    case "open": return { status: { $in: ACTIVE_STATUSES } };
    case "dueToday": return { status: { $in: ACTIVE_STATUSES }, dueAt: { $gte: start, $lt: end } };
    case "overdue": return { status: { $in: ACTIVE_STATUSES }, dueAt: { $lt: now } };
    case "waiting": return { status: "WAITING" };
    case "followUpsToday": return { status: { $nin: ["CLOSED", "CANCELLED"] }, nextFollowUpAt: { $lt: end } };
    case "toVerify": return { status: "DONE" };
    case "paused": return { status: "PAUSED" };
    // Only OPEN tasks given by someone else, since seen-tracking started (older tasks never had seenAt).
    case "notSeen":
      return { status: "OPEN", seenAt: null, createdAt: { $gte: new Date(SEEN_TRACKING_SINCE) }, $expr: { $ne: ["$assignee", "$assignedBy"] } };
  }
}

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function baseFilter(actor: TaskActor, view: string, listId?: string | null): Record<string, any> {
  const parts: Record<string, any>[] = [{ isDeleted: { $ne: true } }];
  const vis = visibilityFilter(actor);
  if (Object.keys(vis).length) parts.push(vis);
  const vf = viewFilter(actor, view, listId);
  if (Object.keys(vf).length) parts.push(vf);
  return { $and: parts };
}

export async function listTasks(actor: TaskActor, sp: URLSearchParams) {
  const now = new Date();
  const view = sp.get("view") || "my";
  const parts: Record<string, any>[] = [baseFilter(actor, view, sp.get("listId"))];

  // To Do views: done=0 -> still open, done=1 -> completed (Done / Closed). "completed" is always done=1.
  const done = view === "completed" ? "1" : sp.get("done");
  if (done === "0") parts.push({ status: { $in: ACTIVE_STATUSES } });
  else if (done === "1") parts.push({ status: { $in: ["DONE", "CLOSED"] } });

  const status = sp.get("status");
  if (status) {
    if (!TASK_STATUSES.includes(status as TaskStatus)) throw new TaskError(400, "Invalid status");
    parts.push({ status });
  }
  for (const key of ["priority", "firm", "category", "assignee"] as const) {
    const v = sp.get(key);
    if (v) parts.push({ [key]: v });
  }
  if (sp.get("overdue") === "true") parts.push(statFilter("overdue", now));
  const stat = sp.get("stat") as TaskStatKey | null;
  if (stat) {
    const f = statFilter(stat, now);
    if (!f) throw new TaskError(400, "Invalid stat");
    parts.push(f);
  }
  const q = (sp.get("q") || "").trim().slice(0, 100);
  if (q) {
    const rx = new RegExp(escapeRegex(q), "i");
    parts.push({ $or: [{ taskNo: rx }, { title: rx }, { description: rx }, { assignee: rx }, { "links.buyerName": rx }, { "links.gemOrderNo": rx }] });
  }

  const page = Math.max(1, parseInt(sp.get("page") || "1", 10) || 1);
  const limit = Math.min(200, Math.max(1, parseInt(sp.get("limit") || "50", 10) || 50));
  const match = { $and: parts };

  const sortKey = sp.get("sort");
  const sortStage: Record<string, 1 | -1> =
    sortKey === "newest" ? { _urg: 1, createdAt: -1, _id: -1 }
    : sortKey === "completed" ? { completedAt: -1, closedAt: -1, _id: -1 }
    : { _urg: 1, _rank: 1, dueAt: 1, _id: 1 }; // active URGENT tasks always come first

  const [tasks, total] = await Promise.all([
    Task.aggregate([
      { $match: match },
      {
        $addFields: {
          _urg: {
            $cond: [{ $and: [{ $eq: ["$priority", "URGENT"] }, { $in: ["$status", ACTIVE_STATUSES] }] }, 0, 1],
          },
          _rank: {
            $switch: {
              branches: [
                { case: { $and: [{ $in: ["$status", ACTIVE_STATUSES] }, { $gt: ["$dueAt", null] }, { $lt: ["$dueAt", now] }] }, then: 0 },
                { case: { $in: ["$status", ACTIVE_STATUSES] }, then: 1 },
                { case: { $eq: ["$status", "DONE"] }, then: 2 },
              ],
              default: 3,
            },
          },
        },
      },
      { $sort: sortStage },
      { $skip: (page - 1) * limit },
      { $limit: limit },
      { $project: { _rank: 0, _urg: 0 } },
    ]),
    Task.countDocuments(match),
  ]);

  return { tasks, total, page, limit };
}

export async function taskSummary(actor: TaskActor, view: string) {
  const now = new Date();
  const base = baseFilter(actor, view);
  const keys: TaskStatKey[] = ["open", "dueToday", "overdue", "waiting", "followUpsToday", "toVerify", "paused", "notSeen"];
  const counts = await Promise.all(keys.map((k) => Task.countDocuments({ $and: [base, statFilter(k, now)] })));
  return Object.fromEntries(keys.map((k, i) => [k, counts[i]]));
}

/** Open-task counts for the To Do smart lists in the left menu. */
export async function taskCounts(actor: TaskActor) {
  const keys = ["myday", "important", "planned", "mine", "assigned", "inbox"] as const;
  const counts = await Promise.all(
    keys.map((k) => Task.countDocuments({ $and: [baseFilter(actor, k), { status: { $in: ACTIVE_STATUSES } }] }))
  );
  return Object.fromEntries(keys.map((k, i) => [k, counts[i]]));
}

/** Navbar badge: tasks assigned to the acting user that are not done (uses the assignee+status index). */
export async function pendingTaskCount(actor: TaskActor) {
  const count = await Task.countDocuments({
    assignee: actor.username,
    status: { $nin: DONE_STATUSES },
    isDeleted: { $ne: true },
  });
  return { count };
}

/* ------------------------------------------------------------------- detail */

export async function getTaskDetail(actor: TaskActor, id: string) {
  const task = await loadTask(actor, id);
  const activities = await TaskActivity.find({ taskId: String(task._id) }).sort({ createdAt: -1 }).limit(200).lean();
  return { task, activities };
}

/* -------------------------------------------------------------------- patch */

/** Star (Important) and My Day are personal: they never lock or bump the task for others. */
async function personalUpdate(actor: TaskActor, task: any, body: any) {
  const add: Record<string, any> = {};
  const pull: Record<string, any> = {};
  if (typeof body.starred === "boolean") (body.starred ? add : pull).starredBy = actor.username;
  if (typeof body.myDay === "boolean") (body.myDay ? add : pull).myDay = myDayKey(actor.username);
  const update: any = {};
  if (Object.keys(add).length) update.$addToSet = add;
  if (Object.keys(pull).length) update.$pull = pull;
  if (Object.keys(update).length) await Task.updateOne({ _id: task._id }, update, { timestamps: false });
}

/* --------------------------------------------------------------------- seen */

/**
 * POST /api/tasks/[id]/seen - assignee opened the drawer / tapped "Seen".
 * Sets seenAt once (+ SEEN activity). Anyone else, or a second call, is a no-op.
 * Does not bump updatedAt, so it never causes a 409 for someone editing.
 */
export async function markSeen(actor: TaskActor, id: string) {
  const task = await loadTask(actor, id);
  if (task.assignee !== actor.username || task.seenAt) return { task, seen: false };
  const updated: any = await Task.findOneAndUpdate(
    { _id: task._id, seenAt: null },
    { $set: { seenAt: new Date() } },
    { new: true, timestamps: false }
  ).lean();
  if (!updated) return { task: await Task.findById(task._id).lean(), seen: false }; // a parallel call won
  await logActivity(task._id, actor.username, "SEEN", "Seen the task");
  return { task: updated, seen: true };
}

export async function patchTask(actor: TaskActor, id: string, body: any) {
  const task = await loadTask(actor, id);

  const personal = typeof body.starred === "boolean" || typeof body.myDay === "boolean";
  if (personal) {
    await personalUpdate(actor, task, body);
    const rest = Object.keys(body).filter((k) => !["starred", "myDay", "expectedUpdatedAt"].includes(k));
    if (!rest.length) return { task: await Task.findById(task._id).lean() };
    Object.assign(task, (await Task.findById(task._id, { updatedAt: 1 }).lean()) || {});
  }

  if (body.expectedUpdatedAt && new Date(body.expectedUpdatedAt).getTime() !== new Date(task.updatedAt).getTime()) {
    throw new TaskError(409, CONFLICT_MSG);
  }
  if (task.status === "CLOSED" || task.status === "CANCELLED") {
    throw new TaskError(400, "A Closed/Cancelled task cannot be edited (Reopen it first)");
  }

  // Managers and the person who created the task may edit everything; others who work on it
  // (assignee, shared-list members) may tick the checklist.
  const mgr = isManagerOrAdmin(actor) || task.assignedBy === actor.username;
  const FIELDS = ["title", "description", "priority", "urgentRepeatMins", "dueAt", "firm", "category", "links", "watchers", "checklist", "listId"];
  const touched = FIELDS.filter((f) => body[f] !== undefined);
  if (!mgr) {
    if (!canWorkOn(actor, task)) throw new TaskError(403, "You can only update the checklist of your own task");
    if (touched.some((f) => f !== "checklist")) throw new TaskError(403, "Staff can only tick the checklist");
  }

  const set: Record<string, any> = {};
  const acts: { type: string; text: string; from?: any; to?: any }[] = [];
  const editedFields: string[] = [];

  if (body.title !== undefined) {
    const title = str(body.title, 200);
    if (!title) throw new TaskError(400, "Title cannot be empty");
    if (title !== task.title) { set.title = title; editedFields.push("title"); }
  }
  if (body.description !== undefined) {
    const d = str(body.description, 5000);
    if (d !== task.description) { set.description = d; editedFields.push("description"); }
  }
  if (body.firm !== undefined) {
    const f = str(body.firm, 100);
    if (f !== task.firm) { set.firm = f; editedFields.push("firm"); }
  }
  if (body.category !== undefined) {
    if (!TASK_CATEGORIES.includes(body.category)) throw new TaskError(400, "Invalid category");
    if (body.category !== task.category) { set.category = body.category; editedFields.push("category"); }
  }
  if (body.links !== undefined) {
    set.links = cleanLinks(body.links);
    editedFields.push("links");
  }
  if (body.watchers !== undefined) {
    const names: string[] = (Array.isArray(body.watchers) ? body.watchers : []).map((w: any) => str(w, 100));
    const known = await existingUsernames(names);
    const watchers = [...new Set(names)].filter((w) => w && w !== task.assignee && known.has(w));
    if (watchers.join("|") !== (task.watchers || []).join("|")) { set.watchers = watchers; editedFields.push("watchers"); }
  }
  if (body.priority !== undefined) {
    if (!TASK_PRIORITIES.includes(body.priority)) throw new TaskError(400, "Invalid priority");
    if (body.priority !== task.priority) {
      set.priority = body.priority;
      acts.push({ type: "PRIORITY_CHANGED", text: `Priority ${task.priority} → ${body.priority}`, from: task.priority, to: body.priority });
    }
  }
  if (body.urgentRepeatMins !== undefined) {
    const n = Number(body.urgentRepeatMins);
    if (!isUrgentRepeatMins(n)) throw new TaskError(400, "Invalid urgent reminder interval");
    if (n !== (task.urgentRepeatMins || URGENT_REPEAT_DEFAULT)) {
      set.urgentRepeatMins = n;
      editedFields.push("urgent reminder");
    }
  }
  if (body.listId !== undefined) {
    const list = await resolveList(actor, body.listId);
    const next = list ? String(list._id) : null;
    if (next !== (task.listId || null)) {
      set.listId = next;
      acts.push({ type: "EDITED", text: list ? `Moved to list "${list.name}"` : "Moved to Tasks (no list)" });
    }
  }
  if (body.dueAt === null || body.dueAt === "") {
    if (task.dueAt) {
      set.dueAt = null;
      acts.push({ type: "DUE_CHANGED", text: "Due date removed", from: task.dueAt, to: null });
    }
  } else if (body.dueAt !== undefined) {
    const dueAt = parseDate(body.dueAt, "Due date");
    if (!task.dueAt || dueAt.getTime() !== new Date(task.dueAt).getTime()) {
      if (dueAt.getTime() < Date.now() - 60 * 1000 && actor.role !== "admin") {
        throw new TaskError(400, "Due date cannot be in the past");
      }
      set.dueAt = dueAt;
      acts.push({ type: "DUE_CHANGED", text: "Due date changed", from: task.dueAt, to: dueAt });
    }
  }
  if (body.checklist !== undefined) {
    if (!Array.isArray(body.checklist)) throw new TaskError(400, "Checklist is not in the right format");
    const existing: any[] = task.checklist || [];
    const byId = new Map(existing.map((c) => [String(c._id), c]));
    const now = new Date();
    let next: any[];

    if (mgr) {
      next = body.checklist.slice(0, 50).map((c: any) => {
        const text = str(c?.text, 300);
        if (!text) throw new TaskError(400, "Checklist item cannot be empty");
        const old = c?._id ? byId.get(String(c._id)) : null;
        const done = !!c?.done;
        if (old) {
          const changed = old.done !== done;
          return { _id: old._id, text, done, doneBy: changed ? (done ? actor.username : undefined) : old.doneBy, doneAt: changed ? (done ? now : undefined) : old.doneAt };
        }
        return { text, done, doneBy: done ? actor.username : undefined, doneAt: done ? now : undefined };
      });
    } else {
      // staff: only flip `done` on items that already exist
      const wanted = new Map<string, boolean>(body.checklist.filter((c: any) => c?._id).map((c: any) => [String(c._id), !!c.done]));
      next = existing.map((old) => {
        const done = wanted.has(String(old._id)) ? wanted.get(String(old._id))! : old.done;
        if (done === old.done) return old;
        return { ...old, done, doneBy: done ? actor.username : undefined, doneAt: done ? now : undefined };
      });
    }

    const sig = (list: any[]) => list.map((c) => `${c._id || ""}:${c.text}:${c.done ? 1 : 0}`).join("|");
    if (sig(next) !== sig(existing)) {
      set.checklist = next;
      const doneNow = next.filter((c) => c.done).length;
      acts.push({ type: "CHECKLIST", text: `Checklist update: ${doneNow}/${next.length} done` });
    }
  }

  if (editedFields.length) acts.unshift({ type: "EDITED", text: `Edited: ${editedFields.join(", ")}` });
  if (!Object.keys(set).length) return { task };

  const seen = seenPatch(actor, task, new Date());
  if (seen.seenAt) { Object.assign(set, seen); acts.unshift({ type: "SEEN", text: "Seen the task" }); }

  const updated = await applyUpdate(task, set);
  for (const a of acts) await logActivity(task._id, actor.username, a.type, a.text, a.from, a.to);
  const autoPaused = set.priority === "URGENT" ? await pauseForUrgent(updated, actor.username) : [];
  return { task: updated, autoPaused };
}

/* ------------------------------------------------------------------- status */

export async function changeStatus(actor: TaskActor, id: string, body: any) {
  const task = await loadTask(actor, id);
  const to = body.status as TaskStatus;
  if (!TASK_STATUSES.includes(to)) throw new TaskError(400, "Invalid status");
  const from = task.status as TaskStatus;

  if (from === to) throw new TaskError(400, "Task is already in this status");
  if (from === "DONE") throw new TaskError(400, "Verify or Reject a Done task");
  if (from === "CLOSED") throw new TaskError(400, "Reopen a Closed task");
  if (to === "CLOSED") throw new TaskError(400, "Use Verify to close a task");
  if (!ALLOWED_TRANSITIONS[from].includes(to)) throw new TaskError(400, `${from} to ${to} is not allowed`);

  const mgr = isManagerOrAdmin(actor);
  if (!mgr && !canWorkOn(actor, task)) throw new TaskError(403, "Staff can only change the status of their own task");
  if (to === "CANCELLED" && !mgr) throw new TaskError(403, "Only a manager/admin can cancel a task");

  const now = new Date();
  const set: Record<string, any> = { status: to };
  const unset: string[] = [];
  const acts: { type: string; text: string; from?: any; to?: any }[] = [];
  let reason = "";

  // Assignee changing status = seen.
  const seen = seenPatch(actor, task, now);
  if (seen.seenAt) { Object.assign(set, seen); acts.push({ type: "SEEN", text: "Seen the task" }); }

  if (to === "CANCELLED") {
    reason = requireReason(body, "Cancel");
    acts.push({ type: "CANCELLED", text: `Cancelled: ${reason}`, from, to });
    set.waitingOn = null;
    Object.assign(set, closeSession(task, now, "Cancelled"));
  } else if (to === "PAUSED") {
    reason = requireReason(body, "Pause");
    Object.assign(set, closeSession(task, now, reason));
    acts.push({ type: "PAUSED", text: `Paused: ${reason}`, from, to });
  } else if (to === "WAITING") {
    if (!WAITING_ON.includes(body.waitingOn)) throw new TaskError(400, "For Waiting, choose who you are waiting on (waitingOn)");
    if (!body.nextFollowUpAt) throw new TaskError(400, "A next follow-up date is required for Waiting");
    set.waitingOn = body.waitingOn;
    set.nextFollowUpAt = parseDate(body.nextFollowUpAt, "Next follow-up");
    Object.assign(set, closeSession(task, now, `Waiting: ${body.waitingOn}`));
    acts.push({ type: "STATUS_CHANGED", text: `Waiting on ${body.waitingOn}`, from, to });
  } else if (to === "IN_PROGRESS") {
    set.waitingOn = null;
    if (!task.startedAt) set.startedAt = now;
    Object.assign(set, openSession(task, now));
    if (from === "PAUSED") acts.push({ type: "RESUMED", text: "Resumed (work restarted)", from, to });
    else acts.push({ type: "STATUS_CHANGED", text: from === "WAITING" ? "Work restarted" : "Work started", from, to });
  } else if (to === "DONE") {
    set.waitingOn = null;
    set.completedAt = now;
    Object.assign(set, closeSession(task, now));
    acts.push({ type: "STATUS_CHANGED", text: "Marked done", from, to });
    if (!task.requiresVerification) {
      set.status = "CLOSED";
      set.closedAt = now;
      set.closedBy = actor.username;
      acts.push({ type: "VERIFIED", text: "Auto-closed (verification not required)", from: "DONE", to: "CLOSED" });
    }
  }

  const updated = await applyUpdate(task, set, unset);
  for (const a of acts) await logActivity(task._id, actor.username, a.type, a.text, a.from, a.to);
  if (to === "DONE") await notifyTaskEvent(updated, actor.username, "DONE");
  return { task: updated };
}

/* ------------------------------------------------------------------- assign */

export async function assignTask(actor: TaskActor, id: string, body: any) {
  const task = await loadTask(actor, id);
  // Manager/admin, or the person who gave the task, may hand it to someone else.
  if (!isManagerOrAdmin(actor) && task.assignedBy !== actor.username) {
    throw new TaskError(403, "Only a manager/admin or the task's creator can reassign");
  }
  if (task.status === "CLOSED" || task.status === "CANCELLED") throw new TaskError(400, "A Closed/Cancelled task cannot be reassigned");

  const assignee = str(body.assignee, 100);
  if (!assignee) throw new TaskError(400, "Choose an assignee");
  if (assignee === task.assignee) throw new TaskError(400, "Task is already assigned to this person");
  await assertUserExists(assignee);

  // Old assignee stays in the loop as a watcher; new one is removed from watchers.
  const watchers = [...new Set([...(task.watchers || []), task.assignee])].filter((w) => w !== assignee);
  const note = str(body.note, 500);
  const updated = await applyUpdate(task, { assignee, watchers });
  await logActivity(task._id, actor.username, "REASSIGNED", `${task.assignee} → ${assignee}${note ? `: ${note}` : ""}`, task.assignee, assignee);
  if (updated.priority !== "URGENT") await notifyNewTask(updated, actor.username);
  const autoPaused = await pauseForUrgent(updated, actor.username);
  return { task: updated, autoPaused, alertNote: await alertNote([assignee], actor.username, updated.priority) };
}

/* ----------------------------------------------------- verify/reject/reopen */

export async function verifyTask(actor: TaskActor, id: string) {
  if (!isManagerOrAdmin(actor)) throw new TaskError(403, "Only a manager/admin can verify");
  const task = await loadTask(actor, id);
  if (task.status !== "DONE") throw new TaskError(400, "Only a Done task can be verified");
  const now = new Date();
  const updated = await applyUpdate(task, { status: "CLOSED", closedAt: now, closedBy: actor.username });
  await logActivity(task._id, actor.username, "VERIFIED", "Verified and closed", "DONE", "CLOSED");
  return { task: updated };
}

export async function rejectTask(actor: TaskActor, id: string, body: any) {
  if (!isManagerOrAdmin(actor)) throw new TaskError(403, "Only a manager/admin can reject");
  const task = await loadTask(actor, id);
  if (task.status !== "DONE") throw new TaskError(400, "Only a Done task can be rejected");
  const reason = requireReason(body, "Reject");
  // Back to IN_PROGRESS = the rework clock starts again.
  const updated = await applyUpdate(task, { status: "IN_PROGRESS", ...openSession(task, new Date()) }, ["completedAt"]);
  await logActivity(task._id, actor.username, "REJECTED", `Rejected: ${reason}`, "DONE", "IN_PROGRESS");
  await notifyTaskEvent(updated, actor.username, "REJECTED", reason);
  return { task: updated };
}

export async function reopenTask(actor: TaskActor, id: string, body: any) {
  const task = await loadTask(actor, id);
  // Un-ticking a completed task (To Do circle): allowed for whoever works on it when no
  // verification was needed. Verified work stays manager/admin only.
  const selfUndo = !task.requiresVerification && canWorkOn(actor, task);
  if (!isManagerOrAdmin(actor) && !selfUndo) throw new TaskError(403, "Only a manager/admin can reopen");
  if (task.status !== "CLOSED") throw new TaskError(400, "Only a Closed task can be reopened");
  const reason = isManagerOrAdmin(actor) || str(body?.reason, 1000) ? requireReason(body, "Reopen") : "Marked as not completed";
  const updated = await applyUpdate(task, { status: "OPEN" }, ["completedAt", "closedAt", "closedBy"]);
  await logActivity(task._id, actor.username, "REOPENED", `Reopened: ${reason}`, "CLOSED", "OPEN");
  const autoPaused = await pauseForUrgent(updated, actor.username);
  await notifyTaskEvent(updated, actor.username, "REOPENED", reason);
  return { task: updated, autoPaused };
}

/* ----------------------------------------------------------------- comments */

export async function addComment(actor: TaskActor, id: string, body: any) {
  const task = await loadTask(actor, id);
  const text = str(body.text, 2000);
  if (!text) throw new TaskError(400, "Comment cannot be empty");

  const handles = [...text.matchAll(/@([A-Za-z0-9_.-]+)/g)].map((m) => m[1]);
  const mentions = handles.length ? [...(await existingUsernames(handles))] : [];

  const activity = await TaskActivity.create({ taskId: String(task._id), by: actor.username, type: "COMMENT", text, to: mentions });
  await notifyTaskEvent(task, actor.username, "COMMENT", text, mentions);
  return { activity: activity.toObject() };
}

/* ------------------------------------------------------------------- delete */

export async function softDeleteTask(actor: TaskActor, id: string) {
  if (actor.role !== "admin") throw new TaskError(403, "Only an admin can delete a task");
  const task = await loadTask(actor, id);
  await applyUpdate(task, { isDeleted: true });
  await logActivity(task._id, actor.username, "DELETED", "Task deleted");
  return { success: true };
}

/* -------------------------------------------------------------------- users */

export async function listTaskUsers(actor: TaskActor) {
  const [users, counts] = await Promise.all([
    usersCollection().find({}, { projection: { username: 1, permissions: 1, managerUsername: 1 } }).toArray(),
    Task.aggregate([
      { $match: { isDeleted: { $ne: true }, status: { $in: ACTIVE_STATUSES } } },
      { $group: { _id: "$assignee", n: { $sum: 1 } } },
    ]),
  ]);
  const open = new Map<string, number>(counts.map((c: any) => [c._id, c.n]));

  const rows = users.map((u: any) => ({
    username: u.username as string,
    role: ["admin", "chintan", "hitesh"].includes(String(u.username).toLowerCase()) ? ("admin" as const) : getTaskRole(u),
    managerUsername: (u.managerUsername as string) || null,
  }));
  for (const name of ["admin", "chintan", "hitesh"]) {
    if (!rows.some((r) => r.username.toLowerCase() === name)) rows.push({ username: name, role: "admin", managerUsername: null });
  }

  return rows
    .sort((a, b) => a.username.localeCompare(b.username))
    .map((r) => ({ ...r, openCount: open.get(r.username) || 0, assignable: canAssignTo(actor, r.username) }));
}
