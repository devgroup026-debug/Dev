import dbConnect from "@/lib/dbConnect";
import Task from "@/models/Task";
import { generateRecurringTasks } from "@/lib/tasks/templateService";
import { logActivity } from "@/lib/tasks/taskService";
import { istDateKey, istDateTime, istDayBounds } from "@/lib/tasks/ist";
import { usersCollection } from "@/lib/tasks/permissions";
import { SEEN_TRACKING_SINCE } from "@/lib/tasks/types";
import { notify, notifyMany } from "./index";
import { claimReminder, dueText, managerOf, markReminded, releaseReminder, taskUrl } from "./taskAlerts";
import { getTaskSettings, isWorkTime, isWorkingDayNow, istMinutes } from "./workHours";
import { deadlineAlerts } from "@/lib/gemClar/service";

// The 5-minute cron tick (POST /api/cron/tick). Every step is idempotent via
// reminder_log keys, so running it twice (or two servers at once) sends nothing twice.
// Non-urgent reminders only inside TaskSettings work hours; URGENT always.

const MIN = 60 * 1000;
const PENDING = ["OPEN", "IN_PROGRESS", "PAUSED"]; // can still be worked on (WAITING has its own follow-up)
const ACTIVE = ["OPEN", "IN_PROGRESS", "PAUSED", "WAITING"];
const BATCH = 300;
const RECURRING_AT = 5; // 00:05 IST
const SUMMARY_AT = 19 * 60; // 19:00 IST
// Always-admin accounts (same list as lib/auth.ts OWNERS + "admin").
const OWNER_ADMINS = ["admin", "chintan", "hitesh"];

const dueBit = (t: any) => (t.dueAt ? ` · Due ${dueText(t.dueAt)}` : "");

export interface TickResult {
  at: string;
  workTime: boolean;
  recurring: any;
  newTask: number;
  notSeen: number;
  dueSoon: number;
  overdue: number;
  escalated: number;
  followUp: number;
  urgentRepeat: number;
  gemClarDeadline: number;
  summary: number | null;
  errors: string[];
}

export async function runTick(now: Date = new Date()): Promise<TickResult> {
  await dbConnect();
  const settings = await getTaskSettings();
  const work = await isWorkTime(settings, now);
  const today = istDateKey(now);
  const mins = istMinutes(now);
  const r: TickResult = {
    at: now.toISOString(), workTime: work, recurring: null, newTask: 0, notSeen: 0, dueSoon: 0, overdue: 0, escalated: 0, followUp: 0, urgentRepeat: 0, gemClarDeadline: 0, summary: null, errors: [],
  };
  // A sender may send only when inside work hours, or for URGENT tasks.
  const allowed = (t: any) => work || t.priority === "URGENT";
  const step = async (name: string, fn: () => Promise<void>) => {
    try { await fn(); } catch (e: any) { console.error(`Cron ${name} failed:`, e); r.errors.push(`${name}: ${e?.message || e}`); }
  };

  // 1) 00:05 IST - today's fixed (recurring) tasks.
  await step("recurring", async () => {
    if (mins >= RECURRING_AT && (await claimReminder(`recurring:${today}`, { kind: "RECURRING" }))) {
      r.recurring = await generateRecurringTasks(today);
    }
  });

  // 2) New task -> assignee (covers cron-made fixed tasks and tasks created after hours).
  await step("newTask", async () => {
    const list: any[] = await Task.find({
      isDeleted: { $ne: true }, status: { $in: ACTIVE }, createdAt: { $gte: new Date(now.getTime() - 24 * 60 * MIN) },
      $expr: { $ne: ["$assignee", "$assignedBy"] },
    }).limit(BATCH).lean();
    for (const t of list) {
      if (!allowed(t)) continue;
      const key = `new:${t._id}:${t.assignee}`;
      if (!(await claimReminder(key, { kind: "NEW", taskId: t._id, to: [t.assignee] }))) continue;
      const sent = await notify(t.assignee, {
        title: `${t.priority === "URGENT" ? "🚨" : "🆕"} New task: ${t.title}`,
        body: `${t.taskNo} · from ${t.assignedBy}${dueBit(t)}`,
        url: taskUrl(t), tag: `task-${t._id}`, urgent: t.priority === "URGENT",
      });
      if (!sent.push.sent) { await releaseReminder(key); continue; } // no device yet - try again later
      await markReminded(t._id);
      r.newTask++;
    }
  });

  // 3) Not seen 30 min after it was given (counted from work start for tasks made before office hours).
  await step("notSeen", async () => {
    const workStart = istDateTime(today, `${String(settings.workStartHour).padStart(2, "0")}:00`).getTime();
    const since = Math.max(now.getTime() - 3 * 24 * 60 * MIN, new Date(SEEN_TRACKING_SINCE).getTime());
    const list: any[] = await Task.find({
      isDeleted: { $ne: true }, status: "OPEN", seenAt: null,
      createdAt: { $lte: new Date(now.getTime() - 30 * MIN), $gte: new Date(since) },
      $expr: { $ne: ["$assignee", "$assignedBy"] },
    }).limit(BATCH).lean();
    for (const t of list) {
      if (!allowed(t)) continue;
      const from = t.priority === "URGENT" ? new Date(t.createdAt).getTime() : Math.max(new Date(t.createdAt).getTime(), workStart);
      if (now.getTime() - from < 30 * MIN) continue;
      const boss = [t.assignedBy, await managerOf(t.assignee)].filter((u) => u && u !== t.assignee) as string[];
      if (!(await claimReminder(`notseen:${t._id}`, { kind: "NOT_SEEN", taskId: t._id, to: [t.assignee, ...boss] }))) continue;
      await notify(t.assignee, {
        title: `👀 Not opened yet: ${t.title}`,
        body: `${t.taskNo} · from ${t.assignedBy} · Open it and tap "Seen"`,
        url: taskUrl(t), tag: `task-${t._id}`, urgent: t.priority === "URGENT",
      });
      await notifyMany(boss, {
        title: `👀 ${t.assignee} has not opened the task`,
        body: `${t.taskNo} · ${t.title} · more than 30 min`,
        url: taskUrl(t), tag: `notseen-${t._id}`,
      });
      await markReminded(t._id);
      r.notSeen++;
    }
  });

  // 4) Due in the next 30 minutes -> assignee (once per due time; a new due date reminds again).
  await step("dueSoon", async () => {
    const list: any[] = await Task.find({
      isDeleted: { $ne: true }, status: { $in: PENDING }, dueAt: { $gt: now, $lte: new Date(now.getTime() + 30 * MIN) },
    }).limit(BATCH).lean();
    for (const t of list) {
      if (!allowed(t)) continue;
      if (!(await claimReminder(`due30:${t._id}:${new Date(t.dueAt).getTime()}`, { kind: "DUE_SOON", taskId: t._id, to: [t.assignee] }))) continue;
      const left = Math.max(1, Math.round((new Date(t.dueAt).getTime() - now.getTime()) / MIN));
      await notify(t.assignee, {
        title: `⏰ Due in ${left} min: ${t.title}`,
        body: `${t.taskNo} · Due ${dueText(t.dueAt)}`,
        url: taskUrl(t), tag: `task-${t._id}`, urgent: t.priority === "URGENT",
      });
      await markReminded(t._id);
      r.dueSoon++;
    }
  });

  // 5) Overdue -> assignee once a day; assigner + manager once per due date, escalationLevel++.
  await step("overdue", async () => {
    const list: any[] = await Task.find({
      isDeleted: { $ne: true }, status: { $in: ACTIVE }, dueAt: { $lt: now, $gte: new Date(now.getTime() - 60 * 24 * 60 * MIN) },
    }).limit(BATCH).lean();
    for (const t of list) {
      if (!allowed(t)) continue;
      const late = dueText(t.dueAt);
      if (await claimReminder(`overdue:${t._id}:${today}`, { kind: "OVERDUE", taskId: t._id, to: [t.assignee] })) {
        await notify(t.assignee, {
          title: `🔴 Overdue: ${t.title}`,
          body: `${t.taskNo} · Was due ${late} · Finish it or post an update`,
          url: taskUrl(t), tag: `task-${t._id}`, urgent: t.priority === "URGENT",
        });
        await markReminded(t._id);
        r.overdue++;
      }
      const boss = [t.assignedBy, await managerOf(t.assignee)].filter((u) => u && u !== t.assignee) as string[];
      if (!boss.length) continue;
      if (!(await claimReminder(`escalate:${t._id}:${new Date(t.dueAt).getTime()}`, { kind: "ESCALATE", taskId: t._id, to: boss }))) continue;
      await notifyMany(boss, {
        title: `⚠️ Overdue: ${t.assignee}'s task`,
        body: `${t.taskNo} · ${t.title} · Was due ${late} · Status ${t.status}`,
        url: taskUrl(t), tag: `escalate-${t._id}`, urgent: t.priority === "URGENT",
      });
      await markReminded(t._id, { $inc: { escalationLevel: 1 } });
      await logActivity(t._id, null, "ESCALATED", `Overdue alert sent to ${boss.join(", ")} (level ${(t.escalationLevel || 0) + 1})`, t.escalationLevel || 0, (t.escalationLevel || 0) + 1);
      r.escalated++;
    }
  });

  // 5b) URGENT and still not done -> assignee again every urgentRepeatMins (work hours only).
  await step("urgentRepeat", async () => {
    if (!work) return;
    const list: any[] = await Task.find({
      isDeleted: { $ne: true }, priority: "URGENT", status: { $in: PENDING },
      createdAt: { $gte: new Date(now.getTime() - 30 * 24 * 60 * MIN) },
    }).limit(BATCH).lean();
    for (const t of list) {
      const every = (Number(t.urgentRepeatMins) || 30) * MIN;
      // Round n = how many intervals since the task was made; round 0 is the "new task" alert.
      const round = Math.floor((now.getTime() - new Date(t.createdAt).getTime()) / every);
      if (round < 1) continue;
      const key = `urgentrep:${t._id}:${every / MIN}:${round}`;
      // GeM clarification / rejection tasks: the whole People list (watchers) is reminded too.
      const to: string[] = t.links?.gemClarId ? [t.assignee, ...(t.watchers || [])] : [t.assignee];
      if (!(await claimReminder(key, { kind: "URGENT_REPEAT", taskId: t._id, to }))) continue;
      await notifyMany(to, {
        title: `🚨 Urgent task still pending: ${t.title}`,
        body: `${t.taskNo} · from ${t.assignedBy} · Status ${t.status}${dueBit(t)}`,
        url: taskUrl(t), tag: `task-${t._id}`, urgent: true,
      });
      await markReminded(t._id);
      r.urgentRepeat++;
    }
  });

  // 5c) GeM clarification / rejection: 24 h and 6 h before the reply deadline (any time - GeM does not wait).
  await step("gemClarDeadline", async () => {
    r.gemClarDeadline = await deadlineAlerts((key) => claimReminder(key, { kind: "GEM_CLAR_DEADLINE" }));
  });

  // 6) WAITING and the follow-up time has come -> assignee.
  await step("followUp", async () => {
    const list: any[] = await Task.find({
      isDeleted: { $ne: true }, status: "WAITING", nextFollowUpAt: { $lte: now, $gte: new Date(now.getTime() - 7 * 24 * 60 * MIN) },
    }).limit(BATCH).lean();
    for (const t of list) {
      if (!allowed(t)) continue;
      if (!(await claimReminder(`followup:${t._id}:${new Date(t.nextFollowUpAt).getTime()}`, { kind: "FOLLOWUP", taskId: t._id, to: [t.assignee] }))) continue;
      await notify(t.assignee, {
        title: `📞 Follow-up time: ${t.title}`,
        body: `${t.taskNo} · Waiting on ${t.waitingOn || "-"} · Follow up and update the status`,
        url: taskUrl(t), tag: `task-${t._id}`,
      });
      await markReminded(t._id);
      r.followUp++;
    }
  });

  // 7) 19:00 IST daily summary -> admins, working days only.
  await step("summary", async () => {
    if (mins < SUMMARY_AT || !(await isWorkingDayNow(settings, now))) return;
    if (!(await claimReminder(`summary:${today}`, { kind: "SUMMARY" }))) return;
    const admins = await adminUsernames();
    const text = await summaryText(now);
    await notifyMany(admins, { title: `📊 Today's summary (${today})`, body: text, url: "/dashboard/tasks", tag: `summary-${today}` });
    r.summary = admins.length;
  });

  return r;
}

/** DB admins (permissions.boss) + the always-admin owner accounts. */
async function adminUsernames(): Promise<string[]> {
  const db: any[] = await usersCollection().find({ "permissions.boss": true }, { projection: { username: 1 } }).toArray();
  const owners: any[] = await usersCollection()
    .find({ username: { $in: OWNER_ADMINS.map((n) => new RegExp(`^${n}$`, "i")) } }, { projection: { username: 1 } })
    .toArray();
  return [...new Set([...db, ...owners].map((u) => u.username as string))];
}

async function summaryText(now: Date): Promise<string> {
  const { start, end } = istDayBounds(now);
  const live = { isDeleted: { $ne: true } };
  const [created, done, overdue, notSeen, waiting, paused, urgent] = await Promise.all([
    Task.countDocuments({ ...live, createdAt: { $gte: start, $lt: end } }),
    Task.countDocuments({ ...live, completedAt: { $gte: start, $lt: end } }),
    Task.countDocuments({ ...live, status: { $in: ACTIVE }, dueAt: { $lt: now } }),
    Task.countDocuments({
      ...live, status: "OPEN", seenAt: null, createdAt: { $gte: new Date(SEEN_TRACKING_SINCE) },
      $expr: { $ne: ["$assignee", "$assignedBy"] },
    }),
    Task.countDocuments({ ...live, status: "WAITING" }),
    Task.countDocuments({ ...live, status: "PAUSED" }),
    Task.countDocuments({ ...live, status: { $in: ACTIVE }, priority: "URGENT" }),
  ]);
  return [
    `Created today: ${created} · Done today: ${done}`,
    `Overdue: ${overdue} · Urgent pending: ${urgent}`,
    `Not seen: ${notSeen} · Waiting: ${waiting} · Paused: ${paused}`,
  ].join("\n");
}
