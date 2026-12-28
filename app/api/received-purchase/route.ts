import { NextRequest, NextResponse } from "next/server";
import clientPromise from "@/lib/mongodb";
import { ObjectId } from "mongodb";
import { round3 } from "@/lib/unitConversion";
import { sessionName } from "@/lib/auth";

export async function POST(req: Request) {
  try {
    const client = await clientPromise;
    const db = client.db("dev_oms_db");
    const body = await req.json();

    const {
      originalOrderId,
      itemId,
      itemName,
      receivedQty,
      damageQty,
      orderQty,
      sku,
      moveRemainingTo,
      vendor,
      unit,
      rate,
      category,
      orderNumber,
      userName
    } = body;

    const remainingQty = Number(orderQty) - Number(receivedQty) - Number(damageQty);

    const itemFilter = itemId ? { _id: new ObjectId(itemId) } : { sku: sku };

    // Bought in another unit than the stock unit (Order Place row carries the
    // conversion, see app/api/orders): stock goes up by qty x unitFactor and
    // the stock's Last Rate is kept per stock unit. Older rows = factor 1.
    const placed = originalOrderId && ObjectId.isValid(originalOrderId)
      ? await db.collection("Order place Purchase").findOne({ _id: new ObjectId(originalOrderId) }, { projection: { unitFactor: 1, stockUnit: 1 } })
      : null;
    const factor = Number(placed?.unitFactor) || 1;
    const stockUnit = placed?.stockUnit || "";
    const stockQty = round3(Number(receivedQty) * factor);
    const stockRate = rate ? Math.round((Number(rate) / factor) * 100) / 100 : rate;
    const stockDoc = await db.collection("stock").findOne(itemFilter, { projection: { unitConversions: 1 } });
    // The stock unit is never overwritten by a purchase in another unit, nor
    // on an item whose unit conversions are counted in it.
    const keepUnit = factor !== 1 || (stockDoc?.unitConversions || []).length > 0;

    // 1. SAVE TO STOCK (Only increment by received quantity)
    // Matched by itemId when available (same as the items-collection update
    // below) rather than sku alone - sku isn't guaranteed unique across
    // stock documents (real data has had duplicates), and a sku-only match
    // can silently update the wrong item's stock record instead of this
    // purchase's actual item.
    await db.collection("stock").updateOne(
      itemFilter,
      {
        $inc: { quantity: stockQty },
        $set: { itemName, vendor, ...(keepUnit ? {} : { unit }), rate: stockRate, category, lastUpdated: new Date() }
      },
      { upsert: false } // CHANGE: Set to false so it doesn't create a second item
    );

    // --- INSERT START: UPDATE LEDGER HISTORY ---
    await db.collection("items").updateOne(
      itemFilter, 
      {
        $inc: { currentStock: stockQty },
        $push: {
          history: {
            type: `PURCHASE Received by ${userName || "Admin"}`,
            qty: stockQty,
            date: new Date(),
            vendorName: vendor,
            orderNo: orderNumber,
            rate: stockRate ? Number(stockRate) : undefined,
            ...(factor !== 1 ? { otherDetails: `Received ${receivedQty} ${unit} @ ₹${rate}/${unit}` } : {})
          }
        }
      } as any,
      { upsert: false } // CHANGE: Set to false to prevent duplicates here too
    );

    // // Log Damage as a Return in History
    // if (Number(damageQty) > 0) {
    //   await db.collection("items").updateOne(
    //     { sku: sku },
    //     {
    //       $push: {
    //         history: {
    //           type: 'Damage PURCHASE RETURN',
    //           qty: -Number(damageQty), // Negative qty will show in the "Debit" column
    //           date: new Date(),
    //           vendorName: vendor,
    //           orderNo: orderNumber
    //         }
    //       }
    //     } as any
    //   );
    // }
    // // --- INSERT END ---

    // 2. SAVE TO RECEIVED PURCHASE (Log History)
    await db.collection("Received purchase").insertOne({
      orderNumber,
      itemId: itemId || null,
      itemName,
      sku,
      receivedQty: Number(receivedQty),
      damageQty: Number(damageQty),
      unit,
      ...(factor !== 1 ? { unitFactor: factor, stockUnit, stockQty } : {}),
      vendor,
      rate,
      receivedAt: new Date()
    });

    // --- NEW SECTION: SAVE TO PURCHASE RETURN ---
    if (Number(damageQty) > 0) {
      await db.collection("Purchase Return").insertOne({
        originalOrderNumber: orderNumber,
        itemName,
        sku,
        vendor,
        returnQty: Number(damageQty),
        unit,
        rate: Number(rate),
        totalReturnAmount: Number(damageQty) * Number(rate),
        reason: "Damaged during delivery",
        status: "Pending", // You can use this for tracking credit notes
        createdAt: new Date()
      });
    }
    // --------------------------------------------

    // 3. HANDLE REMAINING QTY
    if (remainingQty > 0) {
      const targetCollection = moveRemainingTo === "Purchase Request"
        ? "purchase_requests"
        : "Order place Purchase";

      // Back to a Purchase Request = stock unit; kept on Order Place = vendor unit.
      const toRequest = moveRemainingTo === "Purchase Request";
      const remainingData: any = {
        itemName,
        itemId,
        sku,
        category,
        prQty: toRequest ? round3(remainingQty * factor) : remainingQty,
        orderQty: remainingQty,
        unit: toRequest ? stockUnit || unit : unit,
        ...(!toRequest && factor !== 1 ? { unitFactor: factor, stockUnit } : {}),
        vendor,
        rate,
        status: moveRemainingTo === "Purchase Request" ? "pending" : "Order Place",
        createdAt: new Date()
      };

      if (moveRemainingTo === "Order Place") {
        remainingData.orderNumber = orderNumber;
      }

      await db.collection(targetCollection).insertOne(remainingData);
    }

    // 4. DELETE THE ORIGINAL ORDER
    await db.collection("Order place Purchase").deleteOne({ _id: new ObjectId(originalOrderId) });

    return NextResponse.json({ success: true });
  } catch (error: any) {
    console.error("Receive Error:", error);
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}

export async function PATCH(req: NextRequest) {
  try {
    const client = await clientPromise;
    const db = client.db("dev_oms_db");
    const { id, receivedQty, rate, userName } = { ...(await req.json()), userName: await sessionName(req) }; // userName from the login

    if (!id) return NextResponse.json({ error: "ID is required" }, { status: 400 });

    // 1. Find the existing record to get the old values
    // Note: Ensure your collection name is consistent (you used "Received purchase" in POST)
    const existingRecord = await db.collection("Received purchase").findOne({
      _id: new ObjectId(id)
    });

    if (!existingRecord) {
      return NextResponse.json({ error: "Record not found" }, { status: 404 });
    }

    const oldQty = Number(existingRecord.receivedQty || 0);
    const newQty = Number(receivedQty);
    const qtyDifference = newQty - oldQty; // e.g., 55 - 50 = +5
    // Stock side in the stock unit when this purchase was in another unit.
    const editFactor = Number(existingRecord.unitFactor) || 1;
    const stockDifference = round3(qtyDifference * editFactor);
    const editStockRate = Math.round((Number(rate) / editFactor) * 100) / 100;

    // 2. Update the "Received purchase" log
    const updateResult = await db.collection("Received purchase").updateOne(
      { _id: new ObjectId(id) },
      {
        $set: {
          receivedQty: newQty,
          rate: Number(rate),
          ...(editFactor !== 1 ? { stockQty: round3(newQty * editFactor) } : {})
        }
      }
    );

    // 3. Sync with STOCK DB
    // Use $inc with the difference (qtyDifference). Matched by itemId when
    // the original record has one - sku isn't guaranteed unique across
    // stock documents (real data has had duplicates), and a sku-only match
    // can silently update the wrong item's stock record.
    const editItemFilter = existingRecord.itemId
      ? { _id: new ObjectId(existingRecord.itemId) }
      : { sku: existingRecord.sku };
    await db.collection("stock").updateOne(
      editItemFilter,
      {

        $inc: { quantity: stockDifference },
        $set: { rate: editStockRate, lastUpdated: new Date() }
      }
    );
    // --- CHANGE: ITEM LEDGER UPDATE ---
    if (existingRecord.sku) {
      await db.collection<any>("items").updateOne(
        { sku: existingRecord.sku },
        {
          // 1. Still update the main stock balance
          $inc: { currentStock: stockDifference },

          // 2. Add a BRAND NEW entry to show the edit history
          $push: {
            history: {
              type: `EDIT_PURCHASE by ${userName || "Admin"}`,
              qty: stockDifference,  // Just the change (e.g., +5 or -5), in the stock unit
              date: new Date(),
              orderNo: existingRecord.orderNumber,
              otherDetails: `Qty adjusted from ${oldQty} to ${newQty}`
            }
          }as any
        }
      );
    }

    return NextResponse.json({
      success: true,
      newTotalReceived: newQty,
      stockAdjustedBy: stockDifference
    });

  } catch (error: any) {
    console.error("Update Error:", error);
    return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  }
}