// Builds browser-extension/dev-oms-helper/ = ONE Chrome extension made from:
//   gem-bid-exporter, gem-bill-submit, gem-catalogue-sync, gem-orders-sync
// (WhatsApp Bulk Sender and L1 Finder stay separate).
//
// Edit the tools in their own folders as before, then run:
//   node browser-extension/build-dev-oms-helper.cjs
// and reload "DEV OMS Helper" in chrome://extensions.
//
// How the tools are kept apart inside one extension:
//  - background: sw.js loads each tool's background file through shim.js
//    (own function scope, errors recorded per tool, OFF switch);
//  - content scripts: each file is wrapped in its own function and only runs
//    when the tool is ON;
//  - the Bill Submit "key" is kept, so the extension ID stays the same and the
//    OMS "Submit bill to GeM" button and the Gmail login keep working.
const fs = require("fs");
const path = require("path");

const ROOT = __dirname;
const OUT = path.join(ROOT, "dev-oms-helper");
const SRC = path.join(ROOT, "dev-oms-helper-src");
const VERSION = "2.3.0";

const TOOLS = {
  exporter: "gem-bid-exporter",
  bill: "gem-bill-submit",
  catalogue: "gem-catalogue-sync",
  orders: "gem-orders-sync",
};
const SKIP = /(^|[\\/])(manifest\.json|README\.md|.*\.rar|.*\.zip|\.gitkeep)$/i;

const read = (p) => fs.readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const write = (p, s) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, s); };
const manifestOf = (tool) => JSON.parse(read(path.join(ROOT, TOOLS[tool], "manifest.json")));

function copyDir(from, to) {
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    const a = path.join(from, e.name), b = path.join(to, e.name);
    if (SKIP.test(e.name)) continue;
    if (e.isDirectory()) copyDir(a, b);
    else { fs.mkdirSync(to, { recursive: true }); fs.copyFileSync(a, b); }
  }
}

/** Replace exactly once (fails the build if the source changed). */
function patch(file, from, to) {
  const s = read(file);
  const n = s.split(from).length - 1;
  if (n !== 1) throw new Error(`${path.relative(ROOT, file)}: expected 1 match, found ${n}: ${from.slice(0, 70)}`);
  write(file, s.replace(from, () => to));
}
function replaceAll(file, from, to) {
  write(file, read(file).split(from).join(to));
}

function wrapBackground(file, tool) {
  write(file, `// DEV OMS Helper: "${tool}" background, in its own scope (see shim.js).\n(function () {\n${read(file)}\n})();\n`);
}
function wrapContent(file, tool) {
  write(
    file,
    `// DEV OMS Helper: "${tool}" page script, in its own scope; runs only while the tool is ON.\n` +
      `(async () => {\n` +
      `  try { const r = await chrome.storage.local.get("__dohOff"); if ((r.__dohOff || {})[${JSON.stringify(tool)}]) return; } catch (e) { /* run */ }\n` +
      `  try {\n(function () {\n${read(file)}\n})();\n  } catch (e) {\n` +
      `    console.error("[DEV OMS Helper] ${tool} page script error:", e);\n` +
      `    try { const r = await chrome.storage.local.get("__dohErrors"); const all = r.__dohErrors || {}; all[${JSON.stringify(tool)}] = { msg: String(e && (e.stack || e.message) || e).slice(0, 600), at: Date.now() }; await chrome.storage.local.set({ __dohErrors: all }); } catch (e2) { /* ignore */ }\n` +
      `  }\n})();\n`
  );
}

/* ------------------------------------------------------------------ build */

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
for (const [tool, dir] of Object.entries(TOOLS)) copyDir(path.join(ROOT, dir), path.join(OUT, "modules", tool));
copyDir(path.join(SRC, "icons"), path.join(OUT, "icons")); // Dev OMS logo
for (const f of ["shim.js", "oms-token.js", "popup.html", "popup.js"]) fs.copyFileSync(path.join(SRC, f), path.join(OUT, f));

const M = (tool, rel) => path.join(OUT, "modules", tool, rel);

// --- Bid Exporter: paths are from the extension root now; OFF stops its polling.
patch(M("exporter", "background.js"), 'files: ["lib/bid-status-core.js"]', 'files: ["modules/exporter/lib/bid-status-core.js"]');
patch(M("exporter", "background.js"), "async function pollAll() {\n", 'async function pollAll() {\n  if (self.__DOH && self.__DOH.isOff("exporter")) return;\n');
patch(
  M("exporter", "popup.js"),
  'files: ["lib/pdf-extract.js", "lib/xlsx-writer.js", "content.js"]',
  'files: ["modules/exporter/lib/pdf-extract.js", "modules/exporter/lib/xlsx-writer.js", "modules/exporter/content.js"]'
);
// --- Bill Submit Gmail login: the Google OAuth client ID / secret are NOT in git
// (public repo). They come from browser-extension/oauth.local.json (git-ignored)
// into modules/bill/oauth-config.js (also git-ignored), loaded by sw.js.
patch(
  M("bill", "background/background.js"),
  'const OAUTH_CLIENT_ID = "REPLACE_WITH_YOUR_OAUTH_CLIENT_ID";',
  'const OAUTH_CLIENT_ID = (self.__BILL_OAUTH && self.__BILL_OAUTH.clientId) || "REPLACE_WITH_YOUR_OAUTH_CLIENT_ID";'
);
patch(
  M("bill", "background/background.js"),
  'const OAUTH_CLIENT_SECRET = "REPLACE_WITH_YOUR_OAUTH_CLIENT_SECRET";',
  'const OAUTH_CLIENT_SECRET = (self.__BILL_OAUTH && self.__BILL_OAUTH.clientSecret) || "REPLACE_WITH_YOUR_OAUTH_CLIENT_SECRET";'
);
const OAUTH_LOCAL = path.join(ROOT, "oauth.local.json");
let hasOauth = false;
if (fs.existsSync(OAUTH_LOCAL)) {
  const o = JSON.parse(read(OAUTH_LOCAL));
  if (o.clientId && !/REPLACE/.test(o.clientId)) {
    write(M("bill", "oauth-config.js"), `// Generated from oauth.local.json - do not commit.\nself.__BILL_OAUTH = ${JSON.stringify({ clientId: o.clientId, clientSecret: o.clientSecret || "" })};\n`);
    hasOauth = true;
  }
}
if (!hasOauth) console.warn("WARNING: browser-extension/oauth.local.json missing or empty - Bill Submit 'Link Gmail' will not work.");

// --- Bill Submit popup fills the wider Helper popup instead of a fixed 360px.
patch(M("bill", "popup/popup.html"), "width: 360px;", "width: auto;\n      min-width: 360px;");
// --- Orders and Catalogue both had GEM_GET_FIRMS: give Orders its own name.
replaceAll(M("orders", "background.js"), '"GEM_GET_FIRMS"', '"GEM_ORDERS_GET_FIRMS"');
replaceAll(M("orders", "content.js"), '"GEM_GET_FIRMS"', '"GEM_ORDERS_GET_FIRMS"');
// --- Catalogue and Orders both saved the last firm as "lastFirmCode".
replaceAll(M("orders", "content.js"), "lastFirmCode", "ordersLastFirmCode");

const BG = {
  exporter: "modules/exporter/background.js",
  bill: "modules/bill/background/background.js",
  catalogue: "modules/catalogue/background.js",
  orders: "modules/orders/background.js",
};
for (const [tool, rel] of Object.entries(BG)) wrapBackground(path.join(OUT, rel), tool);

// Content scripts: same pages / files as each tool's own manifest.
const contentScripts = [];
for (const tool of Object.keys(TOOLS)) {
  for (const cs of manifestOf(tool).content_scripts || []) {
    const js = (cs.js || []).map((f) => `modules/${tool}/${f}`);
    // The Exporter's two lib files only define helpers for its content.js; the last file is the page script.
    const toWrap = tool === "exporter" ? js.slice(-1) : js;
    for (const f of toWrap) wrapContent(path.join(OUT, f), tool);
    contentScripts.push({
      matches: cs.matches,
      js,
      ...(cs.css ? { css: cs.css.map((f) => `modules/${tool}/${f}`) } : {}),
      ...(cs.run_at ? { run_at: cs.run_at } : {}),
    });
  }
}

const uniq = (a) => [...new Set(a)];
const all = Object.keys(TOOLS).map(manifestOf);
const bill = manifestOf("bill");
const manifest = {
  manifest_version: 3,
  name: "DEV OMS Helper",
  version: VERSION,
  description: "Dev OMS GeM tools in one: Bid Exporter, Bill Submit, Catalogue sync, Orders sync. Each tool can be turned ON/OFF.",
  key: bill.key, // same extension ID as "GeM Bill Auto-Submit"
  icons: { 16: "icons/icon16.png", 32: "icons/icon32.png", 48: "icons/icon48.png", 128: "icons/icon128.png" },
  permissions: uniq(all.flatMap((m) => m.permissions || [])).sort(),
  host_permissions: uniq(all.flatMap((m) => m.host_permissions || [])).sort(),
  optional_host_permissions: uniq(all.flatMap((m) => m.optional_host_permissions || [])),
  background: { service_worker: "sw.js" },
  content_scripts: contentScripts,
  action: { default_title: "DEV OMS Helper", default_popup: "popup.html", default_icon: { 16: "icons/icon16.png", 32: "icons/icon32.png", 48: "icons/icon48.png" } },
  externally_connectable: bill.externally_connectable,
};
if (!manifest.optional_host_permissions.length) delete manifest.optional_host_permissions;
if (manifest.description.length > 132) throw new Error("description too long");
write(path.join(OUT, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");

// Every extension page (Helper popup + tool popups) loads oms-token.js first.
for (const html of [path.join(OUT, "popup.html"), M("exporter", "popup.html"), M("bill", "popup/popup.html")]) {
  const h = read(html);
  if (!/<head[^>]*>/i.test(h)) throw new Error("no <head> in " + html);
  write(html, h.replace(/<head[^>]*>/i, (m) => m + '\n  <script src="/oms-token.js"></script>'));
}

write(
  path.join(OUT, "sw.js"),
  "// DEV OMS Helper service worker - generated by build-dev-oms-helper.cjs, do not edit.\n" +
    'importScripts("oms-token.js");\n' + // adds the OMS access token to OMS calls
    'importScripts("shim.js");\n' +
    'try { importScripts("modules/bill/oauth-config.js"); } catch (e) { console.warn("[DEV OMS Helper] Bill Submit Gmail login is not set up (oauth-config.js missing)"); }\n' +
    Object.entries(BG).map(([tool, rel]) => `__DOH.load(${JSON.stringify(tool)}, ${JSON.stringify(rel)});`).join("\n") +
    "\n"
);

write(
  path.join(OUT, "README.txt"),
  `DEV OMS Helper ${VERSION} - generated, do not edit here.\n` +
    "Edit the tool folders (gem-bid-exporter, gem-bill-submit, gem-catalogue-sync, gem-orders-sync),\n" +
    "then run: node browser-extension/build-dev-oms-helper.cjs\n" +
    "Helper screens (popup, icons, shim) live in browser-extension/dev-oms-helper-src.\n\n" +
    "Install: chrome://extensions > Developer mode ON > remove the 4 old GeM extensions\n" +
    "(GeM Bid Exporter, GeM Bill Auto-Submit, GEM-LINK-FETCH, GeM Orders -> OMS Sync) > Load unpacked > this folder.\n"
);

console.log(`Built ${path.relative(process.cwd(), OUT)} v${VERSION}`);
