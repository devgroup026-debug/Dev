import { MongoClient, ObjectId } from "mongodb";
import type { Session } from "@/lib/session";

// Is this signed login still good? False once the user is deleted or the
// password was changed (sessionVersion moved on). Used by proxy.ts for every
// API call, so the answer is remembered briefly to spare the database.
const REMEMBER_MS = 10 * 1000;

const g = globalThis as typeof globalThis & {
  _omsSessionClient?: Promise<MongoClient>;
  _omsSessionVersions?: Map<string, { v: number | null; at: number }>;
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

/** Throws when the database cannot be reached. */
export async function isSessionActive(s: Session): Promise<boolean> {
  if (!/^[0-9a-f]{24}$/i.test(s.uid)) return false;
  const seen = (g._omsSessionVersions ??= new Map());
  const hit = seen.get(s.uid);
  if (hit && hit.v === s.v && Date.now() - hit.at < REMEMBER_MS) return true;

  const u = await (await connect())
    .db()
    .collection("users")
    .findOne({ _id: new ObjectId(s.uid) }, { projection: { sessionVersion: 1 } });
  const v = u ? u.sessionVersion || 0 : null;
  seen.set(s.uid, { v, at: Date.now() });
  return v === s.v;
}
