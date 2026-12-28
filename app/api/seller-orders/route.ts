import { NextResponse, after } from "next/server";
import clientPromise from "@/lib/mongodb";
import SellerOrder from "@/models/SellerOrder";
import mongoose from "mongoose";
import { ObjectId } from "mongodb";
import dbConnect from "@/lib/dbConnect";
import { syncPurchaseRequest } from "@/lib/syncPurchaseRequest";
import { resolveOrderUnit, round3, UnitError } from "@/lib/unitConversion";
import { sessionName } from "@/lib/auth";

// A seller's registered instituteName is the single source of truth for how that
// institute's name should read on an order — instituteName typed/scraped at order-creation
// time can otherwise drift from it (e.g. word order flipped), which silently splits that
// institute's history across two different names in every report/ledger that groups by
// instituteName text. Whenever a valid sellerId is present, this is preferred over
// whatever raw text was submitted.
async function resolveCanonicalInstituteName(db: any, sellerId: any, fallback: string): Promise<string> {
  if (!sellerId || !ObjectId.isValid(sellerId)) return fallback;
  try {
    const seller = await db.collection("sellers").findOne({ _id: new ObjectId(sellerId) });
    return seller?.instituteName || fallback;
  } catch {
    return fallback;
  }
}

async function connectDB() {
  await clientPromise;
  await dbConnect();
}

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
};

export async function OPTIONS() {
  return new NextResponse(null, { status: 200, headers: corsHeaders });
}

export async function POST(req: Request) {
  try {
    const client = await clientPromise;
    const db = client.db("dev_oms_db");

    await connectDB();
    const data = await req.json();
    data.createdBy = await sessionName(req); // from the login, never from the browser

    // Check for duplicate contract number - scoped to the same item so one
    // contract can legitimately be split across several line items (e.g. a
    // variant-quantity split: 10 Red + 10 Blue under the same contract no.),
    // while still blocking an accidental double-submit of the exact same
    // line. Falls back to contractNo-only when itemId isn't present (e.g.
    // GeM Chrome Extension imports), matching the original behavior there.
    if (data.contractNo && data.contractNo.trim() !== "") {
      const dupQuery: any = { contractNo: data.contractNo.trim() };
      if (data.itemId) dupQuery.itemId = data.itemId;
      const existingContract = await db.collection("sellerorders").findOne(dupQuery);
      if (existingContract) {
        return NextResponse.json({ error: "Duplicate contract number", duplicate: true }, { status: 409, headers: corsHeaders });
      }
    }

    // --- 1. GENERATE ORDER NO ---
    const lastOrder = await SellerOrder.findOne({}, { orderNo: 1 }).sort({ orderNo: -1 });
    let newOrderNo = "OD0001";
    if (lastOrder && lastOrder.orderNo) {
      const lastNoMatch = lastOrder.orderNo.match(/\d+/);
      const lastNoNumeric = lastNoMatch ? parseInt(lastNoMatch[0]) : 0;
      newOrderNo = `OD${(lastNoNumeric + 1).toString().padStart(4, "0")}`;
    }

    // --- 2. DUPLICATE CHECK FOR ORDER NO ---
    let isDuplicate = await SellerOrder.exists({ orderNo: newOrderNo });
    while (isDuplicate) {
      const lastNoNumeric = parseInt(newOrderNo.replace("OD", ""));
      newOrderNo = `OD${(lastNoNumeric + 1).toString().padStart(4, "0")}`;
      isDuplicate = await SellerOrder.exists({ orderNo: newOrderNo });
    }

    const orderQty = Number(data.orderQty || data.qty || 0);
    const rate = Number(data.rate || 0);
    const totalAmount = Number(data.total || data.totalAmount || (orderQty * rate));
    const itemSku = data.sku?.trim() || "";
    // Order keeps the buyer's qty + unit; stock moves by qty x unitFactor
    // in the item's base unit (lib/unitConversion.ts).
    const isRawImport = data.source === "GeM Chrome Extension" || !data.sellerId || !data.firmCode || !data.itemId;
    let conv: { unit: string; stockUnit: string; unitFactor: number } | null = null;
    try {
      conv = await resolveOrderUnit(db, itemSku, data.unit);
    } catch (e) {
      // A raw GeM import is never blocked - it gets checked when verified.
      if (!(e instanceof UnitError) || !isRawImport) {
        if (e instanceof UnitError) return NextResponse.json({ error: e.message }, { status: 400, headers: corsHeaders });
        throw e;
      }
    }
    const stockQty = round3(orderQty * (conv?.unitFactor || 1));

    // If order comes from GeM Chrome Extension or is missing mandatory Mongoose fields (like sellerId/firmCode/itemId), handle insertion safely
    if (isRawImport) {
      const rawInstituteName = data.instituteName || data.buyerDesignation || "GeM Buyer";
      const newOrderDoc = {
        orderNo: newOrderNo,
        firmCode: data.firmCode || "GeM",
        sellerId: data.sellerId || null,
        instituteName: await resolveCanonicalInstituteName(db, data.sellerId, rawInstituteName),
        itemId: data.itemId || null,
        itemName: data.itemName || data.itemNameRaw || "GeM Order Item",
        category: data.category || "General",
        unit: data.unit || "nos",
        ...(conv && itemSku ? { unit: conv.unit, stockUnit: conv.stockUnit, unitFactor: conv.unitFactor } : {}),
        sku: itemSku,
        contractDate: data.contractDate || "",
        contractNo: (data.contractNo || "").trim(),
        contractUrl: data.contractUrl || data.pdfLink || "",
        reQty: orderQty,
        rate: rate,
        totalAmount: totalAmount,
        remark: data.remark || (data.location ? `Location: ${data.location}` : "Imported from GeM"),
        status: data.status || "TO CHECK",
        isAdvance: !!data.isAdvance,
        merged: false,
        mergedFromOrderId: null,
        isPaid: false,
        transportName: "",
        transportRemark: "",
        deliveryDate: data.deliveryDate || "",
        createdBy: data.createdBy || "",
        createdAt: new Date(),
        updatedAt: new Date()
      };

      const insertResult = await db.collection("sellerorders").insertOne(newOrderDoc);

      return NextResponse.json({ ...newOrderDoc, _id: insertResult.insertedId }, { status: 201, headers: corsHeaders });
    }

    // --- 3. STANDARD CREATE ORDER FOR FORM SUBMISSIONS ---
    const newOrder = await SellerOrder.create({
      ...data,
      orderNo: newOrderNo,
      reQty: orderQty,
      totalAmount,
      sku: itemSku,
      ...(conv ? { unit: conv.unit, stockUnit: conv.stockUnit, unitFactor: conv.unitFactor } : {}),
      // Trimmed separately from the dup-check above (which already trims)
      // so a leading/trailing space pasted into the form can't slip through
      // untrimmed and silently break exact-contractNo duplicate detection
      // elsewhere (GeM Order Intake, this same check on the next order).
      contractNo: (data.contractNo || "").trim(),
      instituteName: await resolveCanonicalInstituteName(db, data.sellerId, data.instituteName),
      status: data.status || "TO CHECK",
    });

    // Deduct stock from GeM Listings if a contract URL is provided
    if (orderQty > 0 && data.contractUrl && data.contractUrl.trim() !== "") {
      await db.collection("gem_listings").updateOne(
        { 
          firmCode: data.firmCode, 
          itemId: String(data.itemId)
        },
        {
          $inc: { availGemStock: -orderQty }
        }
      );
      await db.collection("gem_listings").updateOne(
        { 
          firmCode: data.firmCode, 
          itemId: String(data.itemId),
          availGemStock: { $lt: 0 }
        },
        {
          $set: { availGemStock: 0 }
        }
      );
    }

    // --- 4. UPDATE STOCK & ITEMS DB ---
    if (itemSku && orderQty > 0) {
      const skuFilter = { sku: itemSku };

      await db.collection("stock").updateOne(
        skuFilter,
        { $inc: { reQty: stockQty } },
        { upsert: false }
      );

      await db.collection("items").updateOne(
        skuFilter,
        { $inc: { reQty: stockQty } },
        { upsert: false }
      );
    }

    // --- 5. AUTO PURCHASE REQUEST ---
    // Runs after the response is sent (via next/server's after()) rather than
    // blocking it — this does 4+ sequential cross-collection queries, and
    // awaiting it here before responding was pushing order-save latency past
    // Vercel's function timeout on the live deployment, which made the client
    // see a fetch/JSON-parse failure ("Check your server connection.") even
    // though the order itself had already been written to Mongo.
    if (itemSku && orderQty > 0) {
      after(async () => {
        try {
          await syncPurchaseRequest(db, itemSku, {
            itemId: data.itemId,
            itemName: data.itemName,
            category: data.category,
            unit: data.unit,
            orderNo: newOrderNo
          });
        } catch (prError) {
          console.error("[AUTO PR ERROR] Failed to sync purchase request:", prError);
        }
      });
    }

    return NextResponse.json({ ...newOrder.toObject() }, { status: 201, headers: corsHeaders });
  } catch (error: any) {
    console.error("CRITICAL POST ERROR:", error);
    return NextResponse.json({ error: error.message }, { status: 500, headers: corsHeaders });
  }
}

// Default page load fetches every order within the 45-day window (no count
// cap - removed since it was hiding orders older than the newest 250 within
// that window). Pass ?all=1 to fetch complete order history (used by the
// Orders board's explicit "Load All Orders" action).
const DEFAULT_DAYS_WINDOW = 45;

// Fields a "light" caller (Reconciliation/Statement - matching bank credits
// against open bills) actually reads. The full response below additionally
// does 2 aggregation pipelines (purchase_requests, Order place Purchase) and
// a stock lookup to annotate every order with prQty/opQty/stockQty/
// stockReQty for the Orders dashboard - none of that is relevant here, and
// paying for it tripled the payload (5.6MB full vs well under 1MB light)
// and the server-side work on every Reconciliation/Statement page load.
const LIGHT_PROJECTION = {
  orderNo: 1,
  firmCode: 1,
  instituteName: 1,
  itemName: 1,
  contractDate: 1,
  createdAt: 1,
  totalAmount: 1,
  paidAmount: 1,
  deductionAmount: 1,
  isPaid: 1,
  status: 1,
  billExemptReason: 1,
} as const;

// Reads `filter` newest-first in parallel skip/limit chunks instead of one
// cursor. The Atlas cluster caps throughput per query, not in total:
// measured 2,000 orders = 16.1s as one find() vs 2.4s as 8 parallel finds
// of 250. Order (createdAt desc, _id desc as tiebreak) matches a single find.
const CHUNK_SIZE = 250;
const CHUNK_CONCURRENCY = 8;
async function findInParallelChunks(col: any, filter: any, opts: { limit?: number; projection?: any } = {}) {
  const total = await col.countDocuments(filter);
  const wanted = opts.limit ? Math.min(opts.limit, total) : total;
  const skips: number[] = [];
  for (let s = 0; s < wanted; s += CHUNK_SIZE) skips.push(s);
  const chunks: any[][] = new Array(skips.length);
  let next = 0;
  const worker = async () => {
    while (next < skips.length) {
      const i = next++;
      chunks[i] = await col
        .find(filter, opts.projection ? { projection: opts.projection } : {})
        .sort({ createdAt: -1, _id: -1 })
        .skip(skips[i])
        .limit(Math.min(CHUNK_SIZE, wanted - skips[i]))
        .toArray();
    }
  };
  await Promise.all(Array.from({ length: Math.min(CHUNK_CONCURRENCY, skips.length) }, worker));
  return chunks.flat();
}


// Only the fields the Orders table, its row actions (status change, partial
// ship, delivery, return, edit, label print) and the Edit Order form read.
// Billing/payment-reconciliation fields etc. are left out of the list.
const LIST_PROJECTION = {
  orderNo: 1, createdAt: 1, labelPrinted: 1, labelPrintedAt: 1,
  firmCode: 1, subParty: 1, createdBy: 1, isAdvance: 1, merged: 1, mergedFromOrderId: 1,
  sellerId: 1, instituteName: 1, category: 1, itemId: 1, itemName: 1, sku: 1, unit: 1,
  contractNo: 1, contractUrl: 1, contractDate: 1,
  reQty: 1, orderQty: 1, unitFactor: 1, stockUnit: 1, rate: 1, totalAmount: 1, remark: 1, status: 1, isPaid: 1,
  transportName: 1, transportRemark: 1, deliveryDate: 1,
} as const;

const ORDER_TABS = ["TO CHECK", "READY TO SHIP", "DELIVERY", "CANCELL ORDER", "RETURN ORDER", "RETURN RECEIVED", "FULFILLED", "HISAB"];

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Builds the Mongo filter for the Orders board from query params. Mirrors
// the old client-side filter: case-insensitive "contains" on each text box
// (Firm box also matches subParty), date range on createdAt in IST, and
// the 45-day window unless all=1. `tab` is returned separately so the tab
// counts can be computed over the same filter without it.
function buildOrdersFilter(sp: URLSearchParams) {
  const and: any[] = [];
  if (sp.get("all") !== "1") {
    and.push({ createdAt: { $gte: new Date(Date.now() - DEFAULT_DAYS_WINDOW * 24 * 60 * 60 * 1000) } });
  }
  const contains = (v: string | null) => ({ $regex: escapeRegex((v || "").trim()), $options: "i" });
  const text: [string, string][] = [["itemName", "itemName"], ["category", "category"], ["buyerName", "instituteName"], ["contractNo", "contractNo"]];
  for (const [param, field] of text) {
    if ((sp.get(param) || "").trim()) and.push({ [field]: contains(sp.get(param)) });
  }
  if ((sp.get("firm") || "").trim()) {
    and.push({ $or: [{ firmCode: contains(sp.get("firm")) }, { subParty: contains(sp.get("firm")) }] });
  }
  // Date inputs are plain yyyy-mm-dd picked by users in India - whole days in IST.
  const from = sp.get("startDate");
  const to = sp.get("endDate");
  const range: any = {};
  if (from && /^\d{4}-\d{2}-\d{2}$/.test(from)) range.$gte = new Date(`${from}T00:00:00.000+05:30`);
  if (to && /^\d{4}-\d{2}-\d{2}$/.test(to)) range.$lte = new Date(`${to}T23:59:59.999+05:30`);
  if (range.$gte || range.$lte) and.push({ createdAt: range });

  const base = and.length ? { $and: and } : {};
  const tab = sp.get("tab") || "ALL";
  const status = tab === "CANCEL" ? "CANCELL ORDER" : tab;
  const withTab = status === "ALL" ? base : { $and: [...and, { status }] };
  return { base, withTab };
}

// Adds prQty/opQty/stockQty/stockReQty to a set of orders - one aggregation
// each for PR and OP (matched only to the skus/names in `orders`) and one
// batched stock lookup, never a query per row.
async function enrichOrders(db: any, orders: any[]) {
  if (orders.length === 0) return orders;
  const skus = Array.from(new Set(orders.map(o => (o.sku || "").trim().toUpperCase()).filter(Boolean)));
  const names = Array.from(new Set(orders.map(o => (o.itemName || "").trim().toUpperCase()).filter(Boolean)));

  const normSku = { $toUpper: { $trim: { input: { $ifNull: ["$sku", ""] } } } };
  const normName = { $toUpper: { $trim: { input: { $ifNull: ["$itemName", ""] } } } };
  // Same sku-first grouping as before (a skuless legacy record is keyed by
  // name, and never merged into a sku-tracked item's total), restricted to
  // the items actually on this page.
  const onlyThese = { $expr: { $or: [{ $in: [normSku, skus] }, { $and: [{ $eq: [normSku, ""] }, { $in: [normName, names] }] }] } };
  const groupBy = (qtyField: string) => ({
    $group: { _id: { sku: normSku, name: normName }, total: { $sum: { $convert: { input: `$${qtyField}`, to: "double", onError: 0 } } } }
  });

  const itemIds = Array.from(new Set(orders.map((o: any) => o.itemId?.toString()).filter(Boolean))) as string[];
  const objectIds = itemIds.map(id => { try { return new ObjectId(id); } catch { return id; } });
  const STOCK_BATCH = 300;
  const stockBatches: Promise<any[]>[] = [];
  for (let i = 0; i < itemIds.length; i += STOCK_BATCH) {
    stockBatches.push(db.collection("stock").find(
      { $or: [{ _id: { $in: objectIds.slice(i, i + STOCK_BATCH) } }, { _id: { $in: itemIds.slice(i, i + STOCK_BATCH) } }] },
      { projection: { quantity: 1, reQty: 1 } }
    ).toArray());
  }

  const [prTotals, opTotals, stockItems] = await Promise.all([
    db.collection("purchase_requests").aggregate([{ $match: { status: "Purchase Request" } }, { $match: onlyThese }, groupBy("prQty")]).toArray(),
    db.collection("Order place Purchase").aggregate([{ $match: onlyThese }, groupBy("orderQty")]).toArray(),
    Promise.all(stockBatches).then(b => b.flat()),
  ]);

  const toMaps = (rows: any[]) => {
    const bySku: Record<string, number> = {};
    const byName: Record<string, number> = {};
    rows.forEach((r: any) => {
      const sku = r._id?.sku;
      const name = r._id?.name;
      if (sku) bySku[sku] = (bySku[sku] || 0) + r.total;
      else if (name) byName[name] = (byName[name] || 0) + r.total;
    });
    return { bySku, byName };
  };
  const pr = toMaps(prTotals);
  const op = toMaps(opTotals);

  const stockMap: Record<string, { totalQty: number; reQty: number }> = {};
  stockItems.forEach((s: any) => { stockMap[s._id.toString()] = { totalQty: s.quantity || 0, reQty: s.reQty || 0 }; });

  return orders.map((order: any) => {
    const skuKey = (order.sku || "").trim().toUpperCase();
    const nameKey = (order.itemName || "").trim().toUpperCase();
    const stockInfo = stockMap[order.itemId?.toString()] || { totalQty: 0, reQty: 0 };
    return {
      ...order,
      prQty: skuKey ? (pr.bySku[skuKey] || 0) : (pr.byName[nameKey] || 0),
      opQty: skuKey ? (op.bySku[skuKey] || 0) : (op.byName[nameKey] || 0),
      stockQty: stockInfo.totalQty,
      stockReQty: stockInfo.reQty,
    };
  });
}

// GET modes:
//  ?paged=1&page=N&pageSize=50&tab=..&itemName=..&category=..&firm=..&buyerName=..
//          &contractNo=..&startDate=..&endDate=..[&all=1]
//      -> { orders, total, page, pageSize, counts, amounts } - one page for the
//         Orders board, plus per-tab counts / ₹ totals for the same filters.
//  ?export=1&<same filters>   -> every matching order (full docs, array) for
//         Selling Report / Delivery Challan / label select-all.
//  ?light=1[&all=1]           -> Reconciliation/Statement (unchanged).
//  (none)[&all=1][&limit=N]   -> legacy enriched array (unchanged shape).
export async function GET(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const fetchAll = searchParams.get("all") === "1";
    const light = searchParams.get("light") === "1";
    const limitParam = parseInt(searchParams.get("limit") || "", 10);
    const limit = Number.isFinite(limitParam) && limitParam > 0 ? limitParam : 0;

    const client = await clientPromise;
    const db = client.db("dev_oms_db");
    const col = db.collection("sellerorders");

    if (searchParams.get("paged") === "1") {
      const { base, withTab } = buildOrdersFilter(searchParams);
      const pageSize = Math.min(Math.max(parseInt(searchParams.get("pageSize") || "50", 10) || 50, 1), 500);
      const page = Math.max(parseInt(searchParams.get("page") || "1", 10) || 1, 1);
      // `skip` (rows the client already has) wins over page when given - the
      // board's "Load More" appends from however many rows it currently shows.
      const skipParam = parseInt(searchParams.get("skip") || "", 10);
      const skip = Number.isFinite(skipParam) && skipParam >= 0 ? skipParam : (page - 1) * pageSize;
      const countsOnly = searchParams.get("countsOnly") === "1";

      const [pageOrders, statusRows] = await Promise.all([
        countsOnly ? Promise.resolve([]) : col.find(withTab, { projection: LIST_PROJECTION })
          .sort({ createdAt: -1, _id: -1 })
          .skip(skip)
          .limit(pageSize)
          .toArray(),
        col.aggregate([
          { $match: base },
          { $group: { _id: "$status", count: { $sum: 1 }, amount: { $sum: { $convert: { input: "$totalAmount", to: "double", onError: 0, onNull: 0 } } } } },
        ]).toArray(),
      ]);

      const counts: Record<string, number> = { ALL: 0 };
      const amounts: Record<string, number> = { ALL: 0 };
      ORDER_TABS.forEach(t => { counts[t] = 0; amounts[t] = 0; });
      statusRows.forEach((r: any) => {
        counts.ALL += r.count;
        amounts.ALL += r.amount;
        if (r._id in counts) { counts[r._id] += r.count; amounts[r._id] += r.amount; }
      });
      const tab = searchParams.get("tab") || "ALL";
      const tabKey = tab === "CANCEL" ? "CANCELL ORDER" : tab;

      const orders = await enrichOrders(db, pageOrders);
      return NextResponse.json({ orders, total: counts[tabKey] ?? 0, page, pageSize, counts, amounts }, { status: 200 });
    }

    if (searchParams.get("export") === "1") {
      const { withTab } = buildOrdersFilter(searchParams);
      const orders = await findInParallelChunks(col, withTab);
      return NextResponse.json(orders, { status: 200 });
    }

    const filterQuery = fetchAll ? {} : { createdAt: { $gte: new Date(Date.now() - DEFAULT_DAYS_WINDOW * 24 * 60 * 60 * 1000) } };

    if (light) {
      const lightOrders = await findInParallelChunks(col, filterQuery, { projection: LIGHT_PROJECTION });
      return NextResponse.json(lightOrders, { status: 200 });
    }

    const orders = await findInParallelChunks(col, filterQuery, { limit });
    return NextResponse.json(await enrichOrders(db, orders), { status: 200 });
  } catch (error: any) {
    console.error("GET Error:", error);
    return NextResponse.json({ error: "Fetch failed" }, { status: 500 });
  }
}
