"use client";
import { useEffect, useState } from "react";
import ItemForm from "./ItemForm"; // This imports your form code
import BulkItemForm from "./BulkItemForm";
import BlockGuard from "./BlockGuard";
import { FiX } from "react-icons/fi";

// This interface defines the props that the Page was looking for
interface AddItemModalProps {
  isOpen: boolean;
  onClose: () => void;
  initialData?: any;
}

export default function AddItemModal({ isOpen, onClose, initialData }: AddItemModalProps) {
  // "single" = the original one-item form; "bulk" = many rows at once (new items only).
  const [mode, setMode] = useState<"single" | "bulk">("single");
  const bulk = mode === "bulk" && !initialData;
  // Next time the popup opens it starts on the single form again.
  const close = () => { setMode("single"); onClose(); };

  useEffect(() => {
    if (!isOpen) return;
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === "Escape") { setMode("single"); onClose(); }
    };
    window.addEventListener("keydown", handleEscape);
    return () => window.removeEventListener("keydown", handleEscape);
  }, [isOpen, onClose]);

  // If isOpen is false, return nothing (popup is hidden)
  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center p-4">
      {/* 1. The Dark Background Overlay */}
      <div
        className="absolute inset-0 bg-slate-900/60 backdrop-blur-sm"
        onClick={close}
      />

      {/* 2. The Actual Popup Box */}
      <div className={`relative bg-white rounded-[2.5rem] w-full ${bulk ? "max-w-6xl" : "max-w-2xl"} shadow-2xl overflow-hidden animate-in fade-in zoom-in duration-200`}>
        <div className="bg-[#0f172a] p-6 text-white flex justify-between items-center gap-3">
          <h2 className="font-black uppercase tracking-widest text-xs text-blue-400">
            {initialData ? "Edit Stock Item" : "Inventory Registration"}
          </h2>
          {!initialData && (
            <div className="flex bg-white/10 rounded-xl p-1 gap-1 ml-auto">
              {(["single", "bulk"] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setMode(m)}
                  className={`px-3 py-1.5 rounded-lg text-[10px] font-black uppercase tracking-widest transition-all ${mode === m ? "bg-blue-500 text-white" : "text-slate-300 hover:text-white"}`}
                >
                  {m === "single" ? "Ek Item" : "Multiple Items"}
                </button>
              ))}
            </div>
          )}
          <button onClick={close} className="hover:bg-white/10 p-2 rounded-lg transition-colors">
            <FiX size={20} />
          </button>
        </div>

        <div className="p-8 max-h-[85vh] overflow-y-auto">
          {bulk ? (
            <BlockGuard
              permission="addNewItem"
              fallback={<p className="text-red-500 font-bold uppercase text-center">You have no Access for this Page.</p>}
            >
              <BulkItemForm onSuccess={close} />
            </BlockGuard>
          ) : (
            <ItemForm onSuccess={onClose} initialData={initialData} />
          )}
        </div>
      </div>
    </div>
  );
}
