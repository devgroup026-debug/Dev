// Stock unit conversion.
//
// Every stock item keeps its stock in ONE base unit (stock.unit). An item can
// also list other units it is ordered in (stock.unitConversions), e.g. a pipe
// kept in MTR: [{ unit: "NOS", factor: 3 }] = 1 NOS is 3 MTR. Standard
// conversions inside the same family (FT <-> MTR, GM <-> KG, ML <-> LTR) are
// known here and never need to be typed in per item.
//
// A seller order keeps the buyer's own qty and unit (reQty + unit - bills and
// GeM use these) plus a snapshot of the conversion at order time:
//   unitFactor - how many base units one order unit is
//   stockUnit  - the item's base unit at that time
// Stock always moves by reQty x unitFactor (stockQtyOf). Orders saved before
// this existed have no unitFactor and count as 1, exactly like before.

import type { ClientSession, Db } from "mongodb";

export const UNIT_PERMISSION = "stockUnits";

export type UnitConversion = { unit: string; factor: number };

const SYNONYMS: Record<string, string> = {
  NO: "NOS", NOS: "NOS", "NO.": "NOS", NUMBER: "NOS", NUMBERS: "NOS",
  PC: "PCS", PCS: "PCS", PIECE: "PCS", PIECES: "PCS",
  M: "MTR", MTR: "MTR", MTRS: "MTR", METER: "MTR", METERS: "MTR", METRE: "MTR", METRES: "MTR", RMT: "MTR",
  FT: "FT", FTS: "FT", FOOT: "FT", FEET: "FT", RFT: "FT",
  CM: "CM", CMS: "CM", MM: "MM", INCH: "INCH", INCHES: "INCH",
  KG: "KG", KGS: "KG", KILO: "KG", KILOGRAM: "KG", KILOGRAMS: "KG",
  GM: "GM", GMS: "GM", GRAM: "GM", GRAMS: "GM", G: "GM",
  TON: "TON", TONNE: "TON", TONS: "TON",
  LTR: "LTR", LTRS: "LTR", LITRE: "LTR", LITRES: "LTR", LITER: "LTR", LITERS: "LTR", L: "LTR",
  ML: "ML",
};

// Each family: unit -> how many of the family's first unit it is.
const FAMILIES: Record<string, number>[] = [
  { MTR: 1, FT: 0.3048, CM: 0.01, MM: 0.001, INCH: 0.0254 },
  { KG: 1, GM: 0.001, TON: 1000 },
  { LTR: 1, ML: 0.001 },
];

/** "Mtrs." -> "MTR", "feet" -> "FT"; unknown units are just upper-cased. */
export function normUnit(u: unknown): string {
  const s = String(u ?? "").trim().toUpperCase().replace(/\s+/g, " ");
  const bare = s.replace(/\.$/, "");
  return SYNONYMS[s] || SYNONYMS[bare] || bare;
}

export const round3 = (n: number) => Math.round(n * 1000) / 1000;

/**
 * Every unit this item can be ordered in -> how many base units one of it is.
 * The base unit is 1, the item's own conversions come next, then standard
 * family units are filled in from any unit already known (so an item kept in
 * KG with "1 MTR = 3.9 KG" can also take FT orders).
 */
export function unitFactors(baseUnit: unknown, conversions?: UnitConversion[] | null): Map<string, number> {
  const map = new Map<string, number>();
  const base = normUnit(baseUnit);
  if (!base) return map;
  map.set(base, 1);
  for (const c of conversions || []) {
    const u = normUnit(c?.unit);
    const f = Number(c?.factor);
    if (u && !map.has(u) && f > 0) map.set(u, f);
  }
  for (const [u, f] of Array.from(map.entries())) {
    const fam = FAMILIES.find((x) => x[u] !== undefined);
    if (!fam) continue;
    for (const [v, size] of Object.entries(fam)) {
      if (!map.has(v)) map.set(v, (f * size) / fam[u]);
    }
  }
  return map;
}

/** Base units per one `orderUnit`, or null when this item has no conversion for it. Blank unit = 1. */
export function factorFor(baseUnit: unknown, conversions: UnitConversion[] | null | undefined, orderUnit: unknown): number | null {
  const u = normUnit(orderUnit);
  if (!u || !normUnit(baseUnit)) return 1;
  return unitFactors(baseUnit, conversions).get(u) ?? null;
}

/** How much stock (in the item's base unit) this order uses. */
export function stockQtyOf(order: { reQty?: unknown; unitFactor?: unknown }): number {
  return round3(Number(order?.reQty || 0) * (Number(order?.unitFactor) || 1));
}

/** "10 NOS (= 30 MTR)" style text; just "10 NOS" when no conversion applies. */
export function qtyWithStock(order: { reQty?: unknown; unit?: unknown; unitFactor?: unknown; stockUnit?: unknown }): string {
  const own = `${Number(order?.reQty || 0)} ${String(order?.unit || "").toUpperCase()}`.trim();
  const f = Number(order?.unitFactor) || 1;
  if (f === 1 || !order?.stockUnit) return own;
  return `${own} (= ${stockQtyOf(order)} ${order.stockUnit})`;
}

export class UnitError extends Error {
  status = 400;
}

/**
 * Validates an item's conversion list for saving: units normalised, no
 * duplicates, not the base unit itself, factor > 0.
 */
export function cleanConversions(baseUnit: unknown, list: unknown): UnitConversion[] {
  const base = normUnit(baseUnit);
  if (!Array.isArray(list)) throw new UnitError("Conversions must be a list");
  const seen = new Set<string>();
  const out: UnitConversion[] = [];
  for (const raw of list) {
    const unit = normUnit((raw as UnitConversion)?.unit);
    const factor = Math.round(Number((raw as UnitConversion)?.factor) * 1e6) / 1e6;
    if (!unit) continue;
    if (unit === base) throw new UnitError(`${unit} is already the stock unit of this item`);
    if (seen.has(unit)) throw new UnitError(`${unit} is listed twice`);
    if (!(factor > 0)) throw new UnitError(`Enter how many ${base} one ${unit} is (more than 0)`);
    seen.add(unit);
    out.push({ unit, factor });
  }
  return out;
}

/**
 * Conversion snapshot for a new / edited order line: looks up the item by sku
 * and works out how many base units one `orderUnit` is. Throws UnitError when
 * the item has no conversion for that unit. Unknown sku -> factor 1.
 */
export async function resolveOrderUnit(
  db: Db,
  sku: string,
  orderUnit: unknown,
  session?: ClientSession,
): Promise<{ unit: string; stockUnit: string; unitFactor: number }> {
  const doc = sku
    ? await db.collection("stock").findOne({ sku }, { projection: { unit: 1, unitConversions: 1, itemName: 1 }, ...(session ? { session } : {}) })
    : null;
  const base = normUnit(doc?.unit);
  const unit = normUnit(orderUnit) || base;
  if (!doc || !base) return { unit, stockUnit: base, unitFactor: 1 };
  const f = factorFor(base, doc.unitConversions, unit);
  if (f === null) {
    throw new UnitError(
      `"${doc.itemName || sku}" is kept in ${base} - there is no conversion for ${unit}. Add it on the Stock page (Units) first.`,
    );
  }
  return { unit, stockUnit: base, unitFactor: Number(f.toPrecision(10)) };
}

// ---------------------------------------------------------------------------
// Reading conversions written inside item names, e.g. "M S FLAT 50X10 MM
// (1MTR=3.9 KG)", "METAL CONDUIT PIPE (1PIPE=3 MTR)", "... (1PKT=50 NOS)".

// Words used in names for "one piece" of an item.
const NAME_UNIT_ALIASES: Record<string, string> = { PIPE: "NOS", PIPES: "NOS", LENGTH: "NOS", BAR: "NOS", ROD: "NOS" };

/**
 * The conversion an item's own name states, as "1 <unit> = factor x base",
 * or null when the name has none / it doesn't involve the item's base unit.
 */
export function conversionFromName(itemName: unknown, baseUnit: unknown): UnitConversion | null {
  const base = normUnit(baseUnit);
  const m = String(itemName ?? "").toUpperCase().match(/\b1\s*([A-Z]+)\s*=\s*(\d+(?:\.\d+)?)\s*([A-Z]+)/);
  if (!m || !base) return null;
  const from = NAME_UNIT_ALIASES[m[1]] || normUnit(m[1]);
  const to = NAME_UNIT_ALIASES[m[3]] || normUnit(m[3]);
  const v = Number(m[2]);
  if (!(v > 0) || from === to) return null;
  // "1 MTR = 3.9 KG" on an item kept in KG -> 1 MTR = 3.9 KG
  if (to === base) return { unit: from, factor: v };
  // "1 MTR = 0.42 KG" on an item kept in MTR -> 1 KG = 1/0.42 MTR
  if (from === base) return { unit: to, factor: Math.round((1 / v) * 1e6) / 1e6 };
  return null;
}

// ---------------------------------------------------------------------------
// Metal weight per metre from an item's name: metal + shape + size in mm.
// Shapes and densities come from lib/metalConfig.ts (Metal Calculator).

export type MetalGuess = { metal: string; shape: string; vals: Record<string, number> };

/** Best guess of metal, shape and size (mm) from a name like "M S FLAT 50X6 MM". Null when unsure. */
export function guessMetalFromName(itemName: unknown): MetalGuess | null {
  const n = String(itemName ?? "").toUpperCase();
  const metal = /ALUMIN/.test(n) ? "Aluminium"
    : /COPPER/.test(n) ? "Copper"
    : /BRASS/.test(n) ? "Brass"
    : /CAST IRON|\bC\.?\s?I\.?\b/.test(n) ? "Cast Iron"
    : "Iron / Mild Steel";
  const nums = (n.match(/\d+(?:\.\d+)?/g) || []).map(Number);
  const pair = n.match(/(\d+(?:\.\d+)?)\s*[X×*]\s*(\d+(?:\.\d+)?)(?:\s*[X×*]\s*(\d+(?:\.\d+)?))?/);
  if (/FLAT/.test(n) && pair) return { metal, shape: "Flat Bar", vals: { w: +pair[1], t: +pair[2] } };
  if (/ANGLE/.test(n) && pair) {
    return pair[3]
      ? { metal, shape: "Angle (L)", vals: { a: +pair[1], b: +pair[2], t: +pair[3] } }
      : { metal, shape: "Angle (L)", vals: { a: +pair[1], b: +pair[1], t: +pair[2] } };
  }
  if (/CHANNEL/.test(n) && pair && pair[3]) return { metal, shape: "Channel (C)", vals: { h: +pair[1], w: +pair[2], t: +pair[3] } };
  if (/SQUARE|SQ\.? BAR/.test(n) && nums.length) return { metal, shape: "Square Bar", vals: { a: nums[0] } };
  if (/ROUND|\bROD\b|BRIGHT BAR/.test(n) && nums.length) return { metal, shape: "Round Bar", vals: { d: nums[0] } };
  if (/PLATE|SHEET/.test(n) && pair) return { metal, shape: "Plate", vals: { w: +pair[1], t: +pair[2] } };
  return null;
}
