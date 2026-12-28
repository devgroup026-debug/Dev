import { NextResponse } from "next/server";
import clientPromise from "@/lib/mongodb";
import SellerOrder from "@/models/SellerOrder";
import mongoose from "mongoose";
import { MONGOOSE_OPTS } from "@/lib/mongoOptions";
import { syncPurchaseRequest } from "@/lib/syncPurchaseRequest";
import { normUnit, resolveOrderUnit, round3, stockQtyOf, UnitError } from "@/lib/unitConversion";
import { sessionName } from "@/lib/auth";

/** Escapes special regex characters in user-controlled strings to prevent RegEx injection */
function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const client = await clientPromise;
    const db = client.db("dev_oms_db");

    if (mongoose.connection.readyState !== 1) {
      await mongoose.connect(process.env.MONGODB_URI as string, MONGOOSE_OPTS);
    }

    const updateData = await req.json();

    // sellerId is an ObjectId field - orders that were never linked to a
    // Seller record (e.g. GeM-verify orders matched by institute name only)
    // load into the edit form as "", and Mongoose's cast throws a BSONError
    // on "" (unlike null, which it accepts fine) the moment this reaches
    // findOneAndUpdate. Drop the key instead of nulling it out, so a save
    // that isn't actually changing the seller link leaves whatever value
    // (valid ObjectId or null) already exists on the order untouched.
    if (updateData.sellerId === "") {
      delete updateData.sellerId;
    }
    // The unit conversion snapshot is always worked out here, never sent by the page.
    delete updateData.unitFactor;
    delete updateData.stockUnit;

    // Label-printed marker only: a plain flag update that must not touch
    // stock/status logic (and doesn't need the order's SKU to be valid).
    const updateKeys = Object.keys(updateData);
    if (updateKeys.length > 0 && updateKeys.every(k => k === "labelPrinted" || k === "labelPrintedAt")) {
      const marked = await SellerOrder.findByIdAndUpdate(
        id,
        {
          labelPrinted: !!updateData.labelPrinted,
          labelPrintedAt: updateData.labelPrinted ? (updateData.labelPrintedAt ? new Date(updateData.labelPrintedAt) : new Date()) : null,
        },
        { new: true }
      );
      if (!marked) return NextResponse.json({ error: "Order not found" }, { status: 404 });
      return NextResponse.json(marked);
    }

    // 1. Find Original Order
    const originalOrder = await SellerOrder.findById(id);
    if (!originalOrder) return NextResponse.json({ error: "Order not found" }, { status: 404 });

    // 🛑 1. BACKEND DOUBLE-CLICK GUARD CLAUSE:
    if (updateData.activeTab === "TO CHECK" && originalOrder.status === "READY TO SHIP") {
      console.warn(`🛑 Double-click blocked in backend for order: ${originalOrder.orderNo}`);
      return NextResponse.json(
        { error: "This order has already been processed as Ready to Ship!" },
        { status: 400 }
      );
    }

    // Safely extract the structural keys straight from the MongoDB source
    const itemSku = originalOrder.sku?.trim();
    if (!itemSku) {
      return NextResponse.json({ error: "Order record is missing a SKU code." }, { status: 400 });
    }

    // A hidden/retired item can't be shipped or delivered even if this order
    // was placed before it got hidden - Cancel/Return/Hisab stay allowed so a
    // stuck order can still be resolved without needing the item un-hidden.
    if (updateData.status === "READY TO SHIP" || updateData.status === "DELIVERY") {
      const referencedItem = await db.collection("items").findOne({ sku: itemSku });
      if (referencedItem?.hidden === true) {
        return NextResponse.json(
          {
            error: `"${originalOrder.itemName}" (SKU ${itemSku}) is hidden/retired — this order can't move to ${updateData.status} until the item is un-hidden, or the order is corrected to use its active replacement.`,
          },
          { status: 400 }
        );
      }
    }

    // Define bulletproof stock query filter using the item SKU code
    const stockFilter = { sku: itemSku };

    // Stock moves in the item's base unit: order qty x this order's unitFactor
    // (lib/unitConversion.ts). Older orders have no factor = 1.
    const factor = Number(originalOrder.unitFactor) || 1;
    const toStock = (q: unknown) => round3(Number(q || 0) * factor);
    const unitError = (e: unknown) =>
      e instanceof UnitError ? NextResponse.json({ error: e.message }, { status: 400 }) : null;

    // ================================================================
    // LOGIC ITEM_CHANGE: PRODUCT NAME / SKU CHANGED DURING EDIT
    // When editing an order and switching to a different product,
    // we must remove the old item's reQty and add to the new item.
    // ================================================================
    const newSku = updateData.sku?.trim();
    const isItemChanged = newSku && itemSku && newSku !== itemSku;

    if (isItemChanged) {
      // Only allow product changes on TO CHECK orders
      if (originalOrder.status !== "TO CHECK") {
        return NextResponse.json(
          { error: "Product can only be changed on TO CHECK orders." },
          { status: 400 }
        );
      }

      const oldReQty = Number(originalOrder.reQty || 0);
      const newReQty = Number(updateData.reQty ?? updateData.orderQty ?? oldReQty);
      const newStockFilter = { sku: newSku };
      let conv;
      try {
        conv = await resolveOrderUnit(db, newSku, updateData.unit);
      } catch (e) {
        const res = unitError(e);
        if (res) return res;
        throw e;
      }
      const oldStock = toStock(oldReQty);
      const newStock = round3(newReQty * conv.unitFactor);

      // 1. REMOVE old item's reQty contribution (decrement from old SKU)
      await db.collection("stock").updateOne(stockFilter, {
        $inc: { reQty: -oldStock }
      });
      await db.collection("items").updateOne(
        { sku: itemSku },
        { $inc: { reQty: -oldStock } }
      );

      console.log(
        `[ITEM CHANGE] Old SKU: ${itemSku} | Removed reQty: ${oldReQty}`
      );

      // 2. ADD new item's reQty contribution (increment on new SKU)
      await db.collection("stock").updateOne(newStockFilter, {
        $inc: { reQty: newStock }
      });
      await db.collection("items").updateOne(
        { sku: newSku },
        { $inc: { reQty: newStock } }
      );

      console.log(
        `[ITEM CHANGE] New SKU: ${newSku} | Added reQty: ${newReQty}`
      );

      // 3. Update the order document with all new item fields
      const updatedOrder = await SellerOrder.findByIdAndUpdate(
        id,
        {
          itemId: updateData.itemId,
          itemName: updateData.itemName,
          category: updateData.category,
          unit: conv.unit,
          stockUnit: conv.stockUnit,
          unitFactor: conv.unitFactor,
          sku: newSku,
          reQty: newReQty,
          rate: updateData.rate !== undefined ? Number(updateData.rate) : originalOrder.rate,
          totalAmount: updateData.totalAmount !== undefined ? Number(updateData.totalAmount) : newReQty * (originalOrder.rate || 0),
          firmCode: updateData.firmCode || originalOrder.firmCode,
          subParty: updateData.subParty !== undefined ? updateData.subParty : originalOrder.subParty,
          sellerId: updateData.sellerId || originalOrder.sellerId,
          instituteName: updateData.instituteName || originalOrder.instituteName,
          contractDate: updateData.contractDate !== undefined ? updateData.contractDate : originalOrder.contractDate,
          contractNo: updateData.contractNo !== undefined ? (updateData.contractNo || "").trim() : originalOrder.contractNo,
          contractUrl: updateData.contractUrl !== undefined ? updateData.contractUrl : originalOrder.contractUrl,
          remark: updateData.remark !== undefined ? updateData.remark : originalOrder.remark,
        },
        { new: true }
      );

      console.log(
        `[ITEM CHANGE COMPLETE] Order: ${originalOrder.orderNo} | ${itemSku} → ${newSku} | reQty: ${oldReQty} → ${newReQty}`
      );

      // Sync PR counts for both old and new items
      try {
        await syncPurchaseRequest(db, itemSku);
        await syncPurchaseRequest(db, newSku);
      } catch (prErr) {
        console.error("[PR SYNC ERROR] Failed during item change sync:", prErr);
      }

      return NextResponse.json(updatedOrder, { status: 200 });
    }

    // ================================================================
    // LOGIC A: RETURN ORDER (WITH MOVE TO TO-CHECK FEATURE)
    // ================================================================
    if (updateData.status === "RETURN ORDER") {
      const returnQty = Number(updateData.reQty);

      // Get the base order number (removes any existing -1, -2, etc.)
      const baseOrderNo = originalOrder.orderNo.split('-')[0];
      const returnRecordCount = await SellerOrder.countDocuments({
        orderNo: { $regex: new RegExp(`^${escapeRegex(baseOrderNo)}-Re`) }
      });
      const nextReNumber = returnRecordCount + 1;
      const returnOrderNo = `${baseOrderNo}-Re${nextReNumber}`;

      // 1. Create the Return Record Order
      const returnOrderObj = originalOrder.toObject();
      delete returnOrderObj._id;
      if (returnOrderObj.createdAt) delete returnOrderObj.createdAt;
      if (returnOrderObj.updatedAt) delete returnOrderObj.updatedAt;

      const returnOrderData = {
        ...returnOrderObj,
        reQty: returnQty,
        totalAmount: returnQty * (originalOrder.rate || 0),
        status: "RETURN ORDER",
        orderNo: returnOrderNo,
        isPaid: false
      };
      await SellerOrder.create(returnOrderData);

      // 2. NEW: Create a duplicate "TO CHECK" order if requested
      if (updateData.moveToCheck) {
        const resubOrderNo = `${baseOrderNo}-RE-N${nextReNumber}`;
        const toCheckOrderData = {
          ...returnOrderObj,
          reQty: returnQty,
          totalAmount: returnQty * (originalOrder.rate || 0),
          status: "TO CHECK",
          orderNo: resubOrderNo,
          isPaid: false
        };
        await SellerOrder.create(toCheckOrderData);

        // Increase reQty (Pending Stock) for the new TO CHECK order using SKU
        await db.collection("stock").updateOne(stockFilter, { $inc: { reQty: toStock(returnQty) } });
        await db.collection("items").updateOne({ sku: itemSku }, { $inc: { reQty: toStock(returnQty) } });
      }

      // 3. Update or Delete the Original Order
      let updatedOriginal = null;
      if (updateData.isPartial) {
        const remainingQty = originalOrder.reQty - returnQty;
        updatedOriginal = await SellerOrder.findOneAndUpdate(
          { _id: id, reQty: originalOrder.reQty, status: originalOrder.status },
          {
            reQty: remainingQty,
            totalAmount: remainingQty * (originalOrder.rate || 0),
          },
          { new: true }
        );
        if (!updatedOriginal) {
          return NextResponse.json(
            { error: "This order has already been updated or processed by another action." },
            { status: 409 }
          );
        }
      } else {
        // If full return, delete or move original out of Delivery
        updatedOriginal = await SellerOrder.findOneAndDelete({
          _id: id,
          reQty: originalOrder.reQty,
          status: originalOrder.status
        });
        if (!updatedOriginal) {
          return NextResponse.json(
            { error: "This order has already been updated or processed by another action." },
            { status: 409 }
          );
        }
      }

      return NextResponse.json(updatedOriginal || { success: true }, { status: 200 });
    }

    // ================================================================
    // LOGIC C: PARTIAL READY TO SHIP (SPLIT ORDER)
    // ================================================================
    const shipQty = Number(updateData.shipQty);

    // HISAB / CANCELL / FULFILLED from TO CHECK can also be split: the chosen
    // qty moves to that status as a new "-P" order and the rest stays in
    // TO CHECK. These close the order without goods leaving the godown, so
    // unlike Ready to Ship / Delivery they only release the pending reQty and
    // never touch physical stock (same as the full-order branch below).
    const isClosingSplit =
      updateData.activeTab === "TO CHECK" &&
      ["HISAB", "CANCELL ORDER", "FULFILLED"].includes(updateData.status);

    // Only enter this block if shipQty is LESS than total order qty
    if (
      (updateData.status === "READY TO SHIP" || updateData.status === "DELIVERY" || isClosingSplit) &&
      updateData.isPartialFulfillment &&
      shipQty > 0 &&
      shipQty < originalOrder.reQty
    ) {
      const remainingQty = originalOrder.reQty - shipQty;
      const shipStock = toStock(shipQty);

      // 1. GENERATE SEQUENTIAL ORDER NUMBER (P1, P2, etc.)
      const baseOrderNo = originalOrder.orderNo.split('-P')[0];
      const partialCount = await SellerOrder.countDocuments({
        orderNo: { $regex: new RegExp(`^${escapeRegex(baseOrderNo)}-P`) }
      });

      const nextPNumber = partialCount + 1;
      const newOrderNo = `${baseOrderNo}-P${nextPNumber}`;

      // 2. Create the Shipped Child Order
      const shippedOrderObj = originalOrder.toObject();
      delete shippedOrderObj._id;

      if (shippedOrderObj.createdAt) delete shippedOrderObj.createdAt;
      if (shippedOrderObj.updatedAt) delete shippedOrderObj.updatedAt;

      // A payment already received on this order (e.g. an advance) is split
      // by qty too. Copying the whole paidAmount onto the new "-P" order (as
      // it used to) counted the same money twice - once on each half.
      const r2 = (n: number) => Math.round(n * 100) / 100;
      const paidBefore = Number(originalOrder.paidAmount || 0);
      const dedBefore = Number(originalOrder.deductionAmount || 0);
      const share = originalOrder.reQty > 0 ? shipQty / originalOrder.reQty : 0;
      const payFields = (paid: number, ded: number, total: number) => {
        const got = paid + ded;
        const settled = got > 0 && got >= total - 5;
        return {
          paidAmount: paid,
          deductionAmount: ded,
          isPaid: settled,
          paymentStatus: got <= 0 ? "Pending" : settled ? "Paid" : "Partial",
        };
      };
      const hasPayment = paidBefore > 0 || dedBefore > 0;
      const childPaid = r2(paidBefore * share);
      const childDed = r2(dedBefore * share);
      const childPay = hasPayment ? payFields(childPaid, childDed, shipQty * (originalOrder.rate || 0)) : {};
      const originalPay = hasPayment
        ? payFields(r2(paidBefore - childPaid), r2(dedBefore - childDed), remainingQty * (originalOrder.rate || 0))
        : {};

      const shippedOrderData = {
        ...shippedOrderObj,
        ...childPay,
        reQty: shipQty,
        totalAmount: shipQty * (originalOrder.rate || 0),
        status: updateData.status,
        orderNo: newOrderNo,
        ...(updateData.status === "DELIVERY" && {
          transportName: updateData.transportName || "",
          transportRemark: updateData.transportRemark || "",
          deliveryDate: updateData.deliveryDate || new Date().toISOString().split('T')[0]
        })
      };
      const shippedOrder = await SellerOrder.create(shippedOrderData);

      // 2. Update Original Order (Keep in TO CHECK with leftover qty)
      const updatedOriginal = await SellerOrder.findOneAndUpdate(
        { _id: id, reQty: originalOrder.reQty, status: "TO CHECK" },
        {
          reQty: remainingQty,
          totalAmount: remainingQty * (originalOrder.rate || 0),
          ...originalPay,
        },
        { new: true }
      );
      if (!updatedOriginal) {
        // Someone else changed the order first - don't leave the split-off
        // "-P" order behind with nothing taken out of the original.
        await SellerOrder.deleteOne({ _id: shippedOrder._id });
        return NextResponse.json(
          { error: "This order has already been updated or processed by another action." },
          { status: 409 }
        );
      }

      if (isClosingSplit) {
        // Only the split-off qty stops being pending; physical stock stays.
        await db.collection("stock").updateOne(stockFilter, [
          { $set: { reQty: { $max: [0, { $add: [{ $ifNull: ["$reQty", 0] }, -shipStock] }] } } },
        ]);
        await db.collection("items").updateOne({ sku: itemSku }, [
          { $set: { reQty: { $max: [0, { $add: [{ $ifNull: ["$reQty", 0] }, -shipStock] }] } } },
        ]);
        return NextResponse.json({ updatedOriginal, newShippedOrder: shippedOrder }, { status: 200 });
      }

      // 3. Deduct ONLY the shipped amount from stock — floored at 0 (cannot go negative)
      await db.collection("stock").updateOne(stockFilter, [
        {
          $set: {
            quantity: { $max: [0, { $add: [{ $ifNull: ["$quantity", 0] }, -shipStock] }] },
            reQty:    { $max: [0, { $add: [{ $ifNull: ["$reQty",    0] }, -shipStock] }] }
          }
        }
      ]);

      await db.collection("items").updateOne(
        { sku: itemSku },
        [
          {
            $set: {
              currentStock: { $max: [0, { $add: [{ $ifNull: ["$currentStock", 0] }, -shipStock] }] },
              reQty:        { $max: [0, { $add: [{ $ifNull: ["$reQty",        0] }, -shipStock] }] },
              history: {
                $concatArrays: [
                  { $ifNull: ["$history", []] },
                  [{
                    type: `PARTIAL SHIP by ${updateData.userName || "Admin"}`,
                    qty: -shipStock,
                    date: new Date(),
                    orderNo: newOrderNo,
                    sellerName: originalOrder.sellerName || originalOrder.instituteName || "N/A",
                    otherDetails: `Split Order from To Check to Ready to Ship. Order No: ${newOrderNo}`
                  }]
                ]
              }
            }
          }
        ]
      );

      // Two documents changed here (the leftover TO CHECK order, and the
      // brand-new "-P" shipped order) - hand both back so the client can
      // patch its local list directly instead of refetching everything.
      return NextResponse.json({ updatedOriginal, newShippedOrder: shippedOrder }, { status: 200 });
    }

    // ================================================================
    // LOGIC B: STANDARD UPDATE (FULL STATUS CHANGE)
    // ================================================================

    // 1. STOCK CHECK: For full transitions to Ready to Ship or Direct Delivery
    if (updateData.activeTab === "TO CHECK" && (updateData.status === "READY TO SHIP" || updateData.status === "DELIVERY")) {
      const orderQty = toStock(updateData.shipQty || updateData.reQty || originalOrder.reQty || 0);

      const stockItem = await db.collection("stock").findOne(stockFilter);
      const available = stockItem?.quantity || 0;
      const inUnit = stockItem?.unit ? ` ${stockItem.unit}` : "";

      if (available < orderQty) {
        if (!updateData.shipQty) {
          return NextResponse.json(
            { error: `Insufficient Stock! Available: ${available}${inUnit}, Required: ${orderQty}${inUnit}.` },
            { status: 400 }
          );
        }
      }
    }

    if (updateData.status === "RETURN RECEIVED" && updateData.activeTab === "RETURN ORDER") {
      const returnQty = toStock(updateData.reQty || originalOrder.reQty || 0);

      await db.collection("stock").updateOne(stockFilter, {
        $inc: { quantity: returnQty }
      });

      await db.collection("items").updateOne(
        { sku: itemSku },
        {
          $inc: { currentStock: returnQty },
          $push: {
            history: {
              type: `RETURN RECEIVED by ${updateData.userName || "Admin"}`,
              qty: returnQty,
              date: new Date(),
              orderNo: originalOrder.orderNo,
              sellerName: updateData.sellerName || originalOrder.instituteName || "N/A",
              otherDetails: `Item returned from ${originalOrder.orderNo}. Stock restored.`
            }
          } as any
        }
      );
    }

    // Order unit changed on the same item (edit form) - only while TO CHECK,
    // since that is the only status where the qty is still just "pending".
    let newFactor = factor;
    if (updateData.unit !== undefined && normUnit(updateData.unit) !== normUnit(originalOrder.unit)) {
      if (originalOrder.status !== "TO CHECK") {
        return NextResponse.json({ error: "Unit can only be changed on TO CHECK orders." }, { status: 400 });
      }
      try {
        const conv = await resolveOrderUnit(db, itemSku, updateData.unit);
        updateData.unit = conv.unit;
        updateData.stockUnit = conv.stockUnit;
        updateData.unitFactor = conv.unitFactor;
        newFactor = conv.unitFactor;
      } catch (e) {
        const res = unitError(e);
        if (res) return res;
        throw e;
      }
    }

    // Perform the update once safely, guarding against concurrent double-clicks by matching the expected previous status
    const query: any = { _id: id };
    if (updateData.activeTab && updateData.activeTab !== "ALL") {
      query.status = updateData.activeTab;
    }
    const updated = await SellerOrder.findOneAndUpdate(query, { ...updateData }, { new: true });
    if (!updated) {
      console.warn(`🛑 Concurrent update blocked for order: ${originalOrder.orderNo}`);
      return NextResponse.json(
        { error: "This order has already been updated or processed by another action." },
        { status: 409 }
      );
    }
    const oldQty = Number(originalOrder.reQty || 0);
    const newQty = updateData.reQty !== undefined ? Number(updateData.reQty || 0) : oldQty;
    // In stock (base) units - the unit itself may have changed in this edit.
    const qtyDifference = round3(newQty * newFactor - oldQty * factor);

    if (qtyDifference !== 0) {
      if (originalOrder.status === "TO CHECK") {
        await db.collection("stock").updateOne(stockFilter, {
          $inc: { reQty: qtyDifference }
        });
        await db.collection("items").updateOne(
          { sku: itemSku },
          { $inc: { reQty: qtyDifference } }
        );
      } else if (originalOrder.status === "READY TO SHIP") {
        await db.collection("stock").updateOne(stockFilter, {
          $inc: { quantity: -qtyDifference }
        });
        await db.collection("items").updateOne(
          { sku: itemSku },
          { $inc: { currentStock: -qtyDifference } }
        );
      }
    }

    // Correctly reference original quantity configuration so full orders are calculated safely
    // In stock (base) units: order qty x unitFactor.
    const adjustQty = round3(Number(updated.reQty || originalOrder.reQty || 0) * (Number(updated.unitFactor) || 1));

    if (adjustQty > 0) {
      if (updateData.activeTab === "TO CHECK") {
        if (updateData.status === "READY TO SHIP" || updateData.status === "DELIVERY") {
          // Deduct stock — floored at 0 (cannot go negative)
          await db.collection("stock").updateOne(stockFilter, [
            {
              $set: {
                quantity: { $max: [0, { $add: [{ $ifNull: ["$quantity", 0] }, -adjustQty] }] },
                reQty:    { $max: [0, { $add: [{ $ifNull: ["$reQty",    0] }, -adjustQty] }] }
              }
            }
          ]);

          await db.collection("items").updateOne(
            { sku: itemSku },
            [
              {
                $set: {
                  currentStock: { $max: [0, { $add: [{ $ifNull: ["$currentStock", 0] }, -adjustQty] }] },
                  reQty:        { $max: [0, { $add: [{ $ifNull: ["$reQty",        0] }, -adjustQty] }] },
                  history: {
                    $concatArrays: [
                      { $ifNull: ["$history", []] },
                      [{
                        type: `${updateData.status} by ${updateData.userName || "Admin"}`,
                        qty: -adjustQty,
                        date: new Date(),
                        orderNo: updated.orderNo,
                        sellerName: originalOrder.sellerName || originalOrder.instituteName || "N/A",
                        otherDetails: `Order confirmed so Stock deducted. It's from To Check to ${updateData.status}.`
                      }]
                    ]
                  }
                }
              }
            ]
          );
        } else if (updateData.status === "HISAB" || updateData.status === "CANCELL ORDER" || updateData.status === "FULFILLED") {
          // Floored at 0, same as the READY TO SHIP/DELIVERY branch above -
          // without this, an order leaving "TO CHECK" when reQty is already
          // at (or near) 0 for that SKU pushed it negative instead of
          // clamping, which then stayed wrong indefinitely since nothing
          // else in this route ever re-derives reQty from scratch.
          await db.collection("stock").updateOne(stockFilter, [
            { $set: { reQty: { $max: [0, { $add: [{ $ifNull: ["$reQty", 0] }, -adjustQty] }] } } }
          ]);
          await db.collection("items").updateOne(
            { sku: itemSku },
            [
              { $set: { reQty: { $max: [0, { $add: [{ $ifNull: ["$reQty", 0] }, -adjustQty] }] } } }
            ]
          );
        }
      }
      else if (updateData.activeTab === "READY TO SHIP") {
        if (["HISAB", "CANCELL ORDER", "RETURN ORDER", "FULFILLED"].includes(updateData.status)) {
          await db.collection("stock").updateOne(stockFilter, {
            $inc: { quantity: adjustQty }
          });

          await db.collection("items").updateOne(
            { sku: itemSku },
            {
              $inc: { currentStock: adjustQty },
              $push: {
                history: {
                  type: `${updateData.status} by ${updateData.userName || "Admin"}`,
                  qty: adjustQty,
                  date: new Date(),
                  orderNo: updated.orderNo,
                  sellerName: updateData.sellerName || "N/A",
                  otherDetails: `Order moved from Ready to Ship to ${updateData.status}. Stock restored.`
                }
              } as any
            }
          );
        }
      }
      else if (updateData.activeTab === "CANCELL ORDER") {
        if (updateData.status === "TO CHECK") {
          await db.collection("stock").updateOne(stockFilter, {
            $inc: { reQty: adjustQty }
          });
          await db.collection("items").updateOne(
            { sku: itemSku },
            { $inc: { reQty: adjustQty } }
          );
        }
      }
      else if (updateData.activeTab === "HISAB") {
        if (updateData.status === "TO CHECK") {
          await db.collection("stock").updateOne(stockFilter, {
            $inc: { reQty: adjustQty }
          });
          await db.collection("items").updateOne(
            { sku: itemSku },
            { $inc: { reQty: adjustQty } }
          );
        }
      }
      else if (updateData.activeTab === "FULFILLED") {
        // Mirrors CANCELL ORDER/HISAB above - moving back to TO CHECK means
        // this order counts as pending again, so its qty is restored to the
        // reQty pool (the exact reverse of the -adjustQty this same order
        // applied when it first left TO CHECK for FULFILLED).
        if (updateData.status === "TO CHECK") {
          await db.collection("stock").updateOne(stockFilter, {
            $inc: { reQty: adjustQty }
          });
          await db.collection("items").updateOne(
            { sku: itemSku },
            { $inc: { reQty: adjustQty } }
          );
        }
      }
    }

    // Sync purchase request counts after order update
    try {
      await syncPurchaseRequest(db, itemSku);
    } catch (prErr) {
      console.error("[PR SYNC ERROR] Failed during standard update sync:", prErr);
    }

    return NextResponse.json(updated, { status: 200 });

  } catch (error: any) {
    console.error("PATCH Error:", error);
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}

// ================================================================
// DELETE: Remove a "TO CHECK" order and recalculate stock reQty
// ================================================================
export async function DELETE(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const client = await clientPromise;
    const db = client.db("dev_oms_db");

    if (mongoose.connection.readyState !== 1) {
      await mongoose.connect(process.env.MONGODB_URI as string, MONGOOSE_OPTS);
    }

    // 1. Find the order first
    const order = await SellerOrder.findById(id);
    if (!order) {
      return NextResponse.json({ error: "Order not found" }, { status: 404 });
    }

    // 2. Only allow deletion of TO CHECK orders
    if (order.status !== "TO CHECK") {
      return NextResponse.json(
        { error: "Only orders in 'TO CHECK' status can be deleted." },
        { status: 400 }
      );
    }

    const itemSku = order.sku?.trim();
    const orderQty = stockQtyOf(order); // in stock (base) units

    // 3. Delete the order FIRST
    await SellerOrder.findByIdAndDelete(id);

    // 4. Recalculate reQty from ALL remaining TO CHECK orders for this SKU
    //    This prevents double-subtraction issues and guarantees accurate reQty
    if (itemSku) {
      const remainingOrders = await SellerOrder.aggregate([
        { $match: { sku: itemSku, status: "TO CHECK" } },
        { $group: { _id: null, totalReQty: { $sum: { $multiply: [{ $ifNull: ["$reQty", 0] }, { $ifNull: ["$unitFactor", 1] }] } } } }
      ]);
      const correctReQty = round3(remainingOrders[0]?.totalReQty || 0);

      // Set reQty to the exact correct value (not $inc)
      await db.collection("stock").updateOne(
        { sku: itemSku },
        { $set: { reQty: correctReQty } }
      );

      // Parse userName from query string (passed by frontend)
      const url = new URL(req.url);
      const userName = (await sessionName(req)) || "Admin";

      await db.collection("items").updateOne(
        { sku: itemSku },
        {
          $set: { reQty: correctReQty },
          $push: {
            history: {
              type: `ORDER DELETED by ${userName}`,
              qty: -orderQty,
              date: new Date(),
              orderNo: order.orderNo,
              sellerName: order.instituteName || "N/A",
              otherDetails: `TO CHECK order ${order.orderNo} removed. reQty recalculated to ${correctReQty}.`
            }
          } as any
        }
      );
      // Sync PR counts after order deletion
      try {
        await syncPurchaseRequest(db, itemSku);
      } catch (prErr) {
        console.error("[PR SYNC ERROR] Failed during delete sync:", prErr);
      }
    }

    return NextResponse.json(
      { success: true, message: `Order ${order.orderNo} deleted and stock updated.` },
      { status: 200 }
    );

  } catch (error: any) {
    console.error("DELETE Error:", error);
    return NextResponse.json({ error: "Failed to delete order." }, { status: 500 });
  }
}