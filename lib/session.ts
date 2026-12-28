import crypto from "crypto";

// Signed login cookie. Verified by proxy.ts on every /api and /dashboard
// request, and by lib/auth.ts wherever the acting user matters.
export const SESSION_COOKIE = "oms_session";
export const SESSION_SECONDS = 12 * 60 * 60;

export type Session = { uid: string; v: number; exp: number };

function key(): Buffer {
  // Falls back to the (already secret) DB connection string, so a deploy
  // without SESSION_SECRET is still safe and still works.
  const secret = process.env.SESSION_SECRET || process.env.MONGODB_URI;
  if (!secret) throw new Error("SESSION_SECRET or MONGODB_URI must be set");
  return crypto.createHash("sha256").update(`oms-session:${secret}`).digest();
}

const sign = (payload: string) => crypto.createHmac("sha256", key()).update(payload).digest("base64url");

export function createSessionToken(uid: string, v: number): string {
  const data: Session = { uid, v, exp: Math.floor(Date.now() / 1000) + SESSION_SECONDS };
  const payload = Buffer.from(JSON.stringify(data)).toString("base64url");
  return `${payload}.${sign(payload)}`;
}

export function verifySessionToken(token: string | null | undefined): Session | null {
  if (!token) return null;
  const [payload, sig, extra] = token.split(".");
  if (!payload || !sig || extra !== undefined) return null;
  const a = Buffer.from(sig);
  const b = Buffer.from(sign(payload));
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const s = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (typeof s.uid !== "string" || typeof s.v !== "number" || typeof s.exp !== "number") return null;
    return s.exp > Date.now() / 1000 ? s : null;
  } catch {
    return null;
  }
}

export function readSession(req: Request): Session | null {
  const raw = (req.headers.get("cookie") || "").split(/;\s*/).find((c) => c.startsWith(`${SESSION_COOKIE}=`));
  return verifySessionToken(raw?.slice(SESSION_COOKIE.length + 1));
}

// Secure (HTTPS only) on any production server, not only Vercel.
// COOKIE_SECURE=false turns it off for a server reached over plain http.
const secureCookie = process.env.COOKIE_SECURE
  ? process.env.COOKIE_SECURE === "true"
  : process.env.NODE_ENV === "production";

export const sessionCookieOptions = {
  httpOnly: true,
  sameSite: "lax" as const,
  secure: secureCookie,
  path: "/",
  maxAge: SESSION_SECONDS,
};
