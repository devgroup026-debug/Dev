"use client";
import { useState, useMemo, useRef, useEffect, type ReactNode } from "react";
import {
  FiChevronUp,
  FiChevronDown,
  FiChevronLeft,
  FiChevronRight,
  FiCornerUpLeft,
  FiTrash2,
  FiEdit2,
  FiX,
  FiRefreshCw,
  FiUploadCloud,
  FiCopy,
  FiExternalLink,
  FiCheck,
} from "react-icons/fi";
import { BID_COLUMNS, EDITABLE_FIELD_KEYS, CELL_DISPLAY_FORMATTERS, SECTIONS, SectionKey, AUTO_ONLY_SECTIONS, RAW_DATA_SECTIONS } from "@/lib/gemBids/columns";
import { parseGemDate } from "@/lib/gemBids/expirySweep";
import { guessInstituteForAddress } from "@/lib/gemBids/instituteMatch";
import { formatDate } from "@/lib/formatDate";
import LinkedTaskButton from "@/components/LinkedTaskButton";
import DdBadge, { useDdBadges } from "@/components/DdBadge";

// Plain string sort (localeCompare) is wrong for the handful of columns
// that aren't really text - a GeM date string ("16-10-2026 11:00:00") sorts
// lexicographically by day first, not year, so it doesn't come out
// chronological, and a quantity/amount sorts "10" before "2" as text. Both
// get a real typed comparison; everything else (names, addresses, dropdown
// values) stays a plain string compare, which is what "low to high" means
// for those anyway.
const DATE_SORT_KEYS = new Set(["bidEndDateTime", "startDate"]);
const NUMERIC_SORT_KEYS = new Set(["quantityListing", "emdAmount"]);
// Sorting the Address column by its own raw value sorted by whatever GeM's
// free-text address happens to start with (usually a PIN code) - not
// remotely meaningful next to the clean matched-institute name actually
// shown in that cell (see matchedInstituteByBidNo below). When a match
// lookup is passed in, that resolved name is what gets compared instead,
// falling back to the raw address only for a bid with no match.
function compareForSort(a: any, b: any, key: string, matchedInstituteByBidNo?: Map<string, string>): number {
  if (DATE_SORT_KEYS.has(key)) {
    const da = parseGemDate(a[key])?.getTime();
    const db = parseGemDate(b[key])?.getTime();
    if (da == null && db == null) return 0;
    if (da == null) return 1; // blank/unparseable sorts last regardless of direction
    if (db == null) return -1;
    return da - db;
  }
  if (NUMERIC_SORT_KEYS.has(key)) {
    const na = parseFloat(String(a[key] || "").replace(/[^\d.-]/g, ""));
    const nb = parseFloat(String(b[key] || "").replace(/[^\d.-]/g, ""));
    if (isNaN(na) && isNaN(nb)) return 0;
    if (isNaN(na)) return 1;
    if (isNaN(nb)) return -1;
    return na - nb;
  }
  if (key === "address" && matchedInstituteByBidNo) {
    const va = matchedInstituteByBidNo.get(a.bidNo) || a.address || "";
    const vb = matchedInstituteByBidNo.get(b.bidNo) || b.address || "";
    return String(va).localeCompare(String(vb));
  }
  return String(a[key] || "").localeCompare(String(b[key] || ""));
}

export interface GemBid {
  _id: string;
  bidNo: string;
  tag: "Old" | "New Published" | "Updated/Extended";
  isHighlighted: boolean;
  currentSection: SectionKey;
  hasPendingUpdate: boolean;
  changedFields?: string[];
  justPromoted?: boolean;
  submittedStatus?: string | null;
  manuallyEdited?: boolean;
  [key: string]: any;
}

// Sections where a bid has moved past the raw scrape and is now being
// worked on by hand - Edit Bid only makes sense once it's here (per spec:
// editing is offered starting at Bids to Fill onward, not while a bid is
// still New/Fetched raw data).
const EDITABLE_SECTIONS = new Set<SectionKey>(["bids_to_fill", "submitted_bids"]);

// Result (Submitted Bids only) - what actually happened to a submitted
// bid, tracked separately from Bid Status (GeM's own evaluation-stage
// text, e.g. "Technical Evaluation") since this is the OMS's own final
// outcome, set by hand once it's known.
const BID_RESULT_OPTIONS = ["Bid Won", "Bid Lost", "Bid Cancelled"];

interface Company {
  _id: string;
  firmName: string;
  firmCode?: string;
}

interface Seller {
  _id: string;
  instituteName?: string;
  buyerName?: string;
  gemLocationText?: string;
}

interface BoqItem {
  itemNumber: string;
  itemTitle: string;
  itemDescription: string;
  quantity: string;
  unit: string;
  consigneeId: string;
  deliveryPeriod: string;
  rate: string;
  suggestedRate: string;
  suggestedFromBidNo: string;
  specification?: string;
  marketRate?: string;
  marketRateSampleCount?: number;
  marketRateSamples?: { rate: number; party: string; date: string | null; place: string; evaluationType: string; bidNo: string }[];
  // From the GeM Bid Result Export extension's v3.3 direct-import payload
  // (see /api/gem-results/import) - reflects the most recent imported
  // result only, same as marketRate itself. Absent on a bid whose market
  // data only ever came from the older plain-Excel-upload flow.
  isOurL1?: boolean;
  l2Rate?: number | null;
  l2Party?: string;
  headroomPct?: number | null;
  marketSource?: string;
  purchaseRate?: string;
  purchaseVendor?: string;
  purchaseDate?: string | null;
}

// GeM's own gem-offer-price-items export title-cases each item and appends
// "∗ :" (confirmed against a real sample file) - same helper as document-
// maker/page.tsx's BOQ Rate Variants download, duplicated rather than
// shared since the two live in otherwise-unrelated files.
function toGemOfferItemLabel(title: string): string {
  const titleCased = (title || "").replace(/\w\S*/g, (w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase());
  return `${titleCased}∗ :`;
}

// Matching algorithm itself now lives in lib/gemBids/instituteMatch.ts
// (shared with the Bid Rate page, which needs the exact same guess for the
// exact same bid) - Seller here is a structural match for that module's
// SellerLite, so no adapter is needed at the one call site below.

interface Props {
  bids: GemBid[];
  // All Bids tab: the bids are fetched server-side from these same filters, so
  // the parent needs to hear about them, the dropdowns need their options from
  // the server (nothing is loaded to derive them from) and the empty state
  // needs its own message.
  onFiltersChange?: (filters: Record<string, any>) => void;
  dropdownOptionsOverride?: Record<string, string[]>;
  emptyText?: string;
  currentUsername: string;
  // Patches the parent's full bids array directly (functional update) so a
  // move/delete/status-change reflects instantly - no full refetch, which
  // used to flip the parent's `loading` flag and replace this whole table
  // with a full-page spinner on every single action.
  onBidsUpdated: (updater: (prev: GemBid[]) => GemBid[]) => void;
  onViewHistory: (bidNo: string) => void;
  // Pixel offset (global header + page's own sticky title/tabs row) that the
  // filter panel below should stick under - passed down from GemBidsPage,
  // which measures it live via ResizeObserver. Defaults to 0 (sticks to the
  // very top) if not given.
  stickyTop?: number;
  // Pixel height of the global <footer>, below <main> - also passed down
  // from GemBidsPage (measured live, same ResizeObserver). Combined with
  // stickyTop and the filter panel's own height, this sizes the row-scroll
  // area (see scrollRef below) to exactly what's left of the viewport, so
  // the rows scroll on their own and the page itself never needs to -
  // required because position: sticky inside the table's own overflow-x
  // (horizontal scroll) wrapper can't reliably stick to the page/viewport
  // (see the comment above the component's root div), only to a real,
  // bounded-height scroll container of its own.
  bottomReserve?: number;
  // True for the "All Bids" tab - bids here come from every section mixed
  // together, so per-row actions read each row's own currentSection instead
  // of assuming one shared section, a "Section" column replaces the
  // section-specific ones (Status/Bid Status/Party), and the bulk "Send to"
  // bar is hidden (moving a mixed selection to one target section isn't a
  // sensible single action).
  allSectionsMode?: boolean;
}

const TAG_STYLES: Record<string, string> = {
  "New Published": "bg-blue-50 border-blue-200 text-blue-700",
  Old: "bg-slate-50 border-slate-200 text-slate-500",
  "Updated/Extended": "bg-amber-50 border-amber-200 text-amber-700",
};

// Short badge text by request - hover (the button's title attribute) still
// shows the full tag name. "Old" is already short, left as-is.
const TAG_SHORT_LABELS: Record<string, string> = {
  "New Published": "N",
  "Updated/Extended": "U/E",
};

// A holding-area badge overrides the normal tag badge entirely wherever a
// bid can show up alongside live ones (currently just the All Bids tab,
// via allIncludingHoldingAreas) - "EX"/"D" instead of whatever its last
// real sync tag happened to be, since that's the more useful fact once a
// bid is sitting in Expired or Deleted Bids. Deliberately not part of
// TAG_STYLES/TAG_SHORT_LABELS above - those drive the Tag filter dropdown,
// which filters on the stored b.tag field, and "Expired"/"Deleted" are
// never real values of that field.
const HOLDING_TAG_STYLES: Record<string, string> = {
  Expired: "bg-orange-50 border-orange-200 text-orange-700",
  Deleted: "bg-rose-50 border-rose-200 text-rose-700",
};
const HOLDING_TAG_SHORT_LABELS: Record<string, string> = {
  Expired: "EX",
  Deleted: "D",
};

const LINK_COLUMNS = new Set(["bidLink", "buyerAddedBidSpecificAtcUrl", "specificationDocumentUrl", "boqDetailDocumentUrl"]);
// Short prefix for a stacked link line, so three link lines in the same
// cell (ATC/Spec/BOQ, all under Document required from seller) read as
// which-is-which instead of three identical bare "Link"s. Unset (plain
// "Link") for a link column that's never stacked with another one.
const STACKED_LINK_PREFIX: Record<string, string> = {
  buyerAddedBidSpecificAtcUrl: "ATC",
  specificationDocumentUrl: "Spec",
  boqDetailDocumentUrl: "BOQ",
};

// Three columns render a second field stacked underneath the first (folded
// in via BID_COLUMNS' hiddenInTable so that second field still gets its own
// filter row cell and cell rendering here instead of a plain column):
// Address (+ Department), Bid To RA (+ RA), Evaluation (+ EMD Amount).
const MERGED_COLUMN_LABELS: Record<string, string> = {
  // Short on purpose - the header's own whitespace-nowrap forces the whole
  // column at least as wide as this text, and the cell underneath is just
  // short "Link"/"Spec"/"BOQ" lines (see STACKED_LINK_PREFIX), so a long
  // header label was the one thing actually inflating this column's width.
  bidLink: "Link",
  address: "Address / Dept / City",
  bidToRaEnabled: "Bid To RA / RA",
  evaluationMethod: "Evaluation / EMD",
  documentRequiredFromSeller: "Doc Required / ATC",
};

// Body-row rendering for the merged (stacked) columns - each maps its
// header key to every field key stacked inside that one cell, first on top.
// Specification Document and BOQ Detail Document sit right under Bid Link
// (by request - they're the same kind of "open the file GeM has for this
// bid" link Bid Link already is, so it reads as one family of document
// links rather than being buried under Document Required's own text).
const STACKED_GROUPS: Record<string, string[]> = {
  bidLink: ["bidLink"],
  address: ["address", "departmentNameAndAddress", "consigneeCity"],
  bidToRaEnabled: ["bidToRaEnabled", "raQualificationRule"],
  evaluationMethod: ["evaluationMethod", "emdAmount"],
  documentRequiredFromSeller: ["documentRequiredFromSeller", "buyerAddedBidSpecificAtcUrl"],
};

// A per-column max-width, sized to what each stacked cell actually tends to
// hold - a single "max-w-[220px] for everything but address" used to leave
// Evaluation/EMD and Bid To RA/RA (both short: a word or two, a percentage/
// grade) with a wide gap of empty space before the next column, since
// table-layout:auto hands a column however much room its max-w allows
// regardless of whether the content fills it.
const STACKED_CELL_MAX_WIDTH: Record<string, string> = {
  bidLink: "max-w-[56px]",
  address: "max-w-[220px]",
  bidToRaEnabled: "max-w-[110px]",
  evaluationMethod: "max-w-[110px]",
  documentRequiredFromSeller: "max-w-[200px]",
};

export default function GemBidTable({
  bids,
  currentUsername,
  onBidsUpdated,
  onViewHistory,
  onFiltersChange,
  dropdownOptionsOverride,
  emptyText,
  stickyTop = 0,
  bottomReserve = 0,
  allSectionsMode = false,
}: Props) {
  const ddBadges = useDdBadges();
  const [filters, setFilters] = useState<Record<string, any>>({});
  const [sort, setSort] = useState<{ key: string; dir: "asc" | "desc" } | null>(null);
  useEffect(() => {
    onFiltersChange?.(filters);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filters]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [displayLimit, setDisplayLimit] = useState(50);
  const [busy, setBusy] = useState(false);
  const [copiedBidNo, setCopiedBidNo] = useState<string | null>(null);
  const copyBidNo = async (bidNo: string) => {
    try {
      await navigator.clipboard.writeText(bidNo);
      setCopiedBidNo(bidNo);
      setTimeout(() => setCopiedBidNo((cur) => (cur === bidNo ? null : cur)), 1500);
    } catch (err) {
      console.error("Failed to copy bid number", err);
    }
  };
  // Bid To RA/RA/Type of Bid/Evaluation aren't searched often enough to earn
  // permanent space - collapsed by default, a button reveals them.
  const [showMoreFilters, setShowMoreFilters] = useState(false);
  // Attached to every move-history row a "Send to" click creates.
  const [moveRemark, setMoveRemark] = useState("");

  // Companies list backs the Party dropdown in Bids to Fill.
  const [companies, setCompanies] = useState<Company[]>([]);
  useEffect(() => {
    fetch("/api/companies")
      .then((res) => res.json())
      .then((data) => setCompanies(Array.isArray(data) ? data : []))
      .catch((err) => console.error("Failed to load companies", err));
  }, []);

  // Sellers list backs the Address column's institute auto-match (see
  // guessInstituteForAddress below) - same /api/sellers + gemLocationText
  // data the Fetch GeM Orders page already uses to turn a raw scraped
  // location into a clean Institute Name.
  const [sellers, setSellers] = useState<Seller[]>([]);
  useEffect(() => {
    fetch("/api/sellers")
      .then((res) => res.json())
      .then((data) => setSellers(Array.isArray(data) ? data : []))
      .catch((err) => console.error("Failed to load sellers", err));
  }, []);

  const scrollRef = useRef<HTMLDivElement>(null);
  const scrollByPage = (dir: 1 | -1) => {
    scrollRef.current?.scrollBy({ left: dir * 400, behavior: "smooth" });
  };

  // The column-header row (<thead>) needs to stick right under the filter
  // panel above it, not just under the page's own chrome (stickyTop) -
  // previously only the filter boxes stayed put on scroll and the actual
  // column labels scrolled away with the rows, losing context past the
  // first screenful. Measured live (same ResizeObserver approach the
  // page's own stickyTop uses) since the filter panel's height varies
  // (responsive column wrapping, the bulk-action bar appearing/
  // disappearing, "more filters" expanding) rather than a guessed pixel value.
  const filterPanelRef = useRef<HTMLDivElement>(null);
  const [filterPanelHeight, setFilterPanelHeight] = useState(0);
  useEffect(() => {
    const el = filterPanelRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setFilterPanelHeight(el.getBoundingClientRect().height));
    ro.observe(el);
    setFilterPanelHeight(el.getBoundingClientRect().height);
    return () => ro.disconnect();
  }, []);

  const [editingBid, setEditingBid] = useState<GemBid | null>(null);
  const [editValues, setEditValues] = useState<Record<string, string>>({});
  const [editSaving, setEditSaving] = useState(false);

  // BOQ Rates (Bids to Fill only) - lives here rather than Document Maker,
  // right where the Party is picked, since filling rates is part of
  // deciding/working the bid, not a document-generation step.
  const [boqBidId, setBoqBidId] = useState<string | null>(null);
  const [boqBidNo, setBoqBidNo] = useState<string>("");
  // Set only when the bid has exactly one party selected (see Party column,
  // PartySelect below) - matches the spec's "PARTY SHORTNAME jab bid me ek
  // single party select hogi uska shortname yaha pe aayega" exactly: more
  // than one party and there's no single firm to name the file after, so it
  // stays blank and the gem-offer-price-items file name just drops that part.
  const [boqPartyShortName, setBoqPartyShortName] = useState<string>("");
  const [boqItems, setBoqItems] = useState<BoqItem[]>([]);
  const [loadingBoq, setLoadingBoq] = useState(false);
  const [savingBoq, setSavingBoq] = useState(false);
  const [boqExportUrl, setBoqExportUrl] = useState<string | null>(null);
  const [downloadingOfferItems, setDownloadingOfferItems] = useState(false);

  // Same Bid Results import as document-maker/page.tsx's Fill Rates panel
  // (see lib/documentMaker/marketRateEngine.ts) - also reachable right
  // from Submitted Bids, since that's the section this is actually about
  // (comparing what we quoted against what the bid's result page shows).
  const [importingMarketResults, setImportingMarketResults] = useState(false);
  const marketResultsFileRef = useRef<HTMLInputElement>(null);
  const importMarketResults = async (file: File) => {
    setImportingMarketResults(true);
    try {
      const fd = new FormData();
      fd.append("file", file);
      const res = await fetch("/api/gem-bids/market-rates/import", { method: "POST", body: fd });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "Import failed");
      alert(`Imported ${data.importedCount} item rate(s)${data.bidNo ? ` from ${data.bidNo}` : ""}.`);
    } catch (err: any) {
      alert(err.message || "Import failed");
    } finally {
      setImportingMarketResults(false);
    }
  };

  const openDocPreview = async (bidId: string, kind: "boq" | "spec") => {
    try {
      const res = await fetch(`/api/gem-bids/document-preview?bidId=${bidId}&kind=${kind}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "Preview failed");
      window.open(data.url, "_blank", "noopener,noreferrer");
    } catch (err: any) {
      alert(err.message || "Preview failed");
    }
  };

  // "BOQ Rates" covers both a real BOQ Detail Document (boqDetailDoc,
  // manually uploaded via document-maker's Rate tab - no longer
  // auto-fetched, see autoDocLinksJob.ts) and a Regular Bid's hand-typed
  // items (boqRates with no source file at all) - either way there's a
  // rate list worth opening. "BOQ Specifications" still comes from an
  // uploaded/auto-fetched Specification Document as before. "(REGULAR
  // BID)" reads the bid's own explicit bidType field (set via the BOQ
  // BID/REGULAR BID toggle in document-maker's Fill Rates panel) rather
  // than inferring it from whether a BOQ file happens to be fetched yet -
  // now that BOQ Detail Document fetching is manual-only, "not fetched
  // yet" no longer means "this is a Regular Bid".
  const renderDocLinks = (b: GemBid) => {
    const hasBoqRates = !!(b.boqDetailDoc?.fileKey || (Array.isArray(b.boqRates) && b.boqRates.length > 0));
    const hasSpec = !!b.specificationDoc?.fileKey;
    const isRegularBid = b.bidType === "regular";
    if (!hasBoqRates && !hasSpec && !isRegularBid) return null;
    return (
      <div className="mt-1 flex flex-col items-start gap-0.5">
        {hasBoqRates && (
          <button
            type="button"
            onClick={() => openBoqRates(b)}
            className="text-[9px] text-amber-700 underline font-bold"
          >
            BOQ Rates
          </button>
        )}
        {hasSpec && (
          <button
            type="button"
            onClick={() => openDocPreview(b._id, "spec")}
            className="text-[9px] text-blue-700 underline font-bold"
          >
            BOQ Specifications
          </button>
        )}
        {isRegularBid && !hasBoqRates && <span className="text-[9px] text-slate-400 font-bold">(REGULAR BID)</span>}
      </div>
    );
  };

  const openBoqRates = async (b: GemBid) => {
    setBoqBidId(b._id);
    setBoqBidNo(b.bidNo);
    const partyIds = b.selectedPartyIds || (b.selectedPartyId ? [b.selectedPartyId] : []);
    const soleParty = partyIds.length === 1 ? companies.find((c) => c._id === partyIds[0]) : null;
    setBoqPartyShortName(soleParty?.firmCode || "");
    setBoqExportUrl(null);
    setLoadingBoq(true);
    try {
      const res = await fetch(`/api/gem-bids/boq?bidId=${b._id}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "Failed to load BOQ");
      setBoqItems(data.items || []);
    } catch (err: any) {
      alert(err.message || "Failed to load BOQ");
      setBoqBidId(null);
    } finally {
      setLoadingBoq(false);
    }
  };

  const updateBoqRate = (itemNumber: string, rate: string) => {
    setBoqItems((prev) => prev.map((it) => (it.itemNumber === itemNumber ? { ...it, rate } : it)));
  };

  const boqGrandTotal = useMemo(
    () => boqItems.reduce((sum, it) => sum + (parseFloat(it.quantity) || 0) * (parseFloat(it.rate) || 0), 0),
    [boqItems]
  );

  // The same short name the Address column's own match-guess shows (see
  // guessInstituteForAddress/matchedInstituteByBidNo above), applied to a
  // market-result sample's place - these can come from a different bid
  // than the one currently open, so each is resolved independently rather
  // than read off matchedInstituteByBidNo (keyed to the bids in the
  // current table). Falls back to the address's first comma-separated
  // segment (city/taluka) when no institute match is found, rather than
  // the full address - that's what used to overflow/get cut off.
  const shortPlace = (address: string) => {
    if (!address) return "";
    const guess = sellers.length > 0 ? guessInstituteForAddress(address, sellers) : null;
    if (guess) return guess;
    const firstPart = address.split(",").map((s) => s.trim()).find(Boolean);
    return firstPart || address;
  };

  // Same real-GeM-result-data suggestion as document-maker/page.tsx's own
  // copy of this (see marketRateEngine.ts) - duplicated rather than
  // shared, consistent with this file already keeping its own BoqItem
  // shape/update handlers separate from that page's. Headline = most
  // recent result; hover reveals the up-to-5-row trend table behind it.
  // Anchored right-0 (opens toward the left) rather than left-0 - this
  // trigger sits in the Rate column, right next to Total near the table's
  // own right edge, so a left-anchored popup was the one routinely running
  // off the screen.
  const renderMarketRateSuggestion = (it: BoqItem) => {
    if (!it.marketRate) return null;
    const samples = it.marketRateSamples || [];
    const estimated = it.marketSource === "ESTIMATED";
    return (
      <div className="relative inline-block group/market mt-0.5">
        <button
          type="button"
          onClick={() => updateBoqRate(it.itemNumber, it.marketRate!)}
          className="text-[9px] text-purple-700 underline font-bold block"
        >
          Market L1: {estimated ? "~" : ""}
          {it.marketRate}
          {it.marketRateSampleCount && it.marketRateSampleCount > 1 ? ` (${it.marketRateSampleCount} results)` : ""}
        </button>
        {it.isOurL1 && it.l2Rate != null && (
          <div className="text-[9px] text-emerald-700 font-bold">
            L2: {estimated ? "~" : ""}
            {it.l2Rate} ({it.l2Party || "—"})
            {it.headroomPct != null && ` | +${it.headroomPct}% tak badha sakte ho`}
            <button type="button" onClick={() => updateBoqRate(it.itemNumber, String(it.l2Rate))} className="underline ml-1">
              Use {it.l2Rate}
            </button>
          </div>
        )}
        {samples.length > 0 && (
          <div
            className="hidden group-hover/market:block absolute z-50 right-0 top-full mt-1 bg-white border border-slate-200 rounded-lg shadow-xl p-2 min-w-[280px] max-w-[min(420px,92vw)]"
          >
            <table className="text-[9px] border-collapse w-full">
              <thead>
                <tr className="text-slate-400 font-black uppercase">
                  <th className="text-left pr-3 pb-1">Rate</th>
                  <th className="text-left pr-3 pb-1">L1 Party</th>
                  <th className="text-left pr-3 pb-1">Date</th>
                  <th className="text-left pb-1">Place</th>
                  <th className="text-left pb-1 pl-3">Eval</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {samples.map((s, i) => (
                  <tr key={i} className={i === 0 ? "font-bold text-slate-800" : "text-slate-500"}>
                    <td className="pr-3 py-0.5 whitespace-nowrap align-top">{s.rate}</td>
                    <td className="pr-3 py-0.5 align-top" style={{ whiteSpace: "normal", wordBreak: "break-word" }}>
                      {s.party || "—"}
                    </td>
                    <td className="pr-3 py-0.5 whitespace-nowrap align-top">{s.date ? formatDate(s.date) : "—"}</td>
                    <td className="py-0.5 align-top" style={{ whiteSpace: "normal", wordBreak: "break-word" }} title={s.place}>
                      {shortPlace(s.place) || "—"}
                    </td>
                    <td className="py-0.5 pl-3 whitespace-nowrap align-top">
                      {s.evaluationType === "ITEM_WISE" ? "Item-wise" : s.evaluationType === "TOTAL" ? "Total" : "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    );
  };

  // What we actually paid for this item last time, per Received Purchase -
  // same as document-maker/page.tsx's own copy (see /api/gem-bids/boq's
  // GET). This modal has no Base Rate field of its own (just Rate), so
  // this fills rate directly rather than a base/margin split.
  const renderPurchaseRateSuggestion = (it: BoqItem) => {
    if (!it.purchaseRate) return null;
    const dateLabel = it.purchaseDate ? formatDate(it.purchaseDate) : "";
    return (
      <button
        type="button"
        onClick={() => updateBoqRate(it.itemNumber, it.purchaseRate!)}
        className="text-[9px] text-emerald-700 underline mt-0.5 block"
        title={[it.purchaseVendor, dateLabel].filter(Boolean).join(" — ") || undefined}
      >
        Purchased: {it.purchaseRate}
      </button>
    );
  };

  const saveBoqRates = async () => {
    if (!boqBidId) return;
    setSavingBoq(true);
    try {
      const res = await fetch("/api/gem-bids/boq/save", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          bidId: boqBidId,
          items: boqItems.map((it) => ({ itemNumber: it.itemNumber, itemTitle: it.itemTitle, rate: it.rate })),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "Failed to save BOQ rates");
      alert(`Saved ${data.savedCount} rate(s).`);
    } catch (err: any) {
      alert(err.message || "Failed to save BOQ rates");
    } finally {
      setSavingBoq(false);
    }
  };

  const exportBoq = async () => {
    if (!boqBidId) return;
    try {
      const res = await fetch(`/api/gem-bids/boq/export?bidId=${boqBidId}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "Failed to export BOQ");
      setBoqExportUrl(data.url);
      window.open(data.url, "_blank", "noopener,noreferrer");
    } catch (err: any) {
      alert(err.message || "Failed to export BOQ");
    }
  };

  // The GeM-ready "gem-offer-price-items" upload file, built straight from
  // the already-filled Rate column, for the ordinary single-party case -
  // BOQ Rate Variants (document-maker's own tab) builds one of these per
  // L1/L2/L3 variant instead, this is the plain single-file version for a
  // bid filled under one party.
  const downloadOfferPriceItems = async () => {
    if (boqItems.length === 0) return;
    setDownloadingOfferItems(true);
    try {
      const XLSX = (await import("xlsx-js-style")).default;
      const safeBidNo = String(boqBidNo || boqBidId || "BOQ").replace(/[\\/:*?"<>|]/g, "-");
      const aoa: (string | number)[][] = [["Item", "Quantity Required", "Unit Price Inclusive of all Taxes"]];
      boqItems.forEach((it) => {
        aoa.push([toGemOfferItemLabel(it.itemTitle), it.quantity, parseFloat(it.rate) || ""]);
      });
      const ws = XLSX.utils.aoa_to_sheet(aoa);
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, "Offer Price");
      const buf = XLSX.write(wb, { type: "array", bookType: "xlsx" });
      // Fixed naming by request: FIRM CODE_INSTITUTE NAME_BID NO - same
      // format as document-maker's BOQ Rate Variants download.
      const safeInstitute = String(matchedInstituteByBidNo.get(boqBidNo) || "").replace(/[\\/:*?"<>|]/g, "-").trim();
      const fileName = `${[boqPartyShortName || "FIRM", safeInstitute, safeBidNo].filter(Boolean).join("_")}.xlsx`;
      const blob = new Blob([buf], { type: "application/octet-stream" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err: any) {
      alert(err.message || "Failed to build the download");
    } finally {
      setDownloadingOfferItems(false);
    }
  };

  // Shared master list of document-type names (also used by Document
  // Maker's per-firm vault, see /api/gem-bids/document-types) that backs
  // the "Document required from seller" multi-select below.
  const [documentTypes, setDocumentTypes] = useState<string[]>([]);
  const [newDocTypeInput, setNewDocTypeInput] = useState("");

  useEffect(() => {
    if (!editingBid) return;
    fetch("/api/gem-bids/document-types")
      .then((res) => res.json())
      .then((data) => setDocumentTypes(Array.isArray(data?.documentTypes) ? data.documentTypes : []))
      .catch((err) => console.error("Failed to load document types", err));
  }, [editingBid]);

  // The list is slim (no documents text/links/etc.), so Edit Bid loads this one
  // bid in full first - otherwise those fields would open blank and a save
  // would overwrite them with "".
  const openEdit = async (bid: GemBid) => {
    let full: GemBid = bid;
    try {
      const res = await fetch(`/api/gem-bids?bidNo=${encodeURIComponent(bid.bidNo)}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "Could not load bid");
      full = { ...bid, ...data };
    } catch (err: any) {
      alert(err.message || "Could not load the bid for editing");
      return;
    }
    const values: Record<string, string> = {};
    EDITABLE_FIELD_KEYS.forEach((key) => (values[key] = String(full[key] ?? "")));
    setEditValues(values);
    setEditingBid(full);
  };

  // Opens the bid's GeM link, fetched only now (not with every list load).
  // The tab is opened synchronously first so popup blockers allow it.
  const openBidLink = async (bid: GemBid) => {
    if (bid.bidLink) {
      window.open(bid.bidLink, "_blank", "noopener,noreferrer");
      return;
    }
    const w = window.open("", "_blank");
    try {
      const res = await fetch(`/api/gem-bids?bidNo=${encodeURIComponent(bid.bidNo)}&fields=bidLink`);
      const data = await res.json();
      if (!res.ok || !data?.bidLink) throw new Error(data?.error || "No link for this bid");
      if (w) w.location.href = data.bidLink;
      else window.open(data.bidLink, "_blank", "noopener,noreferrer");
    } catch (err: any) {
      w?.close();
      alert(err.message || "Could not open the link");
    }
  };

  const selectedDocTypes = new Set(
    (editValues.documentRequiredFromSeller || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
  );

  const toggleDocType = (type: string) => {
    const next = new Set(selectedDocTypes);
    if (next.has(type)) next.delete(type);
    else next.add(type);
    setEditValues((v) => ({ ...v, documentRequiredFromSeller: Array.from(next).join(", ") }));
  };

  const addDocType = async () => {
    const name = newDocTypeInput.trim();
    if (!name) return;
    setNewDocTypeInput("");
    // Select it on this bid right away rather than waiting on the network
    // round-trip - the persisted-list save below is best-effort for making
    // it available to future edits/Document Maker, not a prerequisite for
    // using it on this bid right now.
    const next = new Set(selectedDocTypes);
    next.add(name);
    setEditValues((v) => ({ ...v, documentRequiredFromSeller: Array.from(next).join(", ") }));
    if (!documentTypes.some((t) => t.toLowerCase() === name.toLowerCase())) {
      setDocumentTypes((prev) => [...prev, name]);
    }
    try {
      const res = await fetch("/api/gem-bids/document-types", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ add: name }),
      });
      const data = await res.json();
      if (Array.isArray(data?.documentTypes)) setDocumentTypes(data.documentTypes);
    } catch (err) {
      console.error("Failed to save new document type", err);
    }
  };

  const saveEdit = async () => {
    if (!editingBid) return;
    setEditSaving(true);
    try {
      const res = await fetch("/api/gem-bids", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ bidNo: editingBid.bidNo, fields: editValues, editedBy: currentUsername }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Edit failed");
      onBidsUpdated((prev) => prev.map((b) => (b.bidNo === editingBid.bidNo ? { ...b, ...data.bid } : b)));
      setEditingBid(null);
    } catch (err: any) {
      alert(err.message || "Edit failed");
    } finally {
      setEditSaving(false);
    }
  };

  const currentSectionKey = bids[0]?.currentSection;
  // In "All Bids" mode rows can each be in a different section, so anything
  // section-specific reads each row's own currentSection instead of this
  // shared value - see effectiveSectionFor() below.
  const RAW_DATA_SECTIONS_SET = new Set<SectionKey>(RAW_DATA_SECTIONS);
  // "Doc Required / ATC" isn't a column here any more: its text/links are heavy
  // and live with the rest of a bid's documents in Bid Rate (Edit Bid still has
  // the Document required field).
  const otherColumns = useMemo(() => BID_COLUMNS.filter((c) => c.key !== "bidNo" && !c.hiddenInTable && c.key !== "documentRequiredFromSeller"), []);

  const effectiveSectionFor = (b: GemBid): SectionKey => (allSectionsMode ? b.currentSection : currentSectionKey);
  const showSectionCol = allSectionsMode;
  // Status/Bid Status/Party are each one specific section's own thing, not
  // shown in All Bids (or any other section) even for a row that happens to
  // be in that section - these used to also show in All Bids mode (matching
  // each row's own section), which turned out to be more confusing than
  // useful; reverted to simple single-section visibility by request.
  const PARTY_COL_SECTIONS = new Set<SectionKey>(["bids_to_fill", "submitted_bids"]);
  const showBidStatusCol = !allSectionsMode && currentSectionKey === "submitted_bids";
  const showBidResultCol = !allSectionsMode && currentSectionKey === "submitted_bids";
  const showPartyCol = !allSectionsMode && PARTY_COL_SECTIONS.has(currentSectionKey);
  const extraColCount = [showSectionCol, showBidStatusCol, showBidResultCol, showPartyCol].filter(Boolean).length;

  const dropdownOptions = useMemo(() => {
    if (dropdownOptionsOverride) return dropdownOptionsOverride;
    const map: Record<string, string[]> = {};
    BID_COLUMNS.filter((c) => c.filterType === "dropdown").forEach((c) => {
      const vals = new Set<string>();
      bids.forEach((b) => {
        if (b[c.key]) vals.add(String(b[c.key]));
      });
      map[c.key] = [...vals].sort();
    });
    return map;
  }, [bids, dropdownOptionsOverride]);

  // One guessInstituteForAddress pass per bid up front (keyed by bidNo),
  // not re-run per render per row - sellers rarely changes and bids can run
  // into the thousands.
  const matchedInstituteByBidNo = useMemo(() => {
    const map = new Map<string, string>();
    if (sellers.length === 0) return map;
    for (const b of bids) {
      const guess = guessInstituteForAddress(b.address, sellers);
      if (guess) map.set(b.bidNo, guess);
    }
    return map;
  }, [bids, sellers]);

  const filtered = useMemo(() => {
    let list = bids.filter((b) => {
      // One combined search box covers both Address and Department (they
      // share one stacked cell/one filter box now) - matches if either
      // field contains the term, not both.
      const addressOrDeptTerm = String(filters.addressOrDept || "").toLowerCase();
      if (addressOrDeptTerm) {
        const addressHit = String(b.address || "").toLowerCase().includes(addressOrDeptTerm);
        const deptHit = String(b.departmentNameAndAddress || "").toLowerCase().includes(addressOrDeptTerm);
        // Also matches the auto-matched Institute Name shown above the raw
        // address (see guessInstituteForAddress) - searching "SAYLA" should
        // find a bid whose raw scraped address doesn't literally say that,
        // if its matched institute's name does.
        const matchedHit = (matchedInstituteByBidNo.get(b.bidNo) || "").toLowerCase().includes(addressOrDeptTerm);
        if (!addressHit && !deptHit && !matchedHit) return false;
      }
      // Tag isn't a BID_COLUMNS entry (it's a workflow field rendered
      // specially by this table, not scraped data), so it's filtered here
      // rather than in the generic loop below.
      if (filters.tag && b.tag !== filters.tag) return false;
      if (filters.bidResult && b.bidResult !== filters.bidResult) return false;
      for (const col of BID_COLUMNS) {
        const f = filters[col.key];
        if (!f) continue;
        if (col.filterType === "text") {
          if (!String(b[col.key] || "").toLowerCase().includes(String(f).toLowerCase())) return false;
        } else if (col.filterType === "dropdown") {
          if (String(b[col.key] || "") !== f) return false;
        } else if (col.filterType === "dateRange") {
          const val = String(b[col.key] || "");
          if (f.from && val < f.from) return false;
          if (f.to && val > f.to) return false;
        }
      }
      return true;
    });
    if (sort) {
      list = [...list].sort((a, b) => {
        const cmp = compareForSort(a, b, sort.key, matchedInstituteByBidNo);
        return sort.dir === "asc" ? cmp : -cmp;
      });
    } else {
      // No explicit sort chosen (including right after filters are
      // cleared/the page reloads) - default view is chronological by Bid
      // End Date/Time, soonest first, so the most time-sensitive bids are
      // naturally at the top rather than whatever order the DB happened to
      // return them in.
      list = [...list].sort((a, b) => compareForSort(a, b, "bidEndDateTime"));
    }
    return list;
  }, [bids, filters, sort, matchedInstituteByBidNo]);

  const visible = filtered.slice(0, displayLimit);

  const toggleSort = (key: string) => {
    setSort((prev) => (prev?.key === key ? (prev.dir === "asc" ? { key, dir: "desc" } : null) : { key, dir: "asc" }));
  };

  const toggleSelectAll = () => {
    setSelected((prev) => {
      const allSelected = visible.length > 0 && visible.every((b) => prev.has(b.bidNo));
      const next = new Set(prev);
      visible.forEach((b) => (allSelected ? next.delete(b.bidNo) : next.add(b.bidNo)));
      return next;
    });
  };

  const toggleSelectOne = (bidNo: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(bidNo)) next.delete(bidNo);
      else next.add(bidNo);
      return next;
    });
  };

  const sendTo = async (toSection: SectionKey, bidNos: string[]) => {
    if (bidNos.length === 0) return;
    setBusy(true);
    try {
      const res = await fetch("/api/gem-bids/move", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ bidNos, toSection, movedBy: currentUsername, remark: moveRemark.trim() }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Move failed");
      setSelected(new Set());
      setMoveRemark("");
      const bidNoSet = new Set(bidNos);
      onBidsUpdated((prev) => prev.map((b) => (bidNoSet.has(b.bidNo) ? { ...b, currentSection: toSection } : b)));
    } catch (err: any) {
      alert(err.message || "Move failed");
    } finally {
      setBusy(false);
    }
  };

  const sendBack = async (bidNos: string[]) => {
    if (bidNos.length === 0) return;
    setBusy(true);
    try {
      const res = await fetch("/api/gem-bids/send-back", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ bidNos, movedBy: currentUsername }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Send back failed");
      setSelected((prev) => {
        const next = new Set(prev);
        bidNos.forEach((b) => next.delete(b));
        return next;
      });
      // Each bid pops back to whatever its own sectionStack had (not
      // necessarily the same section for every bid in a bulk send-back), so
      // apply the server's per-bid movedTo rather than a single toSection.
      const movedToByBidNo = new Map<string, SectionKey>();
      (data.results || []).forEach((r: any) => {
        if (r.movedTo) movedToByBidNo.set(r.bidNo, r.movedTo);
      });
      onBidsUpdated((prev) =>
        prev.map((b) => (movedToByBidNo.has(b.bidNo) ? { ...b, currentSection: movedToByBidNo.get(b.bidNo)! } : b))
      );
    } catch (err: any) {
      alert(err.message || "Send back failed");
    } finally {
      setBusy(false);
    }
  };

  const deleteBids = async (bidNos: string[]) => {
    if (bidNos.length === 0) return;
    const label = bidNos.length === 1 ? `bid ${bidNos[0]}` : `${bidNos.length} bids`;
    if (!confirm(`Delete ${label}? Kept in Deleted Bids for 7 days (restorable there) before it's gone for good.`)) return;
    setBusy(true);
    try {
      const res = await fetch("/api/gem-bids", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ bidNos }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Delete failed");
      setSelected((prev) => {
        const next = new Set(prev);
        bidNos.forEach((b) => next.delete(b));
        return next;
      });
      const bidNoSet = new Set(bidNos);
      onBidsUpdated((prev) => prev.filter((b) => !bidNoSet.has(b.bidNo)));
    } catch (err: any) {
      alert(err.message || "Delete failed");
    } finally {
      setBusy(false);
    }
  };

  const [refreshingStatuses, setRefreshingStatuses] = useState(false); // true only while the queue POST itself is in flight
  const [refreshBatchId, setRefreshBatchId] = useState<string | null>(null);
  const [refreshProgress, setRefreshProgress] = useState<{
    total: number;
    done: number;
    failed: number;
    complete: boolean;
  } | null>(null);
  // Set once progress genuinely stops moving for a while, rather than
  // recomputed from a single snapshot - "stuck" only means something once
  // several polls in a row show no change, not just that this particular
  // poll happened to land between two extension ticks.
  const [refreshStuck, setRefreshStuck] = useState(false);
  const lastProgressSeenRef = useRef<{ key: string; at: number } | null>(null);

  // Live "X/Y done" while a refresh batch is active - polled rather than
  // pushed, since the actual work happens in the extension's background
  // worker (not this page), same reasoning Start Sync's own progress bar
  // already works off a poll. Stops on its own once ../progress reports
  // complete:true (every queued bid reached done/failed) or the user
  // navigates away (cleanup clears the interval).
  useEffect(() => {
    if (!refreshBatchId) return;
    let cancelled = false;
    const STUCK_AFTER_MS = 3 * 60 * 1000; // no progress in 3 minutes

    const poll = async () => {
      try {
        const res = await fetch(`/api/gem-bids/refresh-status/progress?batchId=${refreshBatchId}`);
        const data = await res.json();
        if (cancelled || !res.ok) return;
        setRefreshProgress(data);

        const progressKey = `${data.done}-${data.failed}`;
        const prev = lastProgressSeenRef.current;
        if (!prev || prev.key !== progressKey) {
          lastProgressSeenRef.current = { key: progressKey, at: Date.now() };
          setRefreshStuck(false);
        } else if (!data.complete && Date.now() - prev.at > STUCK_AFTER_MS) {
          setRefreshStuck(true);
        }

        if (data.complete) {
          setRefreshBatchId(null); // stops this effect's own interval below
        }
      } catch {
        /* a single failed poll isn't worth surfacing - the next tick retries */
      }
    };

    poll();
    const interval = setInterval(poll, 5000);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [refreshBatchId]);

  // Queues every Submitted Bids bid for a GeM Bid Exporter re-check (same
  // background-worker-polls-the-OMS pattern as Start Sync and Fetch Bid
  // Documents) - a batchId tags this run so the progress poll above can
  // tell it apart from any earlier one. The extension itself fires a
  // desktop notification when it finishes (see background.js) - this is
  // just the in-page "X/Y done" view of the same run.
  const refreshBidStatuses = async () => {
    setRefreshingStatuses(true);
    setRefreshProgress(null);
    setRefreshStuck(false);
    lastProgressSeenRef.current = null;
    try {
      const res = await fetch("/api/gem-bids/refresh-status", { method: "POST" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to queue status refresh");
      if ((data.queuedCount ?? 0) === 0) {
        alert("No bids in Submitted Bids to refresh.");
      } else {
        setRefreshBatchId(data.batchId);
      }
    } catch (err: any) {
      alert(err.message || "Failed to queue status refresh");
    } finally {
      setRefreshingStatuses(false);
    }
  };

  // Backs the Party multi-select (Bids to Fill and Submitted Bids) and the
  // Bid Status field (Submitted Bids) - a single small "set one field,
  // record who/when" endpoint rather than several near-identical ones.
  const quickUpdate = async (
    bidNo: string,
    field: "selectedPartyIds" | "bidStatus" | "bidResult" | "awardedPartyId",
    value: string | string[]
  ) => {
    setBusy(true);
    try {
      const res = await fetch("/api/gem-bids/quick-update", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ bidNo, field, value, changedBy: currentUsername }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Update failed");
      onBidsUpdated((prev) =>
        prev.map((b) =>
          b.bidNo === bidNo
            ? { ...b, [field]: value, lastModifiedBy: currentUsername, lastModifiedAt: new Date().toISOString() }
            : b
        )
      );
    } catch (err: any) {
      alert(err.message || "Update failed");
    } finally {
      setBusy(false);
    }
  };

  const selectedList = [...selected];

  // New Bids is system-populated only (a bid lands there on first sight,
  // never via a manual "Send to") - never offered as a manual move target.
  // In All Bids mode the valid move targets depend on which section the
  // selection is actually in - computed from the selected bids' own
  // sections, same list a normal single-section view would show, so moving
  // a bid found via All Bids works exactly like moving it from its own tab
  // would. A selection spanning more than one section has no single sensible
  // target list, so the bar is hidden rather than guessing.
  const selectedSections = allSectionsMode
    ? Array.from(
        new Set(selectedList.map((id) => bids.find((b) => b.bidNo === id)?.currentSection).filter(Boolean))
      )
    : [];
  const uniformSelectedSection: SectionKey | undefined =
    allSectionsMode && selectedSections.length === 1 ? (selectedSections[0] as SectionKey) : undefined;
  const sendToFromSection = allSectionsMode ? uniformSelectedSection : currentSectionKey;
  const otherSections = !sendToFromSection
    ? []
    : RAW_DATA_SECTIONS_SET.has(sendToFromSection)
    ? SECTIONS.filter((s) => s.key === "bids_to_fill")
    : SECTIONS.filter((s) => s.key !== sendToFromSection && !AUTO_ONLY_SECTIONS.includes(s.key));

  const filterField = (label: string, node: ReactNode) => (
    <div key={label}>
      <label className="text-[8px] font-black uppercase text-slate-400 tracking-wider block mb-1">{label}</label>
      {node}
    </div>
  );

  return (
    // No overflow-hidden here (used to clip corners around the filter panel/
    // table below) - position: sticky further down only works relative to
    // the viewport if nothing between it and the page has overflow other
    // than visible, so the corner-rounding below is done per-block instead.
    <div className="bg-white border border-slate-200 rounded-2xl shadow-sm">
      {selectedList.length > 0 && (
        <div className="p-3 bg-blue-50 border-b border-blue-100 rounded-t-2xl flex flex-wrap items-center gap-2">
          <span className="text-[11px] font-black text-blue-700 uppercase">{selectedList.length} selected</span>
          {otherSections.length > 0 && (
            <>
              <span className="text-[10px] text-blue-400 font-bold uppercase">Send to:</span>
              {otherSections.map((s) => (
                <button
                  key={s.key}
                  disabled={busy}
                  onClick={() => sendTo(s.key, selectedList)}
                  className="bg-blue-600 hover:bg-blue-700 disabled:opacity-40 text-white text-[10px] font-black uppercase px-3 py-1.5 rounded-lg transition-colors"
                >
                  {s.label}
                </button>
              ))}
              <input
                value={moveRemark}
                onChange={(e) => setMoveRemark(e.target.value)}
                placeholder="Remark (optional)"
                className="border border-blue-200 rounded-lg px-2.5 py-1.5 text-[11px] w-40 focus:outline-none focus:ring-2 focus:ring-blue-400"
              />
            </>
          )}
          {(allSectionsMode || currentSectionKey !== "fetched_bid_data") && (
            <button
              disabled={busy}
              onClick={() => sendBack(selectedList)}
              className="bg-amber-500 hover:bg-amber-600 disabled:opacity-40 text-white text-[10px] font-black uppercase px-3 py-1.5 rounded-lg transition-colors flex items-center gap-1"
            >
              <FiCornerUpLeft size={11} /> Send Back
            </button>
          )}
          <button
            disabled={busy}
            onClick={() => deleteBids(selectedList)}
            className="bg-rose-600 hover:bg-rose-700 disabled:opacity-40 text-white text-[10px] font-black uppercase px-3 py-1.5 rounded-lg transition-colors flex items-center gap-1 ml-auto"
          >
            <FiTrash2 size={11} /> Delete
          </button>
        </div>
      )}

      {!allSectionsMode && currentSectionKey === "submitted_bids" && (
        <div className="p-3 border-b border-slate-100 flex items-center gap-2">
          <input
            ref={marketResultsFileRef}
            type="file"
            accept=".xlsx,.xls"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) importMarketResults(f);
              e.target.value = "";
            }}
          />
          <button
            disabled={importingMarketResults}
            onClick={() => marketResultsFileRef.current?.click()}
            title="Import a Bid Results Excel (from the gem-result-extension) to feed real market L1 rates into Fill Rates suggestions"
            className="flex items-center gap-1.5 bg-purple-600 hover:bg-purple-700 disabled:opacity-40 text-white font-black uppercase text-[10px] tracking-wide py-2 px-3.5 rounded-lg transition-colors"
          >
            <FiUploadCloud size={12} />
            {importingMarketResults ? "Importing..." : "Import Bid Results"}
          </button>
        </div>
      )}

      {/* Filters live here, outside the table, so they stay put and legible
          regardless of how far the table itself is scrolled horizontally -
          they used to be a second header row inside the table and scrolled
          out of view/misaligned with their own column along with everything
          else. Also sticky (stacked right under the page's own sticky
          title/tabs chrome, see stickyTop) so it stays put on the page's
          vertical scroll too, while only the actual bid rows scroll past. */}
      <div
        ref={filterPanelRef}
        className="sticky z-30 p-3 border-b border-slate-100 bg-slate-50/95 backdrop-blur-sm rounded-t-2xl"
        style={{ top: stickyTop }}
      >
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-2.5">
          {filterField(
            "Tag",
            <select
              value={filters.tag || ""}
              onChange={(e) => setFilters((f) => ({ ...f, tag: e.target.value }))}
              className="w-full bg-white border border-slate-200 rounded px-1.5 py-1 text-[10px]"
            >
              <option value="">All</option>
              {Object.keys(TAG_STYLES).map((t) => (
                <option key={t} value={t}>
                  {TAG_SHORT_LABELS[t] || t} — {t}
                </option>
              ))}
            </select>
          )}
          {showBidResultCol &&
            filterField(
              "Result",
              <select
                value={filters.bidResult || ""}
                onChange={(e) => setFilters((f) => ({ ...f, bidResult: e.target.value }))}
                className="w-full bg-white border border-slate-200 rounded px-1.5 py-1 text-[10px]"
              >
                <option value="">All</option>
                {BID_RESULT_OPTIONS.map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </select>
            )}
          {filterField(
            "Bid No",
            <input
              value={filters.bidNo || ""}
              onChange={(e) => setFilters((f) => ({ ...f, bidNo: e.target.value }))}
              placeholder="Search..."
              className="w-full bg-white border border-slate-200 rounded px-1.5 py-1 text-[10px]"
            />
          )}
          {filterField(
            "Bid End Date/Time",
            <div className="flex gap-1">
              <input
                type="date"
                value={filters.bidEndDateTime?.from || ""}
                onChange={(e) => setFilters((f) => ({ ...f, bidEndDateTime: { ...(f.bidEndDateTime || {}), from: e.target.value } }))}
                className="w-full bg-white border border-slate-200 rounded px-1 py-1 text-[9px]"
              />
              <input
                type="date"
                value={filters.bidEndDateTime?.to || ""}
                onChange={(e) => setFilters((f) => ({ ...f, bidEndDateTime: { ...(f.bidEndDateTime || {}), to: e.target.value } }))}
                className="w-full bg-white border border-slate-200 rounded px-1 py-1 text-[9px]"
              />
            </div>
          )}
          {filterField(
            "Items",
            <input
              value={filters.items || ""}
              onChange={(e) => setFilters((f) => ({ ...f, items: e.target.value }))}
              placeholder="Search..."
              className="w-full bg-white border border-slate-200 rounded px-1.5 py-1 text-[10px]"
            />
          )}
          {filterField(
            "Address / Department",
            <input
              value={filters.addressOrDept || ""}
              onChange={(e) => setFilters((f) => ({ ...f, addressOrDept: e.target.value }))}
              placeholder="Search either..."
              className="w-full bg-white border border-slate-200 rounded px-1.5 py-1 text-[10px]"
            />
          )}
          {filterField(
            "Consignee City",
            <select
              value={filters.consigneeCity || ""}
              onChange={(e) => setFilters((f) => ({ ...f, consigneeCity: e.target.value }))}
              className="w-full bg-white border border-slate-200 rounded px-1.5 py-1 text-[10px]"
            >
              <option value="">All</option>
              {(dropdownOptions.consigneeCity || []).map((v) => (
                <option key={v} value={v}>
                  {v}
                </option>
              ))}
            </select>
          )}
        </div>

        {/* Bid To RA / RA / Type of Bid / Evaluation are rarely filtered on -
            collapsed behind a toggle instead of always taking up a row.
            Document Required / EMD Amount / ATC search boxes were dropped
            entirely by request (their column still shows the data, just
            isn't searchable from here). */}
        <button
          type="button"
          onClick={() => setShowMoreFilters((v) => !v)}
          className="mt-2 text-[10px] font-black uppercase text-blue-600 hover:text-blue-800 tracking-wide"
        >
          {showMoreFilters ? "− Hide more filters" : "+ More filters (Bid To RA, RA, Type of Bid, Evaluation)"}
        </button>

        {showMoreFilters && (
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2.5 mt-2">
            {filterField(
              "Bid To RA",
              <select
                value={filters.bidToRaEnabled || ""}
                onChange={(e) => setFilters((f) => ({ ...f, bidToRaEnabled: e.target.value }))}
                className="w-full bg-white border border-slate-200 rounded px-1.5 py-1 text-[10px]"
              >
                <option value="">All</option>
                {(dropdownOptions.bidToRaEnabled || []).map((v) => (
                  <option key={v} value={v}>
                    {v}
                  </option>
                ))}
              </select>
            )}
            {filterField(
              "RA",
              <select
                value={filters.raQualificationRule || ""}
                onChange={(e) => setFilters((f) => ({ ...f, raQualificationRule: e.target.value }))}
                className="w-full bg-white border border-slate-200 rounded px-1.5 py-1 text-[10px]"
              >
                <option value="">All</option>
                {(dropdownOptions.raQualificationRule || []).map((v) => (
                  <option key={v} value={v}>
                    {CELL_DISPLAY_FORMATTERS.raQualificationRule ? CELL_DISPLAY_FORMATTERS.raQualificationRule(v) : v}
                  </option>
                ))}
              </select>
            )}
            {filterField(
              "Type of Bid",
              <select
                value={filters.typeOfBid || ""}
                onChange={(e) => setFilters((f) => ({ ...f, typeOfBid: e.target.value }))}
                className="w-full bg-white border border-slate-200 rounded px-1.5 py-1 text-[10px]"
              >
                <option value="">All</option>
                {(dropdownOptions.typeOfBid || []).map((v) => (
                  <option key={v} value={v}>
                    {v}
                  </option>
                ))}
              </select>
            )}
            {filterField(
              "Evaluation",
              <select
                value={filters.evaluationMethod || ""}
                onChange={(e) => setFilters((f) => ({ ...f, evaluationMethod: e.target.value }))}
                className="w-full bg-white border border-slate-200 rounded px-1.5 py-1 text-[10px]"
              >
                <option value="">All</option>
                {(dropdownOptions.evaluationMethod || []).map((v) => (
                  <option key={v} value={v}>
                    {v}
                  </option>
                ))}
              </select>
            )}
          </div>
        )}
      </div>

      <div className="relative overflow-hidden rounded-b-2xl">
        <button
          type="button"
          onClick={() => scrollByPage(-1)}
          aria-label="Scroll table left"
          className="absolute left-1 top-1/2 -translate-y-1/2 z-10 bg-white/95 hover:bg-white border border-slate-200 shadow-md rounded-full p-1.5 text-slate-600 hover:text-blue-600 transition-colors"
        >
          <FiChevronLeft size={16} />
        </button>
        <button
          type="button"
          onClick={() => scrollByPage(1)}
          aria-label="Scroll table right"
          className="absolute right-1 top-1/2 -translate-y-1/2 z-10 bg-white/95 hover:bg-white border border-slate-200 shadow-md rounded-full p-1.5 text-slate-600 hover:text-blue-600 transition-colors"
        >
          <FiChevronRight size={16} />
        </button>
        {/* Bounded height + overflow-y-auto (not just overflow-x) - the
            thead's own sticky row below needs a *real* scroll container of
            its own to stick within, since position: sticky computed via
            this element's "top" only resolves correctly relative to the
            viewport when nothing between it and the page has non-visible
            overflow (see the root div's comment above); this div's
            overflow-x-auto already makes it exactly that kind of ancestor
            (overflow-x non-visible forces overflow-y non-visible too, per
            spec), so rather than fight that, it's leaned into: given an
            explicit bounded height, this becomes the thead's real,
            self-contained scrollport, and "sticky top: 0" inside it just
            works - the rows scroll within this box while everything above
            (filter panel, column headers) stays put, matching the "only the
            bids themselves should scroll" requirement directly instead of
            relying on page-level scroll chasing it. Height is the viewport
            minus everything else measured live above and below it
            (stickyTop, the filter panel, the global footer) rather than a
            guess, floored so it never collapses to nothing on a very short
            viewport (outer page scroll still rescues that case). */}
        <div
          ref={scrollRef}
          className="overflow-x-auto overflow-y-auto no-scrollbar"
          style={{
            height: `max(240px, calc(100dvh - ${Math.round(stickyTop + filterPanelHeight + bottomReserve + 32)}px))`,
          }}
        >
        <table className="w-full text-left text-[11px] border-collapse">
          <thead>
            <tr
              className="sticky top-0 z-20 bg-slate-50 text-slate-500 font-bold uppercase tracking-wider border-b border-slate-200"
            >
              <th className="py-2 px-2">
                <input
                  type="checkbox"
                  checked={visible.length > 0 && visible.every((b) => selected.has(b.bidNo))}
                  onChange={toggleSelectAll}
                />
              </th>
              <th className="py-2 px-2 whitespace-nowrap">Tag</th>
              <th className="py-2 px-2 cursor-pointer whitespace-nowrap" onClick={() => toggleSort("bidEndDateTime")}>
                Bid No / End Date{" "}
                {(sort?.key === "bidEndDateTime" || !sort) &&
                  ((sort?.dir ?? "asc") === "asc" ? <FiChevronUp className="inline" size={10} /> : <FiChevronDown className="inline" size={10} />)}
              </th>
              {showSectionCol && <th className="py-2 px-2 whitespace-nowrap">Section</th>}
              {showBidStatusCol && (
                <th className="py-2 px-2 whitespace-nowrap">
                  <div className="flex items-center gap-1.5">
                    Bid Status
                    <button
                      type="button"
                      disabled={refreshingStatuses || !!refreshBatchId}
                      onClick={refreshBidStatuses}
                      title={
                        refreshStuck
                          ? "No progress in a while - the extension may not be running, or Chrome may be closed"
                          : "Fetch current status from GeM for every bid in this section"
                      }
                      className={`flex items-center gap-1 disabled:opacity-60 text-white font-black uppercase text-[8px] tracking-wide py-1 px-2 rounded normal-case ${
                        refreshStuck ? "bg-rose-600 hover:bg-rose-700" : "bg-slate-700 hover:bg-slate-800"
                      }`}
                    >
                      <FiRefreshCw size={9} className={refreshingStatuses || (refreshBatchId && !refreshStuck) ? "animate-spin" : ""} />
                      {refreshingStatuses
                        ? "Queuing..."
                        : refreshBatchId && refreshProgress
                        ? refreshStuck
                          ? `Stuck at ${refreshProgress.done + refreshProgress.failed}/${refreshProgress.total}`
                          : `${refreshProgress.done + refreshProgress.failed}/${refreshProgress.total}`
                        : refreshBatchId
                        ? "Starting..."
                        : "Refresh"}
                    </button>
                    {!refreshBatchId && refreshProgress?.complete && (
                      <span className="text-emerald-600 normal-case font-bold">
                        ✓ Done ({refreshProgress.done}/{refreshProgress.total}
                        {refreshProgress.failed ? `, ${refreshProgress.failed} failed` : ""})
                      </span>
                    )}
                  </div>
                </th>
              )}
              {showBidResultCol && <th className="py-2 px-2 whitespace-nowrap">Result</th>}
              {showPartyCol && <th className="py-2 px-2 whitespace-nowrap">Party</th>}
              {otherColumns.map((col) => (
                <th key={col.key} className="py-2 px-2 cursor-pointer whitespace-nowrap" onClick={() => toggleSort(col.key)}>
                  {MERGED_COLUMN_LABELS[col.key] || col.header}{" "}
                  {sort?.key === col.key && (sort.dir === "asc" ? <FiChevronUp className="inline" size={10} /> : <FiChevronDown className="inline" size={10} />)}
                </th>
              ))}
              <th className="py-2 px-2">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {visible.length === 0 ? (
              <tr>
                <td colSpan={otherColumns.length + 4 + extraColCount} className="text-center py-10 text-slate-400 text-xs font-bold uppercase tracking-widest">
                  {emptyText || "No bids here"}
                </td>
              </tr>
            ) : (
              visible.map((b) => {
                const changedSet = new Set(b.changedFields || []);
                // Within the next 3 days (and not already past) - a plain
                // left-edge accent + a small inline note under the date
                // rather than taking over the whole row's background, since
                // that's already how justPromoted/isHighlighted read and a
                // third full-row color would start colliding with those
                // instead of standing out from them.
                const endDate = parseGemDate(b.bidEndDateTime);
                const daysLeft = endDate ? (endDate.getTime() - Date.now()) / (24 * 60 * 60 * 1000) : null;
                const isExpiringSoon = daysLeft !== null && daysLeft >= 0 && daysLeft <= 3;
                const holdingTag = b.deletedAt ? "Deleted" : b.expiredAt ? "Expired" : null;
                return (
                <tr
                  key={b.bidNo}
                  // justPromoted (blue background, New Bids -> Fetched Bid Data arrival),
                  // isHighlighted (yellow, the extension's own "paper-based printing" rule), and
                  // bidResult "Bid Won" (green, Submitted Bids only) are deliberately different
                  // colors so none of these ever look the same. Won takes priority over the
                  // other two - a won bid is the one state here worth standing out regardless
                  // of whatever got it into Submitted Bids in the first place.
                  className={`hover:bg-blue-50/40 transition-colors ${
                    b.bidResult === "Bid Won" ? "bg-emerald-50" : b.justPromoted ? "bg-blue-50" : b.isHighlighted ? "bg-yellow-50" : ""
                  } ${isExpiringSoon ? "border-l-4 border-l-rose-500" : ""}`}
                >
                  <td className="py-2 px-2">
                    <input type="checkbox" checked={selected.has(b.bidNo)} onChange={() => toggleSelectOne(b.bidNo)} />
                  </td>
                  <td className="py-2 px-2">
                    <button
                      onClick={() => onViewHistory(b.bidNo)}
                      title={holdingTag || b.tag}
                      className={`border text-[9px] font-black uppercase px-2 py-0.5 rounded-full whitespace-nowrap ${
                        holdingTag ? HOLDING_TAG_STYLES[holdingTag] : TAG_STYLES[b.tag]
                      }`}
                    >
                      {holdingTag ? HOLDING_TAG_SHORT_LABELS[holdingTag] : TAG_SHORT_LABELS[b.tag] || b.tag}
                    </button>
                  </td>
                  <td className="py-2 px-2 font-mono font-bold text-slate-700">
                    <div className="whitespace-nowrap flex items-center gap-1">
                      {b.bidNo}
                      <button
                        type="button"
                        onClick={() => copyBidNo(b.bidNo)}
                        title="Copy Bid No"
                        className="text-slate-400 hover:text-blue-600"
                      >
                        {copiedBidNo === b.bidNo ? <FiCheck size={11} className="text-emerald-600" /> : <FiCopy size={11} />}
                      </button>
                      <LinkedTaskButton prefill={{ title: `Bid ${b.bidNo}: `, category: "BID", links: { bidId: b._id, bidNo: b.bidNo } }} />
                      <a
                        href={`/dashboard/gem-bids/document-maker?bidId=${b._id}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        title="Open In Bid Rate"
                        className="text-slate-400 hover:text-blue-600"
                      >
                        <FiExternalLink size={11} />
                      </a>
                    </div>
                    {b.bidEndDateTime && (
                      <div className={`text-[10px] font-sans font-normal whitespace-nowrap ${isExpiringSoon ? "text-rose-600 font-bold" : "text-slate-400"}`}>
                        {b.bidEndDateTime}
                        {isExpiringSoon && (
                          <span className="ml-1 text-rose-600">
                            ⏰ {daysLeft! < 1 ? "today" : `${Math.ceil(daysLeft!)}d`}
                          </span>
                        )}
                      </div>
                    )}
                    {/* Any per-bid badge (not just "Updated") belongs here,
                        stacked under the Bid No, rather than inline beside
                        it - inline badges were widening this column and
                        misaligning the row whenever one showed up. */}
                    <DdBadge map={ddBadges} bidNo={b.bidNo} />
                    {b.hasPendingUpdate && (
                      <span className="inline-block mt-1 bg-purple-50 border border-purple-200 text-purple-700 text-[8px] font-black uppercase px-1.5 py-0.5 rounded-full whitespace-nowrap">
                        Updated
                      </span>
                    )}
                    {b.hasFieldConflict && (
                      <span
                        className="inline-block mt-1 ml-1 bg-rose-50 border border-rose-200 text-rose-700 text-[8px] font-black uppercase px-1.5 py-0.5 rounded-full whitespace-nowrap"
                        title={(b.fieldConflicts || [])
                          .map((c: any) => `${c.field}: you set "${c.yourValue}", GeM now shows "${c.gemValue}"`)
                          .join(" | ")}
                      >
                        Conflict
                      </span>
                    )}
                  </td>
                  {showSectionCol && (
                    <td className="py-2 px-2">
                      <span className="border border-slate-200 bg-slate-50 text-slate-600 text-[9px] font-black uppercase px-2 py-0.5 rounded-full whitespace-nowrap">
                        {SECTIONS.find((s) => s.key === b.currentSection)?.label || b.currentSection}
                      </span>
                    </td>
                  )}
                  {showBidStatusCol && (
                    <td className="py-2 px-2">
                      <input
                        key={b.bidStatus || ""}
                        defaultValue={b.bidStatus || ""}
                        disabled={busy}
                        onBlur={(e) => {
                          if (e.target.value !== (b.bidStatus || "")) quickUpdate(b.bidNo, "bidStatus", e.target.value);
                        }}
                        placeholder="—"
                        className="bg-slate-50 border border-slate-200 rounded px-1.5 py-1 text-[10px] w-32"
                      />
                    </td>
                  )}
                  {showBidResultCol && (
                    <td className="py-2 px-2">
                      <select
                        key={b.bidResult || ""}
                        defaultValue={b.bidResult || ""}
                        disabled={busy}
                        onChange={(e) => quickUpdate(b.bidNo, "bidResult", e.target.value)}
                        className="bg-slate-50 border border-slate-200 rounded px-1.5 py-1 text-[10px] w-28"
                      >
                        <option value="">—</option>
                        {BID_RESULT_OPTIONS.map((r) => (
                          <option key={r} value={r}>
                            {r}
                          </option>
                        ))}
                      </select>
                      {b.bidResult === "Bid Won" && (
                        <select
                          key={b.awardedPartyId || ""}
                          defaultValue={b.awardedPartyId || ""}
                          disabled={busy}
                          onChange={(e) => quickUpdate(b.bidNo, "awardedPartyId", e.target.value)}
                          title="Which party this bid was awarded to"
                          className="mt-1 bg-emerald-50 border border-emerald-300 text-emerald-800 rounded px-1.5 py-1 text-[10px] w-28"
                        >
                          <option value="">Awarded to...</option>
                          {(b.selectedPartyIds && b.selectedPartyIds.length > 0 ? companies.filter((c) => b.selectedPartyIds!.includes(c._id)) : companies).map((c) => (
                            <option key={c._id} value={c._id}>
                              {c.firmName}
                            </option>
                          ))}
                        </select>
                      )}
                    </td>
                  )}
                  {showPartyCol && (
                    <td className="py-2 px-2">
                      <PartySelect
                        companies={companies}
                        selectedIds={b.selectedPartyIds || (b.selectedPartyId ? [b.selectedPartyId] : [])}
                        disabled={busy}
                        onChange={(ids) => quickUpdate(b.bidNo, "selectedPartyIds", ids)}
                      />
                      {b.lastModifiedBy && <span className="block text-[9px] text-slate-400 mt-0.5">by {b.lastModifiedBy}</span>}
                    </td>
                  )}
                  {otherColumns.map((col) => {
                    // Renders one of the three merged (stacked) cells - see
                    // STACKED_GROUPS/MERGED_COLUMN_LABELS above for why these keys.
                    const group = STACKED_GROUPS[col.key];
                    if (group) {
                      const matchedInstitute = col.key === "address" ? matchedInstituteByBidNo.get(b.bidNo) : undefined;
                      return (
                        <td key={col.key} className={`py-2 px-2 ${STACKED_CELL_MAX_WIDTH[col.key] || "max-w-[220px]"}`}>
                          {matchedInstitute && (
                            <div
                              className="text-emerald-700 font-black text-[10px] truncate"
                              title={`Matched via this institute's GeM Location (for auto-match) in Sellers`}
                            >
                              {matchedInstitute}
                            </div>
                          )}
                          {group.map((fieldKey, i) => {
                            // Bid Link isn't in the list payload any more: the link is
                            // fetched only when it's clicked (hasBidLink just says one exists).
                            if (fieldKey === "bidLink") {
                              return (
                                <div key={fieldKey}>
                                  {b.hasBidLink || b.bidLink ? (
                                    <button type="button" onClick={() => openBidLink(b)} className="text-blue-600 underline">
                                      Link
                                    </button>
                                  ) : (
                                    <span className="text-slate-400">—</span>
                                  )}
                                </div>
                              );
                            }
                            if (LINK_COLUMNS.has(fieldKey)) {
                              const prefix = STACKED_LINK_PREFIX[fieldKey];
                              return (
                                <div key={fieldKey} className={i === 0 ? "" : "text-[10px]"}>
                                  {b[fieldKey] ? (
                                    <a href={b[fieldKey]} target="_blank" rel="noreferrer" className="text-blue-600 underline">
                                      {prefix ? `${prefix}: Link` : "Link"}
                                    </a>
                                  ) : prefix ? null : (
                                    <span className="text-slate-400">—</span>
                                  )}
                                </div>
                              );
                            }
                            const fmt = CELL_DISPLAY_FORMATTERS[fieldKey];
                            const val = (fmt ? fmt(b[fieldKey]) : b[fieldKey]) || "—";
                            return (
                              <div
                                key={fieldKey}
                                className={`truncate ${i === 0 ? "" : "text-[10px]"} ${
                                  changedSet.has(fieldKey) ? "text-blue-700 font-bold" : i === 0 ? "text-slate-600" : "text-slate-400"
                                }`}
                                title={String(b[fieldKey] || "")}
                              >
                                {val}
                              </div>
                            );
                          })}
                        </td>
                      );
                    }
                    // Items column: stacks a Pending/Filled rate count under the item
                    // list itself, once boqRates has ever been saved for this bid (see
                    // /api/gem-bids/boq/save - that's the one place the full per-item
                    // rate list, filled or not, lives) - shown here rather than next to
                    // the BOQ Rates link since it's the column with room, and the one
                    // place every section (not just Bids to Fill/Submitted, which alone
                    // have a Party column) can see it.
                    if (col.key === "items") {
                      // slim list carries counts (boqTotal/boqFilled), not the rates themselves
                      const boqRatesArr: any[] = Array.isArray(b.boqRates) ? b.boqRates : [];
                      const totalRates = typeof b.boqTotal === "number" ? b.boqTotal : boqRatesArr.length;
                      const filledRates =
                        typeof b.boqFilled === "number" ? b.boqFilled : boqRatesArr.filter((r) => (parseFloat(r?.rate) || 0) > 0).length;
                      const pendingRates = totalRates - filledRates;
                      return (
                        <td key={col.key} className="py-2 px-2 max-w-[200px]">
                          <div
                            className={`truncate ${changedSet.has(col.key) ? "text-blue-700 font-bold" : "text-slate-600"}`}
                            title={String(b[col.key] || "")}
                          >
                            {(CELL_DISPLAY_FORMATTERS[col.key] ? CELL_DISPLAY_FORMATTERS[col.key](b[col.key]) : b[col.key]) || "—"}
                          </div>
                          {totalRates > 0 && (
                            <div className="mt-0.5 whitespace-nowrap text-[9px] font-bold">
                              <span className={pendingRates > 0 ? "text-amber-600" : "text-slate-300"}>{pendingRates} Pending</span>
                              <span className="text-slate-300 mx-1">/</span>
                              <span className={filledRates > 0 ? "text-emerald-600" : "text-slate-300"}>{filledRates} Filled</span>
                            </div>
                          )}
                        </td>
                      );
                    }
                    return (
                      <td
                        key={col.key}
                        // Blue text = this specific field changed on the most recent sync
                        // (existing bid, stayed in place) - visually distinct from the blue
                        // row background above, which only ever means "just promoted".
                        className={`py-2 px-2 max-w-[200px] truncate ${changedSet.has(col.key) ? "text-blue-700 font-bold" : "text-slate-600"}`}
                        title={String(b[col.key] || "")}
                      >
                        {LINK_COLUMNS.has(col.key) ? (
                          b[col.key] ? (
                            <a href={b[col.key]} target="_blank" rel="noreferrer" className="text-blue-600 underline">
                              Link
                            </a>
                          ) : (
                            "—"
                          )
                        ) : (
                          (CELL_DISPLAY_FORMATTERS[col.key] ? CELL_DISPLAY_FORMATTERS[col.key](b[col.key]) : b[col.key]) || "—"
                        )}
                      </td>
                    );
                  })}
                  <td className="py-2 px-2">
                    <div className="flex items-center gap-1">
                      {EDITABLE_SECTIONS.has(effectiveSectionFor(b)) && (
                        <button
                          disabled={busy}
                          onClick={() => openEdit(b)}
                          title="Edit Bid"
                          className="p-1.5 rounded-lg bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-200 transition-colors disabled:opacity-40"
                        >
                          <FiEdit2 size={12} />
                        </button>
                      )}
                      {effectiveSectionFor(b) !== "fetched_bid_data" && (
                        <button
                          disabled={busy}
                          onClick={() => sendBack([b.bidNo])}
                          title="Send Back"
                          className="p-1.5 rounded-lg bg-amber-50 hover:bg-amber-100 text-amber-700 border border-amber-200 transition-colors disabled:opacity-40"
                        >
                          <FiCornerUpLeft size={12} />
                        </button>
                      )}
                      <button
                        disabled={busy}
                        onClick={() => deleteBids([b.bidNo])}
                        title="Delete"
                        className="p-1.5 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 transition-colors disabled:opacity-40"
                      >
                        <FiTrash2 size={12} />
                      </button>
                    </div>
                  </td>
                </tr>
                );
              })
            )}
          </tbody>
        </table>
        </div>
      </div>

      {filtered.length > displayLimit && (
        <div className="p-3 text-center border-t border-slate-100 rounded-b-2xl flex items-center justify-center gap-4">
          <button onClick={() => setDisplayLimit((l) => l + 50)} className="text-[11px] font-black uppercase text-blue-600 hover:text-blue-800">
            Load More ({filtered.length - displayLimit} remaining)
          </button>
          <button onClick={() => setDisplayLimit(filtered.length)} className="text-[11px] font-black uppercase text-slate-500 hover:text-slate-800">
            Load All Bids
          </button>
        </div>
      )}

      {editingBid && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm">
          <div className="bg-white border border-slate-200 rounded-2xl w-full max-w-2xl max-h-[85vh] overflow-hidden shadow-2xl flex flex-col">
            <div className="p-5 border-b border-slate-100 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-black uppercase tracking-wider text-slate-900">Edit Bid — {editingBid.bidNo}</h3>
                <p className="text-[10px] text-slate-400 mt-0.5">
                  Bid No, Bid Link, Start Date, Bid End Date/Time, Items, QTY, Consignee City, Evaluation, and Bid To
                  RA/RA aren&apos;t editable here.
                </p>
              </div>
              <button onClick={() => setEditingBid(null)} className="p-2 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors">
                <FiX size={18} />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-5 grid grid-cols-1 sm:grid-cols-2 gap-3">
              {BID_COLUMNS.filter((c) => EDITABLE_FIELD_KEYS.includes(c.key)).map((col) =>
                col.key === "documentRequiredFromSeller" ? (
                  <div key={col.key} className="sm:col-span-2">
                    <label className="text-[10px] font-black uppercase text-slate-400 tracking-wider block mb-1">
                      Document required from seller
                    </label>
                    <div className="border border-slate-200 rounded-lg p-2.5">
                      <div className="max-h-32 overflow-y-auto flex flex-wrap gap-1.5 mb-2">
                        {documentTypes.length === 0 ? (
                          <span className="text-[11px] text-slate-400">No document types saved yet — add one below.</span>
                        ) : (
                          documentTypes.map((type) => (
                            <label
                              key={type}
                              className={`flex items-center gap-1.5 text-[11px] font-bold px-2 py-1 rounded-full border cursor-pointer ${
                                selectedDocTypes.has(type)
                                  ? "bg-blue-50 border-blue-300 text-blue-700"
                                  : "bg-slate-50 border-slate-200 text-slate-600"
                              }`}
                            >
                              <input
                                type="checkbox"
                                className="hidden"
                                checked={selectedDocTypes.has(type)}
                                onChange={() => toggleDocType(type)}
                              />
                              {type}
                            </label>
                          ))
                        )}
                      </div>
                      <div className="flex gap-1.5">
                        <input
                          value={newDocTypeInput}
                          onChange={(e) => setNewDocTypeInput(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              e.preventDefault();
                              addDocType();
                            }
                          }}
                          placeholder="Add a new document type…"
                          className="flex-1 border border-slate-200 rounded-lg px-2.5 py-1.5 text-[11px] focus:outline-none focus:ring-2 focus:ring-blue-500"
                        />
                        <button
                          type="button"
                          onClick={addDocType}
                          className="px-3 py-1.5 rounded-lg text-[10px] font-black uppercase tracking-wide bg-slate-200 hover:bg-slate-300 text-slate-700 transition-colors"
                        >
                          Add
                        </button>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div key={col.key}>
                    <label className="text-[10px] font-black uppercase text-slate-400 tracking-wider block mb-1">{col.header}</label>
                    <input
                      value={editValues[col.key] ?? ""}
                      onChange={(e) => setEditValues((v) => ({ ...v, [col.key]: e.target.value }))}
                      className="w-full border border-slate-200 rounded-lg px-3 py-2 text-[12px] focus:outline-none focus:ring-2 focus:ring-blue-500"
                    />
                  </div>
                )
              )}
            </div>
            <div className="p-5 border-t border-slate-100 flex justify-end gap-2">
              <button
                onClick={() => setEditingBid(null)}
                className="px-4 py-2 rounded-lg text-[11px] font-black uppercase tracking-wide bg-slate-100 hover:bg-slate-200 text-slate-700 transition-colors"
              >
                Cancel
              </button>
              <button
                onClick={saveEdit}
                disabled={editSaving}
                className="px-4 py-2 rounded-lg text-[11px] font-black uppercase tracking-wide bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white transition-colors"
              >
                Save
              </button>
            </div>
          </div>
        </div>
      )}

      {boqBidId && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm">
          <div className="bg-white border border-slate-200 rounded-2xl w-full max-w-[95vw] lg:max-w-6xl max-h-[90vh] overflow-y-auto shadow-2xl">
            <div className="p-5 border-b border-slate-100 flex items-center justify-between sticky top-0 bg-white z-10">
              <h3 className="text-sm font-black uppercase tracking-wider text-slate-900">BOQ Rates — {boqBidNo}</h3>
              <button onClick={() => setBoqBidId(null)} className="text-slate-400 hover:text-slate-700">
                <FiX size={16} />
              </button>
            </div>
            <div className="p-5 flex flex-col gap-3">
              {loadingBoq ? (
                <div className="flex justify-center items-center py-12">
                  <div className="animate-spin rounded-full h-6 w-6 border-t-2 border-amber-500"></div>
                </div>
              ) : boqItems.length === 0 ? (
                <p className="text-xs text-slate-400 text-center py-8">No items found in this BOQ.</p>
              ) : (
                // No overflow-x-auto here (used to clip the Market L1
                // hover table at its right edge, since an absolutely
                // positioned popup can't escape a scroll-clipped ancestor
                // regardless of z-index) - the modal is wide enough now
                // that these 6 columns don't need horizontal scrolling of
                // their own.
                <div>
                  <table className="w-full text-xs">
                    <thead className="bg-slate-50 text-slate-500 uppercase text-[10px] font-black">
                      <tr>
                        <th className="py-2 px-2 text-left">#</th>
                        <th className="py-2 px-2 text-left">Item Title</th>
                        <th className="py-2 px-2 text-left">Qty</th>
                        <th className="py-2 px-2 text-left">Unit</th>
                        <th className="py-2 px-2 text-left">Delivery</th>
                        <th className="py-2 px-2 text-left w-36">Rate</th>
                        <th className="py-2 px-2 text-right">Total</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {boqItems.map((it) => {
                        const qty = parseFloat(it.quantity) || 0;
                        const rate = parseFloat(it.rate) || 0;
                        const total = qty * rate;
                        return (
                          <tr key={it.itemNumber}>
                            <td className="py-2 px-2 text-slate-500">{it.itemNumber}</td>
                            <td className="py-2 px-2 font-bold text-slate-700 max-w-[260px]" title={it.itemDescription}>
                              {it.itemTitle}
                            </td>
                            <td className="py-2 px-2 text-slate-500 whitespace-nowrap">{it.quantity}</td>
                            <td className="py-2 px-2 text-slate-500 whitespace-nowrap">{it.unit}</td>
                            <td className="py-2 px-2 text-slate-500 whitespace-nowrap">{it.deliveryPeriod}d</td>
                            <td className="py-2 px-2">
                              {/* Blue = the actual decision - everything
                                  above/below it (green Purchased, orange
                                  Use, purple Market L1) is reference context
                                  you weigh before typing the number that
                                  actually counts. */}
                              <input
                                value={it.rate}
                                onChange={(e) => updateBoqRate(it.itemNumber, e.target.value)}
                                placeholder={it.suggestedRate ? `Suggested: ${it.suggestedRate}` : "Final Rate"}
                                className="w-full border-2 border-blue-300 bg-blue-50/40 rounded px-2 py-1 text-[11px] font-bold text-blue-900 focus:outline-none focus:ring-2 focus:ring-blue-400"
                              />
                              {renderPurchaseRateSuggestion(it)}
                              {it.suggestedRate && (
                                <button
                                  type="button"
                                  onClick={() => updateBoqRate(it.itemNumber, it.suggestedRate)}
                                  className="text-[9px] text-amber-700 underline mt-0.5 block"
                                  title={it.suggestedFromBidNo ? `From ${it.suggestedFromBidNo}` : undefined}
                                >
                                  Use {it.suggestedRate}
                                </button>
                              )}
                              {renderMarketRateSuggestion(it)}
                            </td>
                            <td className="py-2 px-2 text-right font-bold text-slate-700 whitespace-nowrap">
                              {total ? total.toLocaleString("en-IN", { maximumFractionDigits: 2 }) : "—"}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                    <tfoot>
                      <tr className="border-t-2 border-slate-800">
                        <td colSpan={6} className="py-2 px-2 text-right font-black uppercase text-[10px] text-slate-700">
                          Grand Total
                        </td>
                        <td className="py-2 px-2 text-right font-black text-slate-900 whitespace-nowrap">
                          {boqGrandTotal.toLocaleString("en-IN", { maximumFractionDigits: 2 })}
                        </td>
                      </tr>
                    </tfoot>
                  </table>
                </div>
              )}
            </div>
            <div className="p-5 border-t border-slate-100 flex flex-wrap items-center gap-2 justify-end sticky bottom-0 bg-white">
              {boqExportUrl && (
                <a href={boqExportUrl} target="_blank" rel="noreferrer" className="text-[11px] text-emerald-700 underline font-bold mr-auto">
                  Download ready
                </a>
              )}
              <button
                onClick={exportBoq}
                disabled={boqItems.length === 0}
                className="px-4 py-2 rounded-lg text-[11px] font-black uppercase tracking-wide bg-slate-100 hover:bg-slate-200 disabled:opacity-40 text-slate-700 transition-colors"
              >
                Download Filled BOQ
              </button>
              <button
                onClick={downloadOfferPriceItems}
                disabled={boqItems.length === 0 || downloadingOfferItems}
                title="GeM's own 3-column upload format (Item / Quantity Required / Unit Price), ready to paste straight into the real GeM rate-filling page"
                className="px-4 py-2 rounded-lg text-[11px] font-black uppercase tracking-wide bg-slate-100 hover:bg-slate-200 disabled:opacity-40 text-slate-700 transition-colors"
              >
                {downloadingOfferItems ? "Building..." : "Download Filled BOQ Rate Sheet"}
              </button>
              <button
                onClick={saveBoqRates}
                disabled={savingBoq || boqItems.length === 0}
                className="px-4 py-2 rounded-lg text-[11px] font-black uppercase tracking-wide bg-amber-600 hover:bg-amber-700 disabled:opacity-60 text-white transition-colors"
              >
                {savingBoq ? "Saving..." : "Save Rates"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// Searchable multi-select for the Party column (Bids to Fill): a trigger
// button showing how many are picked, selected parties as removable chips
// below it, and a dropdown panel with a search box on top over the
// checkbox list - a plain <select multiple> (ctrl/cmd-click to multi-pick)
// worked but wasn't discoverable/searchable enough for a firm list that
// can run long, and had no obvious way to remove one selection at a time.
function PartySelect({
  companies,
  selectedIds,
  disabled,
  onChange,
}: {
  companies: Company[];
  selectedIds: string[];
  disabled: boolean;
  onChange: (ids: string[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onClickOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onClickOutside);
    return () => document.removeEventListener("mousedown", onClickOutside);
  }, [open]);

  const selected = companies.filter((c) => selectedIds.includes(c._id));
  const query = search.trim().toLowerCase();
  const filtered = query
    ? companies.filter((c) => c.firmName.toLowerCase().includes(query) || (c.firmCode || "").toLowerCase().includes(query))
    : companies;

  const toggle = (id: string) => {
    onChange(selectedIds.includes(id) ? selectedIds.filter((x) => x !== id) : [...selectedIds, id]);
  };
  const remove = (id: string) => onChange(selectedIds.filter((x) => x !== id));

  return (
    <div className="relative" ref={containerRef}>
      <button
        type="button"
        disabled={disabled}
        onClick={() => setOpen((v) => !v)}
        className="bg-slate-50 border border-slate-200 rounded px-1.5 py-1 text-[10px] font-bold min-w-[110px] max-w-[150px] text-left disabled:opacity-40 truncate"
      >
        {selected.length === 0 ? <span className="text-slate-400">Select party...</span> : `${selected.length} selected`}
      </button>
      {selected.length > 0 && (
        <div className="flex flex-wrap gap-1 mt-1 max-w-[150px]">
          {selected.map((c) => (
            <span
              key={c._id}
              className="flex items-center gap-0.5 bg-blue-50 border border-blue-200 text-blue-700 rounded-full pl-1.5 pr-0.5 py-0.5 text-[9px] font-bold max-w-full"
            >
              <span className="truncate" title={c.firmName}>{c.firmCode || c.firmName}</span>
              <button
                type="button"
                disabled={disabled}
                onClick={() => remove(c._id)}
                className="hover:bg-blue-200 rounded-full p-0.5 shrink-0"
                aria-label={`Remove ${c.firmName}`}
              >
                <FiX size={9} />
              </button>
            </span>
          ))}
        </div>
      )}
      {open && (
        <div className="absolute z-40 top-full left-0 mt-1 w-56 bg-white border border-slate-200 rounded-lg shadow-lg p-2">
          <input
            autoFocus
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search party..."
            className="w-full border border-slate-200 rounded px-2 py-1 text-[11px] mb-1.5 focus:outline-none focus:ring-1 focus:ring-blue-400"
          />
          <div className="max-h-40 overflow-y-auto flex flex-col gap-0.5">
            {filtered.length === 0 ? (
              <span className="text-[10px] text-slate-400 px-1 py-1">No match</span>
            ) : (
              filtered.map((c) => (
                <label
                  key={c._id}
                  className="flex items-center gap-1.5 text-[11px] text-slate-700 px-1 py-1 hover:bg-slate-50 rounded cursor-pointer"
                >
                  <input type="checkbox" checked={selectedIds.includes(c._id)} onChange={() => toggle(c._id)} />
                  {c.firmName}
                  {c.firmCode ? ` (${c.firmCode})` : ""}
                </label>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}
