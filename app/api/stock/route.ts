import { NextResponse } from "next/server";
import clientPromise from "@/lib/mongodb";
import { ObjectId } from "mongodb";

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Optional narrowing params (no params = full list, unchanged for every
// existing caller):
//   ?search=<text>&limit=20  - search-as-you-type for item pickers (active
//                              items only, matches name / sku / category)
//   ?ids=<id>,<id>           - specific items (e.g. the item of an order being edited)
//   ?variantGroup=<group>    - every active sibling in one variant group
export async function GET(req: Request) {
  try {
    const client = await clientPromise;
    const db = client.db("dev_oms_db");
    const { searchParams } = new URL(req.url);
    const ids = (searchParams.get("ids") || "").split(",").map(x => x.trim()).filter(Boolean);
    const variantGroup = (searchParams.get("variantGroup") || "").trim();
    const limitParam = parseInt(searchParams.get("limit") || "", 10);

    let filter: any = {};
    let limit = 0;
    if (ids.length) {
      const oids = ids.filter(id => ObjectId.isValid(id)).map(id => new ObjectId(id));
      filter = { $or: [{ _id: { $in: oids } }, { _id: { $in: ids } }] };
    } else if (variantGroup) {
      filter = { variantGroup, hidden: { $ne: true } };
    } else if (searchParams.has("search")) {
      const rx = { $regex: escapeRegex((searchParams.get("search") || "").trim()), $options: "i" };
      filter = { hidden: { $ne: true }, $or: [{ itemName: rx }, { sku: rx }, { category: rx }] };
      limit = Number.isFinite(limitParam) && limitParam > 0 ? Math.min(limitParam, 100) : 20;
    }

    // Fetch stock items (excluding bulky history array for UI performance)
    const cursor = db.collection("stock").find(filter, { projection: { history: 0 } }).sort(limit ? { itemName: 1 } : { _id: -1 });
    if (limit) cursor.limit(limit);
    const stockItems = await cursor.toArray();

    // Format data for the frontend
    const formattedStock = stockItems.map((item) => {
      // Logic for Rate Display: Show single price or a range if available
      const rateDisplay = item.rate ? `₹${item.rate}` : "N/A";
      
      return {
        _id: item._id,
        sku: item.sku || "N/A",
        itemName: item.itemName || "Unknown Item",
        category: item.category || "General",
        location: item.location || "---",
        reQty: item.reQty || 0,
        totalQty: item.quantity || 0, // Matching your 'quantity' field in DB
        unit: item.unit || "pcs",
        rateDisplay: rateDisplay,
        hidden: item.hidden || false,
        rate: item.rate ?? "",
        variantGroup: item.variantGroup || "",
        variantLabel: item.variantLabel || "",
        hsnSac: item.hsnSac || "",
        gstPercent: item.gstPercent || 0,
        hsnGstConfirmed: item.hsnGstConfirmed || false
      };
    });

    return NextResponse.json(formattedStock);
  } catch (error: any) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}