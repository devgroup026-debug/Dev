// "Last Updated" for a bank statement ledger means: when NEW bank entries were
// last added to it. updatedAt can't be used for that - it also moves when a
// Miracle tick is toggled or a line is deleted, which made untouched accounts
// show "Updated today".
//
// New uploads store lastEntryAddedAt directly. Older ledgers don't have it yet,
// so it is derived from uploadHistory: the latest upload that actually added
// at least one entry (a re-upload of only duplicates does not count).
type UploadEvent = { uploadedAt?: Date | string; addedCount?: number };
type StatementLike = {
  lastEntryAddedAt?: Date | string | null;
  uploadHistory?: UploadEvent[];
  createdAt?: Date | string;
  updatedAt?: Date | string;
};

export function statementLastEntryAddedAt(doc: object): Date | null {
  const s = doc as StatementLike;
  if (s.lastEntryAddedAt) return new Date(s.lastEntryAddedAt);
  let best: number | null = null;
  for (const u of s.uploadHistory || []) {
    if (!u?.uploadedAt || !(Number(u.addedCount) > 0)) continue;
    const t = new Date(u.uploadedAt).getTime();
    if (!isNaN(t) && (best === null || t > best)) best = t;
  }
  if (best !== null) return new Date(best);
  const fallback = s.createdAt || s.updatedAt;
  return fallback ? new Date(fallback) : null;
}
