"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { FiArrowLeft, FiExternalLink, FiFileText, FiXCircle, FiCreditCard } from "react-icons/fi";
import BlockGuard from "@/components/BlockGuard";

type Tool = "dd" | "cancel" | "cheque";
const TOOLS: { key: Tool; label: string; sub: string; icon: React.ReactNode }[] = [
  { key: "dd", label: "DD Form", sub: "Print on the yellow slip", icon: <FiFileText size={14} /> },
  { key: "cancel", label: "DD Cancel Form", sub: "A4 letter", icon: <FiXCircle size={14} /> },
  { key: "cheque", label: "Cheque", sub: "CTS 202 × 92 mm", icon: <FiCreditCard size={14} /> },
];
const KEY = "ddtools_tab"; // same key the old single-page tool used

export default function BankToolsPage() {
  const [tab, setTab] = useState<Tool>("dd");
  // Each tool loads only when first opened, then stays mounted so its form is kept.
  const [opened, setOpened] = useState<Tool[]>([]);

  useEffect(() => {
    let t: Tool = "dd";
    try {
      const saved = localStorage.getItem(KEY) as Tool | null;
      if (saved && TOOLS.some((x) => x.key === saved)) t = saved;
    } catch {}
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setTab(t);
    setOpened([t]);
  }, []);

  const pick = (t: Tool) => {
    setTab(t);
    setOpened((o) => (o.includes(t) ? o : [...o, t]));
    try { localStorage.setItem(KEY, t); } catch {}
  };

  return (
    <BlockGuard permission="accountStatements">
      <div className="p-4 md:p-6 flex flex-col gap-4">
        <div className="flex items-end justify-between flex-wrap gap-3">
          <div>
            <Link href="/dashboard/account" className="flex items-center gap-2 text-slate-500 hover:text-blue-600 text-xs mb-2 transition-colors w-fit">
              <FiArrowLeft /> Back to Account
            </Link>
            <h1 className="text-xl font-black uppercase tracking-tight text-slate-900">Bank Tools</h1>
            <p className="text-[#ff9933] text-[10px] uppercase font-black tracking-widest mt-0.5">DD Form · DD Cancel Form · Cheque Print</p>
          </div>
          <a
            href={`/api/account/dd-tools?t=${tab}`}
            target="_blank"
            rel="noreferrer"
            className="flex items-center gap-1.5 bg-slate-900 hover:bg-slate-800 text-white rounded-xl py-2 px-3 text-[11px] font-black uppercase tracking-wide transition-colors"
          >
            <FiExternalLink size={13} /> Open in New Tab
          </a>
        </div>

        <div className="flex flex-wrap gap-2">
          {TOOLS.map((t) => {
            const on = tab === t.key;
            return (
              <button
                key={t.key}
                type="button"
                onClick={() => pick(t.key)}
                className={`flex items-center gap-2.5 rounded-2xl border px-4 py-2.5 text-left transition-colors cursor-pointer ${
                  on ? "bg-[#0a2540] border-[#0a2540] text-white shadow-sm" : "bg-white border-slate-200 text-slate-700 hover:border-slate-300 hover:bg-slate-50"
                }`}
              >
                <span className={`flex items-center justify-center w-7 h-7 rounded-lg ${on ? "bg-white/15" : "bg-slate-100 text-slate-500"}`}>{t.icon}</span>
                <span>
                  <span className="block text-[11px] font-black uppercase tracking-wider">{t.label}</span>
                  <span className={`block text-[10px] font-bold ${on ? "text-[#ff9933]" : "text-slate-400"}`}>{t.sub}</span>
                </span>
              </button>
            );
          })}
        </div>

        <div className="relative w-full h-[calc(100vh-215px)] min-h-[600px] border border-slate-200 rounded-2xl shadow-sm bg-[#f3f6f9] overflow-hidden">
          {opened.map((t) => (
            <iframe
              key={t}
              src={`/api/account/dd-tools?t=${t}`}
              title={TOOLS.find((x) => x.key === t)?.label}
              className={`absolute inset-0 w-full h-full border-0 ${tab === t ? "block" : "hidden"}`}
            />
          ))}
        </div>
      </div>
    </BlockGuard>
  );
}
