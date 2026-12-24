import { NextResponse } from "next/server";
import { ClarError, claimJob, failJob, jobProgress, saveResult, verifyJob } from "@/lib/gemClar/service";
import { getSessionUser } from "@/lib/auth";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Called only by the GeM Bid Exporter extension (with the OMS login cookie).
// POST {op:"claim"} | {op:"progress", jobId, message, progress} | {op:"verify", jobId, comp, party}
//      | {op:"result", jobId, comp, party, bids, errors} | {op:"fail", jobId, message}
export async function POST(req: Request) {
  try {
    if (!(await getSessionUser(req))) throw new ClarError(401, "Log in to Dev OMS in this Chrome first");
    const b = await req.json().catch(() => ({}));
    switch (b.op) {
      case "claim":
        return NextResponse.json({ job: await claimJob() });
      case "progress":
        return NextResponse.json(await jobProgress(b.jobId, b.message, typeof b.progress === "number" ? b.progress : undefined));
      case "verify":
        return NextResponse.json(await verifyJob(b.jobId, String(b.comp || ""), String(b.party || "")));
      case "result":
        return NextResponse.json(await saveResult(b.jobId, b));
      case "fail":
        await failJob(b.jobId, String(b.message || "Failed"));
        return NextResponse.json({ ok: true });
      default:
        throw new ClarError(400, "Unknown op");
    }
  } catch (e: any) {
    if (e instanceof ClarError) return NextResponse.json({ error: e.message }, { status: e.status });
    console.error("GeM clarifications ext error:", e);
    return NextResponse.json({ error: e?.message || "Failed" }, { status: 500 });
  }
}
