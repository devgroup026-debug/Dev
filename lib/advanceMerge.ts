// Shared rules for the Advance Order Merge System (Orders page "Advance
// Matches" modal, GET /api/seller-orders/advance-matches and
// POST /api/seller-orders/merge).

// Advance side: un-merged Advance entries whose material actually went out.
export const ADVANCE_MERGE_STATUSES = ["DELIVERY"];
// Official side: non-Advance orders that have not absorbed an Advance yet.
// READY TO SHIP / HISAB / DELIVERY / CANCELL ORDER / RETURN ORDER /
// RETURN RECEIVED never match on either side.
export const OFFICIAL_MERGE_STATUSES = ["TO CHECK", "FULFILLED"];

// Institute names are typed/imported by hand, so the same institute can appear
// as "BHAVNAGAR (MAHILA ) ITI" and "BHAVNAGAR(MAHILA ) ITI". Compare ignoring
// case, spaces and punctuation (letters, marks and digits of any script kept).
export function normalizeInstitute(name: any): string {
  const raw = String(name || "").trim().toUpperCase();
  return raw.replace(/[^\p{L}\p{M}\p{N}]/gu, "") || raw;
}

export type MergeAllocation = { id: string; orderNo: string; qty: number; use: number; left: number };

// One official order absorbs several Advance entries, oldest first. Each
// Advance gives min(its qty, what the official still needs); whatever is not
// used stays pending on that Advance (so a surplus ends up on the latest
// Advance that was touched, later ones are untouched).
// `advances` must already be sorted oldest first.
export function allocateAdvanceQty(
  officialQty: number,
  advances: { _id: any; orderNo?: string; reQty?: any }[],
): MergeAllocation[] {
  let need = Math.max(0, Number(officialQty) || 0);
  return advances.map((a) => {
    const qty = Math.max(0, Number(a.reQty) || 0);
    const use = Math.min(qty, need);
    need -= use;
    return { id: String(a._id), orderNo: a.orderNo || "", qty, use, left: qty - use };
  });
}
