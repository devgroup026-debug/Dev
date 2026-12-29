// GeM Clarification & Rejection check (from "DEV GeM Bid Status" v1.0).
// Injected into a bidplus.gem.gov.in tab by background.js (chrome.scripting).
// READ-ONLY: only the GeM URLs in OK below are ever called - nothing is
// submitted, replied or uploaded. Progress, the firm check and the result go
// to background.js by chrome.runtime.sendMessage; background.js talks to the OMS.
(() => {
  if (globalThis.BidStatusCore) return;

  const OK = [
    /^\/seller-bids(-data)?$/,
    /^\/bidding\/sellerbid\/(getReason\/\d+|fetchCompClarifications|fetchChallengeHistory|fetchRejectionDetails\/)$/,
    /^\/bidding\/bid\/(viewSellerEvaluation\/\d+\/\d+|getBidResultView\/\d+\/participated)$/,
  ];
  // A Bid-to-RA can be evaluated months after it ended, so the bid list is always read this far
  // back; older bids than the chosen days are kept only when something is going on in them.
  const LIST_DAYS = 180;
  const HRS = 48; // GeM reply window (the popup does not show the deadline)
  let sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const html = (s) => new DOMParser().parseFromString(String(s || ""), "text/html");
  const clean = (s) => String(s || "").replace(/\.\.\.\s*\(Read more\)/gi, "").replace(/\(Read less\)/gi, "").replace(/\s+/g, " ").trim();
  const attr = (s, n) => { const e = s && html(s).querySelector("[" + n + "]"); return e ? e.getAttribute(n) : null; };
  const one = (v) => (Array.isArray(v) ? v[0] : v);
  // "2026-12-22 14:07:49", "2026-12-26T15:00:00Z" or "19-12-2026 13:24" -> "2026-12-22 14:07" (GeM IST time as written)
  const dt = (s) => {
    s = String(one(s) || "");
    let m = s.match(/(\d{4})-(\d\d)-(\d\d)[T ](\d\d):(\d\d)/);
    if (m) return `${m[1]}-${m[2]}-${m[3]} ${m[4]}:${m[5]}`;
    m = s.match(/(\d\d)-(\d\d)-(\d{4})\s+(\d\d):(\d\d)/);
    return m ? `${m[3]}-${m[2]}-${m[1]} ${m[4]}:${m[5]}` : "";
  };
  const ms = (s) => (s ? Date.parse(s.replace(" ", "T") + ":00+05:30") : NaN);
  const addH = (s, h) => { if (!s) return ""; const d = new Date(ms(s) + (h + 5.5) * 36e5); return d.toISOString().slice(0, 16).replace("T", " "); };

  // ---- network: same-origin fetch from inside the GeM tab (uses the GeM login) ----
  async function net(url, body) {
    const u = new URL(url);
    if (u.origin !== "https://bidplus.gem.gov.in" || !OK.some((r) => r.test(u.pathname))) throw new Error("URL not allowed: " + u.pathname);
    const c = new AbortController(), t = setTimeout(() => c.abort(), 45000);
    try {
      const r = await fetch(url, {
        credentials: "include", signal: c.signal,
        ...(body ? { method: "POST", body, headers: { "X-Requested-With": "XMLHttpRequest", "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8" } } : {}),
      });
      return { ok: r.ok, status: r.status, url: r.url, text: await r.text() };
    } catch (e) {
      if (/fetch/i.test(e.message) && u.pathname === "/seller-bids") throw new Error("LOGIN");
      throw e;
    } finally { clearTimeout(t); }
  }

  let token = "";
  // GeM answers empty when hit with many requests at once: max 2 at a time (queue, no polling timers).
  let busy = 0; const waiting = [];
  const MAX_AT_ONCE = 3;
  const acquire = () => (busy < MAX_AT_ONCE ? (busy++, Promise.resolve()) : new Promise((r) => waiting.push(r)));
  const release = () => { const n = waiting.shift(); if (n) n(); else busy--; };
  async function req(url, body, tries = 6) { await acquire(); try { return await req1(url, body, tries); } finally { release(); } }
  async function req1(url, body, tries) {
    for (let i = 1; ; i++) {
      try {
        const r = await net(url, body ? new URLSearchParams({ ...body, csrf_bd_gem_nk: token }).toString() : null), x = r.text || "";
        if (!/^https:\/\/bidplus\.gem\.gov\.in\//.test(r.url)) throw new Error("LOGIN");
        if (!r.ok) throw new Error("HTTP " + r.status);
        if (!x.trim()) throw new Error("GeM sent an empty answer");
        return x;
      } catch (e) {
        if (/LOGIN|STOP/.test(e.message) || i >= tries || (/Failed to fetch/.test(e.message) && i >= 2)) throw e;
        await sleep(900 * i);
      }
    }
  }
  const json = async (u, b) => { const x = await req(u, b); try { return JSON.parse(x); } catch (e) { throw new Error("Could not read the GeM answer"); } };
  async function login() {
    const x = await req("https://bidplus.gem.gov.in/seller-bids");
    const m = x.match(/csrf_bd_gem_nk['"]?\s*[:=,]?\s*['"]?([a-f0-9]{32})/);
    if (!m) throw new Error("LOGIN");
    token = m[1];
  }
  async function pool(list, n, fn) {
    let i = 0;
    await Promise.all(Array.from({ length: n }, async () => { while (i < list.length) { const k = i++; await fn(list[k], k); await sleep(60); } }));
  }

  async function page(p) {
    const payload = { page: p, param: { searchBid: "", searchType: "fullText", category: "" }, filter: { bidStatusType: "participatedBids", byType: "all", highBidValue: "", byEndDate: { from: "", to: "" }, sort: "Bid-End-Date-Latest", byStatus: "" } };
    const j = await json("https://bidplus.gem.gov.in/seller-bids-data", { payload: JSON.stringify(payload) });
    const r = j.response && j.response.response;
    if (!r) throw new Error("Bid list not found");
    return r;
  }

  const STAGE = ["Not Evaluated", "Technical Evaluation", "Financial Evaluation", "Bid Award"];
  const tech = (s) => { const t = html(s).body.textContent; return /Disqualified/i.test(t) ? "Disqualified" : /Qualified/i.test(t) ? "Qualified" : /Evaluated/i.test(t) ? "Evaluated" : /Pending/i.test(t) ? "Pending" : ""; };
  function rec(d) {
    const no = one(d.b_bid_number) || "", parent = one(d.b_bid_number_parent) || "", isRA = /\/R\//.test(no);
    const st = d.ra_b_buyer_status !== undefined ? one(d.ra_b_buyer_status) : one(d.b_buyer_status);
    const rep = d.representationChallenge || "", repT = html(rep).body.textContent, ended = d.isBidEnded !== false;
    return {
      id: String(one(d.b_id)), parentId: d.b_id_parent ? String(one(d.b_id_parent)) : "", bid: isRA ? parent || no : no, ra: isRA ? no : "", isRA,
      item: clean(one(d.b_category_name) || one(d.bd_category_name)), qty: one(d.b_total_quantity), dept: clean(one(d.ba_official_details_deptName)), ministry: clean(one(d.ba_official_details_minName)),
      start: dt(d.final_start_date_sort), end: dt(d.final_end_date_sort) || dt(d.dtEndDate), ended, stage: ended ? STAGE[st] || "Not Evaluated" : "Bid still open",
      tech: tech(d.technicalStatus), bp: attr(d.technicalStatus, "data-bp_id"), evBid: attr(d.technicalStatus, "data-bid_id"),
      comp: attr(d.clarificationHistory, "data-comp_id") || attr(d.representationHistory, "data-comp_id") || attr(rep, "data-comp_id") || attr(d.pendingClarification, "data-comp_id") || "",
      hasClar: !!d.clarificationHistory, pend: d.pendingClarification ? clean(html(d.pendingClarification).body.textContent) || "Pending" : "", hasRep: !!d.representationHistory,
      repOpen: /Click here/i.test(repT), repSent: /Submitted/i.test(repT),
      reason: "", comment: "", evalOn: "", disq: 0, qual: 0, clar: [], rep: null, place: "", district: "", pin: "", state: "", org: "", office: "", buyer: "", address: "",
    };
  }

  function rowsOf(tbl) { const o = {}; tbl.querySelectorAll("tr").forEach((r) => { const h = r.querySelector("th"), d = r.querySelector("td"); if (h && d) o[clean(h.textContent)] = clean(d.textContent); }); return o; }
  function parseClar(h) {
    const D = html(h), L = [...D.querySelectorAll("label")], T = [...D.querySelectorAll("table")];
    return T.map((t, i) => {
      const o = rowsOf(t), l = L[i] ? L[i].textContent : "";
      return { no: (l.match(/Request No:\s*(\d+)/) || [])[1] || String(T.length - i), at: dt(l), type: o["Type"] || "", text: o["Clarification Description"] || "", status: o["Status"] || "", repliedAt: dt(o["Seller Responded At"]), reply: o["Seller Response Description"] || "" };
    });
  }
  function parseRep(h) {
    const D = html(h), t = D.querySelector("table");
    if (!t) return null;
    const o = rowsOf(t);
    return { at: dt(D.body.textContent), text: o["Representation/Challenge Description"] || "", status: o["Representation Status"] || "", respAt: dt(o["Representation Responded At"]), resp: o["Response Description"] || "" };
  }
  // Old bids give the address parts in any order, so the district is picked from this list.
  const DIST = "AHMEDABAD,AMRELI,ANAND,ARAVALLI,ARVALLI,BANASKANTHA,BANAS KANTHA,BHARUCH,BHAVNAGAR,BOTAD,CHHOTA UDEPUR,CHHOTAUDEPUR,CHHOTA UDAIPUR,DAHOD,DOHAD,DANG,DANGS,THE DANGS,DEVBHUMI DWARKA,DEVBHOOMI DWARKA,GANDHINAGAR,GANDHI NAGAR,GIR SOMNATH,JAMNAGAR,JUNAGADH,KACHCHH,KUTCH,KHEDA,MAHESANA,MEHSANA,MAHISAGAR,MORBI,NARMADA,NAVSARI,PANCH MAHALS,PANCHMAHAL,PANCHMAHALS,PATAN,PORBANDAR,RAJKOT,SABARKANTHA,SABAR KANTHA,SURAT,SURENDRANAGAR,SURENDRA NAGAR,TAPI,VADODARA,VALSAD,VAV THARAD,VAV-THARAD".split(",");
  const cap = (x) => x.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase());
  function where(adr) {
    const T = adr.split(",").map(clean), o = { district: T.find((x) => DIST.includes(x.toUpperCase())) || "", pin: (adr.match(/(?:^|,)\s*(\d{6})\s*(?:,|$)/) || [])[1] || "" };
    if (!o.district) { const m = adr.match(/([^,]+),\s*[A-Za-z &]+,\s*\d{6}\s*,\s*India/i); if (m) o.district = clean(m[1]); }
    const ta = adr.match(/\b(?:TA(?:LUKA)?|TAL)\b\s*[-:.]*\s*([A-Za-z]{3,}(?: [A-Za-z]{3,})?)/i);
    let tal = ta ? clean(ta[1]).replace(/\b(dist|district)\b.*$/i, "").trim() : "";
    if (/panchayat|office|seva|sadan|health|police|court|school|kacheri/i.test(tal)) tal = "";
    o.district = o.district && cap(o.district);
    o.place = [cap(tal), o.district].filter(Boolean).filter((x, i, a) => a.indexOf(x) === i).join(", ");
    return o;
  }
  function parsePlace(h, bp) {
    const D = html(h);
    D.querySelectorAll("script,style").forEach((x) => x.remove());
    const t = D.body.textContent.replace(/\s+/g, " ");
    const k = t.indexOf("Buyer Details");
    if (k < 0) return null;
    const s = t.slice(k);
    const h2 = (a, b) => clean((s.match(new RegExp(a + ":\\s*(.*?)\\s*(?:" + b + ")")) || [])[1]);
    const o = { buyer: h2("Name", "Address:"), address: h2("Address", "State:"), state: h2("State", "Department:"), dept2: h2("Department", "Organisation:"), org: h2("Organisation", "Office:"), office: h2("Office", "×|Consignees|Close|2\\. TECHNICAL|Buyer Uploaded") };
    Object.assign(o, where(o.address));
    if (!o.place) o.place = o.state;
    const a = bp && [...D.querySelectorAll("[data-bp_id]")].find((e) => e.getAttribute("data-bp_id") === String(bp)), tr = a && a.closest("tr");
    if (tr) o.party = clean([...tr.cells].map((c) => c.textContent).slice(0, 3).join(" ").replace(/Under PMA.*$/i, "")).replace(/^\d+\s+/, "");
    return o;
  }

  async function detail(r, cache, comp) {
    const sig = [r.tech, r.stage, r.repOpen, r.repSent, r.hasRep, r.hasClar, r.pend].join("|"), key = "d" + r.id, c = cache[key];
    const final = c && c.sig === sig && c.final;
    if (final) return Object.assign(r, c.v);
    const v = {};
    if (r.bp && (r.tech === "Disqualified" || r.tech === "Qualified")) {
      const j = await json("https://bidplus.gem.gov.in/bidding/sellerbid/getReason/" + r.bp, {});
      let i = {};
      try { i = typeof j.isdata === "string" ? JSON.parse(j.isdata) : j.isdata || {}; } catch (e) { /* empty */ }
      v.reason = clean(i.reason); v.comment = clean(i.comment); v.evalOn = dt(i.datetime);
    } else if (r.bp && r.tech === "Evaluated") {
      const D = html(await req(`https://bidplus.gem.gov.in/bidding/bid/viewSellerEvaluation/${r.evBid || r.id}/${r.bp}`, {}));
      const R = [...D.querySelectorAll("tr")].map((t) => [...t.cells].map((x) => clean(x.textContent))).filter((a) => /ualified/.test(a[2] || ""));
      const q = R.filter((a) => /^Disq/i.test(a[2]));
      v.disq = q.length; v.qual = R.length - q.length;
      v.evalOn = (q.length ? q : R).map((a) => dt(a[1])).filter(Boolean).sort()[0] || ""; // earliest time = safe deadline
      if (q.length) {
        // (BOQ / schedule-wise bid: "Evaluated" on the list, "Disqualified" per schedule)
        if (c && c.v && c.v.comment && c.v.evalOn === v.evalOn) { v.reason = c.v.reason; v.comment = c.v.comment; }
        else if (r.repOpen && comp) {
          const j = await json("https://bidplus.gem.gov.in/bidding/sellerbid/fetchRejectionDetails/", { bidID: r.id, compID: comp }), rs = new Set(), cs = new Set();
          html(j.msg).querySelectorAll("tr").forEach((t) => { const a = [...t.cells].map((x) => clean(x.textContent)), i = a.indexOf("Reason"), k = a.indexOf("Comment"); if (i >= 0 && a[i + 1]) rs.add(a[i + 1]); if (k >= 0 && a[k + 1]) cs.add(a[k + 1]); });
          v.reason = [...rs].join(" | "); v.comment = [...cs].join(" | ");
        } else v.comment = "Reason is no longer shown on GeM (BOQ bids hide it after 48 hours)";
      }
    }
    if ((r.hasClar || r.pend) && comp) v.clar = parseClar((await json("https://bidplus.gem.gov.in/bidding/sellerbid/fetchCompClarifications", { bid_id: r.id, comp_id: comp })).msg);
    if (r.hasRep && comp) v.rep = parseRep((await json("https://bidplus.gem.gov.in/bidding/sellerbid/fetchChallengeHistory", { bid_id: r.id, comp_id: comp })).msg);
    const old = v.evalOn && Date.now() - ms(v.evalOn) > 7 * 864e5, open = r.pend || r.repOpen || (v.rep && /pending/i.test(v.rep.status)) || (v.clar || []).some((x) => /pending/i.test(x.status));
    cache[key] = { sig, v, final: !!(old && !open) };
    return Object.assign(r, v);
  }

  /** Anything on this list row that has to be read, however old the bid is? */
  const going = (r) => !!(r.pend || r.repOpen || r.hasRep || r.tech === "Disqualified");

  /** GeM can put the clarification / rejection on the RA instead of its bid: bring it to the bid's row. */
  function fold(p, a) {
    const k = (x) => [x.at, x.type, x.text].join("|"), seen = new Set(p.clar.map(k));
    p.clar = p.clar.concat(a.clar.filter((x) => !seen.has(k(x))));
    p.pend = p.pend || a.pend;
    p.repOpen = p.repOpen || a.repOpen;
    p.repSent = p.repSent || a.repSent;
    p.rep = p.rep || a.rep;
    if ((a.tech === "Disqualified" || a.disq) && !(p.tech === "Disqualified" || p.disq)) {
      Object.assign(p, { tech: a.tech, reason: a.reason, comment: a.comment, evalOn: a.evalOn, disq: a.disq, qual: a.qual });
    } else if ((p.tech === "Disqualified" || p.disq) && !p.comment && !p.reason) {
      Object.assign(p, { reason: a.reason, comment: a.comment, evalOn: p.evalOn || a.evalOn });
    }
  }

  function action(r) {
    r.act = ""; r.due = ""; r.kind = ""; r.what = ""; r.came = ""; r.dueSure = false;
    const pc = r.clar.find((x) => /pending|open|await/i.test(x.status));
    if (r.pend || pc) {
      r.kind = "Clarification"; r.act = "Reply to the clarification";
      r.what = pc ? [pc.type, pc.text].filter(Boolean).join(": ") : r.pend; r.came = pc ? pc.at : "";
      const m = dt(r.pend); r.due = m || (pc ? addH(pc.at, HRS) : ""); r.dueSure = !!m;
    } else if (r.repOpen) {
      r.kind = "Rejection"; r.act = "Reply to the rejection (representation)"; r.what = r.comment || r.reason; r.came = r.evalOn; r.due = addH(r.evalOn, HRS);
    } else if (r.rep && /pending/i.test(r.rep.status)) r.act = "Replied - waiting for the buyer";
    else if (r.tech === "Disqualified" || r.disq) r.act = r.rep ? "Representation: " + r.rep.status : r.repSent ? "Replied" : "Reply time is over";
    else if (r.clar.some((x) => /expired/i.test(x.status)) && r.tech !== "Qualified") r.act = "Clarification time had run out";
    return r;
  }

  async function run({ cacheFor = async () => ({}), verify = async () => {}, days = 0, watch = [], emit = () => {}, stopped = () => false, timer } = {}) {
    if (timer) sleep = timer;
    const errors = [], chk = () => { if (stopped()) throw new Error("STOP"); };
    let errSeen = 0;
    emit("Checking GeM login…", 0);
    await login();
    const first = await page(1), per = first.docs.length || 5, pages = Math.max(1, Math.ceil(first.numFound / per)), docs = new Map();
    const cut = days ? Date.now() - days * 864e5 : 0, listCut = days ? Date.now() - Math.max(days, LIST_DAYS) * 864e5 : 0;
    const add = (a) => a.forEach((d) => docs.set(String(one(d.b_id)), d));
    add(first.docs);
    emit(`Bid list: page 1/${pages}`, (1 / pages) * 0.3);
    for (let p = 2; p <= pages; p += 2) {
      chk();
      const b = [p, p + 1].filter((x) => x <= pages);
      const got = await Promise.all(b.map((x) => page(x).catch((e) => { if (/LOGIN|STOP/.test(e.message)) throw e; errors.push(`List page ${x}: ${e.message}`); return { docs: [] }; })));
      got.forEach((g) => add(g.docs));
      emit(`Bid list: page ${b[b.length - 1]}/${pages}`, (b[b.length - 1] / pages) * 0.3);
      const L = got.flatMap((g) => g.docs);
      if (listCut && L.length && L.every((d) => ms(dt(d.final_end_date_sort)) < listCut)) break;
      await sleep(150);
    }
    const list = [...docs.values()].map(rec);
    const comp = (list.find((r) => r.comp) || {}).comp || "";
    await verify(comp); // stop now if GeM is logged in as another firm
    // An RA joins its own bid's row; the stage shown is the RA's.
    const bidRows = list.filter((r) => !r.isRA), byNo = new Map(bidRows.map((r) => [r.bid, r])), byId = new Map(bidRows.map((r) => [r.id, r]));
    const rasOf = new Map(); // bid row -> its RA rows
    let out = [];
    for (const r of list) {
      const p = r.isRA && (byNo.get(r.bid) || byId.get(r.parentId));
      if (p) {
        p.ra = r.ra; p.raEnd = r.end; p.stage = r.ended ? "RA: " + r.stage : "RA still open"; if (!r.ended) p.raLive = true;
        rasOf.set(p, [...(rasOf.get(p) || []), r]);
      } else { if (r.isRA) r.stage = r.ended ? "RA: " + r.stage : "RA still open"; out.push(r); }
    }
    const both = (r) => [r, ...(rasOf.get(r) || [])]; // the bid with its RA rows
    // Chosen days, plus older bids with a clarification / rejection going on (or still open in Dev OMS).
    const watched = new Set(watch.map(String));
    if (cut) out = out.filter((r) => both(r).some((x) => !(ms(x.end) < cut) || going(x) || watched.has(x.id)));
    const hot1 = (r) => (r.pend || r.repOpen ? 0 : r.hasClar || r.tech === "Disqualified" ? 1 : r.tech ? 2 : 3);
    const hot = (r) => Math.min(...both(r).map(hot1));
    out.sort((a, b) => hot(a) - hot(b));
    let bad = 0, done = 0;
    const cache = await cacheFor(comp), party = { name: "" };
    await pool(out, 3, async (r) => {
      chk();
      try {
        await detail(r, cache, comp);
        for (const a of rasOf.get(r) || []) {
          if (!going(a) && !a.hasClar && a.tech !== "Evaluated") continue;
          await detail(a, cache, comp);
          fold(r, a);
        }
      } catch (e) { if (/LOGIN|STOP/.test(e.message)) throw e; r.err = e.message; errors.push(`${r.bid}: details - ${e.message}`); }
      const pid = r.isRA && r.parentId ? r.parentId : r.id;
      // The buyer page is the slowest GeM call: only for bids with a clarification / rejection
      // (or already cached). Dev OMS fills the place of the rest from its own GeM Bids data.
      const needPlace = r.pend || r.repOpen || r.hasClar || r.hasRep || r.tech === "Disqualified" || r.disq > 0 || cache["p" + pid];
      if ((r.ended || r.raLive || r.pend || r.repOpen) && needPlace) {
        const k = "p" + pid; let c = cache[k];
        try {
          if (!c || (!party.name && r.bp)) {
            const n = parsePlace(await req(`https://bidplus.gem.gov.in/bidding/bid/getBidResultView/${pid}/participated`), r.bp);
            if (n) { if (n.party && !party.name) party.name = n.party; delete n.party; c = cache[k] = n; }
          }
          if (c) { const { dept2, ...x } = c; Object.assign(r, x); if (!r.dept) r.dept = dept2; }
        } catch (e) { if (/LOGIN|STOP/.test(e.message)) throw e; errors.push(`${r.bid}: place - ${/Failed to fetch/.test(e.message) ? "old bid page does not open on GeM" : e.message}`); }
      }
      // Many failures in a row: log in again (the GeM session may have expired).
      if (r.err || errors.length > errSeen) { if (++bad >= 6) { bad = 0; await login(); } } else bad = 0;
      errSeen = errors.length;
      action(r); done++;
      emit(`Bid details: ${done}/${out.length} (${r.bid})`, 0.3 + (done / out.length) * 0.7);
    });
    out.forEach((r) => { r.raIds = (rasOf.get(r) || []).map((a) => a.id); delete r.bp; delete r.evBid; delete r.err; });
    return { cache, party: party.name || "", comp, total: first.numFound, bids: out, errors };
  }

  // ---- entry point called by background.js ----
  const MSG = {
    LOGIN: "GeM is not logged in in this Chrome. Log in to GeM with the right firm and press Check again.",
    STOP: "Stopped.",
  };
  let active = false;
  async function start(job) {
    if (active) return;
    active = true;
    const send = (m) => chrome.runtime.sendMessage({ ...m, jobId: job.id });
    let stop = false, lastEmit = 0, wrongFirm = "";
    const timer = (n) => send({ type: "CLAR_SLEEP", ms: n }).catch(() => new Promise((r) => setTimeout(r, n)));
    const emit = (message, progress) => {
      const now = Date.now();
      if (now - lastEmit < 2000 && progress !== 1) return;
      lastEmit = now;
      send({ type: "CLAR_PROGRESS", message, progress }).then((r) => { if (r && r.stop) stop = true; }).catch(() => {});
    };
    const verify = async (comp) => {
      const r = await send({ type: "CLAR_VERIFY", comp }).catch(() => null);
      if (!r || !r.ok) { wrongFirm = (r && r.message) || "Could not confirm the firm with Dev OMS"; throw new Error("STOP"); }
    };
    let cacheKey = "";
    const cacheFor = async (comp) => { cacheKey = "clarcache_" + (comp || "x"); return (await chrome.storage.local.get(cacheKey))[cacheKey] || {}; };
    try {
      const R = await run({ cacheFor, verify, days: job.days || 0, watch: job.watch || [], emit, stopped: () => stop, timer });
      // Result first; the speed-up cache is optional and must never fail the check.
      await send({ type: "CLAR_DONE", ok: true, result: { comp: R.comp, party: R.party, total: R.total, bids: R.bids, errors: R.errors } });
      if (cacheKey) {
        // Keep only entries of bids seen in this run, so the cache never keeps growing.
        const keep = {};
        for (const r of R.bids) for (const k of ["d" + r.id, "p" + r.id, "p" + (r.parentId || ""), ...(r.raIds || []).map((x) => "d" + x)]) if (R.cache[k]) keep[k] = R.cache[k];
        try { await chrome.storage.local.set({ [cacheKey]: keep }); } catch (e) { await chrome.storage.local.remove(cacheKey).catch(() => {}); }
      }
    } catch (e) {
      const message = wrongFirm || MSG[e.message] || "Check stopped: " + e.message;
      await send({ type: "CLAR_DONE", ok: false, message, silent: !!wrongFirm || e.message === "STOP" }).catch(() => {});
    } finally {
      active = false;
    }
  }

  globalThis.BidStatusCore = { start, where, action, dt, ms, addH, parseClar, parseRep, parsePlace, rec, fold, run };
})();
