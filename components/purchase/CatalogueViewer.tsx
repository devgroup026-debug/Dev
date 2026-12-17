"use client";
import { useEffect, useRef, useState } from "react";
import { FiX, FiZoomIn, FiZoomOut, FiChevronLeft, FiChevronRight, FiMaximize } from "react-icons/fi";

// Full-screen photo viewer with zoom (buttons, mouse wheel, double-click),
// drag to move a zoomed photo, and prev/next between a catalogue's photos.
export default function CatalogueViewer({
  urls,
  startIndex,
  onClose,
}: {
  urls: string[];
  startIndex: number;
  onClose: () => void;
}) {
  const [index, setIndex] = useState(startIndex);
  const [zoom, setZoom] = useState(1);
  const [pos, setPos] = useState({ x: 0, y: 0 });
  const drag = useRef<{ x: number; y: number; px: number; py: number } | null>(null);

  const reset = () => {
    setZoom(1);
    setPos({ x: 0, y: 0 });
  };
  const go = (d: number) => {
    setIndex((i) => (i + d + urls.length) % urls.length);
    reset();
  };
  const zoomBy = (f: number) =>
    setZoom((z) => {
      const next = Math.min(6, Math.max(1, Math.round(z * f * 100) / 100));
      if (next === 1) setPos({ x: 0, y: 0 });
      return next;
    });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      if (e.key === "ArrowRight" && urls.length > 1) go(1);
      if (e.key === "ArrowLeft" && urls.length > 1) go(-1);
      if (e.key === "+" || e.key === "=") zoomBy(1.4);
      if (e.key === "-") zoomBy(1 / 1.4);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [urls.length]);

  const btn = "bg-white/15 hover:bg-white/30 text-white p-2.5 rounded-full";

  return (
    <div className="fixed inset-0 z-[120] bg-black/90 flex flex-col select-none">
      <div className="flex items-center justify-between p-3 text-white">
        <span className="text-xs font-bold">
          {urls.length > 1 ? `${index + 1} / ${urls.length} · ` : ""}
          {Math.round(zoom * 100)}%
        </span>
        <div className="flex gap-2">
          <button className={btn} onClick={() => zoomBy(1 / 1.4)} title="Zoom out (-)">
            <FiZoomOut size={18} />
          </button>
          <button className={btn} onClick={() => zoomBy(1.4)} title="Zoom in (+)">
            <FiZoomIn size={18} />
          </button>
          <button className={btn} onClick={reset} title="Poori photo">
            <FiMaximize size={18} />
          </button>
          <button className={btn} onClick={onClose} title="Close (Esc)">
            <FiX size={18} />
          </button>
        </div>
      </div>

      <div
        className={`relative flex-1 overflow-hidden flex items-center justify-center ${zoom > 1 ? "cursor-grab active:cursor-grabbing" : "cursor-zoom-in"}`}
        onWheel={(e) => zoomBy(e.deltaY < 0 ? 1.15 : 1 / 1.15)}
        onDoubleClick={() => (zoom > 1 ? reset() : setZoom(2.5))}
        onPointerDown={(e) => {
          if (zoom <= 1) return;
          (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
          drag.current = { x: e.clientX, y: e.clientY, px: pos.x, py: pos.y };
        }}
        onPointerMove={(e) => {
          if (!drag.current) return;
          setPos({ x: drag.current.px + (e.clientX - drag.current.x), y: drag.current.py + (e.clientY - drag.current.y) });
        }}
        onPointerUp={() => (drag.current = null)}
        onPointerCancel={() => (drag.current = null)}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={urls[index]}
          alt=""
          draggable={false}
          className="max-w-full max-h-full object-contain transition-transform duration-75"
          style={{ transform: `translate(${pos.x}px, ${pos.y}px) scale(${zoom})` }}
        />
        {urls.length > 1 && (
          <>
            <button className={`${btn} absolute left-3 top-1/2 -translate-y-1/2`} onClick={() => go(-1)} title="Pichhli photo">
              <FiChevronLeft size={22} />
            </button>
            <button className={`${btn} absolute right-3 top-1/2 -translate-y-1/2`} onClick={() => go(1)} title="Agli photo">
              <FiChevronRight size={22} />
            </button>
          </>
        )}
      </div>
      <p className="text-center text-[10px] text-white/50 pb-2">
        Mouse wheel / + − to zoom · double-click for 2.5x · drag to pan after zooming
      </p>
    </div>
  );
}
