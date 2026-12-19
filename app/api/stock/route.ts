import { NextResponse } from "next/server";
import clientPromise from "@/lib/mongodb";
import { ObjectId } from "mongodb";

const CHUNK_SIZE = 200;
const CHUNK_CONCURRENCY = 12;
const STOCK_PROJECTION = {
  sku: 1, itemName: 1, category: 1, location: 1, reQty: 1, quantity: 1, unit: 1, hidden: 1, rate: 1,
  variantGroup: 1, variantLabel: 1, hsnSac: 1, gstPercent: 1, hsnGstConfirmed: 1, specification: 1,
  aliases: 1, mergedInto: 1, unitConversions: 1,
};

const escapeRegex =(s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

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
      // aliases = linked names of a master item (Stock page -> Merge / Linked Names)
      filter = { hidden: { $ne: true }, $or: [{ itemName: rx }, { sku: rx }, { category: rx }, { aliases: rx }] };
      limit = Number.isFinite(limitParam) && limitParam > 0 ? Math.min(limitParam, 100) : 20;
    }

    // Only the fields formatted below are read. Atlas throttles each single
    // query's throughput, so the full list (~3k items, one query took 8+ s) is
    // read as parallel _id-sorted skip/limit chunks instead (~1 s).
    const col = db.collection("stock");
    let stockItems: any[];
    if (limit) {
      stockItems = await col.find(filter, { projection: STOCK_PROJECTION }).sort({ itemName: 1 }).limit(limit).toArray();
    } else {
      const total = await col.countDocuments(filter);
      const skips: number[] = [];
      for (let s = 0; s < total; s += CHUNK_SIZE) skips.push(s);
      const chunks: any[][] = new Array(skips.length);
      let next = 0;
      const worker = async () => {
        while (next < skips.length) {
          const i = next++;
          chunks[i] = await col.find(filter, { projection: STOCK_PROJECTION })
            .sort({ _id: -1 }).skip(skips[i]).limit(CHUNK_SIZE).toArray();
        }
      };
      await Promise.all(Array.from({ length: Math.min(CHUNK_CONCURRENCY, skips.length) }, worker));
      // De-dupe in case an insert between chunk reads shifted a boundary.
      const seen = new Set<string>();
      stockItems = chunks.flat().filter(d => { const k = String(d._id); if (seen.has(k)) return false; seen.add(k); return true; });
    }

    // ?withOrdered=1 (Low Stock Report): qty ordered from vendors and not yet
    // received. Receiving deletes the "Order place Purchase" row (any balance
    // goes back as a new row), so the sum of what is left = qty on the way.
    const orderedBySku = new Map<string, number>();
    const withOrdered = searchParams.get("withOrdered") === "1";
    if (withOrdered) {
      const op = await db.collection("Order place Purchase")
        .aggregate([{ $group: { _id: "$sku", qty: { $sum: { $convert: { input: "$orderQty", to: "double", onError: 0, onNull: 0 } } } } }])
        .toArray();
      op.forEach((o) => { if (o._id) orderedBySku.set(String(o._id), Number(o.qty) || 0); });
    }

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
        hsnGstConfirmed: item.hsnGstConfirmed || false,
        specification: item.specification || "",
        aliases: Array.isArray(item.aliases) ? item.aliases : [],
        unitConversions: Array.isArray(item.unitConversions) ? item.unitConversions : [],
        mergedInto: item.mergedInto || "",
        ...(withOrdered ? { orderedQty: orderedBySku.get(item.sku) || 0 } : {}),
      };
    });

    return NextResponse.json(formattedStock);
  } catch (error: any) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}