"use client";
import { useEffect, useRef, useState } from "react";
import { FiClock, FiX } from "react-icons/fi";
import { formatDate } from "@/lib/formatDate";

interface HistoryRow {
  vendor: string;
  rate: number;
  qty: number;
  unit: string;
  stockRate?: number;
  stockUnit?: string;
  date: string;
  orderNumber: string;
}

// Loaded once per page visit and shared by every row's button.
const cache = new Map<string, HistoryRow[]>();

// Small clock icon: click -> popup with where this item was bought before
// (vendor, rate, qty, date). Render it only for users with the
// purchaseHistory permission - the API checks that too.
export default function PurchaseHistoryButton({ sku, itemName }: { sku?: string; itemName: string }) {
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<HistoryRow[] | null>(null);
  const [error, setError] = useState("");
  // Fixed on screen (the table scrolls, which would clip an absolute popup).
  const [pos, setPos] = useState<{ left: number; top?: number; bottom?: number }>({ left: 0 });
  const boxRef = useRef<HTMLDivElement | null>(null);
  const key = sku || `name:${itemName}`;

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    // Page/table scroll closes it; scrolling inside the popup list does not.
    const onScroll = (e: Event) => {
      if (boxRef.current && boxRef.current.contains(e.target as Node)) return;
      setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [open]);

  const toggle = (e: React.MouseEvent<HTMLButtonElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - 392));
    setPos(
      window.innerHeight - rect.bottom < 300
        ? { left, bottom: window.innerHeight - rect.top + 4 }
        : { left, top: rect.bottom + 4 }
    );
    const next = !open;
    setOpen(next);
    if (!next || cache.has(key)) {
      if (cache.has(key)) setRows(cache.get(key)!);
      return;
    }
    setError("");
    setRows(null);
    const q = sku ? `sku=${encodeURIComponent(sku)}` : `itemName=${encodeURIComponent(itemName)}`;
    fetch(`/api/purchase-history?${q}`)
      .then(async (r) => {
        const d = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(d.error || "Load failed");
        const list: HistoryRow[] = d.rows || [];
        cache.set(key, list);
        setRows(list);
      })
      .catch((e) => setError(e instanceof Error ? e.message : "Load failed"));
  };

  return (
    <div ref={boxRef} className="relative inline-flex">
      <button
        type="button"
        onClick={toggle}
        title="Past vendors and rates"
        className={`ml-1.5 p-0.5 rounded hover:bg-amber-100 ${open ? "text-amber-700 bg-amber-100" : "text-amber-500"}`}
      >
        <FiClock size={12} />
      </button>
      {open && (
        <div
          className="fixed z-[100] w-[380px] bg-white border border-slate-200 rounded-xl shadow-2xl"
          style={{ left: pos.left, top: pos.top, bottom: pos.bottom }}
        >
          <div className="flex items-center justify-between px-3 py-2 border-b border-slate-100 bg-amber-50 rounded-t-xl">
            <span className="text-[10px] font-black uppercase text-amber-800">Pichhli kharidi (Received Purchase)</span>
            <button type="button" onClick={() => setOpen(false)} className="text-slate-400 hover:text-slate-700">
              <FiX size={14} />
            </button>
          </div>
          {error ? (
            <p className="p-3 text-[11px] font-bold text-rose-600">{error}</p>
          ) : rows === null ? (
            <p className="p-3 text-[11px] font-bold text-slate-400">Loading...</p>
          ) : rows.length === 0 ? (
            <p className="p-3 text-[11px] font-bold text-slate-400">This item has never been received before</p>
          ) : (
            <div className="max-h-64 overflow-y-auto">
              <table className="w-full text-[11px]">
                <thead className="sticky top-0 bg-slate-50 text-[9px] font-black uppercase text-slate-400">
                  <tr>
                    <th className="py-1.5 px-2 text-left">Vendor</th>
                    <th className="py-1.5 px-2 text-right">Rate</th>
                    <th className="py-1.5 px-2 text-right">Qty</th>
                    <th className="py-1.5 px-2 text-right">Date</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {rows.map((r, i) => (
                    <tr key={i} className={i === 0 ? "bg-amber-50/50" : ""}>
                      <td className="py-1.5 px-2 font-bold text-slate-700 uppercase">{r.vendor || "—"}</td>
                      <td className="py-1.5 px-2 text-right font-black text-teal-700 whitespace-nowrap">
                        {r.rate ? `₹${r.rate.toLocaleString("en-IN", { maximumFractionDigits: 2 })}` : "—"}
                        {r.rate > 0 && r.stockRate !== undefined && (
                          <div className="text-[9px] text-slate-400">₹{r.stockRate}/{r.stockUnit}</div>
                        )}
                      </td>
                      <td className="py-1.5 px-2 text-right whitespace-nowrap">
                        {r.qty} <span className="text-[9px] text-slate-400">{r.unit}</span>
                      </td>
                      <td className="py-1.5 px-2 text-right text-slate-500 whitespace-nowrap">{formatDate(r.date)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
