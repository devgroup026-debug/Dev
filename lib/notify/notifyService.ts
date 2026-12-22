import TaskSettings from "@/models/TaskSettings";
import PushSubscription from "@/models/PushSubscription";
import { TaskActor, TaskError, usersCollection } from "@/lib/tasks/permissions";
import { pushConfigured, sendPush, vapidPublicKey } from "./push";
import { alertsOffUsers, getTaskSettings } from "./workHours";
import { ensureNotifyIndexes, sendMissedAlerts } from "./taskAlerts";

// Alerts page logic (routes stay thin: getActor() -> one function here).

// The server POSTs to a subscription endpoint, so only real browser push services are accepted.
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /\.googleapis\.com$/, /\.push\.services\.mozilla\.com$/, /\.notify\.windows\.com$/, /^web\.push\.apple\.com$/, /\.push\.apple\.com$/];

function checkEndpoint(raw: any): string {
  const endpoint = typeof raw === "string" ? raw.trim() : "";
  let url: URL | null = null;
  try { url = new URL(endpoint); } catch { /* invalid */ }
  if (!url || url.protocol !== "https:" || endpoint.length > 1000 || !PUSH_HOSTS.some((rx) => rx.test(url!.hostname))) {
    throw new TaskError(400, "Invalid push subscription");
  }
  return endpoint;
}

/** GET /api/notifications/settings */
export async function getNotifySettings(actor: TaskActor) {
  const [work, devices, off] = await Promise.all([
    getTaskSettings(),
    PushSubscription.countDocuments({ username: actor.username }),
    alertsOffUsers(),
  ]);
  const isAdmin = actor.role === "admin";
  return {
    pushConfigured: pushConfigured(),
    vapidPublicKey: vapidPublicKey(),
    devices,
    isAdmin,
    offByAdmin: off.includes(actor.username),
    work,
    team: isAdmin ? await teamAlerts(off) : undefined,
  };
}

/** Admin: every user, how many devices get alerts, last delivered, and whether an admin turned them off. */
async function teamAlerts(off: string[]) {
  const [users, subs] = await Promise.all([
    usersCollection().find({}, { projection: { username: 1 } }).toArray(),
    PushSubscription.aggregate([{ $group: { _id: "$username", devices: { $sum: 1 }, lastOkAt: { $max: "$lastOkAt" } } }]),
  ]);
  const byUser = new Map<string, any>(subs.map((s: any) => [s._id, s]));
  const names = [...new Set([...users.map((u: any) => String(u.username || "")), ...byUser.keys()].filter(Boolean))];
  return names
    .sort((a, b) => a.localeCompare(b))
    .map((username) => ({
      username,
      devices: byUser.get(username)?.devices || 0,
      lastOkAt: byUser.get(username)?.lastOkAt || null,
      off: off.includes(username),
    }));
}

const HOUR = (v: any, label: string) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0 || n > 24) throw new TaskError(400, `${label} must be an hour between 0 and 24`);
  return n;
};

/** PATCH /api/notifications/settings - admin: `work` (hours + working days). */
export async function updateNotifySettings(actor: TaskActor, body: any) {
  if (body?.work !== undefined) {
    if (actor.role !== "admin") throw new TaskError(403, "Only an admin can change work hours");
    const w = body.work || {};
    const set: Record<string, any> = {};
    if (w.workStartHour !== undefined) set.workStartHour = HOUR(w.workStartHour, "Start time");
    if (w.workEndHour !== undefined) set.workEndHour = HOUR(w.workEndHour, "End time");
    const cur = await getTaskSettings();
    if ((set.workStartHour ?? cur.workStartHour) >= (set.workEndHour ?? cur.workEndHour)) {
      throw new TaskError(400, "Work end time must be after the start time");
    }
    if (w.workingDays !== undefined) {
      const days = Array.isArray(w.workingDays) ? [...new Set<number>(w.workingDays.map(Number))].filter((d) => Number.isInteger(d) && d >= 0 && d <= 6).sort() : [];
      if (!days.length) throw new TaskError(400, "Choose at least one working day");
      set.workingDays = days;
    }
    if (Object.keys(set).length) await TaskSettings.updateOne({ _id: "default" }, { $set: set }, { upsert: true });
  }
  // Admin: turn one person's alerts off / on - { userAlerts: { username, off } }.
  if (body?.userAlerts !== undefined) {
    if (actor.role !== "admin") throw new TaskError(403, "Only an admin can turn alerts off or on");
    const username = typeof body.userAlerts?.username === "string" ? body.userAlerts.username.trim() : "";
    if (!username) throw new TaskError(400, "Choose a user");
    const off = body.userAlerts.off === true;
    await TaskSettings.updateOne(
      { _id: "default" },
      off ? { $addToSet: { alertsOffUsers: username } } : { $pull: { alertsOffUsers: username } },
      { upsert: true }
    );
  }
  return getNotifySettings(actor);
}

/** POST /api/push/subscribe - this browser now gets alerts for the logged-in user. */
export async function subscribePush(actor: TaskActor, body: any, userAgent: string) {
  if (!pushConfigured()) throw new TaskError(400, "Push is not set up on the server yet (VAPID keys missing)");
  const endpoint = checkEndpoint(body?.endpoint);
  const p256dh = typeof body?.keys?.p256dh === "string" ? body.keys.p256dh : "";
  const auth = typeof body?.keys?.auth === "string" ? body.keys.auth : "";
  if (!p256dh || !auth || p256dh.length > 200 || auth.length > 100) throw new TaskError(400, "Invalid push subscription");
  await ensureNotifyIndexes();
  // Same device, different login -> the device moves to the new user.
  const before: any = await PushSubscription.findOne({ endpoint }, { username: 1 }).lean();
  await PushSubscription.updateOne(
    { endpoint },
    { $set: { username: actor.username, keys: { p256dh, auth }, userAgent: userAgent.slice(0, 300) } },
    { upsert: true }
  );
  // Only when the device is new for this person, not on every page load.
  if (before?.username !== actor.username) await sendMissedAlerts(actor.username);
  return { ok: true, devices: await PushSubscription.countDocuments({ username: actor.username }) };
}

/** DELETE /api/push/subscribe - on logout / "notifications off". */
export async function unsubscribePush(actor: TaskActor, body: any) {
  // Team members cannot stop their own alerts - only an admin decides (Alerts page → Team alerts).
  if (actor.role !== "admin") throw new TaskError(403, "Only an admin can turn alerts off");
  const endpoint = typeof body?.endpoint === "string" ? body.endpoint : "";
  if (endpoint) await PushSubscription.deleteOne({ endpoint, username: actor.username });
  return { ok: true };
}

/** POST /api/notifications/test - send a test alert to my own devices. */
export async function testNotify(actor: TaskActor) {
  if (!pushConfigured()) throw new TaskError(400, "Push is not set up on the server yet (VAPID keys missing)");
  if ((await alertsOffUsers()).includes(actor.username)) throw new TaskError(400, "An admin has turned your alerts off");
  const r = await sendPush(actor.username, {
    title: "🔔 Test notification",
    body: `Hello ${actor.username}, alerts are working ✅`,
    url: "/dashboard/tasks",
    tag: "test",
  });
  if (!r.sent && !r.failed) throw new TaskError(400, "No device is subscribed - first press 'Turn on notifications'");
  if (!r.sent) throw new TaskError(502, "Push failed - turn notifications on again");
  return { ok: true, message: `Test alert sent to ${r.sent} device(s)` };
}
