import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import clientPromise from "@/lib/mongodb";
import { readSession } from "@/lib/session";

const OWNERS = ["chintan", "hitesh"];

export type AuthUser = {
  id: string;
  username: string;
  permissions: Record<string, boolean>;
  managerUsername: string | null;
  isBoss: boolean;
};

/**
 * The logged-in user, read from the signed cookie and then fresh from the DB.
 * Null when there is no valid login, the user was deleted, or the password
 * was changed after this login (sessionVersion).
 */
export async function getSessionUser(req: Request): Promise<AuthUser | null> {
  const s = readSession(req);
  if (!s || !ObjectId.isValid(s.uid)) return null;
  const db = (await clientPromise).db();
  const u = await db.collection("users").findOne({ _id: new ObjectId(s.uid) }, { projection: { password: 0 } });
  if (!u || (u.sessionVersion || 0) !== s.v) return null;
  const permissions = u.permissions || {};
  return {
    id: String(u._id),
    username: u.username,
    permissions,
    managerUsername: u.managerUsername || null,
    isBoss: permissions.boss === true || OWNERS.includes(String(u.username).trim().toLowerCase()),
  };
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
