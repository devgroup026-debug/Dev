"use client";
import { useState, useEffect, useCallback, useRef } from "react";
import Link from "next/link";
import { FiArrowLeft, FiTruck, FiCornerUpLeft, FiX, FiFilter, FiEdit3, FiUpload, FiSave, FiLoader, FiCheckCircle, FiDownload, FiFileText, FiChevronDown } from "react-icons/fi";
import BlockGuard from "@/components/BlockGuard";
import { formatDate } from "@/lib/formatDate";
import * as XLSX from "xlsx";
import { RESULT_OPTIONS } from "@/lib/gemBids/bidSummaryOptions";

interface DDEntry {
  _id: string;
  ddNumber: string;
  ddDate: string;
  amount: number;
  payeeName: string;
  firmBankAccount: { _id: string; firmCode: string; bankName: string; accountNumber: string };
  seller?: { _id: string; instituteName: string } | null;
  tenderReference: string;
  purpose: string;
  issuanceCharge?: number;
  notes?: string;
  scannedDocumentUrl?: string;
  tenderStatus: string;
  bidResult?: string; // same Result as Bid Summary ("" = none)
  status: string;
  courierSentDate?: string;
  courierTrackingNumber?: string;
  refundCreditDate?: string | null;
}

interface FirmBankAccount {
  _id: string;
  firmCode: string;
  bankName: string;
  accountNumber: string;
}

interface Seller {
  _id: string;
  instituteName: string;
}

const STATUS_LABEL: Record<string, string> = {
  issued: "Issued",
  sent: "Sent",
  pending_return: "Pending Return",
  returned_cancelled: "Returned & Cancelled",
  refund_credited: "Refund Credited",
};
// Colour lives only in the status dot and the result text; buttons stay neutral.
const STATUS_DOT: Record<string, string> = {
  issued: "bg-slate-400",
  sent: "bg-blue-500",
  pending_return: "bg-amber-500",
  returned_cancelled: "bg-purple-500",
  refund_credited: "bg-emerald-500",
};
const RESULT_TEXT: Record<string, string> = {
  "Bid Awarded": "text-emerald-700",
  "Bid Lost": "text-red-600",
  Disqualified: "text-red-600",
  "Bid Cancelled": "text-slate-500",
};
const iconBtn = "p-1.5 rounded-lg text-slate-400 hover:text-slate-800 hover:bg-slate-100 transition-colors disabled:opacity-50";
const stepBtn =
  "w-[116px] inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white py-1.5 text-[11px] font-bold text-slate-700 hover:border-blue-500 hover:text-blue-700 transition-colors";

// The Result to show: Bid Summary's own (bidResult), else read from the old Tender Status.
const OLD_STATUS_RESULT: Record<string, string> = { won: "Bid Awarded", lost: "Bid Lost", cancelled: "Bid Cancelled", disqualified: "Disqualified" };
const resultOf = (e: { bidResult?: string; tenderStatus: string }) => e.bidResult || OLD_STATUS_RESULT[e.tenderStatus] || "";
const NO_RESULT = "__none";

const fmtMoney = (n: number) => (n || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmtDate = (d?: string) => (d ? formatDate(d) : "—");

type ModalKind = "sent" | "pending_return" | "returned_cancelled" | "entry" | null;

const emptyEntryForm = {
  ddNumber: "",
  ddDate: "",
  amount: "",
  payeeName: "",
  firmBankAccount: "",
  seller: "",
  tenderReference: "",
  purpose: "EMD",
  issuanceCharge: "",
  notes: "",
  scannedDocumentUrl: "",
  courierSentDate: "",
};

export default function DDLedgerPage() {
  const fileRef = useRef<HTMLInputElement>(null);
  const [entries, setEntries] = useState<DDEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [companies, setCompanies] = useState<any[]>([]);
  const [accounts, setAccounts] = useState<FirmBankAccount[]>([]);
  const [sellers, setSellers] = useState<Seller[]>([]);
  const [firmFilter, setFirmFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [tenderFilter, setTenderFilter] = useState("");

  const [modal, setModal] = useState<{ kind: ModalKind; entry: DDEntry | null }>({ kind: null, entry: null });
  const [modalForm, setModalForm] = useState<Record<string, string>>({});

  // Entry (create/edit) modal — separate state from the lightweight status
  // modals above since it carries its own upload/validation flow.
  const [entryForm, setEntryForm] = useState(emptyEntryForm);
  const [editingEntry, setEditingEntry] = useState<DDEntry | null>(null);
  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState("");
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [entryError, setEntryError] = useState("");

  // quiet = refresh without swapping the table for the spinner.
  const load = useCallback((quiet?: boolean) => {
    if (quiet !== true) setLoading(true);
    const params = new URLSearchParams();
    if (statusFilter) params.set("status", statusFilter);
    fetch(`/api/dd-entries?${params.toString()}`)
      .then((r) => r.json())
      .then((d) => setEntries(Array.isArray(d) ? d : []))
      .finally(() => setLoading(false));
  }, [statusFilter]);

  // Same filters as Bid Summary: Bid No, Place, Firm (typed search) + Result.
  const [tenderRefSearch, setTenderRefSearch] = useState("");
  const [placeSearch, setPlaceSearch] = useState("");
  const tenderQ = tenderRefSearch.trim().toLowerCase();
  const placeQ = placeSearch.trim().toLowerCase();
  const firmQ = firmFilter.trim().toLowerCase();
  const firmNameOf = (code?: string) => companies.find((c) => c.firmCode === code)?.firmName || "";
  const visibleEntries = entries.filter(
    (e) =>
      (!tenderQ || (e.tenderReference || "").toLowerCase().includes(tenderQ)) &&
      (!placeQ || (e.seller?.instituteName || "").toLowerCase().includes(placeQ)) &&
      (!firmQ ||
        (e.firmBankAccount?.firmCode || "").toLowerCase().includes(firmQ) ||
        firmNameOf(e.firmBankAccount?.firmCode).toLowerCase().includes(firmQ)) &&
      (!tenderFilter || (tenderFilter === NO_RESULT ? !resultOf(e) : resultOf(e) === tenderFilter))
  );
  const anyFilter = !!(tenderQ || placeQ || firmQ || tenderFilter || statusFilter);
  const clearFilters = () => {
    setTenderRefSearch("");
    setPlaceSearch("");
    setFirmFilter("");
    setTenderFilter("");
    setStatusFilter("");
  };

  useEffect(() => {
    load();
  }, [load]);

  // Excel report of the rows on screen (all filters + Tender Ref search applied).
  const exportExcel = () => {
    if (visibleEntries.length === 0) {
      alert("No DD entries to export");
      return;
    }
    const rows: Record<string, string | number>[] = visibleEntries.map((e, i) => ({
      "Sr": i + 1,
      "DD No": e.ddNumber,
      "DD Date": e.ddDate ? formatDate(e.ddDate) : "",
      "Firm": e.firmBankAccount?.firmCode || "",
      "Bank": e.firmBankAccount?.bankName || "",
      "Institute": e.seller?.instituteName || "",
      "Payee": e.payeeName || "",
      "Amount": Number(e.amount) || 0,
      "Purpose": e.purpose || "",
      "Issuance Charge": Number(e.issuanceCharge) || 0,
      "Tender Ref": e.tenderReference || "",
      "Tender Status": resultOf(e) || "—",
      "DD Status": STATUS_LABEL[e.status] || e.status || "",
      "Refund In Bank": e.status === "refund_credited" && e.refundCreditDate ? formatDate(e.refundCreditDate) : "",
      "Courier Sent": e.courierSentDate ? formatDate(e.courierSentDate) : "",
      "Tracking No": e.courierTrackingNumber || "",
      "Notes": e.notes || "",
    }));
    rows.push({
      "Sr": "",
      "DD No": "TOTAL",
      "Amount": visibleEntries.reduce((t, e) => t + (Number(e.amount) || 0), 0),
      "Issuance Charge": visibleEntries.reduce((t, e) => t + (Number(e.issuanceCharge) || 0), 0),
    });
    const ws = XLSX.utils.json_to_sheet(rows);
    ws["!cols"] = [5, 14, 12, 10, 18, 30, 30, 12, 14, 12, 30, 12, 18, 12, 16, 30].map((wch) => ({ wch }));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "DD Ledger");
    XLSX.writeFile(wb, `DD_Ledger_${new Date().toISOString().slice(0, 10)}.xlsx`);
  };
  useEffect(() => {
    fetch("/api/companies").then((r) => r.json()).then((d) => setCompanies(Array.isArray(d) ? d : [])).catch(() => {});
    fetch("/api/firm-bank-accounts").then((r) => r.json()).then((d) => setAccounts(Array.isArray(d) ? d : [])).catch(() => {});
    fetch("/api/sellers").then((r) => r.json()).then((d) => setSellers(Array.isArray(d) ? d : [])).catch(() => {});
  }, []);

  // Same Result list as Bid Summary; the API copies it to Bid Summary too.
  const updateBidResult = async (entry: DDEntry, bidResult: string) => {
    const r = await fetch(`/api/dd-entries/${entry._id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ bidResult }),
    });
    if (!r.ok) alert((await r.json().catch(() => ({}))).error || "Could not save the Tender Status");
    load(true);
  };

  const openModal = (kind: ModalKind, entry: DDEntry) => {
    setModal({ kind, entry });
    setModalForm(
      kind === "sent"
        ? { courierSentDate: new Date().toISOString().slice(0, 10), courierTrackingNumber: "" }
        : kind === "returned_cancelled"
        ? { returnedDate: new Date().toISOString().slice(0, 10), cancellationCharge: "" }
        : {}
    );
  };

  const submitModal = async () => {
    if (!modal.entry || !modal.kind) return;
    const body: Record<string, any> = { status: modal.kind };
    if (modal.kind === "sent") {
      if (!modalForm.courierSentDate) {
        alert("Courier Sent Date is required");
        return;
      }
      body.courierSentDate = modalForm.courierSentDate;
      body.courierTrackingNumber = modalForm.courierTrackingNumber;
    }
    if (modal.kind === "returned_cancelled") {
      body.returnedDate = modalForm.returnedDate;
      body.cancellationCharge = modalForm.cancellationCharge ? Number(modalForm.cancellationCharge) : 0;
    }
    const res = await fetch(`/api/dd-entries/${modal.entry._id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await res.json();
    if (!res.ok) {
      alert(data.error || "Update failed");
      return;
    }
    // Update the row in place right away (status badge + action buttons
    // switch immediately), then refresh the list quietly in the background.
    const id = modal.entry._id;
    setEntries((prev) => prev.map((x) => (x._id === id ? { ...x, status: data.status, courierSentDate: data.courierSentDate, courierTrackingNumber: data.courierTrackingNumber } : x)));
    setModal({ kind: null, entry: null });
    load(true);
  };

  const openCreateEntry = () => {
    setEditingEntry(null);
    setEntryForm(emptyEntryForm);
    setPreviewUrl(null);
    setScanError("");
    setEntryError("");
    setModal({ kind: "entry", entry: null });
  };

  const openEditEntry = (entry: DDEntry) => {
    setEditingEntry(entry);
    setEntryForm({
      ddNumber: entry.ddNumber || "",
      ddDate: entry.ddDate ? entry.ddDate.slice(0, 10) : "",
      amount: entry.amount != null ? String(entry.amount) : "",
      payeeName: entry.payeeName || "",
      firmBankAccount: entry.firmBankAccount?._id || "",
      seller: entry.seller?._id || "",
      tenderReference: entry.tenderReference || "",
      purpose: entry.purpose || "EMD",
      issuanceCharge: entry.issuanceCharge ? String(entry.issuanceCharge) : "",
      notes: entry.notes || "",
      scannedDocumentUrl: entry.scannedDocumentUrl || "",
      courierSentDate: entry.courierSentDate ? new Date(entry.courierSentDate).toLocaleDateString("en-CA") : "",
    });
    setPreviewUrl(null);
    setScanError("");
    setEntryError("");
    setModal({ kind: "entry", entry });
  };

  const closeEntryModal = () => {
    setModal({ kind: null, entry: null });
    setEditingEntry(null);
    setEntryForm(emptyEntryForm);
    setPreviewUrl(null);
  };

  // The R2 bucket is private - scannedDocumentUrl stored on the entry is just
  // the object key, not a viewable link, and the signed URL handed back at
  // upload time (previewUrl) isn't persisted. So viewing an already-saved
  // entry's PDF needs a fresh signed URL fetched on demand.
  const [openingDocId, setOpeningDocId] = useState<string | null>(null);
  const openDocument = async (id: string) => {
    setOpeningDocId(id);
    try {
      const res = await fetch(`/api/dd-entries/${id}/document-url`);
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "Failed to open document");
      window.open(data.url, "_blank", "noopener,noreferrer");
    } catch (err: any) {
      alert(err.message || "Failed to open document");
    } finally {
      setOpeningDocId(null);
    }
  };

  const handleScan = async (file: File) => {
    setScanning(true);
    setScanError("");
    try {
      const fd = new FormData();
      fd.append("file", file);
      const res = await fetch("/api/dd-entries/scan", { method: "POST", body: fd });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Upload failed");
      setEntryForm((f) => ({ ...f, scannedDocumentUrl: data.scannedDocumentUrl }));
      setPreviewUrl(data.previewUrl || null);
    } catch (err: any) {
      setScanError(err.message || "Upload failed");
    } finally {
      setScanning(false);
    }
  };

  const submitEntry = async () => {
    if (!entryForm.ddNumber || !entryForm.ddDate || !entryForm.amount || !entryForm.payeeName || !entryForm.firmBankAccount || !entryForm.tenderReference) {
      setEntryError("DD Number, DD Date, Amount, Payee Name, Firm Bank Account and Tender Reference are required.");
      return;
    }
    const sentAlready = !!editingEntry && editingEntry.status !== "issued";
    if (sentAlready && !entryForm.courierSentDate) {
      setEntryError("Courier Sent Date is required for a sent DD.");
      return;
    }
    setSubmitting(true);
    setEntryError("");
    try {
      let createdBy = "";
      try {
        const u = JSON.parse(localStorage.getItem("oms_user") || "{}");
        createdBy = u.username || "";
      } catch {}

      const { courierSentDate, ...formFields } = entryForm;
      const payload = {
        ...formFields,
        // Courier date is only editable once the DD has been sent.
        ...(sentAlready ? { courierSentDate } : {}),
        amount: Number(entryForm.amount),
        issuanceCharge: entryForm.issuanceCharge ? Number(entryForm.issuanceCharge) : 0,
        seller: entryForm.seller || null,
        createdBy,
      };

      const res = editingEntry
        ? await fetch(`/api/dd-entries/${editingEntry._id}`, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
          })
        : await fetch("/api/dd-entries", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
          });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to save");
      closeEntryModal();
      load();
    } catch (err: any) {
      setEntryError(err.message || "Failed to save");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <BlockGuard permission="accountStatements">
      <div className="p-4 md:p-8 bg-slate-50 min-h-screen">
        <div className="max-w-[1600px] mx-auto flex flex-col gap-6">
          <div className="flex items-center justify-between flex-wrap gap-3">
            <div>
              <Link href="/dashboard/account/dd-tracking" className="flex items-center gap-2 text-slate-500 hover:text-blue-600 text-xs mb-2 transition-colors w-fit">
                <FiArrowLeft /> Back to DD Tracking
              </Link>
              <h1 className="text-xl font-black uppercase tracking-tight text-slate-900">DD Ledger</h1>
              <p className="text-slate-500 text-[10px] uppercase font-bold tracking-widest mt-0.5">{tenderQ ? `${visibleEntries.length} of ${entries.length}` : entries.length} entries</p>
            </div>
            <div className="flex items-center gap-2">
              <button
                onClick={exportExcel}
                disabled={loading || visibleEntries.length === 0}
                title="Download the rows shown below as an Excel file"
                className="flex items-center gap-1.5 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white rounded-xl py-2.5 px-4 text-[11px] font-black uppercase tracking-wide transition-colors"
              >
                <FiFileText size={13} /> Export Excel
              </button>
              <button
                onClick={openCreateEntry}
                className="flex items-center gap-1.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl py-2.5 px-4 text-[11px] font-black uppercase tracking-wide transition-colors"
              >
                + New DD Entry
              </button>
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-2xl shadow-sm p-3 grid grid-cols-1 sm:grid-cols-5 gap-2.5">
            <div>
              <label className="text-[8px] font-black uppercase text-slate-400 tracking-wider block mb-1">Bid No</label>
              <input value={tenderRefSearch} onChange={(e) => setTenderRefSearch(e.target.value)} placeholder="Search Bid No..." className="w-full bg-slate-50 border border-slate-200 rounded px-2.5 py-1.5 text-[11px] focus:outline-none focus:border-blue-500" />
            </div>
            <div>
              <label className="text-[8px] font-black uppercase text-slate-400 tracking-wider block mb-1">Place</label>
              <input value={placeSearch} onChange={(e) => setPlaceSearch(e.target.value)} placeholder="Search Place..." className="w-full bg-slate-50 border border-slate-200 rounded px-2.5 py-1.5 text-[11px] focus:outline-none focus:border-blue-500" />
            </div>
            <div>
              <label className="text-[8px] font-black uppercase text-slate-400 tracking-wider block mb-1">Firm</label>
              <input value={firmFilter} onChange={(e) => setFirmFilter(e.target.value)} placeholder="Search Firm..." className="w-full bg-slate-50 border border-slate-200 rounded px-2.5 py-1.5 text-[11px] focus:outline-none focus:border-blue-500" />
            </div>
            <div>
              <label className="text-[8px] font-black uppercase text-slate-400 tracking-wider block mb-1">Result</label>
              <select value={tenderFilter} onChange={(e) => setTenderFilter(e.target.value)} className="w-full bg-slate-50 border border-slate-200 rounded px-2.5 py-1.5 text-[11px] focus:outline-none focus:border-blue-500">
                <option value="">All</option>
                <option value={NO_RESULT}>— (no result)</option>
                {RESULT_OPTIONS.map((s) => (
                  <option key={s} value={s}>{s}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="text-[8px] font-black uppercase text-slate-400 tracking-wider block mb-1">DD Status</label>
              <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} className="w-full bg-slate-50 border border-slate-200 rounded px-2.5 py-1.5 text-[11px] focus:outline-none focus:border-blue-500">
                <option value="">All</option>
                {Object.entries(STATUS_LABEL).map(([k, v]) => (
                  <option key={k} value={k}>{v}</option>
                ))}
              </select>
            </div>
            <div className="sm:col-span-5 flex items-center gap-3 text-[10px] font-black uppercase text-slate-500">
              <FiFilter className="text-slate-400" size={12} />
              Showing {visibleEntries.length} of {entries.length} DDs
              {anyFilter && (
                <button onClick={clearFilters} className="flex items-center gap-1 text-blue-600 hover:text-blue-800">
                  <FiX size={11} /> Clear filters
                </button>
              )}
              <span className="normal-case font-bold text-slate-400">Export Excel downloads only these rows.</span>
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-2xl shadow-sm overflow-hidden">
            {loading ? (
              <div className="flex justify-center py-10"><div className="animate-spin rounded-full h-5 w-5 border-t-2 border-blue-500"></div></div>
            ) : visibleEntries.length === 0 ? (
              <p className="text-xs text-slate-400 uppercase font-bold tracking-widest text-center py-10">No DD entries found</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs border-collapse">
                  <thead>
                    <tr className="bg-slate-50 text-slate-500 font-bold uppercase tracking-wider border-b border-slate-200">
                      <th className="py-2.5 px-2">DD No.</th>
                      <th className="py-2.5 px-2">Firm</th>
                      <th className="py-2.5 px-2">Institute</th>
                      <th className="py-2.5 px-2">Payee</th>
                      <th className="py-2.5 px-2 text-right">Amount</th>
                      <th className="py-2.5 px-2 whitespace-nowrap">DD Date /<br />Courier Sent</th>
                      <th className="py-2.5 px-2">Tender Ref</th>
                      <th className="py-2.5 px-2">Tender Status</th>
                      <th className="py-2.5 px-2">DD Status</th>
                      <th className="py-2.5 pl-2 pr-4 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {visibleEntries.map((e) => (
                      <tr key={e._id} className="hover:bg-blue-50/40 transition-colors">
                        <td className="py-2.5 px-2 font-black text-slate-800">{e.ddNumber}</td>
                        <td className="py-2.5 px-2 font-bold text-slate-700">{e.firmBankAccount?.firmCode || "—"}</td>
                        <td className="py-2.5 px-2 text-slate-600">
                          <div className="max-w-[150px] truncate cursor-default" title={e.seller?.instituteName || ""}>{e.seller?.instituteName || "—"}</div>
                        </td>
                        <td className="py-2.5 px-2 text-slate-600">
                          <div className="max-w-[150px] truncate cursor-default" title={e.payeeName}>{e.payeeName}</div>
                        </td>
                        <td className="py-2.5 px-2 text-right font-mono font-bold text-slate-800">₹{fmtMoney(e.amount)}</td>
                        <td className="py-2.5 px-2 whitespace-nowrap">
                          <div className="text-slate-600" title="DD Date">{fmtDate(e.ddDate)}</div>
                          <div className={`text-[10px] font-bold ${e.courierSentDate ? "text-blue-600" : "text-slate-300"}`} title="Courier Sent Date">
                            {e.courierSentDate ? `Sent: ${fmtDate(e.courierSentDate)}` : "Not sent"}
                          </div>
                        </td>
                        <td className="py-2.5 px-2 text-slate-600">
                          <div className="max-w-[150px] truncate cursor-default" title={e.tenderReference}>{e.tenderReference}</div>
                        </td>
                        <td className="py-2.5 px-2">
                          <div className="relative -ml-2 w-[156px]">
                            <select
                              value={resultOf(e)}
                              onChange={(ev) => updateBidResult(e, ev.target.value)}
                              title="Same as Bid Summary Result"
                              aria-label={`Tender status of DD ${e.ddNumber}`}
                              className={`w-full appearance-none cursor-pointer bg-transparent border border-transparent hover:border-slate-300 hover:bg-white focus:border-blue-500 focus:outline-none rounded-lg py-1.5 pl-2 pr-5 text-xs font-bold transition-colors ${RESULT_TEXT[resultOf(e)] || "text-slate-700"}`}
                            >
                              <option value="" className="text-slate-700">—</option>
                              {RESULT_OPTIONS.map((s) => (
                                <option key={s} value={s} className="text-slate-700">{s}</option>
                              ))}
                            </select>
                            <FiChevronDown size={12} className="pointer-events-none absolute right-1.5 top-1/2 -translate-y-1/2 text-slate-400" />
                          </div>
                        </td>
                        <td className="py-2.5 px-2 whitespace-nowrap">
                          <div className="flex items-center gap-2 font-bold text-slate-700">
                            <span className={`h-2 w-2 shrink-0 rounded-full ${STATUS_DOT[e.status] || "bg-slate-300"}`} />
                            {STATUS_LABEL[e.status] || e.status}
                          </div>
                          {e.status === "refund_credited" && e.refundCreditDate && (
                            <div className="pl-4 text-[10px] text-slate-500" title="Date the refund came in the bank">
                              In bank: {fmtDate(e.refundCreditDate)}
                            </div>
                          )}
                        </td>
                        <td className="py-2.5 pl-2 pr-4">
                          {/* Next step first, then PDF and Edit: each has a fixed place, so they line up in every row. */}
                          <div className="flex items-center justify-end gap-1 whitespace-nowrap">
                            {e.status === "sent" && (
                              <button
                                onClick={() => openModal("pending_return", e)}
                                title="Tender ended, DD still with the buyer"
                                className="px-2 py-1.5 rounded-lg text-[11px] font-bold text-slate-500 hover:text-slate-800 hover:bg-slate-100 transition-colors"
                              >
                                Pending
                              </button>
                            )}
                            {e.status === "issued" && (
                              <button onClick={() => openModal("sent", e)} className={stepBtn}>
                                <FiTruck size={12} /> Mark Sent
                              </button>
                            )}
                            {(e.status === "sent" || e.status === "pending_return") && (
                              <button onClick={() => openModal("returned_cancelled", e)} title="DD came back and was cancelled" className={stepBtn}>
                                <FiCornerUpLeft size={12} /> Returned
                              </button>
                            )}
                            {e.status === "returned_cancelled" && (
                              <Link href="/dashboard/account/dd-tracking/bank-match" title="Find this refund in the bank statement" className={stepBtn}>
                                Match Refund
                              </Link>
                            )}
                            <span className="ml-1 inline-flex w-7 justify-center">
                              {e.scannedDocumentUrl && (
                                <button onClick={() => openDocument(e._id)} disabled={openingDocId === e._id} title="Download DD PDF" aria-label="Download DD PDF" className={iconBtn}>
                                  {openingDocId === e._id ? <FiLoader className="animate-spin" size={14} /> : <FiDownload size={14} />}
                                </button>
                              )}
                            </span>
                            <button onClick={() => openEditEntry(e)} title="Edit DD entry" aria-label="Edit DD entry" className={iconBtn}>
                              <FiEdit3 size={14} />
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      </div>

      {(modal.kind === "sent" || modal.kind === "pending_return" || modal.kind === "returned_cancelled") && modal.entry && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center p-4" onClick={() => setModal({ kind: null, entry: null })}>
          <div className="bg-white rounded-2xl shadow-2xl p-5 w-full max-w-sm" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-xs font-black uppercase tracking-wider text-slate-900">
                {modal.kind === "sent" ? "Mark Courier Sent" : modal.kind === "returned_cancelled" ? "Mark Returned & Cancelled" : "Mark Pending Return"}
              </h3>
              <button onClick={() => setModal({ kind: null, entry: null })} className="text-slate-400 hover:text-slate-700"><FiX size={18} /></button>
            </div>
            <p className="text-[11px] text-slate-500 mb-3">DD #{modal.entry.ddNumber} — {modal.entry.payeeName}</p>

            {modal.kind === "sent" && (
              <div className="flex flex-col gap-3">
                <div>
                  <label className="text-[9px] font-black uppercase text-slate-400 tracking-wider block mb-1">Courier Sent Date</label>
                  <input type="date" value={modalForm.courierSentDate || ""} onChange={(e) => setModalForm({ ...modalForm, courierSentDate: e.target.value })} className={inputCls} />
                </div>
                <div>
                  <label className="text-[9px] font-black uppercase text-slate-400 tracking-wider block mb-1">Tracking Number</label>
                  <input value={modalForm.courierTrackingNumber || ""} onChange={(e) => setModalForm({ ...modalForm, courierTrackingNumber: e.target.value })} className={inputCls} />
                </div>
              </div>
            )}

            {modal.kind === "returned_cancelled" && (
              <div className="flex flex-col gap-3">
                <div>
                  <label className="text-[9px] font-black uppercase text-slate-400 tracking-wider block mb-1">Returned Date</label>
                  <input type="date" value={modalForm.returnedDate || ""} onChange={(e) => setModalForm({ ...modalForm, returnedDate: e.target.value })} className={inputCls} />
                </div>
                <div>
                  <label className="text-[9px] font-black uppercase text-slate-400 tracking-wider block mb-1">Cancellation Charge (bank fee)</label>
                  <input type="number" value={modalForm.cancellationCharge || ""} onChange={(e) => setModalForm({ ...modalForm, cancellationCharge: e.target.value })} className={inputCls} />
                </div>
              </div>
            )}

            {modal.kind === "pending_return" && (
              <p className="text-xs text-slate-500">Flags this DD as still with the buyer, tender ended but not yet physically returned.</p>
            )}

            <button onClick={submitModal} className="mt-4 w-full bg-slate-900 hover:bg-slate-800 text-white rounded-xl py-2.5 text-[11px] font-black uppercase tracking-wide transition-colors">
              Confirm
            </button>
          </div>
        </div>
      )}

      {modal.kind === "entry" && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center p-4" onClick={closeEntryModal}>
          <div className="bg-white rounded-2xl shadow-2xl p-5 w-full max-w-2xl max-h-[90vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-xs font-black uppercase tracking-wider text-slate-900">
                {editingEntry ? `Edit DD #${editingEntry.ddNumber}` : "New DD Entry"}
              </h3>
              <button onClick={closeEntryModal} className="text-slate-400 hover:text-slate-700"><FiX size={18} /></button>
            </div>

            <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 mb-4">
              <label className="text-[9px] font-black uppercase text-slate-400 tracking-wider block mb-2">Upload DD (PDF)</label>
              <div className="flex items-center gap-3 flex-wrap">
                <input
                  ref={fileRef}
                  type="file"
                  accept="application/pdf"
                  className="hidden"
                  onChange={(e) => e.target.files?.[0] && handleScan(e.target.files[0])}
                />
                <button
                  onClick={() => fileRef.current?.click()}
                  disabled={scanning}
                  className="flex items-center gap-1.5 bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white rounded-xl py-2.5 px-4 text-[11px] font-black uppercase tracking-wide transition-colors"
                >
                  {scanning ? <FiLoader className="animate-spin" size={14} /> : <FiUpload size={14} />}
                  {scanning ? "Uploading..." : "Upload DD Scan"}
                </button>
                {(previewUrl || entryForm.scannedDocumentUrl) && (
                  previewUrl ? (
                    <a href={previewUrl} target="_blank" rel="noreferrer" className="text-[11px] font-bold text-blue-600 hover:underline flex items-center gap-1">
                      <FiCheckCircle size={12} /> View uploaded PDF
                    </a>
                  ) : editingEntry ? (
                    <button
                      type="button"
                      onClick={() => openDocument(editingEntry._id)}
                      disabled={openingDocId === editingEntry._id}
                      className="text-[11px] font-bold text-blue-600 hover:underline flex items-center gap-1 disabled:opacity-50"
                    >
                      {openingDocId === editingEntry._id ? <FiLoader className="animate-spin" size={12} /> : <FiDownload size={12} />}
                      {openingDocId === editingEntry._id ? "Opening..." : "Download attached PDF"}
                    </button>
                  ) : (
                    <span className="text-[11px] font-bold text-emerald-600 flex items-center gap-1"><FiCheckCircle size={12} /> PDF attached</span>
                  )
                )}
              </div>
              {scanError && <p className="mt-2 text-[11px] font-bold text-red-600">{scanError}</p>}
            </div>

            {entryError && <p className="text-xs font-bold text-red-600 mb-3">{entryError}</p>}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <Field label="DD Number *">
                <input value={entryForm.ddNumber} onChange={(e) => setEntryForm({ ...entryForm, ddNumber: e.target.value })} className={inputCls} />
              </Field>
              <Field label="DD Date *">
                <input type="date" value={entryForm.ddDate} onChange={(e) => setEntryForm({ ...entryForm, ddDate: e.target.value })} className={inputCls} />
              </Field>
              <Field label="Amount *">
                <input type="number" value={entryForm.amount} onChange={(e) => setEntryForm({ ...entryForm, amount: e.target.value })} className={inputCls} />
              </Field>
              <Field label="Payee Name *">
                <input value={entryForm.payeeName} onChange={(e) => setEntryForm({ ...entryForm, payeeName: e.target.value })} className={inputCls} />
              </Field>
              <Field label="Institute (Seller)">
                <select value={entryForm.seller} onChange={(e) => setEntryForm({ ...entryForm, seller: e.target.value })} className={inputCls}>
                  <option value="">Select institute</option>
                  {sellers.map((s) => (
                    <option key={s._id} value={s._id}>{s.instituteName}</option>
                  ))}
                </select>
              </Field>
              <Field label="Firm Bank Account *">
                <select value={entryForm.firmBankAccount} onChange={(e) => setEntryForm({ ...entryForm, firmBankAccount: e.target.value })} className={inputCls}>
                  <option value="">Select firm bank account</option>
                  {accounts.map((a) => (
                    <option key={a._id} value={a._id}>{a.firmCode} — {a.bankName} ({a.accountNumber.slice(-4)})</option>
                  ))}
                </select>
                {accounts.length === 0 && (
                  <p className="mt-1.5 text-[10px] font-bold text-amber-700">
                    No firm bank accounts set up yet —{" "}
                    <Link href="/dashboard/account/dd-tracking/firm-bank-accounts" className="underline hover:text-amber-900">
                      add one here first
                    </Link>
                    .
                  </p>
                )}
              </Field>
              <Field label="Purpose">
                <select value={entryForm.purpose} onChange={(e) => setEntryForm({ ...entryForm, purpose: e.target.value })} className={inputCls}>
                  <option value="EMD">EMD</option>
                  <option value="Security Deposit">Security Deposit</option>
                  <option value="Other">Other</option>
                </select>
              </Field>
              <Field label="Tender Reference (Bid No.) *">
                <input value={entryForm.tenderReference} onChange={(e) => setEntryForm({ ...entryForm, tenderReference: e.target.value })} className={inputCls} />
              </Field>
              {editingEntry && editingEntry.status !== "issued" && (
                <Field label="Courier Sent Date *">
                  <input type="date" value={entryForm.courierSentDate} onChange={(e) => setEntryForm({ ...entryForm, courierSentDate: e.target.value })} className={inputCls} />
                </Field>
              )}
              <Field label="Issuance Charge (bank fee)">
                <input type="number" value={entryForm.issuanceCharge} onChange={(e) => setEntryForm({ ...entryForm, issuanceCharge: e.target.value })} className={inputCls} />
              </Field>
              <div className="sm:col-span-2">
                <Field label="Notes">
                  <textarea value={entryForm.notes} onChange={(e) => setEntryForm({ ...entryForm, notes: e.target.value })} className={`${inputCls} h-20`} />
                </Field>
              </div>
            </div>

            <button
              onClick={submitEntry}
              disabled={submitting}
              className="mt-5 flex items-center gap-1.5 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white rounded-xl py-2.5 px-5 text-[11px] font-black uppercase tracking-wide transition-colors"
            >
              <FiSave size={14} /> {submitting ? "Saving..." : editingEntry ? "Save Changes" : "Save DD Entry"}
            </button>
          </div>
        </div>
      )}
    </BlockGuard>
  );
}

const inputCls = "w-full bg-slate-50 border border-slate-200 rounded-xl py-2 px-3 text-xs font-bold text-slate-700 focus:outline-none focus:border-blue-500";

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <label className="text-[9px] font-black uppercase text-slate-400 tracking-wider block mb-1">{label}</label>
      {children}
    </div>
  );
}
