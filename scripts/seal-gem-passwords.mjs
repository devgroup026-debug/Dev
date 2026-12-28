// One-time: encrypt every plain-text GeM password in gem_credentials.
// Same format as lib/secretBox.ts (AES-256-GCM, "enc1:" prefix).
//
//   node scripts/seal-gem-passwords.mjs            -> only counts (changes nothing)
//   node scripts/seal-gem-passwords.mjs --apply    -> encrypts them
//
// Needs MONGODB_URI and OMS_DATA_KEY in the environment (or .env.local).
// Use the SAME OMS_DATA_KEY as every server that uses this database.
import crypto from "crypto";
import fs from "fs";
import { MongoClient } from "mongodb";

function envFromFile() {
  if (!fs.existsSync(".env.local")) return;
  for (const line of fs.readFileSync(".env.local", "utf8").split(/\r?\n/)) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim().replace(/^["']|["']$/g, "");
  }
}
envFromFile();

const { MONGODB_URI, OMS_DATA_KEY } = process.env;
if (!MONGODB_URI || !OMS_DATA_KEY) {
  console.error("MONGODB_URI and OMS_DATA_KEY must be set.");
  process.exit(1);
}
const apply = process.argv.includes("--apply");
const PREFIX = "enc1:";
const key = crypto.createHash("sha256").update(`oms-data:${OMS_DATA_KEY}`).digest();

function seal(text) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", key, iv);
  const body = Buffer.concat([c.update(text, "utf8"), c.final()]);
  return PREFIX + Buffer.concat([iv, c.getAuthTag(), body]).toString("base64");
}

const client = await new MongoClient(MONGODB_URI).connect();
try {
  const col = client.db().collection("gem_credentials");
  const all = await col.find({}, { projection: { gemPassword: 1 } }).toArray();
  const plain = all.filter((c) => typeof c.gemPassword === "string" && c.gemPassword && !c.gemPassword.startsWith(PREFIX));
  console.log(`GeM logins: ${all.length}, plain-text passwords: ${plain.length}`);
  if (!apply) {
    console.log("Nothing changed. Run again with --apply to encrypt them.");
  } else if (plain.length) {
    const r = await col.bulkWrite(
      plain.map((c) => ({
        updateOne: { filter: { _id: c._id, gemPassword: c.gemPassword }, update: { $set: { gemPassword: seal(c.gemPassword) } } },
      })),
    );
    console.log(`Encrypted: ${r.modifiedCount}`);
  }
} finally {
  await client.close();
}
