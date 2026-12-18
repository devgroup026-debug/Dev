"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  FiArrowLeft,
  FiImage,
  FiPlus,
  FiTrash2,
  FiEdit3,
  FiX,
  FiSearch,
  FiBookOpen,
  FiShare2,
} from "react-icons/fi";
import BlockGuard from "@/components/BlockGuard";
import { formatDate } from "@/lib/formatDate";
import CatalogueViewer from "@/components/purchase/CatalogueViewer";
import CatalogueShareModal from "@/components/purchase/CatalogueShareModal";

interface StockRow {
  _id: string;
  sku: string;
  itemName: string;
  category: string;
  specification?: string;
  hidden?: boolean;
}

// How the vendor's rate treats GST: "incl" = rate includes GST,
// "extra" = GST is charged on top, "none" = no GST on this rate.
export type GstMode = "" | "incl" | "extra" | "none";

const GST_LABEL: Record<string, string> = {
  incl: "Incl. GST",
  extra: "+ GST extra",
  none: "No GST",
};

interface Buyer {
  name: string;
  rate: number;
  gst?: GstMode;
  note: string;
}

interface Catalogue {
  _id: string;
  sku: string;
  itemName: string;
  description: string;
  photoKeys: string[];
  photoUrls: string[];
  buyers: Buyer[];
  createdBy: string;
  createdAt: string;
}

interface VendorLite {
  name: string;
  place?: string;
}

const MAX_PHOTOS = 8;
const money = (n: number) =>
  n ? `₹${n.toLocaleString("en-IN", { maximumFractionDigits: 2 })}` : "—";

// Photos are shrunk in the browser (max 1600px, JPEG) so uploads stay small.
async function shrinkImage(file: File): Promise<File> {
  try {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bmp.width * scale);
    canvas.height = Math.round(bmp.height * scale);
    canvas.getContext("2d")?.drawImage(bmp, 0, 0, canvas.width, canvas.height);
    const blob: Blob | null = await new Promise((res) =>
      canvas.toBlob(res, "image/jpeg", 0.85),
    );
    if (!blob) return file;
    return new File([blob], file.name.replace(/\.\w+$/, "") + ".jpg", {
      type: "image/jpeg",
    });
  } catch {
    return file;
  }
}

export default function ItemCataloguePage() {
  const [stock, setStock] = useState<StockRow[]>([]);
  const [summary, setSummary] = useState<
    Record<string, { count: number }>
  >({});
  const [loadingList, setLoadingList] = useState(true);
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState("");
  const [onlyWithCatalogue, setOnlyWithCatalogue] = useState(false);

  const [selected, setSelected] = useState<StockRow | null>(null);
  const [catalogues, setCatalogues] = useState<Catalogue[]>([]);
  // Vendor master (Add Vendor) - the catalogue's "Vendor / Rate" rows pick from this.
  const [vendors, setVendors] = useState<VendorLite[]>([]);
  // From the server: may this user see / enter vendor name + rate?
  const [canSeeVendorRate, setCanSeeVendorRate] = useState(false);
  const [loadingItem, setLoadingItem] = useState(false);

  // null = form closed, "new" = add, otherwise the catalogue being edited
  const [editing, setEditing] = useState<"new" | Catalogue | null>(null);
  const [viewer, setViewer] = useState<{
    urls: string[];
    index: number;
  } | null>(null);
  const [sharing, setSharing] = useState<Catalogue | null>(null);

  const loadSummary = useCallback(() => {
    return fetch("/api/item-catalogue")
      .then((r) => r.json())
      .then((d) => setSummary(d.summary || {}))
      .catch(() => {});
  }, []);

  useEffect(() => {
    Promise.all([
      fetch("/api/stock")
        .then((r) => r.json())
        .then((d) =>
          setStock(
            Array.isArray(d) ? d.filter((s: StockRow) => !s.hidden) : [],
          ),
        ),
      loadSummary(),
      fetch("/api/vendors")
        .then((r) => r.json())
        .then((d) =>
          setVendors(
            Array.isArray(d)
              ? d
                  .map((v: VendorLite) => ({
                    name: String(v.name || "").trim(),
                    place: String(v.place || "").trim(),
                  }))
                  .filter((v: VendorLite) => v.name)
                  .sort((x: VendorLite, y: VendorLite) =>
                    x.name.localeCompare(y.name),
                  )
              : [],
          ),
        ),
    ])
      .catch(() => {})
      .finally(() => setLoadingList(false));
  }, [loadSummary]);

  const loadItem = useCallback((sku: string) => {
    setLoadingItem(true);
    return fetch(`/api/item-catalogue?sku=${encodeURIComponent(sku)}`)
      .then((r) => r.json())
      .then((d) => {
        setCatalogues(d.catalogues || []);
        setCanSeeVendorRate(d.canSeeVendorRate === true);
      })
      .catch(() => {})
      .finally(() => setLoadingItem(false));
  }, []);

  const pickItem = (row: StockRow) => {
    setSelected(row);
    setEditing(null);
    setCatalogues([]);
    loadItem(row.sku);
  };

  const categories = useMemo(
    () => [...new Set(stock.map((s) => s.category).filter(Boolean))].sort(),
    [stock],
  );

  const list = useMemo(() => {
    const q = search.trim().toLowerCase();
    return stock
      .filter(
        (s) =>
          (!category || s.category === category) &&
          (!onlyWithCatalogue || summary[s.sku]?.count) &&
          (!q ||
            s.itemName.toLowerCase().includes(q) ||
            s.sku.toLowerCase().includes(q)),
      )
      .sort(
        (a, b) =>
          (summary[b.sku]?.count || 0) - (summary[a.sku]?.count || 0) ||
          a.itemName.localeCompare(b.itemName),
      );
  }, [stock, search, category, onlyWithCatalogue, summary]);

  const withCatalogue = useMemo(() => Object.keys(summary).length, [summary]);

  const removeCatalogue = async (c: Catalogue) => {
    if (!confirm("Delete this catalogue (with photos)?")) return;
    const res = await fetch(`/api/item-catalogue/${c._id}`, {
      method: "DELETE",
    });
    if (!res.ok) return alert("Delete failed");
    if (selected) loadItem(selected.sku);
    loadSummary();
  };

  return (
    <BlockGuard
      permission="itemCatalogue"
      fallback={
        <div className="m-4 p-4 border border-red-200 rounded-xl bg-red-50 text-center text-red-500 font-bold uppercase">
          You have no Access for this Page.
        </div>
      }
    >
      <div className="p-4 md:p-6 bg-slate-50 min-h-screen">
        <div className="max-w-[1500px] mx-auto flex flex-col gap-4">
          <div>
            <Link
              href="/dashboard/purchase"
              className="flex items-center gap-2 text-slate-500 hover:text-blue-600 text-xs mb-2 w-fit"
            >
              <FiArrowLeft /> Back to Purchase
            </Link>
            <h1 className="text-2xl font-black uppercase tracking-tight text-slate-900 flex items-center gap-2">
              <FiBookOpen className="text-teal-600" /> Item Catalogue
            </h1>
            <p className="text-slate-500 text-[10px] uppercase font-bold tracking-widest mt-0.5">
              Item photos, description, and which vendor supplies it at what rate
            </p>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-[340px_1fr] gap-4 items-start">
            {/* Item list */}
            <div className="bg-white border border-slate-200 rounded-2xl shadow-sm overflow-hidden">
              <div className="p-3 border-b border-slate-100 flex flex-col gap-2">
                <div className="relative">
                  <FiSearch
                    className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400"
                    size={13}
                  />
                  <input
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Item name / SKU search..."
                    className="w-full pl-8 pr-2 py-2 bg-slate-50 border border-slate-200 rounded-lg text-xs font-bold focus:outline-none focus:border-teal-500"
                  />
                </div>
                <select
                  value={category}
                  onChange={(e) => setCategory(e.target.value)}
                  className="w-full px-2 py-2 bg-slate-50 border border-slate-200 rounded-lg text-xs font-bold"
                >
                  <option value="">All Categories</option>
                  {categories.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
                <label className="flex items-center gap-2 text-[10px] font-black uppercase text-slate-500 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={onlyWithCatalogue}
                    onChange={(e) => setOnlyWithCatalogue(e.target.checked)}
                  />
                  Only with catalogue ({withCatalogue})
                </label>
              </div>
              <div className="overflow-y-auto" style={{ maxHeight: "72vh" }}>
                {loadingList ? (
                  <p className="p-6 text-center text-xs text-slate-400 font-bold">
                    Loading...
                  </p>
                ) : list.length === 0 ? (
                  <p className="p-6 text-center text-xs text-slate-400 font-bold">
                    No items found
                  </p>
                ) : (
                  list.slice(0, 300).map((s) => {
                    const info = summary[s.sku];
                    return (
                      <button
                        key={s._id}
                        onClick={() => pickItem(s)}
                        className={`w-full flex items-center gap-2.5 px-3 py-2 text-left border-b border-slate-50 hover:bg-teal-50 ${
                          selected?.sku === s.sku
                            ? "bg-teal-50 border-l-4 border-l-teal-500"
                            : ""
                        }`}
                      >
                        <div className="min-w-0 flex-1">
                          <p className="text-[11px] font-black text-slate-800 uppercase truncate">
                            {s.itemName}
                          </p>
                          <p className="text-[9px] font-bold text-slate-400">
                            {s.sku} · {s.category}
                          </p>
                        </div>
                        {info?.count ? (
                          <span className="text-[9px] font-black bg-teal-600 text-white rounded-full px-1.5 py-0.5 shrink-0">
                            {info.count}
                          </span>
                        ) : null}
                      </button>
                    );
                  })
                )}
                {list.length > 300 && (
                  <p className="p-3 text-center text-[10px] text-slate-400 font-bold">
                    Showing first 300 - search to narrow down (
                    {list.length} items)
                  </p>
                )}
              </div>
            </div>

            {/* Selected item */}
            <div className="flex flex-col gap-4">
              {!selected ? (
                <div className="bg-white border border-slate-200 rounded-2xl p-16 text-center text-slate-400 text-xs font-bold uppercase tracking-widest">
                  Choose an item on the left
                </div>
              ) : (
                <>
                  <div className="bg-white border border-slate-200 rounded-2xl shadow-sm p-4 flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-[10px] font-black text-teal-600">
                        {selected.sku} · {selected.category}
                      </p>
                      <h2 className="text-lg font-black text-slate-900 uppercase">
                        {selected.itemName}
                      </h2>
                      {selected.specification && (
                        <p className="text-[11px] text-slate-500 whitespace-pre-line mt-1">
                          {selected.specification}
                        </p>
                      )}
                    </div>
                    {editing === null && (
                      <button
                        onClick={() => setEditing("new")}
                        className="flex items-center gap-1.5 bg-teal-600 hover:bg-teal-700 text-white font-black uppercase text-[11px] py-2 px-4 rounded-xl"
                      >
                        <FiPlus /> New Catalogue
                      </button>
                    )}
                  </div>

                  {editing !== null && (
                    <CatalogueForm
                      key={editing === "new" ? "new" : editing._id}
                      item={selected}
                      existing={editing === "new" ? null : editing}
                      vendors={vendors}
                      canSeeVendorRate={canSeeVendorRate}
                      onCancel={() => setEditing(null)}
                      onSaved={() => {
                        setEditing(null);
                        loadItem(selected.sku);
                        loadSummary();
                      }}
                    />
                  )}

                  {loadingItem ? (
                    <p className="text-center text-xs text-slate-400 font-bold py-8">
                      Loading...
                    </p>
                  ) : catalogues.length === 0 ? (
                    editing === null && (
                      <div className="bg-white border border-dashed border-slate-300 rounded-2xl p-10 text-center text-slate-400 text-xs font-bold">
                        This item has no catalogue yet. Press &quot;New
                        Catalogue&quot;.
                      </div>
                    )
                  ) : (
                    <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
                      {catalogues.map((c, idx) => (
                        <div
                          key={c._id}
                          className="bg-white border border-slate-200 rounded-2xl shadow-sm overflow-hidden flex flex-col"
                        >
                          <div className="px-4 py-2 bg-slate-50 border-b border-slate-100 flex items-center justify-between">
                            <span className="text-[10px] font-black uppercase text-slate-500">
                              Catalogue {idx + 1}
                            </span>
                            <div className="flex gap-1">
                              <button
                                onClick={() => setSharing(c)}
                                title="WhatsApp share (photo + description, no rate)"
                                className="flex items-center gap-1 px-2 py-1 rounded-lg text-[10px] font-black uppercase text-emerald-700 hover:bg-emerald-50"
                              >
                                <FiShare2 size={13} /> Share
                              </button>
                              <button
                                onClick={() => setEditing(c)}
                                title="Edit"
                                className="p-1.5 rounded-lg text-blue-600 hover:bg-blue-50"
                              >
                                <FiEdit3 size={14} />
                              </button>
                              <button
                                onClick={() => removeCatalogue(c)}
                                title="Delete"
                                className="p-1.5 rounded-lg text-rose-600 hover:bg-rose-50"
                              >
                                <FiTrash2 size={14} />
                              </button>
                            </div>
                          </div>
                          {c.photoUrls.length > 0 && (
                            <div className="p-3 flex gap-2 overflow-x-auto">
                              {c.photoUrls.map((u, i) => (
                                <button
                                  key={i}
                                  onClick={() =>
                                    setViewer({ urls: c.photoUrls, index: i })
                                  }
                                  title="Badi photo / zoom"
                                  className="w-32 h-32 shrink-0 rounded-xl overflow-hidden border border-slate-200 bg-slate-50"
                                >
                                  {/* eslint-disable-next-line @next/next/no-img-element */}
                                  <img
                                    src={u}
                                    alt=""
                                    className="w-full h-full object-cover"
                                  />
                                </button>
                              ))}
                            </div>
                          )}
                          {c.description && (
                            <p className="px-4 pb-3 text-[12px] text-slate-700 whitespace-pre-line">
                              {c.description}
                            </p>
                          )}
                          <div className="px-4 pb-4 mt-auto">
                            {canSeeVendorRate && (
                              <>
                                <p className="text-[9px] font-black uppercase text-slate-400 mb-1">
                                  Vendor / Rate
                                </p>
                                {c.buyers.length === 0 ? (
                                  <p className="text-[11px] text-slate-400">
                                    —
                                  </p>
                                ) : (
                                  <table className="w-full text-[11px]">
                                    <tbody className="divide-y divide-slate-100">
                                      {c.buyers.map((b, i) => (
                                        <tr key={i}>
                                          <td className="py-1 font-bold text-slate-700 uppercase">
                                            {b.name}
                                            {(() => {
                                              const place = vendors.find(
                                                (v) =>
                                                  v.name.toUpperCase() ===
                                                  b.name.toUpperCase(),
                                              )?.place;
                                              return place ? (
                                                <span className="ml-1 text-[9px] text-slate-400">
                                                  ({place})
                                                </span>
                                              ) : null;
                                            })()}
                                          </td>
                                          <td className="py-1 text-right font-black text-teal-700 whitespace-nowrap">
                                            {money(b.rate)}
                                            {b.gst && GST_LABEL[b.gst] && (
                                              <span className="block text-[9px] font-bold text-slate-400">
                                                {GST_LABEL[b.gst]}
                                              </span>
                                            )}
                                          </td>
                                          <td className="py-1 pl-2 text-slate-400">
                                            {b.note}
                                          </td>
                                        </tr>
                                      ))}
                                    </tbody>
                                  </table>
                                )}
                              </>
                            )}
                            <p className="text-[9px] text-slate-400 mt-2">
                              {c.createdBy ? `${c.createdBy} · ` : ""}
                              {c.createdAt ? formatDate(c.createdAt) : ""}
                            </p>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        </div>

        {viewer && (
          <CatalogueViewer
            urls={viewer.urls}
            startIndex={viewer.index}
            onClose={() => setViewer(null)}
          />
        )}
        {sharing && (
          <CatalogueShareModal
            catalogueId={sharing._id}
            itemName={sharing.itemName || selected?.itemName || ""}
            description={sharing.description}
            photoUrls={sharing.photoUrls}
            onClose={() => setSharing(null)}
          />
        )}
      </div>
    </BlockGuard>
  );
}

function CatalogueForm({
  item,
  existing,
  vendors,
  canSeeVendorRate,
  onCancel,
  onSaved,
}: {
  item: StockRow;
  existing: Catalogue | null;
  vendors: VendorLite[];
  canSeeVendorRate: boolean;
  onCancel: () => void;
  onSaved: () => void;
}) {
  const [description, setDescription] = useState(existing?.description || "");
  const [buyers, setBuyers] = useState<
    { name: string; rate: string; gst: GstMode; note: string }[]
  >(
    existing?.buyers.length
      ? existing.buyers.map((b) => ({
          name: b.name,
          rate: b.rate ? String(b.rate) : "",
          gst: b.gst || "",
          note: b.note,
        }))
      : [{ name: "", rate: "", gst: "", note: "" }],
  );
  const [removeKeys, setRemoveKeys] = useState<string[]>([]);
  const [newFiles, setNewFiles] = useState<{ file: File; preview: string }[]>(
    [],
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  // Free preview URLs only when the form closes.
  const previewsRef = useRef<string[]>([]);
  useEffect(() => {
    previewsRef.current = newFiles.map((f) => f.preview);
  }, [newFiles]);
  useEffect(
    () => () => previewsRef.current.forEach((u) => URL.revokeObjectURL(u)),
    [],
  );

  const keptCount = (existing?.photoKeys.length || 0) - removeKeys.length;

  const [dragOver, setDragOver] = useState(false);

  const addFiles = async (files: FileList | File[] | null) => {
    if (!files) return;
    const images = Array.from(files).filter((f) => f.type.startsWith("image/"));
    if (images.length === 0) {
      if (Array.from(files).length)
        setError("Sirf photo (jpg/png/webp) chalegi");
      return;
    }
    setError("");
    const room = MAX_PHOTOS - keptCount - newFiles.length;
    const picked = images.slice(0, Math.max(0, room));
    if (images.length > picked.length)
      setError(`Up to ${MAX_PHOTOS} photos per catalogue`);
    const shrunk = await Promise.all(picked.map(shrinkImage));
    setNewFiles((prev) => [
      ...prev,
      ...shrunk.map((file) => ({ file, preview: URL.createObjectURL(file) })),
    ]);
  };

  const setBuyer = (
    i: number,
    field: "name" | "rate" | "gst" | "note",
    value: string,
  ) =>
    setBuyers((prev) =>
      prev.map((b, j) => (j === i ? { ...b, [field]: value } : b)),
    );

  const save = async () => {
    setError("");
    if (keptCount + newFiles.length === 0 && !description.trim()) {
      setError("Add at least one photo or a description");
      return;
    }
    const known = new Set(vendors.map((v) => v.name.toUpperCase()));
    const unknown = buyers
      .filter(
        (b) =>
          canSeeVendorRate &&
          b.name.trim() &&
          !known.has(b.name.trim().toUpperCase()),
      )
      .map((b) => b.name.trim());
    if (unknown.length) {
      setError(
        `"${unknown.join(", ")}" is not in the vendor list - pick from the list or add it in Add Vendor first.`,
      );
      return;
    }
    setSaving(true);
    try {
      const form = new FormData();
      form.append("description", description);
      if (canSeeVendorRate)
        form.append(
          "buyers",
          JSON.stringify(
            buyers
              .filter((b) => b.name.trim())
              .map((b) => ({
                // saved with the vendor master's exact spelling
                name:
                  vendors.find(
                    (v) => v.name.toUpperCase() === b.name.trim().toUpperCase(),
                  )?.name || b.name,
                rate: Number(b.rate) || 0,
                gst: b.gst,
                note: b.note,
              })),
          ),
        );
      newFiles.forEach((f) => form.append("photos", f.file));
      let res: Response;
      if (existing) {
        form.append("removeKeys", JSON.stringify(removeKeys));
        res = await fetch(`/api/item-catalogue/${existing._id}`, {
          method: "PATCH",
          body: form,
        });
      } else {
        let user = "";
        try {
          user =
            JSON.parse(localStorage.getItem("oms_user") || "{}").username || "";
        } catch {}
        form.append("sku", item.sku);
        form.append("itemName", item.itemName);
        form.append("createdBy", user);
        res = await fetch("/api/item-catalogue", {
          method: "POST",
          body: form,
        });
      }
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Save failed");
      onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Save failed");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="bg-white border-2 border-teal-200 rounded-2xl shadow-sm p-4 flex flex-col gap-3"
      onPaste={(e) => {
        const imgs = Array.from(e.clipboardData.files).filter((f) =>
          f.type.startsWith("image/"),
        );
        if (imgs.length) {
          e.preventDefault();
          addFiles(imgs);
        }
      }}
    >
      <p className="text-xs font-black uppercase text-teal-700">
        {existing ? "Edit Catalogue" : "New Catalogue"}
      </p>
      {error && (
        <p className="bg-rose-50 text-rose-600 border border-rose-100 rounded-lg p-2 text-[11px] font-bold">
          {error}
        </p>
      )}

      <div
        onDragOver={(e) => {
          if (!e.dataTransfer.types.includes("Files")) return;
          e.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node))
            setDragOver(false);
        }}
        onDrop={(e) => {
          e.preventDefault();
          setDragOver(false);
          addFiles(e.dataTransfer.files);
        }}
        className={`rounded-xl p-2 -m-2 border-2 border-dashed transition-colors ${
          dragOver ? "border-teal-500 bg-teal-50" : "border-transparent"
        }`}
      >
        <p className="text-[9px] font-black uppercase text-slate-400 mb-1">
          Photos ({keptCount + newFiles.length}/{MAX_PHOTOS})
          <span className="normal-case font-bold text-slate-300">
            {" "}
            · drag &amp; drop photos here or paste with Ctrl+V
          </span>
        </p>
        <div className="flex flex-wrap gap-2">
          {existing?.photoKeys.map((k, i) =>
            removeKeys.includes(k) ? null : (
              <div
                key={k}
                className="relative w-24 h-24 rounded-xl overflow-hidden border border-slate-200"
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={existing.photoUrls[i]}
                  alt=""
                  className="w-full h-full object-cover"
                />
                <button
                  onClick={() => setRemoveKeys((p) => [...p, k])}
                  className="absolute top-1 right-1 bg-white/90 rounded-full p-0.5 text-rose-600"
                  title="Remove photo"
                >
                  <FiX size={14} />
                </button>
              </div>
            ),
          )}
          {newFiles.map((f, i) => (
            <div
              key={f.preview}
              className="relative w-24 h-24 rounded-xl overflow-hidden border-2 border-teal-300"
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={f.preview}
                alt=""
                className="w-full h-full object-cover"
              />
              <button
                onClick={() => {
                  URL.revokeObjectURL(f.preview);
                  setNewFiles((p) => p.filter((_, j) => j !== i));
                }}
                className="absolute top-1 right-1 bg-white/90 rounded-full p-0.5 text-rose-600"
                title="Remove photo"
              >
                <FiX size={14} />
              </button>
            </div>
          ))}
          {keptCount + newFiles.length < MAX_PHOTOS && (
            <label className="w-24 h-24 rounded-xl border-2 border-dashed border-slate-300 flex flex-col items-center justify-center text-slate-400 cursor-pointer hover:border-teal-400 hover:text-teal-600">
              <FiImage size={20} />
              <span className="text-[9px] font-black uppercase mt-1">
                {dragOver ? "Drop here" : "Add photo"}
              </span>
              <input
                type="file"
                accept="image/jpeg,image/png,image/webp"
                multiple
                className="hidden"
                onChange={(e) => {
                  addFiles(e.target.files);
                  e.target.value = "";
                }}
              />
            </label>
          )}
        </div>
      </div>

      <div>
        <p className="text-[9px] font-black uppercase text-slate-400 mb-1">
          Description
        </p>
        <textarea
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder="Size, material, make, model, specification..."
          className="w-full min-h-20 border border-slate-200 rounded-lg p-2 text-xs focus:outline-none focus:border-teal-500"
        />
      </div>

      {canSeeVendorRate && (
        <div>
          <p className="text-[9px] font-black uppercase text-slate-400 mb-1">
            Vendor / Rate
          </p>
          <datalist id="catalogue-vendor-options">
            {vendors.map((v) => (
              <option key={v.name} value={v.name}>
                {v.place}
              </option>
            ))}
          </datalist>
          <div className="flex flex-col gap-1.5">
            {buyers.map((b, i) => (
              <div key={i} className="flex gap-1.5 items-center">
                <input
                  list="catalogue-vendor-options"
                  autoComplete="off"
                  value={b.name}
                  onChange={(e) => setBuyer(i, "name", e.target.value)}
                  placeholder="Vendor (pick from list)"
                  className="flex-1 min-w-0 border border-slate-200 rounded-lg px-2 py-1.5 text-xs uppercase focus:outline-none focus:border-teal-500"
                />
                <input
                  type="number"
                  step="0.01"
                  value={b.rate}
                  onChange={(e) => setBuyer(i, "rate", e.target.value)}
                  placeholder="Rate ₹"
                  className="w-28 border border-slate-200 rounded-lg px-2 py-1.5 text-xs text-right focus:outline-none focus:border-teal-500"
                />
                <select
                  value={b.gst}
                  onChange={(e) => setBuyer(i, "gst", e.target.value)}
                  title="Does this rate include GST?"
                  className={`w-32 border rounded-lg px-1.5 py-1.5 text-xs focus:outline-none focus:border-teal-500 ${
                    b.gst ? "border-slate-200 text-slate-700" : "border-amber-300 text-slate-400"
                  }`}
                >
                  <option value="">GST?</option>
                  <option value="incl">Incl. GST</option>
                  <option value="extra">+ GST extra</option>
                  <option value="none">No GST</option>
                </select>
                <input
                  value={b.note}
                  onChange={(e) => setBuyer(i, "note", e.target.value)}
                  placeholder="Note"
                  className="w-40 border border-slate-200 rounded-lg px-2 py-1.5 text-xs focus:outline-none focus:border-teal-500"
                />
                <button
                  onClick={() =>
                    setBuyers((p) =>
                      p.length > 1
                        ? p.filter((_, j) => j !== i)
                        : [{ name: "", rate: "", gst: "", note: "" }],
                    )
                  }
                  className="p-1.5 text-rose-500 hover:bg-rose-50 rounded-lg"
                  title="Remove line"
                >
                  <FiTrash2 size={13} />
                </button>
              </div>
            ))}
          </div>
          <button
            onClick={() =>
              setBuyers((p) => [...p, { name: "", rate: "", gst: "", note: "" }])
            }
            className="mt-1.5 text-[10px] font-black uppercase text-teal-700 hover:underline"
          >
            + Add vendor
          </button>
        </div>
      )}

      <div className="flex gap-2 justify-end">
        <button
          onClick={onCancel}
          className="px-4 py-2 rounded-xl text-[11px] font-black uppercase text-slate-500 hover:bg-slate-100"
        >
          Cancel
        </button>
        <button
          onClick={save}
          disabled={saving}
          className="px-5 py-2 rounded-xl text-[11px] font-black uppercase bg-teal-600 hover:bg-teal-700 disabled:bg-slate-300 text-white"
        >
          {saving ? "Saving..." : "Save Catalogue"}
        </button>
      </div>
    </div>
  );
}
