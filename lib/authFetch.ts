// Watches fetch() for "login required" answers from our own API. Asks before
// leaving the page, so half-typed work is not lost without warning.
let installed = false;
let askAgainAt = 0;

export function installAuthFetch() {
  if (installed || typeof window === "undefined") return;
  installed = true;
  const original = window.fetch.bind(window);
  window.fetch = async (...args) => {
    const res = await original(...args);
    if (
      res.status === 401 &&
      res.headers.get("x-oms-auth") === "required" &&
      window.location.pathname !== "/login" &&
      Date.now() >= askAgainAt
    ) {
      askAgainAt = Infinity;
      if (window.confirm("Login ka samay khatam ho gaya hai. Dobara login karein?")) {
        localStorage.removeItem("oms_user");
        window.location.href = "/login";
      } else {
        askAgainAt = Date.now() + 5 * 60 * 1000;
      }
    }
    return res;
  };
}
