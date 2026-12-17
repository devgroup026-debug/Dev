import { NextResponse } from "next/server";
import clientPromise from "@/lib/mongodb";
import { getSignedDownloadUrl } from "@/lib/cloudflareR2";
import { cataloguePerms, cleanBuyers, uploadCataloguePhotos } from "@/lib/itemCatalogue";
import { getSessionUser, loginRequired } from "@/lib/auth";

const DB_NAME = "dev_oms_db";

// Item Catalogue (Purchase > Item Catalogue): one stock item (by SKU) can have
// several catalogues - photos + description + which vendors supply it at what rate.
// Collection item_catalogues: { sku, itemName, description, photoKeys[], buyers[] (vendor rows),
// createdBy, createdAt, updatedAt }. Photos live in R2 under item-catalogue/<sku>/.
//
// GET              -> { summary: { [sku]: { count, coverUrl } } } for the item list
// GET ?sku=S0027   -> { catalogues: [...with photoUrls] }
export async function GET(req: Request) {
  try {
    const user = await getSessionUser(req);
    if (!user) return loginRequired();
    const perms = cataloguePerms(user);
    if (!perms.page) return NextResponse.json({ error: "No permission for Item Catalogue" }, { status: 403 });
    const { searchParams } = new URL(req.url);
    const sku = (searchParams.get("sku") || "").trim();
    const client = await clientPromise;
    const db = client.db(DB_NAME);
    const col = db.collection("item_catalogues");

    if (!sku) {
      const groups = await col
        .aggregate([
          { $sort: { createdAt: 1 } },
          { $group: { _id: "$sku", count: { $sum: 1 }, keys: { $push: { $arrayElemAt: ["$photoKeys", 0] } } } },
        ])
        .toArray();
      const summary: Record<string, { count: number; coverUrl: string }> = {};
      for (const g of groups) {
        const key = (g.keys as (string | null)[]).find(Boolean);
        summary[String(g._id)] = { count: g.count, coverUrl: key ? await getSignedDownloadUrl(key, 3600) : "" };
      }
      return NextResponse.json({ summary });
    }

    const docs = await col.find({ sku }).sort({ createdAt: 1 }).toArray();
    const catalogues = await Promise.all(
      docs.map(async (d) => ({
        _id: String(d._id),
        sku: d.sku,
        itemName: d.itemName || "",
        description: d.description || "",
        photoKeys: (d.photoKeys || []) as string[],
        photoUrls: await Promise.all(((d.photoKeys || []) as string[]).map((k) => getSignedDownloadUrl(k, 3600))),
        // vendor name + rate only for users with that permission
        buyers: perms.vendorRate ? d.buyers || [] : [],
        createdBy: d.createdBy || "",
        createdAt: d.createdAt,
        updatedAt: d.updatedAt,
      }))
    );

    return NextResponse.json({ catalogues, canSeeVendorRate: perms.vendorRate });
  } catch (error: unknown) {
    console.error("Item catalogue GET error:", error);
    return NextResponse.json({ error: error instanceof Error ? error.message : "Failed to load" }, { status: 500 });
  }
}

// POST multipart: sku, itemName, description, buyers (JSON), createdBy, photos (files)
export async function POST(req: Request) {
  try {
    const user = await getSessionUser(req);
    if (!user) return loginRequired();
    const perms = cataloguePerms(user);
    if (!perms.page) return NextResponse.json({ error: "No permission for Item Catalogue" }, { status: 403 });
    const form = await req.formData();
    const sku = String(form.get("sku") || "").trim();
    const itemName = String(form.get("itemName") || "").trim();
    if (!sku || !itemName) return NextResponse.json({ error: "Choose an item" }, { status: 400 });

    const files = form.getAll("photos").filter((f): f is File => f instanceof File && f.size > 0);
    const description = String(form.get("description") || "").trim();
    if (files.length === 0 && !description) {
      return NextResponse.json({ error: "Add at least one photo or a description" }, { status: 400 });
    }

    const photoKeys = await uploadCataloguePhotos(sku, files);
    const now = new Date();
    const doc = {
      sku,
      itemName,
      description,
      photoKeys,
      buyers: perms.vendorRate ? cleanBuyers(form.get("buyers")) : [],
      createdBy: user.username || String(form.get("createdBy") || "").trim(),
      createdAt: now,
      updatedAt: now,
    };
    const client = await clientPromise;
    const res = await client.db(DB_NAME).collection("item_catalogues").insertOne(doc);
    return NextResponse.json({ success: true, _id: String(res.insertedId) }, { status: 201 });
  } catch (error: unknown) {
    const status = (error as { status?: number })?.status || 500;
    console.error("Item catalogue POST error:", error);
    return NextResponse.json({ error: error instanceof Error ? error.message : "Save failed" }, { status });
  }
}
