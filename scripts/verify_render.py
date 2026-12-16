#!/usr/bin/env python3
"""Serve the board on a free port, drive it in headless Chrome, fail on any console/page error."""
import functools, http.server, socket, threading, sys
from pathlib import Path
from playwright.sync_api import sync_playwright
from checks import all_updates, check_local_interest, check_layout_and_data, check_menu, check_sources_and_milestones, check_scout_dates

ROOT = Path(__file__).resolve().parent.parent
s = socket.socket(); s.bind(("127.0.0.1", 0)); port = s.getsockname()[1]; s.close()
class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a): pass
handler = functools.partial(Quiet, directory=str(ROOT))
srv = http.server.ThreadingHTTPServer(("127.0.0.1", port), handler)
threading.Thread(target=srv.serve_forever, daemon=True).start()
errors, external = [], []
try:
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox"])
        pg = b.new_page(viewport={"width": 1100, "height": 900})
        pg.on("console", lambda m: errors.append(m.text) if m.type in ("error", "warning") and "api/health" not in m.location.get("url", "") else None)  # api/health 404 = no edit API (GitHub Pages), expected
        pg.on("pageerror", lambda e: errors.append(str(e)))
        pg.on("request", lambda r: external.append(r.url) if not r.url.startswith(f"http://127.0.0.1:{port}") else None)
        pg.goto(f"http://127.0.0.1:{port}/index.html"); pg.wait_for_selector(".proj")
        print("refreshed:", pg.inner_text("#refreshed"))
        print("snapshot:", pg.inner_text("#snapshot-cards").replace("\n", " | "))
        print("calendar items:", pg.locator("#calendar-list li").count())
        print("active cards:", pg.locator("#cards .proj").count())
        check_layout_and_data(pg)
        check_sources_and_milestones(pg)
        check_scout_dates(pg)
        pg.click("#bucket-tabs >> text=Active")
        pg.click("#stage-filter >> text=Action Required"); print("Action Required filter:", pg.locator("#cards .proj").count())
        pg.click("#stage-filter >> text=All stages")
        pg.fill("#search", "vista"); print("search vista:", pg.locator("#cards .proj").count()); pg.fill("#search", "")
        chip = pg.locator("#cards .proj").first.locator(".stage", has_text="Action Required")
        chip.click(); assert pg.locator("#cards .proj").first.locator(".stage.local").count() == 1, "chip click did not mark"
        print("local mark banner:", pg.inner_text("#local-marks")[:60])
        pg.locator("#local-marks >> text=Clear marks").click(); assert pg.locator(".stage.local").count() == 0
        before = all_updates(pg)
        check_menu(pg, submit=True)
        assert all_updates(pg) == before + 1, "update count"
        pg.reload(); pg.wait_for_selector(".proj"); assert all_updates(pg) == before + 1, "update did not persist"
        # clean test data so nothing leaks into the preview
        pg.evaluate("localStorage.clear()"); pg.reload(); pg.wait_for_selector(".proj")
        assert all_updates(pg) == before
        shot = lambda name, **kw: pg.screenshot(path=str(ROOT / name), **kw)
        def menu_shots(suffix):
            pg.click("#menu-btn"); pg.wait_for_timeout(300); shot(f"preview-sidebar{suffix}.png")
            pg.click("#open-month"); pg.wait_for_timeout(300); pg.click("#month-grid [data-date='2026-12-10']"); shot(f"preview-calendar{suffix}.png"); pg.keyboard.press("Escape")
            pg.click("#menu-btn"); pg.click("#open-update"); pg.wait_for_timeout(300); shot(f"preview-update-form{suffix}.png"); pg.keyboard.press("Escape")
        shot("preview.png", full_page=True); menu_shots("")
        pg.set_viewport_size({"width": 420, "height": 800}); pg.reload(); pg.wait_for_selector(".proj")
        print("--- mobile ---"); check_layout_and_data(pg); check_sources_and_milestones(pg); check_scout_dates(pg)
        assert pg.locator("#edit-tools").is_hidden() and pg.locator(".ms-add:visible").count() == 0, "shared edit controls on mobile without API"
        check_local_interest(pg)
        assert pg.evaluate("document.documentElement.scrollWidth <= window.innerWidth"), "mobile horizontal overflow after interest check"
        assert pg.evaluate("document.documentElement.scrollWidth <= window.innerWidth"), "mobile horizontal overflow"
        print("mobile: no overflow, edit controls hidden")
        pg.click("#bucket-tabs >> text=All"); pg.locator(".source-bar .chip", has_text="Construction Wire").click(); shot("preview-mobile-cw.png", full_page=False)
        pg.locator(".source-bar .chip", has_text="All sources").click(); pg.click("#bucket-tabs >> text=Active")
        shot("preview-mobile.png", full_page=True); menu_shots("-mobile")
        b.close()
finally:
    srv.shutdown(); srv.server_close()
print("console/page errors:", errors or "none")
print("external requests:", external or "none")
sys.exit(1 if errors or external else 0)
