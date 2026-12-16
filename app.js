(function () {
  "use strict";

  var TZ = "America/Chicago";
  var ACTIVE = ["Pursue"];
  var KEY_UPDATES = "bidboard.updates.v1";
  var KEY_AUTHOR = "bidboard.author.v1";
  var KEY_STAGES = "bidboard.stagemarks.v1";
  var KEY_PKG = "bidboard.pkgmarks.v1";
  var QUOTE_STATES = ["Received", "Declined"];

  var data = null;
  var pkgData = { jobs: [] };
  var state = { tab: "Active", stage: "All", source: "All", query: "" };
  var SOURCES = ["Dodge Direct", "Construction Wire", "Organic"];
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
      stat("Active bids", active.length, "Pursue", ""),
      stat("Potential interest", count("Potential Interest"), "Leads to watch", ""),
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
    $("refreshed").textContent = "Refreshed " + fmtStamp(data.generated_at) + " | workbook last updated " + (src.workbook_last_updated || "unknown") + " | " + src.rows_visible + " projects";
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

  function renderSourceFilter() {
    var box = $("source-filter");
    box.textContent = "";
    var groups = SOURCES.concat(data.projects.some(function (p) { return p.source_group === "Unknown"; }) ? ["Unknown"] : []);
    ["All"].concat(groups).forEach(function (s) {
      var b = el("button", { class: "chip", type: "button", "aria-pressed": String(state.source === s), text: s === "All" ? "All sources" : s });
      b.addEventListener("click", function () { state.source = s; renderSourceFilter(); renderBoard(); });
      box.appendChild(b);
    });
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
      if (state.source !== "All" && p.source_group !== state.source) return false;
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
    if (p.est_start) due.appendChild(el("span", { class: "est-start", text: p.est_start }));
    var f = p.due && ACTIVE.indexOf(p.bucket) >= 0 ? flag(countdown(p, now)) : null;
    if (f) due.appendChild(f);

    var ms = null;
    if (p.milestones && p.milestones.length) {
      ms = el("div", { class: "milestones" }, [el("div", { class: "ms-title", text: "Additional milestones" })]);
      var ul = el("ul");
      p.milestones.forEach(function (m) {
        var t = new Date(Date.UTC(+m.date.slice(0, 4), +m.date.slice(5, 7) - 1, +m.date.slice(8, 10)));
        var when = t.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" }) + (m.start ? ", " + fmtClock(m.start) : "");
        ul.appendChild(el("li", {}, [el("span", { text: m.label }), el("span", { class: "ms-date", text: when })]));
      });
      ms.appendChild(ul);
    }

    var editInterest = edit.enabled ? interestToggle(p) : null;
    var editMs = edit.enabled ? milestoneForm(p) : null;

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

    var cls = "proj" + (ACTIVE.indexOf(p.bucket) < 0 ? " cold" : "");
    return el("article", { class: cls }, [
      title,
      el("div", { class: "meta" }, [
        el("span", { class: "src-tag", text: p.source_group || "Unknown" }),
        document.createTextNode([p.bucket, p.city].filter(Boolean).join(" | "))
      ]),
      due, ms, editMs, editInterest, chips, more
    ]);
  }

  // ---------- board edits (only when /api/edit is available, i.e. the Cloudflare site behind Access) ----------
  var edit = { enabled: false };
  var SAVED = "Saved \u2014 board updates in ~2\u20133 min";

  function probeEditApi() {
    return fetch("api/health", { cache: "no-store" })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) { return !!(j && j.ok === true); })
      .catch(function () { return false; });
  }

  function postEdit(type, projectKey, fields, status) {
    status.className = "edit-status";
    status.textContent = "Saving...";
    return fetch("api/edit", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ type: type, project_key: projectKey, fields: fields }) })
      .then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (j) {
          if (r.ok && j.ok) { status.classList.add("ok"); status.textContent = SAVED; return true; }
          throw new Error(j.error || "HTTP " + r.status);
        });
      })
      .catch(function (e) { status.classList.add("err"); status.textContent = "Not saved: " + e.message; return false; });
  }

  function interestToggle(p) {
    var current = p.bucket === "Pursue" ? "Pursue" : "Potential";
    var box = el("div", { class: "interest", role: "group", "aria-label": "Interest for " + p.name }, [el("span", { class: "edit-label", text: "Interest:" })]);
    var status = el("span", { class: "edit-status", role: "status" });
    ["Pursue", "Potential", "Pass"].forEach(function (v) {
      var b = el("button", { class: "chip", type: "button", "aria-pressed": String(v === current), text: v });
      b.addEventListener("click", function () { if (v !== current) postEdit("interest", p.name, { interest: v }, status); });
      box.appendChild(b);
    });
    box.appendChild(status);
    return box;
  }

  function milestoneForm(p) {
    var status = el("span", { class: "edit-status", role: "status" });
    var label = el("input", { type: "text", maxlength: "120", placeholder: "Milestone label", "aria-label": "Milestone label for " + p.name });
    var date = el("input", { type: "date", "aria-label": "Milestone date for " + p.name });
    var form = el("form", { class: "ms-form", novalidate: "" }, [label, date, el("button", { class: "btn", type: "submit", text: "Add milestone" }), status]);
    form.addEventListener("submit", function (e) {
      e.preventDefault();
      if (!label.value.trim() || !date.value) { status.className = "edit-status err"; status.textContent = "Enter a label and a date."; return; }
      postEdit("milestone", p.name, { label: label.value.trim(), date: date.value }, status).then(function (ok) { if (ok) { label.value = ""; date.value = ""; } });
    });
    return el("details", { class: "ms-add" }, [el("summary", { text: "Add milestone" }), form]);
  }

  function wireAddJob() {
    var btn = $("add-job-btn"), form = $("add-job-form"), status = form.querySelector(".edit-status");
    btn.addEventListener("click", function () {
      form.hidden = !form.hidden;
      btn.setAttribute("aria-expanded", String(!form.hidden));
    });
    form.addEventListener("submit", function (e) {
      e.preventDefault();
      var v = function (n) { return form.elements[n].value.trim(); };
      var fields = { title: v("title"), source: v("source") };
      ["description", "bid_date", "link"].forEach(function (n) { if (v(n)) fields[n] = v(n); });
      var err = !fields.title ? "Enter a project title." : !fields.source ? "Pick a source." :
        fields.link && !/^https?:\/\/\S+$/.test(fields.link) ? "Web link must start with http:// or https://." : "";
      if (err) { status.className = "edit-status err"; status.textContent = err; return; }
      postEdit("add_job", fields.title, fields, status).then(function (ok) { if (ok) form.reset(); });
    });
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

  // ---------- bid packages ----------
  // Shared data comes from data/bid-packages.json. Subs added here and quote marks live in this browser
  // (same model as stage marks) until copied and folded into the shared file.
  function fmtDay(s) {
    var t = new Date(Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10)));
    var d = t.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
    return s.length > 10 ? d + " " + fmtClock(s.slice(11, 16)) : d;
  }

  function dateFlag(s, now) {
    return s ? flag(countdown({ due: s, due_precision: s.length > 10 ? "time" : "date" }, now)) : null;
  }

  function pkgKey(job, bp) { return job.project_id + "|" + bp.id; }

  function pkgMarks() { return store(KEY_PKG) || {}; }

  function editMarks(key, fn) {
    var all = pkgMarks();
    var m = all[key] || { added: [], quotes: {} };
    fn(m);
    if (!m.added.length && !Object.keys(m.quotes).length) delete all[key]; else all[key] = m;
    store(KEY_PKG, all);
    renderPackages();
  }

  function subsFor(job, bp, marks) {
    var m = marks[pkgKey(job, bp)] || { added: [], quotes: {} };
    var shared = (bp.subs || []).map(function (s) { return Object.assign({ local: false }, s); });
    var local = m.added.map(function (s) { return Object.assign({ local: true }, s); });
    return shared.concat(local).map(function (s) {
      var lq = m.quotes[s.name];
      return Object.assign({}, s, { quoteShown: lq || s.quote || null, quoteLocal: !!lq });
    });
  }

  function renderPackages() {
    var now = nowCT();
    var marks = pkgMarks();
    var box = $("pkg-jobs");
    box.textContent = "";
    var active = {};
    data.projects.forEach(function (p) { if (ACTIVE.indexOf(p.bucket) >= 0) active[p.id] = p; });
    var jobs = pkgData.jobs.filter(function (j) { return active[j.project_id]; });
    if (!jobs.length) { box.appendChild(el("div", { class: "empty", text: "No bid packages tracked for active bids yet." })); }
    jobs.forEach(function (job) { box.appendChild(pkgJob(job, active[job.project_id], now, marks)); });
    renderPkgLocal(marks);
  }

  function pkgJob(job, proj, now, marks) {
    var pk = job.packages || [];
    var invited = 0, quoted = 0;
    var rows = pk.map(function (bp) {
      var subs = subsFor(job, bp, marks);
      var got = subs.filter(function (s) { return s.quoteShown === "Received"; }).length;
      invited += subs.length; quoted += got;
      return pkgRow(job, bp, subs, got);
    });

    var dates = el("div", { class: "pkg-dates" });
    [["Sub pricing due", job.pricing_due], ["RFI cutoff", job.rfi_due], ["Bid due", job.bid_due]].forEach(function (kv) {
      var d = el("span", { class: "pkg-date" }, [el("span", { class: "l", text: kv[0] }), el("b", { text: kv[1] ? fmtDay(kv[1]) : "TBD" })]);
      var f = dateFlag(kv[1], now);
      if (f) d.appendChild(f);
      dates.appendChild(d);
    });

    var head = el("div", { class: "pkg-head" }, [
      el("h3", { text: job.name || proj.name }),
      el("span", { class: "pkg-status", text: job.status || "Not set" })
    ]);
    var meta = el("div", { class: "meta", text: [job.gc, job.docs].filter(Boolean).join(" | ") });
    var tally = el("div", { class: "pkg-tally", text: pk.length + " package" + (pk.length === 1 ? "" : "s") + " | " + invited + " sub" + (invited === 1 ? "" : "s") + " invited | " + quoted + " quote" + (quoted === 1 ? "" : "s") + " received" });

    var kids = [head, meta, dates, tally];
    if (job.notes) kids.push(el("p", { class: "pkg-notes", text: job.notes }));
    if (pk.length) {
      kids.push(el("div", { class: "pkg-table" }, [
        el("div", { class: "pkg-tr pkg-th" }, ["Package", "Trade", "Status", "Subs", "Quotes"].map(function (h) { return el("span", { text: h }); }))
      ].concat(rows)));
    } else {
      kids.push(el("div", { class: "empty", text: "No packages entered yet." }));
    }
    return el("article", { class: "pkg-job" }, kids);
  }

  function pkgRow(job, bp, subs, got) {
    var summary = el("summary", { class: "pkg-tr" }, [
      el("b", { text: bp.id }),
      el("span", { class: bp.trade ? "" : "todo", text: bp.trade || "Trade not recorded" }),
      el("span", { text: bp.status + (bp.issued ? " " + fmtDay(bp.issued) : "") }),
      el("span", { text: String(subs.length) }),
      el("span", { class: subs.length && got === subs.length ? "ok" : "", text: got + " / " + subs.length })
    ]);
    var body = el("div", { class: "pkg-body" });
    if (bp.scope) body.appendChild(el("p", { text: "Scope: " + bp.scope }));
    if (bp.notes) body.appendChild(el("p", { text: bp.notes }));
    var list = el("ul", { class: "pkg-subs" });
    if (!subs.length) list.appendChild(el("li", { class: "muted", text: "No subs recorded for this package." }));
    subs.forEach(function (s) {
      var li = el("li", { class: s.local ? "local" : "" }, [
        el("span", { class: "who", text: s.name + (s.invited ? " (invited " + fmtDay(s.invited) + ")" : "") + (s.local ? " *" : "") })
      ]);
      QUOTE_STATES.forEach(function (q) {
        var b = el("button", { class: "stage" + (s.quoteShown === q ? (s.quoteLocal ? " local" : " src") : ""), type: "button", "aria-pressed": String(s.quoteShown === q), text: q });
        b.addEventListener("click", function () {
          editMarks(pkgKey(job, bp), function (m) { if (m.quotes[s.name] === q) delete m.quotes[s.name]; else m.quotes[s.name] = q; });
        });
        li.appendChild(b);
      });
      if (s.local) {
        var rm = el("button", { class: "x-btn small", type: "button", "aria-label": "Remove " + s.name, text: "×" });
        rm.addEventListener("click", function () {
          editMarks(pkgKey(job, bp), function (m) {
            m.added = m.added.filter(function (a) { return a.name !== s.name; });
            delete m.quotes[s.name];
          });
        });
        li.appendChild(rm);
      }
      list.appendChild(li);
    });
    body.appendChild(list);

    var input = el("input", { type: "text", maxlength: "80", placeholder: "Sub company name", "aria-label": "Add sub to " + bp.id });
    var add = el("form", { class: "pkg-add" }, [input, el("button", { class: "btn", type: "submit", text: "Add invited sub" })]);
    add.addEventListener("submit", function (e) {
      e.preventDefault();
      var name = input.value.trim();
      if (!name || subs.some(function (s) { return s.name.toLowerCase() === name.toLowerCase(); })) return;
      var key = pkgKey(job, bp);
      editMarks(key, function (m) { m.added.push({ name: name, invited: nowCT().date }); });
      openPkg = key;
    });
    body.appendChild(add);

    var det = el("details", { class: "pkg-pkg", "data-key": pkgKey(job, bp) }, [summary, body]);
    if (openPkg === pkgKey(job, bp)) det.open = true;
    det.addEventListener("toggle", function () { if (det.open) openPkg = pkgKey(job, bp); });
    return det;
  }

  var openPkg = null;

  function renderPkgLocal(marks) {
    var box = $("pkg-local");
    var n = Object.keys(marks).length;
    box.textContent = "";
    box.hidden = !n;
    if (!n) return;
    box.appendChild(document.createTextNode(n + " package" + (n === 1 ? "" : "s") + " with subs or quote marks saved in this browser only. "));
    var b = el("button", { class: "btn", type: "button", text: "Copy as JSON" });
    b.addEventListener("click", function () { copy(JSON.stringify(marks, null, 2), b); });
    box.appendChild(b);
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
      $("form-status").textContent = "Saved in this browser. It now shows in Field updates.";
      renderUpdates();
    });
    var btn = $("copy-updates");
    btn.addEventListener("click", function () {
      var list = localUpdates();
      if (!list.length) { $("form-status").textContent = "No unsynced updates."; return; }
      $("form-status").textContent = "";
      copy(JSON.stringify(list, null, 2), btn);
    });
  }

  // ---------- menu drawer + panels ----------
  function wireMenu() {
    var btn = $("menu-btn"), drawer = $("drawer"), backdrop = $("backdrop");
    function setDrawer(open) {
      drawer.classList.toggle("open", open);
      drawer.setAttribute("aria-hidden", String(!open));
      backdrop.hidden = !open;
      btn.setAttribute("aria-expanded", String(open));
      btn.setAttribute("aria-label", open ? "Close menu" : "Open menu");
      if (open) drawer.querySelector("[data-close-drawer]").focus(); else btn.focus();
    }
    function isOpen() { return drawer.classList.contains("open"); }
    btn.addEventListener("click", function () { setDrawer(!isOpen()); });
    backdrop.addEventListener("click", function () { setDrawer(false); });
    drawer.querySelector("[data-close-drawer]").addEventListener("click", function () { setDrawer(false); });
    document.addEventListener("keydown", function (e) { if (e.key === "Escape" && isOpen()) setDrawer(false); });

    function openPanel(id, before) {
      setDrawer(false);
      if (before) before();
      $(id).showModal();
    }
    $("open-update").addEventListener("click", function () { openPanel("dlg-update"); });
    $("open-month").addEventListener("click", function () { openPanel("dlg-month", openMonth); });
    Array.prototype.forEach.call(document.querySelectorAll("dialog"), function (dlg) {
      dlg.addEventListener("click", function (e) { if (e.target === dlg) dlg.close(); }); // click on dim area
      dlg.querySelector("[data-close-dialog]").addEventListener("click", function () { dlg.close(); });
    });
    $("month-prev").addEventListener("click", function () { shiftMonth(-1); });
    $("month-next").addEventListener("click", function () { shiftMonth(1); });
    $("month-today").addEventListener("click", function () { openMonth(true); });
  }

  // ---------- monthly calendar ----------
  var month = { y: 0, m: 0, sel: null }; // m is 0-11

  function pad2(n) { return (n < 10 ? "0" : "") + n; }
  function isoDay(y, m, d) { return y + "-" + pad2(m + 1) + "-" + pad2(d); }
  function itemsOn(iso) { return data.calendar.filter(function (i) { return i.date === iso; }); }

  // Open on the current month if it has items, else the next month with items, else the last one.
  function openMonth(forceToday) {
    var now = nowCT(), cur = now.date.slice(0, 7);
    var has = function (ym) { return data.calendar.some(function (i) { return i.date.slice(0, 7) === ym; }); };
    var ym = cur;
    if (!forceToday && !has(cur) && data.calendar.length) {
      var next = data.calendar.filter(function (i) { return i.date >= now.date; })[0];
      ym = (next || data.calendar[data.calendar.length - 1]).date.slice(0, 7);
    }
    month.y = +ym.slice(0, 4); month.m = +ym.slice(5, 7) - 1;
    month.sel = ym === cur ? now.date : null;
    renderMonth();
  }

  function shiftMonth(delta) {
    var d = new Date(Date.UTC(month.y, month.m + delta, 1));
    month.y = d.getUTCFullYear(); month.m = d.getUTCMonth(); month.sel = null;
    renderMonth();
  }

  function renderMonth() {
    var today = nowCT().date;
    $("month-title").textContent = new Date(Date.UTC(month.y, month.m, 1)).toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
    var grid = $("month-grid");
    grid.textContent = "";
    ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].forEach(function (d) { grid.appendChild(el("div", { class: "dow", role: "columnheader", text: d })); });
    var lead = new Date(Date.UTC(month.y, month.m, 1)).getUTCDay();
    var days = new Date(Date.UTC(month.y, month.m + 1, 0)).getUTCDate();
    for (var i = 0; i < lead; i++) grid.appendChild(el("div", { class: "day blank", "aria-hidden": "true" }));
    for (var d = 1; d <= days; d++) {
      var iso = isoDay(month.y, month.m, d), n = itemsOn(iso).length;
      var cls = "day" + (n ? " has-events" : "") + (iso === today ? " today" : "") + (iso === month.sel ? " selected" : "");
      var b = el("button", { class: cls, type: "button", "data-date": iso, "aria-pressed": String(iso === month.sel), "aria-label": iso + (n ? ", " + n + (n === 1 ? " item" : " items") : ", no items") },
        [el("span", { class: "num", text: String(d) }), n ? el("span", { class: "dot", text: String(n) }) : null]);
      b.addEventListener("click", function (e) { month.sel = e.currentTarget.getAttribute("data-date"); renderMonth(); });
      grid.appendChild(b);
    }
    renderMonthDetail();
  }

  function renderMonthDetail() {
    var box = $("month-detail");
    box.textContent = "";
    if (!month.sel) { box.appendChild(el("p", { class: "muted", text: "Tap a date to see its tasks and events." })); return; }
    var t = new Date(Date.UTC(+month.sel.slice(0, 4), +month.sel.slice(5, 7) - 1, +month.sel.slice(8, 10)));
    box.appendChild(el("h3", { text: t.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric", timeZone: "UTC" }) }));
    var items = itemsOn(month.sel);
    if (!items.length) { box.appendChild(el("p", { class: "muted", text: "No scheduled items on this date." })); return; }
    var ul = el("ul", { class: "day-items" });
    items.forEach(function (i) {
      var when = i.start ? fmtClock(i.start) + (i.end ? " - " + fmtClock(i.end) : "") : "All day";
      var title = el("b", { text: i.title });
      title.appendChild(el("span", { class: "kind " + i.kind, text: i.kind === "bid-due" ? "bid due" : "event" }));
      ul.appendChild(el("li", {}, [title, el("div", { class: "muted", text: when }), i.detail ? el("div", { text: i.detail }) : null, i.source ? el("div", { class: "muted", text: "Source: " + i.source }) : null]));
    });
    box.appendChild(ul);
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
    probeEditApi().then(function (ok) {
      edit.enabled = ok;
      if (ok) { $("edit-tools").hidden = false; wireAddJob(); }
      startRender();
    });
  }

  function startRender() {
    var now = nowCT();
    renderSnapshot(now);
    renderCalendar(now);
    renderTabs();
    renderStageFilter();
    renderSourceFilter();
    renderBoard();
    renderPackages();
    renderUpdates();
    renderLinks();
    wireUpdateForm();
    wireMenu();
    $("search").addEventListener("input", function (e) { state.query = e.target.value; renderBoard(); });
  }

  fetch("data/board-data.json", { cache: "no-store" })
    .then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); })
    .then(function (d) {
      data = d;
      // Package file is optional: the board still loads if it is missing.
      return fetch("data/bid-packages.json", { cache: "no-store" })
        .then(function (r) { return r.ok ? r.json() : { jobs: [] }; })
        .catch(function () { return { jobs: [] }; })
        .then(function (p) { pkgData = p; start(); });
    })
    .catch(function (e) { fail("Could not load data/board-data.json (" + e.message + ")."); });
})();
