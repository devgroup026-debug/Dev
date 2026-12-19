"use client";
import { useEffect, useState } from "react";
import { FiX } from "react-icons/fi";
import type { UnitConversion } from "@/lib/unitConversion";

type Row = { sku: string; itemName: string; unit: string; suggestion: UnitConversion };

// Stock page -> "Fill Units from Names": items whose name already states a
// conversion ("... (1MTR=3.9 KG)") but don't have it as an order unit yet.
// Shows the list first; only the ticked items are saved.
export default function UnitsFromNamesModal({ onClose, onChanged }: { onClose: () => void; onChanged: () => void }) {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    fetch("/api/stock/units/suggest")
      .then(async (r) => {
        const data = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(data.error || "Could not load");
        setRows(data.rows || []);
        setPicked(new Set((data.rows || []).map((x: Row) => x.sku)));
      })
      .catch((e) => setError(e instanceof Error ? e.message : "Could not load"));
  }, []);

  const toggle = (sku: string) =>
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(sku)) next.delete(sku);
      else next.add(sku);
      return next;
    });

  const apply = async () => {
    if (picked.size === 0) return;
    if (!window.confirm(`Add the unit conversion from the name to ${picked.size} item(s)?`)) return;
    setBusy(true);
    setError("");
    try {
      const res = await fetch("/api/stock/units/suggest", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ skus: Array.from(picked) }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Save failed");
      onChanged();
      alert(`✅ Units added to ${data.updated} item(s)`);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Save failed");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-black/60 z-[300] flex items-center justify-center p-4" onClick={onClose}>
      <div className="bg-white w-full max-w-3xl rounded-2xl shadow-2xl flex flex-col max-h-[85vh]" onClick={(e) => e.stopPropagation()}>
        <div className="p-5 border-b flex justify-between items-start bg-teal-50 rounded-t-2xl">
          <div>
            <h2 className="text-sm font-black uppercase text-teal-900">Fill Units from Names</h2>
            <p className="text-[11px] font-bold text-slate-500 mt-1">
              Items whose name states a conversion, like &quot;(1MTR=3.9 KG)&quot;. Untick any that look wrong.
            </p>
          </div>
          <button onClick={onClose} className="w-8 h-8 rounded-full bg-white border flex items-center justify-center text-slate-400 hover:text-red-500">
            <FiX />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto">
          {rows === null && !error && <p className="p-5 text-xs font-bold text-slate-400">Loading...</p>}
          {rows && rows.length === 0 && <p className="p-5 text-xs font-bold text-slate-400">Nothing to fill - every such item already has its unit.</p>}
          {rows && rows.length > 0 && (
            <table className="w-full text-xs">
              <thead className="bg-slate-50 sticky top-0">
                <tr className="text-[10px] uppercase text-slate-400">
                  <th className="p-2 w-8">
                    <input
                      type="checkbox"
                      checked={picked.size === rows.length}
                      onChange={(e) => setPicked(e.target.checked ? new Set(rows.map((r) => r.sku)) : new Set())}
                    />
                  </th>
                  <th className="p-2 text-left">Item</th>
                  <th className="p-2 text-left">Stock unit</th>
                  <th className="p-2 text-left">Will add</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.sku} className="border-t hover:bg-slate-50 cursor-pointer" onClick={() => toggle(r.sku)}>
                    <td className="p-2 text-center">
                      <input type="checkbox" checked={picked.has(r.sku)} onChange={() => toggle(r.sku)} onClick={(e) => e.stopPropagation()} />
                    </td>
                    <td className="p-2 font-bold text-slate-700">
                      {r.itemName} <span className="text-blue-600">({r.sku})</span>
                    </td>
                    <td className="p-2 font-bold">{r.unit}</td>
                    <td className="p-2 font-black text-teal-700 whitespace-nowrap">
                      1 {r.suggestion.unit} = {r.suggestion.factor} {r.unit}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        <div className="p-4 border-t flex items-center justify-between gap-2">
          <p className="text-xs font-bold text-rose-600">{error}</p>
          <div className="flex gap-2">
            <button onClick={onClose} className="px-4 py-2 rounded-lg border text-xs font-black uppercase text-slate-500">
              Cancel
            </button>
            <button
              onClick={apply}
              disabled={busy || picked.size === 0}
              className="px-5 py-2 rounded-lg bg-teal-600 text-white text-xs font-black uppercase disabled:opacity-50"
            >
              {busy ? "Saving..." : `Add to ${picked.size} item(s)`}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
