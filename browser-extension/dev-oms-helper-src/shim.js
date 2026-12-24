// DEV OMS Helper - background shim (loaded first by sw.js).
// Every tool's background code is loaded with __DOH.load(tool, file):
//  - each file runs in its own function scope, so names never clash;
//  - a tool that fails to load (or throws later in a listener) is recorded in
//    chrome.storage.local.__dohErrors and the other tools keep working;
//  - a tool switched OFF in the popup (chrome.storage.local.__dohOff) gets no
//    messages / alarms.
(() => {
  const OFF = {};
  let current = null;

  chrome.storage.local.get("__dohOff").then((r) => Object.assign(OFF, r.__dohOff || {})).catch(() => {});
  chrome.storage.onChanged.addListener((ch, area) => {
    if (area !== "local" || !ch.__dohOff) return;
    for (const k of Object.keys(OFF)) delete OFF[k];
    Object.assign(OFF, ch.__dohOff.newValue || {});
  });

  async function report(tool, err) {
    const msg = String((err && (err.stack || err.message)) || err).slice(0, 600);
    console.error(`[DEV OMS Helper] ${tool} error:`, err);
    try {
      const r = await chrome.storage.local.get("__dohErrors");
      const all = r.__dohErrors || {};
      all[tool] = { msg, at: Date.now() };
      await chrome.storage.local.set({ __dohErrors: all });
    } catch (e) { /* ignore */ }
  }

  const OFF_TEXT = {
    bill: "Bill Submit is turned OFF in the DEV OMS Helper extension",
  };

  function guard(event, external) {
    if (!event || typeof event.addListener !== "function") return;
    const orig = event.addListener.bind(event);
    try {
      event.addListener = (fn) => {
        const tool = current;
        if (!tool) return orig(fn);
        return orig(function (...args) {
          if (OFF[tool]) {
            if (external && typeof args[2] === "function") {
              args[2]({ success: false, ok: false, error: OFF_TEXT[tool] || `${tool} is turned OFF in DEV OMS Helper` });
            }
            return;
          }
          try {
            return fn.apply(this, args);
          } catch (e) {
            report(tool, e);
          }
        });
      };
    } catch (e) {
      /* this Chrome does not let us wrap it - tools still work, just without OFF */
    }
  }
  guard(chrome.runtime.onMessage, false);
  guard(chrome.runtime.onMessageExternal, true);
  guard(chrome.alarms && chrome.alarms.onAlarm, false);

  self.__DOH = {
    isOff: (tool) => !!OFF[tool],
    report,
    load(tool, file) {
      current = tool;
      try {
        importScripts(file);
      } catch (e) {
        report(tool, e);
      } finally {
        current = null;
      }
    },
  };
})();
