# PeopleList and PaperList exports

Branch: `codex/adminbot-daily-sheet-export`. The snapshot generator and operator refresh script are synthetic-tested and installed in Ayush's Aurora home. A daily Aurora cron job runs at 00:00 UTC (05:30 IST), independently of the Mac.

The existing [Contact Spreadsheet](https://docs.google.com/spreadsheets/d/1ZqdaRzev6fFHxGbaAn_NDAPgv-Wi-hklHrT5jB68m68/edit#gid=1516467851) now ends with `PeopleList` and `PaperList`. Both whole tabs are protected: the AdminBot account may update the exports, and the workbook owner retains Google's inherent editing rights. Other users may view/export these tabs but cannot edit their cells. Existing workbook sharing remains unchanged, including link access; protection is not a confidentiality boundary. The existing tabs and importer are unchanged. Neither export tab is an import source. The initially created separate workbook was moved to trash after the two native copies were verified in this workbook.

Verified database refresh on October 1, 2026 (September 30, 21:18:22 UTC): PeopleList contains all 189 database members and 131 columns. PaperList contains 187 database papers with 42 columns: review status, recorded missing/invalid artifacts, acceptance details, review-ready and project-start dates, stage, venue, recorded owner/deadline/action details, links, review checks, feedback givers, all recorded artifact statuses and authors. Both exports come directly from one read-only snapshot of `/w/406/adminbot/state/adminbot.sqlite`; neither depends on the Members tab. Missing fields remain blank. Activity counts come from recorded database rows, and paper associations use explicit member IDs. Embedded profile images that exceed Google's 50,000-character cell limit are replaced with an explicit omission marker; other oversized cells stop publication. Auth secrets are never selected or exported.

The first 23 PeopleList columns follow `PEOPLE_PRIORITY`, starting with name and ending with `search`; the remainder keep their order behind one collapsible column group (the [+] above the header), collapsed when the group is first made and left as the viewer set it afterwards. Both tabs freeze exactly one row and one column. PeopleList's frozen name column is 170 pixels wide, bold and wrapped, so it fits a phone screen. `search` joins name, preferred name, ID, emails, member type, role, affiliation, city, location, research branch and topics, projects, and authored paper titles with venues (deduplicated, at most 4,000 characters), so Ctrl-F or a mobile filter finds a person by any of them; it is clipped in small grey text. PeopleList also has a `Full members` view (member_type contains "full"); the default view still shows everyone. PaperList's non-core columns sit behind the same kind of collapsible group, and its frozen title is 260 pixels wide. PaperList uses a native slate-blue table header, subtle alternating rows, Arial text and bold progress stages. Artifact summaries are 320, authors 400 and other review columns 180 (IDs 160), with 36-pixel headers and 72-pixel data rows. IDs are muted and clipped; titles/authors wrap. Long author lists remain intact in their cells even when the overview row cannot display every line. Columns with no nonblank paper values are hidden on every refresh and automatically shown once populated; recorded zero/false values count as data. This layout is applied on each refresh. Protection and values remain intact.

Both exports are native Google Sheets tables named `PeopleList` and `PaperList`, with visible table-name bars, column menus, native Views controls and status/stage dropdown chips. Legacy basic filters and standalone banding were removed during conversion, without deleting data. Each daily refresh resizes the same table IDs and preserves table headers, rather than recreating tables. Text fields remain text; dropdown options reflect recorded nonempty values. The existing named `PeopleList sort and filter` / `PaperList sort and filter` views are preserved. PaperList also has table-backed `By stage` and `By venue` views visible in its native Views menu; range-backed versions are replaced once because Sheets does not convert their table association in place. Use a personal/temporary view for sorting protected data without changing the shared export.

PaperList begins with ID, title and PI review status, immediately followed by accepted year, accepted venue, acceptance notification date, review-ready date and explicit project start date; all remaining fields follow. Completely empty columns remain hidden. PaperList's default rows sort by recorded accepted year descending, acceptance notification date descending, review-ready timestamp ascending, then explicit project start date ascending. Unknown dates sort last at each level. The user restored this order after trying review-first grouping. Recorded acceptance years remain unverified as actual acceptance versus conference years; no source records were changed. `started_on` is never replaced with database creation time. Notification dates are currently absent from the database and remain blank; no actual acceptance date is inferred. No venue/year/decision is inferred from affiliation, titles or conference targets.

PI review readiness follows the existing PaperFlow gate: authors' acknowledgment and the arXiv Drive PDF must be provided/waived, with PI approval still unsettled. Its date comes from the acknowledgment evidence. Missing and invalid summaries describe **recorded slot statuses only**, not a claim that every unrecorded task is complete. Unknown statuses show `not recorded`; supplied/waived statuses remain distinct. Slot payloads, passwords and sharing credentials are never selected. The link columns cover drafts, Overleaf projects, PDFs, submission pages, arXiv, project folders, brainstorming documents, GitHub, slides, posters, talk videos, legacy rebuttal documents and recorded social drafts/posts. Supplied slot URLs take precedence over legacy artifact fields; invalid slots suppress their link fallback. Missing source URLs remain blank and their columns stay hidden. Link-slot URL reads are allowlisted and exclude sharing/credential slots. All exported links are HTTPS, exclude credential-bearing URLs, and use native clickable link formatting. Overleaf token-sharing URLs are omitted. The same daily job preserves these review columns, default row order, views and formatting.

Run `scripts/adminbot-sheet-export.py --full-people` on Aurora against the configured database for a full prepared snapshot. The generator performs no Google writes. The legacy `--people-export` option can reorder an existing export, and the default mode provides a small allowlist; neither is used by the daily job. `scripts/adminbot-sheet-refresh.py` is the separately authorized operator delivery entry point. It checks the exact Google writer, destination tab IDs and whole-tab protection before publishing. Never copy live rows to a personal machine.

Before contacting Google, the refresh also checks the SQLite database and its WAL modification
times. If neither has received a write in 24 hours, it refuses to publish. This prevents a
retired database from overwriting live AdminBot member changes; it does not make that database
current. The Aurora export cron was paused on December 8, 2026 after its configured database
stopped changing on November 27. Keep it paused until the export reads the current production
ledger and a fresh snapshot has been checked against live AdminBot records. A status-only
correction to a protected PeopleList row must be made by the designated Google writer while
the export is paused.

Delivery uses one Sheets `spreadsheets.batchUpdate` request to clear old **values** and write both snapshots with literal `stringValue` cells atomically, preserving formatting and protection. Deleted rows cannot linger, and formula-looking text cannot execute. Empty datasets, duplicate IDs, unexpected headers and oversized cells are rejected before writing. Exact readback is compared with the database snapshot before recording a success timestamp. A rejected atomic update leaves the previous export intact; a readback failure records no new success timestamp.

The `# adminbot-protected-sheet-export` cron job runs as `nangia`, uses the authorized AdminBot Google identity, a nonblocking `flock`, and a 300-second timeout. Existing cron lines were preserved and the new line read back exactly once. Code, destination metadata, success metadata and count/error-only logs live under `/h/405/nangia/` with private permissions. Google credentials remain in the private on-host keyring; the job reads only Google account/keyring settings from the approved AdminBot environment file. It requires these existing permissions and Google's APIs to remain available. There is no spreadsheet-to-database path and no Mac runtime dependency.

Destination ID: `1ZqdaRzev6fFHxGbaAn_NDAPgv-Wi-hklHrT5jB68m68`. Sheet IDs: PeopleList `1516467851`, PaperList `451795742`. Both snapshots were compared against database values, whole-tab protection and one-row/one-column freezing were checked, and their position as the final two tabs was verified. Next scheduled run after installation: October 1, 2026, 00:00 UTC (05:30 IST). No sharing invitation emails were sent.

Regression check:

```sh
python3 scripts/adminbot-sheet-export-test.py
```

## Going attendees (October 3, 2026)

PaperList now appends column AQ, `going_attendees`. It lists the recorded `attending=yes`
people for each paper alphabetically, deduplicated by member/attendee identity. It does
not infer attendance from authors, acceptance, unknown answers or an absent row.
This column participates in the same daily atomic snapshot, formatting and readback
verification. The existing authors column remains unchanged. Deduplicate people across
papers when planning a conference, and confirm lodging requests and stay dates separately;
a Going name is not a confirmed Airbnb bed request.

The manual refresh on October 3 at 08:44:49 UTC succeeded with 220 people and 192 papers.
Native readback confirmed AQ and the recorded EMNLP/NeurIPS Going names. No member,
paper or attendance records were changed.

Going attendees is immediately after started_on (column I), and this order is regenerated by the daily export.

## People and paper review views (October 9, 2026)

PeopleList now defaults to oldest recorded join date/month first, with missing or invalid
dates last; database creation is never substituted for joining. Membership type remains
the recorded value. Native views offer joined-date sorting, membership type, Slack active
channel, and inactive-member review. The inactive view uses explicit inactive/alumni/removed
status or alumni membership; it never infers inactivity from login or message frequency.

`slack_active` means membership in `jinesis-active`, from the member's recorded channel
list: `Recorded yes`, `Recorded no`, or `Unknown` when channel evidence or Slack identity
is missing. This is not live presence and does not assert that stored channel evidence is
fresh. The export does not add or remove Slack members.

PaperList has a recorded `review_category` column and view for ARR/arXiv/camera-ready
feedback and the recorded venue (including NeurIPS when explicitly stored). Empty category
remains blank. The early draft/Overleaf project link remains clickable without requiring PI
readiness. These protected exports remain one-way; category or link changes are made in
AdminBot, not through export cells. No paper type, acceptance or approval is invented.

Join dates use YYYY-MM-DD, YYYY-MM or YYYY according to recorded precision. Clear English month formats are normalized. Ambiguous or implausible values remain blank in join_date, with their original value in join_date_basis for review; no live member records are changed.

PaperList refreshes pi_review_status from stored PaperFlow slots on every export, never from a sheet edit. Provided PI approval reads Approved; waived approval stays explicitly Approval waived. Missing/unknown approval is never presented as approved. Ready papers awaiting approval come first, oldest wait first. Use Awaiting PI approval for the pending-only queue or By PI approval to group all states. This is a refreshed daily snapshot, not a live subscription; feedback requests remain separate from permission to publish.

Review categories normalize known venue spellings, remove years from known categories, deduplicate recorded feedback/venue labels, and use Not recorded for missing evidence. Unfamiliar venue text is preserved; source venue/year records are unchanged.

The early review_ready_date position is now overleaf_edit_link (edit evidence only, existing URL safety applies). review_ready_date remains later in the export for oldest-wait approval sorting. View-only links remain in overleaf_link and are not mislabeled as edit links.

Pending feedback has separate feedback_review_status, pending_feedback_types, feedback_requested_date and feedback_manuscript_link columns. Awaiting PI feedback shows valid unreviewed ARR, arXiv and camera-ready requests, including revisions after a venue rejection; reviewed requests disappear from this view. Both pending queues sort oldest wait first. A rejection still prevents publication readiness. Only a safe URL from the oldest pending request is exported as a native hyperlink; credential-bearing links remain blank without hiding the pending status. Request prose and passwords are never exported.

## Paper state, conference, year and track from OpenReview (October 24, 2026)

PaperList gives each paper one `Paper state` value from `PAPER_STATE_RULES` in
`scripts/adminbot-sheet-export.py`: Accepted, Camera-ready due, Resubmitted after rejection,
Under review (no PI review), Under review, Desk rejected, Rejected, Withdrawn, Needs PI review,
On arXiv, arXiv planned, Not started, Writing, Unknown. `PI review` is still a separate column:
it says whether the PI owes a review. `Paper state` says where the paper stands.

`Conference`, `Year`, `Track` (Main, Findings, Workshop, Demo, Industry, Tutorial, Journal) and
`Presentation` (Oral, Spotlight, Poster) come from the PI's OpenReview whenever it knows the
paper, and from AdminBot only otherwise. A workshop at a named conference is filed under that
conference with Track Workshop, so the `Conference` filter shows all of that conference's papers.
`Source` says where those values came from, and flags an AdminBot venue that OpenReview
contradicts. `Submission history` lists every venue the paper went to
(`❌ ICLR 2026 → ⏳ ARR May 2026 → ✅ EMNLP 2026`).

Every OpenReview submission of a paper counts: a forum link, the same title, a title cut
short, a title with the same subtitle, or a renamed title that keeps all of its content words.
Renamed matches only apply to submissions no other paper claims by exact title. The latest
cycle decides the current state, and a conference acceptance outranks a later workshop run. A
rejection at the venue AdminBot calls accepted clears that acceptance. When OpenReview still
shows a submission under review but AdminBot records an acceptance at that same venue (demo and
workshop decisions are often mailed only to the submitter), the paper reads as accepted with
`(decision from AdminBot)`.

Overleaf `project/<id>/share#<token>` links are share links that anyone with the link can open.
They are not treated as invite-only project links.

Views `Blocked`, `By paper state`, `By year` and `By track` are added. Blocked reviews sort
first within their deadline or conference group.

## Tweet links and credits

PaperList's `tweet tags to copy` column sits immediately after Authors. Each refresh derives a
copyable block from the same read-only snapshot: the recorded public arXiv/OpenReview link,
GitHub link, and authors in their recorded order. Explicit author member IDs use the current
roster X profile; external authors can use their recorded author-link handle. Otherwise only
an exact, unique roster name is matched. Unknown or ambiguous handles stay as author names.
No username is guessed, and no email address or Overleaf capability link is put in this block.

The PI-supplied institution tags appear as **Affiliations** only on papers naming that PI as an
author. They are not a claim of paper-level funding or support. This column is a links/credits
block, not a generated scientific summary or a promise that the whole cell fits one tweet.
Review it before posting and split long credits across posts. Nothing posts automatically.
Edit the source profile/author links in AdminBot; protected PaperList cells are overwritten
by the next export. The refresh preserves the existing two-tab atomic write and protections.

Regression: `python3 scripts/adminbot-sheet-tweet-tags-test.py` and `python3 scripts/adminbot-sheet-export-test.py`.

## Recommendation-letter filter

The full PeopleList export includes `Recommendation letters (last 6 months / upcoming)` in
Research. It is recomputed from AdminBot's recorded recommendation-letter requests at each
snapshot; editing the sheet is not an input path.

- `Upcoming letter`: at least one explicit letter deadline is today or later, including beyond
  six months. Application deadlines are not used.
- `Recent request / letter`: a request was submitted, or an explicit letter deadline fell,
  within the last six calendar months through today. Dates use Toronto's snapshot date;
  month-end boundaries clamp to the last day of the month. Completed requests still count.
- `Unknown date`: a recorded request cannot be placed reliably because its submission or
  letter date is missing/invalid and no known date qualifies.
- `No matching request recorded`: no qualifying request is in this database. This does **not**
  mean the member does not want a letter or has not asked elsewhere.
- `Unknown — requests unavailable`: this snapshot has no logistics-request table.

Withdrawn and declined requests do not qualify. The column exports no school names,
application details, letter text, attachments or inferred intent. It does not decide eligibility
or send reminders. Unrecorded future plans remain unknown. A published column requires the
reviewed exporter to be installed and the existing authorized refresh job to succeed; a PR is
not proof the live sheet changed.

## Rec letters tab (November 19, 2026)

The refresh also writes a third protected tab, `Rec letters` (sheet ID `730514001`), right after PeopleList
and PaperList: one row per open recommendation letter, grouped by student, earliest letter deadline first
(`scripts/adminbot-letter-export.py`). It is its own batch, so a failure there is logged and recorded in the
status file without undoing the other two tabs. The tab was first built directly on Aurora and is now in the
repository; the installed copies match `main`.

An optional `letter_follows` object in the private destination config (`{"follower name": "leader name"}`,
lower case) keeps one student's rows right below another's. Names stay in that on-host file, never in this
public repository.

## Peer-Reviewed PaperAcceptance tab (November 19, 2026)

The refresh also owns the `Peer-Reviewed PaperAcceptance` tab (sheet ID `1274660812`; a different id can be
set as `acceptance_sheet_id` in the destination config). It keeps the lab's header,
`year | paper title | conference | authors | paper_link`, and lists every paper whose PaperList `Accepted` cell is
filled, so the year, conference and track are exactly the ones PaperList shows, OpenReview decisions included
(`scripts/adminbot-acceptance-export.py`, fed by `snapshot()['accepted']`).

- **Order:** newest year first (papers with no year last); within a year by conference, then main, Findings,
  demos, workshops, then title.
- **Look:** a heavy navy rule where each year starts and a light rule between conferences within a year; years
  centred, year and title bold. Each row is sized to its wrapped text (estimated from the column widths, since
  Sheets does not auto-fit rows written by the API), so long author lists are never clipped. Authors are one line,
  names separated by commas.
- **Conference cell:** `EMNLP`, `Findings of EMNLP`, `EMNLP System Demonstrations`; a workshop or a venue with no
  standard conference name is written as recorded, without its year or an `ARR Commitment` suffix (`REALM workshop @EMNLP`). A workshop at a
  named conference sorts with that conference.
- **paper_link:** the arXiv link, else the Drive PDF, after the same safe-link check as PaperList; blank when
  neither is recorded. Every cell is written as text.

It is its own batch, like the letters tab: a failure is logged as `FAIL acceptance export` and recorded under
`acceptances` in the status file without undoing the other tabs. The tab was made by people first, so the first
run adopts it: it adds the whole-tab protection, but only when the tab holds nothing beyond the header; typed rows
stop this tab's export rather than being overwritten. Afterwards a changed protection stops it, as on the other
tabs. The tab is found by sheet id, so renaming it is harmless.

Leave `ADMINBOT_ACCEPTANCE_SHEET_URL` unset in the service environment: the Mailing list tab's "Add rows" would
otherwise insert rows into a tab this export rewrites. **Copy rows** still works without it.

The PI's OpenReview notification e-mails are not read by the export (see the OpenReview results job); the
Aurora-only notifications reader was dropped when the installed copies were brought back to `main`.

## Subscription / financial support needs (November 20, 2026)

Members can register, on My Profile, costs they have paid and not been reimbursed for yet but plan
to claim: an AI agent or subscription, travel, or other. Each entry has a category, a rough amount
and currency (both optional), a description, and what the PI said when allowing it. The section
has its own Save button; it is not part of the autosaving profile form. The service stores the list
as `financial_support_needs` on the member record and serves it only to the member and admins, like
`personal_circumstances`. It is a registration for budgeting, not a reimbursement claim.

PeopleList shows it in a **Funding** section with two columns:

- `financial_support_needs`: one line per entry, for example
  `AI agent / subscription · USD 200 · Agent API credits · PI: "Yes, expense it"`. An entry without
  a recorded permission says `PI permission not recorded`.
- `financial_support_totals`: rough totals per category and currency. Entries without an amount
  are counted (`1 without an amount`) rather than read as zero. Currencies are never converted.

Neither column feeds the `search` cell.

## Private people workbook (December 4, 2026)

The PI asked for the 1:1 Drive folder links to stay off the shared list. The shared `PeopleList` no longer has the
`1:1 Drive folder` column (`PRIVATE_PEOPLE_FIELDS` in `adminbot-sheet-refresh.py`); the same run writes the full
PeopleList, folder links included, to a separate private workbook. Google Sheets shares whole workbooks, not tabs, so
a hidden or protected tab in the shared workbook would not keep the links private.

The private write is its own batch after the shared tabs: a problem there is logged as
`FAIL private people export` and recorded under `private_people` in the status file, and never undoes the shared
export. Before writing, the run lists the private workbook's Drive permissions and refuses to write if anyone with
the link or a whole domain can open it, including sharing inherited from its folder. It then checks the configured
tab ID and title, writes with the same requests and views as the shared PeopleList, and compares an exact readback.

Destination config keys: `private_people_spreadsheet_id` and `private_people_sheet_id` (tab titled `PeopleList`).
Without them the run skips the private write. The AdminBot Google account needs edit access to the workbook; viewers
are named people only. The workbook lives in a restricted subfolder of the Zhijing–Ayush 1:1 folder, because that
folder itself is shared by link.

## Deleting a member removes their PeopleList row (December 15, 2026)

While the export is paused, nothing else takes a deleted member off PeopleList, and the nightly
roster sync reads any row it cannot match to a record as a new person. So `DELETE
/lab/members/:id` now finds every PeopleList row that is that person (their id or a merged-away
id, or no id and one of their addresses) and deletes those rows in one approved
`sheet.delete_rows` action (policy T2 admin), approved by the maintainer who deleted the member.
Rows are deleted bottom-up in a single `spreadsheets.batchUpdate`, at most 20 per call, and never
the header row. The response carries `sheet: {status: done | skipped | failed, ...}`; a failed
sheet step leaves the record deleted and says which rows still need removing.

PaperList has no per-member rows: its author text comes from the paper records and changes only
when the export runs again.

A member who can still sign in is refused with 409 unless the maintainer passes `force`. From the
CLI: `adminbot call delete-lab-members-by-members-id MEMBER_ID --force true` (sent as
`?force=true`, since a DELETE carries no body there). On the website, the Members page asks a
second question naming the sign-in account, and only that yes sends `force`. The head-professor,
self-delete and last-maintainer refusals cannot be forced.
