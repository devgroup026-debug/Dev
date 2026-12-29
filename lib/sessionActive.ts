import { MongoClient, ObjectId } from "mongodb";
import type { Session } from "@/lib/session";

// Who is behind this signed login? Nobody once the user is deleted or the
// password was changed (sessionVersion moved on). Used by proxy.ts for every
// API call, so the answer is remembered briefly to spare the database (a
// permission change in Settings therefore takes up to 10 seconds).
const REMEMBER_MS = 10 * 1000;

export type ActiveUser = { username: string; permissions: Record<string, unknown> };

const g = globalThis as typeof globalThis & {
  _omsSessionClient?: Promise<MongoClient>;
  _omsSessionUsers?: Map<string, { v: number; user: ActiveUser; at: number }>;
};

// Own small client instead of lib/mongodb: a failed connect must be retried
// on the next request here, or every API call would stay blocked.
function connect(): Promise<MongoClient> {
  if (!g._omsSessionClient) {
    g._omsSessionClient = new MongoClient(process.env.MONGODB_URI as string, {
      maxPoolSize: 3,
      maxIdleTimeMS: 60_000, // idle sockets closed - see lib/mongoOptions.ts
      serverSelectionTimeoutMS: 8000,
    })
      .connect()
      .catch((err) => {
        g._omsSessionClient = undefined;
        throw err;
      });
  }
  return g._omsSessionClient;
}

/** The user, or null when the login is no longer valid. Throws when the database cannot be reached. */
export async function activeSessionUser(s: Session): Promise<ActiveUser | null> {
  if (!/^[0-9a-f]{24}$/i.test(s.uid)) return null;
  const seen = (g._omsSessionUsers ??= new Map());
  const hit = seen.get(s.uid);
  if (hit && hit.v === s.v && Date.now() - hit.at < REMEMBER_MS) return hit.user;

  const u = await (await connect())
    .db()
    .collection("users")
    .findOne({ _id: new ObjectId(s.uid) }, { projection: { sessionVersion: 1, username: 1, permissions: 1 } });
  if (!u) {
    seen.delete(s.uid);
    return null;
  }
  const v = u.sessionVersion || 0;
  const user: ActiveUser = { username: String(u.username || ""), permissions: u.permissions || {} };
  seen.set(s.uid, { v, user, at: Date.now() });
  return v === s.v ? user : null;
}
