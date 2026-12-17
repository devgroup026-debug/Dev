import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import clientPromise from "@/lib/mongodb";
import { syncFirmRates } from "@/lib/gemBids/firmRates";

const DB_NAME = "dev_oms_db";

// POST { bidId, variantPartyPercents: { [companyId]: percent } } — saved
// every time Bid Rate's BOQ Rate Variants tool (re)generates its variants,
// so the Bid Summary page (see ../../bid-summary/route.ts) can show each
// assigned firm's own Final Rate - its L1 total bumped by its own variant's
// % - without re-deriving the whole variant engine there. A firm not
// present in this map (never assigned a variant, or assigned Variant 1 -
// always exactly L1, 0%) just falls back to the plain L1 total.
export async function POST(req: Request) {
  try {
    const body = await req.json();
    const { bidId, variantPartyPercents } = body;
    if (!bidId || !ObjectId.isValid(bidId)) {
      return NextResponse.json({ error: "Valid bidId is required" }, { status: 400 });
    }
    if (!variantPartyPercents || typeof variantPartyPercents !== "object" || Array.isArray(variantPartyPercents)) {
      return NextResponse.json({ error: "variantPartyPercents must be an object" }, { status: 400 });
    }

    const clean: Record<string, number> = {};
    for (const [partyId, pct] of Object.entries(variantPartyPercents)) {
      if (!/^[a-zA-Z0-9_-]+$/.test(partyId)) continue;
      const n = Number(pct);
      if (Number.isFinite(n)) clean[partyId] = n;
    }

    // Optional { [companyId]: 1-4 } - which L each firm was given.
    const levels: Record<string, number> = {};
    const rawLevels = body.variantPartyLevels;
    if (rawLevels && typeof rawLevels === "object" && !Array.isArray(rawLevels)) {
      for (const [partyId, lv] of Object.entries(rawLevels)) {
        const n = Number(lv);
        if (clean[partyId] !== undefined && Number.isInteger(n) && n >= 1 && n <= 4) levels[partyId] = n;
      }
    }

    // Optional { [companyId]: { [itemNumber]: rate } } - L2-L4 rates typed by
    // hand in the variant table. Sent = replaces the stored set.
    let rateOverrides: Record<string, Record<string, number>> | undefined;
    const rawOv = body.partyRateOverrides;
    if (rawOv && typeof rawOv === "object" && !Array.isArray(rawOv)) {
      rateOverrides = {};
      for (const [partyId, items] of Object.entries(rawOv)) {
        if (clean[partyId] === undefined || !items || typeof items !== "object") continue;
        const m: Record<string, number> = {};
        for (const [itemNo, rate] of Object.entries(items as Record<string, unknown>)) {
          const n = Number(rate);
          if (Number.isFinite(n) && n > 0) m[String(itemNo)] = n;
        }
        if (Object.keys(m).length) rateOverrides[partyId] = m;
      }
    }

    const client = await clientPromise;
    const db = client.db(DB_NAME);
    const setDoc: Record<string, unknown> = { boqVariantPartyPercents: clean, boqVariantPartyLevels: levels };
    if (rateOverrides) setDoc.boqVariantPartyRateOverrides = rateOverrides;
    await db.collection("gem_bids").updateOne({ _id: new ObjectId(bidId) }, { $set: setDoc });

    // Save each assigned firm's own final rates (L1 + its variant %) under its
    // name. `items` (the Rate column as currently on screen) is optional - when
    // sent, it wins over the last saved boqRates so an unsaved edit isn't missed.
    const items = Array.isArray(body.items) ? body.items : undefined;
    const firmRatesSaved = await syncFirmRates(db, { _id: new ObjectId(bidId) }, { percents: clean, items, rateOverrides });

    return NextResponse.json({ success: true, firmRatesSaved });
  } catch (error: any) {
    console.error("GeM bid variant-percents save error:", error);
    return NextResponse.json({ error: error.message || "Failed to save variant percents" }, { status: 500 });
  }
}
