/**
 * Stock merge test (lib/stockMerge.ts) - TEST database only.
 *
 * Usage:
 *   JITI_ALIAS='{"@":"<repo root>"}' MERGE_TEST_DB=dev_oms_merge_test npx jiti scripts/test-stock-merge.ts
 *   (MONGODB_URI from the environment or .env.local)
 *
 * SAFETY: refuses to run unless the DB name contains "test" and is not
 * dev_oms_db. It works only inside that DB and drops it at the end.
 *
 * Steps: 3 items of the same thing -> merge -> orders by each name ->
 * ship / cancel (same sku-based $inc the real routes use) -> undo merge.
 * Stock is checked after every step.
 */
import fs from "fs";
import { MongoClient, ObjectId, type Db } from "mongodb";
import { mergeItems, undoMerge, editAlias, findNameClash, MergeError } from "@/lib/stockMerge";

const DB = process.env.MERGE_TEST_DB || "";
if (!DB.includes("test") || DB === "dev_oms_db") {
  console.error("Set MERGE_TEST_DB to a database name containing 'test' (never dev_oms_db).");
  process.exit(1);
}
let uri = process.env.MONGODB_URI || "";
if (!uri) {
  const env = fs.readFileSync(".env.local", "utf8");
  uri = (env.match(/^MONGODB_URI=(.*)$/m)?.[1] || "").trim().replace(/^["']|["']$/g, "");
}

let failed = 0;
function check(label: string, got: unknown, want: unknown) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}: got ${JSON.stringify(got)}${ok ? "" : `, want ${JSON.stringify(want)}`}`);
}

async function qty(db: Db, sku: string) {
  const s = await db.collection("stock").findOne({ sku });
  const i = await db.collection("items").findOne({ sku });
  return [Number(s?.quantity) || 0, Number(i?.currentStock) || 0];
}

// What the real order routes do, by the order's sku.
async function ship(db: Db, orderId: ObjectId) {
  const o = await db.collection("sellerorders").findOne({ _id: orderId });
  await db.collection("stock").updateOne({ sku: o!.sku }, { $inc: { quantity: -o!.reQty } });
  await db.collection("items").updateOne({ sku: o!.sku }, { $inc: { currentStock: -o!.reQty } });
  await db.collection("sellerorders").updateOne({ _id: orderId }, { $set: { status: "READY TO SHIP" } });
}
async function cancelShipped(db: Db, orderId: ObjectId) {
  const o = await db.collection("sellerorders").findOne({ _id: orderId });
  await db.collection("stock").updateOne({ sku: o!.sku }, { $inc: { quantity: o!.reQty } });
  await db.collection("items").updateOne({ sku: o!.sku }, { $inc: { currentStock: o!.reQty } });
  await db.collection("sellerorders").updateOne({ _id: orderId }, { $set: { status: "CANCELL ORDER" } });
}
async function order(db: Db, itemName: string, sku: string, qtyN: number) {
  const s = await db.collection("stock").findOne({ sku });
  const r = await db.collection("sellerorders").insertOne({ orderNo: `T${Date.now()}${Math.random()}`, itemName, sku, itemId: s!._id, reQty: qtyN, status: "TO CHECK" });
  return r.insertedId;
}

(async () => {
  const client = await MongoClient.connect(uri);
  const db = client.db(DB);
  try {
    await db.dropDatabase();
    const mk = async (sku: string, name: string, q: number) => {
      const _id = new ObjectId();
      await db.collection("stock").insertOne({ _id, sku, itemName: name, unit: "NOS", category: "TEST", quantity: q, reQty: 0 });
      await db.collection("items").insertOne({ _id, sku, itemName: name, unit: "NOS", category: "TEST", currentStock: q, reQty: 0, history: [] });
    };
    await mk("T1", "DIGITAL IC TRAINER DT-261", 5);
    await mk("T2", "DIGITAL TRAINER KIT", 3);
    await mk("T3", "IC TRAINER BOARD DT261", 2);
    const oldOrder = await order(db, "DIGITAL TRAINER KIT", "T2", 1); // placed before the merge

    // Merge with a physical-count correction (5+3+2 = 10, counted 9).
    const res = await mergeItems(client, db, { masterSku: "T1", skus: ["T1", "T2", "T3"], finalStock: 9, user: "test" });
    check("master stock after merge [stock, items]", await qty(db, "T1"), [9, 9]);
    check("merged items stock", [await qty(db, "T2"), await qty(db, "T3")], [[0, 0], [0, 0]]);
    check("linked names", res.aliases, ["DIGITAL TRAINER KIT", "IC TRAINER BOARD DT261"]);
    const moved = await db.collection("sellerorders").findOne({ _id: oldOrder });
    check("old order moved to master, name kept", [moved!.sku, moved!.itemName, moved!.originalSku], ["T1", "DIGITAL TRAINER KIT", "T2"]);
    check("merged item hidden", (await db.collection("stock").findOne({ sku: "T2" }))!.hidden, true);

    // Name rules.
    check("alias clash detected", (await findNameClash(db, ["digital trainer kit"]))?.sku, "T1");
    check("spacing around - ignored", (await findNameClash(db, ["digital ic trainer dt - 261"]))?.sku, "T1");
    await mk("T4", "OTHER ITEM", 1);
    let blocked = "";
    try {
      await editAlias(db, "T4", "add", "ic trainer board dt261");
    } catch (e) {
      blocked = e instanceof MergeError ? "blocked" : String(e);
    }
    check("same name on 2nd master blocked", blocked, "blocked");
    await editAlias(db, "T1", "add", "LOGIC TRAINER");

    // Orders by each name all use the master's stock.
    const o1 = await order(db, "DIGITAL IC TRAINER DT-261", "T1", 2);
    const o2 = await order(db, "DIGITAL TRAINER KIT", "T1", 1);
    const o3 = await order(db, "LOGIC TRAINER", "T1", 3);
    for (const o of [oldOrder, o1, o2, o3]) await ship(db, o);
    check("after shipping 1+2+1+3", await qty(db, "T1"), [2, 2]);
    await cancelShipped(db, o3);
    check("after cancelling the 3", await qty(db, "T1"), [5, 5]);

    // Undo: T2/T3 come back with their old stock; the merge added 9-5 = 4 to
    // the master, so the master goes 5 -> 1. Orders moved by the merge go back.
    const log = await db.collection("item_merge_logs").findOne({});
    await undoMerge(client, db, String(log!._id), "test");
    check("after undo T1/T2/T3", [await qty(db, "T1"), await qty(db, "T2"), await qty(db, "T3")], [[1, 1], [3, 3], [2, 2]]);
    const back = await db.collection("sellerorders").findOne({ _id: oldOrder });
    check("old order back on T2", [back!.sku, back!.originalSku ?? null], ["T2", null]);
    check("orders placed after merge stay on T1", (await db.collection("sellerorders").findOne({ _id: o2 }))!.sku, "T1");
    const t1 = await db.collection("stock").findOne({ sku: "T1" });
    check("master keeps only hand-added name", t1!.aliases, ["LOGIC TRAINER"]);
    check("T2 visible again", [(await db.collection("stock").findOne({ sku: "T2" }))!.hidden, (await db.collection("stock").findOne({ sku: "T2" }))!.mergedInto ?? null], [false, null]);
  } finally {
    await db.dropDatabase();
    await client.close();
  }
  console.log(failed ? `\n${failed} check(s) FAILED` : "\nAll checks passed");
  process.exit(failed ? 1 : 0);
})();
