import clientPromise from "@/lib/mongodb";
import { NextResponse } from "next/server";
import { hashPassword, isHashed, verifyPassword } from "@/lib/password";
import { createSessionToken, SESSION_COOKIE, sessionCookieOptions } from "@/lib/session";
import { blockedFor, clearHits, clientIp, hit } from "@/lib/rateLimit";

// Wrong-password limits: 5 per username and 20 per IP in 15 minutes.
const WINDOW_MS = 15 * 60 * 1000;
const PER_USER = 5;
const PER_IP = 20;

export async function POST(request: Request) {
  try {
    const { username, password } = await request.json();
    // Strings only: an object here would be read as a Mongo query operator.
    if (typeof username !== "string" || typeof password !== "string" || !username.trim() || !password) {
      return NextResponse.json({ error: "Invalid username or password" }, { status: 401 });
    }

    const db = (await clientPromise).db();
    const users = db.collection("users");
    const name = username.trim();
    const userKey = `login:u:${name.toLowerCase()}`;
    const ip = clientIp(request);
    const ipKey = ip ? `login:ip:${ip}` : "";

    const wait = Math.max(
      await blockedFor(db, userKey, PER_USER, WINDOW_MS),
      ipKey ? await blockedFor(db, ipKey, PER_IP, WINDOW_MS) : 0,
    );
    if (wait) {
      return NextResponse.json(
        { error: `Too many wrong tries. Try again in ${Math.ceil(wait / 60)} minute(s).` },
        { status: 429, headers: { "Retry-After": String(wait) } },
      );
    }

    const user =
      (await users.findOne({ username: name })) ||
      (await users.findOne({ username: name }, { collation: { locale: "en", strength: 2 } }));

    if (!user || !verifyPassword(password, user.password)) {
      await hit(db, userKey, WINDOW_MS);
      if (ipKey) await hit(db, ipKey, WINDOW_MS);
      return NextResponse.json({ error: "Invalid username or password" }, { status: 401 });
    }
    await clearHits(db, userKey);

    // Upgrade an old plain-text password to a hash.
    if (!isHashed(user.password)) {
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
