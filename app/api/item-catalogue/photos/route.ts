import { NextResponse } from "next/server";
import clientPromise from "@/lib/mongodb";
import { getSignedDownloadUrl } from "@/lib/cloudflareR2";
import { getSessionUser, loginRequired } from "@/lib/auth";

const DB_NAME = "dev_oms_db";

// Item photos from the Item Catalogue, for other pages (Orders).
// Only photos - no vendor name / rate - so any logged-in user may see them.
// GET            -> { skus: [...] }  SKUs that have at least one catalogue photo (light list, no photos)
// GET ?sku=S0027 -> { photos: [url, ...] }  signed photo URLs of all that SKU's catalogues
export async function GET(req: Request) {
  try {
    if (!(await getSessionUser(req))) return loginRequired();
    const sku = (new URL(req.url).searchParams.get("sku") || "").trim();
    const col = (await clientPromise).db(DB_NAME).collection("item_catalogues");

    if (!sku) {
      const skus = await col.distinct("sku", { "photoKeys.0": { $exists: true } });
      return NextResponse.json({ skus: skus.map(String) });
    }

    const docs = await col
      .find({ sku, "photoKeys.0": { $exists: true } }, { projection: { photoKeys: 1 } })
      .sort({ createdAt: 1 })
      .toArray();
    const keys = docs.flatMap((d) => (d.photoKeys || []) as string[]);
    const photos = await Promise.all(keys.map((k) => getSignedDownloadUrl(k, 3600)));
    return NextResponse.json({ photos });
  } catch (error: unknown) {
    console.error("Item photos GET error:", error);
    return NextResponse.json({ error: error instanceof Error ? error.message : "Failed to load" }, { status: 500 });
  }
}
