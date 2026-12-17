"use client";
import { useEffect, useState } from "react";
import { FiX, FiCopy, FiCheck } from "react-icons/fi";

// Copy a catalogue for WhatsApp: the ticked photos + item name + description
// are drawn into ONE picture and put on the clipboard (with the text as well),
// so a single Ctrl+V in WhatsApp pastes photo and description together.
// Rate and buyer/vendor names are never included.
const W = 1080;
const PAD = 40;

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Photo did not load"));
    img.src = src;
  });
}

function wrap(ctx: CanvasRenderingContext2D, text: string, maxW: number): string[] {
  const out: string[] = [];
  for (const para of text.split("\n")) {
    if (!para.trim()) {
      out.push("");
      continue;
    }
    let line = "";
    for (const word of para.split(/\s+/)) {
      const test = line ? `${line} ${word}` : word;
      if (ctx.measureText(test).width > maxW && line) {
        out.push(line);
        line = word;
      } else line = test;
    }
    out.push(line);
  }
  return out;
}

async function buildCard(photoSrcs: string[], title: string, description: string): Promise<Blob> {
  const imgs = await Promise.all(photoSrcs.map(loadImage));
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d")!;

  // Photo area - never cropped. Photos go two per row; both photos in a row
  // are scaled to the same height so together they fill the full width.
  // A single photo (or the odd last one) gets the full width on its own.
  const boxes: { img: HTMLImageElement; x: number; y: number; w: number; h: number }[] = [];
  const gap = 10;
  let photoH = 0;
  for (let i = 0; i < imgs.length; i += 2) {
    const row = imgs.slice(i, i + 2);
    const ratios = row.map((im) => im.width / im.height);
    const usable = W - gap * (row.length - 1);
    let h = usable / ratios.reduce((sum, r) => sum + r, 0);
    h = Math.min(h, row.length === 1 ? 1350 : 900);
    const widths = ratios.map((r) => r * h);
    let x = (W - (widths.reduce((sum, w) => sum + w, 0) + gap * (row.length - 1))) / 2;
    row.forEach((img, k) => {
      boxes.push({ img, x, y: photoH, w: widths[k], h });
      x += widths[k] + gap;
    });
    photoH += h + gap;
  }
  if (photoH) photoH -= gap;

  const titleFont = "bold 46px Arial, sans-serif";
  const descFont = "32px Arial, sans-serif";
  ctx.font = titleFont;
  const titleLines = wrap(ctx, title, W - PAD * 2);
  ctx.font = descFont;
  const descLines = description ? wrap(ctx, description, W - PAD * 2) : [];
  const textH = PAD + titleLines.length * 56 + (descLines.length ? 16 + descLines.length * 42 : 0) + PAD;

  canvas.width = W;
  canvas.height = photoH + textH;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  for (const b of boxes) ctx.drawImage(b.img, b.x, b.y, b.w, b.h);

  let y = photoH + PAD;
  ctx.fillStyle = "#0f172a";
  ctx.font = titleFont;
  ctx.textBaseline = "top";
  for (const l of titleLines) {
    ctx.fillText(l, PAD, y);
    y += 56;
  }
  if (descLines.length) {
    y += 16;
    ctx.fillStyle = "#334155";
    ctx.font = descFont;
    for (const l of descLines) {
      ctx.fillText(l, PAD, y);
      y += 42;
    }
  }

  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Could not build the image"))), "image/png")
  );
}

export default function CatalogueShareModal({
  catalogueId,
  itemName,
  description,
  photoUrls,
  onClose,
}: {
  catalogueId: string;
  itemName: string;
  description: string;
  photoUrls: string[];
  onClose: () => void;
}) {
  const [title, setTitle] = useState(itemName.toUpperCase());
  const [desc, setDesc] = useState(description);
  const [picked, setPicked] = useState<boolean[]>(photoUrls.map((_, i) => i < 4));
  const [preview, setPreview] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ ok: boolean; msg: string } | null>(null);

  const chosen = picked.map((p, i) => (p ? i : -1)).filter((i) => i >= 0);
  // Same-origin photo URLs, so the picture can be drawn and copied.
  const srcs = chosen.map((i) => `/api/item-catalogue/${catalogueId}/photo?i=${i}`);
  const srcKey = srcs.join("|");

  // Live preview of exactly what will be pasted.
  useEffect(() => {
    let url = "";
    let cancelled = false;
    const t = setTimeout(() => {
      buildCard(srcKey ? srcKey.split("|") : [], title, desc)
        .then((blob) => {
          if (cancelled) return;
          url = URL.createObjectURL(blob);
          setPreview(url);
        })
        .catch(() => {});
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(t);
      if (url) URL.revokeObjectURL(url);
    };
  }, [srcKey, title, desc]);

  const copy = async () => {
    setBusy(true);
    setStatus(null);
    try {
      const text = `*${title}*${desc ? `\n\n${desc}` : ""}`;
      if (!navigator.clipboard?.write || typeof ClipboardItem === "undefined") {
        throw new Error("This browser cannot copy photos - use Chrome / Edge.");
      }
      // Pass a promise so the browser keeps the click permission while the picture is built.
      await navigator.clipboard.write([
        new ClipboardItem({
          "image/png": buildCard(srcs, title, desc),
          "text/plain": new Blob([text], { type: "text/plain" }),
        }),
      ]);
      setStatus({ ok: true, msg: "Copied! Now open the chat in WhatsApp and press Ctrl+V." });
    } catch (e) {
      setStatus({ ok: false, msg: e instanceof Error ? e.message : "Copy failed" });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[110] flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-slate-900/60" onClick={onClose} />
      <div className="relative bg-white rounded-2xl w-full max-w-3xl shadow-2xl overflow-hidden max-h-[92vh] flex flex-col">
        <div className="bg-[#0f172a] px-5 py-4 text-white flex justify-between items-center">
          <h2 className="font-black uppercase tracking-widest text-xs text-emerald-400">Copy for WhatsApp</h2>
          <button onClick={onClose} className="hover:bg-white/10 p-1.5 rounded-lg">
            <FiX size={18} />
          </button>
        </div>
        <div className="p-5 grid grid-cols-1 md:grid-cols-2 gap-4 overflow-y-auto">
          <div className="flex flex-col gap-3">
            {photoUrls.length > 0 && (
              <div>
                <p className="text-[9px] font-black uppercase text-slate-400 mb-1">Photos (ticked ones are copied)</p>
                <div className="flex flex-wrap gap-2">
                  {photoUrls.map((u, i) => (
                    <label
                      key={i}
                      className={`relative w-16 h-16 rounded-lg overflow-hidden border-2 cursor-pointer ${picked[i] ? "border-emerald-500" : "border-slate-200 opacity-50"}`}
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={u} alt="" className="w-full h-full object-cover" />
                      <input
                        type="checkbox"
                        checked={picked[i]}
                        onChange={(e) => setPicked((p) => p.map((v, j) => (j === i ? e.target.checked : v)))}
                        className="absolute top-1 left-1"
                      />
                    </label>
                  ))}
                </div>
              </div>
            )}
            <div>
              <p className="text-[9px] font-black uppercase text-slate-400 mb-1">Item name</p>
              <input
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                className="w-full border border-slate-200 rounded-lg px-2 py-2 text-xs font-bold focus:outline-none focus:border-emerald-500"
              />
            </div>
            <div>
              <p className="text-[9px] font-black uppercase text-slate-400 mb-1">Description (rate / vendor name is not shared)</p>
              <textarea
                value={desc}
                onChange={(e) => setDesc(e.target.value)}
                className="w-full min-h-28 border border-slate-200 rounded-lg p-2 text-xs focus:outline-none focus:border-emerald-500"
              />
            </div>
            {status && (
              <p className={`text-[11px] font-bold rounded-lg p-2 ${status.ok ? "bg-emerald-50 text-emerald-700" : "bg-rose-50 text-rose-600"}`}>
                {status.msg}
              </p>
            )}
            <button
              onClick={copy}
              disabled={busy}
              className="flex items-center justify-center gap-2 px-4 py-3 rounded-xl text-xs font-black uppercase text-white bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50"
            >
              {status?.ok ? <FiCheck size={15} /> : <FiCopy size={15} />} {busy ? "Copying..." : "Copy (photo + description)"}
            </button>
          </div>
          <div>
            <p className="text-[9px] font-black uppercase text-slate-400 mb-1">How it will paste in WhatsApp</p>
            <div className="border border-slate-200 rounded-xl overflow-hidden bg-slate-50 min-h-40 flex items-center justify-center">
              {preview ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={preview} alt="" className="w-full" />
              ) : (
                <span className="text-[10px] text-slate-400 font-bold">Building preview...</span>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
