import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import clientPromise from "@/lib/mongodb";
import { RESULT_OPTIONS, RESULT_TO_TENDER_STATUS } from "@/lib/gemBids/bidSummaryOptions";

const DB_NAME = "dev_oms_db";

// GET — one bid-level row per party actually assigned to it (selectedPartyIds,
// falling back to the older selectedPartyId), for the Bid Summary page: Bid
// No, last date, item, the institute guess (resolved client-side, same as
// Final Rates), evaluation/RA type and, per firm, its own Result/Remark
// (summaryByParty, keyed by that firm's company _id) and Final Rate - the
// grand total of this bid's saved rates, bumped by that firm's own BOQ Rate
// Variant % if Document Maker's Variant tab assigned one (boqVariantPartyPercents,
// see boq/save-variants/route.ts) or just the plain L1 total otherwise, since
// variant 1/no-variant-assigned both mean "exactly what was filled in Rate".
// Scoped to bids_to_fill + submitted_bids - raw new/fetched scrape data has
// no firm/result to summarize yet, and a deleted bid is gone either way.
export async function GET() {
  try {
    const client = await clientPromise;
    const db = client.db(DB_NAME);
    const bids = await db
      .collection("gem_bids")
      .find(
        {
          deletedAt: { $exists: false },
          // Bids to Fill / Submitted, plus any bid whose firm rates were saved
          // from Bid Rate (Save Rates / BOQ Rate Variants party select).
          $or: [
            { currentSection: { $in: ["bids_to_fill", "submitted_bids"] } },
            { firmRates: { $exists: true, $nin: [null, {}] } },
          ],
        },
        {
          projection: {
            bidNo: 1,
            bidLink: 1,
            currentSection: 1,
            bidEndDateTime: 1,
            items: 1,
            address: 1,
            evaluationMethod: 1,
            bidToRaEnabled: 1,
            raQualificationRule: 1,
            selectedPartyIds: 1,
            selectedPartyId: 1,
            boqRates: 1,
            boqVariantPartyPercents: 1,
            boqVariantPartyLevels: 1,
            firmRates: 1,
            summaryByParty: 1,
          },
        }
      )
      .toArray();

    const result = bids.map((b: any) => {
      const selected: string[] = b.selectedPartyIds?.length ? b.selectedPartyIds : b.selectedPartyId ? [b.selectedPartyId] : [];
      // Every firm with a saved final rate gets its own row too - e.g. the L2
      // party picked in BOQ Rate Variants, even if not a selected party.
      const savedFirmIds = Object.keys(b.firmRates || {});
      const partyIds: string[] = [...new Set([...selected, ...savedFirmIds])];
      const percentByParty: Record<string, number> = {};
      const levelByParty: Record<string, number> = {};
      const manualByParty: Record<string, number> = {};
      for (const [pid, lv] of Object.entries(b.boqVariantPartyLevels || {})) {
        if (savedFirmIds.includes(pid)) levelByParty[pid] = Number(lv) || 0;
      }
      const savedAtByParty: Record<string, string> = {};
      for (const pid of savedFirmIds) {
        percentByParty[pid] = Number(b.firmRates[pid]?.percent) || 0;
        if (Number(b.firmRates[pid]?.manualCount) > 0) manualByParty[pid] = Number(b.firmRates[pid].manualCount);
        const at = b.firmRates[pid]?.savedAt;
        if (at) savedAtByParty[pid] = new Date(at).toISOString();
      }
      const percents: Record<string, number> = b.boqVariantPartyPercents || {};
      const baseTotal = (b.boqRates || []).reduce((sum: number, r: any) => {
        const qty = parseFloat(r.quantity) || 0;
        const rate = parseFloat(r.rate) || 0;
        return sum + qty * rate;
      }, 0);
      const finalRateByParty: Record<string, number> = {};
      for (const pid of partyIds) {
        const pct = percents[pid] || 0;
        // saved firm-wise final rate (see lib/gemBids/firmRates.ts) wins; the
        // percent maths below is only for bids saved before firmRates existed
        const saved = b.firmRates?.[pid]?.grandTotal;
        if (typeof saved === "number") {
          finalRateByParty[pid] = saved;
          continue;
        }
        finalRateByParty[pid] = pct
          ? (b.boqRates || []).reduce((sum: number, r: any) => {
              const qty = parseFloat(r.quantity) || 0;
              const rate = parseFloat(r.rate) || 0;
              return sum + qty * (rate * (1 + pct / 100));
            }, 0)
          : baseTotal;
      }
      return {
        _id: b._id,
        bidNo: b.bidNo,
        bidLink: b.bidLink || "",
        currentSection: b.currentSection || "",
        savedFirmIds,
        percentByParty,
        levelByParty,
        manualByParty,
        savedAtByParty,
        bidEndDateTime: b.bidEndDateTime || "",
        items: b.items || "",
        address: b.address || "",
        evaluationMethod: b.evaluationMethod || "",
        bidToRaEnabled: b.bidToRaEnabled || "",
        raQualificationRule: b.raQualificationRule || "",
        partyIds,
        hasRates: (b.boqRates || []).some((r: any) => String(r.rate || "").trim()),
        baseTotal,
        finalRateByParty,
        summaryByParty: b.summaryByParty || {},
      };
    });

    return NextResponse.json(result);
  } catch (error: any) {
    console.error("GeM bid summary error:", error);
    return NextResponse.json({ error: error.message || "Failed to load bid summary" }, { status: 500 });
  }
}

// PATCH { bidId, partyId, result?, remark? } — updates just that one firm's
// Result and/or Remark on this bid (summaryByParty.<partyId>, a per-firm map
// rather than a single bid-level field, since the same bid can be submitted
// under several of our own firms at once and each one's own evaluation can
// land differently - see page.tsx's own comment for the full reasoning).
export async function PATCH(req: Request) {
  try {
    const body = await req.json();
    const { bidId, partyId, result, remark } = body;
    if (!bidId || !ObjectId.isValid(bidId)) {
      return NextResponse.json({ error: "Valid bidId is required" }, { status: 400 });
    }
    if (!partyId || typeof partyId !== "string" || !/^[a-zA-Z0-9_-]+$/.test(partyId)) {
      return NextResponse.json({ error: "Valid partyId is required" }, { status: 400 });
    }
    if (result !== undefined && result !== "" && !RESULT_OPTIONS.includes(result)) {
      return NextResponse.json({ error: "Invalid result value" }, { status: 400 });
    }

    const setDoc: Record<string, any> = {};
    if (result !== undefined) setDoc[`summaryByParty.${partyId}.result`] = result;
    if (remark !== undefined) setDoc[`summaryByParty.${partyId}.remark`] = String(remark);
    if (Object.keys(setDoc).length === 0) {
      return NextResponse.json({ error: "Nothing to update" }, { status: 400 });
    }

    const client = await clientPromise;
    const db = client.db(DB_NAME);
    const res = await db.collection("gem_bids").updateOne({ _id: new ObjectId(bidId) }, { $set: setDoc });
    if (res.matchedCount === 0) {
      return NextResponse.json({ error: "Bid not found" }, { status: 404 });
    }

    // Result change -> same tender status on this firm's DD(s) for this bid
    // in the DD Ledger (tenderReference = bid no, firm via its bank account).
    let ddUpdated = 0;
    const tenderStatus = result ? RESULT_TO_TENDER_STATUS[result] : undefined;
    if (tenderStatus) {
      try {
        const bid = await db.collection("gem_bids").findOne({ _id: new ObjectId(bidId) }, { projection: { bidNo: 1 } });
        const company = ObjectId.isValid(partyId)
          ? await db.collection("companies").findOne({ _id: new ObjectId(partyId) }, { projection: { firmCode: 1 } })
          : null;
        const firmCode = String(company?.firmCode || "").trim().toUpperCase();
        const bidNo = String(bid?.bidNo || "").trim();
        if (bidNo && firmCode) {
          const accountIds = (
            await db.collection("firmbankaccounts").find({ firmCode }, { projection: { _id: 1 } }).toArray()
          ).map((a) => a._id);
          if (accountIds.length) {
            const escaped = bidNo.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
            const upd = await db.collection("ddentries").updateMany(
              {
                tenderReference: { $regex: `^\\s*${escaped}\\s*$`, $options: "i" },
                firmBankAccount: { $in: accountIds },
                tenderStatus: { $ne: tenderStatus },
              },
              { $set: { tenderStatus, updatedAt: new Date() } }
            );
            ddUpdated = upd.modifiedCount;
          }
        }
      } catch (e) {
        console.error("DD tender status sync failed:", e);
      }
    }

    return NextResponse.json({ success: true, ddUpdated });
  } catch (error: any) {
    console.error("GeM bid summary update error:", error);
    return NextResponse.json({ error: error.message || "Failed to update" }, { status: 500 });
  }
}
