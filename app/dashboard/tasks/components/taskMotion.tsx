"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import "./taskMotion.css";
import type { TaskDTO } from "@/lib/tasks/types";
import { ApiError, api } from "./taskUi";

export const CLOSE_MS = 180;
const INTRO_ROWS = 8;

export function prefersReducedMotion() {
  return typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
}

/** Plays the close animation, then calls onClose. Use `closing` to add the tm-closing class. */
export function useAnimatedClose(onClose: () => void) {
  const [closing, setClosing] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  const close = useCallback(() => {
    if (timer.current) return;
    if (prefersReducedMotion()) { onClose(); return; }
    setClosing(true);
    timer.current = setTimeout(onClose, CLOSE_MS);
  }, [onClose]);
  return { closing, close };
}

/**
 * Row entrance only on the first load of a view (not on polling refresh).
 * Call start() when a view begins loading, loaded() when its first data arrived.
 */
export function useRowIntro() {
  const [intro, setIntro] = useState(true);
  const gen = useRef(0);
  const pending = useRef(true);
  const start = useCallback(() => { gen.current++; pending.current = true; setIntro(true); }, []);
  const loaded = useCallback(() => {
    if (!pending.current) return;
    pending.current = false;
    const g = gen.current;
    // Long enough for 8 staggered rows to finish, then new rows from polling come in without motion.
    setTimeout(() => { if (gen.current === g) setIntro(false); }, INTRO_ROWS * 40 + 300);
  }, []);
  const rowProps = useCallback(
    (i: number) => (intro && i < INTRO_ROWS ? { className: "tm-row-in", style: { "--i": i } as React.CSSProperties } : { className: "", style: undefined }),
    [intro]
  );
  return { start, loaded, rowProps };
}

/** Grey placeholder rows while a list loads. */
export function SkeletonRows({ rows = 5 }: { rows?: number }) {
  return (
    <div className="flex flex-col gap-1.5" aria-busy="true" aria-label="Loading tasks">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex items-center gap-3 rounded-xl px-3 py-3 bg-white border border-slate-100 shadow-sm">
          <span className="w-5 h-5 rounded-full bg-slate-200 animate-pulse motion-reduce:animate-none shrink-0" />
          <div className="flex-1 min-w-0 space-y-1.5">
            <div className="h-3 rounded bg-slate-200 animate-pulse motion-reduce:animate-none" style={{ width: `${70 - (i % 3) * 15}%` }} />
            <div className="h-2 w-1/4 rounded bg-slate-100 animate-pulse motion-reduce:animate-none" />
          </div>
        </div>
      ))}
    </div>
  );
}

/* ------------------------------------------------------------ Done + Undo */

const UNDO_MS = 5000;
const FADE_MS = 250;

/**
 * Mark Done with Undo: the row shows the tick and fades out at once, a toast offers Undo for 5 s,
 * and only then is Done sent to the server. A failed save brings the row back with an error.
 * `flushKey` change (view / list switch), unmount or page close sends any Done still waiting.
 */
export function useUndoableDone({ me, notify, onChanged, flushKey }: {
  me: string;
  notify: (msg: string, kind?: "ok" | "err") => void;
  onChanged: () => void;
  flushKey: string;
}) {
  // "fading" for 250ms, then "gone" until a list fetched after the save no longer needs hiding.
  const [leaving, setLeaving] = useState<Record<string, "fading" | "gone">>({});
  const [undo, setUndo] = useState<{ id: string; msg: string } | null>(null);
  const pending = useRef(new Map<string, { task: TaskDTO; timer: ReturnType<typeof setTimeout> }>());
  const committedAt = useRef(new Map<string, number>());

  const forget = (id: string) => setLeaving((m) => { const n = { ...m }; delete n[id]; return n; });

  const commit = useCallback(async (id: string) => {
    const p = pending.current.get(id);
    if (!p) return;
    clearTimeout(p.timer);
    pending.current.delete(id);
    setUndo((u) => (u?.id === id ? null : u));
    try {
      await api(`/api/tasks/${id}/status`, me, { method: "POST", body: { status: "DONE" } });
      committedAt.current.set(id, Date.now());
      onChanged();
    } catch (e) {
      forget(id);
      notify(`"${p.task.title}" was not marked done: ${e instanceof ApiError ? e.message : "Action failed"}`, "err");
    }
  }, [me, onChanged, notify]);

  const commitRef = useRef(commit);
  useEffect(() => { commitRef.current = commit; }, [commit]);
  useEffect(() => {
    const flush = () => [...pending.current.keys()].forEach((id) => commitRef.current(id));
    window.addEventListener("pagehide", flush);
    return () => { window.removeEventListener("pagehide", flush); flush(); };
  }, [flushKey]);

  const markDone = useCallback((t: TaskDTO) => {
    if (pending.current.has(t._id)) return;
    setLeaving((m) => ({ ...m, [t._id]: "fading" }));
    setTimeout(() => setLeaving((m) => (m[t._id] === "fading" ? { ...m, [t._id]: "gone" } : m)), FADE_MS);
    const timer = setTimeout(() => commitRef.current(t._id), UNDO_MS);
    pending.current.set(t._id, { task: t, timer });
    setUndo({ id: t._id, msg: t.requiresVerification ? "Marked done - waiting for verification" : "Completed" });
  }, []);

  const undoDone = useCallback((id: string) => {
    const p = pending.current.get(id);
    if (p) { clearTimeout(p.timer); pending.current.delete(id); }
    forget(id);
    setUndo(null);
  }, []);

  /** Call after a list fetch that started at `startedAt` has been applied. */
  const loadedAt = useCallback((startedAt: number) => {
    const fresh: string[] = [];
    committedAt.current.forEach((at, id) => { if (at <= startedAt) fresh.push(id); });
    if (!fresh.length) return;
    fresh.forEach((id) => committedAt.current.delete(id));
    setLeaving((m) => { const n = { ...m }; fresh.forEach((id) => delete n[id]); return n; });
  }, []);

  const clear = useCallback(() => setLeaving({}), []);

  const toast = undo ? (
    <div key={undo.id} role="status" className="tm-toast fixed bottom-6 left-1/2 -translate-x-1/2 z-[60] overflow-hidden rounded-xl bg-[#0a2540] text-white shadow-xl">
      <div className="flex items-center gap-4 pl-5 pr-2 py-2">
        <span className="text-sm font-bold">{undo.msg}</span>
        <button type="button" onClick={() => undoDone(undo.id)}
          className="text-xs font-black uppercase tracking-wider text-[#ff9933] hover:bg-white/10 rounded-lg px-3 py-1.5 cursor-pointer">Undo</button>
      </div>
      <div className="tm-countdown h-0.5 bg-[#ff9933] origin-left" style={{ animationDuration: `${UNDO_MS}ms` }} />
    </div>
  ) : null;

  return { leaving, markDone, loadedAt, clear, toast };
}
