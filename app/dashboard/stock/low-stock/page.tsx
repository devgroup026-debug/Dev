"use client";
import * as XLSX from "xlsx";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { FiArrowDown, FiArrowLeft, FiArrowUp, FiDownload, FiRefreshCw, FiSearch, FiX } from "react-icons/fi";
import BlockGuard from "@/components/BlockGuard";
import { formatDate } from "@/lib/formatDate";

// Low Stock Report: every visible stock item with its status -
//   OUT OF STOCK : available qty is 0 or less
//   LOW STOCK    : available qty is at or below the "low limit", or less than
//                  the qty pending orders still need (Required Qty)
//   OK           : everything else
// "Order Placed" is qty ordered from vendors, not yet received.
// "Kami" = Required - Available - Order Placed: what still has to be ordered.

type StockRow = {
  _id: string;
  sku: string;
  itemName: string;
  category: string;
  location: string;
  unit: string;
  reQty: number;
  orderedQty?: number;
  totalQty: number;
  hidden?: boolean;
};

type Status = "OUT" | "LOW" | "OK";
type Row = StockRow & { status: Status; shortage: number; orderedQty: number };
type SortKey = "sku" | "itemName" | "category" | "totalQty" | "reQty" | "orderedQty" | "shortage" | "status";

const STATUS_LABEL: Record<Status, string> = { OUT: "Out of Stock", LOW: "Low Stock", OK: "OK" };
const STATUS_RANK: Record<Status, number> = { OUT: 0, LOW: 1, OK: 2 };
const STATUS_TONE: Record<Status, string> = {
  OUT: "bg-red-100 text-red-700 border-red-200",
  LOW: "bg-amber-100 text-amber-700 border-amber-200",
  OK: "bg-emerald-100 text-emerald-700 border-emerald-200",
};

export default function LowStockReportPage() {
  const [stock, setStock] = useState<StockRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const [search, setSearch] = useState("");
  const [category, setCategory] = useState("");
  const [statusFilter, setStatusFilter] = useState<"OUT_LOW" | "OUT" | "LOW" | "OK" | "ALL">("OUT_LOW");
  const [lowLimit, setLowLimit] = useState(5);
  const [onlyRequired, setOnlyRequired] = useState(false);
  const [sortKey, setSortKey] = useState<SortKey>("totalQty");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("asc");

  const load = async () => {
    setLoading(true);
    setError("");
    try {
      const res = await fetch("/api/stock?withOrdered=1");
      const data = await res.json();
      if (!res.ok || !Array.isArray(data)) throw new Error(data?.error || "Stock load nahi hua");
      setStock(data.filter((s: StockRow) => !s.hidden));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Stock load nahi hua");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  const rows: Row[] = useMemo(
    () =>
      stock.map((s) => {
        const qty = Number(s.totalQty) || 0;
        const req = Number(s.reQty) || 0;
        const status: Status = qty <= 0 ? "OUT" : qty <= lowLimit || qty < req ? "LOW" : "OK";
        const ordered = Number(s.orderedQty) || 0;
        return { ...s, totalQty: qty, reQty: req, orderedQty: ordered, status, shortage: Math.max(req - qty - ordered, 0) };
      }),
    [stock, lowLimit]
  );

  const categories = useMemo(() => {
    const m = new Map<string, number>();
    rows.forEach((r) => m.set(r.category, (m.get(r.category) || 0) + 1));
    return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [rows]);

  const itemNames = useMemo(
    () => rows.filter((r) => !category || r.category === category).map((r) => r.itemName).sort(),
    [rows, category]
  );

  // Filtered by search + category only, so the status cards show the counts for that scope.
  const scoped = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows.filter(
      (r) =>
        (!category || r.category === category) &&
        (!q || r.itemName.toLowerCase().includes(q) || r.sku.toLowerCase().includes(q) || r.category.toLowerCase().includes(q)) &&
        (!onlyRequired || r.reQty > 0)
    );
  }, [rows, search, category, onlyRequired]);

  const counts = useMemo(() => {
    const c = { OUT: 0, LOW: 0, OK: 0 };
    scoped.forEach((r) => c[r.status]++);
    return c;
  }, [scoped]);

  const visible = useMemo(() => {
    const list = scoped.filter((r) =>
      statusFilter === "ALL" ? true : statusFilter === "OUT_LOW" ? r.status !== "OK" : r.status === statusFilter
    );
    const dir = sortDir === "asc" ? 1 : -1;
    return [...list].sort((a, b) => {
      let d = 0;
      if (sortKey === "status") d = STATUS_RANK[a.status] - STATUS_RANK[b.status];
      else if (sortKey === "totalQty" || sortKey === "reQty" || sortKey === "orderedQty" || sortKey === "shortage") d = a[sortKey] - b[sortKey];
      else if (sortKey === "sku") d = (parseInt(a.sku.replace(/\D/g, ""), 10) || 0) - (parseInt(b.sku.replace(/\D/g, ""), 10) || 0);
      else d = a[sortKey].localeCompare(b[sortKey]);
      return d * dir || a.itemName.localeCompare(b.itemName);
    });
  }, [scoped, statusFilter, sortKey, sortDir]);

  const toggleSort = (k: SortKey) => {
    if (sortKey === k) setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    else {
      setSortKey(k);
      setSortDir("asc");
    }
  };

  const exportExcel = () => {
    const data = visible.map((r, i) => ({
      "#": i + 1,
      SKU: r.sku,
      "Item Name": r.itemName,
      Category: r.category,
      Location: r.location,
      "Available Qty": r.totalQty,
      "Required Qty": r.reQty,
      "Order Placed": r.orderedQty,
      Kami: r.shortage,
      Unit: r.unit,
      Status: STATUS_LABEL[r.status],
    }));
    const ws = XLSX.utils.json_to_sheet(data);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Low Stock");
    XLSX.writeFile(wb, `Low_Stock_Report_${formatDate(new Date())}.xlsx`);
  };

  const th = (k: SortKey, label: string, right?: boolean) => (
    <th className={`p-3 ${right ? "text-right" : "text-left"}`}>
      <button
        type="button"
        onClick={() => toggleSort(k)}
        className={`inline-flex items-center gap-1 uppercase tracking-widest hover:text-blue-300 ${sortKey === k ? "text-blue-300" : ""}`}
        title="Low se High / High se Low"
      >
        {label}
        <span className="flex flex-col leading-none">
          <FiArrowUp size={9} className={sortKey === k && sortDir === "asc" ? "opacity-100" : "opacity-30"} />
          <FiArrowDown size={9} className={sortKey === k && sortDir === "desc" ? "opacity-100" : "opacity-30"} />
        </span>
      </button>
    </th>
  );

  const card = (key: "OUT" | "LOW" | "OK", tone: string) => (
    <button
      type="button"
      onClick={() => setStatusFilter(statusFilter === key ? "OUT_LOW" : key)}
      className={`text-left rounded-2xl border p-4 transition-all ${tone} ${statusFilter === key ? "ring-4 ring-offset-1 ring-blue-200" : ""}`}
    >
      <div className="text-[10px] font-black uppercase tracking-widest opacity-80">{STATUS_LABEL[key]}</div>
      <div className="text-2xl font-black">{counts[key]}</div>
    </button>
  );

  const input =
    "w-full bg-slate-50 border border-slate-200 rounded-xl px-4 py-2.5 text-xs font-bold tracking-wider outline-none focus:bg-white focus:border-blue-500 transition-all";

  return (
    <BlockGuard
      permission="stock"
      fallback={
        <div className="flex flex-col items-center gap-2 m-4 p-4 border border-red-200 rounded-xl bg-red-50">
          <p className="text-red-500 font-bold uppercase">You have no Access for this Page.</p>
          <Link href="/dashboard" className="text-sm bg-slate-900 text-white px-4 mt-4 py-2 rounded-lg">
            Go to Dashboard
          </Link>
        </div>
      }
    >
      <div className="p-4 md:p-8 w-full min-h-screen bg-slate-50/50">
        <div className="mb-6 flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
          <div className="flex items-center gap-3">
            <Link href="/dashboard/stock" className="p-2 rounded-xl border border-slate-200 bg-white text-slate-500 hover:text-slate-900" title="Stock list">
              <FiArrowLeft />
            </Link>
            <div>
              <h1 className="text-2xl font-black text-slate-900 tracking-tight uppercase">Low Stock Report</h1>
              <p className="text-slate-500 text-[10px] font-black uppercase tracking-[0.2em]">Out of stock aur kam stock wale item</p>
            </div>
          </div>
          <div className="flex items-center gap-3">
            <button
              onClick={load}
              disabled={loading}
              className="flex items-center gap-2 bg-slate-900 text-white px-4 py-3 rounded-2xl font-black uppercase text-xs disabled:opacity-60"
            >
              <FiRefreshCw className={loading ? "animate-spin" : ""} /> Refresh
            </button>
            <button
              onClick={exportExcel}
              disabled={!visible.length}
              className="flex items-center gap-2 bg-emerald-600 text-white px-5 py-3 rounded-2xl font-black uppercase text-xs hover:bg-emerald-700 disabled:opacity-60"
            >
              <FiDownload /> Export Excel
            </button>
          </div>
        </div>

        {/* Filters */}
        <div className="mb-4 bg-white p-4 rounded-2xl border border-slate-200 shadow-sm grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
          <div className="md:col-span-4">
            <label className="text-[9px] font-black uppercase tracking-widest text-slate-400 ml-1">Item Name / SKU</label>
            <div className="relative">
              <FiSearch className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" size={14} />
              <input
                list="low-stock-items"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Type ya list me se chuno..."
                className={`${input} pl-9 pr-8`}
              />
              {search && (
                <button type="button" onClick={() => setSearch("")} className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700">
                  <FiX size={14} />
                </button>
              )}
              <datalist id="low-stock-items">
                {itemNames.map((n, i) => (
                  <option key={`${n}-${i}`} value={n} />
                ))}
              </datalist>
            </div>
          </div>
          <div className="md:col-span-3">
            <label className="text-[9px] font-black uppercase tracking-widest text-slate-400 ml-1">Category</label>
            <select value={category} onChange={(e) => setCategory(e.target.value)} className={input}>
              <option value="">Sab Category ({rows.length})</option>
              {categories.map(([c, n]) => (
                <option key={c} value={c}>
                  {c} ({n})
                </option>
              ))}
            </select>
          </div>
          <div className="md:col-span-2">
            <label className="text-[9px] font-black uppercase tracking-widest text-slate-400 ml-1">Status</label>
            <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value as typeof statusFilter)} className={input}>
              <option value="OUT_LOW">Out + Low</option>
              <option value="OUT">Out of Stock</option>
              <option value="LOW">Low Stock</option>
              <option value="OK">OK</option>
              <option value="ALL">Sab Item</option>
            </select>
          </div>
          <div className="md:col-span-1">
            <label className="text-[9px] font-black uppercase tracking-widest text-slate-400 ml-1" title="Itne ya isse kam stock ko Low maana jayega">
              Low Limit
            </label>
            <input
              type="number"
              min={0}
              value={lowLimit}
              onChange={(e) => setLowLimit(Math.max(0, Number(e.target.value) || 0))}
              className={input}
            />
          </div>
          <label className="md:col-span-2 flex items-center gap-2 text-[10px] font-black uppercase tracking-widest text-slate-500 pb-3 cursor-pointer">
            <input type="checkbox" checked={onlyRequired} onChange={(e) => setOnlyRequired(e.target.checked)} />
            Sirf jinka order pending hai
          </label>
        </div>

        <div className="mb-4 grid grid-cols-3 gap-3 max-w-xl">
          {card("OUT", "bg-red-50 border-red-200 text-red-700")}
          {card("LOW", "bg-amber-50 border-amber-200 text-amber-700")}
          {card("OK", "bg-emerald-50 border-emerald-200 text-emerald-700")}
        </div>

        <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm min-w-[900px]">
              <thead className="bg-[#0f172a] text-white text-[10px] font-black">
                <tr>
                  <th className="p-3 text-left w-12">#</th>
                  {th("sku", "SKU")}
                  {th("itemName", "Item Name")}
                  {th("category", "Category")}
                  <th className="p-3 text-left uppercase tracking-widest">Location</th>
                  {th("totalQty", "Available", true)}
                  {th("reQty", "Required", true)}
                  {th("orderedQty", "Order Placed", true)}
                  {th("shortage", "Kami", true)}
                  {th("status", "Status")}
                </tr>
              </thead>
              <tbody>
                {loading ? (
                  <tr>
                    <td colSpan={10} className="p-10 text-center text-xs font-black uppercase tracking-widest text-slate-400">Loading...</td>
                  </tr>
                ) : error ? (
                  <tr>
                    <td colSpan={10} className="p-10 text-center text-xs font-bold text-red-600">{error}</td>
                  </tr>
                ) : !visible.length ? (
                  <tr>
                    <td colSpan={10} className="p-10 text-center text-xs font-black uppercase tracking-widest text-slate-400">Koi item nahi mila</td>
                  </tr>
                ) : (
                  visible.map((r, i) => (
                    <tr key={r._id} className="border-t border-slate-100 hover:bg-slate-50">
                      <td className="p-3 text-[10px] font-black text-slate-400">{i + 1}</td>
                      <td className="p-3 text-xs font-bold text-blue-600">{r.sku}</td>
                      <td className="p-3 font-black text-slate-800 text-xs uppercase">{r.itemName}</td>
                      <td className="p-3">
                        <span className="px-2 py-1 rounded-full bg-slate-100 text-[9px] font-black uppercase text-slate-600">{r.category}</span>
                      </td>
                      <td className="p-3 text-xs text-slate-500">{r.location}</td>
                      <td className={`p-3 text-right font-black ${r.totalQty <= 0 ? "text-red-600" : "text-slate-800"}`}>
                        {r.totalQty} <span className="text-[9px] text-slate-400">{r.unit}</span>
                      </td>
                      <td className="p-3 text-right font-bold text-slate-600">{r.reQty}</td>
                      <td className={`p-3 text-right font-black ${r.orderedQty > 0 ? "text-blue-600" : "text-slate-300"}`}>{r.orderedQty}</td>
                      <td className={`p-3 text-right font-black ${r.shortage > 0 ? "text-red-600" : "text-slate-300"}`}>{r.shortage}</td>
                      <td className="p-3">
                        <span className={`px-2 py-1 rounded-full border text-[9px] font-black uppercase ${STATUS_TONE[r.status]}`}>{STATUS_LABEL[r.status]}</span>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
          {!loading && !error && (
            <div className="px-4 py-3 border-t border-slate-100 text-[10px] font-black uppercase tracking-widest text-slate-400">
              {visible.length} item dikh rahe hain
            </div>
          )}
        </div>
      </div>
    </BlockGuard>
  );
}
