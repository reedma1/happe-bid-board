import sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent))
from checks import check_layout_and_data, check_menu, check_sources_and_milestones, check_scout_dates
from playwright.sync_api import sync_playwright
URL = "https://reedma1.github.io/happe-bid-board/"
errors, failed, responses = [], [], {}
with sync_playwright() as p:
    b = p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox"])
    pg = b.new_page(viewport={"width": 1100, "height": 900})
    pg.on("console", lambda m: errors.append(m.text) if m.type == "error" and "api/health" not in m.location.get("url", "") else None)  # api/health 404 = no edit API (GitHub Pages), expected
    pg.on("pageerror", lambda e: errors.append(str(e)))
    pg.on("requestfailed", lambda r: failed.append(r.url + " " + str(r.failure)))
    pg.on("response", lambda r: responses.__setitem__(r.url.split("?")[0], r.status))
    pg.goto(URL, wait_until="networkidle"); pg.wait_for_selector(".proj")
    print("logo:", pg.eval_on_selector(".logo", "i => ({complete: i.complete, w: i.naturalWidth, h: i.naturalHeight})"))
    print("projects in data:", pg.evaluate("fetch('data/board-data.json').then(r=>r.json()).then(d=>d.projects.length)"))
    check_layout_and_data(pg)
    check_menu(pg, submit=False)
    check_sources_and_milestones(pg)
    check_scout_dates(pg)
    print("calendar items:", pg.locator("#calendar-list li").count())
    print("snapshot:", pg.inner_text("#snapshot-cards").replace("\n", " | "))
    print("updates visible:", pg.locator("#update-list li").count(), "| total:", pg.locator("#updates li").count(), "| edit/delete controls:", pg.locator("#update-list button, #update-list input").count())
    print("link cards:", [t.replace("\n", " / ") for t in pg.locator("#link-cards .link-card").all_inner_texts()])
    print("load-error hidden:", pg.locator("#load-error").is_hidden())
    global pg_edit_hidden
    pg_edit_hidden = pg.locator("#edit-tools").is_hidden() and pg.locator(".ms-add:visible").count() == 0
    print("shared edit controls hidden (no API on GitHub Pages):", pg_edit_hidden)
    from checks import check_local_interest
    check_local_interest(pg)
    pg.screenshot(path="/workspace/bid-board/live-preview.png", full_page=True)
    b.close()
print("responses:", responses)
print("console errors:", errors or "none"); print("failed requests:", failed or "none")
bad = [u for u, s in responses.items() if s >= 400 and not u.endswith("/api/health")]  # api/health 404 expected on GitHub Pages
assert pg_edit_hidden, "edit controls visible on live GitHub Pages"
print("responses >=400:", bad or "none")
sys.exit(1 if errors or failed or bad else 0)
