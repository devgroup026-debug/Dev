"use client";
import { useEffect, useMemo, useState } from "react";
import { FiX, FiSave, FiUserPlus, FiMapPin, FiPhone, FiHome } from "react-icons/fi";

interface AddVendorModalProps {
  isOpen: boolean;
  onClose: () => void;
  // Called with the newly-created vendor doc right after a successful save,
  // before onClose - lets the caller (e.g. Purchase page) immediately select
  // it and merge it into its own vendor list without a full refetch.
  onCreated?: (vendor: { _id: string; name: string; place: string; mobile?: string; address?: string }) => void;
}

const emptyForm = { name: "", place: "", mobile: "", address: "" };

const normPlace = (p: string) => p.trim().replace(/\s+/g, " ").toUpperCase();

// Edit distance between two short strings (typo check for city names).
function editDistance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return row[b.length];
}

// Existing place that looks like a misspelling of the typed one.
function similarPlace(typed: string, places: string[]): string | null {
  const squash = (s: string) => s.replace(/[^A-Z]/g, "").replace(/[AEIOU]/g, "");
  let best: string | null = null;
  let bestD = Infinity;
  for (const p of places) {
    if (p === typed) return null;
    const d = editDistance(typed, p);
    const limit = Math.max(1, Math.floor(Math.min(typed.length, p.length) / 4));
    if ((d <= limit || squash(typed) === squash(p)) && d < bestD) {
      best = p;
      bestD = d;
    }
  }
  return best;
}

export default function AddVendorModal({ isOpen, onClose, onCreated }: AddVendorModalProps) {
  const [formData, setFormData] = useState(emptyForm);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [placeCounts, setPlaceCounts] = useState<Record<string, number>>({});
  const [placeSuggestion, setPlaceSuggestion] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setFormData(emptyForm);
    setError("");
    setPlaceSuggestion(null);
    // Existing places from the vendor master, for the Place dropdown.
    fetch("/api/vendors")
      .then((r) => r.json())
      .then((list) => {
        if (!Array.isArray(list)) return;
        const counts: Record<string, number> = {};
        for (const v of list) {
          const p = normPlace(String(v?.place || ""));
          if (p) counts[p] = (counts[p] || 0) + 1;
        }
        setPlaceCounts(counts);
      })
      .catch(() => {});
  }, [isOpen]);

  const knownPlaces = useMemo(
    () => Object.keys(placeCounts).sort((a, b) => (placeCounts[b] - placeCounts[a]) || a.localeCompare(b)),
    [placeCounts]
  );

  useEffect(() => {
    if (!isOpen) return;
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleEscape);
    return () => window.removeEventListener("keydown", handleEscape);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  // skipPlaceCheck = user already said the new place spelling is right.
  const saveVendor = async (skipPlaceCheck: boolean) => {
    const place = normPlace(formData.place);
    if (!formData.name.trim() || !place) {
      setError("Vendor Name and Place are required.");
      return;
    }
    if (!skipPlaceCheck && !placeCounts[place]) {
      const similar = similarPlace(place, knownPlaces);
      if (similar) {
        setPlaceSuggestion(similar);
        return;
      }
    }
    setPlaceSuggestion(null);
    setSaving(true);
    setError("");
    try {
      const res = await fetch("/api/vendors", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...formData, place }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setError(data.error || "Failed to save vendor.");
        return;
      }
      onCreated?.(data.data);
      onClose();
    } catch (err) {
      setError("Network error while saving vendor.");
    } finally {
      setSaving(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    saveVendor(false);
  };

  return (
    <div className="fixed inset-0 z-[110] flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-slate-900/60 backdrop-blur-sm" onClick={onClose} />

      <div className="relative bg-white rounded-2xl w-full max-w-md shadow-2xl overflow-hidden animate-in fade-in zoom-in duration-200">
        <div className="bg-[#0f172a] p-5 text-white flex justify-between items-center">
          <h2 className="font-black uppercase tracking-widest text-xs text-purple-400">Add Vendor</h2>
          <button onClick={onClose} className="hover:bg-white/10 p-2 rounded-lg transition-colors">
            <FiX size={18} />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4">
          {error && (
            <div className="bg-red-50 text-red-600 border border-red-100 rounded-lg p-3 text-xs font-bold">
              {error}
            </div>
          )}

          <div className="space-y-1.5">
            <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest ml-1">
              Vendor Name <span className="text-red-500">*</span>
            </label>
            <div className="relative">
              <FiUserPlus className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" size={14} />
              <input
                type="text"
                autoFocus
                required
                value={formData.name}
                onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                className="w-full pl-10 pr-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl outline-none font-bold text-sm uppercase text-slate-700 focus:ring-4 focus:ring-purple-500/10 transition-all"
                placeholder="Company/vendor name"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest ml-1">
                Place <span className="text-red-500">*</span>
              </label>
              <div className="relative">
                <FiMapPin className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" size={14} />
                <input
                  type="text"
                  required
                  value={formData.place}
                  list="vendor-place-options"
                  autoComplete="off"
                  onChange={(e) => {
                    setFormData({ ...formData, place: e.target.value });
                    setPlaceSuggestion(null);
                  }}
                  className="w-full pl-10 pr-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl outline-none font-bold text-sm uppercase text-slate-700 focus:ring-4 focus:ring-purple-500/10 transition-all"
                  placeholder="City/town"
                />
                <datalist id="vendor-place-options">
                  {knownPlaces.map((p) => (
                    <option key={p} value={p}>{`${placeCounts[p]} vendor`}</option>
                  ))}
                </datalist>
              </div>
              {formData.place.trim() && !placeCounts[normPlace(formData.place)] && !placeSuggestion && (
                <p className="text-[10px] font-bold text-amber-600 ml-1">Naya place - list me nahi hai</p>
              )}
            </div>
            <div className="space-y-1.5">
              <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest ml-1">Mobile No.</label>
              <div className="relative">
                <FiPhone className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" size={14} />
                <input
                  type="text"
                  value={formData.mobile}
                  onChange={(e) => setFormData({ ...formData, mobile: e.target.value })}
                  className="w-full pl-10 pr-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl outline-none font-bold text-sm text-slate-700 focus:ring-4 focus:ring-purple-500/10 transition-all"
                  placeholder="Mobile"
                />
              </div>
            </div>
          </div>

          {placeSuggestion && (
            <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 space-y-2">
              <p className="text-xs font-bold text-amber-800">
                &quot;{normPlace(formData.place)}&quot; list me nahi hai. Kya aapka matlab{" "}
                <span className="text-amber-900 underline">{placeSuggestion}</span> hai?
              </p>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setFormData({ ...formData, place: placeSuggestion });
                    setPlaceSuggestion(null);
                  }}
                  className="flex-1 bg-amber-600 hover:bg-amber-700 text-white text-[10px] font-black uppercase py-2 rounded-lg"
                >
                  Haan, {placeSuggestion} lo
                </button>
                <button
                  type="button"
                  onClick={() => saveVendor(true)}
                  className="flex-1 bg-white border border-amber-300 text-amber-800 text-[10px] font-black uppercase py-2 rounded-lg"
                >
                  Nahi, naya place hi sahi hai
                </button>
              </div>
            </div>
          )}

          <div className="space-y-1.5">
            <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest ml-1">Address</label>
            <div className="relative">
              <FiHome className="absolute left-3.5 top-3 text-slate-400" size={14} />
              <textarea
                value={formData.address}
                onChange={(e) => setFormData({ ...formData, address: e.target.value })}
                className="w-full pl-10 pr-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl outline-none font-bold text-sm text-slate-700 focus:ring-4 focus:ring-purple-500/10 transition-all min-h-20 resize-none"
                placeholder="Full business address"
              />
            </div>
          </div>

          <button
            type="submit"
            disabled={saving}
            className="w-full bg-[#8b2ef5] hover:bg-purple-700 disabled:bg-slate-300 text-white font-black py-3.5 rounded-xl shadow-lg flex items-center justify-center gap-2 transition-all tracking-widest text-xs uppercase"
          >
            <FiSave size={16} /> {saving ? "Saving..." : "Save Vendor"}
          </button>
        </form>
      </div>
    </div>
  );
}
