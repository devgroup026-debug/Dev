import { NextRequest, NextResponse } from "next/server";
import { readSession } from "@/lib/session";
import { activeSessionUser } from "@/lib/sessionActive";
import { mayCall } from "@/lib/apiAccess";
import { storeSecretOk } from "@/lib/storeApi";

// Every /api and /dashboard request needs a valid login cookie. Exceptions:
// login/logout, the WhatsApp bridge (own secret), and captcha OCR, which the
// GeM extension calls from inside a GeM page where the cookie is not sent,
// and the single-parcel receipt behind a printed QR.
// /api/cron/tick checks its own CRON_SECRET (called by cron-job.org, no cookie).
// Sensitive APIs also need a permission: see the rules in lib/apiAccess.ts.
const PUBLIC = new Set(["/api/login", "/api/logout", "/api/cron/tick"]);
const BRIDGE = new Set([
  "/api/courier/pending-whatsapp",
  "/api/courier/mark-whatsapp-sent",
  "/api/delivery-challan/pending-whatsapp",
  "/api/delivery-challan/mark-whatsapp-sent",
  "/api/whatsapp-bridge/status",
]);

export async function proxy(req: NextRequest) {
  const path = req.nextUrl.pathname.replace(/\/+$/, "") || "/";

  const session = readSession(req);

  if (path !== "/api" && !path.startsWith("/api/")) {
    // Pages are empty shells without the API, so the cookie alone is enough.
    return session ? NextResponse.next() : NextResponse.redirect(new URL("/login", req.url));
  }

  if (req.method === "OPTIONS" || PUBLIC.has(path)) return NextResponse.next();

  // Online store (separate app): own secret, only these routes.
  if (path.startsWith("/api/store/") && storeSecretOk(req)) return NextResponse.next();

  const bridgeSecret = process.env.COURIER_BRIDGE_SECRET;
  if (BRIDGE.has(path) && bridgeSecret && req.headers.get("x-bridge-secret") === bridgeSecret) {
    return NextResponse.next();
  }

  if (path === "/api/gem-captcha-ocr" && /^https:\/\/([a-z0-9-]+\.)*gem\.gov\.in$/.test(req.headers.get("origin") || "")) {
    return NextResponse.next();
  }

  // Public parcel receipt (app/dispatch): one record at a time, never the list.
  if (req.method === "GET") {
    if (/^\/api\/dispatch-labels\/[0-9a-f]{24}$/i.test(path)) return NextResponse.next();
    if (path === "/api/dispatch-labels" && req.nextUrl.searchParams.get("labelId")?.trim()) return NextResponse.next();
  }

  if (session) {
    try {
      const user = await activeSessionUser(session);
      if (user) {
        if (mayCall(path, req.method, user)) return NextResponse.next();
        return NextResponse.json({ error: "You do not have permission to do this" }, { status: 403 });
      }
    } catch (err) {
      console.error("Login check failed:", err);
      return NextResponse.json({ error: "Server busy, thodi der me try karein" }, { status: 503 });
    }
  }

  return NextResponse.json(
    { error: "Dev OMS me login karo pehle" },
    { status: 401, headers: { "x-oms-auth": "required" } },
  );
}

export const config = { matcher: ["/api/:path*", "/dashboard/:path*"] };
