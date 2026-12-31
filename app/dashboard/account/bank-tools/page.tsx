"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { FiArrowLeft, FiExternalLink, FiFileText, FiXCircle, FiCreditCard } from "react-icons/fi";
import BlockGuard from "@/components/BlockGuard";

type Tool = "dd" | "cancel" | "cheque";
const TOOLS: { key: Tool; label: string; icon: React.ReactNode }[] = [
  { key: "dd", label: "DD Form", icon: <FiFileText size={14} /> },
  { key: "cancel", label: "DD Cancel Form", icon: <FiXCircle size={14} /> },
  { key: "cheque", label: "Cheque", icon: <FiCreditCard size={14} /> },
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
      <div className="p-4 md:p-6 flex flex-col gap-3">
        <Link href="/dashboard/account" className="flex items-center gap-2 text-slate-500 hover:text-blue-600 text-xs transition-colors w-fit">
          <FiArrowLeft /> Back to Account
        </Link>
        <div className="flex items-center flex-wrap gap-x-6 gap-y-3">
          <h1 className="text-xl font-black uppercase tracking-tight text-slate-900">Bank Tools</h1>
          <div className="flex flex-wrap gap-1 rounded-xl bg-slate-100 p-1">
            {TOOLS.map((t) => (
              <button
                key={t.key}
                type="button"
                onClick={() => pick(t.key)}
                aria-pressed={tab === t.key}
                className={`flex items-center gap-2 rounded-lg px-4 py-2 text-xs font-bold transition-colors cursor-pointer ${
                  tab === t.key ? "bg-white text-slate-900 shadow-sm" : "text-slate-500 hover:text-slate-900"
                }`}
              >
                {t.icon} {t.label}
              </button>
            ))}
          </div>
          <a
            href={`/api/account/dd-tools?t=${tab}`}
            target="_blank"
            rel="noreferrer"
            className="ml-auto flex items-center gap-1.5 text-xs font-bold text-slate-500 hover:text-blue-600 transition-colors"
          >
            <FiExternalLink size={13} /> Open in New Tab
          </a>
        </div>

        <div className="relative w-full h-[calc(100vh-200px)] min-h-[600px] border border-slate-200 rounded-2xl shadow-sm bg-[#f3f6f9] overflow-hidden">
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
