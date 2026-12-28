import { MongoClient, ObjectId } from "mongodb";
import type { Session } from "@/lib/session";
import { userFromExtToken } from "@/lib/extToken";

// Who is calling? Used by proxy.ts for every API call:
//  - a signed login cookie: still good unless the user was deleted or the
//    password was changed (sessionVersion moved on);
//  - or an extension token (x-oms-token), see lib/extToken.ts.
// Answers are remembered briefly to spare the database.
const REMEMBER_MS = 10 * 1000;

export type ActiveUser = { username: string; permissions: Record<string, unknown> };

type Seen = { v: number | null; user: ActiveUser | null; at: number };

const g = globalThis as typeof globalThis & {
  _omsSessionClient?: Promise<MongoClient>;
  _omsSessionUsers?: Map<string, Seen>;
  _omsTokenUsers?: Map<string, { user: ActiveUser | null; at: number }>;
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

/** The user behind a signed login, or null when it is no longer valid. Throws when the database cannot be reached. */
export async function activeSessionUser(s: Session): Promise<ActiveUser | null> {
  if (!/^[0-9a-f]{24}$/i.test(s.uid)) return null;
  const seen = (g._omsSessionUsers ??= new Map());
  const hit = seen.get(s.uid);
  if (hit && hit.v === s.v && Date.now() - hit.at < REMEMBER_MS) return hit.user;

  const u = await (await connect())
    .db()
    .collection("users")
    .findOne({ _id: new ObjectId(s.uid) }, { projection: { sessionVersion: 1, username: 1, permissions: 1 } });
  const v = u ? u.sessionVersion || 0 : null;
  const user = u ? { username: String(u.username || ""), permissions: u.permissions || {} } : null;
  seen.set(s.uid, { v, user, at: Date.now() });
  return v === s.v ? user : null;
}

/** Kept for older callers. */
export async function isSessionActive(s: Session): Promise<boolean> {
  return !!(await activeSessionUser(s));
}

/** The user an extension token belongs to, or null. Throws when the database cannot be reached. */
export async function activeTokenUser(token: string): Promise<ActiveUser | null> {
  const seen = (g._omsTokenUsers ??= new Map());
  const hit = seen.get(token);
  if (hit && Date.now() - hit.at < REMEMBER_MS) return hit.user;
  const u = await userFromExtToken((await connect()).db(), token);
  const user = u ? { username: u.username, permissions: u.permissions } : null;
  if (seen.size > 500) seen.clear();
  seen.set(token, { user, at: Date.now() });
  return user;
}
