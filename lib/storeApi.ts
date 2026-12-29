import crypto from "crypto";

// Online store (separate app) <-> OMS. The store sends STORE_API_SECRET in the
// x-store-secret header. With the secret unset, /api/store/* is closed.
export function storeSecretOk(req: Request): boolean {
  const want = process.env.STORE_API_SECRET || "";
  const got = req.headers.get("x-store-secret") || "";
  if (want.length < 24 || !got) return false;
  const h = (s: string) => crypto.createHash("sha256").update(s).digest();
  return crypto.timingSafeEqual(h(want), h(got));
}
