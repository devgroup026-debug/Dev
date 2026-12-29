// Small fixed-window counter kept in MongoDB, so it works the same on Vercel
// (many instances) and on a self-hosted server. Old rows are removed by a TTL
// index on expireAt.
import type { Db } from "mongodb";

const COL = "rate_limits";
let indexReady: Promise<unknown> | null = null;

function col(db: Db) {
  indexReady ??= db
    .collection(COL)
    .createIndex({ expireAt: 1 }, { expireAfterSeconds: 0 })
    .catch(() => (indexReady = null));
  return db.collection<{ _id: string; start: number; count: number; expireAt: Date }>(COL);
}

/** Counts one hit (atomic). Returns the count in the current window and the seconds left in it. */
export async function hit(db: Db, key: string, windowMs: number): Promise<{ count: number; wait: number }> {
  const now = Date.now();
  const fresh = { $or: [{ $eq: [{ $type: "$start" }, "missing"] }, { $lt: ["$start", now - windowMs] }] };
  const run = () =>
    col(db).findOneAndUpdate(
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
  // Two first hits at the same moment: one insert loses, and then finds the row.
  const d = await run().catch((e) => {
    if (e?.code === 11000) return run();
    throw e;
  });
  return { count: d?.count ?? 1, wait: Math.max(1, Math.ceil(((d?.start ?? now) + windowMs - now) / 1000)) };
}

/** Takes back one hit. */
export async function unhit(db: Db, key: string): Promise<void> {
  await col(db).updateOne({ _id: key, count: { $gt: 0 } }, { $inc: { count: -1 } });
}

export async function clearHits(db: Db, key: string): Promise<void> {
  await col(db).deleteOne({ _id: key });
}

/** Best guess of the caller's IP, or "unknown". Vercel sets the header itself; elsewhere a caller can fake it. */
export function clientIp(req: Request): string {
  const xff = req.headers.get("x-forwarded-for") || "";
  return (xff.split(",")[0] || req.headers.get("x-real-ip") || "").trim().slice(0, 64) || "unknown";
}
