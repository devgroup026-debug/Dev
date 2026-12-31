import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import clientPromise from "@/lib/mongodb";
import { getSessionUser, loginRequired } from "@/lib/auth";

export const dynamic = "force-dynamic";

// Lists of the "Many firms" popup (Bank Tools > DD Form), shared by all PCs. A deleted list is only hidden (deletedAt).
// Permission: "/api/account" rule in lib/apiAccess.ts (accountStatements).
const COL = "dd_form_lists";
const PAGE = 50;
const MAX_ROWS = 200;

type Raw = Record<string, unknown> | null | undefined;
const text = (v: unknown) => String(v ?? "").slice(0, 300);
const pick = (o: Raw, keys: readonly string[]) => Object.fromEntries(keys.map((k) => [k, text(o?.[k])]));

const totalOf = (c: Raw, forms: number) => forms * ((Number(c?.amount) || 0) + (Number(c?.comm) || 0));
const like = (s: string) => ({ $regex: s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), $options: "i" });

/** Search boxes of the page. Institute also looks in "In whose favour"; amount is one DD or the list total. */
function searchFilter(q: URLSearchParams) {
  const get = (k: string) => (q.get(k) || "").trim().slice(0, 200);
  const and: Record<string, unknown>[] = [{ deletedAt: null }];
  const institute = get("institute");
  if (institute) and.push({ $or: [{ "data.common.institute": like(institute) }, { "data.common.favour": like(institute) }] });
  if (get("bidNo")) and.push({ "data.common.bidNo": like(get("bidNo")) });
  if (/^\d{4}-\d{2}-\d{2}$/.test(get("date"))) and.push({ "data.common.date": get("date") });
  const amount = Number(get("amount").replace(/,/g, ""));
  if (get("amount") && Number.isFinite(amount)) {
    and.push({ $or: [{ total: amount }, { "data.common.amount": { $regex: `^0*${String(amount).replace(".", "\\.")}${Number.isInteger(amount) ? "(\\.0*)?" : "0*"}$` } }] });
  }
  const before = new Date(q.get("before") || "");
  if (!isNaN(before.getTime())) and.push({ createdAt: { $lt: before } });
  return { $and: and };
}

/** Only the known fields, as text, so every PC reads back exactly what the form can show. */
function clean(data: Raw) {
  const rows = Array.isArray(data?.rows) ? (data.rows as Raw[]) : [];
  const common = data?.common as Raw;
  return {
    common: { ...pick(common, ["institute", "bidNo", "branch", "date", "bank", "place", "favour", "amount", "comm"]), pay: common?.pay === "cheque" ? "cheque" : "cash" },
    rows: rows.map((r) => ({ applicant: text(r?.applicant), printed: r?.printed === true })),
  };
}

// GET ?id= one full list | ?institute= &bidNo= &amount= &date= &before=<createdAt> summaries, last added first
export async function GET(req: Request) {
  try {
    const q = new URL(req.url).searchParams;
    const col = (await clientPromise).db().collection(COL);
    const id = q.get("id");
    if (id) {
      if (!ObjectId.isValid(id)) return NextResponse.json({ error: "Invalid list" }, { status: 400 });
      const d = await col.findOne({ _id: new ObjectId(id), deletedAt: null });
      if (!d) return NextResponse.json({ error: "List not found" }, { status: 404 });
      return NextResponse.json({ id, rev: d.rev, data: d.data, updatedBy: d.updatedBy });
    }
    const docs = await col
      .find(searchFilter(q))
      .sort({ createdAt: -1 })
      .limit(PAGE + 1)
      .toArray();
    const lists = docs.slice(0, PAGE).map((d) => {
      const rows = d.data.rows as { applicant: string; printed: boolean }[];
      return {
        id: String(d._id),
        date: d.data.common.date,
        institute: d.data.common.institute || "",
        bidNo: d.data.common.bidNo || "",
        favour: d.data.common.favour,
        firms: rows.map((r) => r.applicant).filter(Boolean),
        forms: rows.length,
        printed: rows.filter((r) => r.printed).length,
        amount: Number(d.data.common.amount) || 0,
        comm: Number(d.data.common.comm) || 0,
        pay: d.data.common.pay === "cheque" ? "cheque" : "cash",
        total: totalOf(d.data.common, rows.length),
        updatedBy: d.updatedBy,
        updatedAt: d.updatedAt,
        createdAt: d.createdAt,
      };
    });
    return NextResponse.json({ lists, more: docs.length > PAGE });
  } catch (error) {
    console.error("DD lists GET error:", error);
    return NextResponse.json({ error: "Saved lists did not load" }, { status: 500 });
  }
}

// POST { id, rev, data } — rev 0 creates the list. The id is made by the page, so a repeated
// save cannot create it twice. An old rev means another PC saved in between: 409, nothing is overwritten.
export async function POST(req: Request) {
  try {
    const me = await getSessionUser(req);
    if (!me) return loginRequired();
    const body = await req.json().catch(() => null);
    const id = String(body?.id || "");
    const rev = Number(body?.rev);
    if (!/^[0-9a-f]{24}$/.test(id) || !Number.isInteger(rev) || rev < 0 || !Array.isArray(body?.data?.rows)) {
      return NextResponse.json({ error: "Invalid list" }, { status: 400 });
    }
    if (body.data.rows.length > MAX_ROWS) return NextResponse.json({ error: `A list can have up to ${MAX_ROWS} forms` }, { status: 400 });

    const col = (await clientPromise).db().collection(COL);
    const _id = new ObjectId(id);
    const data = clean(body.data);
    const now = new Date();
    const fields = { data, total: totalOf(data.common, data.rows.length), rev: rev + 1, updatedBy: me.username, updatedAt: now };
    if (rev === 0) {
      try {
        await col.insertOne({ _id, ...fields, createdBy: me.username, createdAt: now });
        return NextResponse.json({ rev: 1 });
      } catch (e) {
        if ((e as { code?: number })?.code !== 11000) throw e;
      }
    } else {
      const res = await col.updateOne({ _id, rev, deletedAt: null }, { $set: fields });
      if (res.matchedCount > 0) return NextResponse.json({ rev: rev + 1 });
    }
    const current = await col.findOne({ _id });
    if (!current) return NextResponse.json({ error: "List not found" }, { status: 404 });
    if (current.deletedAt) return NextResponse.json({ error: `${current.deletedBy} deleted this list`, deleted: true }, { status: 409 });
    // Same content: our own earlier save whose answer was lost.
    if (JSON.stringify(current.data) === JSON.stringify(data)) return NextResponse.json({ rev: current.rev });
    return NextResponse.json({ error: `${current.updatedBy} changed this list on another PC`, conflict: true }, { status: 409 });
  } catch (error) {
    console.error("DD lists POST error:", error);
    return NextResponse.json({ error: "The list was not saved" }, { status: 500 });
  }
}

// DELETE ?id= — hides the list on all PCs; the record stays in the database.
export async function DELETE(req: Request) {
  try {
    const me = await getSessionUser(req);
    if (!me) return loginRequired();
    const id = new URL(req.url).searchParams.get("id") || "";
    if (!ObjectId.isValid(id)) return NextResponse.json({ error: "Invalid list" }, { status: 400 });
    const col = (await clientPromise).db().collection(COL);
    await col.updateOne({ _id: new ObjectId(id), deletedAt: null }, { $set: { deletedAt: new Date(), deletedBy: me.username } });
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("DD lists DELETE error:", error);
    return NextResponse.json({ error: "The list was not deleted" }, { status: 500 });
  }
}
