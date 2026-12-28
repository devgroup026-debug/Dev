import clientPromise from "@/lib/mongodb";
import { NextResponse } from "next/server";
import { hashPassword, isHashed, verifyPassword } from "@/lib/password";
import { createSessionToken, SESSION_COOKIE, sessionCookieOptions } from "@/lib/session";

export async function POST(request: Request) {
  try {
    const { username, password } = await request.json();
    // Strings only: an object here would be read as a Mongo query operator.
    if (typeof username !== "string" || typeof password !== "string" || !username.trim() || !password) {
      return NextResponse.json({ error: "Invalid username or password" }, { status: 401 });
    }

    const users = (await clientPromise).db().collection("users");
    const name = username.trim();
    const user =
      (await users.findOne({ username: name })) ||
      (await users.findOne({ username: name }, { collation: { locale: "en", strength: 2 } }));

    if (!user || !verifyPassword(password, user.password)) {
      return NextResponse.json({ error: "Invalid username or password" }, { status: 401 });
    }

    // Upgrade an old plain-text password. Live only: local shares the live
    // DB, and the live site must be running this code before any hash exists.
    if (process.env.VERCEL && !isHashed(user.password)) {
      await users.updateOne(
        { _id: user._id, password: user.password },
        { $set: { password: hashPassword(password) } },
      );
    }

    const res = NextResponse.json({
      success: true,
      username: user.username,
      permissions: user.permissions || {},
    });
    res.cookies.set(SESSION_COOKIE, createSessionToken(String(user._id), user.sessionVersion || 0), sessionCookieOptions);
    return res;
  } catch (error: any) {
    console.error("Login error:", error);
    return NextResponse.json({ error: "Login failed, try again" }, { status: 500 });
  }
}
