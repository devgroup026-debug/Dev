// Secret tokens for the Chrome extensions (DEV OMS Helper etc.).
// A boss makes one per person/Chrome in Settings; it acts as that user, but
// only on the extension APIs (lib/apiAccess.ts isExtensionPath). Only a
// SHA-256 hash is stored - the token itself is shown once, when it is made.
import crypto from "crypto";
import { ObjectId, type Db } from "mongodb";

export const EXT_TOKENS = "ext_tokens";
const PREFIX = "omsx_";

export const hashExtToken = (token: string) => crypto.createHash("sha256").update(token).digest("hex");
export const newExtToken = () => PREFIX + crypto.randomBytes(32).toString("base64url");
export const looksLikeExtToken = (t: string | null | undefined): t is string =>
  typeof t === "string" && t.startsWith(PREFIX) && t.length >= 40 && t.length <= 80;

export type ExtTokenUser = { _id: ObjectId; username: string; permissions: Record<string, unknown> };

/** The user a (not revoked) token belongs to, or null. Notes when it was last used (at most every 10 min). */
export async function userFromExtToken(db: Db, token: string | null | undefined): Promise<ExtTokenUser | null> {
  if (!looksLikeExtToken(token)) return null;
  const t = await db.collection(EXT_TOKENS).findOne({ tokenHash: hashExtToken(token), revokedAt: null });
  if (!t || !ObjectId.isValid(String(t.userId))) return null;
  const u = await db
    .collection("users")
    .findOne({ _id: new ObjectId(String(t.userId)) }, { projection: { username: 1, permissions: 1 } });
  if (!u) return null;
  if (!t.lastUsedAt || Date.now() - new Date(t.lastUsedAt).getTime() > 10 * 60 * 1000) {
    db.collection(EXT_TOKENS).updateOne({ _id: t._id }, { $set: { lastUsedAt: new Date() } }).catch(() => {});
  }
  return { _id: u._id, username: u.username, permissions: u.permissions || {} };
}
