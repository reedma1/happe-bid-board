# Estimating: active project setup, logs, templates, and tracking

Draft, Dec 16, 2026. How Happe Commercial runs an active bid from folder setup to the owner estimate, and how that ties to the Bid Board.
This is a working draft. Items marked **TODO** are not built or not decided yet.

## The flow at a glance

1. Lead moves to **Pursue** on the Bid Board.
2. Set up the **active bid folder** from `New Project Startup`.
3. Write up the project, split scope into **bid packages**, issue RFPs.
4. Track every invite and response in the **bid tracker**.
5. Level received quotes in the **bid leveling sheet** and pick the awarded vendor per package.
6. Awarded numbers flow into the **owner estimate**, which keeps a running total.
7. Keep a short **log** of what changed, then submit.

## 1. Active bid folder

One folder per job under:

`...\Happe Commercial - Operations\Business Development\02 - Active Bids\<job #> - <job name>\`

Job number rule: 100 + the 4-digit bid due date (MMDD). Example: Vista Drive Quiznos TI, due 12/22, is `1001222`.

Start every job by copying `02 - Active Bids\New Project Startup\`. It holds:

| Folder | What goes in it |
|---|---|
| `01 - Project Info` | Invitation to bid, Exhibit A scope, the project write-up |
| `02 - Drawings` | Plan set (Exhibit B) |
| `03 - Specs` | Spec book |
| `04 - Bid Packages` | One subfolder per package, named `<CSI code> - <trade>` (for example `095100 - Acoustic Ceilings`). Each holds the RFP PDF, `Invited Subcontractors.txt` and `Backup-Drafts\`. Copy `XXXXXX - Template Folder` to start a new one. |
| `05 - Quotes` | Sub quotes as received, the bid tracker, the leveling sheet |
| `06 - Owner Estimate` | Owner estimate and general conditions calculator |
| `Templates` | Starting files (below) |

Plans and specs are also loaded in Notch under `02 - Bidding`. RFP copies go in Notch `04 - Contractor RFP's`.

## 2. Templates

All in `New Project Startup\Templates\`:

| Template | Where it goes | State today |
|---|---|---|
| `Project Info & Writeup\VC0042_Project_Writeup.docx` | `01 - Project Info` | Example write-up from Quiznos, used as the pattern |
| `Bid Package Subfolder Attachments\Invited Subcontractors.txt` | each `04 - Bid Packages\<CSI>` folder | Empty starter, one email per line |
| `Quotes Subfolder Attachments\Bid Tracker Template.xlsx` | `05 - Quotes` | Still holds Roland-Story data. Tabs: Summary, Invites. **TODO:** replace with a blank copy of the simpler Quiznos layout (section 3). |
| `Quotes Subfolder Attachments\Bid Leveling Template.xlsx` | `05 - Quotes` | Still holds Roland-Story data. Tabs: Leveling Summary plus one tab per package. **TODO:** add awarded-vendor select and owner estimate link (section 4). |
| `Owner Estimate Attachments\Owner Estimate Template.xlsx` | `06 - Owner Estimate` | Tabs: Building (cost code lines, Budget, Contractor) and Control Estimate By Division (sums Building by CSI division) |
| `Owner Estimate Attachments\General Conditions Calculator Template.xlsx` | `06 - Owner Estimate` | 2026 GC/GR budget by salary and expense lines |

Each template folder has an empty `Process.MD.txt`. **TODO:** fill each one with the matching section of this doc so the SOP sits next to the file.

## 3. Bid tracker (one per job)

Purpose: who we asked, who answered, who we are still waiting on. Clean and high level. No leveling detail here.

Model: `05 - Quotes\1001222 Quiznos - Bid Tracker.xlsx` (built Dec 16).

**Tracker tab**, one row per company per package:

| Column | Notes |
|---|---|
| Package | `BP-01`, `BP-02`, ... |
| Company | `Not on file` if unknown, with a note to confirm |
| Contact | Name |
| Email | From `Invited Subcontractors.txt` |
| Status | `No Response`, `Quote Received`, or other reply |
| Bid Amount | Number only when a quote is in |
| Notes | Short. Put the dollar value and anything missing here (for example "tile material not included") |

**Summary tab**, one row per package, all formulas off the Tracker tab: Companies Invited, Responded, Waiting On, Quotes In, Low Bid, Notes. Below it, a "Not heard back yet" list by package for follow-up calls.

Header lines carry the sub bid due date, owner bid due date and the last updated date.

Rules:
- One line per contact. Keep notes to one sentence.
- Update the "Updated" date every time.
- Claude can review the tracker and flag who to chase. Mark decides who gets called.

## 4. Bid leveling sheet (one per job)

Purpose: compare quotes on the same scope, add plugs for gaps, and pick the number we carry.

Today's layout (Roland-Story, in the template):
- One tab per package. Rows are RFP scope items with a Ref and Source (RFP, Add 1, sheet number). Each bidder gets an `Incl` column (Y, N, ?) and an `Adj $` column for the plug that levels them. A `Plug - EST` column holds Happe's own number.
- **Leveling Summary** tab: bids in, low leveled bidder, low leveled total, Carry, and status / who to chase.

Planned changes (**TODO**, not built):
- **Awarded vendor select** per package: a dropdown of that package's bidders. Picking one pulls that bidder's leveled total into the Carry column, in place of the automatic low bid.
- **Zeros, not blanks**: a package with no number yet carries `0` so totals still add.
- **Plug numbers** from the Live Pricing Directory later, for packages with no bids. The directory link on the board is still a placeholder.

## 5. Owner estimate (one per job)

- Each package's Carry links into the matching cost code line on the Building tab (Budget column, with the awarded contractor in the Contractor column).
- Control Estimate By Division rolls those up by CSI division, so the estimate shows a running total from received numbers as they come in.
- General conditions come from the GC calculator.
- **TODO:** decide which Building rows each package maps to (one cost code or several) and build the links. No live link between leveling and the owner estimate exists yet.

## 6. Logs

Keep it short. One dated line per real change: RFP sent, quote received, plug changed, vendor picked, number sent to owner.

- **TODO:** pick one home for the job log. Options: a Log tab in the bid tracker, a note in the work Obsidian vault (`Happe Commercial Brain`, `_agents/` folder), or Field Updates on the Bid Board. Not decided.

## 7. Bid Board link

What exists today (verified in this repo, see [ARCHITECTURE.md](ARCHITECTURE.md) and [OPERATIONS.md](OPERATIONS.md)):

- Two hosts serve the same static board. GitHub Pages (https://reedma1.github.io/happe-bid-board/) is the Teams tab and is read-only. Cloudflare Pages (https://happe-bid-board.pages.dev) sits behind Cloudflare Access with an emailed one-time code.
- On Cloudflare, signed-in editors (Mark, Scott and Mark's Gmail; Tim not added) can save interest, milestones, added jobs and to-dos. Edits go to a D1 database (`happe-bid-board-edits`) through `/api/edit`. Rows are append-only.
- A weekday 9 AM refresh rebuilds `data/board-data.json` from the pipeline workbook, `source-data/*.json` and pulled D1 edits, then redeploys Cloudflare. GitHub Pages publishes only with Mark's OK.
- Setup notes are in `cloudflare/` (Dec 15 to 16). Commits are by a Cursor agent. This repo does not say which agent runs the refresh or who owns the Cloudflare account day to day.
- [PR 2](https://github.com/reedma1/happe-bid-board/pull/2) (open) adds a Bid Packages section: per job dates and tallies, per package trade, status, subs and quote status, from a hand-kept `data/bid-packages.json`. No dollar amounts.

How estimating should tie in (proposed, not built):
- The board shows **status and counts only**: packages, invited, responded, quotes in, next due date. Dollar values stay in the tracker, leveling sheet and estimate. This matches the board's existing rule against showing bid numbers.
- Source for those counts: the bid tracker Summary tab per job, in place of hand-editing `bid-packages.json`.

Gaps:
- No automated path from the bid tracker workbook to the board. `bid-packages.json` is hand-kept, and PR 2 is not merged.
- The refresh reads the pipeline workbook only. It does not read `02 - Active Bids`.
- Sub and quote marks on the board save in the browser only. D1 edit types do not cover bid packages.
- Grok's side of the Cloudflare setup is not written down here. Asked for in [groky-claude-hub issue 12](https://github.com/reedma1/groky-claude-hub/issues/12). **TODO:** link Grok's write-up here once posted.

## 8. Claude and Grok handoff

Placeholder. Mark is wiring the shared handoff first. Nothing here is adopted yet.
