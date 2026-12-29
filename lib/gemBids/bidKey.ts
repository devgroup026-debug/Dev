/** Bid no as a lookup key; picks the GeM number out when the DD's Tender Ref has other text around it. */
export function bidKey(ref: unknown): string {
  const s = String(ref ?? "").toUpperCase();
  const m = s.match(/GEM\s*\/\s*\d{4}\s*\/\s*[A-Z]\s*\/\s*\d+/);
  return (m ? m[0] : s).replace(/\s+/g, "");
}
