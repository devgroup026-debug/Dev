import { NextResponse } from "next/server";
import clientPromise from "@/lib/mongodb";
import { denyUnlessPermission } from "@/lib/auth";
import { conversionFromName, normUnit, UNIT_PERMISSION, type UnitConversion } from "@/lib/unitConversion";

// Conversions written inside item names ("... (1MTR=3.9 KG)") that the item
// doesn't have as a unit conversion yet (Stock page -> Fill Units from Names).
// GET  - preview list, changes nothing.
// POST { skus: [] } - adds the name's conversion to those items.
// Boss or the "stockUnits" permission.

type Row = { sku: string; itemName: string; unit: string; suggestion: UnitConversion };

async function suggestions(): Promise<Row[]> {
  const db = (await clientPromise).db("dev_oms_db");
  const docs = await db
    .collection("stock")
    .find(
      { hidden: { $ne: true }, mergedInto: { $exists: false }, itemName: /1\s*[A-Za-z]+\s*=\s*\d/ },
      { projection: { sku: 1, itemName: 1, unit: 1, unitConversions: 1 } },
    )
    .toArray();
  const out: Row[] = [];
  for (const d of docs) {
    const s = conversionFromName(d.itemName, d.unit);
    if (!s) continue;
    const has = (d.unitConversions || []).some((c: UnitConversion) => normUnit(c.unit) === s.unit);
    if (!has) out.push({ sku: d.sku, itemName: d.itemName, unit: normUnit(d.unit), suggestion: s });
  }
  return out.sort((a, b) => a.itemName.localeCompare(b.itemName));
}

export async function GET(req: Request) {
  const denied = await denyUnlessPermission(req, UNIT_PERMISSION);
  if (denied) return denied;
  try {
    return NextResponse.json({ rows: await suggestions() });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Failed" }, { status: 500 });
  }
}

export async function POST(req: Request) {
  const denied = await denyUnlessPermission(req, UNIT_PERMISSION);
  if (denied) return denied;
  try {
    const body = await req.json();
    const wanted = new Set<string>((Array.isArray(body.skus) ? body.skus : []).map((s: unknown) => String(s)));
    if (wanted.size === 0) return NextResponse.json({ error: "Select at least one item" }, { status: 400 });
    const db = (await clientPromise).db("dev_oms_db");
    // Re-worked out here (not taken from the page) so only the name's own value is written.
    const rows = (await suggestions()).filter((r) => wanted.has(r.sku));
    for (const r of rows) {
      const filter = { sku: r.sku, "unitConversions.unit": { $ne: r.suggestion.unit } };
      await db.collection("stock").updateOne(filter, { $push: { unitConversions: r.suggestion } } as never);
      await db.collection("items").updateOne(filter, { $push: { unitConversions: r.suggestion } } as never);
    }
    return NextResponse.json({ updated: rows.length });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Failed" }, { status: 500 });
  }
}
