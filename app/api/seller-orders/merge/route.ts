import { NextResponse } from "next/server";
import mongoose from "mongoose";
import clientPromise from "@/lib/mongodb";
import dbConnect from "@/lib/dbConnect";
import { syncPurchaseRequest } from "@/lib/syncPurchaseRequest";
import SellerOrder from "@/models/SellerOrder";
import { normUnit } from "@/lib/unitConversion";
import { ADVANCE_MERGE_STATUSES, OFFICIAL_MERGE_STATUSES, allocateAdvanceQty, normalizeInstitute } from "@/lib/advanceMerge";
import { runWithTxn } from "@/lib/mongoTxn";

class MergeError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}

const round2 = (n: number) => Math.round(n * 100) / 100;

// POST /api/seller-orders/merge
// body: { newOrderIds: [...], advanceOrderIds: [...] }
//       (older pages: newOrderId / advanceOrderId, one of each)
//
// One or more official orders absorb one or more DELIVERY Advance entries of
// the same institute + item, oldest first on both sides:
//   - an Advance whose whole qty is used is deleted (its data now lives on the
//     official order(s), as before);
//   - a surplus stays pending on its Advance (qty/amount are reduced); an
//     Advance nothing was taken from is left as it was;
//   - each official that got qty moves TO CHECK -> DELIVERY (FULFILLED stays
//     FULFILLED), takes the advance delivery date / transport if it has none,
//     and records which Advance gave how much in advanceMerges. An official
//     that got nothing is left as it was.
// Stock quantity is not touched: it was already deducted when the Advance
// shipped. All order writes happen in one transaction; afterwards the item's
// pending Re-Qty (and its Purchase Request) is recomputed, because an official
// that left TO CHECK is no longer pending demand.
export async function POST(req: Request) {
  try {
    await dbConnect();
    const body = await req.json();
    const idList = (list: any, single: any): string[] => Array.from(new Set(
      (Array.isArray(list) ? list : [single]).filter(Boolean).map((x: any) => String(x)),
    ));
    const newOrderIds = idList(body.newOrderIds, body.newOrderId);
    const advanceOrderIds = idList(body.advanceOrderIds, body.advanceOrderId);

    if (newOrderIds.length === 0 || advanceOrderIds.length === 0) {
      return NextResponse.json({ error: "At least one official order and one advance order are required" }, { status: 400 });
    }
    if (advanceOrderIds.some((id) => newOrderIds.includes(id))) {
      return NextResponse.json({ error: "Cannot merge an order with itself" }, { status: 400 });
    }
    if (![...newOrderIds, ...advanceOrderIds].every((id) => mongoose.Types.ObjectId.isValid(id))) {
      return NextResponse.json({ error: "Invalid order id" }, { status: 400 });
    }

    const session = await mongoose.startSession();
    let result: any = null;
    try {
      await runWithTxn(session, async () => {
        const officials: any[] = await SellerOrder.find({ _id: { $in: newOrderIds } }).session(session);
        const advances: any[] = await SellerOrder.find({ _id: { $in: advanceOrderIds } }).session(session);

        if (officials.length !== newOrderIds.length) throw new MergeError("Official order not found", 404);
        if (advances.length !== advanceOrderIds.length) throw new MergeError("Advance order not found", 404);
        const sameTarget = (x: any) =>
          normalizeInstitute(x.instituteName) === normalizeInstitute(officials[0].instituteName) &&
          String(x.itemId) === String(officials[0].itemId);
        for (const o of officials) {
          if (o.isAdvance) throw new MergeError(`${o.orderNo} is an Advance entry, not an official order`);
          if (o.mergedFromOrderId) throw new MergeError(`${o.orderNo} is already merged with an Advance`, 409);
          if (!OFFICIAL_MERGE_STATUSES.includes(o.status)) {
            throw new MergeError(`${o.orderNo} is ${o.status} - only ${OFFICIAL_MERGE_STATUSES.join(" / ")} orders can take an Advance`);
          }
          if (!sameTarget(o)) throw new MergeError(`${o.orderNo} is for a different institute / item than ${officials[0].orderNo}`);
          if (normUnit(o.unit) !== normUnit(officials[0].unit)) {
            throw new MergeError(`${o.orderNo} is in ${o.unit} but ${officials[0].orderNo} is in ${officials[0].unit} - edit one so both use the same unit`);
          }
        }
        for (const a of advances) {
          if (!a.isAdvance) throw new MergeError(`${a.orderNo} is not an Advance entry`);
          if (a.merged) throw new MergeError(`${a.orderNo} is already merged`, 409);
          if (!ADVANCE_MERGE_STATUSES.includes(a.status)) {
            throw new MergeError(`${a.orderNo} is ${a.status} - only ${ADVANCE_MERGE_STATUSES.join(" / ")} Advance entries can be merged`);
          }
          if (!sameTarget(a)) throw new MergeError(`${a.orderNo} is for a different institute / item than ${officials[0].orderNo}`);
          if (normUnit(a.unit) !== normUnit(officials[0].unit)) {
            throw new MergeError(`${a.orderNo} is in ${a.unit} but ${officials[0].orderNo} is in ${officials[0].unit} - edit one so both use the same unit`);
          }
        }

        const oldestFirst = (x: any, y: any) =>
          new Date(x.createdAt || 0).getTime() - new Date(y.createdAt || 0).getTime() || String(x._id).localeCompare(String(y._id));
        officials.sort(oldestFirst);
        advances.sort(oldestFirst);
        const allocation = allocateAdvanceQty(officials, advances);
        const advanceById = new Map<string, any>(advances.map((a) => [String(a._id), a]));
        if (!allocation.officials.some((x) => x.got > 0)) throw new MergeError("Nothing to merge - quantity is 0");

        const orders: any[] = [];
        for (let i = 0; i < officials.length; i++) {
          const o = officials[i];
          const { got, parts } = allocation.officials[i];
          if (got <= 0) continue;
          const merges = parts.map((p) => {
            const a = advanceById.get(p.advanceId);
            if (!o.deliveryDate && a.deliveryDate) o.deliveryDate = a.deliveryDate;
            if (!o.transportName && a.transportName) o.transportName = a.transportName;
            if (a.remark) o.remark = o.remark ? `${o.remark} | Advance: ${a.remark}` : `Advance: ${a.remark}`;
            return { orderId: a._id, orderNo: a.orderNo, qty: p.qty, mergedAt: new Date() };
          });
          if (o.status === "TO CHECK") o.status = "DELIVERY";
          o.mergedFromOrderId = merges[0].orderId;
          o.advanceMerges = [...(o.advanceMerges || []), ...merges];
          await o.save({ session });
          orders.push(o.toObject());
        }

        const deletedIds: string[] = [];
        const updatedAdvances: any[] = [];
        for (let i = 0; i < advances.length; i++) {
          const a = advances[i];
          const { id, use, left, qty } = allocation.advances[i];
          if (use <= 0) continue;
          if (left <= 0) {
            await SellerOrder.deleteOne({ _id: a._id }).session(session);
            deletedIds.push(id);
            continue;
          }
          const rate = Number(a.rate) || 0;
          const amount = rate > 0 ? round2(rate * left) : round2((Number(a.totalAmount) || 0) * left / (qty || 1));
          const note = allocation.officials
            .flatMap((o) => o.parts.filter((p) => p.advanceId === id).map((p) => `${p.qty} merged into ${o.orderNo}`))
            .join(", ");
          const remark = a.remark ? `${a.remark} | ${note}` : note;
          await SellerOrder.updateOne(
            { _id: a._id },
            { $set: { reQty: left, totalAmount: amount, remark } },
            { session },
          );
          updatedAdvances.push({ _id: id, reQty: left, totalAmount: amount, remark });
        }

        // "order" is for pages opened before several officials were supported.
        result = { success: true, orders, order: orders[0], deletedIds, updatedAdvances, allocation };
      });
    } finally {
      await session.endSession();
    }

    // The merge itself is already saved - a failed recount must not report it as failed.
    try {
      const db = (await clientPromise).db("dev_oms_db");
      const skus = Array.from(new Set<string>(result.orders.map((o: any) => String(o.sku || "").trim()).filter(Boolean)));
      for (const sku of skus) await syncPurchaseRequest(db, sku);
    } catch (syncErr) {
      console.error("[RE-QTY SYNC ERROR] after advance merge:", syncErr);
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
