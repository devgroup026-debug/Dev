// DEV OMS Helper - popup: one tab per tool + a Tools tab with ON/OFF and errors.
const TOOLS = [
  { id: "exporter", name: "Bid Exporter", where: "bidplus.gem.gov.in - bid sync, documents, status, clarification check", page: "modules/exporter/popup.html" },
  { id: "bill", name: "Bill Submit", where: "fulfilment / mkp GeM - bill upload from the OMS, GeM login, Gmail OTP", page: "modules/bill/popup/popup.html" },
  {
    id: "catalogue", name: "Catalogue", where: "admin-mkp / fulfilment GeM - catalogue links + stock to GeM Sync",
    info: "Open the GeM catalogue page (admin-mkp.gem.gov.in). The Catalogue buttons appear on that page: choose the firm, then scan. Rows go straight to Dev OMS > GeM Sync.",
  },
  {
    id: "orders", name: "Orders", where: "fulfilment.gem.gov.in - GeM orders to the OMS Order Intake",
    info: "Open the Orders tab on fulfilment.gem.gov.in. The Orders sync button appears on that page: choose the firm, then fetch. Orders go to Dev OMS > Fetched GeM Orders > Intake.",
  },
];

const $ = (id) => document.getElementById(id);
const OMS_SERVERS = ["https://oms.deventerprisegroup.com", "https://dev-two-gilt.vercel.app", "http://localhost:3000"];
let state = { off: {}, errors: {}, oms: "" };
let current = localStorage.getItem("doh_tab") || "exporter";

async function load() {
  const r = await chrome.storage.local.get(["__dohOff", "__dohErrors", "gemOmsUrl"]);
  state = { off: r.__dohOff || {}, errors: r.__dohErrors || {}, oms: String(r.gemOmsUrl || "").trim().replace(/\/+$/, "") || OMS_SERVERS[0] };
}

function dotClass(t) {
  return state.errors[t.id] ? "dot err" : state.off[t.id] ? "dot off" : "dot";
}

function drawTabs() {
  const items = [...TOOLS, { id: "tools", name: "⚙ Tools" }];
  $("tabs").innerHTML = "";
  for (const t of items) {
    const b = document.createElement("button");
    b.className = t.id === current ? "on" : "";
    b.innerHTML = (t.id === "tools" ? "" : `<span class="${dotClass(t)}"></span>`) + t.name;
    b.onclick = () => { current = t.id; localStorage.setItem("doh_tab", current); draw(); };
    $("tabs").appendChild(b);
  }
}

function drawBody() {
  const body = $("body");
  body.innerHTML = "";
  if (current === "tools") return drawTools(body);
  const t = TOOLS.find((x) => x.id === current) || TOOLS[0];
  if (state.off[t.id]) {
    body.innerHTML = `<div class="pad"><div class="warn"><b>${t.name}</b> is turned OFF. Turn it ON in the ⚙ Tools tab.</div></div>`;
    return;
  }
  if (t.page) {
    const f = document.createElement("iframe");
    f.src = t.page;
    body.appendChild(f);
    return;
  }
  body.innerHTML = `<div class="pad info"><h3>${t.name}</h3><p>${t.info}</p><p class="note">${t.where}</p></div>`;
}

function drawTools(body) {
  const pad = document.createElement("div");
  pad.className = "pad";
  pad.innerHTML = `
    <div class="tool" style="border-bottom:2px solid #e2e8f0">
      <div style="flex:1;min-width:0">
        <div class="name">OMS Server</div>
        <div class="where">All tools send to and read from this Dev OMS. Stay logged in to it in this Chrome.</div>
        <select id="omsUrl" style="margin-top:6px;width:100%;padding:6px;border:1px solid #cbd5e1;border-radius:6px;font-size:12px">
          ${OMS_SERVERS.map((u) => `<option value="${u}" ${u === state.oms ? "selected" : ""}>${u}</option>`).join("")}
          ${OMS_SERVERS.includes(state.oms) ? "" : `<option value="${escapeHtml(state.oms)}" selected>${escapeHtml(state.oms)}</option>`}
        </select>
      </div>
    </div>
    <div class="note" style="margin:8px 0 6px">Each tool runs on its own. If one has a problem, the others keep working. Turn a tool OFF to stop it completely.</div>`;
  for (const t of TOOLS) {
    const row = document.createElement("div");
    row.className = "tool";
    const err = state.errors[t.id];
    row.innerHTML = `
      <div style="flex:1;min-width:0">
        <div class="name"><span class="${dotClass(t)}" style="display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:5px;background:${err ? "#ef4444" : state.off[t.id] ? "#94a3b8" : "#22c55e"}"></span>${t.name}</div>
        <div class="where">${t.where}</div>
        ${err ? `<div class="err">Error ${new Date(err.at).toLocaleString()}: ${escapeHtml(err.msg.split("\n")[0])}<button data-clear="${t.id}">Clear</button></div>` : ""}
      </div>
      <button class="switch ${state.off[t.id] ? "off" : "on"}" data-tool="${t.id}">${state.off[t.id] ? "OFF" : "ON"}</button>`;
    pad.appendChild(row);
  }
  const n = document.createElement("div");
  n.className = "note";
  n.textContent = "After turning a tool ON/OFF, reload the GeM tabs that are already open.";
  pad.appendChild(n);
  body.appendChild(pad);

  pad.querySelector("#omsUrl").onchange = async (e) => {
    await chrome.storage.local.set({ gemOmsUrl: e.target.value });
    await load();
    draw();
  };
  pad.querySelectorAll("[data-tool]").forEach((b) => (b.onclick = async () => {
    const id = b.dataset.tool;
    const off = { ...state.off, [id]: !state.off[id] };
    if (!off[id]) delete off[id];
    await chrome.storage.local.set({ __dohOff: off });
    await load();
    draw();
  }));
  pad.querySelectorAll("[data-clear]").forEach((b) => (b.onclick = async () => {
    const errors = { ...state.errors };
    delete errors[b.dataset.clear];
    await chrome.storage.local.set({ __dohErrors: errors });
    await load();
    draw();
  }));
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

function draw() {
  drawTabs();
  drawBody();
}

$("ver").textContent = "v" + chrome.runtime.getManifest().version;
load().then(draw);
