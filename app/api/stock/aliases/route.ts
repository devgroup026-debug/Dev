import { NextResponse } from "next/server";
import clientPromise from "@/lib/mongodb";
import { denyUnlessPermission } from "@/lib/auth";
import { editAlias, MergeError } from "@/lib/stockMerge";

// PATCH { sku, add?: name, remove?: name } - link / unlink a name on a master
// item (Stock page -> Linked Names). Boss or "stockMerge" permission.
export async function PATCH(req: Request) {
  const denied = await denyUnlessPermission(req, "stockMerge");
  if (denied) return denied;
  try {
    const body = await req.json();
    const sku = String(body.sku || "").trim();
    const op = body.add !== undefined ? "add" : "remove";
    const name = String(op === "add" ? body.add : body.remove || "");
    const db = (await clientPromise).db("dev_oms_db");
    const aliases = await editAlias(db, sku, op, name);
    return NextResponse.json({ aliases });
  } catch (e) {
    const status = e instanceof MergeError ? e.status : 500;
    return NextResponse.json({ error: e instanceof Error ? e.message : "Failed" }, { status });
  }
}
