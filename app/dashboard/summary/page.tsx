"use client";
import { useState, useEffect, useCallback, useMemo } from "react";
import Link from "next/link";
import {
  FiArrowLeft,
  FiBarChart2,
  FiRefreshCw,
  FiTrendingUp,
  FiClock,
  FiCheckCircle,
  FiDollarSign,
  FiAlertCircle,
  FiUsers,
  FiTruck,
  FiPackage,
  FiFileText,
} from "react-icons/fi";
import BlockGuard from "@/components/BlockGuard";
import { formatDate, formatDateTime } from "@/lib/formatDate";

// Same wording the two GeM fetch-history popups use on their own pages, so a
// firm's "2 days ago" reads identically wherever it is seen.
function formatRelativeTime(dateInput: Date | string): string {
  const d = new Date(dateInput);
  if (isNaN(d.getTime())) return "—";
  const seconds = Math.floor((Date.now() - d.getTime()) / 1000);
  if (seconds < 60) return "just now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} hour${hours === 1 ? "" : "s"} ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days} day${days === 1 ? "" : "s"} ago`;
  const months = Math.floor(days / 30);
  if (months < 12) return `${months} month${months === 1 ? "" : "s"} ago`;
  const years = Math.floor(months / 12);
  return `${years} year${years === 1 ? "" : "s"} ago`;
}

interface StatusRow {
  status: string;
  count: number;
  value: number;
}

interface TeamActivityRow {
  username: string;
  totalActions: number;
  actions: Record<string, number>;
  ordersCreated: number;
  ordersCreatedQty: number;
  filesUploaded: number;
  productsCompleted: number;
}

interface DailyBucket {
  bucket: string; // "YYYY-MM-DD" (day) or "YYYY-MM" (month)
  totalActions: number;
  actions: Record<string, number>;
  ordersCreated: number;
  ordersCreatedQty: number;
  filesUploaded: number;
  productsCompleted: number;
}

interface SummaryData {
  totals: {
    totalOrderValue: number;
    orderCount: number;
    totalReceived: number;
    totalDeducted: number;
    pendingPaymentValue: number;
  };
  today: {
    todayOrderValue: number;
    todayOrderCount: number;
  };
  thisMonth: {
    monthOrderValue: number;
    monthOrderCount: number;
  };
  pending: {
    pendingOrderCount: number;
    pendingOrderValue: number;
  };
  statusBreakdown: StatusRow[];
  subPartyBreakdown: { subParty: string; count: number; value: number }[];
  ownerBreakdown: { owner: string; count: number; value: number }[];
  monthlySales?: { month: string; value: number; count: number }[];
  gemQueue?: {
    fetched: { count: number; value: number };
    intake: { count: number; value: number };
  };
  bankStatements: {
    firmName: string;
    bankName: string;
    accountNumber: string;
    closingBalance: number;
    updatedAt: string | null;
    daysSinceUpdate: number | null;
  }[];
  purchase: {
    todayPurchaseValue: number;
    todayPurchaseCount: number;
    openPurchaseRequests: number;
  };
  teamActivity: TeamActivityRow[];
  billsToday: {
    totalCount: number;
    totalValue: number;
    byFirm: { firmCode: string; count: number; value: number }[];
  };
  pendingBillsByFirm: { firmCode: string; count: number; value: number }[];
  billsByUser: { username: string; count: number; value: number }[];
  billsByUserToday: { username: string; count: number; value: number }[];
  gemSync?: {
    actions: { okLink: number; updateStock: number; newLink: number };
    checklist: {
      stockUpdate: { pending: number; synced: number };
      newUploadLink: { pending: number; synced: number };
    };
    byUserToday: { username: string; okLink: number; updateStock: number; newLink: number; total: number }[];
    syncActionsByUserToday: { username: string; stockUpdateSynced: number; newLinkSynced: number; total: number }[];
  };
}

const formatMoney = (n: number) =>
  (n || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const formatInt = (n: number) => (n || 0).toLocaleString("en-IN");

const STATUS_COLORS: Record<string, string> = {
  "TO CHECK": "bg-amber-500",
  "READY TO SHIP": "bg-blue-500",
  DELIVERY: "bg-indigo-500",
  FULFILLED: "bg-emerald-500",
  HISAB: "bg-purple-500",
  "CANCELL ORDER": "bg-slate-400",
  "RETURN ORDER": "bg-red-400",
  "RETURN RECEIVED": "bg-red-500",
};

function StatCard({
  icon,
  label,
  value,
  sub,
  color,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
  sub?: string;
  color: string;
}) {
  return (
    <div className="bg-white border border-slate-200 rounded-2xl shadow-sm p-4 flex items-start gap-3">
      <div className={`${color} text-white p-2.5 rounded-xl shrink-0`}>{icon}</div>
      <div className="min-w-0">
        <span className="text-[9px] font-black uppercase text-slate-400 tracking-wider block truncate">{label}</span>
        <span className="text-base sm:text-lg font-black text-slate-800 block leading-tight mt-0.5 truncate" title={value}>{value}</span>
        {sub && <span className="text-[10px] text-slate-400 font-bold block mt-0.5 truncate">{sub}</span>}
      </div>
    </div>
  );
}

// ₹ in Indian short form for axis ticks and bar labels: 55.1L, 1.2Cr, 85K.
function formatShortMoney(n: number) {
  const v = n || 0;
  if (v >= 1e7) return `₹${(v / 1e7).toFixed(v >= 1e8 ? 0 : 1)}Cr`;
  if (v >= 1e5) return `₹${(v / 1e5).toFixed(v >= 1e6 ? 0 : 1)}L`;
  if (v >= 1e3) return `₹${Math.round(v / 1e3)}K`;
  return `₹${Math.round(v)}`;
}

const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// Month-wise sales: one bar per month (last 12), one colour, hover for the
// exact amount and order count. The current month is lighter because it is
// still running.
function MonthlySalesChart({ rows }: { rows: { month: string; value: number; count: number }[] }) {
  const [hover, setHover] = useState<number | null>(null);
  const currentMonth = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" }).slice(0, 7);
  const max = Math.max(...rows.map((r) => r.value), 1);
  // Round the top of the scale up to a tidy step so gridlines land on clean values.
  const step = Math.pow(10, Math.floor(Math.log10(max)));
  const top = Math.ceil(max / step) * step;
  const ticks = [top, top / 2, 0];
  const label = (m: string) => {
    const [y, mo] = m.split("-");
    return `${MONTH_NAMES[Number(mo) - 1]} ${y.slice(2)}`;
  };
  const best = rows.reduce((b, r, i) => (r.value > rows[b].value ? i : b), 0);

  return (
    <div className="relative">
      <div className="flex">
        <div className="w-12 shrink-0 relative h-48">
          {ticks.map((t, i) => (
            <span
              key={i}
              className="absolute right-2 text-[9px] font-bold text-slate-400 -translate-y-1/2"
              style={{ top: `${(1 - t / top) * 100}%` }}
            >
              {formatShortMoney(t)}
            </span>
          ))}
        </div>
        <div className="flex-1 relative h-48">
          {ticks.map((t, i) => (
            <div key={i} className="absolute left-0 right-0 border-t border-slate-100" style={{ top: `${(1 - t / top) * 100}%` }} />
          ))}
          <div className="absolute inset-0 flex items-end gap-0.5">
            {rows.map((r, i) => {
              const running = r.month === currentMonth;
              const h = (r.value / top) * 100;
              return (
                <div
                  key={r.month}
                  className="flex-1 h-full flex items-end justify-center cursor-default"
                  onMouseEnter={() => setHover(i)}
                  onMouseLeave={() => setHover(null)}
                  aria-label={`${label(r.month)}: ₹${formatMoney(r.value)}, ${formatInt(r.count)} orders`}
                >
                  <div className="relative w-full max-w-[44px] flex flex-col items-center justify-end h-full">
                    {(i === best || i === rows.length - 1) && (
                      <span className="text-[9px] font-black text-slate-700 mb-0.5 whitespace-nowrap">{formatShortMoney(r.value)}</span>
                    )}
                    <div
                      className={`w-full rounded-t ${running ? "bg-blue-300" : "bg-blue-600"} ${hover === i ? "opacity-80" : ""} transition-opacity`}
                      style={{ height: `${Math.max(r.value > 0 ? 1 : 0, h)}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
          {hover !== null && (
            <div
              className="absolute z-10 -top-2 -translate-y-full -translate-x-1/2 bg-slate-900 text-white rounded-lg px-2.5 py-1.5 text-[10px] font-bold whitespace-nowrap pointer-events-none shadow-lg"
              style={{ left: `${((hover + 0.5) / rows.length) * 100}%` }}
            >
              <div className="text-slate-300">
                {label(rows[hover].month)}
                {rows[hover].month === currentMonth ? " (chalu mahina)" : ""}
              </div>
              <div className="text-xs font-black">₹{formatMoney(rows[hover].value)}</div>
              <div className="text-slate-300">{formatInt(rows[hover].count)} orders</div>
            </div>
          )}
        </div>
      </div>
      <div className="flex pl-12 mt-1.5 gap-0.5">
        {rows.map((r) => (
          <span key={r.month} className="flex-1 text-center text-[9px] font-bold text-slate-500 truncate">
            {label(r.month)}
          </span>
        ))}
      </div>
    </div>
  );
}

export default function SummaryDashboardPage() {
  const [companies, setCompanies] = useState<any[]>([]);
  const [firmFilter, setFirmFilter] = useState("");
  const [data, setData] = useState<SummaryData | null>(null);
  const [loading, setLoading] = useState(false);
  const [ddOutstanding, setDdOutstanding] = useState<{ count: number; totalValue: number } | null>(null);

  const [perfRange, setPerfRange] = useState<"month" | "year">("month");
  const [perfData, setPerfData] = useState<TeamActivityRow[] | null>(null);
  const [perfLoading, setPerfLoading] = useState(false);
  const [selectedMember, setSelectedMember] = useState("");
  const [dailySeries, setDailySeries] = useState<DailyBucket[] | null>(null);
  const [dailyBucketBy, setDailyBucketBy] = useState<"day" | "month">("day");
  const [dailyLoading, setDailyLoading] = useState(false);

  // The two GeM fetch histories that otherwise only exist behind popups on
  // their own pages (Fetch GeM Orders, GeM Catalogue). Here they answer one
  // question at a glance: is any firm's data going stale?
  const [orderFetchHistory, setOrderFetchHistory] = useState<{ firmCode: string; firmName: string; lastFetchedAt: string | null }[] | null>(null);
  const [catalogueFetchLog, setCatalogueFetchLog] = useState<{ firmCode: string; firmName: string; itemCount: number | null; fetchedAt: string | null }[] | null>(null);
  const [fetchHistoryLoading, setFetchHistoryLoading] = useState(false);

  useEffect(() => {
    fetch("/api/companies")
      .then((res) => res.json())
      .then((d) => setCompanies(Array.isArray(d) ? d : []))
      .catch((err) => console.error("Failed to load firms", err));
  }, []);

  const fetchSummary = useCallback(() => {
    setLoading(true);
    const params = new URLSearchParams();
    if (firmFilter) params.set("firmCode", firmFilter);
    fetch(`/api/dashboard-summary?${params.toString()}`)
      .then((res) => res.json())
      .then((d) => setData(d))
      .catch((err) => console.error("Failed to load summary", err))
      .finally(() => setLoading(false));
  }, [firmFilter]);

  const fetchTeamPerformance = useCallback((range: "month" | "year") => {
    setPerfLoading(true);
    const params = new URLSearchParams({ range });
    if (firmFilter) params.set("firmCode", firmFilter);
    fetch(`/api/team-performance?${params.toString()}`)
      .then((res) => res.json())
      .then((d) => setPerfData(Array.isArray(d.teamActivity) ? d.teamActivity : []))
      .catch((err) => console.error("Failed to load team performance", err))
      .finally(() => setPerfLoading(false));
  }, [firmFilter]);

  // Loads (or reloads) Team Performance right after the main "Scan Data" -
  // gated the same way the rest of this page is (nothing runs until the
  // user explicitly presses Scan Data), and again whenever the Month/Year
  // toggle or firm filter changes afterwards.
  useEffect(() => {
    if (data) fetchTeamPerformance(perfRange);
  }, [data, perfRange, fetchTeamPerformance]);

  // Keeps the selected team member valid as perfData reloads (range/firm
  // change) - defaults to the top scorer, but keeps whoever's already
  // selected if they're still present in the new list.
  useEffect(() => {
    if (!perfData || perfData.length === 0) {
      setSelectedMember("");
      return;
    }
    setSelectedMember((prev) => (prev && perfData.some((r) => r.username === prev) ? prev : perfData[0].username));
  }, [perfData]);

  // Gated the same way everything else on this page is - nothing loads until
  // the user presses Scan Data. Neither endpoint takes a firm filter, so that
  // is applied below when rendering rather than being pushed into the query.
  useEffect(() => {
    if (!data) return;
    setFetchHistoryLoading(true);
    Promise.all([
      fetch(`/api/gem-orders/fetch-history?t=${Date.now()}`).then(r => r.json()).catch(() => []),
      fetch("/api/gem-sync?catalogueFetchLog=1").then(r => r.json()).catch(() => ({})),
    ])
      .then(([orders, catalogue]) => {
        setOrderFetchHistory(Array.isArray(orders) ? orders : []);
        setCatalogueFetchLog(Array.isArray(catalogue?.log) ? catalogue.log : []);
      })
      .catch(err => console.error("Failed to load GeM fetch history", err))
      .finally(() => setFetchHistoryLoading(false));
  }, [data]);

  // Every DD issued, minus every DD that's already come back (status
  // returned_cancelled/refund_credited - see models/DDEntry.ts's DD_STATUSES) -
  // what's actually still out with a buyer right now, regardless of whether
  // that tender itself has even concluded yet (unlike the Pending Return
  // report, which only tracks DDs for a tender that's already won/lost/
  // cancelled/disqualified - this is broader, every rupee not yet back).
  // Gated on `data` same as every other secondary fetch on this page
  // (nothing loads before Scan Data).
  const RETURNED_DD_STATUSES = ["returned_cancelled", "refund_credited"];
  useEffect(() => {
    if (!data) return;
    const params = new URLSearchParams();
    if (firmFilter) params.set("firmCode", firmFilter);
    fetch(`/api/dd-entries?${params.toString()}`)
      .then((res) => res.json())
      .then((d) => {
        const entries = Array.isArray(d) ? d : [];
        const outstanding = entries.filter((e: any) => !RETURNED_DD_STATUSES.includes(e.status));
        setDdOutstanding({
          count: outstanding.length,
          totalValue: outstanding.reduce((s: number, e: any) => s + (e.amount || 0), 0),
        });
      })
      .catch((err) => console.error("Failed to load DD outstanding total", err));
  }, [data, firmFilter]);

  const fetchDailyPerformance = useCallback((username: string, range: "month" | "year") => {
    setDailyLoading(true);
    const params = new URLSearchParams({ username, range });
    if (firmFilter) params.set("firmCode", firmFilter);
    fetch(`/api/team-performance/daily?${params.toString()}`)
      .then((res) => res.json())
      .then((d) => {
        setDailySeries(Array.isArray(d.series) ? d.series : []);
        setDailyBucketBy(d.bucketBy === "month" ? "month" : "day");
      })
      .catch((err) => console.error("Failed to load daily team performance", err))
      .finally(() => setDailyLoading(false));
  }, [firmFilter]);

  useEffect(() => {
    if (selectedMember) fetchDailyPerformance(selectedMember, perfRange);
  }, [selectedMember, perfRange, fetchDailyPerformance]);

  // No auto-run on mount - this aggregates across sellerorders/items/gem_sheets
  // in full, so it only scans when the button below is explicitly pressed.
  const maxStatusValue = useMemo(
    () => Math.max(1, ...(data?.statusBreakdown || []).map((s) => s.value)),
    [data]
  );

  const dayScore = (r: DailyBucket) => r.totalActions + r.ordersCreated + r.filesUploaded + r.productsCompleted;
  // Newest first, and firms never fetched at all sink to the bottom where
  // they read as the warning they are.
  const visibleOrderFetchHistory = useMemo(() => {
    const rows = (orderFetchHistory || []).filter(r => !firmFilter || r.firmCode === firmFilter);
    return [...rows].sort((a, b) => {
      const ta = a.lastFetchedAt ? new Date(a.lastFetchedAt).getTime() : -1;
      const tb = b.lastFetchedAt ? new Date(b.lastFetchedAt).getTime() : -1;
      return tb - ta;
    });
  }, [orderFetchHistory, firmFilter]);

  const visibleCatalogueFetchLog = useMemo(
    () => (catalogueFetchLog || []).filter(r => !firmFilter || r.firmCode === firmFilter),
    [catalogueFetchLog, firmFilter]
  );

  const maxDailyValue = useMemo(() => Math.max(1, ...(dailySeries || []).map(dayScore)), [dailySeries]);

  const formatBucketLabel = (bucket: string, bucketBy: "day" | "month") => {
    if (bucketBy === "day") return String(Number(bucket.split("-")[2]));
    const monthNames = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    return monthNames[Number(bucket.split("-")[1]) - 1] || bucket;
  };

  return (
    <BlockGuard
      permission="dashboardSummary"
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
      <div className="p-4 md:p-8 bg-slate-50 min-h-screen">
        <div className="max-w-7xl mx-auto flex flex-col gap-6">
          {/* Header */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <Link href="/dashboard" className="flex items-center gap-2 text-slate-500 hover:text-blue-600 text-xs mb-2 transition-colors w-fit">
                <FiArrowLeft /> Back to Dashboard
              </Link>
              <h1 className="text-2xl font-black uppercase tracking-tight text-slate-900 flex items-center gap-2">
                <FiBarChart2 className="text-blue-600" /> Summary Dashboard
              </h1>
              <p className="text-slate-500 text-[10px] uppercase font-bold tracking-widest mt-0.5">
                Whole-System Business Overview
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
              <select
                value={firmFilter}
                onChange={(e) => setFirmFilter(e.target.value)}
                className="bg-white border border-slate-200 rounded-xl py-2 px-3 text-xs text-slate-700 focus:outline-none focus:border-blue-500 font-bold min-w-0 max-w-[45vw] sm:max-w-[220px] truncate"
              >
                <option value="">All Firms</option>
                {companies.map((c) => (
                  <option key={c._id} value={c.firmCode}>
                    {c.firmName} {c.firmCode ? `(${c.firmCode})` : ""}
                  </option>
                ))}
              </select>
              <button
                onClick={fetchSummary}
                disabled={loading}
                className="flex items-center gap-1.5 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white rounded-xl py-2 px-4 text-[11px] font-black uppercase tracking-wide transition-colors shrink-0"
              >
                <FiRefreshCw size={12} className={loading ? "animate-spin" : ""} />
                {loading ? "Scanning..." : data ? "Rescan" : "Scan Data"}
              </button>
            </div>
          </div>

          {loading ? (
            <div className="flex justify-center items-center py-16">
              <div className="animate-spin rounded-full h-6 w-6 border-t-2 border-blue-500"></div>
            </div>
          ) : !data ? (
            <div className="bg-white border border-slate-200 rounded-2xl shadow-sm py-16 text-center text-slate-400 space-y-3">
              <FiBarChart2 className="mx-auto text-2xl text-slate-300" />
              <p className="text-xs uppercase font-black tracking-widest">Press "Scan Data" to load the business overview</p>
              <button
                onClick={fetchSummary}
                className="inline-flex items-center gap-1.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl py-2.5 px-5 text-[11px] font-black uppercase tracking-wide transition-colors"
              >
                <FiRefreshCw size={12} /> Scan Data
              </button>
            </div>
          ) : (
            <>
              {/* Row 1: Sales */}
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                <StatCard
                  icon={<FiTrendingUp size={16} />}
                  label="Total Order Value"
                  value={`₹${formatMoney(data.totals.totalOrderValue)}`}
                  sub={`${formatInt(data.totals.orderCount)} orders`}
                  color="bg-blue-600"
                />
                <StatCard
                  icon={<FiClock size={16} />}
                  label="Today's Order Value"
                  value={`₹${formatMoney(data.today.todayOrderValue)}`}
                  sub={`${formatInt(data.today.todayOrderCount)} orders today`}
                  color="bg-cyan-600"
                />
                <StatCard
                  icon={<FiPackage size={16} />}
                  label="This Month's Order Value"
                  value={`₹${formatMoney(data.thisMonth.monthOrderValue)}`}
                  sub={`${formatInt(data.thisMonth.monthOrderCount)} orders this month`}
                  color="bg-indigo-600"
                />
                <Link href="/dashboard/account/dd-tracking/ledger" className="block">
                  <StatCard
                    icon={<FiAlertCircle size={16} />}
                    label="DD Outstanding"
                    value={`₹${formatMoney(ddOutstanding?.totalValue || 0)}`}
                    sub={`${formatInt(ddOutstanding?.count || 0)} DDs issued, not returned`}
                    color="bg-amber-600"
                  />
                </Link>
              </div>

              {/* Row 2: Payments */}
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                <StatCard
                  icon={<FiCheckCircle size={16} />}
                  label="Received Payment"
                  value={`₹${formatMoney(data.totals.totalReceived)}`}
                  sub="all-time"
                  color="bg-emerald-600"
                />
                <StatCard
                  icon={<FiDollarSign size={16} />}
                  label="Pending Payment"
                  value={`₹${formatMoney(data.totals.pendingPaymentValue)}`}
                  sub="all-time"
                  color="bg-red-600"
                />
                <StatCard
                  icon={<FiDollarSign size={16} />}
                  label="Total Deducted"
                  value={`₹${formatMoney(data.totals.totalDeducted)}`}
                  sub="TDS + GST + Kasar, all-time"
                  color="bg-orange-600"
                />
                <StatCard
                  icon={<FiTruck size={16} />}
                  label="Today's Purchase Value"
                  value={`₹${formatMoney(data.purchase.todayPurchaseValue)}`}
                  sub={`${formatInt(data.purchase.openPurchaseRequests)} open purchase requests`}
                  color="bg-fuchsia-600"
                />
              </div>

              {/* GeM orders waiting on the Fetch GeM Orders page */}
              {data.gemQueue && (
                <div className="grid grid-cols-2 gap-3">
                  <Link href="/dashboard/orders/fetch-gem-orders" className="block">
                    <StatCard
                      icon={<FiPackage size={16} />}
                      label="Fetched GeM Orders (verify baaki)"
                      value={`₹${formatMoney(data.gemQueue.fetched.value)}`}
                      sub={`${formatInt(data.gemQueue.fetched.count)} orders`}
                      color="bg-sky-600"
                    />
                  </Link>
                  <Link href="/dashboard/orders/fetch-gem-orders" className="block">
                    <StatCard
                      icon={<FiFileText size={16} />}
                      label="GeM Intake (transfer baaki)"
                      value={`₹${formatMoney(data.gemQueue.intake.value)}`}
                      sub={`${formatInt(data.gemQueue.intake.count)} orders`}
                      color="bg-violet-600"
                    />
                  </Link>
                </div>
              )}

              {/* Month-wise sales */}
              {data.monthlySales && data.monthlySales.length > 0 && (
                <div className="bg-white border border-slate-200 rounded-2xl shadow-sm p-5">
                  <div className="flex items-center justify-between flex-wrap gap-2 mb-6">
                    <h3 className="text-xs font-black uppercase tracking-wider text-slate-900 flex items-center gap-1.5">
                      <FiTrendingUp className="text-blue-600" size={14} /> Month-wise Sales
                    </h3>
                    <span className="text-[10px] font-bold text-slate-400">
                      Order value, cancel/return chhod kar · halka bar = chalu mahina
                    </span>
                  </div>
                  <MonthlySalesChart rows={data.monthlySales} />
                </div>
              )}

              {/* Order Status Pipeline */}
              <div className="bg-white border border-slate-200 rounded-2xl shadow-sm p-5">
                <h3 className="text-xs font-black uppercase tracking-wider text-slate-900 flex items-center gap-1.5 mb-4">
                  <FiBarChart2 className="text-blue-600" size={14} /> Order Status Pipeline
                </h3>
                {data.statusBreakdown.length === 0 ? (
                  <p className="text-xs text-slate-400 uppercase font-bold tracking-widest text-center py-6">No orders yet</p>
                ) : (
                  <div className="space-y-2.5">
                    {data.statusBreakdown.map((s) => (
                      <div key={s.status} className="flex items-center gap-1.5 sm:gap-3">
                        <span className="w-16 sm:w-36 shrink-0 text-[8px] sm:text-[10px] font-black uppercase text-slate-600 truncate">{s.status}</span>
                        <div className="flex-1 min-w-0 bg-slate-100 rounded-full h-5 overflow-hidden">
                          <div
                            className={`h-full ${STATUS_COLORS[s.status] || "bg-slate-500"} rounded-full transition-all`}
                            style={{ width: `${Math.max(4, (s.value / maxStatusValue) * 100)}%` }}
                          />
                        </div>
                        <span className="w-8 sm:w-16 shrink-0 text-right text-[8px] sm:text-[10px] font-bold text-slate-500">{formatInt(s.count)}</span>
                        <span className="w-20 sm:w-28 shrink-0 text-right text-[9px] sm:text-[11px] font-black text-slate-800 truncate" title={`₹${formatMoney(s.value)}`}>₹{formatMoney(s.value)}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Sub-Party Order Totals (e.g. orders tagged "vinay" - handled by
                  an outside party but billed under this firm's GST) */}
              {data.subPartyBreakdown.length > 0 && (
                <div className="bg-white border border-slate-200 rounded-2xl shadow-sm p-5">
                  <div className="flex items-center justify-between flex-wrap gap-2 mb-4">
                    <h3 className="text-xs font-black uppercase tracking-wider text-slate-900 flex items-center gap-1.5">
                      <FiUsers className="text-blue-600" size={14} /> Sub-Party Order Totals (All-Time)
                    </h3>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {data.subPartyBreakdown.map((s) => (
                      <div
                        key={s.subParty}
                        className="flex items-center gap-2 bg-purple-50 border border-purple-200 rounded-xl px-3 py-2"
                      >
                        <span className="text-[11px] font-black text-slate-800 uppercase">{s.subParty}</span>
                        <span className="text-[10px] font-bold text-purple-700">× {formatInt(s.count)}</span>
                        <span className="text-[10px] font-bold text-slate-500">₹{formatMoney(s.value)}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Firm Order Totals — By Owner (Registered Companies' "Owner" field) */}
              {data.ownerBreakdown.length > 0 && (
                <div className="bg-white border border-slate-200 rounded-2xl shadow-sm p-5">
                  <div className="flex items-center justify-between flex-wrap gap-2 mb-4">
                    <h3 className="text-xs font-black uppercase tracking-wider text-slate-900 flex items-center gap-1.5">
                      <FiUsers className="text-blue-600" size={14} /> Firm Order Totals — By Owner (All-Time)
                    </h3>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {data.ownerBreakdown.map((o) => (
                      <div
                        key={o.owner}
                        className="flex items-center gap-2 bg-indigo-50 border border-indigo-200 rounded-xl px-3 py-2"
                      >
                        <span className="text-[11px] font-black text-slate-800 uppercase">{o.owner}</span>
                        <span className="text-[10px] font-bold text-indigo-700">× {formatInt(o.count)}</span>
                        <span className="text-[10px] font-bold text-slate-500">₹{formatMoney(o.value)}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Bills Generated Today */}
              <div className="bg-white border border-slate-200 rounded-2xl shadow-sm p-5">
                <div className="flex items-center justify-between flex-wrap gap-2 mb-4">
                  <h3 className="text-xs font-black uppercase tracking-wider text-slate-900 flex items-center gap-1.5">
                    <FiFileText className="text-blue-600" size={14} /> Bills Generated Today
                  </h3>
                  <span className="text-[10px] font-black text-slate-500">
                    {formatInt(data.billsToday.totalCount)} bills · ₹{formatMoney(data.billsToday.totalValue)}
                  </span>
                </div>
                {data.billsToday.byFirm.length === 0 ? (
                  <p className="text-xs text-slate-400 uppercase font-bold tracking-widest text-center py-6">No bills generated today</p>
                ) : (
                  <div className="flex flex-wrap gap-2">
                    {data.billsToday.byFirm.map((f) => (
                      <div
                        key={f.firmCode}
                        className="flex items-center gap-2 bg-slate-50 border border-slate-200 rounded-xl px-3 py-2"
                      >
                        <span className="text-[11px] font-black text-slate-800 uppercase">{f.firmCode}</span>
                        <span className="text-[10px] font-bold text-blue-700">× {f.count}</span>
                        <span className="text-[10px] font-bold text-slate-400">₹{formatMoney(f.value)}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Pending Bills by Firm + Bills Generated by Team Member */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                <div className="bg-white border border-slate-200 rounded-2xl shadow-sm p-5">
                  <div className="flex items-center justify-between flex-wrap gap-2 mb-4">
                    <h3 className="text-xs font-black uppercase tracking-wider text-slate-900 flex items-center gap-1.5">
                      <FiAlertCircle className="text-amber-600" size={14} /> Pending Bills — By Firm
                    </h3>
                    <span className="text-[10px] font-black text-slate-500">
                      {formatInt(data.pendingBillsByFirm.reduce((s, f) => s + f.count, 0))} bills ·{" "}
                      ₹{formatMoney(data.pendingBillsByFirm.reduce((s, f) => s + f.value, 0))}
                    </span>
                  </div>
                  {data.pendingBillsByFirm.length === 0 ? (
                    <p className="text-xs text-slate-400 uppercase font-bold tracking-widest text-center py-6">No pending bills</p>
                  ) : (
                    <div className="flex flex-wrap gap-2">
                      {data.pendingBillsByFirm.map((f) => (
                        <div
                          key={f.firmCode}
                          className="flex items-center gap-2 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2"
                        >
                          <span className="text-[11px] font-black text-slate-800 uppercase">{f.firmCode}</span>
                          <span className="text-[10px] font-bold text-amber-700">× {f.count}</span>
                          <span className="text-[10px] font-bold text-slate-400">₹{formatMoney(f.value)}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="bg-white border border-slate-200 rounded-2xl shadow-sm p-5">
                  <div className="flex items-center justify-between flex-wrap gap-2 mb-4">
                    <h3 className="text-xs font-black uppercase tracking-wider text-slate-900 flex items-center gap-1.5">
                      <FiFileText className="text-blue-600" size={14} /> Bills Generated — By Team Member
                    </h3>
                  </div>

                  <span className="text-[9px] font-black uppercase text-slate-400 tracking-wider block mb-2">Today</span>
                  {data.billsByUserToday.length === 0 ? (
                    <p className="text-xs text-slate-400 uppercase font-bold tracking-widest text-center py-3">No bills generated today yet</p>
                  ) : (
                    <div className="flex flex-wrap gap-2">
                      {data.billsByUserToday.map((u) => (
                        <div
                          key={u.username}
                          className="flex items-center gap-2 bg-emerald-50 border border-emerald-200 rounded-xl px-3 py-2"
                        >
                          <span className="text-[11px] font-black text-slate-800 uppercase">{u.username}</span>
                          <span className="text-[10px] font-bold text-emerald-700">× {u.count}</span>
                          <span className="text-[10px] font-bold text-slate-400">₹{formatMoney(u.value)}</span>
                        </div>
                      ))}
                    </div>
                  )}

                  <span className="text-[9px] font-black uppercase text-slate-400 tracking-wider block mt-4 mb-2">All-time</span>
                  {data.billsByUser.length === 0 ? (
                    <p className="text-xs text-slate-400 uppercase font-bold tracking-widest text-center py-3">No bills generated yet</p>
                  ) : (
                    <div className="flex flex-wrap gap-2">
                      {data.billsByUser.map((u) => (
                        <div
                          key={u.username}
                          className="flex items-center gap-2 bg-blue-50 border border-blue-200 rounded-xl px-3 py-2"
                        >
                          <span className="text-[11px] font-black text-slate-800 uppercase">{u.username}</span>
                          <span className="text-[10px] font-bold text-blue-700">× {u.count}</span>
                          <span className="text-[10px] font-bold text-slate-400">₹{formatMoney(u.value)}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {/* GeM Sync Report */}
              {data.gemSync && (
                <div className="bg-white border border-slate-200 rounded-2xl shadow-sm p-5">
                  <h3 className="text-xs font-black uppercase tracking-wider text-slate-900 flex items-center gap-1.5 mb-4">
                    <FiRefreshCw className="text-blue-600" size={14} /> GeM Sync Report
                  </h3>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <span className="text-[9px] font-black uppercase text-slate-400 tracking-wider block mb-2">
                        Requirement Mapping Actions (All-Time)
                      </span>
                      <div className="flex flex-wrap gap-2">
                        <div className="flex items-center gap-1.5 bg-emerald-50 border border-emerald-200 rounded-xl px-3 py-2">
                          <span className="text-[10px] font-black text-emerald-700 uppercase">OK Link</span>
                          <span className="text-xs font-black text-emerald-800">{formatInt(data.gemSync.actions.okLink)}</span>
                        </div>
                        <div className="flex items-center gap-1.5 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2">
                          <span className="text-[10px] font-black text-amber-700 uppercase">Update Stock</span>
                          <span className="text-xs font-black text-amber-800">{formatInt(data.gemSync.actions.updateStock)}</span>
                        </div>
                        <div className="flex items-center gap-1.5 bg-blue-50 border border-blue-200 rounded-xl px-3 py-2">
                          <span className="text-[10px] font-black text-blue-700 uppercase">New Link</span>
                          <span className="text-xs font-black text-blue-800">{formatInt(data.gemSync.actions.newLink)}</span>
                        </div>
                      </div>
                    </div>

                    <div>
                      <span className="text-[9px] font-black uppercase text-slate-400 tracking-wider block mb-2">
                        Sync Checklist (Current)
                      </span>
                      <div className="flex flex-wrap gap-2">
                        <div className="flex items-center gap-1.5 bg-slate-50 border border-slate-200 rounded-xl px-3 py-2">
                          <span className="text-[10px] font-black text-slate-600 uppercase">Stock Update</span>
                          <span className="text-xs font-black text-amber-700">{formatInt(data.gemSync.checklist.stockUpdate.pending)} pending</span>
                          <span className="text-xs font-black text-emerald-700">{formatInt(data.gemSync.checklist.stockUpdate.synced)} synced</span>
                        </div>
                        <div className="flex items-center gap-1.5 bg-slate-50 border border-slate-200 rounded-xl px-3 py-2">
                          <span className="text-[10px] font-black text-slate-600 uppercase">New Upload Link</span>
                          <span className="text-xs font-black text-amber-700">{formatInt(data.gemSync.checklist.newUploadLink.pending)} pending</span>
                          <span className="text-xs font-black text-emerald-700">{formatInt(data.gemSync.checklist.newUploadLink.synced)} synced</span>
                        </div>
                      </div>
                    </div>
                  </div>

                  {data.gemSync.byUserToday.length > 0 && (
                    <div className="mt-4 pt-4 border-t border-slate-100">
                      <span className="text-[9px] font-black uppercase text-slate-400 tracking-wider block mb-2">
                        Requirement Mapping Actions — By User (Today)
                      </span>
                      <div className="overflow-x-auto">
                        <table className="w-full text-left text-xs border-collapse">
                          <thead>
                            <tr className="bg-slate-50 text-slate-500 font-bold uppercase tracking-wider border-b border-slate-200">
                              <th className="py-2 px-3">User</th>
                              <th className="py-2 px-3 text-center">OK Link</th>
                              <th className="py-2 px-3 text-center">Update Stock</th>
                              <th className="py-2 px-3 text-center">New Link</th>
                              <th className="py-2 px-3 text-center">Total</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {data.gemSync.byUserToday.map((u) => (
                              <tr key={u.username} className="hover:bg-blue-50/40 transition-colors">
                                <td className="py-2 px-3 font-black text-slate-800">{u.username}</td>
                                <td className="py-2 px-3 text-center font-mono font-bold text-emerald-700">{u.okLink || "—"}</td>
                                <td className="py-2 px-3 text-center font-mono font-bold text-amber-700">{u.updateStock || "—"}</td>
                                <td className="py-2 px-3 text-center font-mono font-bold text-blue-700">{u.newLink || "—"}</td>
                                <td className="py-2 px-3 text-center font-mono font-bold text-slate-800">{u.total}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}

                  {data.gemSync.syncActionsByUserToday.length > 0 && (
                    <div className="mt-4 pt-4 border-t border-slate-100">
                      <span className="text-[9px] font-black uppercase text-slate-400 tracking-wider block mb-2">
                        Sync Checklist Actions — By User (Today)
                      </span>
                      <div className="overflow-x-auto">
                        <table className="w-full text-left text-xs border-collapse">
                          <thead>
                            <tr className="bg-slate-50 text-slate-500 font-bold uppercase tracking-wider border-b border-slate-200">
                              <th className="py-2 px-3">User</th>
                              <th className="py-2 px-3 text-center">Stock Update Synced</th>
                              <th className="py-2 px-3 text-center">New Upload Link Synced</th>
                              <th className="py-2 px-3 text-center">Total</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {data.gemSync.syncActionsByUserToday.map((u) => (
                              <tr key={u.username} className="hover:bg-blue-50/40 transition-colors">
                                <td className="py-2 px-3 font-black text-slate-800">{u.username}</td>
                                <td className="py-2 px-3 text-center font-mono font-bold text-amber-700">{u.stockUpdateSynced || "—"}</td>
                                <td className="py-2 px-3 text-center font-mono font-bold text-blue-700">{u.newLinkSynced || "—"}</td>
                                <td className="py-2 px-3 text-center font-mono font-bold text-slate-800">{u.total}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Team Activity Today */}
              <div className="bg-white border border-slate-200 rounded-2xl shadow-sm overflow-hidden">
                <div className="p-5 border-b border-slate-100">
                  <h3 className="text-xs font-black uppercase tracking-wider text-slate-900 flex items-center gap-1.5">
                    <FiUsers className="text-blue-600" size={14} /> Team Activity — Today
                  </h3>
                  <p className="text-[10px] text-slate-400 mt-1">
                    Orders created, GeM Sync files uploaded / products completed, and order-status +
                    purchase actions logged today — per team member.
                  </p>
                </div>
                {data.teamActivity.length === 0 ? (
                  <div className="text-center py-10 text-slate-400 text-xs font-bold uppercase tracking-widest">
                    No activity logged today yet
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs border-collapse">
                      <thead>
                        <tr className="bg-slate-50 text-slate-500 font-bold uppercase tracking-wider border-b border-slate-200">
                          <th className="py-2.5 px-4">Team Member</th>
                          <th className="py-2.5 px-4 text-center">Orders Added</th>
                          <th className="py-2.5 px-4 text-center">Order Qty</th>
                          <th className="py-2.5 px-4 text-center">GeM Files Uploaded</th>
                          <th className="py-2.5 px-4 text-center">GeM Products Completed</th>
                          <th className="py-2.5 px-4 text-center">Other Actions</th>
                          <th className="py-2.5 px-4">Breakdown</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {data.teamActivity.map((row) => (
                          <tr key={row.username} className="hover:bg-blue-50/40 transition-colors">
                            <td className="py-2.5 px-4 font-black text-slate-800">{row.username}</td>
                            <td className="py-2.5 px-4 text-center font-mono font-bold text-blue-700">{row.ordersCreated || "—"}</td>
                            <td className="py-2.5 px-4 text-center font-mono text-slate-500">{row.ordersCreatedQty || "—"}</td>
                            <td className="py-2.5 px-4 text-center font-mono font-bold text-fuchsia-700">{row.filesUploaded || "—"}</td>
                            <td className="py-2.5 px-4 text-center font-mono font-bold text-emerald-700">{row.productsCompleted || "—"}</td>
                            <td className="py-2.5 px-4 text-center font-mono font-bold text-slate-700">{row.totalActions || "—"}</td>
                            <td className="py-2.5 px-4">
                              <div className="flex flex-wrap gap-1.5">
                                {Object.entries(row.actions).map(([action, count]) => (
                                  <span
                                    key={action}
                                    className="bg-slate-50 border border-slate-200 text-slate-600 text-[9px] font-black uppercase px-2 py-0.5 rounded-full"
                                  >
                                    {action} × {count}
                                  </span>
                                ))}
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {/* Team Performance - per-member day-wise / month-wise trend */}
              <div className="bg-white border border-slate-200 rounded-2xl shadow-sm overflow-hidden">
                <div className="p-5 border-b border-slate-100 flex items-center justify-between flex-wrap gap-3">
                  <div>
                    <h3 className="text-xs font-black uppercase tracking-wider text-slate-900 flex items-center gap-1.5">
                      <FiTrendingUp className="text-blue-600" size={14} /> Team Performance
                    </h3>
                    <p className="text-[10px] text-slate-400 mt-1">
                      {dailyBucketBy === "day" ? "Day-wise" : "Month-wise"} activity trend for the selected team member.
                    </p>
                  </div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <select
                      value={selectedMember}
                      onChange={(e) => setSelectedMember(e.target.value)}
                      disabled={!perfData || perfData.length === 0}
                      className="bg-slate-50 border border-slate-200 rounded-xl py-2 px-3 text-[11px] font-black uppercase text-slate-700 focus:outline-none focus:border-blue-500 disabled:opacity-50"
                    >
                      {(perfData || []).map((r) => (
                        <option key={r.username} value={r.username}>
                          {r.username}
                        </option>
                      ))}
                    </select>
                    <div className="flex items-center gap-1.5 bg-slate-100 rounded-xl p-1">
                      <button
                        onClick={() => setPerfRange("month")}
                        className={`px-3 py-1.5 rounded-lg text-[10px] font-black uppercase tracking-wide transition-colors ${
                          perfRange === "month" ? "bg-white text-blue-700 shadow-sm" : "text-slate-500 hover:text-slate-700"
                        }`}
                      >
                        This Month
                      </button>
                      <button
                        onClick={() => setPerfRange("year")}
                        className={`px-3 py-1.5 rounded-lg text-[10px] font-black uppercase tracking-wide transition-colors ${
                          perfRange === "year" ? "bg-white text-blue-700 shadow-sm" : "text-slate-500 hover:text-slate-700"
                        }`}
                      >
                        This Year
                      </button>
                    </div>
                  </div>
                </div>

                {perfLoading || dailyLoading ? (
                  <div className="flex justify-center items-center py-10">
                    <div className="animate-spin rounded-full h-5 w-5 border-t-2 border-blue-500"></div>
                  </div>
                ) : !selectedMember || !dailySeries || dailySeries.length === 0 ? (
                  <p className="text-xs text-slate-400 uppercase font-bold tracking-widest text-center py-10">
                    No activity logged {perfRange === "month" ? "this month" : "this year"} yet
                  </p>
                ) : (
                  <div className="p-5">
                    <div className="overflow-x-auto">
                      <div className="min-w-[560px]">
                        <div className="flex items-end gap-1 h-48 border-b border-slate-200 pb-1">
                          {dailySeries.map((d) => {
                            const score = dayScore(d);
                            return (
                              <div key={d.bucket} className="flex-1 h-full flex items-end">
                                <div
                                  className={`w-full rounded-t transition-all ${score > 0 ? "bg-blue-600 hover:bg-blue-700" : "bg-slate-100"}`}
                                  style={{ height: `${score > 0 ? Math.max(3, (score / maxDailyValue) * 100) : 2}%` }}
                                  title={`${d.bucket}: ${score} actions — ${d.ordersCreated} orders, ${d.filesUploaded} files, ${d.productsCompleted} products`}
                                />
                              </div>
                            );
                          })}
                        </div>
                        <div className="flex gap-1 mt-1">
                          {dailySeries.map((d) => (
                            <span key={d.bucket} className="flex-1 text-center text-[8px] font-bold text-slate-400">
                              {formatBucketLabel(d.bucket, dailyBucketBy)}
                            </span>
                          ))}
                        </div>
                      </div>
                    </div>
                    <p className="text-[10px] font-bold text-slate-500 mt-4">
                      Total this {perfRange === "month" ? "month" : "year"}:{" "}
                      <span className="text-slate-800">{formatInt(dailySeries.reduce((s, d) => s + dayScore(d), 0))} actions</span>
                      {" · "}
                      {formatInt(dailySeries.reduce((s, d) => s + d.ordersCreated, 0))} orders
                      {" · "}
                      {formatInt(dailySeries.reduce((s, d) => s + d.filesUploaded, 0))} files
                      {" · "}
                      {formatInt(dailySeries.reduce((s, d) => s + d.productsCompleted, 0))} products
                    </p>
                  </div>
                )}
              </div>

              {/* GeM fetch histories - both of these otherwise live behind a
                  popup on their own page. Side by side here they answer the
                  one question this dashboard should answer about them: which
                  firm's data has gone stale. */}
              <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">

                {/* Orders: one row per firm, last fetch only */}
                <div className="bg-white border border-slate-200 rounded-2xl shadow-sm overflow-hidden">
                  <div className="p-5 border-b border-slate-100">
                    <h3 className="text-xs font-black uppercase tracking-wider text-slate-900 flex items-center gap-1.5">
                      <FiTruck className="text-blue-600" size={14} /> GeM Order Fetch — Firm-wise
                    </h3>
                    <p className="text-[10px] text-slate-400 mt-1">
                      Last time each firm&apos;s GeM orders were pulled in, newest first.
                    </p>
                  </div>

                  {fetchHistoryLoading ? (
                    <div className="flex justify-center items-center py-10">
                      <div className="animate-spin rounded-full h-5 w-5 border-t-2 border-blue-500"></div>
                    </div>
                  ) : visibleOrderFetchHistory.length === 0 ? (
                    <p className="text-xs text-slate-400 uppercase font-bold tracking-widest text-center py-10">
                      No firms fetched yet
                    </p>
                  ) : (
                    <div className="max-h-80 overflow-y-auto divide-y divide-slate-100">
                      {visibleOrderFetchHistory.map((f) => (
                        <div key={f.firmCode} className="px-5 py-3 flex items-center justify-between gap-3">
                          <div className="min-w-0">
                            <p className="text-xs font-black text-slate-800 truncate">{f.firmName || f.firmCode}</p>
                            <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">{f.firmCode}</p>
                          </div>
                          {f.lastFetchedAt ? (
                            <div className="text-right shrink-0">
                              <p className="text-xs font-bold text-slate-700 font-mono">
                                {formatDate(f.lastFetchedAt)}{" "}
                                <span className="text-slate-400">{new Date(f.lastFetchedAt).toLocaleTimeString("en-GB")}</span>
                              </p>
                              <p className="text-[10px] font-bold text-blue-600">{formatRelativeTime(f.lastFetchedAt)}</p>
                            </div>
                          ) : (
                            <span className="text-[10px] font-black uppercase tracking-wider text-amber-700 bg-amber-50 border border-amber-200 rounded-lg py-1 px-2 shrink-0">
                              Never fetched
                            </span>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Every firm's most recent catalogue fetch, including firms
                    never fetched at all - see app/api/gem-sync/route.ts's
                    catalogueFetchLog handler. */}
                <div className="bg-white border border-slate-200 rounded-2xl shadow-sm overflow-hidden">
                  <div className="p-5 border-b border-slate-100">
                    <h3 className="text-xs font-black uppercase tracking-wider text-slate-900 flex items-center gap-1.5">
                      <FiPackage className="text-blue-600" size={14} /> GeM Catalogue Fetch History
                    </h3>
                    <p className="text-[10px] text-slate-400 mt-1">
                      Every firm&apos;s most recent catalogue fetch, newest first.
                    </p>
                  </div>

                  {fetchHistoryLoading ? (
                    <div className="flex justify-center items-center py-10">
                      <div className="animate-spin rounded-full h-5 w-5 border-t-2 border-blue-500"></div>
                    </div>
                  ) : visibleCatalogueFetchLog.length === 0 ? (
                    <p className="text-xs text-slate-400 uppercase font-bold tracking-widest text-center py-10">
                      No catalogue fetch recorded yet
                    </p>
                  ) : (
                    <div className="max-h-80 overflow-y-auto">
                      <table className="w-full text-left text-xs border-collapse">
                        <thead className="sticky top-0 bg-slate-50 text-slate-400 font-black uppercase tracking-wider text-[10px]">
                          <tr>
                            <th className="py-2 px-5">Firm</th>
                            <th className="py-2 px-2.5 text-right">Items</th>
                            <th className="py-2 px-2.5">Fetched At</th>
                            <th className="py-2 px-5 text-right">How Long Ago</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {visibleCatalogueFetchLog.map((entry) => (
                            <tr key={entry.firmCode}>
                              <td className="py-2.5 px-5">
                                <span className="font-black text-slate-800">{entry.firmCode}</span>
                                <span className="block text-[10px] text-slate-400 font-bold uppercase">{entry.firmName}</span>
                              </td>
                              {entry.fetchedAt ? (
                                <>
                                  <td className="py-2.5 px-2.5 text-right font-mono text-slate-500">{entry.itemCount}</td>
                                  <td className="py-2.5 px-2.5 font-mono text-slate-500">
                                    {formatDateTime(entry.fetchedAt)}
                                  </td>
                                  <td className="py-2.5 px-5 text-right font-bold text-blue-600">{formatRelativeTime(entry.fetchedAt)}</td>
                                </>
                              ) : (
                                <td colSpan={3} className="py-2.5 px-5 text-right">
                                  <span className="text-[10px] font-black uppercase tracking-widest text-red-400">Never Fetched</span>
                                </td>
                              )}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>

              </div>

              {/* Bank Statements: how long since each firm's account was last
                  topped up with a fresh upload - most-stale first, so a
                  forgotten account doesn't just sit there quietly. */}
              <div className="bg-white border border-slate-200 rounded-2xl shadow-sm overflow-hidden">
                <div className="p-5 border-b border-slate-100">
                  <h3 className="text-xs font-black uppercase tracking-wider text-slate-900 flex items-center gap-1.5">
                    <FiFileText className="text-blue-600" size={14} /> Bank Statements — Last Updated
                  </h3>
                  <p className="text-[10px] text-slate-400 mt-1">
                    Most stale first — how long since each firm&apos;s statement was last refreshed.
                  </p>
                </div>
                {data.bankStatements.length === 0 ? (
                  <p className="text-xs text-slate-400 uppercase font-bold tracking-widest text-center py-10">
                    No statements uploaded yet
                  </p>
                ) : (
                  <div className="max-h-96 overflow-y-auto">
                    <table className="w-full text-left text-xs border-collapse">
                      <thead className="sticky top-0 bg-slate-50 text-slate-400 font-black uppercase tracking-wider text-[10px]">
                        <tr>
                          <th className="py-2 px-5">Firm</th>
                          <th className="py-2 px-2.5">Bank</th>
                          <th className="py-2 px-2.5">Account No.</th>
                          <th className="py-2 px-2.5 text-right">Closing Balance</th>
                          <th className="py-2 px-2.5">Last Updated</th>
                          <th className="py-2 px-5 text-right">Days Since Update</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {data.bankStatements.map((s, idx) => {
                          const days = s.daysSinceUpdate;
                          const tone =
                            days === null
                              ? "bg-slate-50 border-slate-200 text-slate-500"
                              : days > 15
                              ? "bg-red-50 border-red-200 text-red-700"
                              : days > 7
                              ? "bg-amber-50 border-amber-200 text-amber-700"
                              : "bg-emerald-50 border-emerald-200 text-emerald-700";
                          return (
                            <tr key={`${s.firmName}-${s.accountNumber}-${idx}`}>
                              <td className="py-2.5 px-5 font-black text-slate-800">{s.firmName}</td>
                              <td className="py-2.5 px-2.5 text-slate-600">{s.bankName || "—"}</td>
                              <td className="py-2.5 px-2.5 font-mono text-slate-500">{s.accountNumber || "—"}</td>
                              <td className="py-2.5 px-2.5 text-right font-mono font-bold text-slate-800">
                                ₹{formatMoney(s.closingBalance)}
                              </td>
                              <td className="py-2.5 px-2.5 font-mono text-slate-500">
                                {s.updatedAt ? formatDate(s.updatedAt) : "—"}
                              </td>
                              <td className="py-2.5 px-5 text-right">
                                <span className={`inline-flex items-center gap-1 border text-[10px] font-black uppercase px-2 py-1 rounded-full ${tone}`}>
                                  {days === null ? "—" : `${days} day${days === 1 ? "" : "s"}`}
                                </span>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </BlockGuard>
  );
}
