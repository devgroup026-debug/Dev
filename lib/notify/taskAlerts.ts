import Task from "@/models/Task";
import ReminderLog from "@/models/ReminderLog";
import PushSubscription from "@/models/PushSubscription";
import { usersCollection } from "@/lib/tasks/permissions";
import { notify, notifyMany } from "./index";
import { getTaskSettings, isWorkTime } from "./workHours";

// Task-level alerts shared by the API (instant) and the cron tick (reminders).
// Every alert first "claims" a unique reminder_log key, so nothing is sent twice.

let indexesReady: Promise<unknown> | null = null;
/** Explicit createIndex: the unique key must exist before the first claim (autoIndex is async). */
export function ensureNotifyIndexes() {
  indexesReady ??= Promise.all([
    ReminderLog.collection.createIndex({ key: 1 }, { unique: true }),
    ReminderLog.collection.createIndex({ sentAt: 1 }, { expireAfterSeconds: 90 * 24 * 60 * 60 }),
    PushSubscription.collection.createIndex({ endpoint: 1 }, { unique: true }),
    PushSubscription.collection.createIndex({ username: 1 }),
  ]).catch((e) => { indexesReady = null; throw e; });
  return indexesReady;
}

/** true = this caller owns the reminder and must send it; false = already sent. */
export async function claimReminder(key: string, meta: { kind: string; taskId?: any; to?: string[] }) {
  await ensureNotifyIndexes();
  try {
    await ReminderLog.create({ key, kind: meta.kind, taskId: meta.taskId ? String(meta.taskId) : null, to: meta.to || [] });
    return true;
  } catch (e: any) {
    if (e?.code === 11000) return false;
    throw e;
  }
}

/** Nobody received it (no device / push failed): give the claim back so it can be sent later. */
export async function releaseReminder(key: string) {
  await ReminderLog.deleteOne({ key });
}

/** Stamp lastReminderAt without touching updatedAt (keeps optimistic locking quiet for users). */
export async function markReminded(taskId: any, extra: Record<string, any> = {}) {
  const { $inc, ...set } = extra;
  await Task.updateOne(
    { _id: taskId },
    { $set: { lastReminderAt: new Date(), ...set }, ...($inc ? { $inc } : {}) },
    { timestamps: false }
  );
}

export const taskUrl = (t: any) => `/dashboard/tasks?task=${t._id}`;

export const dueText = (d: any) =>
  d
    ? new Date(d).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })
    : "no due date";

/** "Due 19 Dec, 11:59 pm" or "" when the task has no due date. */
const dueBit = (t: any) => (t.dueAt ? ` · Due ${dueText(t.dueAt)}` : "");

/** The assignee's task manager (users.managerUsername), if any. */
export async function managerOf(username: string): Promise<string | null> {
  const u: any = await usersCollection().findOne({ username }, { projection: { managerUsername: 1 } });
  return u?.managerUsername || null;
}

/**
 * New task for someone else: push the assignee now. Non-urgent tasks created
 * outside work hours are left unclaimed - the cron tick sends them when work starts.
 * `anyTime` skips the work-hours check (the assignee is using the app right now).
 */
export async function notifyNewTask(task: any, by: string | null, anyTime = false) {
  try {
    if (!task || task.assignee === by || task.assignee === task.assignedBy) return;
    if (task.priority === "URGENT") return notifyUrgent(task, by, []);
    if (!anyTime && !(await isWorkTime(await getTaskSettings()))) return;
    const key = `new:${task._id}:${task.assignee}`;
    if (!(await claimReminder(key, { kind: "NEW", taskId: task._id, to: [task.assignee] }))) return;
    const r = await notify(task.assignee, {
      title: `🆕 New task: ${task.title}`,
      body: `${task.taskNo} · from ${task.assignedBy}${dueBit(task)}`,
      url: taskUrl(task),
      tag: `task-${task._id}`,
    });
    if (!r.push.sent) return releaseReminder(key);
    await markReminded(task._id);
  } catch (e) {
    console.error(`New-task alert failed (${task?.taskNo}):`, e);
  }
}

/** Task became URGENT for its assignee: instant push alert (ignores work hours). */
export async function notifyUrgent(task: any, by: string | null, autoPaused: { taskNo: string }[]) {
  try {
    if (!task || task.assignee === by) return;
    const key = `urgent:${task._id}:${task.assignee}`;
    const newKey = `new:${task._id}:${task.assignee}`;
    if (!(await claimReminder(key, { kind: "URGENT", taskId: task._id, to: [task.assignee] }))) return;
    // New URGENT tasks also count as "new task" alerts, so the cron does not repeat them.
    const ownsNew = await claimReminder(newKey, { kind: "NEW", taskId: task._id, to: [task.assignee] }).catch(() => false);
    const paused = autoPaused.length ? ` · Paused your running work: ${autoPaused.map((p) => p.taskNo).join(", ")}` : "";
    const r = await notify(task.assignee, {
      title: `🚨 URGENT: ${task.title}`,
      body: `${task.taskNo} · from ${task.assignedBy}${dueBit(task)}${paused}. Do this first.`,
      url: taskUrl(task),
      tag: `task-${task._id}`,
      urgent: true,
    });
    if (!r.push.sent) {
      await releaseReminder(key);
      if (ownsNew) await releaseReminder(newKey);
      return;
    }
    await markReminded(task._id);
  } catch (e) {
    console.error(`Urgent alert failed (${task?.taskNo}):`, e);
  }
}

/**
 * Someone acted on a task: push the people who must know, right away (any time of day -
 * nothing retries these). Never the person who did it. Never throws.
 * DONE: assigner (+ manager if it needs verification). REJECTED / REOPENED: assignee.
 * COMMENT: assigner + assignee + @mentioned watchers.
 */
export async function notifyTaskEvent(
  task: any, by: string, event: "DONE" | "REJECTED" | "REOPENED" | "COMMENT", text = "", mentions: string[] = []
) {
  try {
    let to: (string | null)[] = [task.assignee];
    let title = "";
    let detail = text.length > 150 ? `${text.slice(0, 150)}...` : text;
    if (event === "DONE") {
      to = [task.assignedBy, task.requiresVerification ? await managerOf(task.assignee) : null];
      title = `✅ Done: ${task.title}`;
      detail = task.requiresVerification ? "Please verify or reject" : "Task closed";
    } else if (event === "REJECTED") {
      title = `❌ Rejected: ${task.title}`;
    } else if (event === "REOPENED") {
      title = `🔁 Reopened: ${task.title}`;
    } else {
      to = [task.assignedBy, task.assignee, ...mentions.filter((m) => (task.watchers || []).includes(m))];
      title = `💬 ${by}: ${task.title}`;
    }
    await notifyMany(to.filter((u) => u !== by), {
      title,
      body: `${task.taskNo} · ${event === "COMMENT" ? "" : `${by} · `}${detail}`,
      url: taskUrl(task),
      tag: `${event.toLowerCase()}-${task._id}`,
      urgent: task.priority === "URGENT" && (event === "REJECTED" || event === "REOPENED"),
    });
  } catch (e) {
    console.error(`${event} alert failed (${task?.taskNo}):`, e);
  }
}

/** A device was just turned ON: send the new-task alerts this person has missed (unseen, last 7 days). */
export async function sendMissedAlerts(username: string) {
  try {
    const list: any[] = await Task.find({
      assignee: username, assignedBy: { $ne: username }, status: "OPEN", seenAt: null, isDeleted: { $ne: true },
      createdAt: { $gte: new Date(Date.now() - 7 * 24 * 60 * 60 * 1000) },
    }).sort({ createdAt: -1 }).limit(10).lean();
    for (const t of list) await notifyNewTask(t, null, true);
  } catch (e) {
    console.error(`Missed alerts failed (${username}):`, e);
  }
}

/** Message for the person giving the task when an alert could not go out now ("" = fine). Never throws. */
export async function alertNote(assignees: string[], by: string, priority: string): Promise<string> {
  try {
    const others = [...new Set(assignees)].filter((u) => u !== by);
    if (!others.length) return "";
    const have: string[] = await PushSubscription.distinct("username", { username: { $in: others } });
    const none = others.filter((u) => !have.includes(u));
    const notes: string[] = [];
    if (none.length) notes.push(`⚠️ No alert sent: ${none.join(", ")} has not turned alerts on`);
    if (have.length && priority !== "URGENT" && !(await isWorkTime(await getTaskSettings()))) {
      notes.push("🕙 Outside work hours - the alert goes out when work hours start");
    }
    return notes.join(". ");
  } catch (e) {
    console.error("Alert note failed:", e);
    return "";
  }
}
