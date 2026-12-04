import crypto from "crypto";

// Stored form: scrypt$<salt>$<hash>. Anything else is an old plain-text
// password, upgraded to a hash the next time that user logs in.
export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16);
  return `scrypt$${salt.toString("hex")}$${crypto.scryptSync(password, salt, 64).toString("hex")}`;
}

export const isHashed = (stored: unknown) =>
  typeof stored === "string" && /^scrypt\$[0-9a-f]{32}\$[0-9a-f]{128}$/.test(stored);

export function verifyPassword(password: string, stored: unknown): boolean {
  if (typeof stored !== "string" || !stored) return false;
  if (isHashed(stored)) {
    const [, salt, hash] = stored.split("$");
    return crypto.timingSafeEqual(crypto.scryptSync(password, Buffer.from(salt, "hex"), 64), Buffer.from(hash, "hex"));
  }
  const h = (s: string) => crypto.createHash("sha256").update(s).digest();
  return crypto.timingSafeEqual(h(password), h(stored));
}
