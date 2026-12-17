import { ObjectId } from "mongodb";
import clientPromise from "@/lib/mongodb";
import { getFileFromR2 } from "@/lib/cloudflareR2";
import { getSessionUser } from "@/lib/auth";
import { cataloguePerms } from "@/lib/itemCatalogue";

const DB_NAME = "dev_oms_db";
const TYPES: Record<string, string> = { jpg: "image/jpeg", png: "image/png", webp: "image/webp" };

// GET ?i=0 - the catalogue's i-th photo as raw image bytes, served through OMS
// (same origin) so the page can attach it to WhatsApp / the share sheet.
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    if (!cataloguePerms(await getSessionUser(req)).page) return new Response("No permission", { status: 403 });
    const { id } = await params;
    if (!ObjectId.isValid(id)) return new Response("Invalid id", { status: 400 });
    const i = Number(new URL(req.url).searchParams.get("i") || 0);
    const client = await clientPromise;
    const doc = await client
      .db(DB_NAME)
      .collection("item_catalogues")
      .findOne({ _id: new ObjectId(id) }, { projection: { photoKeys: 1 } });
    const key = (doc?.photoKeys as string[] | undefined)?.[i];
    if (!key) return new Response("Photo not found", { status: 404 });
    const buf = await getFileFromR2(key);
    const ext = key.split(".").pop() || "jpg";
    return new Response(new Uint8Array(buf), {
      headers: { "Content-Type": TYPES[ext] || "image/jpeg", "Cache-Control": "private, max-age=600" },
    });
  } catch (error) {
    console.error("Item catalogue photo error:", error);
    return new Response("Photo did not load", { status: 500 });
  }
}
