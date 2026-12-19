#!/usr/bin/env python3
"""Build data/board-data.json from the pipeline workbook + data/*.json.

Run: python3 scripts/build_board.py
- Reads only whitelisted workbook columns. Dollar columns are never read.
- updates.json is append-only: every past entry is hashed in data/updates.lock.json;
  the build fails if a past entry was edited or removed.
"""
import hashlib, json, re, sys, warnings
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

import openpyxl

sys.path.insert(0, str(Path(__file__).resolve().parent))
from edits import TODO_TYPES, read_log, validate_record

warnings.filterwarnings("ignore")
ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
CST = ZoneInfo("America/Chicago")

SHEET = "Pipeline"
# header text -> output key. "Est. value ($)", Contact and Other team are intentionally absent.
COLUMNS = {
    "Project (link)": "name", "Stage": "stage", "Category": "category", "Source": "source",
    "Bid due": "due", "Plans": "plans", "GC access": "gc_access", "City": "city",
    "Owner type": "owner_type", "Pursue?": "pursue", "Scope / description": "scope",
    "Latest intel": "intel", "Last updated": "last_updated",
}
BUCKETS = ["Pursue", "Potential Interest"]  # visible on the board
HIDDEN = ["Pass", "Closed-Lost"]  # parsed for the audit count only, never written to board-data.json
STAGES = ["Pipeline", "Already Started"]
SOURCE_GROUPS = ["Dodge Direct", "Construction Wire", "Organic"]  # anything else is "Unknown"
# Project Scout 12/14: CW month values are estimated construction START months. These two are confirmed by workbook intel.
CONFIRMED_START = {"Saydel HS Softball Press Box, Restrooms and Concessions", "Martensdale-St Marys CSD Fieldhouse, Martensdale"}
DATE_NOTES = {"Junior High School Addition and Renovation (Southeast Polk), Pleasant Hill":
              "(Unestablished) - sub prequal to CM at risk 12/9 12:00 PM, past"}


def source_group(p):
    """Lead source shown as the card tag / filter chip.
    Workbook Source column: Dodge -> Dodge Direct; ConstructionWire* -> Construction Wire.
    Blank source on a Pursue row = direct invite from the GC/owner (Quiznos, Arcadia) -> Organic.
    Everything else -> Unknown."""
    if p.get("source_group"):  # set by a board "add job" edit
        return p["source_group"]
    s = (p["source"] or "").strip()
    if s in ("Dodge", "Dodge Direct"):
        return "Dodge Direct"
    if s == "Organic":
        return "Organic"
    if s.lower().replace(" ", "").startswith("constructionwire"):
        return "Construction Wire"
    if not s and p.get("wb_bucket", p["bucket"]) == "Pursue":  # workbook section, before any board interest edit
        return "Organic"
    return "Unknown"


def project_keys(name):
    """Name forms a calendar title may use: the full name, without a trailing ', City',
    and the Arcadia 'Tenant Buildout' spelling used in calendar.json."""
    keys = {name, name.split(",")[0].strip(), name.replace("Tenant Improvement", "Tenant Buildout")}
    for word in ("Quiznos", "Arcadia"):  # short names used in calendar titles, e.g. "Quiznos West Des Moines pre-bid"
        if word in name:
            keys.add(word)
    return {k.lower() for k in keys if len(k) >= 6}


def milestone_kind(label):
    l = label.lower()
    for kind, words in (("walk", ("walk", "pre-bid")), ("questions", ("question", "rfi")), ("subpricing", ("sub pricing",)),
                        ("award", ("award",)), ("owner", ("to owner", "proposal to owner"))):
        if any(w in l for w in words):
            return kind
    return l.strip()


def milestones_for(p, calendar, extra):
    """Seeded milestones (data/milestones.json) + board milestone edits + calendar items whose title names the project.
    The bid-due item itself is excluded. Deduped on (kind, date), so e.g. 'Questions due' and 'RFI deadline' on the same day count once."""
    out, seen = [], set()
    def add(label, date, start=None):
        key = (milestone_kind(label), date)
        if key not in seen:
            seen.add(key)
            out.append({"label": label.strip(), "date": date, "start": start})
    for m in list(extra):
        add(m["label"], m["date"], m.get("start"))
    keys = project_keys(p["name"])
    for c in calendar:
        if c["kind"] == "bid-due" or not any(k in c["title"].lower() for k in keys):
            continue
        label = c["title"].split(": ", 1)[0] if ": " in c["title"] else c["title"]
        add(label, c["date"], c.get("start"))
    return sorted(out, key=lambda m: (m["date"], m["start"] or ""))
MONEY = re.compile(r"\$|\bvalue\b|\b\d+(\.\d+)?\s?[MK]\b|midpoint|bond", re.I)


def load(name):
    return json.loads((DATA / name).read_text())


def clean_text(s):
    """Drop any sentence that mentions money or value."""
    if not s:
        return None
    keep = [p for p in re.split(r"(?<=[.!?])\s+", str(s).strip()) if not MONEY.search(p)]
    out = " ".join(keep).strip()
    return out or None


def due_info(v, bucket):
    """-> (iso or None, label, precision). Month-only guess: 1st of month 00:00 outside Pursue."""
    if isinstance(v, datetime):
        if v.day == 1 and v.hour == 0 and bucket != "Pursue":
            return None, "TBD", "month"
        iso = v.strftime("%Y-%m-%dT%H:%M")
        has_time = (v.hour, v.minute) != (0, 0)
        label = v.strftime("%a %b %-d, %Y") + (v.strftime(" %-I:%M %p") if has_time else "")
        return iso, label, "datetime" if has_time else "date"
    if v:
        return None, str(v), "text"
    return None, "No date", "none"


def parse_workbook(path):
    ws = openpyxl.load_workbook(path)[SHEET]
    projects, bucket, cols, seen = [], None, None, []
    for r in range(1, ws.max_row + 1):
        a = ws.cell(r, 1).value
        filled = [c for c in range(1, ws.max_column + 1) if ws.cell(r, c).value is not None]
        if not filled or r == 1:
            continue
        if filled == [1]:
            if a in BUCKETS + HIDDEN:
                bucket = a
            continue
        if a == "Project (link)":
            cols = {i: COLUMNS[ws.cell(r, i).value] for i in range(1, ws.max_column + 1) if ws.cell(r, i).value in COLUMNS}
            continue
        if bucket is None or cols is None:
            sys.exit(f"row {r}: project row before any section/header")
        p = {k: ws.cell(r, i).value for i, k in cols.items()}
        link = ws.cell(r, 1).hyperlink
        due_iso, due_label, precision = due_info(p["due"], bucket)
        est_start = None
        if precision == "month":
            month = p["due"].strftime("%b %Y")
            est_start = f"Est. start {month}" if p["name"].strip() in CONFIRMED_START else f"Est. start {month} (unconfirmed)"
        if p["name"].strip() in DATE_NOTES:
            due_label = DATE_NOTES[p["name"].strip()]
        lu = p["last_updated"]
        projects.append({
            "id": f"r{r}", "row": r, "bucket": bucket, "name": p["name"].strip(),
            "stage": p["stage"], "category": p["category"], "source": p["source"],
            "due": due_iso, "due_label": due_label, "due_precision": precision,
            "plans": p["plans"], "gc_access": p["gc_access"], "city": p["city"],
            "owner_type": p["owner_type"], "pursue": p["pursue"],
            "scope": clean_text(p["scope"]), "intel": clean_text(p["intel"]),
            "last_updated": lu.strftime("%Y-%m-%d") if isinstance(lu, datetime) else None,
            "link": link.target if link and link.target else None,
            "est_start": est_start,
        })
    return projects


def check_updates(updates):
    lock_path = DATA / "updates.lock.json"
    lock = json.loads(lock_path.read_text()) if lock_path.exists() else {}
    ids = [u["id"] for u in updates]
    if len(ids) != len(set(ids)):
        sys.exit("updates.json: duplicate id")
    for uid in lock:
        if uid not in ids:
            sys.exit(f"updates.json: past update {uid} was removed (append-only)")
    for u in updates:
        h = hashlib.sha256(json.dumps(u, sort_keys=True).encode()).hexdigest()
        if lock.setdefault(u["id"], h) != h:
            sys.exit(f"updates.json: past update {u['id']} was edited (append-only)")
    lock_path.write_text(json.dumps(lock, indent=2) + "\n")


INTEREST_BUCKET = {"Pursue": "Pursue", "Potential": "Potential Interest", "Pass": "Pass"}


def apply_edits(parsed, log):
    """Overlay board edits on the workbook rows. Board edits win: latest record per field.
    Returns (all projects incl. hidden, milestones added by edits {project name: [...]}, notes)."""
    for p in parsed:
        p["wb_bucket"] = p["bucket"]
    log = [validate_record(r) for r in log]
    log.sort(key=lambda r: r["ts"])  # stable: file order breaks ties
    by_name = {p["name"]: p for p in parsed}
    added, milestones, notes = {}, {}, []
    interest = {}
    for e in log:
        key, f = e["project_key"], e["fields"]
        if e["type"] in TODO_TYPES:
            continue  # handled by apply_todo_edits
        if e["type"] == "add_job":
            if key in by_name:
                notes.append(f"add_job {key}: already in workbook, skipped")
                continue
            added[key] = dict(added.get(key, {}), **f)
        elif key not in by_name and key not in added:
            notes.append(f"{e['type']} {key}: project not found, skipped")
        elif e["type"] == "interest":
            interest[key] = f["interest"]
        else:
            milestones.setdefault(key, []).append({"label": f["label"], "date": f["date"]})
    for key, i in interest.items():
        if key in by_name:
            by_name[key]["bucket"] = INTEREST_BUCKET[i]
            by_name[key]["pursue"] = i
        else:
            added[key]["interest"] = i
    out = list(parsed)
    for n, (key, f) in enumerate(added.items(), 1):
        bucket = INTEREST_BUCKET.get(f.get("interest"), "Potential Interest")
        due_iso, due_label, precision = due_info(datetime.strptime(f["bid_date"], "%Y-%m-%d") if f.get("bid_date") else None, bucket)
        out.append({
            "id": f"e{n}", "row": None, "bucket": bucket, "name": key, "stage": None, "category": None, "source": None,
            "source_group": f["source"], "due": due_iso, "due_label": due_label, "due_precision": precision,
            "plans": None, "gc_access": None, "city": None, "owner_type": None, "pursue": f.get("interest"),
            "scope": clean_text(f.get("description")), "intel": None, "last_updated": None, "link": f.get("link"),
            "board_added": True, "est_start": None,
        })
    return out, milestones, notes


def apply_todo_edits(todos, log):
    """Overlay to-do edits on data/todos.json. Comments are append-only; the latest toggle wins."""
    todos = [dict(t, comments=list(t.get("comments", []))) for t in todos]
    by_id = {t["id"]: t for t in todos}
    titles = {t["title"].lower() for t in todos}
    notes = []
    for e in sorted((validate_record(r) for r in log), key=lambda r: r["ts"]):
        key, f = e["project_key"], e["fields"]
        if e["type"] == "todo_add":
            if f["title"].lower() in titles:
                notes.append(f"todo_add {f['title']}: already on the list, skipped")
                continue
            t = {"id": "t-" + e["id"], "title": f["title"], "assignee": f["assignee"], "project": f.get("project") or "",
                 "done": False, "created_ts": e["ts"], "comments": []}
            todos.append(t); by_id[t["id"]] = t; titles.add(f["title"].lower())
        elif e["type"] in ("todo_toggle", "todo_comment"):
            t = by_id.get(key)
            if not t:
                notes.append(f"{e['type']} {key}: to-do not found, skipped")
            elif e["type"] == "todo_toggle":
                t["done"] = f["done"]
            else:
                t["comments"].append({"ts": e["ts"], "author": e["editor"], "text": f["text"]})
    return todos, notes


def match_project_name(title, active_projects):
    low = (title or "").lower()
    for p in active_projects:
        if any(k in low for k in project_keys(p["name"])):
            return p["name"]
    return ""


def build_calendar(seed, projects):
    active = [p for p in projects if p["bucket"] == "Pursue"]
    items = [dict(i, kind="event", project_name=i.get("project_name") or match_project_name(i.get("title"), active)) for i in seed]
    for p in projects:
        if p["bucket"] == "Pursue" and p["due"]:
            d, _, t = p["due"].partition("T")
            items.append({"date": d, "start": None if t == "00:00" else t, "end": None,
                          "title": f"Bid due: {p['name']}", "detail": f"{p['bucket']} - {p['city'] or ''}".strip(" -"),
                          "source": "Pipeline workbook", "kind": "bid-due", "project_id": p["id"], "project_name": p["name"]})
    return sorted(items, key=lambda i: (i["date"], i["start"] or ""))


def main():
    src = ROOT / "source" / "Central-Iowa-Project-Pipeline.xlsx"
    parsed = parse_workbook(src)
    projects = [p for p in parsed if p["bucket"] in BUCKETS]
    hidden = {b: sum(p["bucket"] == b for p in parsed) for b in HIDDEN}
    parsed, edit_milestones, notes = apply_edits(parsed, read_log(DATA / "edits.json"))
    for n in notes:
        print("edit skipped:", n)
    projects = [p for p in parsed if p["bucket"] in BUCKETS]
    hidden = {b: sum(p["bucket"] == b for p in parsed) for b in HIDDEN}
    todos, todo_notes = apply_todo_edits(load("todos.json") if (DATA / "todos.json").exists() else [], read_log(DATA / "edits.json"))
    for n in todo_notes:
        print("edit skipped:", n)
    seed = load("milestones.json")["projects"] if (DATA / "milestones.json").exists() else {}
    job_status_path = ROOT / "source-data" / "job-status.json"
    if not job_status_path.exists():
        job_status_path = DATA / "job-status.json"
    job_status = json.loads(job_status_path.read_text()) if job_status_path.exists() else {}
    calendar = build_calendar(load("calendar.json"), projects)
    for p in projects:
        p["source_group"] = source_group(p)
        p["milestones"] = milestones_for(p, calendar, seed.get(p["name"], []) + edit_milestones.get(p["name"], []))
        if p["name"] in job_status:
            p["job_status"] = job_status[p["name"]]
    updates = load("updates.json")
    check_updates(updates)
    out = {
        "generated_at": datetime.now(CST).isoformat(timespec="seconds"),
        "source": {"file": src.name, "sheet": SHEET, "rows_parsed": len(parsed), "rows_visible": len(projects), "hidden_counts": hidden,
                   "workbook_last_updated": max((p["last_updated"] for p in projects if p["last_updated"]), default=None)},
        "buckets": BUCKETS, "stages": STAGES,
        "projects": projects,
        "calendar": calendar,
        "updates": updates,
        "todos": todos,
        "applied_edits": [r["id"] for r in read_log(DATA / "edits.json")],  # already folded in; the page skips these from /api/edits
        "links": load("links.json"),
    }
    text = json.dumps(out, indent=2, ensure_ascii=False)
    if "$" in text:
        sys.exit("refusing to write: a dollar sign leaked into board-data.json")
    (DATA / "board-data.json").write_text(text + "\n")
    counts = {b: sum(p["bucket"] == b for p in projects) for b in BUCKETS}
    groups = {g: sum(p["source_group"] == g for p in projects) for g in SOURCE_GROUPS + ["Unknown"]}
    print(f"sources: {groups}; projects with milestones: {sum(bool(p['milestones']) for p in projects)}")
    print(f"ok: {len(projects)} projects {counts}; {len(out['calendar'])} calendar items; {len(updates)} updates; {len(todos)} to-dos")
    log = DATA / "edits.json"
    if log.exists() and read_log(log):  # mirror board edits into the workbook copy (backup kept) + board-synced export
        import subprocess
        r = subprocess.run([sys.executable, str(Path(__file__).with_name("sync_workbook.py")), "--src", str(src),
                            "--edits", str(log), "--update-src"], capture_output=True, text=True)
        print(r.stdout.strip())
        if r.returncode:
            sys.exit("workbook sync failed: " + r.stderr.strip())


if __name__ == "__main__":
    main()
