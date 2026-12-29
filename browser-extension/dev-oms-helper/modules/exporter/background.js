// DEV OMS Helper: "exporter" background, in its own scope (see shim.js).
(function () {
// ===== GeM Bid Sync -> Dev OMS bridge =====
// Runs as an MV3 service worker so the automated sync driver in content.js
// (which runs on bidplus.gem.gov.in) can reach the OMS API without hitting
// CORS - host_permissions in manifest.json grants this worker (and, since
// they're static rather than optional_host_permissions, content.js's own
// fetches too) cross-origin access with no runtime permission prompt needed,
// unlike the popup's chrome.permissions.request() flow which requires a
// live user gesture and can't fire from an unattended background run.

const OMS_URL_KEY = "gemOmsUrl";
// Was "http://localhost:3000" - that silently broke every Start-Sync run
// against the deployed OMS: the popup's OMS URL field defaults to whatever
// this constant is, and if nobody ever opens the popup to change it, this
// worker polls/posts to localhost forever while the real run sits in the
// deployed OMS's database, never picked up. Defaulting to the actual
// deployed OMS (also a static host_permission in manifest.json, so no
// runtime permission prompt) means Start Sync works out of the box; a
// local-dev OMS still works by typing http://localhost:3000 into the
// popup's OMS Server URL field, which is stored and always takes priority.
const DEFAULT_API_BASE = "https://oms.deventerprisegroup.com";
// The OMS moved off this deployment - a URL saved in the popup before the
// move would otherwise keep winning over the new default forever.
const OLD_API_BASES = ["https://dev-oms-blush.vercel.app"];

async function getApiBase() {
  const data = await chrome.storage.local.get(OMS_URL_KEY);
  const stored = (data[OMS_URL_KEY] || "").trim().replace(/\/+$/, "");
  if (OLD_API_BASES.includes(stored)) {
    await chrome.storage.local.set({ [OMS_URL_KEY]: DEFAULT_API_BASE });
    return DEFAULT_API_BASE;
  }
  return stored || DEFAULT_API_BASE;
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message) return;

  if (message.type === "GEM_BID_SYNC_STATUS") {
    (async () => {
      try {
        const apiBase = await getApiBase();
        const qs = message.runId ? `?runId=${encodeURIComponent(message.runId)}` : "";
        const res = await fetch(`${apiBase}/api/gem-bids/sync/status${qs}`, { credentials: "include" });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        sendResponse({ ok: true, run: data.run || null });
      } catch (err) {
        sendResponse({ ok: false, error: err.message });
      }
    })();
    return true;
  }

  if (message.type === "GEM_BID_SYNC_PROGRESS") {
    (async () => {
      try {
        // Stamped on every progress tick (content.js sends these frequently
        // while a batch is actively scraping) - see LAST_PROGRESS_KEY below,
        // what clearOrphanedClaimIfAny actually uses to tell "legitimately
        // still working" apart from "silently died" (a tab Chrome discarded
        // to free memory, or whose execution context didn't survive a long
        // PC sleep, still shows up in chrome.tabs.query - it just never
        // sends another one of these again).
        await chrome.storage.local.set({ [LAST_PROGRESS_KEY]: Date.now() });
        const apiBase = await getApiBase();
        const res = await fetch(`${apiBase}/api/gem-bids/sync/progress`, { credentials: "include",
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ runId: message.runId, percent: message.percent, phase: message.phase }),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        sendResponse({ ok: true });
      } catch (err) {
        sendResponse({ ok: false, error: err.message });
      }
    })();
    return true;
  }

  if (message.type === "GEM_BID_SYNC_APPLY") {
    (async () => {
      try {
        const apiBase = await getApiBase();
        const res = await fetch(`${apiBase}/api/gem-bids/sync/apply`, { credentials: "include",
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            runId: message.runId,
            rows: message.rows,
            userName: message.userName,
            submittedStatusUpdates: [],
            keywordExcludedCount: message.keywordExcludedCount || 0,
            keywordExcludedSample: message.keywordExcludedSample || [],
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          sendResponse({ ok: false, error: data.error || `HTTP ${res.status}` });
          return;
        }
        sendResponse({ ok: true, result: data });
      } catch (err) {
        sendResponse({ ok: false, error: err.message });
      }
    })();
    return true;
  }

  // content.js can't call chrome.notifications directly (that API isn't
  // available to content scripts), so it asks this worker to show one -
  // used for "your Start-Sync run finished/failed" so it's visible even if
  // the GeM tab/window is minimized or you're working in a different one.
  if (message.type === "GEM_BID_SYNC_NOTIFY") {
    chrome.notifications.create({
      type: "basic",
      iconUrl: "icons/icon128.png",
      title: message.title || "GeM Bid Exporter",
      message: message.body || "",
      priority: 2,
      // Chrome auto-dismisses a plain notification after a few seconds -
      // easy to miss a sync's finish/fail summary if you're not looking
      // right then. requireInteraction keeps it on screen until the user
      // explicitly dismisses or clicks it.
      requireInteraction: true,
    });
    sendResponse({ ok: true });
    return true;
  }

  // Drops the given cities from this state's cached city list (see
  // getCachedCities below) after an OMS-triggered "All Cities" batch finds
  // them genuinely empty ("No Data Found" on GeM) - content.js can't reach
  // the OMS API directly, same reason every other GEM_BID_SYNC_* message
  // exists here instead.
  if (message.type === "GEM_BID_CITIES_PRUNE") {
    (async () => {
      try {
        const apiBase = await getApiBase();
        const getRes = await fetch(`${apiBase}/api/gem-bids/cities?state=${encodeURIComponent(message.state)}`, { credentials: "include" });
        const getData = getRes.ok ? await getRes.json() : { cities: [] };
        const remove = new Set((message.removeCities || []).map((c) => String(c).trim().toLowerCase()));
        const existing = Array.isArray(getData.cities) ? getData.cities : [];
        const kept = existing.filter((c) => !remove.has(String(c).trim().toLowerCase()));
        if (kept.length !== existing.length) {
          await fetch(`${apiBase}/api/gem-bids/cities`, { credentials: "include",
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ state: message.state, cities: kept }),
          });
        }
        sendResponse({ ok: true, pruned: existing.length - kept.length });
      } catch (err) {
        sendResponse({ ok: false, error: err.message });
      }
    })();
    return true;
  }
});

// The OMS's cache of GeM's own Consignee City dropdown for a state (see
// app/api/gem-bids/cities/route.ts), populated by the popup's "Load All
// Cities From GeM" button. Used below so an OMS-triggered "All Cities" run
// can expand to the real per-city list instead of one combined search with
// no city filter at all.
async function getCachedCities(state) {
  try {
    const apiBase = await getApiBase();
    const res = await fetch(`${apiBase}/api/gem-bids/cities?state=${encodeURIComponent(state)}`, { credentials: "include" });
    if (!res.ok) return [];
    const data = await res.json();
    return Array.isArray(data.cities) ? data.cities : [];
  } catch (e) {
    return [];
  }
}

// ===== Auto-open the GeM tab for an OMS-triggered Start Sync run =====
//
// Clicking "Start Sync" on the OMS page creates a run with status:"scraping",
// phase:"starting" and (since the OMS page now collects them) filterState/
// filterCities/dateFrom/dateTo. Previously nothing acted on that run unless
// a bidplus.gem.gov.in tab already happened to be open (content.js's own
// poll only runs *inside* such a tab) - the user had to manually navigate to
// Advance Search and filter it by hand first. This worker now notices a
// fresh run on its own and opens/navigates a GeM tab to Advance Search
// itself, handing off the run's filters to content.js (which auto-injects
// on that navigation, per manifest.json's content_scripts match) via the
// same gemCityBatch storage key the popup's manual "Search + Scan These
// Cities" button already uses - so from content.js's side, an OMS-triggered
// run and a manual city batch are the exact same code path (see
// runBatchStepIfActive in content.js).
//
// MV3 service workers are killed when idle, so a plain setInterval here
// would stop firing - chrome.alarms is what actually wakes this worker back
// up. Chrome enforces a 1-minute floor on periodInMinutes, so there's up to
// ~1 minute of latency between clicking Start Sync and this noticing;
// acceptable given the scrape itself runs for minutes. An immediate check on
// install/startup/script-load avoids waiting for the first tick.
const POLL_ALARM_NAME = "gemBidSyncPoll";
const CLAIMED_RUN_KEY = "gemBgClaimedRunId";
const CITY_BATCH_KEY = "gemCityBatch";
const BID_START_DATE_FROM_KEY = "gemBidStartDateFrom";
const BID_START_DATE_TO_KEY = "gemBidStartDateTo";
// Same key content.js's filterRowsByItemKeywords() already reads for a
// manual scan's exclude-keyword box - reusing it means an OMS-triggered run
// applies the OMS's persisted exclude-keyword list (managed in the Start
// Sync modal, GET/POST /api/gem-bids/exclude-keywords) with no extra
// filtering logic needed in content.js.
const EXCLUDE_KEYWORDS_KEY = "gemItemExcludeKeywords";
const LAST_PROGRESS_KEY = "gemBgLastProgressAt";
const GEM_URL = "https://bidplus.gem.gov.in/advance-search#tab2";

function ensurePollAlarm() {
  chrome.alarms.get(POLL_ALARM_NAME, (existing) => {
    if (!existing) chrome.alarms.create(POLL_ALARM_NAME, { periodInMinutes: 1 });
  });
}
chrome.runtime.onInstalled.addListener(ensurePollAlarm);
chrome.runtime.onStartup.addListener(ensurePollAlarm);
ensurePollAlarm();

// One cheap GET /api/gem-bids/extension-poll per tick decides which of the
// three real pollers actually need to hit the OMS. Calling all three every
// minute regardless (3 Vercel function invocations/min, 24x7, per installed
// browser) was a big share of the OMS's serverless CPU usage. If that
// endpoint can't be reached (older OMS deploy, network error) this falls
// back to the old call-everything behaviour so nothing silently stops.
async function pollAll() {
  if (self.__DOH && self.__DOH.isOff("exporter")) return;
  let hint = null;
  try {
    const apiBase = await getApiBase();
    const res = await fetch(`${apiBase}/api/gem-bids/extension-poll`, { credentials: "include" });
    if (res.ok) hint = await res.json();
  } catch (e) {
    /* fall back below */
  }

  if (!hint || hint.syncScraping) {
    pollAndMaybeStartAutoSync();
  } else {
    // Purely local housekeeping that pollAndMaybeStartAutoSync normally does
    // first - keep it running even when there's no OMS run to look at.
    clearOrphanedClaimIfAny().catch((e) => console.error("[GeM Bid Exporter] orphan check failed:", e));
  }

  if (!hint || hint.docFetchPending) pollAndMaybeFetchBidDocuments();

  if (!hint || hint.clarCheckPending) pollAndMaybeRunClarCheck();

  if (!hint || hint.statusRefreshPending) {
    pollAndMaybeRefreshBidStatuses();
  } else {
    // A refresh round that just drained still needs one more pass so
    // pollAndMaybeRefreshBidStatuses can fire its "complete" notification.
    const activeData = await chrome.storage.local.get(STATUS_REFRESH_ACTIVE_KEY);
    if (activeData[STATUS_REFRESH_ACTIVE_KEY]) pollAndMaybeRefreshBidStatuses();
  }
}

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === POLL_ALARM_NAME) pollAll();
});
pollAll();

// Clearing the claim is content.js's job (finishOmsBatch, or the error/
// cancel paths in runBatchStepIfActive) - all of which run *inside* the GeM
// tab. If that tab gets closed outright (not just navigated) while a batch
// is mid-flight, its whole execution context dies with it and nothing ever
// gets a chance to clear the claim - this worker would otherwise sit
// convinced "a batch is already running" forever, silently refusing every
// future Start Sync. "No bidplus.gem.gov.in tab exists at all" is an
// unambiguous signal that whatever claimed this is truly gone - checked
// first. But a tab can also go quietly dead without ever closing (Chrome
// discarding it to free memory, or its execution context not surviving a
// long PC sleep/network drop) - chrome.tabs.query still finds that tab, so
// tab-existence alone used to leave a run stuck "Syncing..." forever with
// nothing actually happening behind it, however long the alarm kept
// ticking. LAST_PROGRESS_KEY (stamped on every GEM_BID_SYNC_PROGRESS
// message - see the handler above) is what actually tells "still working"
// apart from "silently died": heard nothing in NO_PROGRESS_STALE_MS, even
// though the tab nominally exists, means it's dead.
const NO_PROGRESS_STALE_MS = 10 * 60 * 1000; // 10 minutes

async function clearOrphanedClaimIfAny() {
  const data = await chrome.storage.local.get([CLAIMED_RUN_KEY, LAST_PROGRESS_KEY, CITY_BATCH_KEY]);
  const claim = data[CLAIMED_RUN_KEY];
  const batch = data[CITY_BATCH_KEY];
  // batch.running stuck true with CLAIMED_RUN_KEY already gone (or never
  // set - e.g. a batch stalled before this staleness tracking even
  // shipped) used to never get cleared at all: the old version of this
  // function bailed out at the very top whenever there was no claim to
  // look at, regardless of what state CITY_BATCH_KEY was actually left in.
  // pollAndMaybeStartAutoSync's own "already driving a batch" guard reads
  // CITY_BATCH_KEY.running, not the claim - so a batch stuck like that
  // silently blocked every future Start Sync (even a brand-new one)
  // forever, with nothing left anywhere to ever unstick it. Both pieces of
  // state are checked and cleared independently below for exactly that
  // reason.
  const batchRunning = !!(batch && batch.running);
  if (!claim && !batchRunning) return;

  const claimedAt = typeof claim === "object" && claim ? claim.claimedAt : 0;
  const lastProgressAt = data[LAST_PROGRESS_KEY] || 0;
  // The more recent of the two - freshly claimed (city-list resolution,
  // navigating the tab, etc. all take a few seconds before the first real
  // progress tick) is given the same grace period a genuinely stalled
  // batch gets measured against, so this doesn't fire false-positive in
  // that short startup window.
  const lastSignalAt = Math.max(claimedAt || 0, lastProgressAt || 0);
  const tooOld = !lastSignalAt || Date.now() - lastSignalAt > NO_PROGRESS_STALE_MS;
  const tabs = await chrome.tabs.query({ url: "https://bidplus.gem.gov.in/*" });

  if (tabs.length > 0 && !tooOld) return; // plausibly still being driven - leave it alone

  console.warn(
    "[GeM Bid Exporter] clearing orphaned sync state (no GeM tab left to drive it, or no progress in a while):",
    { claim, batchRunning }
  );
  if (claim) await chrome.storage.local.remove(CLAIMED_RUN_KEY);
  if (batchRunning) {
    const lastPhase = batch.lastScanPhaseLabel ? ` (last seen at ${batch.lastScanPhaseLabel})` : "";
    batch.running = false;
    await chrome.storage.local.set({ [CITY_BATCH_KEY]: batch });
    // This clears silently otherwise - the same freeze the user already
    // can't tell apart from "nothing's wrong, just slow" without this. A
    // notification here is what actually answers "why did it stop", not
    // just unsticking it quietly and hoping the next Start Sync/Keep-Resume
    // click is noticed as having started working again.
    chrome.notifications.create({
      type: "basic",
      iconUrl: "icons/icon128.png",
      title: "GeM Bid Sync was stuck - reset",
      message: `No progress for a while${lastPhase}, so this run was reset. Click Start Sync or Keep/Resume to continue.`,
      priority: 2,
      requireInteraction: true,
    });
  }
}

// Retries a chrome.tabs.sendMessage a few times (content.js may not have
// injected/finished its own setup yet right after the tab was just created
// or navigated) - shared by the city-list fetch and the batch-kick below so
// neither has to hand-roll the same retry loop.
async function sendTabMessageWithRetry(tabId, message, attempts = 12, delayMs = 1000) {
  for (let i = 0; i < attempts; i++) {
    try {
      return await chrome.tabs.sendMessage(tabId, message);
    } catch (e) {
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }
  return null;
}

// Opens a GeM tab, or re-navigates/focuses one already open, and returns
// its tab id - the same two-branch logic a fresh claim and a resume both
// need, factored out so resume doesn't have to duplicate it.
async function ensureGemTab() {
  const existingTabs = await chrome.tabs.query({ url: "https://bidplus.gem.gov.in/*" });
  const existingTab = existingTabs.find((t) => t.active) || existingTabs[0];
  if (existingTab) {
    await chrome.tabs.update(existingTab.id, { url: GEM_URL, active: true });
    return existingTab.id;
  }
  const created = await chrome.tabs.create({ url: GEM_URL, active: true });
  return created.id;
}

async function pollAndMaybeStartAutoSync() {
  try {
    await clearOrphanedClaimIfAny();

    // Already driving a batch (OMS-triggered or, via the shared running
    // flag check below, even a manual one) - don't stomp on it by
    // navigating the tab away or overwriting its job mid-scan. It'll be
    // re-checked on the next alarm tick once that batch clears the claim.
    const claimData = await chrome.storage.local.get(CLAIMED_RUN_KEY);
    if (claimData[CLAIMED_RUN_KEY]) return;

    const cbData = await chrome.storage.local.get(CITY_BATCH_KEY);
    const existingBatch = cbData[CITY_BATCH_KEY];
    if (existingBatch && existingBatch.running) return;

    const apiBase = await getApiBase();
    const res = await fetch(`${apiBase}/api/gem-bids/sync/status`, { credentials: "include" });
    if (!res.ok) return;
    const data = await res.json();
    const run = data.run;
    if (!run) return;

    // A batch this worker already has local progress for (same runId, not
    // currently marked running) whose OMS run is "scraping" again - Keep/
    // Resume after a Stop, or the PC sleeping / network dropping mid-scrape
    // and the run getting resumed since (clearOrphanedClaimIfAny above is
    // what flips an orphaned batch's `running` back to false in that case).
    // Picks up from exactly batch.index/batch.phase/batch.cities as they
    // already stood - NOT a fresh city-list re-resolve - rather than only
    // ever recognizing a brand-new run (the phase === "starting" check
    // below). Previously nothing watched for this case at all: a resumed
    // run just sat showing "Syncing..." in the OMS forever with nothing
    // actually happening behind it, and Keep/Resume looked like it had
    // silently done nothing.
    if (existingBatch && !existingBatch.running && existingBatch.omsRunId === run._id && run.status === "scraping") {
      await chrome.storage.local.set({ [CLAIMED_RUN_KEY]: { runId: run._id, claimedAt: Date.now() } });
      // Exclude keywords / date filters may have changed since this batch
      // was first claimed (e.g. a word added to "Skip bids whose Items
      // contain" right before clicking Keep) - refresh them from the run,
      // same as a fresh claim does below, instead of the resumed batch
      // quietly running on whatever was cached locally when it first started.
      await chrome.storage.local.set({
        [BID_START_DATE_FROM_KEY]: run.dateFrom || "",
        [BID_START_DATE_TO_KEY]: run.dateTo || "",
        // Stored as the array it already is - see content.js's
        // parseKeywordList for why joining this into a comma string here
        // (then splitting it back apart there) was a real bug, not just
        // unnecessary round-tripping.
        [EXCLUDE_KEYWORDS_KEY]: Array.isArray(run.excludeKeywords) ? run.excludeKeywords : [],
      });
      const tabId = await ensureGemTab();
      await chrome.storage.local.set({ [CITY_BATCH_KEY]: { ...existingBatch, running: true } });
      sendTabMessageWithRetry(tabId, { action: "KICK_BATCH" }, 6, 500);
      return;
    }

    // Only claim a brand-new, not-yet-picked-up run - one still on its
    // initial "starting" phase. Anything further along with no local batch
    // of our own for it is either already being driven (by this worker,
    // moments ago) or a stale/finished run that happens to be the most
    // recent one in the collection.
    if (run.status !== "scraping" || run.phase !== "starting") return;

    // Claimed immediately, before the (possibly slow - see below) city-list
    // resolution, so a second alarm tick a minute from now can't pick the
    // same run up again and open a second tab/batch for it.
    await chrome.storage.local.set({ [CLAIMED_RUN_KEY]: { runId: run._id, claimedAt: Date.now() } });

    const tabId = await ensureGemTab();

    const state = run.filterState || "Gujarat";
    let cities = Array.isArray(run.filterCities) && run.filterCities.length ? run.filterCities : null;

    if (!cities) {
      // "All Cities" in the Start Sync modal sends filterCities as [] - try
      // the cache first (fast, no tab round trip).
      const cached = await getCachedCities(state);
      if (cached.length) {
        cities = cached;
      } else {
        // Cache empty (nobody's ever clicked "Load All Cities From GeM" in
        // the popup for this state) - fetch the real list straight from the
        // tab just opened/navigated above, via the same GET_CITY_LIST path
        // the popup's own button uses. This used to fall back to [""] here
        // instead - one combined search with no city filter at all, which
        // for "All Cities" in Gujarat meant a single continuous 300+ page
        // scan. That path has now died mid-scan on its own twice (not a
        // one-off) - removed entirely rather than kept as a "safety net"
        // that was actually the least reliable option available.
        const cityResult = await sendTabMessageWithRetry(tabId, { action: "GET_CITY_LIST", state });
        if (cityResult && cityResult.ok && Array.isArray(cityResult.cities) && cityResult.cities.length) {
          cities = cityResult.cities;
          // Cache it so the next "All Cities" run for this state skips this
          // wait entirely - best-effort, a failed cache write here doesn't
          // block this run from using the list it already has.
          fetch(`${apiBase}/api/gem-bids/cities`, { credentials: "include",
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ state, cities }),
          }).catch(() => {});
        }
      }
    }

    if (!cities || !cities.length) {
      console.error(
        "[GeM Bid Exporter] couldn't resolve a city list for",
        state,
        "- stopping this run rather than falling back to the unreliable combined search"
      );
      await chrome.storage.local.remove(CLAIMED_RUN_KEY);
      await fetch(`${apiBase}/api/gem-bids/sync/stop`, { credentials: "include",
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ runId: run._id }),
      }).catch(() => {});
      chrome.notifications.create({
        type: "basic",
        iconUrl: "icons/icon128.png",
        title: "GeM Bid Sync couldn't start",
        message: `Couldn't load the city list for ${state}. Open the extension popup, click "Load All Cities From GeM" once, then try Start Sync again.`,
        priority: 2,
        requireInteraction: true,
      });
      return;
    }

    await chrome.storage.local.set({
      [BID_START_DATE_FROM_KEY]: run.dateFrom || "",
      [BID_START_DATE_TO_KEY]: run.dateTo || "",
      [EXCLUDE_KEYWORDS_KEY]: Array.isArray(run.excludeKeywords) ? run.excludeKeywords : [],
      [CITY_BATCH_KEY]: {
        state,
        cities,
        index: 0,
        phase: "search",
        running: true,
        omsRunId: run._id,
      },
    });

    // content.js's own unconditional runBatchStepIfActive() call at the
    // bottom of its file may already have run (and found nothing) before
    // CITY_BATCH_KEY was set just now, especially on the "All Cities, empty
    // cache" path above which can take a few seconds - nudge it explicitly
    // rather than relying on that one-shot call alone having won the race.
    sendTabMessageWithRetry(tabId, { action: "KICK_BATCH" }, 6, 500);
  } catch (e) {
    console.error("[GeM Bid Exporter] background sync poll failed:", e);
  }
}

// ===== Image-based ATC: fetch a bid's real documents into R2 =====
//
// Document Maker's "Fetch bid documents" button (see app/dashboard/gem-bids/
// document-maker/page.tsx) queues a bid by POSTing /api/gem-bids/fetch-
// documents, which just sets docFetch.status = "pending" on that bid - this
// worker's existing 1/min alarm is what actually does the fetching, same
// division of labor as Start Sync. No GeM tab is needed for this one: unlike
// content.js's page-context fetches, this runs the fetch directly from the
// service worker, relying on the same host_permissions-granted cross-origin
// + cookie access this file's very first comment already documents for the
// OMS API calls above - bidplus.gem.gov.in is in that same host_permissions
// list, so as long as the user is logged into GeM in this browser profile,
// these requests carry that session the same way a content-script fetch
// would. If the resolved response isn't actually a PDF (session invalid, or
// the link embedded in the bid at scrape time has since expired), isLikelyPdf
// catches that instead of silently uploading a login/error page as if it
// were the real document.
async function isLikelyPdf(resp) {
  const ct = (resp.headers.get("content-type") || "").toLowerCase();
  if (ct.includes("pdf")) return true;
  // Content-Type can be missing/generic on some GeM responses - fall back to
  // sniffing the actual bytes for the "%PDF-" magic header.
  const buf = await resp.clone().arrayBuffer();
  const head = new Uint8Array(buf.slice(0, 5));
  return String.fromCharCode(...head) === "%PDF-";
}

// Mirrors content.js's fetchAndParsePdf() two-step resolution (direct PDF,
// or an interim HTML page with a real PDF link inside it) - duplicated
// rather than shared, since content.js only runs inside a GeM tab and this
// needs to work from the service worker with no tab at all.
async function fetchGemPdfBytes(url) {
  const resp = await fetch(url, { credentials: "include" });
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  if (await isLikelyPdf(resp)) return resp.arrayBuffer();

  const html = await resp.text();
  if (/captcha/i.test(html)) throw new Error("GeM showed a captcha page instead of the document");
  const m =
    html.match(/href=["']([^"']+\.pdf[^"']*)["']/i) ||
    html.match(/href=["']([^"']*(?:showbiddocument|ShowBidDocument|showBidDocument)[^"']*)["']/i);
  if (!m) throw new Error("Response wasn't a PDF and no PDF link was found in it (session may have expired)");

  const pdfUrl = new URL(m[1], url).href;
  const resp2 = await fetch(pdfUrl, { credentials: "include" });
  if (!resp2.ok || !(await isLikelyPdf(resp2))) {
    throw new Error("Couldn't resolve a real PDF from this link");
  }
  return resp2.arrayBuffer();
}

// BOQ Detail Document is an .xlsx (a zip archive, "PK" magic header) rather
// than a PDF - no HTML-wrapper resolution step like fetchGemPdfBytes above,
// GeM's BOQ download links have been a direct file in practice.
async function fetchGemXlsxBytes(url) {
  const resp = await fetch(url, { credentials: "include" });
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  const buf = await resp.arrayBuffer();
  const head = new Uint8Array(buf.slice(0, 2));
  if (head[0] !== 0x50 || head[1] !== 0x4b) {
    throw new Error("Response wasn't an Excel file (session may have expired)");
  }
  return buf;
}

const KIND_EXT = { atc: "pdf", bidLink: "pdf", boq: "xlsx" };
const KIND_MIME = {
  atc: "application/pdf",
  bidLink: "application/pdf",
  boq: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
};

async function uploadFetchedBidDoc(apiBase, bidId, kind, arrayBuffer) {
  const fd = new FormData();
  fd.append("bidId", bidId);
  fd.append("kind", kind);
  fd.append("file", new Blob([arrayBuffer], { type: KIND_MIME[kind] }), `${kind}.${KIND_EXT[kind]}`);
  const res = await fetch(`${apiBase}/api/gem-bids/fetch-documents/upload`, { credentials: "include", method: "POST", body: fd });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || `HTTP ${res.status}`);
  }
}

let docFetchInFlight = false;

async function pollAndMaybeFetchBidDocuments() {
  if (docFetchInFlight) return; // one job at a time, same as the city batch's own guard
  docFetchInFlight = true;
  try {
    const apiBase = await getApiBase();
    const res = await fetch(`${apiBase}/api/gem-bids/fetch-documents`, { credentials: "include" });
    if (!res.ok) return;
    const data = await res.json();
    const bid = data.bid;
    if (!bid) return;

    const errors = {};

    if (bid.bidLink) {
      try {
        const bytes = await fetchGemPdfBytes(bid.bidLink);
        await uploadFetchedBidDoc(apiBase, bid._id, "bidLink", bytes);
      } catch (e) {
        errors.bidLink = String((e && e.message) || e);
      }
    } else {
      errors.bidLink = "This bid has no Bid Link";
    }

    // Blank on many bids - GeM's ATC download is often a JS action rather
    // than a real link embedded in the PDF (see content.js's ATC_LABEL
    // comment), not a sign anything is broken. Skipped entirely if one's
    // already fetched (manually, or by autoDocLinksJob.ts) - a redundant
    // re-fetch here used to risk silently overwriting a good one with
    // whatever this far less reliable text-field extraction comes up with.
    if (bid.hasAtc) {
      // already have one - nothing to do
    } else if (bid.buyerAddedBidSpecificAtcUrl) {
      try {
        const bytes = await fetchGemPdfBytes(bid.buyerAddedBidSpecificAtcUrl);
        await uploadFetchedBidDoc(apiBase, bid._id, "atc", bytes);
      } catch (e) {
        errors.atc = String((e && e.message) || e);
      }
    } else {
      errors.atc = "No buyer-added ATC link on this bid";
    }

    // Same "skip if already fetched" reasoning as ATC above.
    if (bid.hasBoqDetailDoc) {
      // already have one - nothing to do
    } else if (bid.boqDetailDocumentUrl) {
      try {
        const bytes = await fetchGemXlsxBytes(bid.boqDetailDocumentUrl);
        await uploadFetchedBidDoc(apiBase, bid._id, "boq", bytes);
      } catch (e) {
        errors.boq = String((e && e.message) || e);
      }
    } else {
      errors.boq = "No BOQ Detail Document on this bid";
    }

    await fetch(`${apiBase}/api/gem-bids/fetch-documents/finish`, { credentials: "include",
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ bidId: bid._id, errors }),
    });
  } catch (e) {
    console.error("[GeM Bid Exporter] bid-document fetch poll failed:", e);
  } finally {
    docFetchInFlight = false;
  }
}

// ===== Bid Status refresh (bidplus.gem.gov.in/all-bids) =====
//
// The OMS's "Bid Status Refresh" button (Submitted Bids) queues bids via
// POST /api/gem-bids/refresh-status, same pattern as docFetch above. Unlike
// every other job here, this one genuinely needs a live page (GeM's status
// isn't behind a plain fetchable link - see content.js's runBidStatusSearch
// for the actual search-and-read automation) - a dedicated tab is opened
// just for this, kept hidden (active: false) per request so it doesn't
// interrupt whatever the user is doing in their other tabs, and closed
// again once every claimed bid this round is done.
let statusRefreshInFlight = false;
const ALL_BIDS_URL = "https://bidplus.gem.gov.in/all-bids";
// GET /api/gem-bids/refresh-status only ever hands out up to 20 bids per
// call (see that route's own comment), so a 30-bid queue takes two of
// these poll ticks (a minute apart) to fully drain - this flag is what
// lets the empty-queue tick AFTER a non-empty one be recognized as "the
// run just finished" instead of "nothing to do, as usual", stored rather
// than a plain variable so it survives this service worker being killed
// and restarted between ticks the way everything else long-running here
// already has to.
const STATUS_REFRESH_ACTIVE_KEY = "gemStatusRefreshActive";

async function pollAndMaybeRefreshBidStatuses() {
  if (statusRefreshInFlight) return;
  statusRefreshInFlight = true;
  let tabId = null;
  try {
    const apiBase = await getApiBase();
    const res = await fetch(`${apiBase}/api/gem-bids/refresh-status`, { credentials: "include" });
    if (!res.ok) return;
    const data = await res.json();
    const pendingBids = Array.isArray(data.bids) ? data.bids : [];
    if (pendingBids.length === 0) {
      const activeData = await chrome.storage.local.get(STATUS_REFRESH_ACTIVE_KEY);
      if (activeData[STATUS_REFRESH_ACTIVE_KEY]) {
        await chrome.storage.local.set({ [STATUS_REFRESH_ACTIVE_KEY]: false });
        chrome.notifications.create({
          type: "basic",
          iconUrl: "icons/icon128.png",
          title: "GeM Bid Status Refresh complete",
          message: "Every queued Submitted Bid has been checked - see Bid Status in the OMS for the results.",
          priority: 2,
          requireInteraction: true,
        });
      }
      return;
    }
    await chrome.storage.local.set({ [STATUS_REFRESH_ACTIVE_KEY]: true });

    const created = await chrome.tabs.create({ url: ALL_BIDS_URL, active: false });
    tabId = created.id;
    // A fresh navigation needs both the content script to inject AND
    // GeM's own client-rendered filters/search box to actually paint
    // before runBidStatusSearch has anything to find - sendTabMessageWithRetry
    // below only retries message *delivery*, not DOM readiness, so this
    // buys that render time up front rather than burning through several
    // of those retries on a page that genuinely isn't ready yet.
    await new Promise((r) => setTimeout(r, 2500));

    for (const bid of pendingBids) {
      let result = await sendTabMessageWithRetry(tabId, { action: "RUN_BID_STATUS_SEARCH", bidNo: bid.bidNo }, 10, 800);
      const body =
        result && result.ok
          ? { bidId: bid._id, status: result.status, endDate: result.endDate || "" }
          : { bidId: bid._id, error: (result && result.error) || "no response from tab" };
      await fetch(`${apiBase}/api/gem-bids/refresh-status/complete`, { credentials: "include",
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }).catch(() => {});
    }
  } catch (e) {
    console.error("[GeM Bid Exporter] bid status refresh poll failed:", e);
  } finally {
    if (tabId) chrome.tabs.remove(tabId).catch(() => {});
    statusRefreshInFlight = false;
  }
}

// ===== Clarification & Rejection check (OMS: GeM Bids > Clarifications) =====
//
// The OMS "Check Clarifications" button queues a job for ONE firm. This worker
// claims it, runs lib/bid-status-core.js inside a bidplus.gem.gov.in tab
// (read-only GeM calls, using the GeM login of that tab) and relays progress /
// the firm check / the result to the OMS. Every message carries its jobId, so
// this keeps working even if Chrome restarts this service worker mid-run.
const CLAR_TAB_KEY = "clarCheckTabs"; // jobId -> tabId we opened ourselves (closed when done)
let clarClaiming = false;

async function clarApi(op, data = {}) {
  const apiBase = await getApiBase();
  const res = await fetch(`${apiBase}/api/gem-bids/clarifications/ext`, {
    credentials: "include",
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ op, ...data }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
  return body;
}

async function waitTabComplete(tabId, maxMs = 45000) {
  const end = Date.now() + maxMs;
  while (Date.now() < end) {
    const t = await chrome.tabs.get(tabId).catch(() => null);
    if (!t) return null;
    if (t.status === "complete") return t;
    await new Promise((r) => setTimeout(r, 500));
  }
  return chrome.tabs.get(tabId).catch(() => null);
}

// A bidplus.gem.gov.in tab whose GeM login works for /seller-bids.
// Uses an open GeM tab if one is logged in; otherwise shows a GeM tab and
// waits (up to 5 min) for the user to log in there, then goes to the bid page.
const CLAR_LOGIN_WAIT_MS = 5 * 60 * 1000;
const SELLER_BIDS_URL = "https://bidplus.gem.gov.in/seller-bids";
const isBidTab = (t) => !!t && (t.url || "").startsWith("https://bidplus.gem.gov.in/");

// Last reason a tab was not usable - shown to the user if the check fails.
let clarWhy = "";
async function clarTabLoggedIn(tab) {
  if (!tab) { clarWhy = "tab gone"; return false; }
  if (!isBidTab(tab)) { clarWhy = "tab is on " + ((tab.url || "").split("/")[2] || "an unknown page"); return false; }
  if (tab.status !== "complete") { clarWhy = "tab still loading"; return false; }
  try {
    const [r] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: async () => {
        try {
          const res = await fetch("/seller-bids", { credentials: "include" });
          const text = await res.text();
          const ok = res.ok && res.url.startsWith("https://bidplus.gem.gov.in/") && /csrf_bd_gem_nk/.test(text);
          return { ok, why: ok ? "" : "seller-bids answered " + res.status + " from " + res.url.split("/")[2] + (/csrf_bd_gem_nk/.test(text) ? "" : " without the GeM token") };
        } catch (e) {
          return { ok: false, why: "seller-bids failed: " + e.message };
        }
      },
    });
    const v = (r && r.result) || { ok: false, why: "no answer from the tab" };
    clarWhy = v.why;
    return !!v.ok;
  } catch (e) {
    clarWhy = "could not run in the tab: " + e.message;
    return false;
  }
}

async function clarGetLoggedInTab(job) {
  // 1) Any open bidplus tab that is already logged in.
  const found = await chrome.tabs.query({ url: "https://bidplus.gem.gov.in/*" });
  const seen = [];
  for (const t of found) {
    const tt = await waitTabComplete(t.id, 30000);
    if (await clarTabLoggedIn(tt)) return { tab: tt, opened: false };
    seen.push(clarWhy);
  }
  const before = found.length
    ? `Open GeM bid tabs in this Chrome: ${found.length} (${seen.join("; ")}).`
    : "No GeM bid tab (bidplus) is open in this Chrome profile.";
  // 2) Logged in on another part of GeM (seller dashboard / mkp)? Opening the
  //    bid page carries that login over. Otherwise the user logs in in this tab.
  let tab = await chrome.tabs.create({ url: SELLER_BIDS_URL, active: false });
  const end = Date.now() + CLAR_LOGIN_WAIT_MS;
  let shown = false, lastNav = Date.now();
  while (Date.now() < end) {
    tab = await chrome.tabs.get(tab.id).catch(() => null);
    if (!tab) throw new Error("The GeM tab was closed. Press Check again.");
    if (tab.status === "complete") {
      if (await clarTabLoggedIn(tab)) return { tab, opened: !shown }; // keep a tab the user logged in on
      const url = tab.url || "";
      const onLogin = /sso\.gem\.gov\.in|login|signin/i.test(url);
      // Logged in now but sitting on another GeM page: go to the bid page.
      if (!onLogin && /gem\.gov\.in/.test(url) && Date.now() - lastNav > 8000) {
        lastNav = Date.now();
        chrome.tabs.update(tab.id, { url: SELLER_BIDS_URL }).catch(() => {});
      }
      if (!shown) {
        shown = true;
        chrome.tabs.update(tab.id, { active: true }).catch(() => {});
        if (tab.windowId) chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
      }
    }
    const left = Math.ceil((end - Date.now()) / 60000);
    const p = await clarApi("progress", {
      jobId: job.id,
      message: `Waiting for GeM login: log in with ${job.firmCode} in the GeM tab that just opened (${left} min left). ${before}`,
      progress: 0,
    }).catch(() => ({}));
    if (p && p.stop) {
      chrome.tabs.remove(tab.id).catch(() => {});
      throw new Error("Stopped.");
    }
    await new Promise((r) => setTimeout(r, 4000));
  }
  throw new Error(`GeM login was not done within 5 minutes. ${before} Last: ${clarWhy}. Log in to GeM with ${job.firmCode} in THIS Chrome profile and press Check again.`);
}

async function pollAndMaybeRunClarCheck() {
  if (clarClaiming) return;
  clarClaiming = true;
  let job = null;
  try {
    job = (await clarApi("claim")).job;
  } catch (e) {
    console.error("[GeM Bid Exporter] clarification claim failed:", e);
  } finally {
    clarClaiming = false;
  }
  if (!job) return;

  try {
    const { tab, opened } = await clarGetLoggedInTab(job);
    if (opened) {
      const m = (await chrome.storage.local.get(CLAR_TAB_KEY))[CLAR_TAB_KEY] || {};
      m[job.id] = tab.id;
      await chrome.storage.local.set({ [CLAR_TAB_KEY]: m });
    }
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["modules/exporter/lib/bid-status-core.js"] });
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      args: [{ id: job.id, firmCode: job.firmCode, days: job.days || 0, watch: job.watch || [] }],
      func: (j) => { globalThis.BidStatusCore.start(j); },
    });
  } catch (e) {
    await clarApi("fail", { jobId: job.id, message: e.message }).catch(() => {});
    clarNotify("Clarification check failed", e.message);
  }
}

function clarNotify(title, message) {
  chrome.notifications.create({ type: "basic", iconUrl: "icons/icon128.png", title, message: message || "", priority: 2 });
}

async function clarCloseTab(jobId) {
  const m = (await chrome.storage.local.get(CLAR_TAB_KEY))[CLAR_TAB_KEY] || {};
  if (m[jobId]) {
    chrome.tabs.remove(m[jobId]).catch(() => {});
    delete m[jobId];
    await chrome.storage.local.set({ [CLAR_TAB_KEY]: m });
  }
}

chrome.runtime.onMessage.addListener((m, sender, sendResponse) => {
  if (!m || typeof m.type !== "string" || !m.type.startsWith("CLAR_")) return;
  // Only our own injected script in a GeM tab may drive this.
  if (sender.id !== chrome.runtime.id || !(sender.url || "").startsWith("https://bidplus.gem.gov.in/")) return;

  if (m.type === "CLAR_SLEEP") {
    // Timers in a hidden tab get slowed to once a minute by Chrome; this worker's are not.
    setTimeout(() => sendResponse({ ok: true }), Math.min(Number(m.ms) || 0, 30000));
    return true;
  }
  (async () => {
    try {
      if (m.type === "CLAR_PROGRESS") {
        sendResponse(await clarApi("progress", { jobId: m.jobId, message: m.message, progress: m.progress }));
      } else if (m.type === "CLAR_VERIFY") {
        sendResponse(await clarApi("verify", { jobId: m.jobId, comp: m.comp }));
      } else if (m.type === "CLAR_DONE") {
        if (m.ok) {
          try {
            const r = await clarApi("result", { jobId: m.jobId, ...m.result });
            clarNotify("Clarification check done", r.message || "");
          } catch (e) {
            clarNotify("Clarification check failed", e.message);
          }
        } else {
          await clarApi("fail", { jobId: m.jobId, message: m.message }).catch(() => {});
          if (!m.silent) clarNotify("Clarification check failed", m.message);
        }
        await clarCloseTab(m.jobId);
        sendResponse({ ok: true });
      } else sendResponse({ ok: false });
    } catch (e) {
      sendResponse({ ok: false, error: e.message, stop: m.type === "CLAR_PROGRESS" ? false : undefined, message: e.message });
    }
  })();
  return true;
});

})();
