"use client";
import * as XLSX from "xlsx";
import AddItemModal from "@/components/AddItemModal";
import BlockGuard from "@/components/BlockGuard";
import ItemReportModal from "@/components/ItemReportModal";
import Link from "next/link";
import { useState, useEffect, useMemo, type ReactNode } from "react";
import { FiMapPin, FiPackage, FiTrendingUp, FiSearch, FiEdit, FiDownload, FiArrowUp, FiArrowDown, FiEye, FiEyeOff, FiMenu, FiChevronDown, FiPlus, FiTrendingDown, FiLayers, FiClock, FiAlertTriangle, FiColumns } from "react-icons/fi";
import { formatDate } from "@/lib/formatDate";
import MergeItemsModal from "@/components/stock/MergeItemsModal";
import LinkedNamesModal from "@/components/stock/LinkedNamesModal";
import MergeHistoryModal from "@/components/stock/MergeHistoryModal";
import UnitConversionsModal from "@/components/stock/UnitConversionsModal";
import UnitsFromNamesModal from "@/components/stock/UnitsFromNamesModal";
import type { UnitConversion } from "@/lib/unitConversion";

const MENU_TONES = {
  emerald: "bg-emerald-100 text-emerald-600",
  teal: "bg-teal-100 text-teal-600",
  slate: "bg-slate-100 text-slate-600",
  violet: "bg-violet-100 text-violet-600",
  rose: "bg-rose-100 text-rose-600",
} as const;

// One row of the Actions menu on the Stock page.
function MenuItem({ icon, tone, label, hint, onClick, disabled }: {
  icon: ReactNode; tone: keyof typeof MENU_TONES; label: string; hint: string; onClick: () => void; disabled?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="w-full flex items-center gap-3 px-3 py-2.5 rounded-xl hover:bg-slate-50 text-left disabled:opacity-50 disabled:cursor-not-allowed"
    >
      <span className={`w-8 h-8 rounded-lg flex items-center justify-center ${MENU_TONES[tone]}`}>{icon}</span>
      <span>
        <span className="block text-xs font-black text-slate-800 uppercase">{label}</span>
        <span className="block text-[10px] font-semibold text-slate-400">{hint}</span>
      </span>
    </button>
  );
}

export default function StockPage() {
  const [stock, setStock] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState("");
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<any>(null);
  const [selectedSku, setSelectedSku] = useState<string | null>(null);
  const [reloading, setReloading] = useState(false);
  const [fixingNegative, setFixingNegative] = useState(false);
  const [checkingDuplicates, setCheckingDuplicates] = useState(false);
  const [fixingDuplicates, setFixingDuplicates] = useState(false);
  const [duplicateResults, setDuplicateResults] = useState<any>(null);
  const [loginUser, setLoginUser] = useState<string>("");
  const [userPermissions, setUserPermissions] = useState<any>(null);
  const [sortConfig, setSortConfig] = useState<{ key: string | null; direction: "asc" | "desc" }>({ key: null, direction: "asc" });
  const [displayLimit, setDisplayLimit] = useState(50);
  // Merge items (boss only): ticked SKUs, the merge popup, linked names, history.
  const [selectedSkus, setSelectedSkus] = useState<string[]>([]);
  const [mergeOpen, setMergeOpen] = useState(false);
  const [linkItem, setLinkItem] = useState<{ sku: string; itemName: string; aliases?: string[] } | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  // Order units popup (other units an item is ordered in).
  const [fillUnitsOpen, setFillUnitsOpen] = useState(false);
  const [unitItem, setUnitItem] = useState<{ sku: string; itemName: string; unit: string; unitConversions?: UnitConversion[] } | null>(null);
  const [visibleColumns, setVisibleColumns] = useState({
    hide: true,
    sku: true,
    itemName: true,
    category: true,
    location: true,
    latestRate: true,
    reQty: true,
    totalQty: true,
    lastRate: true,
    total: true,
  });
  // Which header dropdown is open: the Actions menu or the Columns picker.
  const [openMenu, setOpenMenu] = useState<"actions" | "columns" | null>(null);
  useEffect(() => {
    if (!openMenu) return;
    const close = (e: MouseEvent) => {
      if (!(e.target as HTMLElement).closest(`[data-menu="${openMenu}"]`)) setOpenMenu(null);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpenMenu(null); };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("mousedown", close); document.removeEventListener("keydown", onKey); };
  }, [openMenu]);

  useEffect(() => {
    const session = localStorage.getItem("oms_user");
    const userData = session ? JSON.parse(session) : null;
    setLoginUser(userData?.username || "Unknown User");
    setUserPermissions(userData?.permissions || {});
  }, []);

  const fetchStock = async () => {
    try {
      setReloading(true);
      const res = await fetch("/api/stock");
      const data = await res.json();
      setStock(Array.isArray(data) ? data : []);
    } catch (err) {
      console.error("Failed to load stock");
    } finally {
      setLoading(false);
      setReloading(false);
    }
  };

  useEffect(() => { fetchStock(); }, []);

  const handleFixNegative = async () => {
    if (!window.confirm("This will reset ALL negative stock quantities to 0.\nAre you sure?")) return;
    try {
      setFixingNegative(true);
      const res = await fetch("/api/stock/fix-negative", { method: "POST" });
      const data = await res.json();
      if (res.ok) {
        alert(`✅ Done! ${data.message}`);
        fetchStock();
      } else {
        alert(`❌ Error: ${data.error}`);
      }
    } catch (err) {
      alert("Failed to fix negative stock.");
    } finally {
      setFixingNegative(false);
    }
  };

  const handleCheckDuplicates = async () => {
    try {
      setCheckingDuplicates(true);
      const res = await fetch("/api/stock/check-duplicates");
      const data = await res.json();
      if (res.ok) {
        setDuplicateResults(data);
      } else {
        alert(`❌ Error: ${data.error}`);
      }
    } catch (err) {
      alert("Failed to scan for duplicates.");
    } finally {
      setCheckingDuplicates(false);
    }
  };

  const handleFixDuplicates = async () => {
    if (!window.confirm(`This will remove ALL duplicate history entries and restore wrongly deducted stock.\nAre you sure?`)) return;
    try {
      setFixingDuplicates(true);
      const res = await fetch("/api/stock/check-duplicates", { method: "POST" });
      const data = await res.json();
      if (res.ok) {
        alert(`✅ Done!\n${data.message}`);
        setDuplicateResults(null);
        fetchStock();
      } else {
        alert(`❌ Error: ${data.error}`);
      }
    } catch (err) {
      alert("Failed to fix duplicates.");
    } finally {
      setFixingDuplicates(false);
    }
  };

  const handleEdit = (item: any) => {
    setEditingItem(item);
    setIsModalOpen(true);
  };

  const handleAddNew = () => {
    setEditingItem(null);
    setIsModalOpen(true);
  };

  const handleSort = (key: string) => {
    setSortConfig(prev => ({
      key,
      direction: prev.key === key && prev.direction === "asc" ? "desc" : "asc",
    }));
  };

  const getSortIcon = (col: string) => {
    if (sortConfig.key !== col)
      return <FiArrowDown size={9} className="inline ml-1 opacity-25 group-hover:opacity-60 transition-opacity" />;
    return sortConfig.direction === "asc"
      ? <FiArrowUp size={9} className="inline ml-1 text-blue-400" />
      : <FiArrowDown size={9} className="inline ml-1 text-blue-400" />;
  };

  const [nameSearch, setNameSearch] = useState("");
  const [categorySearch, setCategorySearch] = useState("");
  const [skuSearch, setSkuSearch] = useState("");

  // Filter logic for search
  const filteredStock = useMemo(() => {
    const q = nameSearch.toLowerCase();
    return stock.filter(item => {
      // Items merged into a master are not shown; the master carries their names.
      if (item.mergedInto) return false;
      const matchesName = (item.itemName || "").toLowerCase().includes(q) ||
        (item.aliases || []).some((a: string) => a.toLowerCase().includes(q));
      const matchesCategory = (item.category || "").toLowerCase().includes(categorySearch.toLowerCase());
      const matchesSku = (item.sku || "").toLowerCase().includes(skuSearch.toLowerCase());
      return matchesName && matchesCategory && matchesSku;
    });
  }, [stock, nameSearch, categorySearch, skuSearch]);

  // Sort logic — applied on top of filtered results
  const sortedStock = useMemo(() => {
    if (!sortConfig.key) return filteredStock;
    return [...filteredStock].sort((a, b) => {
      const key = sortConfig.key!;
      let aVal: any;
      let bVal: any;

      if (key === "rate") {
        aVal = parseFloat(String(a.rateDisplay || a.rate || 0).replace(/[^0-9.-]+/g, "")) || 0;
        bVal = parseFloat(String(b.rateDisplay || b.rate || 0).replace(/[^0-9.-]+/g, "")) || 0;
      } else if (key === "total") {
        const aRate = parseFloat(String(a.rateDisplay || a.rate || 0).replace(/[^0-9.-]+/g, "")) || 0;
        const bRate = parseFloat(String(b.rateDisplay || b.rate || 0).replace(/[^0-9.-]+/g, "")) || 0;
        aVal = (a.totalQty || 0) * aRate;
        bVal = (b.totalQty || 0) * bRate;
      } else {
        aVal = a[key];
        bVal = b[key];
      }

      if (typeof aVal === "number" && typeof bVal === "number") {
        return sortConfig.direction === "asc" ? aVal - bVal : bVal - aVal;
      }
      const aStr = String(aVal ?? "").toLowerCase();
      const bStr = String(bVal ?? "").toLowerCase();
      if (aStr < bStr) return sortConfig.direction === "asc" ? -1 : 1;
      if (aStr > bStr) return sortConfig.direction === "asc" ? 1 : -1;
      return 0;
    });
  }, [filteredStock, sortConfig]);

  // Reset display limit when search queries change
  useEffect(() => {
    setDisplayLimit(50);
  }, [nameSearch, categorySearch, skuSearch]);

  const visibleStock = useMemo(() => {
    return sortedStock.slice(0, displayLimit);
  }, [sortedStock, displayLimit]);

  const downloadExcel = () => {
    // Prepare the data for Excel
    const excelData = filteredStock.map((item) => ({
      SKU: item.sku,
      "Item Name": item.itemName,
      "Linked Names": (item.aliases || []).join(", "),
      Specification: item.specification || "",
      Category: item.category,
      Location: item.location,
      "Required Qty": item.reQty || 0,
      "Available Qty": item.totalQty,
      Unit: item.unit,
      "Other Units": (item.unitConversions || []).map((c: UnitConversion) => `1 ${c.unit} = ${c.factor} ${item.unit}`).join(", "),
      "Last Rate": item.rateDisplay,
    }));

    // Create worksheet and workbook
    const worksheet = XLSX.utils.json_to_sheet(excelData);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, "Stock Report");

    // Download the file
    XLSX.writeFile(workbook, `Stock_Report_${formatDate(new Date())}.xlsx`);
  };

  const isSuperAdmin = ["chintan", "hitesh"].includes(loginUser?.toLowerCase()) || userPermissions?.boss === true;
  const showRate = isSuperAdmin || userPermissions?.stockLastRate !== true;
  const showAddNewItem = isSuperAdmin || userPermissions?.addNewItem === true;
  const showHideColumn = isSuperAdmin || userPermissions?.hideStockItem === true;
  // Merge items, Linked Names, Merge History/Undo: boss, or the "stockMerge" permission (Settings).
  const canMerge = isSuperAdmin || userPermissions?.stockMerge === true;
  // Order units (1 NOS = 3 MTR...): boss, or the "stockUnits" permission (Settings).
  const canEditUnits = isSuperAdmin || userPermissions?.stockUnits === true;

  const columnOptions: { key: keyof typeof visibleColumns; label: string }[] = [
    ...(showHideColumn ? [{ key: "hide" as const, label: "Hide Button" }] : []),
    { key: "sku", label: "SKU" },
    { key: "itemName", label: "Item Name" },
    { key: "category", label: "Category" },
    { key: "location", label: "Location" },
    { key: "latestRate", label: "Latest Rate" },
    { key: "reQty", label: "Required Qty" },
    { key: "totalQty", label: "Available Qty" },
    ...(showRate ? [{ key: "lastRate" as const, label: "Last Rate" }, { key: "total" as const, label: "Total" }] : []),
  ];

  const activeColumnsCount = useMemo(() => {
    let count = canMerge ? 1 : 0; // merge tick column
    if (showHideColumn && visibleColumns.hide) count++;
    if (visibleColumns.sku) count++;
    if (visibleColumns.itemName) count++;
    if (visibleColumns.category) count++;
    if (visibleColumns.location) count++;
    if (visibleColumns.latestRate) count++;
    if (visibleColumns.reQty) count++;
    if (visibleColumns.totalQty) count++;
    if (showRate && visibleColumns.lastRate) count++;
    if (showRate && visibleColumns.total) count++;
    if (showAddNewItem) count++; // Edit column
    return count;
  }, [visibleColumns, showRate, showHideColumn, showAddNewItem, isSuperAdmin, canMerge]);

  const leftSummaryColspan = useMemo(() => {
    let count = canMerge ? 1 : 0;
    if (showHideColumn && visibleColumns.hide) count++;
    if (visibleColumns.sku) count++;
    if (visibleColumns.itemName) count++;
    if (visibleColumns.category) count++;
    if (visibleColumns.location) count++;
    if (visibleColumns.latestRate) count++;
    return count;
  }, [visibleColumns, showHideColumn, isSuperAdmin, canMerge]);

  const selectedItems = useMemo(
    () => stock.filter((i) => selectedSkus.includes(i.sku) && !i.mergedInto),
    [stock, selectedSkus]
  );
  const toggleSelect = (sku: string) =>
    setSelectedSkus((prev) => (prev.includes(sku) ? prev.filter((s) => s !== sku) : [...prev, sku]));

  return (
    <BlockGuard
      permission="stock"
      fallback={
        <div className="flex flex-col items-center gap-2 m-4 p-4 border border-red-200 rounded-xl bg-red-50">
          <p className="text-red-500 font-bold uppercase">You have no Access for this Page.</p>
          <Link
            href="/dashboard"
            className="text-sm bg-slate-900 text-white px-4 mt-4 py-2 rounded-lg hover:bg-slate-800 transition-all"
          >
            Go to Dashboard
          </Link>
        </div>
      }
    >
      {/* Full width instead of max-w-7xl - this table has enough columns
          (SKU/Item Name/Category/Location/rates/quantities) that capping the
          page at 1280px was leaving real screen space unused on either side
          while the table itself still had to horizontally scroll inside its
          own box to fit them all. */}
      <div className="p-4 md:p-8 w-full min-h-screen bg-slate-50/50">
        {/* Page Header: title on the left; Add New Item + one Actions menu on the right. */}
        <div className="mb-6 flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 rounded-2xl bg-blue-600 text-white flex items-center justify-center shadow-lg shadow-blue-200">
              <FiPackage size={20} />
            </div>
            <div>
              <h1 className="text-2xl font-black text-slate-900 tracking-tight uppercase leading-none">Inventory Master List</h1>
              <p className="text-slate-500 text-[10px] font-black uppercase tracking-[0.2em] mt-1">Warehouse Live Stock Balance</p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <div className="relative" data-menu="actions">
              <button
                type="button"
                onClick={() => setOpenMenu((m) => (m === "actions" ? null : "actions"))}
                className={`flex items-center gap-2 px-4 py-2.5 rounded-xl border font-black uppercase text-xs transition-all shadow-sm ${openMenu === "actions" ? "bg-slate-900 text-white border-slate-900" : "bg-white text-slate-700 border-slate-200 hover:bg-slate-50"}`}
              >
                <FiMenu size={15} />
                Actions
                <FiChevronDown size={14} className={`transition-transform ${openMenu === "actions" ? "rotate-180" : ""}`} />
              </button>
              {openMenu === "actions" && (
                <div className="absolute right-0 mt-2 w-72 bg-white border border-slate-200 rounded-2xl shadow-2xl z-50 p-1.5">
                  <Link
                    href="/dashboard/stock/low-stock"
                    onClick={() => setOpenMenu(null)}
                    className="flex items-center gap-3 px-3 py-2.5 rounded-xl hover:bg-amber-50 group"
                  >
                    <span className="w-8 h-8 rounded-lg bg-amber-100 text-amber-600 flex items-center justify-center"><FiTrendingDown size={15} /></span>
                    <span>
                      <span className="block text-xs font-black text-slate-800 uppercase">Low Stock Report</span>
                      <span className="block text-[10px] font-semibold text-slate-400">Items below their minimum qty</span>
                    </span>
                  </Link>
                  <MenuItem
                    icon={<FiDownload size={15} />}
                    tone="emerald"
                    label="Export Excel"
                    hint="Download the filtered list"
                    onClick={() => { setOpenMenu(null); downloadExcel(); }}
                  />
                  {canEditUnits && (
                    <MenuItem
                      icon={<FiLayers size={15} />}
                      tone="teal"
                      label="Fill Units from Names"
                      hint="Read 1 NOS = 3 MTR from item names"
                      onClick={() => { setOpenMenu(null); setFillUnitsOpen(true); }}
                    />
                  )}
                  {canMerge && (
                    <MenuItem
                      icon={<FiClock size={15} />}
                      tone="slate"
                      label="Merge History"
                      hint="See or undo past merges"
                      onClick={() => { setOpenMenu(null); setHistoryOpen(true); }}
                    />
                  )}
                  {isSuperAdmin && (
                    <>
                      <div className="my-1.5 border-t border-slate-100" />
                      <p className="px-3 pt-1 pb-1 text-[9px] font-black uppercase tracking-widest text-slate-400">Admin Tools</p>
                      <MenuItem
                        icon={<FiSearch size={15} />}
                        tone="violet"
                        label={checkingDuplicates ? "Scanning..." : "Check Duplicates"}
                        hint="Find items listed twice"
                        disabled={checkingDuplicates}
                        onClick={() => { setOpenMenu(null); handleCheckDuplicates(); }}
                      />
                      <MenuItem
                        icon={<FiAlertTriangle size={15} />}
                        tone="rose"
                        label={fixingNegative ? "Fixing..." : "Fix Negative Stock"}
                        hint="Set minus stock back to 0"
                        disabled={fixingNegative}
                        onClick={() => { setOpenMenu(null); handleFixNegative(); }}
                      />
                    </>
                  )}
                </div>
              )}
            </div>

            {showAddNewItem && (
              <button
                onClick={() => setIsModalOpen(true)}
                className="flex items-center gap-2 bg-blue-600 text-white px-5 py-2.5 rounded-xl font-black uppercase text-xs hover:bg-blue-700 active:scale-95 transition-all shadow-lg shadow-blue-200"
              >
                <FiPlus size={15} />
                Add New Item
              </button>
            )}
          </div>
        </div>
        <div className="mb-4 bg-white p-3 rounded-2xl border border-slate-200 shadow-sm flex flex-col md:flex-row items-center justify-between gap-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 w-full flex-1">

            {/* SKU Input Search */}
            <div className="relative">
              <FiSearch size={14} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
              <input
                type="text"
                placeholder="SEARCH SKU..."
                value={skuSearch}
                onChange={(e) => setSkuSearch(e.target.value)}
                className="w-full bg-slate-50 border border-slate-200 rounded-xl pl-9 pr-4 py-2.5 text-xs font-bold uppercase tracking-wider outline-none focus:bg-white focus:border-blue-500 transition-all placeholder:text-slate-400"
              />
            </div>

            {/* Item Name Input Search */}
            <div className="relative">
              <FiSearch size={14} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
              <input
                type="text"
                placeholder="SEARCH ITEM NAME..."
                value={nameSearch}
                onChange={(e) => setNameSearch(e.target.value)}
                className="w-full bg-slate-50 border border-slate-200 rounded-xl pl-9 pr-4 py-2.5 text-xs font-bold uppercase tracking-wider outline-none focus:bg-white focus:border-blue-500 transition-all placeholder:text-slate-400"
              />
            </div>

            {/* Category Input Search */}
            <div className="relative">
              <FiSearch size={14} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
              <input
                type="text"
                placeholder="SEARCH CATEGORY..."
                value={categorySearch}
                onChange={(e) => setCategorySearch(e.target.value)}
                className="w-full bg-slate-50 border border-slate-200 rounded-xl pl-9 pr-4 py-2.5 text-xs font-bold uppercase tracking-wider outline-none focus:bg-white focus:border-blue-500 transition-all placeholder:text-slate-400"
              />
            </div>

          </div>

          {/* Right Status Block & Live Reload Button */}
          <div className="flex items-center gap-3 w-full md:w-auto justify-end border-t md:border-t-0 pt-3 md:pt-0 border-slate-100">

            {/* Live Count Badge */}
            <div className="bg-slate-50 px-4 py-2 rounded-xl border border-slate-200 flex flex-col items-center min-w-[90px]">
              <span className="text-[8px] font-black text-slate-400 uppercase tracking-wider block">MATCHED</span>
              <span className="text-sm font-black text-blue-600 leading-none mt-0.5">{filteredStock.length}</span>
            </div>

            {/* Reset Filters button */}
            {(skuSearch || nameSearch || categorySearch) && (
              <button
                onClick={() => {
                  setSkuSearch("");
                  setNameSearch("");
                  setCategorySearch("");
                }}
                type="button"
                title="Reset Filters"
                className="bg-rose-600 hover:bg-rose-700 text-white font-black text-[10px] uppercase tracking-wider px-4 py-3 rounded-xl transition-all active:scale-95 shadow-md shadow-rose-100 flex items-center justify-center whitespace-nowrap"
              >
                Reset Filters
              </button>
            )}

            {/* Show / hide table columns (was the big "Toggle Columns" row). */}
            <div className="relative" data-menu="columns">
              <button
                type="button"
                onClick={() => setOpenMenu((m) => (m === "columns" ? null : "columns"))}
                title="Show / hide columns"
                className={`flex items-center gap-2 px-3.5 py-3 rounded-xl border text-[10px] font-black uppercase tracking-wider transition-all ${openMenu === "columns" ? "bg-slate-900 text-white border-slate-900" : "bg-white text-slate-600 border-slate-200 hover:bg-slate-50"}`}
              >
                <FiColumns size={14} />
                Columns
              </button>
              {openMenu === "columns" && (
                <div className="absolute right-0 mt-2 w-56 bg-white border border-slate-200 rounded-2xl shadow-2xl z-50 p-2">
                  {columnOptions.map((c) => (
                    <label key={c.key} className="flex items-center gap-2.5 px-2.5 py-2 rounded-lg hover:bg-slate-50 cursor-pointer select-none text-[11px] font-black uppercase text-slate-600">
                      <input
                        type="checkbox"
                        checked={visibleColumns[c.key]}
                        onChange={(e) => setVisibleColumns({ ...visibleColumns, [c.key]: e.target.checked })}
                        className="rounded border-slate-300 text-blue-600 w-4 h-4"
                      />
                      {c.label}
                    </label>
                  ))}
                </div>
              )}
            </div>
            {/* 🔄 Dynamic Reload Button (Wired up to fetchStock without reloading page) */}
            <button
              onClick={fetchStock}
              disabled={reloading}
              type="button"
              title="Refresh Live Stock Data"
              className="bg-slate-900 p-3 rounded-xl text-white hover:bg-slate-800 transition-all active:scale-95 disabled:opacity-50 flex items-center justify-center shadow-md shadow-slate-200"
            >
              <svg
                className={`w-4 h-4 ${reloading ? 'animate-spin text-blue-400' : 'text-white'}`}
                fill="none"
                stroke="currentColor"
                strokeWidth="3"
                viewBox="0 0 24 24"
              >
                <path strokeLinecap="round" strokeLinejoin="round" d="M16.023 9.348h4.992v-.001M2.985 19.644v-4.992m0 0h4.992m-4.993 0l3.181 3.183a8.25 8.25 0 0013.803-3.7M4.031 9.865a8.25 8.25 0 0113.803-3.7l3.181 3.182m0-4.991v4.99" />
              </svg>
            </button>

          </div>
        </div>

        {canMerge && selectedSkus.length > 0 && (
          <div className="mb-4 bg-indigo-50 border border-indigo-200 rounded-2xl px-4 py-3 flex flex-wrap items-center gap-3">
            <span className="text-xs font-black uppercase text-indigo-900">{selectedItems.length} item(s) selected</span>
            <span className="text-[11px] font-bold text-indigo-700 truncate max-w-[60%]">{selectedItems.map((i) => i.sku).join(", ")}</span>
            <div className="ml-auto flex gap-2">
              <button
                onClick={() => setSelectedSkus([])}
                className="px-3 py-2 text-[10px] font-black uppercase text-slate-500 hover:text-slate-800"
              >
                Clear
              </button>
              <button
                onClick={() => setMergeOpen(true)}
                disabled={selectedItems.length < 2}
                title={selectedItems.length < 2 ? "Select at least 2 items" : "Merge the selected items into one"}
                className="px-4 py-2 rounded-xl bg-indigo-600 text-white text-[10px] font-black uppercase hover:bg-indigo-700 disabled:opacity-50"
              >
                Merge ({selectedItems.length})
              </button>
            </div>
          </div>
        )}

        <div className="bg-white rounded-2xl border border-slate-200 shadow-lg overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead className="bg-slate-900 text-white">
                <tr>
                  {canMerge && (
                    <th className="py-3.5 px-3 text-[10px] font-black uppercase tracking-widest border-r border-slate-800 text-center select-none" title="Tick items to merge">
                      Merge
                    </th>
                  )}
                  {showHideColumn && visibleColumns.hide && (
                    <th className="py-3.5 px-4 text-[10px] font-black uppercase tracking-widest border-r border-slate-800 text-center select-none whitespace-nowrap">
                      Hide
                    </th>
                  )}
                  {visibleColumns.sku && (
                    <th onClick={() => handleSort("sku")} className="py-3.5 px-6 text-[10px] font-black uppercase tracking-widest border-r border-slate-800 cursor-pointer select-none hover:bg-slate-800 transition-colors group whitespace-nowrap">
                      <span className="inline-flex items-center gap-1">SKU{getSortIcon("sku")}</span>
                    </th>
                  )}
                  {visibleColumns.itemName && (
                    <th onClick={() => handleSort("itemName")} className="py-3.5 px-6 text-[10px] font-black uppercase tracking-widest border-r border-slate-800 cursor-pointer select-none hover:bg-slate-800 transition-colors group whitespace-nowrap">
                      <span className="inline-flex items-center gap-1">Item Name{getSortIcon("itemName")}</span>
                    </th>
                  )}
                  {visibleColumns.category && (
                    <th onClick={() => handleSort("category")} className="py-3.5 px-6 text-[10px] font-black uppercase tracking-widest border-r border-slate-800 cursor-pointer select-none hover:bg-slate-800 transition-colors group whitespace-nowrap">
                      <span className="inline-flex items-center gap-1">Category{getSortIcon("category")}</span>
                    </th>
                  )}
                  {visibleColumns.location && (
                    <th onClick={() => handleSort("location")} className="py-3.5 px-6 text-[10px] font-black uppercase tracking-widest border-r border-slate-800 cursor-pointer select-none hover:bg-slate-800 transition-colors group whitespace-nowrap">
                      <span className="inline-flex items-center gap-1">Location{getSortIcon("location")}</span>
                    </th>
                  )}
                  {visibleColumns.latestRate && (
                    <th onClick={() => handleSort("rate")} className="py-3.5 px-6 text-[10px] font-black uppercase tracking-widest border-r border-slate-800 cursor-pointer select-none hover:bg-slate-800 transition-colors group whitespace-nowrap">
                      <span className="inline-flex items-center gap-1 font-black">Latest Rate{getSortIcon("rate")}</span>
                    </th>
                  )}
                  {visibleColumns.reQty && (
                    <th onClick={() => handleSort("reQty")} className="py-3.5 px-6 text-[10px] font-black uppercase tracking-widest text-center border-r border-slate-800 cursor-pointer select-none hover:bg-slate-800 transition-colors group whitespace-nowrap">
                      <span className="inline-flex items-center gap-1">Required Qty{getSortIcon("reQty")}</span>
                    </th>
                  )}
                  {visibleColumns.totalQty && (
                    <th onClick={() => handleSort("totalQty")} className="py-3.5 px-6 text-[10px] font-black uppercase tracking-widest text-center border-r border-slate-800 cursor-pointer select-none hover:bg-slate-800 transition-colors group whitespace-nowrap">
                      <span className="inline-flex items-center gap-1">Available Qty{getSortIcon("totalQty")}</span>
                    </th>
                  )}
                  {showRate && (
                    <>
                      {visibleColumns.lastRate && (
                        <th onClick={() => handleSort("rate")} className="py-3.5 px-6 text-[10px] font-black uppercase tracking-widest text-center border-r border-slate-800 cursor-pointer select-none hover:bg-slate-800 transition-colors group whitespace-nowrap">
                          <span className="inline-flex items-center gap-1">Last Rate{getSortIcon("rate")}</span>
                        </th>
                      )}
                      {visibleColumns.total && (
                        <th onClick={() => handleSort("total")} className="py-3.5 px-6 text-[10px] font-black uppercase tracking-widest text-right cursor-pointer select-none hover:bg-slate-800 transition-colors group whitespace-nowrap">
                          <span className="inline-flex items-center gap-1">Total{getSortIcon("total")}</span>
                        </th>
                      )}
                    </>
                  )}
                  {showAddNewItem && (
                    <th className="py-3.5 px-4 text-[10px] font-black uppercase tracking-widest text-center select-none whitespace-nowrap">
                      Edit
                    </th>
                  )}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {loading ? (
                  <tr><td colSpan={activeColumnsCount} className="py-20 text-center font-bold text-slate-400 animate-pulse">LOADING STOCK DATA...</td></tr>
                ) : visibleStock.map((item, idx) => {
                  const rateNumber = parseFloat(String(item.rateDisplay || item.rate || 0).replace(/[^0-9.-]+/g, "")) || 0;
                  const rowTotalValue = (item.totalQty || 0) * rateNumber;
                  return (
                    <tr key={idx} className={`odd:bg-white even:bg-slate-50/40 hover:bg-blue-50/40 transition-all group ${selectedSkus.includes(item.sku) ? "bg-indigo-50/60" : ""}`}>
                      {canMerge && (
                        <td className="py-3 px-3 text-center border-r border-slate-50">
                          <input
                            type="checkbox"
                            checked={selectedSkus.includes(item.sku)}
                            onChange={() => toggleSelect(item.sku)}
                            disabled={item.hidden === true}
                            title={item.hidden ? "Show the item first to merge it" : "Select to merge"}
                            className="w-4 h-4 rounded border-slate-300"
                          />
                        </td>
                      )}
                      {showHideColumn && visibleColumns.hide && (
                        <td className="py-3 px-4 text-center border-r border-slate-50">
                          <button
                            onClick={async () => {
                              try {
                                const newHiddenVal = !item.hidden;
                                const res = await fetch(`/api/items/${item._id}`, {
                                  method: "PATCH",
                                  headers: { "Content-Type": "application/json" },
                                  body: JSON.stringify({ hidden: newHiddenVal })
                                });
                                if (res.ok) {
                                  fetchStock();
                                }
                              } catch (e) {
                                console.error(e);
                              }
                            }}
                            className={`p-1.5 rounded-lg border transition-all ${
                              item.hidden
                                ? "bg-red-50 text-red-600 border-red-200 hover:bg-red-100"
                                : "bg-green-50 text-green-600 border-green-200 hover:bg-green-100"
                            }`}
                            title={item.hidden ? "Click to Show Item" : "Click to Hide Item"}
                          >
                            {item.hidden ? <FiEyeOff size={14} /> : <FiEye size={14} />}
                          </button>
                        </td>
                      )}
                      {visibleColumns.sku && (
                        <td className="py-3 px-6 uppercase font-bold text-xs text-blue-600">{item.sku}</td>
                      )}

                      {visibleColumns.itemName && (
                        <td className="py-3 px-6 border-r border-slate-50 cursor-pointer" onClick={() => setSelectedSku(item.sku)}>
                          <span className="font-black text-slate-800 text-sm uppercase flex items-center gap-2">
                            <FiPackage className="text-slate-400 group-hover:text-blue-500 transition-colors" />
                            {item.itemName}
                          </span>
                          {/* Read-only here; the spec is added/changed only from the Edit button. */}
                          {item.specification && (
                            <p
                              className="mt-1 ml-6 text-[11px] font-semibold text-slate-500 line-clamp-2 whitespace-pre-line normal-case"
                              title={item.specification}
                            >
                              {item.specification}
                            </p>
                          )}
                          {(item.aliases || []).length > 0 && (
                            <p className="mt-1 ml-6 text-[10px] font-semibold text-slate-400 normal-case" title={(item.aliases || []).join("\n")}>
                              Also: {(item.aliases || []).slice(0, 2).join(", ")}
                              {(item.aliases || []).length > 2 ? ` (+${(item.aliases || []).length - 2})` : ""}
                            </p>
                          )}
                          {canMerge && !item.hidden && (
                            <button
                              onClick={(e) => { e.stopPropagation(); setLinkItem(item); }}
                              className="mt-1 ml-6 px-2 py-0.5 rounded-full bg-indigo-50 border border-indigo-100 text-[9px] font-black uppercase text-indigo-600 hover:bg-indigo-100"
                            >
                              Linked Names ({(item.aliases || []).length})
                            </button>
                          )}
                          {canEditUnits && !item.hidden && (
                            <button
                              onClick={(e) => { e.stopPropagation(); setUnitItem(item); }}
                              className={`mt-1 ${canMerge ? "ml-1" : "ml-6"} px-2 py-0.5 rounded-full bg-teal-50 border border-teal-100 text-[9px] font-black uppercase text-teal-700 hover:bg-teal-100`}
                            >
                              Units ({(item.unitConversions || []).length})
                            </button>
                          )}
                          {(item.unitConversions || []).length > 0 && (
                            <p className="mt-1 ml-6 text-[10px] font-semibold text-teal-600 normal-case">
                              Units: {(item.unitConversions || []).map((c: UnitConversion) => `1 ${c.unit} = ${c.factor} ${item.unit}`).join(" · ")}
                            </p>
                          )}
                        </td>
                      )}

                      {visibleColumns.category && (
                        <td className="py-3 px-6 border-r border-slate-50">
                          <span className="px-3 py-1 bg-slate-100 rounded-full text-slate-500 font-black text-[9px] uppercase">
                            {item.category}
                          </span>
                        </td>
                      )}

                      {visibleColumns.location && (
                        <td className="py-3 px-6 border-r border-slate-50">
                          <span className="flex items-center gap-1.5 text-slate-500 font-bold text-xs uppercase">
                            <FiMapPin size={12} className={item.location !== "---" ? "text-red-400" : "text-slate-300"} />
                            {item.location}
                          </span>
                        </td>
                      )}
                      
                      {visibleColumns.latestRate && (
                        <td className="py-3 px-6 border-r border-slate-50 w-28">
                          <input
                            type="number"
                            step="0.01"
                            defaultValue={item.rate}
                            onBlur={async (e) => {
                              const newRate = e.target.value === "" ? "" : parseFloat(e.target.value);
                              if (newRate !== item.rate) {
                                try {
                                  await fetch(`/api/items/${item._id}`, {
                                    method: "PATCH",
                                    headers: { "Content-Type": "application/json" },
                                    body: JSON.stringify({ rate: newRate })
                                  });
                                  // Quietly update locally
                                  item.rate = newRate;
                                  item.rateDisplay = newRate !== "" ? `₹${newRate}` : "N/A";
                                } catch (err) {
                                  console.error(err);
                                }
                              }
                            }}
                            className="w-full text-center py-1 bg-slate-50 border border-slate-200 rounded-lg text-xs font-black outline-none focus:border-blue-500 focus:bg-white"
                            placeholder="Rate"
                          />
                        </td>
                      )}

                      {visibleColumns.reQty && (
                        <td className="py-3 px-6 text-center border-r border-slate-50 bg-slate-50/50">
                          <div className="flex flex-col items-center">
                            <span className="text-sm font-black text-blue-800">
                              {item.reQty?.toLocaleString() || 0}
                            </span>
                            <span className="text-[8px] font-black text-slate-400 uppercase">Total Req Qty</span>
                          </div>
                        </td>
                      )}

                      {visibleColumns.totalQty && (
                        <td className="py-3 px-6 text-center border-r border-slate-50">
                          <div className="flex flex-col items-center">
                            <span className={`text-sm font-black leading-none ${item.totalQty < 10 ? 'text-red-600' : 'text-slate-900'}`}>
                              {item.totalQty.toLocaleString()}
                            </span>
                            <span className="text-[9px] font-black text-blue-500 uppercase mt-1">
                              {item.unit}
                            </span>
                          </div>
                        </td>
                      )}

                      {showRate && (
                        <>
                          {visibleColumns.lastRate && (
                            <td className="py-3 px-6 text-right border-r border-slate-50">
                              <span className="text-xs font-black text-slate-600 italic">
                                {item.rateDisplay || item.rate || 0}
                              </span>
                            </td>
                          )}
                          {visibleColumns.total && (
                            <td className="py-3 px-6 text-right bg-blue-50/10">
                              <span className="text-xs font-black text-slate-900">
                                ₹{rowTotalValue.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                              </span>
                            </td>
                          )}
                        </>
                      )}

                      {showAddNewItem && (
                        <td className="py-3 px-4 text-center">
                          <button
                            onClick={() => handleEdit(item)}
                            className="p-1.5 rounded-lg border bg-blue-50 text-blue-600 border-blue-200 hover:bg-blue-100 transition-all"
                            title="Edit Item"
                          >
                            <FiEdit size={14} />
                          </button>
                        </td>
                      )}
                    </tr>
                  );
                })}
                {filteredStock.length > 0 && (
                  <tr className="bg-slate-900 text-white font-black border-t-2 border-slate-700">
                    {leftSummaryColspan > 0 && (
                      <td colSpan={leftSummaryColspan} className="py-3.5 px-6 text-xs uppercase tracking-wider text-left">
                        Grand Total Live Summary
                      </td>
                    )}
                    {visibleColumns.reQty && (
                      <td className="py-3.5 px-6 text-center text-blue-300 text-sm">
                        {filteredStock.reduce((sum, item) => sum + (item.reQty || 0), 0).toLocaleString()}
                      </td>
                    )}
                    {visibleColumns.totalQty && (
                      <td className="py-3.5 px-6 text-center text-emerald-400 text-sm">
                        {filteredStock.reduce((sum, item) => sum + (item.totalQty || 0), 0).toLocaleString()}
                      </td>
                    )}
                    {showRate && (
                      <>
                        {visibleColumns.lastRate && (
                          <td className="border-r border-slate-800">{/* Empty padding column for Rate headers */}</td>
                        )}
                        {visibleColumns.total && (
                          <td className="py-3.5 px-6 text-right text-yellow-400 text-sm tracking-wide">
                            ₹{filteredStock.reduce((sum, item) => {
                              const cleanRate = parseFloat(String(item.rateDisplay || item.rate || 0).replace(/[^0-9.-]+/g, "")) || 0;
                              return sum + ((item.totalQty || 0) * cleanRate);
                            }, 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                          </td>
                        )}
                      </>
                    )}
                    {showAddNewItem && (
                      <td>{/* Empty padding column for Edit header */}</td>
                    )}
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          {sortedStock.length > displayLimit && (
            <div className="flex justify-center p-6 bg-slate-50 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setDisplayLimit((prev) => prev + 50)}
                className="px-6 py-2.5 bg-blue-600 hover:bg-blue-700 text-white font-black text-xs uppercase tracking-widest rounded-xl transition-all shadow-md active:scale-95"
              >
                Load More Items ({sortedStock.length - displayLimit} Remaining)
              </button>
            </div>
          )}

          {filteredStock.length === 0 && !loading && (
            <div className="py-20 text-center">
              <p className="text-slate-400 font-black uppercase tracking-widest text-xs">No matching stock found</p>
            </div>
          )}
        </div>
        <AddItemModal
          isOpen={isModalOpen}
          onClose={() => {
            setIsModalOpen(false);
            setEditingItem(null);
            fetchStock(); // Refresh list after saving
          }}
          initialData={editingItem}
        />
        {mergeOpen && selectedItems.length >= 2 && (
          <MergeItemsModal
            items={selectedItems}
            onClose={() => setMergeOpen(false)}
            onDone={(msg) => {
              setMergeOpen(false);
              setSelectedSkus([]);
              fetchStock();
              alert(`✅ ${msg}`);
            }}
          />
        )}
        {linkItem && (
          <LinkedNamesModal item={linkItem} onClose={() => setLinkItem(null)} onChanged={fetchStock} />
        )}
        {historyOpen && (
          <MergeHistoryModal onClose={() => setHistoryOpen(false)} onChanged={fetchStock} />
        )}
        {fillUnitsOpen && (
          <UnitsFromNamesModal onClose={() => setFillUnitsOpen(false)} onChanged={fetchStock} />
        )}
        {unitItem && (
          <UnitConversionsModal item={unitItem} onClose={() => setUnitItem(null)} onChanged={fetchStock} />
        )}
        {selectedSku && (
          <ItemReportModal
            sku={selectedSku}
            onClose={() => setSelectedSku(null)}
          />
        )}

        {/* ── Duplicate Results Modal ── */}
        {duplicateResults && (
          <div className="fixed inset-0 bg-black/70 backdrop-blur-sm z-[300] flex items-center justify-center p-4">
            <div className="bg-white w-full max-w-5xl rounded-2xl shadow-2xl flex flex-col max-h-[90vh]">

              {/* Modal Header */}
              <div className="p-6 border-b flex justify-between items-center bg-violet-50 rounded-t-2xl">
                <div>
                  <h2 className="text-lg font-black uppercase text-violet-900">🔍 Duplicate Entry Scan</h2>
                  <p className="text-xs text-violet-600 font-bold mt-1">
                    Scanned <span className="text-violet-900">{duplicateResults.totalNegativeItems}</span> negative-stock items
                    &nbsp;·&nbsp;
                    {duplicateResults.totalAffectedItems === 0
                      ? <span className="text-green-600">✅ No duplicates found — all clean!</span>
                      : <span className="text-red-600">⚠ {duplicateResults.totalAffectedItems} item(s) have fully-identical duplicate entries</span>}
                  </p>
                  <p className="text-[10px] text-slate-400 mt-0.5 uppercase tracking-wider">
                    Match criteria: Type · Qty · Invoice No · Seller · Details · Date (same day)
                  </p>
                </div>
                <div className="flex items-center gap-3">
                  {duplicateResults.totalAffectedItems > 0 && (
                    <button
                      onClick={handleFixDuplicates}
                      disabled={fixingDuplicates}
                      className="bg-violet-600 text-white px-5 py-2.5 rounded-xl text-xs font-black uppercase hover:bg-violet-700 active:scale-95 transition-all disabled:opacity-60"
                    >
                      {fixingDuplicates ? "Fixing..." : `✅ Fix All ${duplicateResults.totalAffectedItems} Items`}
                    </button>
                  )}
                  <button
                    onClick={() => setDuplicateResults(null)}
                    className="bg-white border w-8 h-8 rounded-full flex items-center justify-center text-slate-400 hover:text-red-500 transition-all"
                  >✕</button>
                </div>
              </div>

              {/* Results */}
              <div className="overflow-y-auto p-6 space-y-6">
                {duplicateResults.totalAffectedItems === 0 ? (
                  <div className="py-16 text-center">
                    <p className="text-5xl mb-3">✅</p>
                    <p className="text-slate-500 font-black uppercase text-sm">All negative-stock item histories are clean!</p>
                  </div>
                ) : (
                  duplicateResults.items.map((item: any, i: number) => (
                    <div key={i} className="border border-red-100 rounded-2xl overflow-hidden">

                      {/* Item header */}
                      <div className="bg-red-50 px-5 py-3 flex flex-wrap items-center gap-4 border-b border-red-100">
                        <span className="font-mono text-violet-700 font-black text-sm">{item.sku}</span>
                        <span className="font-black text-slate-800 text-sm">{item.itemName}</span>
                        <span className="ml-auto flex items-center gap-3 text-xs font-bold">
                          <span className="bg-red-100 text-red-600 px-3 py-1 rounded-full">
                            Current: {item.currentStock}
                          </span>
                          <span className="bg-orange-100 text-orange-600 px-3 py-1 rounded-full">
                            Extra Deducted: +{item.totalExtraDeducted}
                          </span>
                          <span className="bg-green-100 text-green-700 px-3 py-1 rounded-full">
                            Corrected: {item.correctedStock}
                          </span>
                        </span>
                      </div>

                      {/* Duplicate groups */}
                      <div className="divide-y divide-slate-100">
                        {item.duplicates.map((d: any, j: number) => (
                          <div key={j} className="px-5 py-4 bg-white">
                            <div className="flex items-center gap-2 mb-3">
                              <span className="bg-red-500 text-white text-[10px] font-black px-2 py-0.5 rounded-full uppercase">
                                ×{d.count} identical entries
                              </span>
                              <span className="text-orange-600 font-black text-xs">
                                {d.extraCount} extra × {Math.abs(d.qty)} qty = {d.extraDeducted} units wrongly deducted
                              </span>
                            </div>

                            {/* Full detail grid */}
                            <div className="grid grid-cols-2 md:grid-cols-3 gap-2 text-xs">
                              <div className="bg-slate-50 rounded-lg p-2 border border-slate-100">
                                <p className="text-[9px] font-black text-slate-400 uppercase tracking-wider mb-0.5">Date</p>
                                <p className="font-bold text-slate-700">{formatDate(d.date)}</p>
                              </div>
                              <div className="bg-slate-50 rounded-lg p-2 border border-slate-100">
                                <p className="text-[9px] font-black text-slate-400 uppercase tracking-wider mb-0.5">Type</p>
                                <p className="font-bold text-green-700">{d.type}</p>
                              </div>
                              <div className="bg-slate-50 rounded-lg p-2 border border-slate-100">
                                <p className="text-[9px] font-black text-slate-400 uppercase tracking-wider mb-0.5">Invoice / Order No</p>
                                <p className="font-bold text-violet-700">{d.orderNo || "—"}</p>
                              </div>
                              <div className="bg-slate-50 rounded-lg p-2 border border-slate-100">
                                <p className="text-[9px] font-black text-slate-400 uppercase tracking-wider mb-0.5">Qty (each entry)</p>
                                <p className="font-bold text-red-600">{d.qty}</p>
                              </div>
                              <div className="bg-slate-50 rounded-lg p-2 border border-slate-100">
                                <p className="text-[9px] font-black text-slate-400 uppercase tracking-wider mb-0.5">Seller</p>
                                <p className="font-bold text-slate-700">{d.sellerName || "—"}</p>
                              </div>
                              <div className="bg-slate-50 rounded-lg p-2 border border-slate-100 col-span-2 md:col-span-1">
                                <p className="text-[9px] font-black text-slate-400 uppercase tracking-wider mb-0.5">Details</p>
                                <p className="font-bold text-slate-500 truncate" title={d.otherDetails}>{d.otherDetails || "—"}</p>
                              </div>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    </BlockGuard>
  );
}