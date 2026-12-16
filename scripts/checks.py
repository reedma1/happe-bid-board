"""Shared assertions for verify_render.py and verify_live.py."""
from datetime import datetime
from zoneinfo import ZoneInfo

UPDATE_IDS = ["u-2026-12-09-0853", "u-2026-12-10-2021", "u-2026-12-14-1054", "u-2026-12-14-1114", "u-2026-12-15-0940"]
CALENDAR_COUNT = 13  # board-data calendar items (11 seeded, incl. Dec 15 Arcadia RFP target, + 2 generated bid-due)


def today_ct():
    return datetime.now(ZoneInfo("America/Chicago")).strftime("%Y-%m-%d")


def d_cal(pg):
    return pg.evaluate("fetch('data/board-data.json').then(r=>r.json()).then(d=>d.calendar)")


def check_layout_and_data(pg):
    order = pg.eval_on_selector_all("main section", "els => els.map(e => e.id)")
    nav = pg.eval_on_selector_all("nav.jump a", "els => els.map(e => e.getAttribute('href').slice(1))")
    print("section order:", order, "| nav order:", nav)
    want = ["snapshot", "updates", "todos", "calendar", "board"]
    assert order == want, f"section order {order}"
    assert nav == want, f"nav order {nav}"
    assert pg.locator("main #links, main #link-cards, main #update-form").count() == 0, "tools/links/form still in main feed"
    assert not pg.locator("#update-form").is_visible(), "update form visible without opening it"

    legend = pg.locator("#board #tab-legend")
    assert legend.count() == 1 and legend.is_visible(), "tab legend missing from Bid Board"
    legend_text = legend.inner_text(); print("legend:", legend_text.replace("\n", " | "))
    for name in ("Active", "Pursue", "Potential Interest", "All"):
        assert name in legend_text, f"legend missing {name}"

    arc = pg.locator("#cards .proj", has_text="Arcadia Building Level 3")
    arc_src = arc.locator(".stage.src").all_inner_texts()
    print("Arcadia stage chips marked from workbook:", arc_src)
    assert arc.count() == 1 and arc_src == ["Already Started"], f"Arcadia stage should be Already Started, got {arc_src}"
    rfp = [c for c in d_cal(pg) if c["date"] == "2026-12-14" and c["title"].startswith("RFPs target issue: Arcadia")]
    assert len(rfp) == 1 and "Pending" in rfp[0]["detail"], f"Arcadia RFPs item should be marked pending: {rfp}"
    default_tab = pg.locator("#bucket-tabs .tab[aria-selected='true']").inner_text().replace("\n", " ")
    print("default tab:", default_tab, "| cards:", pg.locator("#cards .proj").count())
    assert default_tab.startswith("Active"), default_tab

    expected = {"Pursue": 2, "Potential Interest": 49}
    tabs = [x.replace("\n", " ") for x in pg.locator("#bucket-tabs .tab").all_inner_texts()]; print("tabs:", tabs)
    assert not any(("Pass" in x or "Closed" in x) for x in tabs), "Pass/Closed-Lost tab visible"
    assert pg.locator("#cards .proj").count() == 2, "Active default should show 2 cards"
    for name, n in expected.items():
        pg.click(f"#bucket-tabs >> text={name}"); got = pg.locator("#cards .proj").count(); print(f"{name} cards:", got)
        assert got == n, f"{name}: expected {n}, got {got}"
    pg.click("#bucket-tabs >> text=All"); total = pg.locator("#cards .proj").count(); print("All visible cards:", total)
    assert total == 51, f"expected 51 visible, got {total}"
    metas = pg.locator("#cards .proj .meta").all_inner_texts()
    assert not [m for m in metas if m.startswith(("Pass", "Closed-Lost"))], "Pass/Closed-Lost card rendered"
    for name in ("Franklin Elementary", "Beardshear", "Story City HS", "Walmart Supercenter #3762"):
        pg.fill("#search", name); assert pg.locator("#cards .proj").count() == 0, f"hidden project visible: {name}"
    pg.fill("#search", "")
    pg.click("#bucket-tabs >> text=Active")

    d = pg.evaluate("fetch('data/board-data.json').then(r=>r.json())")
    assert len(d["projects"]) == 51 and {p["bucket"] for p in d["projects"]} == set(expected), "unexpected projects/buckets in board-data"
    early = [(p["name"], p["due"]) for p in d["projects"] if p["due"] and p["due"][:10] <= "2026-12-22" and p["due_precision"] != "month"]
    print("real due <= Dec 22:", early); assert [e[0] for e in early] == ["Vista Drive Quiznos TI"], early
    cw = [p for p in d["projects"] if p["due_precision"] == "month"]
    print("ConstructionWire month-format entries:", len(cw)); assert len(cw) == 29 and all(p["bucket"] == "Potential Interest" and p["source"].startswith("ConstructionWire") for p in cw)
    print("hidden counts (audit only):", d["source"]["hidden_counts"])
    cal_items = [(c["date"], c["title"]) for c in d["calendar"]]; print("calendar data:", cal_items)
    assert len(cal_items) == CALENDAR_COUNT, f"expected {CALENDAR_COUNT} calendar items, got {len(cal_items)}"
    for want in (("2026-12-11", "Pre-bid meeting: Arcadia Building Level 3 Tenant Buildout"),
                 ("2026-12-14", "RFPs target issue: Arcadia Building Level 3 Tenant Buildout"),
                 ("2026-12-15", "RFPs target issue: Arcadia Building Level 3 Tenant Improvement (GC + Flooring)"),
                 ("2026-12-18", "Sub pricing due: Vista Drive Quiznos TI"),
                 ("2026-12-21", "RFI deadline: Vista Drive Quiznos TI"),
                 ("2026-12-23", "RFI deadline: Arcadia Building Level 3 Tenant Improvement"),
                 ("2027-01-11", "Anticipated award: Vista Drive Quiznos TI"),
                 ("2027-01-11", "Anticipated award: Arcadia Building Level 3 Tenant Improvement")):
        assert want in cal_items, f"calendar missing {want}"
    assert [u["id"] for u in d["updates"]] == UPDATE_IDS, "updates changed unexpectedly"
    bid_due = [t for _, t in ((c["date"], c["title"]) for c in d["calendar"] if c["kind"] == "bid-due")]
    assert bid_due == ["Bid due: Vista Drive Quiznos TI", "Bid due: Arcadia Building Level 3 Tenant Improvement"], bid_due
    early_cal = [t for dt, t in cal_items if dt <= "2026-12-22" and "bid due" in t.lower()]
    assert early_cal == ["Bid due: Vista Drive Quiznos TI"], early_cal

    page_text = pg.inner_text("body")
    assert "Crestview" not in page_text, "Crestview visible on page"
    cal = " ".join(pg.locator("#calendar-list li").all_inner_texts()); print("rendered calendar items:", pg.locator("#calendar-list li").count())
    upcoming = [(dt, t) for dt, t in cal_items if dt >= today_ct()]
    n_li = pg.locator("#calendar-list li").count()
    assert n_li == (len(upcoming) or 1), f"look-ahead shows {n_li}, expected {len(upcoming)} items dated {today_ct()} or later"
    for dt, title in upcoming: assert title in cal, f"upcoming item missing from look-ahead: {title}"
    for dt, title in cal_items:
        if dt < today_ct(): assert title not in cal, f"past item still in look-ahead: {title}"
    if today_ct() <= "2026-12-22": assert "Vista Drive Quiznos" in cal
    for name in ("Franklin", "Beardshear", "Story City", "Walmart", "Crestview"): assert name not in cal, f"{name} in calendar"

    check_recent_updates(pg)
    check_todos(pg)


def check_menu(pg, submit=False):
    """Hamburger -> drawer -> Manual Field Update + Monthly Calendar + Other tools. submit=True posts a test update."""
    from datetime import datetime
    from zoneinfo import ZoneInfo
    btn = pg.locator("#menu-btn")
    assert btn.is_visible() and btn.get_attribute("aria-label") and btn.get_attribute("aria-expanded") == "false"
    bb, logo = btn.bounding_box(), pg.locator(".logo").bounding_box()
    assert bb["x"] < logo["x"] and bb["x"] < 40, f"hamburger not top-left: {bb}"
    pg.locator("#drawer").wait_for(state="hidden", timeout=2000)
    btn.click(); assert pg.locator("#drawer").is_visible() and btn.get_attribute("aria-expanded") == "true"
    drawer = pg.inner_text("#drawer"); print("drawer:", drawer.replace("\n", " | "))
    for s in ("Manual Field Update", "Monthly Calendar", "Post-Mortem Agent", "Live Pricing Directory"):
        assert s in drawer, f"drawer missing {s}"
    assert pg.locator("#drawer .link-card").count() == 2
    pg.keyboard.press("Escape"); pg.locator("#drawer").wait_for(state="hidden", timeout=2000)
    btn.click(); pg.click("#drawer [data-close-drawer]"); pg.locator("#drawer").wait_for(state="hidden", timeout=2000)
    btn.click(); pg.click("#backdrop", position={"x": 600, "y": 400}); pg.locator("#drawer").wait_for(state="hidden", timeout=2000)

    # manual field update panel
    before = all_updates(pg)
    btn.click(); pg.click("#open-update")
    assert pg.locator("#dlg-update").is_visible(); pg.locator("#drawer").wait_for(state="hidden", timeout=2000)
    for sel in ("#u-author", "#u-text", "#update-form button[type=submit]", "#copy-updates"): assert pg.locator(sel).is_visible(), sel
    txt = pg.inner_text("#dlg-update"); assert "Post update" in txt and "Copy unsynced updates as JSON" in txt and "cannot be edited or deleted" in txt
    if submit:
        pg.fill("#u-author", "Test"); pg.fill("#u-text", "verify run"); pg.click("text=Post update")
        assert all_updates(pg) == before + 1, "update not appended"
    else:
        pg.fill("#u-text", "x"); assert pg.input_value("#u-text") == "x"; pg.fill("#u-text", "")
    pg.click("#dlg-update [data-close-dialog]"); assert not pg.locator("#dlg-update").is_visible()
    assert pg.locator("#update-list button, #update-list input, #update-list [contenteditable]").count() == 0, "edit/delete control on updates"

    # monthly calendar panel
    btn.click(); pg.click("#open-month"); assert pg.locator("#dlg-month").is_visible()
    title = pg.text_content("#month-title"); print("month:", title)
    assert title == "December 2026", title
    heads = pg.locator("#month-grid .dow").all_text_contents(); assert heads == ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"], heads
    marked = {b.get_attribute("data-date")[8:]: b.inner_text().split()[-1] for b in pg.locator("#month-grid .day.has-events").all()}
    print("days with items:", marked); assert marked == {"10": "3", "11": "1", "14": "1", "15": "1", "18": "1", "21": "1", "22": "1", "23": "1", "28": "1"}, marked
    pg.click("#month-grid [data-date='2026-12-10']"); assert pg.locator("#month-detail .day-items li").count() == 3
    pg.click("#month-grid [data-date='2026-12-22']")
    d22 = pg.inner_text("#month-detail"); print("Dec 22:", d22.replace("\n", " | "))
    assert "Bid due: Vista Drive Quiznos TI" in d22 and "bid due" in d22.lower()
    pg.click("#month-grid [data-date='2026-12-11']"); assert "Pre-bid meeting: Arcadia" in pg.inner_text("#month-detail")
    pg.click("#month-grid [data-date='2026-12-12']"); assert "No scheduled items on this date" in pg.inner_text("#month-detail")
    pg.click("#month-next"); assert pg.text_content("#month-title") == "January 2027" and pg.locator("#month-grid .day.has-events").count() == 1 and pg.locator("#month-grid [data-date='2027-01-11']").inner_text().split()[-1] == "2"
    pg.click("#month-prev"); pg.click("#month-prev"); assert pg.text_content("#month-title") == "November 2026"
    pg.click("#month-today"); now = datetime.now(ZoneInfo("America/Chicago"))
    assert pg.text_content("#month-title") == now.strftime("%B %Y"), "Today button"
    assert pg.locator("#month-grid .day.selected").get_attribute("data-date") == now.strftime("%Y-%m-%d")
    pg.keyboard.press("Escape"); assert not pg.locator("#dlg-month").is_visible(), "Escape did not close calendar"
    print("menu checks ok")


def check_sources_and_milestones(pg):
    """Read-only source filter + card source tags + additional milestones."""
    d = pg.evaluate("fetch('data/board-data.json').then(r=>r.json())")
    projects = d["projects"]
    groups = ["Dodge Direct", "Construction Wire", "Organic"] + (["Unknown"] if any(p["source_group"] == "Unknown" for p in projects) else [])
    chips = pg.locator("#source-filter .chip").all_inner_texts()
    print("source chips:", chips)
    assert chips == ["All sources"] + groups, chips

    def shown(): return pg.locator("#cards .proj").count()
    def pick(chip): pg.click(f"#source-filter >> text={chip}")
    tabs = ["Active", "Pursue", "Potential Interest", "All"]
    for tab in tabs:
        pg.click(f"#bucket-tabs >> text={tab}")
        for g in ["All"] + groups:
            pick(g)
            in_tab = [p for p in projects if p["bucket"] in ("Pursue",) or tab != "Active"]
            if tab in ("Pursue", "Potential Interest"): in_tab = [p for p in projects if p["bucket"] == tab]
            if tab == "All": in_tab = projects
            want = len(in_tab) if g == "All" else sum(p["source_group"] == g for p in in_tab)
            got = shown(); print(f"  tab {tab} / source {g}: {got} (data {want})")
            assert got == want, f"{tab}/{g}: {got} != {want}"
            tags = pg.locator("#cards .proj .src-tag").all_inner_texts()
            assert len(tags) == got and (g == "All" or all(t.upper() == g.upper() for t in tags)), f"tags wrong under {tab}/{g}: {tags}"
    pick("All")

    # tags on every card, matching data
    pg.click("#bucket-tabs >> text=All")
    cards = pg.locator("#cards .proj")
    by_name = {p["name"]: p for p in projects}
    with_ms = 0
    for i in range(cards.count()):
        c = cards.nth(i)
        name = c.locator("h3").inner_text().strip()
        p = by_name[name]
        assert c.locator(".src-tag").count() == 1 and c.locator(".src-tag").inner_text().upper() == p["source_group"].upper(), f"tag mismatch {name}"
        ms = c.locator(".milestones")
        if p["milestones"]:
            with_ms += 1
            assert ms.count() == 1 and ms.locator("li").count() == len(p["milestones"]), f"milestones mismatch {name}"
            assert ms.locator(".ms-title").text_content() == "Additional milestones"
            # block sits right below the due date
            assert c.evaluate("c => c.querySelector('.due').nextElementSibling.classList.contains('milestones')"), f"milestones not below due: {name}"
            print(f"  milestones {name}:", [li.replace("\n", " ") for li in ms.locator("li").all_inner_texts()])
        else:
            assert ms.count() == 0, f"empty milestones block on {name}"
    print("cards with milestones:", with_ms)
    assert with_ms == sum(bool(p["milestones"]) for p in projects) == 2
    for n in ("Vista Drive Quiznos TI", "Arcadia Building Level 3 Tenant Improvement"):
        assert by_name[n]["milestones"], f"{n} should have milestones"
    assert not any("bid due" in m["label"].lower() for p in projects for m in p["milestones"]), "bid-due item in milestones"
    # nothing editable added
    assert pg.locator("#board select:visible, #board input:visible:not(#search), #board textarea:visible, #board form:visible").count() == 0, "editable control visible in Bid Board"
    assert pg.locator("#edit-tools").is_hidden() and pg.locator(".ms-add").count() == 0, "shared edit controls rendered without the edit API"
    check_local_interest(pg)
    pg.click("#bucket-tabs >> text=Active")


def check_scout_dates(pg):
    """Project Scout 12/14 corrections: due times, est. start labels, SE Polk note, Organic sources."""
    d = pg.evaluate("fetch('data/board-data.json').then(r=>r.json())")
    by = {p["name"]: p for p in d["projects"]}
    q, a = by["Vista Drive Quiznos TI"], by["Arcadia Building Level 3 Tenant Improvement"]
    assert (q["due"], q["due_label"]) == ("2026-12-22T14:00", "Tue Dec 22, 2026 2:00 PM"), q["due_label"]
    assert (a["due"], a["due_label"]) == ("2026-12-28T17:00", "Mon Dec 28, 2026 5:00 PM"), a["due_label"]
    times = {c["title"]: c["start"] for c in d["calendar"] if c["kind"] == "bid-due"}
    assert times == {"Bid due: Vista Drive Quiznos TI": "14:00", "Bid due: Arcadia Building Level 3 Tenant Improvement": "17:00"}, times
    look = " | ".join(pg.locator("#calendar-list li").all_inner_texts())
    if today_ct() <= "2026-12-22": assert "2:00 PM" in look, "Quiznos time missing from look-ahead"
    if today_ct() <= "2026-12-28": assert "5:00 PM" in look, "Arcadia time missing from look-ahead"
    assert q["source_group"] == "Organic" and a["source_group"] == "Organic"

    months = [p for p in d["projects"] if p["due_precision"] == "month"]
    confirmed = {p["name"]: p["est_start"] for p in months if "(unconfirmed)" not in p["est_start"]}
    print("CW month rows:", len(months), "| confirmed:", confirmed)
    assert len(months) == 29 and all(p["due"] is None and p["due_label"] == "TBD" and p["bucket"] == "Potential Interest" for p in months)
    assert confirmed == {"Saydel HS Softball Press Box, Restrooms and Concessions": "Est. start Nov 2027",
                         "Martensdale-St Marys CSD Fieldhouse, Martensdale": "Est. start Dec 2026"}, confirmed
    assert sum("(unconfirmed)" in p["est_start"] for p in months) == 27
    assert all(p["est_start"].startswith("Est. start ") for p in months)
    assert not any(c["kind"] == "bid-due" and c["project_id"] in {p["id"] for p in months} for c in d["calendar"]), "est. start row in look-ahead"
    nxt = pg.inner_text("#snapshot-cards")
    assert "TBD" not in nxt and "Est. start" not in nxt, "est. start leaked into snapshot"

    se = [p for p in d["projects"] if "Southeast Polk" in p["name"]][0]
    assert se["due"] is None and se["due_label"] == "(Unestablished) - sub prequal to CM at risk 12/9 12:00 PM, past", se["due_label"]
    dodge = [p for p in d["projects"] if p["due_label"] == "(Unestablished)" and p["source_group"] == "Dodge Direct"]
    print("Dodge (Unestablished) rows unchanged:", len(dodge)); assert len(dodge) == 9

    # rendered cards
    pg.click("#bucket-tabs >> text=All")
    cards = pg.locator("#cards .proj")
    for i in range(cards.count()):
        c = cards.nth(i); name = c.locator("h3").inner_text().strip(); p = by[name]
        due_txt = c.locator(".due").inner_text()
        if p["due_precision"] == "month":
            assert "Due: TBD" in due_txt and p["est_start"] in due_txt, f"{name}: {due_txt}"
        if name == "Vista Drive Quiznos TI": assert "2:00 PM" in due_txt
        if name.startswith("Arcadia Building Level 3"): assert "5:00 PM" in due_txt
    pg.click("#bucket-tabs >> text=Active")
    print("scout date checks ok")


def all_updates(pg):
    return pg.locator("#update-list li").count() + pg.locator("#update-list-earlier li").count()


def check_recent_updates(pg):
    """Field Updates shows the 3 newest; older ones sit behind a closed 'Show earlier updates (N)' toggle."""
    box = pg.locator("#updates-earlier")
    visible = pg.locator("#update-list > li:visible").count()
    print("updates visible:", visible, "| total:", all_updates(pg), "| toggle:", box.locator("summary").text_content() if not box.is_hidden() else "(none)")
    assert visible == 3, f"expected 3 visible updates, got {visible}"
    assert all_updates(pg) == len(UPDATE_IDS)
    if len(UPDATE_IDS) > 3:
        assert not box.is_hidden() and not box.evaluate("e => e.open"), "earlier updates should be collapsed by default"
        assert box.locator("summary").text_content() == f"Show earlier updates ({len(UPDATE_IDS) - 3})"
        assert pg.locator("#update-list-earlier > li:visible").count() == 0
        box.locator("summary").click()
        shown = pg.locator("#updates li:visible").count()
        assert shown == len(UPDATE_IDS), f"toggle should reveal all {len(UPDATE_IDS)}, shows {shown}"
        newest = pg.locator("#update-list li .head").first.inner_text()
        assert "Dec 15, 2026" in newest, newest
        box.locator("summary").click()
        assert pg.locator("#update-list-earlier > li:visible").count() == 0
    assert pg.locator("#updates button, #updates input, #updates [contenteditable]").count() == 0, "edit/delete control found"
    print("updates toggle ok")


def check_todos(pg):
    """To-Do sits between Field Updates and Look-Ahead, lists 5 items, read-only without the edit API."""
    ids = pg.eval_on_selector_all("main section", "els => els.map(e => e.id)")
    assert ids.index("todos") == ids.index("updates") + 1 and ids.index("calendar") == ids.index("todos") + 1, ids
    assert pg.locator("#todos").is_visible() and pg.inner_text("#h-todos").lower().startswith("to-do")
    d = pg.evaluate("fetch('data/board-data.json').then(r=>r.json())")
    rows = pg.locator("#todos .todo")
    assert rows.count() == 5, f"expected 5 to-do items, got {rows.count()}"
    titles = pg.locator("#todos .todo .todo-title").all_inner_texts()
    assert titles == [t["title"] for t in d["todos"] if not t["done"]] + [t["title"] for t in d["todos"] if t["done"]], titles
    for i in range(rows.count()):
        r = rows.nth(i)
        cb = r.locator(".todo-check")
        assert cb.count() == 1 and cb.is_visible() and r.locator(".assignee").count() == 1
        if not pg.evaluate("!!document.querySelector('#todo-tools:not([hidden])')"):
            assert cb.is_disabled(), "checkbox enabled without edit API"
    assert pg.locator("#todos .assignee.tbd").all_inner_texts() == ["TBD"]
    review = pg.locator("#todos .todo", has_text="Review Arcadia bid packages")
    assert "Mark + Scott review early afternoon Dec 15." in review.inner_text() and "Bid Board" in review.inner_text()
    assert "CST" in review.locator(".todo-comments").inner_text() or "C" in review.locator(".todo-comments").inner_text()
    if pg.locator("#todo-tools").is_hidden():
        assert pg.locator("#todos .todo-comment-form").count() == 0 and pg.locator("#todos textarea:visible, #todos button:visible, #todos input:visible:not(.todo-check)").count() == 0, "to-do inputs without edit API"
        assert pg.locator("#todo-note").is_visible() and pg.inner_text("#todo-note") == "Check-offs and comments turn on once the team login is set up."
    print("to-do:", titles, "| count label:", pg.inner_text("#todo-count"))


def check_local_interest(pg):
    """Without the edit API every card still shows Pursue / Potential / Pass, saved on this device only."""
    pg.click("#bucket-tabs >> text=All")
    cards = pg.locator("#cards .proj")
    n = cards.count()
    assert pg.locator("#cards .proj .interest").count() == n, "interest toggle missing on some cards"
    for i in range(n):
        labels = cards.nth(i).locator(".interest .chip").all_inner_texts()
        assert labels == ["Pursue", "Potential", "Pass"], labels
    assert pg.locator("#cards .proj .interest .local-note").count() == n
    assert pg.locator("#cards .proj .interest .local-note").first.inner_text() == "Saved on this device only"
    pg.evaluate("localStorage.removeItem('bidboard.interest.v1')"); pg.reload(); pg.wait_for_selector(".proj")
    pg.click("#bucket-tabs >> text=All")
    quiz = pg.locator("#cards .proj", has_text="Vista Drive Quiznos TI")
    assert quiz.locator(".interest .chip[aria-pressed='true']").inner_text() == "Pursue"
    quiz.locator(".interest .chip", has_text="Potential").click()
    quiz = pg.locator("#cards .proj", has_text="Vista Drive Quiznos TI")
    assert quiz.locator(".interest .chip[aria-pressed='true']").inner_text() == "Potential", "local pick not shown"
    saydel = pg.locator("#cards .proj", has_text="Saydel HS Softball")
    saydel.locator(".interest .chip", has_text="Pass").click()
    pg.reload(); pg.wait_for_selector(".proj")
    pg.click("#bucket-tabs >> text=All")
    quiz = pg.locator("#cards .proj", has_text="Vista Drive Quiznos TI")
    saydel = pg.locator("#cards .proj", has_text="Saydel HS Softball")
    assert quiz.locator(".interest .chip[aria-pressed='true']").inner_text() == "Potential", "local pick lost after reload"
    assert saydel.locator(".interest .chip[aria-pressed='true']").inner_text() == "Pass" and "local-pass" in saydel.get_attribute("class"), "local Pass not kept/marked"
    assert saydel.is_visible(), "local Pass must not delete the card"
    assert pg.locator("#cards .proj").count() == 51, "local picks must not change which cards show"
    print("local interest:", pg.evaluate("localStorage.getItem('bidboard.interest.v1')"), "| persists after reload, Pass dims card, 51 cards still shown")
    pg.evaluate("localStorage.removeItem('bidboard.interest.v1')"); pg.reload(); pg.wait_for_selector(".proj")
    pg.click("#bucket-tabs >> text=Active")
