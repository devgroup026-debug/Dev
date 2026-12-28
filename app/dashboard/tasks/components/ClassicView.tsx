"use client";
import { useCallback, useEffect, useState } from "react";
import {
  TASK_CATEGORIES, TASK_PRIORITIES, TASK_STATUSES, TaskDTO, TaskStatKey, TaskSummaryDTO,
} from "@/lib/tasks/types";
import TaskStatsRow from "./TaskStatsRow";
import TaskTable from "./TaskTable";
import { useRowIntro, useUndoableDone } from "./taskMotion";
import { ApiError, CATEGORY_LABEL, TaskCtx, api } from "./taskUi";

/** Manager-style views (table + stats + filters + bulk), kept from the earlier Tasks page. */
export type ClassicKey = "my" | "watching" | "byme" | "team" | "all";

const PAGE_SIZE = 50;
const BULK_MAX = 50;
const selectCls = "p-2 border border-slate-200 rounded-xl text-xs font-bold bg-white outline-none focus:ring-2 focus:ring-[#ff9933]";

interface Props {
  ctx: TaskCtx;
  view: ClassicKey;
  /** Bumped by the page to force a refetch (polling, created task, drawer change). */
  tick: number;
  onOpen: (id: string) => void;
  onChanged: () => void;
}

export default function ClassicView({ ctx, view, tick, onOpen, onChanged }: Props) {
  const { me, users, notify } = ctx;
  const mgr = ctx.role !== "staff";
  const [tasks, setTasks] = useState<TaskDTO[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [summary, setSummary] = useState<TaskSummaryDTO | null>(null);
  const [loading, setLoading] = useState(true);
  const { loaded: introLoaded, rowProps } = useRowIntro();
  const { leaving, markDone, loadedAt, toast: undoToast } = useUndoableDone({ me, notify, onChanged, flushKey: view });
  const [stat, setStat] = useState<TaskStatKey | null>(null);
  const [q, setQ] = useState("");
  const [debouncedQ, setDebouncedQ] = useState("");
  const [status, setStatus] = useState("");
  const [priority, setPriority] = useState("");
  const [firm, setFirm] = useState("");
  const [category, setCategory] = useState("");
  const [assignee, setAssignee] = useState("");
  const [overdueOnly, setOverdueOnly] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [firms, setFirms] = useState<string[]>([]);

  useEffect(() => {
    const t = setTimeout(() => setDebouncedQ(q), 300);
    return () => clearTimeout(t);
  }, [q]);

  // Any filter change goes back to page 1 and clears the bulk selection.
  useEffect(() => { setPage(1); setSelected(new Set()); }, [view, stat, debouncedQ, status, priority, firm, category, assignee, overdueOnly]);

  const fetchAll = useCallback(async () => {
    const sp = new URLSearchParams({ view, page: String(page), limit: String(PAGE_SIZE) });
    if (stat) sp.set("stat", stat);
    if (debouncedQ) sp.set("q", debouncedQ);
    if (status) sp.set("status", status);
    if (priority) sp.set("priority", priority);
    if (firm) sp.set("firm", firm);
    if (category) sp.set("category", category);
    if (assignee) sp.set("assignee", assignee);
    if (overdueOnly) sp.set("overdue", "true");
    const startedAt = Date.now();
    try {
      const [list, sum] = await Promise.all([
        api<{ tasks: TaskDTO[]; total: number }>(`/api/tasks?${sp}`, me),
        api<TaskSummaryDTO>(`/api/tasks/summary?view=${view}`, me),
      ]);
      setTasks(list.tasks);
      setTotal(list.total);
      setSummary(sum);
      setFirms((prev) => [...new Set([...prev, ...list.tasks.map((t) => t.firm).filter(Boolean)])].sort());
      loadedAt(startedAt);
    } catch (e) {
      notify(e instanceof ApiError ? e.message : "Tasks did not load", "err");
    } finally {
      setLoading(false);
      introLoaded();
    }
  }, [me, view, page, stat, debouncedQ, status, priority, firm, category, assignee, overdueOnly, notify, introLoaded, loadedAt]);

  useEffect(() => { fetchAll(); }, [fetchAll, tick]);

  async function quick(task: TaskDTO, action: "start" | "done" | "verify") {
    // Done: tick + fade at once, saved after the 5 s Undo window.
    if (action === "done") { markDone(task); return; }
    try {
      if (action === "verify") await api(`/api/tasks/${task._id}/verify`, me, { method: "POST", body: {} });
      else await api(`/api/tasks/${task._id}/status`, me, { method: "POST", body: { status: action === "start" ? "IN_PROGRESS" : "DONE" } });
      onChanged();
    } catch (e) {
      notify(e instanceof ApiError ? e.message : "Action failed", "err");
    }
  }

  async function bulk(kind: "assign" | "priority", value: string) {
    if (!value) return;
    const ids = [...selected];
    if (ids.length > BULK_MAX) return notify(`Max ${BULK_MAX} tasks at a time`, "err");
    let ok = 0;
    const failed: string[] = [];
    for (const id of ids) {
      try {
        if (kind === "assign") await api(`/api/tasks/${id}/assign`, me, { method: "POST", body: { assignee: value } });
        else await api(`/api/tasks/${id}`, me, { method: "PATCH", body: { priority: value } });
        ok++;
      } catch (e) {
        failed.push(e instanceof ApiError ? e.message : "error");
      }
    }
    notify(`${ok} updated${failed.length ? `, ${failed.length} fail (${failed[0]})` : ""}`, failed.length ? "err" : "ok");
    setSelected(new Set());
    onChanged();
  }

  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const hasFilters = !!(stat || q || status || priority || firm || category || assignee || overdueOnly);
  const clearFilters = () => { setStat(null); setQ(""); setStatus(""); setPriority(""); setFirm(""); setCategory(""); setAssignee(""); setOverdueOnly(false); };

  return (
    <div className="flex flex-col gap-4">
      <TaskStatsRow summary={summary} active={stat} onSelect={setStat} />

      <div className="flex flex-wrap items-center gap-2">
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search task no, title, buyer, order..." className={`${selectCls} w-64`} />
        <select value={status} onChange={(e) => setStatus(e.target.value)} className={selectCls}>
          <option value="">All status</option>
          {TASK_STATUSES.map((s) => <option key={s} value={s}>{s.replace(/_/g, " ")}</option>)}
        </select>
        <select value={priority} onChange={(e) => setPriority(e.target.value)} className={selectCls}>
          <option value="">All priority</option>
          {TASK_PRIORITIES.map((p) => <option key={p} value={p}>{p}</option>)}
        </select>
        {/* Firm is no longer set on new tasks; only offer the filter if older tasks carry one. */}
        {(firms.length > 0 || firm) && (
          <select value={firm} onChange={(e) => setFirm(e.target.value)} className={`${selectCls} hidden xl:block`}>
            <option value="">All firms</option>
            {firms.map((f) => <option key={f} value={f}>{f}</option>)}
          </select>
        )}
        <select value={category} onChange={(e) => setCategory(e.target.value)} className={`${selectCls} hidden xl:block`}>
          <option value="">All categories</option>
          {TASK_CATEGORIES.map((c) => <option key={c} value={c}>{CATEGORY_LABEL(c)}</option>)}
        </select>
        {mgr && (
          <select value={assignee} onChange={(e) => setAssignee(e.target.value)} className={selectCls}>
            <option value="">All assignees</option>
            {users.map((u) => <option key={u.username} value={u.username}>{u.username}</option>)}
          </select>
        )}
        <label className="flex items-center gap-1.5 text-xs font-bold text-red-600 cursor-pointer select-none">
          <input type="checkbox" checked={overdueOnly} onChange={(e) => setOverdueOnly(e.target.checked)} /> Overdue only
        </label>
        {hasFilters && <button type="button" onClick={clearFilters} className="text-[10px] font-black uppercase tracking-wider text-slate-500 underline cursor-pointer">Clear filters</button>}
      </div>

      {mgr && selected.size > 0 && (
        <div className="flex flex-wrap items-center gap-3 bg-[#0a2540] text-white rounded-2xl px-4 py-3">
          <p className="text-xs font-black uppercase tracking-wider">{selected.size} selected</p>
          <select defaultValue="" onChange={(e) => { bulk("assign", e.target.value); e.target.value = ""; }} className="p-1.5 rounded-lg text-xs font-bold text-slate-800">
            <option value="">Reassign to...</option>
            {users.filter((u) => u.assignable).map((u) => <option key={u.username} value={u.username}>{u.username} ({u.openCount})</option>)}
          </select>
          <select defaultValue="" onChange={(e) => { bulk("priority", e.target.value); e.target.value = ""; }} className="p-1.5 rounded-lg text-xs font-bold text-slate-800">
            <option value="">Set priority...</option>
            {TASK_PRIORITIES.map((p) => <option key={p} value={p}>{p}</option>)}
          </select>
          <button type="button" onClick={() => setSelected(new Set())} className="text-[10px] font-black uppercase underline cursor-pointer ml-auto">Clear</button>
        </div>
      )}

      <TaskTable
        tasks={tasks.filter((t) => leaving[t._id] !== "gone")}
        leaving={leaving}
        ctx={ctx}
        loading={loading}
        selectable={mgr}
        selected={selected}
        onToggle={(id) => setSelected((prev) => { const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n; })}
        onToggleAll={(checked) => setSelected(checked ? new Set(tasks.map((t) => t._id)) : new Set())}
        onOpen={onOpen}
        onQuick={quick}
        rowProps={rowProps}
      />

      <div className="flex items-center justify-between text-xs font-bold text-slate-500">
        <span>{total} task{total === 1 ? "" : "s"}</span>
        {pages > 1 && (
          <div className="flex items-center gap-2">
            <button type="button" disabled={page <= 1} onClick={() => setPage(page - 1)} className="px-3 py-1.5 rounded-lg bg-white border border-slate-200 disabled:opacity-40 cursor-pointer">Prev</button>
            <span>{page} / {pages}</span>
            <button type="button" disabled={page >= pages} onClick={() => setPage(page + 1)} className="px-3 py-1.5 rounded-lg bg-white border border-slate-200 disabled:opacity-40 cursor-pointer">Next</button>
          </div>
        )}
      </div>
      {undoToast}
    </div>
  );
}
