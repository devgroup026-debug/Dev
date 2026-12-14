"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { FiChevronDown, FiSearch, FiX } from "react-icons/fi";

export interface SearchSelectOption {
  value: string;
  label: string;
  count?: number;
}

interface SearchSelectProps {
  value: string;
  onChange: (value: string) => void;
  options: SearchSelectOption[];
  placeholder?: string;
  allLabel?: string;
}

// Dropdown with a search box on top. Empty value means "All".
export default function SearchSelect({
  value,
  onChange,
  options,
  placeholder = "Search...",
  allLabel = "All",
}: SearchSelectProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const boxRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    inputRef.current?.focus();
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? options.filter((o) => o.label.toLowerCase().includes(q)) : options;
  }, [options, query]);

  const selected = options.find((o) => o.value === value);

  const pick = (v: string) => {
    onChange(v);
    setOpen(false);
    setQuery("");
  };

  return (
    <div ref={boxRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold flex items-center justify-between gap-2 text-left"
      >
        <span className={`truncate ${value ? "text-slate-800" : "text-slate-400"}`}>
          {value ? selected?.label || value : allLabel}
        </span>
        <span className="flex items-center gap-1 shrink-0">
          {value && (
            <FiX
              size={14}
              className="text-slate-400 hover:text-rose-500"
              onClick={(e) => {
                e.stopPropagation();
                pick("");
              }}
            />
          )}
          <FiChevronDown size={14} className="text-slate-400" />
        </span>
      </button>

      {open && (
        <div className="absolute z-50 mt-1 w-full min-w-[240px] bg-white border border-slate-200 rounded-xl shadow-xl">
          <div className="p-2 border-b border-slate-100 flex items-center gap-2">
            <FiSearch size={13} className="text-slate-400" />
            <input
              ref={inputRef}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && shown.length > 0) pick(shown[0].value);
                if (e.key === "Escape") setOpen(false);
              }}
              placeholder={placeholder}
              className="w-full text-xs font-bold outline-none bg-transparent"
            />
          </div>
          <ul className="max-h-64 overflow-y-auto py-1">
            {!query && (
              <li>
                <button
                  type="button"
                  onClick={() => pick("")}
                  className={`w-full px-3 py-2 text-left text-xs font-bold hover:bg-slate-50 ${!value ? "text-blue-600" : "text-slate-600"}`}
                >
                  {allLabel}
                </button>
              </li>
            )}
            {shown.map((o) => (
              <li key={o.value}>
                <button
                  type="button"
                  onClick={() => pick(o.value)}
                  className={`w-full px-3 py-2 text-left text-xs font-bold uppercase hover:bg-slate-50 flex justify-between gap-2 ${o.value === value ? "text-blue-600 bg-blue-50" : "text-slate-700"}`}
                >
                  <span className="truncate">{o.label}</span>
                  {o.count !== undefined && <span className="text-slate-400 shrink-0">{o.count}</span>}
                </button>
              </li>
            ))}
            {shown.length === 0 && (
              <li className="px-3 py-3 text-xs font-bold text-slate-400">Kuch nahi mila</li>
            )}
          </ul>
        </div>
      )}
    </div>
  );
}
