// DD refund auto-match: a bank credit such as "DD Cancln 474851" is tied to the
// DD Tracking entry with that DD number, and the DD becomes "refund_credited".
//
// Automatic only when nothing is in doubt: same firm (or account), DD number is a
// whole number in the narration, amount equal (or less the cancellation charge
// saved on the DD), credit not older than the DD, and one DD <-> one bank line.
// Everything else with the DD number in it is only shown for a person to confirm.
// Server-only (mongodb).
import { Db, ObjectId } from "mongodb";
import { computeTxnKey, parseTxnDate } from "./ddMatching";
import type { Transaction } from "@/app/api/account-statements/route";

const MATCHES = "bank_reconciliation_matches";

export interface RefundDD {
  id: string;
  ddNumber: string;
  ddDate: Date | string | null;
  amount: number;
  cancellationCharge: number;
  payeeName: string;
  tenderReference: string;
  status: string;
  firmCode: string;
  accountNumber: string;
  undoneKeys: string[]; // lines a person already said "no" to (Undo)
}

export interface RefundLine {
  key: string; // `${statementId}|${txnKey}`, same as bank_reconciliation_matches.transactionKey
  statementId: string;
  txnKey: string;
  firmId: unknown;
  firmCode: string;
  accountNumber: string;
  date: string;
  description: string;
  credit: number;
}

export interface RefundPair {
  dd: RefundDD;
  line: RefundLine;
  why: string;
  clean?: boolean; // number, amount and date fit and it is the only such pair (just undone earlier)
}

const norm = (s: unknown) => String(s ?? "").trim().toUpperCase();
const bareNumber = (s: unknown) => String(s ?? "").replace(/\D/g, "").replace(/^0+/, "");
const DAY = 86400000;

/** Narration that talks about a demand draft / a cancellation. */
export const looksLikeDDCredit = (description: string) => /\bD\.?\s?D\b|\bDD|DRAFT|CANC/i.test(description || "");

function hasDDNumber(description: string, ddNumber: string): boolean {
  const want = bareNumber(ddNumber);
  if (want.length < 4) return false;
  return (String(description).match(/\d+/g) || []).some((n) => n.replace(/^0+/, "") === want);
}

const isSameFirm = (dd: RefundDD, line: RefundLine) =>
  (!!norm(dd.firmCode) && norm(dd.firmCode) === norm(line.firmCode)) ||
  (!!bareNumber(dd.accountNumber) && bareNumber(dd.accountNumber) === bareNumber(line.accountNumber));

const amountFits = (dd: RefundDD, credit: number) =>
  Math.abs(credit - dd.amount) < 1 ||
  (dd.cancellationCharge > 0 && Math.abs(credit - (dd.amount - dd.cancellationCharge)) < 1);

function dateFits(dd: RefundDD, line: RefundLine): boolean {
  if (!dd.ddDate) return true;
  if (!/^\d{1,4}[/\-.]\d{1,2}[/\-.]\d{2,4}$/.test(String(line.date || "").trim())) return false;
  // One day of slack: DD dates and statement dates can be saved in different time zones.
  return parseTxnDate(line.date).getTime() >= new Date(dd.ddDate).getTime() - DAY;
}

/** Pure matching: `sure` pairs can be posted, `doubtful` ones need a person. */
export function planDDRefunds(dds: RefundDD[], lines: RefundLine[]): { sure: RefundPair[]; doubtful: RefundPair[] } {
  const pairs: (RefundPair & { good: boolean })[] = [];
  for (const line of lines) {
    if (!(line.credit > 0) || !looksLikeDDCredit(line.description)) continue;
    for (const dd of dds) {
      if (!isSameFirm(dd, line) || !hasDDNumber(line.description, dd.ddNumber)) continue;
      const amountOk = amountFits(dd, line.credit);
      const dateOk = dateFits(dd, line);
      const why = !amountOk ? "Amount is different" : !dateOk ? "Bank date is before the DD date" : "";
      pairs.push({ dd, line, why, good: amountOk && dateOk });
    }
  }
  const good = pairs.filter((p) => p.good);
  const count = (list: string[]) => list.reduce((m, k) => m.set(k, (m.get(k) || 0) + 1), new Map<string, number>());
  const perDD = count(good.map((p) => p.dd.id));
  const perLine = count(good.map((p) => p.line.key));

  const sure: RefundPair[] = [];
  const rest: RefundPair[] = [];
  for (const { good: isGood, ...p } of pairs) {
    if (!isGood) rest.push(p);
    else if (perLine.get(p.line.key)! > 1) rest.push({ ...p, why: "Same DD is saved more than once in DD Ledger" });
    else if (perDD.get(p.dd.id)! > 1) rest.push({ ...p, why: "More than one bank entry for this DD" });
    else if (p.dd.undoneKeys.includes(p.line.key)) rest.push({ ...p, why: "You undid this match earlier", clean: true });
    else sure.push(p);
  }
  const usedDD = new Set(sure.map((p) => p.dd.id));
  const usedLine = new Set(sure.map((p) => p.line.key));
  return { sure, doubtful: rest.filter((p) => !usedDD.has(p.dd.id) && !usedLine.has(p.line.key)) };
}

async function loadDDs(db: Db) {
  const [entries, accounts] = await Promise.all([
    db.collection("ddentries").find({}, { projection: { scannedDocumentUrl: 0 } }).toArray(),
    db.collection("firmbankaccounts").find({}).toArray(),
  ]);
  const accountById = new Map(accounts.map((a) => [String(a._id), a]));
  return entries.map((e) => ({ raw: e, account: accountById.get(String(e.firmBankAccount)) }));
}

const toRefundDD = ({ raw, account }: Awaited<ReturnType<typeof loadDDs>>[number]): RefundDD => ({
  id: String(raw._id),
  ddNumber: String(raw.ddNumber || ""),
  ddDate: raw.ddDate || null,
  amount: Number(raw.amount) || 0,
  cancellationCharge: Number(raw.cancellationCharge) || 0,
  payeeName: String(raw.payeeName || ""),
  tenderReference: String(raw.tenderReference || ""),
  status: String(raw.status || ""),
  firmCode: String(account?.firmCode || ""),
  accountNumber: String(account?.accountNumber || ""),
  undoneKeys: Array.isArray(raw.refundUndoneKeys) ? raw.refundUndoneKeys : [],
});

/** Credit lines of the statements that mention a DD (only those leave the database). */
async function loadLines(db: Db, match: Record<string, unknown>): Promise<RefundLine[]> {
  const statements = await db
    .collection("account_statements")
    .aggregate([
      { $match: match },
      {
        $project: {
          firmId: 1,
          firmCode: 1,
          accountNumber: 1,
          transactions: {
            $filter: {
              input: { $ifNull: ["$transactions", []] },
              as: "t",
              cond: {
                $and: [
                  { $gt: ["$$t.credit", 0] },
                  { $regexMatch: { input: { $ifNull: ["$$t.description", ""] }, regex: "D\\.?\\s?D|DRAFT|CANC", options: "i" } },
                ],
              },
            },
          },
        },
      },
    ])
    .toArray();
  return statements.flatMap((s) =>
    (s.transactions || []).map((t: Transaction) => {
      const txnKey = computeTxnKey(t);
      return {
        key: `${s._id}|${txnKey}`,
        statementId: String(s._id),
        txnKey,
        firmId: s.firmId,
        firmCode: String(s.firmCode || ""),
        accountNumber: String(s.accountNumber || ""),
        date: t.date,
        description: t.description,
        credit: Number(t.credit) || 0,
      };
    })
  );
}

async function loadAll(db: Db, firmCode: string | null) {
  const [all, lines] = await Promise.all([loadDDs(db), loadLines(db, firmCode ? { firmCode } : {})]);
  const usedKeys = new Set(
    all.filter((d) => d.raw.matchedTxnKey).map((d) => `${d.raw.matchedStatementId}|${d.raw.matchedTxnKey}`)
  );
  // A credit already posted to a bill is never taken for a DD.
  const posted = await db
    .collection(MATCHES)
    .find({ transactionKey: { $in: lines.map((l) => l.key) }, status: "confirmed" }, { projection: { transactionKey: 1 } })
    .toArray();
  for (const p of posted) usedKeys.add(p.transactionKey);
  const open = all.filter((d) => d.raw.status !== "refund_credited").map(toRefundDD);
  return { all, lines, plan: planDDRefunds(open, lines.filter((l) => !usedKeys.has(l.key))) };
}

/** Take the credit out of bill matching ("Not A Bill" > DD Cancelled) and note its DD on it. */
export async function tagRefundRow(db: Db, line: RefundLine, dd: { id: string; ddNumber: string }, by: string) {
  const col = db.collection(MATCHES);
  const now = new Date();
  const ddFields = { ddEntryId: dd.id, ddNumber: dd.ddNumber, updatedAt: now };
  const tagFields = { ...ddFields, status: "excluded", tag: "DD_CANCELLED", taggedBy: by, ddTagged: true };

  const open = await col.updateMany({ transactionKey: line.key, status: { $in: ["pending", "rejected"] } }, { $set: tagFields });
  if (open.matchedCount > 0) return;
  // Already tagged by a person: keep their tag, only add the DD.
  const tagged = await col.updateMany({ transactionKey: line.key, status: "excluded" }, { $set: ddFields });
  if (tagged.matchedCount > 0) return;
  if (await col.findOne({ transactionKey: line.key })) return; // posted to a bill
  try {
    await col.insertOne({
      firmId: line.firmId,
      firmCode: line.firmCode,
      statementId: line.statementId,
      transactionKey: line.key,
      transactionDate: line.date,
      transactionDescription: line.description,
      creditedAmount: line.credit,
      instituteName: null,
      sellerId: null,
      billIds: [],
      billNos: [],
      billAmount: 0,
      deductionAmount: 0,
      deductionType: null,
      deductionReason: "",
      matchedKeyword: null,
      confidence: 0,
      confidenceLabel: "new",
      isAmbiguous: false,
      ambiguousCandidates: [],
      highConfidence: false,
      suggestedType: null,
      correctedType: null,
      createdAt: now,
      ...tagFields,
    });
  } catch (e) {
    if ((e as { code?: number })?.code !== 11000) throw e; // someone else inserted the row a moment ago
  }
}

/** DD -> refund_credited against this bank line. False when the DD changed meanwhile. */
async function postRefund(db: Db, { dd, line }: RefundPair, by: string, auto: boolean): Promise<boolean> {
  const col = db.collection("ddentries");
  const _id = new ObjectId(dd.id);
  const current = await col.findOne({ _id }, { projection: { status: 1, returnedDate: 1 } });
  if (!current || current.status === "refund_credited") return false;
  const creditDate = parseTxnDate(line.date);
  const res = await col.updateOne(
    { _id, status: current.status },
    {
      $set: {
        status: "refund_credited",
        matchedStatementId: new ObjectId(line.statementId),
        matchedTxnKey: line.txnKey,
        refundCreditDate: creditDate,
        returnedDate: current.returnedDate || creditDate,
        refundMatchedBy: by,
        refundAuto: auto,
        refundPrev: { status: current.status, returnedDate: current.returnedDate || null },
        updatedAt: new Date(),
      },
    }
  );
  if (res.modifiedCount === 0) return false;
  await tagRefundRow(db, line, dd, by);
  return true;
}

/** Post every sure match of the firm (all firms when null). Returns how many DDs were credited. */
export async function autoMatchDDRefunds(db: Db, firmCode: string | null): Promise<number> {
  const { all, lines, plan } = await loadAll(db, firmCode);
  // DDs credited earlier (e.g. from DD Tracking > Bank Match): their credit should not sit in Unmatched either.
  const lineByKey = new Map(lines.map((l) => [l.key, l]));
  const credited = all.filter((d) => d.raw.status === "refund_credited" && lineByKey.has(`${d.raw.matchedStatementId}|${d.raw.matchedTxnKey}`));
  if (credited.length) {
    const keyOf = (d: (typeof credited)[number]) => `${d.raw.matchedStatementId}|${d.raw.matchedTxnKey}`;
    const linked = await db
      .collection(MATCHES)
      .find({ transactionKey: { $in: credited.map(keyOf) }, status: { $in: ["excluded", "confirmed"] } }, { projection: { transactionKey: 1 } })
      .toArray();
    const done = new Set(linked.map((r) => r.transactionKey));
    for (const d of credited) {
      if (!done.has(keyOf(d))) await tagRefundRow(db, lineByKey.get(keyOf(d))!, toRefundDD(d), "Auto");
    }
  }
  let n = 0;
  for (const p of plan.sure) if (await postRefund(db, p, "Auto", true)) n++;
  return n;
}

/** What the Reconciliation page shows: DDs already credited, and pairs to confirm by hand. */
export async function listDDRefunds(db: Db, firmCode: string | null) {
  const { all, plan } = await loadAll(db, firmCode);
  const row = (p: RefundPair) => ({
    ddId: p.dd.id,
    ddNumber: p.dd.ddNumber,
    amount: p.dd.amount,
    payeeName: p.dd.payeeName,
    tenderReference: p.dd.tenderReference,
    firmCode: p.dd.firmCode,
    status: p.dd.status,
    statementId: p.line.statementId,
    txnKey: p.line.txnKey,
    date: p.line.date,
    description: p.line.description,
    credit: p.line.credit,
    why: p.why,
    clean: !p.why || !!p.clean,
  });
  const matched = all
    .filter((d) => d.raw.status === "refund_credited" && d.raw.matchedTxnKey)
    .filter((d) => !firmCode || norm(d.account?.firmCode) === norm(firmCode))
    .map((d) => ({
      ddId: String(d.raw._id),
      ddNumber: d.raw.ddNumber,
      amount: d.raw.amount,
      payeeName: d.raw.payeeName,
      tenderReference: d.raw.tenderReference,
      firmCode: d.account?.firmCode || "",
      refundCreditDate: d.raw.refundCreditDate,
      matchedBy: d.raw.refundMatchedBy || "",
    }))
    .sort((a, b) => new Date(b.refundCreditDate || 0).getTime() - new Date(a.refundCreditDate || 0).getTime());
  return { matched, ready: plan.sure.map(row), doubtful: plan.doubtful.map(row) };
}

export interface RefundPick {
  ddId: string;
  statementId: string;
  txnKey: string;
}

/** A person confirms one or more pairs. One failing pair does not stop the others. */
export async function confirmDDRefunds(db: Db, picks: RefundPick[], by: string): Promise<{ done: number; errors: string[] }> {
  const { all, plan } = await loadAll(db, null);
  const pairs = [...plan.sure, ...plan.doubtful];
  const usedLines = new Set<string>(); // one bank entry closes one DD, also within this call
  const errors: string[] = [];
  let done = 0;
  for (const pick of picks) {
    const pair = pairs.find((p) => p.dd.id === pick.ddId && p.line.statementId === pick.statementId && p.line.txnKey === pick.txnKey);
    if (!pair) {
      const dd = all.find((d) => String(d.raw._id) === pick.ddId)?.raw;
      const name = dd ? `DD ${dd.ddNumber}` : "DD";
      errors.push(dd?.status === "refund_credited" ? `${name}: already credited` : `${name}: this match is no longer available - refresh the page`);
      continue;
    }
    const name = `DD ${pair.dd.ddNumber}`;
    if (usedLines.has(pair.line.key)) {
      errors.push(`${name}: this bank entry was just used for another DD`);
      continue;
    }
    try {
      if (await postRefund(db, pair, by, false)) {
        usedLines.add(pair.line.key);
        done++;
      } else errors.push(`${name}: already credited`);
    } catch (e) {
      console.error(`DD refund confirm failed (${pair.dd.id}):`, e);
      errors.push(`${name}: could not be saved - refresh the page and check it`);
    }
  }
  return { done, errors };
}

/** Undo a refund match: the DD goes back to its earlier status and the credit back to Pending Review. */
export async function undoDDRefund(db: Db, ddId: string): Promise<string | null> {
  if (!ObjectId.isValid(ddId)) return "Invalid DD";
  const col = db.collection("ddentries");
  const _id = new ObjectId(ddId);
  const dd = await col.findOne({ _id });
  if (!dd) return "DD entry not found";
  if (dd.status !== "refund_credited") return "This DD is not credited.";
  const key = `${dd.matchedStatementId}|${dd.matchedTxnKey}`;
  const res = await col.updateOne(
    { _id, status: "refund_credited", matchedTxnKey: dd.matchedTxnKey },
    {
      $set: {
        // Matches made before this feature were only possible from "returned_cancelled".
        status: dd.refundPrev?.status || "returned_cancelled",
        returnedDate: dd.refundPrev ? dd.refundPrev.returnedDate || null : dd.returnedDate || null,
        matchedStatementId: null,
        matchedTxnKey: null,
        refundCreditDate: null,
        updatedAt: new Date(),
      },
      $unset: { refundPrev: "", refundMatchedBy: "", refundAuto: "" },
      $addToSet: { refundUndoneKeys: key },
    }
  );
  if (res.modifiedCount === 0) return "This DD was changed just now - refresh the page.";
  const rows = db.collection(MATCHES);
  const off = { ddEntryId: "", ddNumber: "", ddTagged: "" };
  await rows.updateMany(
    { transactionKey: key, ddTagged: true, status: "excluded" },
    { $set: { status: "pending", updatedAt: new Date() }, $unset: { ...off, tag: "", taggedBy: "" } }
  );
  await rows.updateMany({ transactionKey: key, ddEntryId: ddId }, { $unset: off });
  return null;
}
