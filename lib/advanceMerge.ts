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

export type OfficialAllocation = {
  id: string; orderNo: string; qty: number; got: number; short: number;
  parts: { advanceId: string; qty: number }[];
};

// One or more official orders absorb one or more Advance entries, oldest first
// on both sides: the oldest official is filled first, from the oldest Advance.
// Whatever is not used stays pending on its Advance; an official that gets
// nothing (got = 0) is left untouched.
// Both lists must already be sorted oldest first.
export function allocateAdvanceQty(
  officials: { _id: any; orderNo?: string; reQty?: any }[],
  advances: { _id: any; orderNo?: string; reQty?: any }[],
): { advances: MergeAllocation[]; officials: OfficialAllocation[] } {
  const toQty = (v: any) => Math.max(0, Number(v) || 0);
  // Keep float noise (0.1 + 0.2) out of quantities like 1.5 MTR.
  const r3 = (n: number) => Math.round(n * 1000) / 1000;
  const adv: MergeAllocation[] = advances.map((a) => {
    const qty = toQty(a.reQty);
    return { id: String(a._id), orderNo: a.orderNo || "", qty, use: 0, left: qty };
  });
  const off: OfficialAllocation[] = officials.map((o) => {
    const qty = toQty(o.reQty);
    const parts: { advanceId: string; qty: number }[] = [];
    let need = qty;
    for (const a of adv) {
      const take = Math.min(a.left, need);
      if (take <= 0) continue;
      a.use = r3(a.use + take);
      a.left = r3(a.left - take);
      need = r3(need - take);
      parts.push({ advanceId: a.id, qty: take });
    }
    return { id: String(o._id), orderNo: o.orderNo || "", qty, got: r3(qty - need), short: need, parts };
  });
  return { advances: adv, officials: off };
}
