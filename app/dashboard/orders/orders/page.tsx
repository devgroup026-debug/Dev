"use client";
import PurchaseRequestModal from "@/components/PurchaseRequestModal";
import SellerOrderForm from "@/components/SellerOrderForm";
import AddItemModal from "@/components/AddItemModal";
import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import BlockGuard from "@/components/BlockGuard";
import LinkedTaskButton from "@/components/LinkedTaskButton";
import ItemPhotoButton, { usePhotoSkus } from "@/components/ItemPhotoButton";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { FiExternalLink, FiTruck, FiRotateCcw, FiEdit, FiRefreshCcw, FiCheckCircle, FiPlus, FiDownload, FiTrash2, FiX, FiArrowLeft, FiSend, FiChevronDown, FiSearch } from "react-icons/fi";
import { LuRotateCcw, LuRefreshCw } from "react-icons/lu";
import { allocateAdvanceQty } from "@/lib/advanceMerge";
import { DEFAULT_LABEL_SETTINGS, loadLabelSettings, saveLabelSettings, printLabels, type LabelSettings } from "@/lib/printLabels";
import { enqueueWa, pingWaExtension, WA_EXTENSION_MISSING_MSG, type WaItem } from "@/lib/waExtension";
import { formatDate, formatDateTime } from "@/lib/formatDate";
import { round3, stockQtyOf } from "@/lib/unitConversion";

// Stock is kept in the item's base unit; an order in another unit (unitFactor)
// compares its qty against stock converted into its own unit.
const availInOrderUnit = (o: { stockQty?: number; unitFactor?: unknown } | undefined) => round3((o?.stockQty ?? 0) / (Number(o?.unitFactor) || 1));
// jspdf, jspdf-autotable and xlsx are all heavy (500KB+) and only ever needed
// when the user actually clicks an Export/Download button - dynamically
// imported inside those handlers below instead of bundled into every load
// of this page.

const TABS = [
  "ALL", "TO CHECK", "READY TO SHIP", "DELIVERY", "CANCELL ORDER", "RETURN ORDER", "RETURN RECEIVED", "FULFILLED", "HISAB"
];

// contractDate is stored as "yyyy-mm-dd" for manually-added orders but as
// "dd/mm/yyyy" for orders verified from Fetched GeM Orders. new Date() reads
// the slash form as mm/dd/yyyy - "Invalid Date" when the day is > 12, and a
// silently swapped day/month when it's <= 12 - so parse that form by hand.
const formatContractDate = (d: any): string => {
  if (!d) return "N/A";
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(String(d).trim());
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  const parsed = new Date(d);
  if (isNaN(parsed.getTime())) return "N/A";
  return formatDate(parsed);
};

// Module level cache for static directories so navigation stays instant
let sellersCache: any[] | null = null;
let companiesCache: any[] | null = null;
let transportersCache: any[] | null = null;

export default function OrdersListPage() {
  const router = useRouter();
  const [orders, setOrders] = useState<any[]>([]);
  const [showOrderModal, setShowOrderModal] = useState(false);
  const [showRemainingOrderModal, setShowRemainingOrderModal] = useState(false);
  const [remainingOrderData, setRemainingOrderData] = useState<any[] | null>(null);
  const [loadingRemainingOrder, setLoadingRemainingOrder] = useState(false);
  const [loading, setLoading] = useState(true);
  const [displayLimit, setDisplayLimit] = useState(50);
  const [activeTab, setActiveTab] = useState("ALL");
  const [showDeliveryModal, setShowDeliveryModal] = useState(false);
  const [selectedOrderId, setSelectedOrderId] = useState<string | null>(null);
  const [transporters, setTransporters] = useState<any[]>([]);
  const [deliveryData, setDeliveryData] = useState({
    transportName: "",
    transportRemark: "",
    deliveryDate: new Date().toISOString().split('T')[0]
  });
  const [showReturnModal, setShowReturnModal] = useState(false);
  const [returnQty, setReturnQty] = useState(0);
  const [showPartialShipModal, setShowPartialShipModal] = useState(false);
  const [shipQty, setShipQty] = useState(0);
  const [availableStock, setAvailableStock] = useState(0);
  const [partialDeliveryState, setPartialDeliveryState] = useState<{
    selectedOrderId: string;
    shipQty: number;
    isPartialFulfillment: boolean;
  } | null>(null);
  const [editingOrder, setEditingOrder] = useState<any>(null);
  const [stocks, setStocks] = useState<any[]>([]);
  const [filters, setFilters] = useState({
    itemName: "",
    category: "",
    firm: "",
    buyerName: "",
    contractNo: "",
    startDate: "", // Change from 'date' to 'startDate'
    endDate: ""
  });

  const [moveToCheck, setMoveToCheck] = useState(false);
  const [partialError, setPartialError] = useState("");

  const [companies, setCompanies] = useState<any[]>([]);
  const [sellers, setSellers] = useState<any[]>([]);

  const [stock, setStock] = useState<StockItem[]>([]);
  const [isAddItemModalOpen, setIsAddItemModalOpen] = useState(false);
  const [isRequestModalOpen, setIsRequestModalOpen] = useState(false);
  const [isReceivedModalOpen, setIsReceivedModalOpen] = useState(false);
  const [selectedRequest, setSelectedRequest] = useState<any | null>(null);
  // Header "Quick Actions" dropdown - combines what used to be 5 separate
  // buttons (Add New Order, Add Purchase Req, Add New Item, Check Advance
  // Match, Remaining Order) into one menu.
  const [showQuickActions, setShowQuickActions] = useState(false);
  const quickActionsRef = useRef<HTMLDivElement>(null);

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [selectedOrderIds, setSelectedOrderIds] = useState<string[]>([]);
  // Print Labels: separate from selectedOrderIds (used by the bulk delivery
  // flows) and deliberately kept across filter/tab changes.
  const [labelSelected, setLabelSelected] = useState<Set<string>>(new Set());
  const [showLabelModal, setShowLabelModal] = useState(false);
  // Select checkboxes only appear after "Print Labels" is picked in Quick Actions
  const [labelMode, setLabelMode] = useState(false);
  const [labelSettings, setLabelSettings] = useState<LabelSettings>(DEFAULT_LABEL_SETTINGS);
  useEffect(() => { setLabelSettings(loadLabelSettings()); }, []);
  const updateLabelSettings = (patch: Partial<LabelSettings>) => {
    setLabelSettings(prev => {
      const next = { ...prev, ...patch };
      saveLabelSettings(next);
      return next;
    });
  };
  // Order objects for selected ids - orders are fetched per tab, so a selected
  // order from another tab may not be in `orders` anymore when printing.
  const labelOrderCache = useRef<Map<string, any>>(new Map());
  const toggleLabelSelect = (order: any) => {
    labelOrderCache.current.set(order._id, order);
    setLabelSelected(prev => {
      const next = new Set(prev);
      if (next.has(order._id)) next.delete(order._id); else next.add(order._id);
      return next;
    });
  };
  const toggleLabelSelectAll = (rows: any[], checked: boolean) => {
    rows.forEach(o => labelOrderCache.current.set(o._id, o));
    setLabelSelected(prev => {
      const next = new Set(prev);
      rows.forEach(o => { if (checked) next.add(o._id); else next.delete(o._id); });
      return next;
    });
  };
  const handlePrintLabels = async () => {
    const selected = Array.from(labelSelected).map(id => {
      const fresh = orders.find(o => o._id === id);
      return fresh || labelOrderCache.current.get(id);
    }).filter(Boolean);
    if (selected.length === 0) return;
    if (!printLabels(selected, labelSettings)) {
      alert("Popup blocked - please allow popups for this site to print labels.");
      return;
    }
    setShowLabelModal(false);
    const printedAt = new Date().toISOString();
    const ids = new Set(selected.map((o: any) => o._id));
    setOrders(prev => prev.map(o => ids.has(o._id) ? { ...o, labelPrinted: true, labelPrintedAt: printedAt } : o));
    const results = await Promise.allSettled(selected.map((o: any) =>
      fetch(`/api/seller-orders/${o._id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ labelPrinted: true, labelPrintedAt: printedAt }),
      }).then(r => { if (!r.ok) throw new Error("fail"); })
    ));
    const failed = results.filter(r => r.status === "rejected").length;
    if (failed > 0) alert(`${failed} order(s) could not be marked as label-printed.`);
  };
  const [isBulkDelivery, setIsBulkDelivery] = useState(false);

  // Bulk "TO CHECK" status-change flow: a checkbox-select mode toggled by a
  // button, then a single modal listing every selected order's own
  // Order Qty / In Stock / Qty To Ship Now (mirrors the single-row Partial
  // Ship modal), submitted via the same per-order PATCH shape looped with
  // Promise.all - same pattern as the existing Bulk Deliver flow below.
  const [selectMode, setSelectMode] = useState(false);
  const [showBulkCheckModal, setShowBulkCheckModal] = useState(false);
  const [bulkShipQtys, setBulkShipQtys] = useState<Record<string, number>>({});
  const [bulkError, setBulkError] = useState("");
  const [isBulkShipping, setIsBulkShipping] = useState(false);
  const [isBulkStatusSaving, setIsBulkStatusSaving] = useState(false);
  const [bulkToCheckAction, setBulkToCheckAction] = useState<"DELIVERY" | null>(null);

  const [isShipping, setIsShipping] = useState(false);
  const [reloading, setReloading] = useState(false);

  // Advance Order Merge System: match-check is manual/on-demand only (never
  // automatic) - one button runs a single bulk search across every un-merged
  // Advance entry and suggests matches grouped by institute, instead of a
  // per-row button/check on every regular order.
  const [showAdvanceMatchModal, setShowAdvanceMatchModal] = useState(false);
  const [advanceMatchGroups, setAdvanceMatchGroups] = useState<any[] | null>(null);
  const [checkingAdvanceMatch, setCheckingAdvanceMatch] = useState(false);
  const [mergingPairKey, setMergingPairKey] = useState<string | null>(null);
  // Modal state: chosen institute (searchable dropdown), optional item filter,
  // per item card the ticked official orders and the un-ticked advances.
  const [advInstitute, setAdvInstitute] = useState("");
  const [advInstituteOpen, setAdvInstituteOpen] = useState(false);
  const [advInstituteSearch, setAdvInstituteSearch] = useState("");
  const [advItemSearch, setAdvItemSearch] = useState("");
  const [advOfficialSel, setAdvOfficialSel] = useState<Record<string, string[]>>({});
  const [advUnticked, setAdvUnticked] = useState<Record<string, boolean>>({});

  interface StockItem {
    _id: string;
    sku: string;
    itemName: string;
    lastUpdated?: string | Date;
    quantity: number;
    vendor?: string;
    category?: string;
    unit?: string;
    rate?: number;
  }

  // SKUs with Item Catalogue photos (only the list - photos load on click).
  const photoSkus = usePhotoSkus();

  // Closes the Quick Actions dropdown on an outside click.
  useEffect(() => {
    if (!showQuickActions) return;
    const onClickOutside = (e: MouseEvent) => {
      if (quickActionsRef.current && !quickActionsRef.current.contains(e.target as Node)) {
        setShowQuickActions(false);
      }
    };
    document.addEventListener("mousedown", onClickOutside);
    return () => document.removeEventListener("mousedown", onClickOutside);
  }, [showQuickActions]);

  // Ctrl+Shift+A opens "Add New Item" from anywhere on this page - same
  // shortcut as the Fetch GeM Orders page's Add New Item.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.shiftKey && (e.key === "A" || e.key === "a")) {
        e.preventDefault();
        setIsAddItemModalOpen(true);
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, []);

  const sortedStock = useMemo(() => {
    if (!stock || !Array.isArray(stock)) return [];
    return [...stock].sort((a, b) => {
      // Use fallback date string for items missing the lastUpdated field
      const dateA = new Date(a.lastUpdated || '1970-01-01').getTime();
      const dateB = new Date(b.lastUpdated || '1970-01-01').getTime();
      return dateB - dateA; // Descending order
    });
  }, [stock]);

  // Text filters reach the server 400ms after the user stops typing.
  const [debouncedFilters, setDebouncedFilters] = useState(filters);
  useEffect(() => {
    const t = setTimeout(() => setDebouncedFilters(filters), 400);
    return () => clearTimeout(t);
  }, [filters]);

  // The server already applies tab + filters to every page it returns; this
  // re-applies the same rules to the rows loaded so far so that local edits
  // (a status change moving a row to another tab, a new order added from the
  // form) show up correctly right away, without waiting for a refetch.
  const filteredOrders = useMemo(() => {
    const filters = debouncedFilters;
    return orders.filter(order => {
      // 1. Tab Status must match
      const matchesTab = activeTab === "ALL" || (activeTab === "CANCEL" && order.status === "CANCELL ORDER") || order.status === activeTab;

      // 2. Safe and Trimmed Search Logic
      const matchesItem = (order.itemName || "").toLowerCase().trim()
        .includes(filters.itemName.toLowerCase().trim());

      const matchesCategory = (order.category || "").toLowerCase().trim()
        .includes(filters.category.toLowerCase().trim());

      // Check both 'firmName' and 'firm' fields just in case - also matches
      // subParty, so this same box finds orders tagged with an outside
      // party (e.g. "vinay") without needing a separate filter control.
      const firmQuery = filters.firm.toLowerCase().trim();
      const matchesFirm = (order.firmCode || "").toLowerCase().trim().includes(firmQuery)
        || (order.subParty || "").toLowerCase().trim().includes(firmQuery);

      const matchesBuyer = (order.instituteName || "").toLowerCase().trim()
        .includes(filters.buyerName.toLowerCase().trim());

      const matchesContract = (order.contractNo || "").toLowerCase().trim()
        .includes(filters.contractNo.toLowerCase().trim());

      // 3. Date check
      const orderDateStr = order.orderDate || order.createdAt || "";
      const orderTime = orderDateStr ? new Date(orderDateStr).setHours(0, 0, 0, 0) : null;

      // Convert filter inputs to timestamps for comparison
      const start = filters.startDate ? new Date(filters.startDate).setHours(0, 0, 0, 0) : null;
      const end = filters.endDate ? new Date(filters.endDate).setHours(23, 59, 59, 999) : null;

      let matchesDate = true;
      if (orderTime) {
        if (start && end) {
          matchesDate = orderTime >= start && orderTime <= end;
        } else if (start) {
          matchesDate = orderTime >= start;
        } else if (end) {
          matchesDate = orderTime <= end;
        }
      } else if (start || end) {
        // If user is filtering by date but order has no date, hide it
        matchesDate = false;
      }

      return matchesTab && matchesItem && matchesCategory && matchesFirm && matchesBuyer && matchesContract && matchesDate;
    });
    // Order is the server's (newest first) - no client re-sort.
  }, [orders, activeTab, debouncedFilters]);

  const visibleOrders = filteredOrders;

  const clearFilters = () => {
    setFilters({
      itemName: "",
      category: "",
      firm: "",
      buyerName: "",
      contractNo: "",
      startDate: "",
      endDate: ""
    });
  };

  const PAGE_SIZE = 50;
  // "Load All Orders" now switches the board from the 45-day window to the
  // full history - still loaded 50 at a time from the server, never all at once.
  const [ordersLoadedAll, setOrdersLoadedAll] = useState(false);
  const [loadingAllOrders, setLoadingAllOrders] = useState(false);
  // Skeleton rows while a new tab/filter query's first page is loading.
  const [listLoading, setListLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  // Per-tab order counts / ₹ totals for the current filters, from the server.
  const [tabCounts, setTabCounts] = useState<Record<string, number> | null>(null);
  const [tabAmounts, setTabAmounts] = useState<Record<string, number>>({});

  // Always-current query for callbacks - fetchOrders() is called from many
  // handlers below and from the 15-minute interval.
  const queryRef = useRef({ tab: activeTab, filters: debouncedFilters, all: ordersLoadedAll });
  queryRef.current = { tab: activeTab, filters: debouncedFilters, all: ordersLoadedAll };
  const loadedCountRef = useRef(0);
  loadedCountRef.current = filteredOrders.length;
  const reqIdRef = useRef(0);
  // Set right before setOrders() from a server load, so the counts-refresh
  // effect below only reacts to local edits.
  const ordersFromServerRef = useRef(false);

  const buildOrdersQuery = (q: typeof queryRef.current, extra: Record<string, string | number>) => {
    const p = new URLSearchParams();
    p.set("tab", q.tab);
    if (q.all) p.set("all", "1");
    Object.entries(q.filters).forEach(([k, v]) => { if (String(v || "").trim()) p.set(k, String(v).trim()); });
    Object.entries(extra).forEach(([k, v]) => p.set(k, String(v)));
    p.set("t", String(Date.now()));
    return p.toString();
  };

  // replace: first page of a new tab/filter query (skeleton rows)
  // refresh: reload what's on screen (small spinner, keeps rows visible)
  // append:  "Load More" - next 50 after the rows already shown
  const loadOrders = useCallback(async (mode: "replace" | "refresh" | "append") => {
    const q = queryRef.current;
    const id = mode === "append" ? reqIdRef.current : ++reqIdRef.current;
    const skip = mode === "append" ? loadedCountRef.current : 0;
    const pageSize = mode === "refresh" ? Math.min(Math.max(PAGE_SIZE, loadedCountRef.current), 500) : PAGE_SIZE;
    if (mode === "replace") setListLoading(true);
    if (mode === "refresh") setReloading(true);
    if (mode === "append") setLoadingMore(true);
    try {
      const res = await fetch(`/api/seller-orders?${buildOrdersQuery(q, { paged: 1, skip, pageSize })}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (id !== reqIdRef.current) return; // superseded by a newer tab/filter query
      const rows: any[] = Array.isArray(data.orders) ? data.orders : [];
      ordersFromServerRef.current = true;
      if (mode === "append") {
        setOrders(prev => {
          const seen = new Set(prev.map(o => o._id));
          return [...prev, ...rows.filter(o => !seen.has(o._id))];
        });
      } else {
        setOrders(rows);
      }
      setTabCounts(data.counts || null);
      setTabAmounts(data.amounts || {});
    } catch (err) {
      console.error("Orders fetch error", err);
    } finally {
      if (id === reqIdRef.current) {
        setListLoading(false);
        setLoadingMore(false);
      }
      setReloading(false);
      setLoading(false);
    }
  }, []);

  // New tab or (debounced) filters -> first page from the server. Also runs on mount.
  useEffect(() => {
    loadOrders("replace");
  }, [activeTab, debouncedFilters, loadOrders]);

  // Local edits (status change, delete, merge, new order...) change which
  // tab a row belongs to - re-pull just the counts/totals shortly after.
  useEffect(() => {
    if (ordersFromServerRef.current) { ordersFromServerRef.current = false; return; }
    if (loading) return;
    const t = setTimeout(async () => {
      const q = queryRef.current;
      const key = JSON.stringify(q);
      try {
        const res = await fetch(`/api/seller-orders?${buildOrdersQuery(q, { paged: 1, countsOnly: 1 })}`);
        if (!res.ok || key !== JSON.stringify(queryRef.current)) return;
        const data = await res.json();
        setTabCounts(data.counts || null);
        setTabAmounts(data.amounts || {});
      } catch { /* counts stay as they were */ }
    }, 1500);
    return () => clearTimeout(t);
  }, [orders]);

  // Kept with its old signature - every handler below calls fetchOrders() to
  // refresh after a change, and the "Load All Orders" button calls fetchOrders(true).
  const fetchOrders = useCallback(async (all?: boolean) => {
    if (typeof all === "boolean" && all !== queryRef.current.all) {
      queryRef.current = { ...queryRef.current, all };
      setOrdersLoadedAll(all);
      if (all) setLoadingAllOrders(true);
      await loadOrders("replace");
      setLoadingAllOrders(false);
      return;
    }
    await loadOrders("refresh");
  }, [loadOrders]);

  // Every order matching the current tab + filters (not just the loaded
  // pages) - for Selling Report, Delivery Challan "Download All" / WhatsApp
  // and label select-all, which act on the whole filtered set.
  const fetchAllMatching = async (): Promise<any[]> => {
    const res = await fetch(`/api/seller-orders?${buildOrdersQuery(queryRef.current, { export: 1 })}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    return Array.isArray(data) ? data : [];
  };
  const [fetchingAll, setFetchingAll] = useState(false);
  const withAllMatching = async (fn: (rows: any[]) => any) => {
    setFetchingAll(true);
    try {
      await fn(await fetchAllMatching());
    } catch (err) {
      console.error("Fetch all matching orders failed", err);
      alert("Could not load orders. Please try again.");
    } finally {
      setFetchingAll(false);
    }
  };

  // Directories: companies + transporters are small and needed by the
  // delivery modal / challan, so they load in the background after the
  // table. Sellers (the big one) is only needed to build a challan, so it is
  // fetched the first time a challan is downloaded/sent.
  useEffect(() => {
    if (companiesCache) setCompanies(companiesCache);
    if (transportersCache) setTransporters(transportersCache);
    if (sellersCache) setSellers(sellersCache);
    if (!companiesCache) fetch(`/api/companies?t=${Date.now()}`).then(r => r.ok ? r.json() : null).then(d => {
      if (Array.isArray(d)) { companiesCache = d; setCompanies(d); }
    }).catch(() => {});
    if (!transportersCache) fetch(`/api/transporters`).then(r => r.ok ? r.json() : null).then(d => {
      if (Array.isArray(d)) { transportersCache = d; setTransporters(d); }
    }).catch(() => {});
  }, []);
  const ensureSellers = async (): Promise<any[]> => {
    if (sellersCache) return sellersCache;
    const res = await fetch(`/api/sellers?t=${Date.now()}`);
    const d = res.ok ? await res.json() : [];
    const arr = Array.isArray(d) ? d : [];
    sellersCache = arr;
    setSellers(arr);
    return arr;
  };

  const fetchTabData = useCallback(async () => {
    await fetchOrders(ordersLoadedAll);
  }, [fetchOrders, ordersLoadedAll]);

  // Only fetched when the "Remaining Order" popup's own Load button is
  // pressed - this scans every open order across every institute, so it
  // shouldn't run automatically just because the Orders page was opened.
  const loadRemainingOrderSummary = async () => {
    setLoadingRemainingOrder(true);
    try {
      const res = await fetch(`/api/orders/remaining-summary?t=${Date.now()}`);
      const data = await res.json();
      setRemainingOrderData(Array.isArray(data) ? data : []);
    } catch (err) {
      console.error("Remaining order summary fetch error:", err);
    } finally {
      setLoadingRemainingOrder(false);
    }
  };

  const handleRefreshAll = useCallback(async () => {
    await fetchOrders(ordersLoadedAll);
  }, [fetchOrders, ordersLoadedAll]);

  // Background refresh every 15 minutes so orders/status changes made by
  // someone else show up without a manual reload. fetchOrders already only
  // toggles the small `reloading` spinner (not the full-page `loading`
  // state) past the first load, so this doesn't flash the page.
  useEffect(() => {
    const interval = setInterval(() => fetchOrders(ordersLoadedAll), 15 * 60 * 1000);
    return () => clearInterval(interval);
  }, [fetchOrders, ordersLoadedAll]);

  useEffect(() => {
    setSelectedOrderIds([]);
    setSelectMode(false);
  }, [activeTab]);

  // Same Ctrl/Cmd+K quick-add shortcut as the Dashboard's "New Order" tile -
  // works here too so it doesn't only exist one click away.
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setShowOrderModal(true);
      }
    };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, []);

  const grandTotal = orders.reduce((sum, order) => {
    // Use the total field from your DB or calculate: price * quantity
    return sum + (order.totalAmount || 0);
  }, 0);
  // Note: orders and stock are already loaded on mount by the fetchOrders
  // effect above and fetchTabData's own effect respectively — an extra
  // duplicate fetch of both used to happen here on every page load.


  const handleStatusUpdate = async (orderId: string, newStatus: string) => {
    const orderToUpdate = orders.find(o => o._id === orderId);
    if (!orderToUpdate) return;
    //console.log(orderToUpdate.instituteName);

    // Ready-to-ship always goes through the Partial Ship modal so the user
    // picks/confirms the exact ship qty themselves - never silently falls
    // through to the generic window.confirm below, regardless of stock level.
    if (newStatus === "READY TO SHIP" && activeTab === "TO CHECK") {
      const currentStock = availInOrderUnit(orderToUpdate);
      setSelectedOrderId(orderId);
      setAvailableStock(currentStock);
      setShipQty(Math.min(currentStock, orderToUpdate.reQty)); // Pre-fill with what we have
      setShowPartialShipModal(true);
      return; // Stop standard update and wait for modal
    }

    // Standard Logic remains below...
    if (newStatus === "DELIVERY") {
      setSelectedOrderId(orderId);
      setShowDeliveryModal(true);
      return;
    }
    if (newStatus === "RETURN ORDER") {
      setSelectedOrderId(orderId);
      setReturnQty(orderToUpdate.reQty);
      setShowReturnModal(true);
      return;
    }

    if (!window.confirm(`Change status to ${newStatus}?`)) return;
    const session = localStorage.getItem("oms_user");
    const userData = session ? JSON.parse(session) : null;
    const Login_user = userData?.username || "Unknown User";


    try {
      const res = await fetch(`/api/seller-orders/${orderId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          status: newStatus,
          activeTab: activeTab,
          itemName: orderToUpdate.itemName,
          reQty: orderToUpdate.reQty,
          userName: Login_user,
          sellerName: orderToUpdate.instituteName,
        }),
      });


      if (res.ok) {
        // Patch just this row locally instead of re-fetching the whole
        // ~250-order list + sellers/companies/transporters from scratch -
        // that full re-fetch on every status click was what looked like the
        // whole page reloading.
        setOrders(prev => prev.map(o => o._id === orderId ? { ...o, status: newStatus } : o));
      } else {
        const errorData = await res.json();
        alert(errorData.error || "Something went wrong");
        fetchOrders();
      }
    } catch (err) {
      alert("Error updating status.");
      fetchOrders();
    }
  };
const shippingLock = useRef(false);
  const submitPartialShipment = async () => {
    if (!selectedOrderId || isShipping || shippingLock.current) return;
    shippingLock.current = true;
    setIsShipping(true);

    if (shipQty <= 0) {
      setPartialError("Please add quantity to ship!");
      setIsShipping(false);
      shippingLock.current = false;
      return;
    }
    setPartialError("");
    const orderToUpdate = orders.find(o => o._id === selectedOrderId);
    if (!orderToUpdate) {
      setIsShipping(false);
      shippingLock.current = false;
      return;
    }

    const avStock = availInOrderUnit(orderToUpdate);

    if (shipQty > orderToUpdate.reQty) {
      alert("Quantity exceeds order limit");
      setIsShipping(false);
      shippingLock.current = false;
      return;
    }

    const shipQtyNum = Number(shipQty);

    if (shipQtyNum > avStock) {
      alert(`Available quantity is low! You only have ${avStock} in stock.`);
      setIsShipping(false);
      shippingLock.current = false;
      return; // Stop the execution here
    }
    const isFullQty = shipQtyNum === orderToUpdate.reQty;

    const session = localStorage.getItem("oms_user");
    const userData = session ? JSON.parse(session) : null;
    const Login_user = userData?.username || "Unknown User";

    try {
      const res = await fetch(`/api/seller-orders/${selectedOrderId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          status: "READY TO SHIP",
          // Only trigger split logic if it's actually less than the total
          isPartialFulfillment: !isFullQty,
          shipQty: shipQtyNum,
          itemName: orderToUpdate.itemName,
          activeTab: "TO CHECK", // Explicitly pass the tab for stock logic
          userName: Login_user,
        }),
      });

      if (res.ok) {
        const result = await res.json();
        setShowPartialShipModal(false);
        setSelectedOrderId(null);

        if (result?.newShippedOrder?._id) {
          // Partial ship: the original order's reQty shrank to the leftover
          // amount, and a new "-P1"/"-P2" READY TO SHIP order was created
          // for the shipped qty (see LOGIC C in the PATCH route) - patch
          // both locally instead of refetching the whole list.
          const updatedOriginal = result.updatedOriginal;
          setOrders(prev => {
            const withOriginalPatched = updatedOriginal
              ? prev.map(o => (o._id === updatedOriginal._id ? { ...o, ...updatedOriginal } : o))
              : prev;
            return [{ prQty: 0, opQty: 0, stockQty: 0, ...result.newShippedOrder }, ...withOriginalPatched];
          });
        } else if (result?._id) {
          // Full ship: same order flips straight to READY TO SHIP, no split.
          setOrders(prev => prev.map(o => (o._id === result._id ? { ...o, ...result } : o)));
        } else {
          fetchOrders(); // unexpected response shape - fall back to a full refresh
        }
      }
      else {
        const errorData = await res.json();
        alert(errorData.error || "Stock Check Failed"); // This will tell you EXACTLY why it's 400
        setIsShipping(false);
        shippingLock.current = false;
      }
    } catch (err) {
      alert("Error processing shipment");
      setIsShipping(false);
      shippingLock.current = false;
    }
    finally {
      setIsShipping(false);
      if (selectedOrderId) {
        shippingLock.current = false;
      }
    }
  };

  const openBulkCheckModal = () => {
    if (selectedOrderIds.length === 0) return;
    const initialQtys: Record<string, number> = {};
    selectedOrderIds.forEach(id => {
      const o = orders.find(ord => ord._id === id);
      if (o) initialQtys[id] = Math.min(availInOrderUnit(o), o.reQty);
    });
    setBulkShipQtys(initialQtys);
    setBulkError("");
    setShowBulkCheckModal(true);
  };

  const validateBulkShipQtys = (): boolean => {
    for (const id of selectedOrderIds) {
      const o = orders.find(ord => ord._id === id);
      if (!o) continue;
      const qty = Number(bulkShipQtys[id] ?? 0);
      const avStock = availInOrderUnit(o);
      if (qty <= 0) {
        setBulkError(`${o.itemName}: Please add quantity to ship!`);
        return false;
      }
      if (qty > o.reQty) {
        setBulkError(`${o.itemName}: Quantity exceeds order limit`);
        return false;
      }
      if (qty > avStock) {
        setBulkError(`${o.itemName}: Available quantity is low! Only ${avStock} in stock.`);
        return false;
      }
    }
    setBulkError("");
    return true;
  };

  const handleBulkDirectDeliverClick = () => {
    if (!validateBulkShipQtys()) return;
    setBulkToCheckAction("DELIVERY");
    setShowBulkCheckModal(false);
    setDeliveryData({
      transportName: "",
      transportRemark: "",
      deliveryDate: new Date().toISOString().split('T')[0]
    });
    setShowDeliveryModal(true);
  };

  const submitBulkPartialShipment = async () => {
    if (!validateBulkShipQtys() || isBulkShipping) return;
    setIsBulkShipping(true);
    const session = localStorage.getItem("oms_user");
    const userData = session ? JSON.parse(session) : null;
    const Login_user = userData?.username || "Unknown User";

    try {
      const results = await Promise.all(selectedOrderIds.map(id => {
        const o = orders.find(ord => ord._id === id);
        const shipQtyNum = Number(bulkShipQtys[id] ?? 0);
        return fetch(`/api/seller-orders/${id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            status: "READY TO SHIP",
            isPartialFulfillment: shipQtyNum !== o?.reQty,
            shipQty: shipQtyNum,
            itemName: o?.itemName,
            activeTab: "TO CHECK",
            userName: Login_user,
          }),
        });
      }));

      const failed = results.filter(r => !r.ok);
      if (failed.length > 0) {
        alert(`Bulk update completed: ${results.length - failed.length} succeeded, ${failed.length} failed.`);
      } else {
        alert("All selected orders moved to Ready to Ship!");
      }

      setShowBulkCheckModal(false);
      setSelectedOrderIds([]);
      setSelectMode(false);
      setBulkShipQtys({});
      fetchOrders();
    } catch (err) {
      alert("Error processing bulk shipment");
    } finally {
      setIsBulkShipping(false);
    }
  };

  // Bulk version of the row's HISAB / CANCELL / FULFILLED choice on the
  // TO CHECK tab. Uses each order's "Qty To Ship Now": the full qty moves the
  // whole order; less than that splits it - the chosen qty goes to the new
  // status as a "-P" order and the rest stays in TO CHECK. No stock check,
  // since these statuses don't take goods out of the godown.
  const handleBulkStatusChange = async (newStatus: string) => {
    if (!newStatus || isBulkShipping || isBulkStatusSaving) return;

    const targets = selectedOrderIds.map(id => orders.find(o => o._id === id)).filter(Boolean) as any[];
    if (targets.length === 0) return;

    for (const o of targets) {
      const qty = Number(bulkShipQtys[o._id] ?? o.reQty);
      if (!(qty > 0)) {
        setBulkError(`${o.itemName}: Please add quantity!`);
        return;
      }
      if (qty > o.reQty) {
        setBulkError(`${o.itemName}: Quantity exceeds order limit`);
        return;
      }
    }
    setBulkError("");

    const lines = targets.map(o => {
      const qty = Number(bulkShipQtys[o._id] ?? o.reQty);
      return qty < o.reQty
        ? `${o.orderNo}: ${qty} → ${newStatus}, ${o.reQty - qty} stay in TO CHECK`
        : `${o.orderNo}: all ${o.reQty} → ${newStatus}`;
    });
    if (!window.confirm(`Change status to ${newStatus}?\n\n${lines.join("\n")}`)) return;

    setIsBulkStatusSaving(true);
    try {
      const userName = JSON.parse(localStorage.getItem("oms_user") || "{}")?.username || "Unknown User";
      const results = await Promise.all(targets.map(async (o) => {
        const qty = Number(bulkShipQtys[o._id] ?? o.reQty);
        const isPartial = qty < o.reQty;
        try {
          const res = await fetch(`/api/seller-orders/${o._id}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(
              isPartial
                ? {
                    status: newStatus,
                    activeTab: "TO CHECK",
                    isPartialFulfillment: true,
                    shipQty: qty,
                    itemName: o.itemName,
                    userName,
                    sellerName: o.instituteName,
                  }
                : {
                    status: newStatus,
                    activeTab: "TO CHECK",
                    itemName: o.itemName,
                    reQty: o.reQty,
                    userName,
                    sellerName: o.instituteName,
                  }
            ),
          });
          if (res.ok) return { o, isPartial, error: "" };
          const data = await res.json().catch(() => ({}));
          return { o, isPartial, error: data.error || "Update failed" };
        } catch {
          return { o, isPartial, error: "Network error" };
        }
      }));

      // Split orders are picked up by the fetchOrders() below; only whole
      // orders flip status locally.
      const done = new Set<string>(results.filter(r => !r.error).map(r => String(r.o._id)));
      const doneWhole = new Set<string>(results.filter(r => !r.error && !r.isPartial).map(r => String(r.o._id)));
      const failed = results.filter(r => r.error);
      setOrders(prev => prev.map(o => doneWhole.has(String(o._id)) ? { ...o, status: newStatus } : o));

      if (failed.length > 0) {
        // Failed ones stay selected so they can be retried.
        setSelectedOrderIds(failed.map(r => r.o._id));
        alert(`${done.size} changed to ${newStatus}, ${failed.length} failed:\n\n${failed.map(r => `${r.o.orderNo}: ${r.error}`).join("\n")}`);
      } else {
        alert(`All ${done.size} orders changed to ${newStatus}!`);
        setShowBulkCheckModal(false);
        setSelectedOrderIds([]);
        setSelectMode(false);
        setBulkShipQtys({});
      }
      fetchOrders();
    } finally {
      setIsBulkStatusSaving(false);
    }
  };

  const handleDeleteOrder = async (orderId: string, orderNo: string) => {
    if (!window.confirm(`Are you sure you want to DELETE order ${orderNo}?\nThis will remove the order and restore the stock reQty.`)) return;

    const session = localStorage.getItem("oms_user");
    const userData = session ? JSON.parse(session) : null;
    const userName = userData?.username || "Unknown User";

    try {
      const res = await fetch(`/api/seller-orders/${orderId}?userName=${encodeURIComponent(userName)}`, {
        method: "DELETE",
      });

      if (res.ok) {
        const result = await res.json();
        alert(result.message || "Order deleted successfully.");
        setOrders(prev => prev.filter(o => o._id !== orderId));
      } else {
        const errorData = await res.json();
        alert(errorData.error || "Failed to delete order.");
      }
    } catch (err) {
      alert("Error deleting order.");
    }
  };

  const handleDirectDeliverClick = () => {
    if (!selectedOrderId) return;
    const orderToUpdate = orders.find(o => o._id === selectedOrderId);
    if (!orderToUpdate) return;

    if (shipQty <= 0) {
      setPartialError("Please add quantity to ship!");
      return;
    }

    const avStock = availInOrderUnit(orderToUpdate);

    if (shipQty > orderToUpdate.reQty) {
      alert("Quantity exceeds order limit");
      return;
    }

    const shipQtyNum = Number(shipQty);

    if (shipQtyNum > avStock) {
      alert(`Available quantity is low! You only have ${avStock} in stock.`);
      return;
    }

    const isFullQty = shipQtyNum === orderToUpdate.reQty;

    setPartialDeliveryState({
      selectedOrderId,
      shipQty: shipQtyNum,
      isPartialFulfillment: !isFullQty
    });

    setShowPartialShipModal(false);
    setShowDeliveryModal(true);
  };

  const submitDelivery = async () => {
    if (!deliveryData.transportName) return alert("Please select a transporter");
    setIsSubmitting(true);
    try {
      if (bulkToCheckAction === "DELIVERY") {
        const Login_user = JSON.parse(localStorage.getItem("oms_user") || "{}")?.username || "Unknown User";
        const promises = selectedOrderIds.map(id => {
          const o = orders.find(ord => ord._id === id);
          const shipQtyNum = Number(bulkShipQtys[id] ?? 0);
          return fetch(`/api/seller-orders/${id}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              status: "DELIVERY",
              isPartialFulfillment: shipQtyNum !== o?.reQty,
              shipQty: shipQtyNum,
              itemName: o?.itemName,
              activeTab: "TO CHECK",
              userName: Login_user,
              transportName: deliveryData.transportName,
              transportRemark: deliveryData.transportRemark,
              deliveryDate: deliveryData.deliveryDate
            }),
          });
        });

        const results = await Promise.all(promises);
        const failed = results.filter(r => !r.ok);
        if (failed.length > 0) {
          alert(`Bulk delivery completed: ${results.length - failed.length} succeeded, ${failed.length} failed.`);
        } else {
          alert("All selected orders delivered successfully!");
        }

        setShowDeliveryModal(false);
        setDeliveryData({
          transportName: "", transportRemark: "",
          deliveryDate: new Date().toISOString().split('T')[0]
        });
        setSelectedOrderIds([]);
        setSelectMode(false);
        setBulkToCheckAction(null);
        setBulkShipQtys({});
        fetchOrders();
      } else if (isBulkDelivery) {
        const promises = selectedOrderIds.map(orderId => {
          return fetch(`/api/seller-orders/${orderId}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              status: "DELIVERY",
              activeTab: "READY TO SHIP",
              transportName: deliveryData.transportName,
              transportRemark: deliveryData.transportRemark,
              deliveryDate: deliveryData.deliveryDate
            }),
          });
        });

        const results = await Promise.all(promises);
        const failed = results.filter(r => !r.ok);
        if (failed.length > 0) {
          alert(`Bulk delivery completed: ${results.length - failed.length} succeeded, ${failed.length} failed.`);
        } else {
          alert("All selected orders marked as delivered successfully!");
        }

        setShowDeliveryModal(false);
        setDeliveryData({
          transportName: "", transportRemark: "",
          deliveryDate: new Date().toISOString().split('T')[0]
        });
        setSelectedOrderIds([]);
        setIsBulkDelivery(false);
        fetchOrders();
      } else if (partialDeliveryState) {
        const res = await fetch(`/api/seller-orders/${partialDeliveryState.selectedOrderId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            status: "DELIVERY",
            isPartialFulfillment: partialDeliveryState.isPartialFulfillment,
            shipQty: partialDeliveryState.shipQty,
            itemName: orders.find(o => o._id === partialDeliveryState.selectedOrderId)?.itemName,
            activeTab: "TO CHECK",
            userName: JSON.parse(localStorage.getItem("oms_user") || "{}")?.username || "Unknown User",
            transportName: deliveryData.transportName,
            transportRemark: deliveryData.transportRemark,
            deliveryDate: deliveryData.deliveryDate
          }),
        });

        if (res.ok) {
          // Same local-patch pattern as handleShipClick above - the PATCH
          // response already carries everything changed (either the
          // {updatedOriginal, newShippedOrder} split shape, or the single
          // updated order), so there's no need to refetch the whole list
          // (which was the "whole page reloads" feel on Direct Deliver).
          const result = await res.json();
          setShowDeliveryModal(false);
          setDeliveryData({
            transportName: "", transportRemark: "",
            deliveryDate: new Date().toISOString().split('T')[0]
          });
          setPartialDeliveryState(null);
          setSelectedOrderId(null);

          if (result?.newShippedOrder) {
            const updatedOriginal = result.updatedOriginal;
            setOrders(prev => {
              const withOriginalPatched = updatedOriginal
                ? prev.map(o => (o._id === updatedOriginal._id ? { ...o, ...updatedOriginal } : o))
                : prev;
              return [{ prQty: 0, opQty: 0, stockQty: 0, ...result.newShippedOrder }, ...withOriginalPatched];
            });
          } else if (result?._id) {
            setOrders(prev => prev.map(o => (o._id === result._id ? { ...o, ...result } : o)));
          } else {
            fetchOrders(); // unexpected response shape - fall back to a full refresh
          }
        } else {
          const errorData = await res.json();
          alert(errorData.error || "Split delivery failed");
        }
      } else {
        const res = await fetch(`/api/seller-orders/${selectedOrderId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            status: "DELIVERY",
            activeTab: "READY TO SHIP",
            transportName: deliveryData.transportName,
            transportRemark: deliveryData.transportRemark,
            deliveryDate: deliveryData.deliveryDate
          }),
        });

        if (res.ok) {
          setShowDeliveryModal(false);
          setDeliveryData({
            transportName: "", transportRemark: "",
            deliveryDate: new Date().toISOString().split('T')[0]
          });
          setSelectedOrderId(null);
          fetchOrders();
        }
      }
    } catch (err) {
      alert("Error saving delivery details");
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleEditDelivery = (order: any) => {
    setSelectedOrderId(order._id);
    setDeliveryData({
      transportName: order.transportName || "",
      transportRemark: order.transportRemark || "",
      deliveryDate: order.deliveryDate || new Date().toISOString().split('T')[0]
    });
    setShowDeliveryModal(true);
  };

  const submitReturn = async () => {
    if (isSubmitting) return;
    const orderToUpdate = orders.find(o => o._id === selectedOrderId);
    if (!orderToUpdate) return;

    // Safety check: Don't allow returning more than available
    if (returnQty > orderToUpdate.reQty) {
      return alert("Return quantity cannot exceed order quantity");
    }

    const isPartial = returnQty < orderToUpdate.reQty;
    setIsSubmitting(true);
    try {
      const res = await fetch(`/api/seller-orders/${selectedOrderId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          status: "RETURN ORDER",
          activeTab: "READY TO SHIP", // Tab context for stock logic
          reQty: returnQty,
          isPartial: isPartial,
          itemName: orderToUpdate.itemName,
          moveToCheck: moveToCheck
        }),
      });

      if (res.ok) {
        setShowReturnModal(false);
        setSelectedOrderId(null);
        setMoveToCheck(false);
        fetchOrders();

        const statusMessage = isPartial
          ? `Split Successful: ${returnQty} returned.`
          : "Order fully returned.";
        alert(moveToCheck ? `${statusMessage} New order created in TO CHECK.` : statusMessage);
      }
    } catch (err) {
      alert("Error processing return");
    }
    finally {
      setIsSubmitting(false);
    }
  };

  const handleMarkAsReceived = async (order: any) => {
    if (!window.confirm(`Add ${order.reQty} units of ${order.itemName} back to stock?`)) return;

    const session = localStorage.getItem("oms_user");
    const userData = session ? JSON.parse(session) : null;
    const Login_user = userData?.username || "Unknown User";

    try {
      const res = await fetch(`/api/seller-orders/${order._id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          status: "RETURN RECEIVED", // This status triggers the stock add
          activeTab: "RETURN ORDER",
          reQty: order.reQty,
          itemName: order.itemName,
          userName: Login_user,
          sellerName: order.instituteName
        }),
      });

      if (res.ok) {
        alert("Stock updated successfully!");
        fetchOrders(); // Refresh to show the updated status
      }
    } catch (error) {
      alert("System error");
    }
  };

  // Fired only by the explicit "Check Advance Matches" button click - never
  // automatically. One bulk search returns, per institute, an item card for
  // every item that has pending DELIVERY Advance entries AND eligible
  // official orders (TO CHECK / FULFILLED, not merged yet).
  const handleCheckAdvanceMatches = async () => {
    setShowAdvanceMatchModal(true);
    setAdvanceMatchGroups(null);
    setAdvInstitute("");
    setAdvInstituteSearch("");
    setAdvInstituteOpen(false);
    setAdvItemSearch("");
    setAdvOfficialSel({});
    setAdvUnticked({});
    setCheckingAdvanceMatch(true);
    try {
      const res = await fetch(`/api/seller-orders/advance-matches`);
      const data = await res.json();
      const groups = Array.isArray(data) ? data : [];
      setAdvanceMatchGroups(groups);
      setAdvInstitute(groups[0]?.instituteName || "");
    } catch (error) {
      alert("Failed to check advance matches");
      setShowAdvanceMatchModal(false);
    } finally {
      setCheckingAdvanceMatch(false);
    }
  };

  const closeAdvanceMatchModal = () => {
    setShowAdvanceMatchModal(false);
    setAdvanceMatchGroups(null);
    setAdvInstituteOpen(false);
  };

  // Ticked official orders of a card: explicit ticks, else the only one there is.
  const advOfficialsFor = (card: any): any[] => {
    const ids = advOfficialSel[card.key] ?? (card.officials.length === 1 ? [String(card.officials[0]._id)] : []);
    return card.officials.filter((o: any) => ids.includes(String(o._id)));
  };
  const advTickedFor = (card: any) =>
    card.advances.filter((a: any) => !advUnticked[`${card.key}|${a._id}`]);

  const handleMergeAdvanceCard = async (card: any) => {
    const officials = advOfficialsFor(card);
    const ticked = advTickedFor(card);
    if (officials.length === 0) { alert("Tick at least one official order"); return; }
    if (ticked.length === 0) { alert("Tick at least one advance order"); return; }

    const alloc = allocateAdvanceQty(officials, ticked);
    const officialLines = alloc.officials.map(x =>
      `• ${x.orderNo}: ${x.got === 0 ? "gets nothing, not changed" : `${x.got} of ${x.qty} ${card.unit}`}`);
    const advanceLines = alloc.advances.map(x =>
      `• ${x.orderNo}: ${x.use === 0 ? "not needed, stays pending" : x.left > 0 ? `${x.use} used, ${x.left} ${card.unit} stays pending` : `${x.use} used (fully merged, entry removed)`}`);
    const toDelivery = officials.filter((o: any, i: number) => o.status === "TO CHECK" && alloc.officials[i].got > 0).map((o: any) => o.orderNo);
    if (!window.confirm(
      `Merge these orders?\n\nOFFICIAL\n${officialLines.join("\n")}\n\nADVANCE\n${advanceLines.join("\n")}` +
      (toDelivery.length ? `\n\nWill be marked DELIVERY: ${toDelivery.join(", ")}` : "")
    )) return;

    setMergingPairKey(card.key);
    try {
      const res = await fetch("/api/seller-orders/merge", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ newOrderIds: officials.map((o: any) => String(o._id)), advanceOrderIds: ticked.map((a: any) => String(a._id)) }),
      });
      const data = await res.json();
      if (!res.ok) {
        alert(data.error || "Failed to merge orders");
        return;
      }

      const deleted = new Set<string>(data.deletedIds || []);
      const merged = new Map<string, any>((data.orders || []).map((o: any) => [String(o._id), o]));
      const updated = new Map<string, any>((data.updatedAdvances || []).map((u: any) => [String(u._id), u]));
      setOrders(prev => prev
        .filter(o => !deleted.has(String(o._id)))
        .map(o => {
          const id = String(o._id);
          if (merged.has(id)) return { ...o, ...merged.get(id), _id: o._id };
          const u = updated.get(id);
          return u ? { ...o, reQty: u.reQty, totalAmount: u.totalAmount, remark: u.remark } : o;
        })
      );

      // Merged official orders are never offered again; fully used
      // advances are gone, a partly used one keeps its remaining qty.
      setAdvanceMatchGroups(prev => {
        if (!prev) return prev;
        const next = prev
          .map(group => {
            const items = group.items
              .map((c: any) => c.key !== card.key ? c : {
                ...c,
                officials: c.officials.filter((o: any) => !merged.has(String(o._id))),
                advances: c.advances
                  .filter((a: any) => !deleted.has(String(a._id)))
                  .map((a: any) => updated.has(String(a._id)) ? { ...a, reQty: updated.get(String(a._id)).reQty } : a),
              })
              .filter((c: any) => c.officials.length > 0 && c.advances.length > 0);
            return { ...group, items, advanceCount: items.reduce((s: number, c: any) => s + c.advances.length, 0) };
          })
          .filter(group => group.items.length > 0);
        if (!next.some(g => g.instituteName === advInstitute)) setAdvInstitute(next[0]?.instituteName || "");
        return next;
      });
      setAdvOfficialSel(prev => { const n = { ...prev }; delete n[card.key]; return n; });
    } catch (error) {
      alert("Failed to merge orders");
    } finally {
      setMergingPairKey(null);
    }
  };

  interface Seller {
    _id?: string;
    buyerName?: string;
    instituteName?: string;
    mobile?: string;
    address?: string;
    place?: string;
  }

  // Resolves the Seller/Institute record for a challan group. Many orders
  // (GeM auto-imports especially - see SellerOrder.ts's sellerId comment)
  // never get a linked sellerId even though the institute was matched by
  // name, which used to leave the consignee's name (Seller.buyerName) off
  // the challan for those orders while linked ones showed it fine. Falling
  // back to a name match here means the contact name still shows as long as
  // *some* Seller record for that institute has it filled in.
  const findSellerInfo = (order: any, sellersList: any[]) => {
    if (order?.sellerId) {
      const bySellerId = sellersList.find(s => s._id === order.sellerId);
      if (bySellerId) return bySellerId;
    }
    const instituteQ = (order?.instituteName || "").trim().toLowerCase();
    if (instituteQ) {
      const byName = sellersList.find(s => (s.instituteName || "").trim().toLowerCase() === instituteQ);
      if (byName) return byName;
    }
    return {};
  };

  // Draws one buyer's challan (header, items table, transporter contact,
  // footer/terms) onto a given jsPDF doc at its current page. autoTable is
  // passed in rather than imported here since it's loaded on demand by the
  // caller (downloadDeliveryChallan) to keep it out of the page's main bundle.
  // A4 portrait (210 x 297 mm) with 14 mm side margins -> 182 mm content width.
  const CHALLAN_MARGIN = 14;
  const CHALLAN_CONTENT_W = 210 - CHALLAN_MARGIN * 2;
  const newChallanDoc = (jsPDF: any) => new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });

  const drawChallanPage = (doc: any, autoTable: any, sellerInfo: any, items: any[], companies: any[], formattedDate: string, transporters: any[]) => {
    const left = CHALLAN_MARGIN;
    const right = 210 - CHALLAN_MARGIN;

    doc.setTextColor(0, 0, 0);
    doc.setFontSize(20);
    doc.setFont("helvetica", "bold");
    doc.text("DELIVERY CHALLAN", 105, 20, { align: "center" });

    doc.setFontSize(10);
    doc.setFont("helvetica", "normal");
    doc.text(`Date: ${formattedDate}`, right, 28, { align: "right" });
    doc.setDrawColor(180);
    doc.setLineWidth(0.3);
    doc.line(left, 31, right, 31);

    doc.setFontSize(10);
    doc.text("To,", left, 38);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(11);
    const displayName = sellerInfo.buyerName || items[0]?.buyerName || 'Valued Customer';
    doc.text(`${displayName}`, left, 44);

    // Long addresses wrap inside the page width instead of running off it.
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8.5);
    const detailLines: string[] = [
      ...doc.splitTextToSize(`Institute: ${sellerInfo.instituteName || items[0]?.instituteName || 'N/A'}`, CHALLAN_CONTENT_W),
      ...doc.splitTextToSize(`Address: ${sellerInfo.address || '---'}`, CHALLAN_CONTENT_W),
      `Place: ${sellerInfo.place || '---'}`,
      `Mobile: ${sellerInfo.mobile || '---'}`,
    ];
    const lineH = 4.2;
    doc.text(detailLines, left, 50, { lineHeightFactor: 1.4 });
    const tableStartY = 50 + detailLines.length * lineH + 6;

    autoTable(doc, {
      startY: tableStartY,
      margin: { left, right: CHALLAN_MARGIN, bottom: 20 },
      tableWidth: CHALLAN_CONTENT_W,
      rowPageBreak: 'avoid',
      showHead: 'everyPage',
      // Fixed widths (sum = 182 mm) so short values like "21 NOS" or the
      // GeM contract number never break mid-word.
      columnStyles: {
        0: { cellWidth: 9, halign: 'center' },
        1: { cellWidth: 23 },
        2: { cellWidth: 34 },
        3: { cellWidth: 26 },
        4: { cellWidth: 14, halign: 'center' },
        5: { cellWidth: 38, fontSize: 7.5 },
        6: { cellWidth: 38 },
      },
      head: [['Sr.', 'Order No.', 'Item Name', 'Firm Name', 'Qty', 'Contract Info', 'Transport Details']],
      body: items.map((order: any, i: number) => {
        const company = companies.find(c => c.firmCode === order.firmCode);

        const orderDisplay = `${order.orderNo || 'N/A'}\n${order.createdAt
          ? formatDate(order.createdAt)
          : "N/A"}`;

        const contractDisplay = order.contractNo && order.contractNo !== 'N/A'
          ? `${order.contractNo}\n(${formatDate(order.contractDate, '')})`
          : '---';

        const transportDetails = order.transportName
          ? `${String(order.transportName).trim()}\nDate: ${formatDate(order.deliveryDate, '---')}` +
            (order.transportRemark ? `\nRemark: ${String(order.transportRemark).trim()}` : '')
          : 'Direct Delivery';

        return [
          i + 1,
          orderDisplay,
          order.itemName || 'N/A',
          company?.firmName || order.firm || 'N/A',
          `${order.reQty || 0} ${order.unit || ''}`,
          contractDisplay,
          transportDetails
        ];
      }),
      theme: 'grid',
      headStyles: { textColor: 20, fontStyle: 'bold', fontSize: 8.5 },
      styles: { fontSize: 8, cellPadding: 2, valign: 'middle', overflow: 'linebreak', textColor: 40 },
      didDrawCell: (data) => {
        if (data.section === 'body' && data.column.index === 5) {
          const order = items[data.row.index];
          if (order?.contractUrl) {
            doc.setTextColor(0, 0, 255);
            doc.link(data.cell.x, data.cell.y, data.cell.width, data.cell.height, { url: order.contractUrl });
          }
        }
      }
    });

    const tableBottomY = (doc as any).lastAutoTable.finalY || tableStartY;
    doc.setTextColor(0, 0, 0); // didDrawCell may have left it blue (contract link)

    const checkPageSpace = (currentY: number, requiredSpace: number) => {
      if (currentY + requiredSpace > 270) {
        doc.addPage();
        return 20;
      }
      return currentY;
    };

    // Transporter used for this delivery (order.transportName), with its
    // phone number(s) looked up from the Transporter directory.
    // One challan can now hold orders sent by different transporters (all of
    // an institute's orders share one table), so list each distinct one.
    let afterTableY = tableBottomY + 10;
    const transportNames = [...new Set(
      items.map((o: any) => (o.transportName || "").trim()).filter(Boolean)
    )] as string[];
    for (const transportName of transportNames) {
      afterTableY = checkPageSpace(afterTableY, 12);
      const transporterDoc = transporters.find((t: any) => (t.name || "").trim() === transportName);
      const contactLines = (transporterDoc?.contacts || [])
        .filter((c: any) => c.mobile)
        .map((c: any) => (c.person ? `${c.person}: ${c.mobile}` : c.mobile));

      doc.setFont("helvetica", "bold");
      doc.setFontSize(9);
      doc.text(`Transporter: ${transportName}`, 14, afterTableY);
      doc.setFont("helvetica", "normal");
      doc.setFontSize(8);
      doc.text(`Contact: ${contactLines.length > 0 ? contactLines.join(",  ") : "N/A"}`, 14, afterTableY + 5);
      afterTableY += 12;
    }

    let footerY = checkPageSpace(afterTableY + 3, 25);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(10);
    doc.line(146, footerY + 15, 196, footerY + 15);
    doc.text("Sign for Receiver", 171, footerY + 20, { align: "center" });

    footerY = checkPageSpace(footerY + 30, 40);

    doc.setFontSize(8);
    doc.setFont("helvetica", "bold");
    doc.text("Terms & Conditions:", 14, footerY);

    doc.setFont("helvetica", "normal");
    const terms = [
      "1. The goods must be checked compulsorily within 2 days of receipt. Any defect or complaint must be reported within this period.",
      "2. Damage or defects must be reported immediately.",
      "3. Communication for replacement must be immediate.",
      "4. Dispatch Dept Contact: +91 8200093336"
    ];

    doc.text(terms, 14, footerY + 5, { maxWidth: CHALLAN_CONTENT_W });
  };

  const challanDateStr = () => {
    const today = new Date();
    const dd = String(today.getDate()).padStart(2, '0');
    const mm = String(today.getMonth() + 1).padStart(2, '0');
    return `${dd}-${mm}-${today.getFullYear()}`;
  };

  // One challan (one table) per INSTITUTE, not per seller record - the same
  // institute's orders can be linked to different Seller records (e.g. an
  // older order on an older record), which used to split them into separate
  // challan pages.
  const groupOrdersBySeller = (orders: any[], sellersList: any[]): Record<string, any[]> =>
    orders.reduce((acc: any, order) => {
      const info = findSellerInfo(order, sellersList);
      const institute = String(info.instituteName || order.instituteName || "").trim().toLowerCase().replace(/\s+/g, " ");
      const key = institute || order.sellerId || order.buyerName || "unknown_seller";
      if (!acc[key]) acc[key] = [];
      acc[key].push(order);
      return acc;
    }, {});

  // WhatsApp caption sent with the Delivery Challan PDF - kept short on
  // purpose; all order/transport detail is in the attached PDF itself.
  const buildDcWhatsappMessage = (sellerInfo: any, items: any[]) => {
    const name = sellerInfo.buyerName || items[0]?.buyerName || "Sir/Madam";
    return [
      `Dear ${name},`,
      ``,
      `Please find attached the *Delivery Challan* for your order.`,
      ``,
      `Kindly check the goods within 2 days of receipt. If there is any damage or defect, please inform us immediately.`,
      `Dispatch Dept: +91 8200093336`,
      ``,
      `*DEV ENTERPRISE GROUPS (FIRMS)*`,
    ].join("\n");
  };

  // One WhatsApp per recipient: challan groups (one per seller record, so
  // the same institute can show up as several groups - e.g. orders linked to
  // different seller records / dates) are merged by WhatsApp number (falling
  // back to institute name), so an institute gets ONE message with ONE PDF.
  const groupChallansByRecipient = (challanGroups: any[][], sellersList: any[]) => {
    const byRecipient = new Map<string, { sellerInfo: any; groups: any[][] }>();
    for (const items of challanGroups) {
      const sellerInfo = findSellerInfo(items[0], sellersList);
      const digits = String(sellerInfo.whatsappNumber || "").replace(/\D/g, "").slice(-10);
      const key = digits || `name:${(sellerInfo.instituteName || items[0].instituteName || "").trim().toLowerCase()}`;
      const existing = byRecipient.get(key);
      if (existing) existing.groups.push(items);
      else byRecipient.set(key, { sellerInfo, groups: [items] });
    }
    return [...byRecipient.values()];
  };

  // Builds one PDF (one challan page per group, same layout as the
  // download) for a single recipient.
  const buildRecipientChallanPdf = (jsPDF: any, autoTable: any, groups: any[][], sellersList: any[], companies: any[], formattedDate: string) => {
    const doc = newChallanDoc(jsPDF);
    groups.forEach((items, i) => {
      if (i > 0) doc.addPage();
      drawChallanPage(doc, autoTable, findSellerInfo(items[0], sellersList), items, companies, formattedDate, transporters);
    });
    return doc;
  };

  const pdfBase64Of = (doc: any): string => {
    const dataUri: string = doc.output("datauristring");
    return dataUri.slice(dataUri.indexOf("base64,") + "base64,".length);
  };

  // Records each challan (status shows on Courier Tracking) and hands it to
  // the DEV WA Bulk Sender Chrome extension, which sends it from the user's
  // WhatsApp Web tab; Sent/Failed is written back by WaExtensionSync.
  const [sendingDcWhatsapp, setSendingDcWhatsapp] = useState(false);
  const queueDcWhatsapp = async (
    entries: { sellerInfo: any; items: any[]; pdfBase64: string; fileName: string; formattedDate: string }[]
  ) => {
    const currentUsername = JSON.parse(localStorage.getItem("oms_user") || "{}")?.username || "";
    const waItems: WaItem[] = [];
    const skipped: string[] = [];
    let queuedCount = 0;

    for (const { sellerInfo, items, pdfBase64, fileName, formattedDate } of entries) {
      const instituteName = sellerInfo.instituteName || items[0].instituteName || items[0].buyerName || "Unknown Institute";
      const whatsappNumber = (sellerInfo.whatsappNumber || "").trim();
      if (!whatsappNumber) {
        skipped.push(`${instituteName} (no WhatsApp number)`);
        continue;
      }

      const res = await fetch("/api/delivery-challan/queue-whatsapp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          instituteName,
          whatsappNumber,
          sellerId: sellerInfo._id || items[0].sellerId || null,
          orderNos: items.map((o: any) => o.orderNo),
          fileName,
          pdfBase64,
          requestedBy: currentUsername,
        }),
      });

      if (res.ok) {
        const data = await res.json();
        waItems.push({
          phone: whatsappNumber,
          name: instituteName,
          msg: buildDcWhatsappMessage(sellerInfo, items),
          files: [{ name: fileName, type: "application/pdf", dataUrl: `data:application/pdf;base64,${pdfBase64}` }],
          ref: `dc|${data.id}`,
        });
      } else {
        const err = await res.json().catch(() => ({}));
        skipped.push(`${instituteName} (${err.error || "queue failed"})`);
      }
    }

    if (waItems.length > 0) {
      try {
        const r = await enqueueWa(waItems);
        if (r.ok) queuedCount = r.queued ?? waItems.length;
        else skipped.push(`Extension error: ${r.error || "queue failed"} (send again with 'Send' on the Courier Tracking page)`);
        if (r.warning) skipped.push(`Note: ${r.warning}`);
      } catch (e: any) {
        skipped.push(`Extension error: ${e.message} (send again with 'Send' on the Courier Tracking page)`);
      }
    }

    let message = queuedCount > 0
      ? `✓ Delivery Challan WhatsApp queued for ${queuedCount} institute(s) - the WhatsApp Web tab sends them one by one.`
      : "Nothing was sent on WhatsApp.";
    if (skipped.length > 0) message += `\n\nSkipped: ${skipped.join(", ")}`;
    alert(message);
  };

  const downloadDeliveryChallan = async (filteredOrders: any[], sellers: any[], companies: any[], selectedOrderIds: string[] = []) => {
    const activeOrders = selectedOrderIds.length > 0
      ? filteredOrders.filter(order => selectedOrderIds.includes(order._id))
      : filteredOrders;

    if (!activeOrders || activeOrders.length === 0) {
      alert("No orders selected to download.");
      return;
    }

    const [{ default: jsPDF }, { default: autoTable }] = await Promise.all([
      import("jspdf"),
      import("jspdf-autotable"),
    ]);

    const doc = newChallanDoc(jsPDF);
    const formattedDate = challanDateStr();
    const groupedBySeller = groupOrdersBySeller(activeOrders, sellers);
    const groupKeys = Object.keys(groupedBySeller).filter((k) => groupedBySeller[k]?.length);

    let fileNameBase = "Delivery_Challan";

    groupKeys.forEach((groupKey, index) => {
      const items = groupedBySeller[groupKey];
      if (index > 0) doc.addPage();
      const sellerInfo = findSellerInfo(items[0], sellers);
      if (index === 0) {
        fileNameBase = sellerInfo.instituteName || sellerInfo.buyerName || items[0].buyerName || "Challan";
      }
      drawChallanPage(doc, autoTable, sellerInfo, items, companies, formattedDate, transporters);
    });

    const safeName = fileNameBase.replace(/[^a-z0-9]/gi, '_');
    const downloadName = `Challan_${safeName}_${formattedDate}.pdf`;
    doc.save(downloadName);
    // Download only. Sending to WhatsApp is the separate "Send DC WhatsApp"
    // button, so downloading a challan never messages an institute.
  };

  // "Send DC WhatsApp" button - same as above but without downloading, and
  // with a confirm (it can target the whole filtered list when nothing is
  // ticked). One single-institute PDF per seller.
  const sendDeliveryChallanWhatsapp = async (
    filteredOrders: any[],
    sellers: any[],
    companies: any[],
    selectedOrderIds: string[] = []
  ) => {
    const activeOrders = selectedOrderIds.length > 0
      ? filteredOrders.filter(order => selectedOrderIds.includes(order._id))
      : filteredOrders;

    if (!activeOrders || activeOrders.length === 0) {
      alert("No orders selected to send.");
      return;
    }

    setSendingDcWhatsapp(true);
    try {
      if (!(await pingWaExtension())) {
        alert(WA_EXTENSION_MISSING_MSG);
        return;
      }

      const [{ default: jsPDF }, { default: autoTable }] = await Promise.all([
        import("jspdf"),
        import("jspdf-autotable"),
      ]);

      const formattedDate = challanDateStr();
      const groupedBySeller = groupOrdersBySeller(activeOrders, sellers);
      const recipients = groupChallansByRecipient(
        Object.values(groupedBySeller).filter((items) => items?.length),
        sellers
      );

      const instituteNames = recipients.map(({ sellerInfo, groups }) =>
        sellerInfo.instituteName || groups[0][0].instituteName || groups[0][0].buyerName || "Unknown Institute"
      );
      const preview = instituteNames.slice(0, 15).join(", ") + (instituteNames.length > 15 ? ` ... +${instituteNames.length - 15} more` : "");
      const scopeNote = selectedOrderIds.length > 0
        ? `${activeOrders.length} selected order(s)`
        : `NO ORDER SELECTED - ALL ${activeOrders.length} order(s) in the list`;
      if (!confirm(`Delivery Challan WhatsApp will go to ${instituteNames.length} institute(s) from ${scopeNote}:\n\n${preview}\n\nSend?`)) {
        return;
      }

      const entries = recipients.map(({ sellerInfo, groups }) => {
        const doc = buildRecipientChallanPdf(jsPDF, autoTable, groups, sellers, companies, formattedDate);
        const name = (sellerInfo.instituteName || groups[0][0].instituteName || groups[0][0].buyerName || "Challan").replace(/[^a-z0-9]/gi, '_');
        return { sellerInfo, items: groups.flat(), pdfBase64: pdfBase64Of(doc), fileName: `Challan_${name}_${formattedDate}.pdf`, formattedDate };
      });
      await queueDcWhatsapp(entries);
    } finally {
      setSendingDcWhatsapp(false);
    }
  };

  const handleExportSellingReport = async () => {
    let allRows: any[];
    setFetchingAll(true);
    try {
      allRows = await fetchAllMatching();
    } catch (err) {
      console.error("Selling report fetch failed", err);
      alert("Could not load orders for the report. Please try again.");
      return;
    } finally {
      setFetchingAll(false);
    }
    const reportData = allRows.map((order) => {
      return {
        "Order No": order.orderNo,
        "Order Date": order.createdAt
          ? formatDate(order.createdAt)
          : "N/A",
        "Firm Name": order.firmCode || "N/A",
        "Buyer Name": order.instituteName || "N/A",
        "Category": order.category || "N/A",
        "Item Name": order.itemName || "N/A",
        "SKU": order.sku || "N/A",
        "Order Qty": order.reQty || 0,
        "Unit": order.unit || "",
        "Rate": order.rate || 0,
        "Total Amount": order.totalAmount || 0,
        "Payment Status": order.isPaid ? "PAID" : "UNPAID",
        "Order Status": order.status || "PENDING",
        "Remark": order.remark || ""
      };
    });

    if (reportData.length === 0) {
      alert("No data available to export with current filters.");
      return;
    }

    const XLSX = await import("xlsx");
    const ws = XLSX.utils.json_to_sheet(reportData);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Selling Report");

    const fileName = `Selling_Report_${formatDate(new Date())}.xlsx`;
    XLSX.writeFile(wb, fileName);
  };

  // Total for the active tab under the current filters - from the server,
  // since only the loaded pages are in `orders`.
  const tabTotalCount = tabCounts?.[activeTab] ?? filteredOrders.length;
  const tabTotalAmount = tabAmounts[activeTab] ?? filteredOrders.reduce((sum, item) => sum + (Number(item.totalAmount) || 0), 0);
  const showSkeleton = listLoading;

  return (
    <BlockGuard
      permission="addOrder"
      fallback={
        <div className="flex flex-col items-center gap-2 m-4 p-4 border border-red-200 rounded-xl bg-red-50 text-center">
          <p className="text-red-500 font-bold uppercase">You have no Access for this Page.</p>
          <Link
            href="/dashboard"
            className="text-sm bg-slate-900 text-white px-4 py-2 mt-4 rounded-lg hover:bg-slate-800 transition-all"
          >
            Go to Dashboard
          </Link>
        </div>
      }
    >
      <div className="p-4 max-w-full mx-auto space-y-6">
      {/* Search and Header */}
      <div className="flex flex-col gap-6 mb-6">
        {/* Row 1: Title and Add Button */}
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="flex items-center gap-4">
            <button
              onClick={() => router.back()}
              title="Go Back"
              className="p-3 text-slate-500 hover:text-blue-600 transition-all bg-slate-100 hover:bg-blue-50 rounded-xl border border-slate-200 shadow-sm active:scale-95 flex items-center justify-center"
            >
              <FiArrowLeft size={18} />
            </button>
            <div>
              <h1 className="text-2xl font-black uppercase tracking-tight text-slate-800">Orders Management</h1>
              <p className="text-blue-600 text-[10px] font-black tracking-widest uppercase">Sales Control Panel</p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {!ordersLoadedAll && (
              <button
                onClick={() => fetchOrders(true)}
                disabled={loadingAllOrders}
                className="bg-amber-600 hover:bg-amber-700 disabled:opacity-50 text-white font-black uppercase tracking-widest text-[9px] sm:text-[10px] px-4 sm:px-6 py-2.5 sm:py-3 rounded-xl transition-all shadow-lg shadow-amber-200 shrink-0"
              >
                {loadingAllOrders ? "Loading..." : "Load All Orders"}
              </button>
            )}
            <div className="relative" ref={quickActionsRef}>
              <button
                onClick={() => setShowQuickActions((prev) => !prev)}
                className="bg-blue-600 hover:bg-blue-700 text-white font-black uppercase tracking-widest text-[9px] sm:text-[10px] px-4 sm:px-6 py-2.5 sm:py-3 rounded-xl transition-all shadow-lg shadow-blue-200 flex items-center gap-2"
              >
                Quick Actions
                <FiChevronDown size={14} className={`transition-transform ${showQuickActions ? "rotate-180" : ""}`} />
              </button>
              {showQuickActions && (
                <div className="absolute right-0 mt-2 w-56 bg-white rounded-xl border border-slate-200 shadow-xl z-50 overflow-hidden">
                  <button
                    onClick={() => { setShowOrderModal(true); setShowQuickActions(false); }}
                    className="w-full text-left px-4 py-3 text-[11px] font-black uppercase tracking-wide text-slate-700 hover:bg-blue-50 hover:text-blue-700 transition-colors border-b border-slate-100"
                  >
                    Add New Order
                  </button>
                  <button
                    onClick={() => { setIsRequestModalOpen(true); setShowQuickActions(false); }}
                    className="w-full text-left px-4 py-3 text-[11px] font-black uppercase tracking-wide text-slate-700 hover:bg-blue-50 hover:text-blue-700 transition-colors border-b border-slate-100"
                  >
                    Add Purchase Req
                  </button>
                  <button
                    onClick={() => { setIsAddItemModalOpen(true); setShowQuickActions(false); }}
                    title="Shortcut: Ctrl+Shift+A"
                    className="w-full text-left px-4 py-3 text-[11px] font-black uppercase tracking-wide text-slate-700 hover:bg-blue-50 hover:text-blue-700 transition-colors border-b border-slate-100 flex items-center gap-1.5"
                  >
                    <FiPlus size={13} /> Add New Item
                  </button>
                  <button
                    onClick={() => { handleCheckAdvanceMatches(); setShowQuickActions(false); }}
                    className="w-full text-left px-4 py-3 text-[11px] font-black uppercase tracking-wide text-slate-700 hover:bg-blue-50 hover:text-blue-700 transition-colors border-b border-slate-100"
                  >
                    Check Advance Match
                  </button>
                  <button
                    onClick={() => { setShowRemainingOrderModal(true); setShowQuickActions(false); }}
                    className="w-full text-left px-4 py-3 text-[11px] font-black uppercase tracking-wide text-slate-700 hover:bg-blue-50 hover:text-blue-700 transition-colors"
                  >
                    Remaining Order
                  </button>
                  <button
                    onClick={() => {
                      setLabelMode(prev => !prev);
                      setLabelSelected(new Set());
                      setShowQuickActions(false);
                    }}
                    className="w-full text-left px-4 py-3 text-[11px] font-black uppercase tracking-wide text-slate-700 hover:bg-blue-50 hover:text-blue-700 transition-colors border-t border-slate-100"
                  >
                    {labelMode ? "Cancel Print Labels" : "🏷️ Print Labels"}
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Row 2: The New Filter Grid */}
        <div className="grid grid-cols-2 md:grid-cols-7 gap-3 bg-slate-50 p-4 rounded-2xl border border-slate-200 shadow-sm">
          <div className="flex flex-col gap-1">
            <label className="text-[9px] font-black text-slate-400 uppercase tracking-tighter ml-1">Item Name</label>
            <input
              type="text" placeholder="Filter Item..."
              className="px-3 py-2 bg-white border border-slate-200 rounded-lg text-xs font-bold outline-none focus:ring-2 focus:ring-blue-500"
              value={filters.itemName}
              onChange={(e) => setFilters({ ...filters, itemName: e.target.value })}
            />
          </div>
          <div className="flex flex-col gap-1">
            <label className="text-[9px] font-black text-slate-400 uppercase tracking-tighter ml-1">Category</label>
            <input
              type="text" placeholder="Filter Category..."
              className="px-3 py-2 bg-white border border-slate-200 rounded-lg text-xs font-bold outline-none focus:ring-2 focus:ring-blue-500"
              value={filters.category}
              onChange={(e) => setFilters({ ...filters, category: e.target.value })}
            />
          </div>
          <div className="flex flex-col gap-1">
            <label className="text-[9px] font-black text-slate-400 uppercase tracking-tighter ml-1">Firm / Party</label>
            <input
              type="text" placeholder="Filter Firm or Party..."
              className="px-3 py-2 bg-white border border-slate-200 rounded-lg text-xs font-bold outline-none focus:ring-2 focus:ring-blue-500"
              value={filters.firm}
              onChange={(e) => setFilters({ ...filters, firm: e.target.value })}
            />
          </div>
          <div className="flex flex-col gap-1">
            <label className="text-[9px] font-black text-slate-400 uppercase tracking-tighter ml-1">Buyer Name</label>
            <input
              type="text" placeholder="Filter Buyer..."
              className="px-3 py-2 bg-white border border-slate-200 rounded-lg text-xs font-bold outline-none focus:ring-2 focus:ring-blue-500"
              value={filters.buyerName}
              onChange={(e) => setFilters({ ...filters, buyerName: e.target.value })}
            />
          </div>
          <div className="flex flex-col gap-1">
            <label className="text-[9px] font-black text-slate-400 uppercase tracking-tighter ml-1">Contract</label>
            <input
              type="text" placeholder="Filter Contract..."
              className="px-3 py-2 bg-white border border-slate-200 rounded-lg text-xs font-bold outline-none focus:ring-2 focus:ring-blue-500"
              value={filters.contractNo}
              onChange={(e) => setFilters({ ...filters, contractNo: e.target.value })}
            />
          </div>
          <div className="flex flex-col gap-1 col-span-2 md:col-span-1">
            <label className="text-[9px] font-black text-slate-400 uppercase tracking-tighter ml-1">Order Date</label>
            <div className="flex flex-wrap gap-2">
              <input
                type="date"
                value={filters.startDate}
                onChange={(e) => setFilters({ ...filters, startDate: e.target.value })}
                className="flex-1 min-w-0 px-3 py-2 bg-white border border-slate-200 rounded-lg text-xs font-bold outline-none focus:ring-2 focus:ring-blue-500"
                placeholder="From Date"
              />
              <input
                type="date"
                value={filters.endDate}
                onChange={(e) => setFilters({ ...filters, endDate: e.target.value })}
                className="flex-1 min-w-0 px-3 py-2 bg-white border border-slate-200 rounded-lg text-xs font-bold outline-none focus:ring-2 focus:ring-blue-500"
                placeholder="To Date"
              />
            </div>

          </div>
          {/* Secured horizontal row container without forcing structural off-screen floating */}
          {/* This wrapper ensures the buttons stay grouped together and aligns them to the far right */}
          <div className="w-full col-span-2 md:col-span-1 flex flex-row items-center justify-end gap-2 mt-2 md:mt-0">
            
            <div className="flex flex-row items-center gap-2 border border-slate-100 bg-slate-50/50 p-1 rounded-xl">
              {/* Reset Filter Button */}
              <button
                onClick={clearFilters}
                type="button"
                className="flex items-center justify-center px-4 py-2 text-xs font-black uppercase tracking-wider text-red-600 bg-white hover:bg-red-50 border border-red-100 rounded-lg transition-all active:scale-95 cursor-pointer shadow-sm"
              >
                Reset
              </button>

              {/* Live Data Reload Button */}
              <button
                type="button"
                disabled={reloading}
                onClick={handleRefreshAll}
                className="flex items-center justify-center gap-2 px-4 py-2 text-xs font-black uppercase tracking-wider text-blue-600 bg-white hover:bg-blue-50 border border-blue-100 disabled:opacity-40 rounded-lg transition-all active:scale-95 cursor-pointer shadow-sm"
                title="Refresh Live Orders"
              >
                <LuRefreshCw className={`w-3.5 h-3.5 ${reloading ? "animate-spin text-blue-500" : "text-blue-600"}`} />
                
              </button>
            </div>

          </div>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex overflow-x-auto gap-1 no-scrollbar border-b border-slate-200">
        {TABS.map((tab) => (
          <button
            key={tab}
            onClick={() => setActiveTab(tab)}
            className={`px-5 py-3 rounded-t-xl text-[12px] font-black tracking-wide transition-all whitespace-nowrap ${activeTab === tab ? "bg-slate-900 text-white shadow-md" : "bg-slate-50 text-slate-500 hover:bg-slate-200"}`}
          >
            {tab}
            {tabCounts && (
              <span className={`ml-1.5 text-[10px] font-bold ${activeTab === tab ? "text-slate-300" : "text-slate-400"}`}>
                {tabCounts[tab] ?? 0}
              </span>
            )}
          </button>
        ))}
        <div className="flex-1" />
        {labelMode && labelSelected.size > 0 && (
          <div className="flex items-center gap-2 mb-1 mr-2">
            <button
              onClick={() => setShowLabelModal(true)}
              className="flex items-center px-4 py-2 bg-slate-900 text-white rounded-sm font-black text-[10px] uppercase tracking-widest hover:bg-slate-700 transition-all active:scale-95 cursor-pointer"
            >
              🏷️ Print Labels ({labelSelected.size})
            </button>
            <button
              onClick={() => setLabelSelected(new Set())}
              className="flex items-center px-3 py-2 bg-slate-100 text-slate-600 rounded-sm font-black text-[10px] uppercase tracking-widest hover:bg-slate-200 transition-all active:scale-95 cursor-pointer"
            >
              Clear selection
            </button>
          </div>
        )}
        {activeTab === "ALL" && (
          <button
            onClick={handleExportSellingReport}
            disabled={fetchingAll}
            className="flex items-center px-4 py-2 bg-green-600 text-white rounded-sm font-black text-[10px] uppercase tracking-widest hover:bg-green-700 disabled:opacity-50 transition-all active:scale-95"
          >
            <FiDownload className="mr-2 text-sm" /> {fetchingAll ? "Preparing..." : "Selling Report"}
          </button>
        )}
        {activeTab === "DELIVERY" && (
          // <button
          //   onClick={() => downloadDeliveryChallan(filteredOrders, sellers as any[], companies as any[])}
          //   className="flex items-center px-4 justify-end py-2 bg-red-600 text-white rounded-sm font-black text-[10px] uppercase tracking-widest hover:bg-red-700 transition-all active:scale-95 mb-1"
          // >
          //   <FiDownload className="text-xl" /> Download Challan
          // </button>
          <div className="flex items-center gap-2 mb-1">
            <button
              onClick={() => withAllMatching(async (allRows) => {
                const sellersList = await ensureSellers();
                // Ticked rows are always among the loaded ones; "Download All"
                // needs every matching order, not just the loaded pages.
                await downloadDeliveryChallan(selectedOrderIds.length > 0 ? filteredOrders : allRows, sellersList, companies as any[], selectedOrderIds);
              })}
              disabled={sendingDcWhatsapp || fetchingAll}
              className="flex items-center px-4 justify-end py-2 bg-red-600 text-white rounded-sm font-black text-[10px] uppercase tracking-widest hover:bg-red-700 disabled:opacity-50 transition-all active:scale-95"
            >
              <FiDownload className="text-xl mr-1" />
              {selectedOrderIds.length > 0
                ? `Download Checked (${selectedOrderIds.length}) Items`
                : fetchingAll ? "Preparing..." : `Download All (${tabTotalCount}) Items`
              }
            </button>
            <button
              onClick={() => withAllMatching(async (allRows) => {
                const sellersList = await ensureSellers();
                await sendDeliveryChallanWhatsapp(selectedOrderIds.length > 0 ? filteredOrders : allRows, sellersList, companies as any[], selectedOrderIds);
              })}
              disabled={sendingDcWhatsapp || fetchingAll}
              className="flex items-center px-4 justify-end py-2 bg-emerald-600 text-white rounded-sm font-black text-[10px] uppercase tracking-widest hover:bg-emerald-700 disabled:opacity-50 transition-all active:scale-95"
            >
              <FiSend className="text-lg mr-1" />
              {sendingDcWhatsapp ? "Sending..." : "Send DC WhatsApp"}
            </button>
          </div>
        )}
        {activeTab === "READY TO SHIP" && selectedOrderIds.length > 0 && (
          <button
            onClick={() => {
              setIsBulkDelivery(true);
              setDeliveryData({
                transportName: "",
                transportRemark: "",
                deliveryDate: new Date().toISOString().split('T')[0]
              });
              setShowDeliveryModal(true);
            }}
            className="flex items-center px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-sm font-black text-[10px] uppercase tracking-widest transition-all active:scale-95 mb-1 mr-2 cursor-pointer"
          >
            <FiTruck className="text-sm mr-1.5" /> Bulk Deliver ({selectedOrderIds.length})
          </button>
        )}
        {activeTab === "TO CHECK" && (
          <div className="flex items-center gap-2 mb-1">
            <button
              onClick={() => {
                setSelectMode(prev => !prev);
                setSelectedOrderIds([]);
              }}
              className={`flex items-center px-4 py-2 rounded-sm font-black text-[10px] uppercase tracking-widest transition-all active:scale-95 ${selectMode ? "bg-slate-700 text-white hover:bg-slate-800" : "bg-blue-600 text-white hover:bg-blue-700"}`}
            >
              {selectMode ? "Cancel Select" : "Select Items"}
            </button>
            {selectMode && selectedOrderIds.length > 0 && (
              <button
                onClick={openBulkCheckModal}
                className="flex items-center px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-sm font-black text-[10px] uppercase tracking-widest transition-all active:scale-95"
              >
                <FiTruck className="text-sm mr-1.5" /> Bulk Update ({selectedOrderIds.length})
              </button>
            )}
          </div>
        )}
      </div>

      {/* Table Container */}
      <div className="bg-white rounded-lg border border-slate-200 shadow-sm overflow-x-auto">
        <table className="w-full text-left border-collapse min-w-full">
          <thead className="bg-slate-100 border-b border-slate-200">
            <tr className="divide-x divide-slate-200">
              {labelMode && (
              <th className="px-2 py-3 text-[12px] font-bold uppercase text-slate-600 w-10 text-center">
                <input
                  type="checkbox"
                  className="w-4 h-4 rounded border-slate-300 text-slate-900 cursor-pointer"
                  title="Select all (current filtered rows) for label printing"
                  checked={filteredOrders.length > 0 && filteredOrders.every(o => labelSelected.has(o._id))}
                  disabled={fetchingAll}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    // Whole filtered set (all pages), same as before pagination.
                    withAllMatching((allRows) => toggleLabelSelectAll(allRows, checked));
                  }}
                />
                <span className="block text-[9px] font-bold text-slate-400">Select</span>
              </th>
              )}
              {activeTab === "ALL" && <th className="px-2 py-3 text-[12px] font-bold uppercase text-slate-600 w-10 text-center">Paid</th>}
              {activeTab === "DELIVERY" && <th className="px-2 py-3 text-[12px] font-bold uppercase text-slate-600 w-10 text-center"> </th>}
              {activeTab === "READY TO SHIP" && (
                <th className="px-2 py-3 text-[12px] font-bold uppercase text-slate-600 w-10 text-center">
                  <input
                    type="checkbox"
                    className="w-4 h-4 rounded border-slate-300 text-emerald-600 cursor-pointer"
                    checked={visibleOrders.length > 0 && visibleOrders.every(o => selectedOrderIds.includes(o._id))}
                    onChange={(e) => {
                      if (e.target.checked) {
                        const visibleIds = visibleOrders.map(o => o._id);
                        setSelectedOrderIds(prev => Array.from(new Set([...prev, ...visibleIds])));
                      } else {
                        const visibleIds = visibleOrders.map(o => o._id);
                        setSelectedOrderIds(prev => prev.filter(id => !visibleIds.includes(id)));
                      }
                    }}
                  />
                </th>
              )}
              {activeTab === "TO CHECK" && selectMode && (
                <th className="px-2 py-3 text-[12px] font-bold uppercase text-slate-600 w-10 text-center">
                  <input
                    type="checkbox"
                    className="w-4 h-4 rounded border-slate-300 text-emerald-600 cursor-pointer"
                    checked={visibleOrders.length > 0 && visibleOrders.every(o => selectedOrderIds.includes(o._id))}
                    onChange={(e) => {
                      if (e.target.checked) {
                        const visibleIds = visibleOrders.map(o => o._id);
                        setSelectedOrderIds(prev => Array.from(new Set([...prev, ...visibleIds])));
                      } else {
                        const visibleIds = visibleOrders.map(o => o._id);
                        setSelectedOrderIds(prev => prev.filter(id => !visibleIds.includes(id)));
                      }
                    }}
                  />
                </th>
              )}
              <th className="px-3 py-3 text-[12px] font-bold uppercase text-slate-600">Order No</th>
              {/* <th className="px-3 py-3 text-[12px] font-bold uppercase text-slate-600">Date</th> */}
              <th className="px-3 py-3 text-[12px] font-bold uppercase text-slate-600">Firm</th>
              <th className="px-3 py-3 text-[12px] font-bold uppercase text-slate-600">Buyer</th>
              <th className="px-3 py-3 text-[12px] font-bold uppercase text-slate-600">Cat.</th>
              <th className="px-3 py-3 text-[12px] font-bold uppercase text-slate-600">Item Details</th>
              <th className="px-3 py-3 text-[12px] font-bold uppercase text-slate-600">Contract</th>

              <th className="px-3 py-3 text-[12px] font-bold uppercase text-slate-600 text-center">O-Qty</th>
              <th className="px-3 py-3 text-[12px] font-bold uppercase text-slate-600 text-right">Rate</th>
              <th className="px-3 py-3 text-[12px] font-bold uppercase text-slate-600 text-right">Total</th>
              <th className="px-3 py-3 text-[11px] font-bold uppercase text-slate-600 text-left">Remark</th>
              {activeTab === "DELIVERY" && <th className="px-3 py-3 text-[12px] font-bold uppercase text-emerald-600">Delivery Info</th>}
              <th className="px-3 py-3 text-[12px] font-bold uppercase text-slate-600 text-center">Status</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 text-[11px]">
            {showSkeleton && Array.from({ length: 10 }).map((_, i) => (
              <tr key={`skeleton-${i}`} className="animate-pulse">
                <td colSpan={20} className="px-3 py-3">
                  <div className="flex items-center gap-4">
                    <div className="h-3 w-16 bg-slate-200 rounded" />
                    <div className="h-3 w-20 bg-slate-200 rounded" />
                    <div className="h-3 w-28 bg-slate-100 rounded" />
                    <div className="h-3 w-20 bg-slate-100 rounded" />
                    <div className="h-3 flex-1 bg-slate-200 rounded" />
                    <div className="h-3 w-32 bg-slate-100 rounded" />
                    <div className="h-3 w-12 bg-slate-200 rounded" />
                    <div className="h-3 w-14 bg-slate-100 rounded" />
                    <div className="h-3 w-16 bg-slate-200 rounded" />
                    <div className="h-3 w-24 bg-slate-100 rounded" />
                    <div className="h-4 w-20 bg-slate-200 rounded-full" />
                  </div>
                </td>
              </tr>
            ))}
            {!showSkeleton && visibleOrders.length === 0 && (
              <tr>
                <td colSpan={20} className="px-3 py-10 text-center text-slate-400 font-bold text-xs uppercase">No orders found</td>
              </tr>
            )}
            {!showSkeleton && visibleOrders.map((order) => (
              <tr key={order._id} className="hover:bg-slate-50 transition-colors divide-x divide-slate-100">
                {labelMode && (
                <td className="px-2 py-2 text-center">
                  <input
                    type="checkbox"
                    className="w-4 h-4 rounded border-slate-300 text-slate-900 cursor-pointer"
                    checked={labelSelected.has(order._id)}
                    onChange={() => toggleLabelSelect(order)}
                    title="Select for label printing"
                  />
                </td>
                )}
                {activeTab === "ALL" && (
                  <td className="px-2 py-2 text-center">
                    <input
                      type="checkbox"
                      className="w-4 h-4 rounded border-slate-300 text-emerald-600 cursor-not-allowed opacity-70"
                      checked={order.isPaid || false}
                      disabled
                      readOnly
                      title="Set by confirming the payment in Bank Reconciliation - not editable here"
                    />
                  </td>
                )}
                {activeTab === "DELIVERY" && (
                  <td className="px-2 py-2 text-center">
                    <input
                      type="checkbox"
                      className="w-4 h-4 rounded border-slate-300 text-emerald-600 cursor-pointer"
                      checked={selectedOrderIds.includes(order._id)}
                      onChange={(e) => {
                        if (e.target.checked) {
                          setSelectedOrderIds([...selectedOrderIds, order._id]);
                        } else {
                          setSelectedOrderIds(selectedOrderIds.filter(id => id !== order._id));
                        }
                      }}
                    />
                  </td>
                )}
                {activeTab === "READY TO SHIP" && (
                  <td className="px-2 py-2 text-center">
                    <input
                      type="checkbox"
                      className="w-4 h-4 rounded border-slate-300 text-emerald-600 cursor-pointer"
                      checked={selectedOrderIds.includes(order._id)}
                      onChange={(e) => {
                        if (e.target.checked) {
                          setSelectedOrderIds([...selectedOrderIds, order._id]);
                        } else {
                          setSelectedOrderIds(selectedOrderIds.filter(id => id !== order._id));
                        }
                      }}
                    />
                  </td>
                )}
                {activeTab === "TO CHECK" && selectMode && (
                  <td className="px-2 py-2 text-center">
                    <input
                      type="checkbox"
                      className="w-4 h-4 rounded border-slate-300 text-emerald-600 cursor-pointer"
                      checked={selectedOrderIds.includes(order._id)}
                      onChange={(e) => {
                        if (e.target.checked) {
                          setSelectedOrderIds([...selectedOrderIds, order._id]);
                        } else {
                          setSelectedOrderIds(selectedOrderIds.filter(id => id !== order._id));
                        }
                      }}
                    />
                  </td>
                )}

                <td className="px-3 py-2 font-black text-blue-600 max-w-20">{order.orderNo}
                  <LinkedTaskButton
                    className="ml-0.5 align-middle"
                    prefill={{
                      title: `Order ${order.orderNo}: ${order.itemName || ""}`.trim(),
                      category: "ORDER",
                      links: { sellerOrderId: order._id, gemOrderNo: order.orderNo, buyerName: order.instituteName },
                    }}
                  />
                  {order.labelPrinted && (
                    <span
                      className="ml-1 text-[10px]"
                      title={order.labelPrintedAt ? `Label printed ${formatDateTime(order.labelPrintedAt)}` : "Label printed"}
                    >🏷️</span>
                  )}
                  <span className="text-[9px] font-bold text-slate-800 block">
                    {order.createdAt
                      ? formatDate(order.createdAt)
                      : "N/A"}
                  </span>
                </td>

                <td className="px-3 py-2 max-w-28">
                  <div className="font-black text-slate-800 uppercase truncate leading-tight">{order.firmCode}</div>
                  {order.subParty && (
                    <div className="text-[9px] font-bold text-slate-400 lowercase truncate leading-tight">{order.subParty}</div>
                  )}
                  {order.createdBy && (
                    <div
                      className="text-[9px] font-bold text-blue-500 truncate leading-tight"
                      title={`Added by ${order.createdBy}${order.createdAt ? ` on ${formatDateTime(order.createdAt)}` : ""}`}
                    >
                      by {order.createdBy}
                    </div>
                  )}
                  {order.isAdvance && !order.merged && (
                    <div className="text-[8px] font-black text-amber-600 uppercase tracking-wide leading-tight">Advance</div>
                  )}
                  {order.mergedFromOrderId && (
                    <div className="text-[8px] font-black text-emerald-600 uppercase tracking-wide leading-tight">Merged from Advance</div>
                  )}
                </td>
                <td className="px-3 py-2 max-w-28">
                  <div className="text-[9px] font-bold text-slate-800 uppercase truncate">{order.instituteName}</div>
                </td>
                <td className="px-3 py-2 max-w-24 font-black text-blue-800/60 uppercase">{order.category}</td>
                <td className="px-3 py-2 max-w-72">
                  <div className="flex items-center min-w-0">
                    <span className="font-bold text-slate-900 truncate">{order.itemName}</span>
                    {order.sku && photoSkus.has(order.sku) && <ItemPhotoButton sku={order.sku} />}
                  </div>
                  <div className="text-[9px] text-slate-800">SKU: {order.sku},
                    <b className="text-green-500">Stock: </b>
                    <span className="font-bold text-slate-700 mr-1">
                      {order.stockQty ?? stocks.find(s => s._id === order.itemId)?.totalQty ?? 0}
                    </span>
                    <b className="text-amber-500">Re-Qty: </b>
                    <span className="font-bold text-slate-700">
                      {order.stockReQty ?? stocks.find(s => s._id === order.itemId)?.reQty ?? 0}
                    </span>
                  </div>
                </td>
                <td className="px-3 py-2">
                  <div className=" inline-block text-[10px] text-slate-600 font-bold">
                    {order.contractNo || "N/A"},
                    {order.contractUrl && <a href={order.contractUrl} target="_blank" className="text-blue-500 inline-block ml-1"><FiExternalLink size={11} /></a>}
                  </div>
                  <div className="text-[9px] text-slate-800">
                    {formatContractDate(order.contractDate)}
                  </div>
                </td>

                <td className="px-3 py-2 text-center leading-tight">
                  <div className="font-black text-[12px]">{order.reQty} <span className="lowercase">{order.unit}</span></div>
                  {Number(order.unitFactor) > 0 && Number(order.unitFactor) !== 1 && order.stockUnit && (
                    <div className="text-[9px] font-black text-teal-600" title="Stock used, in the item's stock unit">= {stockQtyOf(order)} {order.stockUnit}</div>
                  )}
                  <div className="text-[9px] font-bold text-slate-400 uppercase">
                    <span className="text-orange-500">PR-{order.prQty}</span>
                    <span className="text-blue-600 ml-2">OP-{order.opQty}</span>
                  </div>
                </td>
                <td className="px-3 py-2 font-bold text-slate-500 text-right">
                  ₹{order.rate}
                  {Number(order.unitFactor) > 0 && Number(order.unitFactor) !== 1 && order.stockUnit && Number(order.rate) > 0 && (
                    <div className="text-[9px] font-black text-teal-600" title="Rate per stock unit, to compare with Last Rate">₹{Math.round((Number(order.rate) / Number(order.unitFactor)) * 100) / 100}/{order.stockUnit}</div>
                  )}
                </td>
                <td className="px-3 py-2 font-black text-slate-900 text-right">₹{order.totalAmount?.toLocaleString()}</td>
                <td className="px-3 py-2  text-[10px] text-gray-500 max-w-44">
                  {order.remark || "No Remark"}
                </td>
                {activeTab === "DELIVERY" && (
                  <td className="px-3 py-2 min-w-[200px]">
                    <div className="flex items-center justify-between group">
                      <div className="flex flex-col gap-0.5">
                        <div className="font-black text-slate-800 uppercase flex items-center gap-1.5 text-[11px]">
                          <FiTruck className="text-emerald-500" size={12} />
                          {order.transportName || "No Transport"}
                        </div>
                        <div className="text-[9px] font-black text-emerald-600">
                          {order.deliveryDate
                            ? formatDate(order.deliveryDate)
                            : "N/A"}
                        </div>
                        <div className="text-[9px] font-bold text-slate-400 truncate max-w-[150px]">
                          {order.transportRemark ? `${order.transportRemark}` : "No remark"}
                        </div>
                      </div>

                      <button
                        onClick={() => handleEditDelivery(order)}
                        className="p-2 bg-slate-100 hover:bg-blue-600 hover:text-white text-slate-400 rounded-lg transition-all ml-2"
                        title="Edit Delivery Details"
                      >
                        <FiEdit size={14} />
                      </button>
                    </div>
                  </td>
                )}

                <td className="px-3 py-2 text-center">
                  {["TO CHECK", "READY TO SHIP", "DELIVERY", "CANCELL ORDER", "HISAB", "FULFILLED"].includes(activeTab) ? (
                    <select
                      className={`px-2 py-0.5 rounded-full text-[9px] font-black uppercase border cursor-pointer outline-none ${getStatusColor(order.status)}`}
                      value={order.status}
                      onChange={(e) => handleStatusUpdate(order._id, e.target.value)}
                    >
                      {activeTab === "TO CHECK" && (
                        <>
                          <option value="TO CHECK">TO CHECK</option>
                          <option value="HISAB">HISAB</option>
                          <option value="READY TO SHIP">READY TO SHIP</option>
                          <option value="CANCELL ORDER">CANCELL</option>
                          <option value="FULFILLED">FULFILLED</option>
                        </>
                      )}
                      {activeTab === "READY TO SHIP" && (
                        <>
                          <option value="READY TO SHIP">READY TO SHIP</option>
                          <option value="DELIVERY">DELIVERY</option>
                          <option value="FULFILLED">FULFILLED</option>
                          <option value="HISAB">HISAB</option>
                          <option value="CANCELL ORDER">CANCEL</option>
                        </>
                      )}
                      {activeTab === "DELIVERY" && (
                        <>
                          <option value="DELIVERY">DELIVERY</option>
                          <option value="RETURN ORDER">RETURN ORDER</option>
                        </>
                      )}
                      {activeTab === "CANCELL ORDER" && (
                        <>
                          <option value="CANCELL ORDER">CANCELL</option>
                          <option value="TO CHECK">TO CHECK</option>
                        </>
                      )}
                      {activeTab === "HISAB" && (
                        <>
                          <option value="HISAB">HISAB</option>
                          <option value="TO CHECK">TO CHECK</option>
                        </>
                      )}
                      {activeTab === "FULFILLED" && (
                        <>
                          <option value="FULFILLED">FULFILLED</option>
                          <option value="TO CHECK">TO CHECK</option>
                        </>
                      )}
                    </select>
                  ) : (
                    activeTab !== "RETURN ORDER" && (
                      <span className={`px-2 py-0.5 rounded-full text-[9px] font-black uppercase border ${getStatusColor(order.status)}`}>
                        {order.status || "PENDING"}
                      </span>
                    )
                  )}
                  {activeTab === "TO CHECK" && (
                    <div className="inline-flex items-center gap-1 float-right">
                      <button
                        onClick={() => handleDeleteOrder(order._id, order.orderNo)}
                        title="Delete this order"
                        className="p-1.5 rounded-lg text-red-400 hover:text-white hover:bg-red-500 transition-all"
                      >
                        <FiTrash2 size={14} />
                      </button>
                      <button
                        onClick={() => { setEditingOrder(order); setShowOrderModal(true); }}
                        title="Edit this order"
                        className="p-1.5 rounded-lg text-blue-500 hover:text-white hover:bg-blue-500 transition-all"
                      >
                        <FiEdit size={14} />
                      </button>
                    </div>
                  )}
                  {activeTab === "RETURN ORDER" && (
                    <button
                      onClick={() => handleMarkAsReceived(order)}
                      disabled={order.status === "RETURN RECEIVED"}
                      className={`flex items-center gap-2 p-2 rounded-xl transition-all font-black text-[10px] uppercase ${order.status === "RETURN RECEIVED"
                        ? "bg-slate-100 text-slate-400 cursor-not-allowed"
                        : "bg-green-50 text-green-600 hover:bg-green-600 hover:text-white"
                        }`}
                    >
                      {order.status === "RETURN RECEIVED" ? (
                        <>
                          <FiCheckCircle size={16} />
                          Stock Added
                        </>
                      ) : (
                        <>
                          <FiCheckCircle size={16} />
                          Received Stock
                        </>
                      )}
                    </button>
                  )}

                </td>
              </tr>
            ))}
          </tbody>
        </table>

        {!showSkeleton && tabTotalCount > filteredOrders.length && (
          <div className="flex justify-center p-6 bg-slate-50 border-t border-slate-100">
            <button
              type="button"
              onClick={() => loadOrders("append")}
              disabled={loadingMore}
              className="px-6 py-2.5 bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white font-black text-xs uppercase tracking-widest rounded-xl transition-all shadow-md active:scale-95"
            >
              {loadingMore ? "Loading..." : `Load More Orders (${tabTotalCount - filteredOrders.length} Remaining)`}
            </button>
          </div>
        )}
        {!showSkeleton && tabTotalCount > 0 && (
          <div className="sticky bottom-0 w-full bg-slate-900 p-5 mt-4 border-t-2 border-blue-500 flex items-center justify-end shadow-[0_-10px_20px_rgba(0,0,0,0.1)] z-10">
            <div className="flex flex-col items-end">
              <span className="text-[10px] font-black text-slate-400 uppercase tracking-[0.2em] mb-1">
                Grand Total
              </span>
              <div className="flex items-center gap-3">
                <span className="text-[10px] font-bold text-blue-400 bg-blue-500/10 px-2 py-1 rounded">
                  {tabTotalCount} ORDERS
                </span>
                <span className="text-2xl font-black text-white tabular-nums">
                  ₹ {tabTotalAmount.toLocaleString("en-IN")}
                </span>
              </div>
            </div>
          </div>
        )}
      </div>

      {showOrderModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4">
          <SellerOrderForm
            isModal={true}
            onClose={(savedOrders) => {
              setShowOrderModal(false);
              setEditingOrder(null);
              if (savedOrders && savedOrders.length > 0) {
                setOrders(prev => {
                  let next = prev;
                  for (const saved of savedOrders) {
                    const exists = next.some(o => o._id === saved._id);
                    // Spread the previous row first so computed/joined columns
                    // this response doesn't carry (stockQty/prQty/opQty - only
                    // ever set by the list GET's cross-collection aggregation,
                    // see app/api/seller-orders/route.ts) keep showing their
                    // last-known value instead of going blank until the next
                    // natural refresh, rather than refetching the whole list.
                    next = exists
                      ? next.map(o => (o._id === saved._id ? { ...o, ...saved } : o))
                      : [{ prQty: 0, opQty: 0, stockQty: 0, ...saved }, ...next];
                  }
                  return next;
                });
              }
            }}
            initialData={editingOrder}
          />
        </div>
      )}

      {showRemainingOrderModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-2xl max-h-[80vh] overflow-hidden flex flex-col">
            <div className="p-6 bg-slate-900 text-white flex items-center justify-between">
              <div>
                <h2 className="font-black uppercase tracking-tight">Remaining Order</h2>
                <p className="text-[10px] font-bold text-slate-400 uppercase tracking-widest">
                  Institute-wise To Check / Ready to Ship pending counts
                </p>
              </div>
              <button
                onClick={() => setShowRemainingOrderModal(false)}
                className="text-white/50 hover:text-white transition-colors"
              >
                <FiX size={20} />
              </button>
            </div>

            <div className="p-4 overflow-y-auto">
              {remainingOrderData === null ? (
                <div className="text-center py-10">
                  <button
                    onClick={loadRemainingOrderSummary}
                    disabled={loadingRemainingOrder}
                    className="bg-blue-600 hover:bg-blue-700 text-white font-black uppercase tracking-widest text-xs px-6 py-3 rounded-xl transition-all disabled:opacity-60"
                  >
                    {loadingRemainingOrder ? "Loading..." : "Load Data"}
                  </button>
                </div>
              ) : remainingOrderData.length === 0 ? (
                <p className="text-center text-slate-400 font-bold text-sm py-10">
                  No orders pending in To Check / Ready to Ship.
                </p>
              ) : (
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-slate-50">
                      <th className="p-3 font-black text-slate-400 uppercase tracking-widest">Institute</th>
                      <th className="p-3 font-black text-slate-400 uppercase tracking-widest text-right">To Check</th>
                      <th className="p-3 font-black text-slate-400 uppercase tracking-widest text-right">Ready to Ship</th>
                      <th className="p-3 font-black text-slate-400 uppercase tracking-widest text-right">Oldest Pending</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {remainingOrderData.map((r) => (
                      <tr key={r.instituteName} className="hover:bg-slate-50/50">
                        <td className="p-3 font-bold text-slate-700">{r.instituteName}</td>
                        <td className="p-3 text-right font-bold text-amber-600">{r.toCheckCount}</td>
                        <td className="p-3 text-right font-bold text-emerald-600">{r.readyToShipCount}</td>
                        <td className="p-3 text-right font-bold text-slate-500">
                          {r.daysPending !== null ? `${r.daysPending} days` : "—"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </div>
      )}

      {/* --- MODALS --- */}
      {showDeliveryModal && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-[999] flex items-center justify-center p-4">
          <div className="bg-white w-full max-w-md rounded-[2.5rem] p-8 shadow-2xl border border-slate-100 relative">
            <button
              onClick={() => {
                setShowDeliveryModal(false);
                setPartialDeliveryState(null);
                setBulkToCheckAction(null);
              }}
              className="absolute right-6 top-6 text-slate-400 hover:text-slate-600 transition-colors"
            >
              <FiX size={20} />
            </button>
            <div className="flex items-center gap-3 mb-6">
              <div className="p-3 bg-emerald-500 text-white rounded-2xl">
                <FiTruck size={24} />
              </div>
              <h2 className="text-xl font-black uppercase tracking-tight">Delivery Details</h2>
            </div>
            <div className="space-y-5">
              <div className="space-y-1">
                <label className="text-[10px] font-black uppercase text-slate-400 ml-2">Select Transport</label>
                <input
                  type="text"
                  list="transporter-options"
                  placeholder="Search or choose transporter..."
                  className="w-full p-4 bg-slate-50 border-none rounded-2xl font-bold outline-none focus:ring-2 focus:ring-emerald-500"
                  value={deliveryData.transportName}
                  onChange={(e) => setDeliveryData({ ...deliveryData, transportName: e.target.value })}
                />
                <datalist id="transporter-options">
                  {transporters.map(t => (
                    <option key={t._id} value={t.name} />
                  ))}
                </datalist>
              </div>
              <div className="space-y-1">
                <label className="text-[10px] font-black uppercase text-slate-400 ml-2">Delivery Date</label>
                <input
                  type="date"
                  className="w-full p-4 bg-slate-50 border-none rounded-2xl font-bold outline-none focus:ring-2 focus:ring-emerald-500"
                  value={deliveryData.deliveryDate}
                  onChange={(e) => setDeliveryData({ ...deliveryData, deliveryDate: e.target.value })}
                />
              </div>
              <div className="space-y-1">
                <label className="text-[10px] font-black uppercase text-slate-400 ml-2">Remark</label>
                <textarea
                  className="w-full p-4 bg-slate-50 border-none rounded-2xl font-bold outline-none min-h-[100px] resize-none"
                  placeholder="LR No, Vehicle No, etc."
                  value={deliveryData.transportRemark}
                  onChange={(e) => setDeliveryData({ ...deliveryData, transportRemark: e.target.value })}
                />
              </div>
              <div className="flex gap-3 pt-2">
                <button
                  onClick={() => {
                    setShowDeliveryModal(false);
                    setPartialDeliveryState(null);
                    setBulkToCheckAction(null);
                  }}
                  className="flex-1 p-4 bg-slate-100 text-slate-500 rounded-2xl font-black uppercase text-[10px]"
                >
                  Cancel
                </button>
                <button onClick={submitDelivery} className="flex-1 p-4 bg-emerald-500 text-white rounded-2xl font-black uppercase text-[10px]">Confirm</button>
              </div>
            </div>
          </div>
        </div>
      )}

      {showReturnModal && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-[1000] flex items-center justify-center p-4">
          <div className="bg-white w-full max-w-sm rounded-[2.5rem] p-8 shadow-2xl border border-rose-100">
            <div className="flex items-center gap-3 mb-6">
              <div className="p-3 bg-rose-500 text-white rounded-2xl"><FiRotateCcw size={24} /></div>
              <div>
                <h2 className="text-xl font-black uppercase tracking-tight text-slate-800">Return Order</h2>
                <p className="text-[10px] font-bold text-slate-400 uppercase">Stock Restoration</p>
              </div>
            </div>

            <div className="bg-slate-50 p-4 rounded-2xl mb-6 flex justify-between items-center">
              <span className="text-[10px] font-black text-slate-400 uppercase">Current Order Qty</span>
              <span className="font-black text-slate-800 text-lg">
                {orders.find(o => o._id === selectedOrderId)?.reQty}
              </span>
            </div>

            <div className="space-y-4">
              <div className="space-y-1">
                <label className="text-[10px] font-black uppercase text-slate-400 ml-2">Qty to Return</label>
                <input
                  type="number"
                  className="w-full p-4 bg-slate-100 border-none rounded-2xl font-black text-xl text-center outline-none focus:ring-2 focus:ring-rose-500"
                  value={returnQty}
                  onChange={(e) => setReturnQty(Number(e.target.value))}
                />
              </div>

              <div
                className="flex items-center gap-3 p-3 bg-slate-50 rounded-2xl cursor-pointer hover:bg-slate-100 transition-all"
                onClick={() => setMoveToCheck(!moveToCheck)}
              >
                <input
                  type="checkbox"
                  className="w-5 h-5 accent-rose-500 rounded-lg cursor-pointer"
                  checked={moveToCheck}
                  onChange={() => setMoveToCheck(!moveToCheck)}
                />
                <div>
                  <p className="text-[11px] font-black text-slate-700 uppercase">Move to "To Check" Tabs?</p>
                  <p className="text-[9px] font-bold text-slate-400 uppercase leading-none">Creates a new order for checking</p>
                </div>
              </div>

              <div className="flex gap-3 pt-2">
                <button onClick={() => setShowReturnModal(false)} className="flex-1 p-4 bg-slate-100 text-slate-500 rounded-2xl font-black uppercase text-[10px]">Cancel</button>
                <button onClick={submitReturn} disabled={isSubmitting} className="flex-1 p-4 bg-rose-500 text-white rounded-2xl font-black uppercase text-[10px]">
                  {isSubmitting ? 'Processing...' : 'Confirm Return'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {showPartialShipModal && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-[1000] flex items-center justify-center p-4">
          <div className="bg-white w-full max-w-sm rounded-[2.5rem] p-8 shadow-2xl border border-blue-100 relative">
            <button
              onClick={() => setShowPartialShipModal(false)}
              className="absolute right-6 top-6 text-slate-400 hover:text-slate-600 transition-colors"
            >
              <FiX size={20} />
            </button>
            <div className="flex items-center gap-3 mb-6">
              <div className="p-3 bg-blue-600 text-white rounded-2xl"><FiTruck size={24} /></div>
              <div>
                <h2 className="text-xl font-black uppercase tracking-tight text-slate-800">Partial Ship</h2>
                <p className="text-[10px] font-bold text-slate-400 uppercase">Insufficient Stock Split</p>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3 mb-6">
              <div className="bg-slate-50 p-3 rounded-2xl">
                <p className="text-[9px] font-black text-slate-400 uppercase mb-1">Order Qty</p>
                <p className="font-black text-slate-800 text-lg">{orders.find(o => o._id === selectedOrderId)?.reQty}</p>
              </div>
              <div className="bg-blue-50 p-3 rounded-2xl">
                <p className="text-[9px] font-black text-blue-400 uppercase mb-1">In Stock</p>
                <p className="font-black text-blue-800 text-lg">
                  {orders.find(o => o._id === selectedOrderId)?.stockQty ?? 0}
                </p>
              </div>
            </div>

            <div className="space-y-4">
              <div className="space-y-1">
                <label className="text-[10px] font-black uppercase text-slate-400 ml-2">Qty to Ship Now</label>
                <input
                  type="number"
                  className="w-full p-4 bg-slate-100 border-none rounded-2xl font-black text-xl text-center outline-none focus:ring-2 focus:ring-blue-500"
                  value={shipQty}
                  onChange={(e) => setShipQty(Number(e.target.value))}
                />
                <p className="text-[9px] text-left text-slate-400 mt-2 font-bold uppercase">
                  The remaining will stay in "TO CHECK"
                </p>
                {partialError ? (
                  <p className="text-[10px] text-center text-red-500 mt-2 font-black uppercase italic animate-pulse">
                    {partialError}
                  </p>
                ) : (
                  <p></p>
                )}

              </div>

              <div className="flex gap-3 pt-2">
                <button
                  type="button"
                  onClick={handleDirectDeliverClick}
                  className="flex-1 p-4 bg-emerald-500 text-white rounded-2xl font-black uppercase text-[10px] hover:bg-emerald-600 active:scale-[0.98] transition-all"
                >
                  Direct Deliver
                </button>
                <button
                  disabled={isShipping}
                  onClick={submitPartialShipment}
                  className={`flex-1 p-4 rounded-2xl font-black uppercase text-[10px] transition-all ${isShipping
                    ? "bg-slate-300 text-slate-500 cursor-not-allowed animate-pulse"
                    : "bg-blue-600 text-white hover:bg-blue-700 active:scale-[0.98]"
                    }`}>
                  {isShipping ? "Shipping..." : "Ship Partial"}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {showBulkCheckModal && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-[1000] flex items-center justify-center p-4">
          <div className="bg-white w-full max-w-lg max-h-[85vh] flex flex-col overflow-hidden rounded-[2.5rem] shadow-2xl border border-blue-100 relative">
            <button
              onClick={() => setShowBulkCheckModal(false)}
              className="absolute right-6 top-6 z-10 text-slate-400 hover:text-slate-600 transition-colors"
            >
              <FiX size={20} />
            </button>
            <div className="shrink-0 flex items-center gap-3 px-8 pt-8 pb-5">
              <div className="p-3 bg-blue-600 text-white rounded-2xl"><FiTruck size={24} /></div>
              <div>
                <h2 className="text-xl font-black uppercase tracking-tight text-slate-800">Bulk Update</h2>
                <p className="text-[10px] font-bold text-slate-400 uppercase">{selectedOrderIds.length} Items Selected</p>
              </div>
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto space-y-4 px-8 pb-4">
              {selectedOrderIds.map(id => {
                const o = orders.find(ord => ord._id === id);
                if (!o) return null;
                return (
                  <div key={id} className="border border-slate-100 rounded-2xl p-4">
                    <p className="text-[11px] font-black text-slate-700 uppercase mb-3 truncate">{o.itemName}</p>
                    <div className="grid grid-cols-3 gap-2 items-end">
                      <div className="bg-slate-50 p-2 rounded-xl">
                        <p className="text-[8px] font-black text-slate-400 uppercase mb-1">Order Qty</p>
                        <p className="font-black text-slate-800 text-sm">{o.reQty}</p>
                      </div>
                      <div className="bg-blue-50 p-2 rounded-xl">
                        <p className="text-[8px] font-black text-blue-400 uppercase mb-1">In Stock</p>
                        <p className="font-black text-blue-800 text-sm">{o.stockQty ?? 0}</p>
                      </div>
                      <div className="space-y-1">
                        <p className="text-[8px] font-black text-slate-400 uppercase">Qty To Ship Now</p>
                        <input
                          type="number"
                          className="w-full p-2 bg-slate-100 border-none rounded-xl font-black text-sm text-center outline-none focus:ring-2 focus:ring-blue-500"
                          value={bulkShipQtys[id] ?? 0}
                          onChange={(e) => setBulkShipQtys(prev => ({ ...prev, [id]: Number(e.target.value) }))}
                        />
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="shrink-0 px-8 pt-4 pb-8 border-t border-slate-100">
            {bulkError ? (
              <p className="text-[10px] text-center text-red-500 mb-3 font-black uppercase italic animate-pulse">
                {bulkError}
              </p>
            ) : null}

            <div className="flex gap-3">
              <div className="flex-1 relative">
                <select
                  value=""
                  disabled={isBulkShipping || isBulkStatusSaving}
                  onChange={(e) => e.target.value === "DELIVERY" ? handleBulkDirectDeliverClick() : handleBulkStatusChange(e.target.value)}
                  className="w-full h-full p-4 pr-9 appearance-none bg-emerald-500 text-white rounded-2xl font-black uppercase text-[10px] text-center cursor-pointer outline-none hover:bg-emerald-600 transition-all disabled:opacity-50"
                >
                  <option value="" disabled hidden>{isBulkStatusSaving ? "Saving..." : "Direct Deliver"}</option>
                  <option value="DELIVERY" className="bg-white text-slate-800">DIRECT DELIVER</option>
                  <option value="HISAB" className="bg-white text-slate-800">HISAB</option>
                  <option value="CANCELL ORDER" className="bg-white text-slate-800">CANCELL</option>
                  <option value="FULFILLED" className="bg-white text-slate-800">FULFILLED</option>
                </select>
                <FiChevronDown size={14} className="absolute right-4 top-1/2 -translate-y-1/2 text-white pointer-events-none" />
              </div>
              <button
                disabled={isBulkShipping || isBulkStatusSaving}
                onClick={submitBulkPartialShipment}
                className={`flex-1 p-4 rounded-2xl font-black uppercase text-[10px] transition-all ${isBulkShipping
                  ? "bg-slate-300 text-slate-500 cursor-not-allowed animate-pulse"
                  : "bg-blue-600 text-white hover:bg-blue-700 active:scale-[0.98]"
                  }`}>
                {isBulkShipping ? "Shipping..." : "Ship Partial"}
              </button>
            </div>
            </div>
          </div>
        </div>
      )}

      {showAdvanceMatchModal && (() => {
        const groups: any[] = advanceMatchGroups || [];
        const group = groups.find(g => g.instituteName === advInstitute) || null;
        const instQ = advInstituteSearch.trim().toLowerCase();
        const instituteOptions = instQ ? groups.filter(g => g.instituteName.toLowerCase().includes(instQ)) : groups;
        const itemQ = advItemSearch.trim().toLowerCase();
        const cards: any[] = group ? (itemQ ? group.items.filter((c: any) => String(c.itemName).toLowerCase().includes(itemQ)) : group.items) : [];
        const fmtDate = formatContractDate;
        return (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-[1000] flex items-center justify-center p-4">
          <div className="bg-white w-[95vw] max-w-6xl max-h-[90vh] flex flex-col overflow-hidden rounded-[2rem] shadow-2xl border border-amber-100">
            {/* Fixed header: title, close, institute dropdown, item search */}
            <div className="shrink-0 px-8 pt-6 pb-4 border-b border-amber-100 bg-white relative z-10">
              <button
                onClick={closeAdvanceMatchModal}
                className="absolute right-6 top-6 text-slate-400 hover:text-slate-600 transition-colors"
              >
                <FiX size={20} />
              </button>
              <div className="flex items-center gap-3 mb-4">
                <div className="p-3 bg-amber-500 text-white rounded-2xl"><FiTruck size={24} /></div>
                <div>
                  <h2 className="text-xl font-black uppercase tracking-tight text-slate-800">Advance Matches</h2>
                  <p className="text-[10px] font-bold text-slate-400 uppercase">Delivered advance vs To Check / Fulfilled official orders</p>
                </div>
              </div>

              {!checkingAdvanceMatch && groups.length > 0 && (
                <div className="flex flex-col md:flex-row gap-3">
                  <div className="relative md:w-1/2">
                    <p className="text-[9px] font-black text-slate-400 uppercase mb-1">Institute</p>
                    <button
                      type="button"
                      onClick={() => { setAdvInstituteOpen(o => !o); setAdvInstituteSearch(""); }}
                      className="w-full flex items-center justify-between gap-2 px-4 py-2.5 rounded-xl border border-slate-200 bg-slate-50 text-left text-xs font-black text-slate-700 uppercase hover:border-amber-300"
                    >
                      <span className="truncate">{group ? `${group.instituteName} (${group.advanceCount})` : "Select institute"}</span>
                      <FiChevronDown className="shrink-0" />
                    </button>
                    {advInstituteOpen && (
                      <>
                        <div className="fixed inset-0 z-10" onClick={() => setAdvInstituteOpen(false)} />
                        <div className="absolute left-0 right-0 mt-1 z-20 bg-white border border-slate-200 rounded-xl shadow-xl overflow-hidden">
                          <div className="p-2 border-b border-slate-100 flex items-center gap-2">
                            <FiSearch className="text-slate-400 shrink-0" />
                            <input
                              autoFocus
                              value={advInstituteSearch}
                              onChange={e => setAdvInstituteSearch(e.target.value)}
                              placeholder="Search institute..."
                              className="w-full text-xs font-bold outline-none py-1"
                            />
                          </div>
                          <div className="max-h-64 overflow-y-auto">
                            {instituteOptions.length === 0 ? (
                              <p className="px-4 py-3 text-[11px] font-bold text-slate-400">No institute found</p>
                            ) : instituteOptions.map(g => (
                              <button
                                key={g.instituteName}
                                type="button"
                                onClick={() => { setAdvInstitute(g.instituteName); setAdvInstituteOpen(false); setAdvItemSearch(""); }}
                                className={`w-full flex items-center justify-between gap-2 px-4 py-2 text-left text-[11px] font-black uppercase hover:bg-amber-50 ${g.instituteName === advInstitute ? "bg-amber-50 text-amber-700" : "text-slate-700"}`}
                              >
                                <span className="truncate">{g.instituteName}</span>
                                <span className="shrink-0 px-2 py-0.5 rounded-full bg-amber-100 text-amber-700 text-[9px]">{g.advanceCount}</span>
                              </button>
                            ))}
                          </div>
                        </div>
                      </>
                    )}
                  </div>
                  <div className="md:w-1/2">
                    <p className="text-[9px] font-black text-slate-400 uppercase mb-1">Item (optional)</p>
                    <div className="flex items-center gap-2 px-4 py-2.5 rounded-xl border border-slate-200 bg-slate-50 focus-within:border-amber-300">
                      <FiSearch className="text-slate-400 shrink-0" />
                      <input
                        value={advItemSearch}
                        onChange={e => setAdvItemSearch(e.target.value)}
                        placeholder="Search item..."
                        className="w-full bg-transparent text-xs font-bold outline-none"
                      />
                      {advItemSearch && (
                        <button type="button" onClick={() => setAdvItemSearch("")} className="text-slate-400 hover:text-slate-600"><FiX size={14} /></button>
                      )}
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* Scrolling body: one card per matched item */}
            <div className="flex-1 overflow-y-auto px-8 py-5">
              {checkingAdvanceMatch ? (
                <p className="text-center text-slate-400 font-bold text-sm py-6">Checking...</p>
              ) : groups.length === 0 ? (
                <p className="text-center text-slate-400 font-bold text-sm py-6">No matching advance order found</p>
              ) : cards.length === 0 ? (
                <p className="text-center text-slate-400 font-bold text-sm py-6">No item matches this search</p>
              ) : (
                <div className="space-y-4">
                  {cards.map((card: any) => {
                    const officials = advOfficialsFor(card);
                    const ticked = advTickedFor(card);
                    const alloc = allocateAdvanceQty(officials, ticked);
                    const sumQty = (list: any[]) => Math.round(list.reduce((s: number, x: any) => s + (Number(x.reQty) || 0), 0) * 1000) / 1000;
                    const totalAdv = sumQty(ticked);
                    const totalOff = sumQty(officials);
                    const usedAdv = alloc.advances.filter(x => x.use > 0);
                    const usedOff = alloc.officials.filter(x => x.got > 0);
                    const leftover = usedAdv.filter(x => x.left > 0);
                    const notNeeded = alloc.advances.filter(x => x.use === 0).map(x => x.orderNo);
                    const shortOff = usedOff.filter(x => x.short > 0);
                    const unchangedOff = alloc.officials.filter(x => x.got === 0).map(x => x.orderNo);
                    const toDelivery = officials.filter((o: any, i: number) => o.status === "TO CHECK" && alloc.officials[i].got > 0).map((o: any) => o.orderNo);
                    const merging = mergingPairKey === card.key;
                    return (
                      <div key={card.key} className="bg-amber-50 border border-amber-200 rounded-2xl p-5">
                        <p className="font-black text-slate-800 text-sm mb-3">{card.itemName}</p>
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                          <div>
                            <p className="text-[9px] font-black text-blue-600 uppercase mb-2">Official order (tick 1 or more)</p>
                            <div className="space-y-2">
                              {card.officials.map((o: any) => {
                                const id = String(o._id);
                                const ol = alloc.officials.find(x => x.id === id);
                                const sel = !!ol;
                                return (
                                  <label key={id} className={`flex gap-3 items-start bg-white/80 rounded-xl p-3 cursor-pointer border ${sel ? "border-blue-400 ring-1 ring-blue-200" : "border-transparent hover:border-blue-200"}`}>
                                    <input
                                      type="checkbox"
                                      checked={sel}
                                      onChange={() => setAdvOfficialSel(prev => {
                                        const ids = officials.map((x: any) => String(x._id));
                                        return { ...prev, [card.key]: sel ? ids.filter((x: string) => x !== id) : [...ids, id] };
                                      })}
                                      className="mt-0.5 accent-blue-600"
                                    />
                                    <div className="min-w-0 flex-1">
                                      <div className="flex items-center justify-between gap-2">
                                        <p className="text-[10px] font-black text-blue-600 uppercase">{o.orderNo} ({o.firmCode})</p>
                                        <div className="shrink-0 flex items-center gap-1">
                                          {ol && ticked.length > 0 && (
                                            <span className={`px-2 py-0.5 rounded-full text-[8px] font-black uppercase ${ol.got === 0 ? "bg-slate-100 text-slate-500" : ol.short > 0 ? "bg-orange-100 text-orange-700" : "bg-emerald-100 text-emerald-700"}`}>
                                              {ol.got === 0 ? "No change" : ol.short > 0 ? `Get ${ol.got} · ${ol.short} short` : `Get ${ol.got}`}
                                            </span>
                                          )}
                                          <span className="px-2 py-0.5 rounded-full bg-slate-100 text-slate-600 text-[8px] font-black uppercase">{o.status}</span>
                                        </div>
                                      </div>
                                      <p className="text-[10px] font-bold text-slate-600">Qty: {o.reQty} {o.unit}</p>
                                      <p className="text-[10px] font-bold text-slate-600 truncate" title={o.contractNo || "N/A"}>Contract: {o.contractNo || "N/A"}</p>
                                      <p className="text-[10px] font-bold text-slate-600">Contract Date: {fmtDate(o.contractDate)} · Placed: {fmtDate(o.createdAt)}</p>
                                    </div>
                                  </label>
                                );
                              })}
                            </div>
                          </div>
                          <div>
                            <p className="text-[9px] font-black text-amber-600 uppercase mb-2">Advance - delivered (oldest first)</p>
                            <div className="space-y-2">
                              {card.advances.map((a: any) => {
                                const k = `${card.key}|${a._id}`;
                                const on = !advUnticked[k];
                                const al = officials.length > 0 ? alloc.advances.find(x => x.id === String(a._id)) : undefined;
                                return (
                                  <label key={k} className={`flex gap-3 items-start bg-white/80 rounded-xl p-3 cursor-pointer border ${on ? "border-amber-300" : "border-transparent opacity-60"}`}>
                                    <input
                                      type="checkbox"
                                      checked={on}
                                      onChange={() => setAdvUnticked(prev => ({ ...prev, [k]: on }))}
                                      className="mt-0.5 accent-amber-500"
                                    />
                                    <div className="min-w-0 flex-1">
                                      <div className="flex items-center justify-between gap-2">
                                        <p className="text-[10px] font-black text-amber-600 uppercase">{a.orderNo}</p>
                                        {on && al && (
                                          <span className={`shrink-0 px-2 py-0.5 rounded-full text-[8px] font-black uppercase ${al.use === 0 ? "bg-slate-100 text-slate-500" : al.left > 0 ? "bg-orange-100 text-orange-700" : "bg-emerald-100 text-emerald-700"}`}>
                                            {al.use === 0 ? "Not needed" : al.left > 0 ? `Use ${al.use} · ${al.left} pending` : `Use ${al.use}`}
                                          </span>
                                        )}
                                      </div>
                                      <p className="text-[10px] font-bold text-slate-600">Qty: {a.reQty} {a.unit}</p>
                                      <p className="text-[10px] font-bold text-slate-600">Sent: {fmtDate(a.deliveryDate)}</p>
                                    </div>
                                  </label>
                                );
                              })}
                            </div>
                          </div>
                        </div>

                        <div className="mt-4 px-4 py-2.5 rounded-xl bg-white/80 text-[11px] font-black text-slate-700">
                          {officials.length === 0 ? (
                            <span className="text-slate-400">Tick at least one official order</span>
                          ) : ticked.length === 0 ? (
                            <span className="text-slate-400">Tick at least one advance order</span>
                          ) : (
                            <>
                              Advance {totalAdv} · Official {totalOff} {card.unit}
                              {totalAdv === totalOff && <span className="text-emerald-600"> → exact match</span>}
                              {leftover.map(x => <span key={x.id} className="text-orange-600"> → {x.left} {card.unit} stays pending in {x.orderNo}</span>)}
                              {shortOff.map(x => <span key={x.id} className="text-blue-600"> → {x.orderNo} is {x.short} {card.unit} short</span>)}
                              {notNeeded.length > 0 && <span className="text-slate-500"> · not needed: {notNeeded.join(", ")}</span>}
                              {unchangedOff.length > 0 && <span className="text-slate-500"> · not changed: {unchangedOff.join(", ")}</span>}
                              {toDelivery.length > 0 && <span className="text-slate-500"> · {toDelivery.join(", ")} → DELIVERY</span>}
                            </>
                          )}
                        </div>

                        <button
                          disabled={merging || usedAdv.length === 0}
                          onClick={() => handleMergeAdvanceCard(card)}
                          className="w-full mt-3 px-4 py-2.5 bg-amber-500 text-white rounded-xl font-black uppercase text-[10px] hover:bg-amber-600 disabled:opacity-50 transition-all"
                        >
                          {merging ? "Merging..." : usedAdv.length > 0 ? `Merge ${usedAdv.length} Advance → ${usedOff.map(x => x.orderNo).join(" + ")}` : "Merge"}
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
        );
      })()}

      {showLabelModal && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-900/60 p-4">
          <div className="bg-white rounded-lg shadow-xl w-full max-w-md border border-slate-200">
            <div className="flex items-center justify-between px-5 py-3 border-b border-slate-200 bg-slate-100 rounded-t-lg">
              <h3 className="text-[12px] font-black uppercase tracking-widest text-slate-800">🏷️ Print Labels ({labelSelected.size})</h3>
              <button onClick={() => setShowLabelModal(false)} className="text-slate-500 hover:text-slate-800 cursor-pointer"><FiX /></button>
            </div>
            <div className="p-5 space-y-4 text-[12px]">
              <label className="block">
                <span className="block text-[10px] font-black uppercase tracking-widest text-slate-500 mb-1">Printer type</span>
                <select
                  value={labelSettings.printer}
                  onChange={(e) => updateLabelSettings({ printer: e.target.value as LabelSettings["printer"] })}
                  className="w-full border border-slate-200 rounded-sm px-3 py-2 font-bold text-slate-800 bg-white"
                >
                  <option value="thermal">Thermal 50x25mm</option>
                  <option value="a4">A4 Sheet 40 (52.5x29.7mm, 4x10)</option>
                </select>
              </label>
              <label className="block">
                <span className="block text-[10px] font-black uppercase tracking-widest text-slate-500 mb-1">Copies</span>
                <select
                  value={labelSettings.copies}
                  onChange={(e) => updateLabelSettings({ copies: e.target.value as LabelSettings["copies"] })}
                  className="w-full border border-slate-200 rounded-sm px-3 py-2 font-bold text-slate-800 bg-white"
                >
                  <option value="perOrder">1 per order</option>
                  <option value="byQty">By Qty</option>
                </select>
              </label>
              {labelSettings.printer === "a4" && (
                <label className="block">
                  <span className="block text-[10px] font-black uppercase tracking-widest text-slate-500 mb-1">Start label no. (1-40)</span>
                  <input
                    type="number" min={1} max={40}
                    value={labelSettings.startLabel}
                    onChange={(e) => updateLabelSettings({ startLabel: Math.min(40, Math.max(1, Math.round(Number(e.target.value)) || 1)) })}
                    className="w-full border border-slate-200 rounded-sm px-3 py-2 font-bold text-slate-800"
                  />
                </label>
              )}
              <div className="grid grid-cols-2 gap-3">
                <label className="block">
                  <span className="block text-[10px] font-black uppercase tracking-widest text-slate-500 mb-1">Offset X (mm)</span>
                  <input
                    type="number" step={0.1}
                    value={labelSettings.offsetX}
                    onChange={(e) => updateLabelSettings({ offsetX: Number(e.target.value) || 0 })}
                    className="w-full border border-slate-200 rounded-sm px-3 py-2 font-bold text-slate-800"
                  />
                </label>
                <label className="block">
                  <span className="block text-[10px] font-black uppercase tracking-widest text-slate-500 mb-1">Offset Y (mm)</span>
                  <input
                    type="number" step={0.1}
                    value={labelSettings.offsetY}
                    onChange={(e) => updateLabelSettings({ offsetY: Number(e.target.value) || 0 })}
                    className="w-full border border-slate-200 rounded-sm px-3 py-2 font-bold text-slate-800"
                  />
                </label>
              </div>
              <p className="text-[10px] font-bold text-slate-400">Offsets apply to A4 sheet calibration. Settings are remembered on this browser.</p>
              <details className="border border-slate-200 rounded-sm bg-slate-50">
                <summary className="px-3 py-2 text-[10px] font-black uppercase tracking-widest text-slate-600 cursor-pointer select-none">
                  📖 Printing guide ({labelSettings.printer === "a4" ? "A4 Sheet" : "Thermal 50x25mm"})
                </summary>
                <div className="px-3 pb-3 pt-1 text-[11px] font-semibold text-slate-600 space-y-1.5">
                  {labelSettings.printer === "thermal" ? (
                    <ol className="list-decimal pl-4 space-y-1">
                      <li>Set the label size to <b>50mm x 25mm</b> in the printer driver (Printer Preferences → Paper/Stock). If it is not listed, create a Custom size.</li>
                      <li>Press <b>Print</b> here - a new window opens with the print dialog.</li>
                      <li>Choose your <b>thermal printer</b> as the Destination.</li>
                      <li>More settings: Paper size <b>50x25mm</b>, Margins <b>None</b>, Scale <b>100%</b>, Headers and footers <b>off</b>.</li>
                      <li>Print - each label comes out on its own page.</li>
                    </ol>
                  ) : (
                    <ol className="list-decimal pl-4 space-y-1">
                      <li>Put the label sheet (40 labels, 4x10) in the correct printer tray, the right way round.</li>
                      <li>First do a test print on <b>plain A4 paper</b>.</li>
                      <li>In the print dialog: Paper size <b>A4</b>, Margins <b>None</b>, Scale <b>100%</b> (not Fit to page), Headers and footers <b>off</b>.</li>
                      <li>Hold the test page against the real sheet in the light. If the print is shifted, change <b>Offset X/Y</b> (X + = right, Y + = down).</li>
                      <li>If some labels on the sheet are already used, set <b>Start label no.</b> (row-wise: 1-4 is the first row).</li>
                      <li>Now print on the real sheet.</li>
                    </ol>
                  )}
                  <p className="text-slate-400">Chrome remembers print settings - setting them once is enough.</p>
                </div>
              </details>
            </div>
            <div className="flex justify-end gap-2 px-5 py-3 border-t border-slate-200">
              <button
                onClick={() => setShowLabelModal(false)}
                className="px-4 py-2 bg-slate-100 text-slate-600 rounded-sm font-black text-[10px] uppercase tracking-widest hover:bg-slate-200 cursor-pointer"
              >Cancel</button>
              <button
                onClick={handlePrintLabels}
                className="px-4 py-2 bg-slate-900 text-white rounded-sm font-black text-[10px] uppercase tracking-widest hover:bg-slate-700 active:scale-95 cursor-pointer"
              >Print</button>
            </div>
          </div>
        </div>
      )}

      <PurchaseRequestModal
        isOpen={isRequestModalOpen}
        stockData={sortedStock}
        onClose={() => {
          setIsRequestModalOpen(false);
          fetchTabData();
        }}
      />

      <AddItemModal
        isOpen={isAddItemModalOpen}
        onClose={() => setIsAddItemModalOpen(false)}
      />
      </div>
    </BlockGuard>
  );
}

function getStatusColor(status: string) {
  switch (status) {
    case "DELIVERY": return "bg-emerald-50 text-emerald-700 border-emerald-100";
    case "CANCELL ORDER": return "bg-rose-50 text-rose-700 border-rose-100";
    case "READY TO SHIP": return "bg-blue-50 text-blue-700 border-blue-100";
    case "TO CHECK": return "bg-amber-50 text-amber-700 border-amber-100";
    case "RETURN ORDER": return "bg-purple-50 text-purple-700 border-purple-100";
    default: return "bg-slate-50 text-slate-600 border-slate-100";
  }
}