"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import DdBadge, { useDdBadges } from "@/components/DdBadge";
import Link from "next/link";
import * as XLSX from "xlsx";
import {
  FiAlertTriangle, FiArrowLeft, FiCheck, FiChevronDown, FiChevronRight, FiDownload, FiRefreshCw, FiSettings, FiSquare, FiStar, FiX,
} from "react-icons/fi";

// GeM Clarification & Rejection check - see lib/gemClar/service.ts.
// The GeM Bid Exporter extension (v1.18+) reads GeM for the firm that is logged
// in there; this page queues the check, shows the result and holds the settings.

interface Clar { no: string; at: string; type: string; text: string; status: string; repliedAt: string; reply: string }
interface Rep { at: string; text: string; status: string; respAt: string; resp: string }
interface Bid {
  _id: string; firmCode: string; gemId: string; bidNo: string; ra?: string; item?: string; qty?: any; dept?: string; ministry?: string;
  start?: string; end?: string; stage?: string; tech?: string; reason?: string; comment?: string; evalOn?: string; disq?: number; qual?: number;
  clar?: Clar[]; rep?: Rep | null; place?: string; institute?: string; omsAddress?: string; state?: string; org?: string; office?: string; buyer?: string;
  act?: string; kind?: string; due?: string; dueSure?: boolean; what?: string; came?: string;
  alertKeyNow?: string; doneKey?: string; doneBy?: string; taskId?: string; taskNo?: string; updatedAt?: string;
}
interface Firm { firmCode: string; firmName: string; on: boolean; compId: string; gemParty: string }
interface Job { _id: string; firmCode: string; firmName?: string; status: string; message?: string; progress?: number; requestedBy?: string; createdAt?: string; finishedAt?: string }
interface Data { me: { username: string; admin: boolean }; bids: Bid[]; firms: Firm[]; people: string[]; main: string; job: Job | null; users: string[] }

const istMs = (s?: string) => (s ? Date.parse(s.replace(" ", "T") + ":00+05:30") : NaN);
const fmt = (s?: string) => {
  if (!s) return "";
  const m = s.match(/(\d{4})-(\d\d)-(\d\d) (\d\d:\d\d)/);
  return m ? `${m[3]}-${m[2]}-${m[1]} ${m[4]}` : s;
};
const isDone = (b: Bid) => !!b.kind && !!b.doneKey && b.doneKey === b.alertKeyNow;
const needsReply = (b: Bid, now: number) => !!b.kind && !isDone(b) && !(istMs(b.due) < now);
const waitingBuyer = (b: Bid) => /waiting for the buyer/i.test(b.act || "");
const rejected = (b: Bid) => b.tech === "Disqualified" || (b.disq || 0) > 0;

function leftText(due: string | undefined, now: number) {
  const t = istMs(due);
  if (!t) return { text: "", cls: "" };
  const left = t - now;
  if (left <= 0) return { text: "Time over", cls: "text-slate-400" };
  const h = Math.floor(left / 3600e3), m = Math.floor((left % 3600e3) / 60e3);
  const text = h >= 24 ? `${Math.floor(h / 24)}d ${h % 24}h left` : `${h}h ${m}m left`;
  return { text, cls: h < 6 ? "text-red-600" : h < 24 ? "text-amber-600" : "text-emerald-600" };
}

const TYPES = [
  { key: "reply", label: "Reply pending" },
  { key: "Clarification", label: "Clarification" },
  { key: "Rejection", label: "Rejection" },
  { key: "waiting", label: "Waiting for buyer" },
  { key: "disq", label: "Disqualified" },
  { key: "history", label: "Any clarification / rejection" },
  { key: "", label: "All bids" },
];

const lbl = "text-[8px] font-black uppercase text-slate-400 tracking-wider block mb-1";
const inp = "w-full bg-slate-50 border border-slate-200 rounded px-2.5 py-1.5 text-[11px] focus:outline-none focus:border-blue-500";

export default function ClarificationsPage() {
  const ddBadges = useDdBadges();
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState("");
  const [now, setNow] = useState(() => Date.now());
  const [firmToCheck, setFirmToCheck] = useState("");
  const [days, setDays] = useState(30);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [showSettings, setShowSettings] = useState(false);
  const [open, setOpen] = useState<Record<string, boolean>>({});

  const [bidQ, setBidQ] = useState("");
  const [placeQ, setPlaceQ] = useState("");
  const [firmQ, setFirmQ] = useState("");
  const [type, setType] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/gem-bids/clarifications", { cache: "no-store" });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "Could not load");
      setData(d);
      setError("");
    } catch (e: any) {
      setError(e.message);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60000);
    return () => clearInterval(t);
  }, []);

  const job = data?.job || null;
  const jobLive = !!job && (job.status === "pending" || job.status === "running");

  // Follow a running check; reload the table when it ends.
  useEffect(() => {
    if (!jobLive) return;
    const t = setInterval(async () => {
      const r = await fetch("/api/gem-bids/clarifications?job=1", { cache: "no-store" }).catch(() => null);
      const d = r && r.ok ? await r.json() : null;
      if (!d) return;
      if (d.job && (d.job.status === "pending" || d.job.status === "running")) setData((x) => (x ? { ...x, job: d.job } : x));
      else load();
    }, 3000);
    return () => clearInterval(t);
  }, [jobLive, load]);

  const onFirms = useMemo(() => (data?.firms || []).filter((f) => f.on), [data]);
  useEffect(() => {
    if (!firmToCheck && onFirms.length) setFirmToCheck(onFirms[0].firmCode);
  }, [onFirms, firmToCheck]);

  const firmName = useCallback((code: string) => data?.firms.find((f) => f.firmCode === code)?.firmName || code, [data]);

  const bids = useMemo(() => data?.bids || [], [data]);
  const counts = useMemo(() => {
    const reply = bids.filter((b) => needsReply(b, now));
    return {
      reply: reply.length,
      clar: reply.filter((b) => b.kind === "Clarification").length,
      rej: reply.filter((b) => b.kind === "Rejection").length,
      waiting: bids.filter(waitingBuyer).length,
      disq: bids.filter(rejected).length,
    };
  }, [bids, now]);
  const typeNow = type ?? (counts.reply ? "reply" : "history");

  const visible = useMemo(() => {
    const b = bidQ.trim().toLowerCase(), p = placeQ.trim().toLowerCase(), f = firmQ.trim().toLowerCase();
    return bids
      .filter((x) => {
        if (b && !`${x.bidNo} ${x.ra || ""}`.toLowerCase().includes(b)) return false;
        if (p && !`${x.institute || ""} ${x.place || ""} ${x.omsAddress || ""} ${x.dept || ""} ${x.org || ""} ${x.office || ""} ${x.buyer || ""}`.toLowerCase().includes(p)) return false;
        if (f && !`${x.firmCode} ${firmName(x.firmCode)}`.toLowerCase().includes(f)) return false;
        switch (typeNow) {
          case "reply": return needsReply(x, now);
          case "Clarification": case "Rejection": return x.kind === typeNow && needsReply(x, now);
          case "waiting": return waitingBuyer(x);
          case "disq": return rejected(x);
          case "history": return !!x.kind || (x.clar || []).length > 0 || !!x.rep || rejected(x);
          default: return true;
        }
      })
      .sort((a, c) => {
        const ar = needsReply(a, now) ? 0 : 1, cr = needsReply(c, now) ? 0 : 1;
        if (ar !== cr) return ar - cr;
        if (ar === 0) return (istMs(a.due) || Infinity) - (istMs(c.due) || Infinity);
        return String(c.end || "").localeCompare(String(a.end || ""));
      });
  }, [bids, bidQ, placeQ, firmQ, typeNow, now, firmName]);

  const post = async (body: any) => {
    const r = await fetch("/api/gem-bids/clarifications", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || "Failed");
    return d;
  };

  const startCheck = async () => {
    if (!firmToCheck) return;
    setBusy(true);
    setNotice("");
    try {
      const d = await post({ action: "check", firmCode: firmToCheck, days });
      setData((x) => (x ? { ...x, job: d.job } : x));
    } catch (e: any) {
      setNotice(e.message);
    } finally {
      setBusy(false);
    }
  };
  const stopCheck = async () => {
    await post({ action: "stop" }).catch(() => {});
    load();
  };
  const toggleDone = async (b: Bid) => {
    try {
      await post({ action: "done", id: b._id, done: !isDone(b) });
      load();
    } catch (e: any) {
      setNotice(e.message);
    }
  };
  const saveSettings = async (body: any) => {
    try {
      const d = await post({ action: "settings", ...body });
      setData((x) => (x ? { ...x, firms: d.firms, people: d.people, main: d.main } : x));
    } catch (e: any) {
      setNotice(e.message);
    }
  };

  const exportExcel = () => {
    if (!visible.length) return alert("No rows to export");
    const rows = visible.map((b, i) => {
      const pc = (b.clar || []).map((c) => `#${c.no} ${fmt(c.at)} [${c.status}] ${c.type ? c.type + ": " : ""}${c.text}${c.reply ? ` | Reply ${fmt(c.repliedAt)}: ${c.reply}` : ""}`).join("\n");
      return {
        Sr: i + 1,
        "Bid No": b.bidNo,
        "RA No": b.ra || "",
        Firm: b.firmCode,
        Item: b.item || "",
        Qty: b.qty ?? "",
        Place: b.institute || "",
        Department: b.dept || "",
        Organisation: b.org || "",
        Office: b.office || "",
        "Bid End": fmt(b.end),
        Stage: b.stage || "",
        Technical: b.tech || "",
        Type: b.kind || "",
        "Question / Reason": b.what || "",
        "Came On": fmt(b.came),
        "Reply By": fmt(b.due),
        "Time Left": leftText(b.due, now).text,
        Action: isDone(b) ? "Marked done" : b.act || "",
        "Rejection Reason": b.reason || "",
        "Rejection Comment": b.comment || "",
        "Evaluated On": fmt(b.evalOn),
        Clarifications: pc,
        Representation: b.rep ? `${fmt(b.rep.at)} [${b.rep.status}] ${b.rep.text}${b.rep.resp ? ` | Buyer: ${b.rep.resp}` : ""}` : "",
        Task: b.taskNo || "",
      };
    });
    const ws = XLSX.utils.json_to_sheet(rows);
    ws["!cols"] = [5, 22, 22, 8, 30, 6, 20, 24, 24, 24, 16, 20, 13, 13, 50, 16, 16, 12, 28, 30, 40, 16, 60, 50, 14].map((wch) => ({ wch }));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Clarifications");
    XLSX.writeFile(wb, `GeM_Clarifications_${new Date().toISOString().slice(0, 10)}.xlsx`);
  };

  if (error && !data) {
    return (
      <div className="p-4 md:p-8 bg-slate-50 min-h-screen">
        <div className="max-w-xl mx-auto mt-10 p-5 border border-red-200 rounded-2xl bg-red-50 text-center">
          <p className="text-red-600 font-bold text-sm">{error}</p>
          <Link href="/dashboard/gem-bids" className="inline-block text-xs bg-slate-900 text-white px-4 py-2 mt-4 rounded-lg">Back to GeM Bids</Link>
        </div>
      </div>
    );
  }
  if (!data) {
    return (
      <div className="flex justify-center items-center min-h-screen bg-slate-50">
        <div className="animate-spin rounded-full h-6 w-6 border-t-2 border-blue-500"></div>
      </div>
    );
  }

  const card = (label: string, n: number, cls: string, key: string) => (
    <button
      onClick={() => setType(key)}
      className={`text-left bg-white border rounded-2xl px-4 py-3 shadow-sm transition-all hover:shadow ${typeNow === key ? "ring-2 ring-blue-500 border-blue-300" : "border-slate-200"}`}
    >
      <div className={`text-2xl font-black ${cls}`}>{n}</div>
      <div className="text-[9px] font-black uppercase tracking-wider text-slate-500">{label}</div>
    </button>
  );

  return (
    <div className="p-4 md:p-8 bg-slate-50 min-h-screen">
      <div className="max-w-[1500px] mx-auto flex flex-col gap-4">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <Link href="/dashboard/gem-bids" className="flex items-center gap-2 text-slate-500 hover:text-blue-600 text-xs mb-2 transition-colors w-fit">
              <FiArrowLeft /> Back to GeM Bids
            </Link>
            <h1 className="text-2xl font-black uppercase tracking-tight text-slate-900 flex items-center gap-2">
              <FiAlertTriangle className="text-red-600" /> Clarification &amp; Rejection
            </h1>
            <p className="text-slate-500 text-[10px] uppercase font-bold tracking-widest mt-0.5">
              Read from GeM by the DEV OMS Helper extension (Bid Exporter) · one firm at a time
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button onClick={exportExcel} className="flex items-center gap-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl py-2.5 px-4 text-[11px] font-black uppercase tracking-wide">
              <FiDownload size={13} /> Export Excel
            </button>
            {data.me.admin && (
              <button onClick={() => setShowSettings((s) => !s)} className="flex items-center gap-1.5 bg-white border border-slate-200 hover:border-blue-400 text-slate-700 rounded-xl py-2.5 px-4 text-[11px] font-black uppercase tracking-wide">
                <FiSettings size={13} /> Settings
              </button>
            )}
          </div>
        </div>

        {notice && (
          <div className="flex items-center justify-between bg-amber-50 border border-amber-200 text-amber-800 rounded-xl px-3 py-2 text-[11px] font-bold">
            {notice}
            <button onClick={() => setNotice("")}><FiX /></button>
          </div>
        )}

        {showSettings && data.me.admin && <Settings data={data} onSave={saveSettings} />}

        {/* Check bar */}
        <div className="bg-white border border-slate-200 rounded-2xl shadow-sm p-4 flex flex-col gap-3">
          <div className="flex flex-wrap items-end gap-2.5">
            <div className="w-full sm:w-72">
              <label className={lbl}>Firm to check</label>
              <select value={firmToCheck} onChange={(e) => setFirmToCheck(e.target.value)} className={inp} disabled={jobLive}>
                {onFirms.length === 0 && <option value="">Turn a firm ON in Settings first</option>}
                {data.firms.map((f) => (
                  <option key={f.firmCode} value={f.firmCode} disabled={!f.on}>
                    {f.firmName} ({f.firmCode}){f.on ? "" : " - OFF"}
                  </option>
                ))}
              </select>
            </div>
            <div className="w-full sm:w-48">
              <label className={lbl}>Bids that ended in</label>
              <select value={days} onChange={(e) => setDays(Number(e.target.value))} className={inp} disabled={jobLive}>
                <option value={30}>Last 30 days (fast)</option>
                <option value={90}>Last 90 days</option>
                <option value={180}>Last 180 days (slow)</option>
              </select>
            </div>
            {jobLive ? (
              <button onClick={stopCheck} className="flex items-center gap-1.5 bg-red-600 hover:bg-red-700 text-white rounded-xl py-2 px-4 text-[11px] font-black uppercase tracking-wide">
                <FiSquare size={12} /> Stop
              </button>
            ) : (
              <button
                onClick={startCheck}
                disabled={busy || !firmToCheck}
                className="flex items-center gap-1.5 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white rounded-xl py-2 px-4 text-[11px] font-black uppercase tracking-wide"
              >
                <FiRefreshCw size={12} className={busy ? "animate-spin" : ""} /> Check Clarifications
              </button>
            )}
            <p className="text-[10px] text-slate-400 font-bold max-w-xl">
              Log in to GeM with this firm in the Chrome that has the DEV OMS Helper extension (or GeM Bid Exporter v1.20+). The extension picks the check up within a minute. It only reads GeM - it never replies or uploads. Older bids (up to 180 days, RA too) are also checked when they have a rejection or an open clarification.
            </p>
          </div>
          {onFirms.length === 0 && (
            <div className="flex flex-wrap items-center gap-2 bg-amber-50 border border-amber-200 text-amber-800 rounded-xl px-3 py-2 text-[11px] font-bold">
              No firm is turned ON for this check yet. Open Settings → Firms and turn ON the firms you want to check.
              {data.me.admin ? (
                <button onClick={() => setShowSettings(true)} className="flex items-center gap-1 bg-amber-600 hover:bg-amber-700 text-white rounded-lg px-3 py-1 text-[10px] font-black uppercase">
                  <FiSettings size={11} /> Open Settings
                </button>
              ) : (
                <span>Ask an admin to do this.</span>
              )}
            </div>
          )}
          {job && (
            <div className="flex flex-col gap-1.5">
              <div className="flex flex-wrap items-center gap-2 text-[11px] font-bold">
                <span
                  className={`px-2 py-0.5 rounded-full border text-[9px] font-black uppercase ${
                    jobLive ? "bg-blue-50 text-blue-700 border-blue-200" : job.status === "done" ? "bg-emerald-50 text-emerald-700 border-emerald-200" : "bg-red-50 text-red-700 border-red-200"
                  }`}
                >
                  {job.status === "pending" ? "Waiting" : job.status === "running" ? "Running" : job.status === "done" ? "Done" : "Failed"}
                </span>
                <span className="text-slate-500">{job.firmName || job.firmCode}:</span>
                <span className="text-slate-700">{job.message}</span>
                <span className="text-slate-400 font-normal">
                  · by {job.requestedBy} · {new Date(job.finishedAt || job.createdAt || Date.now()).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })}
                </span>
              </div>
              {jobLive && (
                <div className="h-1.5 bg-slate-100 rounded-full overflow-hidden">
                  <div className="h-full bg-blue-500 transition-all" style={{ width: `${Math.round((job.progress || 0) * 100)}%` }} />
                </div>
              )}
            </div>
          )}
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
          {card("Reply pending", counts.reply, "text-red-600", "reply")}
          {card("Clarification", counts.clar, "text-amber-600", "Clarification")}
          {card("Rejection", counts.rej, "text-red-700", "Rejection")}
          {card("Waiting for buyer", counts.waiting, "text-blue-600", "waiting")}
          {card("Disqualified", counts.disq, "text-slate-700", "disq")}
        </div>

        <div className="bg-white border border-slate-200 rounded-2xl shadow-sm overflow-hidden">
          <div className="p-3 border-b border-slate-100 grid grid-cols-1 sm:grid-cols-4 gap-2.5">
            <div>
              <label className={lbl}>Bid No</label>
              <input value={bidQ} onChange={(e) => setBidQ(e.target.value)} placeholder="Search Bid No..." className={inp} />
            </div>
            <div>
              <label className={lbl}>Place</label>
              <input value={placeQ} onChange={(e) => setPlaceQ(e.target.value)} placeholder="Search Place..." className={inp} />
            </div>
            <div>
              <label className={lbl}>Firm</label>
              <input value={firmQ} onChange={(e) => setFirmQ(e.target.value)} placeholder="Search Firm..." className={inp} />
            </div>
            <div>
              <label className={lbl}>Type</label>
              <select value={typeNow} onChange={(e) => setType(e.target.value)} className={inp}>
                {TYPES.map((t) => (
                  <option key={t.key} value={t.key}>{t.label}</option>
                ))}
              </select>
            </div>
            <div className="sm:col-span-4 text-[10px] font-black uppercase text-slate-500">
              Showing {visible.length} of {bids.length} bids · Export Excel downloads only these rows
            </div>
          </div>

          {visible.length === 0 ? (
            <div className="text-center py-14 text-slate-400 text-xs font-bold uppercase tracking-widest">
              {bids.length ? "Nothing here" : "No check has been run yet. Choose a firm and press Check Clarifications."}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-[11px]">
                <thead>
                  <tr className="text-left text-[9px] font-black uppercase tracking-wider text-slate-400 border-b border-slate-100">
                    <th className="py-2 px-2 w-6"></th>
                    <th className="py-2 px-2">Firm</th>
                    <th className="py-2 px-2">Bid No</th>
                    <th className="py-2 px-2">Place / Buyer</th>
                    <th className="py-2 px-2">Item</th>
                    <th className="py-2 px-2">Stage</th>
                    <th className="py-2 px-2">Type</th>
                    <th className="py-2 px-2 min-w-[260px]">Question / Reason</th>
                    <th className="py-2 px-2">Reply By</th>
                    <th className="py-2 px-2">Status</th>
                    <th className="py-2 px-2"></th>
                  </tr>
                </thead>
                <tbody>
                  {visible.map((b) => {
                    const left = leftText(b.due, now);
                    const pending = needsReply(b, now);
                    const hasMore = (b.clar || []).length > 0 || !!b.rep || !!b.reason || !!b.comment;
                    return [
                      <tr key={b._id} className={`border-b border-slate-50 align-top ${pending ? "bg-red-50/40" : ""}`}>
                        <td className="py-2 px-2">
                          {hasMore && (
                            <button onClick={() => setOpen((o) => ({ ...o, [b._id]: !o[b._id] }))} className="text-slate-400 hover:text-blue-600">
                              {open[b._id] ? <FiChevronDown /> : <FiChevronRight />}
                            </button>
                          )}
                        </td>
                        <td className="py-2 px-2">
                          <span
                            title={firmName(b.firmCode)}
                            className="inline-block px-2 py-1 rounded-lg bg-indigo-600 text-white text-[10px] font-black uppercase tracking-wide whitespace-nowrap"
                          >
                            {b.firmCode}
                          </span>
                          <div className="text-[9px] text-slate-400 font-bold mt-0.5 max-w-[90px] truncate">{firmName(b.firmCode)}</div>
                        </td>
                        <td className="py-2 px-2 whitespace-nowrap">
                          <div className="font-black text-slate-800">{b.bidNo}</div>
                          {b.ra && <div className="text-[9px] text-slate-400">RA {b.ra}</div>}
                          {b.end && <div className="text-[9px] text-slate-400">Ended {fmt(b.end)}</div>}
                          <DdBadge map={ddBadges} bidNo={b.bidNo} firmCode={b.firmCode} />
                        </td>
                        <td className="py-2 px-2 max-w-[220px]">
                          <div className="text-slate-700 font-bold line-clamp-2" title={b.omsAddress || b.institute}>
                            {b.institute || "—"}
                          </div>
                          <div className="text-[9px] text-slate-400 truncate" title={[b.org, b.office, b.dept].filter(Boolean).join(" · ")}>
                            {b.office || b.org || b.dept}
                          </div>
                        </td>
                        <td className="py-2 px-2 max-w-[200px]">
                          <div className="truncate text-slate-600" title={b.item}>{b.item}</div>
                          {b.qty ? <div className="text-[9px] text-slate-400">Qty {b.qty}</div> : null}
                        </td>
                        <td className="py-2 px-2 whitespace-nowrap">
                          <div className="text-slate-600">{b.stage}</div>
                          {b.tech && (
                            <div className={`text-[9px] font-black uppercase ${b.tech === "Disqualified" || b.disq ? "text-red-600" : b.tech === "Qualified" ? "text-emerald-600" : "text-slate-400"}`}>
                              {b.tech}{b.disq ? ` (${b.disq} disq.)` : ""}
                            </div>
                          )}
                        </td>
                        <td className="py-2 px-2">
                          {b.kind ? (
                            <span className={`px-2 py-0.5 rounded-full border text-[9px] font-black uppercase whitespace-nowrap ${b.kind === "Rejection" ? "bg-red-50 text-red-700 border-red-200" : "bg-amber-50 text-amber-700 border-amber-200"}`}>
                              {b.kind}
                            </span>
                          ) : rejected(b) ? (
                            <span className="px-2 py-0.5 rounded-full border text-[9px] font-black uppercase bg-slate-50 text-slate-600 border-slate-200">Rejected</span>
                          ) : (b.clar || []).length ? (
                            <span className="text-[9px] text-slate-400 font-bold">{(b.clar || []).length} clarification(s)</span>
                          ) : null}
                        </td>
                        <td className="py-2 px-2 text-slate-700">
                          {b.what || (rejected(b) ? b.comment || b.reason : "") || <span className="text-slate-300">—</span>}
                          {b.came && <div className="text-[9px] text-slate-400 mt-0.5">Came {fmt(b.came)}</div>}
                        </td>
                        <td className="py-2 px-2 whitespace-nowrap">
                          {b.due && (
                            <>
                              <div className="font-bold text-slate-700">{fmt(b.due)}{!b.dueSure && b.kind ? " *" : ""}</div>
                              {b.kind && <div className={`text-[10px] font-black ${left.cls}`}>{left.text}</div>}
                            </>
                          )}
                        </td>
                        <td className="py-2 px-2 max-w-[180px]">
                          <div className={`font-bold ${pending ? "text-red-700" : "text-slate-500"}`}>{isDone(b) ? `Marked done (${b.doneBy || ""})` : b.act || "—"}</div>
                          {b.taskNo && (
                            <Link href={`/dashboard/tasks?task=${b.taskId}`} className="text-[9px] font-black text-blue-600 hover:underline">
                              Task {b.taskNo}
                            </Link>
                          )}
                        </td>
                        <td className="py-2 px-2">
                          {b.kind && (
                            <button
                              onClick={() => toggleDone(b)}
                              title={isDone(b) ? "Mark as not done" : "Mark as done (replied on GeM) - stops the alerts"}
                              className={`flex items-center gap-1 rounded-lg border px-2 py-1 text-[9px] font-black uppercase whitespace-nowrap ${
                                isDone(b) ? "bg-emerald-50 text-emerald-700 border-emerald-200" : "bg-white text-slate-600 border-slate-200 hover:border-emerald-400"
                              }`}
                            >
                              <FiCheck size={11} /> {isDone(b) ? "Done" : "Mark done"}
                            </button>
                          )}
                        </td>
                      </tr>,
                      open[b._id] ? (
                        <tr key={b._id + "-more"} className="bg-slate-50 border-b border-slate-100">
                          <td></td>
                          <td colSpan={10} className="py-3 px-2">
                            <Details b={b} />
                          </td>
                        </tr>
                      ) : null,
                    ];
                  })}
                </tbody>
              </table>
              <p className="px-3 py-2 text-[9px] text-slate-400 font-bold">* Reply time is not shown by GeM; taken as 48 hours from when the request came.</p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function Details({ b }: { b: Bid }) {
  return (
    <div className="flex flex-col gap-3 text-[11px]">
      {(b.reason || b.comment) && (
        <div>
          <div className="text-[9px] font-black uppercase text-slate-400 mb-1">Rejection{b.evalOn ? ` · evaluated ${fmt(b.evalOn)}` : ""}</div>
          {b.reason && <div><span className="font-black text-slate-600">Reason:</span> {b.reason}</div>}
          {b.comment && <div><span className="font-black text-slate-600">Comment:</span> {b.comment}</div>}
        </div>
      )}
      {(b.clar || []).length > 0 && (
        <div>
          <div className="text-[9px] font-black uppercase text-slate-400 mb-1">Clarifications</div>
          <div className="flex flex-col gap-2">
            {(b.clar || []).map((c) => (
              <div key={c.no + c.at} className="bg-white border border-slate-200 rounded-lg p-2">
                <div className="flex flex-wrap gap-2 text-[9px] font-black uppercase text-slate-500">
                  <span>Request #{c.no}</span>
                  <span>{fmt(c.at)}</span>
                  {c.type && <span>{c.type}</span>}
                  <span className={/pending|open|await/i.test(c.status) ? "text-red-600" : "text-emerald-600"}>{c.status}</span>
                </div>
                <div className="text-slate-700 mt-1">{c.text}</div>
                {c.reply && (
                  <div className="mt-1 text-slate-500">
                    <span className="font-black">Our reply {fmt(c.repliedAt)}:</span> {c.reply}
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
      {b.rep && (
        <div>
          <div className="text-[9px] font-black uppercase text-slate-400 mb-1">Representation</div>
          <div className="bg-white border border-slate-200 rounded-lg p-2">
            <div className="text-[9px] font-black uppercase text-slate-500">{fmt(b.rep.at)} · {b.rep.status}</div>
            <div className="text-slate-700 mt-1">{b.rep.text}</div>
            {b.rep.resp && (
              <div className="mt-1 text-slate-500">
                <span className="font-black">Buyer {fmt(b.rep.respAt)}:</span> {b.rep.resp}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function Settings({ data, onSave }: { data: Data; onSave: (body: any) => Promise<void> }) {
  const [add, setAdd] = useState("");
  const others = data.users.filter((u) => !data.people.includes(u));
  return (
    <div className="bg-white border border-blue-200 rounded-2xl shadow-sm p-4 grid grid-cols-1 lg:grid-cols-2 gap-5">
      <div>
        <h3 className="text-[11px] font-black uppercase text-slate-700 mb-1">Firms</h3>
        <p className="text-[10px] text-slate-400 font-bold mb-2">The check runs only for firms that are ON. The GeM seller is remembered on a firm&apos;s first check, so a wrong GeM login is stopped later.</p>
        <div className="flex flex-col divide-y divide-slate-100 border border-slate-100 rounded-xl">
          {data.firms.map((f) => (
            <div key={f.firmCode} className="flex items-center gap-3 px-3 py-2">
              <button
                onClick={() => onSave({ firms: [{ firmCode: f.firmCode, on: !f.on }] })}
                className={`w-16 rounded-full py-1 text-[9px] font-black uppercase border ${f.on ? "bg-emerald-600 text-white border-emerald-600" : "bg-white text-slate-400 border-slate-200"}`}
              >
                {f.on ? "ON" : "OFF"}
              </button>
              <div className="flex-1 min-w-0">
                <div className="text-[11px] font-black text-slate-700">{f.firmName} <span className="text-slate-400">({f.firmCode})</span></div>
                <div className="text-[9px] text-slate-400 font-bold truncate">{f.compId ? `GeM seller: ${f.gemParty || f.compId}` : "GeM seller: set on the first check"}</div>
              </div>
              {f.compId && (
                <button onClick={() => onSave({ firms: [{ firmCode: f.firmCode, resetGem: true }] })} className="text-[9px] font-black uppercase text-slate-400 hover:text-red-600" title="Forget the GeM seller of this firm">
                  Reset
                </button>
              )}
            </div>
          ))}
        </div>
      </div>
      <div>
        <h3 className="text-[11px] font-black uppercase text-slate-700 mb-1">People</h3>
        <p className="text-[10px] text-slate-400 font-bold mb-2">
          These people see this page and get the alerts. A new clarification / rejection makes one urgent task: assigned to the main person (★), the others are watchers.
        </p>
        <div className="flex flex-wrap gap-2 mb-3">
          {data.people.length === 0 && <span className="text-[10px] text-slate-400 font-bold">Nobody added yet (tasks then go to whoever pressed Check).</span>}
          {data.people.map((p) => (
            <span key={p} className={`flex items-center gap-1.5 rounded-full border pl-2 pr-1 py-1 text-[11px] font-black ${p === data.main ? "bg-amber-50 border-amber-300 text-amber-800" : "bg-slate-50 border-slate-200 text-slate-700"}`}>
              <button onClick={() => onSave({ main: p })} title="Make main person (task is assigned to them)">
                <FiStar size={11} className={p === data.main ? "fill-amber-400 text-amber-500" : "text-slate-300"} />
              </button>
              {p}
              <button onClick={() => onSave({ people: data.people.filter((x) => x !== p) })} className="text-slate-400 hover:text-red-600" title="Remove">
                <FiX size={12} />
              </button>
            </span>
          ))}
        </div>
        <div className="flex gap-2">
          <select value={add} onChange={(e) => setAdd(e.target.value)} className={inp}>
            <option value="">Add a team member…</option>
            {others.map((u) => (
              <option key={u} value={u}>{u}</option>
            ))}
          </select>
          <button
            disabled={!add}
            onClick={async () => {
              await onSave({ people: [...data.people, add] });
              setAdd("");
            }}
            className="bg-blue-600 disabled:opacity-40 text-white rounded px-3 text-[10px] font-black uppercase"
          >
            Add
          </button>
        </div>
      </div>
    </div>
  );
}
