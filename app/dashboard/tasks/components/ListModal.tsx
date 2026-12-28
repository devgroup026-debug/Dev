"use client";
import { useMemo, useState } from "react";
import { FiTrash2, FiX } from "react-icons/fi";
import type { TaskListDTO } from "@/lib/tasks/types";
import { ApiError, LIST_THEME, TaskCtx, api } from "./taskUi";
import { useAnimatedClose } from "./taskMotion";

interface Props {
  ctx: TaskCtx;
  /** Edit this list; leave out to create a new one. */
  list?: TaskListDTO;
  onClose: () => void;
  /** After create / update. Gets the saved list. */
  onSaved: (list: TaskListDTO) => void;
  /** After delete or leave. */
  onGone: () => void;
}

const btn = "px-4 py-2 rounded-xl text-[11px] font-black uppercase tracking-wider cursor-pointer disabled:opacity-50";

export default function ListModal({ ctx, list, onClose: closeNow, onSaved, onGone }: Props) {
  const { closing, close: onClose } = useAnimatedClose(closeNow);
  const { me, notify } = ctx;
  const creating = !list;
  const canManage = creating || !!list?.canManage;
  const owner = list?.owner || me;
  const [name, setName] = useState(list?.name || "");
  const [color, setColor] = useState(list?.color || "blue");
  const [members, setMembers] = useState<string[]>(list?.members || [me]);
  const [search, setSearch] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const people = useMemo(() => {
    const all = [...new Set([...ctx.users.map((u) => u.username), ...members])];
    const q = search.trim().toLowerCase();
    return all.filter((n) => !q || n.toLowerCase().includes(q)).sort((a, b) => a.localeCompare(b));
  }, [ctx.users, members, search]);

  const toggle = (n: string) => {
    if (n === owner) return;
    setMembers((m) => (m.includes(n) ? m.filter((x) => x !== n) : [...m, n]));
  };

  async function call(fn: () => Promise<any>) {
    setBusy(true);
    try {
      return await fn();
    } catch (e) {
      notify(e instanceof ApiError ? e.message : "Action failed", "err");
      return null;
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    if (!name.trim()) return notify("List name is required", "err");
    const res = await call(() =>
      creating
        ? api<{ list: TaskListDTO }>("/api/task-lists", me, { method: "POST", body: { name, color, members } })
        : api<{ list: TaskListDTO }>(`/api/task-lists/${list!._id}`, me, { method: "PATCH", body: { name, color, members } })
    );
    if (res?.list) {
      notify(creating ? "List created" : "List saved");
      onSaved(res.list);
    }
  }

  async function remove() {
    const res = await call(() => api<{ movedTasks: number }>(`/api/task-lists/${list!._id}`, me, { method: "DELETE" }));
    if (res) {
      notify(`List deleted${res.movedTasks ? ` - ${res.movedTasks} task(s) moved to Tasks` : ""}`);
      onGone();
    }
  }

  async function leave() {
    const res = await call(() => api(`/api/task-lists/${list!._id}`, me, { method: "PATCH", body: { leave: true } }));
    if (res) {
      notify("You left the list");
      onGone();
    }
  }

  return (
    <div className={`tm-overlay fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 ${closing ? "tm-closing" : ""}`} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="tm-modal w-full max-w-md bg-white rounded-2xl shadow-2xl flex flex-col max-h-[90vh]">
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-100">
          <h3 className="text-sm font-black uppercase tracking-wider text-[#0a2540]">{creating ? "New list" : canManage ? "List settings" : "List members"}</h3>
          <button type="button" onClick={onClose} className="p-1.5 rounded-full hover:bg-slate-100 cursor-pointer"><FiX /></button>
        </div>

        <div className="p-5 space-y-4 overflow-y-auto">
          {canManage ? (
            <>
              <div>
                <p className="text-[10px] font-black uppercase tracking-widest text-slate-500 mb-1">Name</p>
                <input autoFocus value={name} maxLength={60} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && save()}
                  placeholder="e.g. ORDER GROUP" className="w-full p-2.5 border border-slate-200 rounded-xl text-sm font-bold outline-none focus:ring-2 focus:ring-[#ff9933]" />
              </div>
              <div>
                <p className="text-[10px] font-black uppercase tracking-widest text-slate-500 mb-1">Colour</p>
                <div className="flex flex-wrap gap-2">
                  {Object.entries(LIST_THEME).map(([k, v]) => (
                    <button key={k} type="button" title={k} onClick={() => setColor(k)}
                      className={`w-8 h-8 rounded-full bg-gradient-to-br ${v.bg} cursor-pointer ${color === k ? "ring-2 ring-offset-2 ring-[#0a2540]" : ""}`} />
                  ))}
                </div>
              </div>
            </>
          ) : (
            <p className="text-sm font-black text-[#0a2540]">{list?.name} <span className="text-xs font-bold text-slate-400">· owner {owner}</span></p>
          )}

          <div>
            <p className="text-[10px] font-black uppercase tracking-widest text-slate-500 mb-1">Members ({members.length})</p>
            {canManage ? (
              <>
                <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search people..."
                  className="w-full p-2 mb-2 border border-slate-200 rounded-lg text-xs outline-none focus:ring-2 focus:ring-[#ff9933]" />
                <div className="max-h-60 overflow-y-auto border border-slate-100 rounded-xl divide-y divide-slate-50">
                  {people.map((n) => (
                    <label key={n} className={`flex items-center gap-2 px-3 py-2 text-sm ${n === owner ? "opacity-70" : "cursor-pointer hover:bg-slate-50"}`}>
                      <input type="checkbox" checked={members.includes(n)} disabled={n === owner} onChange={() => toggle(n)} />
                      <span className="font-bold text-slate-700">{n}</span>
                      {n === owner && <span className="text-[10px] font-black uppercase text-slate-400">owner</span>}
                    </label>
                  ))}
                </div>
                <p className="text-[11px] text-slate-400 mt-1">Members see every task in this list, can add tasks and tick them off.</p>
              </>
            ) : (
              <div className="flex flex-wrap gap-1.5">
                {members.map((n) => (
                  <span key={n} className="text-xs font-bold bg-slate-100 text-slate-700 rounded-full px-2.5 py-1">{n}{n === owner ? " (owner)" : ""}</span>
                ))}
              </div>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 px-5 py-4 border-t border-slate-100">
          {!creating && canManage && (
            confirmDelete ? (
              <button type="button" disabled={busy} onClick={remove} className={`${btn} bg-red-600 text-white`}>Yes, delete list</button>
            ) : (
              <button type="button" disabled={busy} onClick={() => setConfirmDelete(true)} className={`${btn} bg-red-50 text-red-600 flex items-center gap-1.5`}>
                <FiTrash2 /> Delete
              </button>
            )
          )}
          {!creating && owner !== me && members.includes(me) && (
            <button type="button" disabled={busy} onClick={leave} className={`${btn} bg-slate-100 text-slate-600`}>Leave list</button>
          )}
          <div className="flex-1" />
          <button type="button" onClick={onClose} className={`${btn} bg-slate-100 text-slate-600`}>{canManage ? "Cancel" : "Close"}</button>
          {canManage && <button type="button" disabled={busy} onClick={save} className={`${btn} bg-[#ff9933] text-white`}>{creating ? "Create" : "Save"}</button>}
        </div>
        {confirmDelete && <p className="px-5 pb-4 -mt-2 text-[11px] font-bold text-red-600">Tasks in this list are kept and move back to &quot;Tasks&quot;.</p>}
      </div>
    </div>
  );
}
