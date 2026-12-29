import { NextResponse } from "next/server";
import clientPromise from "@/lib/mongodb";
import { getSessionUser, loginRequired } from "@/lib/auth";
import { autoMatchDDRefunds, confirmDDRefunds, listDDRefunds, undoDDRefund } from "@/lib/ddRefundMatch";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// GET /api/reconciliation/dd-refunds?firmCode= — bank "DD Cancln" credits against DD Tracking.
export async function GET(req: Request) {
  try {
    const db = (await clientPromise).db();
    const firmCode = new URL(req.url).searchParams.get("firmCode") || null;
    return NextResponse.json(await listDDRefunds(db, firmCode));
  } catch (error) {
    console.error("DD refunds GET error:", error);
    return NextResponse.json({ error: "Failed to load DD refunds" }, { status: 500 });
  }
}

// POST { action: "auto", firmCode? } | { action: "confirm", items: [{ ddId, statementId, txnKey }] } | { action: "undo", ddId }
export async function POST(req: Request) {
  try {
    const me = await getSessionUser(req);
    if (!me) return loginRequired();
    const db = (await clientPromise).db();
    const { action, firmCode, ddId, items } = await req.json();

    if (action === "auto") {
      return NextResponse.json({ count: await autoMatchDDRefunds(db, firmCode ? String(firmCode) : null) });
    }
    if (action === "confirm") {
      if (!Array.isArray(items) || items.length === 0 || items.length > 200) {
        return NextResponse.json({ error: "Select 1 to 200 DDs" }, { status: 400 });
      }
      const picks = items.map((x) => ({ ddId: String(x?.ddId), statementId: String(x?.statementId), txnKey: String(x?.txnKey) }));
      return NextResponse.json(await confirmDDRefunds(db, picks, me.username));
    }
    if (action === "undo") {
      const problem = await undoDDRefund(db, String(ddId));
      return problem ? NextResponse.json({ error: problem }, { status: 409 }) : NextResponse.json({ success: true });
    }
    return NextResponse.json({ error: "action must be auto, confirm or undo" }, { status: 400 });
  } catch (error) {
    console.error("DD refunds POST error:", error);
    return NextResponse.json({ error: "DD refund action failed" }, { status: 500 });
  }
}
