import { NextResponse } from "next/server";
import clientPromise from "@/lib/mongodb";
import { bidKey } from "@/lib/gemBids/bidKey";

export const dynamic = "force-dynamic";

// GET — which bids have a DD in DD Tracking: { "GEM/2026/B/123": [{ firmCode, ddNumber, amount, status, refundCreditDate }] }.
// Separate from /api/dd-entries because GeM Bids users have no access to the DD ledger itself.
export async function GET() {
  try {
    const db = (await clientPromise).db("dev_oms_db");
    const [dds, accounts] = await Promise.all([
      db
        .collection("ddentries")
        .find({}, { projection: { tenderReference: 1, firmBankAccount: 1, ddNumber: 1, amount: 1, status: 1, refundCreditDate: 1 } })
        .sort({ ddDate: 1 })
        .toArray(),
      db.collection("firmbankaccounts").find({}, { projection: { firmCode: 1 } }).toArray(),
    ]);
    const firmOf = new Map(accounts.map((a) => [String(a._id), String(a.firmCode || "")]));
    const out: Record<string, unknown[]> = {};
    for (const d of dds) {
      const key = bidKey(d.tenderReference);
      if (!key) continue;
      (out[key] ||= []).push({
        id: String(d._id),
        firmCode: firmOf.get(String(d.firmBankAccount)) || "",
        ddNumber: d.ddNumber,
        amount: d.amount,
        status: d.status,
        refundCreditDate: d.refundCreditDate || null,
      });
    }
    return NextResponse.json(out);
  } catch (error) {
    console.error("DD badges GET error:", error);
    return NextResponse.json({ error: "Failed to load DD list" }, { status: 500 });
  }
}
