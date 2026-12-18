"use client";
import { useEffect, useState } from "react";
import { FiClock, FiRotateCcw, FiX } from "react-icons/fi";
import { formatDate } from "@/lib/formatDate";

interface MergeLog {
  _id: string;
  masterSku: string;
  masterName: string;
  masterNameBefore: string;
  mergedSkus: string[];
  before: { sku: string; itemName: string; quantity: number }[];
  finalStock: number;
  user: string;
  createdAt: string;
  undone: boolean;
  undoneBy?: string;
  canUndo: boolean;
}

// Stock page -> Merge History: every merge with an Undo button.
export default function MergeHistoryModal({ onClose, onChanged }: { onClose: () => void; onChanged: () => void }) {
  const [logs, setLogs] = useState<MergeLog[] | null>(null);
  const [error, setError] = useState("");
  const [busyId, setBusyId] = useState("");

  const load = async () => {
    setError("");
    try {
      const res = await fetch("/api/stock/merge");
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Load failed");
      setLogs(data.logs || []);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Load failed");
      setLogs([]);
    }
  };
  useEffect(() => {
    load();
  }, []);

  const undo = async (l: MergeLog) => {
    if (
      !window.confirm(
        `Undo the merge into ${l.masterSku}?\n\n` +
          `${l.mergedSkus.join(", ")} come back as separate items with their old stock and names.\n` +
          `Orders moved by this merge go back to their old item. Orders placed after the merge stay on ${l.masterSku}.`,
      )
    )
      return;
    setBusyId(l._id);
    try {
      const res = await fetch("/api/stock/merge/undo", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ logId: l._id }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Undo failed");
      await load();
      onChanged();
    } catch (e) {
      alert(e instanceof Error ? e.message : "Undo failed");
    } finally {
      setBusyId("");
    }
  };

  return (
    <div className="fixed inset-0 bg-black/60 z-[300] flex items-center justify-center p-4" onClick={onClose}>
      <div className="bg-white w-full max-w-4xl rounded-2xl shadow-2xl flex flex-col max-h-[90vh]" onClick={(e) => e.stopPropagation()}>
        <div className="p-5 border-b flex justify-between items-center bg-slate-50 rounded-t-2xl">
          <h2 className="text-sm font-black uppercase text-slate-800 flex items-center gap-2">
            <FiClock /> Merge History
          </h2>
          <button onClick={onClose} className="w-8 h-8 rounded-full bg-white border flex items-center justify-center text-slate-400 hover:text-red-500">
            <FiX />
          </button>
        </div>
        <div className="overflow-y-auto p-5">
          {error && <p className="text-xs font-bold text-rose-600 mb-2">{error}</p>}
          {logs === null ? (
            <p className="text-xs text-slate-400 font-bold animate-pulse">Loading...</p>
          ) : logs.length === 0 ? (
            <p className="text-xs text-slate-400 font-bold">No merges yet.</p>
          ) : (
            <table className="w-full text-xs">
              <thead className="text-[9px] uppercase text-slate-400 text-left">
                <tr>
                  <th className="py-1">Date</th>
                  <th>Master</th>
                  <th>Merged items</th>
                  <th className="text-right">Final stock</th>
                  <th>By</th>
                  <th></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {logs.map((l) => (
                  <tr key={l._id} className={l.undone ? "opacity-50" : ""}>
                    <td className="py-2 whitespace-nowrap">{formatDate(l.createdAt)}</td>
                    <td className="font-bold uppercase">
                      {l.masterName} <span className="text-blue-600">({l.masterSku})</span>
                    </td>
                    <td className="text-slate-600">
                      {l.before
                        .filter((b) => b.sku !== l.masterSku)
                        .map((b) => `${b.sku} ${b.itemName} (${b.quantity})`)
                        .join(", ")}
                    </td>
                    <td className="text-right font-black">{l.finalStock}</td>
                    <td className="text-slate-500">{l.user}</td>
                    <td className="text-right">
                      {l.undone ? (
                        <span className="text-[10px] font-black uppercase text-slate-400">Undone{l.undoneBy ? ` by ${l.undoneBy}` : ""}</span>
                      ) : l.canUndo ? (
                        <button
                          onClick={() => undo(l)}
                          disabled={busyId === l._id}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-amber-500 text-white text-[10px] font-black uppercase hover:bg-amber-600 disabled:opacity-50"
                        >
                          <FiRotateCcw size={11} /> {busyId === l._id ? "..." : "Undo"}
                        </button>
                      ) : (
                        <span className="text-[10px] text-slate-400" title="A newer merge uses these items - undo that first">
                          Newer merge
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
}
