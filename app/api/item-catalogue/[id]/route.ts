import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import clientPromise from "@/lib/mongodb";
import { deleteFileFromR2 } from "@/lib/cloudflareR2";
import { cataloguePerms, cleanBuyers, uploadCataloguePhotos } from "@/lib/itemCatalogue";
import { getSessionUser, loginRequired } from "@/lib/auth";

const DB_NAME = "dev_oms_db";

async function getCol() {
  const client = await clientPromise;
  return client.db(DB_NAME).collection("item_catalogues");
}

// PATCH multipart: description?, buyers? (JSON), removeKeys? (JSON string[]), photos? (new files)
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await getSessionUser(req);
    if (!user) return loginRequired();
    const perms = cataloguePerms(user);
    if (!perms.page) return NextResponse.json({ error: "No permission for Item Catalogue" }, { status: 403 });
    const { id } = await params;
    if (!ObjectId.isValid(id)) return NextResponse.json({ error: "Invalid id" }, { status: 400 });
    const col = await getCol();
    const doc = await col.findOne({ _id: new ObjectId(id) });
    if (!doc) return NextResponse.json({ error: "Catalogue not found" }, { status: 404 });

    const form = await req.formData();
    let removeKeys: string[] = [];
    try {
      removeKeys = JSON.parse(String(form.get("removeKeys") || "[]"));
    } catch {
      removeKeys = [];
    }
    const current: string[] = doc.photoKeys || [];
    const toRemove = current.filter((k) => removeKeys.includes(k));
    const kept = current.filter((k) => !toRemove.includes(k));

    const files = form.getAll("photos").filter((f): f is File => f instanceof File && f.size > 0);
    const added = await uploadCataloguePhotos(String(doc.sku), files, kept.length);

    const set: Record<string, unknown> = { photoKeys: [...kept, ...added], updatedAt: new Date() };
    if (form.has("description")) set.description = String(form.get("description") || "").trim();
    // Without vendor/rate permission the saved vendors are left untouched.
    if (perms.vendorRate && form.has("buyers")) set.buyers = cleanBuyers(form.get("buyers"));
    await col.updateOne({ _id: doc._id }, { $set: set });

    // Removed photos are deleted from storage only after the record is updated.
    for (const k of toRemove) await deleteFileFromR2(k).catch(() => {});
    return NextResponse.json({ success: true });
  } catch (error: unknown) {
    const status = (error as { status?: number })?.status || 500;
    console.error("Item catalogue PATCH error:", error);
    return NextResponse.json({ error: error instanceof Error ? error.message : "Update failed" }, { status });
  }
}

export async function DELETE(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await getSessionUser(req);
    if (!user) return loginRequired();
    const perms = cataloguePerms(user);
    if (!perms.page) return NextResponse.json({ error: "No permission for Item Catalogue" }, { status: 403 });
    const { id } = await params;
    if (!ObjectId.isValid(id)) return NextResponse.json({ error: "Invalid id" }, { status: 400 });
    const col = await getCol();
    const doc = await col.findOne({ _id: new ObjectId(id) });
    if (!doc) return NextResponse.json({ error: "Catalogue not found" }, { status: 404 });
    await col.deleteOne({ _id: doc._id });
    for (const k of (doc.photoKeys || []) as string[]) await deleteFileFromR2(k).catch(() => {});
    return NextResponse.json({ success: true });
  } catch (error: unknown) {
    console.error("Item catalogue DELETE error:", error);
    return NextResponse.json({ error: error instanceof Error ? error.message : "Delete failed" }, { status: 500 });
  }
}
