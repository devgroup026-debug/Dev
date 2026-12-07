// Watches fetch() for "login required" answers from our own API. Instead of
// a one-time question that is easy to dismiss (after which pages silently
// show empty lists, as if data were gone), a red bar stays at the top of the
// screen until the user logs in again. Nothing on the page is lost: the user
// can finish or copy half-typed work before clicking the bar.
let installed = false;
let bar: HTMLDivElement | null = null;

function showLoginBar() {
  if (bar || typeof document === "undefined") return;
  bar = document.createElement("div");
  bar.setAttribute("role", "alert");
  bar.style.cssText = [
    "position:fixed", "top:0", "left:0", "right:0", "z-index:2147483647",
    "background:#dc2626", "color:#fff", "font:700 14px/1.4 system-ui,sans-serif",
    "padding:10px 16px", "display:flex", "align-items:center", "justify-content:center",
    "gap:12px", "flex-wrap:wrap", "box-shadow:0 2px 8px rgba(0,0,0,.25)",
  ].join(";");

  const text = document.createElement("span");
  text.textContent = "Login khatam ho gaya hai, isliye data nahi aa raha. Aapka data surakshit hai.";

  const btn = document.createElement("button");
  btn.type = "button";
  btn.textContent = "Dobara login karein";
  btn.style.cssText = "background:#fff;color:#dc2626;border:0;border-radius:8px;padding:6px 14px;font:800 13px system-ui,sans-serif;cursor:pointer";
  btn.onclick = () => {
    localStorage.removeItem("oms_user");
    window.location.href = "/login";
  };

  bar.append(text, btn);
  document.body.appendChild(bar);
}

export function installAuthFetch() {
  if (installed || typeof window === "undefined") return;
  installed = true;
  const original = window.fetch.bind(window);
  window.fetch = async (...args) => {
    const res = await original(...args);
    if (
      res.status === 401 &&
      res.headers.get("x-oms-auth") === "required" &&
      window.location.pathname !== "/login"
    ) {
      showLoginBar();
    }
    return res;
  };
}
