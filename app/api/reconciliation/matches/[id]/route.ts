import { NextResponse } from "next/server";
import clientPromise from "@/lib/mongodb";
import { ObjectId } from "mongodb";
import mongoose from "mongoose";
import { MONGOOSE_OPTS } from "@/lib/mongoOptions";
import Seller from "@/models/Seller";
import SellerOrder from "@/models/SellerOrder";
import MatchFeedbackLog from "@/models/MatchFeedbackLog";
import {
  reinforceOnConfirm,
  learnFromDeductionCorrection,
  learnFromRejection,
} from "@/lib/reconciliation/learningEngine";
import { applyPaymentToBill, reversePaymentFromBill, applyComboPayment } from "@/lib/reconciliation/paymentEngine";
import { comboSignature } from "@/lib/reconciliation/matchingEngine";
import { undoDDRefund } from "@/lib/ddRefundMatch";

// Reasons a credited transaction is never going to be a bill payment at all,
// so it shouldn't keep being offered up for institute/bill matching.
export const TAG_VALUES = ["LAST_FY", "TDS", "DIVIDEND_INTEREST", "DD_CANCELLED", "OTHER"] as const;

async function connectMongoose() {
  await clientPromise;
  if (mongoose.connection.readyState !== 1) {
    await mongoose.connect(process.env.MONGODB_URI as string, MONGOOSE_OPTS);
  }
}

// Detail drawer for a single match: the credited transaction itself plus the
// full line-item detail (item name, qty, rate, total) for every bill it's
// matched against - a combo match resolves to more than one SellerOrder here.
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    if (!ObjectId.isValid(id)) {
      return NextResponse.json({ error: "Invalid match id" }, { status: 400 });
    }

    await connectMongoose();
    const client = await clientPromise;
    const db = client.db();

    const match = await db.collection("bank_reconciliation_matches").findOne({ _id: new ObjectId(id) });
    if (!match) return NextResponse.json({ error: "Match not found" }, { status: 404 });

    const billIds: string[] = (match.billIds || []).filter((bid: string) => ObjectId.isValid(bid));
    const bills = billIds.length
      ? await db
          .collection("sellerorders")
          .find({ _id: { $in: billIds.map((bid) => new ObjectId(bid)) } })
          .project({
            orderNo: 1,
            itemName: 1,
            reQty: 1,
            unit: 1,
            rate: 1,
            totalAmount: 1,
            paidAmount: 1,
            contractDate: 1,
            contractNo: 1,
          })
          .toArray()
      : [];

    return NextResponse.json({ match, bills });
  } catch (error: any) {
    console.error("Reconciliation match GET error:", error);
    return NextResponse.json({ error: error.message || "Failed to load match detail" }, { status: 500 });
  }
}

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    if (!ObjectId.isValid(id)) {
      return NextResponse.json({ error: "Invalid match id" }, { status: 400 });
    }

    await connectMongoose();
    const client = await clientPromise;
    const db = client.db();
    const matchesCollection = db.collection("bank_reconciliation_matches");

    const body = await req.json();
    const { action, correctedType, deductionAmount, deductionReason, tag, userName } = body;

    if (!["confirm", "reject", "reverse", "tag", "untag"].includes(action)) {
      return NextResponse.json({ error: "action must be confirm, reject, reverse, tag or untag" }, { status: 400 });
    }

    const match = await matchesCollection.findOne({ _id: new ObjectId(id) });
    if (!match) return NextResponse.json({ error: "Match not found" }, { status: 404 });

    // ============================================================
    // TAG — mark a credit as not a bill payment at all (TDS refund, DD
    // cancellation, bank interest, an old financial year's leftover, etc.),
    // so it stops being swept into institute/bill auto-matching on every
    // future Run Matching pass. Moves it out of "pending" entirely into its
    // own "excluded" status/tab rather than just hiding it, so it stays
    // auditable instead of silently vanishing.
    // ============================================================
    if (action === "tag") {
      if (match.status !== "pending" && match.status !== "rejected") {
        return NextResponse.json({ error: "Only a pending or rejected match can be tagged" }, { status: 400 });
      }
      if (!TAG_VALUES.includes(tag)) {
        return NextResponse.json({ error: `tag must be one of: ${TAG_VALUES.join(", ")}` }, { status: 400 });
      }
      await matchesCollection.updateOne(
        { _id: match._id },
        { $set: { status: "excluded", tag, taggedBy: userName || "", updatedAt: new Date() } }
      );
      const updated = await matchesCollection.findOne({ _id: match._id });
      return NextResponse.json(updated);
    }

    // UNTAG — send it back to Pending Review for a fresh Run Matching pass
    // (e.g. tagged by mistake).
    if (action === "untag") {
      if (match.status !== "excluded") {
        return NextResponse.json({ error: "Only an excluded match can be untagged" }, { status: 400 });
      }
      // This credit had closed a DD - that DD is open again.
      if (match.ddEntryId) {
        const problem = await undoDDRefund(db, String(match.ddEntryId));
        if (problem) console.warn("Untag: DD not reopened:", problem);
      }
      await matchesCollection.updateOne(
        { _id: match._id },
        { $set: { status: "pending", updatedAt: new Date() }, $unset: { tag: "", taggedBy: "" } }
      );
      const updated = await matchesCollection.findOne({ _id: match._id });
      return NextResponse.json(updated);
    }

    // ============================================================
    // CONFIRM
    // ============================================================
    if (action === "confirm") {
      if (match.status !== "pending") {
        return NextResponse.json({ error: "Only a pending match can be confirmed" }, { status: 400 });
      }
      if (!match.sellerId) {
        return NextResponse.json(
          { error: "This transaction has no institute assigned yet — resolve it first" },
          { status: 400 }
        );
      }

      // The same bank credit can't be posted twice - a leftover duplicate row
      // of an already-confirmed credit once got confirmed again against other
      // bills, counting one payment two times.
      if (match.transactionKey) {
        const alreadyPosted = await matchesCollection.findOne({
          transactionKey: match.transactionKey,
          _id: { $ne: match._id },
          status: "confirmed",
        });
        if (alreadyPosted) {
          await matchesCollection.deleteOne({ _id: match._id, status: { $in: ["pending", "rejected"] } });
          return NextResponse.json(
            {
              error: `This payment is already confirmed (${(alreadyPosted.billNos || []).join(", ") || alreadyPosted.instituteName || "link only"}). The duplicate entry was removed - refresh the page.`,
            },
            { status: 409 }
          );
        }
      }

      // Reserve the row first (atomic pending -> confirmed) so a concurrent
      // confirm/reject can't double-apply the payment to the underlying bill(s).
      const reserved = await matchesCollection.findOneAndUpdate(
        { _id: match._id, status: "pending" },
        { $set: { status: "confirmed", confirmedAt: new Date(), confirmedBy: userName || "" } }
      );
      if (!reserved) {
        return NextResponse.json({ error: "This match was already processed" }, { status: 409 });
      }

      const finalType = correctedType !== undefined ? correctedType : match.suggestedType;
      const finalDeductionAmount =
        deductionAmount !== undefined ? Number(deductionAmount) : match.deductionAmount || 0;

      // Populated only for a combo (multi-bill) confirm, so the cluster-pattern
      // learning hook below can record the gap between the orders it settled.
      let comboOrderDates: string[] = [];
      let appliedPayments: { billId: string; amount: number; deduction: number }[] = [];

      try {
        if (!match.billIds || match.billIds.length === 0) {
          // Link-only confirm - the credit is now attributed to this institute,
          // but there's no specific bill to post the payment against (e.g. an
          // advance/unallocated credit). Nothing to apply, just record it.
        } else if (match.billIds.length === 1) {
          await applyPaymentToBill(
            match.billIds[0],
            match.creditedAmount,
            finalDeductionAmount,
            finalType || null,
            deductionReason ?? match.deductionReason ?? ""
          );
          appliedPayments = [{ billId: match.billIds[0], amount: match.creditedAmount, deduction: finalDeductionAmount }];
        } else {
          // Combination match: distribute the credited amount + any classified deduction
          // proportionally across the bills by their remaining-amount share, so a
          // cluster-combo-with-deduction match settles each bill correctly instead of
          // silently absorbing the deduction as if the full remaining amount was paid.
          const result = await applyComboPayment(
            match.billIds,
            match.creditedAmount,
            finalDeductionAmount,
            finalType || null,
            deductionReason ?? match.deductionReason ?? ""
          );
          comboOrderDates = result.contractDates;
          appliedPayments = result.applied;
        }
      } catch (applyError: any) {
        // applyPaymentToBill/applyComboPayment refused (would overpay a bill -
        // most likely it was already settled by a different match). The row
        // was already reserved as "confirmed" above to block a concurrent
        // double-apply; undo that reservation so it's back to pending instead
        // of stuck confirmed with no payment actually applied.
        await matchesCollection.updateOne(
          { _id: match._id, status: "confirmed" },
          { $set: { status: "pending", updatedAt: new Date() }, $unset: { confirmedAt: "", confirmedBy: "" } }
        );
        return NextResponse.json({ error: applyError.message || "Failed to apply payment" }, { status: 409 });
      }

      await matchesCollection.updateOne(
        { _id: match._id },
        {
          $set: {
            correctedType: finalType || null,
            deductionAmount: finalDeductionAmount,
            deductionReason: deductionReason ?? match.deductionReason ?? "",
            updatedAt: new Date(),
            // Exactly what this confirm posted to each bill, so Reverse can
            // take back this payment only - not other payments on the same bill.
            ...(appliedPayments.length ? { appliedPayments } : {}),
          },
        }
      );
      // Any other copy of this same bank credit is now stale.
      if (match.transactionKey) {
        await matchesCollection.deleteMany({
          transactionKey: match.transactionKey,
          _id: { $ne: match._id },
          status: { $in: ["pending", "rejected"] },
        });
      }

      const seller = await Seller.findById(match.sellerId);
      if (seller && match.billIds.length === 1) {
        const feedbackCtx = {
          firmId: match.firmId,
          firmCode: match.firmCode,
          transactionDescription: match.transactionDescription,
          billAmount: match.billAmount,
          creditedAmount: match.creditedAmount,
          deductionAmount: finalDeductionAmount,
          userName,
        };
        if (finalType && match.suggestedType && finalType !== match.suggestedType) {
          await learnFromDeductionCorrection(seller, {
            ...feedbackCtx,
            suggestedType: match.suggestedType,
            correctedType: finalType,
          });
        } else {
          await reinforceOnConfirm(seller, {
            ...feedbackCtx,
            matchedKeyword: match.matchedKeyword,
            deductionType: finalType || null,
          });
        }
      } else if (seller) {
        // Combination match: reinforce the keyword's confidence, the deduction profile
        // (now that combos can carry one), and the cluster/gap pattern from the orders
        // this payment settled together.
        await reinforceOnConfirm(seller, {
          firmId: match.firmId,
          firmCode: match.firmCode,
          transactionDescription: match.transactionDescription,
          billAmount: match.billAmount,
          creditedAmount: match.creditedAmount,
          deductionAmount: finalDeductionAmount,
          matchedKeyword: match.matchedKeyword,
          deductionType: finalDeductionAmount > 0 ? finalType || null : null,
          clusterOrderDates: comboOrderDates,
          userName,
        });
      }

      const updated = await matchesCollection.findOne({ _id: match._id });
      return NextResponse.json(updated);
    }

    // ============================================================
    // REJECT
    // ============================================================
    if (action === "reject") {
      if (match.status !== "pending") {
        return NextResponse.json({ error: "Only a pending match can be rejected" }, { status: 400 });
      }

      // Records which bill(s) this specific suggestion pointed at, so the next
      // "Run Matching" pass can rule it out for THIS transaction and try
      // again, instead of either re-suggesting the exact same wrong match or
      // abandoning the transaction entirely (previously rejected meant
      // "final" - never reconsidered, never manually reassignable). A single
      // rejected bill really is the wrong bill, so it's blacklisted outright
      // (rejectedBillIds). A rejected COMBO is different: only that specific
      // SET was wrong, not necessarily every bill in it - blacklisting each
      // member individually made a later, genuinely different combo that
      // happens to share one of those bills permanently unfindable too
      // (confirmed live: GANDHIDHAM ITI's real 12-bill combo includes two
      // bills that had only ever been wrong as part of an earlier, smaller,
      // rejected combo). So a combo rejection is remembered by its exact
      // signature (rejectedComboSignatures) instead.
      const rejectedBillIds = match.billIds || [];
      const updateOps: any = { $set: { status: "rejected", updatedAt: new Date() } };
      if (rejectedBillIds.length === 1) {
        updateOps.$addToSet = { rejectedBillIds: rejectedBillIds[0] };
      } else if (rejectedBillIds.length > 1) {
        updateOps.$addToSet = { rejectedComboSignatures: comboSignature(rejectedBillIds) };
      }
      const reserved = await matchesCollection.findOneAndUpdate(
        { _id: match._id, status: "pending" },
        updateOps
      );
      if (!reserved) {
        return NextResponse.json({ error: "This match was already processed" }, { status: 409 });
      }

      if (match.sellerId) {
        const seller = await Seller.findById(match.sellerId);
        if (seller) {
          await learnFromRejection(seller, {
            firmId: match.firmId,
            firmCode: match.firmCode,
            transactionDescription: match.transactionDescription,
            matchedKeyword: match.matchedKeyword,
            isAmbiguous: !!match.isAmbiguous,
            userName,
          });
        }
      } else {
        await MatchFeedbackLog.create({
          firmId: match.firmId,
          firmCode: match.firmCode,
          transactionDescription: match.transactionDescription,
          action: "reject",
          userName,
        });
      }

      const updated = await matchesCollection.findOne({ _id: match._id });
      return NextResponse.json(updated);
    }

    // ============================================================
    // REVERSE (undo a confirmed match)
    // ============================================================
    if (match.status !== "confirmed") {
      return NextResponse.json({ error: "Only a confirmed match can be reversed" }, { status: 400 });
    }

    const reserved = await matchesCollection.findOneAndUpdate(
      { _id: match._id, status: "confirmed" },
      { $set: { status: "pending", updatedAt: new Date() }, $unset: { confirmedAt: "", confirmedBy: "" } }
    );
    if (!reserved) {
      return NextResponse.json({ error: "This match was already processed" }, { status: 409 });
    }

    if (Array.isArray(match.appliedPayments) && match.appliedPayments.length > 0) {
      // Take back exactly what this confirm posted, bill by bill.
      for (const p of match.appliedPayments) {
        await reversePaymentFromBill(p.billId, Number(p.amount) || 0, Number(p.deduction) || 0);
      }
      await matchesCollection.updateOne({ _id: match._id }, { $unset: { appliedPayments: "" } });
    } else if (match.billIds && match.billIds.length === 1) {
      await reversePaymentFromBill(match.billIds[0], match.creditedAmount, match.deductionAmount || 0);
    } else if (match.billIds && match.billIds.length > 1) {
      // Older confirms didn't record their per-bill split; clearing each
      // bill's payment is the only option for those.
      for (const billId of match.billIds) {
        const bill = await SellerOrder.findById(billId);
        if (!bill) continue;
        await reversePaymentFromBill(billId, bill.paidAmount || 0, bill.deductionAmount || 0);
      }
    }

    await MatchFeedbackLog.create({
      firmId: match.firmId,
      firmCode: match.firmCode,
      instituteName: match.instituteName,
      sellerId: match.sellerId,
      transactionDescription: match.transactionDescription,
      billAmount: match.billAmount,
      creditedAmount: match.creditedAmount,
      deductionAmount: match.deductionAmount,
      action: "reverse",
      userName,
    });

    const updated = await matchesCollection.findOne({ _id: match._id });
    return NextResponse.json(updated);
  } catch (error: any) {
    console.error("Reconciliation match PATCH error:", error);
    return NextResponse.json({ error: error.message || "Failed to update match" }, { status: 500 });
  }
}
