"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { IconType } from "react-icons";
import Link from "next/link";
import {
  FiBell, FiCalendar, FiCheckCircle, FiRepeat, FiCheckSquare, FiEye, FiGlobe, FiHome, FiLayers, FiMenu, FiPlus, FiRefreshCw, FiSend,
  FiStar, FiSun, FiUser, FiUsers,
} from "react-icons/fi";
import type { SmartView, TaskCountsDTO, TaskListDTO, TaskUserDTO } from "@/lib/tasks/types";
import TaskDrawer from "./components/TaskDrawer";
import ClassicView, { ClassicKey } from "./components/ClassicView";
import TodoView, { SMART_META } from "./components/TodoView";
import ListModal from "./components/ListModal";
import { SkeletonRows } from "./components/taskMotion";
import { NEW_TASK_EVENT, TASK_CREATED_EVENT } from "@/components/GlobalTaskCreate";
import { notifyTasksChanged } from "@/lib/tasks/usePendingTaskCount";
import { ApiError, TaskCtx, api, listTheme, readSessionUser, roleFromSession } from "./components/taskUi";

type Sel =
  | { kind: "smart"; key: SmartView }
  | { kind: "list"; id: string }
  | { kind: "classic"; key: ClassicKey };

const POLL_MS = 30_000;
const SEL_KEY = "oms_tasks_view";

const SMART_NAV: { key: SmartView; icon: IconType; tint: string }[] = [
  { key: "myday", icon: FiSun, tint: "text-sky-600" },
  { key: "important", icon: FiStar, tint: "text-rose-500" },
  { key: "planned", icon: FiCalendar, tint: "text-teal-600" },
  { key: "mine", icon: FiLayers, tint: "text-indigo-600" },
  { key: "completed", icon: FiCheckCircle, tint: "text-emerald-600" },
  { key: "assigned", icon: FiUser, tint: "text-emerald-700" },
  { key: "inbox", icon: FiHome, tint: "text-violet-600" },
];

const CLASSIC_NAV: { key: ClassicKey; label: string; icon: IconType; need?: "manager" | "admin" }[] = [
  { key: "byme", label: "Assigned by me", icon: FiSend },
  { key: "watching", label: "Watching", icon: FiEye },
  { key: "team", label: "Team", icon: FiUsers, need: "manager" },
  { key: "all", label: "Everyone", icon: FiGlobe, need: "admin" },
];

export default function TasksPage() {
  const [me, setMe] = useState<string | null>(null);
  const [sessionRole, setSessionRole] = useState<"admin" | "manager" | "staff">("staff");
  const [users, setUsers] = useState<TaskUserDTO[]>([]);
  const [lists, setLists] = useState<TaskListDTO[]>([]);
  const [counts, setCounts] = useState<TaskCountsDTO | null>(null);
  const [savedSel, setSel] = useState<Sel>({ kind: "smart", key: "myday" });
  const [tick, setTick] = useState(0);
  const [openId, setOpenId] = useState<string | null>(null);
  const [listModal, setListModal] = useState<null | { list?: TaskListDTO }>(null);
  const [navOpen, setNavOpen] = useState(false);
  const [ready, setReady] = useState(false);
  const [toast, setToast] = useState<{ msg: string; kind: "ok" | "err" } | null>(null);

  useEffect(() => {
    const u = readSessionUser();
    if (u) { setMe(u.username); setSessionRole(roleFromSession(u)); }
    // Notification tap: /dashboard/tasks?task=<id> opens that task.
    const fromLink = new URLSearchParams(window.location.search).get("task");
    if (fromLink && /^[0-9a-f]{24}$/i.test(fromLink)) {
      setOpenId(fromLink);
      window.history.replaceState(null, "", "/dashboard/tasks");
    }
    try {
      const saved = JSON.parse(localStorage.getItem(SEL_KEY) || "null");
      if (saved?.kind && (saved.key || saved.id)) setSel(saved);
    } catch { /* ignore */ }
    setReady(true);
  }, []);

  useEffect(() => { if (ready) localStorage.setItem(SEL_KEY, JSON.stringify(savedSel)); }, [savedSel, ready]);

  // Prefer the server-resolved role (DB permissions) over the cached session one.
  const role = users.find((u) => u.username === me)?.role ?? sessionRole;

  const notify = useCallback((msg: string, kind: "ok" | "err" = "ok") => setToast({ msg, kind }), []);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(t);
  }, [toast]);

  const ctx: TaskCtx | null = useMemo(() => (me ? { me, role, users, notify, lists } : null), [me, role, users, notify, lists]);

  const fetchSide = useCallback(async () => {
    if (!me) return;
    try {
      const [c, l] = await Promise.all([
        api<TaskCountsDTO>("/api/tasks/counts", me),
        api<TaskListDTO[]>("/api/task-lists", me),
      ]);
      setCounts(c);
      setLists(l);
    } catch (e) {
      notify(e instanceof ApiError ? e.message : "Lists did not load", "err");
    }
  }, [me, notify]);

  const fetchUsers = useCallback(async () => {
    if (!me) return;
    try { setUsers(await api<TaskUserDTO[]>("/api/tasks/users", me)); } catch { /* assignee list is optional */ }
  }, [me]);

  useEffect(() => { fetchUsers(); fetchSide(); }, [fetchUsers, fetchSide]);

  // Used after every user action, so also tell the navbar badge.
  const refreshAll = useCallback(() => {
    setTick((t) => t + 1);
    fetchSide();
    fetchUsers();
    notifyTasksChanged();
  }, [fetchSide, fetchUsers]);

  // 30 s polling while the tab is visible; refetch immediately when it becomes visible again.
  useEffect(() => {
    const tickFn = () => { if (document.visibilityState === "visible") { setTick((t) => t + 1); fetchSide(); } };
    const id = setInterval(tickFn, POLL_MS);
    document.addEventListener("visibilitychange", tickFn);
    return () => { clearInterval(id); document.removeEventListener("visibilitychange", tickFn); };
  }, [fetchSide]);

  // A task created from the global modal (Alt+N) refreshes everything.
  useEffect(() => {
    window.addEventListener(TASK_CREATED_EVENT, refreshAll);
    return () => window.removeEventListener(TASK_CREATED_EVENT, refreshAll);
  }, [refreshAll]);

  // Plain N (not while typing) opens the full New Task form; Esc closes the drawer.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      const typing = el?.tagName === "INPUT" || el?.tagName === "TEXTAREA" || el?.tagName === "SELECT" || el?.isContentEditable;
      if (e.key === "Escape") return; // the drawer closes itself on Esc (with its close animation)
      if (!typing && !listModal && !e.ctrlKey && !e.metaKey && !e.altKey && e.key.toLowerCase() === "n" && !openId) {
        e.preventDefault();
        window.dispatchEvent(new Event(NEW_TASK_EVENT));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [openId, listModal]);

  // A saved list whose list was deleted / left falls back to My Day; staff never land on Team / Everyone.
  const activeList = savedSel.kind === "list" ? lists.find((l) => l._id === savedSel.id) : undefined;
  const sel: Sel =
    savedSel.kind === "list" && counts && !activeList ? { kind: "smart", key: "myday" }
    : savedSel.kind === "classic" && role === "staff" && (savedSel.key === "team" || savedSel.key === "all") ? { kind: "smart", key: "mine" }
    : savedSel;

  if (!ready) return null;
  if (!me || !ctx) return <div className="p-8"><p className="text-sm font-bold text-red-500">Please log in.</p></div>;

  const choose = (s: Sel) => { setSel(s); setNavOpen(false); };
  const isSel = (s: Sel) => JSON.stringify(s) === JSON.stringify(sel);
  const classicNav = CLASSIC_NAV.filter((c) => !c.need || (c.need === "manager" ? role !== "staff" : role === "admin"));

  const navBtn = (active: boolean) =>
    `w-full flex items-center gap-3 px-3 py-2 rounded-lg text-sm cursor-pointer text-left ${active ? "bg-sky-50 text-[#0a2540] font-black" : "text-slate-700 hover:bg-slate-100 font-semibold"}`;

  const sidebar = (
    <nav className="flex flex-col gap-0.5 p-2">
      {SMART_NAV.map(({ key, icon: Icon, tint }) => {
        const n = key === "completed" ? 0 : counts?.[key as keyof TaskCountsDTO] || 0;
        return (
          <button key={key} type="button" onClick={() => choose({ kind: "smart", key })} className={navBtn(isSel({ kind: "smart", key }))}>
            <Icon className={tint} /> <span className="flex-1 truncate">{SMART_META[key].label}</span>
            {n > 0 && <span className="text-xs font-bold text-slate-500">{n}</span>}
          </button>
        );
      })}

      <div className="my-2 border-t border-slate-200" />
      {lists.map((l) => (
        <button key={l._id} type="button" onClick={() => choose({ kind: "list", id: l._id })} className={navBtn(isSel({ kind: "list", id: l._id }))}>
          <span className={`w-2.5 h-2.5 rounded-full shrink-0 ${listTheme(l.color).dot}`} />
          <span className="flex-1 truncate">{l.name}</span>
          {l.members.length > 1 && <FiUsers className="text-slate-400 shrink-0" size={12} />}
          {l.openCount > 0 && <span className="text-xs font-bold text-slate-500">{l.openCount}</span>}
        </button>
      ))}
      <button type="button" onClick={() => setListModal({})} className="w-full flex items-center gap-3 px-3 py-2 rounded-lg text-sm font-bold text-sky-700 hover:bg-sky-50 cursor-pointer">
        <FiPlus /> New list
      </button>

      <div className="my-2 border-t border-slate-200" />
      <p className="px-3 pb-1 text-[10px] font-black uppercase tracking-widest text-slate-400">Track</p>
      {classicNav.map(({ key, label, icon: Icon }) => (
        <button key={key} type="button" onClick={() => choose({ kind: "classic", key })} className={navBtn(isSel({ kind: "classic", key }))}>
          <Icon className="text-slate-500" /> <span className="flex-1 truncate">{label}</span>
        </button>
      ))}

      <div className="my-2 border-t border-slate-200" />
      {role !== "staff" && (
        <Link href="/dashboard/templates" className={navBtn(false)}>
          <FiRepeat className="text-indigo-600" /> <span className="flex-1 truncate">Fixed tasks</span>
        </Link>
      )}
      <Link href="/dashboard/notifications" className={navBtn(false)}>
        <FiBell className="text-amber-600" /> <span className="flex-1 truncate">Alerts</span>
      </Link>
    </nav>
  );

  const heading =
    sel.kind === "classic" ? CLASSIC_NAV.find((c) => c.key === sel.key)?.label || "Tasks" : null;

  return (
    <div className="tm-scope bg-[#f3f6f9] min-h-full flex">
      {/* Sidebar: fixed column on desktop, slide-over on mobile */}
      <aside className="hidden md:block w-64 shrink-0 border-r border-slate-200 bg-white">
        <div className="sticky top-0 max-h-screen overflow-y-auto">{sidebar}</div>
      </aside>
      {navOpen && (
        <div className="md:hidden fixed inset-0 z-40 bg-black/30" onMouseDown={(e) => e.target === e.currentTarget && setNavOpen(false)}>
          <aside className="w-72 h-full bg-white overflow-y-auto shadow-2xl">{sidebar}</aside>
        </div>
      )}

      <div className="flex-1 min-w-0 p-3 md:p-5 flex flex-col gap-3">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <button type="button" onClick={() => setNavOpen(true)} className="md:hidden p-2.5 rounded-xl bg-white border border-slate-200 cursor-pointer"><FiMenu /></button>
            <div className="bg-[#0a2540] text-white p-2.5 rounded-xl"><FiCheckSquare size={18} /></div>
            <div>
              <h1 className="text-lg font-black uppercase tracking-tight text-[#0a2540]">{heading || "Tasks"}</h1>
              <p className="text-[#ff9933] text-[10px] font-black tracking-widest uppercase">Assign · Track · Follow-up</p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button type="button" onClick={refreshAll} title="Refresh" className="p-2.5 rounded-xl bg-white border border-slate-200 hover:bg-slate-50 cursor-pointer"><FiRefreshCw size={15} /></button>
            <button type="button" onClick={() => window.dispatchEvent(new Event(NEW_TASK_EVENT))} title="Full form with due date, checklist, links"
              className="flex items-center gap-2 bg-[#ff9933] hover:bg-[#f08a24] text-white text-xs font-black uppercase tracking-wider px-4 py-2.5 rounded-xl cursor-pointer">
              <FiPlus /> New Task <kbd className="hidden sm:inline bg-white/25 rounded px-1.5 text-[10px]">Alt+N</kbd>
            </button>
          </div>
        </div>

        <div className="flex-1 max-w-[1500px] w-full">
          {sel.kind === "classic" ? (
            <ClassicView ctx={ctx} view={sel.key} tick={tick} onOpen={setOpenId} onChanged={refreshAll} />
          ) : sel.kind === "list" ? (
            activeList ? (
              <TodoView ctx={ctx} sel={{ kind: "list", list: activeList }} tick={tick} onOpen={setOpenId} onChanged={refreshAll}
                onManageList={(list) => setListModal({ list })} />
            ) : <SkeletonRows />
          ) : (
            <TodoView ctx={ctx} sel={{ kind: "smart", key: sel.key }} tick={tick} onOpen={setOpenId} onChanged={refreshAll}
              onManageList={(list) => setListModal({ list })} />
          )}
        </div>
      </div>

      {openId && <TaskDrawer taskId={openId} ctx={ctx} onClose={() => setOpenId(null)} onChanged={refreshAll} />}
      {listModal && (
        <ListModal
          ctx={ctx}
          list={listModal.list}
          onClose={() => setListModal(null)}
          onSaved={(l) => {
            setListModal(null);
            // Put it in the menu right away so the view does not fall back while the lists reload.
            setLists((prev) => (prev.some((x) => x._id === l._id) ? prev.map((x) => (x._id === l._id ? { ...l, openCount: x.openCount } : x)) : [...prev, l]));
            fetchSide();
            choose({ kind: "list", id: l._id });
          }}
          onGone={() => { setListModal(null); setSel({ kind: "smart", key: "myday" }); refreshAll(); }}
        />
      )}
      {toast && (
        <div key={toast.msg + toast.kind} className={`tm-toast fixed bottom-6 left-1/2 -translate-x-1/2 z-[60] px-5 py-3 rounded-xl text-sm font-bold shadow-xl ${toast.kind === "err" ? "bg-red-600 text-white" : "bg-[#0a2540] text-white"}`}>
          {toast.msg}
        </div>
      )}
    </div>
  );
}
