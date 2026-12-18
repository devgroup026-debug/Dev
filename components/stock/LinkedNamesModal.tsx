"use client";
import { useState } from "react";
import { FiLink, FiX } from "react-icons/fi";

// Stock page -> "Linked Names" on a master item: add / remove other names of
// the same physical item. Orders placed with a linked name use this item's stock.
export default function LinkedNamesModal({
  item,
  onClose,
  onChanged,
}: {
  item: { sku: string; itemName: string; aliases?: string[] };
  onClose: () => void;
  onChanged: () => void;
}) {
  const [aliases, setAliases] = useState<string[]>(item.aliases || []);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const send = async (body: Record<string, string>) => {
    setError("");
    setBusy(true);
    try {
      const res = await fetch("/api/stock/aliases", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sku: item.sku, ...body }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Save failed");
      setAliases(data.aliases || []);
      onChanged();
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : "Save failed");
      return false;
    } finally {
      setBusy(false);
    }
  };

  const add = async () => {
    const n = name.trim().toUpperCase();
    if (!n) return;
    if (await send({ add: n })) setName("");
  };

  return (
    <div className="fixed inset-0 bg-black/60 z-[300] flex items-center justify-center p-4" onClick={onClose}>
      <div className="bg-white w-full max-w-lg rounded-2xl shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="p-5 border-b flex justify-between items-start bg-indigo-50 rounded-t-2xl">
          <div>
            <h2 className="text-sm font-black uppercase text-indigo-900 flex items-center gap-2">
              <FiLink /> Linked Names
            </h2>
            <p className="text-xs font-bold text-slate-600 mt-1 uppercase">
              {item.itemName} <span className="text-blue-600">({item.sku})</span>
            </p>
          </div>
          <button onClick={onClose} className="w-8 h-8 rounded-full bg-white border flex items-center justify-center text-slate-400 hover:text-red-500">
            <FiX />
          </button>
        </div>
        <div className="p-5 space-y-3">
          {aliases.length === 0 ? (
            <p className="text-xs text-slate-400 font-bold">No linked names yet.</p>
          ) : (
            <div className="flex flex-wrap gap-1.5">
              {aliases.map((a) => (
                <span key={a} className="inline-flex items-center gap-1 bg-slate-100 rounded-full pl-3 pr-1 py-1 text-[11px] font-bold text-slate-700 uppercase">
                  {a}
                  <button
                    disabled={busy}
                    onClick={() => window.confirm(`Remove linked name "${a}"?`) && send({ remove: a })}
                    className="w-5 h-5 rounded-full hover:bg-rose-100 text-rose-500 flex items-center justify-center"
                    title="Remove"
                  >
                    <FiX size={11} />
                  </button>
                </span>
              ))}
            </div>
          )}
          <div className="flex gap-2">
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && add()}
              placeholder="Another name of this item"
              className="flex-1 border border-slate-200 rounded-lg px-3 py-2 text-sm uppercase focus:outline-none focus:border-indigo-500"
            />
            <button
              onClick={add}
              disabled={busy || !name.trim()}
              className="px-4 py-2 rounded-lg bg-indigo-600 text-white text-xs font-black uppercase disabled:opacity-50"
            >
              Add
            </button>
          </div>
          {error && <p className="text-xs font-bold text-rose-600">{error}</p>}
          <p className="text-[10px] text-slate-400">
            When an order is placed with a linked name, the order keeps that name and the stock comes from this item.
            A name can belong to only one item.
          </p>
        </div>
      </div>
    </div>
  );
}
