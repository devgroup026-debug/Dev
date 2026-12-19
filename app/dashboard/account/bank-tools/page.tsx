"use client";
import Link from "next/link";
import { FiArrowLeft, FiExternalLink } from "react-icons/fi";
import BlockGuard from "@/components/BlockGuard";

export default function BankToolsPage() {
  return (
    <BlockGuard permission="accountStatements">
      <div className="p-4 md:p-6 flex flex-col gap-3">
        <div className="flex items-end justify-between flex-wrap gap-2">
          <div>
            <Link href="/dashboard/account" className="flex items-center gap-2 text-slate-500 hover:text-blue-600 text-xs mb-2 transition-colors w-fit">
              <FiArrowLeft /> Back to Account
            </Link>
            <h1 className="text-xl font-black uppercase tracking-tight text-slate-900">Bank Tools</h1>
            <p className="text-slate-500 text-[10px] uppercase font-bold tracking-widest mt-0.5">DD Form / DD Cancel Form / Cheque Print</p>
          </div>
          <a
            href="/api/account/dd-tools"
            target="_blank"
            rel="noreferrer"
            className="flex items-center gap-1.5 bg-slate-900 hover:bg-slate-800 text-white rounded-xl py-2 px-3 text-[11px] font-black uppercase tracking-wide transition-colors"
          >
            <FiExternalLink size={13} /> Open in New Tab
          </a>
        </div>
        <iframe
          src="/api/account/dd-tools"
          title="Bank Tools"
          className="w-full h-[calc(100vh-150px)] min-h-[600px] border border-slate-200 rounded-2xl shadow-sm bg-white"
        />
      </div>
    </BlockGuard>
  );
}
