#!/usr/bin/env python3
"""Write the effective board state (workbook + board edits) into a synced copy of the pipeline workbook.

Usage: python3 scripts/sync_workbook.py [--src XLSX] [--edits JSON] [--out XLSX] [--update-src]

- Reads source/Central-Iowa-Project-Pipeline.xlsx and data/edits.json; never deletes rows.
- interest: sets the row's "Pursue?" cell and moves the row into the matching section
  (Pursue / Potential Interest / Pass). Hidden sections stay in the workbook.
- add_job: appends a row at the end of the target section (Potential Interest unless an interest edit says otherwise).
- milestone: written to a "Board milestones" column, created at the first free column if missing.
- Output defaults to source/Central-Iowa-Project-Pipeline.board-synced.xlsx. --update-src also replaces the box
  workbook copy, after saving a backup next to it.
"""
import argparse, shutil, sys, warnings
from copy import copy
from datetime import datetime
from pathlib import Path

import openpyxl

sys.path.insert(0, str(Path(__file__).resolve().parent))
from edits import read_log, validate_record

warnings.filterwarnings("ignore")
ROOT = Path(__file__).resolve().parent.parent
SECTIONS = ["Pursue", "Potential Interest", "Pass", "Closed-Lost"]
INTEREST_SECTION = {"Pursue": "Pursue", "Potential": "Potential Interest", "Pass": "Pass"}
MS_HEADER = "Board milestones"


def scan(ws):
    """-> {section: {"header": row, "cols": {name: col}, "rows": [project rows]}}"""
    out, sec = {}, None
    for r in range(1, ws.max_row + 1):
        a = ws.cell(r, 1).value
        if a in SECTIONS and ws.cell(r, 2).value is None:
            sec = a
            out[sec] = {"header": None, "cols": {}, "rows": []}
        elif sec and a == "Project (link)":
            out[sec]["header"] = r
            out[sec]["cols"] = {ws.cell(r, c).value: c for c in range(1, ws.max_column + 1) if ws.cell(r, c).value}
        elif sec and a and out[sec]["header"]:
            out[sec]["rows"].append(r)
    return out


def find_row(ws, secs, name):
    for s, info in secs.items():
        for r in info["rows"]:
            if str(ws.cell(r, 1).value).strip() == name:
                return s, r
    return None, None


def move_row(ws, src, dst_after):
    """Move row src to just after dst_after. Returns nothing; caller rescans."""
    width = ws.max_column
    cells = [(ws.cell(src, c).value, copy(ws.cell(src, c)._style), ws.cell(src, c).hyperlink.target if ws.cell(src, c).hyperlink else None) for c in range(1, width + 1)]
    height = ws.row_dimensions[src].height
    ws.delete_rows(src)
    if dst_after >= src:
        dst_after -= 1
    at = dst_after + 1
    ws.insert_rows(at)
    for c, (v, st, link) in enumerate(cells, 1):
        cell = ws.cell(at, c)
        cell.value, cell._style = v, st
        if link:
            cell.hyperlink = link
    if height:
        ws.row_dimensions[at].height = height


def ms_col(ws, secs, section):
    info = secs[section]
    if MS_HEADER in info["cols"]:
        return info["cols"][MS_HEADER]
    col = max(max(i["cols"].values()) for i in secs.values()) + 1
    h = ws.cell(info["header"], col)
    h.value = MS_HEADER
    h._style = copy(ws.cell(info["header"], 1)._style)
    return col


def sync(src, edits_path, out):
    log = sorted((validate_record(r) for r in read_log(edits_path)), key=lambda r: r["ts"])
    wb = openpyxl.load_workbook(src)
    ws = wb["Pipeline"]
    changes = []
    added = {}
    # Pin Organic on the direct-invite Pursue rows (blank Source) so a later section move does not lose it.
    for s, info in scan(ws).items():
        if s == "Pursue":
            for r in info["rows"]:
                if not ws.cell(r, info["cols"]["Source"]).value:
                    ws.cell(r, info["cols"]["Source"]).value = "Organic"
    for e in log:
        secs = scan(ws)
        key, f, kind = e["project_key"], e["fields"], e["type"]
        if kind.startswith("todo_"):
            continue  # to-do edits live in board data only
        if kind == "add_job":
            if find_row(ws, secs, key)[1] is None:
                added[key] = dict(added.get(key, {}), **f)
            continue
        if kind == "interest":
            if key in added:
                added[key]["interest"] = f["interest"]
                continue
            sec, r = find_row(ws, secs, key)
            if r is None:
                changes.append(f"skip interest {key}: not found"); continue
            target = INTEREST_SECTION[f["interest"]]
            ws.cell(r, secs[sec]["cols"]["Pursue?"]).value = f["interest"]
            if sec != target:
                info = secs[target]
                move_row(ws, r, info["rows"][-1] if info["rows"] else info["header"])
            changes.append(f"interest {key}: {sec} -> {target}")
        elif kind == "milestone":
            sec, r = find_row(ws, secs, key)
            if r is None and key not in added:
                changes.append(f"skip milestone {key}: not found"); continue
            if r is None:
                added[key].setdefault("milestones", []).append(f"{f['label']} {f['date']}")
                continue
            col = ms_col(ws, secs, sec)
            secs = scan(ws)
            sec, r = find_row(ws, secs, key)
            cell = ws.cell(r, col)
            item = f"{f['label']} {f['date']}"
            if item not in (cell.value or ""):
                cell.value = f"{cell.value}; {item}" if cell.value else item
            changes.append(f"milestone {key}: {item}")
    for key, f in added.items():
        secs = scan(ws)
        target = INTEREST_SECTION.get(f.get("interest"), "Potential Interest")
        info = secs[target]
        at = (info["rows"][-1] if info["rows"] else info["header"]) + 1
        ws.insert_rows(at)
        cols = info["cols"]
        style_row = info["rows"][-1] if info["rows"] else info["header"]
        for c in range(1, ws.max_column + 1):
            ws.cell(at, c)._style = copy(ws.cell(style_row if style_row != at else info["header"], c)._style)
        ws.cell(at, 1).value = key
        if f.get("link"):
            ws.cell(at, 1).hyperlink = f["link"]
        ws.cell(at, cols["Source"]).value = f["source"]
        if f.get("description") and "Scope / description" in cols:
            ws.cell(at, cols["Scope / description"]).value = f["description"]
        if f.get("bid_date"):
            ws.cell(at, cols["Bid due"]).value = datetime.strptime(f["bid_date"], "%Y-%m-%d")
        if f.get("interest"):
            ws.cell(at, cols["Pursue?"]).value = f["interest"]
        if f.get("milestones"):
            ws.cell(at, ms_col(ws, scan(ws), target)).value = "; ".join(f["milestones"])
        changes.append(f"add_job {key} -> {target}")
    # openpyxl does not move hyperlinks with rows, so re-attach every link by project name.
    links = {}
    for row in openpyxl.load_workbook(src)["Pipeline"].iter_rows(min_col=1, max_col=1):
        c = row[0]
        if c.hyperlink and c.value:
            links[str(c.value).strip()] = c.hyperlink.target
    for key, f in added.items():
        if f.get("link"):
            links[key] = f["link"]
    ws._hyperlinks = []
    for row in ws.iter_rows(min_col=1, max_col=1):
        c = row[0]
        c.hyperlink = None
        if c.value and str(c.value).strip() in links:
            c.hyperlink = links[str(c.value).strip()]
    wb.save(out)
    return changes


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--src", default=str(ROOT / "source" / "Central-Iowa-Project-Pipeline.xlsx"))
    ap.add_argument("--edits", default=str(ROOT / "data" / "edits.json"))
    ap.add_argument("--out", default=str(ROOT / "source" / "Central-Iowa-Project-Pipeline.board-synced.xlsx"))
    ap.add_argument("--update-src", action="store_true")
    a = ap.parse_args()
    if not Path(a.edits).exists() or not read_log(a.edits):
        print("no board edits; nothing to sync")
        return
    changes = sync(a.src, a.edits, a.out)
    print(f"wrote {a.out}")
    for c in changes:
        print(" ", c)
    if a.update_src:
        bak = Path(a.src).with_name(Path(a.src).stem + f".pre-sync-{datetime.now():%Y%m%d-%H%M%S}.xlsx")
        shutil.copy2(a.src, bak)
        shutil.copy2(a.out, a.src)
        print(f"updated {a.src} (backup {bak.name})")


if __name__ == "__main__":
    main()
