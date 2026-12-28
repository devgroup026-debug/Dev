"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FiCheck, FiChevronDown, FiChevronRight, FiList, FiMoreHorizontal, FiPlus, FiStar, FiSun, FiUsers } from "react-icons/fi";
import type { SmartView, TaskDTO, TaskListDTO } from "@/lib/tasks/types";
import { ACTIVE_STATUSES } from "@/lib/tasks/types";
import { ApiError, PRIORITY_META, TaskCtx, api, fixedBadge, isNotSeen, isUrgentActive, listTheme, myDayKeyFor, relativeDue } from "./taskUi";
import { SkeletonRows, useRowIntro, useUndoableDone } from "./taskMotion";

type RowAnim = { className: string; style?: React.CSSProperties };

export type TodoSel = { kind: "smart"; key: SmartView } | { kind: "list"; list: TaskListDTO };

export const SMART_META: Record<SmartView, { label: string; color: string }> = {
  myday: { label: "My Day", color: "blue" },
  important: { label: "Important", color: "rose" },
  planned: { label: "Planned", color: "teal" },
  mine: { label: "All", color: "indigo" },
  completed: { label: "Completed", color: "emerald" },
  assigned: { label: "Assigned to me", color: "emerald" },
  inbox: { label: "Tasks", color: "violet" },
};

interface Props {
  ctx: TaskCtx;
  sel: TodoSel;
  tick: number;
  onOpen: (id: string) => void;
  onChanged: () => void;
  /** Open the list settings / members window. */
  onManageList: (list: TaskListDTO) => void;
}

const LIMIT = 200;

export default function TodoView({ ctx, sel, tick, onOpen, onChanged, onManageList }: Props) {
  const { me, notify } = ctx;
  const view = sel.kind === "list" ? "list" : sel.key;
  const listId = sel.kind === "list" ? sel.list._id : "";
  const isCompletedView = view === "completed";
  const theme = listTheme(sel.kind === "list" ? sel.list.color : SMART_META[sel.key].color);
  const title = sel.kind === "list" ? sel.list.name : SMART_META[sel.key].label;

  const [open, setOpen] = useState<TaskDTO[]>([]);
  const [done, setDone] = useState<TaskDTO[]>([]);
  const [doneTotal, setDoneTotal] = useState(0);
  const [showDone, setShowDone] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const { start: introStart, loaded: introLoaded, rowProps } = useRowIntro();
  const { leaving, markDone, loadedAt, clear: clearLeaving, toast: undoToast } = useUndoableDone({ me, notify, onChanged, flushKey: `${view}|${listId}` });

  const query = useCallback((extra: Record<string, string>) => {
    const sp = new URLSearchParams({ view, limit: String(LIMIT), ...extra });
    if (listId) sp.set("listId", listId);
    return `/api/tasks?${sp}`;
  }, [view, listId]);

  const load = useCallback(async () => {
    const startedAt = Date.now();
    try {
      // Planned is sorted by due date (overdue first); the rest show newest first, like To Do.
      const sort = view === "planned" ? "" : "newest";
      const [a, b] = await Promise.all([
        isCompletedView ? Promise.resolve({ tasks: [], total: 0 }) : api<{ tasks: TaskDTO[]; total: number }>(query({ done: "0", ...(sort ? { sort } : {}) }), me),
        api<{ tasks: TaskDTO[]; total: number }>(query({ done: "1", sort: "completed", limit: isCompletedView ? String(LIMIT) : "50" }), me),
      ]);
      setOpen(a.tasks);
      setDone(b.tasks);
      setDoneTotal(b.total);
      loadedAt(startedAt);
    } catch (e) {
      notify(e instanceof ApiError ? e.message : "Tasks did not load", "err");
    } finally {
      setLoading(false);
      introLoaded();
    }
  }, [query, view, isCompletedView, me, notify, introLoaded, loadedAt]);

  useEffect(() => { setLoading(true); setOpen([]); setDone([]); clearLeaving(); introStart(); }, [view, listId, introStart, clearLeaving]);
  useEffect(() => { load(); }, [load, tick]);

  const listName = useCallback(
    (id?: string | null) => (id ? ctx.lists?.find((l) => l._id === id)?.name || "" : "Tasks"),
    [ctx.lists]
  );

  async function toggleDone(t: TaskDTO) {
    if (ACTIVE_STATUSES.includes(t.status)) { markDone(t); return; }
    setBusyId(t._id);
    try {
      if (t.status === "CLOSED") {
        await api(`/api/tasks/${t._id}/reopen`, me, { method: "POST", body: { reason: "Marked as not completed" } });
      } else if (t.status === "DONE") {
        notify("This task is waiting for manager verification - open it to see more", "err");
        return;
      }
      onChanged();
    } catch (e) {
      notify(e instanceof ApiError ? e.message : "Action failed", "err");
    } finally {
      setBusyId(null);
    }
  }

  async function toggleStar(t: TaskDTO) {
    const starred = !!t.starredBy?.includes(me);
    // Optimistic: flip the star right away, then refresh.
    const flip = (arr: TaskDTO[]) => arr.map((x) => x._id === t._id
      ? { ...x, starredBy: starred ? (x.starredBy || []).filter((u) => u !== me) : [...(x.starredBy || []), me] }
      : x);
    setOpen(flip);
    setDone(flip);
    try {
      await api(`/api/tasks/${t._id}`, me, { method: "PATCH", body: { starred: !starred } });
      onChanged();
    } catch (e) {
      notify(e instanceof ApiError ? e.message : "Action failed", "err");
      load();
    }
  }

  const visibleOpen = open.filter((t) => leaving[t._id] !== "gone");
  const today = new Intl.DateTimeFormat("en-IN", { weekday: "long", day: "numeric", month: "long", timeZone: "Asia/Kolkata" }).format(new Date());

  return (
    <div className="flex flex-col gap-3 min-h-full">
      {/* Banner */}
      <div className={`rounded-2xl bg-gradient-to-r ${theme.bg} text-white px-5 py-4 flex items-start justify-between gap-3 shadow-sm`}>
        <div className="min-w-0">
          <h2 className="text-2xl font-black tracking-tight truncate flex items-center gap-2">
            {view === "myday" ? <FiSun /> : sel.kind === "list" ? <FiList /> : null} {title}
          </h2>
          {view === "myday" && <p className="text-xs font-bold text-white/85 mt-0.5">{today}</p>}
          {sel.kind === "list" && <p className="text-[11px] font-bold text-white/80 mt-0.5">Owner: {sel.list.owner}</p>}
        </div>
        {sel.kind === "list" && (
          <div className="flex items-center gap-2 shrink-0">
            <button type="button" onClick={() => onManageList(sel.list)} title="Members"
              className="flex items-center gap-1.5 bg-white/20 hover:bg-white/30 rounded-xl px-3 py-2 text-xs font-black cursor-pointer">
              <FiUsers /> {sel.list.members.length}
            </button>
            <button type="button" onClick={() => onManageList(sel.list)} title="List options"
              className="bg-white/20 hover:bg-white/30 rounded-xl p-2 cursor-pointer"><FiMoreHorizontal /></button>
          </div>
        )}
      </div>

      {/* Open tasks */}
      {!isCompletedView && (
        <div className="flex flex-col gap-1.5">
          {visibleOpen.map((t, i) => (
            <TaskRow key={t._id} t={t} me={me} busy={busyId === t._id} showList={sel.kind !== "list"} listName={listName}
              leaving={!!leaving[t._id]} anim={rowProps(i)}
              onOpen={onOpen} onToggle={toggleDone} onStar={toggleStar} />
          ))}
          {!visibleOpen.length && (loading ? <SkeletonRows /> : (
            <p className="py-10 text-center text-xs font-black uppercase tracking-widest text-slate-400">
              {view === "myday" ? "Nothing in My Day yet - add a task below" : "No open tasks"}
            </p>
          ))}
        </div>
      )}

      {/* Completed */}
      {(isCompletedView || doneTotal > 0) && (
        <div className="flex flex-col gap-1.5">
          {!isCompletedView && (
            <button type="button" onClick={() => setShowDone(!showDone)}
              className="self-start flex items-center gap-1.5 bg-white/80 border border-slate-200 rounded-lg px-3 py-1.5 text-xs font-black text-slate-600 cursor-pointer hover:bg-white">
              {showDone ? <FiChevronDown /> : <FiChevronRight />} Completed {doneTotal}
            </button>
          )}
          {(isCompletedView || showDone) && done.map((t, i) => (
            <TaskRow key={t._id} t={t} me={me} busy={busyId === t._id} showList={sel.kind !== "list"} listName={listName}
              anim={isCompletedView ? rowProps(i) : undefined}
              onOpen={onOpen} onToggle={toggleDone} onStar={toggleStar} />
          ))}
          {isCompletedView && !done.length && (loading ? <SkeletonRows /> : (
            <p className="py-10 text-center text-xs font-black uppercase tracking-widest text-slate-400">No completed tasks</p>
          ))}
        </div>
      )}

      <div className="flex-1" />

      {!isCompletedView && <QuickAdd ctx={ctx} sel={sel} onCreated={onChanged} />}

      {undoToast}
    </div>
  );
}

/* --------------------------------------------------------------------- row */

function TaskRow({ t, me, busy, showList, listName, leaving = false, anim, onOpen, onToggle, onStar }: {
  t: TaskDTO;
  /** Just marked Done: tick shows at once and the row fades out. */
  leaving?: boolean;
  anim?: RowAnim;
  me: string;
  busy: boolean;
  showList: boolean;
  listName: (id?: string | null) => string;
  onOpen: (id: string) => void;
  onToggle: (t: TaskDTO) => void;
  onStar: (t: TaskDTO) => void;
}) {
  const active = ACTIVE_STATUSES.includes(t.status);
  const completed = leaving || t.status === "CLOSED" || t.status === "DONE";
  const due = relativeDue(t);
  const starred = !!t.starredBy?.includes(me);
  const inMyDay = !!t.myDay?.includes(myDayKeyFor(me));
  const checklist = t.checklist || [];
  const ticks = checklist.filter((c) => c.done).length;
  const ln = showList ? listName(t.listId) : "";

  const meta: React.ReactNode[] = [];
  if (inMyDay) meta.push(<span key="d" className="flex items-center gap-1"><FiSun size={11} /> My Day</span>);
  if (ln) meta.push(<span key="l">{ln}</span>);
  if (checklist.length) meta.push(<span key="c">{ticks} of {checklist.length}</span>);
  if (t.dueAt) meta.push(<span key="due" className={due.overdue ? "text-red-600 font-black" : ""}>{due.text}</span>);
  if (t.status === "IN_PROGRESS") meta.push(<span key="ip" className="text-blue-600 font-black">In progress</span>);
  if (t.status === "PAUSED") meta.push(<span key="pa" className="text-orange-600 font-black">⏸ Paused</span>);
  if (isNotSeen(t)) meta.push(<span key="ns" className="text-rose-600 font-black">Not seen</span>);
  const fixed = fixedBadge(t);
  if (fixed) meta.push(<span key="fx" className="text-indigo-600">{fixed}</span>);
  if (t.status === "DONE") meta.push(<span key="v" className="text-amber-600 font-black">Waiting for verification</span>);
  if (t.status === "WAITING") meta.push(<span key="w" className="text-amber-600">Waiting on {t.waitingOn}</span>);
  if (t.priority === "HIGH" || (t.priority === "URGENT" && !active)) meta.push(<span key="p" className={`border rounded-full px-1.5 ${PRIORITY_META[t.priority].cls}`}>{PRIORITY_META[t.priority].label}</span>);

  return (
    <div onClick={() => onOpen(t._id)} style={anim?.style}
      className={`${anim?.className || ""} ${leaving ? "tm-row-out" : ""} group flex items-center gap-3 rounded-xl px-3 py-2.5 shadow-sm border cursor-pointer ${isUrgentActive(t) ? "bg-red-50 hover:bg-red-100/70 border-red-300 border-l-4 border-l-red-600" : "bg-white hover:bg-slate-50 border-slate-100"}`}>
      <button type="button" disabled={busy || t.status === "CANCELLED"} title={active ? "Mark as completed" : "Mark as not completed"}
        onClick={(e) => { e.stopPropagation(); onToggle(t); }}
        className={`shrink-0 w-5 h-5 rounded-full border-2 flex items-center justify-center cursor-pointer
          ${completed ? "bg-emerald-500 border-emerald-500 text-white" : "border-slate-400 text-transparent hover:text-slate-400"} ${busy ? "opacity-40" : ""}`}>
        <FiCheck size={12} strokeWidth={4} />
      </button>
      <div className="min-w-0 flex-1">
        <p className={`text-sm truncate ${completed ? "line-through text-slate-400" : "text-[#0a2540] font-semibold"}`}>
          {isUrgentActive(t) && <span className="mr-1.5 text-[10px] font-black uppercase bg-red-600 text-white rounded px-1.5 py-0.5 align-middle">🚨 Urgent</span>}
          {t.title}
        </p>
        {meta.length > 0 && (
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-slate-500 mt-0.5">
            {meta.map((m, i) => <span key={i} className="flex items-center gap-2">{i > 0 && <span className="text-slate-300">•</span>}{m}</span>)}
          </div>
        )}
      </div>
      {/* Who the task is with - big and on the right so it can be read at a glance. */}
      {t.assignee !== me ? (
        <span title={`Assigned to ${t.assignee}`} className="shrink-0 max-w-[12rem] truncate text-base font-black text-indigo-700 bg-indigo-50 border border-indigo-100 rounded-lg px-3 py-1">
          {t.assignee}
        </span>
      ) : t.assignedBy !== me ? (
        <span title={`Given by ${t.assignedBy}`} className="shrink-0 max-w-[12rem] truncate text-base font-black text-emerald-700 bg-emerald-50 border border-emerald-100 rounded-lg px-3 py-1">
          <span className="text-[11px] font-bold text-emerald-600 mr-1">from</span>{t.assignedBy}
        </span>
      ) : null}
      <button type="button" title={starred ? "Remove importance" : "Mark as important"}
        onClick={(e) => { e.stopPropagation(); onStar(t); }}
        className={`shrink-0 p-1.5 rounded-full hover:bg-slate-100 cursor-pointer ${starred ? "text-amber-500" : "text-slate-300 group-hover:text-slate-400"}`}>
        <FiStar fill={starred ? "currentColor" : "none"} />
      </button>
    </div>
  );
}

/* ---------------------------------------------------------------- quick add */

function QuickAdd({ ctx, sel, onCreated }: { ctx: TaskCtx; sel: TodoSel; onCreated: () => void }) {
  const { me, notify, users } = ctx;
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [hi, setHi] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  // Who can be @mentioned: list members in a shared list, else people I may assign to.
  const candidates = useMemo(() => {
    const names = sel.kind === "list"
      ? sel.list.members
      : users.filter((u) => u.assignable).map((u) => u.username);
    return [...new Set(names)].filter((n) => n !== me).sort((a, b) => a.localeCompare(b));
  }, [sel, users, me]);

  const mention = /(^|\s)@([\w.-]*)$/.exec(text);
  const suggestions = mention ? candidates.filter((n) => n.toLowerCase().startsWith(mention[2].toLowerCase())).slice(0, 8) : [];

  function pick(name: string) {
    setText(text.replace(/(^|\s)@([\w.-]*)$/, `$1@${name} `));
    setHi(0);
    inputRef.current?.focus();
  }

  async function submit() {
    // The first @name that matches a known person becomes the assignee; the rest is the title.
    let assignee = me;
    let title = text;
    for (const m of text.matchAll(/(^|\s)@([\w.-]+)/g)) {
      const hit = candidates.find((n) => n.toLowerCase() === m[2].toLowerCase());
      if (hit) { assignee = hit; title = text.replace(m[0], m[1]); break; }
    }
    title = title.replace(/\s+/g, " ").trim();
    if (!title) return;
    setBusy(true);
    try {
      await api("/api/tasks", me, {
        method: "POST",
        body: {
          title,
          assignee,
          priority: "NORMAL",
          requiresVerification: false,
          listId: sel.kind === "list" ? sel.list._id : null,
          myDay: sel.kind === "smart" && sel.key === "myday",
          important: sel.kind === "smart" && sel.key === "important",
        },
      });
      setText("");
      notify(assignee === me ? "Task added" : `Task added and assigned to ${assignee}`);
      onCreated();
    } catch (e) {
      notify(e instanceof ApiError ? e.message : "Task was not added", "err");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="sticky bottom-0 pb-1 pt-2 bg-gradient-to-t from-[#f3f6f9] via-[#f3f6f9] to-transparent">
      <div className="relative">
        {suggestions.length > 0 && (
          <ul className="tm-pop origin-bottom-left absolute bottom-full mb-1 left-0 w-64 bg-white border border-slate-200 rounded-xl shadow-xl overflow-hidden z-20">
            {suggestions.map((n, i) => (
              <li key={n}>
                <button type="button" onMouseDown={(e) => { e.preventDefault(); pick(n); }}
                  className={`w-full text-left px-3 py-2 text-sm font-bold cursor-pointer ${i === hi ? "bg-sky-50 text-sky-700" : "text-slate-700 hover:bg-slate-50"}`}>
                  @{n}
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className="flex items-center gap-3 bg-white rounded-xl px-3 py-3 shadow-sm border border-slate-200 focus-within:ring-2 focus-within:ring-[#ff9933]">
          <FiPlus className="text-slate-500 shrink-0" />
          <input
            ref={inputRef}
            value={text}
            disabled={busy}
            maxLength={220}
            onChange={(e) => { setText(e.target.value); setHi(0); }}
            onKeyDown={(e) => {
              if (suggestions.length) {
                if (e.key === "ArrowDown") { e.preventDefault(); setHi((hi + 1) % suggestions.length); return; }
                if (e.key === "ArrowUp") { e.preventDefault(); setHi((hi - 1 + suggestions.length) % suggestions.length); return; }
                if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); pick(suggestions[hi]); return; }
              }
              if (e.key === "Enter") { e.preventDefault(); submit(); }
            }}
            placeholder="Add a task. Type @ to assign it to someone."
            className="flex-1 bg-transparent outline-none text-sm text-slate-800 placeholder:text-slate-400"
          />
          {text.trim() && (
            <button type="button" disabled={busy} onClick={submit}
              className="text-[11px] font-black uppercase tracking-wider bg-[#ff9933] text-white rounded-lg px-3 py-1.5 cursor-pointer disabled:opacity-50">Add</button>
          )}
        </div>
      </div>
    </div>
  );
}
