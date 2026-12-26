import { ObjectId, type Db, type MongoClient } from "mongodb";
import { syncPurchaseRequest } from "@/lib/syncPurchaseRequest";
import { runWithTxn } from "@/lib/mongoTxn";

// Master item + linked names (aliases) + merge / undo for the Stock page.
//
// One physical item that was saved under several names (several SKUs) is
// merged into ONE master SKU. The other SKUs are kept (never deleted) but
// marked hidden + mergedInto, their names become the master's `aliases`, and
// every order that pointed at them is re-pointed to the master's sku/itemId.
// The order's own itemName is NOT changed, so the Orders page still shows the
// name that was ordered, while every existing stock path (which works by sku)
// now moves the master's stock.
//
// Fields added on `stock` and `items` docs:
//   aliases:   string[]  - linked names, as typed
//   aliasKeys: string[]  - normName() of each alias (indexed on `stock`)
//   mergedInto: sku of the master (only on merged items, which are also hidden)

export const MERGE_LOGS = "item_merge_logs";

/** trim, lowercase, collapse spaces, no spaces around "-". */
export function normName(s: unknown): string {
  return String(s ?? "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/\s*-\s*/g, "-")
    .trim();
}

export class MergeError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const cleanName = (s: unknown) => String(s ?? "").trim().replace(/\s+/g, " ");

/** Unique by normName, keeping the first spelling; drops names whose key is in `exclude`. */
function uniqueNames(names: string[], exclude: Set<string> = new Set()): string[] {
  const seen = new Set(exclude);
  const out: string[] = [];
  for (const n of names) {
    const c = cleanName(n);
    const k = normName(c);
    if (!k || seen.has(k)) continue;
    seen.add(k);
    out.push(c);
  }
  return out;
}

let indexReady = false;
async function ensureIndexes(db: Db) {
  if (indexReady) return;
  await db.collection("stock").createIndex({ aliasKeys: 1 });
  await db.collection("stock").createIndex({ mergedInto: 1 });
  await db.collection(MERGE_LOGS).createIndex({ createdAt: -1 });
  indexReady = true;
}

/**
 * Which active master already uses each of `names` (as its own name or an
 * alias)? Items in `ignoreSkus` are skipped. Returns the first clash found.
 */
export async function findNameClash(
  db: Db,
  names: string[],
  ignoreSkus: string[] = [],
): Promise<{ name: string; sku: string; itemName: string } | null> {
  const keys = new Map(names.map((n) => [normName(n), cleanName(n)]).filter(([k]) => k) as [string, string][]);
  if (keys.size === 0) return null;
  const active = await db
    .collection("stock")
    .find(
      { hidden: { $ne: true }, sku: { $nin: ignoreSkus } },
      { projection: { sku: 1, itemName: 1, aliases: 1 } },
    )
    .toArray();
  for (const d of active) {
    for (const n of [d.itemName, ...((d.aliases as string[]) || [])]) {
      const k = normName(n);
      if (keys.has(k)) return { name: keys.get(k)!, sku: String(d.sku), itemName: String(d.itemName) };
    }
  }
  return null;
}

const clashMessage = (c: { name: string; sku: string; itemName: string }) =>
  `"${c.name}" is already used by ${c.itemName} (${c.sku})`;

/** Add or remove one linked name on an active master. */
export async function editAlias(db: Db, sku: string, op: "add" | "remove", rawName: string) {
  await ensureIndexes(db);
  const doc = await db.collection("stock").findOne({ sku, hidden: { $ne: true } });
  if (!doc) throw new MergeError(404, "Active item not found");
  const name = cleanName(rawName);
  if (!name) throw new MergeError(400, "Enter a name");
  const current: string[] = (doc.aliases as string[]) || [];
  let next: string[];
  if (op === "add") {
    if (normName(name) === normName(doc.itemName)) throw new MergeError(400, "This is already the item's own name");
    if (current.some((a) => normName(a) === normName(name))) throw new MergeError(400, "This name is already linked");
    const clash = await findNameClash(db, [name], [sku]);
    if (clash) throw new MergeError(409, clashMessage(clash));
    next = [...current, name];
  } else {
    next = current.filter((a) => normName(a) !== normName(name));
  }
  const set = { aliases: next, aliasKeys: next.map(normName) };
  await db.collection("stock").updateOne({ _id: doc._id }, { $set: set });
  await db.collection("items").updateOne({ sku }, { $set: set });
  return next;
}

// Other collections that point at an item and move to the master on merge.
// Order place Purchase = stock on the way; item_catalogues = photos;
// gem_listings = GeM product links (their stock push uses the item).
// Received purchase, bills etc. are history and are left as they were.
const REPOINT: { col: string; bySku: boolean; itemId?: "string" | "objectId" }[] = [
  { col: "sellerorders", bySku: true, itemId: "objectId" },
  { col: "Order place Purchase", bySku: true, itemId: "string" },
  { col: "item_catalogues", bySku: true },
  { col: "gem_listings", bySku: false, itemId: "string" },
];

interface MergeInput {
  masterSku: string;
  skus: string[];
  newName?: string;
  finalStock: number;
  user: string;
}

/** Preview data for the merge modal (no writes). */
export async function loadForMerge(db: Db, skus: string[]) {
  const docs = await db
    .collection("stock")
    .find({ sku: { $in: skus } }, { projection: { sku: 1, itemName: 1, aliases: 1, quantity: 1, reQty: 1, unit: 1, hidden: 1, mergedInto: 1 } })
    .toArray();
  return docs;
}

export async function mergeItems(client: MongoClient, db: Db, input: MergeInput) {
  await ensureIndexes(db);
  const skus = Array.from(new Set(input.skus.map((s) => String(s).trim()).filter(Boolean)));
  if (skus.length < 2) throw new MergeError(400, "Select at least 2 items to merge");
  if (!skus.includes(input.masterSku)) throw new MergeError(400, "The master must be one of the selected items");
  const finalStock = Number(input.finalStock);
  if (!Number.isFinite(finalStock) || finalStock < 0) throw new MergeError(400, "Final stock must be 0 or more");

  const stockDocs = await db.collection("stock").find({ sku: { $in: skus } }).toArray();
  const itemDocs = await db.collection("items").find({ sku: { $in: skus } }).toArray();
  for (const sku of skus) {
    const s = stockDocs.find((d) => d.sku === sku);
    if (!s) throw new MergeError(404, `Item ${sku} not found`);
    if (s.mergedInto) throw new MergeError(400, `${sku} is already merged into ${s.mergedInto}`);
    if (s.hidden === true) throw new MergeError(400, `${sku} is hidden - show it first or leave it out`);
  }
  const master = stockDocs.find((d) => d.sku === input.masterSku)!;
  const others = stockDocs.filter((d) => d.sku !== input.masterSku);
  const otherSkus = others.map((d) => String(d.sku));
  const units = new Set(stockDocs.map((d) => String(d.unit || "").trim().toUpperCase()));
  if (units.size > 1) throw new MergeError(400, `Units differ (${Array.from(units).join(", ")}) - only the same unit can be merged`);

  const masterName = cleanName(input.newName) || String(master.itemName);
  const allNames = [
    String(master.itemName),
    ...((master.aliases as string[]) || []),
    ...others.flatMap((o) => [String(o.itemName), ...((o.aliases as string[]) || [])]),
  ];
  const aliases = uniqueNames(allNames, new Set([normName(masterName)]));
  const clash = await findNameClash(db, [masterName, ...aliases], skus);
  if (clash) throw new MergeError(409, clashMessage(clash));

  const masterItemDoc = itemDocs.find((d) => d.sku === master.sku);
  const before = stockDocs.map((s) => {
    const it = itemDocs.find((d) => d.sku === s.sku);
    return {
      sku: String(s.sku),
      stockId: String(s._id),
      itemName: String(s.itemName),
      aliases: (s.aliases as string[]) || [],
      quantity: Number(s.quantity) || 0,
      currentStock: Number(it?.currentStock) || 0,
    };
  });

  const now = new Date();
  const masterOid = master._id as ObjectId;
  const breakdown = before.map((b) => `${b.sku}: ${b.quantity}`).join(" + ");
  const moves: { col: string; fromSku: string; fromItemId: string; ids: unknown[] }[] = [];
  const logId = new ObjectId();

  const session = client.startSession();
  try {
    await runWithTxn(session, async () => {
      moves.length = 0;
      // 1. Retire the other items first (frees their names for the master).
      for (const o of others) {
        const b = before.find((x) => x.sku === o.sku)!;
        const retire = { hidden: true, mergedInto: master.sku, mergedAt: now, quantity: 0 };
        await db.collection("stock").updateOne({ _id: o._id }, { $set: retire }, { session });
        await db.collection("items").updateOne(
          { sku: o.sku },
          {
            $set: { hidden: true, mergedInto: master.sku, mergedAt: now, currentStock: 0 },
            $push: {
              history: {
                type: `MERGED into ${master.sku} by ${input.user}`,
                qty: -b.currentStock,
                date: now,
                byWhom: input.user,
                otherDetails: `Merged into ${masterName} (${master.sku}). Stock moved to the master.`,
              },
            } as never,
          },
          { session },
        );
      }

      // 2. Master: name, linked names, final stock.
      const masterBefore = before.find((x) => x.sku === master.sku)!;
      const masterSet = { itemName: masterName, aliases, aliasKeys: aliases.map(normName) };
      await db.collection("stock").updateOne({ _id: masterOid }, { $set: { ...masterSet, quantity: finalStock } }, { session });
      await db.collection("items").updateOne(
        { sku: master.sku },
        {
          $set: { ...masterSet, currentStock: finalStock },
          $push: {
            history: {
              type: `MERGE by ${input.user}`,
              qty: finalStock - masterBefore.currentStock,
              date: now,
              byWhom: input.user,
              otherDetails: `Merged ${otherSkus.join(", ")} into this item. Stock ${breakdown} -> final ${finalStock}.`,
            },
          } as never,
        },
        { session },
      );

      // 3. Re-point orders and linked records; remember what moved for undo.
      for (const o of others) {
        const fromItemId = String(o._id);
        for (const r of REPOINT) {
          const filter = r.bySku ? { sku: o.sku } : { itemId: fromItemId };
          const ids = (await db.collection(r.col).find(filter, { projection: { _id: 1 }, session }).toArray()).map((d) => d._id);
          if (ids.length === 0) continue;
          const set: Record<string, unknown> = {};
          if (r.bySku) set.sku = master.sku;
          if (r.itemId === "objectId") set.itemId = masterOid;
          if (r.itemId === "string") set.itemId = String(masterOid);
          if (r.col === "sellerorders") {
            await db.collection(r.col).updateMany(
              { _id: { $in: ids } },
              [{ $set: { ...set, originalSku: { $ifNull: ["$originalSku", "$sku"] }, originalItemId: { $ifNull: ["$originalItemId", "$itemId"] } } }],
              { session },
            );
          } else {
            await db.collection(r.col).updateMany({ _id: { $in: ids } }, { $set: set }, { session });
          }
          moves.push({ col: r.col, fromSku: String(o.sku), fromItemId, ids });
        }
        // Open auto Purchase Requests of a merged item: removed here and
        // rebuilt for the master by syncPurchaseRequest below.
        await db.collection("purchase_requests").deleteMany({ sku: o.sku, status: "Purchase Request" }, { session });
      }

      await db.collection(MERGE_LOGS).insertOne(
        {
          _id: logId,
          masterSku: master.sku,
          masterId: masterOid,
          masterNameBefore: String(master.itemName),
          masterAliasesBefore: (master.aliases as string[]) || [],
          masterName,
          mergedSkus: otherSkus,
          before,
          finalStock,
          moves,
          user: input.user,
          createdAt: now,
          undone: false,
        },
        { session },
      );
    });
  } finally {
    await session.endSession();
  }

  // Recount pending qty + rebuild the Purchase Request from the moved orders.
  await syncPurchaseRequest(db, master.sku, {
    itemId: String(masterOid),
    itemName: masterName,
    category: String(master.category || masterItemDoc?.category || ""),
    unit: String(master.unit || ""),
  });
  for (const sku of otherSkus) await syncPurchaseRequest(db, sku);

  const movedOrders = moves.filter((m) => m.col === "sellerorders").reduce((n, m) => n + m.ids.length, 0);
  return { logId: String(logId), masterSku: master.sku, masterName, aliases, movedOrders };
}

export async function undoMerge(client: MongoClient, db: Db, logIdRaw: string, user: string) {
  if (!ObjectId.isValid(logIdRaw)) throw new MergeError(400, "Invalid log id");
  const logId = new ObjectId(logIdRaw);
  const log = await db.collection(MERGE_LOGS).findOne({ _id: logId });
  if (!log) throw new MergeError(404, "Merge log not found");
  if (log.undone) throw new MergeError(400, "This merge is already undone");
  const allSkus: string[] = [log.masterSku, ...(log.mergedSkus as string[])];
  const newer = await db.collection(MERGE_LOGS).findOne({
    _id: { $ne: logId },
    undone: { $ne: true },
    createdAt: { $gt: log.createdAt },
    $or: [{ masterSku: { $in: allSkus } }, { mergedSkus: { $in: allSkus } }],
  });
  if (newer) throw new MergeError(409, `Undo the newer merge into ${newer.masterSku} first`);

  const before = log.before as { sku: string; stockId: string; itemName: string; aliases: string[]; quantity: number; currentStock: number }[];
  const masterBefore = before.find((b) => b.sku === log.masterSku)!;
  const masterNow = await db.collection("stock").findOne({ sku: log.masterSku });
  const masterItemNow = await db.collection("items").findOne({ sku: log.masterSku });
  if (!masterNow) throw new MergeError(404, "Master item not found");
  for (const sku of log.mergedSkus as string[]) {
    const d = await db.collection("stock").findOne({ sku });
    if (!d || d.mergedInto !== log.masterSku) throw new MergeError(409, `${sku} is no longer merged into ${log.masterSku}`);
  }

  // Names the master got from this merge go back to their items; names
  // linked by hand after the merge stay on the master.
  const takenBack = new Set(
    before.filter((b) => b.sku !== log.masterSku).flatMap((b) => [b.itemName, ...(b.aliases || [])]).map(normName),
  );
  const masterAliases = uniqueNames(
    [...(log.masterAliasesBefore as string[]), ...((masterNow.aliases as string[]) || []).filter((a) => !takenBack.has(normName(a)))],
    new Set([normName(log.masterNameBefore), ...takenBack]),
  );
  // Stock: take back what the merge added to the master; the merged items
  // get their old stock. Sales since the merge stay with the master.
  const added = Number(log.finalStock) - masterBefore.quantity;
  const addedItems = Number(log.finalStock) - masterBefore.currentStock;
  const now = new Date();

  const session = client.startSession();
  try {
    await runWithTxn(session, async () => {
      const masterSet = { itemName: log.masterNameBefore, aliases: masterAliases, aliasKeys: masterAliases.map(normName) };
      await db.collection("stock").updateOne(
        { sku: log.masterSku },
        { $set: { ...masterSet, quantity: (Number(masterNow.quantity) || 0) - added } },
        { session },
      );
      await db.collection("items").updateOne(
        { sku: log.masterSku },
        {
          $set: { ...masterSet, currentStock: (Number(masterItemNow?.currentStock) || 0) - addedItems },
          $push: {
            history: { type: `MERGE UNDONE by ${user}`, qty: -addedItems, date: now, byWhom: user, otherDetails: `Undo of merge (${(log.mergedSkus as string[]).join(", ")}).` },
          } as never,
        },
        { session },
      );
      for (const b of before.filter((x) => x.sku !== log.masterSku)) {
        const set = { itemName: b.itemName, aliases: b.aliases || [], aliasKeys: (b.aliases || []).map(normName), hidden: false };
        await db.collection("stock").updateOne(
          { sku: b.sku },
          { $set: { ...set, quantity: b.quantity }, $unset: { mergedInto: "", mergedAt: "" } },
          { session },
        );
        await db.collection("items").updateOne(
          { sku: b.sku },
          {
            $set: { ...set, currentStock: b.currentStock },
            $unset: { mergedInto: "", mergedAt: "" },
            $push: { history: { type: `MERGE UNDONE by ${user}`, qty: b.currentStock, date: now, byWhom: user, otherDetails: `Separated again from ${log.masterSku}.` } } as never,
          },
          { session },
        );
      }
      for (const m of log.moves as { col: string; fromSku: string; fromItemId: string; ids: unknown[] }[]) {
        const r = REPOINT.find((x) => x.col === m.col);
        if (!r) continue;
        if (m.col === "sellerorders") {
          await db.collection(m.col).updateMany(
            { _id: { $in: m.ids as ObjectId[] } },
            [
              {
                $set: {
                  sku: m.fromSku,
                  itemId: new ObjectId(m.fromItemId),
                  originalSku: { $cond: [{ $eq: ["$originalSku", m.fromSku] }, "$$REMOVE", "$originalSku"] },
                  originalItemId: { $cond: [{ $eq: ["$originalSku", m.fromSku] }, "$$REMOVE", "$originalItemId"] },
                },
              },
            ],
            { session },
          );
        } else {
          const set: Record<string, unknown> = {};
          if (r.bySku) set.sku = m.fromSku;
          if (r.itemId === "string") set.itemId = m.fromItemId;
          await db.collection(m.col).updateMany({ _id: { $in: m.ids as ObjectId[] } }, { $set: set }, { session });
        }
      }
      await db.collection(MERGE_LOGS).updateOne({ _id: logId }, { $set: { undone: true, undoneBy: user, undoneAt: now } }, { session });
    });
  } finally {
    await session.endSession();
  }

  for (const sku of allSkus) await syncPurchaseRequest(db, sku);
  return { ok: true };
}
