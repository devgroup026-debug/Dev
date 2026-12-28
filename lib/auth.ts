import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import clientPromise from "@/lib/mongodb";
import { readSession } from "@/lib/session";
import { EXT_TOKEN_HEADER, isBossUser, isExtensionPath } from "@/lib/apiAccess";
import { userFromExtToken } from "@/lib/extToken";

export type AuthUser = {
  id: string;
  username: string;
  permissions: Record<string, boolean>;
  managerUsername: string | null;
  isBoss: boolean;
};

function toAuthUser(u: any): AuthUser {
  const permissions = u.permissions || {};
  return {
    id: String(u._id),
    username: u.username,
    permissions,
    managerUsername: u.managerUsername || null,
    isBoss: isBossUser(u.username, permissions),
  };
}

/**
 * The logged-in user, read from the signed cookie and then fresh from the DB.
 * Null when there is no valid login, the user was deleted, or the password
 * was changed after this login (sessionVersion).
 * On the extension APIs a Chrome extension's secret token (x-oms-token)
 * counts as the user it was made for.
 */
export async function getSessionUser(req: Request): Promise<AuthUser | null> {
  const db = (await clientPromise).db();
  const s = readSession(req);
  if (s && ObjectId.isValid(s.uid)) {
    const u = await db.collection("users").findOne({ _id: new ObjectId(s.uid) }, { projection: { password: 0 } });
    if (u && (u.sessionVersion || 0) === s.v) return toAuthUser(u);
  }
  const token = req.headers.get(EXT_TOKEN_HEADER);
  if (token && isExtensionPath(new URL(req.url).pathname.replace(/\/+$/, ""))) {
    const t = await userFromExtToken(db, token);
    if (t) {
      const u = await db.collection("users").findOne({ _id: t._id }, { projection: { password: 0 } });
      if (u) return toAuthUser(u);
    }
  }
  return null;
}

/** Username of the caller (from the login, never from the request body), or "" when unknown. */
export async function sessionName(req: Request): Promise<string> {
  return (await getSessionUser(req))?.username || "";
}

export const loginRequired = () =>
  NextResponse.json({ error: "Please log in first" }, { status: 401, headers: { "x-oms-auth": "required" } });

/** Response to return when the caller is not a boss, otherwise null. */
export async function denyUnlessBoss(req: Request): Promise<NextResponse | null> {
  const user = await getSessionUser(req);
  if (!user) return loginRequired();
  if (!user.isBoss) return NextResponse.json({ error: "Only a boss can do this" }, { status: 403 });
  return null;
}

/** Response to return unless the caller is a boss or has permission `key` (Settings), otherwise null. */
export async function denyUnlessPermission(req: Request, key: string): Promise<NextResponse | null> {
  const user = await getSessionUser(req);
  if (!user) return loginRequired();
  if (!user.isBoss && user.permissions[key] !== true) {
    return NextResponse.json({ error: "You do not have permission to do this" }, { status: 403 });
  }
  return null;
}
