import clientPromise from "@/lib/mongodb";
import { NextResponse } from "next/server";
import { hashPassword, isHashed, verifyPassword } from "@/lib/password";
import { createSessionToken, SESSION_COOKIE, sessionCookieOptions } from "@/lib/session";
import { clearHits, clientIp, hit, unhit } from "@/lib/rateLimit";

// Wrong-password limits in 15 minutes. The small one is per username AND IP, so
// a stranger typing wrong passwords does not lock the real user out; the wide
// per-username one still stops guessing from many (or faked) IPs.
const WINDOW_MS = 15 * 60 * 1000;
const PER_USER_IP = 5;
const PER_IP = 20;
const PER_USER = 50;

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

    // Counted before the password is checked, so many tries sent at once
    // cannot slip past the limit; a correct password takes the count back.
    const ip = clientIp(request);
    const who = name.toLowerCase().slice(0, 100);
    const ipKey = `login:ip:${ip}`;
    const userKey = `login:u:${who}`;
    const userIpKey = `login:uip:${ip}:${who}`;
    const [byUserIp, byIp] = await Promise.all([hit(db, userIpKey, WINDOW_MS), hit(db, ipKey, WINDOW_MS)]);
    let wait = Math.max(byUserIp.count > PER_USER_IP ? byUserIp.wait : 0, byIp.count > PER_IP ? byIp.wait : 0);
    if (!wait) {
      // Only tries that got this far count here, so one blocked IP cannot use up the user's limit.
      const byUser = await hit(db, userKey, WINDOW_MS);
      if (byUser.count > PER_USER) wait = byUser.wait;
    }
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
      return NextResponse.json({ error: "Invalid username or password" }, { status: 401 });
    }

    await Promise.all([clearHits(db, userIpKey), unhit(db, ipKey), unhit(db, userKey)]);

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
