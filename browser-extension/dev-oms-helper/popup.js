// Dev OMS Helper popup: a short, clean screen per tool + Settings (OMS server, ON/OFF, errors).
// The full old Bid Exporter screen (manual scan, filters, Excel) is still there under "Advanced".
const OMS_SERVERS = ["https://oms.deventerprisegroup.com", "https://dev-two-gilt.vercel.app", "http://localhost:3000"];
const TOOLS = [
  { id: "exporter", tab: "Bids", name: "Bid Exporter" },
  { id: "bill", tab: "Bills", name: "Bill Submit" },
  { id: "catalogue", tab: "Catalogue", name: "Catalogue Sync" },
  { id: "orders", tab: "Orders", name: "Orders Sync" },
];
const WHERE = {
  exporter: "Bid sync, documents, bid status and clarification check",
  bill: "Bill upload to GeM, GeM login, Gmail OTP",
  catalogue: "GeM catalogue links + stock to GeM Sync",
  orders: "GeM orders to the OMS Order Intake",
};

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
let state = { off: {}, errors: {}, oms: OMS_SERVERS[0], rows: 0, status: null, user: "" };
let current = localStorage.getItem("doh_tab") || "exporter";

async function load() {
  const r = await chrome.storage.local.get(["__dohOff", "__dohErrors", "gemOmsUrl", "gemBidRows", "gemScanStatus", "gemOmsUserName", "gemOmsToken"]);
  state = {
    off: r.__dohOff || {},
    errors: r.__dohErrors || {},
    oms: String(r.gemOmsUrl || "").trim().replace(/\/+$/, "") || OMS_SERVERS[0],
    rows: Array.isArray(r.gemBidRows) ? r.gemBidRows.length : 0,
    status: r.gemScanStatus || null,
    user: r.gemOmsUserName || "",
    token: String(r.gemOmsToken || ""),
  };
}

const dot = (id) => `<span class="dot ${state.errors[id] ? "err" : state.off[id] ? "off" : ""}"></span>`;
const openTab = (url) => chrome.tabs.create({ url });

function drawTabs() {
  const nav = $("tabs");
  nav.innerHTML = "";
  for (const t of [...TOOLS, { id: "settings", tab: "⚙" }]) {
    const b = document.createElement("button");
    b.className = t.id === current ? "on" : "";
    b.innerHTML = (t.id === "settings" ? "" : dot(t.id)) + esc(t.tab);
    if (t.id === "settings") { b.style.flex = "0 0 38px"; b.title = "Settings"; }
    b.onclick = () => { current = t.id; localStorage.setItem("doh_tab", current); draw(); };
    nav.appendChild(b);
  }
}

function offBox(t) {
  return `<div class="warnbox">${esc(t.name)} is turned OFF. Turn it ON in ⚙ Settings.</div>`;
}

function viewExporter(el) {
  const s = state.status;
  const running = !!(s && s.scanning);
  const errored = s && /error/.test(s.lastAction || "");
  el.innerHTML = `
    <div class="card row">
      <div class="stat"><div class="label">Saved rows</div><b>${state.rows}</b></div>
      <div class="stat"><div class="label">Status</div><b class="${running ? "warn" : errored ? "bad" : "ok"}">${running ? "Running" : errored ? "Error" : "Idle"}</b></div>
    </div>
    <div class="card">
      <div class="label">Runs from Dev OMS</div>
      <p>Start Sync, document fetch, bid status refresh and the clarification check are started from Dev OMS. Keep this Chrome open and logged in to GeM.</p>
      <div class="grid2">
        <button class="btn" id="goBids">Open GeM Bids</button>
        <button class="btn light" id="goClar">Clarifications</button>
      </div>
    </div>
    <div class="card">
      <div class="label">Your name (saved on imports)</div>
      <input id="userName" placeholder="e.g. Chintan" value="${esc(state.user)}" />
    </div>
    <div class="card">
      <details id="adv">
        <summary>Advanced: manual scan, filters, Excel</summary>
        <div id="advBody"></div>
      </details>
    </div>`;
  $("goBids").onclick = () => openTab(`${state.oms}/dashboard/gem-bids`);
  $("goClar").onclick = () => openTab(`${state.oms}/dashboard/gem-bids/clarifications`);
  $("userName").oninput = (e) => chrome.storage.local.set({ gemOmsUserName: e.target.value.trim() });
  $("adv").ontoggle = (e) => {
    const body = $("advBody");
    if (e.target.open && !body.firstChild) {
      const f = document.createElement("iframe");
      f.src = "modules/exporter/popup.html";
      f.style.height = "455px";
      body.appendChild(f);
    }
  };
}

function viewBill(el) {
  el.innerHTML = `<div class="muted" style="margin:0 2px 8px">Bills go to GeM with the <b>Submit bill to GeM</b> button in Dev OMS. Here: link each firm's Gmail (OTP) and log in to GeM.</div>`;
  const f = document.createElement("iframe");
  f.src = "modules/bill/popup/popup.html";
  f.style.height = "455px";
  el.appendChild(f);
}

function viewPageTool(el, t, page, steps) {
  el.innerHTML = `
    <div class="card">
      <div class="label">How to use</div>
      <p>${steps}</p>
      <button class="btn full" id="goPage">Open ${esc(page.label)}</button>
    </div>
    <div class="card">
      <div class="label">Sends to</div>
      <p style="margin:0">${esc(state.oms)}</p>
    </div>`;
  $("goPage").onclick = () => openTab(page.url);
}

function viewSettings(el) {
  const opts = OMS_SERVERS.includes(state.oms) ? OMS_SERVERS : [...OMS_SERVERS, state.oms];
  el.innerHTML = `
    <div class="card">
      <div class="label">OMS server</div>
      <select id="oms">${opts.map((u) => `<option value="${esc(u)}" ${u === state.oms ? "selected" : ""}>${esc(u)}</option>`).join("")}</select>
      <div class="muted" style="margin-top:6px">All tools use this Dev OMS. Stay logged in to it in this Chrome.</div>
    </div>
    <div class="card">
      <div class="label">OMS access token</div>
      <div style="display:flex;gap:6px">
        <input id="omsToken" type="password" placeholder="omsx_..." value="${esc(state.token)}" style="flex:1;min-width:0;padding:6px;border:1px solid #cbd5e1;border-radius:6px;font-size:12px">
        <button id="saveToken" style="padding:6px 10px">Save</button>
      </div>
      <div class="muted" id="tokenMsg" style="margin-top:6px">${state.token ? "Token saved - the tools reach the OMS even without the login." : "A boss makes it in OMS &gt; Settings &gt; Extension tokens. Without it, stay logged in to the OMS."}</div>
    </div>
    <div class="card" id="tools">
      <div class="label">Tools</div>
    </div>
    <div class="muted" style="padding:0 4px">Each tool runs on its own: if one has a problem the others keep working. After ON/OFF, reload open GeM tabs.</div>`;
  $("oms").onchange = async (e) => { await chrome.storage.local.set({ gemOmsUrl: e.target.value }); await load(); draw(); };
  $("saveToken").onclick = async () => {
    const t = $("omsToken").value.trim();
    if (t && !/^omsx_[A-Za-z0-9_-]{30,}$/.test(t)) { $("tokenMsg").textContent = "This does not look like an OMS token (it starts with omsx_)."; return; }
    await chrome.storage.local.set({ gemOmsToken: t });
    await load();
    $("tokenMsg").textContent = t ? "Saved." : "Token removed.";
  };
  const box = $("tools");
  for (const t of TOOLS) {
    const err = state.errors[t.id];
    const row = document.createElement("div");
    row.className = "tool";
    row.innerHTML = `
      <div style="flex:1;min-width:0">
        <div class="name">${dot(t.id)}${esc(t.name)}</div>
        <div class="muted">${esc(WHERE[t.id])}</div>
        ${err ? `<div class="err">Error ${new Date(err.at).toLocaleString()}: ${esc(err.msg.split("\n")[0])}<button data-clear="${t.id}">Clear</button></div>` : ""}
      </div>
      <button class="switch ${state.off[t.id] ? "off" : "on"}" data-tool="${t.id}">${state.off[t.id] ? "OFF" : "ON"}</button>`;
    box.appendChild(row);
  }
  box.querySelectorAll("[data-tool]").forEach((b) => (b.onclick = async () => {
    const off = { ...state.off, [b.dataset.tool]: !state.off[b.dataset.tool] };
    if (!off[b.dataset.tool]) delete off[b.dataset.tool];
    await chrome.storage.local.set({ __dohOff: off });
    await load();
    draw();
  }));
  box.querySelectorAll("[data-clear]").forEach((b) => (b.onclick = async () => {
    const errors = { ...state.errors };
    delete errors[b.dataset.clear];
    await chrome.storage.local.set({ __dohErrors: errors });
    await load();
    draw();
  }));
}

function drawBody() {
  const el = $("body");
  el.innerHTML = "";
  if (current === "settings") return viewSettings(el);
  const t = TOOLS.find((x) => x.id === current) || TOOLS[0];
  if (state.off[t.id]) { el.innerHTML = offBox(t); return; }
  if (t.id === "exporter") return viewExporter(el);
  if (t.id === "bill") return viewBill(el);
  if (t.id === "catalogue") {
    return viewPageTool(el, t, { label: "GeM catalogue", url: "https://admin-mkp.gem.gov.in/" },
      "Open your product catalogue on GeM (admin-mkp). Use the Catalogue button that appears on the page: choose the firm, then scan. Links and stock go to Dev OMS &gt; GeM Sync.");
  }
  return viewPageTool(el, t, { label: "GeM orders", url: "https://fulfilment.gem.gov.in/" },
    "Open the Orders tab on GeM (fulfilment). Use the Orders button that appears on the page: choose the firm, then fetch. Orders go to Dev OMS &gt; Fetched GeM Orders &gt; Intake.");
}

function draw() {
  drawTabs();
  drawBody();
}

$("ver").textContent = "v" + chrome.runtime.getManifest().version;
load().then(draw);
