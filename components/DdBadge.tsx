"use client";
import { useEffect, useState } from "react";
import { bidKey } from "@/lib/gemBids/bidKey";
import { formatDate } from "@/lib/formatDate";

interface DdBadgeInfo {
  id: string;
  firmCode: string;
  ddNumber: string;
  amount: number;
  status: string;
  refundCreditDate?: string | null;
}
type DdBadgeMap = Record<string, DdBadgeInfo[]>;

const STATUS: Record<string, string> = {
  issued: "Issued",
  sent: "Sent",
  pending_return: "Pending Return",
  returned_cancelled: "Returned",
  refund_credited: "Refund Credited",
};

/** Bids that have a DD in DD Tracking, loaded once per page. */
export function useDdBadges(): DdBadgeMap {
  const [map, setMap] = useState<DdBadgeMap>({});
  useEffect(() => {
    let live = true;
    fetch("/api/gem-bids/dd-badges", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : {}))
      .then((d) => live && setMap((d || {}) as DdBadgeMap))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);
  return map;
}

/** One pill per DD made for this bid. Give firmCode to show only that firm's DDs. */
export default function DdBadge({ map, bidNo, firmCode }: { map: DdBadgeMap; bidNo: string; firmCode?: string }) {
  const firm = (firmCode || "").trim().toUpperCase();
  const list = (map[bidKey(bidNo)] || []).filter((d) => !firm || !d.firmCode || d.firmCode.trim().toUpperCase() === firm);
  if (!list.length) return null;
  return (
    <div className="font-sans">
      {list.map((d) => {
        const credited = d.status === "refund_credited";
        const status = STATUS[d.status] || d.status;
        return (
          <span
            key={d.id}
            title={`DD ${d.ddNumber} · ₹${(d.amount || 0).toLocaleString("en-IN")} · ${d.firmCode || "—"} · ${status}${
              credited && d.refundCreditDate ? ` on ${formatDate(d.refundCreditDate)}` : ""
            }`}
            className={`inline-block mt-0.5 mr-1 px-1.5 py-0.5 rounded-full border text-[8px] font-black uppercase whitespace-nowrap ${
              credited ? "bg-emerald-50 text-emerald-700 border-emerald-200" : "bg-blue-50 text-blue-700 border-blue-200"
            }`}
          >
            DD{firm || !d.firmCode ? "" : ` ${d.firmCode}`} · {status}
          </span>
        );
      })}
    </div>
  );
}
