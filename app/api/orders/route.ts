import { NextResponse } from "next/server";
import clientPromise from "@/lib/mongodb";
import { ObjectId } from "mongodb";
import { resolveOrderUnit, round3, UnitError } from "@/lib/unitConversion";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
};

export async function OPTIONS() {
  return new NextResponse(null, { status: 200, headers: corsHeaders });
}

export async function POST(req: Request) {
  try {
    const client = await clientPromise;
    const db = client.db("dev_oms_db"); // Ensure this matches your DB name
    const body = await req.json();

    // Note: GeM orders no longer go through this route - they're ingested via
    // POST /api/gem-orders (staging in raw_gem_orders) and only reach
    // sellerorders after review via POST /api/gem-orders/[id].

    const {
      originalId, itemName, prQty, orderQty, 
      unit, remark, rate, vendor, sku, category, location 
    } = body;

    if (!vendor) return NextResponse.json({ error: "Vendor is required" }, { status: 400, headers: corsHeaders });

    // The vendor may sell in another unit than the stock unit (Stock page ->
    // Units). orderQty/unit stay as bought; prQty is in the stock unit.
    let conv;
    try {
      conv = await resolveOrderUnit(db, sku && sku !== "N/A" ? String(sku).trim() : "", unit);
    } catch (e) {
      if (e instanceof UnitError) return NextResponse.json({ error: e.message }, { status: 400, headers: corsHeaders });
      throw e;
    }
    const orderStockQty = round3(Number(orderQty) * conv.unitFactor);

    // 1. ATOMIC COUNTER LOGIC
    // This increments the number first, then returns it. 
    // Even if you delete order 0018, the counter stays at 18.
    const counterResult = await db.collection("counters").findOneAndUpdate(
      { _id: "orderId" as any },
      { $inc: { seq: 1 } },
      { upsert: true, returnDocument: "after" }
    );

    const updatedDoc = counterResult?.value || counterResult;
const nextNumber = updatedDoc?.seq || 1;

const orderID = nextNumber.toString().padStart(4, '0');

    // 2. Construct the record
    const newOrder = {
      orderNumber: orderID,
      purchaseRequestId: originalId,
      itemName,
      sku: sku || "N/A",
      category: category || "General",
      location: location || "---",
      prQty: Number(prQty),
      orderQty: Number(orderQty),
      unit: conv.unit || unit,
      ...(conv.unitFactor !== 1 ? { unitFactor: conv.unitFactor, stockUnit: conv.stockUnit } : {}),
      remark,
      rate: rate ? Number(rate) : 0,
      vendor,
      status: "Order Place",
      createdAt: new Date() 
    };

    // 3. Save to "Order place Purchase"
    await db.collection("Order place Purchase").insertOne(newOrder);

    // 4. Handle Purchase Request Update/Delete
    const remainingQty = round3(Number(prQty) - orderStockQty);
    if (remainingQty > 0) {
      await db.collection("purchase_requests").updateOne(
        { _id: new ObjectId(originalId) },
        { $set: { prQty: remainingQty, updatedAt: new Date() } }
      );
    } else {
      await db.collection("purchase_requests").deleteOne({ _id: new ObjectId(originalId) });
    }

    return NextResponse.json({ success: true, orderNumber: orderID }, { headers: corsHeaders });

  } catch (error: any) {
    console.error("Save Error:", error);
    return NextResponse.json({ error: error.message }, { status: 500, headers: corsHeaders });
  }
}