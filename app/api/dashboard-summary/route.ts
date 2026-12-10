import { NextResponse } from "next/server";
import { statementLastEntryAddedAt } from "@/lib/statementDates";
import clientPromise from "@/lib/mongodb";
import { computeTeamActivity } from "@/lib/teamActivity";

// Orders in these statuses are void — never counted toward order value, payments, or activity.
const RETURN_FAMILY = ["CANCELL ORDER", "RETURN ORDER", "RETURN RECEIVED"];
// Still "in the pipeline" — not yet billed/settled.
const PENDING_STATUSES = ["TO CHECK", "READY TO SHIP", "DELIVERY"];

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

// GET: single-call aggregation powering the Summary dashboard — order value, today's
// activity, pending orders/payments, order-status pipeline, purchase intake, and a
// best-effort "who did what today" report mined from items.history.
export async function GET(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const firmCode = searchParams.get("firmCode");

    const client = await clientPromise;
    const db = client.db();

    const now = new Date();
    // "Today" and "this month" are India days (midnight IST), not the server's.
    // Vercel runs in UTC, where local midnight is 5:30 AM IST, so orders placed
    // between 12:00 and 5:30 AM were landing in the previous day. India has no
    // daylight saving, so a fixed +5:30 offset is exact.
    const IST_OFFSET_MS = 330 * 60 * 1000;
    const istNow = new Date(now.getTime() + IST_OFFSET_MS);
    const todayStart = new Date(
      Date.UTC(istNow.getUTCFullYear(), istNow.getUTCMonth(), istNow.getUTCDate()) - IST_OFFSET_MS
    );
    const todayEnd = new Date(todayStart.getTime() + 24 * 60 * 60 * 1000);
    const monthStart = new Date(Date.UTC(istNow.getUTCFullYear(), istNow.getUTCMonth(), 1) - IST_OFFSET_MS);

    const baseMatch: Record<string, any> = { status: { $nin: RETURN_FAMILY } };
    if (firmCode) baseMatch.firmCode = firmCode;

    const orders = db.collection("sellerorders");

    // A partial-ship split (see LOGIC C in app/api/seller-orders/[id]/route.ts)
    // creates a brand-new SellerOrder for the shipped portion, with its own
    // createdAt = right now - it's a split of an existing order, not a new
    // sale, but its fresh createdAt was making it look like one in "Today"/
    // "This Month" whenever an order placed on an earlier day got partially
    // shipped today. The split's own orderNo always carries a "-P<n>" suffix
    // (that route derives it as `${baseOrderNo}-P${n}`, a naming convention
    // exclusive to this feature), so excluding that pattern here keeps
    // Today/This Month counting only genuinely new orders. All-time totals
    // don't need this - a split's two halves' totalAmount still sums back to
    // the original order's, so nothing is double-counted there.
    const notSplitOrder = { orderNo: { $not: /-P\d+$/ } };

    const [facetResult] = await orders
      .aggregate([
        { $match: baseMatch },
        {
          $facet: {
            totals: [
              {
                $group: {
                  _id: null,
                  totalOrderValue: { $sum: { $ifNull: ["$totalAmount", 0] } },
                  totalReceived: { $sum: { $ifNull: ["$paidAmount", 0] } },
                  totalDeducted: { $sum: { $ifNull: ["$deductionAmount", 0] } },
                  orderCount: { $sum: 1 },
                },
              },
            ],
            today: [
              { $match: { createdAt: { $gte: todayStart, $lt: todayEnd }, ...notSplitOrder } },
              {
                $group: {
                  _id: null,
                  todayOrderValue: { $sum: { $ifNull: ["$totalAmount", 0] } },
                  todayOrderCount: { $sum: 1 },
                },
              },
            ],
            thisMonth: [
              { $match: { createdAt: { $gte: monthStart }, ...notSplitOrder } },
              {
                $group: {
                  _id: null,
                  monthOrderValue: { $sum: { $ifNull: ["$totalAmount", 0] } },
                  monthOrderCount: { $sum: 1 },
                },
              },
            ],
            // Sales per calendar month (India time), same rules as "This Month"
            // above so the latest bar always equals that card.
            monthly: [
              { $match: notSplitOrder },
              {
                $group: {
                  _id: { $dateToString: { format: "%Y-%m", date: "$createdAt", timezone: "Asia/Kolkata" } },
                  value: { $sum: { $ifNull: ["$totalAmount", 0] } },
                  count: { $sum: 1 },
                },
              },
              { $match: { _id: { $ne: null } } },
              { $sort: { _id: -1 } },
              { $limit: 12 },
            ],
            pending: [
              { $match: { status: { $in: PENDING_STATUSES } } },
              {
                $group: {
                  _id: null,
                  pendingOrderCount: { $sum: 1 },
                  pendingOrderValue: { $sum: { $ifNull: ["$totalAmount", 0] } },
                },
              },
            ],
            statusBreakdown: [
              {
                $group: {
                  _id: "$status",
                  count: { $sum: 1 },
                  value: { $sum: { $ifNull: ["$totalAmount", 0] } },
                },
              },
              { $sort: { value: -1 } },
            ],
            // Orders tagged with a subParty (e.g. "vinay") - an outside party
            // that actually supplied/handled the order but it's billed under
            // this firm's GST (see subParty's definition in models/SellerOrder.ts).
            // All-time, grouped so any future subParty tag shows up here too,
            // not just today's hardcoded one.
            subPartyBreakdown: [
              { $match: { subParty: { $exists: true, $nin: [null, ""] } } },
              {
                $group: {
                  _id: "$subParty",
                  count: { $sum: 1 },
                  value: { $sum: { $ifNull: ["$totalAmount", 0] } },
                },
              },
              { $sort: { value: -1 } },
            ],
            // Order totals for whichever firms have an "Owner" set on the
            // Registered Companies page (models/Company.ts's `owner` field) -
            // grouped by owner, so a firm's orders roll up under the person
            // who owns that firm. Firms with no owner set are left out here
            // entirely (they already show up in the overall totals above).
            ownerBreakdown: [
              {
                $lookup: {
                  from: "companies",
                  localField: "firmCode",
                  foreignField: "firmCode",
                  as: "companyInfo",
                },
              },
              { $unwind: { path: "$companyInfo", preserveNullAndEmptyArrays: true } },
              { $match: { "companyInfo.owner": { $exists: true, $nin: [null, ""] } } },
              {
                $group: {
                  _id: "$companyInfo.owner",
                  count: { $sum: 1 },
                  value: { $sum: { $ifNull: ["$totalAmount", 0] } },
                },
              },
              { $sort: { value: -1 } },
            ],
          },
        },
      ])
      .toArray();

    const totals = facetResult.totals[0] || { totalOrderValue: 0, totalReceived: 0, totalDeducted: 0, orderCount: 0 };
    const today = facetResult.today[0] || { todayOrderValue: 0, todayOrderCount: 0 };
    const thisMonth = facetResult.thisMonth[0] || { monthOrderValue: 0, monthOrderCount: 0 };
    const pending = facetResult.pending[0] || { pendingOrderCount: 0, pendingOrderValue: 0 };
    const statusBreakdown = (facetResult.statusBreakdown || []).map((s: any) => ({
      status: s._id || "Unknown",
      count: s.count,
      value: round2(s.value),
    }));
    const subPartyBreakdown = (facetResult.subPartyBreakdown || []).map((s: any) => ({
      subParty: s._id,
      count: s.count,
      value: round2(s.value),
    }));
    const ownerBreakdown = (facetResult.ownerBreakdown || []).map((o: any) => ({
      owner: o._id,
      count: o.count,
      value: round2(o.value),
    }));

    const monthlySales = (facetResult.monthly || [])
      .map((m: any) => ({ month: m._id as string, value: round2(m.value), count: m.count }))
      .reverse();

    // GeM orders waiting on the Fetch GeM Orders page: "Fetched Orders" tab
    // (raw_gem_orders) and "Intake" tab (gem_order_intake, minus disabled).
    const queueMatch: Record<string, any> = { disabled: { $ne: true } };
    if (firmCode) queueMatch.firmCode = firmCode;
    const sumQueue = async (name: string) => {
      const [r] = await db
        .collection(name)
        .aggregate([
          { $match: queueMatch },
          { $group: { _id: null, count: { $sum: 1 }, value: { $sum: { $ifNull: ["$totalAmount", 0] } } } },
        ])
        .toArray();
      return { count: r?.count || 0, value: round2(r?.value || 0) };
    };
    const [fetchedQueue, intakeQueue] = await Promise.all([sumQueue("raw_gem_orders"), sumQueue("gem_order_intake")]);

    // Bank credits still to be solved on the Reconciliation page, per firm.
    // Same split as that page's Pending tab: "review" already has an
    // institute and bill and only needs Confirm; "unmatched" still needs
    // someone to pick them.
    const reconMatch: Record<string, any> = { status: "pending" };
    if (firmCode) reconMatch.firmCode = firmCode;
    const reconAgg = await db
      .collection("bank_reconciliation_matches")
      .aggregate([
        { $match: reconMatch },
        {
          $project: {
            firmCode: 1,
            amount: { $ifNull: ["$creditedAmount", 0] },
            ready: {
              $and: [
                { $ifNull: ["$sellerId", false] },
                { $gt: [{ $size: { $ifNull: ["$billIds", []] } }, 0] },
              ],
            },
          },
        },
        {
          $group: {
            _id: "$firmCode",
            count: { $sum: 1 },
            value: { $sum: "$amount" },
            reviewCount: { $sum: { $cond: ["$ready", 1, 0] } },
            unmatchedCount: { $sum: { $cond: ["$ready", 0, 1] } },
          },
        },
        { $sort: { value: -1 } },
      ])
      .toArray();
    const reconPending = {
      count: reconAgg.reduce((s: number, r: any) => s + r.count, 0),
      value: round2(reconAgg.reduce((s: number, r: any) => s + r.value, 0)),
      reviewCount: reconAgg.reduce((s: number, r: any) => s + r.reviewCount, 0),
      unmatchedCount: reconAgg.reduce((s: number, r: any) => s + r.unmatchedCount, 0),
      byFirm: reconAgg.map((r: any) => ({
        firmCode: r._id || "—",
        count: r.count,
        value: round2(r.value),
        reviewCount: r.reviewCount,
        unmatchedCount: r.unmatchedCount,
      })),
    };

    const pendingPaymentValue = Math.max(0, round2(totals.totalOrderValue - totals.totalReceived - totals.totalDeducted));

    // Today's purchase intake (complements the sales-side numbers above)
    const purchaseMatch: Record<string, any> = { receivedAt: { $gte: todayStart, $lt: todayEnd } };
    const [purchaseAgg] = await db
      .collection("Received purchase")
      .aggregate([
        { $match: purchaseMatch },
        {
          $group: {
            _id: null,
            todayPurchaseValue: { $sum: { $multiply: [{ $ifNull: ["$receivedQty", 0] }, { $ifNull: ["$rate", 0] }] } },
            todayPurchaseCount: { $sum: 1 },
          },
        },
      ])
      .toArray();
    const purchase = purchaseAgg || { todayPurchaseValue: 0, todayPurchaseCount: 0 };

    const openPurchaseRequests = await db.collection("purchase_requests").countDocuments({ status: "Purchase Request" });

    // Bills generated today, broken down by firm - counts the generation
    // event itself (createdAt), not whether the bill is still valid, so a
    // bill cancelled later the same day still counts here.
    const billsMatch: Record<string, any> = { createdAt: { $gte: todayStart, $lt: todayEnd } };
    if (firmCode) billsMatch.firmCode = firmCode;
    const billsTodayAgg = await db
      .collection("bills")
      .aggregate([
        { $match: billsMatch },
        {
          $group: {
            _id: { $ifNull: ["$firmCode", "Unknown"] },
            count: { $sum: 1 },
            value: { $sum: { $ifNull: ["$grandTotal", 0] } },
          },
        },
        { $sort: { count: -1 } },
      ])
      .toArray();
    const billsToday = {
      totalCount: billsTodayAgg.reduce((s: number, r: any) => s + r.count, 0),
      totalValue: round2(billsTodayAgg.reduce((s: number, r: any) => s + r.value, 0)),
      byFirm: billsTodayAgg.map((r: any) => ({ firmCode: r._id, count: r.count, value: round2(r.value) })),
    };

    // Pending bills by firm: orders that still need a bill generated -
    // billId missing/null (matches both, same as /api/bills/eligible-orders),
    // not marked bill-exempt, and not cancelled. Grouped first by
    // firmCode+contractNo (one contract = one eventual bill, same grouping
    // eligible-orders uses; an order with no contractNo counts as its own
    // bill) then rolled up per firm to get a bill count, not a raw order-line count.
    const pendingBillsMatch: Record<string, any> = {
      billId: null,
      billExempt: { $ne: true },
      status: { $ne: "CANCELL ORDER" },
    };
    if (firmCode) pendingBillsMatch.firmCode = firmCode;
    const pendingBillsByFirmAgg = await orders
      .aggregate([
        { $match: pendingBillsMatch },
        {
          $group: {
            _id: {
              firmCode: { $ifNull: ["$firmCode", "Unknown"] },
              contractNo: { $ifNull: ["$contractNo", { $concat: ["_no_contract_", { $toString: "$_id" }] }] },
            },
            value: { $sum: { $ifNull: ["$totalAmount", 0] } },
          },
        },
        {
          $group: {
            _id: "$_id.firmCode",
            pendingBillCount: { $sum: 1 },
            pendingBillValue: { $sum: "$value" },
          },
        },
        { $sort: { pendingBillCount: -1 } },
      ])
      .toArray();
    const pendingBillsByFirm = pendingBillsByFirmAgg.map((r: any) => ({
      firmCode: r._id,
      count: r.pendingBillCount,
      value: round2(r.pendingBillValue),
    }));

    // Bills generated by team member (all-time, from bills.createdBy) - same
    // "counts the generation event" convention as billsToday above, so a
    // later-cancelled bill still counts toward who generated it.
    const billsByUserMatch: Record<string, any> = {};
    if (firmCode) billsByUserMatch.firmCode = firmCode;
    const billsByUserAgg = await db
      .collection("bills")
      .aggregate([
        { $match: billsByUserMatch },
        {
          $group: {
            _id: { $ifNull: ["$createdBy", "Unknown"] },
            count: { $sum: 1 },
            value: { $sum: { $ifNull: ["$grandTotal", 0] } },
          },
        },
        { $sort: { count: -1 } },
      ])
      .toArray();
    const billsByUser = billsByUserAgg.map((r: any) => ({
      username: r._id || "Unknown",
      count: r.count,
      value: round2(r.value),
    }));

    // Same breakdown, scoped to today only - lets someone see "who's generated
    // what today" without having to mentally subtract yesterday's all-time total.
    const billsByUserTodayMatch: Record<string, any> = { createdAt: { $gte: todayStart, $lt: todayEnd } };
    if (firmCode) billsByUserTodayMatch.firmCode = firmCode;
    const billsByUserTodayAgg = await db
      .collection("bills")
      .aggregate([
        { $match: billsByUserTodayMatch },
        {
          $group: {
            _id: { $ifNull: ["$createdBy", "Unknown"] },
            count: { $sum: 1 },
            value: { $sum: { $ifNull: ["$grandTotal", 0] } },
          },
        },
        { $sort: { count: -1 } },
      ])
      .toArray();
    const billsByUserToday = billsByUserTodayAgg.map((r: any) => ({
      username: r._id || "Unknown",
      count: r.count,
      value: round2(r.value),
    }));

    // Dashboard stats strip: bids still sitting untriaged, and items at/under their
    // reorder threshold — both cheap counts, computed alongside everything else here
    // so the dashboard has one summary endpoint to call rather than several small ones.
    const bidsPendingAction = await db.collection("gem_bids").countDocuments({ currentSection: "fetched_bid_data" });
    const lowStockCount = await db
      .collection("stock")
      .countDocuments({ reQty: { $gt: 0 }, $expr: { $lte: ["$quantity", "$reQty"] } });

    // GeM Sync report: how many Requirement Mapping Console rows were actioned
    // via each of the 3 buttons (all-time, from the append-only gem_action_log),
    // plus the current Sync Checklist snapshot (Pending vs Synced) for both of
    // its portions - Stock Update (gem_listings) and New Upload Link.
    // gem_action_log rows store `timestamp` as an ISO string (see
    // log_gem_action in app/api/gem-sync/route.ts), not a Date - ISO 8601's
    // zero-padded year-month-day-... ordering still sorts/compares correctly
    // as plain strings, so a string range match works fine here.
    const gemActionTodayMatch = { timestamp: { $gte: todayStart.toISOString(), $lt: todayEnd.toISOString() } };
    // Requirement Mapping Console's 3 action types (OK Link/Update Stock/New
    // Link) and the Sync Checklist's 2 (Stock Update/New Upload Link's own
    // "Sync"/"Sync to GeM" actions - see logGemAction's sync_stock_update/
    // sync_new_link calls in app/dashboard/gem-sync/page.tsx) are aggregated
    // separately, explicitly filtered by type each time - without that
    // filter, the second report's rows would otherwise also land in the
    // first's per-user map (as a spurious 0/0/0 row for a user who only did
    // Sync Checklist work today), since both event kinds share one log.
    const requirementMappingTypes = ["ok_link", "update_stock", "new_link"];
    const syncChecklistTypes = ["sync_stock_update", "sync_new_link"];
    const [okLinkCount, updateStockCount, newLinkActionCount, gemActionByUserTodayAgg, syncActionByUserTodayAgg] = await Promise.all([
      db.collection("gem_action_log").countDocuments({ type: "ok_link" }),
      db.collection("gem_action_log").countDocuments({ type: "update_stock" }),
      db.collection("gem_action_log").countDocuments({ type: "new_link" }),
      db
        .collection("gem_action_log")
        .aggregate([
          { $match: { ...gemActionTodayMatch, type: { $in: requirementMappingTypes } } },
          { $group: { _id: { by: { $ifNull: ["$by", "Unknown"] }, type: "$type" }, count: { $sum: 1 } } },
        ])
        .toArray(),
      db
        .collection("gem_action_log")
        .aggregate([
          { $match: { ...gemActionTodayMatch, type: { $in: syncChecklistTypes } } },
          { $group: { _id: { by: { $ifNull: ["$by", "Unknown"] }, type: "$type" }, count: { $sum: 1 } } },
        ])
        .toArray(),
    ]);
    // Per-user split of TODAY's action log only, for "who did how much GeM
    // Sync work today" - keyed by the `by` username each action was logged
    // under (see log_gem_action in app/api/gem-sync/route.ts).
    const gemByUserMap: Record<string, { okLink: number; updateStock: number; newLink: number }> = {};
    for (const row of gemActionByUserTodayAgg as any[]) {
      const user = row._id.by || "Unknown";
      if (!gemByUserMap[user]) gemByUserMap[user] = { okLink: 0, updateStock: 0, newLink: 0 };
      if (row._id.type === "ok_link") gemByUserMap[user].okLink = row.count;
      else if (row._id.type === "update_stock") gemByUserMap[user].updateStock = row.count;
      else if (row._id.type === "new_link") gemByUserMap[user].newLink = row.count;
    }
    const gemSyncByUserToday = Object.entries(gemByUserMap)
      .map(([username, c]) => ({ username, ...c, total: c.okLink + c.updateStock + c.newLink }))
      .sort((a, b) => b.total - a.total);

    // Same per-user split, for the Sync Checklist's own actions today.
    const syncByUserMap: Record<string, { stockUpdateSynced: number; newLinkSynced: number }> = {};
    for (const row of syncActionByUserTodayAgg as any[]) {
      const user = row._id.by || "Unknown";
      if (!syncByUserMap[user]) syncByUserMap[user] = { stockUpdateSynced: 0, newLinkSynced: 0 };
      if (row._id.type === "sync_stock_update") syncByUserMap[user].stockUpdateSynced = row.count;
      else if (row._id.type === "sync_new_link") syncByUserMap[user].newLinkSynced = row.count;
    }
    const syncActionsByUserToday = Object.entries(syncByUserMap)
      .map(([username, c]) => ({ username, ...c, total: c.stockUpdateSynced + c.newLinkSynced }))
      .sort((a, b) => b.total - a.total);
    const [stockUpdatePending, stockUpdateSynced, newUploadLinkPending, newUploadLinkSynced] = await Promise.all([
      db.collection("gem_listings").countDocuments({ status: "Pending" }),
      db.collection("gem_listings").countDocuments({ status: "Synced" }),
      db.collection("gem_new_link_checklist").countDocuments({ status: "Pending" }),
      db.collection("gem_new_link_checklist").countDocuments({ status: "Synced" }),
    ]);
    const gemSync = {
      actions: { okLink: okLinkCount, updateStock: updateStockCount, newLink: newLinkActionCount },
      checklist: {
        stockUpdate: { pending: stockUpdatePending, synced: stockUpdateSynced },
        newUploadLink: { pending: newUploadLinkPending, synced: newUploadLinkSynced },
      },
      byUserToday: gemSyncByUserToday,
      syncActionsByUserToday,
    };

    // Bank Statements staleness - how long since each firm's account was last
    // topped up with a fresh upload, so a forgotten account doesn't just sit
    // there silently going out of date. Sorted most-stale-first so the ones
    // needing attention surface at the top.
    const statementRows = await db
      .collection("account_statements")
      .find({}, { projection: { firmName: 1, bankName: 1, accountNumber: 1, closingBalance: 1, updatedAt: 1, createdAt: 1, lastEntryAddedAt: 1, "uploadHistory.uploadedAt": 1, "uploadHistory.addedCount": 1 } })
      .toArray();
    const msPerDay = 24 * 60 * 60 * 1000;
    // "Updated" = when new bank entries were last added, not updatedAt (which a
    // Miracle tick or a line delete also moves) - see lib/statementDates.
    const bankStatements = statementRows
      .map((s: any) => {
        const last = statementLastEntryAddedAt(s);
        return {
          firmName: s.firmName || "Unknown",
          bankName: s.bankName || "",
          accountNumber: s.accountNumber || "",
          closingBalance: round2(s.closingBalance || 0),
          updatedAt: last,
          daysSinceUpdate: last ? Math.floor((now.getTime() - last.getTime()) / msPerDay) : null,
        };
      })
      .sort((a, b) => (a.updatedAt?.getTime() ?? 0) - (b.updatedAt?.getTime() ?? 0));

    // Team activity today — merged from every user-attributed signal the app writes:
    // order status/purchase actions (items.history), new orders created (sellerorders.createdBy),
    // and GeM Sync file uploads / product completions (gem_sheets). Shared with the
    // Monthly/Yearly Team Performance view (see /api/team-performance) so both stay consistent.
    const teamActivity = await computeTeamActivity(db, { start: todayStart, end: todayEnd, firmCode });

    return NextResponse.json({
      totals: {
        totalOrderValue: round2(totals.totalOrderValue),
        orderCount: totals.orderCount,
        totalReceived: round2(totals.totalReceived),
        totalDeducted: round2(totals.totalDeducted),
        pendingPaymentValue,
      },
      today: {
        todayOrderValue: round2(today.todayOrderValue),
        todayOrderCount: today.todayOrderCount,
      },
      thisMonth: {
        monthOrderValue: round2(thisMonth.monthOrderValue),
        monthOrderCount: thisMonth.monthOrderCount,
      },
      pending: {
        pendingOrderCount: pending.pendingOrderCount,
        pendingOrderValue: round2(pending.pendingOrderValue),
      },
      statusBreakdown,
      subPartyBreakdown,
      ownerBreakdown,
      monthlySales,
      gemQueue: { fetched: fetchedQueue, intake: intakeQueue },
      reconPending,
      purchase: {
        todayPurchaseValue: round2(purchase.todayPurchaseValue || 0),
        todayPurchaseCount: purchase.todayPurchaseCount || 0,
        openPurchaseRequests,
      },
      teamActivity,
      billsToday,
      pendingBillsByFirm,
      billsByUser,
      billsByUserToday,
      bidsPendingAction,
      lowStockCount,
      gemSync,
      bankStatements,
    });
  } catch (error: any) {
    console.error("Dashboard summary GET error:", error);
    return NextResponse.json({ error: error.message || "Failed to build dashboard summary" }, { status: 500 });
  }
}
