import { NextResponse } from "next/server";
import clientPromise from "@/lib/mongodb";
import { getSessionUser, loginRequired } from "@/lib/auth";
import { unseal } from "@/lib/secretBox";

// POST /api/gem-credentials/reveal { firmCode }
// One GeM login (with its password) of the CALLER's own saved credentials -
// for the "Login" buttons and the show-password eye. The list API never
// returns passwords. POST so the firm code never sits in a URL / server log.
export async function POST(req: Request) {
  try {
    const me = await getSessionUser(req);
    if (!me) return loginRequired();
    const { firmCode } = await req.json().catch(() => ({}));
    const code = String(firmCode || "").trim().toUpperCase();
    if (!code) return NextResponse.json({ error: "firmCode is required" }, { status: 400 });

    const c = await (await clientPromise)
      .db()
      .collection("gem_credentials")
      .findOne({ username: me.username, firmCode: code });
    if (!c) return NextResponse.json({ error: "No GeM login saved for this firm" }, { status: 404 });

    return NextResponse.json(
      { firmCode: c.firmCode, gemUserId: c.gemUserId || "", gemPassword: unseal(c.gemPassword), gemMailId: c.gemMailId || "" },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error: any) {
    console.error("GeM credential reveal error:", error);
    return NextResponse.json({ error: "Could not read the GeM login" }, { status: 500 });
  }
}
