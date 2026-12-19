(function () {
  "use strict";

  var TZ = "America/Chicago";
  var ACTIVE = ["Pursue"];
  var KEY_UPDATES = "bidboard.updates.v1";
  var KEY_AUTHOR = "bidboard.author.v1";
  var KEY_INTEREST = "bidboard.interest.v1";
  var SOURCES = ["Dodge Direct", "Construction Wire", "Organic"];
  var INTEREST_BUCKET = { Pursue: "Pursue", Potential: "Potential Interest", Pass: "Pass" };

  var rawData = null;
  var data = null;
  var remoteEdits = [];
  var state = { tab: "Active", stage: "All", source: "All", query: "", calProject: "__all__", showAllUpdates: false };
  var memory = {}; // fallback if localStorage is blocked (some Teams iframes)

  // ---------- helpers ----------
  function $(id) { return document.getElementById(id); }

  function el(tag, props, children) {
    var n = document.createElement(tag);
    Object.keys(props || {}).forEach(function (k) {
      if (k === "class") n.className = props[k];
      else if (k === "text") n.textContent = props[k];
      else if (k === "checked") n.checked = !!props[k];
      else if (k === "disabled") n.disabled = !!props[k];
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

  function pad2(n) { return (n < 10 ? "0" : "") + n; }

  function addDays(isoDate, days) {
    var d = new Date(Date.UTC(+isoDate.slice(0, 4), +isoDate.slice(5, 7) - 1, +isoDate.slice(8, 10) + days));
    return d.getUTCFullYear() + "-" + pad2(d.getUTCMonth() + 1) + "-" + pad2(d.getUTCDate());
  }

  function naiveMs(s) { // "YYYY-MM-DDTHH:MM" or "YYYY-MM-DD" as a CT wall clock, compared consistently
    var m = s.match(/^(\d+)-(\d+)-(\d+)(?:T(\d+):(\d+))?/);
    return Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0));
  }

  function endOfDayMs(iso) {
    if (!iso) return null;
    return iso.length === 10 ? naiveMs(iso) + 86399000 : naiveMs(iso);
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

  function fmtDueLabel(isoDate) {
    var d = new Date(Date.UTC(+isoDate.slice(0, 4), +isoDate.slice(5, 7) - 1, +isoDate.slice(8, 10)));
    return d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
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

  function activeProjects() {
    return (data && data.projects ? data.projects : []).filter(function (p) { return ACTIVE.indexOf(p.bucket) >= 0; });
  }

  function visibleStages() {
    return (data.stages || []).filter(function (s) { return s !== "Action Required"; });
  }

  // ---------- automatic active bid status (item 6) ----------
  function computeAutoStatus(p, now) {
    var js = p.job_status || {};
    var nowMs = naiveMs(now.naive);
    var ownerDue = js.owner_due || p.due || null;
    var subDue = js.sub_due || null;
    var ownerMs = endOfDayMs(ownerDue);
    var subMs = endOfDayMs(subDue);

    if (ownerMs !== null && nowMs > ownerMs) {
      return { label: "Bid Closed", cls: "closed" };
    }
    if (ownerMs !== null) {
      var daysToOwner = Math.ceil((ownerMs - nowMs) / 86400000);
      if (daysToOwner >= 0 && daysToOwner <= 3) {
        return { label: "Final Bid Due", cls: "final-due" };
      }
    }
    if (subMs !== null && nowMs > subMs && (ownerMs === null || nowMs <= ownerMs)) {
      return { label: "Bid Leveling/Drafting", cls: "" };
    }
    if (subMs !== null) {
      var daysToSub = Math.ceil((subMs - nowMs) / 86400000);
      if (daysToSub >= 0 && daysToSub <= 3) return { label: "R2 Follow-up", cls: "" };
      if (daysToSub >= 0 && daysToSub <= 7) return { label: "R1 Follow-up", cls: "" };
    }
    if (js.rfp_issued && js.bidders_filled !== false) {
      return { label: "Bids: RFPs Issued", cls: "" };
    }
    return { label: "Under Review", cls: "" };
  }

  // ---------- client-side edit overlay (parity with scripts/build_board.py) ----------
  function milestoneKind(label) {
    var l = (label || "").toLowerCase();
    var map = [
      ["walk", ["walk", "pre-bid"]],
      ["questions", ["question", "rfi"]],
      ["subpricing", ["sub pricing"]],
      ["award", ["award"]],
      ["owner", ["to owner", "proposal to owner"]]
    ];
    for (var i = 0; i < map.length; i++) {
      if (map[i][1].some(function (w) { return l.indexOf(w) >= 0; })) return map[i][0];
    }
    return l.trim();
  }

  function applyEdits(base, edits) {
    var copy = JSON.parse(JSON.stringify(base));
    var applied = {};
    (copy.applied_edits || []).forEach(function (id) { applied[id] = true; });
    var pending = (edits || []).filter(function (e) { return !applied[e.id]; })
      .sort(function (a, b) { return a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0; });

    var byName = {};
    copy.projects.forEach(function (p) { byName[p.name] = p; });
    var added = {};
    var interest = {};
    var extraMs = {};

    var todos = (copy.todos || []).map(function (t) { return Object.assign({}, t, { comments: (t.comments || []).slice() }); });
    var todoById = {};
    var todoTitles = {};
    todos.forEach(function (t) { todoById[t.id] = t; todoTitles[t.title.toLowerCase()] = true; });

    pending.forEach(function (e) {
      var key = e.project_key, f = e.fields || {};
      if (e.type === "todo_add") {
        if (todoTitles[f.title.toLowerCase()]) return;
        var t = { id: "t-" + e.id, title: f.title, assignee: f.assignee, project: f.project || "", done: false, created_ts: e.ts, comments: [] };
        todos.push(t); todoById[t.id] = t; todoTitles[f.title.toLowerCase()] = true;
      } else if (e.type === "todo_toggle") {
        if (todoById[key]) todoById[key].done = !!f.done;
      } else if (e.type === "todo_comment") {
        if (todoById[key]) todoById[key].comments.push({ ts: e.ts, author: e.editor, text: f.text });
      } else if (e.type === "add_job") {
        if (byName[key]) return;
        added[key] = Object.assign({}, added[key] || {}, f);
      } else if (byName[key] || added[key]) {
        if (e.type === "interest") interest[key] = f.interest;
        else if (e.type === "milestone") {
          extraMs[key] = extraMs[key] || [];
          extraMs[key].push({ label: f.label, date: f.date, start: null });
        }
      }
    });

    Object.keys(interest).forEach(function (key) {
      var v = interest[key];
      if (byName[key]) { byName[key].bucket = INTEREST_BUCKET[v]; byName[key].pursue = v; }
      else if (added[key]) added[key].interest = v;
    });

    Object.keys(added).forEach(function (key, idx) {
      var f = added[key];
      var bucket = INTEREST_BUCKET[f.interest] || "Potential Interest";
      var dueIso = f.bid_date ? f.bid_date + "T00:00" : null;
      var dueLabel = f.bid_date ? fmtDueLabel(f.bid_date) : "No date";
      var precision = f.bid_date ? "date" : "none";
      var p = {
        id: "e" + (idx + 1), row: null, bucket: bucket, name: key, stage: null, category: null, source: null,
        source_group: f.source, due: dueIso, due_label: dueLabel, due_precision: precision,
        plans: null, gc_access: null, city: null, owner_type: null, pursue: f.interest || null,
        scope: f.description || null, intel: null, last_updated: null, link: f.link || null,
        board_added: true, est_start: null, milestones: []
      };
      copy.projects.push(p);
      byName[key] = p;
    });

    copy.projects = copy.projects.filter(function (p) { return p.bucket === "Pursue" || p.bucket === "Potential Interest"; });

    Object.keys(extraMs).forEach(function (key) {
      var p = byName[key];
      if (!p) return;
      var existing = (p.milestones || []).slice();
      var seen = {};
      existing.forEach(function (m) { seen[milestoneKind(m.label) + "|" + m.date] = true; });
      extraMs[key].forEach(function (m) {
        var k = milestoneKind(m.label) + "|" + m.date;
        if (!seen[k]) { seen[k] = true; existing.push(m); }
      });
      existing.sort(function (a, b) {
        return (a.date + "|" + (a.start || "")).localeCompare(b.date + "|" + (b.start || ""));
      });
      p.milestones = existing;
    });

    // Browser-only interest marks when edit API is off
    if (!edit.enabled) {
      var localInt = store(KEY_INTEREST) || {};
      copy.projects.forEach(function (p) {
        if (localInt[p.name] && INTEREST_BUCKET[localInt[p.name]]) {
          p.bucket = INTEREST_BUCKET[localInt[p.name]];
        }
      });
      copy.projects = copy.projects.filter(function (p) { return p.bucket === "Pursue" || p.bucket === "Potential Interest"; });
    }

    copy.todos = todos;
    return copy;
  }

  // ---------- snapshot ----------
  function renderSnapshot(now) {
    var active = activeProjects();
    var count = function (b) { return data.projects.filter(function (p) { return p.bucket === b; }).length; };
    var upcoming = active.filter(function (p) { return p.due && dueEndMs(p) >= naiveMs(now.naive); })
      .sort(function (a, b) { return dueEndMs(a) - dueEndMs(b); });
    var overdue = active.filter(function (p) { return p.due && dueEndMs(p) < naiveMs(now.naive); });
    var cards = [
      stat("Active bids", active.length, "Active pursuits", ""),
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
    bars.appendChild(el("span", { class: "muted", text: "Active bids by status:" }));
    var counts = {};
    active.forEach(function (p) {
      var st = computeAutoStatus(p, now).label;
      counts[st] = (counts[st] || 0) + 1;
    });
    Object.keys(counts).forEach(function (s) {
      var pill = el("span", { class: "pill", text: s });
      pill.appendChild(el("b", { text: String(counts[s]) }));
      bars.appendChild(pill);
    });

    var src = data.source;
    $("refreshed").textContent = "Refreshed " + fmtStamp(data.generated_at) + " | workbook last updated " + (src.workbook_last_updated || "unknown") + " | " + data.projects.length + " projects";
  }

  function stat(label, value, sub, cls, small) {
    return el("div", { class: "stat " + cls }, [
      el("div", { class: "l", text: label }),
      el("div", { class: "n" + (small ? " small" : ""), text: String(value) }),
      el("div", { class: "s", text: sub })
    ]);
  }

  // ---------- calendar & 2-week look-ahead (items 2 & 12) ----------
  function populateProjectFilter(sel, currentVal) {
    if (!sel) return;
    sel.textContent = "";
    sel.appendChild(el("option", { value: "__all__", text: "All projects" }));
    activeProjects().forEach(function (p) {
      sel.appendChild(el("option", { value: p.name, text: p.name }));
    });
    sel.appendChild(el("option", { value: "", text: "(Unknown / Unassigned)" }));
    sel.value = currentVal;
  }

  function calendarMatchesProject(item, filterVal) {
    if (filterVal === "__all__") return true;
    var pn = item.project_name || "";
    if (filterVal === "") return pn === "";
    if (pn === filterVal) return true;
    // Fallback name match for older board-data.json without project_name
    var short = filterVal.split(",")[0].toLowerCase();
    var title = (item.title || "").toLowerCase();
    return title.indexOf(short) >= 0 || (filterVal.indexOf("Quiznos") >= 0 && title.indexOf("quiznos") >= 0) || (filterVal.indexOf("Arcadia") >= 0 && title.indexOf("arcadia") >= 0);
  }

  function renderCalendar(now) {
    populateProjectFilter($("cal-project-filter"), state.calProject);
    populateProjectFilter($("month-project-filter"), state.calProject);
    var list = $("calendar-list");
    list.textContent = "";
    var cutoff = addDays(now.date, 14);
    var items = data.calendar.filter(function (i) {
      return i.date >= now.date && i.date <= cutoff && calendarMatchesProject(i, state.calProject);
    });
    if (!items.length) { list.appendChild(el("li", { text: "Nothing on the 2-week look-ahead." })); return; }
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

  // ---------- tasks / to-do (items 8, 9, 10) ----------
  function populateTodoProjectSelect() {
    var sel = $("todo-project-select");
    if (!sel) return;
    var prev = sel.value;
    sel.textContent = "";
    sel.appendChild(el("option", { value: "", text: "(No project)" }));
    activeProjects().forEach(function (p) {
      sel.appendChild(el("option", { value: p.name, text: p.name }));
    });
    sel.value = prev;
  }

  function renderTodos() {
    populateTodoProjectSelect();
    var ul = $("todo-list");
    if (!ul) return;
    ul.textContent = "";
    var todos = data.todos || [];
    if (!todos.length) {
      ul.appendChild(el("li", { class: "muted", text: "No tasks yet." }));
      return;
    }
    todos.forEach(function (t) {
      var cb = el("input", { class: "todo-check", type: "checkbox", checked: !!t.done, disabled: !edit.enabled, "aria-label": "Mark done: " + t.title });
      var status = el("span", { class: "edit-status", role: "status" });
      if (edit.enabled) {
        cb.addEventListener("change", function () {
          postEdit("todo_toggle", t.id, { done: cb.checked }, status).then(function (ok) {
            if (!ok) cb.checked = !cb.checked;
          });
        });
      }
      var head = el("div", { class: "todo-head" }, [
        cb,
        el("span", { class: "todo-title", text: t.title }),
        el("span", { class: "assignee", text: t.assignee || "TBD" }),
        t.project ? el("span", { class: "todo-project", text: t.project }) : null,
        status
      ]);

      var commentsUl = el("ul", { class: "todo-comments" });
      (t.comments || []).forEach(function (c) {
        commentsUl.appendChild(el("li", {}, [
          el("b", { text: c.author + ": " }),
          document.createTextNode(c.text + " "),
          el("span", { class: "muted", text: "(" + fmtStamp(c.ts) + ")" })
        ]));
      });

      var commentForm = null;
      if (edit.enabled) {
        var cInput = el("input", { type: "text", maxlength: "1000", placeholder: "Add a comment (Enter to post)...", "aria-label": "Comment on " + t.title });
        var cStatus = el("span", { class: "edit-status", role: "status" });
        commentForm = el("form", { class: "todo-comment-form", novalidate: "" }, [
          cInput,
          el("button", { class: "btn", type: "submit", text: "Post" }),
          cStatus
        ]);
        // Item 10: Enter key submits comment
        cInput.addEventListener("keydown", function (e) {
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            if (commentForm.requestSubmit) commentForm.requestSubmit();
            else commentForm.dispatchEvent(new Event("submit", { cancelable: true }));
          }
        });
        commentForm.addEventListener("submit", function (e) {
          e.preventDefault();
          var txt = cInput.value.trim();
          if (!txt) { cStatus.className = "edit-status err"; cStatus.textContent = "Enter a comment."; return; }
          postEdit("todo_comment", t.id, { text: txt }, cStatus).then(function (ok) { if (ok) cInput.value = ""; });
        });
      }

      ul.appendChild(el("li", { class: "todo" + (t.done ? " done" : ""), "data-id": t.id }, [
        head,
        (t.comments && t.comments.length) ? commentsUl : null,
        commentForm
      ]));
    });
  }

  function wireTodoAdd() {
    var btn = $("todo-add-btn"), form = $("todo-add-form");
    if (!btn || !form) return;
    var status = form.querySelector(".edit-status");
    btn.addEventListener("click", function () {
      form.hidden = !form.hidden;
      btn.setAttribute("aria-expanded", String(!form.hidden));
    });
    form.addEventListener("submit", function (e) {
      e.preventDefault();
      var title = form.elements.title.value.trim();
      var assignee = form.elements.assignee.value;
      var project = form.elements.project.value;
      if (!title) { status.className = "edit-status err"; status.textContent = "Enter a task."; return; }
      var fields = { title: title, assignee: assignee };
      if (project) fields.project = project;
      postEdit("todo_add", title, fields, status).then(function (ok) { if (ok) form.reset(); });
    });
  }

  // ---------- board (items 3, 4, 5, 6, 7, 11) ----------
  function renderTabs() {
    var box = $("bucket-tabs");
    box.textContent = "";
    // Item 3: Keep "Active", remove redundant "Pursue" tab
    var names = ["Active", "Potential Interest", "All"];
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
    // Item 5: "Action Required" removed
    ["All"].concat(visibleStages(), ["Not set"]).forEach(function (s) {
      var b = el("button", { class: "chip", type: "button", "aria-pressed": String(state.stage === s), text: s === "All" ? "All stages" : s });
      b.addEventListener("click", function () { state.stage = s; renderStageFilter(); renderBoard(); });
      box.appendChild(b);
    });
  }

  function sortKey(p) {
    return p.due ? naiveMs(p.due) : Number.MAX_SAFE_INTEGER - 1e6 + (p.row || 0);
  }

  function renderBoard() {
    var now = nowCT();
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
    rows.forEach(function (p) { box.appendChild(card(p, now)); });
  }

  function card(p, now) {
    // Item 7: Project card title opens internal project dashboard page
    var dashUrl = "project.html?id=" + encodeURIComponent(p.id);
    var title = el("h3", {}, [el("a", { href: dashUrl, text: p.name })]);

    // Item 11: Source label links to source site when p.link is present
    var srcLabel = p.source_group || "Unknown";
    var srcTag = p.link
      ? el("a", { class: "src-tag", href: p.link, target: "_blank", rel: "noopener noreferrer", text: srcLabel, title: "Open on " + srcLabel })
      : el("span", { class: "src-tag", text: srcLabel });

    var due = el("div", { class: "due" }, [document.createTextNode("Due: " + p.due_label)]);
    if (p.est_start) due.appendChild(el("span", { class: "est-start", text: p.est_start }));
    var f = p.due && ACTIVE.indexOf(p.bucket) >= 0 ? flag(countdown(p, now)) : null;
    if (f) due.appendChild(f);

    // Item 6: Automatic bid status on Active cards, no manual status input
    var autoStatus = null;
    if (ACTIVE.indexOf(p.bucket) >= 0) {
      var st = computeAutoStatus(p, now);
      autoStatus = el("div", { class: "auto-status" + (st.cls ? " " + st.cls : ""), text: st.label });
    }

    // Item 4: Additional milestones as a collapsible drop-down
    var ms = null;
    if (p.milestones && p.milestones.length) {
      var ul = el("ul");
      p.milestones.forEach(function (m) {
        var t = new Date(Date.UTC(+m.date.slice(0, 4), +m.date.slice(5, 7) - 1, +m.date.slice(8, 10)));
        var when = t.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" }) + (m.start ? ", " + fmtClock(m.start) : "");
        ul.appendChild(el("li", {}, [el("span", { text: m.label }), el("span", { class: "ms-date", text: when })]));
      });
      ms = el("details", { class: "milestones" }, [
        el("summary", { class: "ms-title", text: "Additional milestones (" + p.milestones.length + ")" }),
        ul
      ]);
    }

    var editInterest = interestToggle(p);
    var editMs = edit.enabled ? milestoneForm(p) : null;

    var detail = el("dl");
    [["Category", p.category], ["Owner type", p.owner_type], ["Source", p.source], ["Plans", p.plans], ["GC access", p.gc_access], ["Row updated", p.last_updated], ["Workbook row", p.row]]
      .forEach(function (kv) { if (kv[1]) { detail.appendChild(el("dt", { text: kv[0] })); detail.appendChild(el("dd", { text: String(kv[1]) })); } });
    var more = el("details", {}, [el("summary", { text: "Details" }), detail]);
    if (p.scope) more.appendChild(el("p", { text: p.scope }));
    if (p.intel) more.appendChild(el("p", { text: "Latest: " + p.intel }));

    var cls = "proj" + (ACTIVE.indexOf(p.bucket) < 0 ? " cold" : "");
    return el("article", { class: cls }, [
      title,
      el("div", { class: "meta" }, [
        srcTag,
        document.createTextNode([p.bucket === "Pursue" ? "Active" : p.bucket, p.city].filter(Boolean).join(" | "))
      ]),
      autoStatus,
      due, ms, editMs, editInterest, more
    ]);
  }

  // ---------- board edits (Cloudflare Access + D1) ----------
  var edit = { enabled: false };
  var SAVED = "Saved";

  function probeEditApi() {
    return fetch("api/health", { cache: "no-store" })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) { return !!(j && j.ok === true); })
      .catch(function () { return false; });
  }

  function fetchEdits() {
    return fetch("api/edits", { cache: "no-store" })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) { remoteEdits = (j && j.ok && Array.isArray(j.edits)) ? j.edits : []; })
      .catch(function () { /* keep last known */ });
  }

  function postEdit(type, projectKey, fields, status) {
    status.className = "edit-status";
    status.textContent = "Saving...";
    return fetch("api/edit", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ type: type, project_key: projectKey, fields: fields }) })
      .then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (j) {
          if (r.ok && j.ok) {
            status.classList.add("ok");
            status.textContent = SAVED;
            return fetchEdits().then(function () { refreshView(); return true; });
          }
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
      var label = v === "Pursue" ? "Active" : v;
      var b = el("button", { class: "chip", type: "button", "aria-pressed": String(v === current), text: label });
      b.addEventListener("click", function () {
        if (v === current) return;
        if (edit.enabled) {
          postEdit("interest", p.name, { interest: v }, status);
        } else {
          var m = store(KEY_INTEREST) || {};
          m[p.name] = v;
          store(KEY_INTEREST, m);
          refreshView();
        }
      });
      box.appendChild(b);
    });
    if (!edit.enabled) box.appendChild(el("span", { class: "local-note", text: "(this device only)" }));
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

  // ---------- updates (append-only; last 3 days on main page, all on updates.html) ----------
  function localUpdates() { return store(KEY_UPDATES) || []; }

  function renderUpdates() {
    var shared = data.updates.map(function (u) { return Object.assign({ unsynced: false }, u); });
    var local = localUpdates().map(function (u) { return Object.assign({ unsynced: true }, u); });
    var all = shared.concat(local).sort(function (a, b) { return new Date(b.ts) - new Date(a.ts); });
    var cutoff = addDays(nowCT().date, -3);
    var recent = all.filter(function (u) { return (u.ts || "").slice(0, 10) >= cutoff; });
    var shown = state.showAllUpdates ? all : (recent.length ? recent : all.slice(0, 3));

    var toggle = $("updates-toggle");
    if (toggle) {
      toggle.hidden = all.length <= shown.length && !state.showAllUpdates;
      toggle.textContent = state.showAllUpdates ? "Show last 3 days" : "Show all (" + all.length + ")";
    }

    var ul = $("update-list");
    ul.textContent = "";
    shown.forEach(function (u) {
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
    var form = $("update-form");
    // Item 10: Enter key submits field update (Shift+Enter for newline)
    $("u-text").addEventListener("keydown", function (e) {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        if (form.requestSubmit) form.requestSubmit();
        else form.dispatchEvent(new Event("submit", { cancelable: true }));
      }
    });
    form.addEventListener("submit", function (e) {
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
    var toggle = $("updates-toggle");
    if (toggle) {
      toggle.addEventListener("click", function () {
        state.showAllUpdates = !state.showAllUpdates;
        renderUpdates();
      });
    }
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
    var inlineCal = $("open-month-inline");
    if (inlineCal) inlineCal.addEventListener("click", function () { openPanel("dlg-month", openMonth); });

    Array.prototype.forEach.call(document.querySelectorAll("dialog"), function (dlg) {
      dlg.addEventListener("click", function (e) { if (e.target === dlg) dlg.close(); });
      dlg.querySelector("[data-close-dialog]").addEventListener("click", function () { dlg.close(); });
    });
    $("month-prev").addEventListener("click", function () { shiftMonth(-1); });
    $("month-next").addEventListener("click", function () { shiftMonth(1); });
    $("month-today").addEventListener("click", function () { openMonth(true); });

    var onProjFilter = function (e) {
      state.calProject = e.target.value;
      renderCalendar(nowCT());
      if ($("dlg-month").open) renderMonth();
    };
    if ($("cal-project-filter")) $("cal-project-filter").addEventListener("change", onProjFilter);
    if ($("month-project-filter")) $("month-project-filter").addEventListener("change", onProjFilter);
  }

  // ---------- monthly calendar ----------
  var month = { y: 0, m: 0, sel: null };

  function isoDay(y, m, d) { return y + "-" + pad2(m + 1) + "-" + pad2(d); }
  function itemsOn(iso) {
    return data.calendar.filter(function (i) { return i.date === iso && calendarMatchesProject(i, state.calProject); });
  }

  function openMonth(forceToday) {
    var now = nowCT(), cur = now.date.slice(0, 7);
    var has = function (ym) { return data.calendar.some(function (i) { return i.date.slice(0, 7) === ym && calendarMatchesProject(i, state.calProject); }); };
    var ym = cur;
    if (!forceToday && !has(cur) && data.calendar.length) {
      var next = data.calendar.filter(function (i) { return i.date >= now.date && calendarMatchesProject(i, state.calProject); })[0];
      if (next) ym = next.date.slice(0, 7);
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

  function refreshView() {
    data = applyEdits(rawData, remoteEdits);
    var now = nowCT();
    renderSnapshot(now);
    renderCalendar(now);
    renderTodos();
    renderTabs();
    renderStageFilter();
    renderSourceFilter();
    renderBoard();
    renderUpdates();
    renderLinks();
  }

  function start() {
    probeEditApi().then(function (ok) {
      edit.enabled = ok;
      if (ok) {
        $("edit-tools").hidden = false;
        if ($("todo-tools")) $("todo-tools").hidden = false;
        if ($("todo-note")) $("todo-note").hidden = true;
        wireAddJob();
        wireTodoAdd();
        return fetchEdits();
      }
    }).then(function () {
      refreshView();
      wireUpdateForm();
      wireMenu();
      $("search").addEventListener("input", function (e) { state.query = e.target.value; renderBoard(); });
    });
  }

  fetch("data/board-data.json", { cache: "no-store" })
    .then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); })
    .then(function (d) { rawData = d; start(); })
    .catch(function (e) { fail("Could not load data/board-data.json (" + e.message + ")."); });
})();
