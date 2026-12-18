import { NextResponse } from "next/server";
import clientPromise from "@/lib/mongodb";
import { denyUnlessPermission, getSessionUser } from "@/lib/auth";
import { mergeItems, MergeError, MERGE_LOGS } from "@/lib/stockMerge";

const DB_NAME = "dev_oms_db";

// GET  - merge history (newest first), for the Merge History popup.
// POST { masterSku, skus[], newName?, finalStock } - merge items into one master.
// Boss or "stockMerge" permission.
export async function GET(req: Request) {
  const denied = await denyUnlessPermission(req, "stockMerge");
  if (denied) return denied;
  try {
    const db = (await clientPromise).db(DB_NAME);
    const logs = await db
      .collection(MERGE_LOGS)
      .find({}, { projection: { moves: 0 } })
      .sort({ createdAt: -1 })
      .limit(200)
      .toArray();
    // Undo is allowed only on the newest live merge touching those items.
    const live = logs.filter((l) => !l.undone);
    return NextResponse.json({
      logs: logs.map((l) => {
        const skus = [l.masterSku, ...(l.mergedSkus || [])];
        const blockedBy = live.find(
          (n) => n._id !== l._id && n.createdAt > l.createdAt && [n.masterSku, ...(n.mergedSkus || [])].some((s: string) => skus.includes(s)),
        );
        return { ...l, _id: String(l._id), canUndo: !l.undone && !blockedBy };
      }),
    });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Failed" }, { status: 500 });
  }
}

export async function POST(req: Request) {
  const denied = await denyUnlessPermission(req, "stockMerge");
  if (denied) return denied;
  try {
    const user = await getSessionUser(req);
    const body = await req.json();
    const client = await clientPromise;
    const result = await mergeItems(client, client.db(DB_NAME), {
      masterSku: String(body.masterSku || "").trim(),
      skus: Array.isArray(body.skus) ? body.skus.map(String) : [],
      newName: body.newName ? String(body.newName) : "",
      finalStock: Number(body.finalStock),
      user: user?.username || "unknown",
    });
    return NextResponse.json(result);
  } catch (e) {
    const status = e instanceof MergeError ? e.status : 500;
    return NextResponse.json({ error: e instanceof Error ? e.message : "Merge failed" }, { status });
  }
}
