import { NextResponse } from "next/server";
import mongoose from "mongoose";
import { MONGOOSE_OPTS } from "@/lib/mongoOptions";
import { ObjectId } from "mongodb";
import clientPromise from "@/lib/mongodb";
import DDEntry, { TENDER_STATUSES } from "@/models/DDEntry";
import Seller from "@/models/Seller";
import { pushBidResultToBidSummary, pushTenderStatusToBidSummary, tenderStatusFromBidSummary } from "@/lib/gemBids/ddTenderSync";
import { RESULT_OPTIONS, RESULT_TO_TENDER_STATUS } from "@/lib/gemBids/bidSummaryOptions";

async function connectMongoose() {
  await clientPromise;
  if (mongoose.connection.readyState !== 1) {
    await mongoose.connect(process.env.MONGODB_URI as string, MONGOOSE_OPTS);
  }
}

// Enforced status lifecycle - only these forward moves are allowed via this
// route. "refund_credited" is deliberately excluded here: it can only be
// reached through /api/dd-entries/[id]/confirm-match, so it's never set
// without a matched bank statement entry attached.
const ALLOWED_TRANSITIONS: Record<string, string[]> = {
  issued: ["sent"],
  sent: ["pending_return", "returned_cancelled"],
  pending_return: ["returned_cancelled"],
  returned_cancelled: [],
  refund_credited: [],
};

// GET /api/dd-entries/:id
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    if (!ObjectId.isValid(id)) return NextResponse.json({ error: "Invalid id" }, { status: 400 });
    await connectMongoose();

    const entry = await DDEntry.findById(id).populate("firmBankAccount").populate("seller", "instituteName").lean();
    if (!entry) return NextResponse.json({ error: "DD entry not found" }, { status: 404 });
    return NextResponse.json(entry);
  } catch (error: any) {
    console.error("DD entry GET error:", error);
    return NextResponse.json({ error: error.message || "Failed to load DD entry" }, { status: 500 });
  }
}

// PUT /api/dd-entries/:id — edits + status/tenderStatus transitions.
export async function PUT(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    if (!ObjectId.isValid(id)) return NextResponse.json({ error: "Invalid id" }, { status: 400 });
    await connectMongoose();

    const body = await req.json();
    const entry = await DDEntry.findById(id);
    if (!entry) return NextResponse.json({ error: "DD entry not found" }, { status: 404 });

    const update: any = {};

    // Plain field edits (allowed at any stage — correcting a typo shouldn't
    // require walking the status machine).
    if (body.ddNumber !== undefined) update.ddNumber = String(body.ddNumber).trim();
    if (body.ddDate !== undefined) update.ddDate = new Date(body.ddDate);
    if (body.amount !== undefined) update.amount = Number(body.amount);
    if (body.payeeName !== undefined) update.payeeName = String(body.payeeName).trim();
    if (body.firmBankAccount !== undefined) update.firmBankAccount = body.firmBankAccount;
    if (body.seller !== undefined) {
      if (body.seller) {
        const institute = await Seller.findById(body.seller);
        if (!institute) return NextResponse.json({ error: "seller (institute) not found." }, { status: 404 });
      }
      update.seller = body.seller || null;
    }
    if (body.tenderReference !== undefined) update.tenderReference = String(body.tenderReference).trim();
    if (body.purpose !== undefined) update.purpose = body.purpose;
    if (body.issuanceCharge !== undefined) update.issuanceCharge = Number(body.issuanceCharge) || 0;
    if (body.notes !== undefined) update.notes = body.notes;
    if (body.scannedDocumentUrl !== undefined) update.scannedDocumentUrl = body.scannedDocumentUrl;
    if (body.courierSentDate !== undefined) update.courierSentDate = body.courierSentDate ? new Date(body.courierSentDate) : null;
    if (body.courierTrackingNumber !== undefined) update.courierTrackingNumber = body.courierTrackingNumber;

    // Tender outcome is a separate axis from the DD's own status - can be
    // updated any time (this is what the Pending Return Report watches for).
    if (body.tenderStatus !== undefined) {
      if (!TENDER_STATUSES.includes(body.tenderStatus)) {
        return NextResponse.json({ error: `tenderStatus must be one of: ${TENDER_STATUSES.join(", ")}` }, { status: 400 });
      }
      update.tenderStatus = body.tenderStatus;
      // A plain Tender Status pick drops a Result that no longer matches it.
      if (RESULT_TO_TENDER_STATUS[entry.bidResult || ""] !== body.tenderStatus) update.bidResult = "";
    }

    // Result picked from the same list as Bid Summary ("" = none) -> Tender Status follows.
    if (body.bidResult !== undefined) {
      const r = String(body.bidResult || "");
      if (r && !RESULT_OPTIONS.includes(r)) {
        return NextResponse.json({ error: `bidResult must be one of: ${RESULT_OPTIONS.join(", ")}` }, { status: 400 });
      }
      update.bidResult = r;
      update.tenderStatus = r ? RESULT_TO_TENDER_STATUS[r] : "ongoing";
    }

    // DD lifecycle status - forward-only, one step at a time (see ALLOWED_TRANSITIONS).
    if (body.status !== undefined && body.status !== entry.status) {
      const allowed = ALLOWED_TRANSITIONS[entry.status] || [];
      if (!allowed.includes(body.status)) {
        return NextResponse.json(
          {
            error:
              body.status === "refund_credited"
                ? "refund_credited can only be set by confirming a bank statement match — use POST /api/dd-entries/:id/confirm-match."
                : `Cannot move from "${entry.status}" to "${body.status}". Allowed next step(s): ${allowed.length ? allowed.join(", ") : "none (terminal status)"}.`,
          },
          { status: 400 }
        );
      }
      update.status = body.status;

      // A sent DD always carries a courier date - an empty/invalid date from
      // the form used to be saved as null, leaving "SENT" rows with no date.
      if (body.status === "sent") {
        const d = update.courierSentDate;
        if (!d || isNaN(new Date(d).getTime())) update.courierSentDate = entry.courierSentDate || new Date();
      }
      if (body.status === "returned_cancelled") {
        update.returnedDate = body.returnedDate ? new Date(body.returnedDate) : new Date();
        // Cancellation charge is entered right here, alongside the status
        // change, per the Bank Charges Tracking requirement.
        if (body.cancellationCharge !== undefined) {
          update.cancellationCharge = Number(body.cancellationCharge) || 0;
        }
      }
    }

    const resultPicked = update.bidResult !== undefined && body.bidResult !== undefined;
    const statusPicked = !resultPicked && update.tenderStatus !== undefined && update.tenderStatus !== entry.tenderStatus;
    const linkChanged =
      (update.tenderReference !== undefined && update.tenderReference !== entry.tenderReference) ||
      (update.firmBankAccount !== undefined && String(update.firmBankAccount) !== String(entry.firmBankAccount));

    Object.assign(entry, update);
    await entry.save();

    // Keep Bid Summary and the DD Ledger in step (see lib/gemBids/ddTenderSync.ts).
    try {
      const db = (await clientPromise).db("dev_oms_db");
      if (resultPicked) {
        // Result chosen here -> the same Result in Bid Summary (and this firm's other DDs for the bid).
        await pushBidResultToBidSummary(db, entry.tenderReference, entry.firmBankAccount, entry.bidResult || "");
      } else if (statusPicked) {
        // Tender Status chosen here -> Bid Summary Result (and this firm's other DDs for the bid).
        await pushTenderStatusToBidSummary(db, entry.tenderReference, entry.firmBankAccount, entry.tenderStatus);
      } else if (linkChanged) {
        // Bid no / firm corrected -> take the Tender Status from Bid Summary.
        const fromBid = await tenderStatusFromBidSummary(db, entry.tenderReference, entry.firmBankAccount);
        if (fromBid) {
          entry.tenderStatus = fromBid.tenderStatus;
          entry.bidResult = fromBid.bidResult;
          await entry.save();
        }
      }
    } catch (e) {
      console.error("Bid Summary / DD tender status sync failed:", e);
    }

    return NextResponse.json(entry);
  } catch (error: any) {
    console.error("DD entry PUT error:", error);
    return NextResponse.json({ error: error.message || "Failed to update DD entry" }, { status: 500 });
  }
}
