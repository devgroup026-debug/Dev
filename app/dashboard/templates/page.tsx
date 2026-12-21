"use client";
import { useCallback, useEffect, useState } from "react";
import { FiRepeat, FiPlus, FiEdit2, FiTrash2 } from "react-icons/fi";
import type { TaskListDTO, TaskTemplateDTO, TaskUserDTO } from "@/lib/tasks/types";
import { describeRecurrence } from "@/lib/tasks/recurrence";
import { notifyTasksChanged } from "@/lib/tasks/usePendingTaskCount";
import { ApiError, PRIORITY_META, api, readSessionUser } from "../tasks/components/taskUi";
import TemplateModal from "./TemplateModal";

// Fixed (repeat) work: admin + manager (the API checks). Each occurrence becomes a
// normal task per assignee, optionally inside a shared list.

export default function TemplatesPage() {
  const [rows, setRows] = useState<TaskTemplateDTO[]>([]);
  const [users, setUsers] = useState<TaskUserDTO[]>([]);
  const [lists, setLists] = useState<TaskListDTO[]>([]);
  const [me, setMe] = useState("");
  const [editing, setEditing] = useState<TaskTemplateDTO | "new" | null>(null);
  const [msg, setMsg] = useState<{ text: string; err?: boolean } | null>(null);
  const [loaded, setLoaded] = useState(false);

  const load = useCallback(async () => {
    const who = readSessionUser()?.username || "";
    setMe(who);
    try {
      const [t, u, l] = await Promise.all([
        api<{ templates: TaskTemplateDTO[] }>("/api/templates", who),
        api<TaskUserDTO[]>("/api/tasks/users", who),
        api<TaskListDTO[]>("/api/task-lists", who),
      ]);
      setRows(t.templates);
      setUsers(u);
      setLists(l);
    } catch (e) {
      setMsg({ text: e instanceof ApiError ? e.message : "Fixed tasks did not load", err: true });
    } finally {
      setLoaded(true);
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  const listName = (id: string | null) => (id ? lists.find((l) => l._id === id)?.name ?? "Shared list" : "");

  async function toggleActive(t: TaskTemplateDTO) {
    try {
      const r = await api<{ created: number }>(`/api/templates/${t._id}`, me, { method: "PATCH", body: { active: !t.active, expectedUpdatedAt: t.updatedAt } });
      setMsg({ text: `${t.active ? "Turned off" : "Turned on"}${r.created ? ` · ${r.created} task(s) created now` : ""}` });
      if (r.created) notifyTasksChanged();
      load();
    } catch (e) {
      setMsg({ text: e instanceof ApiError ? e.message : "Update failed", err: true });
    }
  }

  async function remove(t: TaskTemplateDTO) {
    if (!confirm(`Delete the fixed task "${t.title}"?\nTasks already created stay; no new ones will be made.`)) return;
    try {
      await api(`/api/templates/${t._id}`, me, { method: "DELETE" });
      setMsg({ text: "Fixed task deleted" });
      load();
    } catch (e) {
      setMsg({ text: e instanceof ApiError ? e.message : "Delete failed", err: true });
    }
  }

  return (
    <>
      <div className="p-4 md:p-8 bg-[#f3f6f9] min-h-screen">
        <div className="max-w-6xl mx-auto flex flex-col gap-6">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-4">
              <div className="bg-[#0a2540] text-white p-4 rounded-2xl"><FiRepeat size={22} /></div>
              <div>
                <h1 className="text-2xl font-black uppercase tracking-tight text-[#0a2540]">Fixed Tasks</h1>
                <p className="text-[#ff9933] text-[10px] font-black tracking-widest uppercase">Daily · Weekly · Monthly · Yearly templates</p>
              </div>
            </div>
            <button type="button" onClick={() => setEditing("new")} className="flex items-center gap-2 bg-[#ff9933] hover:bg-[#f08a24] text-white text-xs font-black uppercase tracking-wider px-4 py-2.5 rounded-xl cursor-pointer">
              <FiPlus /> New
            </button>
          </div>

          {msg && (
            <p className={`text-xs font-bold rounded-xl p-3 border ${msg.err ? "text-red-600 bg-red-50 border-red-200" : "text-emerald-700 bg-emerald-50 border-emerald-200"}`}>{msg.text}</p>
          )}

          <div className="bg-white rounded-2xl border border-slate-200 overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-[#0a2540] text-white">
                <tr className="text-[10px] font-black uppercase tracking-widest text-left">
                  <th className="px-3 py-3">Title</th>
                  <th className="px-3 py-3">Schedule</th>
                  <th className="px-3 py-3">Who</th>
                  <th className="px-3 py-3">By</th>
                  <th className="px-3 py-3">Active</th>
                  <th className="px-3 py-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((t) => (
                  <tr key={t._id} className={`border-t border-slate-100 ${t.active ? "" : "opacity-50"}`}>
                    <td className="px-3 py-2.5">
                      <p className="font-bold text-[#0a2540]">{t.title}</p>
                      <div className="flex gap-1 mt-1">
                        <span className={`text-[9px] font-black uppercase border rounded-full px-1.5 py-0.5 ${PRIORITY_META[t.priority].cls}`}>{PRIORITY_META[t.priority].label}</span>
                        {t.checklist.length > 0 && <span className="text-[9px] font-bold text-slate-500 bg-slate-100 rounded px-1.5 py-0.5">{t.checklist.length} steps</span>}
                      </div>
                    </td>
                    <td className="px-3 py-2.5 text-xs font-bold text-indigo-700">
                      {describeRecurrence(t.recurrence)}
                      <span className="block text-[10px] text-slate-500 font-bold">Due {t.dueTime}</span>
                    </td>
                    <td className="px-3 py-2.5 text-xs text-slate-600 max-w-[260px]">
                      {t.listId && (
                        <span className="inline-block mr-1 mb-1 text-[10px] font-black bg-sky-50 text-sky-700 border border-sky-200 rounded px-1.5 py-0.5">{listName(t.listId)}</span>
                      )}
                      {t.assignees.join(", ")}
                    </td>
                    <td className="px-3 py-2.5 text-xs text-slate-500">{t.createdBy}</td>
                    <td className="px-3 py-2.5">
                      <button type="button" disabled={!t.editable} onClick={() => toggleActive(t)} title={t.editable ? "On/Off" : "Only the creator or an admin can change this"}
                        className={`relative w-10 h-5 rounded-full transition-colors cursor-pointer disabled:cursor-not-allowed ${t.active ? "bg-emerald-500" : "bg-slate-300"}`}>
                        <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white transition-all ${t.active ? "left-5" : "left-0.5"}`} />
                      </button>
                    </td>
                    <td className="px-3 py-2.5 text-right whitespace-nowrap">
                      {t.editable && (
                        <>
                          <button type="button" onClick={() => setEditing(t)} title="Edit" className="p-2 rounded-lg hover:bg-slate-100 cursor-pointer"><FiEdit2 size={14} /></button>
                          <button type="button" onClick={() => remove(t)} title="Delete" className="p-2 rounded-lg hover:bg-red-50 text-red-600 cursor-pointer"><FiTrash2 size={14} /></button>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
                {!rows.length && (
                  <tr><td colSpan={6} className="p-8 text-center text-xs font-black uppercase tracking-widest text-slate-400">{loaded ? "No fixed tasks yet - press New" : "Loading..."}</td></tr>
                )}
              </tbody>
            </table>
          </div>
          <p className="text-[11px] text-slate-500">
            Tasks are created automatically every night (cron) and when someone opens the app. A day&apos;s task is never created twice.
            Unfinished older ones stay open and show as overdue.
          </p>
        </div>
      </div>

      {editing && (
        <TemplateModal
          template={editing === "new" ? null : editing}
          me={me}
          users={users}
          lists={lists}
          onClose={() => setEditing(null)}
          onSaved={(text) => { setEditing(null); setMsg({ text }); notifyTasksChanged(); load(); }}
        />
      )}
    </>
  );
}
