// Keeps the Bid Summary "Result" (gem_bids.summaryByParty.<companyId>.result)
// and the DD Ledger "Tender Status" (ddentries.tenderStatus) in step, both ways.
// A DD belongs to a bid by tenderReference = bid no, and to a firm through its
// bank account (firmbankaccounts.firmCode -> companies.firmCode -> company _id).
// Server-only (mongodb).
import { Db, ObjectId } from "mongodb";
import { RESULT_TO_TENDER_STATUS } from "./bidSummaryOptions";

type TenderStatus = "ongoing" | "won" | "lost" | "cancelled" | "disqualified";

// DD Ledger -> Bid Summary. "ongoing" has no single Result (Not Open / Technical /
// Financial / RA), so it only clears a Result that said the tender was over.
const TENDER_STATUS_TO_RESULT: Record<Exclude<TenderStatus, "ongoing">, string> = {
  won: "Bid Awarded",
  lost: "Bid Lost",
  cancelled: "Bid Cancelled",
  disqualified: "Disqualified",
};

const escapeRx = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const sameRef = (bidNo: string) => ({ $regex: `^\\s*${escapeRx(bidNo)}\\s*$`, $options: "i" });

/** Bid + company (Bid Summary party) for a DD, or null when either is unknown. */
async function bidAndParty(db: Db, tenderReference: string, firmBankAccount: unknown) {
  const ref = String(tenderReference || "").trim();
  if (!ref || !firmBankAccount || !ObjectId.isValid(String(firmBankAccount))) return null;
  const [bid, account] = await Promise.all([
    db.collection("gem_bids").findOne({ bidNo: sameRef(ref) }, { projection: { bidNo: 1, summaryByParty: 1 } }),
    db.collection("firmbankaccounts").findOne({ _id: new ObjectId(String(firmBankAccount)) }, { projection: { firmCode: 1 } }),
  ]);
  const firmCode = String(account?.firmCode || "").trim();
  if (!bid || !firmCode) return null;
  const company = await db
    .collection("companies")
    .findOne({ firmCode: { $regex: `^\\s*${escapeRx(firmCode)}\\s*$`, $options: "i" } }, { projection: { _id: 1 } });
  if (!company) return null;
  return { bid, partyId: String(company._id), firmCode };
}

/** Set the Tender Status (and Bid Summary Result) on every DD of this firm for this bid. Returns how many changed. */
async function setFirmBidDDs(db: Db, bidNo: string, firmCode: string, tenderStatus: TenderStatus, bidResult?: string): Promise<number> {
  if (!bidNo || !firmCode) return 0;
  const accountIds = (
    await db
      .collection("firmbankaccounts")
      .find({ firmCode: { $regex: `^\\s*${escapeRx(firmCode)}\\s*$`, $options: "i" } }, { projection: { _id: 1 } })
      .toArray()
  ).map((a) => a._id);
  if (!accountIds.length) return 0;
  const upd = await db.collection("ddentries").updateMany(
    {
      tenderReference: sameRef(bidNo),
      firmBankAccount: { $in: accountIds },
      $or: bidResult === undefined ? [{ tenderStatus: { $ne: tenderStatus } }] : [{ tenderStatus: { $ne: tenderStatus } }, { bidResult: { $ne: bidResult } }],
    },
    { $set: { tenderStatus, ...(bidResult === undefined ? {} : { bidResult }), updatedAt: new Date() } }
  );
  return upd.modifiedCount;
}

/** Bid Summary Result -> every DD of that firm for that bid. Returns how many DDs changed. */
export async function pushResultToDDs(db: Db, bidId: string, partyId: string, result: string): Promise<number> {
  if (!ObjectId.isValid(bidId) || !ObjectId.isValid(partyId)) return 0;
  const [bid, company] = await Promise.all([
    db.collection("gem_bids").findOne({ _id: new ObjectId(bidId) }, { projection: { bidNo: 1 } }),
    db.collection("companies").findOne({ _id: new ObjectId(partyId) }, { projection: { firmCode: 1 } }),
  ]);
  const bidNo = String(bid?.bidNo || "").trim();
  const firmCode = String(company?.firmCode || "").trim();
  const tenderStatus = result ? RESULT_TO_TENDER_STATUS[result] : undefined;
  if (tenderStatus) return setFirmBidDDs(db, bidNo, firmCode, tenderStatus, result);
  // Result cleared ("—"): the DDs lose the Result, their Tender Status stays as it is.
  return setFirmBidResultOnly(db, bidNo, firmCode, "");
}

async function setFirmBidResultOnly(db: Db, bidNo: string, firmCode: string, bidResult: string): Promise<number> {
  if (!bidNo || !firmCode) return 0;
  const accountIds = (
    await db
      .collection("firmbankaccounts")
      .find({ firmCode: { $regex: `^\\s*${escapeRx(firmCode)}\\s*$`, $options: "i" } }, { projection: { _id: 1 } })
      .toArray()
  ).map((a) => a._id);
  if (!accountIds.length) return 0;
  const upd = await db.collection("ddentries").updateMany(
    { tenderReference: sameRef(bidNo), firmBankAccount: { $in: accountIds }, bidResult: { $nin: [bidResult, null] } },
    { $set: { bidResult, updatedAt: new Date() } }
  );
  return upd.modifiedCount;
}

/** New / edited DD: the Bid Summary Result + Tender Status for it, or null if Bid Summary has no Result. */
export async function tenderStatusFromBidSummary(
  db: Db, tenderReference: string, firmBankAccount: unknown
): Promise<{ tenderStatus: TenderStatus; bidResult: string } | null> {
  const hit = await bidAndParty(db, tenderReference, firmBankAccount);
  const result = hit ? String((hit.bid.summaryByParty as any)?.[hit.partyId]?.result || "") : "";
  const tenderStatus = result ? RESULT_TO_TENDER_STATUS[result] : undefined;
  return tenderStatus ? { tenderStatus, bidResult: result } : null;
}

/**
 * Result picked in the DD Ledger (same list as Bid Summary) -> that firm's Bid Summary
 * Result, and the firm's other DDs for the bid. Returns true when Bid Summary changed.
 */
export async function pushBidResultToBidSummary(
  db: Db, tenderReference: string, firmBankAccount: unknown, result: string
): Promise<boolean> {
  const hit = await bidAndParty(db, tenderReference, firmBankAccount);
  if (!hit) return false;
  const current = String((hit.bid.summaryByParty as any)?.[hit.partyId]?.result || "");
  if (current === result) return false;
  await db
    .collection("gem_bids")
    .updateOne({ _id: hit.bid._id }, { $set: { [`summaryByParty.${hit.partyId}.result`]: result } });
  await pushResultToDDs(db, String(hit.bid._id), hit.partyId, result);
  return true;
}

/**
 * Live Bid Summary Result for each DD (key = DD _id), for the DD Ledger list.
 * DDs whose bid / firm is not in Bid Summary are left out.
 */
export async function liveBidResults(
  db: Db, entries: { _id: unknown; tenderReference?: string; firmBankAccount?: any }[]
): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const norm = (s: unknown) => String(s || "").trim().toUpperCase();
  const refs = [...new Set(entries.map((e) => String(e.tenderReference || "").trim()).filter(Boolean))];
  if (!refs.length) return out;
  const [bids, companies] = await Promise.all([
    db
      .collection("gem_bids")
      .find({ bidNo: { $in: refs.flatMap((r) => [r, r.toUpperCase()]) } }, { projection: { bidNo: 1, summaryByParty: 1 } })
      .toArray(),
    db.collection("companies").find({ firmCode: { $exists: true, $ne: "" } }, { projection: { firmCode: 1 } }).toArray(),
  ]);
  const bidByNo = new Map(bids.map((b) => [norm(b.bidNo), b]));
  const companyByFirm = new Map(companies.map((c) => [norm(c.firmCode), String(c._id)]));
  for (const e of entries) {
    const bid = bidByNo.get(norm(e.tenderReference));
    const partyId = companyByFirm.get(norm(e.firmBankAccount?.firmCode));
    if (!bid || !partyId) continue;
    out[String(e._id)] = String((bid.summaryByParty as any)?.[partyId]?.result || "");
  }
  return out;
}

/**
 * Tender Status changed in the DD Ledger -> that firm's Bid Summary Result
 * (and so its other DDs for the same bid). Returns true when the Result changed.
 */
export async function pushTenderStatusToBidSummary(
  db: Db, tenderReference: string, firmBankAccount: unknown, tenderStatus: string
): Promise<boolean> {
  const hit = await bidAndParty(db, tenderReference, firmBankAccount);
  if (!hit) return false;
  const current = String((hit.bid.summaryByParty as any)?.[hit.partyId]?.result || "");
  let next: string;
  if (tenderStatus === "ongoing") {
    // Keep Not Open / Technical / Financial / RA as they are; only undo a "tender over" Result.
    if (!current || RESULT_TO_TENDER_STATUS[current] === "ongoing") return false;
    next = "";
  } else {
    next = TENDER_STATUS_TO_RESULT[tenderStatus as Exclude<TenderStatus, "ongoing">] || "";
    if (!next || next === current) return false;
  }
  await db
    .collection("gem_bids")
    .updateOne({ _id: hit.bid._id }, { $set: { [`summaryByParty.${hit.partyId}.result`]: next } });
  // The firm's other DDs for this bid follow too.
  await setFirmBidDDs(db, String(hit.bid.bidNo || "").trim(), hit.firmCode, tenderStatus as TenderStatus, next);
  return true;
}
