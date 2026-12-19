import { NextResponse } from "next/server";
import clientPromise from "@/lib/mongodb";
import { denyUnlessPermission } from "@/lib/auth";
import { cleanConversions, UnitError, UNIT_PERMISSION } from "@/lib/unitConversion";

// PATCH { sku, conversions: [{ unit, factor }] } - the other units an item is
// ordered in, each as "1 <unit> = factor x stock unit" (Stock page -> Units).
// Replaces the whole list. Boss or the "stockUnits" permission (Settings).
// Orders already saved keep the conversion they were made with.
export async function PATCH(req: Request) {
  const denied = await denyUnlessPermission(req, UNIT_PERMISSION);
  if (denied) return denied;
  try {
    const body = await req.json();
    const sku = String(body.sku || "").trim();
    if (!sku) return NextResponse.json({ error: "SKU is required" }, { status: 400 });
    const db = (await clientPromise).db("dev_oms_db");
    const stock = await db.collection("stock").findOne({ sku }, { projection: { unit: 1, hidden: 1 } });
    if (!stock) return NextResponse.json({ error: "Item not found" }, { status: 404 });
    if (!stock.unit) return NextResponse.json({ error: "Set the stock unit of this item first" }, { status: 400 });
    const conversions = cleanConversions(stock.unit, body.conversions);
    await db.collection("stock").updateOne({ sku }, { $set: { unitConversions: conversions } });
    await db.collection("items").updateOne({ sku }, { $set: { unitConversions: conversions } });
    return NextResponse.json({ unitConversions: conversions });
  } catch (e) {
    const status = e instanceof UnitError ? 400 : 500;
    return NextResponse.json({ error: e instanceof Error ? e.message : "Failed" }, { status });
  }
}
