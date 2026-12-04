import { NextRequest, NextResponse } from "next/server";
import clientPromise from "@/lib/mongodb";
import { denyUnlessBoss, getSessionUser, loginRequired } from "@/lib/auth";
import { hashPassword } from "@/lib/password";
import { cleanUserInput } from "@/lib/userInput";

// GET ?username=... : the logged-in user's own record (permission refresh).
// GET : every user. Boss sees permissions too, others only names. Passwords
// never leave the server.
export async function GET(req: NextRequest) {
  try {
    const me = await getSessionUser(req);
    if (!me) return loginRequired();

    if (new URL(req.url).searchParams.get("username")) {
      return NextResponse.json({
        _id: me.id,
        username: me.username,
        permissions: me.permissions,
        managerUsername: me.managerUsername,
      });
    }

    const projection: Record<string, 0 | 1> = me.isBoss ? { password: 0, sessionVersion: 0 } : { username: 1 };
    const db = (await clientPromise).db();
    return NextResponse.json(await db.collection("users").find({}, { projection }).toArray());
  } catch {
    return NextResponse.json({ error: "Failed to fetch users" }, { status: 500 });
  }
}

// POST: Create a new user (boss only)
export async function POST(req: Request) {
  try {
    const denied = await denyUnlessBoss(req);
    if (denied) return denied;

    const { error, data } = cleanUserInput(await req.json(), true);
    if (error || !data) return NextResponse.json({ error }, { status: 400 });

    const users = (await clientPromise).db().collection("users");
    if (await users.findOne({ username: data.username }, { collation: { locale: "en", strength: 2 } })) {
      return NextResponse.json({ error: "Username already taken" }, { status: 400 });
    }

    await users.insertOne({
      username: data.username,
      password: hashPassword(data.password!),
      permissions: data.permissions || {},
      createdAt: new Date(),
      ...(data.managerUsername ? { managerUsername: data.managerUsername } : {}),
    });
    return NextResponse.json({ message: "User created successfully" }, { status: 201 });
  } catch (error) {
    console.error("POST Error:", error);
    return NextResponse.json({ error: "Creation failed" }, { status: 500 });
  }
}
