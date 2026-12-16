#!/usr/bin/env python3
"""Edit-mode checks with a mocked edit API (Playwright route interception). Nothing is written to real data.
Also runs a scratch build with sample edits in /tmp to prove the edits overlay."""
import functools, http.server, json, shutil, socket, subprocess, sys, tempfile, threading
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
MONTHS = {"Jan": 1}


def serve(directory):
    s = socket.socket(); s.bind(("127.0.0.1", 0)); port = s.getsockname()[1]; s.close()
    class Quiet(http.server.SimpleHTTPRequestHandler):
        def log_message(self, *a): pass
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", port), functools.partial(Quiet, directory=str(directory)))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv, port


def ui_checks():
    srv, port = serve(ROOT)
    base = f"http://127.0.0.1:{port}/index.html"
    errors = []
    try:
        with sync_playwright() as p:
            b = p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox"])
            # 1. no API (like GitHub Pages): controls must not render
            pg = b.new_page(viewport={"width": 1100, "height": 900})
            pg.on("pageerror", lambda e: errors.append(str(e)))
            pg.goto(base); pg.wait_for_selector(".proj")
            assert pg.locator("#edit-tools").is_hidden() and pg.locator(".ms-add").count() == 0, "shared edit controls rendered without API"
            pg.click("#bucket-tabs >> text=All")
            assert pg.locator("#cards .proj .interest").count() == pg.locator("#cards .proj").count(), "browser-only interest toggle missing without API"
            assert pg.locator("#cards .proj .interest .local-note").count() == pg.locator("#cards .proj").count(), "local note missing"
            assert pg.locator("#todo-tools").is_hidden() and pg.locator("#todos .todo-comment-form").count() == 0, "to-do controls rendered without API"
            assert pg.locator("#todos .todo-check:enabled").count() == 0 and pg.locator("#todos .todo-check").count() == 5, "to-do checkboxes not disabled without API"
            assert pg.locator("#todo-note").is_visible()
            print("no API: edit controls and to-do controls hidden/disabled, read-only note shown, ok")
            pg.close()

            # 2. mocked API
            posts = []
            state = {"fail": False}
            pg = b.new_page(viewport={"width": 1100, "height": 900})
            pg.on("pageerror", lambda e: errors.append(str(e)))
            pg.route("**/api/health", lambda route: route.fulfill(status=200, content_type="application/json", body='{"ok":true,"edit":true,"storage":"ready"}'))
            stored = []  # mock of the D1 edits table (insert-only)
            editors = {"interest": "Mark", "milestone": "Scott", "add_job": "Mark", "todo_comment": "Scott", "todo_toggle": "Tim", "todo_add": "Mark"}
            def on_edit(route):
                body = json.loads(route.request.post_data)
                posts.append(body)
                if state["fail"]:
                    route.fulfill(status=502, content_type="application/json", body='{"ok":false,"error":"Could not save the change"}')
                    return
                rec = {"id": f"m{len(stored) + 1}", "ts": f"2026-12-16T0{len(stored)}:00:00.000Z", "editor": editors[body["type"]],
                       "type": body["type"], "project_key": body["project_key"], "fields": body["fields"]}
                stored.append(rec)
                route.fulfill(status=200, content_type="application/json", body=json.dumps({"ok": True, "edit": rec}))
            pg.route("**/api/edit", on_edit)
            pg.route("**/api/edits", lambda route: route.fulfill(status=200, content_type="application/json", body=json.dumps({"ok": True, "edits": stored})))
            pg.goto(base); pg.wait_for_selector(".proj")
            pg.click("#bucket-tabs >> text=All")
            n = pg.locator("#cards .proj").count()
            assert not pg.locator("#edit-tools").is_hidden(), "add-job tools not shown with API"
            assert pg.locator("#cards .proj .interest").count() == n, "interest toggle missing on some cards"
            assert pg.locator(".interest .local-note").count() == 0, "local note shown while API is enabled"
            assert pg.locator("#cards .proj .ms-add").count() == n, "milestone entry missing on some cards"
            print(f"mocked API: add-job button shown, interest + milestone controls on all {n} cards")

            quiz = pg.locator("#cards .proj", has_text="Vista Drive Quiznos TI")
            pressed = quiz.locator(".interest .chip[aria-pressed='true']").inner_text()
            assert pressed == "Pursue", pressed
            quiz.locator(".interest .chip", has_text="Potential").click()
            pg.wait_for_function("[...document.querySelectorAll('#cards .proj')].some(c => c.textContent.includes('Vista Drive Quiznos TI') && c.querySelector('.meta').textContent.includes('Potential Interest'))")
            assert posts[-1] == {"type": "interest", "project_key": "Vista Drive Quiznos TI", "fields": {"interest": "Potential"}}, posts[-1]
            quiz = pg.locator("#cards .proj", has_text="Vista Drive Quiznos TI")
            assert quiz.locator(".interest .chip[aria-pressed='true']").inner_text() == "Potential"
            print("interest Potential posted and shown right away:", posts[-1])

            state["fail"] = True
            quiz.locator(".interest .chip", has_text="Pursue").click()
            pg.wait_for_selector("#cards .proj .interest .edit-status.err")
            print("failed POST shows error:", quiz.locator(".interest .edit-status.err").inner_text())
            assert quiz.locator(".interest .chip[aria-pressed='true']").inner_text() == "Potential", "failed save changed the card"
            state["fail"] = False

            # milestone entry
            arc = pg.locator("#cards .proj", has_text="Arcadia Building Level 3")
            arc.locator(".ms-add summary").click()
            arc.locator(".ms-form button[type=submit]").click()
            assert "Enter a label and a date" in arc.locator(".ms-form .edit-status").inner_text(), "milestone validation"
            arc.locator(".ms-form input[type=text]").fill("Sub pricing due")
            arc.locator(".ms-form input[type=date]").fill("2026-12-20")
            arc.locator(".ms-form button[type=submit]").click()
            pg.wait_for_function("[...document.querySelectorAll('#cards .proj')].some(c => c.textContent.includes('Arcadia Building Level 3') && (c.querySelector('.milestones') || {}).textContent?.includes('Sub pricing due'))")
            assert posts[-1] == {"type": "milestone", "project_key": "Arcadia Building Level 3 Tenant Improvement", "fields": {"label": "Sub pricing due", "date": "2026-12-20"}}, posts[-1]
            print("milestone posted:", posts[-1])

            # add job form validation + submit
            pg.click("#add-job-btn")
            pg.click("#add-job-form button[type=submit]")
            assert pg.inner_text("#add-job-form .edit-status") == "Enter a project title."
            pg.fill("#add-job-form input[name=title]", "Mock Job")
            pg.click("#add-job-form button[type=submit]")
            assert pg.inner_text("#add-job-form .edit-status") == "Pick a source."
            pg.select_option("#add-job-form select[name=source]", "Organic")
            pg.fill("#add-job-form input[name=bid_date]", "2027-02-10")
            pg.fill("#add-job-form textarea[name=description]", "Mock description")
            before = len(posts)
            pg.click("#add-job-form button[type=submit]")
            pg.wait_for_function("[...document.querySelectorAll('#cards .proj h3')].some(h => h.textContent.includes('Mock Job'))")
            assert len(posts) == before + 1
            assert posts[-1] == {"type": "add_job", "project_key": "Mock Job", "fields": {"title": "Mock Job", "source": "Organic", "description": "Mock description", "bid_date": "2027-02-10"}}, posts[-1]
            print("add job posted:", posts[-1])
            # to-do controls with mocked API
            assert pg.locator("#todo-tools").is_visible() and pg.locator("#todo-note").is_hidden(), "to-do tools not shown with API"
            assert pg.locator("#todos .todo-comment-form").count() == 5 and pg.locator("#todos .todo-check:enabled").count() == 5
            first = pg.locator("#todo-list .todo").first
            first.locator(".todo-comment-form button[type=submit]").click()
            assert first.locator(".todo-comment-form .edit-status").inner_text() == "Write a comment first."
            first.locator(".todo-comment-form textarea").fill("Scott looked at the scopes.")
            first.locator(".todo-comment-form button[type=submit]").click()
            pg.wait_for_function("[...document.querySelectorAll('#todos .todo')].some(t => t.textContent.includes('Scott looked at the scopes.'))")
            assert posts[-1] == {"type": "todo_comment", "project_key": "t-2026-12-15-01", "fields": {"text": "Scott looked at the scopes."}}, posts[-1]
            print("todo_comment posted:", posts[-1])
            first.locator(".todo-check").check()
            pg.wait_for_function("document.querySelector('#todo-done-list .todo') !== null")
            assert posts[-1] == {"type": "todo_toggle", "project_key": "t-2026-12-15-01", "fields": {"done": True}}, posts[-1]
            print("todo_toggle posted:", posts[-1])
            pg.click("#add-todo-btn")
            pg.click("#add-todo-form button[type=submit]")
            assert pg.inner_text("#add-todo-form .edit-status") == "Enter a task."
            pg.fill("#add-todo-form input[name=title]", "Mock task")
            pg.click("#add-todo-form button[type=submit]")
            assert pg.inner_text("#add-todo-form .edit-status") == "Pick who it's assigned to."
            pg.select_option("#add-todo-form select[name=assignee]", "Tim")
            pg.click("#add-todo-form button[type=submit]")
            pg.wait_for_function("[...document.querySelectorAll('#todos .todo .todo-title')].some(h => h.textContent === 'Mock task')")
            assert posts[-1] == {"type": "todo_add", "project_key": "Mock task", "fields": {"title": "Mock task", "assignee": "Tim"}}, posts[-1]
            print("todo_add posted:", posts[-1])
            # overlay after to-do edits: comment shown with author, toggled task moved to Done, new task listed
            review = pg.locator("#todos .todo", has_text="Review Arcadia bid packages")
            pg.wait_for_function("document.querySelector('#todo-done-list .todo') !== null")
            done_titles = pg.locator("#todo-done-list .todo .todo-title").all_text_contents()
            assert done_titles == ["Review Arcadia bid packages"], done_titles
            assert "Scott looked at the scopes." in review.text_content() and "Scott" in review.locator(".todo-comments").text_content()
            assert pg.locator("#todo-list .todo .todo-title", has_text="Mock task").count() == 1
            arc = pg.locator("#cards .proj", has_text="Arcadia Building Level 3")
            assert "Sub pricing due" in arc.locator(".milestones").inner_text()
            assert pg.locator("#cards .proj h3", has_text="Mock Job").count() == 1, "added job not shown"
            print("overlay after saves: milestone, added job, to-do comment (Scott), toggle -> Done, added task all shown")

            # survives reload (another viewer loads the same stored edits)
            pg.reload(); pg.wait_for_selector(".proj")
            pg.click("#bucket-tabs >> text=Potential Interest")
            quiz = pg.locator("#cards .proj", has_text="Vista Drive Quiznos TI")
            assert quiz.count() == 1 and quiz.locator(".interest .chip[aria-pressed='true']").inner_text() == "Potential", "interest lost after reload"
            pg.click("#bucket-tabs >> text=All")
            assert pg.locator("#cards .proj h3", has_text="Mock Job").count() == 1
            assert pg.locator("#todo-done-list .todo .todo-title").all_text_contents() == ["Review Arcadia bid packages"]
            assert pg.locator("#todo-list .todo .todo-title", has_text="Mock task").count() == 1
            print("overlay survives reload:", len(stored), "stored edits")

            # Pass hides the card, as the build does
            quiz.locator(".interest .chip", has_text="Pass").click()
            pg.wait_for_function("![...document.querySelectorAll('#cards .proj h3')].some(h => h.textContent.includes('Vista Drive Quiznos TI'))")
            print("interest Pass posted:", posts[-1], "| card hidden after save")
            pg.reload(); pg.wait_for_selector(".proj")
            pg.locator("#todos").screenshot(path=str(ROOT / "preview-todo-edit-mode.png"))
            pg.screenshot(path=str(ROOT / "preview-edit-mode.png"), full_page=True)
            b.close()
    finally:
        srv.shutdown(); srv.server_close()
    print("page errors:", errors or "none")
    return not errors


def scratch_overlay():
    tmp = Path(tempfile.mkdtemp(prefix="bb-scratch-"))
    for d in ("data", "source", "scripts"):
        shutil.copytree(ROOT / d, tmp / d)
    (tmp / "data" / "edits.json").unlink(missing_ok=True)
    edits = [
        {"id": "s1", "ts": "2026-12-14T12:00:00-06:00", "editor": "scratch", "type": "interest", "project_key": "Saydel HS Softball Press Box, Restrooms and Concessions", "fields": {"interest": "Pass"}},
        {"id": "s2", "ts": "2026-12-14T12:01:00-06:00", "editor": "scratch", "type": "interest", "project_key": "Arcadia Building Level 3 Tenant Improvement", "fields": {"interest": "Potential"}},
        {"id": "s3", "ts": "2026-12-14T12:02:00-06:00", "editor": "scratch", "type": "add_job", "project_key": "Scratch New Job", "fields": {"title": "Scratch New Job", "source": "Construction Wire", "bid_date": "2027-02-10"}},
        {"id": "s4", "ts": "2026-12-14T12:03:00-06:00", "editor": "scratch", "type": "milestone", "project_key": "Scratch New Job", "fields": {"label": "Site visit", "date": "2027-01-20"}},
        {"id": "s5", "ts": "2026-12-15T13:00:00-06:00", "editor": "todo_add_editor@x", "type": "todo_add", "project_key": "Scratch task", "fields": {"title": "Scratch task", "assignee": "Tim"}},
        {"id": "s6", "ts": "2026-12-15T13:01:00-06:00", "editor": "scott.swacker@happecommercial.com", "type": "todo_comment", "project_key": "t-2026-12-15-01", "fields": {"text": "Scopes look good."}},
        {"id": "s7", "ts": "2026-12-15T13:02:00-06:00", "editor": "tim.mcdonald@happecommercial.com", "type": "todo_comment", "project_key": "t-s5", "fields": {"text": "On it."}},
        {"id": "s8", "ts": "2026-12-15T13:03:00-06:00", "editor": "mark.reed@happecommercial.com", "type": "todo_toggle", "project_key": "t-2026-12-15-03", "fields": {"done": True}},
    ]
    for i, e in enumerate(edits):
        f = tmp / f"e{i}.json"; f.write_text(json.dumps(e))
        out = subprocess.run([sys.executable, "scripts/apply_edit.py", str(f)], cwd=tmp, capture_output=True, text=True)
        assert out.stdout.strip() == "appended", out
    dup = subprocess.run([sys.executable, "scripts/apply_edit.py", str(tmp / "e0.json")], cwd=tmp, capture_output=True, text=True)
    assert dup.stdout.strip() == "duplicate", dup
    assert len(json.loads((tmp / "data" / "edits.json").read_text())) == len(edits)
    for bad in ({"id": "b1", "ts": "2026-12-15T13:00:00-06:00", "editor": "x", "type": "todo_toggle", "project_key": "t-2026-12-15-01", "fields": {"done": "yes"}},
                {"id": "b2", "ts": "2026-12-15T13:00:00-06:00", "editor": "x", "type": "todo_add", "project_key": "Q", "fields": {"title": "Q", "assignee": "Jake"}},
                {"id": "b3", "ts": "2026-12-15T13:00:00-06:00", "editor": "x", "type": "todo_comment", "project_key": "t-2026-12-15-01", "fields": {"text": ""}}):
        f = tmp / "bad.json"; f.write_text(json.dumps(bad))
        out = subprocess.run([sys.executable, "scripts/apply_edit.py", str(f)], cwd=tmp, capture_output=True, text=True)
        assert out.returncode == 1 and out.stderr.startswith("rejected:"), out
    assert len(json.loads((tmp / "data" / "edits.json").read_text())) == len(edits)
    print("invalid to-do edits rejected by apply_edit.py")
    r = subprocess.run([sys.executable, "scripts/build_board.py"], cwd=tmp, capture_output=True, text=True)
    assert r.returncode == 0, r.stderr
    d = json.loads((tmp / "data" / "board-data.json").read_text())
    names = {p["name"]: p for p in d["projects"]}
    assert "Saydel HS Softball Press Box, Restrooms and Concessions" not in names, "Pass edit did not hide project"
    assert names["Arcadia Building Level 3 Tenant Improvement"]["bucket"] == "Potential Interest"
    nj = names["Scratch New Job"]
    assert nj["bucket"] == "Potential Interest" and nj["source_group"] == "Construction Wire" and nj["due"] == "2027-02-10T00:00"
    assert [m["label"] for m in nj["milestones"]] == ["Site visit"]
    assert len(d["projects"]) == 51, len(d["projects"])  # -1 Saydel (Pass) +1 new job
    assert d["source"]["hidden_counts"]["Pass"] == 17
    todos = {x["id"]: x for x in d["todos"]}
    assert todos["t-s5"]["title"] == "Scratch task" and todos["t-s5"]["assignee"] == "Tim" and todos["t-s5"]["comments"][-1]["author"] == "Tim"
    rev = todos["t-2026-12-15-01"]["comments"]
    assert [c["author"] for c in rev] == ["Bid Board", "Scott"] and rev[-1]["text"] == "Scopes look good.", rev
    assert todos["t-2026-12-15-03"]["done"] is True
    assert [x["done"] for x in d["todos"]].count(True) == 1 and len(d["todos"]) == 6
    seed_after = json.loads((tmp / "data" / "todos.json").read_text())
    assert not any(x["done"] for x in seed_after), "todos.json seed must stay untouched by the build"
    print("scratch to-do overlay ok: add, comment (author mapped to Scott/Tim), toggle recorded; seed todos.json untouched")
    print("scratch overlay ok: Pass hides, interest moves, add_job + milestone applied, dedup by id works;", r.stdout.strip().splitlines()[-1])
    r = subprocess.run([sys.executable, "scripts/sync_workbook.py", "--update-src"], cwd=tmp, capture_output=True, text=True)
    assert r.returncode == 0, r.stderr
    assert (tmp / "source" / "Central-Iowa-Project-Pipeline.board-synced.xlsx").exists()
    assert list((tmp / "source").glob("*.pre-sync-*.xlsx")), "no backup written"
    print("scratch workbook sync ok:", r.stdout.strip().replace("\n", " | "))
    shutil.rmtree(tmp)
    assert not (ROOT / "data" / "edits.json").exists(), "real data/edits.json must not exist"
    return True


if __name__ == "__main__":
    ok = ui_checks() and scratch_overlay()
    sys.exit(0 if ok else 1)
