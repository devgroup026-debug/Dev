"use client";
import { useEffect, useMemo, useState } from "react";
import { FiPlus, FiTrash2, FiSave, FiCheckCircle, FiAlertTriangle, FiClipboard } from "react-icons/fi";

// Add many items in one go. Each row is saved through the same POST
// /api/items the single form uses (same duplicate-name check, same opening
// stock + stock row), one after another so SKUs come out in sequence.
// Saved rows turn green and are locked; failed rows stay editable with the
// server's reason, so a partial batch can be fixed and re-saved.

type Row = {
  key: number;
  itemName: string;
  category: string;
  unit: string;
  currentStock: string;
  location: string;
  hsnSac: string;
  gstPercent: string;
  specification: string;
  savedSku?: string;
  error?: string;
};

let rowKey = 1;
const blankRow = (category = "", unit = ""): Row => ({
  key: rowKey++, itemName: "", category, unit, currentStock: "0", location: "", hsnSac: "", gstPercent: "0", specification: "",
});

const norm = (s: string) => s.trim().replace(/\s+/g, " ").toUpperCase();

export default function BulkItemForm({ onSuccess }: { onSuccess?: () => void }) {
  const [categories, setCategories] = useState<string[]>([]);
  const [units, setUnits] = useState<string[]>([]);
  const [rows, setRows] = useState<Row[]>(() => [blankRow(), blankRow(), blankRow()]);
  const [saving, setSaving] = useState(false);
  const [progress, setProgress] = useState("");

  useEffect(() => {
    Promise.all([fetch("/api/categories").then(r => r.json()), fetch("/api/units").then(r => r.json())])
      .then(([c, u]) => {
        setCategories(Array.isArray(c) ? c.map((x: { name: string }) => x.name) : []);
        setUnits(Array.isArray(u) ? u.map((x: { name: string }) => x.name) : []);
      })
      .catch(() => {});
  }, []);

  // Pasted / typed text -> the exact master name (case-insensitive), or "" if unknown.
  const matchName = (list: string[], v: string) => list.find(x => norm(x) === norm(v)) || "";

  const update = (key: number, patch: Partial<Row>) =>
    setRows(rs => rs.map(r => (r.key === key ? { ...r, ...patch, error: undefined } : r)));

  const lastDefaults = () => {
    const last = [...rows].reverse().find(r => !r.savedSku);
    return { category: last?.category || "", unit: last?.unit || "" };
  };
  const addRows = (n: number) => {
    const d = lastDefaults();
    setRows(rs => [...rs, ...Array.from({ length: n }, () => blankRow(d.category, d.unit))]);
  };

  // Paste from Excel into an Item Name cell: each line becomes a row, tab
  // separated columns fill Name, Category, Unit, Opening Stock, Location, HSN, GST%, Specification.
  const onNamePaste = (e: React.ClipboardEvent<HTMLInputElement>, key: number) => {
    const text = e.clipboardData.getData("text");
    if (!text.includes("\n") && !text.includes("\t")) return;
    e.preventDefault();
    const lines = text.replace(/\r/g, "").split("\n").filter(l => l.trim());
    const idx = rows.findIndex(r => r.key === key);
    const d = lastDefaults();
    const parsed: Row[] = lines.map(line => {
      const [name = "", cat = "", unit = "", qty = "", loc = "", hsn = "", gst = "", spec = ""] = line.split("\t").map(s => s.trim());
      return {
        ...blankRow(cat ? matchName(categories, cat) : d.category, unit ? matchName(units, unit) : d.unit),
        itemName: name,
        currentStock: qty && !isNaN(Number(qty)) ? String(Number(qty)) : "0",
        location: loc,
        hsnSac: hsn,
        specification: spec,
        gstPercent: gst && !isNaN(Number(gst.replace("%", ""))) ? String(Number(gst.replace("%", ""))) : "0",
        error: (cat && !matchName(categories, cat)) ? `Category "${cat}" is not in the list` :
               (unit && !matchName(units, unit)) ? `Unit "${unit}" is not in the list` : undefined,
      };
    });
    setRows(rs => {
      const before = rs.slice(0, idx);
      // Replace the pasted-into row and any empty rows right after it.
      let after = rs.slice(idx + 1);
      while (after.length && !after[0].itemName.trim() && !after[0].savedSku) after = after.slice(1);
      return [...before, ...parsed, ...after];
    });
  };

  const applyToAll = (field: "category" | "unit", value: string) => {
    if (!value) return;
    setRows(rs => rs.map(r => (r.savedSku ? r : { ...r, [field]: value })));
  };

  const pending = rows.filter(r => !r.savedSku && r.itemName.trim());
  const savedCount = rows.filter(r => r.savedSku).length;

  // Same name typed twice in this batch.
  const dupNames = useMemo(() => {
    const seen = new Map<string, number>();
    rows.forEach(r => { const n = norm(r.itemName); if (n) seen.set(n, (seen.get(n) || 0) + 1); });
    return new Set([...seen].filter(([, c]) => c > 1).map(([n]) => n));
  }, [rows]);

  const saveAll = async () => {
    // Validate everything first, so nothing is half-saved because of a typo further down.
    let bad = false;
    const checked = rows.map(r => {
      if (r.savedSku || !r.itemName.trim()) return r;
      let error: string | undefined;
      if (dupNames.has(norm(r.itemName))) error = "This name appears twice in the list";
      else if (!r.category) error = "Choose a category";
      else if (!r.unit) error = "Choose a unit";
      else if (isNaN(Number(r.currentStock)) || Number(r.currentStock) < 0) error = "Invalid opening stock";
      else if (isNaN(Number(r.gstPercent)) || Number(r.gstPercent) < 0 || Number(r.gstPercent) > 28) error = "GST % must be 0-28";
      if (error) bad = true;
      return { ...r, error };
    });
    setRows(checked);
    if (bad || !pending.length) return;

    setSaving(true);
    let username = "";
    try { username = JSON.parse(localStorage.getItem("oms_user") || "null")?.username || ""; } catch {}
    let ok = 0, fail = 0;
    const todo = checked.filter(r => !r.savedSku && r.itemName.trim());
    // GET /api/items returns the whole item list, so ask for the next SKU
    // once and count up locally; only re-ask if a SKU turns out to be taken.
    const fetchNext = async () => {
      const s = String((await (await fetch("/api/items")).json())?.nextSku || "");
      const n = parseInt(s.replace(/^S/i, ""), 10);
      return isNaN(n) ? null : n;
    };
    let nextNum: number | null = null;
    try { nextNum = await fetchNext(); } catch {}
    if (nextNum === null) {
      setSaving(false);
      setProgress("Could not get the next SKU, try again");
      return;
    }
    for (let i = 0; i < todo.length; i++) {
      const r = todo[i];
      setProgress(`Saving ${i + 1} / ${todo.length}...`);
      let result: { sku?: string; error?: string } = {};
      // Retry once with a fresh SKU if someone else took this one meanwhile.
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          if (attempt > 0) { const n = await fetchNext(); if (n !== null) nextNum = Math.max(nextNum!, n); }
          const next = `S${nextNum}`;
          const res = await fetch("/api/items", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              itemName: r.itemName.trim(),
              sku: next,
              category: r.category,
              unit: r.unit,
              currentStock: Number(r.currentStock) || 0,
              reQty: 0,
              location: r.location.trim(),
              hsnSac: r.hsnSac.trim(),
              gstPercent: Number(r.gstPercent) || 0,
              specification: r.specification.trim(),
              variantGroup: "",
              variantLabel: "",
              createdBy: username,
            }),
          });
          const body = await res.json().catch(() => ({}));
          if (res.ok) { result = { sku: body?.sku || next }; nextNum = nextNum! + 1; break; }
          result = { error: body?.error || `Error ${res.status}` };
          if (res.status !== 400) break; // 409 = name already exists, no retry
        } catch (e) {
          result = { error: "Network error: " + (e instanceof Error ? e.message : "") };
          break;
        }
      }
      if (result.sku) ok++; else fail++;
      setRows(rs => rs.map(x => (x.key === r.key ? { ...x, savedSku: result.sku, error: result.error } : x)));
    }
    setSaving(false);
    setProgress(fail ? `${ok} item(s) saved, ${fail} had a problem (see the red rows)` : `${ok} item(s) saved`);
    if (!fail && ok && onSuccess) setTimeout(() => onSuccess(), 1200);
  };

  const cell = "w-full px-2 py-2 bg-slate-50 border border-slate-200 rounded-lg outline-none font-bold text-xs text-slate-700 focus:border-blue-500 disabled:bg-emerald-50 disabled:text-emerald-800";

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3 text-[11px] font-bold text-slate-500 bg-blue-50 border border-blue-100 rounded-xl p-3">
        <FiClipboard className="text-blue-500 shrink-0" />
        <span>
          Copy from Excel and paste into the first <b>Item Name</b> cell. Column order: Name, Category, Unit, Opening Stock, Location, HSN, GST%, Specification.
          SKU is added automatically on save.
        </span>
      </div>

      <div className="flex flex-wrap items-center gap-2 text-[10px] font-black uppercase tracking-widest text-slate-400">
        Apply to all rows:
        <select disabled={saving} defaultValue="" onChange={e => { applyToAll("category", e.target.value); e.target.value = ""; }} className="px-2 py-1.5 border border-slate-200 rounded-lg text-xs normal-case tracking-normal text-slate-700">
          <option value="">Category...</option>
          {categories.map(c => <option key={c} value={c}>{c}</option>)}
        </select>
        <select disabled={saving} defaultValue="" onChange={e => { applyToAll("unit", e.target.value); e.target.value = ""; }} className="px-2 py-1.5 border border-slate-200 rounded-lg text-xs normal-case tracking-normal text-slate-700">
          <option value="">Unit...</option>
          {units.map(u => <option key={u} value={u}>{u}</option>)}
        </select>
      </div>

      <div className="overflow-x-auto border border-slate-200 rounded-xl">
        <table className="w-full text-left min-w-[1150px]">
          <thead className="bg-slate-100 text-[9px] font-black uppercase tracking-widest text-slate-500">
            <tr>
              <th className="p-2 w-8">#</th>
              <th className="p-2">Item Name *</th>
              <th className="p-2 w-40">Category *</th>
              <th className="p-2 w-28">Unit *</th>
              <th className="p-2 w-20">Opening</th>
              <th className="p-2 w-32">Location</th>
              <th className="p-2 w-24">HSN</th>
              <th className="p-2 w-16">GST%</th>
              <th className="p-2 w-56">Specification</th>
              <th className="p-2 w-20">SKU</th>
              <th className="p-2 w-8"></th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => {
              const locked = !!r.savedSku || saving;
              return (
                <tr key={r.key} className={`border-t border-slate-100 align-top ${r.savedSku ? "bg-emerald-50/60" : r.error ? "bg-red-50" : ""}`}>
                  <td className="p-2 text-[10px] font-black text-slate-400 pt-4">{i + 1}</td>
                  <td className="p-2">
                    <input className={cell} disabled={locked} value={r.itemName} placeholder="Product name"
                      onPaste={e => onNamePaste(e, r.key)}
                      onChange={e => update(r.key, { itemName: e.target.value })} />
                    {r.error && <div className="mt-1 text-[10px] font-bold text-red-600 flex items-center gap-1"><FiAlertTriangle size={10} /> {r.error}</div>}
                    {!r.error && !r.savedSku && dupNames.has(norm(r.itemName)) && <div className="mt-1 text-[10px] font-bold text-amber-600">This name appears twice in the list</div>}
                  </td>
                  <td className="p-2">
                    <select className={cell} disabled={locked} value={r.category} onChange={e => update(r.key, { category: e.target.value })}>
                      <option value="">Category</option>
                      {categories.map(c => <option key={c} value={c}>{c}</option>)}
                    </select>
                  </td>
                  <td className="p-2">
                    <select className={cell} disabled={locked} value={r.unit} onChange={e => update(r.key, { unit: e.target.value })}>
                      <option value="">Unit</option>
                      {units.map(u => <option key={u} value={u}>{u}</option>)}
                    </select>
                  </td>
                  <td className="p-2"><input type="number" min="0" className={cell} disabled={locked} value={r.currentStock} onChange={e => update(r.key, { currentStock: e.target.value })} /></td>
                  <td className="p-2"><input className={cell} disabled={locked} value={r.location} placeholder="Optional" onChange={e => update(r.key, { location: e.target.value })} /></td>
                  <td className="p-2"><input className={cell} disabled={locked} value={r.hsnSac} onChange={e => update(r.key, { hsnSac: e.target.value })} /></td>
                  <td className="p-2"><input type="number" min="0" max="28" step="0.1" className={cell} disabled={locked} value={r.gstPercent} onChange={e => update(r.key, { gstPercent: e.target.value })} /></td>
                  <td className="p-2"><textarea rows={1} className={`${cell} resize-y`} disabled={locked} value={r.specification} placeholder="Optional" onChange={e => update(r.key, { specification: e.target.value })} /></td>
                  <td className="p-2 pt-4 text-[11px] font-black text-blue-600">
                    {r.savedSku ? <span className="flex items-center gap-1 text-emerald-700"><FiCheckCircle size={11} />{r.savedSku}</span> : "auto"}
                  </td>
                  <td className="p-2 pt-3">
                    {!r.savedSku && (
                      <button type="button" disabled={saving} title="Remove row"
                        onClick={() => setRows(rs => (rs.length > 1 ? rs.filter(x => x.key !== r.key) : [blankRow()]))}
                        className="p-1.5 text-slate-400 hover:text-red-600 disabled:opacity-40">
                        <FiTrash2 size={14} />
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button type="button" disabled={saving} onClick={() => addRows(1)} className="flex items-center gap-1 px-3 py-2 text-[10px] font-black uppercase tracking-widest text-blue-600 border border-blue-200 rounded-xl hover:bg-blue-50 disabled:opacity-40">
          <FiPlus /> 1 Row
        </button>
        <button type="button" disabled={saving} onClick={() => addRows(5)} className="flex items-center gap-1 px-3 py-2 text-[10px] font-black uppercase tracking-widest text-blue-600 border border-blue-200 rounded-xl hover:bg-blue-50 disabled:opacity-40">
          <FiPlus /> 5 Rows
        </button>
        {savedCount > 0 && !saving && (
          <button type="button" onClick={() => setRows(rs => { const left = rs.filter(r => !r.savedSku); return left.length ? left : [blankRow()]; })}
            className="px-3 py-2 text-[10px] font-black uppercase tracking-widest text-slate-500 border border-slate-200 rounded-xl hover:bg-slate-50">
            Remove saved rows
          </button>
        )}
        {progress && <span className="text-[11px] font-bold text-slate-600">{progress}</span>}
      </div>

      <button type="button" onClick={saveAll} disabled={saving || !pending.length}
        className="w-full bg-[#0f172a] hover:bg-slate-800 text-white font-black py-5 rounded-2xl shadow-xl flex items-center justify-center gap-3 transition-all uppercase tracking-[0.2em] text-xs disabled:opacity-60">
        <FiSave size={18} /> {saving ? "Saving..." : `Save ${pending.length} Item${pending.length === 1 ? "" : "s"}`}
      </button>
    </div>
  );
}
