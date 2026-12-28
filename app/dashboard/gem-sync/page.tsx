"use client";
import * as XLSX from "xlsx";
import XLSXStyle from "xlsx-js-style";
import Link from "next/link";
import { useState, useEffect, useMemo, useRef } from "react";
import { createPortal } from "react-dom";
import {
  FiUploadCloud,
  FiDownload,
  FiRefreshCw,
  FiPlus,
  FiSearch,
  FiEdit,
  FiClock,
  FiCheckCircle,
  FiAlertTriangle,
  FiExternalLink,
  FiArrowLeft,
  FiTrash2,
  FiDatabase,
  FiList,
  FiLink,
  FiCopy,
  FiInfo,
  FiChevronDown,
  FiChevronUp,
  FiCheck,
  FiX,
  FiUser,
  FiSlash,
  FiArrowUp,
  FiArrowDown,
  FiArrowRight,
  FiRotateCcw,
  FiEye,
  FiShoppingCart,
  FiFilter,
  FiMoreVertical
} from "react-icons/fi";
import BlockGuard from "@/components/BlockGuard";
import LinkedTaskButton from "@/components/LinkedTaskButton";
import AddItemModal from "@/components/AddItemModal";
import BuildSheetModal from "@/components/gemSync/BuildSheetModal";
import { triggerGemCatalogueUpdate, triggerGemCataloguePublish, triggerGemBulkCatalogueUpdate } from "@/lib/triggerGemSubmit";
import { revealGemCred } from "@/lib/gemCredClient";
import { formatDate as formatDMY, formatDateTime } from "@/lib/formatDate";

// Types definition
interface Buyer {
  id: string;
  name: string;
  createdAt: string;
}

interface SavedSheet {
  id: string;
  fileName: string;
  // The Sheet Library list payload no longer carries these two heavy fields —
  // they're fetched on demand via GET /api/gem-sync?sheetContent={id} (see
  // fetchSheetContent) once a sheet is actually opened. totalRows/completedRows
  // are the derived counts the list view uses instead.
  uploadedRows?: UploadedRow[];
  originalExcelData?: any[];
  totalRows?: number;
  completedRows?: number;
  // Rows currently flagged (not resolved) Link Issue - see linkIssueStatus.
  linkIssueCount?: number;
  selectedBuyerId: string;
  isCompleted?: boolean;
  lastEditedBy?: string;
  uploadedBy?: string;
  uploadedAt?: string;
  updatedAt: string;
}

interface FirmItemListing {
  id: string;
  firmCode: string;
  itemId: string;
  itemName: string;
  gemLink: string;
  rate: number;
  availGemStock?: number;
  minQty: number;
  status: "Synced" | "Pending";
  buyerId: string;
  date: string;
  // Only set on listings created via "Add to Master List" on the GeM
  // Catalogue page - GeM's own product id, needed by the Sync Checklist's
  // "Sync to GeM" button to find the right product on GeM's side.
  gemCatalogueId?: string;
  // Sheet context the listing was created from. None of it is needed to sync
  // anything - it is carried purely so the Stock Update checklist can show the
  // same Spec / Remark / Req / Sheet line the New Upload Link one does, since
  // that detail otherwise only exists on the sheet row it came off.
  spec?: string;
  remark?: string;
  requiredQty?: number;
  unit?: string;
  sheetName?: string;
  sheetId?: string;
  // True once this listing has been CONFIRMED live on GeM at least once
  // (status flipped to "Synced" at least once, manually or via the
  // extension). firmCode/rate/availGemStock/minQty above always hold the
  // last CONFIRMED-synced values - the Master List tab and Excel quoting
  // only ever read those, and only for listings where this is true. A
  // listing whose very first Update Stock/Push to Stock hasn't been synced
  // yet has nothing confirmed to show.
  everSynced?: boolean;
  // A revision proposed via Update Stock/Push to Stock/Revise Rate that
  // hasn't been confirmed live on GeM yet. The confirmed fields above stay
  // untouched while this sits staged - "Sync to GeM" pushes THESE values to
  // GeM, and confirming the sync (Sync Checklist tick, or the extension's
  // own confirmation) promotes them into the confirmed fields and clears
  // this. Cancelling a pending revision (see handleDeleteListing) discards
  // just this, leaving the confirmed fields exactly as they were.
  pendingRevision?: {
    firmCode: string;
    rate: number;
    availGemStock: number;
    minQty: number;
  };
  // Set by the extension when a Bulk Sync run gives up on this specific item
  // (captcha kept coming back wrong, a field wasn't found) - status stays
  // "Pending" (it still needs a real sync), this is just why the last
  // attempt didn't go through. Cleared automatically the next time this
  // listing syncs successfully (see promoteListingSetClause in
  // app/api/gem-sync/route.ts).
  lastSyncError?: string | null;
  lastSyncErrorAt?: string | null;
  // Manually marked dead on the live GeM portal (link 404s, delisted, etc) -
  // nothing here can be verified automatically, so this is a human call.
  // Once set, this listing is excluded from Quick Fill/Suggested chips
  // everywhere so it can't get picked for a new item by mistake, and shows
  // a "Delisted" badge on the Master List/GeM Catalogue.
  delisted?: boolean;
  delistedBy?: string;
  delistedAt?: string;
}

interface RateHistory {
  id: string;
  listingId: string;
  itemName: string;
  buyerId: string;
  buyerName: string;
  oldRate: number;
  newRate: number;
  oldMinQty: number;
  newMinQty: number;
  reason: string;
  timestamp: string;
}

// "New Upload Link" checklist portion (Sync Checklist tab) - items pushed
// here via the Requirement Mapping Console's "Add New Link" button, for a
// firm that has no existing GeM listing for this item at all yet. Kept
// separate from FirmItemListing/gem_listings (the "Stock Update" checklist
// portion) since a brand-new item may not have a rate/inventory mapping yet.
interface NewLinkChecklistEntry {
  id: string;
  firmCode: string;
  itemName: string;
  spec?: string;
  remark?: string;
  requiredQty: number;
  unit?: string;
  rate?: number;
  mappedItemId?: string;
  // Carried straight over from the uploaded sheet's row (the GeM product
  // someone searched out of the marketplace for this item), along with the
  // two stock fields the Master List needs. "Push to Stock" below builds a
  // real FirmItemListing out of these once the listing has actually been
  // uploaded under this firm - the point at which the entry stops being a
  // to-do and becomes a live listing.
  gemLink?: string;
  minQty?: number;
  availGemStock?: number;
  pushedListingId?: string;
  // Which uploaded sheet the row came off, so the checklist says where the
  // requirement originated without having to go hunting through the library.
  sheetName?: string;
  sheetId?: string;
  buyerId: string;
  status: "Pending" | "Synced";
  date: string;
}

interface UploadedRow {
  index: number;
  originalName: string;
  qty: number;
  rate: number;
  mappedItemId: string;
  firmCode: string;
  gemLink: string;
  availGemStock: number;
  minQty: number;
  isCompleted?: boolean;
  completedBy?: string;
  completedAt?: string;
  // The exact Stock Update (gem_listings) or New Upload Link
  // (gem_new_link_checklist) entry id this row was linked to by OK Link/
  // Update Stock/New Link - stamped once, at the moment of that action.
  // "Is the link broken?" is decided by checking whether THIS specific id
  // still exists, not by re-deriving a match from the row's current
  // firmCode/mappedItemId/gemLink - a live edit to those fields (picking a
  // different Firm, say) used to make the row look "broken" (no current
  // match) even though nothing was actually deleted. Only a genuine
  // deletion of the linked entry now shows the redo marker.
  linkedListingId?: string;
  linkedNewLinkEntryId?: string;
  // No GeM listing exists for this item at all (client wants it, but it can't
  // be found on GeM) - pulls the row out of Uncompleted into its own tab
  // instead of leaving it stuck there forever with nothing actionable.
  notAvailable?: boolean;
  notAvailableBy?: string;
  notAvailableAt?: string;
  // Has this row's GeM link already been added to cart on the actual GeM
  // portal? Tracked here (not derived from anything) so it survives a save/
  // reload the same way isCompleted/notAvailable do - toggled from the Excel
  // Preview popup's checkbox column.
  addedToCart?: boolean;
  // Who/when it was ticked - cleared on untick, so these only ever reflect
  // the current tick, not a history of past toggles. Shown in the Excel
  // export's Cart column so a buyer-facing query like "kab cart kiya tha"
  // can be answered straight from the sheet.
  addedToCartBy?: string;
  addedToCartAt?: string;
  // Manual flag - link looks fine but doesn't actually work (buyer's cart
  // add fails, rate isn't L1, etc). Nothing here can be verified against
  // live GeM automatically, so this just marks the row for a human to
  // re-check the link. Cycles flagged -> resolved -> flagged again if the
  // same link breaks a second time; undefined means never flagged.
  linkIssueStatus?: "flagged" | "resolved";
  linkIssueBy?: string;
  linkIssueAt?: string;
  linkIssueResolvedBy?: string;
  linkIssueResolvedAt?: string;
  linkIssueComment?: string;
  // Variant Group: several sheet rows that are the same product in different
  // sizes/variants, all quoted against ONE GeM listing. The colour is stored
  // rather than derived from group order so deleting one group never
  // re-colours the others.
  variantGroupId?: string;
  variantGroupColor?: string;
  // Free-text note typed against this row - goes out as its own Comment
  // column in the downloaded Excel. Row-local on purpose: it is a remark
  // about this exact line, so it never spreads across a variant group.
  comment?: string;
  // findSmartMatch's guess for this row at upload time, kept separate from
  // mappedItemId - it used to be applied straight into mappedItemId
  // automatically, which silently committed a possibly-wrong match with no
  // visible confirmation step. Now surfaced as a "Suggested" chip instead;
  // the row stays unmatched until this is explicitly clicked.
  suggestedItemId?: string;
}

// Variant Group colours. The same hex drives the on-screen tint and the
// downloaded Excel's item-name fill, so what the sheet looks like on screen is
// what lands in the file. Deliberately light - these sit behind black text and
// are printed by the client.
//
// Kept only as the fallback for legacy rows already saved with one of these
// 8 named keys (old sheets) - new groups no longer pick from this fixed list
// at all (see generateGroupColor below), since 8 colours ran out on sheets
// with more than 8 variant groups, at which point two unrelated groups
// necessarily got the exact same colour with no way to tell them apart.
const VARIANT_GROUP_PALETTE = [
  { key: "yellow", ui: "#FFF2CC", excel: "FFF2CC" },
  { key: "blue", ui: "#DDEBF7", excel: "DDEBF7" },
  { key: "green", ui: "#E2EFDA", excel: "E2EFDA" },
  { key: "orange", ui: "#FCE4D6", excel: "FCE4D6" },
  { key: "purple", ui: "#E4DFEC", excel: "E4DFEC" },
  { key: "pink", ui: "#FCE4EC", excel: "FCE4EC" },
  { key: "teal", ui: "#D9F2F0", excel: "D9F2F0" },
  { key: "grey", ui: "#EDEDED", excel: "EDEDED" },
];
// A row's variantGroupColor is either one of the 8 legacy names above, or
// (since generateGroupColor) a raw "RRGGBB" hex - resolved to the same
// {ui, excel} shape either way so every caller stays unchanged.
const variantColor = (key?: string) => {
  if (!key) return { ui: `#${VARIANT_GROUP_PALETTE[0].excel}`, excel: VARIANT_GROUP_PALETTE[0].excel };
  const named = VARIANT_GROUP_PALETTE.find(c => c.key === key);
  if (named) return { ui: named.ui, excel: named.excel };
  const hex = key.replace("#", "").toUpperCase();
  return { ui: `#${hex}`, excel: hex };
};

// Generates a light, printable "RRGGBB" hex for the Nth variant group -
// golden-angle hue rotation spreads colours evenly around the wheel and
// never visibly clusters/repeats even across dozens of groups on one sheet,
// unlike picking from a small fixed list. Fixed saturation/lightness keeps
// every generated colour pale enough to sit behind black text, matching the
// legacy palette's own look.
function generateGroupColor(index: number): string {
  const GOLDEN_ANGLE = 137.508;
  const hue = ((index * GOLDEN_ANGLE) % 360 + 360) % 360;
  const s = 0.55, l = 0.87;
  const k = (n: number) => (n + hue / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  const toHex = (x: number) => Math.round(255 * x).toString(16).padStart(2, "0").toUpperCase();
  return `${toHex(f(0))}${toHex(f(8))}${toHex(f(4))}`;
}

// Master Rate Sheet: one row per stock item, carrying up to 4 rate "types" so
// a rate only has to be typed once instead of re-typed on every sheet that
// item shows up on. Whichever type gets picked while a sheet is open fills
// every matched row's Rate column from here in one go.
type RateType = "A" | "B" | "C" | "D";
interface MasterRateEntry {
  itemId: string;
  rateA?: number;
  rateB?: number;
  rateC?: number;
  rateD?: number;
}

export default function GeMSyncPage() {
  // Database state (fetched from real API)
  const [companies, setCompanies] = useState<any[]>([]);
  const [stockItems, setStockItems] = useState<any[]>([]);
  const [isAddItemModalOpen, setIsAddItemModalOpen] = useState(false);
  const [sellers, setSellers] = useState<any[]>([]);

  // Local state (persisted in localStorage)
  const [buyers, setBuyers] = useState<Buyer[]>([]);
  const [listings, setListings] = useState<FirmItemListing[]>([]);
  const [rateHistory, setRateHistory] = useState<RateHistory[]>([]);
  const [customItems, setCustomItems] = useState<any[]>([]);
  const [newLinkChecklist, setNewLinkChecklist] = useState<NewLinkChecklistEntry[]>([]);
  const [masterRates, setMasterRates] = useState<MasterRateEntry[]>([]);

  // Page active tabs/modes
  const [activeTab, setActiveTab] = useState<"upload" | "checklist" | "sheets" | "master">("upload");
  // Sync Checklist has two portions: "Stock Update" (the original per-firm
  // Pending-listings view, unchanged) and "New Upload Link" (brand-new items
  // with no GeM listing yet, from the "Add New Link" row action below).
  const [checklistSubTab, setChecklistSubTab] = useState<"stock" | "newLink">("stock");
  const [showAllSyncedNewLink, setShowAllSyncedNewLink] = useState<boolean>(false);
  // New Upload Link rows' Revise dialog - same four fields the Stock Update
  // revision dialog edits, minus the negotiation reason (nothing to log a
  // rate history against until the entry becomes a real listing).
  const [newLinkRevisionEntry, setNewLinkRevisionEntry] = useState<NewLinkChecklistEntry | null>(null);
  const [newLinkRateValue, setNewLinkRateValue] = useState<string>("");
  const [newLinkMinQtyValue, setNewLinkMinQtyValue] = useState<string>("");
  const [newLinkStockValue, setNewLinkStockValue] = useState<string>("");
  const [newLinkGemLinkValue, setNewLinkGemLinkValue] = useState<string>("");
  const [showAllSynced, setShowAllSynced] = useState<boolean>(false);
  const [gemCredentials, setGemCredentials] = useState<{ firmCode: string; gemUserId: string; hasPassword: boolean; gemMailId: string }[]>([]);
  const [syncingListingId, setSyncingListingId] = useState<string | null>(null);
  const [bulkSyncingFirmCode, setBulkSyncingFirmCode] = useState<string | null>(null);
  const [publishingEntryId, setPublishingEntryId] = useState<string | null>(null);
  // Set once a Sync-to-GeM or Publish-to-GeM automation is handed to the
  // extension. Both flows end by writing to Mongo straight from the GeM tab
  // (mark_listing_synced / mark_new_link_published), with no way to push that
  // into this already-open tab's React state - refetching when the user
  // comes back to this tab is what makes the checklist row's tick show up
  // without a manual reload.
  const awaitingGemSyncRef = useRef(false);

  // Excel Upload states
  const [sheets, setSheets] = useState<SavedSheet[]>([]);
  // Stripped (originalName + mappedItemId only) mapping history across every
  // past sheet — powers "Quick Fill from Master List" without needing every
  // sheet's full uploadedRows in memory (those now live in R2, fetched only
  // for the sheet actually being edited).
  const [rowMappings, setRowMappings] = useState<{ sheetId: string; mappings: { originalName: string; mappedItemId: string }[] }[]>([]);
  const [activeSheetId, setActiveSheetId] = useState<string>("");

  const [selectedBuyerId, setSelectedBuyerId] = useState<string>("");
  const [newBuyerName, setNewBuyerName] = useState<string>("");
  const [uploadedRows, setUploadedRows] = useState<UploadedRow[]>([]);
  const [originalExcelData, setOriginalExcelData] = useState<any[]>([]);
  const [fileName, setFileName] = useState<string>("");
  const [mappingStatusFilter, setMappingStatusFilter] = useState<"uncompleted" | "completed" | "not_available" | "all">("uncompleted");

  // "Build Sheet From Scratch" - lets a sheet be created by picking items
  // straight from the Inventory/Master List instead of uploading a client
  // Excel file. Feeds the same uploadedRows/originalExcelData state as
  // handleExcelUpload does, so the existing Requirement Mapping Console and
  // Download Filled Excel both work unmodified either way. Its own inputs
  // (name/search/selected items) live inside BuildSheetModal itself, not
  // here - this page re-renders on every state change, and that includes a
  // Requirement Mapping Console table that can run 200+ rows, so keeping
  // that state local to the modal keeps typing in it from re-rendering all of this.
  const [showBuildSheetModal, setShowBuildSheetModal] = useState(false);

  // Excel preview popup - shows the "Download Filled Excel" output on-screen
  // (same rows, same Mapped Firm/Comment/variant-group styling) before an
  // actual file is downloaded. See buildFilledExcelData/handlePreviewFilledExcel.
  const [showExcelPreviewModal, setShowExcelPreviewModal] = useState(false);
  const [excelPreviewData, setExcelPreviewData] = useState<Record<string, any>[]>([]);
  // Column/row sizing the user has dragged in the preview grid, keyed by
  // column name / row index - persists for the session (not reset each time
  // the popup reopens) so a widened column stays widened.
  const [previewColWidths, setPreviewColWidths] = useState<Record<string, number>>({});
  const [previewRowHeights, setPreviewRowHeights] = useState<Record<number, number>>({});
  // Excel-style AutoFilter for the preview grid: per column, the set of
  // values UNCHECKED in that column's dropdown (absent/empty = show
  // everything, matching Excel's default). View-only - never touches
  // uploadedRows/originalExcelData or what actually gets downloaded.
  const [previewColumnFilters, setPreviewColumnFilters] = useState<Record<string, Set<string>>>({});
  const [previewOpenFilterCol, setPreviewOpenFilterCol] = useState<string | null>(null);
  const [previewFilterSearch, setPreviewFilterSearch] = useState("");
  const [previewSort, setPreviewSort] = useState<{ key: string; dir: "asc" | "desc" } | null>(null);
  // Close the open filter dropdown on an outside click. A visual full-page
  // "catcher" overlay was tried first but the dropdown lives inside a <th>
  // with position:sticky + z-index, which establishes its OWN stacking
  // context - the overlay's z-index then compares against that context as a
  // whole (effectively the th's z-10), not against the dropdown's internal
  // z-40, so the overlay could end up covering the dropdown instead of
  // sitting behind it. A plain outside-click listener sidesteps that.
  useEffect(() => {
    if (!previewOpenFilterCol) return;
    const handleClickOutside = (e: MouseEvent) => {
      const target = e.target as HTMLElement;
      if (!target.closest("[data-preview-filter-dropdown]") && !target.closest("[data-preview-filter-trigger]")) {
        setPreviewOpenFilterCol(null);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [previewOpenFilterCol]);

  // Master Rate Sheet popup - see MasterRateEntry above.
  const [showMasterRateModal, setShowMasterRateModal] = useState(false);
  const [masterRateTab, setMasterRateTab] = useState<"current" | "all">("current");
  const [masterRateSearch, setMasterRateSearch] = useState("");
  const [masterRatesDraft, setMasterRatesDraft] = useState<MasterRateEntry[]>([]);
  const [allRateVisibleCount, setAllRateVisibleCount] = useState(50);
  // Rate type currently selected to bulk-apply onto the open sheet's Rate column.
  const [selectedRateType, setSelectedRateType] = useState<RateType>("A");

  // Search/Filters states
  const [buyerSearchQuery, setBuyerSearchQuery] = useState<string>("");
  const [masterItemSearch, setMasterItemSearch] = useState<string>("");
  const [masterFirmSearch, setMasterFirmSearch] = useState<string>("");
  const [masterUrlSearch, setMasterUrlSearch] = useState<string>("");
  const [librarySearchQuery, setLibrarySearchQuery] = useState<string>("");

  // Modal / Revision states
  const [isRevisionOpen, setIsRevisionOpen] = useState(false);
  const [selectedListingForRevision, setSelectedListingForRevision] = useState<FirmItemListing | null>(null);
  const [newRateValue, setNewRateValue] = useState<string>("");
  const [newMinQtyValue, setNewMinQtyValue] = useState<string>("");
  const [newGemLinkValue, setNewGemLinkValue] = useState<string>("");
  const [newAvailGemStockValue, setNewAvailGemStockValue] = useState<string>("");
  const [revisionReason, setRevisionReason] = useState<string>("negotiated revision");

  // "Delete Listing" (Sync Checklist) now asks why before reverting the row
  // to Uncompleted - see handleDeleteListing's reason param.
  const [deleteReasonTarget, setDeleteReasonTarget] = useState<FirmItemListing | null>(null);
  const [deleteReasonText, setDeleteReasonText] = useState<string>("");

  // Unmatched Resolution states
  const [unmatchedIndex, setUnmatchedIndex] = useState<number | null>(null);
  const [newUnmatchedItem, setNewUnmatchedItem] = useState({
    name: "",
    firmCode: "",
    gemLink: "",
    rate: "",
    minQty: "1"
  });

  const fileInputRef = useRef<HTMLInputElement>(null);
  // Set right after loading a sheet's content from R2 (initial mount-time
  // auto-load, or opening one from the Sheet Library) - tells the debounced
  // auto-save effect below to skip its very next run, since that run would
  // otherwise fire ~1s after load and write the exact same content straight
  // back to R2+Mongo unchanged.
  const skipNextAutoSaveRef = useRef(false);

  // Current logged-in user (used to record who is working on each sheet)
  const [currentUsername, setCurrentUsername] = useState<string>("");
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

  // Whether a sheet's heavy content (uploadedRows/originalExcelData) is
  // currently being fetched from R2 on demand (see fetchSheetContent below).
  const [loadingSheetContent, setLoadingSheetContent] = useState(false);
  const [savingToLibrary, setSavingToLibrary] = useState(false);
  const [saveToLibraryStatus, setSaveToLibraryStatus] = useState("");

  // The Sheet Library list no longer carries uploadedRows/originalExcelData —
  // those live in R2 now, fetched only when a sheet is actually opened.
  const fetchSheetContent = async (sheetId: string): Promise<{ uploadedRows: UploadedRow[]; originalExcelData: any[] }> => {
    const res = await fetch(`/api/gem-sync?sheetContent=${encodeURIComponent(sheetId)}`);
    const data = await res.json();
    if (!res.ok) throw new Error(data?.error || "Failed to load sheet content");
    return { uploadedRows: data.uploadedRows || [], originalExcelData: data.originalExcelData || [] };
  };

  // Extracted from the mount effect below so the "Refresh" button (there's
  // no live polling/websocket in this app - another tab's/user's changes
  // otherwise only ever show up after an actual page reload) can re-run the
  // exact same fetches on demand. autoOpenLatestSheet is true only on the
  // very first mount - a manual refresh must NOT force-switch whichever
  // sheet the user currently has open (and its in-progress local edits)
  // back to "whatever's most recently updated" out from under them.
  const refreshCompanies = () => {
    fetch("/api/companies")
      .then(res => res.json())
      .then(data => setCompanies(Array.isArray(data) ? data : []))
      .catch(err => console.error("Error fetching companies", err));
  };
  const refreshStockItems = () => {
    fetch("/api/stock")
      .then(res => res.json())
      .then(data => setStockItems(Array.isArray(data) ? data : []))
      .catch(err => console.error("Error fetching stock", err));
  };
  const refreshSellers = () => {
    fetch("/api/sellers")
      .then(res => res.json())
      .then(data => setSellers(Array.isArray(data) ? data : []))
      .catch(err => console.error("Error fetching sellers", err));
  };
  const refreshGemSyncState = (autoOpenLatestSheet: boolean) => {
    return fetch("/api/gem-sync")
      .then(res => res.json())
      .then(state => {
        if (state) {
          if (Array.isArray(state.buyers)) setBuyers(state.buyers);
          if (Array.isArray(state.listings)) setListings(state.listings);
          if (Array.isArray(state.customItems)) setCustomItems(state.customItems);
          if (Array.isArray(state.rowMappings)) setRowMappings(state.rowMappings);
          if (Array.isArray(state.newLinkChecklist)) setNewLinkChecklist(state.newLinkChecklist);
          if (Array.isArray(state.masterRates)) setMasterRates(state.masterRates);
          if (Array.isArray(state.sheets)) {
            setSheets(state.sheets);
            // Default load the latest active sheet
            if (autoOpenLatestSheet && state.sheets.length > 0) {
              const sorted = [...state.sheets].sort((a: SavedSheet, b: SavedSheet) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());
              const latest = sorted[0];
              // Same race as the Resume Mapping button below - must be set
              // BEFORE activeSheetId/fileName so the auto-save effect skips
              // its very first (stale, pre-fetch) run instead of saving [].
              skipNextAutoSaveRef.current = true;
              setActiveSheetId(latest.id);
              setFileName(latest.fileName);
              setSelectedBuyerId(latest.selectedBuyerId);
              setLoadingSheetContent(true);
              fetchSheetContent(latest.id)
                .then(({ uploadedRows, originalExcelData }) => {
                  skipNextAutoSaveRef.current = true;
                  setUploadedRows(uploadedRows);
                  setOriginalExcelData(originalExcelData);
                })
                .catch(err => console.error("Failed to load latest sheet content", err))
                .finally(() => setLoadingSheetContent(false));
            }
          }
        }
      })
      .catch(err => console.error("Error loading shared MongoDB state:", err));
  };

  // Load backend and MongoDB shared data
  useEffect(() => {
    refreshCompanies();
    refreshStockItems();
    refreshSellers();
    refreshGemSyncState(true);
  }, []);

  // Manual "Refresh" button state - see refreshAllSharedData below.
  const [isRefreshingData, setIsRefreshingData] = useState(false);
  const [refreshStatus, setRefreshStatus] = useState("");
  const refreshAllSharedData = () => {
    setIsRefreshingData(true);
    setRefreshStatus("");
    // Deliberately does NOT touch the currently open sheet's own content
    // (uploadedRows/originalExcelData) - only the shared collections
    // (buyers, Master List, Sync Checklist, Sheet Library's list, etc.) and
    // companies/stock/sellers, so nothing already being edited locally gets
    // silently discarded by a refresh.
    refreshCompanies();
    refreshStockItems();
    refreshSellers();
    refreshGemSyncState(false)
      .then(() => setRefreshStatus("Refreshed"))
      .finally(() => {
        setIsRefreshingData(false);
        setTimeout(() => setRefreshStatus(""), 2500);
      });
  };

  // Keyboard shortcut for "+ Add New Item" (Ctrl/Cmd+Shift+A) - same
  // addEventListener("keydown") pattern as the dashboard's Ctrl/Cmd+K
  // shortcut. Shift is included so it doesn't collide with any single-letter
  // shortcut browsers/extensions might bind to plain Ctrl+A.
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "a") {
        e.preventDefault();
        setIsAddItemModalOpen(true);
      }
    };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, []);

  // Rate history is only ever read on the Upload Sheet tab (the "last quoted
  // rate" hint) - a full scan of this collection has been observed taking
  // 40+ seconds on this cluster, so it's fetched lazily the first time that
  // tab is actually opened, not unconditionally on every page load. Once
  // fetched it's kept in state for the rest of the session (no re-fetch on
  // switching tabs back and forth).
  const rateHistoryFetchedRef = useRef(false);
  useEffect(() => {
    if (activeTab !== "upload" || rateHistoryFetchedRef.current) return;
    rateHistoryFetchedRef.current = true;
    fetch("/api/gem-sync?rateHistory=1")
      .then(res => res.json())
      .then(data => {
        if (Array.isArray(data?.rateHistory)) setRateHistory(data.rateHistory);
      })
      .catch(err => console.error("Error loading rate history", err));
  }, [activeTab]);

  // GeM Login Setup credentials for the current OMS user - only needed for
  // the Sync Checklist tab's "Sync to GeM" button (per-firm gemUserId/
  // gemPassword/gemMailId, looked up by firmCode when that button is clicked).
  const gemCredentialsFetchedRef = useRef(false);
  useEffect(() => {
    if (activeTab !== "checklist" || gemCredentialsFetchedRef.current || !currentUsername) return;
    gemCredentialsFetchedRef.current = true;
    fetch(`/api/gem-credentials?username=${encodeURIComponent(currentUsername)}`)
      .then(res => res.json())
      .then(data => { if (Array.isArray(data)) setGemCredentials(data); })
      .catch(err => console.error("Error loading GeM credentials", err));
  }, [activeTab]);

  // Combined options list of buyers from Sellers API and GeM Buyers
  const allBuyerOptions = useMemo(() => {
    const list: { id: string; name: string }[] = [];

    // 1. Add from sellers directory (/api/sellers)
    sellers.forEach((s: any) => {
      const name = s.instituteName || s.buyerName;
      if (name && !list.some(l => l.name.toLowerCase() === name.toLowerCase())) {
        list.push({ id: s._id || name, name });
      }
    });

    // 2. Add from gem-sync buyers state
    buyers.forEach(b => {
      if (b.name && !list.some(l => l.name.toLowerCase() === b.name.toLowerCase())) {
        list.push({ id: b.id || b.name, name: b.name });
      }
    });

    return list;
  }, [sellers, buyers]);

  // Search filter state for the buyer selector popover
  const [openBuyerSelectSheetId, setOpenBuyerSelectSheetId] = useState<string | null>(null);
  const [buyerSearchFilter, setBuyerSearchFilter] = useState<string>("");
  // The popover is rendered through a portal (see below) at this fixed
  // viewport position, computed from the trigger button's own rect - the
  // table sits in an `overflow-x-auto` wrapper, which the CSS overflow spec
  // forces to also compute overflow-y as `auto` (setting only one axis to a
  // non-visible value makes the other axis auto too), so an absolutely
  // positioned dropdown for a row near the bottom of the table was getting
  // clipped there and its lower options stopped receiving clicks.
  const [buyerPopoverPos, setBuyerPopoverPos] = useState<{ top: number; left: number } | null>(null);

  const filteredBuyerOptions = useMemo(() => {
    if (!buyerSearchFilter.trim()) return allBuyerOptions;
    const q = buyerSearchFilter.toLowerCase().trim();
    return allBuyerOptions.filter(b => b.name.toLowerCase().includes(q));
  }, [allBuyerOptions, buyerSearchFilter]);

  // Keyboard nav (Up/Down/Enter) through the buyer popover's filtered list -
  // -1 means nothing highlighted yet.
  const [buyerHighlightIndex, setBuyerHighlightIndex] = useState(-1);
  const buyerOptionRefs = useRef<(HTMLButtonElement | null)[]>([]);

  // Handler to change and auto-save buyer associated with a sheet
  const handleChangeSheetBuyer = async (sheetId: string, newBuyerId: string) => {
    const updatedSheets = sheets.map(s =>
      s.id === sheetId ? { ...s, selectedBuyerId: newBuyerId, lastEditedBy: currentUsername || s.lastEditedBy, updatedAt: new Date().toISOString() } : s
    );
    setSheets(updatedSheets);

    if (activeSheetId === sheetId) {
      setSelectedBuyerId(newBuyerId);
    }

    const targetSheet = updatedSheets.find(s => s.id === sheetId);
    if (targetSheet) {
      try {
        // Metadata-only update — deliberately omits uploadedRows/originalExcelData
        // (the Sheet Library's copy of this sheet doesn't carry them anymore;
        // sending them here would overwrite the sheet's real content with nothing).
        await fetch("/api/gem-sync?action=save_sheet", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            id: targetSheet.id,
            fileName: targetSheet.fileName,
            selectedBuyerId: newBuyerId,
            isCompleted: targetSheet.isCompleted,
            lastEditedBy: targetSheet.lastEditedBy,
            uploadedBy: currentUsername
          })
        });

        // Ensure newly selected buyer exists in local buyers list for historical tracking
        const matchedOpt = allBuyerOptions.find(b => b.id === newBuyerId);
        if (matchedOpt && !buyers.some(b => b.name.toLowerCase() === matchedOpt.name.toLowerCase())) {
          const newBuyerObj = { id: matchedOpt.id, name: matchedOpt.name, createdAt: new Date().toISOString() };
          saveBuyers([...buyers, newBuyerObj]);
        }
      } catch (err) {
        console.error("Failed to auto-save sheet buyer", err);
      }
    }
  };

  // Status filter for Sheet Library: current (incomplete), completed, or all
  const [sheetStatusFilter, setSheetStatusFilter] = useState<"current" | "completed" | "all">("current");

  // Handler to toggle completed status for a sheet and auto-save
  const handleToggleSheetCompleted = async (sheetId: string, currentCompleted: boolean) => {
    const newCompletedState = !currentCompleted;
    const updatedSheets = sheets.map(s =>
      s.id === sheetId ? { ...s, isCompleted: newCompletedState, lastEditedBy: currentUsername || s.lastEditedBy, updatedAt: new Date().toISOString() } : s
    );
    setSheets(updatedSheets);

    const targetSheet = updatedSheets.find(s => s.id === sheetId);
    if (targetSheet) {
      try {
        // Metadata-only update — see the note in handleChangeSheetBuyer above for why
        // uploadedRows/originalExcelData are deliberately omitted here.
        await fetch("/api/gem-sync?action=save_sheet", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            id: targetSheet.id,
            fileName: targetSheet.fileName,
            selectedBuyerId: targetSheet.selectedBuyerId,
            isCompleted: newCompletedState,
            lastEditedBy: targetSheet.lastEditedBy,
            uploadedBy: currentUsername
          })
        });
      } catch (err) {
        console.error("Failed to auto-save sheet completion status", err);
      }
    }
  };

  // Debounced auto-save active sheet state to MongoDB
  useEffect(() => {
    if (!activeSheetId || !fileName) return;

    if (skipNextAutoSaveRef.current) {
      skipNextAutoSaveRef.current = false;
      return;
    }

    const delayDebounceFn = setTimeout(() => {
      const activeSheet = sheets.find(s => s.id === activeSheetId);
      fetch("/api/gem-sync?action=save_sheet", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: activeSheetId,
          fileName,
          uploadedRows,
          originalExcelData,
          selectedBuyerId,
          isCompleted: activeSheet?.isCompleted,
          lastEditedBy: currentUsername || activeSheet?.lastEditedBy || "",
          uploadedBy: currentUsername
        })
      })
        .then(() => {
          // Update this sheet's lightweight metadata locally instead of
          // re-fetching every collection from scratch — the fresh counts are
          // already known from what was just saved.
          const totalRows = uploadedRows.length;
          const completedRows = uploadedRows.filter(r => r.isCompleted).length;
          const linkIssueCount = uploadedRows.filter(r => r.linkIssueStatus === "flagged").length;
          setSheets(prev =>
            prev.map(s => (s.id === activeSheetId ? { ...s, totalRows, completedRows, linkIssueCount, updatedAt: new Date().toISOString() } : s))
          );

          // Keep this sheet's mapping-history in sync locally too, so "Quick
          // Fill from Master List" reflects rows mapped earlier in this same
          // session immediately, without waiting for a reload.
          const mappings = uploadedRows
            .filter(r => r.originalName && r.mappedItemId)
            .map(r => ({ originalName: r.originalName, mappedItemId: r.mappedItemId }));
          setRowMappings(prev => [...prev.filter(rm => rm.sheetId !== activeSheetId), { sheetId: activeSheetId, mappings }]);
        })
        .catch(err => console.error("Failed to sync sheet to MongoDB", err));
    }, 1000);

    return () => clearTimeout(delayDebounceFn);
  }, [activeSheetId, fileName, uploadedRows, originalExcelData, selectedBuyerId, currentUsername]);

  // Explicit, immediate (non-debounced) save straight after an upload - the
  // debounced auto-save above only fires 1s after the *last* state change,
  // which for a freshly-parsed sheet can race with (or just silently save 0
  // rows ahead of) the async Excel parsing finishing. This button gives a
  // deterministic save point with visible success/failure feedback, once the
  // parsed rows are already visible on screen for review.
  const handleSaveToLibrary = async () => {
    if (!activeSheetId || !fileName) return;
    setSavingToLibrary(true);
    setSaveToLibraryStatus("");
    try {
      const activeSheet = sheets.find(s => s.id === activeSheetId);
      const payload = JSON.stringify({
        id: activeSheetId,
        fileName,
        uploadedRows,
        originalExcelData,
        selectedBuyerId,
        isCompleted: activeSheet?.isCompleted,
        lastEditedBy: currentUsername || activeSheet?.lastEditedBy || "",
        uploadedBy: currentUsername,
      });
      // Vercel rejects any request body over ~4.5MB before this app's code
      // even runs, returning a plain (non-JSON) error page - catching that
      // here up front gives a diagnosable message instead of a bare "Save
      // failed". This is usually caused by an Excel file whose used-range
      // extends far past the real data (e.g. formatting once applied to a
      // whole row/column), which sheet_to_json then pads with blank cells -
      // handleExcelUpload already strips fully-blank rows/columns to avoid
      // this, but a genuinely huge sheet can still hit the limit.
      const sizeMB = new Blob([payload]).size / (1024 * 1024);
      if (sizeMB > 4) {
        throw new Error(`Sheet is ${sizeMB.toFixed(1)}MB, over the 4MB save limit - check the Excel file for stray formatting far beyond the real data range and re-save it, then re-upload.`);
      }
      const res = await fetch("/api/gem-sync?action=save_sheet", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: payload,
      });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        throw new Error(data?.error || `Save failed (HTTP ${res.status})`);
      }
      const totalRows = uploadedRows.length;
      const completedRows = uploadedRows.filter(r => r.isCompleted).length;
      const linkIssueCount = uploadedRows.filter(r => r.linkIssueStatus === "flagged").length;
      setSheets(prev => {
        const exists = prev.some(s => s.id === activeSheetId);
        const updatedAt = new Date().toISOString();
        return exists
          ? prev.map(s => (s.id === activeSheetId ? { ...s, fileName, totalRows, completedRows, linkIssueCount, selectedBuyerId, updatedAt } : s))
          : [{ id: activeSheetId, fileName, totalRows, completedRows, linkIssueCount, selectedBuyerId, updatedAt, isCompleted: false }, ...prev];
      });
      setSaveToLibraryStatus(`Saved (${totalRows} rows)`);
    } catch (err: any) {
      setSaveToLibraryStatus(`Failed: ${err.message || "unknown error"}`);
    } finally {
      setSavingToLibrary(false);
      setTimeout(() => setSaveToLibraryStatus(""), 4000);
    }
  };

  // Sync state helpers (updates both LocalState, LocalStorage fallback, and MongoDB)
  const saveBuyers = (updatedBuyers: Buyer[]) => {
    setBuyers(updatedBuyers);
    localStorage.setItem("oms_buyers", JSON.stringify(updatedBuyers));
    fetch("/api/gem-sync?action=save_buyers", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(updatedBuyers)
    }).catch(err => console.error("Failed to sync buyers to MongoDB", err));
  };

  // Updates local (React + localStorage) listings state, keeping the same
  // dedup-by-(item+firm) safety net the old full-collection saveListings used
  // to apply - buyerId plays no part in a listing's identity (Master List is
  // a firm's item->GeM-link mapping, reusable for any buyer's quote), so two
  // listings differing only by which buyer's sheet first created them ARE
  // duplicates. Persistence is now a SEPARATE, scoped call per mutation
  // (persistListingUpsert/persistListingDelete below) instead of resending
  // this whole array - resending the full array let one tab's stale copy of
  // OTHER teammates'/the browser extension's changes silently wipe them out
  // (e.g. one user's Sync Checklist tick reverting a moment later because a
  // second open tab, or the extension's own auto-mark-Synced call, raced it).
  const applyListingsLocally = (updatedListings: FirmItemListing[]) => {
    // Dedup key MUST match filteredMasterListings' (itemId/itemName + firmCode
    // + GeM Link) - see the comment there for why item+firm alone is wrong.
    //
    // This is the write path, so keying it on item+firm only was worse than
    // hiding rows: a firm's second listing for the same item under a different
    // Product ID collapsed against the first here, and whichever had the older
    // date was dropped out of state AND out of localStorage before the Master
    // List's own careful de-dup ever saw it. Adding a new link for an item the
    // firm already lists must leave the existing listing alone and sit
    // alongside it.
    //
    // Link-less listings (pre-tracking data) key as "item::firm::" and so keep
    // collapsing together exactly as they did before.
    const seen = new Map<string, FirmItemListing>();
    for (const lst of updatedListings) {
      if (!lst) continue;
      const itemKey = (lst.itemId || lst.itemName || "").toString().trim().toLowerCase();
      const firmKey = (lst.firmCode || "").toString().trim().toLowerCase();
      const linkKey = (lst.gemLink || "").toString().trim().toLowerCase();
      const key = `${itemKey}::${firmKey}::${linkKey}`;

      if (!seen.has(key)) {
        seen.set(key, lst);
      } else {
        const existing = seen.get(key)!;
        const hasMoreInfo = !existing.gemLink && lst.gemLink;
        const isNewer = new Date(lst.date || 0).getTime() > new Date(existing.date || 0).getTime();
        if (hasMoreInfo || isNewer) {
          seen.set(key, lst);
        }
      }
    }
    const deduplicated = Array.from(seen.values());
    setListings(deduplicated);
    localStorage.setItem("oms_firm_listings", JSON.stringify(deduplicated));
    return deduplicated;
  };

  // Persists exactly ONE listing (add or update) via a scoped upsert-by-id -
  // never touches any other document, so it can't collide with a concurrent
  // edit to a different listing from another tab/teammate or the extension.
  const persistListingUpsert = (listing: FirmItemListing) => {
    fetch("/api/gem-sync?action=upsert_listing", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(listing)
    }).catch(err => console.error("Failed to sync listing to MongoDB", err));
  };

  const persistListingDelete = (id: string) => {
    fetch("/api/gem-sync?action=delete_listing", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id })
    }).catch(err => console.error("Failed to delete listing from MongoDB", err));
  };

  // Manually marks a Master List listing dead on the live GeM portal - a
  // human call (nothing here can be checked automatically), gated behind a
  // confirm since it changes what every future Quick Fill/Suggested chip for
  // this firm+item shows. Scoped to the ONE listing behind whichever chip
  // was clicked, not the row's own currently-filled GeM Link - a chip is an
  // alternative firm/rate the row isn't necessarily using right now.
  const toggleListingDelisted = (listing: FirmItemListing) => {
    if (listing.delisted) {
      const undone = { ...listing, delisted: false, delistedBy: undefined, delistedAt: undefined };
      applyListingsLocally(listings.map(l => (l.id === listing.id ? undone : l)));
      persistListingUpsert(undone);
      return;
    }
    const confirmed = confirm(
      `Mark this listing as Delisted (no longer live on GeM)?\n\nFirm: ${listing.firmCode}\nRate: ₹${listing.rate}\nLink: ${listing.gemLink || "(none)"}\n\nIt will stop showing up in Quick Fill/Suggested chips anywhere in the app.`
    );
    if (!confirmed) return;
    const updated = { ...listing, delisted: true, delistedBy: currentUsername || "Unknown", delistedAt: new Date().toISOString() };
    applyListingsLocally(listings.map(l => (l.id === listing.id ? updated : l)));
    persistListingUpsert(updated);
  };

  const saveRateHistory = (updatedHistory: RateHistory[]) => {
    setRateHistory(updatedHistory);
    localStorage.setItem("oms_rate_history", JSON.stringify(updatedHistory));
    fetch("/api/gem-sync?action=save_history", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(updatedHistory)
    }).catch(err => console.error("Failed to sync history to MongoDB", err));
  };

  const saveCustomItems = (updatedItems: any[]) => {
    setCustomItems(updatedItems);
    localStorage.setItem("oms_custom_items", JSON.stringify(updatedItems));
    fetch("/api/gem-sync?action=save_custom_items", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(updatedItems)
    }).catch(err => console.error("Failed to sync custom items to MongoDB", err));
  };

  // Updates local React state only - persistence is a SEPARATE, scoped call
  // per mutation (persistNewLinkEntryUpsert/persistNewLinkEntryDelete below),
  // same reasoning as applyListingsLocally: resending the whole array let
  // one tab's stale copy silently resurrect an entry another tab (or this
  // same tab, moments later) had just deleted, since the delete only ever
  // removed it from whichever array got sent, and any OTHER still-open tab's
  // next unrelated save would wholesale re-insert it.
  const applyNewLinkChecklistLocally = (updated: NewLinkChecklistEntry[]) => {
    setNewLinkChecklist(updated);
  };

  const persistNewLinkEntryUpsert = (entry: NewLinkChecklistEntry) => {
    fetch("/api/gem-sync?action=upsert_new_link_entry", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(entry)
    }).catch(err => console.error("Failed to sync new-link entry to MongoDB", err));
  };

  const persistNewLinkEntryDelete = (id: string) => {
    fetch("/api/gem-sync?action=delete_new_link_entry", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id })
    }).catch(err => console.error("Failed to delete new-link entry from MongoDB", err));
  };

  const saveMasterRates = (updated: MasterRateEntry[]) => {
    setMasterRates(updated);
    fetch("/api/gem-sync?action=save_master_rates", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(updated)
    }).catch(err => console.error("Failed to sync master rates to MongoDB", err));
  };

  const openMasterRateModal = () => {
    setMasterRatesDraft(masterRates);
    setMasterRateTab("current");
    setMasterRateSearch("");
    setAllRateVisibleCount(50);
    setShowMasterRateModal(true);
  };

  const updateDraftRate = (itemId: string, type: RateType, rawValue: string) => {
    const value = rawValue === "" ? undefined : Number(rawValue);
    const key = (`rate${type}` as unknown) as keyof MasterRateEntry;
    setMasterRatesDraft(prev => {
      const idx = prev.findIndex(e => e.itemId === itemId);
      if (idx === -1) {
        return [...prev, { itemId, [key]: value } as MasterRateEntry];
      }
      const copy = [...prev];
      copy[idx] = { ...copy[idx], [key]: value };
      return copy;
    });
  };

  const handleSaveMasterRates = () => {
    saveMasterRates(masterRatesDraft);
    alert("✓ Master Rate Sheet saved.");
  };

  // Whenever a sheet is open, picking a rate type fills every matched row's
  // Rate column from the Master Rate Sheet in one go - rows with no master
  // rate set for that type (or no inventory mapping yet) are left untouched.
  const applyMasterRateToSheet = (type: RateType) => {
    const key = (`rate${type}` as unknown) as keyof MasterRateEntry;
    let updatedCount = 0;
    let missingCount = 0;
    setUploadedRows(prev => prev.map(row => {
      if (!row.mappedItemId) return row;
      const entry = masterRates.find(m => m.itemId === row.mappedItemId);
      const value = entry?.[key] as number | undefined;
      if (value === undefined || value === null) {
        missingCount++;
        return row;
      }
      updatedCount++;
      return { ...row, rate: value };
    }));
    alert(
      `Rate Type ${type} applied: ${updatedCount} row(s) updated` +
      (missingCount > 0 ? `, ${missingCount} row(s) skipped (no Rate ${type} set for that item in Master Rate Sheet).` : ".")
    );
  };

  const RATE_TYPE_ORDER: RateType[] = ["A", "B", "C", "D"];

  // Reverse direction of applyMasterRateToSheet - pushes rates already typed
  // into this sheet BACK into the Master Rate Sheet. Per item: identical
  // rates across rows count as one; a single distinct rate goes into the
  // picked type; 2-4 distinct rates auto-sort ascending into A→D (only the
  // slots that have a value are touched - the rest are left exactly as they
  // are, never merged with the new values); more than 4 distinct rates keeps
  // only the highest 4 before sorting them into A→D.
  const pushSheetRatesToMaster = (singleRateType: RateType) => {
    const ratesByItem = new Map<string, Set<number>>();
    let skippedRows = 0;
    for (const row of uploadedRows) {
      if (!row.mappedItemId || !row.rate || row.rate <= 0) {
        skippedRows++;
        continue;
      }
      if (!ratesByItem.has(row.mappedItemId)) ratesByItem.set(row.mappedItemId, new Set());
      ratesByItem.get(row.mappedItemId)!.add(row.rate);
    }

    if (ratesByItem.size === 0) {
      alert("No mapped rows with a rate to push.");
      return;
    }

    let singleTypeCount = 0;
    let multiTypeCount = 0;
    let truncatedCount = 0;
    const updated = [...masterRates];
    const findOrCreateIndex = (itemId: string) => {
      const idx = updated.findIndex(e => e.itemId === itemId);
      if (idx !== -1) return idx;
      updated.push({ itemId });
      return updated.length - 1;
    };

    for (const [itemId, ratesSet] of ratesByItem) {
      let distinctRates = Array.from(ratesSet);
      const idx = findOrCreateIndex(itemId);
      if (distinctRates.length === 1) {
        updated[idx] = { ...updated[idx], [`rate${singleRateType}`]: distinctRates[0] };
        singleTypeCount++;
      } else {
        if (distinctRates.length > 4) {
          distinctRates = distinctRates.sort((a, b) => b - a).slice(0, 4); // keep highest 4
          truncatedCount++;
        }
        distinctRates.sort((a, b) => a - b); // ascending: lowest of the kept set -> Type A
        const patch: Partial<MasterRateEntry> = {};
        distinctRates.forEach((rate, i) => {
          (patch as any)[`rate${RATE_TYPE_ORDER[i]}`] = rate;
        });
        updated[idx] = { ...updated[idx], ...patch };
        multiTypeCount++;
      }
    }

    saveMasterRates(updated);
    alert(
      `Pushed to Master Rate Sheet: ${singleTypeCount} item(s) with one rate -> Rate ${singleRateType}, ` +
      `${multiTypeCount} item(s) with multiple rates auto-sorted A->D` +
      (truncatedCount > 0 ? ` (${truncatedCount} item(s) had more than 4 distinct rates - kept the highest 4)` : "") +
      "." +
      (skippedRows > 0 ? ` ${skippedRows} row(s) skipped (no inventory mapping or no rate entered).` : "")
    );
  };

  // Combine fetched Stock + locally added Custom Items
  const allItemsList = useMemo(() => {
    return [...stockItems, ...customItems];
  }, [stockItems, customItems]);

  const currentSheetRateItems = useMemo(() => {
    const seen = new Set<string>();
    const result: { itemId: string; itemName: string; sku: string }[] = [];
    for (const row of uploadedRows) {
      if (!row.mappedItemId || seen.has(row.mappedItemId)) continue;
      seen.add(row.mappedItemId);
      const item = allItemsList.find((i: any) => i._id === row.mappedItemId);
      result.push({ itemId: row.mappedItemId, itemName: item?.itemName || row.originalName, sku: item?.sku || "" });
    }
    return result;
  }, [uploadedRows, allItemsList]);

  const allRateFilteredItems = useMemo(() => {
    const q = masterRateSearch.trim().toLowerCase();
    const base = allItemsList.map((i: any) => ({ itemId: i._id, itemName: i.itemName, sku: i.sku || "" }));
    if (!q) return base;
    return base.filter((i: any) => i.itemName.toLowerCase().includes(q) || i.sku.toLowerCase().includes(q));
  }, [allItemsList, masterRateSearch]);

  // An item hidden in Inventory must never be OFFERED as a new pick (dropdown
  // options, typed-name matching, Build From Scratch), but the unfiltered lists
  // above are deliberately kept whole for everything else: mappings saved
  // before an item was hidden still have to resolve to its name (Master List,
  // Sync Checklist, the mapped-row label), and the custom-item SKU counter at
  // "S" + (1100 + stockItems.length + customItems.length) would start handing
  // out already-taken SKUs if hidden items stopped being counted.
  const selectableItemsList = useMemo(
    () => allItemsList.filter((item: any) => !item?.hidden),
    [allItemsList]
  );
  const selectableStockItems = useMemo(
    () => stockItems.filter((item: any) => !item?.hidden),
    [stockItems]
  );

  // O(1) lookups for the per-row render loop below - a 200+ row sheet was
  // re-scanning the full allItemsList/listings/rateHistory arrays (via
  // .find()/.filter()) inside checkDuplicateRateWarning and
  // getLastQuotedHint for EVERY row on EVERY render (even just typing in one
  // cell), which is what made opening/editing a large sheet feel slow -
  // confirmed live: allItemsList ~2600 items, listings ~825, so those two
  // functions alone were doing hundreds of thousands of comparisons per
  // render. These maps are only rebuilt when their source array actually
  // changes, not on every render.
  const itemsById = useMemo(() => {
    const map = new Map<string, any>();
    allItemsList.forEach(item => { if (item?._id) map.set(item._id, item); });
    return map;
  }, [allItemsList]);

  const listingsByItemId = useMemo(() => {
    const map = new Map<string, FirmItemListing[]>();
    listings.forEach(lst => {
      if (!lst.itemId) return;
      if (!map.has(lst.itemId)) map.set(lst.itemId, []);
      map.get(lst.itemId)!.push(lst);
    });
    return map;
  }, [listings]);

  const rateHistoryByBuyerAndItemName = useMemo(() => {
    const map = new Map<string, RateHistory[]>();
    rateHistory.forEach(hist => {
      const key = `${hist.buyerId}::${hist.itemName}`;
      if (!map.has(key)) map.set(key, []);
      map.get(key)!.push(hist);
    });
    return map;
  }, [rateHistory]);

  // Real GeM-sync status lookups for the Requirement Mapping Console rows -
  // isCompleted only means "an action was taken" (OK Link/Update Stock/New
  // Link), not that GeM's own catalogue has actually been confirmed updated.
  // The real status lives on the Sync Checklist entry this row's action
  // created (gem_listings for OK Link/Update Stock, gem_new_link_checklist
  // for New Link) - keyed the same way findMatchingListing/
  // proposeListingRevision match an existing listing (item+firm, falling
  // back to firm+gemLink). Master List is buyer-agnostic by design - it's
  // just a firm's item->GeM-link mapping, reusable for any buyer's quote -
  // so buyerId plays no part in this identity at all.
  const listingByItemFirm = useMemo(() => {
    const map = new Map<string, FirmItemListing>();
    listings.forEach(lst => {
      if (lst.itemId && lst.firmCode) {
        map.set(`${lst.itemId}::${lst.firmCode}`, lst);
      }
    });
    return map;
  }, [listings]);

  const listingByFirmGemLink = useMemo(() => {
    const map = new Map<string, FirmItemListing>();
    listings.forEach(lst => {
      if (lst.firmCode && lst.gemLink) {
        map.set(`${lst.firmCode}::${lst.gemLink.trim()}`, lst);
      }
    });
    return map;
  }, [listings]);

  const newLinkEntryByBuyerFirmItem = useMemo(() => {
    const map = new Map<string, NewLinkChecklistEntry>();
    newLinkChecklist.forEach(e => {
      if (e.buyerId && e.firmCode && e.mappedItemId) {
        map.set(`${e.buyerId}::${e.firmCode}::${e.mappedItemId}`, e);
      }
    });
    return map;
  }, [newLinkChecklist]);

  // "Add New Link" now requires an inventory mapping too (see
  // handleAddNewLink), but entries created before that check existed can
  // still have no mappedItemId to key on - name keeps those findable, so an
  // old row doesn't look like its entry had been deleted.
  const newLinkEntryByBuyerFirmName = useMemo(() => {
    const map = new Map<string, NewLinkChecklistEntry>();
    newLinkChecklist.forEach(e => {
      if (e.buyerId && e.firmCode && e.itemName) {
        map.set(`${e.buyerId}::${e.firmCode}::${e.itemName.trim().toLowerCase()}`, e);
      }
    });
    return map;
  }, [newLinkChecklist]);

  // Resolves the exact Master List entry backing a row. row.linkedListingId
  // (stamped by OK Link/Update Stock - see UploadedRow) is authoritative
  // when present - checked strictly against that one document, not
  // re-derived from the row's current fields, so editing this row's Firm/
  // Item mapping/GeM Link afterwards without re-clicking OK Link/Update
  // Stock doesn't make it look "broken" (nothing was deleted, it's just
  // mid-edit); only that specific listing actually being removed from Stock
  // Update should. If linkedListingId points at nothing, that's a genuine
  // miss - no falling through to a coincidental derived match. Rows from
  // before this tracking existed have no linkedListingId and fall through to
  // the derived match below - buyer-agnostic (see listingByItemFirm above),
  // same as every other Master List lookup in this file.
  const resolveRowListing = (row: UploadedRow): FirmItemListing | undefined => {
    if (row.linkedListingId) {
      return listings.find(l => l.id === row.linkedListingId);
    }
    // Explicitly tracking a New Upload Link checklist entry instead (stamped
    // by handleAddNewLink, mutually exclusive with linkedListingId - see
    // stampLinkedNewLinkEntry) - this row's Master List identity is
    // deliberately "none" until that entry graduates. Falling through to the
    // derived item+firm match below would be wrong here specifically: a firm
    // can carry more than one listing for the same item under different
    // Product IDs, so that match could latch onto a DIFFERENT, unrelated
    // listing for this item+firm and report it as this row's status instead
    // of the New Upload Link entry actually being tracked.
    if (row.linkedNewLinkEntryId) return undefined;
    if (!row.firmCode) return undefined;
    if (row.mappedItemId) {
      const listing = listingByItemFirm.get(`${row.mappedItemId}::${row.firmCode}`);
      if (listing) return listing;
    }
    if (row.gemLink) {
      const listing = listingByFirmGemLink.get(`${row.firmCode}::${row.gemLink.trim()}`);
      if (listing) return listing;
    }
    return undefined;
  };

  // Master List (gem_listings) only - a row backed by one of these has a real
  // listing live under this firm on GeM. Deliberately separate from
  // getRowGemSyncStatus below: a New Upload Link entry is only an intention to
  // create a listing, which is not the same thing when a rate is about to be
  // quoted to the client (see handleDownloadFilledExcel).
  const getRowMasterListingStatus = (row: UploadedRow): "synced" | "pending" | "none" => {
    const listing = resolveRowListing(row);
    return listing ? (listing.status === "Synced" ? "synced" : "pending") : "none";
  };

  // Resolves the New Upload Link checklist entry backing a row when there's
  // no Master List entry - same linkedNewLinkEntryId-first, derived-fallback
  // shape as resolveRowListing, just for gem_new_link_checklist.
  const resolveRowNewLinkEntry = (row: UploadedRow): NewLinkChecklistEntry | undefined => {
    if (row.linkedNewLinkEntryId) {
      return newLinkChecklist.find(e => e.id === row.linkedNewLinkEntryId);
    }
    if (!row.firmCode) return undefined;
    if (row.mappedItemId) {
      const entry = newLinkEntryByBuyerFirmItem.get(`${selectedBuyerId}::${row.firmCode}::${row.mappedItemId}`);
      if (entry) return entry;
    }
    const names = [row.originalName, itemsById.get(row.mappedItemId)?.itemName]
      .map(n => (n || "").trim().toLowerCase())
      .filter(Boolean);
    for (const name of names) {
      const entry = newLinkEntryByBuyerFirmName.get(`${selectedBuyerId}::${row.firmCode}::${name}`);
      if (entry) return entry;
    }
    return undefined;
  };

  const getRowGemSyncStatus = (row: UploadedRow): "synced" | "pending" | "none" => {
    const listingStatus = getRowMasterListingStatus(row);
    if (listingStatus !== "none") return listingStatus;
    // This row was explicitly linked to a Master List entry (not a New
    // Upload Link one) that's now confirmed gone - report it as gone rather
    // than falling through and accidentally picking up an unrelated New
    // Upload Link entry that just happens to derive-match the same
    // item/firm/buyer.
    if (row.linkedListingId) return "none";
    // A New Upload Link entry's own "Synced" checkbox counts on its own -
    // whether it got there by someone ticking it by hand or by "Push to
    // Stock"/the extension's publish automation graduating it, both count
    // the same (see handleDownloadFilledExcel's isQuotable, which now reads
    // this same status for its values too).
    const entry = resolveRowNewLinkEntry(row);
    return entry ? (entry.status === "Synced" ? "synced" : "pending") : "none";
  };

  // Fuzzy Match logic
  const findFuzzyMatch = (name: string) => {
    if (!name) return "";
    const cleanName = name.trim().toLowerCase();

    // 1. Exact match
    const exact = allItemsList.find(item => item?.itemName && item.itemName.trim().toLowerCase() === cleanName);
    if (exact) return exact._id;

    // 2. Substring match (contains)
    const substring = allItemsList.find(item => {
      if (!item?.itemName) return false;
      const dbName = item.itemName.trim().toLowerCase();
      return cleanName.includes(dbName) || dbName.includes(cleanName);
    });
    if (substring) return substring._id;

    return "";
  };

  // ---- History-based smart matching ----
  // Learns from every requirement row we've ever mapped across all past uploaded sheets,
  // so the same/similar item wording auto-matches to the item it was mapped to before.
  const normalizeMatchText = (s: string) => s.toString().trim().toLowerCase().replace(/[.,]/g, "").replace(/\s+/g, " ");

  const tokenizeMatchText = (s: string) => normalizeMatchText(s).split(/[^a-z0-9]+/).filter(Boolean);

  // Similarity of two token sets: word overlap (Jaccard), heavily penalized if numeric
  // tokens (sizes like 40, 38, 6) don't agree — a "40 MM" item must not match a "38 MM" one.
  const scoreTokenSimilarity = (tokensA: string[], tokensB: string[]) => {
    if (tokensA.length === 0 || tokensB.length === 0) return { score: 0, overlap: 0 };
    const setA = new Set(tokensA);
    const setB = new Set(tokensB);
    let overlap = 0;
    setA.forEach(t => { if (setB.has(t)) overlap++; });
    const union = new Set([...tokensA, ...tokensB]).size;
    const jaccard = overlap / union;

    const numsA = tokensA.filter(t => /\d/.test(t));
    const numsB = tokensB.filter(t => /\d/.test(t));
    let numericPenalty = 0;
    if (numsA.length > 0 || numsB.length > 0) {
      const numSetA = new Set(numsA);
      const numSetB = new Set(numsB);
      const numOverlap = numsA.filter(n => numSetB.has(n)).length;
      const numUnion = new Set([...numsA, ...numsB]).size;
      const numericMatch = numUnion > 0 ? numOverlap / numUnion : 1;
      numericPenalty = (1 - numericMatch) * 0.5;
    }

    return { score: Math.max(0, jaccard - numericPenalty), overlap };
  };

  // Build the historical match index from every past sheet's mapped rows (all 80+ sheets, not just the current one).
  // Sourced from the lightweight rowMappings collection (originalName + mappedItemId
  // only) rather than each sheet's full uploadedRows, which now live in R2 and are
  // only ever loaded for the one sheet actively being edited.
  const matchHistory = useMemo(() => {
    const exactMap = new Map<string, Map<string, number>>(); // normalized item text -> itemId -> times chosen
    const fuzzyEntries: { tokens: string[]; mappedItemId: string }[] = [];
    const seenPairs = new Set<string>();

    rowMappings.forEach(entry => {
      (entry.mappings || []).forEach(row => {
        if (!row?.originalName || !row?.mappedItemId) return;
        const norm = normalizeMatchText(row.originalName);
        if (!norm) return;

        if (!exactMap.has(norm)) exactMap.set(norm, new Map());
        const itemCounts = exactMap.get(norm)!;
        itemCounts.set(row.mappedItemId, (itemCounts.get(row.mappedItemId) || 0) + 1);

        const pairKey = `${norm}::${row.mappedItemId}`;
        if (!seenPairs.has(pairKey)) {
          seenPairs.add(pairKey);
          fuzzyEntries.push({ tokens: tokenizeMatchText(row.originalName), mappedItemId: row.mappedItemId });
        }
      });
    });

    return { exactMap, fuzzyEntries };
  }, [rowMappings]);

  // Smart match: exact historical match > closest fuzzy historical match > direct stock-item name match
  const findSmartMatch = (name: string): string => {
    if (!name) return "";
    const norm = normalizeMatchText(name);
    if (!norm) return "";

    // 1. Exact text seen before — use whichever item was chosen most often for it
    const exactCounts = matchHistory.exactMap.get(norm);
    if (exactCounts && exactCounts.size > 0) {
      let bestItemId = "";
      let bestCount = 0;
      exactCounts.forEach((count, itemId) => {
        if (count > bestCount) { bestCount = count; bestItemId = itemId; }
      });
      if (bestItemId) return bestItemId;
    }

    // 2. Closest similarly-worded historical match (needs decent word overlap, not just one shared word)
    const queryTokens = tokenizeMatchText(name);
    let bestScore = 0;
    let bestOverlap = 0;
    let bestHistItemId = "";
    matchHistory.fuzzyEntries.forEach(entry => {
      const { score, overlap } = scoreTokenSimilarity(queryTokens, entry.tokens);
      if (score > bestScore) { bestScore = score; bestOverlap = overlap; bestHistItemId = entry.mappedItemId; }
    });
    if (bestHistItemId && bestScore >= 0.6 && bestOverlap >= 2) return bestHistItemId;

    // 3. Never seen before — fall back to direct stock item name match
    return findFuzzyMatch(name);
  };

  // Excel parsing
  const handleExcelUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setFileName(file.name);
    setActiveSheetId("sheet_" + Date.now());
    // Cleared synchronously, in the same tick as the new sheet id above -
    // parsing this file happens inside FileReader's async onload below, and
    // the debounced auto-save effect (keyed off activeSheetId/uploadedRows)
    // can otherwise fire on the *previous* sheet's still-in-state rows
    // before parsing finishes, silently saving the old sheet's content under
    // the new sheet's id (exactly what caused every upload to end up with
    // identical content - confirmed live 24-Aug-2026).
    setUploadedRows([]);
    setOriginalExcelData([]);

    const reader = new FileReader();
    reader.onload = (evt) => {
      try {
        const bstr = evt.target?.result;
        const workbook = XLSX.read(bstr, { type: "binary" });
        const sheetName = workbook.SheetNames[0];
        const worksheet = workbook.Sheets[sheetName];
        const rawData: any[] = XLSX.utils.sheet_to_json(worksheet, { defval: "" });

        // Excel's own idea of a sheet's "used range" can extend far past the
        // real data (e.g. someone once applied formatting/borders to a whole
        // row or column) - sheet_to_json then pads every row with dozens of
        // blank-string columns that were never real content, which can bloat
        // this file's saved size well past the server's request-size limit
        // for no reason. Drop any column that's blank in every row, and any
        // row that's blank in every remaining column, before this becomes
        // state or gets uploaded.
        const meaningfulKeys = new Set<string>();
        rawData.forEach(row => {
          Object.keys(row).forEach(k => {
            if (String(row[k]).trim() !== "") meaningfulKeys.add(k);
          });
        });
        const data: any[] = rawData
          .map(row => {
            const trimmedRow: any = {};
            meaningfulKeys.forEach(k => { trimmedRow[k] = row[k]; });
            return trimmedRow;
          })
          .filter(row => Object.values(row).some(v => String(v).trim() !== ""));

        setOriginalExcelData(data);

        // Buyer is left unassigned here - the file name must never be used
        // as/to auto-create an Institute. User picks the real Buyer/Institute
        // manually from the Associated Buyer dropdown (sourced from the
        // Sellers/Institute directory).
        setSelectedBuyerId("");
        setBuyerSearchQuery("");

        // Try to parse rows and match headers
        const parsedRows: UploadedRow[] = data.map((row: any, index) => {
          // Find item name case-insensitively
          const originalName = row["Item Name"] || row["item name"] || row["Item"] || row["item"] || row["Name"] || row["name"] || row["Particulars"] || row["particulars"] || Object.values(row)[0] || "";
          // Find quantity case-insensitively
          const qty = Number(row["Item count"] || row["Quantity"] || row["quantity"] || row["Qty"] || row["qty"] || row["Qty Required"] || row["Req Qty"] || 0);
          // Find rate/price case-insensitively
          const rate = Number(row["Rate"] || row["rate"] || row["Price"] || row["price"] || row["Quote Rate"] || 0);

          // Not applied automatically anymore - kept as a suggestion the user
          // must explicitly click to accept (see the "Suggested" chip below
          // the item-mapping input), rather than silently pre-filling
          // mappedItemId with a guess that might be wrong.
          const suggestedItemId = findSmartMatch(String(originalName));

          return {
            index,
            originalName: String(originalName),
            qty,
            rate,
            mappedItemId: "",
            firmCode: "",
            gemLink: "",
            availGemStock: 0,
            minQty: 1,
            suggestedItemId: suggestedItemId || undefined
          };
        });

        setUploadedRows(parsedRows);
      } catch (err) {
        console.error("Error parsing excel file:", err);
        alert("Failed to parse the Excel file. Please check the console for details.");
      }
    };
    reader.readAsBinaryString(file);
  };

  // Shared with handleExcelUpload's per-row mapping: given a stock item's id
  // (already known exactly here, since the user picked it directly - no
  // fuzzy name matching needed), pull firm/rate/stock/min-qty from the
  // matching listing the same way an uploaded row would.
  const buildAutoMapFields = (mappedItemId: string, rateOverride?: number) => {
    let firmCode = "";
    let gemLink = "";
    let availGemStock = 0;
    let minQty = 1;
    let finalRate = rateOverride || 0;

    if (mappedItemId) {
      const matchedListing = listings.find(lst => lst.itemId === mappedItemId);
      if (matchedListing) {
        firmCode = matchedListing.firmCode;
        gemLink = matchedListing.gemLink || "";
        minQty = matchedListing.minQty || 1;
        if (!finalRate) finalRate = matchedListing.rate;
        availGemStock = matchedListing.availGemStock || 0;
      }
    }
    return { firmCode, gemLink, availGemStock, minQty, rate: finalRate };
  };

  const handleCreateSheetFromScratch = (sheetName: string, selectedItems: { item: any; qty: number }[]) => {
    setFileName(sheetName);
    setActiveSheetId("sheet_" + Date.now());

    // Same auto-buyer-creation behavior as an Excel upload's filename.
    let buyerId = "";
    const existingBuyer = buyers.find(b => b.name.toLowerCase() === sheetName.toLowerCase());
    if (existingBuyer) {
      buyerId = existingBuyer.id;
    } else {
      const newBuyer: Buyer = { id: "buyer_" + Date.now(), name: sheetName, createdAt: new Date().toISOString() };
      saveBuyers([...buyers, newBuyer]);
      buyerId = newBuyer.id;
    }
    setSelectedBuyerId(buyerId);
    setBuyerSearchQuery(sheetName);

    // Synthetic "as if uploaded" rows - keeps Download Filled Excel (which
    // reads originalExcelData) working exactly the same as for a real upload.
    setOriginalExcelData(selectedItems.map(({ item, qty }) => ({
      "Item Name": item.itemName,
      "Quantity": qty
    })));

    setUploadedRows(selectedItems.map(({ item, qty }, index) => {
      const mapped = buildAutoMapFields(item._id);
      return {
        index,
        originalName: item.itemName,
        qty,
        rate: mapped.rate,
        mappedItemId: item._id,
        firmCode: mapped.firmCode,
        gemLink: mapped.gemLink,
        availGemStock: mapped.availGemStock,
        minQty: mapped.minQty
      };
    }));

    setShowBuildSheetModal(false);
  };

  // Add one requirement row by hand to the open sheet (item the client asked for
  // later / missed in their Excel). It is appended to originalExcelData under the
  // sheet's own item-name / quantity columns, so Download Filled Excel and the
  // auto-save treat it exactly like an uploaded row.
  const [newRowName, setNewRowName] = useState("");
  const [newRowQty, setNewRowQty] = useState("");
  const [showAddRow, setShowAddRow] = useState(false);
  const handleAddManualRow = () => {
    const name = newRowName.trim();
    const qty = Number(newRowQty) || 0;
    if (!name) { alert("Type the item name"); return; }
    if (qty <= 0) { alert("Type the quantity"); return; }
    const first = originalExcelData[0] || {};
    const keys = Object.keys(first);
    const pick = (cands: string[], fallback: string) => cands.find(k => k in first) || fallback;
    const nameKey = pick(["Item Name", "item name", "Item", "item", "Name", "name", "Particulars", "particulars"], keys[0] || "Item Name");
    const qtyKey = pick(["Item count", "Quantity", "quantity", "Qty", "qty", "Qty Required", "Req Qty"], "Quantity");
    const index = Math.max(originalExcelData.length, ...uploadedRows.map(r => r.index + 1));
    const orig: Record<string, any> = {};
    keys.forEach(k => { orig[k] = ""; });
    orig[nameKey] = name;
    orig[qtyKey] = qty;
    setOriginalExcelData(prev => {
      const next = [...prev];
      next[index] = orig;
      for (let i = 0; i < index; i++) if (!next[i]) next[i] = {};
      return next;
    });
    const suggestedItemId = findSmartMatch(name);
    setUploadedRows(prev => [
      ...prev,
      { index, originalName: name, qty, rate: 0, mappedItemId: "", firmCode: "", gemLink: "", availGemStock: 0, minQty: 1, suggestedItemId: suggestedItemId || undefined },
    ]);
    setNewRowName("");
    setNewRowQty("");
  };

  const handleClearSheet = () => {
    setActiveSheetId("");
    setUploadedRows([]);
    setFileName("");
    setOriginalExcelData([]);
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  const handleDeleteSheet = (sheetId: string) => {
    if (!confirm("Are you sure you want to delete this sheet from the library?")) return;

    fetch("/api/gem-sync?action=delete_sheet", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: sheetId })
    })
      .then(() => {
        setSheets(prev => prev.filter(s => s.id !== sheetId));
        setRowMappings(prev => prev.filter(rm => rm.sheetId !== sheetId));
        if (activeSheetId === sheetId) {
          handleClearSheet();
        }
        alert("✓ Sheet deleted successfully from shared database.");
      })
      .catch(err => console.error("Error deleting sheet:", err));
  };

  // Add Buyer helper
  const handleAddBuyer = () => {
    if (!newBuyerName.trim()) return;
    const newBuyer: Buyer = {
      id: "buyer_" + Date.now(),
      name: newBuyerName.trim(),
      createdAt: new Date().toISOString()
    };
    saveBuyers([...buyers, newBuyer]);
    setSelectedBuyerId(newBuyer.id);
    setNewBuyerName("");
  };

  // Filtered Buyers list for Autocomplete
  const filteredBuyers = useMemo(() => {
    if (!buyerSearchQuery.trim()) return buyers;
    return buyers.filter(b => b.name.toLowerCase().includes(buyerSearchQuery.toLowerCase()));
  }, [buyers, buyerSearchQuery]);

  // Duplicate cleanup is now review-then-confirm, not a blind one-click
  // delete: "Clean Duplicates" opens a preview of exactly which listings
  // would go (and which one each is a duplicate of), and only the ids the
  // user actually confirms in that modal ever get deleted.
  const [showDuplicatesPreview, setShowDuplicatesPreview] = useState(false);
  const [duplicatesPreview, setDuplicatesPreview] = useState<(FirmItemListing & { keptId: string })[]>([]);
  const [loadingDuplicatesPreview, setLoadingDuplicatesPreview] = useState(false);
  const [deletingDuplicates, setDeletingDuplicates] = useState(false);

  const handlePreviewDuplicates = async () => {
    setLoadingDuplicatesPreview(true);
    try {
      const res = await fetch("/api/gem-sync?previewDuplicates=1");
      const data = await res.json();
      setDuplicatesPreview(Array.isArray(data.duplicates) ? data.duplicates : []);
      setShowDuplicatesPreview(true);
    } catch (err) {
      console.error("Failed to preview duplicates:", err);
      alert("Failed to load duplicate preview. Check console for details.");
    } finally {
      setLoadingDuplicatesPreview(false);
    }
  };

  const handleConfirmDeleteDuplicates = async () => {
    if (duplicatesPreview.length === 0) return;
    setDeletingDuplicates(true);
    try {
      const ids = duplicatesPreview.map(d => d.id);
      const res = await fetch("/api/gem-sync?action=cleanup_duplicates", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids }),
      });
      const data = await res.json();
      if (!data.success) throw new Error(data.error || "Delete failed");
      setListings(prev => prev.filter(l => !ids.includes(l.id)));
      setShowDuplicatesPreview(false);
      setDuplicatesPreview([]);
      alert(`✓ Removed ${data.removedCount || ids.length} duplicate listing(s).`);
    } catch (err) {
      console.error("Failed to delete duplicates:", err);
      alert("Failed to delete duplicates. Check console for details.");
    } finally {
      setDeletingDuplicates(false);
    }
  };

  // Filtered Listings for Master List (Sorted by item name to group duplicates consecutively)
  const filteredMasterListings = useMemo(() => {
    // Dedup by (itemId/itemName + firmCode + GeM Link) - a firm can
    // legitimately carry more than one listing for the same item under
    // different Product IDs, so item+firm alone is NOT a unique key here;
    // keying on item+firm only collapsed every such pair down to whichever
    // one had the latest date, silently hiding the others from Master List
    // even though their gem_listings documents (and everSynced: true) were
    // perfectly real. This only collapses genuine duplicates - same item,
    // same firm, same link - which is what "Clean Duplicates" targets.
    // Listings with no link at all (pre-tracking data) still fall back to
    // item+firm so those old duplicates keep collapsing as before.
    const seen = new Map<string, FirmItemListing>();
    for (const lst of listings) {
      if (!lst) continue;
      const itemKey = (lst.itemId || lst.itemName || "").toString().trim().toLowerCase();
      const firmKey = (lst.firmCode || "").toString().trim().toLowerCase();
      const linkKey = (lst.gemLink || "").toString().trim().toLowerCase();
      const key = `${itemKey}::${firmKey}::${linkKey}`;

      if (!seen.has(key)) {
        seen.set(key, lst);
      } else {
        const existing = seen.get(key)!;
        const hasMoreInfo = !existing.gemLink && lst.gemLink;
        const isNewer = new Date(lst.date || 0).getTime() > new Date(existing.date || 0).getTime();
        if (hasMoreInfo || isNewer) {
          seen.set(key, lst);
        }
      }
    }
    // Master List only ever shows CONFIRMED-live data (see everSynced on
    // FirmItemListing) - a listing whose very first Update Stock/Push to
    // Stock hasn't been synced yet has nothing confirmed to show. Listings
    // from before this tracking existed have everSynced undefined, treated
    // as already-confirmed so nothing historical disappears.
    let list = Array.from(seen.values()).filter(lst => lst.everSynced !== false);

    const itemQuery = masterItemSearch.trim().toLowerCase();
    const firmQuery = masterFirmSearch.trim().toLowerCase();
    const urlQuery = masterUrlSearch.trim().toLowerCase();

    if (itemQuery || firmQuery || urlQuery) {
      list = list.filter(lst => {
        const buyerName = buyers.find(b => b.id === lst.buyerId)?.name || "";
        const inventoryItem = allItemsList.find(i => i._id === lst.itemId);
        const firmName = companies.find(c => c.firmCode === lst.firmCode)?.firmName || "";
        
        const matchesItem = !itemQuery || 
          lst.itemName.toLowerCase().includes(itemQuery) || 
          (inventoryItem?.sku && inventoryItem.sku.toLowerCase().includes(itemQuery)) ||
          buyerName.toLowerCase().includes(itemQuery);
          
        const matchesFirm = !firmQuery || 
          lst.firmCode.toLowerCase().includes(firmQuery) || 
          firmName.toLowerCase().includes(firmQuery);
          
        const matchesUrl = !urlQuery || 
          (lst.gemLink && lst.gemLink.toLowerCase().includes(urlQuery));
          
        return matchesItem && matchesFirm && matchesUrl;
      });
    }
    return [...list].sort((a, b) => a.itemName.localeCompare(b.itemName));
  }, [listings, masterItemSearch, masterFirmSearch, masterUrlSearch, buyers, allItemsList, companies]);

  // Renders only this many Master List rows at a time.
  const MASTER_PAGE_SIZE = 20;
  const [visibleMasterCount, setVisibleMasterCount] = useState(MASTER_PAGE_SIZE);
  useEffect(() => {
    setVisibleMasterCount(MASTER_PAGE_SIZE);
  }, [masterItemSearch, masterFirmSearch, masterUrlSearch]);
  const visibleMasterListings = useMemo(
    () => filteredMasterListings.slice(0, visibleMasterCount),
    [filteredMasterListings, visibleMasterCount]
  );

  // Pre-calculate rowSpan indexes for visually merging identical items -
  // computed off the currently-visible (paginated) slice only, so a group
  // never appears to merge with rows sitting on a page that isn't rendered.
  const masterRowSpans = useMemo(() => {
    const spans: number[] = [];
    let i = 0;
    while (i < visibleMasterListings.length) {
      let span = 1;
      while (
        i + span < visibleMasterListings.length &&
        visibleMasterListings[i].itemName === visibleMasterListings[i + span].itemName
      ) {
        span++;
      }
      spans[i] = span;
      for (let j = 1; j < span; j++) {
        spans[i + j] = 0;
      }
      i += span;
    }
    return spans;
  }, [visibleMasterListings]);

  // Filtered Sheets for Sheet Library (Search query + Current/Completed filter)
  const filteredSheets = useMemo(() => {
    return sheets.filter(sheet => {
      const q = librarySearchQuery.toLowerCase().trim();
      const matchedOpt = allBuyerOptions.find(b => b.id === sheet.selectedBuyerId || b.name === sheet.selectedBuyerId);
      const buyerName = matchedOpt?.name || sheet.selectedBuyerId || "";

      const matchesQuery = !q ||
        sheet.fileName.toLowerCase().includes(q) ||
        buyerName.toLowerCase().includes(q);

      const matchesStatus =
        sheetStatusFilter === "all" ? true :
        sheetStatusFilter === "completed" ? !!sheet.isCompleted :
        !sheet.isCompleted;

      return matchesQuery && matchesStatus;
    });
  }, [sheets, librarySearchQuery, sheetStatusFilter, allBuyerOptions]);

  // Check Duplicate Rate Warnings - looks up only this item's own listings
  // (via listingsByItemId) instead of scanning the entire Master List.
  const checkDuplicateRateWarning = (itemId: string, currentRate: number, currentFirmCode: string) => {
    if (!itemId || !currentRate) return null;

    const otherListingWithDiffRate = (listingsByItemId.get(itemId) || []).find(lst => lst.rate !== currentRate);

    if (otherListingWithDiffRate) {
      return {
        rate: otherListingWithDiffRate.rate,
        firmCode: otherListingWithDiffRate.firmCode,
        message: `Warning: This item is listed at ₹${otherListingWithDiffRate.rate} in ${otherListingWithDiffRate.firmCode}`
      };
    }
    return null;
  };

  const formatDate = (dateInput: Date | string) => formatDMY(dateInput);

  // Lookup last quote hint for returning buyer - both lookups now go through
  // the pre-built maps (itemsById, rateHistoryByBuyerAndItemName,
  // listingsByItemId) instead of scanning rateHistory/listings/allItemsList
  // in full for every row on every render.
  const getLastQuotedHint = (itemId: string, buyerId: string) => {
    if (!itemId || !buyerId) return null;

    const itemName = itemsById.get(itemId)?.itemName;
    const matches = (rateHistoryByBuyerAndItemName.get(`${buyerId}::${itemName}`) || [])
      .slice()
      .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());

    if (matches.length > 0) {
      return {
        rate: matches[0].newRate,
        minQty: matches[0].newMinQty,
        date: formatDate(matches[0].timestamp)
      };
    }

    // Fallback to listings created by this buyer
    const listingMatches = (listingsByItemId.get(itemId) || [])
      .filter(lst => lst.buyerId === buyerId)
      .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());

    if (listingMatches.length > 0) {
      return {
        rate: listingMatches[0].rate,
        minQty: listingMatches[0].minQty,
        date: formatDate(listingMatches[0].date)
      };
    }

    return null;
  };

  // Resolve unmatched item inline
  const saveUnmatchedItem = (rowIndex: number) => {
    if (!newUnmatchedItem.name.trim()) {
      alert("Please enter a valid Item Name.");
      return;
    }
    if (!newUnmatchedItem.firmCode) {
      alert("Please select a Firm.");
      return;
    }

    if (newUnmatchedItem.gemLink && newUnmatchedItem.gemLink.trim() !== "") {
      const trimmedLink = newUnmatchedItem.gemLink.trim();
      // Master List is buyer-agnostic (one entry per firm+item, reusable for
      // any buyer's quote - see findMatchingListing) - the same GeM link
      // under the same firm is a real duplicate regardless of which buyer's
      // sheet this happens to be.
      const duplicateLink = listings.find(lst =>
        lst.firmCode === newUnmatchedItem.firmCode &&
        lst.gemLink &&
        lst.gemLink.trim() === trimmedLink
      );

      if (duplicateLink) {
        alert(`❌ Duplicate GeM Link! The link is already registered for this firm under item: "${duplicateLink.itemName}".`);
        return;
      }
    }

    const rateVal = parseFloat(newUnmatchedItem.rate);
    const minQtyVal = parseInt(newUnmatchedItem.minQty) || 1;

    if (isNaN(rateVal) || rateVal <= 0) {
      alert("Please enter a valid rate.");
      return;
    }

    // 1. Create dynamic/custom Item
    const nextSkuNum = 1100 + stockItems.length + customItems.length;
    const newCustomItem = {
      _id: "custom_" + Date.now(),
      sku: "S" + nextSkuNum,
      itemName: newUnmatchedItem.name.trim(),
      category: "General",
      unit: "pcs",
      currentStock: 0,
      location: "Console Upload"
    };

    const updatedCustomItems = [...customItems, newCustomItem];
    saveCustomItems(updatedCustomItems);

    // 2. Create Listing Row immediately
    const buyerObj = buyers.find(b => b.id === selectedBuyerId);
    const newListing: FirmItemListing = {
      id: "listing_" + Date.now(),
      firmCode: newUnmatchedItem.firmCode,
      itemId: newCustomItem._id,
      itemName: newCustomItem.itemName,
      gemLink: newUnmatchedItem.gemLink.trim(),
      rate: rateVal,
      availGemStock: 0,
      minQty: minQtyVal,
      status: "Pending",
      buyerId: selectedBuyerId,
      date: new Date().toISOString()
    };

    applyListingsLocally([...listings, newListing]);
    persistListingUpsert(newListing);

    // 3. Write initial entry to RateHistory
    const newHistory: RateHistory = {
      id: "hist_" + Date.now(),
      listingId: newListing.id,
      itemName: newCustomItem.itemName,
      buyerId: selectedBuyerId,
      buyerName: buyerObj?.name || "Unknown Buyer",
      oldRate: 0,
      newRate: rateVal,
      oldMinQty: 0,
      newMinQty: minQtyVal,
      reason: "Initial quote (organically added from upload)",
      timestamp: new Date().toISOString()
    };

    saveRateHistory([...rateHistory, newHistory]);

    // 4. Update the UploadedRow mapping in state
    setUploadedRows(prev => prev.map(row => {
      if (row.index === rowIndex) {
        return {
          ...row,
          mappedItemId: newCustomItem._id,
          firmCode: newUnmatchedItem.firmCode,
          gemLink: newUnmatchedItem.gemLink.trim(),
          minQty: minQtyVal,
          rate: rateVal,
          availGemStock: 0
        };
      }
      return row;
    }));

    // Reset resolution states
    setUnmatchedIndex(null);
    setNewUnmatchedItem({
      name: "",
      firmCode: "",
      gemLink: "",
      rate: "",
      minQty: "1"
    });
  };

  // Finds the Master List entry a row's current Firm/Item (falling back to
  // GeM Link) already identifies - shared by OK Link (link to it, no write)
  // and proposeListingRevision (revise it) below. Same identity rule as
  // resolveRowListing, but ignores row.linkedListingId - callers here are
  // specifically looking for what the row's CURRENT fields point at, not
  // what it was previously linked to. Buyer-agnostic, same as everywhere
  // else - Master List is a firm's item->GeM-link mapping, not tied to any
  // one buyer.
  const findMatchingListing = (row: UploadedRow): FirmItemListing | undefined => {
    if (!row.firmCode) return undefined;
    const trimmedLink = row.gemLink ? row.gemLink.trim() : "";
    return (
      listings.find(lst => lst.itemId === row.mappedItemId && lst.firmCode === row.firmCode && !!row.mappedItemId) ||
      (trimmedLink
        ? listings.find(lst => lst.firmCode === row.firmCode && lst.gemLink && lst.gemLink.trim() === trimmedLink)
        : undefined)
    );
  };

  // "Update Stock"/"Push to Stock" PROPOSE a revision rather than writing it
  // straight into Master List's confirmed fields - see pendingRevision on
  // FirmItemListing. The listing document itself is created/updated
  // immediately (Sync Checklist/"Sync to GeM" need something to act on), but
  // its confirmed firmCode/rate/availGemStock/minQty stay untouched - "Sync
  // to GeM" pushes the STAGED values, and only once that sync is confirmed
  // (toggleSyncStatus, or the extension's mark_listing_synced) do they get
  // promoted into the confirmed fields Master List/Excel quoting read from.
  // Returns false (and alerts) if required fields are missing, so callers
  // know not to also mark the row completed.
  const proposeListingRevision = (row: UploadedRow): boolean => {
    if (!row.mappedItemId) {
      alert("Please select or create an Item mapping first.");
      return false;
    }
    if (!row.firmCode) {
      alert("Please select a Firm.");
      return false;
    }
    if (!row.rate || row.rate <= 0) {
      alert("Please enter a valid rate/quote amount.");
      return false;
    }

    const matchedItemObj = allItemsList.find(i => i._id === row.mappedItemId);
    const buyerObj = buyers.find(b => b.id === selectedBuyerId);

    // Read off the original sheet row the same way handleAddNewLink does, so
    // both checklists end up showing the identical line for the same item.
    const origRow = originalExcelData[row.index] || {};
    const sheetContext = {
      spec: (origRow["Specification"] || origRow["specification"] || origRow["Spec"] || origRow["spec"] || "") || undefined,
      remark: (origRow["Remark"] || origRow["remark"] || "") || undefined,
      requiredQty: row.qty,
      unit: (origRow["Unit"] || origRow["unit"] || "") || undefined,
      sheetName: fileName || undefined,
      sheetId: activeSheetId || undefined,
    };

    const pendingRevision = {
      firmCode: row.firmCode,
      rate: row.rate,
      availGemStock: row.availGemStock || 0,
      minQty: row.minQty || 1,
    };

    const existing = findMatchingListing(row);

    if (existing) {
      const revisedListing: FirmItemListing = { ...existing, ...sheetContext, gemLink: row.gemLink || existing.gemLink, status: "Pending" as const, pendingRevision };
      const updatedListings = listings.map(lst => lst.id === existing.id ? revisedListing : lst);
      applyListingsLocally(updatedListings);
      persistListingUpsert(revisedListing);
      stampLinkedListing(row.index, existing.id);
      return true;
    }

    // Brand new item+firm - confirmed fields are seeded the same as the
    // pending revision (they're not shown anywhere until everSynced flips
    // true, so what they hold meanwhile doesn't matter).
    const newListing: FirmItemListing = {
      id: "listing_" + Date.now() + "_" + row.index,
      firmCode: row.firmCode,
      itemId: row.mappedItemId,
      itemName: matchedItemObj?.itemName || row.originalName,
      gemLink: row.gemLink || "",
      rate: row.rate,
      availGemStock: row.availGemStock || 0,
      minQty: row.minQty || 1,
      status: "Pending",
      buyerId: selectedBuyerId,
      date: new Date().toISOString(),
      everSynced: false,
      pendingRevision,
      ...sheetContext
    };

    applyListingsLocally([...listings, newListing]);
    persistListingUpsert(newListing);
    stampLinkedListing(row.index, newListing.id);

    const newHistory: RateHistory = {
      id: "hist_" + Date.now() + "_" + row.index,
      listingId: newListing.id,
      itemName: matchedItemObj?.itemName || row.originalName,
      buyerId: selectedBuyerId,
      buyerName: buyerObj?.name || "Unknown Buyer",
      oldRate: 0,
      newRate: row.rate,
      oldMinQty: 0,
      newMinQty: row.minQty || 1,
      reason: "Initial Upload Quote",
      timestamp: new Date().toISOString()
    };

    saveRateHistory([...rateHistory, newHistory]);
    return true;
  };

  // A Variant Group is quoted against ONE GeM listing, so OK Link / Update
  // Stock / Add New Link on any of its rows settles the whole group - the
  // other variants have nothing left to decide, and leaving them in
  // Uncompleted would have someone chasing a link that is already dealt with.
  const rowsInScopeOf = (rows: UploadedRow[], rowIndex: number) => {
    const groupId = rows.find(r => r.index === rowIndex)?.variantGroupId;
    return (r: UploadedRow) => r.index === rowIndex || (!!groupId && r.variantGroupId === groupId);
  };

  // Stamps which exact Master List entry a row (and its whole Variant Group,
  // which settles together - see rowsInScopeOf above) is now linked to, so
  // getRowMasterListingStatus can check that one document directly instead of
  // re-deriving a match every render. Clears any stale New Upload Link
  // stamp - a row can only genuinely be linked to one or the other at a time.
  const stampLinkedListing = (rowIndex: number, listingId: string) => {
    setUploadedRows(prev => {
      const inScope = rowsInScopeOf(prev, rowIndex);
      return prev.map(r => (inScope(r) ? { ...r, linkedListingId: listingId, linkedNewLinkEntryId: undefined } : r));
    });
  };

  const stampLinkedNewLinkEntry = (rowIndex: number, entryId: string) => {
    setUploadedRows(prev => {
      const inScope = rowsInScopeOf(prev, rowIndex);
      return prev.map(r => (inScope(r) ? { ...r, linkedNewLinkEntryId: entryId, linkedListingId: undefined } : r));
    });
  };

  const setRowCompleted = (rowIndex: number, completed: boolean) => {
    setUploadedRows(prev => {
      const inScope = rowsInScopeOf(prev, rowIndex);
      return prev.map(r => {
        if (!inScope(r)) return r;
        return {
          ...r,
          isCompleted: completed,
          completedBy: completed ? (currentUsername || "Unknown") : undefined,
          completedAt: completed ? new Date().toISOString() : undefined,
          // Mutually exclusive with Not Available, same as toggleRowNotAvailable
          // already enforces the other way (marking Not Available clears
          // isCompleted) - without this, a row once marked Not Available and
          // later properly OK'd/Update Stock'd stayed stuck with
          // notAvailable:true, which silently blanks Comment/Rate/Firm/GeM
          // Link in the exported Excel (see buildFilledExcelData's isQuotable
          // check) even though the checklist showed it fully mapped/synced.
          ...(completed ? { notAvailable: false, notAvailableBy: undefined, notAvailableAt: undefined } : {}),
        };
      });
    });
  };

  // "GeM Link Not Available" - this item genuinely has no listing on GeM to
  // link to, so it can never be actioned via OK Link/Update Stock/New Link.
  // Pulls it out of Uncompleted into its own Not Available tab (still shows
  // in All) instead of leaving it stuck in Uncompleted forever. Mutually
  // exclusive with isCompleted - marking one clears the other.
  const toggleRowNotAvailable = (rowIndex: number) => {
    setUploadedRows(prev => prev.map(r => {
      if (r.index !== rowIndex) return r;
      const nowNotAvailable = !r.notAvailable;
      return {
        ...r,
        notAvailable: nowNotAvailable,
        notAvailableBy: nowNotAvailable ? (currentUsername || "Unknown") : undefined,
        notAvailableAt: nowNotAvailable ? new Date().toISOString() : undefined,
        isCompleted: nowNotAvailable ? false : r.isCompleted,
        completedBy: nowNotAvailable ? undefined : r.completedBy,
        completedAt: nowNotAvailable ? undefined : r.completedAt,
        // Marking it Not Available means there's genuinely nothing to link to,
        // so Firm/Rate/Stock/Min Qty/GeM Link would all be stale/meaningless
        // leftovers - clear them back to the same blank state a fresh row starts at.
        ...(nowNotAvailable
          ? { firmCode: "", rate: 0, availGemStock: 0, minQty: 1, gemLink: "", linkedListingId: undefined, linkedNewLinkEntryId: undefined }
          : {}),
      };
    }));
  };

  // Manual "Link Issue" flag - the link looks fine on paper (mapped, rate
  // filled, etc) but doesn't actually work on live GeM (not L1, cart-add
  // fails for the buyer...). Purely a human note, so unlike notAvailable it
  // doesn't touch any of the row's other fields or its Completed status.
  // Cycles on click: (none) -> flagged -> resolved -> flagged again - so the
  // same link can be re-flagged if the issue comes back after being marked
  // solved, instead of the flag just disappearing for good.
  const cycleRowLinkIssue = (rowIndex: number) => {
    setUploadedRows(prev => prev.map(r => {
      if (r.index !== rowIndex) return r;
      if (r.linkIssueStatus === "flagged") {
        // Mark solved - keeps who/when it was flagged and the reason, just
        // adds who/when it was resolved, so the history stays readable.
        return {
          ...r,
          linkIssueStatus: "resolved",
          linkIssueResolvedBy: currentUsername || "Unknown",
          linkIssueResolvedAt: new Date().toISOString(),
        };
      }
      if (r.linkIssueStatus === "resolved") {
        // Re-flag - the issue is back, so it's a fresh flagged record again.
        return {
          ...r,
          linkIssueStatus: "flagged",
          linkIssueBy: currentUsername || "Unknown",
          linkIssueAt: new Date().toISOString(),
          linkIssueResolvedBy: undefined,
          linkIssueResolvedAt: undefined,
        };
      }
      // Never flagged - first flag.
      return {
        ...r,
        linkIssueStatus: "flagged",
        linkIssueBy: currentUsername || "Unknown",
        linkIssueAt: new Date().toISOString(),
      };
    }));
  };

  // Append-only record of every row action for the Summary dashboard's GeM
  // Sync report - fire-and-forget, never blocks the actual action on it.
  // Takes a loose {firmCode, qty, rate} shape rather than UploadedRow
  // specifically, since sync_stock_update/sync_new_link are logged from a
  // FirmItemListing/NewLinkChecklistEntry instead of an uploaded sheet row.
  const logGemAction = (
    type: "ok_link" | "update_stock" | "new_link" | "sync_stock_update" | "sync_new_link",
    context: { firmCode?: string; qty?: number; rate?: number },
    itemName: string
  ) => {
    fetch("/api/gem-sync?action=log_gem_action", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type,
        itemName,
        firmCode: context.firmCode,
        requiredQty: context.qty,
        rate: context.rate,
        by: currentUsername,
        sheetFileName: fileName,
      }),
    }).catch(err => console.error("Failed to log GeM action", err));
  };

  // "OK LINK" - the mapping/rate/firm already showing in the row matches an
  // EXISTING Master List entry exactly, nothing to change. This never
  // creates or revises a listing - it's purely a "this link is fine as-is"
  // confirmation: links the row to that entry (for the redo marker to track)
  // and marks it done. A row with no matching entry at all can't be OK'd -
  // that's what "Update Stock" is for (it creates one, once synced).
  const handleOkLink = (row: UploadedRow) => {
    const existing = findMatchingListing(row);
    if (!existing) {
      alert("This item has no Master List entry yet - first create one with 'Update Stock' (it appears in the Master List after sync).");
      return;
    }
    stampLinkedListing(row.index, existing.id);
    setRowCompleted(row.index, true);
    logGemAction("ok_link", row, allItemsList.find(i => i._id === row.mappedItemId)?.itemName || row.originalName);
  };

  // "UPDATE STOCK" - only enabled once the row's Rate/Stock/Min Qty (edited
  // directly in their columns) differ from what's already stored on this
  // item's existing Master List entry - proposes that revision (see
  // proposeListingRevision) rather than writing it into Master List's
  // confirmed fields right away.
  const handleUpdateStock = (row: UploadedRow) => {
    if (!proposeListingRevision(row)) return;
    setRowCompleted(row.index, true);
    logGemAction("update_stock", row, allItemsList.find(i => i._id === row.mappedItemId)?.itemName || row.originalName);
  };

  // "ADD NEW LINK" - this firm has no GeM listing for this item at all yet,
  // so there's nothing to link into the Master List. Pushes a checklist
  // entry instead, tracking what needs to be freshly listed on GeM.
  const handleAddNewLink = (row: UploadedRow) => {
    if (!row.firmCode) {
      alert("Please select a Firm first.");
      return;
    }
    // Blocked here rather than only at Publish time (buildListingFromNewLink)
    // - an unmapped row used to slip into the New Upload Link checklist and
    // only fail later with a confusing error deep in Publish/Push to Stock,
    // by which point it looked like a working checklist entry.
    if (!row.mappedItemId) {
      alert("❌ This row is not mapped to an inventory item - first select a real stock item in this row, then use 'Add New Link'.");
      return;
    }
    // A firm can carry more than one GeM listing for the same item under
    // different Product IDs - itemId+firmCode alone isn't a unique key, so
    // "this item+firm is already in Master List" is NOT by itself a reason to
    // block "New Link". Only block when there is truly nothing new being
    // proposed: the row is already tied to a specific listing (via
    // resolveRowListing, which checks row.linkedListingId first) AND its GeM
    // Link still matches that same listing's link untouched - in that exact
    // case "New Link" would just create a pointless duplicate checklist entry
    // for a link already fully represented in Master List, and Update Stock
    // is the right button instead. The moment the row's GeM Link has actually
    // been changed to a different Product ID, that's a genuinely new listing
    // for this firm and belongs in the New Upload Link checklist - it only
    // graduates into Master List once synced (see handlePushNewLinkToStock /
    // mark_new_link_published), same as any other brand-new item+firm.
    const existingListing = resolveRowListing(row);
    const currentLink = row.gemLink ? row.gemLink.trim() : "";
    if (existingListing && currentLink && currentLink === (existingListing.gemLink || "").trim()) {
      alert(
        `❌ This link is already saved in the Master List for this item under "${row.firmCode}".\n\n` +
        `To update things like Rate/Stock/Min Qty use the 'Update Stock' (✏️ orange) button - use 'New Link' (+) only when the GeM Link is genuinely new/different.`
      );
      return;
    }
    const matchedItemObj = row.mappedItemId ? allItemsList.find(i => i._id === row.mappedItemId) : null;
    const origRow = originalExcelData[row.index] || {};
    const spec = origRow["Specification"] || origRow["specification"] || origRow["Spec"] || origRow["spec"] || "";
    const remark = origRow["Remark"] || origRow["remark"] || "";
    const unit = origRow["Unit"] || origRow["unit"] || "";

    const newEntry: NewLinkChecklistEntry = {
      id: "newlink_" + Date.now() + "_" + row.index,
      firmCode: row.firmCode,
      itemName: matchedItemObj?.itemName || row.originalName,
      spec: spec || undefined,
      remark: remark || undefined,
      requiredQty: row.qty,
      unit: unit || undefined,
      rate: row.rate || undefined,
      mappedItemId: row.mappedItemId || undefined,
      // The GeM product this row was already mapped to on the sheet - for a
      // new upload that link is the marketplace listing to create our own
      // offer against, so it comes across as-is instead of being re-typed.
      gemLink: row.gemLink ? row.gemLink.trim() : undefined,
      minQty: row.minQty || 1,
      availGemStock: row.availGemStock || 0,
      sheetName: fileName || undefined,
      sheetId: activeSheetId || undefined,
      buyerId: selectedBuyerId,
      status: "Pending",
      date: new Date().toISOString()
    };

    applyNewLinkChecklistLocally([...newLinkChecklist, newEntry]);
    persistNewLinkEntryUpsert(newEntry);
    stampLinkedNewLinkEntry(row.index, newEntry.id);
    setRowCompleted(row.index, true);
    logGemAction("new_link", row, newEntry.itemName);
    alert("✓ Added to New Upload Link checklist.");
  };

  /**
   * The SYNC tick on a New Upload Link row means "this listing is now live on
   * GeM" - so it also puts the item into the Master List, rather than only
   * marking the checklist row done.
   *
   * It used to do just the latter, which meant an item was only in Master List
   * after two separate actions: "Push to Stock" here, then the SYNC tick over
   * in Stock Update. Ticking here now completes that in one step.
   *
   * Un-ticking sets the row (and its listing) back to Pending but does NOT
   * take everSynced back, exactly as un-ticking a Stock Update row behaves:
   * the listing really did go live at some point, so it stays in Master List.
   */
  const toggleNewLinkStatus = (id: string) => {
    const entry = newLinkChecklist.find(e => e.id === id);
    if (!entry) return;

    const writeEntry = (updated: NewLinkChecklistEntry) => {
      applyNewLinkChecklistLocally(newLinkChecklist.map(e => (e.id === id ? updated : e)));
      persistNewLinkEntryUpsert(updated);
    };
    const writeListing = (updated: FirmItemListing) => {
      applyListingsLocally(listings.map(l => (l.id === updated.id ? updated : l)));
      persistListingUpsert(updated);
    };

    // ---- Un-tick ----
    if (entry.status === "Synced") {
      writeEntry({ ...entry, status: "Pending" });
      const listing = findGraduatedListing(entry);
      if (listing && listing.status === "Synced") {
        writeListing({ ...listing, status: "Pending" });
      }
      return;
    }

    // ---- Tick ----
    const existing = findGraduatedListing(entry);
    if (existing) {
      // Already pushed to Stock Update - confirm THAT listing instead of
      // creating a second one for the same link. Same promotion of the parked
      // numbers that toggleSyncStatus does.
      writeListing(
        existing.pendingRevision
          ? {
              ...existing,
              firmCode: existing.pendingRevision.firmCode,
              rate: existing.pendingRevision.rate,
              availGemStock: existing.pendingRevision.availGemStock,
              minQty: existing.pendingRevision.minQty,
              pendingRevision: undefined,
              everSynced: true,
              status: "Synced",
            }
          : { ...existing, everSynced: true, status: "Synced" }
      );
      writeEntry({ ...entry, status: "Synced", pushedListingId: existing.id });
      logGemAction("sync_new_link", { firmCode: entry.firmCode, rate: entry.rate }, entry.itemName);
      return;
    }

    // Nothing graduated yet - build the Master List entry now, confirmed.
    // A row that can't produce a valid listing is NOT ticked: leaving it
    // ticked would claim it is in Master List when it isn't.
    const built = buildListingFromNewLink(entry, true);
    if ("error" in built) {
      alert(built.error);
      return;
    }
    const newListing = built.listing;

    applyListingsLocally([...listings, newListing]);
    persistListingUpsert(newListing);
    saveRateHistory([...rateHistory, newLinkRateHistory(entry, newListing)]);
    writeEntry({ ...entry, status: "Synced", pushedListingId: newListing.id });
    logGemAction("sync_new_link", { firmCode: entry.firmCode, rate: entry.rate }, entry.itemName);
  };

  const handleDeleteNewLinkEntry = (id: string) => {
    if (!confirm("Delete this entry from the New Upload Link checklist?")) return;
    applyNewLinkChecklistLocally(newLinkChecklist.filter(e => e.id !== id));
    persistNewLinkEntryDelete(id);
  };

  // Same Revise dialog Stock Update rows get, against a checklist entry
  // instead of a listing - the numbers arrive from the sheet, this is where
  // they get corrected before the entry graduates into the Master List.
  const handleOpenNewLinkRevision = (entry: NewLinkChecklistEntry) => {
    setNewLinkRevisionEntry(entry);
    setNewLinkRateValue(entry.rate ? String(entry.rate) : "");
    setNewLinkMinQtyValue(String(entry.minQty || 1));
    setNewLinkStockValue(String(entry.availGemStock || 0));
    setNewLinkGemLinkValue(entry.gemLink || "");
  };

  const handleSaveNewLinkRevision = () => {
    if (!newLinkRevisionEntry) return;

    const rateVal = parseFloat(newLinkRateValue);
    if (isNaN(rateVal) || rateVal <= 0) {
      alert("Please enter a valid rate.");
      return;
    }
    const minQtyVal = parseInt(newLinkMinQtyValue) || 1;
    const stockVal = parseInt(newLinkStockValue) || 0;
    const linkVal = newLinkGemLinkValue.trim();

    // Same duplicate rule handleSaveRevision applies to the Master List: one
    // product page per firm (buyer-agnostic), across both checklists.
    if (linkVal) {
      const dupListing = listings.find(lst =>
        lst.firmCode === newLinkRevisionEntry.firmCode &&
        lst.gemLink &&
        lst.gemLink.trim() === linkVal
      );
      if (dupListing) {
        alert(`❌ Duplicate GeM Link! This link is already in this firm's Stock Update checklist - item: "${dupListing.itemName}".`);
        return;
      }
      const dupEntry = newLinkChecklist.find(e =>
        e.id !== newLinkRevisionEntry.id &&
        e.firmCode === newLinkRevisionEntry.firmCode &&
        e.buyerId === newLinkRevisionEntry.buyerId &&
        e.gemLink &&
        e.gemLink.trim() === linkVal
      );
      if (dupEntry) {
        alert(`❌ Duplicate GeM Link! This link is already in this checklist - item: "${dupEntry.itemName}".`);
        return;
      }
    }

    const revisedEntry: NewLinkChecklistEntry = { ...newLinkRevisionEntry, rate: rateVal, minQty: minQtyVal, availGemStock: stockVal, gemLink: linkVal };
    applyNewLinkChecklistLocally(newLinkChecklist.map(e => e.id === newLinkRevisionEntry.id ? revisedEntry : e));
    persistNewLinkEntryUpsert(revisedEntry);
    setNewLinkRevisionEntry(null);
  };

  // "PUSH TO STOCK" - the new listing now genuinely exists on GeM (its URL is
  // saved on this row), so the entry graduates out of this to-do checklist
  // into the real Master List / Stock Update checklist, landing there exactly
  // as it would have if it had been linked from the Requirement Mapping
  // Console in the first place.
  // The listing a New Upload Link entry has already graduated into, if any -
  // by the id stamped at graduation, falling back to the same firm+link match
  // "Push to Stock" treats as a duplicate (an entry pushed before
  // pushedListingId existed, or one re-created by hand, still resolves).
  const findGraduatedListing = (entry: NewLinkChecklistEntry): FirmItemListing | undefined => {
    if (entry.pushedListingId) {
      const byId = listings.find(lst => lst.id === entry.pushedListingId);
      if (byId) return byId;
    }
    const link = (entry.gemLink || "").trim();
    if (!link) return undefined;
    return listings.find(lst => lst.firmCode === entry.firmCode && (lst.gemLink || "").trim() === link);
  };

  /**
   * Validates a New Upload Link entry and builds the listing it becomes, or
   * returns the reason it can't graduate yet. Shared by "Push to Stock" and
   * the SYNC tick so both refuse for the same reasons and produce the same row.
   *
   * `confirmed` is the whole difference between the two paths. Push to Stock
   * hands the row over to Stock Update still awaiting its sync tick, so the
   * numbers sit in pendingRevision and everSynced stays false - it is not in
   * Master List yet. Ticking SYNC here says the listing is already live on
   * GeM, so it lands confirmed and shows in Master List straight away.
   */
  const buildListingFromNewLink = (
    entry: NewLinkChecklistEntry,
    confirmed: boolean
  ): { listing: FirmItemListing } | { error: string } => {
    const link = (entry.gemLink || "").trim();
    if (!link) {
      return { error: "This row has no GeM Product URL - add the link via 'Revise Rate', or fill the GeM Link in the sheet and use 'Add New Link' again." };
    }
    if (!entry.mappedItemId) {
      return { error: "This entry is not mapped to an inventory item - map it in the Requirement Mapping Console and use 'Add New Link' again." };
    }
    const rateVal = Number(entry.rate) || 0;
    if (rateVal <= 0) {
      return { error: "Rate is blank - fill the rate via 'Revise' first." };
    }

    // Buyer-agnostic (see findMatchingListing) - the same link under the
    // same firm is a duplicate regardless of which buyer this entry is for.
    const dupListing = listings.find(lst =>
      lst.firmCode === entry.firmCode &&
      lst.gemLink &&
      lst.gemLink.trim() === link
    );
    if (dupListing) {
      return { error: `This link is already in this firm's Stock Update checklist - item: "${dupListing.itemName}".` };
    }

    const base: FirmItemListing = {
      id: "listing_" + Date.now() + "_newlink",
      firmCode: entry.firmCode,
      itemId: entry.mappedItemId,
      itemName: entry.itemName,
      gemLink: link,
      rate: rateVal,
      availGemStock: entry.availGemStock || 0,
      minQty: entry.minQty || 1,
      status: confirmed ? "Synced" : "Pending",
      buyerId: entry.buyerId,
      date: new Date().toISOString(),
      everSynced: confirmed,
      // The entry already carries the sheet line - hand it straight over so
      // the row reads the same after it graduates into Stock Update.
      spec: entry.spec,
      remark: entry.remark,
      requiredQty: entry.requiredQty,
      unit: entry.unit,
      sheetName: entry.sheetName,
      sheetId: entry.sheetId
    };

    // Same pendingRevision mechanism as proposeListingRevision: an unconfirmed
    // graduation parks its numbers there and stays out of Master List/Excel
    // quoting until the sync is confirmed. A confirmed one has nothing pending
    // - the values above ARE the confirmed values.
    if (!confirmed) {
      base.pendingRevision = {
        firmCode: entry.firmCode,
        rate: rateVal,
        availGemStock: entry.availGemStock || 0,
        minQty: entry.minQty || 1,
      };
    }

    return { listing: base };
  };

  const newLinkRateHistory = (entry: NewLinkChecklistEntry, listing: FirmItemListing): RateHistory => {
    const buyerObj = buyers.find(b => b.id === entry.buyerId);
    return {
      id: "hist_" + Date.now(),
      listingId: listing.id,
      itemName: listing.itemName,
      buyerId: entry.buyerId,
      buyerName: buyerObj?.name || "Unknown Buyer",
      oldRate: 0,
      newRate: listing.rate,
      oldMinQty: 0,
      newMinQty: listing.minQty,
      reason: "New GeM listing created (New Upload Link)",
      timestamp: new Date().toISOString()
    };
  };

  const handlePushNewLinkToStock = (entry: NewLinkChecklistEntry) => {
    const built = buildListingFromNewLink(entry, false);
    if ("error" in built) {
      alert(built.error);
      return;
    }
    const newListing = built.listing;

    applyListingsLocally([...listings, newListing]);
    persistListingUpsert(newListing);
    saveRateHistory([...rateHistory, newLinkRateHistory(entry, newListing)]);

    const graduatedEntry: NewLinkChecklistEntry = { ...entry, status: "Synced" as const, pushedListingId: newListing.id };
    applyNewLinkChecklistLocally(newLinkChecklist.map(e => e.id === entry.id ? graduatedEntry : e));
    persistNewLinkEntryUpsert(graduatedEntry);

    alert("✓ Added to the Stock Update checklist - Revise Rate / Sync to GeM now run from there.");
  };

  // Excel Download logic - the row-building part is shared with the on-screen
  // preview (handlePreviewFilledExcel below), so the popup shows exactly the
  // same rows/values that end up in the downloaded file.
  const buildFilledExcelData = () => {
    return originalExcelData.map((row, index) => {
      const mappedRow = uploadedRows.find(r => r.index === index);

      // A row's numbers only go out once one of two things is true:
      // 1. Its sync status shows "synced" - a Master List entry confirmed
      //    Synced, OR a New Upload Link checklist entry ticked Synced (by
      //    hand or via "Push to Stock"/the extension's publish automation -
      //    both count the same, see getRowGemSyncStatus).
      // 2. The row was OK Link'd - matched to an EXISTING Master List entry
      //    with nothing to change, even if that entry's own status happens
      //    to be Pending (e.g. an unrelated revision is mid-flight on it) -
      //    OK Link itself means someone already confirmed this mapping is
      //    correct, so its last-known values are trusted regardless.
      // Everything else - a cancelled (Not Available) row, an untouched one,
      // one whose checklist entry has since been deleted, and an "Add New
      // Link" row nobody has marked Synced yet - stays blanked.
      const matchedListing = mappedRow ? resolveRowListing(mappedRow) : undefined;
      const gemSyncStatus = mappedRow ? getRowGemSyncStatus(mappedRow) : "none";
      // isCompleted and notAvailable are meant to be mutually exclusive -
      // toggleRowNotAvailable clears isCompleted when cancelling a row, and
      // setRowCompleted clears notAvailable when OK Link/Update Stock is
      // done. So isCompleted:true together with notAvailable:true can only be
      // stale leftover data, never a genuine CURRENT cancellation - trusting
      // isCompleted here is what lets an already-affected row export
      // correctly with no need to re-click anything.
      const isQuotable =
        !!mappedRow &&
        (mappedRow.isCompleted || !mappedRow.notAvailable) &&
        (gemSyncStatus === "synced" || (!!mappedRow.isCompleted && !!matchedListing));

      if (!isQuotable) {
        // The client's own columns stay exactly as they came in - only the
        // four quote columns are blanked. Comment is not one of them: a note
        // is most useful on exactly these rows ("cancelled because...", "next
        // week"), so it always goes out.
        return {
          ...row,
          // Cart is independent of quotability - whether this row's been
          // added to the cart on the live GeM portal has nothing to do with
          // whether it's cancelled/blanked here, so it goes out regardless.
          "Cart": mappedRow?.addedToCart ? "✓" : "",
          "Cart Date/Time": mappedRow?.addedToCart && mappedRow?.addedToCartAt
            ? formatDateTime(mappedRow.addedToCartAt)
            : "",
          // Comment sits ahead of the quote columns - it is about the item,
          // not about the quote, and reads next to the client's own columns.
          "Comment": mappedRow?.comment || "",
          "Quoted Rate (₹)": "",
          "Seller Register Address": "",
          "Mapped Firm": "",
          "GeM Link": ""
        };
      }

      // Values come from whichever source actually backs this row's
      // quotability - the Master List entry when there is one (condition 2
      // can only be true via a listing, and condition 1 prefers it too when
      // both exist), else the New Upload Link entry that makes gemSyncStatus
      // "synced" on its own.
      const source = matchedListing || resolveRowNewLinkEntry(mappedRow!);
      const firmCode = source?.firmCode || mappedRow!.firmCode;
      const company = companies.find(c => c.firmCode?.toUpperCase() === firmCode.toUpperCase());
      const sellerRegisterAddress = company?.sellerRegisterAddress || "";
      const mappedFirmName = company?.firmName || firmCode;

      return {
        ...row,
        "Cart": mappedRow?.addedToCart ? "✓" : "",
        "Cart Date/Time": mappedRow?.addedToCart && mappedRow?.addedToCartAt
          ? formatDateTime(mappedRow.addedToCartAt)
          : "",
        "Comment": mappedRow?.comment || "",
        "Quoted Rate (₹)": source?.rate ?? mappedRow!.rate,
        "Seller Register Address": sellerRegisterAddress,
        "Mapped Firm": mappedFirmName,
        "GeM Link": source?.gemLink || mappedRow!.gemLink || ""
      };
    });
  };

  const handleDownloadFilledExcel = () => {
    if (uploadedRows.length === 0) {
      alert("No data available to download. Please upload a sheet first.");
      return;
    }

    const filledData = buildFilledExcelData();
    const worksheet = XLSX.utils.json_to_sheet(filledData);

    // Variant Groups: fill the CLIENT's own item-name column so the merged
    // variants are obvious in the file itself. Which column that is differs
    // per sheet, so it is resolved with the same fallback chain the upload
    // parser uses rather than being hardcoded.
    if (filledData.length > 0) {
      const allKeys = Object.keys(filledData[0] || {});
      const firstOriginal = originalExcelData[0] || {};
      const itemNameKey =
        ["Item Name", "item name", "Item", "item", "Name", "name", "Particulars", "particulars"]
          .find(k => k in firstOriginal) || Object.keys(firstOriginal)[0];
      const itemNameColIndex = itemNameKey ? allKeys.indexOf(itemNameKey) : -1;

      if (itemNameColIndex !== -1) {
        const itemColLetter = XLSX.utils.encode_col(itemNameColIndex);
        originalExcelData.forEach((_, index) => {
          const groupedRow = uploadedRows.find(r => r.index === index);
          if (!groupedRow?.variantGroupId) return;
          const cellRef = `${itemColLetter}${index + 2}`;
          if (!worksheet[cellRef]) return;
          worksheet[cellRef].s = {
            fill: { patternType: "solid", fgColor: { rgb: variantColor(groupedRow.variantGroupColor).excel } },
            font: { color: { rgb: "1F2937" }, bold: true }
          };
        });
      }

      // Comments read as an aside, not as data - italic grey and wrapped, so a
      // long note does not stretch the column out across the whole sheet.
      const commentColIndex = allKeys.indexOf("Comment");
      if (commentColIndex !== -1) {
        const commentColLetter = XLSX.utils.encode_col(commentColIndex);
        originalExcelData.forEach((_, index) => {
          const commentRow = uploadedRows.find(r => r.index === index);
          if (!commentRow?.comment) return;
          const cellRef = `${commentColLetter}${index + 2}`;
          if (!worksheet[cellRef]) return;
          worksheet[cellRef].s = {
            font: { color: { rgb: "6B4E00" }, italic: true },
            alignment: { wrapText: true, vertical: "top" }
          };
        });
      }
    }

    // Apply styles to Mapped Firm column for linked items
    if (filledData.length > 0) {
      const keys = Object.keys(filledData[0] || {});
      const mappedFirmColIndex = keys.indexOf("Mapped Firm");
      if (mappedFirmColIndex !== -1) {
        const colLetter = XLSX.utils.encode_col(mappedFirmColIndex);
        
        filledData.forEach((row, index) => {
          const mappedFirmVal = row["Mapped Firm"];
          const hasFirm = !!mappedFirmVal && String(mappedFirmVal).trim() !== "";
          
          if (hasFirm) {
            const cellRef = `${colLetter}${index + 2}`; // Excel rows are 1-based, header is row 1
            if (worksheet[cellRef]) {
              worksheet[cellRef].s = {
                fill: {
                  patternType: "solid",
                  fgColor: { rgb: "C6EFCE" } // Soft Excel light green background
                },
                font: {
                  color: { rgb: "006100" }, // Dark green text
                  bold: true
                }
              };
            }
          }
        });
      }
    }

    // Highlight the Cart column's checkmark, same soft-green treatment as
    // Mapped Firm, so a row added to the GeM cart stands out in the file too.
    if (filledData.length > 0) {
      const keys = Object.keys(filledData[0] || {});
      const cartColIndex = keys.indexOf("Cart");
      if (cartColIndex !== -1) {
        const colLetter = XLSX.utils.encode_col(cartColIndex);

        filledData.forEach((row, index) => {
          if (row["Cart"] !== "✓") return;
          const cellRef = `${colLetter}${index + 2}`;
          if (worksheet[cellRef]) {
            worksheet[cellRef].s = {
              fill: { patternType: "solid", fgColor: { rgb: "C6EFCE" } },
              font: { color: { rgb: "006100" }, bold: true },
              alignment: { horizontal: "center" }
            };
          }
        });
      }
    }

    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, "Quoted Requirements");
    XLSXStyle.writeFile(workbook, `Filled_${fileName || "Requirement"}.xlsx`);
  };

  // On-screen preview of the same rows/styling the download above produces,
  // opened in a popup so the file doesn't have to be downloaded and reopened
  // just to check how it will look.
  const handlePreviewFilledExcel = () => {
    if (uploadedRows.length === 0) {
      alert("No data available to preview. Please upload a sheet first.");
      return;
    }
    setExcelPreviewData(buildFilledExcelData());
    setPreviewColumnFilters({});
    setPreviewSort(null);
    setPreviewOpenFilterCol(null);
    setShowExcelPreviewModal(true);
  };

  // Rate Revision logic
  const handleOpenRevision = (listing: FirmItemListing) => {
    setSelectedListingForRevision(listing);
    setNewRateValue(String(listing.rate));
    setNewMinQtyValue(String(listing.minQty));
    setNewGemLinkValue(listing.gemLink || "");
    setNewAvailGemStockValue(String(listing.availGemStock || 0));
    setRevisionReason("negotiated revision");
    setIsRevisionOpen(true);
  };

  const handleSaveRevision = () => {
    if (!selectedListingForRevision) return;

    const rateVal = parseFloat(newRateValue);
    const minQtyVal = parseInt(newMinQtyValue) || 1;
    const availStockVal = parseInt(newAvailGemStockValue) || 0;

    if (isNaN(rateVal) || rateVal <= 0) {
      alert("Please enter a valid rate.");
      return;
    }

    const buyerObj = buyers.find(b => b.id === selectedListingForRevision.buyerId);

    if (newGemLinkValue && newGemLinkValue.trim() !== "") {
      const trimmedLink = newGemLinkValue.trim();
      // Master List is buyer-agnostic (see findMatchingListing) - the same
      // GeM link under the same firm is a real duplicate regardless of which
      // buyer's sheet either entry happens to belong to.
      const duplicateLink = listings.find(lst =>
        lst.firmCode === selectedListingForRevision.firmCode &&
        lst.gemLink &&
        lst.gemLink.trim() === trimmedLink &&
        lst.id !== selectedListingForRevision.id
      );

      if (duplicateLink) {
        alert(`❌ Duplicate GeM Link! The link is already registered for this firm under item: "${duplicateLink.itemName}".`);
        return;
      }
    }

    // Same pendingRevision mechanism as proposeListingRevision (Update
    // Stock) - this negotiated rate isn't confirmed live on GeM yet either,
    // so it's staged rather than overwriting Master List's confirmed
    // firmCode/rate/availGemStock/minQty right away. gemLink updates
    // immediately, same convention as elsewhere - it's a reference to which
    // GeM listing this is, not a value pushed to GeM.
    const revisedListing: FirmItemListing = {
      ...selectedListingForRevision,
      gemLink: newGemLinkValue.trim(),
      status: "Pending" as const,
      pendingRevision: {
        firmCode: selectedListingForRevision.firmCode,
        rate: rateVal,
        availGemStock: availStockVal,
        minQty: minQtyVal,
      },
    };
    const updatedListings = listings.map(lst => lst.id === selectedListingForRevision.id ? revisedListing : lst);

    applyListingsLocally(updatedListings);
    persistListingUpsert(revisedListing);

    // Keep the open sheet's Requirement Mapping row in step with the revision.
    // Without this the console keeps showing the sheet's original quote while
    // the downloaded Excel (which prefers the listing's rate) ships the revised
    // one - two different numbers for the same row, with nothing on screen
    // saying which is current. Scoped to this sheet's buyer, since a listing
    // revised for some other buyer says nothing about this sheet's quote.
    if (selectedListingForRevision.buyerId === selectedBuyerId) {
      const oldLink = (selectedListingForRevision.gemLink || "").trim();
      const revisedLink = newGemLinkValue.trim();
      setUploadedRows(prev => prev.map(r => {
        if (r.firmCode !== selectedListingForRevision.firmCode) return r;
        const matchesItem = !!r.mappedItemId && r.mappedItemId === selectedListingForRevision.itemId;
        const matchesLink = !!oldLink && !!r.gemLink && r.gemLink.trim() === oldLink;
        if (!matchesItem && !matchesLink) return r;
        return { ...r, rate: rateVal, minQty: minQtyVal, availGemStock: availStockVal, gemLink: revisedLink };
      }));
    }

    // Log to RateHistory
    const newHistory: RateHistory = {
      id: "hist_" + Date.now(),
      listingId: selectedListingForRevision.id,
      itemName: selectedListingForRevision.itemName,
      buyerId: selectedListingForRevision.buyerId,
      buyerName: buyerObj?.name || "Unknown Buyer",
      oldRate: selectedListingForRevision.rate,
      newRate: rateVal,
      oldMinQty: selectedListingForRevision.minQty,
      newMinQty: minQtyVal,
      reason: revisionReason.trim() || "negotiated revision",
      timestamp: new Date().toISOString()
    };

    saveRateHistory([...rateHistory, newHistory]);

    setIsRevisionOpen(false);
    setSelectedListingForRevision(null);
    alert("✓ Rate revision updated and history logged!");
  };

  // Toggle synced checkmark in per-firm sync checklist. Scoped to this one
  // listing (not a full-collection resave) so ticking this checkbox can never
  // clobber a teammate's concurrent edit to a DIFFERENT listing, or the
  // browser extension's own auto-mark-Synced call landing on this same
  // listing around the same time.
  //
  // Ticking Synced PROMOTES a staged pendingRevision (see FirmItemListing) -
  // its firmCode/rate/availGemStock/minQty become the new confirmed values
  // Master List/Excel quoting read, and everSynced flips true. A listing
  // with nothing staged (e.g. paired via "Add to Master List" on the GeM
  // Catalogue page, already confirmed live) just gets everSynced set too.
  // Un-ticking is a plain manual correction - it does not un-promote
  // anything back into pendingRevision.
  const toggleSyncStatus = (listingId: string) => {
    let toggled: FirmItemListing | null = null;
    const updatedListings = listings.map(lst => {
      if (lst.id !== listingId) return lst;
      if (lst.status === "Synced") {
        toggled = { ...lst, status: "Pending" as const };
      } else if (lst.pendingRevision) {
        toggled = {
          ...lst,
          firmCode: lst.pendingRevision.firmCode,
          rate: lst.pendingRevision.rate,
          availGemStock: lst.pendingRevision.availGemStock,
          minQty: lst.pendingRevision.minQty,
          pendingRevision: undefined,
          everSynced: true,
          status: "Synced" as const,
        };
      } else {
        toggled = { ...lst, everSynced: true, status: "Synced" as const };
      }
      return toggled;
    });
    applyListingsLocally(updatedListings);
    if (toggled) {
      const finalListing = toggled as FirmItemListing;
      persistListingUpsert(finalListing);
      if (finalListing.status === "Synced") {
        logGemAction("sync_stock_update", { firmCode: finalListing.firmCode, rate: finalListing.rate }, finalListing.itemName);
      }
    }
  };

  // Sync Checklist's "Sync" button needs GeM's own Product ID to find the
  // right listing on GeM's side. Normally that's gemCatalogueId (set only via
  // "Add to Master List" exact-match). As a fallback for listings that never
  // went through that flow but do have a gemLink someone pasted in by hand
  // (e.g. .../p-5116877-80326758773-cat.html), the same Product ID is parsed
  // straight out of that URL - not a guess, just reading the id a human
  // already confirmed belongs to this exact item.
  const extractProductIdFromGemLink = (gemLink: string): string => {
    const match = gemLink.match(/\/p-([^/]+?)-cat\.html/i);
    return match ? match[1] : "";
  };

  const handleSyncToGem = async (lst: FirmItemListing) => {
    // Push the STAGED revision when there is one (see pendingRevision on
    // FirmItemListing) - lst.firmCode/rate/availGemStock/minQty are the last
    // CONFIRMED-synced values, not what Update Stock just proposed. Falls
    // back to the confirmed fields for a listing with nothing pending (e.g.
    // re-pushing an already-synced item unchanged). Credentials are looked
    // up for the firm actually being pushed TO, in case the revision moves
    // this item to a different firm.
    const toPush = lst.pendingRevision || { firmCode: lst.firmCode, rate: lst.rate, availGemStock: lst.availGemStock || 0, minQty: lst.minQty };

    const productId = lst.gemCatalogueId || (lst.gemLink ? extractProductIdFromGemLink(lst.gemLink) : "");
    if (!productId) {
      alert("This listing was not linked through 'Add to Master List' from the GeM Catalogue and no Product ID was found in gemLink - it cannot be synced with this button. Update it on GeM manually.");
      return;
    }
    const cred = gemCredentials.find(c => c.firmCode === toPush.firmCode);
    if (!cred || !cred.gemUserId || !cred.hasPassword) {
      alert(`"${toPush.firmCode}" firm's GeM login credentials are not saved in "GeM Login Setup" - save them there first.`);
      return;
    }

    setSyncingListingId(lst.id);
    try {
      await triggerGemCatalogueUpdate({
        gemUserId: cred.gemUserId,
        gemPassword: (await revealGemCred(cred.firmCode)).gemPassword,
        gemMailId: cred.gemMailId,
        firmCode: toPush.firmCode,
        productId,
        newRate: toPush.rate,
        newStock: toPush.availGemStock,
        newMinQty: toPush.minQty,
        listingId: lst.id,
      });
      awaitingGemSyncRef.current = true;
      // Logged at trigger time, not when the row actually flips to Synced -
      // that confirmation happens later via a background poll once the
      // extension finishes, with no user click to attribute it to at that
      // moment. Attributing the credit to whoever started the sync instead.
      logGemAction("sync_stock_update", { firmCode: toPush.firmCode, rate: toPush.rate }, lst.itemName);
      alert("✓ GeM tab opened, automation started. You will need to fill the captcha - the rest is automatic. When finished this row becomes Synced on its own.");
    } catch (err: any) {
      alert("Extension did not start: " + err.message);
    } finally {
      setSyncingListingId(null);
    }
  };

  // Sync Checklist's "Bulk Sync" button - every "Pending" listing under this
  // firm card in one go, processed by the extension one at a time in a
  // single GeM tab/session (logs in once, not per item). Only items whose
  // effective target firm (pendingRevision.firmCode, falling back to the
  // confirmed firmCode) actually matches THIS card are included - one set of
  // credentials drives the whole batch, so a listing whose staged revision
  // moves it to a DIFFERENT firm is left for its own individual "Sync to
  // GeM" button instead (that one already looks up the right firm's
  // credentials per item). Same for a listing with no resolvable Product ID.
  const handleBulkSyncFirm = async (firm: { firmCode: string; firmName: string }, firmListings: FirmItemListing[]) => {
    const cred = gemCredentials.find(c => c.firmCode === firm.firmCode);
    if (!cred || !cred.gemUserId || !cred.hasPassword) {
      alert(`"${firm.firmCode}" firm's GeM login credentials are not saved in "GeM Login Setup" - save them there first.`);
      return;
    }

    const items: { productId: string; newRate?: number; newStock?: number; newMinQty?: number; listingId: string }[] = [];
    const skipped: string[] = [];

    for (const lst of firmListings.filter(l => l.status === "Pending")) {
      const toPush = lst.pendingRevision || { firmCode: lst.firmCode, rate: lst.rate, availGemStock: lst.availGemStock || 0, minQty: lst.minQty };
      if (toPush.firmCode !== firm.firmCode) {
        skipped.push(`${lst.itemName} (its revision goes to the "${toPush.firmCode}" firm - use "Sync to GeM" individually)`);
        continue;
      }
      const productId = lst.gemCatalogueId || (lst.gemLink ? extractProductIdFromGemLink(lst.gemLink) : "");
      if (!productId) {
        skipped.push(`${lst.itemName} (Product ID not found)`);
        continue;
      }
      items.push({ productId, newRate: toPush.rate, newStock: toPush.availGemStock, newMinQty: toPush.minQty, listingId: lst.id });
    }

    if (items.length === 0) {
      alert("No Pending item of this firm is eligible for bulk sync." + (skipped.length ? `\n\nSkipped:\n${skipped.join("\n")}` : ""));
      return;
    }

    const confirmMsg =
      `${items.length} item(s) will be synced to GeM one by one (login happens only once).` +
      (skipped.length ? `\n\n${skipped.length} item(s) skipped in this batch:\n${skipped.join("\n")}` : "") +
      `\n\nContinue?`;
    if (!confirm(confirmMsg)) return;

    setBulkSyncingFirmCode(firm.firmCode);
    try {
      await triggerGemBulkCatalogueUpdate({
        gemUserId: cred.gemUserId,
        gemPassword: (await revealGemCred(cred.firmCode)).gemPassword,
        gemMailId: cred.gemMailId,
        firmCode: firm.firmCode,
        items,
      });
      awaitingGemSyncRef.current = true;
      logGemAction("sync_stock_update", { firmCode: firm.firmCode }, `${items.length} items (bulk)`);
      alert(
        `✓ GeM tab opened, bulk sync started (${items.length} items). Each item's captcha is filled by OCR. When finished every row becomes Synced on its own - if an item fails, that row shows a warning.`
      );
    } catch (err: any) {
      alert("Extension did not start: " + err.message);
    } finally {
      setBulkSyncingFirmCode(null);
    }
  };

  // "PUBLISH TO GEM" - the New Upload Link counterpart of Stock Update's
  // "Sync to GeM". That one edits an offering this firm already has; this one
  // creates the offering itself against the marketplace product the sheet row
  // pointed at (SELL THIS ITEM -> pair -> rate/stock/min qty + state -> terms
  // -> publish -> OTP), and the extension graduates the row into the Master
  // List once GeM confirms it. See content-gem.js's publish steps.
  const handlePublishNewLinkToGem = async (entry: NewLinkChecklistEntry) => {
    const link = (entry.gemLink || "").trim();
    if (!link) {
      alert("This row has no GeM Product URL - add the link via 'Revise Rate', then publish.");
      return;
    }
    const rateVal = Number(entry.rate) || 0;
    if (rateVal <= 0) {
      alert("Rate is blank - fill the rate via 'Revise Rate' first, then publish.");
      return;
    }
    const cred = gemCredentials.find(c => c.firmCode === entry.firmCode);
    if (!cred || !cred.gemUserId || !cred.hasPassword) {
      alert(`"${entry.firmCode}" firm's GeM login credentials are not saved in "GeM Login Setup" - save them there first.`);
      return;
    }

    setPublishingEntryId(entry.id);
    try {
      await triggerGemCataloguePublish({
        gemUserId: cred.gemUserId,
        gemPassword: (await revealGemCred(cred.firmCode)).gemPassword,
        gemMailId: cred.gemMailId,
        firmCode: entry.firmCode,
        productUrl: link,
        newRate: rateVal,
        newStock: entry.availGemStock || 0,
        newMinQty: entry.minQty || 1,
        state: "Gujarat",
        entryId: entry.id,
      });
      awaitingGemSyncRef.current = true;
      // Logged at trigger time - same reasoning as handleSyncToGem above.
      logGemAction("sync_new_link", { firmCode: entry.firmCode, rate: entry.rate }, entry.itemName);
      alert("\u2713 GeM tab opened, publish automation started. Keep an eye on that tab for the captcha and OTP - when finished this row moves to Stock Update on its own.");
    } catch (err: any) {
      alert("Extension did not start: " + err.message);
    } finally {
      setPublishingEntryId(null);
    }
  };

  // Pulls the checklist + listings back from Mongo when this tab regains
  // focus after a Sync/Publish-to-GeM automation was handed off - see
  // awaitingGemSyncRef above.
  useEffect(() => {
    const onFocus = () => {
      if (!awaitingGemSyncRef.current) return;
      fetch("/api/gem-sync")
        .then(res => res.json())
        .then(state => {
          if (Array.isArray(state?.listings)) setListings(state.listings);
          if (Array.isArray(state?.newLinkChecklist)) setNewLinkChecklist(state.newLinkChecklist);
        })
        .catch(err => console.error("Failed to refresh after publish", err));
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, []);

  // Deleting a listing that's mid a pending sync revision (e.g. GeM rejected
  // it and the rate/stock needs correcting) has two different outcomes
  // depending on whether it was EVER confirmed live before:
  // - Never confirmed (a brand new item+firm, everSynced still false): the
  //   whole document is dropped - there was nothing confirmed to keep.
  // - Confirmed before (has real history on GeM, just a NEW revision got
  //   abandoned): only the staged pendingRevision is discarded - Master
  //   List's last-confirmed firmCode/rate/stock/minQty stay exactly as they
  //   were, untouched.
  // Either way, any row in the CURRENTLY open sheet linked to this listing
  // goes back to Uncompleted - the proposal it made got cancelled, so it
  // needs deciding again. Matched via resolveRowListing (not just
  // linkedListingId directly) so a row completed before that stamping
  // existed - which has no linkedListingId at all, only a derivable match -
  // still gets caught here instead of silently staying stuck "Completed"
  // with a dead link. A row on a different sheet self-heals the next time
  // that sheet is opened (the redo marker picks up the now-missing/reverted
  // link automatically).
  // reason (from the "Reason for Delete" modal - see deleteReasonTarget
  // below) lands as the reverted row's own Comment, so whoever picks the
  // row back up in Uncompleted sees straight away why the last attempt got
  // cancelled instead of having to go ask.
  const handleDeleteListing = (listingId: string, reason?: string) => {
    const lst = listings.find(l => l.id === listingId);
    if (!lst) return;

    const isRevisionOnly = !!lst.pendingRevision && lst.everSynced === true;

    if (isRevisionOnly) {
      const reverted: FirmItemListing = { ...lst, pendingRevision: undefined, status: "Synced" as const };
      const updatedListings = listings.map(l => (l.id === listingId ? reverted : l));
      applyListingsLocally(updatedListings);
      persistListingUpsert(reverted);
    } else {
      const updatedListings = listings.filter(l => l.id !== listingId);
      applyListingsLocally(updatedListings);
      persistListingDelete(listingId);
    }

    const trimmedLstLink = (lst.gemLink || "").trim();
    setUploadedRows(prev => prev.map(r => {
      if (!r.isCompleted) return r;
      // Matched directly against lst (the actual listing being deleted, already
      // in hand) rather than only via resolveRowListing/linkedListingId - a row
      // whose linkedListingId drifted stale (e.g. re-linked to a since-replaced
      // listing across earlier manual fix-ups) would otherwise never match here
      // and silently stay stuck marked Completed with a dead link.
      const matchesById = r.linkedListingId === listingId;
      const matchesByFields =
        r.firmCode === lst.firmCode &&
        (
          (!!r.mappedItemId && r.mappedItemId === lst.itemId) ||
          (!!trimmedLstLink && !!r.gemLink && r.gemLink.trim() === trimmedLstLink)
        );
      if (!matchesById && !matchesByFields) return r;
      // linkedListingId deliberately kept (not cleared) - the redo marker in
      // the Requirement Mapping Console shows for a row with a linkedListingId
      // that no longer resolves, so this is what keeps it visible even after
      // the row moves to Uncompleted, instead of looking indistinguishable
      // from a row that was never touched.
      return {
        ...r,
        isCompleted: false,
        completedBy: undefined,
        completedAt: undefined,
        ...(reason?.trim() ? { comment: reason.trim() } : {}),
      };
    }));
  };

  const uncompletedRowsCount = useMemo(() => uploadedRows.filter(r => !r.isCompleted && !r.notAvailable).length, [uploadedRows]);
  const completedRowsCount = useMemo(() => uploadedRows.filter(r => r.isCompleted).length, [uploadedRows]);
  const notAvailableRowsCount = useMemo(() => uploadedRows.filter(r => r.notAvailable).length, [uploadedRows]);

  // Firm-wise total value report for the currently loaded sheet - Qty x Rate
  // summed per firm across the WHOLE sheet (not just the current Uncompleted/
  // Completed filter view), so this always reflects the full upload.
  const firmWiseTotals = useMemo(() => {
    const totals = new Map<string, number>();
    uploadedRows.forEach(row => {
      const key = row.firmCode || "Unassigned";
      const value = (Number(row.qty) || 0) * (Number(row.rate) || 0);
      totals.set(key, (totals.get(key) || 0) + value);
    });
    return Array.from(totals.entries())
      .map(([firmCode, total]) => ({
        firmCode,
        firmName: companies.find(c => c.firmCode === firmCode)?.firmName || "",
        total
      }))
      .sort((a, b) => b.total - a.total);
  }, [uploadedRows, companies]);

  const sheetGrandTotal = useMemo(() => firmWiseTotals.reduce((sum, f) => sum + f.total, 0), [firmWiseTotals]);

  // Undo follows the same rule - the group went into Completed together, so
  // it comes back out together rather than leaving half of it behind.
  const toggleRowCompleted = (rowIndex: number) => {
    setUploadedRows(prev => {
      const inScope = rowsInScopeOf(prev, rowIndex);
      const nowCompleted = !prev.find(r => r.index === rowIndex)?.isCompleted;
      return prev.map(r => {
        if (!inScope(r)) return r;
        return {
          ...r,
          isCompleted: nowCompleted,
          completedBy: nowCompleted ? (currentUsername || "Unknown") : undefined,
          completedAt: nowCompleted ? new Date().toISOString() : undefined,
        };
      });
    });
  };

  // Per-column search over the Requirement Mapping Console. Four separate
  // boxes rather than one global one: on a 450-row sheet "VARSH" as a firm and
  // "VARSH" inside an item name are different questions. They narrow together
  // (AND), each a plain case-insensitive substring match, and they stack on
  // top of whichever Uncompleted/Completed/Not Available tab is open.
  const [rowSearchRequirement, setRowSearchRequirement] = useState("");
  const [rowSearchInventory, setRowSearchInventory] = useState("");
  const [rowSearchFirm, setRowSearchFirm] = useState("");
  const [rowSearchRate, setRowSearchRate] = useState("");
  const [rowSearchGemLink, setRowSearchGemLink] = useState("");
  const [rowSearchRemark, setRowSearchRemark] = useState("");
  const [rowSearchSpecification, setRowSearchSpecification] = useState("");
  const [rowSearchCart, setRowSearchCart] = useState<"all" | "cart" | "uncart">("all");
  const [rowSearchLinkIssue, setRowSearchLinkIssue] = useState<"all" | "flagged" | "resolved" | "never">("all");

  // Cart and Link Issue are deliberately excluded here - they reset on their
  // own, by picking "All" back in their own dropdowns, independent of the
  // other text searches and their shared clear button below.
  const anyRowSearchActive = !!(rowSearchRequirement || rowSearchInventory || rowSearchFirm || rowSearchRate || rowSearchGemLink || rowSearchRemark || rowSearchSpecification);
  const activeRowFilterCount = [
    rowSearchRequirement, rowSearchInventory, rowSearchFirm, rowSearchRate, rowSearchGemLink, rowSearchRemark, rowSearchSpecification,
  ].filter(Boolean).length + (rowSearchCart !== "all" ? 1 : 0) + (rowSearchLinkIssue !== "all" ? 1 : 0);

  // Simplified-view controls: the Requirement Mapping Console got cluttered
  // (7 search boxes, 15+ firm-total chips, per-row comment/quick-fill/last-
  // quote all visible at once) - these three collapse the busiest parts
  // behind a click, without removing any of the functionality.
  const [showFilters, setShowFilters] = useState(false);
  const [showFirmTotals, setShowFirmTotals] = useState(false);
  const [rowDensity, setRowDensity] = useState<"compact" | "detailed">("compact");

  // Per-row Actions kebab menu (Copy Link/OK Link/Update Stock/New Link/Not
  // Available - all moved off the row itself into this one dropdown, keeping
  // only the always-relevant status marker, if any, next to the trigger).
  // Portaled + fixed-positioned for the same reason as the buyer popover
  // above - the table's overflow-x-auto wrapper otherwise clips it.
  const [openRowActionsMenu, setOpenRowActionsMenu] = useState<number | null>(null);
  const [rowActionsMenuPos, setRowActionsMenuPos] = useState<{ top: number; left: number } | null>(null);

  // Sheet Options menu - Change Sheet/Build From Scratch/Save to Library/
  // Clear Sheet, folded into one dropdown once a sheet is actually loaded
  // (before that, "Choose Excel Sheet" is the only entry point and stays a
  // plain button - there's nothing yet to fold it alongside).
  const [showSheetOptionsMenu, setShowSheetOptionsMenu] = useState(false);
  const [sheetOptionsMenuPos, setSheetOptionsMenuPos] = useState<{ top: number; left: number } | null>(null);

  // ---- Variant Groups ----
  // Selection is transient (never saved with the sheet) and keyed by row index
  // so it survives paging, sorting and the searches above.
  const [selectedRowIndices, setSelectedRowIndices] = useState<Set<number>>(new Set());
  const [groupLinkDraft, setGroupLinkDraft] = useState("");

  const toggleRowSelected = (rowIndex: number) => {
    setSelectedRowIndices(prev => {
      const next = new Set(prev);
      if (next.has(rowIndex)) next.delete(rowIndex);
      else next.add(rowIndex);
      return next;
    });
  };
  const clearRowSelection = () => setSelectedRowIndices(new Set());

  // Fields a group shares. The group exists precisely because its rows are
  // quoted against one GeM listing, so link, firm, rate, min qty and stock
  // move together - and so does whether that one listing has been added to
  // cart. Qty is deliberately NOT here - every row keeps its own, and only a
  // merged display total is shown next to it.
  const GROUP_SHARED_FIELDS: (keyof UploadedRow)[] = ["gemLink", "firmCode", "rate", "minQty", "availGemStock", "addedToCart", "addedToCartBy", "addedToCartAt"];

  // Single write path for row edits: the full patch lands on the edited row,
  // and only the shared subset spreads to its group siblings (so picking a
  // different inventory item for one variant never overwrites the others').
  const patchRow = (rowIndex: number, patch: Partial<UploadedRow>) => {
    setUploadedRows(prev => {
      const groupId = prev.find(r => r.index === rowIndex)?.variantGroupId;
      const sharedPatch: Partial<UploadedRow> = {};
      GROUP_SHARED_FIELDS.forEach(f => {
        if (f in patch) (sharedPatch as Record<string, unknown>)[f] = (patch as Record<string, unknown>)[f];
      });
      const hasShared = Object.keys(sharedPatch).length > 0;
      return prev.map(r => {
        if (r.index === rowIndex) return { ...r, ...patch };
        if (groupId && hasShared && r.variantGroupId === groupId) return { ...r, ...sharedPatch };
        return r;
      });
    });
  };

  // One-level undo for the item-mapping input specifically - typing/picking
  // from its datalist (or accepting a "Suggested" chip) can easily replace an
  // already-correct mapping by mistake, since the dropdown sits right where
  // you're typing. Snapshots the mapping-related fields right before they get
  // overwritten, keyed by row index, so a mis-click has a way back.
  const ITEM_MAPPING_FIELDS: (keyof UploadedRow)[] = ["mappedItemId", "firmCode", "gemLink", "availGemStock", "minQty", "rate"];
  const [rowMappingUndo, setRowMappingUndo] = useState<Record<number, Partial<UploadedRow>>>({});

  const applyItemMapping = (row: UploadedRow, newItemId: string) => {
    const snapshot: Partial<UploadedRow> = {};
    ITEM_MAPPING_FIELDS.forEach(f => { (snapshot as Record<string, unknown>)[f] = row[f]; });
    setRowMappingUndo(prev => ({ ...prev, [row.index]: snapshot }));

    if (!newItemId) {
      patchRow(row.index, { mappedItemId: "" });
      return;
    }
    const mapped = buildAutoMapFields(newItemId, row.rate);
    patchRow(row.index, { mappedItemId: newItemId, ...mapped });
  };

  const undoItemMapping = (rowIndex: number) => {
    const snapshot = rowMappingUndo[rowIndex];
    if (!snapshot) return;
    patchRow(rowIndex, snapshot);
    setRowMappingUndo(prev => {
      const next = { ...prev };
      delete next[rowIndex];
      return next;
    });
  };

  // Custom Inventory Mapping dropdown (replaces a native <input list>
  // datalist) - a native datalist's own options can't be styled at all, so
  // there was no way to highlight which candidates already have a Master
  // List listing. Only one row's dropdown is open at a time.
  const [openInventoryDropdownRow, setOpenInventoryDropdownRow] = useState<number | null>(null);
  const [inventorySearchQuery, setInventorySearchQuery] = useState<Record<number, string>>({});
  // Keyboard nav (Up/Down/Enter) through the open row's suggestion list -
  // -1 means nothing highlighted yet. Reset whenever the open row or its
  // filtered list changes, so a stale highlight from a previous search
  // doesn't carry over.
  const [inventoryHighlightIndex, setInventoryHighlightIndex] = useState(-1);
  const inventorySuggestionRefs = useRef<(HTMLButtonElement | null)[]>([]);

  const inventorySuggestions = useMemo(() => {
    if (openInventoryDropdownRow === null) return [];
    const q = (inventorySearchQuery[openInventoryDropdownRow] || "").toLowerCase().trim();
    const pool = q
      ? selectableItemsList.filter(item => `${item.sku} - ${item.itemName}`.toLowerCase().includes(q))
      : selectableItemsList;
    return pool.slice(0, 50);
  }, [openInventoryDropdownRow, inventorySearchQuery, selectableItemsList]);

  const selectInventoryMapping = (row: UploadedRow, match: any) => {
    // Same firm/buyer-aware listing preference the old datalist onChange used.
    const itemListings = listingsByItemId.get(match._id) || [];
    const matchedListing =
      itemListings.find(lst => lst.firmCode === row.firmCode && lst.buyerId === selectedBuyerId) ||
      itemListings.find(lst => lst.firmCode === row.firmCode) ||
      itemListings[0];

    const snapshot: Partial<UploadedRow> = {};
    ITEM_MAPPING_FIELDS.forEach(f => { (snapshot as Record<string, unknown>)[f] = row[f]; });
    setRowMappingUndo(prev => ({ ...prev, [row.index]: snapshot }));

    if (matchedListing) {
      patchRow(row.index, {
        mappedItemId: match._id,
        firmCode: matchedListing.firmCode,
        rate: matchedListing.rate,
        availGemStock: matchedListing.availGemStock || 0,
        minQty: matchedListing.minQty || 1,
        gemLink: matchedListing.gemLink || ""
      });
    } else {
      patchRow(row.index, { mappedItemId: match._id });
    }
    setOpenInventoryDropdownRow(null);
    setInventorySearchQuery(prev => ({ ...prev, [row.index]: "" }));
    setInventoryHighlightIndex(-1);
  };

  const variantGroups = useMemo(() => {
    const map = new Map<string, { color: string; rows: UploadedRow[] }>();
    uploadedRows.forEach(r => {
      if (!r.variantGroupId) return;
      if (!map.has(r.variantGroupId)) {
        map.set(r.variantGroupId, { color: r.variantGroupColor || VARIANT_GROUP_PALETTE[0].key, rows: [] });
      }
      map.get(r.variantGroupId)!.rows.push(r);
    });
    return map;
  }, [uploadedRows]);

  // Merged qty for a group, totalled PER UNIT - adding 50 NOS to 20 METER
  // would be a meaningless number, so those stay side by side ("50 NOS + 20 METER").
  const groupQtyLabel = (groupId: string): string => {
    const group = variantGroups.get(groupId);
    if (!group) return "";
    const byUnit = new Map<string, number>();
    group.rows.forEach(r => {
      const orig = originalExcelData[r.index] || {};
      const unit = String(orig["Unit"] || orig["unit"] || "").trim().toUpperCase();
      byUnit.set(unit, (byUnit.get(unit) || 0) + (Number(r.qty) || 0));
    });
    return Array.from(byUnit.entries())
      .map(([unit, qty]) => `${qty}${unit ? ` ${unit}` : ""}`)
      .join(" + ");
  };

  const handleCreateVariantGroup = () => {
    const rows = uploadedRows.filter(r => selectedRowIndices.has(r.index));
    if (rows.length < 2) {
      alert("Select at least 2 rows for a variant group.");
      return;
    }

    // Generate a colour no OTHER group on this sheet is already using (see
    // generateGroupColor) - unlike picking from the old fixed 8-name
    // palette, this never runs out, so two groups never look alike no
    // matter how many groups the sheet ends up with.
    const usedColors = new Set(
      uploadedRows
        .filter(r => r.variantGroupColor && !selectedRowIndices.has(r.index))
        .map(r => variantColor(r.variantGroupColor).excel)
    );
    let colorIdx = variantGroups.size;
    let color = generateGroupColor(colorIdx);
    while (usedColors.has(color)) {
      colorIdx++;
      color = generateGroupColor(colorIdx);
    }

    // Seed each shared field from whichever selected row actually has it -
    // the row carrying the link is often not the one carrying the rate.
    const linkSeed = groupLinkDraft.trim() || (rows.find(r => (r.gemLink || "").trim())?.gemLink || "").trim();
    const firmSeed = rows.find(r => r.firmCode)?.firmCode || "";
    const rateSeed = rows.find(r => (r.rate || 0) > 0)?.rate || 0;
    const minQtySeed = rows.find(r => (r.minQty || 0) > 1)?.minQty || 1;
    const stockSeed = rows.find(r => (r.availGemStock || 0) > 0)?.availGemStock || 0;

    const groupId = "vg_" + Date.now();
    setUploadedRows(prev => prev.map(r =>
      selectedRowIndices.has(r.index)
        ? {
            ...r,
            variantGroupId: groupId,
            variantGroupColor: color,
            gemLink: linkSeed,
            firmCode: firmSeed,
            rate: rateSeed,
            minQty: minQtySeed,
            availGemStock: stockSeed,
          }
        : r
    ));
    setGroupLinkDraft("");
    clearRowSelection();
  };

  const handleUngroupVariantRows = () => {
    const groupIds = new Set(
      uploadedRows
        .filter(r => selectedRowIndices.has(r.index) && r.variantGroupId)
        .map(r => r.variantGroupId)
    );
    if (groupIds.size === 0) {
      alert("None of the selected rows is in a variant group.");
      return;
    }
    // Dissolve the WHOLE group, not just the selected rows - half a group
    // would keep sharing edits while no longer looking grouped.
    setUploadedRows(prev => prev.map(r =>
      r.variantGroupId && groupIds.has(r.variantGroupId)
        ? { ...r, variantGroupId: undefined, variantGroupColor: undefined }
        : r
    ));
    clearRowSelection();
  };
  // Clears only the text searches - Cart has its own independent reset (pick
  // "Cart: All" in its own dropdown), so it's left untouched here.
  const clearRowSearches = () => {
    setRowSearchRequirement("");
    setRowSearchInventory("");
    setRowSearchFirm("");
    setRowSearchRate("");
    setRowSearchGemLink("");
    setRowSearchRemark("");
    setRowSearchSpecification("");
  };

  const filteredUploadedRows = useMemo(() => {
    const byStatus =
      mappingStatusFilter === "all" ? uploadedRows :
      mappingStatusFilter === "not_available" ? uploadedRows.filter(row => !!row.notAvailable) :
      mappingStatusFilter === "completed" ? uploadedRows.filter(row => !!row.isCompleted) :
      uploadedRows.filter(row => !row.isCompleted && !row.notAvailable);

    const norm = (s: string) => s.trim().toLowerCase();
    // Comma-separated terms are OR'd - "pencil, eraser" matches a row
    // containing either word, so several items can be hunted down in one
    // search instead of one query at a time. Only applies to the free-text
    // name/description boxes (Rate and GeM Link stay single-term).
    const splitTerms = (s: string) => s.split(",").map(t => t.trim().toLowerCase()).filter(Boolean);
    const matchesAny = (terms: string[], target: string) => terms.some(t => target.includes(t));
    const reqTerms = splitTerms(rowSearchRequirement);
    const invTerms = splitTerms(rowSearchInventory);
    const firmTerms = splitTerms(rowSearchFirm);
    const rateQ = norm(rowSearchRate);
    const linkQ = norm(rowSearchGemLink);
    const remarkTerms = splitTerms(rowSearchRemark);
    const specTerms = splitTerms(rowSearchSpecification);
    if (!reqTerms.length && !invTerms.length && !firmTerms.length && !rateQ && !linkQ && !remarkTerms.length && !specTerms.length && rowSearchCart === "all" && rowSearchLinkIssue === "all") return byStatus;

    return byStatus.filter(row => {
      if (reqTerms.length && !matchesAny(reqTerms, (row.originalName || "").toLowerCase())) return false;
      if (invTerms.length) {
        const item = itemsById.get(row.mappedItemId);
        if (!matchesAny(invTerms, `${item?.sku || ""} ${item?.itemName || ""}`.toLowerCase())) return false;
      }
      if (firmTerms.length) {
        const firmName = companies.find(c => c.firmCode === row.firmCode)?.firmName || "";
        if (!matchesAny(firmTerms, `${row.firmCode || ""} ${firmName}`.toLowerCase())) return false;
      }
      if (rateQ && !String(row.rate ?? "").toLowerCase().includes(rateQ)) return false;
      if (linkQ && !(row.gemLink || "").toLowerCase().includes(linkQ)) return false;
      if (remarkTerms.length || specTerms.length) {
        const origRow = originalExcelData[row.index] || {};
        if (remarkTerms.length) {
          const remark = String(origRow["Remark"] || origRow["remark"] || "").toLowerCase();
          if (!matchesAny(remarkTerms, remark)) return false;
        }
        if (specTerms.length) {
          const specification = String(origRow["Specification"] || origRow["specification"] || origRow["Spec"] || origRow["spec"] || "").toLowerCase();
          if (!matchesAny(specTerms, specification)) return false;
        }
      }
      if (rowSearchCart === "cart" && !row.addedToCart) return false;
      if (rowSearchCart === "uncart" && row.addedToCart) return false;
      if (rowSearchLinkIssue === "flagged" && row.linkIssueStatus !== "flagged") return false;
      if (rowSearchLinkIssue === "resolved" && row.linkIssueStatus !== "resolved") return false;
      if (rowSearchLinkIssue === "never" && !!row.linkIssueStatus) return false;
      return true;
    });
  }, [uploadedRows, mappingStatusFilter, rowSearchRequirement, rowSearchInventory, rowSearchFirm, rowSearchRate, rowSearchGemLink, rowSearchRemark, rowSearchSpecification, rowSearchCart, rowSearchLinkIssue, itemsById, companies, originalExcelData]);

  // Renders only this many rows at a time - a 200+ row sheet rendering all
  // at once (each with its own inventory-search datalist, Quick Fill chips,
  // etc.) is what made the Requirement Mapping Console slow to begin with.
  const ROWS_PAGE_SIZE = 100;
  const [visibleRowCount, setVisibleRowCount] = useState(ROWS_PAGE_SIZE);
  useEffect(() => {
    setVisibleRowCount(ROWS_PAGE_SIZE);
  }, [mappingStatusFilter, activeSheetId, rowSearchRequirement, rowSearchInventory, rowSearchFirm, rowSearchRate, rowSearchGemLink, rowSearchRemark, rowSearchSpecification, rowSearchCart, rowSearchLinkIssue]);

  // GeM Link column sort toggle: "blankFirst" groups every row with no GeM
  // Link at the top in one go (so missing links are easy to spot/fill),
  // "filledFirst" flips it to group the ones that already have a link at the
  // top instead - Array.sort is stable, so rows within each group keep their
  // original relative order.
  const [gemLinkSortMode, setGemLinkSortMode] = useState<"none" | "blankFirst" | "filledFirst">("none");
  const toggleGemLinkSort = () => {
    setGemLinkSortMode(prev => (prev === "blankFirst" ? "filledFirst" : "blankFirst"));
  };
  const sortedUploadedRows = useMemo(() => {
    if (gemLinkSortMode === "none") return filteredUploadedRows;
    const isBlank = (r: UploadedRow) => !r.gemLink || !r.gemLink.trim();
    return [...filteredUploadedRows].sort((a, b) => {
      const aBlank = isBlank(a);
      const bBlank = isBlank(b);
      if (aBlank === bBlank) return 0;
      if (gemLinkSortMode === "blankFirst") return aBlank ? -1 : 1;
      return aBlank ? 1 : -1;
    });
  }, [filteredUploadedRows, gemLinkSortMode]);

  const visibleUploadedRows = useMemo(
    () => sortedUploadedRows.slice(0, visibleRowCount),
    [sortedUploadedRows, visibleRowCount]
  );

  return (
    <BlockGuard permission="gemLinks">
      <div className="p-3 md:p-5 bg-[#f3f6f9] min-h-screen text-[var(--gem-text-primary)] font-sans">
        <div className="w-full mx-auto">

          {/* Header */}
          <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-3 mb-4">
            <div className="flex items-center gap-3">
              <Link href="/dashboard" className="flex items-center justify-center w-8 h-8 rounded-lg bg-white border border-slate-200 shadow-sm hover:text-blue-600 transition-all text-slate-500 active:scale-95">
                <FiArrowLeft size={15} />
              </Link>
              <div>
                <h1 className="text-lg font-black uppercase tracking-tight text-slate-800">GeM Sync Console</h1>
                <p className="text-blue-600 text-[9px] font-black tracking-widest uppercase">Revised Rates & Client Sync Log</p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              {refreshStatus && (
                <span className="text-[10px] font-black uppercase tracking-wider text-emerald-700 bg-emerald-50 px-2.5 py-1 rounded-lg border border-emerald-200">
                  ✓ {refreshStatus}
                </span>
              )}
              <button
                onClick={refreshAllSharedData}
                disabled={isRefreshingData}
                title="No live sync between tabs/users in this app - pulls the latest Master List, Sync Checklist and Sheet Library without a full page reload. Leaves whichever sheet you're currently editing untouched."
                className="flex items-center gap-1.5 bg-white text-slate-700 border border-slate-200 px-4 py-2 rounded-xl font-black uppercase text-[11px] hover:bg-slate-50 hover:scale-105 active:scale-95 transition-all shadow-sm disabled:opacity-50 disabled:hover:scale-100"
              >
                <FiRefreshCw size={12} className={isRefreshingData ? "animate-spin" : ""} /> Refresh
              </button>
              <button
                onClick={openMasterRateModal}
                className="flex items-center gap-1.5 bg-white text-slate-700 border border-slate-200 px-4 py-2 rounded-xl font-black uppercase text-[11px] hover:bg-slate-50 hover:scale-105 active:scale-95 transition-all shadow-sm"
              >
                <FiEdit size={12} /> Master Rate Sheet
              </button>
              <button
                onClick={() => setIsAddItemModalOpen(true)}
                title="Add New Item (Ctrl/Cmd+Shift+A)"
                className="flex items-center gap-1.5 bg-blue-600 text-white px-4 py-2 rounded-xl font-black uppercase text-[11px] hover:bg-blue-700 hover:scale-105 active:scale-95 transition-all shadow-lg shadow-blue-100"
              >
                <FiPlus size={12} /> Add New Item
              </button>
            </div>
          </div>

          {/* Action Tabs - Styled exactly like the horizontal tab bar on the Orders page */}
          <div className="flex overflow-x-auto gap-1 no-scrollbar border-b border-slate-200 w-full mb-4">
            <button
              onClick={() => setActiveTab("sheets")}
              className={`px-3.5 py-1.5 rounded-t-lg text-[11px] font-black tracking-wide transition-all whitespace-nowrap flex items-center gap-1.5 ${
                activeTab === "sheets"
                  ? "bg-slate-900 text-white shadow-md"
                  : "bg-slate-50 text-slate-500 hover:bg-slate-200"
              }`}
            >
              <FiDatabase /> Sheet Library
              <div className="relative group flex items-center ml-1">
                <FiInfo size={12} className="text-slate-400 hover:text-slate-700 transition-colors cursor-help" />
                <div className="absolute bottom-full left-1/2 -translate-x-1/2 mb-2 hidden group-hover:block z-50 w-44 bg-[var(--gem-card)] border border-[var(--gem-border)] p-2 rounded-lg shadow-2xl text-[9px] font-black text-[var(--gem-text-primary)] normal-case leading-normal text-center select-none pointer-events-none">
                  View, resume, or delete previously saved Excel worksheets.
                  <div className="w-1.5 h-1.5 absolute top-full left-1/2 -translate-x-1/2 -mt-1 rotate-45 bg-[var(--gem-card)] border-r border-b border-[var(--gem-border)]"></div>
                </div>
              </div>
            </button>
            <button
              onClick={() => setActiveTab("upload")}
              className={`px-3.5 py-1.5 rounded-t-lg text-[11px] font-black tracking-wide transition-all whitespace-nowrap flex items-center gap-1.5 ${
                activeTab === "upload"
                  ? "bg-slate-900 text-white shadow-md"
                  : "bg-slate-50 text-slate-500 hover:bg-slate-200"
              }`}
            >
              <FiUploadCloud /> Upload Sheet
              <div className="relative group flex items-center ml-1">
                <FiInfo size={12} className="text-slate-400 hover:text-slate-700 transition-colors cursor-help" />
                <div className="absolute bottom-full left-1/2 -translate-x-1/2 mb-2 hidden group-hover:block z-50 w-44 bg-[var(--gem-card)] border border-[var(--gem-border)] p-2 rounded-lg shadow-2xl text-[9px] font-black text-[var(--gem-text-primary)] normal-case leading-normal text-center select-none pointer-events-none">
                  Upload client Excel sheets to map requirements to live stock.
                  <div className="w-1.5 h-1.5 absolute top-full left-1/2 -translate-x-1/2 -mt-1 rotate-45 bg-[var(--gem-card)] border-r border-b border-[var(--gem-border)]"></div>
                </div>
              </div>
            </button>
            <button
              onClick={() => setActiveTab("checklist")}
              className={`px-3.5 py-1.5 rounded-t-lg text-[11px] font-black tracking-wide transition-all whitespace-nowrap flex items-center gap-1.5 ${
                activeTab === "checklist"
                  ? "bg-slate-900 text-white shadow-md"
                  : "bg-slate-50 text-slate-500 hover:bg-slate-200"
              }`}
            >
              <FiCheckCircle /> Sync Checklist
              <div className="relative group flex items-center ml-1">
                <FiInfo size={12} className="text-slate-400 hover:text-slate-700 transition-colors cursor-help" />
                <div className="absolute bottom-full left-1/2 -translate-x-1/2 mb-2 hidden group-hover:block z-50 w-44 bg-[var(--gem-card)] border border-[var(--gem-border)] p-2 rounded-lg shadow-2xl text-[9px] font-black text-[var(--gem-text-primary)] normal-case leading-normal text-center select-none pointer-events-none">
                  Track item sync statuses and perform rate revisions for firms.
                  <div className="w-1.5 h-1.5 absolute top-full left-1/2 -translate-x-1/2 -mt-1 rotate-45 bg-[var(--gem-card)] border-r border-b border-[var(--gem-border)]"></div>
                </div>
              </div>
            </button>
            <button
              onClick={() => setActiveTab("master")}
              className={`px-3.5 py-1.5 rounded-t-lg text-[11px] font-black tracking-wide transition-all whitespace-nowrap flex items-center gap-1.5 ${
                activeTab === "master"
                  ? "bg-slate-900 text-white shadow-md"
                  : "bg-slate-50 text-slate-500 hover:bg-slate-200"
              }`}
            >
              <FiList /> Master List
              <div className="relative group flex items-center ml-1">
                <FiInfo size={12} className="text-slate-400 hover:text-slate-700 transition-colors cursor-help" />
                <div className="absolute bottom-full left-1/2 -translate-x-1/2 mb-2 hidden group-hover:block z-50 w-44 bg-[var(--gem-card)] border border-[var(--gem-border)] p-2 rounded-lg shadow-2xl text-[9px] font-black text-[var(--gem-text-primary)] normal-case leading-normal text-center select-none pointer-events-none">
                  Consolidated directory of all matched and mapped items.
                  <div className="w-1.5 h-1.5 absolute top-full left-1/2 -translate-x-1/2 -mt-1 rotate-45 bg-[var(--gem-card)] border-r border-b border-[var(--gem-border)]"></div>
                </div>
              </div>
            </button>
            <Link
              href="/dashboard/gem-sync/catalogue"
              className="px-3.5 py-1.5 rounded-t-lg text-[11px] font-black tracking-wide transition-all whitespace-nowrap flex items-center gap-1.5 bg-slate-50 text-slate-500 hover:bg-slate-200"
            >
              <FiLink /> GeM Catalogue
              <div className="relative group flex items-center ml-1">
                <FiInfo size={12} className="text-slate-400 hover:text-slate-700 transition-colors cursor-help" />
                <div className="absolute bottom-full left-1/2 -translate-x-1/2 mb-2 hidden group-hover:block z-50 w-52 bg-[var(--gem-card)] border border-[var(--gem-border)] p-2 rounded-lg shadow-2xl text-[9px] font-black text-[var(--gem-text-primary)] normal-case leading-normal text-center select-none pointer-events-none">
                  Opens on its own page now — it was the slowest thing to load here, and most visits never needed it.
                  <div className="w-1.5 h-1.5 absolute top-full left-1/2 -translate-x-1/2 -mt-1 rotate-45 bg-[var(--gem-card)] border-r border-b border-[var(--gem-border)]"></div>
                </div>
              </div>
            </Link>
          </div>

          {/* =================== TAB 1: UPLOAD & MAP SHEET =================== */}
          {activeTab === "upload" && (
            <div className="space-y-3">

              {/* Excel Upload Card (Full width) */}
              <div className="bg-[var(--gem-card)] p-3.5 rounded-xl border border-[var(--gem-border)] shadow-xl flex flex-col justify-between gap-2.5 gem-sync-card">
                <div className="flex flex-col sm:flex-row sm:justify-between sm:items-start gap-2">
                  <div>
                    <h3 className="text-[11px] font-black text-[var(--gem-text-secondary)] uppercase tracking-widest flex items-center gap-1.5 mb-1">
                      <FiUploadCloud className="text-blue-500" size={13} /> Upload Excel File
                    </h3>
                    <p className="text-[var(--gem-text-secondary)] text-[10px]">
                      Client's Excel with <b>item name</b>, <b>specification</b>, <b>quantity</b>, <b>unit</b>, <b>remark</b> columns.
                    </p>
                  </div>

                  {uploadedRows.length > 0 && (
                    <div className="flex bg-[var(--gem-table-header)] p-0.5 rounded-lg border border-[var(--gem-border)] shrink-0">
                      <button
                        type="button"
                        onClick={() => setMappingStatusFilter("uncompleted")}
                        className={`px-2 py-1 rounded-md text-[10px] font-black uppercase tracking-wider transition-all whitespace-nowrap ${
                          mappingStatusFilter === "uncompleted"
                            ? "bg-blue-600 text-white shadow-md"
                            : "text-[var(--gem-text-secondary)] hover:text-[var(--gem-text-primary)]"
                        }`}
                      >
                        Uncompleted ({uncompletedRowsCount})
                      </button>
                      <button
                        type="button"
                        onClick={() => setMappingStatusFilter("completed")}
                        className={`px-2 py-1 rounded-md text-[10px] font-black uppercase tracking-wider transition-all whitespace-nowrap ${
                          mappingStatusFilter === "completed"
                            ? "bg-emerald-600 text-white shadow-md"
                            : "text-[var(--gem-text-secondary)] hover:text-[var(--gem-text-primary)]"
                        }`}
                      >
                        Completed ({completedRowsCount})
                      </button>
                      <button
                        type="button"
                        onClick={() => setMappingStatusFilter("not_available")}
                        className={`px-2 py-1 rounded-md text-[10px] font-black uppercase tracking-wider transition-all whitespace-nowrap ${
                          mappingStatusFilter === "not_available"
                            ? "bg-rose-600 text-white shadow-md"
                            : "text-[var(--gem-text-secondary)] hover:text-[var(--gem-text-primary)]"
                        }`}
                      >
                        Not Available ({notAvailableRowsCount})
                      </button>
                      <button
                        type="button"
                        onClick={() => setMappingStatusFilter("all")}
                        className={`px-2 py-1 rounded-md text-[10px] font-black uppercase tracking-wider transition-all whitespace-nowrap ${
                          mappingStatusFilter === "all"
                            ? "bg-[var(--gem-table-header)] text-[var(--gem-text-primary)] shadow-md"
                            : "text-[var(--gem-text-secondary)] hover:text-[var(--gem-text-primary)]"
                        }`}
                      >
                        All ({uploadedRows.length})
                      </button>
                    </div>
                  )}
                </div>

                <div className="flex flex-col sm:flex-row gap-2 items-center">
                  <input
                    type="file"
                    accept=".xlsx, .xls"
                    onChange={handleExcelUpload}
                    className="hidden"
                    ref={fileInputRef}
                  />

                  {!fileName && (
                    <>
                      <button
                        onClick={() => fileInputRef.current?.click()}
                        className="w-full sm:w-auto flex items-center justify-center gap-1.5 py-2 px-3.5 rounded-lg font-black text-[10px] uppercase tracking-wider transition-all border bg-[var(--gem-table-header)] text-[var(--gem-text-primary)] border-[var(--gem-border)] hover:bg-[var(--gem-table-row-hover)] cursor-pointer"
                      >
                        <FiUploadCloud size={13} /> Choose Excel Sheet
                      </button>

                      <button
                        onClick={() => setShowBuildSheetModal(true)}
                        className="w-full sm:w-auto flex items-center justify-center gap-1.5 py-2 px-3.5 rounded-lg font-black text-[10px] uppercase tracking-wider transition-all border bg-[var(--gem-table-header)] text-[var(--gem-text-primary)] border-[var(--gem-border)] hover:bg-[var(--gem-table-row-hover)] cursor-pointer"
                      >
                        <FiPlus size={13} /> Build From Scratch
                      </button>
                    </>
                  )}

                  {/* Once a sheet is loaded, Change Sheet/Build From Scratch/Save to
                      Library/Clear Sheet fold into one dropdown - they're occasional
                      maintenance actions, not the main per-row workflow, so they don't
                      need to sit open as 4 separate buttons any more. Portaled + fixed-
                      positioned same as the row Actions kebab menu. */}
                  {fileName && (
                    <div className="relative">
                      <button
                        type="button"
                        onClick={(e) => {
                          if (showSheetOptionsMenu) {
                            setShowSheetOptionsMenu(false);
                            return;
                          }
                          const rect = e.currentTarget.getBoundingClientRect();
                          setSheetOptionsMenuPos({ top: rect.bottom + 6, left: rect.left });
                          setShowSheetOptionsMenu(true);
                        }}
                        className="w-full sm:w-auto flex items-center justify-center gap-1.5 py-2 px-3.5 rounded-lg font-black text-[10px] uppercase tracking-wider transition-all border bg-[var(--gem-table-header)] text-[var(--gem-text-primary)] border-[var(--gem-border)] hover:bg-[var(--gem-table-row-hover)] cursor-pointer"
                      >
                        Sheet Options {showSheetOptionsMenu ? <FiChevronUp size={12} /> : <FiChevronDown size={12} />}
                      </button>

                      {showSheetOptionsMenu && sheetOptionsMenuPos && createPortal(
                        <>
                          <div className="fixed inset-0 z-[90]" onClick={() => setShowSheetOptionsMenu(false)} />
                          <div
                            className="fixed z-[100] w-56 bg-[var(--gem-card)] border border-[var(--gem-border)] rounded-xl shadow-2xl p-1.5 space-y-1 animate-in fade-in"
                            style={{ top: sheetOptionsMenuPos.top, left: sheetOptionsMenuPos.left }}
                          >
                            <button
                              type="button"
                              onClick={() => { fileInputRef.current?.click(); setShowSheetOptionsMenu(false); }}
                              className="w-full flex items-center gap-2 text-left text-xs font-bold text-[var(--gem-text-primary)] hover:bg-[var(--gem-table-header)] rounded-lg px-2.5 py-2 transition-colors"
                            >
                              <FiUploadCloud size={13} /> Change Sheet
                            </button>
                            <button
                              type="button"
                              onClick={() => { setShowBuildSheetModal(true); setShowSheetOptionsMenu(false); }}
                              className="w-full flex items-center gap-2 text-left text-xs font-bold text-[var(--gem-text-primary)] hover:bg-[var(--gem-table-header)] rounded-lg px-2.5 py-2 transition-colors"
                            >
                              <FiPlus size={13} /> Build From Scratch
                            </button>
                            {uploadedRows.length > 0 && (
                              <button
                                type="button"
                                onClick={() => { handleSaveToLibrary(); setShowSheetOptionsMenu(false); }}
                                disabled={savingToLibrary}
                                title="Save this upload to the Sheet Library right now, instead of waiting on auto-save"
                                className="w-full flex items-center gap-2 text-left text-xs font-bold text-blue-700 hover:bg-blue-50 rounded-lg px-2.5 py-2 transition-colors disabled:opacity-50"
                              >
                                <FiUploadCloud size={13} /> {savingToLibrary ? "Saving..." : "Save to Library"}
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => { handleClearSheet(); setShowSheetOptionsMenu(false); }}
                              className="w-full flex items-center gap-2 text-left text-xs font-bold text-red-600 hover:bg-red-50 rounded-lg px-2.5 py-2 transition-colors"
                            >
                              Clear Sheet
                            </button>
                          </div>
                        </>,
                        document.body
                      )}
                    </div>
                  )}

                  {fileName && uploadedRows.length > 0 && (
                    <div className="flex items-center gap-1 py-1 px-1.5 rounded-lg border border-[var(--gem-border)] bg-[var(--gem-table-header)]">
                      <select
                        value={selectedRateType}
                        onChange={(e) => setSelectedRateType(e.target.value as RateType)}
                        className="bg-transparent text-[10px] font-black uppercase text-[var(--gem-text-primary)] focus:outline-none py-1 px-1"
                      >
                        <option value="A">Rate A</option>
                        <option value="B">Rate B</option>
                        <option value="C">Rate C</option>
                        <option value="D">Rate D</option>
                      </select>
                      <button
                        onClick={() => {
                          if (confirm(`Apply Rate ${selectedRateType} to every matched row in this sheet? This overwrites the Rate column wherever a Rate ${selectedRateType} is set in the Master Rate Sheet.`)) {
                            applyMasterRateToSheet(selectedRateType);
                          }
                        }}
                        title="Fill this sheet's Rate column from the Master Rate Sheet, using the selected rate type"
                        className="flex items-center gap-1 py-1 px-2.5 rounded-md font-black text-[10px] uppercase tracking-wider bg-indigo-600 text-white hover:bg-indigo-700 transition-colors"
                      >
                        Apply Rate
                      </button>
                      <button
                        onClick={() => {
                          if (confirm(`Push this sheet's rates into the Master Rate Sheet? An item with one rate in this sheet goes into Rate ${selectedRateType}; an item with multiple different rates auto-sorts them ascending into Rate A-D instead.`)) {
                            pushSheetRatesToMaster(selectedRateType);
                          }
                        }}
                        title="Push rates typed in this sheet back into the Master Rate Sheet"
                        className="flex items-center gap-1 py-1 px-2.5 rounded-md font-black text-[10px] uppercase tracking-wider bg-teal-600 text-white hover:bg-teal-700 transition-colors"
                      >
                        Push to Master
                      </button>
                    </div>
                  )}

                  {fileName && (
                    <span className="inline-flex items-center gap-1">
                      <span className="text-[10px] text-emerald-700 font-bold bg-emerald-50 py-1 px-2.5 rounded-lg border border-emerald-200 truncate max-w-xs">
                        ✓ {fileName} ({uploadedRows.length} rows)
                      </span>
                      <LinkedTaskButton
                        className="border border-slate-200 bg-white"
                        prefill={{
                          title: `Sheet: ${fileName}`,
                          category: "GEM_CATALOGUE",
                          links: {
                            sheetId: activeSheetId || "",
                            sheetName: fileName,
                            buyerName: allBuyerOptions.find((b) => b.id === selectedBuyerId || b.name === selectedBuyerId)?.name || "",
                          },
                        }}
                      />
                    </span>
                  )}

                  {saveToLibraryStatus && (
                    <span
                      className={`text-[10px] font-bold py-1 px-2.5 rounded-lg border truncate max-w-xs ${
                        saveToLibraryStatus.startsWith("Failed")
                          ? "text-red-700 bg-red-50 border-red-200"
                          : "text-emerald-700 bg-emerald-50 border-emerald-200"
                      }`}
                    >
                      {saveToLibraryStatus}
                    </span>
                  )}

                  {/* Toggles the per-firm chip list in the Firm Totals bar
                      below - lives here instead of in that bar so it sits
                      with the rest of this toolbar's controls. Same in both
                      Compact and Detailed row density, since this bar isn't
                      part of that toggle at all. */}
                  {uploadedRows.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setShowFirmTotals(v => !v)}
                      className="w-full sm:w-auto flex items-center justify-center gap-1 text-[10px] font-black uppercase tracking-wider py-2 px-3.5 rounded-lg bg-[var(--gem-table-header)] text-[var(--gem-text-primary)] border border-[var(--gem-border)] hover:bg-[var(--gem-table-row-hover)] transition-all"
                    >
                      {showFirmTotals ? <FiChevronUp size={11} /> : <FiChevronDown size={11} />}
                      Firm Totals ({firmWiseTotals.length})
                    </button>
                  )}

                  {/* Grand Total always shows here, next to the toggle - so
                      it's never lost even when the per-firm bar below is
                      collapsed and not rendered at all. */}
                  {uploadedRows.length > 0 && (
                    <span className="text-[10px] font-black text-emerald-700 bg-emerald-50 py-1 px-2.5 rounded-lg border border-emerald-200">
                      Grand Total: ₹{sheetGrandTotal.toLocaleString("en-IN")}
                    </span>
                  )}
                </div>
              </div>

              {/* Firm-wise total value report for this sheet - only rendered
                  at all once the Firm Totals toggle above is on, so there's
                  no near-empty bar sitting on screen the rest of the time. */}
              {uploadedRows.length > 0 && showFirmTotals && (
                <div className="bg-[var(--gem-card)] p-2 rounded-xl border border-[var(--gem-border)] shadow-xl flex flex-wrap items-center gap-1.5 gem-sync-card">
                  {firmWiseTotals.map(f => (
                    <span
                      key={f.firmCode}
                      title={f.firmName ? `${f.firmCode} - ${f.firmName}` : f.firmCode}
                      className={`text-[10px] font-bold py-1 px-2.5 rounded-lg border ${
                        f.firmCode === "Unassigned"
                          ? "text-amber-700 bg-amber-50 border-amber-200"
                          : "text-[var(--gem-text-primary)] bg-[var(--gem-table-header)] border-[var(--gem-border)]"
                      }`}
                    >
                      {f.firmCode}: ₹{f.total.toLocaleString("en-IN")}
                    </span>
                  ))}
                </div>
              )}

              {/* Uploaded rows matching table */}
              {uploadedRows.length > 0 && (
                <div className="bg-[var(--gem-card)] rounded-xl border border-[var(--gem-border)] shadow-xl overflow-hidden gem-sync-card">

                  {/* Table title bar - the search boxes, firm totals, and
                      per-row extras (comment/quick-fill/last-quote) all used
                      to sit open at once, which made the console feel busy.
                      Filters and row density now collapse behind a click,
                      default to the simpler state, and expand on demand. */}
                  <div className="p-3 border-b border-[var(--gem-border)] bg-[var(--gem-table-header)] flex flex-col gap-2">
                  <div className="flex flex-col sm:flex-row sm:justify-between sm:items-center gap-2">
                    <div>
                      <h3 className="font-black text-[11px] uppercase tracking-wider text-[var(--gem-text-primary)]">Requirement Mapping Console</h3>
                      <p className="text-[10px] text-[var(--gem-text-secondary)]">Map each row to inventory and pick which Firm handles it.</p>
                    </div>

                    <div className="flex items-center flex-wrap gap-1.5">
                      {/* Detailed view always shows Filters open (see the panel
                          below) - the toggle only makes sense in Compact view,
                          where it's collapsed by default. */}
                      {rowDensity === "compact" && (
                        <button
                          type="button"
                          onClick={() => setShowFilters(v => !v)}
                          title="Search/filter this table"
                          className={`text-[10px] font-black uppercase tracking-wider py-1.5 px-3 rounded-lg border transition-all flex items-center gap-1.5 ${
                            activeRowFilterCount > 0
                              ? "bg-blue-600 text-white border-blue-600"
                              : "bg-[var(--gem-card)] hover:bg-[var(--gem-table-header)] text-[var(--gem-text-primary)] border-[var(--gem-border)]"
                          }`}
                        >
                          {showFilters ? <FiChevronUp size={12} /> : <FiChevronDown size={12} />}
                          Filters{activeRowFilterCount > 0 ? ` (${activeRowFilterCount})` : ""}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setRowDensity(d => d === "compact" ? "detailed" : "compact")}
                        title="Toggle how much per-row detail is shown"
                        className="bg-[var(--gem-card)] hover:bg-[var(--gem-table-header)] text-[var(--gem-text-primary)] border border-[var(--gem-border)] font-black text-[10px] uppercase tracking-wider py-1.5 px-3 rounded-lg transition-all"
                      >
                        {rowDensity === "compact" ? "Show Full Detail" : "Compact View"}
                      </button>
                      {mappingStatusFilter === "all" && (
                        <>
                          <button
                            onClick={handlePreviewFilledExcel}
                            className="bg-[var(--gem-card)] hover:bg-[var(--gem-table-header)] text-[var(--gem-text-primary)] border border-[var(--gem-border)] font-black text-[10px] uppercase tracking-wider py-1.5 px-3 rounded-lg transition-all flex items-center justify-center gap-1.5"
                          >
                            <FiEye size={12} /> Preview
                          </button>
                          <button
                            onClick={handleDownloadFilledExcel}
                            className="bg-emerald-600 hover:bg-emerald-700 text-white font-black text-[10px] uppercase tracking-wider py-1.5 px-3 rounded-lg transition-all flex items-center justify-center gap-1.5 shadow-lg"
                          >
                            <FiDownload size={12} /> Download Filled Excel
                          </button>
                        </>
                      )}
                    </div>
                  </div>

                  {/* One box per column, matching the table's own column
                      order, so a search sits over the thing it searches.
                      Always open in "detailed" row density - only Compact
                      keeps it collapsed behind the Filters toggle above. */}
                  {(rowDensity === "detailed" || showFilters) && (
                    <div className="flex flex-wrap items-center justify-center gap-1.5 pt-2 border-t border-[var(--gem-border)]">
                      <input
                        type="text"
                        value={rowSearchRequirement}
                        onChange={(e) => setRowSearchRequirement(e.target.value)}
                        title="Comma-separate multiple words to match any of them"
                        placeholder="Requirement... (a, b, c)"
                        className="w-[140px] bg-[var(--gem-card)] border border-[var(--gem-border)] rounded-lg py-1.5 px-2.5 text-[11px] text-[var(--gem-text-primary)] font-semibold focus:outline-none focus:border-blue-500"
                      />
                      <input
                        type="text"
                        value={rowSearchInventory}
                        onChange={(e) => setRowSearchInventory(e.target.value)}
                        title="Comma-separate multiple words to match any of them"
                        placeholder="Inventory mapping... (a, b, c)"
                        className="w-[160px] bg-[var(--gem-card)] border border-[var(--gem-border)] rounded-lg py-1.5 px-2.5 text-[11px] text-[var(--gem-text-primary)] font-semibold focus:outline-none focus:border-blue-500"
                      />
                      <input
                        type="text"
                        value={rowSearchFirm}
                        onChange={(e) => setRowSearchFirm(e.target.value)}
                        title="Comma-separate multiple words to match any of them"
                        placeholder="Firm... (a, b, c)"
                        className="w-[110px] bg-[var(--gem-card)] border border-[var(--gem-border)] rounded-lg py-1.5 px-2.5 text-[11px] text-[var(--gem-text-primary)] font-semibold focus:outline-none focus:border-blue-500"
                      />
                      <input
                        type="text"
                        value={rowSearchRate}
                        onChange={(e) => setRowSearchRate(e.target.value)}
                        placeholder="Rate..."
                        className="w-[80px] bg-[var(--gem-card)] border border-[var(--gem-border)] rounded-lg py-1.5 px-2.5 text-[11px] text-[var(--gem-text-primary)] font-semibold focus:outline-none focus:border-blue-500"
                      />
                      <input
                        type="text"
                        value={rowSearchGemLink}
                        onChange={(e) => setRowSearchGemLink(e.target.value)}
                        placeholder="GeM link..."
                        className="w-[150px] bg-[var(--gem-card)] border border-[var(--gem-border)] rounded-lg py-1.5 px-2.5 text-[11px] text-[var(--gem-text-primary)] font-semibold focus:outline-none focus:border-blue-500"
                      />
                      <input
                        type="text"
                        value={rowSearchRemark}
                        onChange={(e) => setRowSearchRemark(e.target.value)}
                        title="Comma-separate multiple words to match any of them"
                        placeholder="Remark... (a, b, c)"
                        className="w-[110px] bg-[var(--gem-card)] border border-[var(--gem-border)] rounded-lg py-1.5 px-2.5 text-[11px] text-[var(--gem-text-primary)] font-semibold focus:outline-none focus:border-blue-500"
                      />
                      <input
                        type="text"
                        value={rowSearchSpecification}
                        onChange={(e) => setRowSearchSpecification(e.target.value)}
                        title="Comma-separate multiple words to match any of them"
                        placeholder="Specification... (a, b, c)"
                        className="w-[130px] bg-[var(--gem-card)] border border-[var(--gem-border)] rounded-lg py-1.5 px-2.5 text-[11px] text-[var(--gem-text-primary)] font-semibold focus:outline-none focus:border-blue-500"
                      />
                      <select
                        value={rowSearchCart}
                        onChange={(e) => setRowSearchCart(e.target.value as "all" | "cart" | "uncart")}
                        title="Filter by cart status"
                        className="bg-[var(--gem-card)] border border-[var(--gem-border)] rounded-lg py-1.5 px-2.5 text-[11px] text-[var(--gem-text-primary)] font-semibold focus:outline-none focus:border-blue-500"
                      >
                        <option value="all">Cart: All</option>
                        <option value="cart">Cart: In Cart</option>
                        <option value="uncart">Cart: Not in Cart</option>
                      </select>
                      <select
                        value={rowSearchLinkIssue}
                        onChange={(e) => setRowSearchLinkIssue(e.target.value as "all" | "flagged" | "resolved" | "never")}
                        title="Filter by manually flagged link issues"
                        className="bg-[var(--gem-card)] border border-[var(--gem-border)] rounded-lg py-1.5 px-2.5 text-[11px] text-[var(--gem-text-primary)] font-semibold focus:outline-none focus:border-blue-500"
                      >
                        <option value="all">Link Issue: All</option>
                        <option value="flagged">Link Issue: Flagged</option>
                        <option value="resolved">Link Issue: Resolved</option>
                        <option value="never">Link Issue: Never Flagged</option>
                      </select>
                      {anyRowSearchActive && (
                        <button
                          type="button"
                          onClick={clearRowSearches}
                          title="Clear all searches"
                          className="w-7 h-7 flex items-center justify-center rounded-lg bg-[var(--gem-card)] hover:bg-rose-50 text-rose-600 border border-[var(--gem-border)] hover:border-rose-300 transition-colors"
                        >
                          <FiX size={12} />
                        </button>
                      )}
                    </div>
                  )}
                  </div>

                  {/* Variant Group bar - only while rows are selected, so it
                      never takes up room during ordinary mapping work. */}
                  {selectedRowIndices.size > 0 && (
                    <div className="px-3 py-2 border-b border-[var(--gem-border)] bg-blue-50/60 flex flex-wrap items-center gap-2">
                      <span className="text-[11px] font-black uppercase tracking-wider text-blue-800">
                        {selectedRowIndices.size} row{selectedRowIndices.size === 1 ? "" : "s"} selected
                      </span>
                      <input
                        type="text"
                        value={groupLinkDraft}
                        onChange={(e) => setGroupLinkDraft(e.target.value)}
                        placeholder="GeM link for the group (blank = keep the existing one)"
                        className="flex-1 min-w-[220px] bg-white border border-blue-200 rounded-lg py-1.5 px-2.5 text-[11px] text-slate-800 focus:outline-none focus:border-blue-500"
                      />
                      <button
                        type="button"
                        onClick={handleCreateVariantGroup}
                        title="Group the selected rows under one GeM listing - link, firm, rate and min qty are shared, the merged qty total is shown separately"
                        className="bg-blue-600 hover:bg-blue-700 text-white text-[10px] font-black uppercase tracking-wider py-1.5 px-3 rounded-lg transition-all flex items-center gap-1.5"
                      >
                        <FiLink size={12} /> Group as one GeM link
                      </button>
                      <button
                        type="button"
                        onClick={handleUngroupVariantRows}
                        title="Break up the whole group of the selected rows"
                        className="bg-[var(--gem-card)] hover:bg-rose-50 text-rose-600 border border-rose-200 text-[10px] font-black uppercase tracking-wider py-1.5 px-3 rounded-lg transition-all"
                      >
                        Ungroup
                      </button>
                      <button
                        type="button"
                        onClick={clearRowSelection}
                        className="text-[10px] font-bold uppercase tracking-wider text-slate-500 hover:text-slate-800 py-1.5 px-2"
                      >
                        Clear
                      </button>
                    </div>
                  )}

                  {/* Excel Sheet Table */}
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs border-collapse">
                      <thead>
                        <tr className="bg-[var(--gem-table-header)] text-[var(--gem-text-secondary)] font-black uppercase tracking-wider border-b border-[var(--gem-border)] text-[11px]">
                          <th className="py-2 px-2.5 text-center w-8 min-w-[32px]">
                            <input
                              type="checkbox"
                              title="Select every row currently visible"
                              checked={visibleUploadedRows.length > 0 && visibleUploadedRows.every(r => selectedRowIndices.has(r.index))}
                              onChange={(e) => {
                                const visible = visibleUploadedRows.map(r => r.index);
                                setSelectedRowIndices(prev => {
                                  const next = new Set(prev);
                                  if (e.target.checked) visible.forEach(i => next.add(i));
                                  else visible.forEach(i => next.delete(i));
                                  return next;
                                });
                              }}
                              className="w-3.5 h-3.5 rounded border-[var(--gem-border)] text-blue-600 focus:ring-0 focus:ring-offset-0 cursor-pointer"
                            />
                          </th>
                          <th className="py-2 px-2.5 text-center w-8 min-w-[32px]">#</th>
                          <th className="py-2 px-2.5 w-[210px] min-w-[210px]">Requirement</th>
                          <th className="py-2 px-2.5 text-center w-16 min-w-[64px]">Qty</th>
                          <th className="py-2 px-2.5 w-[280px] min-w-[280px]">Inventory Mapping</th>
                          <th className="py-2 px-2.5 w-[130px] min-w-[130px]">Firm</th>
                          <th className="py-2 px-2.5 w-[85px] min-w-[85px]">Rate (₹)</th>
                          <th className="py-2 px-2.5 w-[80px] min-w-[80px]">Stock</th>
                          <th className="py-2 px-2.5 w-[70px] min-w-[70px]">Min Qty</th>
                          <th className="py-2 px-2.5 w-[150px] min-w-[150px]">
                            <div className="flex items-center gap-1.5">
                              <span>GeM Link</span>
                              <button
                                type="button"
                                onClick={toggleGemLinkSort}
                                title={
                                  gemLinkSortMode === "filledFirst"
                                    ? "Showing filled links first - click to bring blank links to the top"
                                    : "Bring blank GeM Links to the top - click again to show filled links first"
                                }
                                className={`p-1 rounded normal-case transition-colors ${
                                  gemLinkSortMode !== "none"
                                    ? "bg-blue-600 text-white"
                                    : "text-[var(--gem-text-secondary)] hover:text-[var(--gem-text-primary)] hover:bg-[var(--gem-table-row-hover)]"
                                }`}
                              >
                                {gemLinkSortMode === "filledFirst" ? <FiArrowDown size={11} /> : <FiArrowUp size={11} />}
                              </button>
                            </div>
                          </th>
                          <th className={`py-2 px-2.5 text-center ${rowDensity === "compact" ? "w-[70px] min-w-[70px]" : "w-[165px] min-w-[165px]"}`}>Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--gem-border)]/60">
                        {filteredUploadedRows.length === 0 && (
                          <tr>
                            <td colSpan={11} className="py-10 text-center text-[var(--gem-text-secondary)] text-xs">
                              {mappingStatusFilter === "completed"
                                ? "No rows linked yet."
                                : mappingStatusFilter === "not_available"
                                ? "No rows marked Not Available."
                                : "🎉 All rows are linked — nothing uncompleted left."}
                            </td>
                          </tr>
                        )}
                        {visibleUploadedRows.map((row) => {
                          const isMatched = !!row.mappedItemId;
                          const mappedItem = itemsById.get(row.mappedItemId);
                          // Drives all three end-of-row markers below, so it is
                          // resolved once here instead of per marker.
                          const gemSyncStatus = getRowGemSyncStatus(row);

                          // Extract optional original row fields
                          const origRow = originalExcelData[row.index] || {};
                          const specification = origRow["Specification"] || origRow["specification"] || origRow["Spec"] || origRow["spec"] || "";
                          const unit = origRow["Unit"] || origRow["unit"] || "";
                          const remark = origRow["Remark"] || origRow["remark"] || "";

                          // Duplicate rate warning check
                          const duplicateWarning = checkDuplicateRateWarning(row.mappedItemId, row.rate, row.firmCode);

                          // Returning buyer history hint
                          const lastQuoted = getLastQuotedHint(row.mappedItemId, selectedBuyerId);

                          return (
                            <tr
                              key={row.index}
                              className={`hover:bg-[var(--gem-table-row-hover)] transition-colors ${
                                row.linkIssueStatus === "flagged" ? "outline outline-2 -outline-offset-1 outline-orange-400" : ""
                              }`}
                            >

                              <td className="py-2 px-2.5 text-center min-w-[32px]">
                                <input
                                  type="checkbox"
                                  checked={selectedRowIndices.has(row.index)}
                                  onChange={() => toggleRowSelected(row.index)}
                                  className="w-3.5 h-3.5 rounded border-[var(--gem-border)] text-blue-600 focus:ring-0 focus:ring-offset-0 cursor-pointer"
                                />
                              </td>

                              <td className="py-2 px-2.5 text-center text-[var(--gem-text-secondary)] font-mono text-xs min-w-[32px]">
                                <div className="flex flex-col items-center gap-1">
                                  <span>{row.index + 1}</span>
                                  <input
                                    type="checkbox"
                                    checked={!!row.addedToCart}
                                    onChange={() => {
                                      const nowAdded = !row.addedToCart;
                                      patchRow(row.index, {
                                        addedToCart: nowAdded,
                                        addedToCartBy: nowAdded ? (currentUsername || "Unknown") : undefined,
                                        addedToCartAt: nowAdded ? new Date().toISOString() : undefined,
                                      });
                                    }}
                                    title={
                                      row.addedToCart && row.addedToCartAt
                                        ? `Added to cart${row.addedToCartBy ? ` by ${row.addedToCartBy}` : ""} on ${formatDateTime(row.addedToCartAt)}`
                                        : "Added to cart on GeM?"
                                    }
                                    className="w-2.5 h-2.5 accent-emerald-600 cursor-pointer"
                                  />
                                </div>
                              </td>

                              {/* Grouped rows carry their group's tint here, the same hex
                                  the Excel item-name cell gets - explicit dark text, since
                                  these light fills sit on a dark card in dark mode. */}
                              <td
                                className="py-2 px-2.5 w-[210px] min-w-[210px] leading-tight"
                                style={row.variantGroupId ? {
                                  backgroundColor: variantColor(row.variantGroupColor).ui,
                                  borderLeft: "3px solid rgba(0,0,0,0.18)",
                                  color: "#0f172a",
                                } : undefined}
                              >
                                <div className="flex items-center gap-1">
                                  <span className={`font-bold text-xs ${row.variantGroupId ? "" : "text-[var(--gem-text-primary)]"}`}>{row.originalName}</span>
                                  <button
                                    type="button"
                                    onClick={() => cycleRowLinkIssue(row.index)}
                                    title={
                                      row.linkIssueStatus === "flagged"
                                        ? `Flagged: link issue${row.linkIssueBy ? ` - by ${row.linkIssueBy}` : ""}${row.linkIssueComment ? ` (${row.linkIssueComment})` : ""}. Click to mark resolved.`
                                        : row.linkIssueStatus === "resolved"
                                        ? `Resolved${row.linkIssueResolvedBy ? ` - by ${row.linkIssueResolvedBy}` : ""}${row.linkIssueComment ? ` (was: ${row.linkIssueComment})` : ""}. Click to re-flag if it breaks again.`
                                        : "Flag Link Issue - link maps fine but doesn't actually work on GeM (not L1, cart-add fails for buyer, etc)"
                                    }
                                    className={`shrink-0 w-5 h-5 flex items-center justify-center rounded transition-colors ${
                                      row.linkIssueStatus === "flagged"
                                        ? "bg-orange-100 text-orange-700 border border-orange-400"
                                        : row.linkIssueStatus === "resolved"
                                        ? "bg-emerald-100 text-emerald-700 border border-emerald-400"
                                        : "bg-transparent hover:bg-orange-50 text-slate-300 hover:text-orange-500 border border-transparent hover:border-orange-300"
                                    }`}
                                  >
                                    {row.linkIssueStatus === "resolved" ? <FiCheck size={11} /> : <FiAlertTriangle size={11} />}
                                  </button>
                                </div>
                                {row.variantGroupId && (
                                  <span className="text-[9px] font-black uppercase tracking-wider text-slate-700 bg-white/70 border border-black/10 rounded px-1 py-0.5 inline-block mt-0.5">
                                    Variant group · {variantGroups.get(row.variantGroupId)?.rows.length || 0} rows
                                  </span>
                                )}
                                {specification && <span className={`text-[10px] block ${row.variantGroupId ? "text-slate-600" : "text-[var(--gem-text-secondary)]"}`}><b>Spec:</b> {specification}</span>}
                                {remark && <span className={`text-[10px] block ${row.variantGroupId ? "text-slate-600" : "text-[var(--gem-text-secondary)]"}`}><b>Remark:</b> {remark}</span>}
                                {row.rate > 0 && <span className={`text-[10px] block ${row.variantGroupId ? "text-slate-600" : "text-[var(--gem-text-secondary)]"}`}>Orig. Rate: ₹{row.rate}</span>}
                                {/* Compact view hides the empty comment box - it still shows
                                    once a comment exists, so nothing already written gets lost
                                    from view, but an empty box on every one of 400+ rows was
                                    most of what made the console feel busy. */}
                                {(rowDensity === "detailed" || row.comment) && (
                                  <input
                                    type="text"
                                    value={row.comment || ""}
                                    onChange={(e) => patchRow(row.index, { comment: e.target.value })}
                                    placeholder="Comment..."
                                    title="Comment for this item - goes into its own Comment column in Excel"
                                    className={`mt-1 w-full rounded py-1 px-1.5 text-[10px] focus:outline-none focus:border-blue-500 border ${
                                      row.comment
                                        ? "bg-amber-50 border-amber-300 text-slate-800 font-semibold"
                                        : "bg-[var(--gem-table-header)] border-[var(--gem-border)] text-[var(--gem-text-primary)]"
                                    }`}
                                  />
                                )}
                              </td>

                              <td className="py-2 px-2.5 text-center font-mono font-bold text-[var(--gem-text-primary)] text-xs w-16 min-w-[64px]">
                                <div>{row.qty || "—"}</div>
                                {unit && <div className="text-[10px] text-[var(--gem-text-secondary)] font-sans">{unit}</div>}
                                {row.variantGroupId && (
                                  <div
                                    className="text-[9px] font-sans font-black text-slate-700 mt-1 rounded px-1 py-0.5 border border-black/10"
                                    style={{ backgroundColor: variantColor(row.variantGroupColor).ui }}
                                    title="Merged quantity of this variant group"
                                  >
                                    Σ {groupQtyLabel(row.variantGroupId)}
                                  </div>
                                )}
                              </td>

                              <td className="py-2 px-2.5 w-[280px] min-w-[280px]">
                                <div className="space-y-1.5">
                                  {!isMatched && (
                                    <span className="text-[10px] font-black tracking-wider uppercase text-amber-500 bg-amber-500/10 py-0.5 px-2 rounded-md border border-amber-500/20 inline-flex items-center gap-1">
                                      <FiAlertTriangle size={11} /> New / Unmatched
                                    </span>
                                  )}

                                  <div className="flex gap-1.5">
                                    <div className="relative flex-1">
                                      <input
                                        key={row.mappedItemId}
                                        type="text"
                                        placeholder="Search or select stock..."
                                        className="w-full bg-[var(--gem-table-header)] border border-[var(--gem-border)] text-xs font-bold text-[var(--gem-text-primary)] rounded-lg py-2 px-2.5 focus:outline-none focus:border-blue-500"
                                        defaultValue={mappedItem ? `${mappedItem.sku} - ${mappedItem.itemName}` : ""}
                                        // Uncontrolled (defaultValue, not value) - a controlled value that
                                        // switches source on focus/blur fights the browser's own typing on
                                        // every keystroke, which was the cause of Backspace not visibly
                                        // deleting text. The `key` above still forces a remount (fresh
                                        // defaultValue) whenever mappedItemId changes, e.g. after picking a
                                        // suggestion or Undo. inventorySearchQuery here only drives the
                                        // dropdown's own filtering, never the input's own displayed value.
                                        onFocus={(e) => {
                                          setOpenInventoryDropdownRow(row.index);
                                          setInventorySearchQuery(prev => ({ ...prev, [row.index]: e.target.value }));
                                          setInventoryHighlightIndex(-1);
                                        }}
                                        onChange={(e) => {
                                          setInventorySearchQuery(prev => ({ ...prev, [row.index]: e.target.value }));
                                          setInventoryHighlightIndex(-1);
                                        }}
                                        onKeyDown={(e) => {
                                          if (openInventoryDropdownRow !== row.index || inventorySuggestions.length === 0) return;
                                          if (e.key === "ArrowDown") {
                                            e.preventDefault();
                                            setInventoryHighlightIndex(prev => {
                                              const next = prev < inventorySuggestions.length - 1 ? prev + 1 : 0;
                                              inventorySuggestionRefs.current[next]?.scrollIntoView({ block: "nearest" });
                                              return next;
                                            });
                                          } else if (e.key === "ArrowUp") {
                                            e.preventDefault();
                                            setInventoryHighlightIndex(prev => {
                                              const next = prev > 0 ? prev - 1 : inventorySuggestions.length - 1;
                                              inventorySuggestionRefs.current[next]?.scrollIntoView({ block: "nearest" });
                                              return next;
                                            });
                                          } else if (e.key === "Enter") {
                                            if (inventoryHighlightIndex >= 0 && inventorySuggestions[inventoryHighlightIndex]) {
                                              e.preventDefault();
                                              selectInventoryMapping(row, inventorySuggestions[inventoryHighlightIndex]);
                                            }
                                          }
                                        }}
                                        onBlur={() => {
                                          // Cleared to empty on blur with nothing picked - same as the
                                          // old datalist's onChange(!val) behavior.
                                          setTimeout(() => {
                                            setOpenInventoryDropdownRow(cur => (cur === row.index ? null : cur));
                                            if ((inventorySearchQuery[row.index] ?? "") === "" && row.mappedItemId) {
                                              const snapshot: Partial<UploadedRow> = {};
                                              ITEM_MAPPING_FIELDS.forEach(f => { (snapshot as Record<string, unknown>)[f] = row[f]; });
                                              setRowMappingUndo(prev => ({ ...prev, [row.index]: snapshot }));
                                              patchRow(row.index, { mappedItemId: "" });
                                            }
                                          }, 150);
                                        }}
                                      />

                                      {openInventoryDropdownRow === row.index && inventorySuggestions.length > 0 && (
                                        <div className="absolute z-20 mt-1 w-full max-h-64 overflow-y-auto bg-[var(--gem-card)] border border-[var(--gem-border)] rounded-lg shadow-2xl">
                                          {inventorySuggestions.map((item, idx) => {
                                            const alreadyLinked = (listingsByItemId.get(item._id)?.length || 0) > 0;
                                            return (
                                              <button
                                                type="button"
                                                key={item._id}
                                                ref={(el) => { inventorySuggestionRefs.current[idx] = el; }}
                                                onMouseEnter={() => setInventoryHighlightIndex(idx)}
                                                // preventDefault stops the input from blurring on this
                                                // click at all, so the onBlur "clear if empty" handler
                                                // below never races against this selection (it used to
                                                // read a stale mappedItemId from before the click and
                                                // immediately clear the mapping right back out).
                                                onMouseDown={(e) => { e.preventDefault(); selectInventoryMapping(row, item); }}
                                                className={`w-full text-left px-2.5 py-1.5 text-xs border-b border-[var(--gem-border)]/50 last:border-0 transition-colors flex items-center gap-1.5 ${
                                                  idx === inventoryHighlightIndex ? "bg-[var(--gem-table-header)]" : "hover:bg-[var(--gem-table-header)]"
                                                }`}
                                              >
                                                {alreadyLinked && <FiCheck className="text-emerald-600 shrink-0" size={13} />}
                                                <span className="font-bold text-[var(--gem-text-primary)]">
                                                  {item.sku} - {item.itemName}
                                                </span>
                                              </button>
                                            );
                                          })}
                                        </div>
                                      )}
                                    </div>

                                    {rowMappingUndo[row.index] && (
                                      <button
                                        type="button"
                                        onClick={() => undoItemMapping(row.index)}
                                        className="bg-slate-100 text-slate-500 border border-slate-200 hover:bg-slate-200 font-black p-1.5 rounded-lg transition-colors flex items-center justify-center shrink-0"
                                        title="Undo - restore the previous item mapping"
                                      >
                                        <FiRotateCcw size={12} />
                                      </button>
                                    )}

                                    {!isMatched && (
                                      <button
                                        onClick={() => {
                                          setUnmatchedIndex(row.index);
                                          setNewUnmatchedItem({
                                            name: row.originalName,
                                            firmCode: "",
                                            gemLink: "",
                                            rate: String(row.rate || ""),
                                            minQty: "1"
                                          });
                                        }}
                                        className="bg-blue-50 text-blue-600 border border-blue-200 hover:bg-blue-100 font-black p-1.5 rounded-lg transition-colors flex items-center justify-center shrink-0"
                                        title="Create item organically"
                                      >
                                        <FiPlus size={12} />
                                      </button>
                                    )}
                                  </div>

                                  {/* Suggested match from findSmartMatch - shown, not applied, until
                                      explicitly clicked (see the UploadedRow.suggestedItemId comment). */}
                                  {!isMatched && row.suggestedItemId && (() => {
                                    const suggested = itemsById.get(row.suggestedItemId);
                                    if (!suggested) return null;
                                    return (
                                      <div className="flex items-center gap-1 flex-wrap">
                                        <span className="text-[9px] font-black text-blue-700 uppercase tracking-wider shrink-0">Suggested:</span>
                                        <button
                                          type="button"
                                          onClick={() => applyItemMapping(row, row.suggestedItemId!)}
                                          className="bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-200 hover:border-blue-300 text-[9px] py-0.5 px-1.5 rounded font-bold transition-all"
                                          title="Click to fill this item mapping in"
                                        >
                                          {suggested.sku} - {suggested.itemName}
                                        </button>
                                      </div>
                                    );
                                  })()}

                                  {/* Quick Fill Options from Master List - compact single-line chip row.
                                      Hidden in the "compact" row density - "Show Full Detail" brings it back.
                                      Delisted listings are excluded (see toggleListingDelisted) - once marked
                                      dead they stop being offered as a one-click fill here or anywhere else. */}
                                  {rowDensity === "detailed" && isMatched && (
                                    (() => {
                                      const previousListings = listings.filter(l => l.itemId === row.mappedItemId && !l.delisted);
                                      if (previousListings.length > 0) {
                                        return (
                                          <div className="flex items-center gap-1 flex-wrap">
                                            <span className="text-[9px] font-black text-amber-700 uppercase tracking-wider shrink-0">Quick Fill:</span>
                                            {previousListings.map(prev => (
                                              <span
                                                key={prev.id}
                                                className="inline-flex items-center bg-blue-50 hover:bg-blue-100 border border-blue-200 hover:border-blue-300 rounded overflow-hidden transition-all"
                                              >
                                                <button
                                                  type="button"
                                                  onClick={() => {
                                                    patchRow(row.index, {
                                                      firmCode: prev.firmCode,
                                                      rate: prev.rate,
                                                      availGemStock: prev.availGemStock || 0,
                                                      minQty: prev.minQty || 1,
                                                      gemLink: prev.gemLink || ""
                                                    });
                                                  }}
                                                  className="text-blue-700 text-[9px] py-0.5 pl-1.5 pr-1 font-bold"
                                                >
                                                  {prev.firmCode}: ₹{prev.rate}
                                                </button>
                                                <button
                                                  type="button"
                                                  onClick={(e) => {
                                                    e.stopPropagation();
                                                    toggleListingDelisted(prev);
                                                  }}
                                                  title="Mark this listing as Delisted (no longer live on GeM) - stops it appearing as a Quick Fill anywhere"
                                                  className="text-blue-400 hover:text-rose-600 hover:bg-rose-100 pl-0.5 pr-1 py-0.5 transition-colors"
                                                >
                                                  <FiX size={9} />
                                                </button>
                                              </span>
                                            ))}
                                          </div>
                                        );
                                      }
                                      return null;
                                    })()
                                  )}

                                  {/* Last Quoted Hint - also hidden in compact row density */}
                                  {rowDensity === "detailed" && isMatched && lastQuoted && (
                                    <span className="text-[10px] text-sky-700 bg-sky-50 px-1.5 py-0.5 rounded border border-sky-200 display inline-block">
                                      Last Quote: ₹{lastQuoted.rate} (Min {lastQuoted.minQty}) on {lastQuoted.date}
                                    </span>
                                  )}
                                </div>

                                {/* Inline resolution Form */}
                                {unmatchedIndex === row.index && (
                                  <div className="mt-2 p-2.5 bg-[var(--gem-table-header)] border border-[var(--gem-border)] rounded-xl space-y-2">
                                    <h4 className="text-[10px] font-black text-blue-600 uppercase tracking-widest">Organically Add New Item</h4>

                                    <div className="space-y-2">
                                      <input
                                        type="text"
                                        placeholder="Confirm Item Name..."
                                        value={newUnmatchedItem.name}
                                        onChange={(e) => setNewUnmatchedItem(prev => ({ ...prev, name: e.target.value }))}
                                        className="w-full bg-[var(--gem-table-header)] border border-[var(--gem-border)] rounded-lg p-2 text-xs text-[var(--gem-text-primary)]"
                                      />

                                      <select
                                        value={newUnmatchedItem.firmCode}
                                        onChange={(e) => setNewUnmatchedItem(prev => ({ ...prev, firmCode: e.target.value }))}
                                        className="w-full bg-[var(--gem-table-header)] border border-[var(--gem-border)] rounded-lg p-2 text-xs text-[var(--gem-text-primary)]"
                                      >
                                        <option value="">Select Firm...</option>
                                        {companies.map((c, idx) => (
                                          <option key={c._id || idx} value={c.firmCode}>{c.firmCode} - {c.firmName}</option>
                                        ))}
                                      </select>

                                      <input
                                        type="text"
                                        placeholder="Paste GeM Listing URL..."
                                        value={newUnmatchedItem.gemLink}
                                        onChange={(e) => setNewUnmatchedItem(prev => ({ ...prev, gemLink: e.target.value }))}
                                        className="w-full bg-[var(--gem-table-header)] border border-[var(--gem-border)] rounded-lg p-2 text-xs text-[var(--gem-text-primary)]"
                                      />

                                      <div className="grid grid-cols-2 gap-2">
                                        <input
                                          type="number"
                                          placeholder="Quote Rate (₹)"
                                          value={newUnmatchedItem.rate}
                                          onChange={(e) => setNewUnmatchedItem(prev => ({ ...prev, rate: e.target.value }))}
                                          className="w-full bg-[var(--gem-table-header)] border border-[var(--gem-border)] rounded-lg p-2 text-xs text-[var(--gem-text-primary)] font-mono"
                                        />
                                        <input
                                          type="number"
                                          placeholder="Min Qty"
                                          value={newUnmatchedItem.minQty}
                                          onChange={(e) => setNewUnmatchedItem(prev => ({ ...prev, minQty: e.target.value }))}
                                          className="w-full bg-[var(--gem-table-header)] border border-[var(--gem-border)] rounded-lg p-2 text-xs text-[var(--gem-text-primary)] font-mono"
                                        />
                                      </div>
                                    </div>

                                    <div className="flex gap-2 justify-end">
                                      <button
                                        onClick={() => setUnmatchedIndex(null)}
                                        className="px-3 py-1.5 rounded-lg border border-[var(--gem-border)] hover:bg-[var(--gem-table-row-hover)] text-[10px] uppercase font-bold"
                                      >
                                        Cancel
                                      </button>
                                      <button
                                        onClick={() => saveUnmatchedItem(row.index)}
                                        className="bg-emerald-600 hover:bg-emerald-700 text-white px-3 py-1.5 rounded-lg text-[10px] uppercase font-black"
                                      >
                                        Create & Map
                                      </button>
                                    </div>
                                  </div>
                                )}
                              </td>

                              <td className="py-2 px-2.5 w-[130px] min-w-[130px]">
                                <select
                                  value={row.firmCode}
                                  onChange={(e) => patchRow(row.index, { firmCode: e.target.value })}
                                  className="bg-[var(--gem-table-header)] border border-[var(--gem-border)] text-xs font-bold text-[var(--gem-text-primary)] rounded-lg py-2 px-2 focus:outline-none focus:border-blue-500 w-full"
                                >
                                  <option value="">Select Firm...</option>
                                  {companies.map((c, idx) => (
                                    <option key={c._id || idx} value={c.firmCode}>{c.firmCode} - {c.firmName}</option>
                                  ))}
                                </select>
                              </td>

                              <td className="py-2 px-2.5 font-mono w-[85px] min-w-[85px]">
                                <div className="space-y-0.5">
                                  <input
                                    type="number"
                                    value={row.rate || ""}
                                    onChange={(e) => patchRow(row.index, { rate: parseFloat(e.target.value) || 0 })}
                                    className="bg-[var(--gem-table-header)] border border-[var(--gem-border)] text-xs font-bold text-[var(--gem-text-primary)] rounded-lg py-2 px-2 w-full focus:outline-none focus:border-blue-500"
                                    placeholder="0.00"
                                  />

                                  {/* Qty x Rate total */}
                                  {row.rate > 0 && (
                                    <span className="text-[9px] text-[var(--gem-text-secondary)] block font-sans">
                                      Total: ₹{(Math.round((Number(row.qty) || 0) * row.rate * 100) / 100).toLocaleString("en-IN")}
                                    </span>
                                  )}

                                  {/* Duplicate rate warning */}
                                  {duplicateWarning && (
                                    <span
                                      className="text-[9px] text-amber-500 bg-amber-500/10 px-1 py-0.5 rounded border border-amber-500/10 block font-sans cursor-help"
                                      title={duplicateWarning.message}
                                    >
                                      ⚠️ {duplicateWarning.firmCode}: ₹{duplicateWarning.rate}
                                    </span>
                                  )}
                                </div>
                              </td>

                              <td className="py-2 px-2.5 font-mono w-[80px] min-w-[80px]">
                                <input
                                  type="number"
                                  value={row.availGemStock || ""}
                                  onChange={(e) => patchRow(row.index, { availGemStock: parseInt(e.target.value) || 0 })}
                                  className="bg-[var(--gem-table-header)] border border-[var(--gem-border)] text-xs font-bold text-[var(--gem-text-primary)] rounded-lg py-2 px-2 w-full focus:outline-none focus:border-blue-500"
                                  placeholder="0"
                                />
                              </td>

                              <td className="py-2 px-2.5 font-mono w-[70px] min-w-[70px]">
                                <input
                                  type="number"
                                  value={row.minQty}
                                  onChange={(e) => patchRow(row.index, { minQty: parseInt(e.target.value) || 1 })}
                                  className="bg-[var(--gem-table-header)] border border-[var(--gem-border)] text-xs font-bold text-[var(--gem-text-primary)] rounded-lg py-2 px-2 w-full focus:outline-none focus:border-blue-500"
                                  placeholder="1"
                                />
                              </td>

                              <td className="py-2 px-2.5 w-[150px] min-w-[150px]">
                                <input
                                  type="text"
                                  value={row.gemLink}
                                  onChange={(e) => patchRow(row.index, { gemLink: e.target.value })}
                                  title={
                                    row.linkIssueStatus === "flagged"
                                      ? `Flagged: link issue${row.linkIssueBy ? ` - by ${row.linkIssueBy}` : ""}${row.linkIssueComment ? ` (${row.linkIssueComment})` : ""}`
                                      : row.linkIssueStatus === "resolved"
                                      ? `Resolved${row.linkIssueResolvedBy ? ` - by ${row.linkIssueResolvedBy}` : ""}`
                                      : undefined
                                  }
                                  className={`text-xs rounded-lg py-2 px-2 w-full focus:outline-none focus:border-blue-500 ${
                                    row.linkIssueStatus === "flagged"
                                      ? "bg-orange-50 border-2 border-orange-400 text-orange-900 font-semibold"
                                      : "bg-[var(--gem-table-header)] border border-[var(--gem-border)] text-[var(--gem-text-primary)]"
                                  }`}
                                  placeholder="GeM Link..."
                                />
                                {row.linkIssueStatus === "flagged" && (
                                  <input
                                    type="text"
                                    value={row.linkIssueComment || ""}
                                    onChange={(e) => patchRow(row.index, { linkIssueComment: e.target.value })}
                                    placeholder="Reason (not L1, cart-add fails...)"
                                    title="Reason for the Link Issue flag"
                                    className="mt-1 w-full rounded py-1 px-1.5 text-[10px] bg-orange-50 border border-orange-300 text-orange-900 font-semibold focus:outline-none focus:border-orange-500"
                                  />
                                )}
                                {row.linkIssueStatus === "resolved" && row.linkIssueComment && (
                                  <p className="mt-1 w-full rounded py-1 px-1.5 text-[10px] bg-emerald-50 border border-emerald-300 text-emerald-800 font-semibold">
                                    ✓ Resolved (was: {row.linkIssueComment})
                                  </p>
                                )}
                              </td>

                              <td className={`py-2 px-1.5 ${rowDensity === "compact" ? "w-[70px] min-w-[70px]" : "w-[165px] min-w-[165px]"}`}>
                                <div className="flex items-center justify-center gap-1.5 flex-wrap">
                                  {rowDensity === "compact" ? (
                                    <>
                                      <button
                                        type="button"
                                        onClick={(e) => {
                                          if (openRowActionsMenu === row.index) {
                                            setOpenRowActionsMenu(null);
                                            return;
                                          }
                                          const rect = e.currentTarget.getBoundingClientRect();
                                          const menuWidth = 208;
                                          const estimatedMenuHeight = 220;
                                          const spaceBelow = window.innerHeight - rect.bottom;
                                          const top = spaceBelow < estimatedMenuHeight
                                            ? Math.max(8, rect.top - estimatedMenuHeight - 6)
                                            : rect.bottom + 6;
                                          const left = Math.max(8, Math.min(rect.right - menuWidth, window.innerWidth - menuWidth - 8));
                                          setRowActionsMenuPos({ top, left });
                                          setOpenRowActionsMenu(row.index);
                                        }}
                                        title="Actions - Copy Link / OK Link / Update Stock / New Link / Not Available"
                                        className={`w-7 h-7 flex items-center justify-center rounded border transition-colors ${
                                          openRowActionsMenu === row.index
                                            ? "bg-blue-600 text-white border-blue-600"
                                            : "bg-[var(--gem-table-header)] hover:bg-[var(--gem-table-row-hover)] text-[var(--gem-text-primary)] border-[var(--gem-border)]"
                                        }`}
                                      >
                                        <FiMoreVertical size={14} />
                                      </button>

                                      {/* Actions kebab menu - compact-density only. Portaled +
                                          fixed-positioned for the same reason as the buyer popover
                                          (the overflow-x-auto table wrapper otherwise clips it). */}
                                      {openRowActionsMenu === row.index && rowActionsMenuPos && createPortal(
                                        <>
                                          <div className="fixed inset-0 z-[90]" onClick={() => setOpenRowActionsMenu(null)} />
                                          <div
                                            className="fixed z-[100] w-52 bg-[var(--gem-card)] border border-[var(--gem-border)] rounded-xl shadow-2xl p-1.5 space-y-1 animate-in fade-in"
                                            style={{ top: rowActionsMenuPos.top, left: rowActionsMenuPos.left }}
                                          >
                                            {row.gemLink && (
                                              <button
                                                type="button"
                                                onClick={() => {
                                                  navigator.clipboard.writeText(row.gemLink);
                                                  alert("✓ Link copied to clipboard!");
                                                  setOpenRowActionsMenu(null);
                                                }}
                                                className="w-full flex items-center gap-2 text-left text-xs font-bold text-sky-700 hover:bg-sky-50 rounded-lg px-2.5 py-2 transition-colors"
                                              >
                                                <FiCopy size={12} /> Copy GeM Link
                                              </button>
                                            )}
                                            <button
                                              type="button"
                                              onClick={() => { handleOkLink(row); setOpenRowActionsMenu(null); }}
                                              title="Mapping is correct, link & mark done"
                                              className="w-full flex items-center gap-2 text-left text-xs font-bold text-emerald-700 hover:bg-emerald-50 rounded-lg px-2.5 py-2 transition-colors"
                                            >
                                              <FiCheck size={12} /> OK Link
                                            </button>
                                            <button
                                              type="button"
                                              onClick={() => { handleUpdateStock(row); setOpenRowActionsMenu(null); }}
                                              title="Push the current Rate/Stock/Min Qty for this item"
                                              className="w-full flex items-center gap-2 text-left text-xs font-bold text-amber-700 hover:bg-amber-50 rounded-lg px-2.5 py-2 transition-colors"
                                            >
                                              <FiEdit size={12} /> Update Stock
                                            </button>
                                            <button
                                              type="button"
                                              onClick={() => { handleAddNewLink(row); setOpenRowActionsMenu(null); }}
                                              title="This item has no GeM listing for this firm yet"
                                              className="w-full flex items-center gap-2 text-left text-xs font-bold text-blue-700 hover:bg-blue-50 rounded-lg px-2.5 py-2 transition-colors"
                                            >
                                              <FiPlus size={12} /> New Link
                                            </button>
                                            <button
                                              type="button"
                                              onClick={() => { toggleRowNotAvailable(row.index); setOpenRowActionsMenu(null); }}
                                              title={row.notAvailable ? "Click to undo" : "This item can't be found on GeM"}
                                              className="w-full flex items-center gap-2 text-left text-xs font-bold text-rose-700 hover:bg-rose-50 rounded-lg px-2.5 py-2 transition-colors"
                                            >
                                              <FiSlash size={12} /> {row.notAvailable ? "Undo Not Available" : "Mark Not Available"}
                                            </button>
                                          </div>
                                        </>,
                                        document.body
                                      )}
                                    </>
                                  ) : (
                                    <>
                                      {row.gemLink && (
                                        <button
                                          type="button"
                                          onClick={() => window.open(row.gemLink, "_blank", "noopener,noreferrer")}
                                          className="w-7 h-7 flex items-center justify-center rounded bg-sky-50 hover:bg-sky-100 text-sky-600 border border-sky-200 hover:border-sky-300 transition-colors"
                                          title="Open GeM Link"
                                        >
                                          <FiExternalLink size={12} />
                                        </button>
                                      )}
                                      <button
                                        type="button"
                                        onClick={() => handleOkLink(row)}
                                        title="OK Link - mapping is correct, link & mark done"
                                        className="w-7 h-7 flex items-center justify-center rounded bg-emerald-600 hover:bg-emerald-700 text-white transition-colors"
                                      >
                                        <FiCheck size={13} />
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => handleUpdateStock(row)}
                                        title="Update Stock - push the current Rate/Stock/Min Qty for this item"
                                        className="w-7 h-7 flex items-center justify-center rounded bg-amber-500 hover:bg-amber-600 text-white transition-colors"
                                      >
                                        <FiEdit size={12} />
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => handleAddNewLink(row)}
                                        title="New Link - this item has no GeM listing for this firm yet"
                                        className="w-7 h-7 flex items-center justify-center rounded bg-[var(--gem-table-header)] hover:bg-[var(--gem-table-row-hover)] text-blue-600 border border-blue-300 transition-colors"
                                      >
                                        <FiPlus size={12} />
                                      </button>
                                      {row.notAvailable ? (
                                        <button
                                          type="button"
                                          onClick={() => toggleRowNotAvailable(row.index)}
                                          title="Marked GeM Link Not Available - click to undo"
                                          className="w-7 h-7 flex items-center justify-center rounded bg-rose-100 text-rose-700 border border-rose-300 transition-colors"
                                        >
                                          <FiSlash size={12} />
                                        </button>
                                      ) : (
                                        <button
                                          type="button"
                                          onClick={() => toggleRowNotAvailable(row.index)}
                                          title="GeM Link Not Available - this item can't be found on GeM"
                                          className="w-7 h-7 flex items-center justify-center rounded bg-[var(--gem-table-header)] hover:bg-rose-50 text-rose-600 border border-rose-300 transition-colors"
                                        >
                                          <FiSlash size={12} />
                                        </button>
                                      )}
                                    </>
                                  )}

                                  {/* An amber clock only while the Sync Checklist entry its
                                      action created still exists but isn't Synced yet. Delete
                                      that entry from Stock Update (or the New Upload Link
                                      checklist) and the clock would otherwise keep claiming
                                      "linked" with nothing behind it - so it flips to a redo
                                      marker instead, saying the row has to be set again. */}
                                  {/* One marker per row, not two. "Completed" only ever means
                                      an action was taken here, never that it's actually live on
                                      GeM - shown as an amber clock (pending), never a green tick,
                                      so it can't be misread as "done". Once the Sync Checklist
                                      confirms the listing is actually Synced, that stronger fact
                                      replaces the clock with a violet link instead of sitting next
                                      to it. And if the checklist entry the action created has
                                      since been deleted, neither is true any more - the row flips
                                      to a redo marker saying it must be set again. */}
                                  {/* Shown regardless of isCompleted - a deleted/reverted
                                      listing (see handleDeleteListing) sends the row back to
                                      Uncompleted but deliberately keeps linkedListingId, so this
                                      "needs redoing" warning stays visible there too instead of
                                      the row looking indistinguishable from one never touched. */}
                                  {gemSyncStatus === "none" && (row.isCompleted || !!row.linkedListingId) && (
                                    <button
                                      type="button"
                                      onClick={() => toggleRowCompleted(row.index)}
                                      title="This row's Sync Checklist entry does not exist (deleted or never created) - it has to be set up again."
                                      className="w-7 h-7 flex items-center justify-center rounded bg-amber-100 text-amber-700 border border-amber-400 hover:bg-amber-200 transition-colors"
                                    >
                                      <FiRotateCcw size={12} />
                                    </button>
                                  )}
                                  {row.isCompleted && gemSyncStatus === "pending" && (
                                    // Linked to a real Sync Checklist entry, but that entry
                                    // itself isn't Synced yet (pendingRevision still awaiting
                                    // "Sync to GeM"/checkbox confirmation) - an amber clock,
                                    // not a green tick, so this never reads as "done" before
                                    // it's actually live on GeM. Click still undoes to Uncompleted.
                                    <button
                                      type="button"
                                      onClick={() => toggleRowCompleted(row.index)}
                                      title="Linked, but not yet Synced to GeM - pending. Click to undo (back to Uncompleted)."
                                      className="w-7 h-7 flex items-center justify-center rounded bg-amber-100 text-amber-700 border border-amber-300 transition-colors"
                                    >
                                      <FiClock size={12} />
                                    </button>
                                  )}
                                  {gemSyncStatus === "synced" && (
                                    <span
                                      title="Confirmed synced to GeM's own catalogue (Sync Checklist entry is marked Synced)"
                                      className="w-7 h-7 flex items-center justify-center rounded bg-violet-100 text-violet-700 border border-violet-300"
                                    >
                                      <FiLink size={12} />
                                    </span>
                                  )}
                                </div>
                              </td>

                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>

                  {filteredUploadedRows.length > 0 && (
                    <div className="p-4 border-t border-[var(--gem-border)] flex flex-col items-center gap-2">
                      <p className="text-[10px] text-[var(--gem-text-secondary)] font-semibold">
                        Showing {visibleUploadedRows.length} of {filteredUploadedRows.length} rows
                      </p>
                      {visibleRowCount < filteredUploadedRows.length && (
                        <button
                          type="button"
                          onClick={() => setVisibleRowCount(prev => prev + ROWS_PAGE_SIZE)}
                          className="text-xs font-black uppercase tracking-wider py-2 px-5 rounded-xl bg-blue-600 text-white hover:bg-blue-700 transition-colors"
                        >
                          Load More Items
                        </button>
                      )}
                    </div>
                  )}

                  {/* Add a requirement row by hand */}
                  <div className="px-4 pb-4 pt-1 border-t border-[var(--gem-border)]">
                    {!showAddRow ? (
                      <button
                        type="button"
                        onClick={() => setShowAddRow(true)}
                        className="mt-3 flex items-center gap-1.5 text-[11px] font-black uppercase tracking-wider py-2 px-4 rounded-xl border border-dashed border-blue-300 text-blue-700 bg-blue-50 hover:bg-blue-100 transition-colors cursor-pointer"
                      >
                        <FiPlus size={13} /> Add New Item Row
                      </button>
                    ) : (
                      <div className="mt-3 flex flex-wrap items-end gap-2">
                        <div className="flex-1 min-w-[240px]">
                          <label className="block text-[10px] font-black uppercase tracking-wider text-[var(--gem-text-secondary)] mb-1">Item name (requirement)</label>
                          <input
                            autoFocus
                            value={newRowName}
                            onChange={(e) => setNewRowName(e.target.value)}
                            onKeyDown={(e) => { if (e.key === "Enter") handleAddManualRow(); if (e.key === "Escape") setShowAddRow(false); }}
                            placeholder="e.g. BRONZE MEDAL"
                            className="w-full text-xs font-bold py-2 px-3 rounded-xl border border-[var(--gem-border)] bg-white outline-none focus:border-blue-500"
                          />
                        </div>
                        <div className="w-28">
                          <label className="block text-[10px] font-black uppercase tracking-wider text-[var(--gem-text-secondary)] mb-1">Qty</label>
                          <input
                            type="number"
                            min={1}
                            value={newRowQty}
                            onChange={(e) => setNewRowQty(e.target.value)}
                            onKeyDown={(e) => { if (e.key === "Enter") handleAddManualRow(); if (e.key === "Escape") setShowAddRow(false); }}
                            placeholder="0"
                            className="w-full text-xs font-bold py-2 px-3 rounded-xl border border-[var(--gem-border)] bg-white outline-none focus:border-blue-500"
                          />
                        </div>
                        <button
                          type="button"
                          onClick={handleAddManualRow}
                          className="flex items-center gap-1.5 text-[11px] font-black uppercase tracking-wider py-2 px-4 rounded-xl bg-blue-600 text-white hover:bg-blue-700 transition-colors cursor-pointer"
                        >
                          <FiPlus size={13} /> Add Row
                        </button>
                        <button
                          type="button"
                          onClick={() => { setShowAddRow(false); setNewRowName(""); setNewRowQty(""); }}
                          className="text-[11px] font-black uppercase tracking-wider py-2 px-4 rounded-xl border border-[var(--gem-border)] bg-white text-slate-600 hover:bg-slate-50 cursor-pointer"
                        >
                          Close
                        </button>
                        <p className="basis-full text-[10px] text-[var(--gem-text-secondary)]">
                          The row is added at the end of this sheet. Then map the stock item, firm and rate as usual. Enter = add, Esc = close.
                        </p>
                      </div>
                    )}
                  </div>

                </div>
              )}
            </div>
          )}

          {/* =================== TAB 2: PER-FIRM SYNC CHECKLIST =================== */}
          {activeTab === "checklist" && (
            <div className="space-y-6">
              {/* Two portions: Stock Update (the original Pending-listings
                  view, unchanged) and New Upload Link (brand-new items with
                  no GeM listing yet, from the "Add New Link" row action). */}
              <div className="flex gap-2">
                <button
                  onClick={() => setChecklistSubTab("stock")}
                  className={`text-xs font-black uppercase tracking-wider py-2 px-4 rounded-xl border transition-all ${
                    checklistSubTab === "stock"
                      ? "bg-slate-900 text-white border-slate-900"
                      : "bg-[var(--gem-card)] text-[var(--gem-text-secondary)] border-[var(--gem-border)] hover:text-[var(--gem-text-primary)]"
                  }`}
                >
                  Stock Update
                </button>
                <button
                  onClick={() => setChecklistSubTab("newLink")}
                  className={`text-xs font-black uppercase tracking-wider py-2 px-4 rounded-xl border transition-all ${
                    checklistSubTab === "newLink"
                      ? "bg-slate-900 text-white border-slate-900"
                      : "bg-[var(--gem-card)] text-[var(--gem-text-secondary)] border-[var(--gem-border)] hover:text-[var(--gem-text-primary)]"
                  }`}
                >
                  New Upload Link
                </button>
              </div>

              {checklistSubTab === "stock" && (() => {
                const firmsToShow = companies.filter(firm => {
                  const allFirmListings = listings.filter(l => l.firmCode === firm.firmCode);
                  if (showAllSynced) {
                    return allFirmListings.length > 0;
                  } else {
                    return allFirmListings.some(l => l.status === "Pending");
                  }
                });

                if (firmsToShow.length === 0) {
                  return (
                    <div className="p-12 text-center text-[var(--gem-text-secondary)] bg-[var(--gem-card)] rounded-2xl border border-[var(--gem-border)] shadow-xl gem-sync-card">
                      <FiCheckCircle size={32} className="mx-auto text-emerald-500 mb-2" />
                      <p className="text-xs font-bold text-[var(--gem-text-primary)]">✓ All items are fully synced across all firms!</p>
                    </div>
                  );
                }

                return firmsToShow.map(firm => {
                  const allFirmListings = listings.filter(l => l.firmCode === firm.firmCode);
                  const displayListings = showAllSynced
                    ? allFirmListings
                    : allFirmListings.filter(l => l.status === "Pending");
                  const syncedCount = allFirmListings.filter(l => l.status === "Synced").length;
                  const pendingCount = allFirmListings.length - syncedCount;

                  return (
                    <div key={firm._id} className="bg-[var(--gem-card)] rounded-2xl border border-[var(--gem-border)] shadow-xl overflow-hidden gem-sync-card">

                      {/* Header */}
                      <div className="p-6 border-b border-[var(--gem-border)] bg-[var(--gem-table-header)] flex justify-between items-center">
                        <div>
                          <h3 className="font-black text-sm text-[var(--gem-text-primary)] uppercase tracking-wider">
                            {firm.firmCode} — {firm.firmName}
                          </h3>
                          <p className="text-xs text-[var(--gem-text-secondary)] mt-1">Checklist of items ready to be synced to GeM Marketplace portal.</p>
                        </div>

                        <div className="text-right flex items-center gap-3">
                          {pendingCount > 0 && (
                            <button
                              onClick={() => handleBulkSyncFirm(firm, allFirmListings)}
                              disabled={bulkSyncingFirmCode === firm.firmCode}
                              title="Syncs all Pending items of this firm to GeM one by one (in a single login session)"
                              className="text-[10px] font-black uppercase tracking-wider bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 hover:border-emerald-300 py-1.5 px-3.5 rounded-lg transition-all flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
                            >
                              <FiRefreshCw size={12} className={bulkSyncingFirmCode === firm.firmCode ? "animate-spin" : ""} />
                              {bulkSyncingFirmCode === firm.firmCode ? "Bulk Syncing..." : `Bulk Sync (${pendingCount})`}
                            </button>
                          )}
                          <button
                            onClick={() => setShowAllSynced(!showAllSynced)}
                            className="text-[10px] font-black uppercase tracking-wider bg-[var(--gem-table-header)] hover:bg-[var(--gem-table-row-hover)] text-[var(--gem-text-primary)] border border-[var(--gem-border)] hover:border-[var(--gem-border)] py-1.5 px-3.5 rounded-lg transition-all cursor-pointer"
                          >
                            {showAllSynced ? "Hide Synced" : "Show All"}
                          </button>
                          <span className="text-xs font-mono font-bold bg-blue-50 text-blue-700 py-1.5 px-3 rounded-lg border border-blue-200">
                            {syncedCount} / {allFirmListings.length} Synced
                          </span>
                        </div>
                      </div>

                      {/* Table list */}
                      <div className="overflow-x-auto">
                        <table className="w-full text-left text-xs border-collapse">
                          <thead>
                            <tr className="bg-[var(--gem-table-header)] text-[var(--gem-text-secondary)] font-bold uppercase tracking-wider border-b border-[var(--gem-border)]">
                              <th className="py-3 px-4 text-center w-12">Sync</th>
                              <th className="py-3 px-4">Item Name</th>
                              <th className="py-3 px-4">GeM Product URL</th>
                              <th className="py-3 px-4 text-center w-36">Rate</th>
                              <th className="py-3 px-4 text-center w-32">Avail gem stock</th>
                              <th className="py-3 px-4 text-center w-28">Min Qty</th>
                              <th className="py-3 px-4 text-center w-40">Actions</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-[var(--gem-border)]/40">
                            {displayListings.map(lst => {
                              const listingItem = itemsById.get(lst.itemId);
                              return (
                              <tr key={lst.id} className="hover:bg-[var(--gem-table-row-hover)] transition-colors">
                                <td className="py-3.5 px-4 text-center">
                                  <input
                                    type="checkbox"
                                    checked={lst.status === "Synced"}
                                    onChange={() => toggleSyncStatus(lst.id)}
                                    className="w-4.5 h-4.5 rounded bg-[var(--gem-table-header)] border-[var(--gem-border)] text-blue-600 focus:ring-0 focus:ring-offset-0 cursor-pointer"
                                  />
                                </td>

                                <td className="py-3.5 px-4">
                                  <span className="font-bold text-[var(--gem-text-primary)]">{lst.itemName}</span>
                                  {/* Same sheet-context line the New Upload Link checklist
                                      shows - only renders what this listing actually carries,
                                      so listings created before it was recorded stay clean. */}
                                  <span className="block text-[10px] text-[var(--gem-text-secondary)] mt-0.5 leading-relaxed">
                                    {lst.spec && <span className="mr-2"><b>Spec:</b> {lst.spec}</span>}
                                    {lst.remark && <span className="mr-2"><b>Remark:</b> {lst.remark}</span>}
                                    {lst.requiredQty !== undefined && (
                                      <span className="mr-2"><b>Req:</b> {lst.requiredQty}{lst.unit ? ` ${lst.unit}` : ""}</span>
                                    )}
                                    {listingItem?.sku && <span className="mr-2">{listingItem.sku}</span>}
                                    {lst.sheetName && (
                                      <span className="text-blue-600"><b>Sheet:</b> {lst.sheetName}</span>
                                    )}
                                  </span>
                                  {/* Left by a Bulk Sync (or single Sync to GeM) run that gave up
                                      on this item - status stays Pending, this just explains why the
                                      last attempt didn't go through. Cleared automatically the next
                                      time it syncs successfully (see promoteListingSetClause). */}
                                  {lst.lastSyncError && (
                                    <span
                                      className="text-[10px] font-bold text-red-600 mt-1 inline-flex items-center gap-1"
                                      title={lst.lastSyncErrorAt ? formatDateTime(lst.lastSyncErrorAt) : undefined}
                                    >
                                      <FiAlertTriangle size={11} /> Sync failed: {lst.lastSyncError}
                                    </span>
                                  )}
                                </td>

                                <td className="py-3.5 px-4">
                                  {lst.gemLink ? (
                                    <div className="flex items-center gap-2">
                                      <a
                                        href={lst.gemLink}
                                        target="_blank"
                                        rel="noreferrer"
                                        className="text-blue-600 hover:underline flex items-center gap-1"
                                      >
                                        GeM Listing <FiExternalLink size={12} />
                                      </a>
                                      <button
                                        onClick={() => {
                                          navigator.clipboard.writeText(lst.gemLink);
                                          alert("✓ Link copied to clipboard!");
                                        }}
                                        className="p-1 rounded bg-[var(--gem-table-header)] hover:bg-[var(--gem-table-row-hover)] text-[var(--gem-text-secondary)] hover:text-[var(--gem-text-primary)] border border-[var(--gem-border)] transition-colors cursor-pointer"
                                        title="Copy Link"
                                      >
                                        <FiCopy size={11} />
                                      </button>
                                    </div>
                                  ) : (
                                    <span className="text-[var(--gem-text-secondary)] italic">No link provided</span>
                                  )}
                                </td>

                                <td className="py-3.5 px-4 text-center font-mono font-bold text-[var(--gem-text-primary)]">
                                  ₹{lst.rate}
                                  {lst.pendingRevision && (
                                    <span className="block text-[9px] font-black text-amber-600 normal-case tracking-normal" title="Sync to GeM pushes this value - once confirmed it becomes the real Master List value">
                                      → ₹{lst.pendingRevision.rate} pending
                                    </span>
                                  )}
                                </td>

                                <td className="py-3.5 px-4 text-center font-mono text-[var(--gem-text-primary)]">
                                  {lst.availGemStock || 0}
                                  {lst.pendingRevision && (
                                    <span className="block text-[9px] font-black text-amber-600" title="Sync to GeM pushes this value">
                                      → {lst.pendingRevision.availGemStock} pending
                                    </span>
                                  )}
                                </td>

                                <td className="py-3.5 px-4 text-center font-mono text-[var(--gem-text-primary)]">
                                  {lst.minQty}
                                  {lst.pendingRevision && (
                                    <span className="block text-[9px] font-black text-amber-600" title="Sync to GeM pushes this value">
                                      → {lst.pendingRevision.minQty} pending
                                    </span>
                                  )}
                                </td>

                                <td className="py-3.5 px-4 text-center">
                                  <div className="flex gap-2 justify-center">
                                    <button
                                      onClick={() => handleOpenRevision(lst)}
                                      className="bg-[var(--gem-table-header)] hover:bg-[var(--gem-table-row-hover)] text-amber-500 border border-[var(--gem-border)] hover:border-amber-500/30 text-[10px] font-black tracking-wider uppercase py-1.5 px-3.5 rounded-lg transition-all flex items-center justify-center gap-1.5"
                                    >
                                      <FiEdit size={12} /> Revise Rate
                                    </button>
                                    <button
                                      onClick={() => handleSyncToGem(lst)}
                                      disabled={syncingListingId === lst.id}
                                      title="Logs in to GeM and updates Rate/Stock/Min Qty automatically (through the extension)"
                                      className="bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 hover:border-emerald-300 text-[10px] font-black tracking-wider uppercase py-1.5 px-3.5 rounded-lg transition-all flex items-center justify-center gap-1.5 disabled:opacity-50"
                                    >
                                      <FiRefreshCw size={12} className={syncingListingId === lst.id ? "animate-spin" : ""} />
                                      {syncingListingId === lst.id ? "Syncing..." : "Sync to GeM"}
                                    </button>
                                    <button
                                      onClick={() => { setDeleteReasonTarget(lst); setDeleteReasonText(""); }}
                                      className="bg-red-50 hover:bg-red-100 text-red-600 border border-red-200 hover:border-red-300 text-[10px] font-black tracking-wider uppercase py-1.5 px-3 rounded-lg transition-all flex items-center justify-center"
                                      title="Delete Listing"
                                    >
                                      <FiTrash2 size={12} />
                                    </button>
                                  </div>
                                </td>
                              </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>

                    </div>
                  );
                });
              })()}

              {checklistSubTab === "newLink" && (() => {
                const firmsToShow = companies.filter(firm => {
                  const allFirmEntries = newLinkChecklist.filter(e => e.firmCode === firm.firmCode);
                  return showAllSyncedNewLink ? allFirmEntries.length > 0 : allFirmEntries.some(e => e.status === "Pending");
                });

                if (firmsToShow.length === 0) {
                  return (
                    <div className="p-12 text-center text-[var(--gem-text-secondary)] bg-[var(--gem-card)] rounded-2xl border border-[var(--gem-border)] shadow-xl gem-sync-card">
                      <FiCheckCircle size={32} className="mx-auto text-emerald-500 mb-2" />
                      <p className="text-xs font-bold text-[var(--gem-text-primary)]">✓ No new listings pending creation on GeM!</p>
                    </div>
                  );
                }

                return firmsToShow.map(firm => {
                  const allFirmEntries = newLinkChecklist.filter(e => e.firmCode === firm.firmCode);
                  const displayEntries = showAllSyncedNewLink ? allFirmEntries : allFirmEntries.filter(e => e.status === "Pending");
                  const syncedCount = allFirmEntries.filter(e => e.status === "Synced").length;

                  return (
                    <div key={firm._id} className="bg-[var(--gem-card)] rounded-2xl border border-[var(--gem-border)] shadow-xl overflow-hidden gem-sync-card">
                      <div className="p-6 border-b border-[var(--gem-border)] bg-[var(--gem-table-header)] flex justify-between items-center">
                        <div>
                          <h3 className="font-black text-sm text-[var(--gem-text-primary)] uppercase tracking-wider">
                            {firm.firmCode} — {firm.firmName}
                          </h3>
                          <p className="text-xs text-[var(--gem-text-secondary)] mt-1">Items needing a brand-new GeM catalogue listing created for this firm.</p>
                        </div>
                        <div className="text-right flex items-center gap-3">
                          <button
                            onClick={() => setShowAllSyncedNewLink(!showAllSyncedNewLink)}
                            className="text-[10px] font-black uppercase tracking-wider bg-[var(--gem-table-header)] hover:bg-[var(--gem-table-row-hover)] text-[var(--gem-text-primary)] border border-[var(--gem-border)] py-1.5 px-3.5 rounded-lg transition-all cursor-pointer"
                          >
                            {showAllSyncedNewLink ? "Hide Synced" : "Show All"}
                          </button>
                          <span className="text-xs font-mono font-bold bg-blue-50 text-blue-700 py-1.5 px-3 rounded-lg border border-blue-200">
                            {syncedCount} / {allFirmEntries.length} Synced
                          </span>
                        </div>
                      </div>

                      <div className="overflow-x-auto">
                        <table className="w-full text-left text-xs border-collapse">
                          <thead>
                            <tr className="bg-[var(--gem-table-header)] text-[var(--gem-text-secondary)] font-bold uppercase tracking-wider border-b border-[var(--gem-border)]">
                              <th className="py-3 px-4 text-center w-12">Sync</th>
                              <th className="py-3 px-4">Item Name</th>
                              <th className="py-3 px-4">GeM Product URL</th>
                              <th className="py-3 px-4 text-center w-36">Rate</th>
                              <th className="py-3 px-4 text-center w-32">Avail gem stock</th>
                              <th className="py-3 px-4 text-center w-28">Min Qty</th>
                              <th className="py-3 px-4 text-center w-56">Actions</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-[var(--gem-border)]/40">
                            {displayEntries.map(entry => {
                              const linkedItem = entry.mappedItemId ? allItemsList.find(i => i._id === entry.mappedItemId) : null;
                              return (
                                <tr key={entry.id} className="hover:bg-[var(--gem-table-row-hover)] transition-colors">
                                  <td className="py-3.5 px-4 text-center">
                                    <input
                                      type="checkbox"
                                      checked={entry.status === "Synced"}
                                      onChange={() => toggleNewLinkStatus(entry.id)}
                                      className="w-4.5 h-4.5 rounded bg-[var(--gem-table-header)] border-[var(--gem-border)] text-blue-600 focus:ring-0 focus:ring-offset-0 cursor-pointer"
                                    />
                                  </td>
                                  <td className="py-3.5 px-4">
                                    <span className="font-bold text-[var(--gem-text-primary)]">{entry.itemName}</span>
                                    {/* Sheet context a Stock Update row simply doesn't have - the spec,
                                        remark and asked-for qty whoever creates this listing on GeM has
                                        to work from. Rides under the name so the column set stays
                                        identical to the Stock Update table. */}
                                    <span className="block text-[10px] text-[var(--gem-text-secondary)] mt-0.5 leading-relaxed">
                                      {entry.spec && <span className="mr-2"><b>Spec:</b> {entry.spec}</span>}
                                      {entry.remark && <span className="mr-2"><b>Remark:</b> {entry.remark}</span>}
                                      <span className="mr-2"><b>Req:</b> {entry.requiredQty}{entry.unit ? ` ${entry.unit}` : ""}</span>
                                      {linkedItem && <span className="mr-2">{linkedItem.sku}</span>}
                                      {entry.sheetName && (
                                        <span className="text-blue-600"><b>Sheet:</b> {entry.sheetName}</span>
                                      )}
                                    </span>
                                  </td>

                                  <td className="py-3.5 px-4">
                                    {entry.gemLink ? (
                                      <div className="flex items-center gap-2">
                                        <a
                                          href={entry.gemLink}
                                          target="_blank"
                                          rel="noreferrer"
                                          className="text-blue-600 hover:underline flex items-center gap-1"
                                        >
                                          GeM Listing <FiExternalLink size={12} />
                                        </a>
                                        <button
                                          onClick={() => {
                                            navigator.clipboard.writeText(entry.gemLink || "");
                                            alert("✓ Link copied to clipboard!");
                                          }}
                                          className="p-1 rounded bg-[var(--gem-table-header)] hover:bg-[var(--gem-table-row-hover)] text-[var(--gem-text-secondary)] hover:text-[var(--gem-text-primary)] border border-[var(--gem-border)] transition-colors cursor-pointer"
                                          title="Copy Link"
                                        >
                                          <FiCopy size={11} />
                                        </button>
                                      </div>
                                    ) : (
                                      <span className="text-[var(--gem-text-secondary)] italic">No link provided</span>
                                    )}
                                  </td>

                                  <td className="py-3.5 px-4 text-center font-mono font-bold text-[var(--gem-text-primary)]">
                                    {entry.rate ? `₹${entry.rate}` : "—"}
                                  </td>

                                  <td className="py-3.5 px-4 text-center font-mono text-[var(--gem-text-primary)]">
                                    {entry.availGemStock || 0}
                                  </td>

                                  <td className="py-3.5 px-4 text-center font-mono text-[var(--gem-text-primary)]">
                                    {entry.minQty || 1}
                                  </td>

                                  <td className="py-3.5 px-4 text-center">
                                    <div className="flex gap-2 justify-center">
                                      <button
                                        onClick={() => handleOpenNewLinkRevision(entry)}
                                        className="bg-[var(--gem-table-header)] hover:bg-[var(--gem-table-row-hover)] text-amber-500 border border-[var(--gem-border)] hover:border-amber-500/30 text-[10px] font-black tracking-wider uppercase py-1.5 px-3.5 rounded-lg transition-all flex items-center justify-center gap-1.5"
                                      >
                                        <FiEdit size={12} /> Revise Rate
                                      </button>
                                      <button
                                        onClick={() => handlePublishNewLinkToGem(entry)}
                                        disabled={!entry.gemLink || publishingEntryId === entry.id}
                                        title={entry.gemLink ? "Create your own listing for this product on GeM (Sell This Item -> rate/stock -> publish -> OTP)" : "This row has no GeM Product URL"}
                                        className="bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 hover:border-emerald-300 text-[10px] font-black tracking-wider uppercase py-1.5 px-3.5 rounded-lg transition-all flex items-center justify-center gap-1.5 disabled:opacity-40 disabled:cursor-not-allowed"
                                      >
                                        <FiRefreshCw size={12} className={publishingEntryId === entry.id ? "animate-spin" : ""} />
                                        {publishingEntryId === entry.id ? "Starting..." : "Publish to GeM"}
                                      </button>
                                      {/* Manual fallback for when the automation could not finish
                                          (GeM changed a page, captcha/OTP went wrong) and the
                                          listing was created by hand instead - without this the
                                          row would be stranded here with nowhere to go. */}
                                      <button
                                        onClick={() => handlePushNewLinkToStock(entry)}
                                        disabled={!entry.gemLink}
                                        title="If you created the GeM listing yourself, send this row to the Stock Update checklist manually"
                                        className="bg-[var(--gem-table-header)] hover:bg-[var(--gem-table-row-hover)] text-[var(--gem-text-secondary)] hover:text-[var(--gem-text-primary)] border border-[var(--gem-border)] text-[10px] font-black tracking-wider uppercase py-1.5 px-2 rounded-lg transition-all flex items-center justify-center disabled:opacity-40 disabled:cursor-not-allowed"
                                      >
                                        <FiArrowRight size={12} />
                                      </button>
                                      <button
                                        onClick={() => handleDeleteNewLinkEntry(entry.id)}
                                        className="bg-red-50 hover:bg-red-100 text-red-600 border border-red-200 hover:border-red-300 text-[10px] font-black tracking-wider uppercase py-1.5 px-3 rounded-lg transition-all inline-flex items-center justify-center"
                                        title="Delete Entry"
                                      >
                                        <FiTrash2 size={12} />
                                      </button>
                                    </div>
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  );
                });
              })()}
            </div>
          )}

          {/* =================== TAB 4: SHEET LIBRARY =================== */}
          {activeTab === "sheets" && (
            <div className="bg-[var(--gem-card)] rounded-2xl border border-[var(--gem-border)] shadow-xl overflow-hidden">
              <div className="p-6 border-b border-[var(--gem-border)] bg-[var(--gem-table-header)]/40 flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
                <div>
                  <h3 className="font-black text-sm text-[var(--gem-text-primary)] uppercase tracking-wider flex items-center gap-2">
                    <FiDatabase className="text-blue-500" /> Uploaded Sheets Library
                  </h3>
                  <p className="text-xs text-[var(--gem-text-secondary)] mt-1">Select and open any previously uploaded requirement sheet, or delete outdated ones.</p>
                </div>

                {/* Filter Tabs & Search Bar inside Sheet Library */}
                <div className="flex flex-col sm:flex-row items-center gap-3 w-full sm:w-auto">
                  {/* Status Filter Tabs */}
                  <div className="flex bg-[var(--gem-table-header)] p-1 rounded-xl border border-[var(--gem-border)]">
                    <button
                      type="button"
                      onClick={() => setSheetStatusFilter("current")}
                      className={`px-3 py-1.5 rounded-lg text-xs font-black uppercase tracking-wider transition-all ${
                        sheetStatusFilter === "current"
                          ? "bg-blue-600 text-white shadow-md"
                          : "text-[var(--gem-text-secondary)] hover:text-[var(--gem-text-primary)]"
                      }`}
                    >
                      Current ({sheets.filter(s => !s.isCompleted).length})
                    </button>
                    <button
                      type="button"
                      onClick={() => setSheetStatusFilter("completed")}
                      className={`px-3 py-1.5 rounded-lg text-xs font-black uppercase tracking-wider transition-all ${
                        sheetStatusFilter === "completed"
                          ? "bg-emerald-600 text-white shadow-md"
                          : "text-[var(--gem-text-secondary)] hover:text-[var(--gem-text-primary)]"
                      }`}
                    >
                      Completed ({sheets.filter(s => !!s.isCompleted).length})
                    </button>
                    <button
                      type="button"
                      onClick={() => setSheetStatusFilter("all")}
                      className={`px-3 py-1.5 rounded-lg text-xs font-black uppercase tracking-wider transition-all ${
                        sheetStatusFilter === "all"
                          ? "bg-[var(--gem-table-header)] text-[var(--gem-text-primary)] shadow-md"
                          : "text-[var(--gem-text-secondary)] hover:text-[var(--gem-text-primary)]"
                      }`}
                    >
                      All ({sheets.length})
                    </button>
                  </div>

                  {/* Search bar inside Sheet Library */}
                  <div className="relative w-full sm:w-64">
                    <FiSearch className="absolute left-3.5 top-3 text-[var(--gem-text-secondary)] text-sm" />
                    <input
                      type="text"
                      placeholder="Search sheets library..."
                      className="w-full bg-[var(--gem-table-header)] border border-[var(--gem-border)] rounded-xl py-2 pl-9 pr-8 text-xs text-[var(--gem-text-primary)] focus:outline-none focus:border-blue-500 font-semibold"
                      value={librarySearchQuery}
                      onChange={(e) => setLibrarySearchQuery(e.target.value)}
                    />
                    {librarySearchQuery && (
                      <button
                        type="button"
                        onClick={() => setLibrarySearchQuery("")}
                        title="Clear search"
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--gem-text-secondary)] hover:text-[var(--gem-text-primary)]"
                      >
                        <FiX size={13} />
                      </button>
                    )}
                  </div>
                </div>
              </div>

              {filteredSheets.length === 0 ? (
                <div className="p-12 text-center text-[var(--gem-text-secondary)] space-y-2">
                  <FiDatabase size={32} className="mx-auto text-slate-600" />
                  <p className="text-xs">No {sheetStatusFilter !== "all" ? sheetStatusFilter : ""} sheets match your criteria.</p>
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs border-collapse">
                    <thead>
                      <tr className="bg-[var(--gem-table-header)] text-[var(--gem-text-secondary)] font-bold uppercase tracking-wider border-b border-[var(--gem-border)]">
                        <th className="py-3.5 px-6">File Name</th>
                        <th className="py-3.5 px-6">Associated Buyer</th>
                        <th className="py-3.5 px-6 text-center w-40">Progress</th>
                        <th className="py-3.5 px-6 text-center w-36">Total Items</th>
                        <th className="py-3.5 px-6 text-center w-48">Last Saved</th>
                        <th className="py-3.5 px-6 text-center w-64">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--gem-border)]/40">
                      {filteredSheets.map(sheet => {
                        const matchedOpt = allBuyerOptions.find(b => b.id === sheet.selectedBuyerId || b.name === sheet.selectedBuyerId);
                        const displayBuyerName = matchedOpt?.name || sheet.selectedBuyerId || "Select Associated Buyer...";
                        const isSelected = !!matchedOpt || !!sheet.selectedBuyerId;
                        const isPopoverOpen = openBuyerSelectSheetId === sheet.id;
                        const totalRowsCount = sheet.totalRows ?? sheet.uploadedRows?.length ?? 0;
                        const completedRowsCountForSheet = sheet.completedRows ?? sheet.uploadedRows?.filter(r => r.isCompleted).length ?? 0;
                        const progressPct = totalRowsCount > 0 ? Math.round((completedRowsCountForSheet / totalRowsCount) * 100) : 0;
                        // How many Sync Checklist entries this sheet is still owed - Stock
                        // Update (existing listings awaiting a sync) and New Upload Link
                        // (brand-new items with no GeM listing yet), same "Pending" status
                        // the Sync Checklist tab itself filters on.
                        const stockUpdatePendingCount = listings.filter(l => l.sheetId === sheet.id && l.status === "Pending").length;
                        const newLinkPendingCount = newLinkChecklist.filter(e => e.sheetId === sheet.id && e.status === "Pending").length;

                        return (
                          <tr key={sheet.id} className="hover:bg-[var(--gem-table-row-hover)] transition-colors">
                            <td className="py-4 px-6 font-bold text-[var(--gem-text-primary)]">
                              <div className="flex items-center gap-3">
                                <button
                                  type="button"
                                  onClick={() => handleToggleSheetCompleted(sheet.id, !!sheet.isCompleted)}
                                  title={sheet.isCompleted ? "Mark as Current / Incomplete" : "Mark as Completed"}
                                  className={`p-1 rounded-lg transition-all border cursor-pointer ${
                                    sheet.isCompleted
                                      ? "bg-emerald-50 text-emerald-700 border-emerald-200 hover:bg-emerald-100"
                                      : "bg-[var(--gem-table-header)] text-[var(--gem-text-secondary)] border-[var(--gem-border)] hover:text-[var(--gem-text-primary)] hover:border-[var(--gem-border)]"
                                  }`}
                                >
                                  <FiCheckCircle size={17} className={sheet.isCompleted ? "text-emerald-600" : "text-slate-400"} />
                                </button>

                                <span className={sheet.isCompleted ? "line-through text-[var(--gem-text-secondary)]" : "text-[var(--gem-text-primary)]"}>
                                  {sheet.fileName}
                                </span>
                                <LinkedTaskButton
                                  prefill={{
                                    title: `Sheet: ${sheet.fileName}`,
                                    category: "GEM_CATALOGUE",
                                    links: { sheetId: sheet.id, sheetName: sheet.fileName, buyerName: matchedOpt?.name || "" },
                                  }}
                                />

                                {sheet.isCompleted && (
                                  <span className="text-[9px] font-black uppercase tracking-wider text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded border border-emerald-200">
                                    Completed
                                  </span>
                                )}

                                {!!sheet.linkIssueCount && (
                                  <span
                                    title={`${sheet.linkIssueCount} row${sheet.linkIssueCount === 1 ? "" : "s"} flagged with a Link Issue in this sheet`}
                                    className="flex items-center gap-1 text-[9px] font-black uppercase tracking-wider text-orange-700 bg-orange-50 px-2 py-0.5 rounded border border-orange-300"
                                  >
                                    <FiAlertTriangle size={10} /> {sheet.linkIssueCount} Link Issue{sheet.linkIssueCount === 1 ? "" : "s"}
                                  </span>
                                )}

                                {!!stockUpdatePendingCount && (
                                  <span
                                    title={`${stockUpdatePendingCount} Stock Update entr${stockUpdatePendingCount === 1 ? "y" : "ies"} from this sheet still Pending sync`}
                                    className="flex items-center gap-1 text-[9px] font-black uppercase tracking-wider text-amber-700 bg-amber-50 px-2 py-0.5 rounded border border-amber-300"
                                  >
                                    <FiEdit size={10} /> {stockUpdatePendingCount} Stock Update
                                  </span>
                                )}

                                {!!newLinkPendingCount && (
                                  <span
                                    title={`${newLinkPendingCount} New Upload Link entr${newLinkPendingCount === 1 ? "y" : "ies"} from this sheet still Pending`}
                                    className="flex items-center gap-1 text-[9px] font-black uppercase tracking-wider text-blue-700 bg-blue-50 px-2 py-0.5 rounded border border-blue-300"
                                  >
                                    <FiPlus size={10} /> {newLinkPendingCount} New Link
                                  </span>
                                )}
                              </div>
                            </td>
                            <td className="py-4 px-6 relative">
                              <button
                                type="button"
                                onClick={(e) => {
                                  if (isPopoverOpen) {
                                    setOpenBuyerSelectSheetId(null);
                                  } else {
                                    const rect = e.currentTarget.getBoundingClientRect();
                                    // Search box + result list (max-h-60) + padding - roughly
                                    // this tall. When the trigger row is near the bottom of the
                                    // viewport (e.g. the last row of a long sheet list), opening
                                    // downward as usual pushes the whole popover off-screen -
                                    // the search box stays visible but every matching result is
                                    // rendered below the visible window. Flip upward instead
                                    // whenever there isn't enough room below.
                                    const estimatedPopoverHeight = 340;
                                    const spaceBelow = window.innerHeight - rect.bottom;
                                    const top = spaceBelow < estimatedPopoverHeight
                                      ? Math.max(8, rect.top - estimatedPopoverHeight - 6)
                                      : rect.bottom + 6;
                                    setBuyerPopoverPos({ top, left: rect.left });
                                    setOpenBuyerSelectSheetId(sheet.id);
                                    setBuyerSearchFilter("");
                                    setBuyerHighlightIndex(-1);
                                  }
                                }}
                                className={`w-full max-w-[260px] text-left font-bold text-xs py-2 px-3.5 rounded-xl border transition-all flex items-center justify-between gap-2 shadow-sm ${
                                  isSelected
                                    ? "bg-[var(--gem-table-header)]/90 text-blue-600 border-[var(--gem-border)] hover:border-blue-400"
                                    : "bg-[var(--gem-table-header)] text-[var(--gem-text-secondary)] border-[var(--gem-border)] hover:border-[var(--gem-border)]"
                                }`}
                              >
                                <span className="truncate">{displayBuyerName}</span>
                                <FiChevronDown size={14} className={`shrink-0 transition-transform ${isPopoverOpen ? "rotate-180 text-blue-600" : "text-slate-400"}`} />
                              </button>

                              {/* Searchable Buyer Popover Dropdown - portaled to <body> and
                                  fixed-positioned so it can never be clipped by the table's
                                  scroll container, no matter which row it opens from */}
                              {isPopoverOpen && buyerPopoverPos && createPortal(
                                <>
                                  {/* Backdrop to close on click outside */}
                                  <div
                                    className="fixed inset-0 z-[90]"
                                    onClick={() => setOpenBuyerSelectSheetId(null)}
                                  />

                                  <div
                                    className="fixed z-[100] w-80 bg-[var(--gem-card)] border border-[var(--gem-border)] rounded-2xl shadow-2xl p-3 space-y-2.5 animate-in fade-in"
                                    style={{ top: buyerPopoverPos.top, left: buyerPopoverPos.left }}
                                  >
                                    <div className="relative">
                                      <FiSearch className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--gem-text-secondary)] text-xs" />
                                      <input
                                        type="text"
                                        autoFocus
                                        placeholder="Search buyer name..."
                                        value={buyerSearchFilter}
                                        onChange={(e) => {
                                          setBuyerSearchFilter(e.target.value);
                                          setBuyerHighlightIndex(-1);
                                        }}
                                        onKeyDown={(e) => {
                                          if (filteredBuyerOptions.length === 0) return;
                                          if (e.key === "ArrowDown") {
                                            e.preventDefault();
                                            setBuyerHighlightIndex(prev => {
                                              const next = prev < filteredBuyerOptions.length - 1 ? prev + 1 : 0;
                                              buyerOptionRefs.current[next]?.scrollIntoView({ block: "nearest" });
                                              return next;
                                            });
                                          } else if (e.key === "ArrowUp") {
                                            e.preventDefault();
                                            setBuyerHighlightIndex(prev => {
                                              const next = prev > 0 ? prev - 1 : filteredBuyerOptions.length - 1;
                                              buyerOptionRefs.current[next]?.scrollIntoView({ block: "nearest" });
                                              return next;
                                            });
                                          } else if (e.key === "Enter") {
                                            if (buyerHighlightIndex >= 0 && filteredBuyerOptions[buyerHighlightIndex]) {
                                              e.preventDefault();
                                              handleChangeSheetBuyer(sheet.id, filteredBuyerOptions[buyerHighlightIndex].id);
                                              setOpenBuyerSelectSheetId(null);
                                            }
                                          }
                                        }}
                                        className="w-full bg-[var(--gem-table-header)] border border-[var(--gem-border)] rounded-xl py-2 pl-8 pr-8 text-xs text-[var(--gem-text-primary)] outline-none focus:border-blue-500 font-semibold"
                                      />
                                      {buyerSearchFilter && (
                                        <button
                                          type="button"
                                          onClick={() => setBuyerSearchFilter("")}
                                          className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--gem-text-secondary)] hover:text-[var(--gem-text-primary)] p-0.5"
                                        >
                                          <FiX size={12} />
                                        </button>
                                      )}
                                    </div>

                                    <div className="max-h-60 overflow-y-auto space-y-1 pr-1 custom-scrollbar">
                                      {filteredBuyerOptions.length === 0 ? (
                                        <div className="p-4 text-center text-xs text-[var(--gem-text-secondary)] italic">
                                          No buyer matching "{buyerSearchFilter}"
                                        </div>
                                      ) : (
                                        filteredBuyerOptions.map((b, idx) => {
                                          const isItemActive = b.id === sheet.selectedBuyerId || b.name === displayBuyerName;
                                          const isHighlighted = idx === buyerHighlightIndex;
                                          return (
                                            <button
                                              key={b.id}
                                              type="button"
                                              ref={(el) => { buyerOptionRefs.current[idx] = el; }}
                                              onMouseEnter={() => setBuyerHighlightIndex(idx)}
                                              onClick={() => {
                                                handleChangeSheetBuyer(sheet.id, b.id);
                                                setOpenBuyerSelectSheetId(null);
                                              }}
                                              className={`w-full text-left py-2 px-3 rounded-xl text-xs font-bold transition-all flex items-center justify-between gap-2 ${
                                                isItemActive
                                                  ? "bg-blue-50 text-blue-700 border border-blue-300"
                                                  : isHighlighted
                                                  ? "bg-[var(--gem-table-row-hover)] text-[var(--gem-text-primary)]"
                                                  : "text-[var(--gem-text-primary)] hover:bg-[var(--gem-table-row-hover)] hover:text-[var(--gem-text-primary)]"
                                              }`}
                                            >
                                              <span className="truncate">{b.name}</span>
                                              {isItemActive && (
                                                <FiCheck size={14} className="text-blue-600 shrink-0" />
                                              )}
                                            </button>
                                          );
                                        })
                                      )}
                                    </div>
                                  </div>
                                </>,
                                document.body
                              )}
                            </td>
                            <td className="py-4 px-6">
                              <div className="flex flex-col items-center gap-1.5 w-32 mx-auto">
                                <div className="w-full h-1.5 rounded-full bg-[var(--gem-table-header)] overflow-hidden">
                                  <div
                                    className={`h-full rounded-full transition-all ${
                                      progressPct === 100
                                        ? "bg-emerald-500"
                                        : progressPct > 0
                                        ? "bg-blue-500"
                                        : "bg-slate-300"
                                    }`}
                                    style={{ width: `${progressPct}%` }}
                                  />
                                </div>
                                <span
                                  className={`text-[10px] font-black tabular-nums ${
                                    progressPct === 100
                                      ? "text-emerald-600"
                                      : progressPct > 0
                                      ? "text-blue-600"
                                      : "text-[var(--gem-text-secondary)]"
                                  }`}
                                >
                                  {completedRowsCountForSheet}/{totalRowsCount} ({progressPct}%)
                                </span>
                              </div>
                            </td>
                            <td className="py-4 px-6 text-center font-mono font-bold text-[var(--gem-text-primary)]">{sheet.totalRows ?? sheet.uploadedRows?.length ?? 0}</td>
                            <td className="py-4 px-6 text-center font-mono text-[var(--gem-text-secondary)]">
                              {sheet.updatedAt ? formatDate(sheet.updatedAt) : "—"}
                            </td>
                            <td className="py-4 px-6 text-center">
                              <div className="flex gap-2 justify-center">
                                <button
                                  disabled={loadingSheetContent}
                                  onClick={() => {
                                    // Set BEFORE the activeSheetId/fileName switch below, not
                                    // after fetchSheetContent resolves - the debounced auto-save
                                    // effect (keyed off activeSheetId/fileName/uploadedRows) fires
                                    // the instant those two change, while uploadedRows is still
                                    // whatever the PREVIOUSLY active sheet left behind (often [],
                                    // e.g. right after mount's auto-loaded sheet). Left unguarded,
                                    // that stale/empty uploadedRows can get auto-saved under this
                                    // sheet's id before its real content ever loads, permanently
                                    // zeroing out an otherwise-fine sheet - confirmed live
                                    // 28-Aug-2026 (this exact race is what stuck several Sheet
                                    // Library rows at "0 total items").
                                    skipNextAutoSaveRef.current = true;
                                    setActiveSheetId(sheet.id);
                                    setFileName(sheet.fileName);
                                    setSelectedBuyerId(sheet.selectedBuyerId);
                                    setActiveTab("upload"); // Switch to mapping view
                                    setLoadingSheetContent(true);
                                    fetchSheetContent(sheet.id)
                                      .then(({ uploadedRows, originalExcelData }) => {
                                        // Skip once more for the effect run this real content
                                        // triggers too - opening a sheet should never itself
                                        // produce a save, only actual edits should.
                                        skipNextAutoSaveRef.current = true;
                                        setUploadedRows(uploadedRows);
                                        setOriginalExcelData(originalExcelData);
                                      })
                                      .catch(err => {
                                        console.error("Failed to load sheet content", err);
                                        alert("Failed to load this sheet's content — check R2 connection and try again.");
                                      })
                                      .finally(() => setLoadingSheetContent(false));
                                  }}
                                  className="bg-blue-600 hover:bg-blue-700 disabled:opacity-40 text-white font-bold text-[10px] tracking-wider uppercase py-2 px-3.5 rounded-lg transition-colors flex items-center justify-center gap-1.5"
                                >
                                  {loadingSheetContent && activeSheetId === sheet.id ? "Loading..." : "Resume Mapping"}
                                </button>
                                <button
                                  onClick={() => handleDeleteSheet(sheet.id)}
                                  className="bg-red-50 hover:bg-red-100 text-red-600 border border-red-200 hover:border-red-300 text-[10px] font-black tracking-wider uppercase py-2 px-3 rounded-lg transition-all flex items-center justify-center"
                                  title="Delete Sheet"
                                >
                                  <FiTrash2 size={12} />
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {/* =================== TAB 5: MASTER LIST =================== */}
          {activeTab === "master" && (
            <div className="bg-[var(--gem-card)] rounded-2xl border border-[var(--gem-border)] shadow-xl overflow-hidden gem-sync-card">
              <div className="p-6 border-b border-[var(--gem-border)] bg-[var(--gem-table-header)] flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
                <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 w-full sm:w-auto mb-3 sm:mb-0">
                  <div>
                    <h3 className="font-black text-sm text-[var(--gem-text-primary)] uppercase tracking-wider flex items-center gap-2">
                      <FiList className="text-blue-500" /> Master Mapped Listings
                    </h3>
                    <p className="text-xs text-[var(--gem-text-secondary)] mt-1">Consolidated record of all items mapped and linked to firms across all uploaded sheets.</p>
                  </div>
                  <button
                    type="button"
                    onClick={handlePreviewDuplicates}
                    disabled={loadingDuplicatesPreview}
                    className="bg-amber-50 hover:bg-amber-100 text-amber-700 border border-amber-200 hover:border-amber-300 py-2 px-4 rounded-xl text-xs font-black uppercase tracking-wider transition-all flex items-center gap-2 cursor-pointer shrink-0 shadow-sm disabled:opacity-50"
                    title="Review duplicate listings before removing any of them"
                  >
                    <FiTrash2 size={13} /> {loadingDuplicatesPreview ? "Checking..." : "Clean Duplicates"}
                  </button>
                </div>
                
                {/* Separate Search Inputs */}
                <div className="flex flex-col sm:flex-row gap-3 w-full sm:w-auto">
                  <div className="relative w-full sm:w-48">
                    <FiSearch className="absolute left-3.5 top-3 text-[var(--gem-text-secondary)] text-xs" />
                    <input 
                      type="text"
                      placeholder="Search Item / SKU..."
                      className="w-full bg-[var(--gem-table-header)] border border-[var(--gem-border)] rounded-xl py-2 pl-9 pr-4 text-xs text-[var(--gem-text-primary)] focus:outline-none focus:border-blue-500"
                      value={masterItemSearch}
                      onChange={(e) => setMasterItemSearch(e.target.value)}
                    />
                  </div>
                  <div className="relative w-full sm:w-40">
                    <FiSearch className="absolute left-3.5 top-3 text-[var(--gem-text-secondary)] text-xs" />
                    <input 
                      type="text"
                      placeholder="Search Firm..."
                      className="w-full bg-[var(--gem-table-header)] border border-[var(--gem-border)] rounded-xl py-2 pl-9 pr-4 text-xs text-[var(--gem-text-primary)] focus:outline-none focus:border-blue-500"
                      value={masterFirmSearch}
                      onChange={(e) => setMasterFirmSearch(e.target.value)}
                    />
                  </div>
                  <div className="relative w-full sm:w-48">
                    <FiSearch className="absolute left-3.5 top-3 text-[var(--gem-text-secondary)] text-xs" />
                    <input 
                      type="text"
                      placeholder="Search GeM URL..."
                      className="w-full bg-[var(--gem-table-header)] border border-[var(--gem-border)] rounded-xl py-2 pl-9 pr-4 text-xs text-[var(--gem-text-primary)] focus:outline-none focus:border-blue-500"
                      value={masterUrlSearch}
                      onChange={(e) => setMasterUrlSearch(e.target.value)}
                    />
                  </div>
                </div>
              </div>

              {filteredMasterListings.length === 0 ? (
                <div className="p-12 text-center text-[var(--gem-text-secondary)] space-y-2">
                  <FiList size={32} className="mx-auto text-slate-600" />
                  <p className="text-xs">No mapped listings found in the master list.</p>
                </div>
              ) : (
                <>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs border-collapse">
                    <thead>
                      <tr className="bg-[var(--gem-table-header)] text-[var(--gem-text-secondary)] font-bold uppercase tracking-wider border-b border-[var(--gem-border)]">
                        <th className="py-3.5 px-6">SKU / Item Name</th>
                        <th className="py-3.5 px-6">Firm</th>
                        <th className="py-3.5 px-6 text-center w-32">Rate</th>
                        <th className="py-3.5 px-6 text-center w-36">Avail gem stock</th>
                        <th className="py-3.5 px-6 text-center w-28">Min Qty</th>
                        <th className="py-3.5 px-6">Linked Buyer</th>
                        <th className="py-3.5 px-6">GeM URL</th>
                        <th className="py-3.5 px-6 text-center w-28">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--gem-border)]/40">
                      {visibleMasterListings.map((lst, idx) => {
                        const buyerName = buyers.find(b => b.id === lst.buyerId)?.name || "Unassigned";
                        const inventoryItem = allItemsList.find(i => i._id === lst.itemId);
                        const rowSpan = masterRowSpans[idx];
                        
                        return (
                          <tr key={lst.id} className="hover:bg-[var(--gem-table-row-hover)] transition-colors">
                            {rowSpan > 0 && (
                              <td className="py-4 px-6 border-r border-[var(--gem-border)]/40 bg-[var(--gem-table-header)]/10 align-middle" rowSpan={rowSpan}>
                                <span className="text-[10px] font-mono text-[var(--gem-text-secondary)] block mb-0.5">{inventoryItem?.sku || "CUSTOM"}</span>
                                <span className="font-bold text-[var(--gem-text-primary)] block">{lst.itemName}</span>
                              </td>
                            )}
                            <td className="py-4 px-6">
                              <span className="bg-[var(--gem-table-header)] py-1 px-2.5 rounded-lg border border-[var(--gem-border)] text-[11px] font-bold text-[var(--gem-text-primary)]">
                                {lst.firmCode}
                              </span>
                              {lst.delisted && (
                                <span
                                  title={`Delisted${lst.delistedBy ? ` - by ${lst.delistedBy}` : ""}${lst.delistedAt ? ` on ${formatDMY(lst.delistedAt)}` : ""}`}
                                  className="ml-1.5 text-[9px] font-black uppercase tracking-wider text-rose-700 bg-rose-50 border border-rose-200 py-0.5 px-1.5 rounded"
                                >
                                  Delisted
                                </span>
                              )}
                            </td>
                            <td className="py-4 px-6 text-center font-mono font-bold text-[var(--gem-text-primary)]">₹{lst.rate}</td>
                            <td className="py-4 px-6 text-center font-mono text-[var(--gem-text-primary)]">{lst.availGemStock || 0}</td>
                            <td className="py-4 px-6 text-center font-mono text-[var(--gem-text-primary)]">{lst.minQty}</td>
                            <td className="py-4 px-6 text-[var(--gem-text-secondary)]">{buyerName}</td>
                            <td className="py-4 px-6">
                              {lst.gemLink ? (
                                <div className="flex items-center gap-2">
                                  <a 
                                    href={lst.gemLink}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="text-blue-600 hover:underline flex items-center gap-1"
                                  >
                                    GeM Listing <FiExternalLink size={12} />
                                  </a>
                                  <button
                                    onClick={() => {
                                      navigator.clipboard.writeText(lst.gemLink);
                                      alert("✓ Link copied to clipboard!");
                                    }}
                                    className="p-1 rounded bg-[var(--gem-table-header)] hover:bg-[var(--gem-table-row-hover)] text-[var(--gem-text-secondary)] hover:text-[var(--gem-text-primary)] border border-[var(--gem-border)] transition-colors cursor-pointer"
                                    title="Copy Link"
                                  >
                                    <FiCopy size={11} />
                                  </button>
                                </div>
                              ) : (
                                <span className="text-[var(--gem-text-secondary)] italic">No link</span>
                              )}
                            </td>
                            <td className="py-4 px-6 text-center">
                              <div className="flex items-center justify-center gap-1.5">
                                <button
                                  onClick={() => toggleListingDelisted(lst)}
                                  className={`text-[10px] font-black tracking-wider uppercase py-1.5 px-2.5 rounded-lg transition-all flex items-center justify-center border ${
                                    lst.delisted
                                      ? "bg-rose-100 text-rose-700 border-rose-300"
                                      : "bg-[var(--gem-table-header)] text-[var(--gem-text-secondary)] hover:text-rose-600 hover:bg-rose-50 border-[var(--gem-border)] hover:border-rose-300"
                                  }`}
                                  title={lst.delisted ? "Delisted - click to undo" : "Mark as Delisted (no longer live on GeM)"}
                                >
                                  <FiAlertTriangle size={12} />
                                </button>
                                <button
                                  onClick={() => { setDeleteReasonTarget(lst); setDeleteReasonText(""); }}
                                  className="bg-red-50 hover:bg-red-100 text-red-600 border border-red-200 hover:border-red-300 text-[10px] font-black tracking-wider uppercase py-1.5 px-3 rounded-lg transition-all flex items-center justify-center"
                                  title="Unlink / Delete Listing"
                                >
                                  <FiTrash2 size={12} />
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                {filteredMasterListings.length > 0 && (
                  <div className="p-4 border-t border-[var(--gem-border)] flex flex-col items-center gap-2">
                    <p className="text-[10px] text-[var(--gem-text-secondary)] font-semibold">
                      Showing {visibleMasterListings.length} of {filteredMasterListings.length} items
                    </p>
                    {visibleMasterCount < filteredMasterListings.length && (
                      <button
                        type="button"
                        onClick={() => setVisibleMasterCount(prev => prev + MASTER_PAGE_SIZE)}
                        className="text-xs font-black uppercase tracking-wider py-2 px-5 rounded-xl bg-blue-600 text-white hover:bg-blue-700 transition-colors"
                      >
                        Load More Items
                      </button>
                    )}
                  </div>
                )}
                </>
              )}
            </div>
          )}

          {/* =================== EXCEL PREVIEW MODAL =================== */}
          {/* Same rows/values as buildFilledExcelData, with the same Mapped
              Firm (green) / Comment (italic) / variant-group cell colors the
              actual .xlsx download gets - shows what the file will look like
              before it's downloaded. */}
          {showExcelPreviewModal && (() => {
            // "Cart" is excluded here - it's already shown as its own
            // interactive checkbox column below, so it isn't repeated as a
            // plain data column too. It still goes into the actual .xlsx
            // download (see buildFilledExcelData/handleDownloadFilledExcel).
            const previewKeys = excelPreviewData.length > 0 ? Object.keys(excelPreviewData[0]).filter(k => k !== "Cart") : [];
            const firstOriginal = originalExcelData[0] || {};
            const itemNameKey =
              ["Item Name", "item name", "Item", "item", "Name", "name", "Particulars", "particulars"]
                .find(k => k in firstOriginal) || Object.keys(firstOriginal)[0];

            const GUTTER_WIDTH = 36;
            const CART_COL_WIDTH = 60;
            const colWidth = (key: string) => previewColWidths[key] ?? 150;
            const rowHeight = (i: number) => previewRowHeights[i] ?? 26;
            // table-layout:fixed only reliably honors <colgroup> widths in
            // Chromium/Edge when the <table> itself also carries an explicit
            // width - without one, columns fall back to content-based auto
            // sizing (confirmed live: some columns rendered 10x too wide,
            // others too narrow, and every resize handle ended up positioned
            // off in the wrong spot as a result). Recomputed on every render
            // so a drag-resize actually grows/shrinks the table.
            const totalTableWidth =
              GUTTER_WIDTH + CART_COL_WIDTH + previewKeys.reduce((sum, key) => sum + colWidth(key), 0);

            // Drag-to-resize, Excel style: grab the handle on a column's
            // right edge or a row's bottom edge and drag. Uses Pointer Events
            // + setPointerCapture (not window mousemove/mouseup listeners) so
            // the drag keeps tracking the handle reliably even once the
            // cursor moves off it - the standard, robust way to build this,
            // and it needs no manual add/removeEventListener cleanup.
            const makeColResizeHandlers = (key: string) => ({
              onPointerDown: (e: React.PointerEvent<HTMLDivElement>) => {
                e.preventDefault();
                e.stopPropagation();
                e.currentTarget.setPointerCapture(e.pointerId);
                e.currentTarget.dataset.startX = String(e.clientX);
                e.currentTarget.dataset.startWidth = String(colWidth(key));
              },
              onPointerMove: (e: React.PointerEvent<HTMLDivElement>) => {
                if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
                const startX = Number(e.currentTarget.dataset.startX || 0);
                const startWidth = Number(e.currentTarget.dataset.startWidth || 150);
                const next = Math.max(50, startWidth + (e.clientX - startX));
                setPreviewColWidths(prev => ({ ...prev, [key]: next }));
              },
              onPointerUp: (e: React.PointerEvent<HTMLDivElement>) => {
                e.currentTarget.releasePointerCapture(e.pointerId);
              },
            });
            const makeRowResizeHandlers = (i: number) => ({
              onPointerDown: (e: React.PointerEvent<HTMLDivElement>) => {
                e.preventDefault();
                e.stopPropagation();
                e.currentTarget.setPointerCapture(e.pointerId);
                e.currentTarget.dataset.startY = String(e.clientY);
                e.currentTarget.dataset.startHeight = String(rowHeight(i));
              },
              onPointerMove: (e: React.PointerEvent<HTMLDivElement>) => {
                if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
                const startY = Number(e.currentTarget.dataset.startY || 0);
                const startHeight = Number(e.currentTarget.dataset.startHeight || 26);
                const next = Math.max(18, startHeight + (e.clientY - startY));
                setPreviewRowHeights(prev => ({ ...prev, [i]: next }));
              },
              onPointerUp: (e: React.PointerEvent<HTMLDivElement>) => {
                e.currentTarget.releasePointerCapture(e.pointerId);
              },
            });

            // Excel-style AutoFilter. previewColumnFilters[key] holds the
            // UNCHECKED values for that column (Excel's own convention -
            // everything starts checked/visible). originalIndex is carried
            // through the filter+sort so every downstream lookup (patchRow,
            // groupedRow, rowHeight) still keys off the true row.index
            // instead of the post-sort display position.
            const columnUniqueValues = (key: string) => {
              const seen = new Set<string>();
              excelPreviewData.forEach((row) => seen.add(String(row[key] ?? "")));
              return Array.from(seen).sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" }));
            };
            const isRowVisible = (rowData: Record<string, unknown>) => {
              for (const filterKey of Object.keys(previewColumnFilters)) {
                const excluded = previewColumnFilters[filterKey];
                if (!excluded || excluded.size === 0) continue;
                if (excluded.has(String(rowData[filterKey] ?? ""))) return false;
              }
              return true;
            };
            const toggleFilterValue = (key: string, value: string) => {
              setPreviewColumnFilters(prev => {
                const next = { ...prev };
                const set = new Set(next[key] || []);
                if (set.has(value)) set.delete(value); else set.add(value);
                if (set.size === 0) delete next[key]; else next[key] = set;
                return next;
              });
            };
            const setFilterAll = (key: string, values: string[], excludeAll: boolean) => {
              setPreviewColumnFilters(prev => {
                const next = { ...prev };
                if (!excludeAll) delete next[key];
                else next[key] = new Set(values);
                return next;
              });
            };

            const indexedRows = excelPreviewData.map((data, originalIndex) => ({ data, originalIndex }));
            let visiblePreviewRows = indexedRows.filter(r => isRowVisible(r.data));
            if (previewSort) {
              const { key: sortKey, dir } = previewSort;
              visiblePreviewRows = [...visiblePreviewRows].sort((a, b) => {
                const av = String(a.data[sortKey] ?? "");
                const bv = String(b.data[sortKey] ?? "");
                const an = parseFloat(av);
                const bn = parseFloat(bv);
                const bothNumeric = av !== "" && bv !== "" && !isNaN(an) && !isNaN(bn);
                const cmp = bothNumeric ? an - bn : av.localeCompare(bv, undefined, { numeric: true, sensitivity: "base" });
                return dir === "asc" ? cmp : -cmp;
              });
            }
            const activeFilterCount = Object.values(previewColumnFilters).filter(s => s.size > 0).length;

            return (
              <div
                className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm"
                onClick={() => setShowExcelPreviewModal(false)}
              >
                <div
                  className="bg-white border border-[var(--gem-border)] rounded-2xl w-full max-w-[95vw] max-h-[90vh] flex flex-col overflow-hidden shadow-2xl animate-in fade-in zoom-in-95"
                  onClick={(e) => e.stopPropagation()}
                >
                  <div className="p-4 border-b border-[var(--gem-border)] bg-[var(--gem-table-header)] flex items-center justify-between shrink-0">
                    <div>
                      <h3 className="font-black text-sm text-[var(--gem-text-primary)] uppercase tracking-wider">Excel Preview</h3>
                      <p className="text-[10px] text-[var(--gem-text-secondary)] mt-0.5">
                        Exactly what &quot;Filled_{fileName || "Requirement"}.xlsx&quot; will look like —{" "}
                        {activeFilterCount > 0 || previewSort
                          ? `${visiblePreviewRows.length} of ${excelPreviewData.length} row(s) shown`
                          : `${excelPreviewData.length} row(s)`}
                        . Drag a column&apos;s right edge or a row&apos;s bottom edge to resize it — use the funnel icon on a header to filter or sort it.
                      </p>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      {(activeFilterCount > 0 || previewSort) && (
                        <button
                          onClick={() => { setPreviewColumnFilters({}); setPreviewSort(null); }}
                          className="bg-white hover:bg-slate-50 text-slate-600 border border-slate-300 font-black text-[10px] uppercase tracking-wider py-1.5 px-3 rounded-lg transition-all"
                        >
                          Clear Filters
                        </button>
                      )}
                      <button
                        onClick={handleDownloadFilledExcel}
                        className="bg-emerald-600 hover:bg-emerald-700 text-white font-black text-[10px] uppercase tracking-wider py-1.5 px-3 rounded-lg transition-all flex items-center gap-1.5 shadow-md"
                      >
                        <FiDownload size={12} /> Download Excel
                      </button>
                      <button
                        onClick={() => setShowExcelPreviewModal(false)}
                        className="text-[var(--gem-text-secondary)] hover:text-[var(--gem-text-primary)]"
                      >
                        <FiX size={18} />
                      </button>
                    </div>
                  </div>

                  <div className="flex-1 overflow-auto p-3 bg-white">
                    <table className="border-collapse text-[11px]" style={{ tableLayout: "fixed", width: totalTableWidth }}>
                      <colgroup>
                        <col style={{ width: GUTTER_WIDTH }} />
                        <col style={{ width: CART_COL_WIDTH }} />
                        {previewKeys.map((key) => (
                          <col key={key} style={{ width: colWidth(key) }} />
                        ))}
                      </colgroup>
                      <thead>
                        <tr>
                          <th className="bg-slate-100 border border-slate-300 sticky top-0 z-10 text-slate-400 text-center text-[10px] font-bold select-none">
                            #
                          </th>
                          <th className="bg-slate-100 border border-slate-300 sticky top-0 z-10 text-slate-600 text-center text-[10px] font-bold select-none">
                            <span className="inline-flex items-center gap-1">
                              <FiShoppingCart size={11} /> Cart
                            </span>
                          </th>
                          {previewKeys.map((key) => (
                            <th
                              key={key}
                              className="relative bg-slate-100 text-slate-700 font-bold text-left px-2 py-1.5 border border-slate-300 sticky top-0 z-10 select-none"
                            >
                              <div className="flex items-center gap-1 pr-3">
                                <span className="flex-1 overflow-hidden text-ellipsis whitespace-nowrap">{key}</span>
                                <button
                                  data-preview-filter-trigger
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setPreviewFilterSearch("");
                                    setPreviewOpenFilterCol(previewOpenFilterCol === key ? null : key);
                                  }}
                                  title="Filter / sort this column"
                                  className={`shrink-0 p-0.5 rounded normal-case ${
                                    (previewColumnFilters[key]?.size ?? 0) > 0 || previewSort?.key === key
                                      ? "text-blue-600 bg-blue-100"
                                      : "text-slate-400 hover:text-slate-700 hover:bg-slate-200"
                                  }`}
                                >
                                  <FiFilter size={10} />
                                </button>
                              </div>
                              {previewOpenFilterCol === key && (() => {
                                const allValues = columnUniqueValues(key);
                                const excluded = previewColumnFilters[key] || new Set<string>();
                                const shownValues = previewFilterSearch
                                  ? allValues.filter(v => v.toLowerCase().includes(previewFilterSearch.toLowerCase()))
                                  : allValues;
                                return (
                                  <div
                                    data-preview-filter-dropdown
                                    className="absolute top-full left-0 mt-1 z-40 bg-white border border-slate-300 rounded-lg shadow-xl w-56 flex flex-col normal-case font-normal"
                                  >
                                    <div className="p-1.5 border-b border-slate-200 flex items-center gap-1">
                                      <button
                                        onClick={() => setPreviewSort({ key, dir: "asc" })}
                                        className={`flex-1 flex items-center justify-center gap-1 px-2 py-1 text-[10px] font-bold rounded ${
                                          previewSort?.key === key && previewSort.dir === "asc" ? "bg-blue-600 text-white" : "text-slate-600 hover:bg-slate-100"
                                        }`}
                                      >
                                        <FiArrowUp size={10} /> A-Z
                                      </button>
                                      <button
                                        onClick={() => setPreviewSort({ key, dir: "desc" })}
                                        className={`flex-1 flex items-center justify-center gap-1 px-2 py-1 text-[10px] font-bold rounded ${
                                          previewSort?.key === key && previewSort.dir === "desc" ? "bg-blue-600 text-white" : "text-slate-600 hover:bg-slate-100"
                                        }`}
                                      >
                                        <FiArrowDown size={10} /> Z-A
                                      </button>
                                    </div>
                                    <div className="p-1.5 border-b border-slate-200">
                                      <div className="relative">
                                        <FiSearch size={10} className="absolute left-2 top-1/2 -translate-y-1/2 text-slate-400" />
                                        <input
                                          type="text"
                                          value={previewFilterSearch}
                                          onChange={(e) => setPreviewFilterSearch(e.target.value)}
                                          placeholder="Search values..."
                                          className="w-full text-[11px] border border-slate-200 rounded pl-6 pr-2 py-1 focus:outline-none focus:border-blue-400"
                                        />
                                      </div>
                                    </div>
                                    <div className="flex items-center gap-2 px-2 py-1.5 border-b border-slate-200 text-[10px]">
                                      <button onClick={() => setFilterAll(key, allValues, false)} className="font-bold text-blue-600 hover:underline">Select All</button>
                                      <span className="text-slate-300">|</span>
                                      <button onClick={() => setFilterAll(key, allValues, true)} className="font-bold text-blue-600 hover:underline">Clear</button>
                                    </div>
                                    <div className="max-h-56 overflow-y-auto py-1">
                                      {shownValues.length === 0 && (
                                        <div className="px-2 py-2 text-[10px] text-slate-400 text-center">No matches</div>
                                      )}
                                      {shownValues.map((val) => (
                                        <label key={val} className="flex items-center gap-2 px-2 py-1 text-[11px] hover:bg-slate-50 cursor-pointer">
                                          <input
                                            type="checkbox"
                                            checked={!excluded.has(val)}
                                            onChange={() => toggleFilterValue(key, val)}
                                            className="w-3 h-3 accent-blue-600 shrink-0"
                                          />
                                          <span className="truncate">{val === "" ? "(Blanks)" : val}</span>
                                        </label>
                                      ))}
                                    </div>
                                  </div>
                                );
                              })()}
                              {/* Stays INSIDE this th's own box (no negative
                                  offset) - extending it past the border into
                                  the next column's <th> put it underneath
                                  that sibling cell (same z-index, later in
                                  DOM order always wins the tie), so every
                                  click landed on the neighbor instead of the
                                  handle. Confirmed live: elementFromPoint at
                                  the handle's reported position returned the
                                  next <th>, and 0 pointer events ever reached
                                  the handle itself. */}
                              <div
                                {...makeColResizeHandlers(key)}
                                title="Drag to resize column"
                                className="absolute right-0 top-0 bottom-0 w-3 cursor-col-resize z-20 touch-none flex justify-center group"
                              >
                                <span className="w-0.5 h-full bg-transparent group-hover:bg-blue-400 group-active:bg-blue-500" />
                              </div>
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {visiblePreviewRows.map(({ data: rowData, originalIndex: i }) => {
                          const groupedRow = uploadedRows.find(r => r.index === i);
                          const rowH = rowHeight(i);
                          return (
                            <tr key={i}>
                              <td
                                className="relative border border-slate-200 bg-slate-50 text-center text-slate-400 font-mono select-none"
                                style={{ height: rowH, verticalAlign: "middle" }}
                              >
                                {i + 1}
                                <div
                                  {...makeRowResizeHandlers(i)}
                                  title="Drag to resize row"
                                  className="absolute left-0 right-0 -bottom-1.5 h-3 cursor-row-resize z-20 touch-none flex items-center group"
                                >
                                  <span className="h-0.5 w-full bg-transparent group-hover:bg-blue-400 group-active:bg-blue-500" />
                                </div>
                              </td>
                              <td
                                className="border border-slate-200 text-center bg-white"
                                style={{ height: rowH, overflow: "hidden", verticalAlign: "middle" }}
                              >
                                <input
                                  type="checkbox"
                                  checked={!!groupedRow?.addedToCart}
                                  onChange={() => {
                                    const nowAdded = !groupedRow?.addedToCart;
                                    patchRow(i, {
                                      addedToCart: nowAdded,
                                      addedToCartBy: nowAdded ? (currentUsername || "Unknown") : undefined,
                                      addedToCartAt: nowAdded ? new Date().toISOString() : undefined,
                                    });
                                  }}
                                  title={
                                    groupedRow?.addedToCart && groupedRow?.addedToCartAt
                                      ? `Added to cart${groupedRow.addedToCartBy ? ` by ${groupedRow.addedToCartBy}` : ""} on ${formatDateTime(groupedRow.addedToCartAt)}`
                                      : "Added to cart on GeM?"
                                  }
                                  className="w-3.5 h-3.5 accent-emerald-600 cursor-pointer"
                                />
                              </td>
                              {previewKeys.map((key) => {
                                const value = rowData[key];
                                const isVariantItemCell = key === itemNameKey && !!groupedRow?.variantGroupId;
                                const isMappedFirmCell = key === "Mapped Firm" && !!value;
                                const isCommentCell = key === "Comment" && !!value;
                                const style: React.CSSProperties = {
                                  height: rowH,
                                  overflow: "hidden",
                                  verticalAlign: "top",
                                };
                                let cellClass = "px-2 py-1 border border-slate-200";
                                if (isVariantItemCell) {
                                  style.backgroundColor = variantColor(groupedRow!.variantGroupColor).ui;
                                  cellClass += " font-bold text-slate-800 whitespace-nowrap overflow-hidden text-ellipsis";
                                } else if (isMappedFirmCell) {
                                  style.backgroundColor = "#C6EFCE";
                                  style.color = "#006100";
                                  cellClass += " font-bold whitespace-nowrap overflow-hidden text-ellipsis";
                                } else if (isCommentCell) {
                                  cellClass += " italic text-slate-500 whitespace-normal";
                                } else {
                                  cellClass += " text-slate-700 whitespace-nowrap overflow-hidden text-ellipsis";
                                }
                                return (
                                  <td key={key} className={cellClass} style={style}>
                                    {String(value ?? "")}
                                  </td>
                                );
                              })}
                            </tr>
                          );
                        })}
                        {visiblePreviewRows.length === 0 && (
                          <tr>
                            <td colSpan={2 + previewKeys.length} className="text-center py-8 text-slate-400 text-[11px] font-bold uppercase tracking-wider border border-slate-200">
                              No rows match the current filter(s)
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            );
          })()}

          {/* =================== BUILD SHEET FROM SCRATCH MODAL =================== */}
          {showBuildSheetModal && (
            <BuildSheetModal
              stockItems={selectableStockItems}
              onClose={() => setShowBuildSheetModal(false)}
              onCreate={handleCreateSheetFromScratch}
            />
          )}

          {/* =================== MASTER RATE SHEET MODAL =================== */}
          {showMasterRateModal && (
            <div
              className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm"
              onClick={() => setShowMasterRateModal(false)}
            >
              <div
                className="bg-[var(--gem-card)] border border-[var(--gem-border)] rounded-2xl w-full max-w-4xl max-h-[85vh] flex flex-col overflow-hidden shadow-2xl animate-in fade-in zoom-in-95 gem-sync-card"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="p-4 border-b border-[var(--gem-border)] bg-[var(--gem-table-header)] flex items-center justify-between shrink-0">
                  <div>
                    <h3 className="font-black text-sm text-[var(--gem-text-primary)] uppercase tracking-wider">Master Rate Sheet</h3>
                    <p className="text-[10px] text-[var(--gem-text-secondary)] mt-0.5">
                      Set Rate A/B/C/D per item once - pick a type on any open sheet to fill its Rate column from here.
                    </p>
                  </div>
                  <button onClick={() => setShowMasterRateModal(false)} className="text-[var(--gem-text-secondary)] hover:text-[var(--gem-text-primary)]">
                    <FiX size={18} />
                  </button>
                </div>

                <div className="p-3 border-b border-[var(--gem-border)] flex flex-wrap items-center gap-2 shrink-0">
                  <div className="flex bg-[var(--gem-card)] p-0.5 rounded-lg border border-[var(--gem-border)]">
                    <button
                      type="button"
                      onClick={() => setMasterRateTab("current")}
                      className={`px-2.5 py-1 rounded-md text-[10px] font-black uppercase tracking-wider transition-all ${
                        masterRateTab === "current" ? "bg-blue-600 text-white shadow-md" : "text-[var(--gem-text-secondary)] hover:text-[var(--gem-text-primary)]"
                      }`}
                    >
                      Current Sheet Rate ({currentSheetRateItems.length})
                    </button>
                    <button
                      type="button"
                      onClick={() => setMasterRateTab("all")}
                      className={`px-2.5 py-1 rounded-md text-[10px] font-black uppercase tracking-wider transition-all ${
                        masterRateTab === "all" ? "bg-blue-600 text-white shadow-md" : "text-[var(--gem-text-secondary)] hover:text-[var(--gem-text-primary)]"
                      }`}
                    >
                      All Rate ({allItemsList.length})
                    </button>
                  </div>
                  {masterRateTab === "all" && (
                    <input
                      type="text"
                      value={masterRateSearch}
                      onChange={(e) => { setMasterRateSearch(e.target.value); setAllRateVisibleCount(50); }}
                      placeholder="Search item / SKU..."
                      className="ml-auto bg-[var(--gem-table-header)] border border-[var(--gem-border)] text-xs text-[var(--gem-text-primary)] rounded-lg py-1.5 px-3 w-56 focus:outline-none focus:border-blue-500"
                    />
                  )}
                </div>

                <div className="flex-1 overflow-y-auto p-3">
                  {(masterRateTab === "current" ? currentSheetRateItems : allRateFilteredItems.slice(0, allRateVisibleCount)).length === 0 ? (
                    <p className="text-xs text-[var(--gem-text-secondary)] text-center py-10">
                      {masterRateTab === "current" ? "No mapped items in the current sheet yet." : "No items found."}
                    </p>
                  ) : (
                    <table className="w-full text-left text-xs border-collapse">
                      <thead className="sticky top-0 bg-[var(--gem-table-header)] text-[var(--gem-text-secondary)] font-black uppercase tracking-wider text-[10px]">
                        <tr>
                          <th className="py-2 px-2.5">Item</th>
                          <th className="py-2 px-2.5">SKU</th>
                          <th className="py-2 px-2.5 text-center w-20">Rate A</th>
                          <th className="py-2 px-2.5 text-center w-20">Rate B</th>
                          <th className="py-2 px-2.5 text-center w-20">Rate C</th>
                          <th className="py-2 px-2.5 text-center w-20">Rate D</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--gem-border)]/60">
                        {(masterRateTab === "current" ? currentSheetRateItems : allRateFilteredItems.slice(0, allRateVisibleCount)).map((item) => {
                          const entry = masterRatesDraft.find((e) => e.itemId === item.itemId);
                          return (
                            <tr key={item.itemId}>
                              <td className="py-1.5 px-2.5 font-bold text-[var(--gem-text-primary)]">{item.itemName}</td>
                              <td className="py-1.5 px-2.5 text-[var(--gem-text-secondary)]">{item.sku}</td>
                              {(["A", "B", "C", "D"] as RateType[]).map((type) => (
                                <td key={type} className="py-1.5 px-2.5">
                                  <input
                                    type="number"
                                    value={entry?.[(`rate${type}` as unknown) as keyof MasterRateEntry] ?? ""}
                                    onChange={(e) => updateDraftRate(item.itemId, type, e.target.value)}
                                    className="w-20 bg-[var(--gem-table-header)] border border-[var(--gem-border)] text-xs font-mono text-[var(--gem-text-primary)] rounded-lg py-1.5 px-2 text-center focus:outline-none focus:border-blue-500"
                                    placeholder="—"
                                  />
                                </td>
                              ))}
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  )}
                  {masterRateTab === "all" && allRateVisibleCount < allRateFilteredItems.length && (
                    <div className="flex justify-center py-3">
                      <button
                        onClick={() => setAllRateVisibleCount((c) => c + 50)}
                        className="text-[10px] font-black uppercase tracking-wider py-2 px-4 rounded-lg bg-blue-600 text-white hover:bg-blue-700 transition-colors"
                      >
                        Load More Items
                      </button>
                    </div>
                  )}
                </div>

                <div className="p-3 border-t border-[var(--gem-border)] flex justify-end shrink-0">
                  <button
                    onClick={handleSaveMasterRates}
                    className="flex items-center gap-1.5 py-2 px-4 rounded-lg font-black text-[10px] uppercase tracking-wider bg-emerald-600 text-white hover:bg-emerald-700 transition-colors"
                  >
                    <FiUploadCloud size={13} /> Save Master Rates
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* =================== REVISION DIALOG MODAL =================== */}
          {isRevisionOpen && selectedListingForRevision && (
            <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm">
              <div className="bg-[var(--gem-card)] border border-[var(--gem-border)] rounded-2xl w-full max-w-md overflow-hidden shadow-2xl animate-in fade-in zoom-in-95 gem-sync-card">

                {/* Header */}
                <div className="p-6 border-b border-[var(--gem-border)] bg-[var(--gem-table-header)]">
                  <h3 className="font-black text-sm text-[var(--gem-text-primary)] uppercase tracking-wider flex items-center gap-2">
                    <FiClock className="text-amber-500" /> Revise Rate (Buyer Negotiated)
                  </h3>
                  <p className="text-xs text-[var(--gem-text-secondary)] mt-1">Log negotiation revision details for: {selectedListingForRevision.itemName}</p>
                </div>

                {/* Form fields */}
                <div className="p-6 space-y-4">
                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <label className="text-[10px] font-black text-[var(--gem-text-secondary)] uppercase tracking-widest block mb-2">New Rate (₹)</label>
                      <input
                        type="number"
                        className="w-full p-3 bg-[var(--gem-table-header)] border border-[var(--gem-border)] rounded-xl text-sm text-[var(--gem-text-primary)] font-mono"
                        value={newRateValue}
                        onChange={(e) => setNewRateValue(e.target.value)}
                        placeholder="0.00"
                      />
                    </div>
                    <div>
                      <label className="text-[10px] font-black text-[var(--gem-text-secondary)] uppercase tracking-widest block mb-2">New Min Qty</label>
                      <input
                        type="number"
                        className="w-full p-3 bg-[var(--gem-table-header)] border border-[var(--gem-border)] rounded-xl text-sm text-[var(--gem-text-primary)] font-mono"
                        value={newMinQtyValue}
                        onChange={(e) => setNewMinQtyValue(e.target.value)}
                        placeholder="1"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <label className="text-[10px] font-black text-[var(--gem-text-secondary)] uppercase tracking-widest block mb-2">GeM Product URL</label>
                      <input
                        type="text"
                        className="w-full p-3 bg-[var(--gem-table-header)] border border-[var(--gem-border)] rounded-xl text-sm text-[var(--gem-text-primary)]"
                        value={newGemLinkValue}
                        onChange={(e) => setNewGemLinkValue(e.target.value)}
                        placeholder="Paste GeM Listing URL..."
                      />
                    </div>
                    <div>
                      <label className="text-[10px] font-black text-[var(--gem-text-secondary)] uppercase tracking-widest block mb-2">Avail GeM Stock</label>
                      <input
                        type="number"
                        className="w-full p-3 bg-[var(--gem-table-header)] border border-[var(--gem-border)] rounded-xl text-sm text-[var(--gem-text-primary)] font-mono"
                        value={newAvailGemStockValue}
                        onChange={(e) => setNewAvailGemStockValue(e.target.value)}
                        placeholder="0"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="text-[10px] font-black text-[var(--gem-text-secondary)] uppercase tracking-widest block mb-2">Reason for Revision</label>
                    <textarea
                      rows={3}
                      className="w-full p-3 bg-[var(--gem-table-header)] border border-[var(--gem-border)] rounded-xl text-sm text-[var(--gem-text-primary)] focus:outline-none"
                      value={revisionReason}
                      onChange={(e) => setRevisionReason(e.target.value)}
                      placeholder="e.g. buyer requested lower price for bulk order..."
                    />
                  </div>
                </div>

                {/* Footer buttons */}
                <div className="p-6 border-t border-[var(--gem-border)] bg-[var(--gem-table-header)]/20 flex justify-end gap-3">
                  <button
                    onClick={() => {
                      setIsRevisionOpen(false);
                      setSelectedListingForRevision(null);
                    }}
                    className="px-5 py-2.5 rounded-lg border border-[var(--gem-border)] hover:bg-[var(--gem-table-row-hover)] text-xs uppercase font-bold"
                  >
                    Cancel
                  </button>
                  <button
                    onClick={handleSaveRevision}
                    className="bg-amber-600 hover:bg-amber-700 text-white px-5 py-2.5 rounded-lg text-xs uppercase font-black"
                  >
                    Confirm Revision
                  </button>
                </div>

              </div>
            </div>
          )}

          {/* ========= DELETE LISTING: REASON MODAL =========
              Asks why before handleDeleteListing runs - the reason lands
              directly on the reverted-to-Uncompleted row's own Comment field
              (see handleDeleteListing's reason param), so whoever picks the
              row back up sees straight away why the last attempt was
              cancelled. */}
          {deleteReasonTarget && (
            <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm">
              <div className="bg-[var(--gem-card)] border border-[var(--gem-border)] rounded-2xl w-full max-w-md overflow-hidden shadow-2xl animate-in fade-in zoom-in-95 gem-sync-card">

                <div className="p-6 border-b border-[var(--gem-border)] bg-[var(--gem-table-header)]">
                  <h3 className="font-black text-sm text-[var(--gem-text-primary)] uppercase tracking-wider flex items-center gap-2">
                    <FiTrash2 className="text-red-500" /> Reason for Delete
                  </h3>
                  <p className="text-xs text-[var(--gem-text-secondary)] mt-1">
                    {deleteReasonTarget.itemName} - this row goes back to Uncompleted with your reason as its Comment.
                  </p>
                </div>

                <div className="p-6">
                  <label className="text-[10px] font-black text-[var(--gem-text-secondary)] uppercase tracking-widest block mb-2">Reason</label>
                  <textarea
                    rows={3}
                    autoFocus
                    className="w-full p-3 bg-[var(--gem-table-header)] border border-[var(--gem-border)] rounded-xl text-sm text-[var(--gem-text-primary)] focus:outline-none"
                    value={deleteReasonText}
                    onChange={(e) => setDeleteReasonText(e.target.value)}
                    placeholder="e.g. GeM rejected the rate, needs to be redone with the correct rate..."
                  />
                </div>

                <div className="p-6 border-t border-[var(--gem-border)] bg-[var(--gem-table-header)]/20 flex justify-end gap-3">
                  <button
                    onClick={() => { setDeleteReasonTarget(null); setDeleteReasonText(""); }}
                    className="px-5 py-2.5 rounded-lg border border-[var(--gem-border)] hover:bg-[var(--gem-table-row-hover)] text-xs uppercase font-bold"
                  >
                    Cancel
                  </button>
                  <button
                    onClick={() => {
                      handleDeleteListing(deleteReasonTarget.id, deleteReasonText);
                      setDeleteReasonTarget(null);
                      setDeleteReasonText("");
                    }}
                    className="bg-red-600 hover:bg-red-700 text-white px-5 py-2.5 rounded-lg text-xs uppercase font-black"
                  >
                    Delete
                  </button>
                </div>

              </div>
            </div>
          )}

          {/* =================== CLEAN DUPLICATES PREVIEW MODAL ===================
              Shows exactly which listings would be removed - and which listing each
              is a duplicate of - before anything is actually deleted. Confirming
              deletes ONLY these specific ids (see handleConfirmDeleteDuplicates). */}
          {showDuplicatesPreview && (
            <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm">
              <div className="bg-[var(--gem-card)] border border-[var(--gem-border)] rounded-2xl w-full max-w-3xl max-h-[85vh] flex flex-col overflow-hidden shadow-2xl animate-in fade-in zoom-in-95 gem-sync-card">

                <div className="p-6 border-b border-[var(--gem-border)] bg-[var(--gem-table-header)] shrink-0">
                  <h3 className="font-black text-sm text-[var(--gem-text-primary)] uppercase tracking-wider flex items-center gap-2">
                    <FiTrash2 className="text-amber-500" /> Clean Duplicates - Review
                  </h3>
                  <p className="text-xs text-[var(--gem-text-secondary)] mt-1">
                    {duplicatesPreview.length === 0
                      ? "No duplicate listings found (same Item + Firm + GeM Link)."
                      : `${duplicatesPreview.length} listing(s) below would be removed - nothing is deleted until you confirm.`}
                  </p>
                </div>

                <div className="flex-1 overflow-auto">
                  {duplicatesPreview.length > 0 && (
                    <table className="w-full text-left text-xs border-collapse">
                      <thead className="sticky top-0 bg-[var(--gem-table-header)]">
                        <tr className="text-[var(--gem-text-secondary)] font-bold uppercase tracking-wider border-b border-[var(--gem-border)]">
                          <th className="py-2.5 px-4">Item</th>
                          <th className="py-2.5 px-4">Firm</th>
                          <th className="py-2.5 px-4">GeM Link</th>
                          <th className="py-2.5 px-4 text-center">Rate</th>
                          <th className="py-2.5 px-4">Date</th>
                          <th className="py-2.5 px-4">Kept Instead</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--gem-border)]/40">
                        {duplicatesPreview.map(dup => {
                          const keptListing = listings.find(l => l.id === dup.keptId);
                          return (
                            <tr key={dup.id}>
                              <td className="py-2.5 px-4 font-bold text-[var(--gem-text-primary)]">{dup.itemName}</td>
                              <td className="py-2.5 px-4 text-[var(--gem-text-secondary)]">{dup.firmCode}</td>
                              <td className="py-2.5 px-4 text-[var(--gem-text-secondary)] truncate max-w-[160px]" title={dup.gemLink}>{dup.gemLink || "—"}</td>
                              <td className="py-2.5 px-4 text-center font-mono">₹{dup.rate}</td>
                              <td className="py-2.5 px-4 text-[var(--gem-text-secondary)]">{dup.date ? formatDMY(dup.date) : "—"}</td>
                              <td className="py-2.5 px-4 text-emerald-700">
                                {keptListing ? `${keptListing.firmCode} · ₹${keptListing.rate} (${keptListing.date ? formatDMY(keptListing.date) : "—"})` : dup.keptId}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  )}
                </div>

                <div className="p-6 border-t border-[var(--gem-border)] bg-[var(--gem-table-header)]/20 flex justify-end gap-3 shrink-0">
                  <button
                    onClick={() => { setShowDuplicatesPreview(false); setDuplicatesPreview([]); }}
                    className="px-5 py-2.5 rounded-lg border border-[var(--gem-border)] hover:bg-[var(--gem-table-row-hover)] text-xs uppercase font-bold"
                  >
                    Cancel
                  </button>
                  {duplicatesPreview.length > 0 && (
                    <button
                      onClick={handleConfirmDeleteDuplicates}
                      disabled={deletingDuplicates}
                      className="bg-red-600 hover:bg-red-700 text-white px-5 py-2.5 rounded-lg text-xs uppercase font-black disabled:opacity-50"
                    >
                      {deletingDuplicates ? "Deleting..." : `Confirm & Delete ${duplicatesPreview.length}`}
                    </button>
                  )}
                </div>

              </div>
            </div>
          )}

          {/* ========= NEW UPLOAD LINK: RATE / STOCK REVISE MODAL =========
              Deliberately not the Revision dialog above - that one edits a
              FirmItemListing and logs a negotiation history entry. A New
              Upload Link row isn't a listing yet, so this just fills in the
              numbers "Push to Stock" will need. */}
          {newLinkRevisionEntry && (
            <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm">
              <div className="bg-[var(--gem-card)] border border-[var(--gem-border)] rounded-2xl w-full max-w-md overflow-hidden shadow-2xl animate-in fade-in zoom-in-95 gem-sync-card">

                <div className="p-6 border-b border-[var(--gem-border)] bg-[var(--gem-table-header)]">
                  <h3 className="font-black text-sm text-[var(--gem-text-primary)] uppercase tracking-wider flex items-center gap-2">
                    <FiEdit className="text-amber-500" /> Revise Rate (New Upload Link)
                  </h3>
                  <p className="text-xs text-[var(--gem-text-secondary)] mt-1">
                    {newLinkRevisionEntry.firmCode} — {newLinkRevisionEntry.itemName}
                  </p>
                </div>

                <div className="p-6 space-y-4">
                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <label className="text-[10px] font-black text-[var(--gem-text-secondary)] uppercase tracking-widest block mb-2">Rate (₹)</label>
                      <input
                        type="number"
                        className="w-full p-3 bg-[var(--gem-table-header)] border border-[var(--gem-border)] rounded-xl text-sm text-[var(--gem-text-primary)] font-mono focus:outline-none focus:border-blue-500"
                        value={newLinkRateValue}
                        onChange={(e) => setNewLinkRateValue(e.target.value)}
                        placeholder="0.00"
                      />
                    </div>
                    <div>
                      <label className="text-[10px] font-black text-[var(--gem-text-secondary)] uppercase tracking-widest block mb-2">Min Qty</label>
                      <input
                        type="number"
                        className="w-full p-3 bg-[var(--gem-table-header)] border border-[var(--gem-border)] rounded-xl text-sm text-[var(--gem-text-primary)] font-mono focus:outline-none focus:border-blue-500"
                        value={newLinkMinQtyValue}
                        onChange={(e) => setNewLinkMinQtyValue(e.target.value)}
                        placeholder="1"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <label className="text-[10px] font-black text-[var(--gem-text-secondary)] uppercase tracking-widest block mb-2">GeM Product URL</label>
                      <input
                        type="text"
                        className="w-full p-3 bg-[var(--gem-table-header)] border border-[var(--gem-border)] rounded-xl text-sm text-[var(--gem-text-primary)] focus:outline-none focus:border-blue-500"
                        value={newLinkGemLinkValue}
                        onChange={(e) => setNewLinkGemLinkValue(e.target.value)}
                        placeholder="Link from the sheet..."
                      />
                    </div>
                    <div>
                      <label className="text-[10px] font-black text-[var(--gem-text-secondary)] uppercase tracking-widest block mb-2">Avail GeM Stock</label>
                      <input
                        type="number"
                        className="w-full p-3 bg-[var(--gem-table-header)] border border-[var(--gem-border)] rounded-xl text-sm text-[var(--gem-text-primary)] font-mono focus:outline-none focus:border-blue-500"
                        value={newLinkStockValue}
                        onChange={(e) => setNewLinkStockValue(e.target.value)}
                        placeholder="0"
                      />
                    </div>
                  </div>

                  <p className="text-[11px] text-[var(--gem-text-secondary)] leading-relaxed">
                    On <b>Push to Stock</b> these values go into this item's Master List / Stock Update entry.
                  </p>
                </div>

                <div className="p-6 border-t border-[var(--gem-border)] bg-[var(--gem-table-header)]/20 flex justify-end gap-3">
                  <button
                    onClick={() => setNewLinkRevisionEntry(null)}
                    className="px-5 py-2.5 rounded-lg border border-[var(--gem-border)] hover:bg-[var(--gem-table-row-hover)] text-xs uppercase font-bold"
                  >
                    Cancel
                  </button>
                  <button
                    onClick={handleSaveNewLinkRevision}
                    className="bg-amber-600 hover:bg-amber-700 text-white px-5 py-2.5 rounded-lg text-xs uppercase font-black"
                  >
                    Save Details
                  </button>
                </div>

              </div>
            </div>
          )}

        </div>
      </div>
      <AddItemModal
        isOpen={isAddItemModalOpen}
        onClose={() => {
          setIsAddItemModalOpen(false);
          fetch("/api/stock")
            .then((res) => res.json())
            .then((data) => setStockItems(Array.isArray(data) ? data : []))
            .catch((err) => console.error("Error refreshing stock", err));
        }}
      />
    </BlockGuard>
  );
}
