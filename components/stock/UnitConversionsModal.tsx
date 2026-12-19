"use client";
import { useState } from "react";
import { FiPlus, FiTrash2, FiX } from "react-icons/fi";
import { guessMetalFromName, normUnit, unitFactors, type UnitConversion } from "@/lib/unitConversion";
import { DENSITIES, METAL_SHAPES, SHAPES } from "@/lib/metalConfig";

// Stock page -> "Units" on an item: the other units buyers order it in, each
// as "1 <unit> = x <stock unit>". Stock stays in the item's own unit; orders
// in these units are converted when stock moves. FT/MTR, GM/KG, ML/LTR are
// known already and don't need to be added.
export default function UnitConversionsModal({
  item,
  onClose,
  onChanged,
}: {
  item: { sku: string; itemName: string; unit: string; unitConversions?: UnitConversion[] };
  onClose: () => void;
  onChanged: () => void;
}) {
  const base = normUnit(item.unit);
  const [rows, setRows] = useState<{ unit: string; factor: string }[]>(
    (item.unitConversions || []).map((c) => ({ unit: c.unit, factor: String(c.factor) })),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  // Metal weight from size (KG <-> MTR). Pre-filled from the item name when it
  // reads like "M S FLAT 50X6 MM"; formulas from the Metal Calculator.
  const showMetal = base === "KG" || base === "MTR";
  const guess = showMetal ? guessMetalFromName(item.itemName) : null;
  const [metal, setMetal] = useState(guess?.metal || "Iron / Mild Steel");
  const [shape, setShape] = useState(guess?.shape || "Flat Bar");
  const [dims, setDims] = useState<Record<string, string>>(
    Object.fromEntries(Object.entries(guess?.vals || {}).map(([k, v]) => [k, String(v)])),
  );
  const shapeDef = SHAPES[shape];
  const metalShapes = (METAL_SHAPES[metal] || []).filter((s) => !SHAPES[s]?.fixedUnit);
  const dimVals = Object.fromEntries(Object.keys(shapeDef?.fields || {}).map((k) => [k, Number(dims[k]) * 0.001]));
  const dimsOk = !!shapeDef && Object.values(dimVals).every((v) => v > 0);
  const kgPerMtr = dimsOk ? shapeDef.area(dimVals) * (DENSITIES[metal] || 0) : 0;

  const useMetal = () => {
    if (!(kgPerMtr > 0)) return;
    // Stock in KG -> "1 MTR = x KG"; stock in MTR -> "1 KG = y MTR".
    const unit = base === "KG" ? "MTR" : "KG";
    const factor = base === "KG" ? Math.round(kgPerMtr * 1000) / 1000 : Math.round((1 / kgPerMtr) * 1e6) / 1e6;
    setRows((prev) => {
      const i = prev.findIndex((r) => normUnit(r.unit) === unit);
      if (i < 0) return [...prev, { unit, factor: String(factor) }];
      return prev.map((r, j) => (j === i ? { unit, factor: String(factor) } : r));
    });
  };

  const setRow = (i: number, patch: Partial<{ unit: string; factor: string }>) =>
    setRows((prev) => prev.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  // What the item can be ordered in once saved (own conversions + standard ones).
  const preview = unitFactors(
    base,
    rows.filter((r) => r.unit.trim() && Number(r.factor) > 0).map((r) => ({ unit: r.unit, factor: Number(r.factor) })),
  );

  const save = async () => {
    setError("");
    setBusy(true);
    try {
      const res = await fetch("/api/stock/units", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sku: item.sku,
          conversions: rows.filter((r) => r.unit.trim()).map((r) => ({ unit: r.unit, factor: Number(r.factor) })),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Save failed");
      onChanged();
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Save failed");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-black/60 z-[300] flex items-center justify-center p-4" onClick={onClose}>
      <div className="bg-white w-full max-w-lg rounded-2xl shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="p-5 border-b flex justify-between items-start bg-teal-50 rounded-t-2xl">
          <div>
            <h2 className="text-sm font-black uppercase text-teal-900">Order Units</h2>
            <p className="text-xs font-bold text-slate-600 mt-1 uppercase">
              {item.itemName} <span className="text-blue-600">({item.sku})</span>
            </p>
            <p className="text-[11px] font-bold text-slate-500 mt-1">
              Stock is kept in <span className="text-teal-700">{base || "?"}</span>
            </p>
          </div>
          <button onClick={onClose} className="w-8 h-8 rounded-full bg-white border flex items-center justify-center text-slate-400 hover:text-red-500">
            <FiX />
          </button>
        </div>

        <div className="p-5 space-y-3">
          {rows.length === 0 && <p className="text-xs text-slate-400 font-bold">No other units yet.</p>}
          {rows.map((r, i) => (
            <div key={i} className="flex items-center gap-2 text-sm font-bold text-slate-600">
              <span>1</span>
              <input
                value={r.unit}
                onChange={(e) => setRow(i, { unit: e.target.value.toUpperCase() })}
                placeholder="NOS"
                className="w-24 border border-slate-200 rounded-lg px-2 py-2 uppercase focus:outline-none focus:border-teal-500"
              />
              <span>=</span>
              <input
                type="number"
                step="any"
                min={0}
                value={r.factor}
                onChange={(e) => setRow(i, { factor: e.target.value })}
                placeholder="3"
                className="w-28 border border-slate-200 rounded-lg px-2 py-2 focus:outline-none focus:border-teal-500"
              />
              <span className="text-teal-700">{base}</span>
              <button
                onClick={() => setRows((prev) => prev.filter((_, j) => j !== i))}
                className="ml-auto w-8 h-8 rounded-lg hover:bg-rose-50 text-rose-500 flex items-center justify-center"
                title="Remove"
              >
                <FiTrash2 size={14} />
              </button>
            </div>
          ))}
          <button
            onClick={() => setRows((prev) => [...prev, { unit: "", factor: "" }])}
            className="flex items-center gap-1 text-xs font-black uppercase text-teal-700 hover:text-teal-900"
          >
            <FiPlus /> Add unit
          </button>

          {showMetal && (
            <div className="border border-orange-100 bg-orange-50/50 rounded-lg p-3 space-y-2">
              <p className="font-black uppercase text-[10px] text-orange-700">Metal weight from size (mm)</p>
              <div className="flex flex-wrap gap-2">
                <select
                  value={metal}
                  onChange={(e) => {
                    setMetal(e.target.value);
                    const list = METAL_SHAPES[e.target.value] || [];
                    if (!list.includes(shape)) setShape(list[0] || "Flat Bar");
                  }}
                  className="border border-slate-200 rounded-lg px-2 py-1.5 text-xs font-bold bg-white"
                >
                  {Object.keys(DENSITIES).map((m) => <option key={m} value={m}>{m}</option>)}
                </select>
                <select
                  value={shape}
                  onChange={(e) => setShape(e.target.value)}
                  className="border border-slate-200 rounded-lg px-2 py-1.5 text-xs font-bold bg-white"
                >
                  {metalShapes.map((s) => <option key={s} value={s}>{s}</option>)}
                </select>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {Object.entries(shapeDef?.fields || {}).map(([k, label]) => (
                  <label key={k} className="flex items-center gap-1 text-[11px] font-bold text-slate-500">
                    {label}
                    <input
                      type="number"
                      step="any"
                      min={0}
                      value={dims[k] || ""}
                      onChange={(e) => setDims((d) => ({ ...d, [k]: e.target.value }))}
                      className="w-20 border border-slate-200 rounded-lg px-2 py-1 text-xs bg-white"
                    />
                  </label>
                ))}
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-black text-orange-800">
                  {kgPerMtr > 0 ? `1 MTR = ${Math.round(kgPerMtr * 1000) / 1000} KG` : "Enter the size"}
                </span>
                <button
                  onClick={useMetal}
                  disabled={!(kgPerMtr > 0)}
                  className="px-3 py-1.5 rounded-lg bg-orange-600 text-white text-[10px] font-black uppercase disabled:opacity-40"
                >
                  Use this
                </button>
              </div>
              <p className="text-[10px] text-slate-400">Worked out from size - if the real weight is different, change the number above before saving.</p>
            </div>
          )}

          {preview.size > 1 && (
            <div className="bg-slate-50 rounded-lg p-3 text-[11px] text-slate-600">
              <p className="font-black uppercase text-[10px] text-slate-400 mb-1">Orders can be taken in</p>
              {Array.from(preview.entries())
                .filter(([u]) => u !== base)
                .map(([u, f]) => (
                  <span key={u} className="inline-block mr-3 font-bold">
                    1 {u} = {Number(f.toPrecision(6))} {base}
                  </span>
                ))}
            </div>
          )}

          {error && <p className="text-xs font-bold text-rose-600">{error}</p>}
          <p className="text-[10px] text-slate-400">
            Example: pipe kept in MTR, 1 pipe is 3 m → 1 NOS = 3 MTR. Flat kept in KG → 1 MTR = 2.355 KG.
            FT↔MTR, GM↔KG and ML↔LTR are worked out automatically. Orders already saved keep the conversion they were made with.
          </p>
        </div>

        <div className="p-4 border-t flex justify-end gap-2">
          <button onClick={onClose} className="px-4 py-2 rounded-lg border text-xs font-black uppercase text-slate-500">
            Cancel
          </button>
          <button
            onClick={save}
            disabled={busy}
            className="px-5 py-2 rounded-lg bg-teal-600 text-white text-xs font-black uppercase disabled:opacity-50"
          >
            {busy ? "Saving..." : "Save"}
          </button>
        </div>
      </div>
    </div>
  );
}
