import { NextResponse } from "next/server";
import clientPromise from "@/lib/mongodb";
import { getSessionUser, loginRequired } from "@/lib/auth";

const DB_NAME = "dev_oms_db";

// GET ?sku=S0676[&itemName=...] - where this item was bought before: last
// received purchases (vendor, rate, qty, date), newest first. Only for users
// with the "purchaseHistory" permission (or boss).
export async function GET(req: Request) {
  try {
    const user = await getSessionUser(req);
    if (!user) return loginRequired();
    if (!user.isBoss && user.permissions.purchaseHistory !== true) {
      return NextResponse.json({ error: "No permission for purchase history" }, { status: 403 });
    }
    const { searchParams } = new URL(req.url);
    const sku = (searchParams.get("sku") || "").trim();
    const itemName = (searchParams.get("itemName") || "").trim();
    if (!sku && !itemName) return NextResponse.json({ rows: [] });

    const filter = sku
      ? { sku }
      : { itemName: { $regex: `^\\s*${itemName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*$`, $options: "i" } };
    const client = await clientPromise;
    const rows = await client
      .db(DB_NAME)
      .collection("Received purchase")
      .find(filter, { projection: { vendor: 1, rate: 1, receivedQty: 1, unit: 1, receivedAt: 1, orderNumber: 1 } })
      .sort({ receivedAt: -1 })
      .limit(15)
      .toArray();

    return NextResponse.json({
      rows: rows.map((r) => ({
        vendor: String(r.vendor || "").trim(),
        rate: Number(r.rate) || 0,
        qty: Number(r.receivedQty) || 0,
        unit: r.unit || "",
        date: r.receivedAt,
        orderNumber: r.orderNumber || "",
      })),
    });
  } catch (error: unknown) {
    console.error("Purchase history error:", error);
    return NextResponse.json({ error: error instanceof Error ? error.message : "Load failed" }, { status: 500 });
  }
}
