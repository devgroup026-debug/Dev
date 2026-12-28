"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { FiStar, FiSun, FiX } from "react-icons/fi";
import { formatDate } from "@/lib/formatDate";
import { TASK_PRIORITIES, WAITING_ON, ChecklistItemDTO, TaskActivityDTO, TaskDTO, URGENT_REPEAT_DEFAULT, URGENT_REPEAT_OPTIONS } from "@/lib/tasks/types";
import {
  ApiError, FOLLOWUP_CHIPS, PAUSE_REASONS, PRIORITY_META, STATUS_META, TaskCtx, api, autoPausedNote, fixedBadge, fmtDateKey, fmtDateTime,
  fmtDuration, isNotSeen, isUrgentActive, myDayKeyFor, relativeDue, toLocalInput, workSecondsNow,
} from "./taskUi";
import { useAnimatedClose } from "./taskMotion";

interface Props {
  taskId: string;
  ctx: TaskCtx;
  onClose: () => void;
  /** Called after any successful mutation so the list + stats refetch. */
  onChanged: () => void;
}

type Panel = null | "waiting" | "reject" | "reopen" | "cancel" | "pause";
type ActTab = "all" | "comments" | "system";

const btn = "px-4 py-2 rounded-xl text-[11px] font-black uppercase tracking-wider cursor-pointer disabled:opacity-50";
const field = "w-full p-2 border border-slate-200 rounded-lg text-sm outline-none focus:ring-2 focus:ring-[#ff9933]";

export default function TaskDrawer({ taskId, ctx, onClose, onChanged }: Props) {
  const [task, setTask] = useState<TaskDTO | null>(null);
  const [activities, setActivities] = useState<TaskActivityDTO[]>([]);
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState(false);
  const [busy, setBusy] = useState(false);
  const [panel, setPanel] = useState<Panel>(null);
  const [reason, setReason] = useState("");
  const [waitingOn, setWaitingOn] = useState<string>("BUYER");
  const [nextFollowUp, setNextFollowUp] = useState("");
  const [comment, setComment] = useState("");
  const [tab, setTab] = useState<ActTab>("all");
  const [title, setTitle] = useState("");

  const mgr = ctx.role !== "staff";
  const { closing, close } = useAnimatedClose(onClose);
  const load = useCallback(async () => {
    try {
      const res = await api<{ task: TaskDTO; activities: TaskActivityDTO[] }>(`/api/tasks/${taskId}`, ctx.me);
      setTask(res.task);
      setTitle(res.task.title);
      setActivities(res.activities);
      setError("");
      setConflict(false);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Task did not load");
    }
  }, [taskId, ctx.me]);

  useEffect(() => { setTask(null); setPanel(null); load(); }, [load]);

  // Assignee opening the drawer = seen (once; the server ignores repeats / other users).
  const seenSent = useRef<string | null>(null);
  useEffect(() => {
    if (!task || task.assignee !== ctx.me || task.seenAt || seenSent.current === task._id) return;
    seenSent.current = task._id;
    api<{ task: TaskDTO; seen: boolean }>(`/api/tasks/${task._id}/seen`, ctx.me, { method: "POST" })
      .then((r) => { if (r.seen) { onChanged(); load(); } })
      .catch(() => { /* not critical */ });
  }, [task, ctx.me, onChanged, load]);

  // Live work timer while IN_PROGRESS.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (task?.status !== "IN_PROGRESS") return;
    const id = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(id);
  }, [task?.status]);

  /** Run a mutation, refresh drawer + list, surface 409 with a refresh option. */
  async function run(fn: () => Promise<any>, okMsg?: string) {
    setBusy(true);
    try {
      const res = await fn();
      setPanel(null);
      setReason("");
      await load();
      onChanged();
      // Urgent priority / reassign / reopen may have auto-paused the assignee's running task.
      const note = autoPausedNote(res?.autoPaused) + (res?.alertNote ? `. ${res.alertNote}` : "");
      if (okMsg || note) ctx.notify(`${okMsg || "Done."}${note}`);
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) setConflict(true);
      ctx.notify(e instanceof ApiError ? e.message : "Action failed", "err");
    } finally {
      setBusy(false);
    }
  }

  if (!task) {
    return (
      <Shell onClose={close} closing={closing}>
        {error ? (
          <p className="p-10 text-center text-xs font-black uppercase tracking-widest text-slate-400">{error}</p>
        ) : (
          <div className="p-5 space-y-4" aria-busy="true" aria-label="Loading task">
            <div className="h-3 w-24 rounded bg-slate-200 animate-pulse motion-reduce:animate-none" />
            <div className="h-6 w-3/4 rounded bg-slate-200 animate-pulse motion-reduce:animate-none" />
            <div className="flex gap-2">{[0, 1, 2].map((i) => <div key={i} className="h-8 w-24 rounded-xl bg-slate-100 animate-pulse motion-reduce:animate-none" />)}</div>
            <div className="grid grid-cols-2 gap-3">{[0, 1, 2, 3].map((i) => <div key={i} className="h-10 rounded-lg bg-slate-100 animate-pulse motion-reduce:animate-none" />)}</div>
            <div className="h-24 rounded-xl bg-slate-100 animate-pulse motion-reduce:animate-none" />
          </div>
        )}
      </Shell>
    );
  }

  const own = task.assignee === ctx.me;
  const inList = !!task.listId && !!ctx.lists?.some((l) => l._id === task.listId);
  const canAct = mgr || own || task.assignedBy === ctx.me || inList;
  // Managers and whoever created the task may edit its details.
  const edit = mgr || task.assignedBy === ctx.me;
  const starred = !!task.starredBy?.includes(ctx.me);
  const inMyDay = !!task.myDay?.includes(myDayKeyFor(ctx.me));
  const selfReopen = !task.requiresVerification && canAct;
  const live = task.status !== "CLOSED" && task.status !== "CANCELLED";
  const due = relativeDue(task);
  const post = (path: string, body: any = {}) => api(`/api/tasks/${task._id}/${path}`, ctx.me, { method: "POST", body });
  const patch = (body: any) => api(`/api/tasks/${task._id}`, ctx.me, { method: "PATCH", body: { ...body, expectedUpdatedAt: task.updatedAt } });
  const setStatus = (status: string, extra: any = {}) => run(() => post("status", { status, ...extra }));

  const checklist = task.checklist || [];
  const doneCount = checklist.filter((c) => c.done).length;

  async function toggleItem(item: ChecklistItemDTO) {
    const next = checklist.map((c) => ({ _id: c._id, text: c.text, done: c._id === item._id ? !c.done : c.done }));
    await run(() => patch({ checklist: next }));
    if (next.length && next.every((c) => c.done) && task!.status !== "DONE") {
      ctx.notify("Checklist complete - Mark Done?");
    }
  }

  // Every closed session that ended with a reason = one pause/waiting/cancel stop; the next session's start = resumed.
  const sessions = task.workSessions || [];
  const pauses = sessions
    .map((ss, i) => ({ ss, next: sessions[i + 1] }))
    .filter(({ ss }) => ss.end && ss.pauseReason)
    .map(({ ss, next }) => ({
      reason: ss.pauseReason!,
      at: ss.end!,
      resumedAt: next?.start,
      worked: (new Date(ss.end!).getTime() - new Date(ss.start).getTime()) / 1000,
    }));
  const fixed = fixedBadge(task);

  const filteredActs = activities.filter((a) =>
    tab === "all" ? true : tab === "comments" ? a.type === "COMMENT" : a.type !== "COMMENT"
  );

  return (
    <Shell onClose={close} closing={closing}>
      {/* Header */}
      <div className="p-5 border-b border-slate-100 space-y-3">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <p className="font-mono text-[11px] font-bold text-slate-400">{task.taskNo}</p>
            {edit && live ? (
              <input
                value={title}
                maxLength={200}
                onChange={(e) => setTitle(e.target.value)}
                onBlur={() => title.trim() && title !== task.title && run(() => patch({ title }))}
                className="w-full text-lg font-black text-[#0a2540] bg-transparent border-b border-transparent hover:border-slate-200 focus:border-[#ff9933] outline-none"
              />
            ) : (
              <h2 className="text-lg font-black text-[#0a2540]">{task.title}</h2>
            )}
          </div>
          <button type="button" title={starred ? "Remove importance" : "Mark as important"} disabled={busy}
            onClick={() => run(() => patch({ starred: !starred }))}
            className={`p-1.5 rounded-full hover:bg-slate-100 cursor-pointer shrink-0 ${starred ? "text-amber-500" : "text-slate-400"}`}>
            <FiStar fill={starred ? "currentColor" : "none"} />
          </button>
          <button type="button" onClick={close} className="p-1.5 rounded-full hover:bg-slate-100 cursor-pointer shrink-0"><FiX /></button>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className={`text-[10px] font-black uppercase border rounded-full px-2.5 py-0.5 ${STATUS_META[task.status].cls}`}>{STATUS_META[task.status].label}</span>
          <span className={`text-[10px] font-black uppercase border rounded-full px-2.5 py-0.5 ${PRIORITY_META[task.priority].cls}`}>{PRIORITY_META[task.priority].label}</span>
          <span className={`text-xs font-bold ${due.overdue ? "text-red-600" : "text-slate-500"}`}>{due.text}</span>
          {due.overdue && <span className="text-[10px] font-black uppercase bg-red-600 text-white rounded-full px-2 py-0.5">Overdue</span>}
          {isNotSeen(task) && <span className="text-[10px] font-black uppercase bg-rose-50 text-rose-600 border border-rose-200 rounded-full px-2 py-0.5">Not seen</span>}
          {fixed && (
            <span title="Fixed (repeat) task" className="text-[10px] font-black uppercase border rounded-full px-2.5 py-0.5 bg-indigo-50 text-indigo-700 border-indigo-200">
              {fixed}{task.recurrence?.occurrenceDate ? ` · ${fmtDateKey(task.recurrence.occurrenceDate)}` : ""}
            </span>
          )}
          <button type="button" disabled={busy} onClick={() => run(() => patch({ myDay: !inMyDay }), inMyDay ? "Removed from My Day" : "Added to My Day")}
            className={`ml-auto flex items-center gap-1 text-[10px] font-black uppercase rounded-full px-2.5 py-1 cursor-pointer border ${inMyDay ? "bg-sky-600 text-white border-sky-600" : "bg-white text-slate-600 border-slate-200 hover:bg-slate-50"}`}>
            <FiSun /> {inMyDay ? "In My Day" : "Add to My Day"}
          </button>
        </div>
      </div>

      {isUrgentActive(task) && (
        <div className="mx-5 mt-3 flex items-center gap-2 bg-red-600 text-white rounded-xl px-3 py-2 text-xs font-black">
          <span className="text-base">🚨</span>
          <span>URGENT task - stop other work and do this first</span>
        </div>
      )}

      {conflict && (
        <div className="m-5 mb-0 p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs font-bold text-amber-800 flex items-center justify-between gap-3">
          Someone else updated this task, refresh
          <button type="button" onClick={load} className="bg-amber-500 text-white rounded-lg px-3 py-1 font-black uppercase cursor-pointer">Refresh</button>
        </div>
      )}

      {/* Actions */}
      <div className="p-5 space-y-3 border-b border-slate-100">
        <div className="flex flex-wrap gap-2">
          {canAct && task.status === "OPEN" && <button disabled={busy} onClick={() => setStatus("IN_PROGRESS")} className={`${btn} bg-blue-600 text-white`}>Start</button>}
          {canAct && (task.status === "WAITING" || task.status === "PAUSED") && <button disabled={busy} onClick={() => setStatus("IN_PROGRESS")} className={`${btn} bg-blue-600 text-white`}>▶ Resume</button>}
          {canAct && task.status === "IN_PROGRESS" && (
            <button disabled={busy} onClick={() => { setReason(""); setPanel(panel === "pause" ? null : "pause"); }} className={`${btn} bg-orange-100 text-orange-800`}>⏸ Pause</button>
          )}
          {canAct && (task.status === "OPEN" || task.status === "IN_PROGRESS" || task.status === "PAUSED") && (
            <button disabled={busy} onClick={() => setPanel(panel === "waiting" ? null : "waiting")} className={`${btn} bg-amber-100 text-amber-800`}>Mark Waiting</button>
          )}
          {canAct && (task.status === "OPEN" || task.status === "IN_PROGRESS" || task.status === "PAUSED" || task.status === "WAITING") && (
            <button disabled={busy} onClick={() => setStatus("DONE")} className={`${btn} bg-emerald-600 text-white`}>Mark Done</button>
          )}
          {mgr && task.status === "DONE" && <button disabled={busy} onClick={() => run(() => post("verify"), "Verified and closed")} className={`${btn} bg-emerald-600 text-white`}>Verify & Close</button>}
          {mgr && task.status === "DONE" && <button disabled={busy} onClick={() => setPanel(panel === "reject" ? null : "reject")} className={`${btn} bg-red-100 text-red-700`}>Reject</button>}
          {(mgr || selfReopen) && task.status === "CLOSED" && <button disabled={busy} onClick={() => setPanel(panel === "reopen" ? null : "reopen")} className={`${btn} bg-violet-100 text-violet-700`}>Reopen</button>}
          {mgr && (task.status === "OPEN" || task.status === "IN_PROGRESS" || task.status === "PAUSED" || task.status === "WAITING") && <button disabled={busy} onClick={() => setPanel(panel === "cancel" ? null : "cancel")} className={`${btn} bg-slate-100 text-slate-600`}>Cancel</button>}
        </div>

        {panel === "waiting" && (
          <div className="p-3 rounded-xl bg-amber-50/60 border border-amber-200 space-y-2">
            <select value={waitingOn} onChange={(e) => setWaitingOn(e.target.value)} className={field}>
              {WAITING_ON.map((w) => <option key={w} value={w}>Waiting on: {w}</option>)}
            </select>
            <input type="datetime-local" value={nextFollowUp} onChange={(e) => setNextFollowUp(e.target.value)} className={field} />
            <div className="flex flex-wrap gap-2">
              {FOLLOWUP_CHIPS.map((c) => (
                <button key={c.label} type="button" onClick={() => setNextFollowUp(toLocalInput(c.get()))}
                  className="text-[10px] font-black uppercase bg-white border border-amber-200 hover:bg-amber-100 rounded-full px-3 py-1 cursor-pointer">{c.label}</button>
              ))}
            </div>
            <button
              disabled={busy}
              onClick={() => (nextFollowUp ? setStatus("WAITING", { waitingOn, nextFollowUpAt: new Date(nextFollowUp).toISOString() }) : ctx.notify("Next follow-up date is required", "err"))}
              className={`${btn} bg-amber-500 text-white`}
            >Set Waiting</button>
          </div>
        )}
        {(panel === "reject" || panel === "reopen" || panel === "cancel" || panel === "pause") && (
          <div className={`p-3 rounded-xl border space-y-2 ${panel === "pause" ? "bg-orange-50/60 border-orange-200" : "bg-slate-50 border-slate-200"}`}>
            {panel === "pause" && (
              <div className="flex flex-wrap gap-1.5">
                {PAUSE_REASONS.map((r) => (
                  <button key={r} type="button" onClick={() => setReason(r)}
                    className="text-[10px] font-black uppercase bg-white border border-orange-200 hover:bg-orange-100 rounded-full px-3 py-1 cursor-pointer">{r}</button>
                ))}
              </div>
            )}
            <textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={2} placeholder={panel === "pause" ? "Why pause? (required)" : "Reason (required)"} className={field} />
            <button
              disabled={busy}
              onClick={() => {
                if (!reason.trim()) return ctx.notify("A reason is required", "err");
                if (panel === "cancel") return setStatus("CANCELLED", { reason });
                if (panel === "pause") return setStatus("PAUSED", { reason });
                return run(() => post(panel, { reason }), panel === "reject" ? "Task rejected" : "Task reopened");
              }}
              className={`${btn} bg-[#0a2540] text-white`}
            >{panel === "pause" ? "Confirm pause" : `Confirm ${panel}`}</button>
          </div>
        )}
      </div>

      {/* Details */}
      <div className="p-5 space-y-4 border-b border-slate-100">
        <div className="grid grid-cols-2 gap-3 text-xs">
          <Info label="Assignee">
            {edit && live ? (
              <select
                value={task.assignee}
                disabled={busy}
                onChange={(e) => e.target.value !== task.assignee && run(() => post("assign", { assignee: e.target.value }), "Reassigned")}
                className={field}
              >
                {!ctx.users.some((u) => u.username === task.assignee) && <option value={task.assignee}>{task.assignee}</option>}
                {ctx.users.filter((u) => u.assignable || u.username === task.assignee).map((u) => (
                  <option key={u.username} value={u.username}>{u.username} ({u.openCount} open)</option>
                ))}
              </select>
            ) : <b>{task.assignee}</b>}
          </Info>
          <Info label="Assigned by"><b>{task.assignedBy}</b></Info>
          <Info label="Due">
            {edit && live ? (
              <div className="flex gap-1">
                {/* Date only: the task is due by the end of that day (11:59 PM). */}
                <input
                  type="date"
                  defaultValue={task.dueAt ? toLocalInput(new Date(task.dueAt)).slice(0, 10) : ""}
                  key={task.updatedAt}
                  onChange={(e) => {
                    const v = e.target.value;
                    // Ignore half-typed years (0002...) while the user types the date by hand.
                    if (!v || v.slice(0, 4) < "2000" || (task.dueAt && toLocalInput(new Date(task.dueAt)).slice(0, 10) === v)) return;
                    run(() => patch({ dueAt: new Date(`${v}T23:59`).toISOString() }));
                  }}
                  className={field}
                />
                {task.dueAt && (
                  <button type="button" title="Remove due date" disabled={busy} onClick={() => run(() => patch({ dueAt: null }))}
                    className="px-2 rounded-lg border border-slate-200 text-slate-500 hover:bg-slate-50 cursor-pointer"><FiX /></button>
                )}
              </div>
            ) : <b>{task.dueAt ? formatDate(task.dueAt) : "No due date"}</b>}
          </Info>
          <Info label="Priority">
            {edit && live ? (
              <select value={task.priority} disabled={busy} onChange={(e) => run(() => patch({ priority: e.target.value }))} className={field}>
                {TASK_PRIORITIES.map((p) => <option key={p} value={p}>{p}</option>)}
              </select>
            ) : <b>{task.priority}</b>}
            {task.priority === "URGENT" && (
              <div className="mt-1.5 flex items-center gap-1.5">
                <span className="text-[10px] font-black uppercase text-red-600 whitespace-nowrap">Remind every</span>
                {edit && live ? (
                  <select value={task.urgentRepeatMins || URGENT_REPEAT_DEFAULT} disabled={busy}
                    onChange={(e) => run(() => patch({ urgentRepeatMins: Number(e.target.value) }))} className={field}>
                    {URGENT_REPEAT_OPTIONS.map((o) => <option key={o.mins} value={o.mins}>{o.label}</option>)}
                  </select>
                ) : (
                  <b className="text-red-700">{URGENT_REPEAT_OPTIONS.find((o) => o.mins === (task.urgentRepeatMins || URGENT_REPEAT_DEFAULT))?.label}</b>
                )}
              </div>
            )}
          </Info>
          <Info label="List">
            {edit && live ? (
              <select value={task.listId || ""} disabled={busy} onChange={(e) => run(() => patch({ listId: e.target.value || null }), "Moved")} className={field}>
                <option value="">Tasks (no list)</option>
                {task.listId && !ctx.lists?.some((l) => l._id === task.listId) && <option value={task.listId}>(other list)</option>}
                {(ctx.lists || []).map((l) => <option key={l._id} value={l._id}>{l.name}</option>)}
              </select>
            ) : <b>{ctx.lists?.find((l) => l._id === task.listId)?.name || (task.listId ? "Shared list" : "Tasks")}</b>}
          </Info>
          {task.firm && <Info label="Firm"><b>{task.firm}</b></Info>}
          <Info label="Verification"><b>{task.requiresVerification ? "Required" : "Not required"}</b></Info>
          {task.status === "WAITING" && (
            <>
              <Info label="Waiting on"><b>{task.waitingOn}</b></Info>
              <Info label="Next follow-up"><b>{fmtDateTime(task.nextFollowUpAt)}</b></Info>
            </>
          )}
          {task.closedAt && <Info label="Closed"><b>{fmtDateTime(task.closedAt)} by {task.closedBy}</b></Info>}
        </div>

        {/* Work time */}
        <div className="rounded-2xl border border-slate-200 p-3 space-y-2">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
            <Info label="Started at"><b>{task.startedAt ? fmtDateTime(task.startedAt) : "-"}</b></Info>
            <Info label="Completed at"><b>{task.completedAt ? fmtDateTime(task.completedAt) : "-"}</b></Info>
            <Info label="Work time">
              <b className={task.status === "IN_PROGRESS" ? "text-emerald-600" : ""}>
                {fmtDuration(workSecondsNow(task, now))}{task.status === "IN_PROGRESS" ? " ●" : ""}
              </b>
            </Info>
            <Info label="Seen">
              {task.seenAt ? <b>{fmtDateTime(task.seenAt)}</b> : <b className={isNotSeen(task) ? "text-rose-600" : "text-slate-400"}>{isNotSeen(task) ? "Not seen" : "-"}</b>}
            </Info>
          </div>
          {pauses.length > 0 && (
            <div>
              <p className="text-[10px] font-black uppercase tracking-widest text-slate-400 mb-1">Pause / break history</p>
              <ul className="space-y-1">
                {pauses.map((p, i) => (
                  <li key={i} className="text-[11px] text-slate-600 flex justify-between gap-2">
                    <span><b className="text-orange-700">⏸ {p.reason}</b> · after {fmtDuration(p.worked)} of work</span>
                    <span className="text-slate-400 whitespace-nowrap">{fmtDateTime(p.at)}{p.resumedAt ? ` → ${fmtDateTime(p.resumedAt)}` : ""}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>

        {(task.watchers?.length > 0) && (
          <p className="text-xs text-slate-500"><b className="uppercase tracking-widest text-[10px]">Watchers:</b> {task.watchers.join(", ")}</p>
        )}

        {Object.values(task.links || {}).some(Boolean) && (
          <div className="flex flex-wrap gap-1.5">
            {Object.entries(task.links).filter(([k, v]) => v && !k.endsWith("Id")).map(([k, v]) => {
              // Order / bid / bill open their page in a new tab (search there for the number).
              const page = k === "gemOrderNo" ? "/dashboard/orders/orders" : k === "bidNo" ? "/dashboard/gem-bids" : k === "billNo" ? "/dashboard/account/bills" : k === "sheetName" ? "/dashboard/gem-sync" : "";
              const label = `${k.replace(/([A-Z])/g, " $1").toLowerCase()}: ${v}`;
              const cls = "text-[10px] font-bold bg-sky-50 text-sky-700 border border-sky-100 rounded-full px-2.5 py-1";
              return page ? (
                <a key={k} href={page} target="_blank" rel="noreferrer" title="Open page" className={`${cls} hover:bg-sky-100 underline`}>{label} ↗</a>
              ) : <span key={k} className={cls}>{label}</span>;
            })}
          </div>
        )}

        {task.description && <p className="text-sm text-slate-700 whitespace-pre-wrap">{task.description}</p>}

        {checklist.length > 0 && (
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <p className="text-[10px] font-black uppercase tracking-widest text-slate-500">Checklist</p>
              <p className="text-[10px] font-bold text-slate-500">{doneCount}/{checklist.length}</p>
            </div>
            <div className="h-1.5 bg-slate-100 rounded-full overflow-hidden mb-2">
              <div className="h-full bg-emerald-500 transition-all" style={{ width: `${(doneCount / checklist.length) * 100}%` }} />
            </div>
            <div className="space-y-1">
              {checklist.map((c) => (
                <label key={c._id} className={`flex items-center gap-2 text-sm ${canAct && live ? "cursor-pointer" : "opacity-70"}`}>
                  <input type="checkbox" checked={c.done} disabled={busy || !canAct || !live} onChange={() => toggleItem(c)} />
                  <span className={c.done ? "line-through text-slate-400" : "text-slate-700"}>{c.text}</span>
                </label>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Activity */}
      <div className="p-5 space-y-3">
        <div className="flex gap-1.5">
          {(["all", "comments", "system"] as ActTab[]).map((t) => (
            <button key={t} type="button" onClick={() => setTab(t)}
              className={`text-[10px] font-black uppercase tracking-wider rounded-full px-3 py-1 cursor-pointer ${tab === t ? "bg-[#0a2540] text-white" : "bg-slate-100 text-slate-600"}`}>{t}</button>
          ))}
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!comment.trim()) return;
            run(() => post("comments", { text: comment }).then(() => setComment("")));
          }}
          className="flex gap-2"
        >
          <input value={comment} onChange={(e) => setComment(e.target.value)} maxLength={2000} placeholder="Write a comment... (@username to mention)" className={field} />
          <button disabled={busy || !comment.trim()} className={`${btn} bg-[#ff9933] text-white shrink-0`}>Post</button>
        </form>

        <ul className="space-y-2">
          {filteredActs.map((a) => (
            <li key={a._id} className={`text-xs rounded-xl p-3 border ${a.type === "COMMENT" ? "bg-sky-50/50 border-sky-100" : "bg-slate-50 border-slate-100"}`}>
              <div className="flex justify-between gap-2 text-[10px] font-bold text-slate-400">
                <span className="uppercase tracking-wider">{a.by || "system"} · {a.type.replace(/_/g, " ")}</span>
                <span>{fmtDateTime(a.createdAt)}</span>
              </div>
              {a.text && <p className="mt-1 text-slate-700 whitespace-pre-wrap">{a.text}</p>}
            </li>
          ))}
          {!filteredActs.length && <li className="text-xs text-slate-400 font-bold">Nothing</li>}
        </ul>
      </div>
    </Shell>
  );
}

function Shell({ children, onClose, closing }: { children: React.ReactNode; onClose: () => void; closing: boolean }) {
  // Esc closes with the same animation as the X button.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className={`tm-overlay fixed inset-0 z-40 flex justify-end bg-black/30 ${closing ? "tm-closing" : ""}`} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <aside className="tm-drawer w-full max-w-xl bg-white h-full overflow-y-auto shadow-2xl">{children}</aside>
    </div>
  );
}

function Info({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <p className="text-[10px] font-black uppercase tracking-widest text-slate-400 mb-0.5">{label}</p>
      <div className="text-slate-800">{children}</div>
    </div>
  );
}
