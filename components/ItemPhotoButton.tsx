"use client";
import { useEffect, useState } from "react";
import { FiImage, FiLoader } from "react-icons/fi";
import CatalogueViewer from "@/components/purchase/CatalogueViewer";

// SKUs that have Item Catalogue photos. Fetched once per page (a small list of
// SKUs, no photos) so the photo button shows only where a photo exists.
let skuPromise: Promise<Set<string>> | null = null;
function loadPhotoSkus(): Promise<Set<string>> {
  skuPromise ??= fetch("/api/item-catalogue/photos")
    .then((r) => (r.ok ? r.json() : { skus: [] }))
    .then((d) => new Set<string>(d.skus || []))
    .catch(() => {
      skuPromise = null;
      return new Set<string>();
    });
  return skuPromise;
}

export function usePhotoSkus(): Set<string> {
  const [skus, setSkus] = useState<Set<string>>(() => new Set());
  useEffect(() => {
    let alive = true;
    loadPhotoSkus().then((s) => alive && setSkus(s));
    return () => {
      alive = false;
    };
  }, []);
  return skus;
}

// Photo button: the photos load only when it is clicked.
export default function ItemPhotoButton({ sku }: { sku: string }) {
  const [urls, setUrls] = useState<string[] | null>(null);
  const [loading, setLoading] = useState(false);

  const open = async () => {
    if (loading) return;
    setLoading(true);
    try {
      const r = await fetch(`/api/item-catalogue/photos?sku=${encodeURIComponent(sku)}`);
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "Photo did not load");
      if (!d.photos?.length) throw new Error("No photo found for this item");
      setUrls(d.photos);
    } catch (e) {
      alert(e instanceof Error ? e.message : "Photo did not load");
    } finally {
      setLoading(false);
    }
  };

  return (
    <>
      <button
        type="button"
        onClick={open}
        title="View item photo (Item Catalogue)"
        className="inline-flex items-center justify-center align-middle ml-1 p-0.5 rounded text-teal-600 hover:bg-teal-50 hover:text-teal-800"
      >
        {loading ? <FiLoader size={13} className="animate-spin" /> : <FiImage size={13} />}
      </button>
      {urls && <CatalogueViewer urls={urls} startIndex={0} onClose={() => setUrls(null)} />}
    </>
  );
}
