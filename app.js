(function () {
  "use strict";

  var TZ = "America/Chicago";
  var ACTIVE = ["Pursue", "Hard Bid"];
  var KEY_UPDATES = "bidboard.updates.v1";
  var KEY_AUTHOR = "bidboard.author.v1";
  var KEY_STAGES = "bidboard.stagemarks.v1";

  var data = null;
  var state = { tab: "Active", stage: "All", query: "" };
  var memory = {}; // fallback if localStorage is blocked (some Teams iframes)

  // ---------- helpers ----------
  function $(id) { return document.getElementById(id); }

  function el(tag, props, children) {
    var n = document.createElement(tag);
    Object.keys(props || {}).forEach(function (k) {
      if (k === "class") n.className = props[k];
      else if (k === "text") n.textContent = props[k];
      else n.setAttribute(k, props[k]);
    });
    (children || []).forEach(function (c) { if (c) n.appendChild(c); });
    return n;
  }

  function store(key, value) {
    try {
      if (value === undefined) return JSON.parse(localStorage.getItem(key) || "null");
      localStorage.setItem(key, JSON.stringify(value));
    } catch (e) {
      if (value === undefined) return memory[key] || null;
      memory[key] = value;
    }
  }

  function parts(date, opts) {
    var out = {};
    new Intl.DateTimeFormat("en-US", Object.assign({ timeZone: TZ }, opts)).formatToParts(date)
      .forEach(function (p) { out[p.type] = p.value; });
    return out;
  }

  function nowCT() {
    var p = parts(new Date(), { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
    var d = p.year + "-" + p.month + "-" + p.day;
    return { date: d, naive: d + "T" + p.hour + ":" + p.minute };
  }

  function naiveMs(s) { // "YYYY-MM-DDTHH:MM" or "YYYY-MM-DD" as a CT wall clock, compared consistently
    var m = s.match(/^(\d+)-(\d+)-(\d+)(?:T(\d+):(\d+))?/);
    return Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0));
  }

  function dueEndMs(p) { // date-only deadlines count until end of that day
    return naiveMs(p.due) + (p.due_precision === "date" ? 86399000 : 0);
  }

  function fmtClock(hhmm) {
    var h = +hhmm.slice(0, 2), m = hhmm.slice(3, 5);
    return (h % 12 || 12) + ":" + m + " " + (h < 12 ? "AM" : "PM");
  }

  function fmtStamp(iso) {
    var d = new Date(iso);
    var p = parts(d, { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" });
    return p.month + " " + p.day + ", " + p.year + " " + p.hour + ":" + p.minute + " " + p.dayPeriod + " " + p.timeZoneName;
  }

  function countdown(p, now) {
    var diff = dueEndMs(p) - naiveMs(now.naive);
    if (diff < 0) return { cls: "past", text: "Past due" };
    if (p.due.slice(0, 10) === now.date) return { cls: "today", text: "Due today" };
    var days = Math.ceil(diff / 86400000);
    if (days <= 7) return { cls: "soon", text: "In " + days + (days === 1 ? " day" : " days") };
    return null;
  }

  function flag(c) { return c ? el("span", { class: "flag " + c.cls, text: c.text }) : null; }

  // ---------- snapshot ----------
  function renderSnapshot(now) {
    var active = data.projects.filter(function (p) { return ACTIVE.indexOf(p.bucket) >= 0; });
    var count = function (b) { return data.projects.filter(function (p) { return p.bucket === b; }).length; };
    var upcoming = active.filter(function (p) { return p.due && dueEndMs(p) >= naiveMs(now.naive); })
      .sort(function (a, b) { return dueEndMs(a) - dueEndMs(b); });
    var overdue = active.filter(function (p) { return p.due && dueEndMs(p) < naiveMs(now.naive); });
    var cards = [
      stat("Active bids", active.length, "Pursue " + count("Pursue") + " / Hard Bid " + count("Hard Bid"), ""),
      stat("Leads, no date yet", count("Due Date Unknown"), "Due Date Unknown", ""),
      stat("Passed on", count("Not Interested"), "Not Interested", ""),
      stat("Past due, still active", overdue.length, overdue.length ? "Check workbook status" : "None", overdue.length ? "warn" : "")
    ];
    if (upcoming.length) {
      var n = upcoming[0];
      cards.splice(1, 0, stat("Next deadline", n.due_label, n.name, "next", true));
    } else {
      cards.splice(1, 0, stat("Next deadline", "None dated", "No upcoming dates in active bids", "next", true));
    }
    var box = $("snapshot-cards");
    box.textContent = "";
    cards.forEach(function (c) { box.appendChild(c); });

    var bars = $("stage-bars");
    bars.textContent = "";
    bars.appendChild(el("span", { class: "muted", text: "Active bids by stage:" }));
    data.stages.concat(["Not set"]).forEach(function (s) {
      var c = active.filter(function (p) { return (p.stage || "Not set") === s; }).length;
      var pill = el("span", { class: "pill", text: s });
      pill.appendChild(el("b", { text: String(c) }));
      bars.appendChild(pill);
    });

    var src = data.source;
    $("refreshed").textContent = "Refreshed " + fmtStamp(data.generated_at) + " | workbook last updated " + (src.workbook_last_updated || "unknown") + " | " + src.rows_parsed + " projects";
  }

  function stat(label, value, sub, cls, small) {
    return el("div", { class: "stat " + cls }, [
      el("div", { class: "l", text: label }),
      el("div", { class: "n" + (small ? " small" : ""), text: String(value) }),
      el("div", { class: "s", text: sub })
    ]);
  }

  // ---------- calendar ----------
  function renderCalendar(now) {
    var list = $("calendar-list");
    list.textContent = "";
    var items = data.calendar.filter(function (i) { return i.date >= now.date; });
    if (!items.length) { list.appendChild(el("li", { text: "Nothing on the look-ahead." })); return; }
    items.forEach(function (i) {
      var t = new Date(Date.UTC(+i.date.slice(0, 4), +i.date.slice(5, 7) - 1, +i.date.slice(8, 10)));
      var dow = t.toLocaleDateString("en-US", { weekday: "short", timeZone: "UTC" }).toUpperCase();
      var mon = t.toLocaleDateString("en-US", { month: "short", timeZone: "UTC" });
      var done = i.date === now.date && i.start && (i.end || i.start) < now.naive.slice(11);
      var when = i.start ? fmtClock(i.start) + (i.end ? " - " + fmtClock(i.end) : "") : "All day";
      var title = el("b", { text: i.title });
      title.appendChild(el("span", { class: "kind " + i.kind, text: i.kind === "bid-due" ? "bid due" : "event" }));
      list.appendChild(el("li", { class: done ? "past" : "" }, [
        el("div", { class: "date-badge" }, [
          el("div", { class: "dow", text: dow }), el("div", { class: "dom", text: String(+i.date.slice(8, 10)) }), el("div", { class: "mon", text: mon })
        ]),
        el("div", { class: "what" }, [title, el("span", { class: "muted", text: i.detail || "" })]),
        el("div", { class: "when", text: when })
      ]));
    });
  }

  // ---------- board ----------
  function renderTabs() {
    var box = $("bucket-tabs");
    box.textContent = "";
    var names = ["Active"].concat(data.buckets, ["All"]);
    names.forEach(function (name) {
      var n = data.projects.filter(function (p) { return inTab(p, name); }).length;
      var b = el("button", { class: "tab", role: "tab", type: "button", "aria-selected": String(state.tab === name) }, [document.createTextNode(name), el("span", { class: "ct", text: String(n) })]);
      b.addEventListener("click", function () { state.tab = name; renderTabs(); renderBoard(); });
      box.appendChild(b);
    });
  }

  function inTab(p, tab) {
    if (tab === "All") return true;
    if (tab === "Active") return ACTIVE.indexOf(p.bucket) >= 0;
    return p.bucket === tab;
  }

  function renderStageFilter() {
    var box = $("stage-filter");
    box.textContent = "";
    ["All"].concat(data.stages, ["Not set"]).forEach(function (s) {
      var b = el("button", { class: "chip", type: "button", "aria-pressed": String(state.stage === s), text: s === "All" ? "All stages" : s });
      b.addEventListener("click", function () { state.stage = s; renderStageFilter(); renderBoard(); });
      box.appendChild(b);
    });
  }

  function sortKey(p) {
    return p.due ? naiveMs(p.due) : Number.MAX_SAFE_INTEGER - 1e6 + p.row;
  }

  function renderBoard() {
    var now = nowCT();
    var marks = store(KEY_STAGES) || {};
    var q = state.query.trim().toLowerCase();
    var rows = data.projects.filter(function (p) {
      if (!inTab(p, state.tab)) return false;
      if (state.stage !== "All" && (p.stage || "Not set") !== state.stage) return false;
      if (!q) return true;
      return [p.name, p.city, p.category, p.source, p.bucket].join(" ").toLowerCase().indexOf(q) >= 0;
    }).sort(function (a, b) { return sortKey(a) - sortKey(b); });

    $("board-count").textContent = rows.length + " project" + (rows.length === 1 ? "" : "s");
    var box = $("cards");
    box.textContent = "";
    if (!rows.length) { box.appendChild(el("div", { class: "empty", text: "No projects match." })); }
    rows.forEach(function (p) { box.appendChild(card(p, now, marks)); });
    renderMarks(marks);
  }

  function card(p, now, marks) {
    var title = el("h3");
    if (p.link) title.appendChild(el("a", { href: p.link, target: "_blank", rel: "noopener noreferrer", text: p.name }));
    else title.textContent = p.name;

    var due = el("div", { class: "due" }, [document.createTextNode("Due: " + p.due_label)]);
    var f = p.due && ACTIVE.indexOf(p.bucket) >= 0 ? flag(countdown(p, now)) : null;
    if (f) due.appendChild(f);

    var chips = el("div", { class: "stages", role: "group", "aria-label": "Stage for " + p.name });
    data.stages.forEach(function (s) {
      var cls = "stage" + (p.stage === s ? " src" : "") + (marks[p.name] === s ? " local" : "");
      var b = el("button", { class: cls, type: "button", "aria-pressed": String(marks[p.name] === s), title: "Mark locally. Change the workbook to make it official.", text: s });
      b.addEventListener("click", function () {
        var m = store(KEY_STAGES) || {};
        if (m[p.name] === s) delete m[p.name]; else m[p.name] = s;
        store(KEY_STAGES, m);
        renderBoard();
      });
      chips.appendChild(b);
    });

    var detail = el("dl");
    [["Pursue?", p.pursue], ["Category", p.category], ["Owner type", p.owner_type], ["Source", p.source], ["Plans", p.plans], ["GC access", p.gc_access], ["Row updated", p.last_updated], ["Workbook row", p.row]]
      .forEach(function (kv) { if (kv[1]) { detail.appendChild(el("dt", { text: kv[0] })); detail.appendChild(el("dd", { text: String(kv[1]) })); } });
    var more = el("details", {}, [el("summary", { text: "Details" }), detail]);
    if (p.scope) more.appendChild(el("p", { text: p.scope }));
    if (p.intel) more.appendChild(el("p", { text: "Latest: " + p.intel }));

    var cls = "proj" + (p.bucket === "Hard Bid" ? " hard" : "") + (ACTIVE.indexOf(p.bucket) < 0 ? " cold" : "");
    return el("article", { class: cls }, [
      title,
      el("div", { class: "meta", text: [p.bucket, p.city].filter(Boolean).join(" | ") }),
      due, chips, more
    ]);
  }

  function renderMarks(marks) {
    var box = $("local-marks");
    var names = Object.keys(marks);
    box.textContent = "";
    box.hidden = !names.length;
    if (!names.length) return;
    box.appendChild(document.createTextNode(names.length + " local stage mark" + (names.length === 1 ? "" : "s") + " in this browser only. Update the workbook to make them official. "));
    var b = el("button", { class: "btn", type: "button", text: "Copy marks" });
    b.addEventListener("click", function () { copy(JSON.stringify(marks, null, 2), b); });
    var c = el("button", { class: "btn", type: "button", text: "Clear marks" });
    c.addEventListener("click", function () { store(KEY_STAGES, {}); renderBoard(); });
    box.appendChild(b);
    box.appendChild(document.createTextNode(" "));
    box.appendChild(c);
  }

  // ---------- updates (append-only: no edit/delete anywhere) ----------
  function localUpdates() { return store(KEY_UPDATES) || []; }

  function renderUpdates() {
    var shared = data.updates.map(function (u) { return Object.assign({ unsynced: false }, u); });
    var local = localUpdates().map(function (u) { return Object.assign({ unsynced: true }, u); });
    var all = shared.concat(local).sort(function (a, b) { return new Date(b.ts) - new Date(a.ts); });
    var ul = $("update-list");
    ul.textContent = "";
    all.forEach(function (u) {
      var head = el("div", { class: "head" }, [el("b", { text: u.author }), document.createTextNode(" | " + fmtStamp(u.ts) + (u.source ? " | " + u.source : "") + (u.unsynced ? " | local, not yet synced" : ""))]);
      ul.appendChild(el("li", { class: u.unsynced ? "unsynced" : "" }, [head, el("div", { class: "body", text: u.text })]));
    });
  }

  function ctIsoNow() {
    var p = parts(new Date(), { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23", timeZoneName: "longOffset" });
    var off = (p.timeZoneName.replace("GMT", "") || "+00:00");
    if (off.length === 3) off += ":00";
    return p.year + "-" + p.month + "-" + p.day + "T" + p.hour + ":" + p.minute + ":" + p.second + off;
  }

  function copy(text, btn) {
    var done = function (ok) {
      var old = btn.textContent;
      btn.textContent = ok ? "Copied" : "Copy failed";
      setTimeout(function () { btn.textContent = old; }, 1500);
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () { done(true); }, function () { fallbackCopy(text, done); });
    } else fallbackCopy(text, done);
  }

  function fallbackCopy(text, done) {
    var t = el("textarea", { "aria-hidden": "true" });
    t.value = text; t.style.position = "fixed"; t.style.opacity = "0";
    document.body.appendChild(t); t.select();
    var ok = false;
    try { ok = document.execCommand("copy"); } catch (e) { ok = false; }
    document.body.removeChild(t);
    done(ok);
  }

  function wireUpdateForm() {
    $("u-author").value = store(KEY_AUTHOR) || "";
    $("update-form").addEventListener("submit", function (e) {
      e.preventDefault();
      var author = $("u-author").value.trim(), text = $("u-text").value.trim();
      if (!author || !text) return;
      var ts = ctIsoNow();
      var list = localUpdates();
      list.push({ id: "u-" + ts.replace(/\D/g, "").slice(0, 14) + "-" + list.length, ts: ts, author: author, source: "Bid Board form", text: text });
      store(KEY_UPDATES, list);
      store(KEY_AUTHOR, author);
      $("u-text").value = "";
      renderUpdates();
    });
    var btn = $("copy-updates");
    btn.addEventListener("click", function () {
      var list = localUpdates();
      if (!list.length) { $("copy-status").textContent = "No unsynced updates."; return; }
      $("copy-status").textContent = "";
      copy(JSON.stringify(list, null, 2), btn);
    });
  }

  // ---------- links ----------
  function renderLinks() {
    var box = $("link-cards");
    box.textContent = "";
    data.links.forEach(function (l) {
      var inner = [el("b", { text: l.label }), el("span", { text: l.blurb }), el("div", { class: "st", text: l.url ? "Open (new window)" : l.status })];
      box.appendChild(l.url
        ? el("a", { class: "link-card", href: l.url, target: "_blank", rel: "noopener noreferrer" }, inner)
        : el("div", { class: "link-card pending", "aria-disabled": "true" }, inner));
    });
  }

  // ---------- boot ----------
  function fail(msg) {
    var b = $("load-error");
    b.hidden = false;
    b.textContent = msg;
    $("refreshed").textContent = "Data not loaded";
  }

  function start() {
    var now = nowCT();
    renderSnapshot(now);
    renderCalendar(now);
    renderTabs();
    renderStageFilter();
    renderBoard();
    renderUpdates();
    renderLinks();
    wireUpdateForm();
    $("search").addEventListener("input", function (e) { state.query = e.target.value; renderBoard(); });
  }

  fetch("data/board-data.json", { cache: "no-store" })
    .then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); })
    .then(function (d) { data = d; start(); })
    .catch(function (e) { fail("Could not load data/board-data.json (" + e.message + ")."); });
})();
