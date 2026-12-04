import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";

// Who is logged in. 401 = nobody, or the login was revoked.
export async function GET(req: Request) {
  const user = await getSessionUser(req);
  if (!user) return NextResponse.json({ error: "Not logged in" }, { status: 401 });
  return NextResponse.json({ success: true, username: user.username, permissions: user.permissions });
}
