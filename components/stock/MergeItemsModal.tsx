"use client";
import { useMemo, useState } from "react";
import { FiGitMerge, FiX } from "react-icons/fi";

// Stock page -> tick 2+ items -> Merge. Picks the master name, the final
// stock (physical count), shows which names become linked names, then calls
// POST /api/stock/merge.

interface StockRow {
  _id: string;
  sku: string;
  itemName: string;
  unit: string;
  totalQty: number;
  reQty: number;
  aliases?: string[];
}

const keyOf = (s: string) => s.toLowerCase().replace(/\s+/g, " ").replace(/\s*-\s*/g, "-").trim();

export default function MergeItemsModal({
  items,
  onClose,
  onDone,
}: {
  items: StockRow[];
  onClose: () => void;
  onDone: (msg: string) => void;
}) {
  const [masterSku, setMasterSku] = useState(items[0]?.sku || "");
  const [useNewName, setUseNewName] = useState(false);
  const [newName, setNewName] = useState("");
  const total = items.reduce((s, i) => s + (Number(i.totalQty) || 0), 0);
  const [finalStock, setFinalStock] = useState(String(total));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const master = items.find((i) => i.sku === masterSku) || items[0];
  const masterName = useNewName && newName.trim() ? newName.trim().toUpperCase() : master?.itemName || "";
  const units = Array.from(new Set(items.map((i) => (i.unit || "").trim().toUpperCase())));

  // Every name in the group except the master's final name.
  const aliasPreview = useMemo(() => {
    const seen = new Set([keyOf(masterName)]);
    const out: string[] = [];
    const ordered = [master, ...items.filter((i) => i.sku !== master?.sku)];
    for (const i of ordered) {
      for (const n of [i?.itemName || "", ...(i?.aliases || [])]) {
        const k = keyOf(n);
        if (k && !seen.has(k)) {
          seen.add(k);
          out.push(n);
        }
      }
    }
    return out;
  }, [items, master, masterName]);

  const confirm = async () => {
    setError("");
    if (useNewName && !newName.trim()) return setError("Type the new master name");
    const fs = Number(finalStock);
    if (finalStock.trim() === "" || !Number.isFinite(fs) || fs < 0) return setError("Final stock must be 0 or more");
    if (
      !window.confirm(
        `Merge ${items.length} items into "${masterName}" (${master.sku})?\n\n` +
          `Final stock: ${fs} ${master.unit}\n` +
          `${items.length - 1} item(s) will be hidden and their orders moved to ${master.sku}.\n` +
          `Order item names stay as they are. You can undo this from Merge History.`,
      )
    )
      return;
    setBusy(true);
    try {
      const res = await fetch("/api/stock/merge", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          masterSku: master.sku,
          skus: items.map((i) => i.sku),
          newName: useNewName ? newName.trim().toUpperCase() : "",
          finalStock: fs,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Merge failed");
      onDone(`Merged into ${data.masterName} (${data.masterSku}). ${data.movedOrders} order(s) moved, ${data.aliases.length} linked name(s).`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Merge failed");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-black/60 z-[300] flex items-center justify-center p-4" onClick={onClose}>
      <div className="bg-white w-full max-w-3xl rounded-2xl shadow-2xl flex flex-col max-h-[90vh]" onClick={(e) => e.stopPropagation()}>
        <div className="p-5 border-b flex justify-between items-center bg-indigo-50 rounded-t-2xl">
          <h2 className="text-sm font-black uppercase text-indigo-900 flex items-center gap-2">
            <FiGitMerge /> Merge {items.length} Items
          </h2>
          <button onClick={onClose} className="w-8 h-8 rounded-full bg-white border flex items-center justify-center text-slate-400 hover:text-red-500">
            <FiX />
          </button>
        </div>

        <div className="overflow-y-auto p-5 space-y-5">
          {units.length > 1 && (
            <p className="text-xs font-bold text-rose-700 bg-rose-50 border border-rose-200 rounded-lg p-2">
              Units differ ({units.join(", ")}). Only items with the same unit can be merged - fix the unit first.
            </p>
          )}

          <div>
            <p className="text-[10px] font-black uppercase text-slate-400 mb-2">1. Master item (keeps its SKU)</p>
            <table className="w-full text-xs">
              <thead className="text-[9px] uppercase text-slate-400 text-left">
                <tr>
                  <th className="py-1 w-8"></th>
                  <th>SKU</th>
                  <th>Name</th>
                  <th className="text-right">Stock</th>
                  <th className="text-right">Required</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {items.map((i) => (
                  <tr key={i.sku} className={i.sku === masterSku ? "bg-indigo-50/60" : ""}>
                    <td className="py-2">
                      <input type="radio" name="master" checked={i.sku === masterSku} onChange={() => setMasterSku(i.sku)} />
                    </td>
                    <td className="font-bold text-blue-600">{i.sku}</td>
                    <td className="font-bold text-slate-800 uppercase">
                      {i.itemName}
                      {(i.aliases || []).length > 0 && (
                        <span className="block text-[10px] font-semibold text-slate-400 normal-case">Also: {(i.aliases || []).join(", ")}</span>
                      )}
                    </td>
                    <td className="text-right font-black">
                      {i.totalQty} <span className="text-[9px] text-slate-400">{i.unit}</span>
                    </td>
                    <td className="text-right text-slate-500">{i.reQty || 0}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <label className="mt-3 flex items-center gap-2 text-xs font-bold text-slate-600">
              <input type="checkbox" checked={useNewName} onChange={(e) => setUseNewName(e.target.checked)} />
              Give the master a new name
            </label>
            {useNewName && (
              <input
                autoFocus
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="New master name"
                className="mt-2 w-full border border-slate-200 rounded-lg px-3 py-2 text-sm uppercase focus:outline-none focus:border-indigo-500"
              />
            )}
          </div>

          <div>
            <p className="text-[10px] font-black uppercase text-slate-400 mb-2">2. Final stock</p>
            <div className="flex flex-wrap items-center gap-3 text-xs">
              <span className="font-bold text-slate-500">
                {items.map((i) => i.totalQty).join(" + ")} = <b className="text-slate-800">{total}</b>
              </span>
              <input
                type="number"
                min={0}
                value={finalStock}
                onChange={(e) => setFinalStock(e.target.value)}
                className="w-32 border border-slate-200 rounded-lg px-3 py-2 text-sm font-black text-right focus:outline-none focus:border-indigo-500"
              />
              <span className="text-[10px] text-slate-400">Change it if the physical count is different.</span>
            </div>
          </div>

          <div>
            <p className="text-[10px] font-black uppercase text-slate-400 mb-2">3. Result</p>
            <div className="border border-slate-200 rounded-xl p-3 text-xs space-y-1">
              <p>
                <b className="uppercase">{masterName}</b> <span className="text-blue-600 font-bold">({master?.sku})</span>
              </p>
              <p className="text-slate-500">
                Linked names: {aliasPreview.length ? aliasPreview.join(", ") : "-"}
              </p>
              <p className="text-slate-400 text-[10px]">
                Required qty, open Purchase Requests, on-the-way purchase orders, catalogue photos and GeM listings move to the master.
                Orders keep the item name they were placed with.
              </p>
            </div>
          </div>

          {error && <p className="text-xs font-bold text-rose-600">{error}</p>}
        </div>

        <div className="p-4 border-t flex justify-end gap-2">
          <button onClick={onClose} className="px-4 py-2 text-xs font-black uppercase text-slate-500">
            Cancel
          </button>
          <button
            onClick={confirm}
            disabled={busy || units.length > 1}
            className="px-5 py-2 rounded-xl bg-indigo-600 text-white text-xs font-black uppercase hover:bg-indigo-700 disabled:opacity-50"
          >
            {busy ? "Merging..." : "Confirm Merge"}
          </button>
        </div>
      </div>
    </div>
  );
}
