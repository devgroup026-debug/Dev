// DEV OMS Helper - adds the OMS access token to every call to the OMS server.
// Loaded first in the service worker (sw.js) and in every extension page.
// The token is made by a boss in OMS > Settings > Extension tokens and saved
// in the Helper's Settings tab (chrome.storage.local.gemOmsToken). With no
// token, calls go out as before (they then rely on the OMS login cookie).
(() => {
  if (globalThis.__omsTokenFetch) return;
  globalThis.__omsTokenFetch = true;

  const DEFAULT_OMS = "https://oms.deventerprisegroup.com";
  const KNOWN = ["https://oms.deventerprisegroup.com", "https://dev-two-gilt.vercel.app", "http://localhost:3000"];
  let token = "";
  let omsOrigin = DEFAULT_OMS;

  const load = () =>
    chrome.storage.local
      .get(["gemOmsToken", "gemOmsUrl"])
      .then((r) => {
        token = String(r.gemOmsToken || "").trim();
        try { omsOrigin = new URL(r.gemOmsUrl || DEFAULT_OMS).origin; } catch (e) { omsOrigin = DEFAULT_OMS; }
      })
      .catch(() => {});
  const ready = load();
  chrome.storage.onChanged.addListener((ch, area) => {
    if (area === "local" && (ch.gemOmsToken || ch.gemOmsUrl)) load();
  });

  const isOms = (url) => {
    try {
      const o = new URL(url, globalThis.location && globalThis.location.href).origin;
      return o === omsOrigin || KNOWN.includes(o);
    } catch (e) {
      return false;
    }
  };

  const orig = globalThis.fetch.bind(globalThis);
  globalThis.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input && input.url;
    await ready;
    if (!token || !isOms(url)) return orig(input, init);
    const headers = new Headers((init && init.headers) || (input instanceof Request ? input.headers : undefined));
    if (!headers.has("x-oms-token")) headers.set("x-oms-token", token);
    return orig(input, { ...(init || {}), headers });
  };
})();
