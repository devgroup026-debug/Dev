import { uploadFileToR2 } from "@/lib/cloudflareR2";

// Shared server helpers for the Item Catalogue API (app/api/item-catalogue).

export interface CatalogueBuyer {
  name: string;
  rate: number;
  gst: "" | "incl" | "extra" | "none"; // does the rate include GST?
  note: string;
}

export const MAX_PHOTOS_PER_CATALOGUE = 8;
const MAX_PHOTO_BYTES = 4 * 1024 * 1024; // the page shrinks photos before upload
const PHOTO_TYPES: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };

export class CatalogueError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

// buyers arrives as a JSON string from the form: [{ name, rate, note }]
export function cleanBuyers(raw: unknown): CatalogueBuyer[] {
  let list: unknown = raw;
  if (typeof raw === "string") {
    try {
      list = JSON.parse(raw || "[]");
    } catch {
      list = [];
    }
  }
  if (!Array.isArray(list)) return [];
  return list
    .map((b) => {
      const o = (b || {}) as Record<string, unknown>;
      return {
        name: String(o.name || "").trim().replace(/\s+/g, " "),
        rate: Math.max(0, Number(o.rate) || 0),
        gst: (["incl", "extra", "none"].includes(String(o.gst)) ? String(o.gst) : "") as CatalogueBuyer["gst"],
        note: String(o.note || "").trim(),
      };
    })
    .filter((b) => b.name)
    .slice(0, 50);
}

export async function uploadCataloguePhotos(sku: string, files: File[], alreadyHave = 0): Promise<string[]> {
  if (alreadyHave + files.length > MAX_PHOTOS_PER_CATALOGUE) {
    throw new CatalogueError(400, `Max ${MAX_PHOTOS_PER_CATALOGUE} photos per catalogue`);
  }
  for (const f of files) {
    if (!PHOTO_TYPES[f.type]) throw new CatalogueError(400, "Sirf photo (jpg/png/webp) chalegi");
    if (f.size > MAX_PHOTO_BYTES) throw new CatalogueError(400, "Photo is larger than 4 MB");
  }
  const safeSku = sku.replace(/[^a-zA-Z0-9_-]/g, "_");
  const keys: string[] = [];
  for (const f of files) {
    const key = `item-catalogue/${safeSku}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${PHOTO_TYPES[f.type]}`;
    await uploadFileToR2(Buffer.from(await f.arrayBuffer()), key, f.type);
    keys.push(key);
  }
  return keys;
}

// Who may use the Item Catalogue, and who may see / enter vendor name + rate.
export function cataloguePerms(user: { isBoss: boolean; permissions: Record<string, boolean> } | null) {
  const page = !!user && (user.isBoss || user.permissions.itemCatalogue === true);
  const vendorRate = !!user && (user.isBoss || user.permissions.itemCatalogueVendorRate === true);
  return { page, vendorRate };
}
