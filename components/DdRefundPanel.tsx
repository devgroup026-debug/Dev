"use client";
import { useCallback, useEffect, useState } from "react";
import { FiCornerUpLeft, FiRefreshCw, FiRotateCcw } from "react-icons/fi";
import { formatDate } from "@/lib/formatDate";

interface Pair {
  ddId: string;
  ddNumber: string;
  amount: number;
  payeeName: string;
  tenderReference: string;
  firmCode: string;
  statementId: string;
  txnKey: string;
  date: string;
  description: string;
  credit: number;
  why: string;
  clean: boolean; // everything fits: "Select all" ticks only these
}
interface Credited {
  ddId: string;
  ddNumber: string;
  amount: number;
  payeeName: string;
  tenderReference: string;
  firmCode: string;
  refundCreditDate?: string;
  matchedBy: string;
}

const keyOf = (p: Pair) => `${p.ddId}|${p.statementId}|${p.txnKey}`;
const money = (n: number) => `₹${(n || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** Bank Reconciliation: "DD Cancln 474851" credits matched with DD Tracking. */
export default function DdRefundPanel({
  firmCode,
  reloadKey,
  onChanged,
}: {
  firmCode: string;
  reloadKey: number;
  onChanged: () => void;
}) {
  const [data, setData] = useState<{ matched: Credited[]; ready: Pair[]; doubtful: Pair[] } | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState("");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [showMatched, setShowMatched] = useState(false);

  const load = useCallback(async () => {
    try {
      const r = await fetch(`/api/reconciliation/dd-refunds?firmCode=${encodeURIComponent(firmCode)}`, { cache: "no-store" });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "DD refunds did not load");
      setData(d);
      setPicked(new Set());
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "DD refunds did not load");
    }
  }, [firmCode]);

  useEffect(() => {
    load();
  }, [load, reloadKey]);

  const act = async (key: string, body: Record<string, unknown>) => {
    setBusy(key);
    setNotice("");
    try {
      const r = await fetch("/api/reconciliation/dd-refunds", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "Action failed");
      if (body.action === "auto") setNotice(d.count ? `${d.count} DD matched` : "No new DD to match");
      if (body.action === "confirm") setNotice(`${d.done} DD confirmed`);
      await load();
      onChanged();
      if (d.errors?.length) alert(`${d.done} confirmed, ${d.errors.length} not confirmed:\n${d.errors.join("\n")}`);
    } catch (e) {
      alert(e instanceof Error ? e.message : "Action failed");
    } finally {
      setBusy("");
    }
  };

  const undo = (c: Credited) => {
    if (!confirm(`Undo the refund of DD ${c.ddNumber}? It goes back to its earlier status in DD Tracking.`)) return;
    act(c.ddId, { action: "undo", ddId: c.ddId });
  };

  const ready = data?.ready || [];
  const doubtful = data?.doubtful || [];
  const matched = data?.matched || [];
  const pairs = [...ready, ...doubtful];
  const cleanKeys = pairs.filter((p) => p.clean).map(keyOf);
  const allClean = cleanKeys.length > 0 && cleanKeys.every((k) => picked.has(k));
  const chosen = pairs.filter((p) => picked.has(keyOf(p)));

  const confirmPairs = (list: Pair[], key: string) =>
    act(key, { action: "confirm", items: list.map((p) => ({ ddId: p.ddId, statementId: p.statementId, txnKey: p.txnKey })) });

  const confirmChosen = () => {
    const odd = chosen.filter((p) => !p.clean);
    const note = odd.length ? `\n\nCheck these first:\n${odd.map((p) => `DD ${p.ddNumber}: ${p.why}`).join("\n")}` : "";
    const total = money(chosen.reduce((t, p) => t + p.credit, 0));
    if (!confirm(`Mark ${chosen.length} DD as Refund Credited (${total})?${note}`)) return;
    confirmPairs(chosen, "bulk");
  };
  const th = "py-2 px-3 text-[9px] font-black uppercase tracking-wide text-slate-500";

  return (
    <div className="bg-white border border-slate-200 rounded-2xl shadow-sm overflow-hidden">
      <div className="p-5 flex items-center justify-between flex-wrap gap-3">
        <div>
          <h3 className="text-xs font-black uppercase tracking-wider text-slate-900 flex items-center gap-1.5">
            <FiCornerUpLeft className="text-emerald-600" size={14} /> DD Refunds
          </h3>
          <p className="text-[11px] text-slate-500 mt-0.5">
            {error ? (
              <span className="text-red-600">{error}</span>
            ) : !data ? (
              "Loading..."
            ) : (
              <>
                {ready.length} ready to match · {doubtful.length} to check · {matched.length} refund credited
                {notice && <span className="ml-2 font-bold text-emerald-700">{notice}</span>}
              </>
            )}
          </p>
        </div>
        <div className="flex items-center flex-wrap gap-2">
          {chosen.length > 0 && (
            <button
              onClick={confirmChosen}
              disabled={!!busy}
              className="bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white rounded-xl py-2 px-4 text-[11px] font-black uppercase tracking-wide transition-colors"
            >
              {busy === "bulk" ? "Confirming..." : `Confirm Selected (${chosen.length})`}
            </button>
          )}
          {matched.length > 0 && (
            <button
              onClick={() => setShowMatched((v) => !v)}
              className="bg-white hover:bg-slate-100 border border-slate-200 rounded-xl py-2 px-3 text-[11px] font-bold text-slate-600 transition-colors"
            >
              {showMatched ? "Hide" : "Show"} credited ({matched.length})
            </button>
          )}
          <button
            onClick={() => act("auto", { action: "auto", firmCode })}
            disabled={!!busy || !data}
            title="Match bank entries like 'DD Cancln 474851' with DD Tracking"
            className="flex items-center gap-1.5 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white rounded-xl py-2 px-4 text-[11px] font-black uppercase tracking-wide transition-colors"
          >
            <FiRefreshCw size={12} className={busy === "auto" ? "animate-spin" : ""} /> Auto-Match DD
          </button>
        </div>
      </div>

      {ready.length + doubtful.length > 0 && (
        <div className="overflow-x-auto border-t border-slate-100">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50">
              <tr>
                <th className="py-2 pl-5 pr-1 w-8">
                  <input
                    type="checkbox"
                    title="Select all where DD no., amount and date match"
                    checked={allClean}
                    disabled={!!busy || cleanKeys.length === 0}
                    onChange={() => setPicked(allClean ? new Set() : new Set([...picked, ...cleanKeys]))}
                  />
                </th>
                <th className={th}>Bank Entry</th>
                <th className={`${th} text-right`}>Credit</th>
                <th className={th}>DD In DD Tracking</th>
                <th className={`${th} text-right`}>DD Amount</th>
                <th className={th}>Check</th>
                <th className={th}></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {pairs.map((p) => {
                const key = keyOf(p);
                return (
                  <tr key={key} className={picked.has(key) ? "bg-blue-50" : "hover:bg-slate-50"}>
                    <td className="py-2.5 pl-5 pr-1 w-8">
                      <input
                        type="checkbox"
                        checked={picked.has(key)}
                        disabled={!!busy}
                        onChange={() =>
                          setPicked((prev) => {
                            const next = new Set(prev);
                            if (!next.delete(key)) next.add(key);
                            return next;
                          })
                        }
                      />
                    </td>
                    <td className="py-2.5 px-3 text-slate-700">
                      {p.description}
                      <div className="text-[10px] text-slate-400">{formatDate(p.date)}</div>
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono text-emerald-700">{money(p.credit)}</td>
                    <td className="py-2.5 px-3 text-slate-700">
                      <span className="font-bold">DD {p.ddNumber}</span> · {p.firmCode} · {p.payeeName}
                      <div className="text-[10px] text-slate-400">{p.tenderReference}</div>
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono text-slate-700">{money(p.amount)}</td>
                    <td className={`py-2.5 px-3 ${p.why ? "text-amber-700" : "text-emerald-700"}`}>{p.why || "DD no. and amount match"}</td>
                    <td className="py-2.5 px-3 text-right">
                      <button
                        disabled={!!busy}
                        onClick={() => confirmPairs([p], key)}
                        className="bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 rounded-lg py-1.5 px-3 text-[10px] font-black uppercase disabled:opacity-40"
                      >
                        {busy === key ? "..." : "Confirm"}
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {showMatched && matched.length > 0 && (
        <div className="overflow-x-auto border-t border-slate-100 max-h-80 overflow-y-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 sticky top-0">
              <tr>
                <th className={th}>DD</th>
                <th className={th}>Tender Ref</th>
                <th className={`${th} text-right`}>DD Amount</th>
                <th className={th}>In Bank</th>
                <th className={th}>Matched By</th>
                <th className={th}></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {matched.map((c) => (
                <tr key={c.ddId} className="hover:bg-slate-50">
                  <td className="py-2.5 px-3 text-slate-700">
                    <span className="font-bold">DD {c.ddNumber}</span> · {c.firmCode} · {c.payeeName}
                  </td>
                  <td className="py-2.5 px-3 text-slate-600">{c.tenderReference}</td>
                  <td className="py-2.5 px-3 text-right font-mono text-slate-700">{money(c.amount)}</td>
                  <td className="py-2.5 px-3 text-emerald-700 font-bold">{formatDate(c.refundCreditDate)}</td>
                  <td className="py-2.5 px-3 text-slate-500">{c.matchedBy || "—"}</td>
                  <td className="py-2.5 px-3 text-right">
                    <button
                      disabled={!!busy}
                      onClick={() => undo(c)}
                      title="Undo this match"
                      className="p-2 rounded-lg bg-amber-50 hover:bg-amber-100 text-amber-700 border border-amber-200 disabled:opacity-40"
                    >
                      <FiRotateCcw size={13} />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
