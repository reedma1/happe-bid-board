#!/usr/bin/env python3
"""Check the page's client-side edit overlay (app.js applyEdits) gives the same projects and to-dos as the build.
Runs the build in a scratch copy with sample edits, then loads the page with a mocked API returning those edits."""
import functools, http.server, json, shutil, socket, subprocess, sys, tempfile, threading
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
EDITS = [
    {"id": "p1", "ts": "2026-12-16T01:00:00.000Z", "editor": "Mark", "type": "interest", "project_key": "Arcadia Building Level 3 Tenant Improvement", "fields": {"interest": "Potential"}},
    {"id": "p2", "ts": "2026-12-16T01:01:00.000Z", "editor": "Scott", "type": "interest", "project_key": "Saydel HS Softball Press Box, Restrooms and Concessions", "fields": {"interest": "Pass"}},
    {"id": "p3", "ts": "2026-12-16T01:02:00.000Z", "editor": "Mark", "type": "add_job", "project_key": "Parity Job", "fields": {"title": "Parity Job", "source": "Organic", "bid_date": "2027-02-10", "description": "Parity description"}},
    {"id": "p4", "ts": "2026-12-16T01:03:00.000Z", "editor": "Tim", "type": "milestone", "project_key": "Parity Job", "fields": {"label": "Site visit", "date": "2027-01-20"}},
    {"id": "p5", "ts": "2026-12-16T01:04:00.000Z", "editor": "Scott", "type": "milestone", "project_key": "Arcadia Building Level 3 Tenant Improvement", "fields": {"label": "Sub pricing due", "date": "2026-12-20"}},
    {"id": "p6", "ts": "2026-12-16T01:05:00.000Z", "editor": "Scott", "type": "milestone", "project_key": "Vista Drive Quiznos TI", "fields": {"label": "RFI follow-up", "date": "2026-12-21"}},
    {"id": "p7", "ts": "2026-12-16T01:06:00.000Z", "editor": "Mark", "type": "todo_add", "project_key": "Parity task", "fields": {"title": "Parity task", "assignee": "TBD"}},
    {"id": "p8", "ts": "2026-12-16T01:07:00.000Z", "editor": "Tim", "type": "todo_toggle", "project_key": "t-2026-12-15-03", "fields": {"done": True}},
    {"id": "p9", "ts": "2026-12-16T01:08:00.000Z", "editor": "Scott", "type": "todo_comment", "project_key": "t-p7", "fields": {"text": "Parity comment"}},
    {"id": "p10", "ts": "2026-12-16T01:09:00.000Z", "editor": "Mark", "type": "interest", "project_key": "Vista Drive Quiznos TI", "fields": {"interest": "Potential"}},
    {"id": "p11", "ts": "2026-12-16T01:10:00.000Z", "editor": "Mark", "type": "interest", "project_key": "Vista Drive Quiznos TI", "fields": {"interest": "Pursue"}},
]


def serve(directory):
    s = socket.socket(); s.bind(("127.0.0.1", 0)); port = s.getsockname()[1]; s.close()
    class Quiet(http.server.SimpleHTTPRequestHandler):
        def log_message(self, *a): pass
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", port), functools.partial(Quiet, directory=str(directory)))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv, port


def page_state(directory, edits):
    srv, port = serve(directory)
    try:
        with sync_playwright() as p:
            b = p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox"])
            pg = b.new_page()
            errors = []
            pg.on("pageerror", lambda e: errors.append(str(e)))
            pg.route("**/api/health", lambda r: r.fulfill(status=200, content_type="application/json", body='{"ok":true,"edit":true,"storage":"ready"}'))
            pg.route("**/api/edits", lambda r: r.fulfill(status=200, content_type="application/json", body=json.dumps({"ok": True, "edits": edits})))
            pg.goto(f"http://127.0.0.1:{port}/index.html"); pg.wait_for_selector(".proj")
            pg.wait_for_timeout(300)
            pg.click("#bucket-tabs >> text=All")
            cards = {}
            for c in pg.locator("#cards .proj").all():
                name = c.locator("h3").text_content().strip()
                cards[name] = {
                    "interest": c.locator(".interest .chip[aria-pressed='true']").text_content(),
                    "meta": c.locator(".meta").text_content(),
                    "due": c.locator(".due").text_content(),
                    "milestones": [li.text_content() for li in c.locator(".milestones li").all()],
                }
            todos = []
            for t in pg.locator("#todos .todo").all():
                todos.append({"id": t.get_attribute("data-id"), "title": t.locator(".todo-title").text_content(),
                              "assignee": t.locator(".assignee").text_content(), "done": "done" in (t.get_attribute("class") or "").split(),
                              "comments": [li.text_content() for li in t.locator(".todo-comments li").all()]})
            b.close()
    finally:
        srv.shutdown(); srv.server_close()
    assert not errors, errors
    return cards, sorted(todos, key=lambda t: t["id"])


def build_state(directory):
    d = json.loads((Path(directory) / "data" / "board-data.json").read_text())
    return d


def main():
    tmp = Path(tempfile.mkdtemp(prefix="bb-parity-"))
    for f in ("index.html", "app.js", "styles.css"):
        shutil.copy(ROOT / f, tmp / f)
    shutil.copytree(ROOT / "assets", tmp / "assets")
    for dd in ("data", "source", "scripts"):
        shutil.copytree(ROOT / dd, tmp / dd)
    (tmp / "data" / "edits.json").unlink(missing_ok=True)
    base = tmp / "base"; base.mkdir(); (base / "data").mkdir()
    subprocess.run([sys.executable, "scripts/build_board.py"], cwd=tmp, check=True, capture_output=True)
    shutil.copy(tmp / "data" / "board-data.json", base / "data" / "board-data.json")
    for f in ("index.html", "app.js", "styles.css"):
        shutil.copy(ROOT / f, base / f)
    shutil.copytree(ROOT / "assets", base / "assets")

    for i, e in enumerate(EDITS):
        f = tmp / f"e{i}.json"; f.write_text(json.dumps(e))
        out = subprocess.run([sys.executable, "scripts/apply_edit.py", str(f)], cwd=tmp, capture_output=True, text=True)
        assert out.stdout.strip() == "appended", out
    subprocess.run([sys.executable, "scripts/build_board.py"], cwd=tmp, check=True, capture_output=True)
    built = build_state(tmp)

    cards, todos = page_state(base, EDITS)
    want_names = sorted(p["name"] for p in built["projects"])
    assert sorted(cards) == want_names, f"project sets differ: page-only {set(cards) - set(want_names)}, build-only {set(want_names) - set(cards)}"
    for p in built["projects"]:
        c = cards[p["name"]]
        want_interest = "Pursue" if p["bucket"] == "Pursue" else "Potential"
        assert c["interest"] == want_interest, f"{p['name']}: interest page {c['interest']} vs build {p['bucket']}"
        assert p["due_label"] in c["due"], f"{p['name']}: due page {c['due']!r} vs build {p['due_label']!r}"
        assert len(c["milestones"]) == len(p.get("milestones") or []), f"{p['name']}: milestones page {c['milestones']} vs build {p.get('milestones')}"
        for shown, m in zip(c["milestones"], p.get("milestones") or []):
            assert shown.startswith(m["label"]), f"{p['name']}: milestone {shown!r} vs {m}"
    pj = [p for p in built["projects"] if p["name"] == "Parity Job"][0]
    assert pj["due_label"] in cards["Parity Job"]["due"] and pj["source_group"] == "Organic"
    bt = sorted(built["todos"], key=lambda t: t["id"])
    assert [t["id"] for t in todos] == [t["id"] for t in bt], (todos, bt)
    for a, b in zip(todos, bt):
        assert (a["title"], a["assignee"], a["done"]) == (b["title"], b["assignee"], b["done"]), (a, b)
        assert len(a["comments"]) == len(b["comments"]) and all(x["text"] in y for x, y in zip(b["comments"], a["comments"])), (a, b)
        assert all(x["author"] in y for x, y in zip(b["comments"], a["comments"]))
    print(f"overlay parity ok: {len(cards)} projects and {len(todos)} to-dos match the build")

    # after the routine folds the same edits into the build, the page must not apply them twice
    folded = tmp / "folded"; folded.mkdir(); (folded / "data").mkdir()
    for f in ("index.html", "app.js", "styles.css"):
        shutil.copy(ROOT / f, folded / f)
    shutil.copytree(ROOT / "assets", folded / "assets")
    shutil.copy(tmp / "data" / "board-data.json", folded / "data" / "board-data.json")
    assert sorted(built["applied_edits"]) == sorted(e["id"] for e in EDITS)
    cards2, todos2 = page_state(folded, EDITS)
    assert cards2 == cards and todos2 == todos, "folded edits were applied twice"
    print("no double-apply: page over folded build + same D1 rows matches")
    shutil.rmtree(tmp)


if __name__ == "__main__":
    main()
