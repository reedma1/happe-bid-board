# Happe Commercial Pre-Con Bid Board

A static dashboard for Happe Commercial pre-construction work, shown as a Microsoft Teams tab.
It is maintained by the Bid Board agent for Mark Reed.

GitHub Pages serves the site from the root of `main` (`/`).

## What the board shows

Top to bottom:

1. **Snapshot**: active pre-con work at a glance.
2. **Field Updates**: the 3 newest updates. Older ones sit behind "Show earlier updates (N)".
3. **To-Do**: checkbox, task, assignee (Mark, Scott, Tim or TBD), and comments with author and time.
4. **Look-Ahead**: upcoming calendar items.
5. **Bid packages**: per active bid, its packages, trade, scope, subs invited and quote status (no dollars). From `data/bid-packages.json`.
6. **Bid Board**: project cards with clickable progress stages, source filter chips (Dodge Direct, Construction Wire, Organic) and a Pursue / Potential / Pass interest toggle on each card.

The hamburger menu (top left) opens a sidebar with a manual field update form, a monthly calendar, and links to Other Tools (Post-Mortem Agent and Live Pricing Directory; links pending).
Pass and Closed-Lost projects are kept in the data but hidden on the board.

## Where things run

| Host | URL | State (Dec 16, 2026) |
|---|---|---|
| GitHub Pages | https://reedma1.github.io/happe-bid-board/ | The Teams tab today. Read-only: shared edit controls are hidden, and the interest toggle is saved only in that browser ("Saved on this device only"). |
| Cloudflare Pages | https://happe-bid-board.pages.dev | Behind Cloudflare Access (emailed one-time code). Signed-in editors can save interest, milestones, jobs and to-do changes for everyone. |

Switching the Teams tab from GitHub Pages to Cloudflare waits for Mark's OK.

## Repository layout

The repo root is the GitHub Pages root. Anything committed here can be fetched from the public Pages URL, including the docs and source folders below. That is fine for source, but do not commit secrets or the pipeline workbook.

| Path | What it is |
|---|---|
| `index.html`, `app.js`, `styles.css`, `assets/logo.png`, `data/board-data.json` | The live site files served by GitHub Pages. |
| `source-data/` | Source JSON files: `updates.json` (+ `updates.lock.json`), `calendar.json`, `milestones.json`, `todos.json`, `links.json`. `edits.json` appears once board edits are folded in. Named `source-data/` because `data/` on the site holds the generated `board-data.json`. |
| `scripts/` | Build, validation, workbook sync, D1 pull, checks and tests. |
| `functions/api/` | Cloudflare Pages Functions: `edit.js` (POST `/api/edit`, GET `/api/edits`) and `health.js` (GET `/api/health`). |
| `cloudflare/` | `make_deploy.py` and `deploy_body.js` (generate `_worker.js` and the deploy payload), the generated `_worker.js`, and setup notes. The generated `deploy_code.js` payload is not committed; regenerate it. |
| `docs/ARCHITECTURE.md` | How the board is built: data sources, build, hosts, D1 store, API, editor mapping. |
| `docs/OPERATIONS.md` | How it is run: the 9 AM weekday refresh, pulling D1 edits, redeploying Cloudflare, checks and tests, hard rules, open items. |

On the build box the working copy is `/workspace/bid-board/`. There the source JSON files live in `data/`, next to the generated `board-data.json`, because the scripts read `data/`. The pipeline workbook copy is in `source/` on the box and is **not** in this repo (it has an estimated-value column and a contacts sheet).

## Quick start (build box)

```bash
# in the repo checkout, first copy the sources to where the scripts expect them
mkdir -p data source && cp source-data/*.json data/
# put the pipeline workbook at source/Central-Iowa-Project-Pipeline.xlsx
python3 scripts/build_board.py          # writes data/board-data.json
python3 scripts/verify_render.py        # local render checks
```

See `docs/OPERATIONS.md` for the full flow.

## Bid packages

`data/bid-packages.json` drives the Bid packages section: per active (Pursue) job, its packages, subs invited and quote status. It is hand-kept and separate from `board-data.json`, so a workbook refresh never overwrites it. Link a job to the board with `project_id` (the project's `id` in `board-data.json`). No dollar amounts.

Subs added and quote marks made on the page save in that browser only. Use "Copy as JSON" and fold them into the file to share them.
