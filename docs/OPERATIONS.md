# Operations

How the Bid Board is refreshed, deployed and checked, as of Dec 16, 2026.

## Hard rules

- Field Updates (`updates.json`) are **append-only**. Never edit or delete a past update. `updates.lock.json` makes the build fail if that happens.
- Board edits in `edits.json` and in D1 are append-only too. Never UPDATE or DELETE D1 rows.
- Never touch, change or run logic on the pricing directory, the post-mortem agent, or bid numbers and estimates. Only link out and show status.
- Never post messages or @mentions into Microsoft Teams.
- Never do takeoffs, draft sub or architect emails, or make bid recommendations.
- Publishing to GitHub Pages needs Mark Reed's direct approval in chat. An approval relayed by another agent is not enough.
- Work on Mark's always-on machines (MISSION-CONTROL, Reed family PC) or his laptop for the workbook pull, not ad hoc copies.

## 9 AM weekday refresh routine

Weekdays (Monday to Friday) at 9:00 AM CST.

1. **Workbook**: pull the Pipeline workbook from Mark's laptop into `source/Central-Iowa-Project-Pipeline.xlsx` on the box.
2. **D1 edits**: pull saved board edits from Cloudflare D1 (steps below) and append new ones to `data/edits.json`.
3. **Recaps**: if Mark or a superintendent posted a daily recap, add it to `updates.json` (append only) and add any new dates to `calendar.json` (no duplicates).
4. **Build**: `python3 scripts/build_board.py`. Check the printed counts.
5. **Checks**: run `verify_render.py` and `verify_edits.py` (below).
6. **Publish**:
   - Cloudflare: redeploy (below) so the Cloudflare board matches.
   - GitHub Pages: only after Mark approves publishing.
7. **Live check**: `python3 scripts/verify_live.py` against the live GitHub Pages board.
8. **No news**: if the refresh found nothing new, send Mark a short field-log ping asking whether any notes need to be added.

## Pulling D1 edits

The box has no Cloudflare token, so the rows come through the Cloudflare connector's `execute` tool.

1. Run this read-only query with `execute` and save the result to `cloudflare/d1-edits.json` (for example with `write_to_file`):

```js
async () => {
  const r = await cloudflare.request({ method: 'POST',
    path: `/accounts/${accountId}/d1/database/e18ee64d-8a39-489f-89a9-4e59818b8d64/query`,
    body: { sql: 'SELECT seq, id, ts, editor, type, project_key, fields_json FROM edits ORDER BY seq' } });
  return r.result[0].results;
}
```

2. `python3 scripts/pull_d1_edits.py cloudflare/d1-edits.json`
   It prints one line per row and a summary (`appended` / `duplicate` / `rejected`). Safe to run again: ids already in `data/edits.json` are skipped. Invalid rows are reported and skipped.
3. `python3 scripts/build_board.py`

Optional: `python3 scripts/sync_workbook.py` writes the effective state to `source/Central-Iowa-Project-Pipeline.board-synced.xlsx`.

## Redeploying Cloudflare

1. Build, then copy the site files into `publish/` (`index.html`, `app.js`, `styles.css`, `assets/logo.png`, `data/board-data.json`, `data/bid-packages.json`).
2. `pip install blake3` if it is not available (the generator uses it for Pages asset hashes; on the box a copy sits in `cloudflare/tools/py`).
3. `python3 cloudflare/make_deploy.py` regenerates `cloudflare/_worker.js` and `cloudflare/deploy_code.js`.
4. Run the contents of `cloudflare/deploy_code.js` as the `code` of the Cloudflare `execute` tool. It checks that the Access app covers both pages.dev hosts before uploading, uploads changed assets, and creates a production deployment with `_worker.js`.
5. Check the deployment: latest production deployment, stage `success`, `uses_functions: true`, and the `EDITS_DB` binding still present.
6. Signed-out curl check: every path on `happe-bid-board.pages.dev` and the deployment URL must return 302 to the Access login. Paths to check: `/`, `/index.html`, `/app.js`, `/styles.css`, `/data/board-data.json`, `/assets/logo.png`, `/api/health`, `/api/edits`, POST `/api/edit`.
7. D1 check (read-only): `SELECT COUNT(*) FROM edits` through the D1 query API.

Do not deploy around Access. There is no test path that bypasses the login; real click tests are done by Mark while signed in.

## Checks and tests

Run from the working copy root. The browser checks use Playwright with Google Chrome (`/usr/bin/google-chrome`).

| Command | What it checks |
|---|---|
| `python3 scripts/build_board.py` | Builds `data/board-data.json`; fails on an edited or removed past update or an invalid edit. |
| `python3 scripts/verify_render.py` | Local render: layout and section order, menu and calendar, sources and milestones, dates, last-3 updates toggle, To-Do, device-only interest toggle, mobile layout, no console errors, no outside requests. |
| `python3 scripts/verify_edits.py` | Edit controls without the API; with a mocked API, posting and overlay of interest, milestone, add job and to-do edits, reload persistence, failed save; scratch overlay and workbook sync. |
| `python3 scripts/test_overlay_parity.py` | The page's client-side overlay matches the build for the same edits, and folded edits are not applied twice. |
| `node --no-warnings scripts/test_edit_function.mjs` | `edit.js`, `health.js` and `_worker.js` against a mock D1 binding: validation, 401/405/503 cases, inserts with editor names, reading rows, append-only triggers. |
| `python3 scripts/verify_live.py` | The live GitHub Pages board renders and matches expectations. |
| `python3 scripts/apply_edit.py EDIT.json` | Append one validated edit to `data/edits.json` (prints `appended` or `duplicate`). |

`scripts/checks.py` holds the shared browser checks.

## Repository sync

Changes reach GitHub through a cloud agent that applies a payload of gzip+base64 file blocks, checks each file's size and SHA-256, and commits to `main`. Because the repo root is the Pages root, anything in `main` is served publicly.

The live site files on GitHub Pages are still the Dec 15 version from before the To-Do section. Publishing the newer board there waits for Mark's approval.

## Open items

- **Tim's email**: add Tim to the Access policy "Bid Board editors (Mark, Scott; add Tim here)". His email is still needed.
- **Teams tab sign-in**: Mark to test signing in to the Cloudflare board inside a Teams tab and report whether the login holds.
- **Switchover**: moving the Teams tab from GitHub Pages to Cloudflare Pages waits for Mark's OK. GitHub Pages stays up until Cloudflare is verified.
- **Real save test**: confirm signed-in clicks landed in D1.
- **BD brochure to-do**: owner is TBD.
