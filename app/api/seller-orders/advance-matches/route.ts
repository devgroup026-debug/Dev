import { NextResponse } from "next/server";
import clientPromise from "@/lib/mongodb";
import { ObjectId } from "mongodb";
import { ADVANCE_MERGE_STATUSES, OFFICIAL_MERGE_STATUSES } from "@/lib/advanceMerge";

// Eligibility (same rules are enforced again in POST /api/seller-orders/merge):
// Advance = un-merged, status DELIVERY. Official = TO CHECK / FULFILLED and
// not already merged with an Advance (mergedFromOrderId set -> untouched).

const NAME_SLICES = 12;
const ADVANCE_PROJECTION = { orderNo: 1, instituteName: 1, itemId: 1, itemName: 1, reQty: 1, unit: 1, deliveryDate: 1, createdAt: 1, status: 1 };
const OFFICIAL_PROJECTION = { orderNo: 1, instituteName: 1, itemId: 1, itemName: 1, reQty: 1, unit: 1, contractNo: 1, contractDate: 1, createdAt: 1, firmCode: 1, status: 1 };

// GET /api/seller-orders/advance-matches - only ever called by the explicit
// "Check Advance Matches" button, never automatically. Returns, per
// institute, one card per item that has both pending DELIVERY Advance
// entries and eligible official orders:
//   [{ instituteName, advanceCount, items: [{ key, itemId, itemName, unit,
//      advances: [...oldest first], officials: [...oldest first] }] }]
export async function GET() {
  try {
    const client = await clientPromise;
    const db = client.db("dev_oms_db");
    const col = db.collection("sellerorders");

    const advanceOrders = await col
      .find(
        { isAdvance: true, merged: { $ne: true }, status: { $in: ADVANCE_MERGE_STATUSES } },
        { projection: ADVANCE_PROJECTION },
      )
      .sort({ createdAt: 1, _id: 1 })
      .toArray();

    if (advanceOrders.length === 0) {
      return NextResponse.json([]);
    }

    const instituteNames = Array.from(new Set(advanceOrders.map((o) => o.instituteName)));
    // Only orders that can actually pair (same institute AND same item),
    // trimmed to the modal fields, read as parallel slices of the institute
    // list - Atlas throttles each single query, so one big read of every
    // order of those institutes took ~30 s.
    const itemIds = Array.from(new Set(advanceOrders.map((o) => String(o.itemId))));
    const itemIdForms: any[] = [...itemIds, ...itemIds.filter((x) => ObjectId.isValid(x)).map((x) => new ObjectId(x))];
    const slices: string[][] = Array.from({ length: Math.min(NAME_SLICES, instituteNames.length) }, () => []);
    instituteNames.forEach((n, i) => slices[i % slices.length].push(n));
    const officialOrders = (await Promise.all(slices.map((names) => col
      .find(
        {
          isAdvance: { $ne: true },
          status: { $in: OFFICIAL_MERGE_STATUSES },
          mergedFromOrderId: null,
          instituteName: { $in: names },
          itemId: { $in: itemIdForms },
        },
        { projection: OFFICIAL_PROJECTION },
      )
      .toArray()
    ))).flat().sort((x: any, y: any) =>
      new Date(x.createdAt || 0).getTime() - new Date(y.createdAt || 0).getTime() || String(x._id).localeCompare(String(y._id)));

    // itemId can be stored as either a real ObjectId or a plain string
    // depending which creation path the order went through (see
    // app/api/seller-orders/route.ts) - comparing as strings here sidesteps
    // that instead of relying on a DB-level type-sensitive match.
    const keyOf = (o: any) => `${o.instituteName}|||${String(o.itemId)}`;
    const officialsByKey = new Map<string, any[]>();
    for (const r of officialOrders) {
      const k = keyOf(r);
      if (!officialsByKey.has(k)) officialsByKey.set(k, []);
      officialsByKey.get(k)!.push(r);
    }

    const cardsByKey = new Map<string, any>();
    for (const a of advanceOrders) {
      const k = keyOf(a);
      const officials = officialsByKey.get(k);
      if (!officials || officials.length === 0) continue;
      if (!cardsByKey.has(k)) {
        cardsByKey.set(k, {
          key: k,
          instituteName: a.instituteName,
          itemId: String(a.itemId),
          itemName: a.itemName,
          unit: a.unit || "",
          advances: [],
          officials,
        });
      }
      cardsByKey.get(k).advances.push(a);
    }

    const byInstitute = new Map<string, any[]>();
    for (const card of cardsByKey.values()) {
      if (!byInstitute.has(card.instituteName)) byInstitute.set(card.instituteName, []);
      byInstitute.get(card.instituteName)!.push(card);
    }

    const groups = Array.from(byInstitute.entries())
      .map(([instituteName, items]) => ({
        instituteName,
        advanceCount: items.reduce((s, c) => s + c.advances.length, 0),
        items: items.sort((x, y) => String(x.itemName).localeCompare(String(y.itemName))),
      }))
      .sort((x, y) => x.instituteName.localeCompare(y.instituteName));

    return NextResponse.json(groups);
  } catch (error: any) {
    console.error("GET seller-orders/advance-matches error:", error);
    return NextResponse.json({ error: error.message || "Failed to check advance matches" }, { status: 500 });
  }
}
