import crypto from "crypto";

// AES-256-GCM for secrets that must be read back (GeM portal passwords).
// Needs OMS_DATA_KEY. Without it values are stored as before.
// IMPORTANT: every server that uses the same database must have the SAME
// OMS_DATA_KEY, or it cannot read passwords another server encrypted.
const PREFIX = "enc1:";

const key = () => crypto.createHash("sha256").update(`oms-data:${process.env.OMS_DATA_KEY}`).digest();

export const canEncrypt = () => !!process.env.OMS_DATA_KEY;
export const isSealed = (v: unknown) => typeof v === "string" && v.startsWith(PREFIX);

export function seal(text: string): string {
  if (!text || !canEncrypt() || isSealed(text)) return text;
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", key(), iv);
  const body = Buffer.concat([c.update(text, "utf8"), c.final()]);
  return PREFIX + Buffer.concat([iv, c.getAuthTag(), body]).toString("base64");
}

/** Throws when the value is sealed and the key is missing or wrong. */
export function unseal(value: unknown): string {
  if (typeof value !== "string") return "";
  if (!isSealed(value)) return value;
  if (!process.env.OMS_DATA_KEY) throw new Error("OMS_DATA_KEY is not set");
  const raw = Buffer.from(value.slice(PREFIX.length), "base64");
  const d = crypto.createDecipheriv("aes-256-gcm", key(), raw.subarray(0, 12));
  d.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString("utf8");
}
