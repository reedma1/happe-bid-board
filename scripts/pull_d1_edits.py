#!/usr/bin/env python3
"""Fold board edits saved in the Cloudflare D1 database into data/edits.json (append-only, deduped by id).

The box has no Cloudflare token, so the rows come through the Cloudflare connector's `execute` tool:

  1. Run this read-only query with `execute` (account 87c62aaa86b254f969748c792f8c875a,
     D1 database happe-bid-board-edits = e18ee64d-8a39-489f-89a9-4e59818b8d64):

       async () => {
         const r = await cloudflare.request({ method: 'POST',
           path: `/accounts/${accountId}/d1/database/e18ee64d-8a39-489f-89a9-4e59818b8d64/query`,
           body: { sql: 'SELECT seq, id, ts, editor, type, project_key, fields_json FROM edits ORDER BY seq' } });
         return r.result[0].results;
       }

  2. Save the returned JSON array to a file, e.g. /workspace/bid-board/cloudflare/d1-edits.json
     (write_to_file on the tool call does this).

  3. python3 scripts/pull_d1_edits.py cloudflare/d1-edits.json
     Then rebuild: python3 scripts/build_board.py

Safe to run again: ids already in data/edits.json are skipped. Invalid rows are reported and skipped.
Prints one line per row plus a summary: appended / duplicate / rejected.
"""
import argparse, json, sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from edits import append_edit

ROOT = Path(__file__).resolve().parent.parent


def rows_from(payload):
    """Accept the raw row list, or the D1 API envelope {result: [{results: [...]}]}."""
    if isinstance(payload, dict):
        res = payload.get("result", payload)
        if isinstance(res, list) and res and isinstance(res[0], dict) and "results" in res[0]:
            res = res[0]["results"]
        payload = res
    if not isinstance(payload, list):
        raise ValueError("expected a JSON list of D1 rows")
    return sorted(payload, key=lambda r: r.get("seq", 0))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("rows", help="JSON file with the D1 rows")
    ap.add_argument("--edits", default=str(ROOT / "data" / "edits.json"))
    a = ap.parse_args()
    rows = rows_from(json.loads(Path(a.rows).read_text()))
    counts = {"appended": 0, "duplicate": 0, "rejected": 0}
    for r in rows:
        try:
            rec = {k: r[k] for k in ("id", "ts", "editor", "type", "project_key")}
            rec["fields"] = json.loads(r["fields_json"]) if isinstance(r["fields_json"], str) else r["fields_json"]
            status = append_edit(a.edits, rec)
        except (KeyError, ValueError, json.JSONDecodeError) as e:
            status = "rejected"
            print(f"rejected {r.get('id')}: {e}")
        counts[status] += 1
        if status != "rejected":
            print(f"{status} {r.get('id')} {r.get('type')} {r.get('project_key')}")
    print(f"rows {len(rows)}: {counts['appended']} appended, {counts['duplicate']} duplicate, {counts['rejected']} rejected")


if __name__ == "__main__":
    main()


# Repository layout note (reedma1/happe-bid-board): the repo root is the GitHub Pages root, and data/ there holds
# the served data/board-data.json. The source JSON files are therefore kept in source-data/. On the build box the
# working copy keeps them in data/ as the scripts expect.
