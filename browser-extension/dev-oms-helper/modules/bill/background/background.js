// DEV OMS Helper: "bill" background, in its own scope (see shim.js).
(function () {
﻿// background/background.js
// MV3 service worker — extension ka "brain"
//
// Har firm ka ALAG Gmail account ho sakta hai OTP ke liye, isliye
// chrome.identity.getAuthToken() (single Chrome-profile account) ki jagah
// chrome.identity.launchWebAuthFlow() use kiya hai — jisse user EXPLICITLY
// choose kar sake kaunsa Google account authorize karna hai, per firm.
//
// Token storage: chrome.storage.local me { gmailTokens: { [firmCode]: { accessToken, refreshToken, expiresAt, email } } }
// (refreshToken lets getStoredTokenForFirm/getStoredTokenForEmail silently
// mint a new accessToken once the old one expires - see the "AUTH FLOW"
// comment near buildAuthUrl below for why this matters.)
//
// Anyone linked under the old implicit-grant flow (pre-31-Aug-2026, no
// refreshToken saved) needs to click "Re-link" once more - after that it
// silently refreshes on its own indefinitely, no more re-linking.
//
// CONFIRMED live on 20-Aug-2026 against a real order (see content-gem.js's
// header for the full step-by-step flow this drives):
//   - host: fulfilment.gem.gov.in, Orders workspace URL below
//   - Gmail sender/subject/body format used in fetchLatestOtpFromGmail()

const GEM_BASE_URL = "https://fulfilment.gem.gov.in";
const GEM_ORDERS_URL = `${GEM_BASE_URL}/fulfilment/home#WORKSPACE_ID=ORDERS_WS`;
// The actual GeM SSO login form (User ID + Captcha, then Password on a
// follow-up page) - confirmed live 24-Aug-2026 via DevTools inspection.
// client_id/state here are the SSO app's own identifiers, not a per-visit
// nonce - this exact URL was confirmed to reach the login form directly.
const GEM_LOGIN_URL = "https://sso.gem.gov.in/ARXSSO/oauth/doLogin?redirect_uri=https%3A%2F%2Fmkp.gem.gov.in%2Fauth%2Farx%2Fcallback&client_id=131804060198305&state=4e4b6dfa72e45b4249f6ccef0b50be7a83693c9d080cf7ae";
// Same page content-gem.js's catalogueSearchStep drives - the catalogue
// update tab opens straight here (not GEM_LOGIN_URL) so an already-active
// GeM session skips login entirely (detectAlreadyLoggedIn in content-gem.js
// checks whether this loads the real page or GeM's own not-logged-in
// redirect to the SSO form).
const CATALOGUE_INDEX_URL = "https://admin-mkp.gem.gov.in/#!/catalog/index";

// Manifest me daale gaye OAuth client ID ko yahan bhi use karenge (launchWebAuthFlow ke liye
// alag se URL banana padta hai, chrome.identity.getAuthToken jaisa seedha nahi hota).
// A "Web application" type client (not "Chrome Extension" type) - required
// because launchWebAuthFlow() (used below for per-firm login_hint support)
// needs an explicitly-registered redirect URI, which the Chrome Extension
// client type doesn't support configuring.
const OAUTH_CLIENT_ID = (self.__BILL_OAUTH && self.__BILL_OAUTH.clientId) || "REPLACE_WITH_YOUR_OAUTH_CLIENT_ID";
// Client Secret for the SAME OAuth client above (Google Cloud Console ->
// APIs & Services -> Credentials -> this client -> "Client secret"). "Web
// application" type clients require this to exchange an authorization code
// (see exchangeCodeForTokens below); it's only ever sent server-to-server
// (extension -> oauth2.googleapis.com), never exposed in any URL or to
// GeM/Gmail pages. Needed so this extension gets a long-lived refresh_token
// instead of re-asking the user to link Gmail every ~1 hour (see the "AUTH
// FLOW" comment block right above buildAuthUrl).
const OAUTH_CLIENT_SECRET = (self.__BILL_OAUTH && self.__BILL_OAUTH.clientSecret) || "REPLACE_WITH_YOUR_OAUTH_CLIENT_SECRET";
const REDIRECT_URI = chrome.identity.getRedirectURL(); // extension khud generate karega

// ---------------------------------------------------------------------------
// 1. OMS SE TRIGGER RECEIVE KARNA
// ---------------------------------------------------------------------------
// payload shape:
// {
//   firmCode: "DEV01",                    // IMPORTANT — kis firm ka bill hai (Gmail account pehchaan ne ke liye)
//   billType: "TAX_INVOICE" | "BILL_OF_SUPPLY",
//   contractNo: "GEMC-511687...",
//   contractDate: "20/08/2026",           // dd/mm/yyyy - GeM's Invoice Date + Dispatch Date both use this
//   buyerState: "Gujarat",                // for the Place of Supply (State/UT Code) dropdown
//   gstSplit: "CGST_SGST" | "IGST" | "UNKNOWN", // Tax Invoice only - drives the Supply Type dropdown
//   billId: "<mongo _id>",                // used to upload GeM's own e-signed invoice back to OMS
//   billNo: "DEV048",
//   billPdfUrl: "https://dev-two-gilt.vercel.app/api/bills/<id>/pdf",
//   firmName: "DEV ENTERPRISE",
//   items: [{ qty, hsnSac, gstPercent }]  // one per Product Details row, same order as the contract
// }
// From OUTSIDE the extension only (the OMS webapp, via externally_connectable).
chrome.runtime.onMessageExternal.addListener((message, sender, sendResponse) => {
  if (message.type === "SUBMIT_BILL_TO_GEM") {
    handleSubmitBillToGem(message.payload)
      .then((result) => sendResponse({ success: true, result }))
      .catch((err) => sendResponse({ success: false, error: err.message }));
    return true;
  }

  if (message.type === "RETRY_GEM_DOCUMENT") {
    handleRetryGemDocument(message.payload)
      .then((result) => sendResponse({ success: true, result }))
      .catch((err) => sendResponse({ success: false, error: err.message }));
    return true;
  }

  if (message.type === "GEM_LOGIN") {
    // sender.origin (the OMS tab that clicked "Login") is stashed alongside
    // the credentials so content-gem.js's captcha OCR step (see ocrCaptcha /
    // ocrCaptchaFromImage in content-gem.js, which call the OMS's
    // /api/gem-captcha-ocr directly) knows which OMS instance to call back -
    // localhost while developing, the deployed origin otherwise.
    handleGemLogin(message.payload, sender.origin)
      .then((result) => sendResponse({ success: true, result }))
      .catch((err) => sendResponse({ success: false, error: err.message }));
    return true;
  }

  if (message.type === "SYNC_CURRENT_USER") {
    // Lets the popup show THIS OMS user's own GeM Login Setup entries
    // instead of a shared per-firm list - see popup/popup.js.
    chrome.storage.local.set({ currentOmsUsername: message.payload?.username || "" }).then(() => sendResponse({ success: true }));
    return true;
  }

  if (message.type === "UPDATE_GEM_CATALOGUE_ITEM") {
    handleUpdateGemCatalogueItem(message.payload)
      .then((result) => sendResponse({ success: true, result }))
      .catch((err) => sendResponse({ success: false, error: err.message }));
    return true;
  }

  if (message.type === "PUBLISH_GEM_CATALOGUE_ITEM") {
    handlePublishGemCatalogueItem(message.payload)
      .then((result) => sendResponse({ success: true, result }))
      .catch((err) => sendResponse({ success: false, error: err.message }));
    return true;
  }

  if (message.type === "BULK_UPDATE_GEM_CATALOGUE_ITEMS") {
    handleBulkUpdateGemCatalogueItems(message.payload)
      .then((result) => sendResponse({ success: true, result }))
      .catch((err) => sendResponse({ success: false, error: err.message }));
    return true;
  }

  if (message.type === "NOTIFY_OMS") {
    // content-gem.js can't reach the OMS tab directly (different origin,
    // no shared context) - this injects a visible banner into it instead,
    // so something like "captcha needed" is impossible to miss while
    // watching the GeM tab, not just a console.log here.
    notifyOmsTab(message.omsOrigin, message.text)
      .then(() => sendResponse({ success: true }))
      .catch((err) => sendResponse({ success: false, error: err.message }));
    return true;
  }
});

// Sync Checklist's "Sync" button - logs into the given firm's GeM account
// (same credential flow as GEM_LOGIN above), then drives content-gem.js
// through Catalogue -> Products -> Search My Offerings -> Product ID search
// -> Rate update -> Stock/Min Qty update, and finally reports back to OMS so
// the checklist row can auto-tick. Unlike handleGemLogin (a one-shot "just
// log me in" action), this pending state is NOT cleared once login
// completes - checkPendingCatalogueUpdate() in content-gem.js keeps driving
// it through every step below across each real page navigation.
async function handleUpdateGemCatalogueItem(payload) {
  const { gemUserId, gemPassword, gemMailId, firmCode, productId, newRate, newStock, newMinQty, listingId, omsOrigin } = payload || {};
  if (!gemUserId || !gemPassword) throw new Error("gemUserId aur gemPassword zaroori hain.");
  if (!productId) throw new Error("productId zaroori hai.");
  if (!listingId || !omsOrigin) throw new Error("listingId aur omsOrigin zaroori hain (checklist row ko wapas sync-mark karne ke liye).");

  await chrome.storage.local.set({
    pendingCatalogueUpdate: {
      gemUserId, gemPassword, gemMailId: gemMailId || "",
      firmCode: firmCode || "", productId, newRate, newStock, newMinQty,
      listingId, omsOrigin,
      step: "LOGIN_USERNAME",
      startedAt: Date.now(),
    },
  });

  // CATALOGUE_INDEX_URL, not GEM_LOGIN_URL - lets content-gem.js's
  // detectAlreadyLoggedIn() see whether a session is already active and
  // skip the whole login step for it, instead of always forcing a fresh login.
  const tab = await chrome.tabs.create({ url: CATALOGUE_INDEX_URL, active: true });
  return { tabId: tab.id, message: "GeM catalogue tab khola gaya - pehle se login hai to seedha update shuru hoga, warna login step aayega." };
}

// Sync Checklist's "Bulk Sync" button - every Pending listing under one firm
// in a single GeM tab/session, processed one item at a time rather than
// re-logging in per item. Stores the FULL list as pendingCatalogueQueue
// (items + currentIndex + the shared credentials), and separately sets
// pendingCatalogueUpdate to just the FIRST item - content-gem.js's existing
// per-item state machine (checkPendingCatalogueUpdate) runs completely
// unchanged for that item, with no idea it's part of a batch at all. Once it
// finishes that item (success or failure - see advanceCatalogueQueue below),
// content-gem.js asks background.js to advance the queue, which swaps
// pendingCatalogueUpdate to the NEXT item and reports whether one existed;
// content-gem.js then just navigates back to CATALOGUE_INDEX_URL to
// continue, same as a fresh single-item run (already-logged-in detection
// skips straight past the login step for every item after the first).
async function handleBulkUpdateGemCatalogueItems(payload) {
  const { gemUserId, gemPassword, gemMailId, firmCode, items, omsOrigin } = payload || {};
  if (!gemUserId || !gemPassword) throw new Error("gemUserId aur gemPassword zaroori hain.");
  if (!Array.isArray(items) || items.length === 0) throw new Error("items (kam se kam ek listing) zaroori hai.");
  if (!omsOrigin) throw new Error("omsOrigin zaroori hai (checklist rows ko wapas sync-mark karne ke liye).");

  const queueItems = items.map((it) => ({
    productId: it.productId,
    newRate: it.newRate,
    newStock: it.newStock,
    newMinQty: it.newMinQty,
    listingId: it.listingId,
  }));

  await chrome.storage.local.set({
    pendingCatalogueQueue: {
      gemUserId, gemPassword, gemMailId: gemMailId || "", firmCode: firmCode || "", omsOrigin,
      items: queueItems, currentIndex: 0, startedAt: Date.now(),
    },
    pendingCatalogueUpdate: {
      gemUserId, gemPassword, gemMailId: gemMailId || "",
      firmCode: firmCode || "", omsOrigin,
      ...queueItems[0],
      step: "LOGIN_USERNAME",
      startedAt: Date.now(),
    },
  });

  const tab = await chrome.tabs.create({ url: CATALOGUE_INDEX_URL, active: true });
  return {
    tabId: tab.id,
    message: `GeM catalogue tab khola gaya - ${queueItems.length} items ek-ek karke sync honge, poora batch complete hone tak.`,
  };
}

// Called by content-gem.js once a single item in a bulk run finishes
// (success or failure) - swaps pendingCatalogueUpdate to the next queued
// item (still logged in, same tab) and reports whether one existed. Clears
// pendingCatalogueQueue once the last item is done.
async function advanceCatalogueQueue() {
  const { pendingCatalogueQueue } = await chrome.storage.local.get("pendingCatalogueQueue");
  if (!pendingCatalogueQueue) return { hasNext: false };

  const nextIndex = pendingCatalogueQueue.currentIndex + 1;
  if (nextIndex >= pendingCatalogueQueue.items.length) {
    await chrome.storage.local.remove("pendingCatalogueQueue");
    return { hasNext: false };
  }

  const { gemUserId, gemPassword, gemMailId, firmCode, omsOrigin } = pendingCatalogueQueue;
  const nextItem = pendingCatalogueQueue.items[nextIndex];

  await chrome.storage.local.set({
    pendingCatalogueQueue: { ...pendingCatalogueQueue, currentIndex: nextIndex },
    pendingCatalogueUpdate: {
      gemUserId, gemPassword, gemMailId: gemMailId || "",
      firmCode: firmCode || "", omsOrigin,
      ...nextItem,
      step: "LOGIN_USERNAME",
      startedAt: Date.now(),
    },
  });

  return { hasNext: true };
}

// New Upload Link's "Publish to GeM" button. Same pending-state machine as
// handleUpdateGemCatalogueItem above (content-gem.js drives it across every
// page navigation), just a different mode: this firm has no offering for the
// product yet, so instead of searching its own catalogue it opens the
// marketplace product page and creates one - SELL THIS ITEM -> pair with the
// existing gem_catalog_id -> rate/stock/min qty + delivery state -> terms ->
// VALIDATE CATALOG AND PUBLISH -> OTP. Reuses pendingCatalogueUpdate rather
// than a second storage key so the whole login half of the flow (username +
// captcha, password + OTP, already-logged-in detection) stays one code path.
async function handlePublishGemCatalogueItem(payload) {
  const { gemUserId, gemPassword, gemMailId, firmCode, productUrl, newRate, newStock, newMinQty, state, entryId, omsOrigin } = payload || {};
  if (!gemUserId || !gemPassword) throw new Error("gemUserId aur gemPassword zaroori hain.");
  if (!productUrl) throw new Error("productUrl (GeM marketplace product link) zaroori hai.");
  if (!entryId || !omsOrigin) throw new Error("entryId aur omsOrigin zaroori hain (checklist row ko graduate karne ke liye).");

  await chrome.storage.local.set({
    pendingCatalogueUpdate: {
      mode: "publish",
      gemUserId, gemPassword, gemMailId: gemMailId || "",
      firmCode: firmCode || "", productUrl,
      newRate, newStock, newMinQty,
      state: state || "Gujarat",
      entryId, omsOrigin,
      step: "LOGIN_USERNAME",
      startedAt: Date.now(),
    },
  });

  // Same reasoning as handleUpdateGemCatalogueItem: opening the catalogue
  // index (not the SSO form) lets detectAlreadyLoggedIn() skip login when a
  // session is already active. The product page itself is opened by the
  // PUBLISH_OPEN_PRODUCT step once login is settled.
  const tab = await chrome.tabs.create({ url: CATALOGUE_INDEX_URL, active: true });
  return { tabId: tab.id, message: "GeM tab khola gaya - login check karke product page par jaake catalogue publish shuru hoga." };
}

// Called from content-gem.js once a brand-new catalogue is actually published
// on GeM - graduates the New Upload Link entry into a real Master List
// listing, the same thing "Push to Stock" does by hand.
async function markNewLinkPublished(omsOrigin, entryId) {
  const res = await fetch(`${omsOrigin}/api/gem-sync?action=mark_new_link_published`, { credentials: "include",
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id: entryId }),
  });
  if (!res.ok) {
    const errData = await res.json().catch(() => ({}));
    throw new Error(errData.error || `OMS publish-mark fail hua (status ${res.status}).`);
  }
}

// Called from content-gem.js once Rate/Stock/Min Qty are updated on GeM's
// own side - marks the Stock Update checklist entry as Synced directly via
// the plain POST action (no OMS login session needed, same as
// save_stock_fields/save_catalogue_links already work from this extension).
async function markChecklistSynced(omsOrigin, listingId) {
  const res = await fetch(`${omsOrigin}/api/gem-sync?action=mark_listing_synced`, { credentials: "include",
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id: listingId }),
  });
  if (!res.ok) {
    const errData = await res.json().catch(() => ({}));
    throw new Error(errData.error || `OMS sync-mark fail hua (status ${res.status}).`);
  }
}

// Records why ONE item in a bulk run couldn't be synced - leaves it Pending
// (still needs a real sync) but visible on its own row, same reasoning as
// markChecklistSynced above (no OMS session available from the GeM tab).
async function markChecklistSyncFailed(omsOrigin, listingId, reason) {
  const res = await fetch(`${omsOrigin}/api/gem-sync?action=mark_listing_sync_failed`, { credentials: "include",
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id: listingId, reason }),
  });
  if (!res.ok) {
    const errData = await res.json().catch(() => ({}));
    throw new Error(errData.error || `OMS sync-fail-mark fail hua (status ${res.status}).`);
  }
}

// Injects a self-dismissing banner into whichever open tab(s) match
// omsOrigin - uses chrome.scripting.executeScript (already have the
// "scripting" + host_permissions for both OMS origins) rather than needing
// any change on the OMS/Next.js side, since a plain webpage can't be
// messaged into by an extension without either a content script match or
// this. Silently does nothing if no matching tab is open right now.
async function notifyOmsTab(omsOrigin, text) {
  if (!omsOrigin) return;
  const tabs = await chrome.tabs.query({ url: `${omsOrigin}/*` });
  for (const tab of tabs) {
    try {
      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: (msg) => {
          const existingId = "__gemExtNotifyBanner";
          document.getElementById(existingId)?.remove();
          const el = document.createElement("div");
          el.id = existingId;
          el.textContent = msg;
          el.style.cssText =
            "position:fixed;top:0;left:0;right:0;z-index:2147483647;background:#facc15;color:#111;" +
            "font:700 14px/1.4 system-ui,sans-serif;text-align:center;padding:10px 16px;" +
            "box-shadow:0 2px 8px rgba(0,0,0,.3);cursor:pointer;";
          el.title = "Click to dismiss";
          el.onclick = () => el.remove();
          document.body.appendChild(el);
          setTimeout(() => el.remove(), 20000);
        },
        args: [text],
      });
    } catch (err) {
      console.warn(`[GeM Bill Auto-Submit] OMS tab (${tab.id}) me banner inject nahi hua:`, err.message);
    }
  }
}

// GeM Login Setup page's "Login" button - stashes the saved Username/
// Password/Mail so content-gem.js can fill them in (and fetch the login OTP
// from gemMailId, if given) once the login page loads, then opens/focuses
// that tab. Captcha is read via OCR too (content-gem.js calls the OMS's
// /api/gem-captcha-ocr directly, not through this background script) - only
// falls back to the user typing it if that OCR call fails.
async function handleGemLogin(payload, omsOrigin) {
  const { gemUserId, gemPassword, gemMailId } = payload || {};
  if (!gemUserId || !gemPassword) {
    throw new Error("gemUserId aur gemPassword zaroori hain.");
  }

  await chrome.storage.local.set({
    pendingGemLogin: {
      gemUserId, gemPassword, gemMailId: gemMailId || "", omsOrigin: omsOrigin || "",
      step: "USERNAME", startedAt: Date.now(),
    },
  });

  const tab = await chrome.tabs.create({ url: GEM_LOGIN_URL, active: true });
  return { tabId: tab.id, message: "GeM login tab khola gaya." };
}

async function handleSubmitBillToGem(payload) {
  const {
    firmCode, contractNo, billNo, billPdfUrl, firmName, gmailAccountEmail,
    billType, contractDate, buyerState, gstSplit, items, billId,
  } = payload;

  if (!firmCode || !contractNo || !billNo || !billPdfUrl) {
    throw new Error("firmCode, contractNo, billNo, aur billPdfUrl zaroori hain.");
  }

  // OMS's own origin (localhost vs the deployed domain), derived from the
  // PDF URL it already sent - used later to upload GeM's own invoice back.
  const omsOrigin = new URL(billPdfUrl).origin;

  // Gmail account ab email se link/store hota hai (gmailTokensByEmail), na
  // ki firmCode se - GeM Login Setup ke gemMailId aur is e-verify OTP ke
  // beech ek hi linked account share hota hai, do alag jagah link nahi
  // karna padta. OMS ab gmailAccountEmail me GeM Login Setup ka gemMailId
  // bhejta hai (Company Setup ka purana field ab yahan use nahi hota).
  if (!gmailAccountEmail) {
    throw new Error(
      `Firm "${firmName}" ka Mail ID GeM Login Setup me save nahi hai - pehle wahan is firm ka Mail ID save karo.`
    );
  }

  let tokenData = await getStoredTokenForEmail(gmailAccountEmail);

  if (!tokenData) {
    // Token nahi hai ya expire ho gaya — AUTOMATICALLY silent re-link try
    // karo, user ko kahi jaane ki zaroorat na pade.
    try {
      await linkGmailAccountForEmail(gmailAccountEmail); // silent-first, interactive fallback internally
      tokenData = await getStoredTokenForEmail(gmailAccountEmail);
    } catch {
      // silent bhi fail hua, interactive bhi cancel/fail hua - error neeche throw hoga
    }
  }

  if (!tokenData) {
    throw new Error(
      `"${gmailAccountEmail}" ka Gmail account link nahi ho paya. GeM Login Setup se ek baar "Login" chala ke Google consent confirm karo.`
    );
  }

  await chrome.storage.local.set({
    pendingBillSubmission: {
      firmCode, contractNo, billNo, billPdfUrl, firmName, gmailAccountEmail,
      billType, contractDate, buyerState, gstSplit, items, billId, omsOrigin,
      step: "SEARCH",
      startedAt: Date.now(),
    },
  });

  const tab = await chrome.tabs.create({ url: GEM_ORDERS_URL, active: true });

  return { tabId: tab.id, message: "GeM tab khola gaya, content script automation shuru karega." };
}

// Bill already fully submitted+verified on GeM, but OMS ke paas uski copy
// nahi hai (SUBMIT_BILL_TO_GEM ke GEM_DOCUMENT step ka pehla attempt fail ho
// gaya tha, jo non-fatal hai). Poora flow dobara chalane ke bajaye seedha
// order tak jaake, jo invoice already generated hai uska download link utha
// ke upload karta hai - GENERATE INVOICE/UPLOAD/E-VERIFY dobara chalane se
// already-invoiced order pe error ya duplicate invoice ka risk hota.
async function handleRetryGemDocument(payload) {
  const { firmCode, contractNo, billNo, billId, billPdfUrl } = payload;

  if (!firmCode || !contractNo || !billNo || !billId || !billPdfUrl) {
    throw new Error("firmCode, contractNo, billNo, billId, aur billPdfUrl zaroori hain.");
  }

  const omsOrigin = new URL(billPdfUrl).origin;

  await chrome.storage.local.set({
    pendingBillSubmission: {
      firmCode, contractNo, billNo, billId, omsOrigin,
      documentOnly: true,
      step: "SEARCH",
      startedAt: Date.now(),
    },
  });

  const tab = await chrome.tabs.create({ url: GEM_ORDERS_URL, active: true });

  return { tabId: tab.id, message: "GeM tab khola gaya, sirf invoice document fetch hoga." };
}

// ---------------------------------------------------------------------------
// 2. INTERNAL MESSAGES — content script + the extension's OWN popup
// ---------------------------------------------------------------------------
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === "GEM_LOGIN") {
    // Same handler GEM_LOGIN hits on the EXTERNAL listener above (the OMS
    // webapp's "Login" button) - this is the internal path, for the
    // extension's own popup "Login" button (popup/popup.js), which needs no
    // OMS tab open at all. omsOrigin is sent in the payload here since there
    // is no sender tab to derive it from.
    handleGemLogin(message.payload, message.payload?.omsOrigin || "")
      .then((result) => sendResponse({ success: true, result }))
      .catch((err) => sendResponse({ success: false, error: err.message }));
    return true;
  }

  if (message.type === "LINK_GMAIL_ACCOUNT") {
    // payload: { firmCode, knownEmail } — sent from popup/popup.js
    linkGmailAccountForFirm(message.payload.firmCode, message.payload.knownEmail)
      .then((email) => sendResponse({ success: true, email }))
      .catch((err) => sendResponse({ success: false, error: err.message }));
    return true;
  }

  if (message.type === "FETCH_OTP_FROM_GMAIL") {
    fetchLatestOtpFromGmail(message.gmailAccountEmail)
      .then((otp) => sendResponse({ success: true, otp }))
      .catch((err) => sendResponse({ success: false, error: err.message }));
    return true;
  }

  if (message.type === "ATTACH_FILE_TO_INPUT") {
    attachFileToInput(sender.tab.id, message.selector, message.fileUrl, message.fileName)
      .then(() => sendResponse({ success: true }))
      .catch((err) => sendResponse({ success: false, error: err.message }));
    return true;
  }

  if (message.type === "TRUSTED_CLICK") {
    // payload: { x, y } - viewport CSS-pixel coordinates (element.
    // getBoundingClientRect() center), sent from content-gem.js when a
    // plain element.click() silently didn't work on some GeM page (likely
    // an isTrusted check on GeM's own JS rejecting the synthetic click).
    trustedClick(sender.tab.id, message.x, message.y)
      .then(() => sendResponse({ success: true }))
      .catch((err) => sendResponse({ success: false, error: err.message }));
    return true;
  }

  if (message.type === "TRUSTED_TYPE") {
    // payload: { text } - types into whatever element is currently focused
    // in the tab. Same isTrusted problem as TRUSTED_CLICK above, but for
    // keyboard input: confirmed live on the Product Details HSN Code field
    // (Tax Invoice bills) - element.value + synthetic keydown/input/keyup
    // events never registered with GeM's own validation no matter how many
    // times it was retried, but the same value typed by hand worked
    // instantly. content-gem.js focuses the target field itself first (a
    // plain .focus() isn't gated the way keystrokes are), then asks for
    // this to actually "type" the text via CDP.
    trustedType(sender.tab.id, message.text)
      .then(() => sendResponse({ success: true }))
      .catch((err) => sendResponse({ success: false, error: err.message }));
    return true;
  }

  if (message.type === "FETCH_AND_UPLOAD_GEM_DOCUMENT") {
    fetchAndUploadGemDocument(message.gemDocumentUrl, message.billId, message.omsOrigin)
      .then(() => sendResponse({ success: true }))
      .catch((err) => sendResponse({ success: false, error: err.message }));
    return true;
  }

  if (message.type === "GET_PENDING_SUBMISSION") {
    chrome.storage.local.get("pendingBillSubmission").then((data) => {
      sendResponse({ success: true, data: data.pendingBillSubmission || null });
    });
    return true;
  }

  if (message.type === "GET_PENDING_LOGIN") {
    chrome.storage.local.get("pendingGemLogin").then((data) => {
      sendResponse({ success: true, data: data.pendingGemLogin || null });
    });
    return true;
  }

  if (message.type === "CLEAR_PENDING_LOGIN") {
    chrome.storage.local.remove("pendingGemLogin").then(() => sendResponse({ success: true }));
    return true;
  }

  if (message.type === "GET_PENDING_CATALOGUE_UPDATE") {
    chrome.storage.local.get("pendingCatalogueUpdate").then((data) => {
      sendResponse({ success: true, data: data.pendingCatalogueUpdate || null });
    });
    return true;
  }

  if (message.type === "SET_PENDING_CATALOGUE_UPDATE_STEP") {
    chrome.storage.local.get("pendingCatalogueUpdate").then(({ pendingCatalogueUpdate }) => {
      if (pendingCatalogueUpdate) {
        pendingCatalogueUpdate.step = message.step;
        chrome.storage.local.set({ pendingCatalogueUpdate }).then(() => sendResponse({ success: true }));
      } else {
        sendResponse({ success: false });
      }
    });
    return true;
  }

  if (message.type === "CLEAR_PENDING_CATALOGUE_UPDATE") {
    chrome.storage.local.remove("pendingCatalogueUpdate").then(() => sendResponse({ success: true }));
    return true;
  }

  if (message.type === "MARK_NEW_LINK_PUBLISHED") {
    // payload: { omsOrigin, entryId } - sent once content-gem.js finishes the
    // publish flow (OTP verified), so the New Upload Link row graduates.
    markNewLinkPublished(message.omsOrigin, message.entryId)
      .then(() => sendResponse({ success: true }))
      .catch((err) => sendResponse({ success: false, error: err.message }));
    return true;
  }

  if (message.type === "MARK_CHECKLIST_SYNCED") {
    // payload: { omsOrigin, listingId } - sent once content-gem.js finishes
    // (or gives up on) the catalogue update, so OMS's Sync Checklist reflects
    // the outcome without the user having to tick it by hand.
    markChecklistSynced(message.omsOrigin, message.listingId)
      .then(() => sendResponse({ success: true }))
      .catch((err) => sendResponse({ success: false, error: err.message }));
    return true;
  }

  if (message.type === "MARK_CHECKLIST_SYNC_FAILED") {
    // payload: { omsOrigin, listingId, reason } - sent when a bulk run gives
    // up on ONE item (captcha kept coming back wrong, a field wasn't found)
    // so that item's row can show a visible warning instead of just staying
    // silently Pending, while the rest of the batch keeps going.
    markChecklistSyncFailed(message.omsOrigin, message.listingId, message.reason)
      .then(() => sendResponse({ success: true }))
      .catch((err) => sendResponse({ success: false, error: err.message }));
    return true;
  }

  if (message.type === "ADVANCE_CATALOGUE_QUEUE") {
    // Sent by content-gem.js right after finishing ONE item of a bulk run
    // (see handleBulkUpdateGemCatalogueItems/advanceCatalogueQueue above).
    advanceCatalogueQueue()
      .then((result) => sendResponse({ success: true, ...result }))
      .catch((err) => sendResponse({ success: false, error: err.message }));
    return true;
  }

  if (message.type === "LIST_LINKED_GMAILS") {
    chrome.storage.local.get("gmailTokensByEmail").then(({ gmailTokensByEmail = {} }) => {
      sendResponse({ success: true, emails: Object.keys(gmailTokensByEmail) });
    });
    return true;
  }

  if (message.type === "FETCH_LOGIN_OTP") {
    // payload: { gemMailId, sinceTs } - sent from content-gem.js's GeM
    // Login OTP step (distinct from the bill-submission OTP fetch above,
    // which is keyed by firmCode against an already-linked Gmail account).
    fetchLoginOtp(message.gemMailId, message.sinceTs)
      .then((otp) => sendResponse({ success: true, otp }))
      .catch((err) => sendResponse({ success: false, error: err.message }));
    return true;
  }

  if (message.type === "SET_PENDING_LOGIN_STEP") {
    chrome.storage.local.get("pendingGemLogin").then(({ pendingGemLogin }) => {
      if (pendingGemLogin) {
        pendingGemLogin.step = message.step;
        chrome.storage.local.set({ pendingGemLogin }).then(() => sendResponse({ success: true }));
      } else {
        sendResponse({ success: false });
      }
    });
    return true;
  }
});

// ---------------------------------------------------------------------------
// 3. PER-FIRM GMAIL ACCOUNT LINKING
// ---------------------------------------------------------------------------
// Firm Master me pehle se stored gmailAccountEmail use karke login_hint se
// account-chooser SKIP karne ki koshish karta hai. Agar us email se Chrome
// me already session hai aur pehle consent diya ja chuka hai, to SILENTLY
// (bina kisi popup ke) naya token mil jata hai.
//
// AUTH FLOW: authorization-code grant (response_type=code), NOT the old
// implicit grant (response_type=token). The implicit grant only ever hands
// back a short-lived (~1hr) access_token with NO refresh_token - Google
// simply never issues one for that grant type, by design (OAuth2 spec), so
// every single hour (and definitely by "the next day") the user had to
// click through Link Gmail again, no way around it. The code grant +
// access_type=offline gets a refresh_token instead, which
// getStoredTokenForFirm/getStoredTokenForEmail below use to silently mint a
// fresh access token via refreshAccessToken() - a plain server-to-server
// fetch() to Google, no chrome.identity/webview/browser-session dependency
// at all, so it keeps working even after the browser restarts or a day passes.

// Silent attempt — koi UI nahi dikhta agar successful ho
// Without a client secret (only the Client ID is set up) the code grant
// cannot be exchanged, so the old implicit grant is used instead: a ~1 hour
// access token, renewed silently (prompt=none) from the Google login in this
// Chrome whenever it runs out - see renewWithoutSecret below.
const NO_SECRET = !OAUTH_CLIENT_SECRET || /REPLACE_WITH/.test(OAUTH_CLIENT_SECRET);

function tokenFromRedirect(redirectUrl) {
  const p = new URLSearchParams(new URL(redirectUrl).hash.replace(/^#/, ""));
  const accessToken = p.get("access_token");
  if (!accessToken) throw new Error(p.get("error_description") || p.get("error") || "Access token nahi mila.");
  assertGmailScope(p.get("scope"));
  return { accessToken, refreshToken: null, expiresIn: Number(p.get("expires_in")) || 3600 };
}

async function renewWithoutSecret(tokenData) {
  if (!NO_SECRET || !tokenData || !tokenData.email) return null;
  const fresh = await trySilentAuth(tokenData.email);
  if (!fresh) return null;
  return { ...tokenData, accessToken: fresh.accessToken, expiresAt: Date.now() + fresh.expiresIn * 1000 };
}

// Google login in a NORMAL Chrome tab instead of launchWebAuthFlow. That API
// allows only one flow at a time in the whole browser ("Only one web auth
// flow is allowed at a time") and a stuck/hidden one blocks every new try.
// A tab has no such limit: we watch it until Google redirects to
// REDIRECT_URI, read the URL, and close the tab.
function authViaTab(authUrl) {
  return new Promise((resolve, reject) => {
    chrome.tabs.create({ url: authUrl, active: true }, (tab) => {
      if (chrome.runtime.lastError || !tab) {
        reject(new Error(chrome.runtime.lastError?.message || "Could not open the Google login tab."));
        return;
      }
      const tabId = tab.id;
      let done = false;
      const finish = (fn, arg) => {
        if (done) return;
        done = true;
        chrome.tabs.onUpdated.removeListener(onUpdated);
        chrome.tabs.onRemoved.removeListener(onRemoved);
        clearTimeout(timer);
        fn(arg);
      };
      const onUpdated = (id, info, t) => {
        if (id !== tabId) return;
        const url = info.url || (t && t.url) || "";
        if (url.startsWith(REDIRECT_URI)) {
          chrome.tabs.remove(tabId, () => void chrome.runtime.lastError);
          finish(resolve, url);
        }
      };
      const onRemoved = (id) => {
        if (id === tabId) finish(reject, new Error("The Google login tab was closed before Allow was pressed."));
      };
      chrome.tabs.onUpdated.addListener(onUpdated);
      chrome.tabs.onRemoved.addListener(onRemoved);
      const timer = setTimeout(() => {
        chrome.tabs.remove(tabId, () => void chrome.runtime.lastError);
        finish(reject, new Error("Google login was not finished within 5 minutes."));
      }, 5 * 60 * 1000);
    });
  });
}

// Silent renewal is done with the refresh token (client secret present), so
// no hidden Google window is ever opened. Only the no-secret setup needs it.
async function trySilentAuth(email) {
  if (!NO_SECRET) return null;
  const authUrl = buildAuthUrl(email, /* interactive */ false);
  try {
    const responseUrl = await new Promise((resolve, reject) => {
      chrome.identity.launchWebAuthFlow({ url: authUrl, interactive: false }, (responseUrl) => {
        const lastError = chrome.runtime.lastError;
        if (lastError || !responseUrl) reject(new Error(lastError?.message || "Silent auth fail."));
        else resolve(responseUrl);
      });
    });
    return tokenFromRedirect(responseUrl);
  } catch {
    return null;
  }
}

// Interactive: opens Google's login in a tab, account pre-selected via login_hint.
async function tryInteractiveAuth(email) {
  const responseUrl = await authViaTab(buildAuthUrl(email, /* interactive */ true));
  if (NO_SECRET) return tokenFromRedirect(responseUrl);
  const code = parseCodeFromRedirect(responseUrl);
  return exchangeCodeForTokens(code);
}

function buildAuthUrl(email, interactive) {
  if (NO_SECRET) {
    return `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({
      client_id: OAUTH_CLIENT_ID,
      response_type: "token",
      redirect_uri: REDIRECT_URI,
      scope: "https://www.googleapis.com/auth/gmail.readonly email",
      login_hint: email,
      prompt: interactive ? "consent" : "none",
    }).toString()}`;
  }
  const params = new URLSearchParams({
    client_id: OAUTH_CLIENT_ID,
    response_type: "code",
    access_type: "offline", // required to get a refresh_token back
    redirect_uri: REDIRECT_URI,
    scope: "https://www.googleapis.com/auth/gmail.readonly email",
    login_hint: email, // YE KEY CHANGE HAI — email pehle se pata hai to pre-fill/skip ho jata hai
    // "consent" (not just default) forces Google to actually re-issue a
    // refresh_token on this interactive run even if one was granted before -
    // without it, a second authorization for the same account can come back
    // with no refresh_token at all.
    prompt: interactive ? "consent" : "none",
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
}

// The code-grant redirect carries ?code=... in the query string (not
// #access_token=... in the hash, like the old implicit grant did).
function parseCodeFromRedirect(redirectUrl) {
  const params = new URL(redirectUrl).searchParams;
  const code = params.get("code");
  if (!code) throw new Error(params.get("error_description") || params.get("error") || "Authorization code nahi mila.");
  return code;
}

// One-time: exchange an authorization code for an access_token +
// refresh_token pair. Server-to-server call (extension -> Google), no
// browser UI involved.
async function exchangeCodeForTokens(code) {
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: OAUTH_CLIENT_ID,
      client_secret: OAUTH_CLIENT_SECRET,
      redirect_uri: REDIRECT_URI,
      grant_type: "authorization_code",
    }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error_description || data.error || "Token exchange fail hua.");
  assertGmailScope(data.scope);
  return { accessToken: data.access_token, refreshToken: data.refresh_token || null, expiresIn: data.expires_in };
}

// Repeatable: mint a fresh access_token from an already-stored
// refresh_token. This is what makes "connect once, works forever" actually
// happen - called silently by getStoredTokenForFirm/getStoredTokenForEmail
// whenever the cached access_token has expired.
async function refreshAccessToken(refreshToken) {
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: OAUTH_CLIENT_ID,
      client_secret: OAUTH_CLIENT_SECRET,
      refresh_token: refreshToken,
      grant_type: "refresh_token",
    }),
  });
  const data = await res.json();
  // A revoked/expired refresh_token (user removed access in their Google
  // account, or it went unused for 6+ months) surfaces here as an error -
  // that's the ONLY case that should still require a real re-link.
  if (!res.ok) throw new Error(data.error_description || data.error || "Refresh token fail hua.");
  return { accessToken: data.access_token, expiresIn: data.expires_in };
}

// A silent refresh (or a re-consent that Google decides not to re-issue a
// refresh_token for) won't always carry a new refreshToken - fall back to
// whatever was already stored for this account rather than losing it.
function mergeTokenData(existingTokenData, tokenResult, email) {
  return {
    accessToken: tokenResult.accessToken,
    refreshToken: tokenResult.refreshToken || existingTokenData?.refreshToken || null,
    expiresAt: Date.now() + tokenResult.expiresIn * 1000,
    email,
  };
}

// Popup se ya OMS se call hota hai — firm ke saath uska pehle se pata Gmail email bhi aata hai
async function linkGmailAccountForFirm(firmCode, knownEmail) {
  if (!knownEmail) {
    throw new Error("Is firm ka Gmail email Firm Master me set nahi hai — pehle wahan daalo.");
  }

  // Pehle SILENT try karo — agar already logged in + consented hai to koi popup nahi dikhega
  let tokenResult = await trySilentAuth(knownEmail);

  // Silent fail hua to interactive (email pre-filled, poori list nahi) try karo
  if (!tokenResult) {
    tokenResult = await tryInteractiveAuth(knownEmail);
  }

  // Verify karo ki jo account authorize hua wahi email hai jo expect kiya tha
  const profileRes = await fetch("https://www.googleapis.com/oauth2/v2/userinfo", {
    headers: { Authorization: `Bearer ${tokenResult.accessToken}` },
  });
  const profile = await profileRes.json();

  if (profile.email.toLowerCase() !== knownEmail.toLowerCase()) {
    throw new Error(
      `Authorize hua account (${profile.email}) Firm Master me set email (${knownEmail}) se MATCH nahi karta. Sahi account select karo.`
    );
  }

  const { gmailTokens = {} } = await chrome.storage.local.get("gmailTokens");
  const tokenData = mergeTokenData(gmailTokens[firmCode], tokenResult, profile.email);
  gmailTokens[firmCode] = tokenData;
  await chrome.storage.local.set({ gmailTokens });

  // Also saved under the unified by-email store (gmailTokensByEmail) - a
  // link done here (via the extension's own popup) is then immediately
  // usable by GeM Login Setup's "Login" button and the bill-submission
  // e-verify OTP too, since both now look up by email, not firmCode.
  const { gmailTokensByEmail = {} } = await chrome.storage.local.get("gmailTokensByEmail");
  gmailTokensByEmail[profile.email.toLowerCase()] = tokenData;
  await chrome.storage.local.set({ gmailTokensByEmail });

  return profile.email;
}

async function getStoredTokenForFirm(firmCode) {
  const { gmailTokens = {} } = await chrome.storage.local.get("gmailTokens");
  const tokenData = gmailTokens[firmCode];
  if (!tokenData) return null;
  if (Date.now() < tokenData.expiresAt) return tokenData;

  // Access token expired - if we have a refresh_token, mint a fresh access
  // token silently (no chrome.identity/webview/popup involved at all), so
  // this only ever falls through to "needs a real re-link" if the refresh
  // token itself has actually been revoked/expired.
  if (tokenData.refreshToken) {
    try {
      const refreshed = await refreshAccessToken(tokenData.refreshToken);
      const updated = { ...tokenData, accessToken: refreshed.accessToken, expiresAt: Date.now() + refreshed.expiresIn * 1000 };
      gmailTokens[firmCode] = updated;
      await chrome.storage.local.set({ gmailTokens });
      return updated;
    } catch (err) {
      console.error(`Refresh token for firm ${firmCode} failed/revoked:`, err.message);
      return null;
    }
  }

  // No client secret: renew silently from the Google login in this Chrome.
  const renewed = await renewWithoutSecret(tokenData);
  if (renewed) {
    gmailTokens[firmCode] = renewed;
    await chrome.storage.local.set({ gmailTokens });
    return renewed;
  }
  return null; // old token predates this fix (no refreshToken saved) - needs one real re-link
}

// Same silent-then-interactive linking as linkGmailAccountForFirm, but keyed
// by the email address itself rather than a firmCode - used for the GeM
// Login Setup page's OTP step, which has a gemMailId but no firm-master
// Gmail link. Kept in a separate storage key (gmailTokensByEmail) so it can
// never collide with or disturb the firmCode-keyed bill-submission tokens.
async function getStoredTokenForEmail(email) {
  const { gmailTokensByEmail = {} } = await chrome.storage.local.get("gmailTokensByEmail");
  const tokenData = gmailTokensByEmail[email.toLowerCase()];
  if (!tokenData) return null;
  if (Date.now() < tokenData.expiresAt) return tokenData;

  if (tokenData.refreshToken) {
    try {
      const refreshed = await refreshAccessToken(tokenData.refreshToken);
      const updated = { ...tokenData, accessToken: refreshed.accessToken, expiresAt: Date.now() + refreshed.expiresIn * 1000 };
      gmailTokensByEmail[email.toLowerCase()] = updated;
      await chrome.storage.local.set({ gmailTokensByEmail });
      return updated;
    } catch (err) {
      console.error(`Refresh token for ${email} failed/revoked:`, err.message);
      return null;
    }
  }

  const renewed = await renewWithoutSecret(tokenData);
  if (renewed) {
    gmailTokensByEmail[email.toLowerCase()] = renewed;
    await chrome.storage.local.set({ gmailTokensByEmail });
    return renewed;
  }
  return null; // old token predates this fix (no refreshToken saved) - needs one real re-link
}

// Two OTP requests for the same Gmail at once (auto step + the page button)
// share ONE Google login instead of opening two.
const linkInFlight = new Map();
function linkGmailAccountForEmail(email) {
  const key = String(email || "").toLowerCase();
  if (!linkInFlight.has(key)) {
    linkInFlight.set(key, linkGmailAccountForEmailNow(email).finally(() => linkInFlight.delete(key)));
  }
  return linkInFlight.get(key);
}

async function linkGmailAccountForEmailNow(email) {
  let tokenResult = await trySilentAuth(email);
  if (!tokenResult) {
    tokenResult = await tryInteractiveAuth(email);
  }

  const profileRes = await fetch("https://www.googleapis.com/oauth2/v2/userinfo", {
    headers: { Authorization: `Bearer ${tokenResult.accessToken}` },
  });
  const profile = await profileRes.json();

  if (profile.email.toLowerCase() !== email.toLowerCase()) {
    throw new Error(
      `Authorize hua account (${profile.email}) is credential ke Mail ID (${email}) se MATCH nahi karta. Sahi account select karo.`
    );
  }

  const { gmailTokensByEmail = {} } = await chrome.storage.local.get("gmailTokensByEmail");
  const tokenData = mergeTokenData(gmailTokensByEmail[email.toLowerCase()], tokenResult, profile.email);
  gmailTokensByEmail[email.toLowerCase()] = tokenData;
  await chrome.storage.local.set({ gmailTokensByEmail });

  return profile.email;
}

// GeM Login Setup's OTP step - "Generate OTP" was just clicked on the GeM
// login page, this polls gemMailId's inbox for it. NOT YET CONFIRMED: the
// login OTP email's exact sender/subject - reuses the same
// "from:noreply@gem.gov.in subject:OTP" query confirmed for the
// bill-submission e-verify OTP, since it's the same institution and both are
// GeM OTP mails, but this specific email hasn't been seen live yet.
// Google's consent page has a checkbox for Gmail. If it was left unticked the
// token cannot read mail - refuse to save such a token, with a clear message.
const GMAIL_SCOPE_MISSING =
  "Gmail permission was not given. In the Google tab, TICK the box 'Read / View your email messages and settings', then press Continue.";
function assertGmailScope(scope) {
  if (scope && !/gmail\.readonly|mail\.google\.com/.test(scope)) throw new Error(GMAIL_SCOPE_MISSING);
}

async function forgetGmailToken(email) {
  const key = String(email || "").toLowerCase();
  const { gmailTokensByEmail = {}, gmailTokens = {} } = await chrome.storage.local.get(["gmailTokensByEmail", "gmailTokens"]);
  delete gmailTokensByEmail[key];
  for (const k of Object.keys(gmailTokens)) if ((gmailTokens[k]?.email || "").toLowerCase() === key) delete gmailTokens[k];
  await chrome.storage.local.set({ gmailTokensByEmail, gmailTokens });
}

async function fetchLoginOtp(email, sinceTs) {
  if (!email) {
    throw new Error("Is credential ka Mail ID save nahi hai - GeM Login Setup me pehle wo bhi bharo.");
  }

  let tokenData = await getStoredTokenForEmail(email);
  if (!tokenData) {
    // First time for this email (or expired) - this pops the Google
    // consent screen right there on the GeM tab, one-time only.
    await linkGmailAccountForEmail(email);
    tokenData = await getStoredTokenForEmail(email);
  }
  if (!tokenData) {
    throw new Error(`"${email}" ka Gmail account link nahi ho paya.`);
  }

  try {
    return await pollGmailForOtp(tokenData.accessToken, sinceTs);
  } catch (err) {
    if (!/insufficient authentication scopes|invalid credentials|unauthenticated/i.test(err.message)) throw err;
    // Old token without Gmail permission: forget it and log in again once.
    await forgetGmailToken(email);
    await linkGmailAccountForEmail(email);
    const fresh = await getStoredTokenForEmail(email);
    if (!fresh) throw new Error(GMAIL_SCOPE_MISSING);
    return pollGmailForOtp(fresh.accessToken, sinceTs);
  }
}

// ---------------------------------------------------------------------------
// 4. GMAIL OTP FETCH (email ke hisaab se sahi account ka token use karta hai -
//    same gmailTokensByEmail store as GeM Login Setup's OTP fetch)
// ---------------------------------------------------------------------------
async function fetchLatestOtpFromGmail(email) {
  if (!email) {
    throw new Error("Is bill ke firm ka Mail ID GeM Login Setup me save nahi hai.");
  }
  const tokenData = await getStoredTokenForEmail(email);
  if (!tokenData) {
    throw new Error(`"${email}" ka Gmail account link nahi hai ya token expire ho gaya — GeM Login Setup se "Login" chala ke dobara link karo.`);
  }
  // Confirmed live: without a time cutoff, an OLD OTP email (from an
  // earlier test/attempt) got picked up and GeM rejected it ("OTP does not
  // match"). Only messages received from just before this fetch started are
  // accepted - a small negative buffer covers clock skew between this
  // machine and Gmail's servers, not a real waiting window.
  return pollGmailForOtp(tokenData.accessToken, Date.now() - 30 * 1000);
}

// Shared by both OTP flows (bill-submission e-verify, GeM Login OTP) - only
// the token and the "accept mail received after this time" cutoff differ.
async function pollGmailForOtp(accessToken, acceptAfterMs) {
  // Gmail's search index can lag a brand-new message by well over the
  // ~45s this used to allow for - widened to ~2 minutes.
  const maxAttempts = 40;
  const pollIntervalMs = 3000;

  // Confirmed live: from:noreply@gem.gov.in ALONE isn't enough - GeM sends
  // plenty of other mail from that same address too (order/contract
  // notifications), which were crowding out the actual OTP email from the
  // most-recent-N results. subject:OTP (a single word, not the full phrase
  // in quotes - that failed once before, possibly a tokenization/
  // punctuation mismatch) narrows it back down reliably.
  // Wider net: any gem.gov.in sender, any folder (Spam too), last day only.
  // The body is still checked for an OTP and the time cutoff below.
  const query = encodeURIComponent("from:gem.gov.in newer_than:1d in:anywhere");

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const listRes = await fetch(
      `https://www.googleapis.com/gmail/v1/users/me/messages?q=${query}&maxResults=8&includeSpamTrash=true`,
      { headers: { Authorization: `Bearer ${accessToken}` } }
    );
    const listData = await listRes.json();

    if (listData.error) {
      // Surface the real Gmail API error instead of masking it as a plain
      // "email not found" timeout - a bad/expired token or missing scope
      // looks identical to "no email yet" otherwise, wasting the whole
      // retry window on something a retry can't fix.
      throw new Error(`Gmail API error: ${listData.error.message || JSON.stringify(listData.error)}`);
    }

    console.log(
      `[GeM Bill Auto-Submit] OTP poll attempt ${attempt + 1}/${maxAttempts}: ${listData.messages?.length || 0} message(s) matched the GeM mail query.`
    );

    if (listData.messages && listData.messages.length > 0) {
      for (const { id: msgId } of listData.messages) {
        const msgRes = await fetch(
          `https://www.googleapis.com/gmail/v1/users/me/messages/${msgId}?format=full`,
          { headers: { Authorization: `Bearer ${accessToken}` } }
        );
        const msgData = await msgRes.json();

        const receivedAt = Number(msgData.internalDate); // epoch ms
        if (receivedAt < acceptAfterMs) {
          console.log(
            `[GeM Bill Auto-Submit] Message ${msgId} skipped - received ${new Date(receivedAt).toISOString()}, older than this fetch's cutoff.`
          );
          continue;
        }

        const bodyText = extractEmailBodyText(msgData);
        const otp = extractOtpFromText(bodyText);
        console.log(
          `[GeM Bill Auto-Submit] Message ${msgId} (received ${new Date(receivedAt).toISOString()}) body (first 200 chars): ${bodyText.slice(0, 200)} | OTP extracted: ${otp || "none"}`
        );
        if (otp) return otp;
      }
    }

    await new Promise((r) => setTimeout(r, pollIntervalMs));
  }

  throw new Error(`${(maxAttempts * pollIntervalMs) / 1000} second me OTP email nahi mila.`);
}

function extractEmailBodyText(gmailMessage) {
  function decodePart(part) {
    if (part.body?.data) {
      return atob(part.body.data.replace(/-/g, "+").replace(/_/g, "/"));
    }
    if (part.parts) {
      return part.parts.map(decodePart).join(" ");
    }
    return "";
  }
  return decodePart(gmailMessage.payload || {});
}

function extractOtpFromText(rawText) {
  // The email body is HTML (confirmed live: "<!DOCTYPE html><head>...<table
  // ..."), not plain text - a tag sitting right between "is" and the digits
  // (e.g. "is <b>530446</b>") would otherwise break a direct match, so tags
  // are stripped first.
  const text = rawText.replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ");

  // Confirmed live 20-Aug-2026 body: "Your OTP for transaction on the
  // Government e-Marketplace is 396507. This OTP is valid for 10 minutes."
  // Matching "is <6 digits>" (rather than a bare \d{6}) avoids accidentally
  // grabbing an unrelated 6-digit number elsewhere in the email/footer.
  if (!/otp|one time password|verification code/i.test(text)) return null;
  const match =
    text.match(/\bis\s*:?\s*(\d{6})\b/i) ||
    text.match(/(?:otp|password|code)[^0-9]{0,40}(\d{6})\b/i) ||
    text.match(/\b(\d{6})\b[^0-9]{0,30}(?:is your|is the)\s+(?:otp|one time|verification)/i);
  return match ? match[1] : null;
}

// ---------------------------------------------------------------------------
// 5. FILE INPUT ME PDF ATTACH KARNA (chrome.debugger API se, kyunki normal JS
//    se file input set nahi ho sakta security restriction ki wajah se)
// ---------------------------------------------------------------------------
async function attachFileToInput(tabId, selector, fileUrl, fileName) {
  const downloadId = await new Promise((resolve, reject) => {
    chrome.downloads.download(
      {
        url: fileUrl,
        filename: fileName || "gem-bill-temp.pdf",
        // Without this, Chrome appends " (1)", " (2)", etc. on a repeat run
        // with the same filename - and GeM rejects uploaded filenames
        // containing spaces/parentheses, so re-runs would keep failing.
        conflictAction: "overwrite",
      },
      (id) => {
        if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
        else resolve(id);
      }
    );
  });

  const filePath = await waitForDownloadComplete(downloadId);

  await new Promise((resolve, reject) => {
    chrome.debugger.attach({ tabId }, "1.3", () => {
      if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));

      chrome.debugger.sendCommand({ tabId }, "DOM.getDocument", {}, (doc) => {
        chrome.debugger.sendCommand(
          { tabId },
          "DOM.querySelector",
          { nodeId: doc.root.nodeId, selector },
          (result) => {
            chrome.debugger.sendCommand(
              { tabId },
              "DOM.setFileInputFiles",
              { files: [filePath], nodeId: result.nodeId },
              () => {
                chrome.debugger.detach({ tabId });
                resolve();
              }
            );
          }
        );
      });
    });
  });
}

function waitForDownloadComplete(downloadId) {
  return new Promise((resolve, reject) => {
    chrome.downloads.onChanged.addListener(function listener(delta) {
      if (delta.id === downloadId && delta.state?.current === "complete") {
        chrome.downloads.onChanged.removeListener(listener);
        chrome.downloads.search({ id: downloadId }, (results) => {
          if (results[0]) resolve(results[0].filename);
          else reject(new Error("Downloaded file ka path nahi mila."));
        });
      }
    });
  });
}

// ---------------------------------------------------------------------------
// 6. GENUINELY TRUSTED CLICK (chrome.debugger's Input.dispatchMouseEvent) -
//    for the rare button whose page JS checks event.isTrusted and silently
//    ignores a plain element.click() (script-dispatched, always untrusted).
//    CDP-injected input goes through the browser's real input pipeline, the
//    same mechanism tools like Puppeteer/Selenium use for a "real" click -
//    a page's own JS cannot tell it apart from an actual mouse click.
// ---------------------------------------------------------------------------
function sendDebuggerCommand(tabId, method, params) {
  return new Promise((resolve, reject) => {
    chrome.debugger.sendCommand({ tabId }, method, params, (result) => {
      if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
      else resolve(result);
    });
  });
}

async function trustedClick(tabId, x, y) {
  await new Promise((resolve, reject) => {
    chrome.debugger.attach({ tabId }, "1.3", () => {
      if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
      resolve();
    });
  });

  try {
    await sendDebuggerCommand(tabId, "Input.dispatchMouseEvent", { type: "mouseMoved", x, y, button: "none" });
    await sendDebuggerCommand(tabId, "Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
    await sendDebuggerCommand(tabId, "Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
  } finally {
    await new Promise((resolve) => chrome.debugger.detach({ tabId }, () => resolve()));
  }
}

// Same trusted-input escape hatch as trustedClick above, but for typing.
// Input.insertText types into whatever element already has focus in the
// tab - content-gem.js is responsible for focusing the right field first
// (a plain .focus() call is fine; it's keystrokes specifically that GeM's
// page seems to gate on isTrusted, not focus).
async function trustedType(tabId, text) {
  await new Promise((resolve, reject) => {
    chrome.debugger.attach({ tabId }, "1.3", () => {
      if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
      resolve();
    });
  });

  try {
    await sendDebuggerCommand(tabId, "Input.insertText", { text: String(text) });
  } finally {
    await new Promise((resolve) => chrome.debugger.detach({ tabId }, () => resolve()));
  }
}

// ---------------------------------------------------------------------------
// 6. GeM KA APNA OFFICIAL INVOICE PDF FETCH KARKE OMS ME UPLOAD KARNA
// ---------------------------------------------------------------------------
// Runs after a successful OTP-verified submission. content-gem.js finds the
// "Download Invoice" button's URL and hands it here - fetched directly
// (credentials: "include" sends the GeM session cookies, since
// fulfilment.gem.gov.in is in this extension's host_permissions) rather than
// via chrome.downloads, so the bytes never touch disk and can go straight to
// OMS's upload endpoint.
async function fetchAndUploadGemDocument(gemDocumentUrl, billId, omsOrigin) {
  if (!billId || !omsOrigin) {
    throw new Error("billId ya omsOrigin missing hai - purane bill ke liye ye feature available nahi hai.");
  }

  const pdfRes = await fetch(gemDocumentUrl, { credentials: "include" });
  if (!pdfRes.ok) {
    throw new Error(`GeM se document fetch fail hua (status ${pdfRes.status}).`);
  }
  const pdfBytes = await pdfRes.arrayBuffer();
  if (pdfBytes.byteLength === 0) {
    throw new Error("GeM se khaali file mili.");
  }

  const uploadRes = await fetch(`${omsOrigin}/api/bills/${billId}/gem-document`, { credentials: "include",
    method: "POST",
    headers: { "Content-Type": "application/pdf" },
    body: pdfBytes,
  });
  if (!uploadRes.ok) {
    const errData = await uploadRes.json().catch(() => ({}));
    throw new Error(errData.error || `OMS upload fail hua (status ${uploadRes.status}).`);
  }
}

})();
