# Architecture

How the Bid Board is built, as of Dec 16, 2026.

## Overview

```
Pipeline workbook (Mark's laptop) ─┐
source-data/*.json ───────────────┼─> scripts/build_board.py ─> data/board-data.json ─> site (index.html + app.js + styles.css)
D1 edits (Cloudflare) ─pull──────>┘                                                  ├─> GitHub Pages (read-only)
                                                                                     └─> Cloudflare Pages (Access + D1 edits API)
```

The site is plain HTML, CSS and JavaScript. `app.js` fetches `data/board-data.json` and renders every section. There is no framework and no build step other than the Python script.

## Data sources

| Source | Where | Notes |
|---|---|---|
| Pipeline workbook | Mark's laptop: `C:\Users\Mark Reed\Happe Homes LLP\Happe Commercial - Operations\Business Development\01 - Pipeline\Central Iowa Project Pipeline.xlsx`. Box copy: `source/Central-Iowa-Project-Pipeline.xlsx`. | Sheet `Pipeline`, sections Pursue / Potential Interest / Pass / Closed-Lost. Only whitelisted columns are read. The `Est. value ($)`, Contact and Other team columns are never read. Not stored in this repo. |
| Nextcloud bid folders | MISSION-CONTROL: `/mnt/user/nextcloud/mark/files/Happe Commercial/02 - Potential Bids/`, each job's `RFP's By Bid Package` folder. | Reference for bid-package status in recaps. Not read by the build. |
| `updates.json` | `source-data/` | Field Updates log. **Append-only.** Each entry: `id`, `ts`, `author`, `source`, `text`. |
| `updates.lock.json` | `source-data/` | SHA-256 of every past update. The build fails if a past update was edited or removed. |
| `calendar.json` | `source-data/` | Look-ahead and calendar items: `date`, `start`, `end`, `title`, `detail`, `source`. New dates from recaps are added if not duplicates. |
| `milestones.json` | `source-data/` | Seeded project milestones (pre-bid walk, questions due, sub pricing due, and so on). |
| `todos.json` | `source-data/` | Seeded To-Do list: `id`, `title`, `assignee`, `done`, `created_ts`, `comments[]`. The build never writes to it; to-do edits are overlaid on top. |
| `links.json` | `source-data/` | Outbound links to the Post-Mortem Agent and Live Pricing Directory. |
| `edits.json` | created when the first edit is folded in | Board edits log, append-only, deduped by `id`. Fed from D1 by `scripts/pull_d1_edits.py`. |

Job numbers follow Mark's rule: 100 + the 4-digit bid due date (MMDD). Example: Vista Drive Quiznos TI is 1001222.

## Build: `scripts/build_board.py`

1. Parse the workbook into projects (whitelisted columns only). Drop sentences that mention money from text fields.
2. Check `updates.json` against `updates.lock.json`.
3. Overlay `edits.json`:
   - `interest` moves a project between Pursue, Potential Interest and Pass. Pass hides the card.
   - `add_job` adds a project.
   - `milestone` adds a milestone.
   - Board edits win over the workbook.
4. Overlay to-do edits: `todo_add`, `todo_toggle` (latest wins), `todo_comment` (append-only).
5. Build each project's milestones from seeds, milestone edits and calendar items that name the project.
6. Write `data/board-data.json`, including `applied_edits`: the ids of edits already folded in, so the page does not apply them twice.

The site files are copied into `publish/` for the Cloudflare upload.

## Two hosts

**GitHub Pages** (https://reedma1.github.io/happe-bid-board/) serves the repo root of `main`. It is the Teams tab today. There are no functions, so `/api/health` is a 404. `app.js` probes `/api/health`; when it is missing, shared edit controls stay hidden and the interest toggle saves in the browser's `localStorage` only. Publishing here needs Mark's direct approval.

**Cloudflare Pages** (https://happe-bid-board.pages.dev) is a direct-upload project. Cloudflare Access covers `happe-bid-board.pages.dev` and `*.happe-bid-board.pages.dev`:
- Sign-in is a one-time PIN emailed to the user. Session lasts 24 hours.
- Allowed: `mark.reed@happecommercial.com`, `scott.swacker@happecommercial.com`, `reed.mark14@gmail.com`. Tim is not added yet.
- `allow_iframe` is on so the page can sit in a Teams tab.
- Signed out, every path returns 302 to the Access login.

Pages direct upload in advanced mode uses one generated worker, `cloudflare/_worker.js`. It wraps `functions/api/edit.js` and `functions/api/health.js` unchanged and routes `/api/health`, `/api/edit` and `/api/edits`; everything else is served from the static assets.

## D1 edits store

- Database `happe-bid-board-edits`, bound to the Pages project as `EDITS_DB` (production only).
- Table:

```sql
CREATE TABLE edits (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  ts TEXT NOT NULL,
  editor TEXT NOT NULL,
  type TEXT NOT NULL,
  project_key TEXT NOT NULL,
  fields_json TEXT NOT NULL
);
```

- Triggers `edits_no_update` and `edits_no_delete` abort any UPDATE or DELETE with "edits are append-only".
- The functions only INSERT and SELECT.

## API

| Route | Method | Behaviour |
|---|---|---|
| `/api/health` | GET | `{ok:true, edit:true, storage:"ready"\|"missing"}`. The page enables shared editing only when this answers. |
| `/api/edit` | POST | Body `{type, project_key, fields}`. Validates, then inserts one row. Returns the stored record. |
| `/api/edits` | GET | `{ok:true, edits:[...]}`, all rows oldest first, in the `edits.json` record shape. |

Both edit routes require the `Cf-Access-Authenticated-User-Email` header that Access adds; without it they return 401. Other methods return 405.

Edit types and fields:

| Type | `project_key` | `fields` |
|---|---|---|
| `interest` | project name | `interest`: Pursue, Potential or Pass |
| `add_job` | equals `fields.title` | `title`, `source` (Dodge Direct, Construction Wire, Organic), optional `description`, `bid_date` (YYYY-MM-DD), `link` (http/https) |
| `milestone` | project name | `label`, `date` (YYYY-MM-DD) |
| `todo_add` | equals `fields.title` | `title`, `assignee` (Mark, Scott, Tim, TBD) |
| `todo_toggle` | to-do id | `done`: true or false |
| `todo_comment` | to-do id | `text` |

Unknown fields are rejected. The client cannot send the editor or author.

On the page, when the API is on, `app.js` fetches `/api/edits` on load and after each successful save, then overlays the edits with the same rules as the build (skipping ids in `applied_edits`). A click shows right away and survives a reload for every viewer.

## Editor mapping

The editor comes only from the Access email:

| Email | Name |
|---|---|
| `mark.reed@happecommercial.com` | Mark |
| `scott.swacker@happecommercial.com` | Scott |
| first part of the address starts with `mark`, `scott` or `tim` (split on `. _ + -`) | Mark, Scott or Tim |
| anything else (for example `reed.mark14@gmail.com`) | kept as the email |

The same mapping is in `functions/api/edit.js` and `scripts/edits.py`.

## Folding D1 edits back into the build

`scripts/pull_d1_edits.py` reads a JSON dump of the D1 rows and appends new ones to `data/edits.json` through `apply_edit.py` (validated, deduped by id). The next build folds them into `board-data.json`. `scripts/sync_workbook.py` can write the effective board state (interest moves, added jobs, milestones) into a synced copy of the workbook; it skips to-do edits and never deletes rows.
