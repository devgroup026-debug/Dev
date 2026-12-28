import { NextResponse } from "next/server";
import clientPromise from "@/lib/mongodb";
import { getSessionUser, loginRequired } from "@/lib/auth";
import { canEncrypt, isSealed, seal } from "@/lib/secretBox";

// One GeM portal login (User ID + Password + Mail ID) per firm, per USER -
// this is a personal vault, not a shared team resource: every team member
// gets their own set. The owner is always the logged-in user (signed cookie);
// any username sent by the client is ignored. Passwords are encrypted at rest
// (lib/secretBox.ts); older plain ones are encrypted on first read.
export async function GET(req: Request) {
  try {
    const me = await getSessionUser(req);
    if (!me) return loginRequired();
    const col = (await clientPromise).db().collection("gem_credentials");
    const creds = await col.find({ username: me.username }).sort({ firmCode: 1 }).toArray();

    if (canEncrypt()) {
      const plain = creds.filter((c) => c.gemPassword && !isSealed(c.gemPassword));
      if (plain.length) {
        await col.bulkWrite(
          plain.map((c) => ({
            updateOne: {
              filter: { _id: c._id, gemPassword: c.gemPassword },
              update: { $set: { gemPassword: seal(c.gemPassword) } },
            },
          })),
        );
      }
    }
    // The list never carries passwords - one is read only when it is needed
    // (POST /api/gem-credentials/reveal), for the owner's own login only.
    return NextResponse.json(creds.map(({ gemPassword, ...c }) => ({ ...c, hasPassword: !!gemPassword })));
  } catch (error) {
    console.error("GeM credentials error:", error);
    return NextResponse.json({ error: "GeM credentials did not load" }, { status: 500 });
  }
}

export async function POST(req: Request) {
  try {
    const me = await getSessionUser(req);
    if (!me) return loginRequired();
    const body = await req.json();
    const firmCode = String(body.firmCode || "").trim().toUpperCase();
    if (!firmCode) return NextResponse.json({ error: "Firm is required" }, { status: 400 });

    const newPassword = String(body.gemPassword || "");
    const update: Record<string, unknown> = {
      username: me.username,
      firmCode,
      gemUserId: String(body.gemUserId || "").trim(),
      gemMailId: String(body.gemMailId || "").trim(),
      updatedAt: new Date(),
    };
    // A blank password on edit keeps the saved one (the page never has it).
    if (newPassword) update.gemPassword = seal(newPassword);

    await (await clientPromise).db().collection("gem_credentials").updateOne(
      { username: me.username, firmCode },
      { $set: update, $setOnInsert: { createdAt: new Date() } },
      { upsert: true },
    );
    return NextResponse.json({ success: true });
  } catch (error: any) {
    return NextResponse.json({ error: error.message || "Failed to save credentials" }, { status: 500 });
  }
}

export async function DELETE(req: Request) {
  try {
    const me = await getSessionUser(req);
    if (!me) return loginRequired();
    const firmCode = (new URL(req.url).searchParams.get("firmCode") || "").trim().toUpperCase();
    if (!firmCode) return NextResponse.json({ error: "firmCode is required" }, { status: 400 });
    await (await clientPromise).db().collection("gem_credentials").deleteOne({ username: me.username, firmCode });
    return NextResponse.json({ success: true });
  } catch (error: any) {
    return NextResponse.json({ error: error.message || "Failed to delete credentials" }, { status: 500 });
  }
}
