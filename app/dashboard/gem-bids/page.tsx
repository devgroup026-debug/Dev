"use client";
import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import Link from "next/link";
import { FiArrowLeft, FiX, FiLayers, FiFileText, FiPercent, FiList, FiClipboard, FiAlertTriangle } from "react-icons/fi";
import BlockGuard from "@/components/BlockGuard";
import GemBidTable, { GemBid } from "@/components/GemBidTable";
import { SECTIONS, SectionKey, SUBMITTED_STATUSES } from "@/lib/gemBids/columns";
import { parseGemDate } from "@/lib/gemBids/expirySweep";
import { formatDate, formatDateTime } from "@/lib/formatDate";

interface LastRun {
  runAt: string;
  newCount: number;
  updatedCount: number;
  oldCount: number;
  excludedCount?: number;
  promotedCount?: number;
  expiredDeletedCount?: number;
  protectedSkippedCount?: number;
  tombstoneSkippedCount?: number;
  fieldConflictCount?: number;
}

interface ChangeHistoryRow {
  fieldChanged: string;
  oldValue: string;
  newValue: string;
  runTimestamp: string;
}
interface MoveHistoryRow {
  fromSection: string;
  toSection: string;
  movedBy: string;
  movedAt: string;
  isReversal: boolean;
  remark?: string;
}

interface SyncRun {
  _id: string;
  status: "scraping" | "stopped" | "discarded" | "applying" | "completed" | "failed";
  progressPercent: number;
  phase?: string;
  startedAt: string;
  finishedAt?: string | null;
}

export default function GemBidsPage() {
  const [bids, setBids] = useState<GemBid[]>([]);
  const [expiredBids, setExpiredBids] = useState<GemBid[]>([]);
  const [deletedBids, setDeletedBids] = useState<GemBid[]>([]);
  // Nothing is downloaded up front. Tab badges come from /api/gem-bids/counts;
  // a section's bids are fetched when its tab is opened (Bids to Fill,
  // Submitted, Expired) or its Load button is pressed (New, Fetched). `bids`
  // is the pool of whatever live sections are loaded so far. The All Bids tab
  // loads nothing until something is searched (server-side).
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [loadedSections, setLoadedSections] = useState<Set<string>>(new Set());
  const [loadingSections, setLoadingSections] = useState<Set<string>>(new Set());
  const loadedRef = useRef<Set<string>>(new Set());
  const [expiredLoaded, setExpiredLoaded] = useState(false);
  const [expiredLoading, setExpiredLoading] = useState(false);
  const expiredLoadedRef = useRef(false);
  // All Bids tab: the table's own filter bar drives a server-side search.
  const [allFilters, setAllFilters] = useState<Record<string, any>>({});
  const [filterOptions, setFilterOptions] = useState<Record<string, string[]>>({});
  const [searchResults, setSearchResults] = useState<GemBid[]>([]);
  const [searching, setSearching] = useState(false);
  const [deletedLoaded, setDeletedLoaded] = useState(false);
  const [deletedLoading, setDeletedLoading] = useState(false);
  const deletedLoadedRef = useRef(false);
  // "all" is a combined search-everything view, not a real workflow stage a
  // bid can be *in* (see lib/gemBids/columns.ts's SECTIONS comment) - same
  // for "deleted_bids"/"expired_bids", 7-day holding areas rather than one,
  // see fetchDeletedBids/fetchExpiredBids. the default landing tab so
  // search always starts from "show me everything" rather than one narrow stage.
  const [activeSection, setActiveSection] = useState<SectionKey | "all" | "expired_bids" | "deleted_bids">("all");
  const [currentUsername, setCurrentUsername] = useState("");

  const [historyBidNo, setHistoryBidNo] = useState<string | null>(null);
  const [changeHistory, setChangeHistory] = useState<ChangeHistoryRow[]>([]);
  const [moveHistory, setMoveHistory] = useState<MoveHistoryRow[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [lastRun, setLastRun] = useState<LastRun | null>(null);

  const [syncRun, setSyncRun] = useState<SyncRun | null>(null);
  const [syncActionLoading, setSyncActionLoading] = useState(false);
  const [resumePrompt, setResumePrompt] = useState<SyncRun | null>(null);
  // Section counts / last-sync info panel - collapsed by default to save
  // space; a live sync's progress bar still shows regardless (see below).
  const [showSummary, setShowSummary] = useState(false);

  // Sticky chrome: the global <header> (see components/Header.tsx, already
  // sticky top-0) plus this page's own title/tabs row need their combined
  // rendered height so the filter panel further down (inside GemBidTable)
  // knows how far below the viewport top it should stick, instead of
  // sitting underneath them. Measured live via ResizeObserver rather than
  // hardcoded, since both rows wrap differently across breakpoints.
  const chromeRef = useRef<HTMLDivElement>(null);
  const [headerHeight, setHeaderHeight] = useState(0);
  const [stickyTop, setStickyTop] = useState(0);
  // The global <footer> (components/Footer.tsx) sits below <main>, always
  // visible, eating into the viewport regardless of <main>'s own scroll
  // state - GemBidTable needs this too (alongside stickyTop) to size its
  // own internal row-scroll area to exactly what's left of the screen,
  // rather than guessing a constant that'd drift if the footer's content
  // ever changes.
  const [footerHeight, setFooterHeight] = useState(0);

  useEffect(() => {
    const headerEl = document.querySelector("header");
    const footerEl = document.querySelector("footer");
    const chromeEl = chromeRef.current;
    if (!headerEl || !chromeEl) return;

    const recompute = () => {
      const hH = headerEl.getBoundingClientRect().height;
      const cH = chromeEl.getBoundingClientRect().height;
      setHeaderHeight(hH);
      setStickyTop(hH + cH);
      if (footerEl) setFooterHeight(footerEl.getBoundingClientRect().height);
    };
    recompute();

    const ro = new ResizeObserver(recompute);
    ro.observe(headerEl);
    ro.observe(chromeEl);
    if (footerEl) ro.observe(footerEl);
    window.addEventListener("resize", recompute);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", recompute);
    };
  }, []);

  // Filters picked in the Start Sync modal below, sent to /sync/start and
  // read back by the extension's background worker to drive GeM's own
  // Consignee State/City/Date fields — this replaces having to open the
  // extension's popup and set them there before every run.
  const [startSyncModalOpen, setStartSyncModalOpen] = useState(false);
  const [filterState, setFilterState] = useState("Gujarat");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");

  // City checkboxes: options come from a per-state cache the extension
  // fills in (bidplus.gem.gov.in can't be reached directly from the OMS
  // server — see /api/gem-bids/cities). "All Cities" checked (the default)
  // means "no city filter", i.e. search the whole state, same as leaving
  // the old free-text box blank.
  const [cityOptions, setCityOptions] = useState<string[]>([]);
  const [citiesLoading, setCitiesLoading] = useState(false);
  const [selectedCities, setSelectedCities] = useState<string[]>([]);
  const [allCitiesSelected, setAllCitiesSelected] = useState(true);
  const [customCityInput, setCustomCityInput] = useState("");

  // Exclude-keyword list: persisted on the server (not per-browser like the
  // extension popup's own copy of this field) so it's the same list no
  // matter who clicks Start Sync, and keeps growing as words are added.
  const [excludeKeywords, setExcludeKeywords] = useState<string[]>([]);
  const [newKeywordInput, setNewKeywordInput] = useState("");
  const [keywordsSaving, setKeywordsSaving] = useState(false);

  useEffect(() => {
    if (!startSyncModalOpen) return;
    fetch("/api/gem-bids/exclude-keywords")
      .then((res) => res.json())
      .then((data) => setExcludeKeywords(Array.isArray(data?.keywords) ? data.keywords : []))
      .catch((err) => console.error("Failed to load exclude keywords", err));
  }, [startSyncModalOpen]);

  useEffect(() => {
    if (!startSyncModalOpen) return;
    const state = filterState.trim();
    if (!state) {
      setCityOptions([]);
      return;
    }
    setCitiesLoading(true);
    fetch(`/api/gem-bids/cities?state=${encodeURIComponent(state)}`)
      .then((res) => res.json())
      .then((data) => {
        setCityOptions(Array.isArray(data?.cities) ? data.cities : []);
        setSelectedCities([]);
        setAllCitiesSelected(true);
      })
      .catch((err) => console.error("Failed to load city cache", err))
      .finally(() => setCitiesLoading(false));
  }, [startSyncModalOpen, filterState]);

  const toggleCity = (city: string) => {
    setSelectedCities((prev) => (prev.includes(city) ? prev.filter((c) => c !== city) : [...prev, city]));
    setAllCitiesSelected(false);
  };

  const addCustomCity = () => {
    const city = customCityInput.trim();
    if (!city) return;
    if (!cityOptions.includes(city)) setCityOptions((prev) => [...prev, city]);
    setSelectedCities((prev) => (prev.includes(city) ? prev : [...prev, city]));
    setAllCitiesSelected(false);
    setCustomCityInput("");
  };

  const saveExcludeKeywords = async (next: string[]) => {
    setExcludeKeywords(next);
    setKeywordsSaving(true);
    try {
      await fetch("/api/gem-bids/exclude-keywords", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ keywords: next }),
      });
    } catch (err) {
      console.error("Failed to save exclude keywords", err);
    } finally {
      setKeywordsSaving(false);
    }
  };

  const addExcludeKeyword = () => {
    const word = newKeywordInput.trim();
    if (!word || excludeKeywords.some((k) => k.toLowerCase() === word.toLowerCase())) {
      setNewKeywordInput("");
      return;
    }
    saveExcludeKeywords([...excludeKeywords, word]);
    setNewKeywordInput("");
  };

  const removeExcludeKeyword = (word: string) => {
    saveExcludeKeywords(excludeKeywords.filter((k) => k !== word));
  };

  useEffect(() => {
    try {
      const stored = localStorage.getItem("oms_user");
      if (stored) {
        const parsed = JSON.parse(stored);
        if (parsed?.username) setCurrentUsername(parsed.username);
      }
    } catch (err) {
      console.error("Failed to read logged-in user", err);
    }
  }, []);

  const fetchCounts = useCallback(() => {
    fetch("/api/gem-bids/counts")
      .then((res) => res.json())
      .then((data) => {
        if (data && !data.error) setCounts(data);
      })
      .catch((err) => console.error("Failed to load bid counts", err));
  }, []);

  const loadSection = useCallback((key: string) => {
    setLoadingSections((prev) => new Set(prev).add(key));
    return fetch(`/api/gem-bids?slim=1&section=${key}`)
      .then((res) => res.json())
      .then((data) => {
        const list: GemBid[] = Array.isArray(data) ? data : [];
        setBids((prev) => [...prev.filter((b) => b.currentSection !== key), ...list]);
        loadedRef.current.add(key);
        setLoadedSections(new Set(loadedRef.current));
      })
      .catch((err) => console.error("Failed to load GeM bids", err))
      .finally(() =>
        setLoadingSections((prev) => {
          const n = new Set(prev);
          n.delete(key);
          return n;
        })
      );
  }, []);

  // Refresh the counts and re-pull only the sections that are already loaded.
  const fetchBids = useCallback(() => {
    fetchCounts();
    loadedRef.current.forEach((k) => loadSection(k));
  }, [fetchCounts, loadSection]);

  // A bid that's been deleted (see GemBidTable's deleteBids) - soft-deleted
  // for 7 days (/api/gem-bids/purge-deleted removes it for good after
  // that, fired once per site visit from app/layout.tsx) rather than gone
  // immediately, so a mistaken delete can still be undone. Fetched
  // separately from the main bids list, which now excludes these.
  const fetchDeletedBids = useCallback(() => {
    setDeletedLoading(true);
    fetch("/api/gem-bids?slim=1&section=deleted_bids")
      .then((res) => res.json())
      .then((data) => {
        setDeletedBids(Array.isArray(data) ? data : []);
        deletedLoadedRef.current = true;
        setDeletedLoaded(true);
      })
      .catch((err) => console.error("Failed to load deleted GeM bids", err))
      .finally(() => setDeletedLoading(false));
  }, []);

  // A bid past its own Bid End Date/Time, auto-moved here once a day (evening
  // only - see lib/gemBids/expireBidsJob.ts) - same 7-day-then-purged,
  // restorable-meanwhile shape as Deleted Bids.
  const fetchExpiredBids = useCallback(() => {
    setExpiredLoading(true);
    fetch("/api/gem-bids?slim=1&section=expired_bids")
      .then((res) => res.json())
      .then((data) => {
        setExpiredBids(Array.isArray(data) ? data : []);
        expiredLoadedRef.current = true;
        setExpiredLoaded(true);
      })
      .catch((err) => console.error("Failed to load expired GeM bids", err))
      .finally(() => setExpiredLoading(false));
  }, []);

  const fetchLastRun = useCallback(() => {
    fetch("/api/gem-bids/last-run")
      .then((res) => res.json())
      .then((data) => setLastRun(data || null))
      .catch((err) => console.error("Failed to load last sync run", err));
  }, []);

  const fetchSyncStatus = useCallback(() => {
    fetch("/api/gem-bids/sync/status")
      .then((res) => res.json())
      .then((data) => setSyncRun(data?.run || null))
      .catch((err) => console.error("Failed to load sync status", err));
  }, []);

  const refetchAll = useCallback(() => {
    fetchBids();
    if (deletedLoadedRef.current) fetchDeletedBids();
    if (expiredLoadedRef.current) fetchExpiredBids();
    fetchLastRun();
    fetchSyncStatus();
  }, [fetchBids, fetchDeletedBids, fetchExpiredBids, fetchLastRun, fetchSyncStatus]);

  useEffect(() => {
    refetchAll();
  }, [refetchAll]);

  // Opening a tab loads what it needs, except New/Fetched/Expired/Deleted (Load button) and All (search).
  useEffect(() => {
    if (
      activeSection === "all" ||
      activeSection === "deleted_bids" ||
      activeSection === "expired_bids" ||
      activeSection === "new_bids" ||
      activeSection === "fetched_bid_data"
    )
      return;
    if (!loadedRef.current.has(activeSection)) loadSection(activeSection);
  }, [activeSection, loadSection]);

  // All Bids tab: the table's filter bar is the search. Nothing is loaded until a
  // text filter has 2+ characters or a dropdown is picked; then the matches
  // (max 150) come from the server. Date filters still apply on top, client-side.
  const allSearchParams = useMemo(() => {
    const params = new URLSearchParams();
    let active = false;
    for (const k of ["bidNo", "items", "addressOrDept"]) {
      const v = String(allFilters[k] || "").trim();
      if (v.length >= 2) {
        params.set("f_" + k, v);
        active = true;
      }
    }
    for (const k of ["tag", "consigneeCity", "bidToRaEnabled", "raQualificationRule", "typeOfBid", "evaluationMethod", "bidResult"]) {
      const v = String(allFilters[k] || "").trim();
      if (v) {
        params.set("f_" + k, v);
        active = true;
      }
    }
    return active ? params.toString() : "";
  }, [allFilters]);

  useEffect(() => {
    if (!allSearchParams) {
      setSearchResults([]);
      setSearching(false);
      return;
    }
    setSearching(true);
    let cancelled = false;
    const t = setTimeout(() => {
      fetch(`/api/gem-bids?slim=1&section=with_deleted_and_expired&${allSearchParams}`)
        .then((res) => res.json())
        .then((data) => {
          if (!cancelled) setSearchResults(Array.isArray(data) ? data : []);
        })
        .catch((err) => console.error("Failed to search GeM bids", err))
        .finally(() => {
          if (!cancelled) setSearching(false);
        });
    }, 400);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [allSearchParams]);

  // Dropdown values for the All Bids filters (nothing is loaded to derive them from).
  useEffect(() => {
    if (activeSection !== "all" || Object.keys(filterOptions).length > 0) return;
    fetch("/api/gem-bids/filter-options")
      .then((res) => res.json())
      .then((data) => {
        if (data && !data.error) setFilterOptions(data);
      })
      .catch((err) => console.error("Failed to load filter options", err));
  }, [activeSection, filterOptions]);

  // Edits made inside the table update the pool, then the tab badges catch up.
  const handleBidsUpdated = useCallback(
    (updater: (prev: GemBid[]) => GemBid[]) => {
      setBids(updater);
      setTimeout(fetchCounts, 800);
    },
    [fetchCounts]
  );

  // Poll every ~2s while a run is actively scraping/applying so the
  // progress bar below moves live; stop polling once it settles into a
  // terminal state, and pull fresh bids + last-run stats the moment it
  // completes so newly-synced bids show up without a manual refresh.
  useEffect(() => {
    if (syncRun?.status !== "scraping" && syncRun?.status !== "applying") return;
    const interval = setInterval(() => {
      fetch("/api/gem-bids/sync/status?runId=" + syncRun._id)
        .then((res) => res.json())
        .then((data) => {
          const run: SyncRun | null = data?.run || null;
          setSyncRun(run);
          if (run?.status === "completed") {
            fetchBids();
            fetchLastRun();
          }
        })
        .catch((err) => console.error("Failed to poll sync status", err));
    }, 2000);
    return () => clearInterval(interval);
  }, [syncRun?.status, syncRun?._id, fetchBids, fetchLastRun]);

  const handleStartSync = async (resolution?: "keep" | "discard") => {
    setSyncActionLoading(true);
    try {
      const res = await fetch("/api/gem-bids/sync/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          startedBy: currentUsername,
          resolution,
          filterState: filterState.trim() || "Gujarat",
          filterCities: allCitiesSelected ? [] : selectedCities,
          dateFrom: dateFrom.trim(),
          dateTo: dateTo.trim(),
          filterExcludeKeywords: excludeKeywords,
        }),
      });
      const data = await res.json();
      if (res.status === 409 && data.needsResolution) {
        setResumePrompt(data.previousRun);
        return;
      }
      setResumePrompt(null);
      fetchSyncStatus();
    } catch (err) {
      console.error("Failed to start sync", err);
    } finally {
      setSyncActionLoading(false);
    }
  };

  const handleStopSync = async () => {
    if (!syncRun) return;
    setSyncActionLoading(true);
    try {
      await fetch("/api/gem-bids/sync/stop", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ runId: syncRun._id }),
      });
      fetchSyncStatus();
    } catch (err) {
      console.error("Failed to stop sync", err);
    } finally {
      setSyncActionLoading(false);
    }
  };

  const sectionCounts = useMemo(() => {
    const map: Record<string, number> = {};
    SECTIONS.forEach((s) => (map[s.key] = 0));
    bids.forEach((b) => {
      map[b.currentSection] = (map[b.currentSection] || 0) + 1;
    });
    return map;
  }, [bids]);

  // loaded section -> live count from the pool (follows moves/deletes); otherwise the server count
  const countFor = (key: string) => (loadedSections.has(key) ? sectionCounts[key] || 0 : counts[key] ?? 0);

  const submittedStatusCounts = useMemo(() => {
    const map: Record<string, number> = {};
    SUBMITTED_STATUSES.forEach((s) => (map[s] = 0));
    bids
      .filter((b) => b.currentSection === "submitted_bids")
      .forEach((b) => {
        const status = b.submittedStatus || "Active";
        map[status] = (map[status] || 0) + 1;
      });
    return map;
  }, [bids]);

  const bidsInActiveSection = useMemo(
    () =>
      activeSection === "all"
        ? searchResults
        : activeSection === "deleted_bids"
        ? deletedBids
        : activeSection === "expired_bids"
        ? expiredBids
        : bids.filter((b) => b.currentSection === activeSection),
    [bids, deletedBids, expiredBids, searchResults, activeSection]
  );

  const openHistory = async (bidNo: string) => {
    setHistoryBidNo(bidNo);
    setHistoryLoading(true);
    try {
      const [chRes, mhRes] = await Promise.all([
        fetch(`/api/gem-bids/change-history?bidNo=${encodeURIComponent(bidNo)}`),
        fetch(`/api/gem-bids/move-history?bidNo=${encodeURIComponent(bidNo)}`),
      ]);
      setChangeHistory(await chRes.json());
      setMoveHistory(await mhRes.json());
    } catch (err) {
      console.error("Failed to load history", err);
    } finally {
      setHistoryLoading(false);
    }
  };

  return (
    <BlockGuard
      permission="gemBids"
      fallback={
        <div className="flex flex-col items-center gap-2 m-4 p-4 border border-red-200 rounded-xl bg-red-50 text-center">
          <p className="text-red-500 font-bold uppercase">You have no Access for this Page.</p>
          <Link href="/dashboard" className="text-sm bg-slate-900 text-white px-4 py-2 mt-4 rounded-lg hover:bg-slate-800 transition-all">
            Go to Dashboard
          </Link>
        </div>
      }
    >
      <div className="p-3 md:p-5 bg-slate-50 min-h-screen">
        <div className="max-w-[1600px] mx-auto flex flex-col gap-3">
          {/* Sticky chrome: title/buttons row, the stats toggle, and the section
              tabs all stay pinned right below the global header while the table
              scrolls underneath. Height is measured live (see the ResizeObserver
              effect above) so the filter panel further down (inside GemBidTable)
              knows exactly how far below the viewport top to stick itself. */}
          <div ref={chromeRef} className="sticky z-40 bg-slate-50 flex flex-col gap-3 pb-2" style={{ top: headerHeight }}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-3">
                <Link href="/dashboard" className="flex items-center gap-1 text-slate-500 hover:text-blue-600 text-xs transition-colors w-fit">
                  <FiArrowLeft />
                </Link>
                <h1 className="text-base font-black uppercase tracking-tight text-slate-900 flex items-center gap-1.5">
                  <FiLayers className="text-blue-600" size={16} /> GeM Bids
                </h1>
              </div>
              <div className="flex items-center gap-2">
                {syncRun?.status === "scraping" || syncRun?.status === "applying" ? (
                  <button
                    onClick={handleStopSync}
                    disabled={syncActionLoading}
                    className="flex items-center gap-1.5 bg-red-600 hover:bg-red-700 disabled:opacity-60 text-white font-black uppercase text-[11px] tracking-wide py-2 px-3.5 rounded-xl transition-colors"
                  >
                    Stop Sync
                  </button>
                ) : (
                  <button
                    onClick={() => setStartSyncModalOpen(true)}
                    disabled={syncActionLoading}
                    className="flex items-center gap-1.5 bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white font-black uppercase text-[11px] tracking-wide py-2 px-3.5 rounded-xl transition-colors"
                  >
                    Start Sync
                  </button>
                )}
                {/* Final Rates is switched off - saved firm rates now show in Bid Summary. */}
                <span
                  title="Disabled - saved rates are now shown in Bid Summary"
                  className="flex items-center gap-1.5 bg-slate-300 text-slate-500 cursor-not-allowed font-black uppercase text-[11px] tracking-wide py-2 px-3.5 rounded-xl"
                >
                  <FiPercent size={13} /> Final Rates
                </span>
                <Link
                  href="/dashboard/gem-bids/item-rates"
                  className="flex items-center gap-1.5 bg-slate-900 hover:bg-slate-800 text-white font-black uppercase text-[11px] tracking-wide py-2 px-3.5 rounded-xl transition-colors"
                >
                  <FiList size={13} /> Item Rates →
                </Link>
                <Link
                  href="/dashboard/gem-bids/document-maker"
                  className="flex items-center gap-1.5 bg-slate-900 hover:bg-slate-800 text-white font-black uppercase text-[11px] tracking-wide py-2 px-3.5 rounded-xl transition-colors"
                >
                  <FiFileText size={13} /> Open Bid Rate →
                </Link>
              </div>
            </div>

            <button
              onClick={() => setShowSummary((v) => !v)}
              className="flex items-center gap-1.5 text-[10px] font-black uppercase text-slate-500 hover:text-blue-600 tracking-wide w-fit"
            >
              {showSummary ? "− Hide stats" : "+ Show stats (section counts, last sync)"}
            </button>

            <div className="flex flex-wrap items-center gap-1 bg-white border border-slate-200 rounded-xl p-1 w-fit">
              <button
                onClick={() => setActiveSection("all")}
                className={`px-4 py-2 rounded-lg text-[11px] font-black uppercase tracking-wide transition-colors ${
                  activeSection === "all" ? "bg-blue-600 text-white shadow" : "text-slate-500 hover:text-slate-800"
                }`}
              >
                All Bids <span className="ml-1 opacity-70">({counts.all ?? 0})</span>
              </button>
              {SECTIONS.map((s) =>
                // Submitted Bids tab replaced by Bid Summary (submitted bids show there).
                s.key === "submitted_bids" ? (
                  <Link
                    key={s.key}
                    href="/dashboard/gem-bids/bid-summary"
                    className="flex items-center gap-1.5 px-4 py-2 rounded-lg text-[11px] font-black uppercase tracking-wide transition-colors text-slate-500 hover:text-slate-800"
                  >
                    <FiClipboard size={12} /> Bid Summary →
                  </Link>
                ) : (
                <button
                  key={s.key}
                  onClick={() => setActiveSection(s.key)}
                  className={`px-4 py-2 rounded-lg text-[11px] font-black uppercase tracking-wide transition-colors ${
                    activeSection === s.key ? "bg-blue-600 text-white shadow" : "text-slate-500 hover:text-slate-800"
                  }`}
                >
                  {s.label} <span className="ml-1 opacity-70">({countFor(s.key)})</span>
                </button>
                )
              )}
              <Link
                href="/dashboard/gem-bids/clarifications"
                className="flex items-center gap-1.5 px-4 py-2 rounded-lg text-[11px] font-black uppercase tracking-wide transition-colors text-red-600 hover:text-red-800"
              >
                <FiAlertTriangle size={12} /> Clarifications →
              </Link>
              <button
                onClick={() => setActiveSection("expired_bids")}
                className={`px-4 py-2 rounded-lg text-[11px] font-black uppercase tracking-wide transition-colors ${
                  activeSection === "expired_bids" ? "bg-amber-600 text-white shadow" : "text-slate-500 hover:text-slate-800"
                }`}
              >
                Expired Bids <span className="ml-1 opacity-70">({expiredLoaded ? expiredBids.length : counts.expired_bids ?? 0})</span>
              </button>
              <button
                onClick={() => setActiveSection("deleted_bids")}
                className={`px-4 py-2 rounded-lg text-[11px] font-black uppercase tracking-wide transition-colors ${
                  activeSection === "deleted_bids" ? "bg-rose-600 text-white shadow" : "text-slate-500 hover:text-slate-800"
                }`}
              >
                Deleted Bids <span className="ml-1 opacity-70">({deletedLoaded ? deletedBids.length : counts.deleted_bids ?? 0})</span>
              </button>
            </div>
          </div>

          {/* A running sync's progress always shows - it's transient, actionable
              state, not something to bury behind a toggle. Everything else
              (section counts, last-sync info) is collapsed by default and
              only takes up space once asked for, via the toggle above - both
              scroll away normally rather than staying pinned, so they don't
              eat into the sticky chrome's height. */}
          {(syncRun?.status === "scraping" || syncRun?.status === "applying") && (
            <div className="bg-white border border-slate-200 rounded-2xl shadow-sm p-3">
              <div className="flex items-center justify-between mb-1">
                <span className="text-[10px] font-black uppercase text-blue-600 tracking-wider">
                  {syncRun.status === "applying" ? "Applying..." : "Syncing..."}
                </span>
                <span className="text-[10px] font-bold text-slate-500">{syncRun.progressPercent ?? 0}%</span>
              </div>
              <div className="h-1.5 bg-slate-100 rounded-full overflow-hidden">
                <div
                  className="h-full bg-blue-600 transition-all"
                  style={{ width: `${syncRun.progressPercent ?? 0}%` }}
                />
              </div>
              <p className="text-[10px] text-slate-400 mt-1">
                {syncRun.phase === "starting"
                  ? "Waiting for the GeM Bid Exporter extension to pick this up (checks about once a minute) — it'll open the GeM Advance Search page on its own and apply the filters you picked."
                  : syncRun.phase}
              </p>
            </div>
          )}

          {showSummary && (
          <div className="bg-white border border-slate-200 rounded-2xl shadow-sm p-3">
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2 mb-2">
              {SECTIONS.map((s) => (
                <div key={s.key} className="bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5">
                  <span className="text-[8px] font-black uppercase text-slate-400 tracking-wider block">{s.label}</span>
                  <span className="text-sm font-black text-slate-800 block">{countFor(s.key)}</span>
                </div>
              ))}
            </div>

            {countFor("submitted_bids") > 0 && loadedSections.has("submitted_bids") && (
              <div className="mb-2">
                <span className="text-[8px] font-black uppercase text-slate-400 tracking-wider block mb-1">Submitted Bids — by status</span>
                <div className="flex flex-wrap gap-1.5">
                  {SUBMITTED_STATUSES.map((s) => (
                    <span key={s} className="bg-slate-50 border border-slate-200 rounded-lg px-2 py-0.5 text-[10px] font-bold text-slate-600">
                      {s}: <span className="text-slate-900 font-black">{submittedStatusCounts[s] || 0}</span>
                    </span>
                  ))}
                </div>
              </div>
            )}

            {lastRun && (
              <div className="flex flex-wrap gap-x-4 gap-y-1 text-[10px] font-bold text-slate-500 pt-2 border-t border-slate-100">
                <span>
                  Last sync: <span className="text-slate-800">{formatDateTime(lastRun.runAt)}</span>
                </span>
                <span>
                  Excluded: <span className="text-slate-800">{lastRun.excludedCount ?? 0}</span>
                </span>
                <span>
                  Auto-deleted (expired): <span className="text-slate-800">{lastRun.expiredDeletedCount ?? 0}</span>
                </span>
                <span>
                  Promoted to Fetched: <span className="text-slate-800">{lastRun.promotedCount ?? 0}</span>
                </span>
                <span>
                  Submitted Bids untouched: <span className="text-slate-800">{lastRun.protectedSkippedCount ?? 0}</span>
                </span>
                <span>
                  Deleted bids kept out: <span className="text-slate-800">{lastRun.tombstoneSkippedCount ?? 0}</span>
                </span>
                <span>
                  Field conflicts (manual edit vs GeM):{" "}
                  <span className={lastRun.fieldConflictCount ? "text-rose-600 font-black" : "text-slate-800"}>
                    {lastRun.fieldConflictCount ?? 0}
                  </span>
                </span>
              </div>
            )}
          </div>
          )}

          {loadingSections.has(activeSection) ||
          (activeSection === "expired_bids" && expiredLoading) ||
          (activeSection === "deleted_bids" && deletedLoading) ? (
            <div className="flex justify-center items-center py-16">
              <div className="animate-spin rounded-full h-6 w-6 border-t-2 border-blue-500"></div>
            </div>
          ) : activeSection === "deleted_bids" && !deletedLoaded ? (
            <LoadCard label="Deleted Bids" count={counts.deleted_bids ?? 0} onLoad={fetchDeletedBids} />
          ) : activeSection === "expired_bids" && !expiredLoaded ? (
            <LoadCard label="Expired Bids" count={counts.expired_bids ?? 0} onLoad={fetchExpiredBids} />
          ) : activeSection === "deleted_bids" ? (
            <DeletedBidsPanel
              bids={deletedBids}
              dateField="deletedAt"
              onRestored={() => { fetchDeletedBids(); fetchBids(); }}
            />
          ) : activeSection === "expired_bids" ? (
            <DeletedBidsPanel
              bids={expiredBids}
              dateField="expiredAt"
              onRestored={() => { fetchExpiredBids(); fetchBids(); }}
            />
          ) : activeSection === "all" ? (
            <GemBidTable
              bids={searchResults}
              currentUsername={currentUsername}
              onBidsUpdated={setSearchResults}
              onViewHistory={openHistory}
              onFiltersChange={setAllFilters}
              dropdownOptionsOverride={filterOptions}
              emptyText={
                searching
                  ? "Searching..."
                  : allSearchParams
                  ? "No bids match these filters"
                  : "Use the filters above to search - nothing is loaded until you do"
              }
              stickyTop={stickyTop}
              bottomReserve={footerHeight}
              allSectionsMode
            />
          ) : (activeSection === "new_bids" || activeSection === "fetched_bid_data") && !loadedSections.has(activeSection) ? (
            <LoadCard
              label={activeSection === "new_bids" ? "New Bids" : "Fetched Bid Data"}
              count={counts[activeSection] ?? 0}
              onLoad={() => loadSection(activeSection)}
            />
          ) : (
            <GemBidTable
              bids={bidsInActiveSection}
              currentUsername={currentUsername}
              onBidsUpdated={handleBidsUpdated}
              onViewHistory={openHistory}
              stickyTop={stickyTop}
              bottomReserve={footerHeight}
            />
          )}
        </div>
      </div>

      {startSyncModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm">
          <div className="bg-white border border-slate-200 rounded-2xl w-full max-w-md max-h-[90vh] overflow-y-auto shadow-2xl p-5">
            <h3 className="text-sm font-black uppercase tracking-wider text-slate-900 mb-1">Start Sync — GeM filters</h3>
            <p className="text-[11px] text-slate-500 mb-4">
              The GeM Bid Exporter extension will open GeM&apos;s Advance Search page on its own and apply these
              before scraping.
            </p>
            <label className="text-[10px] font-black uppercase text-slate-400 tracking-wider block mb-1">Consignee State</label>
            <input
              list="gemStateOptions"
              value={filterState}
              onChange={(e) => setFilterState(e.target.value)}
              placeholder="e.g. Gujarat"
              className="w-full mb-3 border border-slate-200 rounded-lg px-3 py-2 text-[12px] focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
            <datalist id="gemStateOptions">
              {[
                "Andhra Pradesh", "Arunachal Pradesh", "Assam", "Bihar", "Chhattisgarh", "Delhi", "Goa", "Gujarat",
                "Haryana", "Himachal Pradesh", "Jharkhand", "Karnataka", "Kerala", "Madhya Pradesh", "Maharashtra",
                "Manipur", "Meghalaya", "Mizoram", "Nagaland", "Odisha", "Punjab", "Rajasthan", "Sikkim",
                "Tamil Nadu", "Telangana", "Tripura", "Uttar Pradesh", "Uttarakhand", "West Bengal",
              ].map((s) => (
                <option key={s} value={s} />
              ))}
            </datalist>
            <label className="text-[10px] font-black uppercase text-slate-400 tracking-wider block mb-1">
              Consignee Cities
            </label>
            <div className="mb-3 border border-slate-200 rounded-lg overflow-hidden">
              <label className="flex items-center gap-2 px-3 py-2 border-b border-slate-100 bg-slate-50 cursor-pointer text-[12px] font-bold text-slate-700">
                <input
                  type="checkbox"
                  checked={allCitiesSelected}
                  onChange={(e) => {
                    setAllCitiesSelected(e.target.checked);
                    if (e.target.checked) setSelectedCities([]);
                  }}
                />
                All Cities in {filterState.trim() || "the state"}
              </label>
              <div className="max-h-36 overflow-y-auto px-3 py-2">
                {citiesLoading ? (
                  <p className="text-[11px] text-slate-400">Loading cities…</p>
                ) : cityOptions.length === 0 ? (
                  <p className="text-[11px] text-slate-400">
                    No cities cached yet for this state — open the extension popup and click &quot;Load All Cities
                    From GeM&quot; once, or add one below.
                  </p>
                ) : (
                  <div className="grid grid-cols-2 gap-x-3 gap-y-1.5">
                    {cityOptions.map((city) => (
                      <label key={city} className="flex items-center gap-1.5 text-[12px] text-slate-700 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={!allCitiesSelected && selectedCities.includes(city)}
                          disabled={allCitiesSelected}
                          onChange={() => toggleCity(city)}
                        />
                        {city}
                      </label>
                    ))}
                  </div>
                )}
              </div>
              <div className="flex gap-1.5 px-3 py-2 border-t border-slate-100 bg-slate-50">
                <input
                  value={customCityInput}
                  onChange={(e) => setCustomCityInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      addCustomCity();
                    }
                  }}
                  placeholder="Add a city not in the list…"
                  className="flex-1 border border-slate-200 rounded-lg px-2.5 py-1.5 text-[11px] focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
                <button
                  onClick={addCustomCity}
                  className="px-3 py-1.5 rounded-lg text-[10px] font-black uppercase tracking-wide bg-slate-200 hover:bg-slate-300 text-slate-700 transition-colors"
                >
                  Add
                </button>
              </div>
            </div>
            <label className="text-[10px] font-black uppercase text-slate-400 tracking-wider block mb-1">
              Bid Start Date range (optional, best-effort)
            </label>
            <div className="flex gap-2 mb-4">
              <input
                value={dateFrom}
                onChange={(e) => setDateFrom(e.target.value)}
                placeholder="From: dd-mm-yyyy"
                className="w-1/2 border border-slate-200 rounded-lg px-3 py-2 text-[12px] focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
              <input
                value={dateTo}
                onChange={(e) => setDateTo(e.target.value)}
                placeholder="To: dd-mm-yyyy"
                className="w-1/2 border border-slate-200 rounded-lg px-3 py-2 text-[12px] focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>
            <label className="text-[10px] font-black uppercase text-slate-400 tracking-wider block mb-1">
              Skip bids whose Items contain (saved, reused every time)
            </label>
            <div className="mb-4 border border-slate-200 rounded-lg p-2.5">
              <div className="flex flex-wrap gap-1.5 mb-2 min-h-[22px] max-h-36 overflow-y-auto">
                {excludeKeywords.length === 0 ? (
                  <span className="text-[11px] text-slate-400">No words excluded yet.</span>
                ) : (
                  excludeKeywords.map((word) => (
                    <span
                      key={word}
                      className="flex items-center gap-1 bg-red-50 border border-red-200 text-red-700 rounded-full pl-2.5 pr-1 py-0.5 text-[11px] font-bold"
                    >
                      {word}
                      <button
                        onClick={() => removeExcludeKeyword(word)}
                        className="hover:bg-red-200 rounded-full p-0.5 transition-colors"
                        aria-label={`Remove ${word}`}
                      >
                        <FiX size={11} />
                      </button>
                    </span>
                  ))
                )}
              </div>
              <div className="flex gap-1.5">
                <input
                  value={newKeywordInput}
                  onChange={(e) => setNewKeywordInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      addExcludeKeyword();
                    }
                  }}
                  placeholder="e.g. catering"
                  className="flex-1 border border-slate-200 rounded-lg px-2.5 py-1.5 text-[11px] focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
                <button
                  onClick={addExcludeKeyword}
                  disabled={keywordsSaving}
                  className="px-3 py-1.5 rounded-lg text-[10px] font-black uppercase tracking-wide bg-slate-200 hover:bg-slate-300 disabled:opacity-60 text-slate-700 transition-colors"
                >
                  Add
                </button>
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setStartSyncModalOpen(false)}
                className="px-4 py-2 rounded-lg text-[11px] font-black uppercase tracking-wide bg-slate-100 hover:bg-slate-200 text-slate-700 transition-colors"
              >
                Cancel
              </button>
              <button
                onClick={() => {
                  setStartSyncModalOpen(false);
                  handleStartSync();
                }}
                disabled={syncActionLoading}
                className="px-4 py-2 rounded-lg text-[11px] font-black uppercase tracking-wide bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white transition-colors"
              >
                Start Sync
              </button>
            </div>
          </div>
        </div>
      )}

      {resumePrompt && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm">
          <div className="bg-white border border-slate-200 rounded-2xl w-full max-w-md shadow-2xl p-5">
            <h3 className="text-sm font-black uppercase tracking-wider text-slate-900 mb-2">Resume previous run?</h3>
            <p className="text-[11px] text-slate-500 mb-4">
              A sync run was stopped mid-way at {resumePrompt.progressPercent ?? 0}% (started{" "}
              {formatDateTime(resumePrompt.startedAt)}). Keep resuming it, or discard it and start fresh?
            </p>
            <div className="flex justify-end gap-2">
              <button
                onClick={() => {
                  setResumePrompt(null);
                  handleStartSync("discard");
                }}
                className="px-4 py-2 rounded-lg text-[11px] font-black uppercase tracking-wide bg-slate-100 hover:bg-slate-200 text-slate-700 transition-colors"
              >
                Discard, Start Fresh
              </button>
              <button
                onClick={() => {
                  setResumePrompt(null);
                  handleStartSync("keep");
                }}
                className="px-4 py-2 rounded-lg text-[11px] font-black uppercase tracking-wide bg-blue-600 hover:bg-blue-700 text-white transition-colors"
              >
                Keep, Resume
              </button>
            </div>
          </div>
        </div>
      )}

      {historyBidNo && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm">
          <div className="bg-white border border-slate-200 rounded-2xl w-full max-w-2xl max-h-[85vh] overflow-hidden shadow-2xl flex flex-col">
            <div className="p-5 border-b border-slate-100 flex items-center justify-between">
              <h3 className="text-sm font-black uppercase tracking-wider text-slate-900">History — {historyBidNo}</h3>
              <button onClick={() => setHistoryBidNo(null)} className="p-2 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors">
                <FiX size={18} />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-5 space-y-5">
              {historyLoading ? (
                <div className="flex justify-center py-8">
                  <div className="animate-spin rounded-full h-5 w-5 border-t-2 border-blue-500"></div>
                </div>
              ) : (
                <>
                  <div>
                    <span className="text-[10px] font-black uppercase text-slate-400 tracking-wider block mb-2">Field Changes</span>
                    {changeHistory.length === 0 ? (
                      <p className="text-[11px] text-slate-400">No field changes recorded.</p>
                    ) : (
                      <div className="space-y-1.5">
                        {changeHistory.map((c, i) => (
                          <div key={i} className="bg-slate-50 border border-slate-200 rounded-lg p-2.5 text-[11px]">
                            <span className="font-black text-slate-700">{c.fieldChanged}</span>
                            <span className="text-slate-400"> — </span>
                            <span className="text-red-500 line-through">{c.oldValue || "(blank)"}</span>
                            <span className="text-slate-400"> → </span>
                            <span className="text-emerald-600 font-bold">{c.newValue || "(blank)"}</span>
                            <span className="block text-[9px] text-slate-400 mt-1">{formatDateTime(c.runTimestamp)}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                  <div>
                    <span className="text-[10px] font-black uppercase text-slate-400 tracking-wider block mb-2">Section Moves</span>
                    {moveHistory.length === 0 ? (
                      <p className="text-[11px] text-slate-400">No moves recorded.</p>
                    ) : (
                      <div className="space-y-1.5">
                        {moveHistory.map((m, i) => (
                          <div key={i} className="bg-slate-50 border border-slate-200 rounded-lg p-2.5 text-[11px]">
                            <span className="font-bold text-slate-700">{m.fromSection}</span>
                            <span className="text-slate-400"> → </span>
                            <span className="font-bold text-slate-700">{m.toSection}</span>
                            {m.isReversal && <span className="ml-2 text-[9px] text-amber-600 font-black uppercase">Send Back</span>}
                            <span className="block text-[9px] text-slate-400 mt-1">
                              {m.movedBy || "—"} · {formatDateTime(m.movedAt)}
                            </span>
                            {m.remark && <span className="block text-[11px] text-slate-600 mt-1 italic">&ldquo;{m.remark}&rdquo;</span>}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </BlockGuard>
  );
}

// Shown instead of a tab's table until its Load button is pressed.
function LoadCard({ label, count, onLoad }: { label: string; count: number; onLoad: () => void }) {
  return (
    <div className="bg-white border border-slate-200 rounded-2xl shadow-sm p-10 flex flex-col items-center gap-3">
      <span className="text-slate-400 text-xs font-bold uppercase tracking-widest">{count} bids - not loaded yet</span>
      <button
        onClick={onLoad}
        className="bg-blue-600 hover:bg-blue-700 text-white font-black uppercase text-[11px] tracking-wide py-2.5 px-5 rounded-xl transition-colors"
      >
        Load {label}
      </button>
    </div>
  );
}

const DAY_MS = 24 * 60 * 60 * 1000;
// Deleted Bids are kept 7 days; Expired Bids 1 month (see lib/gemBids/expireBidsJob.ts).
const DELETED_RETENTION_MS = 7 * DAY_MS;
const EXPIRED_RETENTION_MS = 30 * DAY_MS;
const PANEL_PAGE_SIZE = 50;

// A simple, deliberately separate view (not GemBidTable) - deleted/expired
// bids have none of the workflow actions a live section's rows do (Edit,
// Send To, Send Back), just Restore and a days-remaining-until-permanent-
// delete countdown, so reusing that heavier component would mean
// suppressing most of what it does rather than genuinely fitting it. One
// component serves both Deleted Bids and Expired Bids - dateField picks
// which holding-area timestamp drives the "Purges In" countdown and which
// one restore clears (see api/gem-bids/restore's own kind param).
function DeletedBidsPanel({
  bids,
  dateField,
  onRestored,
}: {
  bids: GemBid[];
  dateField: "deletedAt" | "expiredAt";
  onRestored: () => void;
}) {
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const isExpired = dateField === "expiredAt";
  const [page, setPage] = useState(0);
  const pageCount = Math.max(1, Math.ceil(bids.length / PANEL_PAGE_SIZE));
  // a restore/refetch can shrink the list under the current page
  useEffect(() => {
    setPage((p) => Math.min(p, pageCount - 1));
  }, [pageCount]);
  const pageBids = useMemo(() => bids.slice(page * PANEL_PAGE_SIZE, (page + 1) * PANEL_PAGE_SIZE), [bids, page]);

  const toggle = (bidNo: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(bidNo)) next.delete(bidNo);
      else next.add(bidNo);
      return next;
    });
  };

  const restore = async (bidNos: string[]) => {
    if (bidNos.length === 0) return;
    setBusy(true);
    try {
      const res = await fetch("/api/gem-bids/restore", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ bidNos, kind: isExpired ? "expired" : "deleted" }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Restore failed");
      setSelected(new Set());
      onRestored();
    } catch (err: any) {
      alert(err.message || "Restore failed");
    } finally {
      setBusy(false);
    }
  };

  if (bids.length === 0) {
    return (
      <div className="bg-white border border-slate-200 rounded-2xl shadow-sm p-10 text-center text-slate-400 text-xs font-bold uppercase tracking-widest">
        No {isExpired ? "expired" : "deleted"} bids
      </div>
    );
  }

  return (
    <div className="bg-white border border-slate-200 rounded-2xl shadow-sm">
      {selected.size > 0 && (
        <div className="p-3 bg-rose-50 border-b border-rose-100 rounded-t-2xl flex items-center gap-2">
          <span className="text-[11px] font-black text-rose-700 uppercase">{selected.size} selected</span>
          <button
            disabled={busy}
            onClick={() => restore(Array.from(selected))}
            className="bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 text-white text-[10px] font-black uppercase px-3 py-1.5 rounded-lg transition-colors ml-auto"
          >
            Restore
          </button>
        </div>
      )}
      <div className="overflow-x-auto">
        <table className="w-full text-xs">
          <thead className="bg-slate-50 text-slate-500 uppercase text-[10px] font-black">
            <tr>
              <th className="py-2 px-3 w-8">
                <input
                  type="checkbox"
                  checked={pageBids.length > 0 && pageBids.every((b) => selected.has(b.bidNo))}
                  onChange={() => {
                    const allOnPage = pageBids.every((b) => selected.has(b.bidNo));
                    setSelected((prev) => {
                      const next = new Set(prev);
                      pageBids.forEach((b) => (allOnPage ? next.delete(b.bidNo) : next.add(b.bidNo)));
                      return next;
                    });
                  }}
                />
              </th>
              <th className="py-2 px-3 text-left whitespace-nowrap">Bid No</th>
              <th className="py-2 px-3 text-left">Items</th>
              <th className="py-2 px-3 text-left whitespace-nowrap">{isExpired ? "Expired At" : "Deleted At"}</th>
              <th className="py-2 px-3 text-left whitespace-nowrap">Purges In</th>
              <th className="py-2 px-3 w-24"></th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {pageBids.map((b) => {
              const holdingAt = b[dateField] ? new Date(b[dateField] as any) : null;
              // Expired: the month counts from the bid's own end date (unless the bid was
              // worked on - rates saved / party chosen - which counts from expiredAt),
              // mirroring the purge in lib/gemBids/expireBidsJob.ts.
              let purgeFrom = holdingAt;
              if (isExpired && holdingAt) {
                const worked = (b.boqTotal || 0) > 0 || (b.selectedPartyIds?.length || 0) > 0 || !!b.selectedPartyId;
                const end = worked ? null : parseGemDate(b.bidEndDateTime);
                if (end && end.getTime() < holdingAt.getTime()) purgeFrom = end;
              }
              const retention = isExpired ? EXPIRED_RETENTION_MS : DELETED_RETENTION_MS;
              const daysLeft = purgeFrom ? Math.max(0, Math.ceil((purgeFrom.getTime() + retention - Date.now()) / DAY_MS)) : null;
              return (
                <tr key={b.bidNo} className="hover:bg-slate-50">
                  <td className="py-2 px-3">
                    <input type="checkbox" checked={selected.has(b.bidNo)} onChange={() => toggle(b.bidNo)} />
                  </td>
                  <td className="py-2 px-3 font-bold text-slate-700 whitespace-nowrap">{b.bidNo}</td>
                  <td className="py-2 px-3 max-w-[300px] truncate text-slate-500" title={b.items || ""}>
                    {b.items || "—"}
                  </td>
                  <td className="py-2 px-3 text-slate-400 whitespace-nowrap">
                    {holdingAt ? formatDate(holdingAt) : "—"}
                  </td>
                  <td className="py-2 px-3 text-rose-600 font-bold whitespace-nowrap">
                    {daysLeft === null ? "—" : daysLeft === 0 ? "Today" : `${daysLeft} day${daysLeft === 1 ? "" : "s"}`}
                  </td>
                  <td className="py-2 px-3">
                    <button
                      disabled={busy}
                      onClick={() => restore([b.bidNo])}
                      className="bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 disabled:opacity-40 text-[10px] font-black uppercase px-2.5 py-1 rounded-lg transition-colors"
                    >
                      Restore
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {bids.length > PANEL_PAGE_SIZE && (
        <div className="flex items-center justify-between gap-3 px-3 py-2.5 border-t border-slate-100 text-[11px] font-bold text-slate-500">
          <span>
            {page * PANEL_PAGE_SIZE + 1}–{Math.min((page + 1) * PANEL_PAGE_SIZE, bids.length)} of {bids.length}
          </span>
          <div className="flex items-center gap-1.5">
            <button
              disabled={page === 0}
              onClick={() => setPage(0)}
              className="px-2 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-40 uppercase text-[10px] font-black"
            >
              First
            </button>
            <button
              disabled={page === 0}
              onClick={() => setPage((p) => p - 1)}
              className="px-3 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-40 uppercase text-[10px] font-black"
            >
              Prev
            </button>
            <span className="px-2 text-slate-700">
              Page {page + 1} / {pageCount}
            </span>
            <button
              disabled={page >= pageCount - 1}
              onClick={() => setPage((p) => p + 1)}
              className="px-3 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-40 uppercase text-[10px] font-black"
            >
              Next
            </button>
            <button
              disabled={page >= pageCount - 1}
              onClick={() => setPage(pageCount - 1)}
              className="px-2 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-40 uppercase text-[10px] font-black"
            >
              Last
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
