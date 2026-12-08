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
  reconPending?: {
    count: number;
    value: number;
    reviewCount: number;
    unmatchedCount: number;
    byFirm: { firmCode: string; count: number; value: number; reviewCount: number; unmatchedCount: number }[];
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
  href,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
  sub?: string;
  color: string;
  href?: string;
}) {
  const body = (
    <div className="h-full bg-white border border-slate-200 rounded-xl shadow-sm px-3 py-2.5 flex items-start gap-2.5 hover:border-blue-300 transition-colors">
      <div className={`${color} text-white p-1.5 rounded-lg shrink-0`}>{icon}</div>
      <div className="min-w-0">
        <span className="text-[9px] font-black uppercase text-slate-400 tracking-wider block truncate" title={label}>{label}</span>
        <span className="text-sm sm:text-base font-black text-slate-800 block leading-tight truncate" title={value}>{value}</span>
        {sub && <span className="text-[9px] text-slate-400 font-bold block truncate" title={sub}>{sub}</span>}
      </div>
    </div>
  );
  return href ? (
    <Link href={href} className="block">
      {body}
    </Link>
  ) : (
    body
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
        <div className="w-12 shrink-0 relative h-36">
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
        <div className="flex-1 relative h-36">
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
      <div className="p-3 md:p-5 bg-slate-50 min-h-screen">
        <div className="max-w-[1500px] mx-auto flex flex-col gap-3">
          {/* Header: one line - back link, title, firm filter, scan */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-3 min-w-0">
              <Link
                href="/dashboard"
                className="text-slate-400 hover:text-blue-600 transition-colors p-1.5 rounded-lg hover:bg-white"
                title="Back to Dashboard"
              >
                <FiArrowLeft size={16} />
              </Link>
              <h1 className="text-lg font-black uppercase tracking-tight text-slate-900 flex items-center gap-2">
                <FiBarChart2 className="text-blue-600" /> Summary
              </h1>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={firmFilter}
                onChange={(e) => setFirmFilter(e.target.value)}
                className="bg-white border border-slate-200 rounded-lg py-1.5 px-2.5 text-xs text-slate-700 focus:outline-none focus:border-blue-500 font-bold min-w-0 max-w-[45vw] sm:max-w-[220px] truncate"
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
                className="flex items-center gap-1.5 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white rounded-lg py-1.5 px-3 text-[11px] font-black uppercase tracking-wide transition-colors shrink-0"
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
            <div className="bg-white border border-slate-200 rounded-xl shadow-sm py-12 text-center text-slate-400 space-y-3">
              <FiBarChart2 className="mx-auto text-2xl text-slate-300" />
              <p className="text-xs uppercase font-black tracking-widest">Press &quot;Scan Data&quot; to load the business overview</p>
              <button
                onClick={fetchSummary}
                className="inline-flex items-center gap-1.5 bg-blue-600 hover:bg-blue-700 text-white rounded-lg py-2 px-4 text-[11px] font-black uppercase tracking-wide transition-colors"
              >
                <FiRefreshCw size={12} /> Scan Data
              </button>
            </div>
          ) : (
            <>
              {/* All headline numbers in one dense grid */}
              <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-2">
                <StatCard
                  icon={<FiTrendingUp size={14} />}
                  label="Total Order Value"
                  value={`₹${formatMoney(data.totals.totalOrderValue)}`}
                  sub={`${formatInt(data.totals.orderCount)} orders`}
                  color="bg-blue-600"
                />
                <StatCard
                  icon={<FiClock size={14} />}
                  label="Today's Order Value"
                  value={`₹${formatMoney(data.today.todayOrderValue)}`}
                  sub={`${formatInt(data.today.todayOrderCount)} orders today`}
                  color="bg-cyan-600"
                />
                <StatCard
                  icon={<FiPackage size={14} />}
                  label="This Month"
                  value={`₹${formatMoney(data.thisMonth.monthOrderValue)}`}
                  sub={`${formatInt(data.thisMonth.monthOrderCount)} orders this month`}
                  color="bg-indigo-600"
                />
                <StatCard
                  icon={<FiCheckCircle size={14} />}
                  label="Received Payment"
                  value={`₹${formatMoney(data.totals.totalReceived)}`}
                  sub="all-time"
                  color="bg-emerald-600"
                />
                <StatCard
                  icon={<FiDollarSign size={14} />}
                  label="Pending Payment"
                  value={`₹${formatMoney(data.totals.pendingPaymentValue)}`}
                  sub="all-time"
                  color="bg-red-600"
                />
                <StatCard
                  icon={<FiDollarSign size={14} />}
                  label="Total Deducted"
                  value={`₹${formatMoney(data.totals.totalDeducted)}`}
                  sub="TDS + GST + Kasar"
                  color="bg-orange-600"
                />
                <StatCard
                  href="/dashboard/account/dd-tracking/ledger"
                  icon={<FiAlertCircle size={14} />}
                  label="DD Outstanding"
                  value={`₹${formatMoney(ddOutstanding?.totalValue || 0)}`}
                  sub={`${formatInt(ddOutstanding?.count || 0)} DDs not returned`}
                  color="bg-amber-600"
                />
                <StatCard
                  icon={<FiTruck size={14} />}
                  label="Today's Purchase"
                  value={`₹${formatMoney(data.purchase.todayPurchaseValue)}`}
                  sub={`${formatInt(data.purchase.openPurchaseRequests)} open purchase requests`}
                  color="bg-fuchsia-600"
                />
                {data.gemQueue && (
                  <>
                    <StatCard
                      href="/dashboard/orders/fetch-gem-orders"
                      icon={<FiPackage size={14} />}
                      label="Fetched GeM (verify baaki)"
                      value={`₹${formatMoney(data.gemQueue.fetched.value)}`}
                      sub={`${formatInt(data.gemQueue.fetched.count)} orders`}
                      color="bg-sky-600"
                    />
                    <StatCard
                      href="/dashboard/orders/fetch-gem-orders"
                      icon={<FiFileText size={14} />}
                      label="GeM Intake (transfer baaki)"
                      value={`₹${formatMoney(data.gemQueue.intake.value)}`}
                      sub={`${formatInt(data.gemQueue.intake.count)} orders`}
                      color="bg-violet-600"
                    />
                  </>
                )}
              </div>

              {/* Month-wise sales + status pipeline side by side */}
              <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
                {data.monthlySales && data.monthlySales.length > 0 && (
                  <Panel
                    className="lg:col-span-2"
                    icon={<FiTrendingUp className="text-blue-600" size={13} />}
                    title="Month-wise Sales"
                    right={<span className="text-slate-400">cancel/return chhod kar · halka = chalu mahina</span>}
                  >
                    <div className="pt-4">
                      <MonthlySalesChart rows={data.monthlySales} />
                    </div>
                  </Panel>
                )}
                <Panel
                  className={data.monthlySales && data.monthlySales.length > 0 ? "" : "lg:col-span-3"}
                  icon={<FiBarChart2 className="text-blue-600" size={13} />}
                  title="Order Status Pipeline"
                >
                  {data.statusBreakdown.length === 0 ? (
                    <Empty text="No orders yet" />
                  ) : (
                    <div className="space-y-1.5">
                      {data.statusBreakdown.map((s) => (
                        <div key={s.status}>
                          <div className="flex items-baseline justify-between gap-2 text-[10px]">
                            <span className="font-black uppercase text-slate-600 truncate">{s.status}</span>
                            <span className="shrink-0">
                              <span className="font-bold text-slate-400">{formatInt(s.count)} · </span>
                              <span className="font-black text-slate-800">₹{formatMoney(s.value)}</span>
                            </span>
                          </div>
                          <div className="bg-slate-100 rounded-full h-1.5 overflow-hidden mt-0.5">
                            <div
                              className={`h-full ${STATUS_COLORS[s.status] || "bg-slate-500"} rounded-full`}
                              style={{ width: `${Math.max(2, (s.value / maxStatusValue) * 100)}%` }}
                            />
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </Panel>
              </div>

              {/* Firm-wise work still waiting */}
              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
                {data.reconPending && (
                  <Panel
                    href="/dashboard/account/reconciliation"
                    icon={<FiCheckCircle className="text-blue-600" size={13} />}
                    title="Bank Reconciliation — Solve Baaki"
                    right={
                      <span title={`${data.reconPending.reviewCount} confirm baaki · ${data.reconPending.unmatchedCount} unmatched`}>
                        {formatInt(data.reconPending.count)} · ₹{formatMoney(data.reconPending.value)}
                      </span>
                    }
                  >
                    {data.reconPending.byFirm.length === 0 ? (
                      <Empty text="Sab solve ho gaya" />
                    ) : (
                      <div className="flex flex-wrap gap-1.5">
                        {data.reconPending.byFirm.map((f) => (
                          <Chip
                            key={f.firmCode}
                            name={f.firmCode}
                            count={f.count}
                            value={f.value}
                            tone="blue"
                            title={`${f.reviewCount} confirm baaki · ${f.unmatchedCount} unmatched`}
                          />
                        ))}
                      </div>
                    )}
                  </Panel>
                )}

                <Panel
                  icon={<FiAlertCircle className="text-amber-600" size={13} />}
                  title="Pending Bills — By Firm"
                  right={
                    <>
                      {formatInt(data.pendingBillsByFirm.reduce((s, f) => s + f.count, 0))} · ₹
                      {formatMoney(data.pendingBillsByFirm.reduce((s, f) => s + f.value, 0))}
                    </>
                  }
                >
                  {data.pendingBillsByFirm.length === 0 ? (
                    <Empty text="No pending bills" />
                  ) : (
                    <div className="flex flex-wrap gap-1.5">
                      {data.pendingBillsByFirm.map((f) => (
                        <Chip key={f.firmCode} name={f.firmCode} count={f.count} value={f.value} tone="amber" />
                      ))}
                    </div>
                  )}
                </Panel>

                <Panel
                  icon={<FiFileText className="text-blue-600" size={13} />}
                  title="Bills Generated Today"
                  right={
                    <>
                      {formatInt(data.billsToday.totalCount)} · ₹{formatMoney(data.billsToday.totalValue)}
                    </>
                  }
                >
                  {data.billsToday.byFirm.length === 0 ? (
                    <Empty text="No bills generated today" />
                  ) : (
                    <div className="flex flex-wrap gap-1.5">
                      {data.billsToday.byFirm.map((f) => (
                        <Chip key={f.firmCode} name={f.firmCode} count={f.count} value={f.value} tone="slate" />
                      ))}
                    </div>
                  )}
                </Panel>

                <Panel icon={<FiFileText className="text-blue-600" size={13} />} title="Bills Generated — By Team Member">
                  <SubLabel>Today</SubLabel>
                  {data.billsByUserToday.length === 0 ? (
                    <Empty text="No bills generated today yet" />
                  ) : (
                    <div className="flex flex-wrap gap-1.5">
                      {data.billsByUserToday.map((u) => (
                        <Chip key={u.username} name={u.username} count={u.count} value={u.value} tone="emerald" />
                      ))}
                    </div>
                  )}
                  <SubLabel className="mt-2.5">All-time</SubLabel>
                  {data.billsByUser.length === 0 ? (
                    <Empty text="No bills generated yet" />
                  ) : (
                    <div className="flex flex-wrap gap-1.5">
                      {data.billsByUser.map((u) => (
                        <Chip key={u.username} name={u.username} count={u.count} value={u.value} tone="blue" />
                      ))}
                    </div>
                  )}
                </Panel>

                {data.ownerBreakdown.length > 0 && (
                  <Panel icon={<FiUsers className="text-blue-600" size={13} />} title="Firm Order Totals — By Owner (All-Time)">
                    <div className="flex flex-wrap gap-1.5">
                      {data.ownerBreakdown.map((o) => (
                        <Chip key={o.owner} name={o.owner} count={o.count} value={o.value} tone="indigo" />
                      ))}
                    </div>
                  </Panel>
                )}

                {/* Orders tagged to an outside party (e.g. "vinay") but billed under this firm's GST */}
                {data.subPartyBreakdown.length > 0 && (
                  <Panel icon={<FiUsers className="text-blue-600" size={13} />} title="Sub-Party Order Totals (All-Time)">
                    <div className="flex flex-wrap gap-1.5">
                      {data.subPartyBreakdown.map((s) => (
                        <Chip key={s.subParty} name={s.subParty} count={s.count} value={s.value} tone="purple" />
                      ))}
                    </div>
                  </Panel>
                )}
              </div>

              {/* GeM Sync report + Team performance */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                {data.gemSync && (
                  <Panel icon={<FiRefreshCw className="text-blue-600" size={13} />} title="GeM Sync Report">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <SubLabel>Requirement Mapping (All-Time)</SubLabel>
                        <div className="flex flex-wrap gap-1.5">
                          <CountPill label="OK Link" value={data.gemSync.actions.okLink} tone="emerald" />
                          <CountPill label="Update Stock" value={data.gemSync.actions.updateStock} tone="amber" />
                          <CountPill label="New Link" value={data.gemSync.actions.newLink} tone="blue" />
                        </div>
                      </div>
                      <div>
                        <SubLabel>Sync Checklist (Current)</SubLabel>
                        <div className="space-y-1">
                          <div className="flex items-center gap-1.5 text-[10px] font-black">
                            <span className="text-slate-600 uppercase w-24">Stock Update</span>
                            <span className="text-amber-700">{formatInt(data.gemSync.checklist.stockUpdate.pending)} pending</span>
                            <span className="text-emerald-700">{formatInt(data.gemSync.checklist.stockUpdate.synced)} synced</span>
                          </div>
                          <div className="flex items-center gap-1.5 text-[10px] font-black">
                            <span className="text-slate-600 uppercase w-24">New Upload Link</span>
                            <span className="text-amber-700">{formatInt(data.gemSync.checklist.newUploadLink.pending)} pending</span>
                            <span className="text-emerald-700">{formatInt(data.gemSync.checklist.newUploadLink.synced)} synced</span>
                          </div>
                        </div>
                      </div>
                    </div>

                    {data.gemSync.byUserToday.length > 0 && (
                      <div className="mt-3 pt-2.5 border-t border-slate-100">
                        <SubLabel>Requirement Mapping — By User (Today)</SubLabel>
                        <MiniTable
                          head={["User", "OK Link", "Update Stock", "New Link", "Total"]}
                          rows={data.gemSync.byUserToday.map((u) => [
                            u.username,
                            <span key="a" className="text-emerald-700">{u.okLink || "—"}</span>,
                            <span key="b" className="text-amber-700">{u.updateStock || "—"}</span>,
                            <span key="c" className="text-blue-700">{u.newLink || "—"}</span>,
                            u.total,
                          ])}
                        />
                      </div>
                    )}

                    {data.gemSync.syncActionsByUserToday.length > 0 && (
                      <div className="mt-3 pt-2.5 border-t border-slate-100">
                        <SubLabel>Sync Checklist — By User (Today)</SubLabel>
                        <MiniTable
                          head={["User", "Stock Update", "New Upload Link", "Total"]}
                          rows={data.gemSync.syncActionsByUserToday.map((u) => [
                            u.username,
                            <span key="a" className="text-amber-700">{u.stockUpdateSynced || "—"}</span>,
                            <span key="b" className="text-blue-700">{u.newLinkSynced || "—"}</span>,
                            u.total,
                          ])}
                        />
                      </div>
                    )}
                  </Panel>
                )}

                {/* Team Performance - per-member day-wise / month-wise trend */}
                <Panel
                  className={data.gemSync ? "" : "lg:col-span-2"}
                  icon={<FiTrendingUp className="text-blue-600" size={13} />}
                  title={`Team Performance — ${dailyBucketBy === "day" ? "Day-wise" : "Month-wise"}`}
                  right={
                    <div className="flex items-center gap-1.5">
                      <select
                        value={selectedMember}
                        onChange={(e) => setSelectedMember(e.target.value)}
                        disabled={!perfData || perfData.length === 0}
                        className="bg-slate-50 border border-slate-200 rounded-md py-0.5 px-1.5 text-[10px] font-black uppercase text-slate-700 focus:outline-none focus:border-blue-500 disabled:opacity-50"
                      >
                        {(perfData || []).map((r) => (
                          <option key={r.username} value={r.username}>
                            {r.username}
                          </option>
                        ))}
                      </select>
                      <div className="flex items-center bg-slate-100 rounded-md p-0.5">
                        {(["month", "year"] as const).map((r) => (
                          <button
                            key={r}
                            onClick={() => setPerfRange(r)}
                            className={`px-2 py-0.5 rounded text-[9px] font-black uppercase transition-colors ${
                              perfRange === r ? "bg-white text-blue-700 shadow-sm" : "text-slate-500 hover:text-slate-700"
                            }`}
                          >
                            {r === "month" ? "Month" : "Year"}
                          </button>
                        ))}
                      </div>
                    </div>
                  }
                >
                  {perfLoading || dailyLoading ? (
                    <Spinner />
                  ) : !selectedMember || !dailySeries || dailySeries.length === 0 ? (
                    <Empty text={`No activity logged ${perfRange === "month" ? "this month" : "this year"} yet`} />
                  ) : (
                    <>
                      <div className="overflow-x-auto">
                        <div className="min-w-[420px]">
                          <div className="flex items-end gap-0.5 h-28 border-b border-slate-200 pb-0.5">
                            {dailySeries.map((d) => {
                              const score = dayScore(d);
                              return (
                                <div key={d.bucket} className="flex-1 h-full flex items-end">
                                  <div
                                    className={`w-full rounded-t ${score > 0 ? "bg-blue-600 hover:bg-blue-700" : "bg-slate-100"}`}
                                    style={{ height: `${score > 0 ? Math.max(3, (score / maxDailyValue) * 100) : 2}%` }}
                                    title={`${d.bucket}: ${score} actions — ${d.ordersCreated} orders, ${d.filesUploaded} files, ${d.productsCompleted} products`}
                                  />
                                </div>
                              );
                            })}
                          </div>
                          <div className="flex gap-0.5 mt-0.5">
                            {dailySeries.map((d) => (
                              <span key={d.bucket} className="flex-1 text-center text-[8px] font-bold text-slate-400">
                                {formatBucketLabel(d.bucket, dailyBucketBy)}
                              </span>
                            ))}
                          </div>
                        </div>
                      </div>
                      <p className="text-[10px] font-bold text-slate-500 mt-2">
                        Total:{" "}
                        <span className="text-slate-800">{formatInt(dailySeries.reduce((s, d) => s + dayScore(d), 0))} actions</span>
                        {" · "}
                        {formatInt(dailySeries.reduce((s, d) => s + d.ordersCreated, 0))} orders
                        {" · "}
                        {formatInt(dailySeries.reduce((s, d) => s + d.filesUploaded, 0))} files
                        {" · "}
                        {formatInt(dailySeries.reduce((s, d) => s + d.productsCompleted, 0))} products
                      </p>
                    </>
                  )}
                </Panel>
              </div>

              {/* Team Activity Today */}
              <Panel
                icon={<FiUsers className="text-blue-600" size={13} />}
                title="Team Activity — Today"
                right={<span className="text-slate-400 hidden sm:inline">orders, GeM files/products, status + purchase actions</span>}
                bodyClassName="p-0"
              >
                {data.teamActivity.length === 0 ? (
                  <Empty text="No activity logged today yet" />
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-[11px] border-collapse">
                      <thead>
                        <tr className="bg-slate-50 text-slate-500 text-[9px] font-black uppercase tracking-wider border-b border-slate-200">
                          <th className="py-1.5 px-3">Member</th>
                          <th className="py-1.5 px-2 text-center">Orders</th>
                          <th className="py-1.5 px-2 text-center">Qty</th>
                          <th className="py-1.5 px-2 text-center">GeM Files</th>
                          <th className="py-1.5 px-2 text-center">GeM Products</th>
                          <th className="py-1.5 px-2 text-center">Other</th>
                          <th className="py-1.5 px-3">Breakdown</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {data.teamActivity.map((row) => (
                          <tr key={row.username} className="hover:bg-blue-50/40 transition-colors">
                            <td className="py-1.5 px-3 font-black text-slate-800">{row.username}</td>
                            <td className="py-1.5 px-2 text-center font-mono font-bold text-blue-700">{row.ordersCreated || "—"}</td>
                            <td className="py-1.5 px-2 text-center font-mono text-slate-500">{row.ordersCreatedQty || "—"}</td>
                            <td className="py-1.5 px-2 text-center font-mono font-bold text-fuchsia-700">{row.filesUploaded || "—"}</td>
                            <td className="py-1.5 px-2 text-center font-mono font-bold text-emerald-700">{row.productsCompleted || "—"}</td>
                            <td className="py-1.5 px-2 text-center font-mono font-bold text-slate-700">{row.totalActions || "—"}</td>
                            <td className="py-1.5 px-3">
                              <div className="flex flex-wrap gap-1">
                                {Object.entries(row.actions).map(([action, count]) => (
                                  <span
                                    key={action}
                                    className="bg-slate-50 border border-slate-200 text-slate-600 text-[9px] font-black uppercase px-1.5 py-px rounded-full"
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
              </Panel>

              {/* Freshness: GeM order fetch, catalogue fetch, bank statements -
                  each answers "which firm's data has gone stale?" */}
              <div className="grid grid-cols-1 lg:grid-cols-2 xl:grid-cols-3 gap-3">
                <Panel icon={<FiTruck className="text-blue-600" size={13} />} title="GeM Order Fetch — Firm-wise" bodyClassName="p-0">
                  {fetchHistoryLoading ? (
                    <Spinner />
                  ) : visibleOrderFetchHistory.length === 0 ? (
                    <Empty text="No firms fetched yet" />
                  ) : (
                    <div className="max-h-64 overflow-y-auto divide-y divide-slate-100">
                      {visibleOrderFetchHistory.map((f) => (
                        <div key={f.firmCode} className="px-3 py-1.5 flex items-center justify-between gap-2">
                          <span className="text-[11px] font-black text-slate-800 truncate" title={f.firmName || f.firmCode}>
                            {f.firmCode}
                          </span>
                          {f.lastFetchedAt ? (
                            <span className="text-right shrink-0 text-[10px] font-bold">
                              <span className="font-mono text-slate-500">{formatDateTime(f.lastFetchedAt)}</span>
                              <span className="text-blue-600 ml-2">{formatRelativeTime(f.lastFetchedAt)}</span>
                            </span>
                          ) : (
                            <StaleTag text="Never fetched" />
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </Panel>

                {/* Every firm's most recent catalogue fetch, including firms
                    never fetched at all - see app/api/gem-sync/route.ts's
                    catalogueFetchLog handler. */}
                <Panel icon={<FiPackage className="text-blue-600" size={13} />} title="GeM Catalogue Fetch" bodyClassName="p-0">
                  {fetchHistoryLoading ? (
                    <Spinner />
                  ) : visibleCatalogueFetchLog.length === 0 ? (
                    <Empty text="No catalogue fetch recorded yet" />
                  ) : (
                    <div className="max-h-64 overflow-y-auto divide-y divide-slate-100">
                      {visibleCatalogueFetchLog.map((entry) => (
                        <div key={entry.firmCode} className="px-3 py-1.5 flex items-center justify-between gap-2">
                          <span className="text-[11px] font-black text-slate-800 truncate" title={entry.firmName}>
                            {entry.firmCode}
                            {entry.fetchedAt && (
                              <span className="text-[10px] font-bold text-slate-400 ml-1.5">{formatInt(entry.itemCount || 0)} items</span>
                            )}
                          </span>
                          {entry.fetchedAt ? (
                            <span className="text-right shrink-0 text-[10px] font-bold">
                              <span className="font-mono text-slate-500">{formatDateTime(entry.fetchedAt)}</span>
                              <span className="text-blue-600 ml-2">{formatRelativeTime(entry.fetchedAt)}</span>
                            </span>
                          ) : (
                            <StaleTag text="Never fetched" />
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </Panel>

                {/* Bank Statements: most-stale first, so a forgotten account
                    doesn't just sit there quietly. */}
                <Panel
                  className="lg:col-span-2 xl:col-span-1"
                  icon={<FiFileText className="text-blue-600" size={13} />}
                  title="Bank Statements — Last Updated"
                  bodyClassName="p-0"
                >
                  {data.bankStatements.length === 0 ? (
                    <Empty text="No statements uploaded yet" />
                  ) : (
                    <div className="max-h-64 overflow-y-auto divide-y divide-slate-100">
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
                          <div key={`${s.firmName}-${s.accountNumber}-${idx}`} className="px-3 py-1.5 flex items-center justify-between gap-2">
                            <div className="min-w-0">
                              <p className="text-[11px] font-black text-slate-800 truncate">{s.firmName}</p>
                              <p className="text-[9px] font-bold text-slate-400 truncate">
                                {s.bankName || "—"} · {s.accountNumber || "—"} · {s.updatedAt ? formatDate(s.updatedAt) : "—"}
                              </p>
                            </div>
                            <div className="flex items-center gap-2 shrink-0">
                              <span className="text-[11px] font-mono font-bold text-slate-800">₹{formatMoney(s.closingBalance)}</span>
                              <span className={`border text-[9px] font-black uppercase px-1.5 py-0.5 rounded-full ${tone}`}>
                                {days === null ? "—" : `${days}d`}
                              </span>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </Panel>
              </div>
            </>
          )}
        </div>
      </div>
    </BlockGuard>
  );
}

// ---- Small building blocks for the compact layout ----

function Panel({
  icon,
  title,
  right,
  href,
  className = "",
  bodyClassName = "p-3",
  children,
}: {
  icon: React.ReactNode;
  title: string;
  right?: React.ReactNode;
  href?: string;
  className?: string;
  bodyClassName?: string;
  children: React.ReactNode;
}) {
  const inner = (
    <>
      <div className="px-3 py-2 border-b border-slate-100 flex items-center justify-between gap-2">
        <h3 className="text-[11px] font-black uppercase tracking-wider text-slate-900 flex items-center gap-1.5 min-w-0 truncate">
          {icon} {title}
        </h3>
        {right && <div className="text-[10px] font-black text-slate-500 shrink-0">{right}</div>}
      </div>
      <div className={bodyClassName}>{children}</div>
    </>
  );
  const cls = `bg-white border border-slate-200 rounded-xl shadow-sm overflow-hidden ${className}`;
  return href ? (
    <Link href={href} className={`${cls} block hover:border-blue-300 transition-colors`}>
      {inner}
    </Link>
  ) : (
    <div className={cls}>{inner}</div>
  );
}

const CHIP_TONES: Record<string, string> = {
  blue: "bg-blue-50 border-blue-200 text-blue-700",
  amber: "bg-amber-50 border-amber-200 text-amber-700",
  slate: "bg-slate-50 border-slate-200 text-blue-700",
  emerald: "bg-emerald-50 border-emerald-200 text-emerald-700",
  indigo: "bg-indigo-50 border-indigo-200 text-indigo-700",
  purple: "bg-purple-50 border-purple-200 text-purple-700",
};

function Chip({ name, count, value, tone, title }: { name: string; count: number; value: number; tone: string; title?: string }) {
  return (
    <div className={`flex items-center gap-1.5 border rounded-lg px-2 py-1 ${CHIP_TONES[tone]}`} title={title}>
      <span className="text-[10px] font-black text-slate-800 uppercase">{name}</span>
      <span className="text-[10px] font-bold">× {formatInt(count)}</span>
      <span className="text-[10px] font-bold text-slate-500">₹{formatMoney(value)}</span>
    </div>
  );
}

function CountPill({ label, value, tone }: { label: string; value: number; tone: string }) {
  return (
    <div className={`flex items-center gap-1.5 border rounded-lg px-2 py-1 ${CHIP_TONES[tone]}`}>
      <span className="text-[9px] font-black uppercase">{label}</span>
      <span className="text-[11px] font-black">{formatInt(value)}</span>
    </div>
  );
}

function SubLabel({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  return <span className={`text-[9px] font-black uppercase text-slate-400 tracking-wider block mb-1.5 ${className}`}>{children}</span>;
}

function Empty({ text }: { text: string }) {
  return <p className="text-[10px] text-slate-400 uppercase font-bold tracking-widest text-center py-4">{text}</p>;
}

function Spinner() {
  return (
    <div className="flex justify-center items-center py-6">
      <div className="animate-spin rounded-full h-5 w-5 border-t-2 border-blue-500"></div>
    </div>
  );
}

function StaleTag({ text }: { text: string }) {
  return (
    <span className="text-[9px] font-black uppercase tracking-wider text-amber-700 bg-amber-50 border border-amber-200 rounded-md py-0.5 px-1.5 shrink-0">
      {text}
    </span>
  );
}

function MiniTable({ head, rows }: { head: string[]; rows: React.ReactNode[][] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-[11px] border-collapse">
        <thead>
          <tr className="bg-slate-50 text-slate-500 text-[9px] font-black uppercase tracking-wider border-b border-slate-200">
            {head.map((h, i) => (
              <th key={h} className={`py-1 px-2 ${i === 0 ? "" : "text-center"}`}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {rows.map((r, ri) => (
            <tr key={ri}>
              {r.map((c, ci) => (
                <td key={ci} className={`py-1 px-2 font-mono font-bold ${ci === 0 ? "font-sans font-black text-slate-800" : "text-center text-slate-800"}`}>
                  {c}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
