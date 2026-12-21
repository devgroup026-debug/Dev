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

/** Set the Tender Status on every DD of this firm for this bid. Returns how many changed. */
async function setFirmBidDDs(db: Db, bidNo: string, firmCode: string, tenderStatus: TenderStatus): Promise<number> {
  if (!bidNo || !firmCode) return 0;
  const accountIds = (
    await db
      .collection("firmbankaccounts")
      .find({ firmCode: { $regex: `^\\s*${escapeRx(firmCode)}\\s*$`, $options: "i" } }, { projection: { _id: 1 } })
      .toArray()
  ).map((a) => a._id);
  if (!accountIds.length) return 0;
  const upd = await db.collection("ddentries").updateMany(
    { tenderReference: sameRef(bidNo), firmBankAccount: { $in: accountIds }, tenderStatus: { $ne: tenderStatus } },
    { $set: { tenderStatus, updatedAt: new Date() } }
  );
  return upd.modifiedCount;
}

/** Bid Summary Result -> every DD of that firm for that bid. Returns how many DDs changed. */
export async function pushResultToDDs(db: Db, bidId: string, partyId: string, result: string): Promise<number> {
  const tenderStatus = result ? RESULT_TO_TENDER_STATUS[result] : undefined;
  if (!tenderStatus || !ObjectId.isValid(bidId) || !ObjectId.isValid(partyId)) return 0;
  const [bid, company] = await Promise.all([
    db.collection("gem_bids").findOne({ _id: new ObjectId(bidId) }, { projection: { bidNo: 1 } }),
    db.collection("companies").findOne({ _id: new ObjectId(partyId) }, { projection: { firmCode: 1 } }),
  ]);
  return setFirmBidDDs(db, String(bid?.bidNo || "").trim(), String(company?.firmCode || "").trim(), tenderStatus);
}

/** New / edited DD: the Tender Status its Bid Summary Result says, or null if there is none. */
export async function tenderStatusFromBidSummary(db: Db, tenderReference: string, firmBankAccount: unknown): Promise<TenderStatus | null> {
  const hit = await bidAndParty(db, tenderReference, firmBankAccount);
  const result = hit ? String((hit.bid.summaryByParty as any)?.[hit.partyId]?.result || "") : "";
  return (result && RESULT_TO_TENDER_STATUS[result]) || null;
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
  await setFirmBidDDs(db, String(hit.bid.bidNo || "").trim(), hit.firmCode, tenderStatus as TenderStatus);
  return true;
}
