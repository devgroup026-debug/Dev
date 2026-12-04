import { NextRequest, NextResponse } from "next/server";
import clientPromise from "@/lib/mongodb";
import { ObjectId } from "mongodb";
import { denyUnlessBoss, getSessionUser } from "@/lib/auth";
import { hashPassword } from "@/lib/password";
import { cleanUserInput } from "@/lib/userInput";

// PUT: Update user permissions or details (boss only)
export async function PUT(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const denied = await denyUnlessBoss(req);
    if (denied) return denied;

    const { id } = await params;
    if (!ObjectId.isValid(id)) return NextResponse.json({ error: "Invalid ID format" }, { status: 400 });

    const { error, data } = cleanUserInput(await req.json(), false);
    if (error || !data) return NextResponse.json({ error }, { status: 400 });

    const _id = new ObjectId(id);
    const users = (await clientPromise).db().collection("users");
    const me = await getSessionUser(req);
    if (me?.id === id && me.permissions.boss && data.permissions && !data.permissions.boss) {
      return NextResponse.json({ error: "Aap apna khud ka Boss access nahi hata sakte" }, { status: 400 });
    }
    if (
      data.username &&
      (await users.findOne({ username: data.username, _id: { $ne: _id } }, { collation: { locale: "en", strength: 2 } }))
    ) {
      return NextResponse.json({ error: "Username already taken" }, { status: 400 });
    }

    const { password, ...set } = data;
    const update: any = { $set: { ...set } };
    if (password) {
      update.$set.password = hashPassword(password);
      update.$inc = { sessionVersion: 1 }; // older logins of this user stop being accepted
    }
    if (Object.keys(update.$set).length === 0) return NextResponse.json({ error: "Nothing to update" }, { status: 400 });

    const result = await users.updateOne({ _id }, update);
    if (result.matchedCount === 0) return NextResponse.json({ error: "User not found" }, { status: 404 });
    return NextResponse.json({ message: "User updated successfully" });
  } catch {
    return NextResponse.json({ error: "Update failed" }, { status: 500 });
  }
}

// DELETE: Remove a user (boss only)
export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const denied = await denyUnlessBoss(req);
    if (denied) return denied;

    const { id } = await params;
    if (!ObjectId.isValid(id)) return NextResponse.json({ error: "Invalid ID format" }, { status: 400 });
    if ((await getSessionUser(req))?.id === id) {
      return NextResponse.json({ error: "Aap khud ko delete nahi kar sakte" }, { status: 400 });
    }

    const result = await (await clientPromise).db().collection("users").deleteOne({ _id: new ObjectId(id) });
    if (result.deletedCount === 0) return NextResponse.json({ error: "User not found" }, { status: 404 });
    return NextResponse.json({ message: "User deleted" });
  } catch (error) {
    console.error("Delete error:", error);
    return NextResponse.json({ error: "Delete failed" }, { status: 500 });
  }
}
