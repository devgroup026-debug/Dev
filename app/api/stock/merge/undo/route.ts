import { NextResponse } from "next/server";
import clientPromise from "@/lib/mongodb";
import { denyUnlessPermission, getSessionUser } from "@/lib/auth";
import { undoMerge, MergeError } from "@/lib/stockMerge";

// POST { logId } - undo one merge (Merge History -> Undo). Boss or "stockMerge" permission.
export async function POST(req: Request) {
  const denied = await denyUnlessPermission(req, "stockMerge");
  if (denied) return denied;
  try {
    const user = await getSessionUser(req);
    const { logId } = await req.json();
    const client = await clientPromise;
    const result = await undoMerge(client, client.db("dev_oms_db"), String(logId || ""), user?.username || "unknown");
    return NextResponse.json(result);
  } catch (e) {
    const status = e instanceof MergeError ? e.status : 500;
    return NextResponse.json({ error: e instanceof Error ? e.message : "Undo failed" }, { status });
  }
}
