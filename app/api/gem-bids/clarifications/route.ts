import { NextResponse } from "next/server";
import clientPromise from "@/lib/mongodb";
import {
  ClarError, badges, cancelJob, clarUser, firmsView, getSettings, latestJob, listBids, markDone, queueJob, saveSettings,
} from "@/lib/gemClar/service";

export const dynamic = "force-dynamic";

function fail(e: any) {
  if (e instanceof ClarError) return NextResponse.json({ error: e.message }, { status: e.status });
  console.error("GeM clarifications error:", e);
  return NextResponse.json({ error: e?.message || "Something went wrong" }, { status: 500 });
}

// GET            -> page data (People list + admins only)
// GET ?badges=1  -> bidNo -> badge list, for Bid Summary (any logged-in user)
// GET ?job=1     -> latest check job only (light poll while a check runs)
export async function GET(req: Request) {
  try {
    const sp = new URL(req.url).searchParams;
    const me = await clarUser(req);
    if (sp.get("badges")) return NextResponse.json(await badges());
    if (!me.allowed) throw new ClarError(403, "Only the People in this page's settings (and admins) can see it");
    if (sp.get("job")) return NextResponse.json({ job: await latestJob() });
    const [bids, firms, settings, job] = await Promise.all([listBids(), firmsView(), getSettings(), latestJob()]);
    let users: string[] = [];
    if (me.admin) {
      const db = (await clientPromise).db("dev_oms_db");
      users = (await db.collection("users").find({}, { projection: { username: 1 } }).sort({ username: 1 }).toArray()).map((u: any) => u.username);
    }
    return NextResponse.json({ me, bids, firms, people: settings.people, main: settings.main, job, users });
  } catch (e) {
    return fail(e);
  }
}

// POST {action:"check", firmCode} | {action:"stop"} | {action:"done", id, done} | {action:"settings", firms?, people?, main?}
export async function POST(req: Request) {
  try {
    const me = await clarUser(req);
    const body = await req.json().catch(() => ({}));
    if (body.action === "settings") {
      if (!me.admin) throw new ClarError(403, "Only an admin can change these settings");
      await saveSettings(body);
      const s = await getSettings();
      return NextResponse.json({ ok: true, firms: await firmsView(), people: s.people, main: s.main });
    }
    if (!me.allowed) throw new ClarError(403, "You are not in the People list of this page");
    if (body.action === "check") return NextResponse.json({ ok: true, job: await queueJob(me, String(body.firmCode || ""), Number(body.days)) });
    if (body.action === "stop") {
      await cancelJob();
      return NextResponse.json({ ok: true });
    }
    if (body.action === "done") return NextResponse.json(await markDone(String(body.id || ""), body.done !== false, me.username));
    throw new ClarError(400, "Unknown action");
  } catch (e) {
    return fail(e);
  }
}
