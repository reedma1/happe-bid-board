"""Board edits: validation and the append-only edits log (data/edits.json).

One record = {id, ts, editor, type: interest|add_job|milestone, project_key, fields}
- interest:  fields {interest: Pursue|Potential|Pass}
- add_job:   fields {title, description?, bid_date? (YYYY-MM-DD), link? (http/https), source: Dodge Direct|Construction Wire|Organic}
- milestone: fields {label, date (YYYY-MM-DD)}
To-Do edits (project_key = the to-do id; for todo_add it equals fields.title):
- todo_add:     fields {title, assignee: Mark|Scott|Tim|TBD}
- todo_toggle:  fields {done: true|false}
- todo_comment: fields {text}; author = editor, mapped to Mark/Scott/Tim
"""
import json, re
from datetime import datetime
from pathlib import Path

TYPES = ("interest", "add_job", "milestone", "todo_add", "todo_toggle", "todo_comment")
TODO_TYPES = ("todo_add", "todo_toggle", "todo_comment")
ASSIGNEES = ("Mark", "Scott", "Tim", "Claude", "TBD")
# Sign-in email -> name shown on to-do comments and check-offs.
PEOPLE = {"mark.reed@happecommercial.com": "Mark", "scott.swacker@happecommercial.com": "Scott"}
INTERESTS = ("Pursue", "Potential", "Pass")
SOURCES = ("Dodge Direct", "Construction Wire", "Organic")
LIMITS = {"title": 200, "description": 2000, "label": 120, "project_key": 200, "project": 200, "editor": 200, "text": 1000, "link": 500, "id": 100}
DATE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
ALLOWED = {"interest": {"interest"}, "add_job": {"title", "description", "bid_date", "link", "source"}, "milestone": {"label", "date"},
           "todo_add": {"title", "assignee", "project"}, "todo_toggle": {"done"}, "todo_comment": {"text"}}


def _text(v, name, required=True):
    if v is None or v == "":
        if required:
            raise ValueError(f"{name} is required")
        return None
    if not isinstance(v, str):
        raise ValueError(f"{name} must be text")
    v = v.strip()
    if required and not v:
        raise ValueError(f"{name} is required")
    if len(v) > LIMITS.get(name, 2000):
        raise ValueError(f"{name} is too long (max {LIMITS.get(name, 2000)})")
    return v or None


def _date(v, name, required=True):
    v = _text(v, name, required)
    if v is None:
        return None
    try:
        if not DATE.match(v):
            raise ValueError
        datetime.strptime(v, "%Y-%m-%d")
    except ValueError:
        raise ValueError(f"{name} must be a date like 2026-12-22")
    return v


def validate_fields(kind, fields):
    """Return cleaned fields or raise ValueError."""
    if kind not in TYPES:
        raise ValueError(f"type must be one of {', '.join(TYPES)}")
    if not isinstance(fields, dict):
        raise ValueError("fields must be an object")
    extra = set(fields) - ALLOWED[kind]
    if extra:
        raise ValueError(f"unexpected fields for {kind}: {', '.join(sorted(extra))}")
    if kind == "interest":
        if fields.get("interest") not in INTERESTS:
            raise ValueError(f"interest must be one of {', '.join(INTERESTS)}")
        return {"interest": fields["interest"]}
    if kind == "todo_add":
        if fields.get("assignee") not in ASSIGNEES:
            raise ValueError(f"assignee must be one of {', '.join(ASSIGNEES)}")
        out = {"title": _text(fields.get("title"), "title"), "assignee": fields["assignee"]}
        proj = _text(fields.get("project"), "project", required=False)
        if proj:
            out["project"] = proj
        return out
    if kind == "todo_toggle":
        if not isinstance(fields.get("done"), bool):
            raise ValueError("done must be true or false")
        return {"done": fields["done"]}
    if kind == "todo_comment":
        return {"text": _text(fields.get("text"), "text")}
    if kind == "milestone":
        return {"label": _text(fields.get("label"), "label"), "date": _date(fields.get("date"), "date")}
    out = {"title": _text(fields.get("title"), "title"), "source": fields.get("source")}
    if out["source"] not in SOURCES:
        raise ValueError(f"source must be one of {', '.join(SOURCES)}")
    for k in ("description",):
        v = _text(fields.get(k), k, required=False)
        if v:
            out[k] = v
    v = _date(fields.get("bid_date"), "bid_date", required=False)
    if v:
        out["bid_date"] = v
    link = _text(fields.get("link"), "link", required=False)
    if link:
        if not re.match(r"^https?://[^\s]+$", link):
            raise ValueError("link must start with http:// or https://")
        out["link"] = link
    return out


def validate_record(rec):
    if not isinstance(rec, dict):
        raise ValueError("edit must be an object")
    out = {k: _text(rec.get(k), k) for k in ("id", "editor", "project_key")}
    ts = _text(rec.get("ts"), "ts")
    try:
        datetime.fromisoformat(ts)
    except ValueError:
        raise ValueError("ts must be an ISO timestamp")
    out.update(ts=ts, type=rec.get("type"))
    out["fields"] = validate_fields(rec.get("type"), rec.get("fields"))
    if out["type"] == "add_job" and out["project_key"] != out["fields"]["title"]:
        raise ValueError("add_job project_key must equal fields.title")
    if out["type"] == "todo_add" and out["project_key"] != out["fields"]["title"]:
        raise ValueError("todo_add project_key must equal fields.title")
    if out["type"] in ("todo_comment", "todo_toggle"):
        out["editor"] = person(out["editor"])
    return {k: out[k] for k in ("id", "ts", "editor", "type", "project_key", "fields")}


def person(editor):
    """Map a sign-in email to Mark/Scott/Tim. Unknown editors keep their email."""
    e = editor.strip().lower()
    if e in PEOPLE:
        return PEOPLE[e]
    first = re.split(r"[._+-]", e.split("@")[0])[0]
    return first.capitalize() if first in ("mark", "scott", "tim") and "@" in e else editor


def read_log(path):
    path = Path(path)
    if not path.exists():
        return []
    log = json.loads(path.read_text())
    if not isinstance(log, list):
        raise ValueError("edits.json must be a list")
    return log


def append_edit(path, rec):
    """Append one validated edit. Same id already present -> no change (idempotent).
    Returns 'appended' or 'duplicate'."""
    rec = validate_record(rec)
    log = read_log(path)
    for old in log:
        if old.get("id") == rec["id"]:
            if old == rec:
                return "duplicate"
            raise ValueError(f"id {rec['id']} already exists with different content; edits are append-only")
    log.append(rec)
    Path(path).write_text(json.dumps(log, indent=2, ensure_ascii=False) + "\n")
    return "appended"
