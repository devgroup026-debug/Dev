// Small fixed-window counter kept in MongoDB, so it works the same on Vercel
// (many instances) and on a self-hosted server. Old rows are removed by a
// TTL index on expireAt.
import type { Db } from "mongodb";

const COL = "rate_limits";
let indexReady: Promise<unknown> | null = null;

function col(db: Db) {
  indexReady ??= db.collection(COL).createIndex({ expireAt: 1 }, { expireAfterSeconds: 0 }).catch(() => (indexReady = null));
  return db.collection<{ _id: string; start: number; count: number; expireAt: Date }>(COL);
}

/** Seconds until this key is allowed again, or 0 when it is under the limit. Does not count. */
export async function blockedFor(db: Db, key: string, limit: number, windowMs: number): Promise<number> {
  const d = await col(db).findOne({ _id: key });
  if (!d || d.start < Date.now() - windowMs || d.count < limit) return 0;
  return Math.max(1, Math.ceil((d.start + windowMs - Date.now()) / 1000));
}

/** Counts one hit and returns the count inside the current window. */
export async function hit(db: Db, key: string, windowMs: number): Promise<number> {
  const now = Date.now();
  const fresh = { $or: [{ $eq: [{ $type: "$start" }, "missing"] }, { $lt: ["$start", now - windowMs] }] };
  const d = await col(db).findOneAndUpdate(
    { _id: key },
    [
      {
        $set: {
          count: { $cond: [fresh, 1, { $add: ["$count", 1] }] },
          start: { $cond: [fresh, now, "$start"] },
        },
      },
      { $set: { expireAt: { $toDate: { $add: ["$start", windowMs] } } } },
    ],
    { upsert: true, returnDocument: "after" },
  );
  return d?.count ?? 1;
}

export async function clearHits(db: Db, key: string): Promise<void> {
  await col(db).deleteOne({ _id: key });
}

/** Best guess of the caller's IP (first x-forwarded-for entry), or "" when unknown. */
export function clientIp(req: Request): string {
  const xff = req.headers.get("x-forwarded-for") || "";
  return (xff.split(",")[0] || req.headers.get("x-real-ip") || "").trim();
}
