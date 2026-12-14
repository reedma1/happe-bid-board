# happe-bid-board

This repository hosts the static Happe Commercial Pre-Con Bid Board for Microsoft Teams.

GitHub Pages serves the site from the root of `main` (`/`).

## Bid packages

`data/bid-packages.json` drives the Bid packages section: per active (Pursue) job, its packages, subs invited and quote status. It is hand-kept and separate from `board-data.json`, so a workbook refresh never overwrites it. Link a job to the board with `project_id` (the project's `id` in `board-data.json`). No dollar amounts.

Subs added and quote marks made on the page save in that browser only. Use "Copy as JSON" and fold them into the file to share them.
