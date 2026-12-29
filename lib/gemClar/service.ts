import { ObjectId } from "mongodb";
import clientPromise from "@/lib/mongodb";
import dbConnect from "@/lib/dbConnect";
import Task from "@/models/Task";
import { getSessionUser } from "@/lib/auth";
import { createTask, logActivity } from "@/lib/tasks/taskService";
import { notifyMany } from "@/lib/notify";
import { guessInstituteForAddress, type SellerLite } from "@/lib/gemBids/instituteMatch";

// GeM Clarification & Rejection check.
// The GeM Bid Exporter extension reads the seller's participated bids on GeM
// (read-only) for ONE firm at a time - whichever firm is logged in on GeM -
// and sends the result here. A new clarification / rejection makes one URGENT
// task (main person + the rest of the People list as watchers) and alerts all of them.

const DB_NAME = "dev_oms_db";
const SETTINGS_ID = "main";
const STALE_JOB_MS = 15 * 60 * 1000; // a "running" job with no news for this long is given up

export class ClarError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export interface ClarFirm { firmCode: string; on: boolean; compId?: string; gemParty?: string }
export interface ClarSettings { firms: ClarFirm[]; people: string[]; main: string }

async function db() {
  return (await clientPromise).db(DB_NAME);
}
const col = async (name: string) => (await db()).collection<any>(name);

/* -------------------------------------------------------------- who is it */

export interface ClarUser { username: string; admin: boolean; allowed: boolean }

export async function clarUser(req: Request): Promise<ClarUser> {
  const u = await getSessionUser(req);
  if (!u) throw new ClarError(401, "Please log in first");
  const admin = u.isBoss || u.username.toLowerCase() === "admin";
  const s = await getSettings();
  return { username: u.username, admin, allowed: admin || s.people.includes(u.username) };
}

/* ---------------------------------------------------------------- settings */

export async function getSettings(): Promise<ClarSettings> {
  const doc = await (await col("gem_clar_settings")).findOne({ _id: SETTINGS_ID });
  return { firms: doc?.firms || [], people: doc?.people || [], main: doc?.main || "" };
}

/** Firms from the system (companies) merged with the saved ON/OFF + GeM link. */
export async function firmsView() {
  const [companies, s] = await Promise.all([
    (await col("companies")).find({}, { projection: { firmCode: 1, firmName: 1 } }).sort({ firmName: 1 }).toArray(),
    getSettings(),
  ]);
  return companies
    .filter((c: any) => c.firmCode)
    .map((c: any) => {
      const f = s.firms.find((x) => x.firmCode === c.firmCode);
      return { firmCode: c.firmCode, firmName: c.firmName, on: !!f?.on, compId: f?.compId || "", gemParty: f?.gemParty || "" };
    });
}

export async function saveSettings(body: any) {
  const s = await getSettings();
  const users = await (await col("users")).find({}, { projection: { username: 1 } }).toArray();
  const known = new Set(users.map((u: any) => u.username));

  if (Array.isArray(body.firms)) {
    const codes = new Set((await firmsView()).map((f) => f.firmCode));
    for (const f of body.firms) {
      if (!f || !codes.has(f.firmCode)) continue;
      const cur = s.firms.find((x) => x.firmCode === f.firmCode);
      if (cur) {
        if (typeof f.on === "boolean") cur.on = f.on;
        if (f.resetGem === true) { cur.compId = ""; cur.gemParty = ""; }
      } else s.firms.push({ firmCode: f.firmCode, on: f.on === true });
    }
  }
  if (Array.isArray(body.people)) {
    s.people = [...new Set(body.people.filter((p: any) => typeof p === "string" && known.has(p)))] as string[];
  }
  if (typeof body.main === "string") s.main = body.main;
  if (!s.people.includes(s.main)) s.main = s.people[0] || "";

  await (await col("gem_clar_settings")).updateOne(
    { _id: SETTINGS_ID },
    { $set: { firms: s.firms, people: s.people, main: s.main, updatedAt: new Date() } },
    { upsert: true }
  );
  return s;
}

/* -------------------------------------------------------------------- jobs */

export async function latestJob() {
  return (await col("gem_clar_jobs")).findOne({}, { sort: { createdAt: -1 } });
}

/** True while a job waits for the extension (used by extension-poll). */
export async function hasPendingJob() {
  const jobs = await col("gem_clar_jobs");
  return !!(await jobs.findOne({ status: "pending" }, { projection: { _id: 1 } }));
}

async function giveUpStaleJobs() {
  const jobs = await col("gem_clar_jobs");
  const old = new Date(Date.now() - STALE_JOB_MS);
  await jobs.updateMany(
    { status: "running", lastSeenAt: { $lt: old } },
    { $set: { status: "error", message: "The extension stopped answering. Press Check again.", finishedAt: new Date() } }
  );
  // Nobody picked it up: the extension is not installed / Chrome is closed.
  await jobs.updateMany(
    { status: "pending", createdAt: { $lt: old } },
    { $set: { status: "error", message: "The extension did not pick this up. Is Chrome open with DEV OMS Helper (or GeM Bid Exporter v1.18+) and the Bid Exporter tool ON?", finishedAt: new Date() } }
  );
}

export const CHECK_DAYS = [30, 90, 180];

export async function queueJob(user: ClarUser, firmCode: string, daysIn?: number) {
  const days = CHECK_DAYS.includes(Number(daysIn)) ? Number(daysIn) : 30;
  await giveUpStaleJobs();
  const firm = (await firmsView()).find((f) => f.firmCode === firmCode);
  if (!firm) throw new ClarError(400, "Choose a firm");
  if (!firm.on) throw new ClarError(400, `${firm.firmName} is turned off for clarification check`);
  const jobs = await col("gem_clar_jobs");
  const busy = await jobs.findOne({ status: { $in: ["pending", "running"] } });
  if (busy) throw new ClarError(409, `A check is already running (${busy.firmCode}). Wait for it to finish.`);
  const doc = {
    firmCode, firmName: firm.firmName, days, status: "pending", requestedBy: user.username,
    createdAt: new Date(), lastSeenAt: new Date(), message: "Waiting for the DEV OMS Helper extension…", progress: 0,
  };
  const r = await jobs.insertOne(doc);
  return { ...doc, _id: r.insertedId };
}

export async function cancelJob() {
  const jobs = await col("gem_clar_jobs");
  await jobs.updateMany(
    { status: { $in: ["pending", "running"] } },
    { $set: { status: "error", message: "Stopped by user", stopped: true, finishedAt: new Date() } }
  );
}

/** Extension: take the waiting job. */
export async function claimJob() {
  await giveUpStaleJobs();
  const jobs = await col("gem_clar_jobs");
  const job = await jobs.findOneAndUpdate(
    { status: "pending" },
    { $set: { status: "running", claimedAt: new Date(), lastSeenAt: new Date(), message: "Starting…" } },
    { sort: { createdAt: 1 }, returnDocument: "after" }
  );
  if (!job) return null;
  const firm = (await getSettings()).firms.find((f) => f.firmCode === job.firmCode);
  // Items still open here must be read again even when the bid is older than the chosen days,
  // or they would never close.
  const open = await (await col("gem_clar_bids"))
    .find({ firmCode: job.firmCode, kind: { $nin: ["", null] } }, { projection: { gemId: 1 } })
    .toArray();
  return {
    id: String(job._id), firmCode: job.firmCode, firmName: job.firmName, days: job.days || 30, compId: firm?.compId || "", gemParty: firm?.gemParty || "",
    watch: open.map((b: any) => String(b.gemId || "")).filter(Boolean),
  };
}

const jobId = (id: any) => {
  if (!ObjectId.isValid(String(id))) throw new ClarError(400, "Bad job id");
  return new ObjectId(String(id));
};

/** Extension: progress line. Answers {stop:true} when the user pressed Stop. */
export async function jobProgress(id: any, message: string, progress?: number) {
  const jobs = await col("gem_clar_jobs");
  const job = await jobs.findOne({ _id: jobId(id) });
  if (!job || job.status !== "running") return { stop: true };
  await jobs.updateOne(
    { _id: job._id },
    { $set: { message: String(message || "").slice(0, 300), lastSeenAt: new Date(), ...(typeof progress === "number" ? { progress } : {}) } }
  );
  return { stop: false };
}

/**
 * Extension: GeM is logged in as seller `comp` (name `party`). OK only if that is
 * the firm the job is for. The first check of a firm remembers its GeM seller.
 */
export async function verifyJob(id: any, comp: string, party: string) {
  const jobs = await col("gem_clar_jobs");
  const job = await jobs.findOne({ _id: jobId(id) });
  if (!job || job.status !== "running") return { ok: false, message: "This check was stopped" };
  if (!comp) return { ok: true };
  const s = await getSettings();
  const firm = s.firms.find((f) => f.firmCode === job.firmCode);
  const other = s.firms.find((f) => f.compId === comp && f.firmCode !== job.firmCode);
  let message = "";
  if (other) message = `GeM is logged in as ${other.firmCode}, not ${job.firmCode}. Log in to GeM with ${job.firmCode} and check again.`;
  else if (firm?.compId && firm.compId !== comp) message = `GeM is logged in as another seller (${party || comp}), not ${job.firmCode}. Log in to GeM with ${job.firmCode} and check again.`;
  if (message) {
    await jobs.updateOne({ _id: job._id }, { $set: { status: "error", message, finishedAt: new Date() } });
    return { ok: false, message };
  }
  if (firm && (!firm.compId || (party && !firm.gemParty))) {
    firm.compId = comp;
    if (party) firm.gemParty = party;
    await (await col("gem_clar_settings")).updateOne({ _id: SETTINGS_ID }, { $set: { firms: s.firms } }, { upsert: true });
  }
  return { ok: true };
}

export async function failJob(id: any, message: string) {
  const jobs = await col("gem_clar_jobs");
  await jobs.updateOne(
    { _id: jobId(id), status: "running" },
    { $set: { status: "error", message: String(message || "Failed").slice(0, 500), finishedAt: new Date() } }
  );
}

/* ----------------------------------------------------------------- results */

const KEEP = [
  "bidNo", "ra", "item", "qty", "dept", "ministry", "start", "end", "stage", "tech", "reason", "comment", "evalOn",
  "disq", "qual", "clar", "rep", "place", "district", "state", "org", "office", "buyer", "address", "repOpen", "repSent",
  "act", "kind", "due", "dueSure", "what", "came", "change",
] as const;

const istMs = (s?: string) => (s ? Date.parse(s.replace(" ", "T") + ":00+05:30") : NaN);
/** One clarification / rejection = one alert key. A new request or a new deadline = new key. */
const alertKeyOf = (b: any) => (b.kind ? `${b.kind}|${b.due || ""}|${b.came || ""}|${b.what || ""}`.slice(0, 600) : "");

/** Extension: full result of the check for the job's firm. */
export async function saveResult(id: any, body: any) {
  const jobs = await col("gem_clar_jobs");
  const job = await jobs.findOne({ _id: jobId(id) });
  if (!job || job.status !== "running") throw new ClarError(409, "This check was stopped");
  const bidsIn: any[] = Array.isArray(body?.bids) ? body.bids : [];
  const v = await verifyJob(id, String(body?.comp || ""), String(body?.party || ""));
  if (!v.ok) throw new ClarError(409, v.message || "Wrong GeM login");

  const col_ = await col("gem_clar_bids");
  const settings = await getSettings();
  const now = new Date();
  let fresh = 0;
  const newOnes: any[] = [];
  const closedTasks: any[] = [];

  // One read and one bulk write for the whole firm (a per-bid round trip ran past the server time limit).
  const valid = bidsIn.filter((raw) => raw && raw.id && raw.bid);
  const raIdsOf = (raw: any): string[] => (Array.isArray(raw.raIds) ? raw.raIds.map((x: any) => `${job.firmCode}|${x}`) : []);
  const ids = valid.flatMap((raw) => [`${job.firmCode}|${raw.id}`, ...raIdsOf(raw)]);
  const olds = new Map((await col_.find({ _id: { $in: ids } }).toArray()).map((o: any) => [o._id, o]));
  // Buyer address from our own GeM Bids data (the extension skips that slow GeM page for most bids).
  const gb = await (await col("gem_bids"))
    .find({ bidNo: { $in: valid.map((raw) => String(raw.bid)) } }, { projection: { bidNo: 1, address: 1 } })
    .toArray();
  const addrOf = new Map(gb.map((g: any) => [g.bidNo, String(g.address || "")]));
  const sellers = await loadSellers();
  const ops: any[] = [];
  for (const raw of valid) {
    const _id = `${job.firmCode}|${raw.id}`;
    const own = olds.get(_id);
    // The RA was once saved as a row of its own (its bid was not in that check): it now lives
    // in the bid's row, so take over its task / done mark and hide it.
    const twin = raIdsOf(raw).map((x) => olds.get(x)).find((x) => x && !x.mergedInto);
    const takeOver: any = {};
    if (twin && !own?.taskOpen) {
      for (const k of ["raisedKey", "alertKey", "doneKey", "doneBy", "doneAt", "taskId", "taskNo", "taskOpen"]) if (twin[k] !== undefined) takeOver[k] = twin[k];
    }
    const old = own || twin ? { ...own, ...takeOver, _id } : undefined;
    if (twin) ops.push({ updateOne: { filter: { _id: twin._id }, update: { $set: { mergedInto: _id, kind: "", taskOpen: false } } } });
    const doc: any = { firmCode: job.firmCode, gemId: String(raw.id), bidNo: String(raw.bid), updatedAt: now };
    for (const k of KEEP) if (k !== "bidNo" && raw[k] !== undefined) doc[k] = raw[k];
    doc.clar = Array.isArray(raw.clar) ? raw.clar.slice(0, 30) : [];
    doc.rep = raw.rep || null;
    if (addrOf.get(doc.bidNo)) doc.omsAddress = addrOf.get(doc.bidNo);
    const shown = placeOf(doc, addrOf.get(doc.bidNo) || "", sellers);
    const key = alertKeyOf(doc);
    doc.alertKeyNow = key;
    const set: any = { ...doc, ...takeOver };
    if (!own) { set.firstSeenAt = now; fresh++; }

    // Open item that we have not raised yet (raisedKey is set only once its task exists),
    // not marked done by hand, and its deadline has not passed.
    const due = istMs(doc.due);
    if (key && key !== old?.raisedKey && key !== old?.doneKey && !(due && due < now.getTime())) {
      newOnes.push({ ...doc, _id, place: shown });
    }
    // Replied on GeM (nothing open any more): close the task we raised.
    if (!key && old?.taskId && old?.taskOpen) closedTasks.push(old);
    ops.push({ updateOne: { filter: { _id }, update: { $set: set, $unset: { mergedInto: "" } }, upsert: true } });
  }
  if (ops.length) await col_.bulkWrite(ops, { ordered: false });

  const raised = await raiseTasks(newOnes, job, settings);
  for (const old of closedTasks) await closeTask(old);

  const summary = {
    total: bidsIn.length,
    open: bidsIn.filter((b) => b && b.kind).length,
    clarification: bidsIn.filter((b) => b && b.kind === "Clarification").length,
    rejection: bidsIn.filter((b) => b && b.kind === "Rejection").length,
    newItems: raised,
    newBids: fresh,
    errors: Array.isArray(body?.errors) ? body.errors.slice(0, 30) : [],
  };
  const msg = `${summary.total} bids checked. ${summary.open ? `${summary.open} need a reply.` : "No reply pending."}${raised ? ` ${raised} new task(s) made.` : ""}`;
  await jobs.updateOne(
    { _id: job._id },
    { $set: { status: "done", message: msg, progress: 1, summary, finishedAt: now, party: body?.party || "" } }
  );
  return { ok: true, message: msg, summary };
}

const shortWhat = (s: string, n = 160) => (s && s.length > n ? s.slice(0, n - 1) + "…" : s || "");

async function raiseTasks(items: any[], job: any, s: ClarSettings) {
  if (!items.length) return 0;
  await dbConnect();
  const people = s.people.length ? s.people : [job.requestedBy];
  const main = s.main && people.includes(s.main) ? s.main : people[0];
  const by = job.requestedBy;
  let n = 0;
  for (const b of items) {
    const title = `${b.kind}: ${b.bidNo} (${b.firmCode})`;
    const dueAt = istMs(b.due);
    const description = [
      `${b.kind} on GeM for bid ${b.bidNo}${b.ra ? ` (RA ${b.ra})` : ""} - firm ${b.firmCode}.`,
      b.item ? `Item: ${b.item}` : "",
      b.place || b.dept ? `Buyer: ${[b.place, b.dept].filter(Boolean).join(" - ")}` : "",
      b.what ? `\n${b.kind === "Rejection" ? "Reason" : "Question"}: ${b.what}` : "",
      b.reason && b.kind === "Rejection" && b.reason !== b.what ? `Reason: ${b.reason}` : "",
      b.due ? `\nReply by: ${b.due} IST${b.dueSure ? "" : " (approx. - GeM gives 48 hours)"}` : "",
      "\nReply on GeM (Bid Participation > your bid). This task closes itself after the next check once GeM shows the reply.",
    ].filter(Boolean).join("\n");
    try {
      const { task } = await createTask(
        { username: by, role: "admin", team: [], lists: [] },
        {
          title, description, priority: "URGENT", category: "BID", assignee: main,
          watchers: people.filter((p) => p !== main), firm: b.firmCode,
          dueAt: dueAt && dueAt > Date.now() ? new Date(dueAt).toISOString() : undefined,
          links: { bidNo: b.bidNo, gemClarId: b._id }, requiresVerification: false,
        }
      );
      await (await col("gem_clar_bids")).updateOne(
        { _id: b._id },
        { $set: { taskId: String(task._id), taskNo: task.taskNo, taskOpen: true, raisedKey: alertKeyOf(b), alertKey: alertKeyOf(b) } }
      );
      // The urgent-task alert already reached `main` (unless they pressed Check themselves).
      await notifyMany(people.filter((p) => p !== main || p === by), {
        title: `🚨 ${title}`,
        body: `${shortWhat(b.what) || b.stage || ""}${b.due ? ` · Reply by ${b.due}` : ""}`,
        url: "/dashboard/gem-bids/clarifications",
        tag: `gemclar-${b._id}`,
        urgent: true,
      });
      n++;
    } catch (e) {
      console.error(`GeM clarification task failed (${b._id}):`, e);
    }
  }
  return n;
}

async function closeTask(old: any) {
  try {
    await dbConnect();
    if (!ObjectId.isValid(old.taskId)) return;
    const t: any = await Task.findOneAndUpdate(
      { _id: old.taskId, status: { $in: ["OPEN", "IN_PROGRESS", "PAUSED", "WAITING"] }, isDeleted: { $ne: true } },
      { $set: { status: "DONE", completedAt: new Date() } },
      { new: false }
    ).lean();
    if (t) await logActivity(t._id, null, "STATUS_CHANGED", "Replied on GeM - closed automatically by the clarification check", t.status, "DONE");
    await (await col("gem_clar_bids")).updateOne({ _id: old._id }, { $set: { taskOpen: false } });
  } catch (e) {
    console.error(`GeM clarification task close failed (${old._id}):`, e);
  }
}

/* -------------------------------------------------------------------- read */

async function loadSellers(): Promise<SellerLite[]> {
  return (await col("sellers")).find({}, { projection: { instituteName: 1, buyerName: 1, gemLocationText: 1 } }).toArray();
}

/** Same place as Bid Summary: our institute for the bid's address, else that address, else what GeM shows. */
function placeOf(b: any, bidAddress: string, sellers: SellerLite[]): string {
  return guessInstituteForAddress(bidAddress, sellers) || bidAddress || guessInstituteForAddress(b.address || "", sellers) || b.place || "";
}

export async function listBids(firmCode?: string) {
  const q: any = { mergedInto: { $exists: false } };
  if (firmCode) q.firmCode = firmCode;
  const rows = await (await col("gem_clar_bids")).find(q).sort({ updatedAt: -1 }).limit(3000).toArray();
  const [bids, sellers] = await Promise.all([
    (await col("gem_bids")).find({ bidNo: { $in: [...new Set(rows.map((r: any) => r.bidNo))] } }, { projection: { bidNo: 1, address: 1 } }).toArray(),
    loadSellers(),
  ]);
  const addrOf = new Map(bids.map((g: any) => [g.bidNo, String(g.address || "").trim()]));
  // Many rows share an address: match each address once.
  const seen = new Map<string, string>();
  for (const r of rows) {
    const adr = addrOf.get(r.bidNo) || r.omsAddress || "";
    const key = `${adr}|${adr ? "" : `${r.address || ""}|${r.place || ""}`}`;
    if (!seen.has(key)) seen.set(key, placeOf(r, adr, sellers));
    r.institute = seen.get(key);
  }
  return rows;
}

/** Mark an open item handled / not handled (only the current alert key). */
export async function markDone(id: string, done: boolean, by: string) {
  const c = await col("gem_clar_bids");
  const b = await c.findOne({ _id: id });
  if (!b) throw new ClarError(404, "Bid not found");
  await c.updateOne({ _id: id }, { $set: done ? { doneKey: b.alertKeyNow || "x", doneBy: by, doneAt: new Date() } : { doneKey: "" } });
  if (done && b.taskId && b.taskOpen) await closeTask(b);
  return { ok: true };
}

/** Bid Summary badges: bidNo -> [{firmCode, kind, tech}] for bids with something to show. */
export async function badges() {
  const rows = await (await col("gem_clar_bids"))
    .find({ mergedInto: { $exists: false }, $or: [{ kind: { $nin: ["", null] } }, { tech: "Disqualified" }, { disq: { $gt: 0 } }] }, { projection: { bidNo: 1, firmCode: 1, kind: 1, tech: 1, disq: 1, doneKey: 1, alertKeyNow: 1 } })
    .toArray();
  const out: Record<string, { firmCode: string; kind: string; rejected: boolean; done: boolean }[]> = {};
  for (const r of rows) {
    (out[r.bidNo] ||= []).push({
      firmCode: r.firmCode, kind: r.kind || "", rejected: r.tech === "Disqualified" || r.disq > 0,
      done: !!r.kind && r.doneKey === r.alertKeyNow,
    });
  }
  return out;
}

/* ---------------------------------------------------------- deadline alerts */

/** Cron: 24 h and 6 h before a reply deadline -> People list (once each). */
export async function deadlineAlerts(claim: (key: string) => Promise<boolean>) {
  const s = await getSettings();
  if (!s.people.length) return 0;
  const now = Date.now();
  const rows = await (await col("gem_clar_bids")).find({ kind: { $nin: ["", null] }, due: { $nin: ["", null] } }).toArray();
  let n = 0;
  for (const b of rows) {
    if (b.doneKey && b.doneKey === b.alertKeyNow) continue;
    const left = istMs(b.due) - now;
    if (!(left > 0)) continue;
    for (const h of [6, 24]) {
      if (left > h * 3600e3) continue;
      if (h === 24 && left <= 6 * 3600e3) continue; // the 6 h alert covers it
      if (!(await claim(`gemclar:${b._id}:${b.due}:${h}`))) continue;
      await notifyMany(s.people, {
        title: `⏰ ${b.kind}: reply due in ${Math.max(1, Math.floor(left / 3600e3))} hours`,
        body: `${b.bidNo} (${b.firmCode}) · ${shortWhat(b.what, 120)}`,
        url: "/dashboard/gem-bids/clarifications",
        tag: `gemclar-${b._id}`,
        urgent: true,
      });
      n++;
    }
  }
  return n;
}
