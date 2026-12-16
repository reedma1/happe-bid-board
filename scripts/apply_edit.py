#!/usr/bin/env python3
"""Append one board edit to data/edits.json (validated, idempotent by id).

Usage: python3 scripts/apply_edit.py EDIT.json [--edits PATH]
EDIT.json holds one record {id, ts, editor, type, project_key, fields}.
Prints 'appended' or 'duplicate'. Exit 1 on invalid input.
"""
import argparse, sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent))
from edits import append_edit
import json

ap = argparse.ArgumentParser()
ap.add_argument("edit")
ap.add_argument("--edits", default=str(Path(__file__).resolve().parent.parent / "data" / "edits.json"))
a = ap.parse_args()
try:
    print(append_edit(a.edits, json.loads(Path(a.edit).read_text())))
except (ValueError, json.JSONDecodeError) as e:
    sys.exit(f"rejected: {e}")
