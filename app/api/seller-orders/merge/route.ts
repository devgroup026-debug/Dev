import { NextResponse } from "next/server";
import mongoose from "mongoose";
import dbConnect from "@/lib/dbConnect";
import SellerOrder from "@/models/SellerOrder";
import { ADVANCE_MERGE_STATUSES, OFFICIAL_MERGE_STATUSES, allocateAdvanceQty, normalizeInstitute } from "@/lib/advanceMerge";

class MergeError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}

const round2 = (n: number) => Math.round(n * 100) / 100;

// POST /api/seller-orders/merge
// body: { newOrderId, advanceOrderIds: [...] }   (legacy: { newOrderId, advanceOrderId })
//
// One official order absorbs one or more DELIVERY Advance entries of the same
// institute + item, oldest Advance first:
//   - an Advance whose whole qty is used is deleted (its data now lives on the
//     official order, as before);
//   - if the Advances add up to more than the official qty, the surplus stays
//     pending on the latest Advance touched (its qty/amount are reduced) and
//     any later ticked Advance is left as it was;
//   - the official order moves TO CHECK -> DELIVERY (FULFILLED stays
//     FULFILLED), takes the advance delivery date / transport if it has none,
//     and records which Advance gave how much in advanceMerges.
// Stock is not touched: it was already deducted when the Advance shipped.
// All writes happen in one transaction.
export async function POST(req: Request) {
  try {
    await dbConnect();
    const body = await req.json();
    const newOrderId = String(body.newOrderId || "");
    const advanceOrderIds: string[] = Array.from(new Set(
      (Array.isArray(body.advanceOrderIds) ? body.advanceOrderIds : [body.advanceOrderId])
        .filter(Boolean).map((x: any) => String(x)),
    ));

    if (!newOrderId || advanceOrderIds.length === 0) {
      return NextResponse.json({ error: "newOrderId and at least one advance order are required" }, { status: 400 });
    }
    if (advanceOrderIds.includes(newOrderId)) {
      return NextResponse.json({ error: "Cannot merge an order with itself" }, { status: 400 });
    }
    if (![newOrderId, ...advanceOrderIds].every((id) => mongoose.Types.ObjectId.isValid(id))) {
      return NextResponse.json({ error: "Invalid order id" }, { status: 400 });
    }

    const session = await mongoose.startSession();
    let result: any = null;
    try {
      await session.withTransaction(async () => {
        const newOrder: any = await SellerOrder.findById(newOrderId).session(session);
        const advances: any[] = await SellerOrder.find({ _id: { $in: advanceOrderIds } }).session(session);

        if (!newOrder) throw new MergeError("Official order not found", 404);
        if (advances.length !== advanceOrderIds.length) throw new MergeError("Advance order not found", 404);
        if (newOrder.isAdvance) throw new MergeError(`${newOrder.orderNo} is an Advance entry, not an official order`);
        if (newOrder.mergedFromOrderId) throw new MergeError(`${newOrder.orderNo} is already merged with an Advance`, 409);
        if (!OFFICIAL_MERGE_STATUSES.includes(newOrder.status)) {
          throw new MergeError(`${newOrder.orderNo} is ${newOrder.status} - only ${OFFICIAL_MERGE_STATUSES.join(" / ")} orders can take an Advance`);
        }
        for (const a of advances) {
          if (!a.isAdvance) throw new MergeError(`${a.orderNo} is not an Advance entry`);
          if (a.merged) throw new MergeError(`${a.orderNo} is already merged`, 409);
          if (!ADVANCE_MERGE_STATUSES.includes(a.status)) {
            throw new MergeError(`${a.orderNo} is ${a.status} - only ${ADVANCE_MERGE_STATUSES.join(" / ")} Advance entries can be merged`);
          }
          if (normalizeInstitute(a.instituteName) !== normalizeInstitute(newOrder.instituteName) || String(a.itemId) !== String(newOrder.itemId)) {
            throw new MergeError(`${a.orderNo} is for a different institute / item than ${newOrder.orderNo}`);
          }
        }

        advances.sort((x, y) =>
          new Date(x.createdAt || 0).getTime() - new Date(y.createdAt || 0).getTime() || String(x._id).localeCompare(String(y._id)));
        const allocation = allocateAdvanceQty(newOrder.reQty, advances);
        if (!allocation.some((x) => x.use > 0)) throw new MergeError("Nothing to merge - official order quantity is 0");

        const deletedIds: string[] = [];
        const updatedAdvances: any[] = [];
        const merges: any[] = [];
        for (let i = 0; i < advances.length; i++) {
          const a = advances[i];
          const { use, left, qty } = allocation[i];
          if (use <= 0) continue;

          if (!newOrder.deliveryDate && a.deliveryDate) newOrder.deliveryDate = a.deliveryDate;
          if (!newOrder.transportName && a.transportName) newOrder.transportName = a.transportName;
          if (a.remark) {
            newOrder.remark = newOrder.remark ? `${newOrder.remark} | Advance: ${a.remark}` : `Advance: ${a.remark}`;
          }
          merges.push({ orderId: a._id, orderNo: a.orderNo, qty: use, mergedAt: new Date() });

          if (left <= 0) {
            await SellerOrder.deleteOne({ _id: a._id }).session(session);
            deletedIds.push(String(a._id));
          } else {
            const rate = Number(a.rate) || 0;
            const amount = rate > 0 ? round2(rate * left) : round2((Number(a.totalAmount) || 0) * left / (qty || 1));
            const note = `${use} merged into ${newOrder.orderNo}`;
            const remark = a.remark ? `${a.remark} | ${note}` : note;
            await SellerOrder.updateOne(
              { _id: a._id },
              { $set: { reQty: left, totalAmount: amount, remark } },
              { session },
            );
            updatedAdvances.push({ _id: String(a._id), reQty: left, totalAmount: amount, remark });
          }
        }

        if (newOrder.status === "TO CHECK") newOrder.status = "DELIVERY";
        newOrder.mergedFromOrderId = merges[0].orderId;
        newOrder.advanceMerges = [...(newOrder.advanceMerges || []), ...merges];
        await newOrder.save({ session });

        result = { success: true, order: newOrder.toObject(), deletedIds, updatedAdvances, allocation };
      });
    } finally {
      await session.endSession();
    }

    return NextResponse.json(result);
  } catch (error: any) {
    if (error instanceof MergeError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    console.error("POST seller-orders/merge error:", error);
    return NextResponse.json({ error: error.message || "Failed to merge orders" }, { status: 500 });
  }
}
