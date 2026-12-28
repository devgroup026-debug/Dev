"use client";
import { useEffect, useState } from "react";

// Settings > Extension tokens (boss only). A token lets a Chrome extension
// (DEV OMS Helper) call the GeM APIs as one user without the login cookie.
// The token is shown only once, right after it is made.
type Row = {
  _id: string;
  name: string;
  username: string;
  tokenEnd?: string;
  createdAt: string;
  createdBy: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
};

const fmt = (d: string | null) => (d ? new Date(d).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" }) : "-");

export default function ExtTokensPanel({ usernames }: { usernames: string[] }) {
  const [rows, setRows] = useState<Row[]>([]);
  const [name, setName] = useState("");
  const [username, setUsername] = useState("");
  const [fresh, setFresh] = useState<{ token: string; name: string } | null>(null);
  const [msg, setMsg] = useState("");

  const load = async () => {
    const r = await fetch("/api/ext-tokens");
    if (r.ok) setRows(await r.json());
  };
  useEffect(() => {
    let live = true;
    fetch("/api/ext-tokens")
      .then((r) => (r.ok ? r.json() : []))
      .then((d) => live && setRows(d))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);

  const create = async () => {
    setMsg("");
    const r = await fetch("/api/ext-tokens", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, username }),
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) return setMsg(d.error || "Could not make the token");
    setFresh({ token: d.token, name: d.name });
    setName("");
    load();
  };

  const revoke = async (row: Row) => {
    if (!confirm(`Turn off the token "${row.name}"? The extension using it stops working until it gets a new token.`)) return;
    await fetch(`/api/ext-tokens?id=${row._id}`, { method: "DELETE" });
    load();
  };

  return (
    <div className="bg-white rounded-2xl border border-slate-200 p-6 mt-8">
      <h2 className="text-lg font-black text-slate-800">Extension tokens</h2>
      <p className="text-xs text-slate-500 mt-1">
        One token per person / Chrome. Paste it in DEV OMS Helper &gt; Settings &gt; OMS access token. It works only for
        the GeM extension APIs, acting as the chosen user.
      </p>

      <div className="flex flex-wrap gap-2 mt-4 items-end">
        <input
          className="border border-slate-300 rounded-lg px-3 py-2 text-sm w-56"
          placeholder="Name, e.g. Rutul office PC"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <select className="border border-slate-300 rounded-lg px-3 py-2 text-sm" value={username} onChange={(e) => setUsername(e.target.value)}>
          <option value="">Acts as user...</option>
          {usernames.map((u) => (
            <option key={u} value={u}>
              {u}
            </option>
          ))}
        </select>
        <button
          onClick={create}
          disabled={!name.trim() || !username}
          className="bg-indigo-600 text-white text-sm font-bold rounded-lg px-4 py-2 disabled:opacity-40"
        >
          Make token
        </button>
        {msg && <span className="text-sm text-red-600">{msg}</span>}
      </div>

      {fresh && (
        <div className="mt-4 p-4 rounded-xl bg-amber-50 border border-amber-300">
          <div className="text-sm font-bold text-amber-900">Copy this token now - it will not be shown again ({fresh.name}):</div>
          <div className="flex gap-2 mt-2">
            <code className="flex-1 break-all bg-white border border-amber-200 rounded px-2 py-1 text-xs">{fresh.token}</code>
            <button
              className="text-xs font-bold bg-amber-600 text-white rounded px-3"
              onClick={() => navigator.clipboard.writeText(fresh.token).then(() => setMsg("Copied"))}
            >
              Copy
            </button>
            <button className="text-xs font-bold text-amber-900 px-2" onClick={() => setFresh(null)}>
              Done
            </button>
          </div>
        </div>
      )}

      <table className="w-full text-sm mt-5">
        <thead>
          <tr className="text-left text-[11px] uppercase text-slate-400">
            <th className="py-2">Name</th>
            <th>User</th>
            <th>Ends with</th>
            <th>Made</th>
            <th>Last used</th>
            <th>Status</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r._id} className="border-t border-slate-100">
              <td className="py-2 font-semibold">{r.name}</td>
              <td>{r.username}</td>
              <td className="font-mono text-xs">…{r.tokenEnd || "????"}</td>
              <td className="text-xs">
                {fmt(r.createdAt)} by {r.createdBy}
              </td>
              <td className="text-xs">{fmt(r.lastUsedAt)}</td>
              <td className="text-xs">{r.revokedAt ? <span className="text-red-600">Off</span> : <span className="text-green-700">On</span>}</td>
              <td className="text-right">
                {!r.revokedAt && (
                  <button onClick={() => revoke(r)} className="text-xs text-red-600 hover:underline">
                    Turn off
                  </button>
                )}
              </td>
            </tr>
          ))}
          {!rows.length && (
            <tr>
              <td colSpan={7} className="py-3 text-xs text-slate-400">
                No tokens yet.
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}
