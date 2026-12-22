"use client";
import { useCallback, useEffect, useState } from "react";
import { FiBell, FiClock, FiSmartphone, FiUsers } from "react-icons/fi";
import { formatDateTime } from "@/lib/formatDate";
import { PushState, disablePush, enablePush, getPushState, isIOS } from "@/lib/notify/client";

// Every user: alert notifications on this device + test button.
// Admin: work hours (reminders only inside them, except urgent), and Team alerts -
// only an admin can turn a person's alerts off / on (team members cannot turn them off).

interface Settings {
  pushConfigured: boolean;
  vapidPublicKey: string;
  devices: number;
  isAdmin: boolean;
  offByAdmin?: boolean;
  team?: { username: string; devices: number; lastOkAt: string | null; off: boolean }[];
  work: { workStartHour: number; workEndHour: number; workingDays: number[] };
}

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const HOURS = Array.from({ length: 25 }, (_, h) => h);
const hourLabel = (h: number) => (h === 24 ? "12 AM (midnight)" : `${h % 12 || 12} ${h < 12 ? "AM" : "PM"}`);
const card = "bg-white rounded-2xl border border-slate-200 p-5 space-y-3";
const btn = "px-4 py-2 rounded-xl text-[11px] font-black uppercase tracking-wider cursor-pointer disabled:opacity-50";
const input = "p-2.5 border border-slate-200 rounded-xl outline-none focus:ring-2 focus:ring-blue-500 text-sm";

const PUSH_TEXT: Record<PushState, string> = {
  on: "✅ Alerts are ON on this device",
  off: "Alerts are OFF on this device",
  denied: "⛔ The browser blocked notifications - address bar 🔒 → Notifications → Allow, then refresh",
  "needs-install": "📱 iPhone/iPad: in Safari tap Share ⬆️ → 'Add to Home Screen', then open this page from the Home Screen app",
  unsupported: "This browser does not support alerts (use Chrome / Edge / Firefox / the Safari Home Screen app)",
};

const ALERTS = [
  "🆕 You got a new task",
  "🚨 Urgent task (always, even outside work hours)",
  "🔁 Urgent task still pending (again every 10 min - 5 hr, work hours only)",
  "✅ Task done (to the person who gave it, and the manager when it needs verifying)",
  "❌ Task rejected / 🔁 reopened (to the person doing it)",
  "💬 New comment (to the giver and the doer)",
  "⏰ Task due in 30 min",
  "🔴 Task overdue (also to the giver / manager)",
  "👀 Task not opened for 30 min",
  "📞 Follow-up time",
  "📊 7 PM daily summary (admin)",
];

async function call(path: string, method = "GET", body?: any) {
  const res = await fetch(path, { method, cache: "no-store", headers: body ? { "content-type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) { window.location.href = "/login"; throw new Error("Please log in"); }
  if (!res.ok) throw new Error(data.error || "Request failed");
  return data;
}

export default function NotificationsPage() {
  const [s, setS] = useState<Settings | null>(null);
  const [push, setPush] = useState<PushState | null>(null);
  const [work, setWork] = useState<Settings["work"] | null>(null);
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState<{ text: string; err?: boolean } | null>(null);

  const load = useCallback(async () => {
    const d: Settings = await call("/api/notifications/settings");
    setS(d);
    setWork(d.work);
    setPush(await getPushState());
  }, []);

  useEffect(() => { load().catch((e) => setMsg({ text: e.message, err: true })); }, [load]);

  async function run(key: string, fn: () => Promise<any>, ok?: string) {
    setBusy(key); setMsg(null);
    try {
      const r = await fn();
      setMsg({ text: r?.message || ok || "Done" });
      await load();
    } catch (e: any) {
      setMsg({ text: e?.message || "Failed", err: true });
      setPush(await getPushState());
    } finally {
      setBusy("");
    }
  }

  if (!s || !work) {
    return <p className="p-10 text-center text-xs font-black uppercase tracking-widest text-slate-400">{msg?.text || "Loading..."}</p>;
  }

  return (
    <div className="p-4 md:p-8 bg-[#f3f6f9] min-h-full">
      <div className="max-w-3xl mx-auto flex flex-col gap-5">
        <div className="flex items-center gap-4">
          <div className="bg-[#0a2540] text-white p-4 rounded-2xl"><FiBell size={22} /></div>
          <div>
            <h1 className="text-2xl font-black uppercase tracking-tight text-[#0a2540]">Alerts</h1>
            <p className="text-[#ff9933] text-[10px] font-black tracking-widest uppercase">Phone / computer notifications · Work hours</p>
          </div>
        </div>

        {msg && (
          <p className={`text-xs font-bold rounded-xl p-3 border ${msg.err ? "text-red-600 bg-red-50 border-red-200" : "text-emerald-700 bg-emerald-50 border-emerald-200"}`}>{msg.text}</p>
        )}

        {/* Alerts on this device */}
        <section className={card}>
          <h2 className="flex items-center gap-2 text-xs font-black uppercase tracking-wider text-[#0a2540]"><FiSmartphone /> Alerts on this phone / computer</h2>
          {!s.pushConfigured ? (
            <p className="text-xs font-bold text-amber-700 bg-amber-50 border border-amber-200 rounded-xl p-3">
              Alerts are not set up on the server yet. Admin: add the VAPID keys to .env.local / Vercel, then restart / redeploy.
            </p>
          ) : (
            <>
              <p className="text-sm font-bold text-slate-700">{push ? PUSH_TEXT[push] : "..."}</p>
              {s.offByAdmin && (
                <p className="text-xs font-bold text-red-700 bg-red-50 border border-red-200 rounded-xl p-3">
                  ⛔ An admin has turned your alerts off. Ask the admin to turn them on again.
                </p>
              )}
              <p className="text-[11px] text-slate-500">Alerts are ON on {s.devices} of your device(s). Turn them on separately on each phone / computer.</p>
              <div className="flex flex-wrap gap-2">
                {push === "off" && (
                  <button type="button" disabled={!!busy} onClick={() => run("push", () => enablePush(s.vapidPublicKey), "Alerts turned on ✅")} className={`${btn} bg-[#0a2540] text-white`}>
                    {busy === "push" ? "..." : "Turn on notifications"}
                  </button>
                )}
                {push === "on" && s.isAdmin && (
                  <button type="button" disabled={!!busy} onClick={() => run("push", disablePush, "Alerts turned off on this device")} className={`${btn} bg-slate-100 text-slate-700`}>
                    Turn off
                  </button>
                )}
                <button type="button" disabled={!!busy || !s.devices} onClick={() => run("tpush", () => call("/api/notifications/test", "POST", {}))} className={`${btn} bg-[#ff9933]/15 text-[#c2410c] border border-[#ff9933]/40`}>
                  {busy === "tpush" ? "..." : "Send test alert"}
                </button>
              </div>
              {!s.isAdmin && <p className="text-[11px] text-slate-500">Only an admin can turn alerts off.</p>}
              {isIOS() && <p className="text-[11px] text-slate-500">iPhone: needs iOS 16.4+, and the app must be opened from the Home Screen.</p>}
            </>
          )}
          <div className="pt-2 border-t border-slate-100">
            <p className="text-[10px] font-black uppercase tracking-wider text-slate-400 mb-1">When alerts come</p>
            <ul className="text-xs text-slate-600 space-y-0.5">{ALERTS.map((a) => <li key={a}>{a}</li>)}</ul>
          </div>
        </section>

        {/* Team alerts (admin) */}
        {s.isAdmin && s.team && (
          <section className={card}>
            <h2 className="flex items-center gap-2 text-xs font-black uppercase tracking-wider text-[#0a2540]"><FiUsers /> Team alerts</h2>
            <p className="text-[11px] text-slate-500">
              Only you (admin) can turn a person&apos;s alerts off or on. &quot;No device&quot; = that person has not turned alerts on on any phone / computer yet.
            </p>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="text-left text-[10px] font-black uppercase tracking-wider text-slate-400 border-b border-slate-100">
                    <th className="py-2 pr-2">User</th>
                    <th className="py-2 pr-2">Devices</th>
                    <th className="py-2 pr-2">Last alert delivered</th>
                    <th className="py-2 text-right">Alerts</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {s.team.map((u) => (
                    <tr key={u.username}>
                      <td className="py-2 pr-2 font-bold text-slate-800">{u.username}</td>
                      <td className="py-2 pr-2">
                        {u.devices ? <span className="font-bold text-emerald-700">{u.devices}</span> : <span className="text-amber-600 font-bold">No device</span>}
                      </td>
                      <td className="py-2 pr-2 text-slate-500">{u.lastOkAt ? formatDateTime(u.lastOkAt) : "—"}</td>
                      <td className="py-2 text-right">
                        <button
                          type="button"
                          disabled={!!busy}
                          onClick={() =>
                            run(`user-${u.username}`, () => call("/api/notifications/settings", "PATCH", { userAlerts: { username: u.username, off: !u.off } }),
                              `Alerts ${u.off ? "turned on" : "turned off"} for ${u.username}`)
                          }
                          className={`${btn} ${u.off ? "bg-red-50 text-red-700 border border-red-200" : "bg-emerald-50 text-emerald-700 border border-emerald-200"}`}
                          title={u.off ? "Alerts are OFF - click to turn on" : "Alerts are ON - click to turn off"}
                        >
                          {busy === `user-${u.username}` ? "..." : u.off ? "OFF" : "ON"}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}

        {/* Work hours */}
        <section className={card}>
          <h2 className="flex items-center gap-2 text-xs font-black uppercase tracking-wider text-[#0a2540]"><FiClock /> Work hours (IST)</h2>
          <p className="text-[11px] text-slate-500">Reminders go out only in these hours. 🚨 Urgent task alerts always go.</p>
          <div className="flex flex-wrap items-center gap-2 text-sm font-bold text-slate-700">
            <select disabled={!s.isAdmin} value={work.workStartHour} onChange={(e) => setWork({ ...work, workStartHour: Number(e.target.value) })} className={`${input} bg-white`}>
              {HOURS.slice(0, 24).map((h) => <option key={h} value={h}>{hourLabel(h)}</option>)}
            </select>
            to
            <select disabled={!s.isAdmin} value={work.workEndHour} onChange={(e) => setWork({ ...work, workEndHour: Number(e.target.value) })} className={`${input} bg-white`}>
              {HOURS.slice(1).map((h) => <option key={h} value={h}>{hourLabel(h)}</option>)}
            </select>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {DAYS.map((d, i) => {
              const on = work.workingDays.includes(i);
              return (
                <button key={d} type="button" disabled={!s.isAdmin}
                  onClick={() => setWork({ ...work, workingDays: on ? work.workingDays.filter((x) => x !== i) : [...work.workingDays, i].sort() })}
                  className={`px-3 py-1.5 rounded-full text-[11px] font-black border cursor-pointer disabled:cursor-default ${on ? "bg-[#0a2540] text-white border-[#0a2540]" : "bg-white text-slate-500 border-slate-200"}`}>
                  {d}
                </button>
              );
            })}
          </div>
          {s.isAdmin ? (
            <>
              <button type="button" disabled={!!busy} onClick={() => run("work", () => call("/api/notifications/settings", "PATCH", { work }), "Work hours saved")} className={`${btn} bg-[#0a2540] text-white`}>
                {busy === "work" ? "..." : "Save work hours"}
              </button>
              <p className="text-[11px] text-slate-500">Working days also apply to fixed (repeat) tasks.</p>
            </>
          ) : (
            <p className="text-[11px] text-slate-500">Only an admin can change this.</p>
          )}
        </section>
      </div>
    </div>
  );
}
