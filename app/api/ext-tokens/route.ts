import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import clientPromise from "@/lib/mongodb";
import { getSessionUser, loginRequired } from "@/lib/auth";
import { EXT_TOKENS, hashExtToken, newExtToken } from "@/lib/extToken";

// Secret tokens for the Chrome extensions (boss only - also enforced in proxy.ts).
// GET: list (never the token itself). POST { name, username }: make one - the
// token is shown ONCE in the answer. DELETE ?id=: turn one off for good.
async function boss(req: Request) {
  const me = await getSessionUser(req);
  if (!me) return { error: loginRequired() };
  if (!me.isBoss) return { error: NextResponse.json({ error: "Only a boss can do this" }, { status: 403 }) };
  return { me };
}

export async function GET(req: Request) {
  const { error } = await boss(req);
  if (error) return error;
  const rows = await (await clientPromise)
    .db()
    .collection(EXT_TOKENS)
    .find({}, { projection: { tokenHash: 0 } })
    .sort({ createdAt: -1 })
    .toArray();
  return NextResponse.json(rows);
}

export async function POST(req: Request) {
  const { me, error } = await boss(req);
  if (error) return error;
  const body = await req.json().catch(() => ({}));
  const name = String(body.name || "").trim().slice(0, 60);
  const username = String(body.username || "").trim();
  if (!name || !username) return NextResponse.json({ error: "Name and user are required" }, { status: 400 });

  const db = (await clientPromise).db();
  const user = await db.collection("users").findOne({ username }, { projection: { username: 1 } });
  if (!user) return NextResponse.json({ error: "User not found" }, { status: 400 });

  const token = newExtToken();
  const doc = {
    name,
    userId: String(user._id),
    username: user.username,
    tokenHash: hashExtToken(token),
    tokenEnd: token.slice(-4),
    createdAt: new Date(),
    createdBy: me!.username,
    lastUsedAt: null,
    revokedAt: null,
  };
  const r = await db.collection(EXT_TOKENS).insertOne(doc);
  return NextResponse.json({ _id: r.insertedId, token, name, username: user.username }, { headers: { "Cache-Control": "no-store" } });
}

export async function DELETE(req: Request) {
  const { me, error } = await boss(req);
  if (error) return error;
  const id = new URL(req.url).searchParams.get("id") || "";
  if (!ObjectId.isValid(id)) return NextResponse.json({ error: "Bad id" }, { status: 400 });
  await (await clientPromise)
    .db()
    .collection(EXT_TOKENS)
    .updateOne({ _id: new ObjectId(id), revokedAt: null }, { $set: { revokedAt: new Date(), revokedBy: me!.username } });
  return NextResponse.json({ success: true });
}
