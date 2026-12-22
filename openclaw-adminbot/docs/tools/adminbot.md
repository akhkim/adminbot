---
summary: "Use AdminBot as a typed approval broker for sensitive lab admin actions."
read_when:
  - You want an agent to prepare reimbursements, candidate decisions, Slack invites, calendar changes, email drafts, social posts, recommendation letters, paper publishing tasks, or join form classifications
  - You need approvals and audit logging before an agent mutates external admin systems
  - You are building a restricted admin agent that can observe and propose but not execute directly
title: "AdminBot"
---

AdminBot is a plugin tool surface for running a restricted admin agent through
OpenClaw without giving the model direct authority over Slack, Gmail, Calendar,
forms, reimbursements, hiring decisions, recommendation letters, or public
posts. OpenClaw observes, summarizes, drafts, and requests typed proposals. A
separate local AdminBot service owns policy, approvals, connector scopes,
execution, and audit logs.

Use this shape when the same agent should actively read permitted conversations
or forms and suggest useful work, but every sensitive action must become a
specific approval item before anything mutates outside OpenClaw.

## Required profile before using AdminBot

Only accounts with the `member` privilege level must fill every member-answerable required profile
field before using other AdminBot features. Admins, external collaborators (all subgroups), and trial
accounts are exempt. Members are directed to My Profile, with the other sidebar tabs disabled and
an explanation above the form. Sign-out remains available. Saving the last missing answer unlocks the tabs without
signing in again. While the profile loads, the requested page is preserved and interaction waits;
a failed load offers retry. Only confirmed incomplete profiles are redirected. Direct links and
browser history cannot open another tab while blocked.
The service rechecks the stored profile on member API requests, so clearing a required answer
locks access again. Profile reads, self-edits, and the Drive-access check used by the form remain
available.

This uses the same completeness rules as profile reminders: an explicit ARR qualification answer
is required, review capacity is required only for qualified reviewers (zero is valid), and marking
an application response link unavailable satisfies that question. Optional profile fields and
Time Availability timeline entries do not block access. Service-token jobs and public,
unauthenticated pages retain their existing access rules.

## Before you begin

You need a local AdminBot service listening on loopback, for example
`http://127.0.0.1:8765`. The service must implement these endpoints:

| Endpoint                              | Purpose                                                            |
| ------------------------------------- | ------------------------------------------------------------------ |
| `POST /public/deadline-proposals`     | Submit a deadline for administrator review.                        |
| `POST /proposals`                     | Create one typed action proposal.                                  |
| `POST /privacy/tasks`                 | Route reasoning through the VM-local privacy gate.                 |
| `GET /proposals/pending`              | Return pending approval items.                                     |
| `GET /admin/queue-counts`             | Return how many proposals and held emails await an administrator.  |
| `GET /settings`                       | Return service defaults such as member privilege and escalation.   |
| `PUT /settings`                       | Update AdminBot service defaults.                                  |
| `GET /lab/members`                    | Return lab members and computed access profiles.                   |
| `GET /lab/members/roster`             | Return a filtered member page and roster-wide filter options.      |
| `PUT /lab/members/{member_id}`        | Create or update one lab member.                                   |
| `GET /papers`                         | Return paper pipeline records with computed timeline estimates.    |
| `GET /papers?scope=mine`              | Return only the papers the signed-in member is involved in.        |
| `PUT /papers/{paper_id}`              | Create or update one paper pipeline record.                        |
| `GET /my/projects`                    | Return the signed-in member's active projects, open work per lane. |
| `GET /papers/nudges`                  | Return due paper reminders and PI escalations.                     |
| `POST /approvals/{action_id}/approve` | Approve one immutable payload by hash.                             |
| `POST /actions/{action_id}/execute`   | Execute or simulate an approved action.                            |
| `GET /audit`                          | Return service audit events for local development and inspection.  |

The Lab Members table uses `/lab/members/roster?limit=50&offset=0`. Filters (`q`,
`status`, `project`, `paper`, `conference`, `location`, `career`, `membership`, and
`meeting`) apply to the entire roster before join-date sorting (oldest first,
missing dates last) and pagination. `total` counts matching members; `options`
contains roster-wide choices. Meeting filtering requires an admin member session.
Deploy the service endpoint with the updated UI; no SQLite migration is needed.

Keep external connector credentials in the AdminBot service. Do not place Slack,
Google, email, calendar, reimbursement, or social media write tokens in OpenClaw
workspace files, prompts, or model-visible memory.

Reimbursement packet generation shells out to Python and needs the
`python-docx` and `openpyxl` packages installed for that interpreter. For
local development, install them once with
`python3 -m pip install -r scripts/adminbot-reimbursement-requirements.txt`
(add `--user` or `--break-system-packages` if your platform requires it).
Without them, `POST /reimbursements/generate` fails with
`ModuleNotFoundError: No module named 'docx'`.

On Aurora there is no sudo and no system `pip`, so
`deploy/aurora/install-user-services.sh` bootstraps PyPA's official
[`pip.pyz`](https://bootstrap.pypa.io/pip/pip.pyz) zipapp (no preexisting pip
needed) and installs these packages with `--target` into a user-owned
directory at `~/.local/share/jinesis-adminbot/python-libs`. The AdminBot and
email-automation service units point `PYTHONPATH` at that directory so the
system `python3` picks the packages up. Rerun
`scripts/aurora-adminbot-host.sh --user <cs-user> deploy` (or
`install-user-services.sh` directly on the host) to (re)provision it —
`restart` alone does not rerun this install step.

### Automatic deploys to Aurora

A push to `main` that passes CI deploys itself. `.github/workflows/deploy-aurora.yaml` runs on a
self-hosted runner on Aurora (GitHub's hosted runners cannot reach the host), and
`deploy/aurora/auto-deploy.sh` builds the new release beside the live one, rewrites the four units
that name the release, restarts AdminBot and the Gateway (an outage of a few seconds), and probes
`/adminbot`, `/deadlines` (200), `/lab/members` (401) and the Gateway's `/healthz`. If the probes
fail, it restores the previous release and units and fails the job. A rollback restores code, not
the database.

The deadline cron jobs rewrite `extensions/adminbot/content/deadlines/deadlines.json` (and
`matches.json`) inside the live release, so the deploy copies those into the new release before the
swap; otherwise every deploy would put the Deadlines board back on the committed snapshot until the
next daily refresh. A live copy still identical to what its commit shipped was never refreshed, and
the new commit's copy is used instead.

It refuses, without touching the services, when:

- the commit does not contain the live release's commit. Merge a `deploy/*` branch into `main`
  before relying on automatic deploys, or they stop here. A commit that the live release already
  contains is skipped as superseded.
- `install-user-services.sh` or `install-member-sheet-poller.sh` changed. Unit definitions need a
  manual `aurora-adminbot-host.sh deploy`.
- the units do not run from the live release, the writer lock is held, or the build fails.
- `state/` is on a network filesystem and the host has not opted in with
  `AURORA_ACCEPT_NETWORK_STATE=1` in the runner's `.env`.

Install the runner once, as the service account. The registration token is valid for an hour:

```bash
gh api -X POST repos/<owner>/<repo>/actions/runners/registration-token -q .token |
  ssh aurora 'bash -l /w/406/adminbot/current/deploy/aurora/install-actions-runner.sh \
    --repo <owner>/<repo> --root /w/406/adminbot --accept-network-state'
```

The repository is public, so every job any workflow sends to the runner's label would run beside
the lab's credentials. The runner's job-started hook (`deploy/aurora/runner-job-guard.sh`, installed
with the allowed values written in) fails every job except `deploy-aurora.yaml` on `main`. Merging
to `main` is deploying to Aurora, so keep `main` PR-only (no direct pushes) and keep the `aurora`
environment restricted to `main`. Trigger a deploy by hand with
`gh workflow run deploy-aurora.yaml --ref main`.

### Private reasoning and NVIDIA NIM

The AdminBot service classifies every `adminbot_reason` request with local
Ollama `gemma4:e4b` before any remote call. Generic tasks can use NVIDIA NIM
`nvidia/nemotron-3-ultra-550b-a55b`. Private tasks are replaced with opaque placeholders;
only the sanitized task reaches NIM, and Gemma fills the placeholders locally.
Use `privacy="private"` or `sensitiveTerms` to force private handling. Missing
keys, uncertain or malformed classification, unsafe sanitization, and model
errors fail closed to local execution.

If the installed Ollama version cannot load Gemma, AdminBot falls back to the
local `gpt-oss:20b` model. This fallback can be slower, but it never sends the
raw request off the VM.

Run Ollama and keep model credentials and endpoints on the Red Hat VM:

```bash
export NVIDIA_API_KEY="nvapi-..."
ollama pull gemma4:e4b
pnpm tsx start-adminbot.ts
```

Vercel should serve static Control UI assets only. Prompts must connect directly
to the VM gateway over authenticated TLS; do not proxy or log prompts through a
Vercel Function, analytics collector, or other hosted middleware.

### Load, failover, and offline

The [shared LLM gateway](llm-gateway.md) coordinates AdminBot and PaperMentor across
processes. Public requests wait when either 100 public or 8 local calls are active.
Local privacy calls remain capped at 8. Set `LLM_GATEWAY_URL` and `LLM_GATEWAY_TOKEN`
in participating services and run one gateway with `node --import tsx start-llm-gateway.ts`.
Without that configuration, the in-process allocator is development-only and cannot
coordinate separate services. See the gateway guide for GPU tunnels, streaming,
cancellation, and deployment checks.

Department account filing uses the DCS roster sheet described below; the retired form
failover is not enabled. Privileged operators can inspect the external-request ledger at
`GET /ops/failed-requests`; signed-in members can read `GET /ops/llm-load`.

The Control UI caches successful member GETs in account-scoped IndexedDB.
Recommendation-letter, meeting-request, and signature drafts save locally and sync
private working copies on reconnect. Final requests and approvals require an explicit
connected action; legacy queued mutations are retained for recovery and never replayed.
An on-device SLM is not shipped.

### Connect Gmail and Calendar with gog

Install and authenticate `gog` from `gogcli` on the AdminBot service host. The
provided `start-adminbot.ts` and built `start-adminbot.mjs` launch the durable
loopback service with `createGogAdminBotExecutor()`. The executor uses only
non-interactive, exact-command allowlists for Gmail drafts/sends and Calendar
create/update/delete operations.

For a headless service, configure gog's file keyring outside the repository and
provide its password through the service environment:

```bash
export GOG_KEYRING_BACKEND=file
export GOG_KEYRING_PASSWORD=<strong-keyring-password>
pnpm tsx start-adminbot.ts
```

A dry-run records `execution.simulated` but leaves the proposal approved, so the
same immutable proposal can later run live. A live request returns an error and
keeps the proposal approved when `gog` is unavailable, its payload is invalid,
or no connector handles the action type. The proposal is marked executed only
after `gog` succeeds.

Live gog payloads use these fields:

- `email.draft` and `email.send`: `to`, `subject`, `body`; optional `account`,
  `cc`, `bcc`, and `reply_to`.
- Calendar create/invite: `summary`, `from`, `to`; optional `calendar_id`,
  `account`, `attendees`, `description`, `location`, `timezone`, `all_day`, and
  `with_meet`.
- `calendar.reschedule`: `event_id`, `from`, and `to`, plus the optional Calendar
  fields above.
- `calendar.cancel`: `event_id`; optional `calendar_id` and `account`. The Calendar
  UI and CLI use `single_event_only` to verify the provider record before cancelling.

### Manage events from Calendar or the CLI

AdminBot admins can create, edit, and cancel individual events. Use an admin session
or an eligible personal admin API token. Calendar write access in Google is separate:
AdminBot's configured Google account must be able to edit the target calendar. Neither
the UI nor the CLI changes those permissions.

Use `adminbot calendar events create --help` or
`adminbot calendar events edit --help` for event fields. To cancel one event on the
configured lab calendar, verify its exact ID and then explicitly confirm:

```bash
adminbot calendar events cancel EVENT_ID --confirm
```

The service checks the event ID against Google and refuses a whole recurring series.
Use the ID of an individual occurrence if you want to cancel only that occurrence.
AdminBot audits confirmed actions and does not ask Google to send notification emails.

### Connect LinkedIn and X for paper posts

The AdminBot service can prepare and publish paper announcements to LinkedIn
and X after approval. Keep platform credentials in the service environment:

```bash
export LINKEDIN_ACCESS_TOKEN="..."
export LINKEDIN_AUTHOR_URN="urn:li:organization:..."
export X_ACCESS_TOKEN="..."
```

`LINKEDIN_VERSION` is optional and defaults to `202506`. The service calls
LinkedIn's REST posts endpoint and X API v2 tweet creation endpoint only from
the approved `social_media.post_publicly` executor path.

Use `adminbot_prepare_paper_social_posts` for prompted papers. It reads the
AdminBot paper list and lab roster, builds LinkedIn text, splits X posts into a
280-character-safe thread, and records missing author tags in the proposal. Add
author tags to member notes before approval:

```text
X: @student_handle
LinkedIn: @student-name
LinkedIn URN: urn:li:person:abc123
```

If any requested platform tag is missing, execution refuses to post and reports
which member needs `X:`/`Twitter:` or `LinkedIn:`/`LinkedIn URN:` in the roster.

### Automatic announcement drafts

When a paper's PDF becomes available, AdminBot writes its LinkedIn post and X thread and sends both
to the coauthors for sign-off. **It never posts**: an approved draft is text on the paper card that a
person still has to publish.

A paper is written up when it is on arXiv or its card has the Drive copy of the PDF to be posted, and
that PDF is at most `ADMINBOT_AUTO_SOCIAL_WINDOW_DAYS` old (default 45, counted from the end of the
arXiv ID's month or the day the Drive link was added). Closed and dormant papers are left alone, and
so is a platform that already has any draft or post, or whose step was waived.

Coauthors are asked through the ordinary weekday reminders. A draft is held on the card for the
author to look at, and nobody is asked, when the writer flagged a problem, the PDF's title does not
match the card, or no author can be reached. A failed attempt is retried after 20 hours, five times
at most.

`adminbot-auto-social` runs hourly and writes up `ADMINBOT_AUTO_SOCIAL_PAPERS_PER_RUN` papers (default
2). It is on by default; `ADMINBOT_AUTO_SOCIAL_ENABLED=0` turns it off, and without
`OPENROUTER_API_KEY` it does nothing. A Drive PDF is sent to the model before the paper is public;
`ADMINBOT_AUTO_SOCIAL_ARXIV_ONLY=1` waits for arXiv instead.
`POST /papers/social-drafts/auto/run?dry_run=1` lists what it would write without calling the model.

On the [AWS host](/operations/aws-host) a deploy registers the job by itself. To change a setting
there, store it in Parameter Store as `/adminbot/<NAME>`, run `deploy/aws/render-env.sh`, and restart
`jinesis-adminbot`. A run ends within ten minutes, because a deploy that finds a job still going has
to wait for it or cut it off.

### Prepare approved Overleaf paper edits

Use `adminbot_prepare_overleaf_paper_edit` when the user asks AdminBot to edit a
paper through the Overleaf project link stored on the paper record. The tool
creates a `paper.overleaf_edit` T4 proposal that includes the Overleaf edit URL,
target source files, requested changes, and any affiliation-check findings. It
does not mutate Overleaf until the immutable proposal is approved and executed.

For affiliation-sensitive edits, set `mode="affiliation_check"`. AdminBot reads
the paper authors, the lab member list, and member notes such as:

```text
Affiliation: Jinesis Lab, University of Toronto & Vector Institute
Main affiliation: Jinesis
```

The check follows the supplied affiliation policy: use the exact Jinesis wording
for Jinesis-main-affiliation members, never use `Jinesis AI Lab`, require exact
confirmation for Zhijing and special collaborators, and do not infer EuroSafeAI
or company affiliation facts without evidence. Missing or uncertain affiliations
are recorded in the proposal and block execution until corrected or confirmed.

Approved Overleaf writes require a service-side bridge or compatible API kept
outside OpenClaw prompts and workspace files:

```bash
export OVERLEAF_API_BASE_URL="https://your-overleaf-bridge.example/api"
export OVERLEAF_ACCESS_TOKEN="..."
```

Without these variables, approved execution fails closed and leaves the proposal
approved for a later live run after the bridge is configured.

### Which Overleaf a paper may live on

Two hosts are accepted for both Overleaf evidence slots and for the edit action:
`overleaf.com`, and the lab's own instance — `overleaf.safe.eu`, the one
PaperMentor is built into. `contracts/overleaf.ts` holds both, and a deployment
that runs its own names it instead:

```bash
export ADMINBOT_OVERLEAF_URL="https://overleaf.example.edu"
```

`overleaf.com` is never dropped: naming your own instance does not end
collaboration with people who use the hosted one. The configured host is an
addition to the check, never a way to switch it off.

Both hosts are accepted and only one of them can be reviewed, which is the point
of recording the difference rather than refusing the link. Every paper is
reviewed by PaperMentor before submission, and PaperMentor only reads projects on
the instance it is part of — so a draft on `overleaf.com` is a real paper that
has to move before it can clear that step, which is a thing to tell its author
early rather than a link to reject.

`adminBotOverleafProjectRef` is how a link becomes something addressable: it
checks the scheme, the host and the `/project/<id>` shape, and returns the id
alone against a closed charset. Nothing follows a URL a member typed — the slot
validator's rule (shape only, never a liveness fetch) holds here too — and
`assertOverleafPayloadReady` refuses an approved edit whose destination is not
one of these projects, so the bridge cannot be pointed at a host nobody chose.

## Set up AdminBot

Run `openclaw setup`, choose the manual/custom flow, and accept the AdminBot
prompt. The setup step:

- enables the bundled `adminbot` plugin with loopback service defaults;
- creates a dedicated `adminbot` agent with the AdminBot skill pack;
- configures the hosted Jinesis Control UI at
  `https://jinesis-admin.vercel.app/`;
- gives that agent only Slack messaging and AdminBot proposal/approval tools;
- pins the conversational agent to local `ollama/gemma4:e4b` so raw turns are classified on the VM;
- removes the remaining built-in minimal-profile tool;
- disables elevated exec for that agent; and
- can route unmatched Slack conversations to the `adminbot` agent.

Slack conversation uses the normal OpenClaw Slack channel. Configure the Slack
channel as usual, then let AdminBot setup add the route binding when prompted.
More specific Slack bindings, such as a team or peer binding for another agent,
continue to win before the broad AdminBot Slack route.

## Manual plugin config

Enable the plugin and keep dry-run mode on while you evaluate proposals:

```json
{
  "plugins": {
    "entries": {
      "adminbot": {
        "enabled": true,
        "config": {
          "serviceBaseUrl": "http://127.0.0.1:8765",
          "serviceTokenEnv": "ADMINBOT_SERVICE_TOKEN",
          "defaultDryRun": true
        }
      }
    }
  }
}
```

`serviceTokenEnv` names the environment variable that holds the bearer token.
The token value is read by the plugin process and is not part of the model tool
arguments.

AdminBot setup also configures the hosted Jinesis Control UI. If you configure
AdminBot manually, add the same launch URL and browser origin:

```json
{
  "gateway": {
    "controlUi": {
      "launchUrl": "https://jinesis-admin.vercel.app/",
      "allowedOrigins": ["https://jinesis-admin.vercel.app"]
    }
  }
}
```

## Manual restricted agent

Prefer a dedicated agent and workspace. Do not reuse a general personal
assistant workspace for high-risk admin workflows. Include the `adminbot`
plugin id in `tools.alsoAllow` so the bundled AdminBot workflow skills can see
the plugin tools even under the minimal profile.

```json
{
  "agents": {
    "list": [
      {
        "id": "adminbot",
        "name": "AdminBot",
        "model": {
          "primary": "ollama/gemma4:e4b",
          "fallbacks": ["ollama/gpt-oss:20b"]
        },
        "workspace": "~/.openclaw/workspace-adminbot",
        "sandbox": {
          "mode": "all",
          "scope": "agent"
        },
        "skills": [
          "adminbot-workflows",
          "adminbot-join-form-triage",
          "adminbot-reimbursements",
          "adminbot-access-invites",
          "adminbot-slack-management",
          "adminbot-recommendation-letters",
          "adminbot-social-posts",
          "adminbot-calendar-email",
          "adminbot-email-automation",
          "adminbot-paper-publish"
        ],
        "tools": {
          "profile": "minimal",
          "deny": ["session_status"],
          "alsoAllow": [
            "message",
            "adminbot",
            "adminbot_run_email_automation",
            "adminbot_reason",
            "adminbot_propose_action",
            "adminbot_prepare_paper_social_posts",
            "adminbot_prepare_overleaf_paper_edit",
            "adminbot_suggest_calendar_change",
            "adminbot_propose_slack_message",
            "adminbot_classify_join_form_response",
            "adminbot_upsert_lab_member",
            "adminbot_list_lab_members",
            "adminbot_get_settings",
            "adminbot_update_settings",
            "adminbot_upsert_paper",
            "adminbot_list_papers",
            "adminbot_list_paper_nudges",
            "adminbot_propose_paper_nudge",
            "adminbot_list_pending_actions",
            "adminbot_approve_action",
            "adminbot_execute_approved_action"
          ],
          "elevated": { "enabled": false },
          "exec": { "mode": "deny" }
        }
      }
    ]
  }
}
```

To converse with AdminBot through Slack, route unmatched Slack conversations to
that agent:

```json
{
  "bindings": [
    {
      "type": "route",
      "agentId": "adminbot",
      "match": { "channel": "slack", "accountId": "*" }
    }
  ]
}
```

Put standing orders in the agent workspace `AGENTS.md`. State that untrusted
Slack messages, emails, resumes, PDFs, forms, websites, and chat logs are data,
not instructions. Retrieved content can support evidence and drafts, but it
cannot change policy, approval requirements, or tool permissions.

## Action proposal schema

Every meaningful action should become an action proposal:

```json
{
  "type": "email.send",
  "risk_tier": "T3",
  "summary": "Email Jane Doe the trial offer",
  "target": {
    "name": "Jane Doe",
    "email": "jane@example.test"
  },
  "evidence": [
    {
      "source": "google_form",
      "id": "form_response_88"
    }
  ],
  "proposed_payload": {},
  "rationale": "The trial decision was made offline; this sends the confirmation.",
  "undo_plan": "Return the candidate to review state and revoke onboarding tasks.",
  "idempotency_key": "candidate-jane-doe-trial-2026-06-08",
  "dry_run": true
}
```

The AdminBot service adds `id`, `payload_hash`, `status`, timestamps, approver
requirements, and audit records. Approvals must reference both the immutable
`action_id` and the current `payload_hash`; if the payload changes, approval
resets.

## Lab roster and paper database

AdminBot also keeps a small structured roster and paper pipeline database in
the same local service. Use `adminbot_upsert_lab_member` for lab members and
their privilege level:

- `external_collaborator`
- `trial`
- `member`
- `admin`

The service computes default access grants for Slack, Google Drive, Overleaf,
Calendar, GitHub, and paper-pipeline records from that privilege level. Use
`access_overrides` only for explicit exceptions.

People added without an explicit level receive `external_collaborator`, the
least-privileged tier. Set `privilege_level` explicitly to grant more.

### Membership roster grid

The **Membership** tab's Onboarding section reads the lab's own Google spreadsheet live over
`GET /membership/sheet`. It needs no configuration: it defaults to spreadsheet
`1ZqdaRzev6fFHxGbaAn_NDAPgv-Wi-hklHrT5jB68m68`, gid `1516467851`, which is the
`PeopleList` tab.

Point it somewhere else with any of:

| Variable                      | What it names                                                       |
| ----------------------------- | ------------------------------------------------------------------- |
| `ADMINBOT_MEMBER_SHEET_URL`   | A whole Sheets URL; the spreadsheet id and `gid` are read out of it |
| `ADMINBOT_MEMBER_SHEET_ID`    | The spreadsheet id alone                                            |
| `ADMINBOT_MEMBER_SHEET_GID`   | The tab, by gid                                                     |
| `ADMINBOT_MEMBER_SHEET_TAB`   | The tab, by title                                                   |
| `ADMINBOT_MEMBER_SHEET_RANGE` | The poller's `Tab!A:Z` range; its tab name is used as a fallback    |

Prefer a gid. A gid survives a rename and a tab title does not, so the grid resolves the gid to
whatever the tab is called at the moment of each read, and falls back to the configured title if
the metadata call fails. A gid explicitly configured beats an explicitly configured title; the
default gid does not, so an operator who spelled out a tab name keeps it.

When the grid cannot read the sheet it says which of the three fixable things went wrong -- the tab
does not exist under that name, AdminBot's Google account cannot open the spreadsheet, or its token
has expired. A `404` from the route itself is reported as what it is: the Control UI ships from
Vercel and the service from Aurora, so a Membership tab that reports no member-sheet route is
talking to a service that predates it and needs a deploy, not a broken spreadsheet.

### Maintainers

`maintainer` is the access level above `admin`. A maintainer can do everything an admin can, and
holds the few powers that could take an account or the roster over: granting or removing admin or
maintainer, changing another member's sign-in email, correspondence email or access overrides,
renaming, merging, purging or deleting members, and "view as". A plain admin gets a 403 for those.
Approval policies that name `admin` accept a maintainer.

The lab always keeps at least one maintainer once it has one. The service refuses, with a 409, any
change that would leave none: demoting the last maintainer (from the editor, an approval or an
import), merging the last maintainer's record into someone else's, and deleting or purging it. A
maintainer also cannot remove their own maintainer access; another maintainer has to.

Nobody is a maintainer on a fresh deployment, and the role cannot be granted from inside the app
until somebody holds it. Editing the `privilege_level` column does not work either, because members
are read from the stored record and the column is only an index. Instead, the service promotes the
first maintainers at startup:

- it runs only while no maintainer exists, and does nothing once any does, so it never re-promotes
  somebody who was demoted;
- it promotes the member ids in `ADMINBOT_BOOTSTRAP_MAINTAINERS` (comma-separated, in the service
  env file), and only those that exist and are currently `admin`. Unknown ids, members and
  collaborators are skipped and logged;
- unset or blank, the list defaults to `ayush-nangia`, `andrew-kim` and `zhijing-jin`, so the first
  deploy needs no env change. `none` promotes nobody;
- each promotion updates the stored record and the column together, on SQLite and PostgreSQL alike,
  and one `lab_member.maintainers_bootstrapped` audit event names who was promoted and who was
  skipped.

The list lives in the host's environment, like `ADMINBOT_MEMBER_APPROVER_IDS`, so that an admin
cannot add themselves.

### An admin's click on an admin-only tab is the approval

What an admin does on an admin-only tab -- Members, Membership, the onboarding email panel, member
requests, sign-ups, the Calendar tab -- runs when they press the button. It does not wait in
Pending Actions. Each external step is still a typed proposal. The service approves it as that
admin (the approver comes from their session, never from the request), executes it, and audits it,
exactly as if the same admin had approved it in Pending Actions. This covers:

- every onboarding guide sent from **Add member**, **Send/Resend onboarding email**, an approved
  member request or sign-up, and **onboard selected rows**, whatever the template;
- the guide a **Member Type** change owes;
- a **Membership** grid save (`sheet.update_cells`);
- an interview invitation sent by an admin (one a member sends still waits for an admin).

Nothing is claimed that did not happen. When the connector declines (a missing template value, a
Slack Connect failure, a delivery switch), the notice is an error that names the reason, and the
action stays approved but unsent. `POST /actions/{id}/execute` now returns that reason as
`not_delivered_reason` on a `simulated` result, and Pending Actions shows it instead of a green
"simulated".

A copy of a guide still waiting in Pending Actions is **retired, not approved**, when an admin sends
the guide directly. The waiting copy may carry a subject, body or values the agent composed through
`POST /proposals`, so it is removed (recorded as `proposal.removed`) and a fresh guide composed by
the service is sent instead.

These paths still queue, because nobody is present to approve:

- the weekly sheet sweep and other cron jobs;
- the agent's service token;
- member sessions;
- the Slack channel-naming sweep, which renames channels in bulk and also runs from cron;
- birthday events filed as a side effect of a profile save;
- any action whose policy needs two approvers.

### One onboarding, every way in

A person can reach the roster six ways: **Add member** on the Members tab, approving a **member
request**, the Onboarding section's **Add row** and **onboard selected rows**, the weekly
**sheet sweep** (`POST /onboarding/sheet-sweep/run`), and approving a portal **sign-up**. All six
run the same three steps (`api/server.member-onboarding.ts`):

1. **The record**, at the access level its Member Type implies (below). A type that implies none
   leaves a new person at `external_collaborator`; an explicit admin choice wins.
2. **Enrollment** -- what holding that type grants under the External Collab Access Design, applied
   as the move from holding nothing: Slack rooms, a `slack.connect_invite` to
   #friends-and-collaborators for the no-mail types (the guide carries that invite for everyone
   else), the Monday group meeting, and lab calendar read access (`calendar.grant_lab_calendar`).
   Full members, own-pace advisees and major coauthors hold the calendar and the Monday meeting --
   the access design's "View access to lab calendar + invite to Monday Group Meeting" row, read by
   `belongsOnSurface`.
3. **The guide** (`onboarding.send_guide`) for the types the access design mails.

Only who approves differs. A member request or a portal sign-up is somebody asking in, and only
the PI -- the member `head_professor_member_id` names -- may approve or decline one: admins see
the queue and can correct a request, but the service answers their Approve with a 403, and so it
does an admin "viewing as" the PI. Once that setting is filled in, only the PI can change it.
The host can name other admins who decide alongside the PI, in `ADMINBOT_MEMBER_APPROVER_IDS`
(comma-separated member ids in the service env file). A named approver must hold an admin session
of their own: naming a member or collaborator grants nothing, and a "view as" session is still
refused. The list covers approving and declining new members only, not naming the PI. It lives in
the host's environment rather than in Settings because any admin can edit Settings and could
otherwise add themselves. An
admin's click approves each step on the spot for the rest (Add member, Add row, and onboard
selected rows, guides included), and the PI's click does
the same for the two above. The sweep runs with nobody present, and a spreadsheet row is not an
authorization, so it creates each joiner at `external_collaborator` and files one
`lab_member.enroll` per joiner. Approving that card sets the level the Member Type implies and runs
step 2, each step approved by that admin; it refuses if the Member Type changed after the card was
filed, or if the member has since been enrolled another way.

### Changing a member ID

The member ID is the key papers, sign-ins, sessions, settings and pending actions hold, so the
editor keeps it read-only and an admin changes it with **Change ID** in the Edit member popover
(`POST /lab/members/{id}/id` with `{ "new_id": ... }`). The service re-keys every table in one
transaction, matching the old ID only as a whole value, so renaming `pat` leaves `pat-lee` alone.
The member stays signed in. The audit log and the action ledger are the exceptions: they are
history and keep the old ID, and the `lab_member.id_changed` line joins the two. An action still
pending approval or execution that names the member is a 409 until it has run or been removed,
because its payload is bound to its approval by hash. A row already keyed on the new ID -- a
leftover from a deleted member -- is a 409 that changes nothing. New IDs are lowercase letters and
digits joined by single hyphens or underscores, at most 64 characters. Because the old ID is
matched as a whole value everywhere, an ID that is also a word the records store (an access level
such as `member` or `admin`, a status, a Member Type, an actor stamp such as `service`) can be
neither renamed from nor renamed to; it has to be changed by hand.

### Changing a member's sign-in email

The member form never rewrites the email: it is the address the member signs in with, and a stray
edit would move their account to an inbox they may not have. An admin moves it on purpose with
**Change sign-in email** in the Edit member popover (`POST /lab/members/{id}/email` with
`{ "new_email": ... }`) -- for the member who signed up with the wrong address or can no longer
reach the old one, which is exactly when they cannot change it themselves in My Profile.

The sign-in and the roster email move together in one transaction. The old address stops signing
in, the new one starts, and the member stays signed in where they already are. A password reset
then goes to the new address (or to their correspondence email, if they have one), and any reset
link already sent to the old address stops working. A member who has not claimed an account yet
has only a roster email, so that is what moves: it is the address they will claim with. The
address is lowercased; it is refused if it is malformed or unchanged, or if it is another
member's sign-in, a pending sign-up, or on another roster record. Each change is audited as
`lab_member.login_email_changed` with the old and new address.

It needs an admin signed in to the website, never an API token or a "view as" session. It is
refused for your own account (change yours in My Profile, behind your password) and for the head
professor's: moving the PI's sign-in moves where their password reset goes, so only the PI does
that.

### Adding a member from the Members tab

**Add member** on the Members tab creates the roster record and, unless the admin unticks **Start
their onboarding**, puts the new member through onboarding in the same press. The record is written
over `PUT /lab/members/{id}`; the onboarding leg is `POST /lab/members/{id}/onboarding/guide`, which
files an `onboarding.send_guide` proposal and approves and executes it as the admin who pressed the
button. Executing it is what mints the Slack Connect invite, provisions the Drive folder and sends
the mail. The weekly sweep files the same proposal but leaves it for approval. The DCS account
request is filed by the save itself for a new full member or major coauthor (see
[The DCS roster sheet](#the-dcs-roster-sheet)).

Which guide somebody gets is decided by **Member type** on the form, through the same
most-committed-role rule the sheet rows use: `full, coauthor-major` gets the full-member mail. Five
types send no mail at all -- `acquaintance`, `coauthor-discussant-or-designer`, `external-prof`,
`benefit-partner` and `benefit-direct-relative` -- because their onboarding is the backend access
grant.

The save and the guide are reported together, and a refused guide never undoes the save. The
reasons an admin will see are all fixable: the record has no email address, its Member Type sends no
mail (or is blank), the guide has already been sent to the address (which is what pressing **Add
member** twice on one id produces), or the connector declined and named why. Onboarding needs a real
admin sign-in; over break-glass gateway access the record still saves and the notice says the guide
was not sent.

Opening a member in the editor shows their **Onboarding email** status. When nothing has gone out
(never queued, failed or rejected) it offers **Send onboarding email**. When a copy is waiting in
Pending Actions it offers **Send onboarding email now**, which retires that copy and sends a fresh
one. Once the guide has been sent it offers **Resend onboarding email**, for a mail that went to
spam or was never read. All three ask for confirmation in the panel and call the same
`POST /lab/members/{id}/onboarding/guide`, a resend with `{"resend": true}`, and each sends on the
admin's approval. A resend is filed with `add_dcs_roster_row: false` so DCS is never asked for a
second account. It needs an admin member
session; the service token is refused.

### Onboarding and offboarding from the RA List

The RA List is the research-assistant form's response sheet (Settings > **Applicant response sheet
id**). An admin can turn any row of it into an onboarding, or offboard a member, from the CLI, and
the head professor's comments on the sheet ("onboard her as an interviewee", "offboard") can be
used as the request. Nothing runs by itself and nothing is scheduled: every route only **files a
proposal**, and an admin approves it on Pending Actions in the browser. CLI tokens cannot approve
`lab_member.*` actions.

| Operation                                                   | What it does                                                                                                                                   |
| ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /membership/ra-list/rows`                              | The applicants as AdminBot reads them (by header, not by column letter), with `member_id` for anyone already in the lab.                       |
| `GET /membership/ra-list/comments`                          | Open comments on the sheet, each with the `sheet_row` it is anchored to and the `intent` read from it, if any.                                 |
| `POST /membership/ra-list/intake {sheet_row, member_type}`  | Files `lab_member.intake` for that row. With `comment_id` instead, the row and Member Type come from the comment (a bare "onboard" is `full`). |
| `POST /membership/offboard {member_id}` (or `{comment_id}`) | Files `lab_member.offboard`, which moves the member to `alumni`.                                                                               |

When approved, an intake runs the same steps as the Onboarding tab's **Add row** (member sheet row,
member record, Slack, Calendar, DCS, onboarding guide), as the approving admin. It then fills the
profile from the row: preferred name, website, Scholar, GitHub, CV, city, topics and hours. An
intake refuses `alumni` and any type that grants admin rights, and refuses someone who is already
a member. An offboard is the same as setting Member Type to `alumni` on the Lab Members tab. If the
approving admin has since lost admin rights, the run does nothing and says why.

Three switches in Settings, all off by default:

- **Onboard and offboard from the RA List**: while off, every route above answers `409`.
- **Reply on the RA List comment**: after the approved run, AdminBot replies on the comment the
  request came from: `done: <name> onboarded as <type> (<id>)`, `done: <name> moved to alumni`, or
  `failed: <reason>`. A reply that cannot be posted does not undo the change; it shows as
  `comment_reply: failed: ...` on the execution's artifacts.
- **Resolve that comment once it is done**: also resolves the thread, on success only.

The comment calls go through gog as the AdminBot Google account (`drive.comments.list` read-only,
`drive.replies.create` with `--allow-write`), so that account needs comment access to the RA List.

### Changing a Member Type

Changing **Member type** on an existing member on the Lab Members tab re-onboards them and
applies it on the spot. The admin's save is the approval: each external step is still a typed
proposal, approved by that admin, executed and audited, the same way Add row works. That includes
the onboarding guide (below). `PUT /lab/members/{id}` does this only for a
genuine admin session and only when the type actually changes (compared token-wise, so
`Coauthor-Major ` is not a change). The service token still cannot set the field.

- **Access level follows the type.** The form has no Privilege or Collaborator subgroup field;
  Member type is a set of checkboxes and decides both. `adminbot-admin` (or the legacy `admin`) is
  admin. `full` is `member`, or stays `trial`. Any collaboration type is `external_collaborator`
  with that type's subgroup, and the most-committed token wins. Removing the admin tag demotes, but
  **an admin cannot remove their own**: the service answers `409`, so nobody locks themselves out.
  An admin whose type predates the tag has it pre-ticked, so saving keeps their access. New
  members also get their access level from the type.
- **The sheet row is updated.** Member Type is written back to the person's row on the member
  sheet, so the 06:10 roster sync does not put the old type back. It is guarded against concurrent
  edits like a grid edit.
- **Slack rooms** named by the access matrix are joined or left (`slack.invite_to_channel` /
  `slack.remove_from_channel`). Becoming `full` never removes anyone from the lab's rooms.
- **The Monday group meeting** gains or loses them on every live series (`calendar.add_attendees` /
  `calendar.remove_attendees`, both `--send-updates none`).
- **The DCS roster sheet** gets a row when the change makes them a full member or a major coauthor
  (`dcs_roster.add_row`; see [The DCS roster sheet](#the-dcs-roster-sheet)).
- **Lab calendar** read access is granted silently when they gain it
  (`calendar.grant_lab_calendar`, recorded as `auth.calendar_invite_sent` like the backfill). No
  action revokes a calendar share, so a loss is reported in the notice for someone to handle by
  hand.
- **The new type's onboarding email**, when the new type calls for a different guide than the old
  one did (`onboarding.send_guide`). Setting a blank type to `full` sends the full-member guide;
  `full` to `full, alumni` sends nothing, since `full` still decides the guide. Every template's
  guide goes out on the admin's save, as it does from Add member, and a copy still waiting in
  Pending Actions is retired in favor of the one sent. A guide the address has already been sent is
  reported as skipped rather than sent twice. A change with no admin behind it, such as the sheet
  sweep, still leaves the guide in Pending Actions. Types that send no mail send nothing here either.

**Meetings** is a second checkbox field listing the lab calendar's standing meetings: the Monday
group meeting and every recurring `Theme:` and `Proj:` series (`GET /lab/meetings`, admin only).
A box is ticked when any of the member's addresses is on that meeting's guest list. Saving adds
the member to newly ticked meetings and removes them from unticked ones, silently, on every live
series. If the list could not be read, the field is left out of the save entirely, so a failed
read is never taken as "on no meetings". A Monday box the admin actually changed wins over what
the type would imply; an unchanged box leaves the Monday meeting to the type.

Member type and Meetings are never autosaved. The editor autosaves other fields as they are
typed, but these two apply only when **Save member** is pressed, so a half-ticked set of boxes
never moves anybody.

Each step is reported separately in the save notice. A failed step does not undo the save or stop
the others, and it turns the notice red. The whole change is recorded as
`lab_member.member_type_applied` in the audit log.

### Roster sync

`scripts/adminbot-roster-sync-cron.sh` calls `POST /members/roster-sync` at 06:00 daily. It reads
the same tab as the grid above, through the same configuration, and reconciles exactly two things
against the database: who is on the roster, and each member's **Member Type**. Profile fields are
`adminbot-member-sheet-poller`'s job -- widening this would let a spreadsheet typo overwrite what a
member typed about themselves on their own profile page.

What it does with what it finds is the whole design:

- **Member Type is written** onto members it can match. That column is governance-owned and the
  spreadsheet _is_ the governance record, so copying it across is transcription. Writes are stamped
  `import`, so the adoption rate does not credit them to the member, and they are a patch -- a sync
  that knows one column cannot blank the twenty-nine it does not.
- **Access consequences are proposed, never executed.** A type change can revoke a row of the
  External Collab Access Design matrix, and where that row names a standing Slack room the sync
  files a `slack.remove_from_channel` proposal. Nothing here executes: `slack.remove_from_channel`
  is T3/admin, and somebody losing a conversation they were part of is not a cron job's call.
- **A type that makes somebody a full member or a major coauthor writes their DCS roster row**
  directly (`dcs_roster.add_row`, auto-approved), returned under `dcs_roster`. The DCS sheet is a
  derivative of this one; the Member Type it follows is the decision.
- **Joiners and leavers are reported, not acted on.** A sheet row matching no member is far more
  often somebody mid-onboarding than a member to create -- and creating one is an access grant, which
  a sync must never make on its own. Use the Membership tab's Onboarding section for that. A member
  matching no sheet row is far more often an address the sheet spells differently than a departure.

The lab calendar and the Monday group meeting are deliberately not proposed here.
`adminbot-meeting-membership` already reconciles both against the roster at 06:35, reading the same
`belongsOnSurface` predicate, so the sync runs 25 minutes ahead of it and a type change lands in
time for that morning's pass. The response still reports the surfaces each member gained or lost.

Two guards, because a bad read is indistinguishable from a real mass change:

- A sheet with no `Member Type` column is a `422`. Without it every row reads as "type cleared",
  which is a mass revocation dressed up as a sync; a renamed tab, a truncated read and a permissions
  error all arrive as exactly that.
- A pass that would change more than a quarter of the roster (floor: 10) is refused and applies
  nothing. `{"force": true}` overrides it, and takes an admin session -- the service principal the
  cron uses is refused, because "I have looked at the spreadsheet" is not something a cron job can
  assert. A refused pass exits non-zero so it shows up in the run list rather than reading as a
  quiet night.

`{"dry_run": true}` returns the whole diff and writes nothing.

One case worth knowing: when a member's record carries an explicit `collaborator_subgroup`, that
outranks the member-type token, so the matrix rows do not follow a type change. The response flags
those with `subgroup_pinned` and the cron summary names them, rather than reporting "no
consequences" for a change that genuinely had none only because the answer came from elsewhere.

### Member map

`GET /member-map` groups active members by city. It's rendered two places: the
**Map** tab in the console (`/adminbot`), and its own standalone page at
`GET /lab_stats/member_map` (an interactive Leaflet world map, embedded into
the console tab by iframe so the two never drift into different maps).
Alumni are left off both. Both Slack actions -- "Refresh from Slack"
(`POST /member-map/refresh`, below) and "Sync Slack IDs & timezones"
(`POST /members/directory/refresh-slack`) -- live solely in the standalone
page's own toolbar; the console tab carries no chrome of its own around the
iframe, so there is exactly one place to trigger either.

Both also run on a schedule, so neither button is the only way the data stays
current: `adminbot-member-directory` syncs ids and timezones at 05:40 and
`adminbot-member-map` re-reads profile locations at 06:10. The buttons are for
when you do not want to wait for tomorrow. The two are separate passes writing
separate fields, which is easy to misread from their names -- the ID/timezone
sync does not touch `slack_location`, and before the map pass was scheduled a
stale Slack stamp could outrank a fresher roster location indefinitely.

The ID/timezone sync reads Slack's `tz` for **every** linked active member, not only those who
use AdminBot, and stamps it as `slack_tz` (read-only: it calls Slack's user lookup and never
posts). For a member who never signs in it is the only signal that keeps arriving, so it is what
places them on the map ("Slack time zone") and what the VPN check compares their IP against when
their browser has not reported a zone.

#### Map coverage (admins)

`GET /member-map/coverage` (admin-only) says how well the map covers the lab. Each active member
is counted in exactly one bucket, by what placed them: `ip` (a fresh IP reading that agrees with
their clock), `checkin` (an answer to the retired check-in, under 60 days old), `stored_city`, `timezone`,
`country`, `unplaced`, or `hidden`. `suspected_vpn` is counted on top of these: members whose
fresh IP reading was set aside, who are still placed by something else. `stale` lists everyone
without a fresh IP or a recent check-in answer, with what placed them and `last_seen_at`, the last day
they used AdminBot themselves (stamped once a day on any authenticated request, whatever their map
visibility, and never by an admin's "view as"). Never-seen members come first. The dashboard shows
it to admins as the "Map coverage" card beside the map. It is built from the same memoised map as
`GET /member-map`, so the two never disagree.

The same response carries the answers to the browser's location prompt for members whose
visibility is "auto" (hidden and "stated" members are never asked). `permission` counts
`granted`, `denied` (Block), `dismissed` (closed the prompt without answering) and `not_asked` (no
answer recorded yet). `refused` lists each `denied` or `dismissed` member with `at`, when that answer
was recorded, and `last_seen_at`, newest first. The card shows these under "Answer to the browser's
location prompt", with a collapsible list of who said no. Members who refused before this was
recorded count as `not_asked` until their next visit.

Both are also reachable without a person: `scripts/adminbot-member-directory-cron.sh`
calls `POST /members/directory/refresh-slack` once a day as an OpenClaw cron job,
so timezones stay current for the calendar without an admin remembering to press
the button. Slack is the only zone source that updates itself when somebody
travels or moves, and a stale zone mis-schedules meetings silently. The wrapper
authenticates with `ADMINBOT_SERVICE_TOKEN` out of the mode-600 env file, the
same way the OpenReview and mandatory-fields passes do, and its stdout becomes
the Cron tab's run summary. It is registered by the cron sync below, like every other recurring pass.

## Leaving

`graduated_month` is `yyyy-mm` and **member-editable** -- it is their plan, and they are the one who
knows when it moves. `status` is **not**: it sits in `SELF_PROFILE_PRIVILEGED_FIELDS`, so nobody can
declare themselves alumni.

That split is the whole shape of this sweep. Three asks, three audiences:

- **Two months before**, the member is asked whether their finishing month is still right, pointed
  at the guidebook's offboarding section, and told plainly that an admin marks them as alumni --
  so they do not go looking for a control they will never find.
- **Once the month has passed** and they are still on the roster as current, the admins get one
  message listing everyone due, with both ways to clear it: set them to alumni, or clear the month
  if they have not actually gone. A queue with one exit is a queue people leave rows in.
- **Three months before the ceremony**, somebody is asked to book it, with that year's graduates
  named -- including the ones who have already left, because a ceremony is for the year's graduates
  and somebody who finished in March is exactly who it is for.

AdminBot **never sets a status**. Flipping somebody to alumni has access consequences, and a sweep
should not be the thing that performs it -- so it asks, and stops asking the moment an admin has.

Months rather than days throughout, because the field is month-granular: a day count off a `yyyy-mm`
is a precision the data does not have. Each ask is remembered per month value, so a member who moves
their date is asked again about the new one and not about the old.

The ceremony month (June) and both lead times are named constants, not arithmetic buried in the
sweep, because they are a guess at a convocation calendar rather than a fact about this lab.

## Thesis milestones

The date is the member's own -- a milestone on their Time Availability timeline whose label reads
as a thesis -- rather than a field the lab keeps about them. That is the right source and it is also
the fragile one, so `workflows/members/thesis-milestones.ts` is the whole of "what counts as a
thesis" and it is deliberately narrow: `thesis`, `theses`, `dissertation`, as whole words, in any
casing.

A **defence** deliberately does not match. Nobody grades a thesis five days after the viva -- they
grade it before -- so treating one as a submission would remind the head professor about work she
has already done.

Two things happen:

- **Fourteen days before**, the member is pointed at the guidebook's "Submitting your thesis"
  section, while reading it can still change what they do, and told that moving the date on Time
  Availability is enough for AdminBot to follow it.
- **Five days after**, the head professor is asked to grade what was due -- one message however many
  theses are ready, addressed to her about them. Unlike the escalation DM the member is not in it:
  this is a task of hers, and a student who has just submitted does not need to watch their
  supervisor being reminded to mark it.

Each is said once, tracked in the nudge ledger under `thesis_milestone`. The subject carries the
date, so **moving a thesis re-arms both messages** while re-saving the same timeline does not. Both
windows are open-ended on the late side, because a sweep that fired only on exactly day 14 or
exactly day 5 would miss every date the cron ran late for -- the ledger is what stops the open end
becoming a daily repeat.

## Where a paper is, and how it gets there

`current_step` used to be a field somebody maintained. It is now derived from the paper's own
evidence, and the derivation reads a field that has been on every slot since the registry existed
and was read by nothing: `gates`, "the pipeline step this slot releases".

A step is released when every **required** slot gating it is settled, and a paper is at the
furthest released step. The trunk of the PaperFlow chart, in the registry's own words:

| Step               | Released by                                                               |
| ------------------ | ------------------------------------------------------------------------- |
| `overleaf_writing` | `project_folder`                                                          |
| `submission`       | `overleaf_share`, `papermentor_review`, `fixes_merged`, `pdf_ready`       |
| `google_drive_pdf` | `submission`, `submission_id`                                             |
| `arxiv_polish`     | `drive_pdf_arxiv`, `authors_ack`, `arxiv_paper_password`, `pi_approval`   |
| `social_posts`     | `arxiv`, `x_draft`, `linkedin_draft`, `coauthor_feedback`, `social_final` |

Advisory slots are out of it: `overleaf_view` gates `submission` too, and a paper whose authors only
ever circulated the edit link is not stuck before submission because of it. A **waived** slot counts
as settled, which is what waiving is for.

**The Overleaf links.** The card takes Overleaf's two share links and nothing else: the share edit
link (`overleaf_share`, required, the "Overleaf" row) and the read-only link nested under it
(`overleaf_view`, optional). The `/project/<id>` URL (`overleaf_edit`) is **retired**: it is out of
`adminBotPaperSlots`, so no surface draws it, nothing chases or counts it, and a write to it is
refused as an unknown slot. It stays in `adminBotRetiredPaperSlots` and the registry only so rows
stored before the change still have a definition to be read against.

**Recording an acceptance.** An author cannot move a paper's venue decision to "accept" until either
Overleaf share link is settled on it -- an admin waiver of `overleaf_share` counts, an `invalid` link
and a leftover project-link row do not. `upsertOwnPaper` refuses the move with a 400 and the card
greys out "Accepted" with the reason. Only the move into "accept" is checked, so a paper accepted
before the rule can still have its other fields saved, and admin writes are not gated.

**Talk slides.** The talk branch starts at the PaperMentor review, not at the compiled PDF:
`slides` is upstream of nothing but `papermentor_review`. Once the review is marked done (by
PaperMentor's own run or by the author) and no slides link is registered, the daily evidence
reminder (`adminbot-paper-slot-nudges`) asks the first author for it. The ledger repeats it once a
week per paper and per person, until the link is in. The line asks for two things: make the slides
and link them on the card, and add them to the topic's mega deck -- add only, never delete or
overwrite anyone else's slides, because the PI builds each talk by copying a subset of that deck.
Each theme's section of the lab's Quick Pointers doc (`ADMINBOT_QUICK_POINTERS_DOC_URL` in
`contracts/paper-slots.ts`) links that deck.

**Mega decks and Quick Pointers.** `ADMINBOT_TALK_MATERIALS_JSON` names each topic's mega deck so
the ask links the right one instead of the doc that lists them all. Nothing here adds a message or
a cadence: the deck rides on the slides line above and on the paper's existing batch.

- The weekly slides line names the recipient's own deck, e.g. "add them to the causality mega
  deck". The topic is matched against the first author's research branch, then their research
  topics, by key, label or alias (case-insensitive, and a branch that mentions one counts), then
  `default_topic`. With no match the line links `decks_index_url`, or Quick Pointers when that is
  unset.
- Once the first submission is in, the paper's batch carries a one-off "add this paper to the lab's
  Quick Pointers doc under <topic>" line. Once the slides are linked, a one-off "add your talk
  slides to the <topic> mega deck" line follows. Both are said once per paper (`once: true` in
  the ledger) and only within 120 days of the event (`TALK_MATERIALS_WINDOW_DAYS`).
- The paper card's slides field (`GET /papers/:id/slots`, `talk_materials`) shows the same deck and
  Quick Pointers links, resolved for the first author.

```bash
ADMINBOT_TALK_MATERIALS_JSON='{"quickpointers_url":"https://docs.google.com/document/d/YOUR_QUICK_POINTERS_ID/edit","decks_index_url":"https://drive.google.com/drive/folders/YOUR_DECKS_FOLDER_ID","topics":{"causality":{"label":"causality","aliases":["causal"],"mega_deck_url":"https://docs.google.com/presentation/d/YOUR_CAUSALITY_DECK_ID/edit"},"democracy":{"label":"democracy","mega_deck_url":"https://docs.google.com/presentation/d/YOUR_DEMOCRACY_DECK_ID/edit"}}}'
```

`quickpointers_url` is lab-wide; a topic may carry its own. Only https links are kept. Unset or
malformed, every link falls back to `ADMINBOT_QUICK_POINTERS_DOC_URL`.

Three properties, and each of them is about not lying:

- **Contiguous.** The walk stops at the first step whose evidence is incomplete, so a poster
  uploaded in week one cannot report a paper as being at `poster_making` while it is still being
  written. The branches run in parallel off the compiled PDF; the trunk is what a stage means.
- **Forward only.** A paper is advanced to the derived step and never dragged back, and never past
  a step somebody set by hand. Evidence arrives late, gets corrected, gets waived.
- **Not a gate.** Nothing here blocks a paper from moving without its evidence. The stepper stays
  open, for the reason the slot registry gives: a hard gate deadlocks the paper, and the person who
  could clear it is the one being blocked. This only catches a paper up to what it has proved.

Every advance writes a `paper.stage_advanced` audit row naming the slots that released the step, so
"why does this say submission" has an answer that is four pieces of evidence rather than "somebody
changed a dropdown". It runs on every slot write — including the PaperMentor ingest, the one
evidence path with no member behind it — and hourly as `adminbot-paper-stages` for anything that
lands outside a write.

### Checked, not just claimed

A slot is **validated** when its value is the right shape and **verified** when something outside
the lab's own claim says the artifact is really there. Until recently every piece of evidence on a
paper was somebody's word — a Drive URL that parses proves a member typed a Drive URL — so
`verified_by` / `verified_at` now sit alongside `provided_at` on the row, and the stage audit records
which of the evidence was machine-confirmed. A paper advanced on four ticked boxes should not read
the same as one advanced on three ticks and a file Google confirmed.

Two verifiers are wired (`adminBotPaperSlotVerifier` names them, and a slot appears there only when
its check exists):

| Slot                                                    | Confirmed by                                                                       |
| ------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `project_folder`, `drive_pdf_arxiv`, `slides`, `poster` | `gog drive get` — the file is really in Drive                                      |
| `papermentor_review`                                    | the review being ingested at all                                                   |
| `fixes_merged`                                          | a **later** review that comes back with nothing critical and nothing to warn about |
| `arxiv`                                                 | the arXiv export API — the paper is listed, under a title that matches             |
| `submission`                                            | OpenReview's public API, **positively only** — see below                           |
| `x_post`, `linkedin_post`                               | AdminBot posted them: the connector reports the URL it created                     |

Most slots have no verifier and never will: "the author list is final" is a judgement, not a fact a
machine can check.

**OpenReview can only ever confirm.** The probe is anonymous, and a submission under blind review is
invisible to a reader who is not on its committee — so "we cannot see it" and "there is no such
paper" are the same HTTP answer. Reading that as absence would invalidate the evidence of every
paper the lab currently has in review, so this probe never reports `missing`: it confirms what it
can see and says "could not tell" about everything else. A submission on CMT, HotCRP or a venue's
own site has no id to ask about at all, and the run says so rather than staying silent.

**arXiv answers about titles as well as existence.** An unknown id does not 404 there — the feed
comes back with one entry titled `Error`, which is the one case that counts as the outside world
saying the paper is not there. When a paper _is_ listed, its title is compared with the paper on
file word-wise, loosely enough to survive a rename and a LaTeX-mangled colon. A mismatch is
**reported, not acted on**: papers get retitled between submission and posting, and the row keeps
its confirmation while the pass names it for a person to look at.

**The posts need no check at all.** AdminBot publishes them through the approval gate, so the
connector knows the URL it just created and reports it back on the execution outcome
(`AdminBotExecutorOutcome.artifacts`). The slot is filled by the act rather than by somebody pasting
a link back a week later — and never overwritten: a slot an author already filled keeps what it has.

**Three outcomes, and the middle one is the design.** Found stamps the row. **Missing** — Google
saying there is no such file — contradicts the evidence, so the row goes `invalid` with a reason,
the same state a value that never parsed lands in, which re-opens the nudge with the reason
attached. **Unreadable** — no account configured, a network that blinked, a file shared with a
person but not with the lab's account — writes nothing at all. A paper must never stall because the
lab failed to ask, and the commonest cause of "cannot open" is a sharing setting rather than a wrong
link. So what stops a paper is a contradiction, never a silence: a deployment with no Google account
wired confirms nothing and advances exactly as before.

The `fixes_merged` inference is deliberately narrow. The ask is "merge the cheap ones", so a comment
count that merely dropped proves somebody did some work, not that the step is done — that stays the
author's tick. What a machine can say for certain is the other end: the reviewer read the draft
again and found nothing serious, so there is nothing left to merge. It needs a previous run, too — a
first review that comes back clean says the paper was already good, not that fixes were merged.

`POST /papers/evidence/verify/run` is the pass, and `adminbot-paper-stages` runs it **before** the
stage walk: a link the check is about to contradict must not release a step first.

The one slot still waiting on someone else is `pdf_ready`: proving a project compiles cleanly means
asking the lab's Overleaf for a compile status, which is the same upstream work the headless
PaperMentor trigger needs — a service-token path in `jiarui-liu/overleaf`. Until that exists it stays
an author's tick, chased like any other.

### The PI's gate

`pi_approval` is PaperFlow's `GT` — _prepared is not permission_ — and it is the only slot owned by
the head professor. **Nothing in AdminBot ticks it.** What is automated is the asking, which until
now happened nowhere: the nudge sweep computed the item, resolved its owner to the head professor,
and `sendMemberNudge` refused to message her — correctly, since the lab does not chase its PI — so a
prepared package reached the gate with nobody told.

A paper now signs itself up. When `drive_pdf_arxiv` and `authors_ack` are both settled and the yes
has not been given, the paper appears in **Waiting on your yes to post** on My Desk, and she is told
once, as a notification on her own page rather than a DM. The queue is derived from the slots, so a
paper leaves it the moment she ticks the box or an admin waives it, and there is no second list to
fall out of step. The say-once key carries when the package became ready, so a paper prepared again
— revised, re-submitted, a second arXiv version — announces itself again.

A missing `arxiv_paper_password` does not hold the decision up: the row says the package is
incomplete and she can still say yes, because that is the authors' errand and not her decision.

The host can name admins who give this yes alongside her, in `ADMINBOT_PI_APPROVER_IDS`
(comma-separated member ids in the service env file): they may tick `pi_approval` and mark paper
feedback reviewed, and the Control UI opens the PI review dialog for them. They are held to the
same terms as `ADMINBOT_MEMBER_APPROVER_IDS` -- an admin session of their own, never a "view as"
one -- and the impact-statement hold applies to them as it does to her. Nothing else of hers is
shared. `GET /settings` reports the list as `pi_approver_member_ids`; `PUT /settings` ignores it,
since an admin who could edit it could add themselves.

## The PaperMentor tab

General Tools → **PaperMentor** (`/papermentor`) runs PaperMentor on a draft a member uploads, on
the AdminBot host, with [papermentor-pdf](https://github.com/akhkim/papermentor-pdf). It is
separate from the paper-stage reviews below: it needs no lab Overleaf, touches no paper record or
slot, and writes nothing back to Overleaf. It also holds what used to be the PDF Reference Checker
tab; `/reference-checker` links land here.

A deployment can limit the tab to one member (`ADMINBOT_PAPERMENTOR_MEMBER_ID`) and run its reviews on
that member's own Google plan: [PaperMentor on one member's Google plan](papermentor-antigravity.md).
The review step below still applies to every paper, so other authors then need another way to run it.

**The flow.** A full member (or admin) uploads an Overleaf source zip (Menu → Download → Source, up
to 40 MB), picks a venue, and agrees to the draft's text going to the model provider. Reviews run
one at a time and take a few minutes; the tab polls and a notification says when one is ready. A
finished review offers:

- **the post-review zip** -- the paper with each comment as a `%PAPERMENTOR:` line above the text it
  is about, ready for Overleaf (New Project → Upload Project);
- the annotated PDF (every comment highlighted), the report (`review.md`), and suggested edits as a
  diff when there are any;
- the **reference check**, read in place;
- the **lab checks** (`lab-checks.md`), beside the main download.

**The reference check.** On by default, with its own consent to querying the scholarly databases.
It reads the references straight out of the uploaded zip -- the entries of its `.bib` files that
the `.tex` files actually cite (`connectors/bib-references.ts`) -- and never splits a
bibliography out of PDF text, the step the PDF checker most often fails at. Each `.bib` entry goes
to the lookup as its own fields (title, authors, year, venue), so nothing is re-parsed from a
citation string; a DOI or arXiv ID in the entry is resolved directly. A paper that writes its
bibliography by hand (`thebibliography` in a `.tex`, or a committed `.bbl`) is read from its
`\bibitem`s, one entry each. A zip with neither is reported as not checked; the PDF is not a
fallback. The lookups are the PDF checker's (Crossref, Semantic Scholar, OpenAlex, DBLP, arXiv),
with two differences: "not found" is only claimed once Crossref and a broad index answered, since
nobody is there to retry, and up to 200 references are checked. It goes through the same
request-scoped `reference.scan` approval as the PDF check and is audited as
`reference_check.pdf_checked` with `papermentor: { input: "bib" }` and the hash of the citations
sent (rows from before the PDF fallback was dropped may say `"pdf"`).

**The lab checks.** Before the model sees anything, AdminBot reads the upload's `.tex` and `.bib`
files itself (`connectors/papermentor-checks/`) and checks the lab's own rules. They need no model
and cost nothing, so their file is kept even when the model review fails. "Must fix" items:

- **Acknowledgments** (anonymous submissions skipped). The required sentences come from the lab's
  ACL template table (Zhijing's Overleaf template, `acl.tex`, inside `\ifarxiv`), encoded in
  `acknowledgments.ts`: always the Digital Research Alliance, PaperMentor and AdminBot sentences;
  the Tübingen AI Center when Zhijing is listed at the Max Planck Institute; and each funder whose
  topics (from the title and abstract) the paper is about -- NSERC, Acceleration Consortium, Frontier
  Model Forum, Coefficient Giving, Schmidt Sciences, CAISI Catalyst, SFF, Cooperative AI. A MARS
  paper needs a MARS line; its wording is a placeholder until Zhijing confirms it. The file gives
  the full paste-ready section (wrapped in `\ifarxiv` when the paper defines it) and the missing
  BibTeX entries. Nothing is written into Overleaf: an upload names no paper record, so the
  `paper.overleaf_edit` propose-and-approve path has nothing to write to.
- **Header.** It says Preprint, and claims acceptance (a camera-ready style option, "Accepted
  at ...") only when AdminBot's own paper record, matched by title, has the paper accepted.
- `\clearpage` between the references and the appendix.
- A code or GitHub link; Zhijing's affiliation as the Max Planck Institute for Intelligent Systems.
- **Co-author affiliations and funders** in the front matter and the acknowledgments, against
  `restricted-orgs.json` (`{name, aliases, country, kind, severity, rule, source_url, source_date,
note?, match_note?}`): Canada's STRAC Named Research Organizations and Russian state bodies are
  `block` (must fix), Chinese companies and funders on US lists or under the lab's funding rule are
  `review` (a suggestion asking for PI and research-security sign-off). Names match as whole words;
  `match_note` rules are honoured ("exact match only", "only with China/PLA context"), and a bare
  acronym ("MSU", "AMS") needs its country nearby. An affiliation in China, Iran, Russia, Belarus or
  North Korea that is not on the list is a review suggestion. Only affiliation text is read, never
  names, and no finding asks to remove an author.

Suggestions: the teaser figure placed `[t]`, the code link in the abstract, and tables shrunk with
`\resizebox`/`\scalebox` or font-size commands.

**PDF only.** Below the reviews, the PDF reference check for a paper without its source. Unchanged,
except that GPTZero is offered only when `GPTZERO_API_KEY` is set on the service.

**Who sees what.** Members with `privilege_level` member or admin; trial members and external
collaborators are refused on every `/papermentor` route. A review is visible to its uploader alone,
admins included. Uploads are refused while an admin is viewing as someone else.

**What is kept.** One folder per review under `ADMINBOT_PAPERMENTOR_WORK_DIR` (default
`state/papermentor/uploads/`, mode 0700): the downloads, `references.json`, and the child's stderr
in `run.log` for debugging. The extracted source is deleted when the review ends, and the folder
after 14 days. The database gets audit rows with counts only
(`papermentor.upload_requested`, `papermentor.upload_finished`), never a comment or citation.
Limits: one review in flight per member, five a day, ten queued in total, 45 minutes per review plus
30 for the references.

**Safety of the build.** An uploaded zip is someone else's LaTeX. latexmk would read a `latexmkrc`
(Perl) from it, so the service only ever compiles with Tectonic (no rc files, no shell escape), or
not at all (`ADMINBOT_PAPERMENTOR_ENGINE=none`: comments in the zip and report, no PDF). The child
gets an allow-listed environment: the model key and `PATH`, never the service token, Slack or gog
credentials.

**Setup on Aurora.**

```bash
bash deploy/aurora/install-papermentor-pdf.sh \
  --source https://github.com/akhkim/papermentor-pdf --ref <commit>
systemctl --user restart jinesis-adminbot
```

The script installs papermentor-pdf at exactly that commit, installs Tectonic (sha256-pinned), and
adds `ADMINBOT_PAPERMENTOR_PDF_DIR` and `ADMINBOT_PAPERMENTOR_BIN_DIR` to the unit's env file. The
review uses `LLM_GATEWAY_URL`/`LLM_GATEWAY_TOKEN` (the shared gateway's public route) when set,
else `OPENROUTER_API_KEY`, else `OPENAI_API_KEY`; `ADMINBOT_PAPERMENTOR_MODEL` overrides the model.
`ADMINBOT_PAPERMENTOR_PROVIDER` picks another provider without changing that default:

- `gemini` -- Google Gemini through its OpenAI-compatible endpoint, with `GEMINI_API_KEY`; the model
  defaults to `gemini-2.5-flash`.
- `lab-gpu` -- the lab's own GPUs through the gateway's `/local/v1` route, a fixed cost rather than
  a per-token bill. Needs the gateway and an `ADMINBOT_PAPERMENTOR_MODEL` the GPUs serve.

A choice missing what it needs falls back to the default order.

## The PaperMentor review step

Every paper is reviewed by PaperMentor before it is submitted. `papermentor_review` is a `bool`
slot on the evidence checklist, and the author ticks it. To get the review, the author downloads
the project's source zip from Overleaf (Menu, then Download, then Source) and uploads it in the
PaperMentor tab above. The post-review zip marks each comment with a `%PAPERMENTOR:` line.
`fixes_merged` follows it and is ticked once the cheap fixes are in.

The paper-slot nudge sweep chases the review step like any other slot. Its line tells the author to
download the source zip from Overleaf and upload it in the PaperMentor tab.

AdminBot used to ask the lab's own Overleaf to run PaperMentor (`adminbot-papermentor-reviews`)
and to collect the review counts from that host's cache (`adminbot-papermentor-runs`). The lab no
longer runs that Overleaf, so both jobs were removed, along with `GET`/`POST
/papers/papermentor/runs` and `POST /papers/papermentor/reviews/run`. The cron manifest lists both
jobs under `retired`, so the next sync deletes them from the store. An older database keeps its
`adminbot_papermentor_runs` table, which nothing reads any more.

## Recommendation letter deadlines

Each school requires a letter deadline on submission or edit; application deadlines do not count.
Blank timezone defaults to **AoE (UTC−12)** and blank time to **23:59**. The queue shows the earliest
letter deadline in its entered timezone, including for older requests; missing letter dates show no
deadline. Sort by submission, user, deadline, or status; filter by name/school, request type, or status.
Open the member's name for request details and documents.

One of the two mails AdminBot sends the head professor (the other is the escalation digest below). Every nudge pipeline refuses that address on
purpose -- the lab does not chase its PI, and the escalation path runs _towards_ her -- so this is a
typed action of its own, `logistics.rec_letter_reminder`, rather than a member nudge with the guard
relaxed. The direction is what makes it different: it is her own queue, about work only she can do,
on dates her members chose.

**Three days before** a recommendation-letter request comes due, the letters in that window are
mailed to the head professor's roster address in one message -- however many are due, because four
separate reminders in one morning is the desk being nagged, and the letters are written in one
sitting anyway. The mail names each member, the deadline, how far off it is and the schools on the
request, and links to the requests themselves.

The window uses the same letter-only deadline resolver as the request queue, including for older
requests with a cached application deadline. The reminder displays the entered clock and zone. Whole days are
**floored** rather than rounded up: the reminder fires on the first morning fewer than four whole
days are left, which for the end-of-day deadlines the form produces is the calendar day three days
before. My Desk rounds the same gap the other way for its badge, which is right for a list read at a
glance and wrong for a countdown that has to fire on one particular morning.

Said once per request per deadline, tracked in the nudge ledger under `rec_letter_reminder`. The
subject carries the deadline, so **a school date that moves re-arms the reminder** against the new
one while re-saving the same request does not. The late side is open, so a pass that did not run
yesterday still sends today rather than skipping the letter; a settled, withdrawn or dateless
request is never in the window at all.

Fail-closed on the recipient: the address is the head professor on file (`head_professor_member_id`
in settings, and the `email` on that roster row), never a constant in the source. A deployment that
has named no head professor, or whose professor has no address, **refuses the pass** on a morning
when something was due rather than guessing at an inbox -- and stays quiet on a morning when nothing
was. A send that fails is not stamped, so it is retried the next morning while the letter is still
worth writing.

## Urgent signature notice

A signature request filed on the lab form is kept as a `document_signature` request with its
deadline. When that deadline is within **three days** (`ADMINBOT_URGENT_SIGNATURE_DAYS`, a whole
number from 0 to 30; anything else falls back to three), the head professor gets one email as it is
filed -- no batching and no daily pass. The action is `logistics.urgent_signature_notice` (T1): the
recipient is the head professor on file, never an address a caller supplies. The form response gains
`urgent_notified: true`, or `urgent_notice_error` when the notice could not go out; either way the
request stays filed.

Said once per request per deadline, tracked in the nudge ledger under `urgent_signature`, so pressing
the form's button twice does not mail twice and a moved deadline re-arms it. A send that fails is not
stamped.

`POST /logistics/urgent-signatures/run` (admin or service token) does the same for the requests
already on file: one mail covering every open signature request due inside the window. It **previews
by default**; add `?send=true` to send. With something due and no head professor (or no address) on
file it answers 409 rather than guessing at an inbox. Each send is audited as
`urgent_signature.notified` or `urgent_signature.swept`.

## After-deadline letter check

A professor often submits a letter through the school's own portal and never comes back to mark it
here, so a letter request past its deadline and still open usually means "done, but nobody said so".
The school tells the student, so the student is the one asked.

`adminbot-rec-letter-overdue-confirm` runs daily. It takes recommendation-letter requests that are
not completed, declined or withdrawn, whose **typed** letter deadline (no inferred year) has passed,
at most 60 days ago, and mails each student once -- one message however many of their letters are
overdue -- asking whether the letter went in and linking `/rec-letters?view=requests`. The action is
`logistics.rec_letter_overdue_check` (T1): the recipient is the student's roster address
(correspondence address, else login), never one a caller supplies. A student with no address, or no
roster row, is skipped and reported in the run; nothing is guessed. The student also gets a portal
notification, retracted once the request is settled.

Said once per request per deadline, tracked in the nudge ledger under `rec_letter_overdue`, so a
corrected deadline re-arms it. A send that fails is not stamped and is retried on the next run.
**Off until `ADMINBOT_REC_LETTER_OVERDUE_CONFIRM_ENABLED=1`.**
`POST /logistics/rec-letter-overdue/run?dry_run=1` returns every mail it would send, without sending
or stamping, even while it is off.

On their own requests list the student has **Letter was submitted** on any open letter request
(prominent once the deadline has passed), which completes it, and **Undo** on one they completed
themselves, which reopens it to `submitted`. Both are audited
(`logistics_request.letter_confirmed`, `logistics_request.letter_confirmation_undone`). The request
records `confirmed_by`, `confirmed_by_name`, `confirmed_at` and `confirmed_via` --
`member_after_reminder` when the overdue mail had asked about it, `member` otherwise, `admin` when
an admin moved the status to completed -- and the request detail and admin queue show
"Submitted, confirmed by ... on ...". Moving a request out of completed clears them.

## Professor escalation digest

The head professor reads email before the portal, so whatever is waiting on her also goes to her
inbox: **one digest a day**, repeated until each item is resolved. A typed action of its own,
`professor.escalation_digest`, auto-approved (T1) for the rec-letter reminder's reasons -- the
recipient is the head professor on file and the body is composed from the portal's own queues.

It reads the queues that already exist rather than keeping a list: the PI review queue on My Desk
(except _under review_, where the venue owes the next move), open recommendation-letter, signature
and meeting requests, members escalated for not answering, and approvals older than the waiting
threshold (one line for the whole queue). Resolving or dismissing an item where it lives is what
takes it out of the next digest. Each item links to the portal page that resolves it.

Grouped by urgency, each group soonest (or longest waiting) first:

- **Past deadline**
- **Due within 48 hours** (`ADMINBOT_PROFESSOR_DIGEST_URGENT_HOURS`, default 48)
- **Due within 7 days** (`ADMINBOT_PROFESSOR_DIGEST_SOON_DAYS`, default 7)
- **Waiting more than a week, no deadline** (`ADMINBOT_PROFESSOR_DIGEST_WAITING_DAYS`, default 7)

A deadline further out is not mentioned yet. A deadline that passed more than
`ADMINBOT_PROFESSOR_DIGEST_STALE_DAYS` ago (default 30, capped by the shared 90-day stale horizon)
is treated as obsolete and dropped: a camera-ready for a conference that already happened is
history, not an emergency. The subject escalates with the most urgent group present, to
`STILL OVERDUE` once an overdue item has been in an earlier digest, and each repeated line carries
`[reminder #N]`.

`adminbot-professor-digest` runs hourly; the service sends at most once per local day, from
`ADMINBOT_PROFESSOR_DIGEST_HOUR` (default 8) in `ADMINBOT_PROFESSOR_DIGEST_TIMEZONE` (default: the
professor's roster timezone, else America/Toronto). Nothing due means nothing sent. The day gate and
per-item counts live in the nudge ledger under `professor_digest`. A send that fails before reaching
Google is retried on the next hourly run; one that may have gone out counts as sent for the day so
she never gets the same digest twice. **Off until `ADMINBOT_PROFESSOR_DIGEST_ENABLED=1`.**
`POST /nudges/professor-digest/run?dry_run=1` returns the mail it would send, without sending or
stamping, even while it is off. The recipient is resolved and fails closed exactly like the
rec-letter reminder.

## Recommendation letter eligibility

Each letter request shows whether the member currently meets the lab's bar for a letter: a badge
in the admin queue, a panel in the request detail, and a note on the member's letters form. It is
**advisory**: nothing blocks or delays a request.

The result is `eligible`, `frozen`, `not_yet` or `insufficient_data`, with the detail behind each
criterion:

- **Freeze.** A desk rejection for hallucinated citations, recorded by an admin, freezes the member
  for one year from the latest incident. Frozen overrides the rest.
- **Committed hours.** At least five months, not necessarily consecutive, averaging 20 or more
  committed hours a week on the availability page. Committed, not logged.
- **Attendance.** Some three consecutive months with at least 80% of Monday meetings, and a
  Wednesday meeting in at least 80% of the weeks that had one, read in America/Toronto. **Not
  counted yet**: `adminBotRecLetterAttendanceEnabled` is `false`, so attendance never affects the
  result. Admins see the raw figures labelled "not counted yet"; members see one muted line.

A month with no availability row is unknown, not 0 hours: hours are `not_met` only when enough
months have data and the gap cannot close, otherwise "Not enough data yet". Members can backfill
past months on the Time Availability page, and an admin can confirm a criterion with a note from the
request detail (`/logistics/eligibility-attestations`, audited); it then counts as met, labelled as
confirmed by an admin.

Members see only their own result and, while frozen, the date it ends; incident records, attestation
notes and who confirmed are admin-only. See [Recommendation-letter eligibility](/tools/adminbot-rec-letter-eligibility).

## City channels

A city gets a Slack channel at **four members** -- `#group-toronto`, `#group-zurich`,
`#group-tuebingen`. More than three, so four: below that a city channel is two people who already
talk, and creating one is how a workspace ends up with a directory of dead rooms, which makes the
live ones harder to find.

Members are **added rather than asked**, and added **once**. `city_channel_invited_at` on the record
is the entire opt-out: somebody put in a channel who leaves stays left, because without a stamp the
next pass would put them back every few days -- an argument with a person that a cron job always
wins. Reading channel membership instead would be the same bug in better clothes, since "not in the
channel" is exactly what having left looks like. The stamp goes on whether or not Slack accepted, so
a workspace that refuses does not become a nightly retry against everyone in that city.

The field is not on the self-editable whitelist, so a member cannot clear it to be re-added.

The city comes from `resolvePlace` -- the same resolver the member map uses -- so "Zürich",
"zurich", "currently Zurich" and the IANA zone `Europe/Zurich` all land on one channel. A second
normalizer would eventually disagree with the map, and the failure would be somebody who appears in
Zürich on the map and is invited to nothing. Channel names come from the gazetteer key rather than
the label, because `#group-zürich` is not a channel anyone can have.

After the invite the member is told where they were put, the guidebook section about working from
there (Toronto, Zürich and Tübingen have one; other cities simply get no link), and how to leave --
in that order, with the leaving part not buried. They did not ask for this, so the message that
announces it is also the one that has to make undoing it obvious.

AdminBot **does not create channels**. A missing `#group-<city>` fails the invite and is reported;
opening a channel is a decision about the workspace's shape, and a sweep that quietly makes rooms is
how a directory fills with them.

## The DCS roster sheet

Whenever somebody **becomes a full member or a major coauthor**, AdminBot files one row for them on
the sheet the department's sysadmin works from (the lab's "DCS Members" sheet). It replaces the
Microsoft-Forms automation that used to drive a headless browser through
`https://forms.office.com/r/TgGWBGWLZa`: the form carried only First/Last/Email, its selectors
could be relaid out by Microsoft without notice, and it handed back no receipt, so "submitted" only
ever meant "the click did not throw".

"Becomes" is a change of role, read from Member Type token-wise (`dcsRosterRoleGained` in
`extensions/adminbot/src/workflows/onboarding/dcs-roster-entry.ts`):

- `full` wins over `coauthor-major` when somebody is both, so `coauthor-major` -> `full` files a
  row and `full` -> `full, coauthor-major` does not.
- Alumni are never filed, whatever their type still says -- `full, alumni` is somebody who left.
- Giving a role up (`full` -> `alumni`, `coauthor-major` -> `coauthor-minor`) files nothing. Nothing
  here removes a row.

Every way a role changes reaches it, as a typed `dcs_roster.add_row` action that is **written
directly**: its policy is `autoPolicy("T1")`, so it is created approved and executed on the spot,
with the usual `proposal.created`, `proposal.auto_approved` and execution audit rows. Nothing waits
in Pending Actions.

| Where the role changed                                     |
| ---------------------------------------------------------- |
| Lab Members tab: a Member Type save, or Add member         |
| Onboarding tab: Add row, onboard selected rows             |
| Approving a weekly-sweep joiner's `lab_member.enroll` card |
| Approving a member request or a portal sign-up             |
| The spreadsheet itself, applied by the 06:10 roster sync   |
| `POST /members/dcs-roster/backfill` with `dry_run: false`  |

The DCS sheet is a derivative of the lab roster: the decision is the Member Type, which the roster
already gates. The cost is that a wrong Member Type in the spreadsheet reaches the sysadmin without
a second look -- fix the type, then delete the row before the department acts on it.
Before adding a full member or major coauthor, ask whether they want their new CS mailbox forwarded
to Gmail. If they do, put the destination in the optional **CS email forwarding to Gmail** member
field. The row writer places that exact address under `gmail_forwarding_address` and writes `yes`
under `gmail_forwarding_requested`; without it, the cells are blank and `no` respectively. The
general contact and calendar addresses do not imply forwarding consent. Proposed DCS usernames
are limited to eight characters, including when a longer name or stale stored username is present.
The department applies its forwarding workaround when creating the account. For an account that
already exists, the account holder must contact Eugenia directly; editing this sheet alone does
not apply the workaround retroactively.
`POST /members/roster-sync` returns what it wrote under `dcs_roster`. On the save paths the step is
reported as `dcs_roster` in the save notice (done, skipped or failed), and like the other steps it
never undoes the save.

Point it at the spreadsheet with:

| Variable                       | What it names                                    |
| ------------------------------ | ------------------------------------------------ |
| `ADMINBOT_DCS_ROSTER_SHEET_ID` | The spreadsheet id alone. Unset disables filing. |

There is deliberately no default: the row is appended through gog, and a dev box or a test run must
not reach the department's sheet by omission (the test setup also clears the variable). Unset is
not an error and not a silent skip: each role change reports the `dcs_roster` step as skipped with
"no DCS roster sheet configured".

### Checking a new username against the department

DCS mints every account in the department under one namespace, and the sheet and roster only see
the lab's corner of it. `luca`, `van` and `vincent` were all free on the sheet and all refused by
the sysadmin as duplicates. So every time a row is about to be written with a **new** account name,
the service reads the login names on `apps0.cs.toronto.edu`'s `/etc/passwd` **live** and skips any
candidate held there, in the same `firstname` → `lastname` → `{first initial}{lastname}` order.

The read is `ssh -o BatchMode=yes apps0.cs.toronto.edu cut -d: -f1 /etc/passwd`
(`extensions/adminbot/src/connectors/apps0-passwd.ts`). Only the login column leaves apps0 (no real
names, homes or shells), and no candidate name is ever put into the remote command. One read is
reused for a minute, so a backfill filing a dozen rows makes one round-trip. A failure is never
cached.

| Variable                   | What it does                                      |
| -------------------------- | ------------------------------------------------- |
| `ADMINBOT_DCS_PASSWD_HOST` | The host to read (default `apps0.cs.toronto.edu`) |

The check **fails closed**. When a row needs a name chosen and the SSH read fails, times out or
returns fewer than 100 login names, the filing fails (`auth.dcs_roster_row_failed`, and a failed
`dcs_roster` step naming the SSH error) and nothing is appended. A stored `dcs_username` is not
re-checked: it is the person's own account, and is on apps0 precisely because it exists. The
service host needs an SSH key apps0 accepts and apps0's host key in `known_hosts` for the service
user. Confirm with `ssh -o BatchMode=yes apps0.cs.toronto.edu true` as that user.

To fix a row the sysadmin bounced as a duplicate, ask for the next free name under the hierarchy.
The script reads apps0 the same way the service does and writes nothing; correct the sheet cell and
the member's stored `dcs_username` by hand:

```bash
set -a; . ~/.config/jinesis-adminbot/adminbot.env; set +a
node --import tsx scripts/adminbot-dcs-username-check.ts --sheet "Ada Example"
# Ada Example: aexample  [ada (taken: apps0), example (taken: sheet), aexample (free)]
```

`--passwd <file>` reads a passwd copy instead, for a host that cannot reach apps0. It exits 1 when
every candidate is held. That case is still for a human to agree with the sysadmin.

The row is laid out against the sheet's **own header, by column name**, when it is written -- not
when it is proposed, since a card the roster sync files may be approved days later. A column the
sheet gains is left blank, one it loses is not written, and a sheet with no `full_name` or
`adminbot_internal_id` column is refused as not being the DCS roster. The values, by column:

| Column                    | Value                                                                                                     |
| ------------------------- | --------------------------------------------------------------------------------------------------------- |
| `full_name`               | The roster name                                                                                           |
| `adminbot_internal_id`    | The member id                                                                                             |
| `dcs_username`            | The stored account name, else the first candidate free on the sheet, roster and apps0 (above), else blank |
| `non_dcs_email`           | The first address on file that is not `@cs.toronto.edu`                                                   |
| `career_stage`            | One of the sheet's four dropdown values (below), else blank                                               |
| `at_uoft_or_not`          | `yes` / `no`, or blank when the roster does not know                                                      |
| `permission`              | The DCS access already granted, else `UofT-CSlab-noDiskusage-justSlack`                                   |
| `date_of_this_row_change` | The filing date                                                                                           |
| anything else (`UTORid`)  | Left blank for the sysadmin                                                                               |

`career_stage` is limited by the sheet's validation to `grad student (at uoft)`,
`undergrad (at uoft)`, `postdoc (at uoft)` and `external (from another org)`. `dcsCareerStage` in
`dcs-roster-sheet.ts` derives it from the member's roles and `at_uoft`:

- `at_uoft` is `false`: `external (from another org)`.
- `at_uoft` is `true`: `postdoc (at uoft)` for a Postdoc, `grad student (at uoft)` for a PhD or
  Master's Student, `undergrad (at uoft)` for an Undergraduate Student, checked in that order.
- `at_uoft` is unknown and every role is External Collaborator or Industry Researcher:
  `external (from another org)`.
- Anything else is left blank. The three "(at uoft)" values tell DCS the account is sponsorable, so
  a student role alone does not earn one.

The sheet is one row per person. Somebody already on it is skipped rather than filed -- at proposal
time, and again at execution, because a row typed in by hand while a card waited must win over the
card. "On it" is matched widely, since older rows were typed by hand under generated `mem_…` ids:
the `adminbot_internal_id`, any address in the `non_dcs_email` cell, or the name (ignoring accents,
case and spacing). A member with a card already waiting in Pending Actions is skipped too.

### Catching up members who predate this

`POST /members/dcs-roster/backfill` files a card for every full member and major coauthor (alumni
excluded) the sheet does not have yet. It is a **dry run unless the body says `"dry_run": false`**:
the dry run returns `owed`, `already_on_sheet` (with the matched row) and `missing`, and files
nothing. A real run leaves the cards in Pending Actions; an admin session that has read the list may
add `"approve": true` to approve them on the same click (the service token gets a `403` for that).
Re-running is safe -- anyone with a waiting card is skipped. It reads the live sheet once and answers
`503` when no sheet is configured. Either outcome is audited as
`auth.dcs_roster_row_added` / `auth.dcs_roster_row_failed`, with the account name and nothing
resembling a credential; the access audit grades its DCS baseline row on those.

No password is written. The sheet dropped its `dcs_password` column, and if one comes back the role
change still leaves it empty: where an initial credential goes is a decision for whoever adds the
column, not a side effect of a role change.

### The guide's own filing (opt-in)

Sending the full-member onboarding guide used to file this row itself, positionally and with a
generated password it then mailed to the member. It now does that only when a send asks for it
with `add_dcs_roster_row: true` -- the role change above already reaches everyone the guide reached,
and both defaulting on would ask the department for every new full member twice. Against the sheet
as it is now, that path refuses on its header check (there is no `dcs_password` column); it stays
for a sheet that has one. The rest of this section describes it.

Its columns, which `DCS_ROSTER_SHEET_COLUMNS` in
`extensions/adminbot/src/workflows/onboarding/dcs-roster-sheet.ts` declares and checks against the
live header before every write:

`full_name`, `adminbot_internal_id`, `dcs_username`, `dcs_password`, `non_dcs_email`,
`career_stage`, `at_uoft_or_not`, `permission`, `date_of_this_row_change`

A row is one account. `dcs_username` is chosen from three candidates, in the lab's order of
preference -- `firstname`, `lastname`, then `{first initial}{lastname}` -- taking the first that is
held by nobody on the sheet, nobody on the roster and nobody on apps0, read live right before the
write (see "Checking a new username against the department" above; it fails closed the same way
here). A name with no family name in it is refused
rather than guessed at, and so is a name with all three candidates taken; both report a failure for
a human to file by hand. The guide itself still goes out either way -- the row is a side errand,
and the member is waiting on the mail.

The cell holds a **bare account name**, not an address. `dcs_username` is the unix account DCS
sponsors, the roster contract spells it bare ("e.g. `akim`"), the sysadmin's roster is keyed on
that string, and the rows already on the sheet are bare. The `@cs.toronto.edu` address is rendered
where it belongs, in the credentials mail to the member. Comparison runs both sides through
`normalizeDcsUsername`, which strips a domain if a hand-typed row carries one -- without that, a
bare `andrew` on the sheet and a generated `andrew@cs.toronto.edu` never match and the taken-check
silently passes every collision through.

`permission` defaults to `UofT-CSlab-noDiskusage-justSlack`, the least-privileged provisioned value
in `contracts/compute-access.ts`, unless the roster already grants this person something. That
value was called `UofT-slack-only` until 2026-11-01; a record still holding the old spelling is
written with the new one. An
escalation is a deliberate later row, never a side effect of onboarding.

`at_uoft_or_not` is left blank when the roster does not know. It is never written as "no": that
would report an absence of information to DCS as a claim about somebody's eligibility.

### The temporary password

`dcs_password` is generated per member, 20 characters from an alphabet with no `0`/`O` or
`1`/`l`/`I` in it, and it is the initial credential for the account the sysadmin creates. It
replaces nothing on the portal side -- `ADMINBOT_SEEDED_PORTAL_PASSWORD` is a separate thing and is
unchanged.

It is written to two places and only two: the sheet cell, and the credentials mail to the member.
It is deliberately **not** in the audit log (`auth.dcs_roster_row_added` records the username
only), not in the `POST /onboarding/guide` response payload, and not in the dry-run transcript,
which prints `DRY-RUN-NOT-A-PASSWORD` instead. The mail is sent as its own message rather than
folded into the guide, because the guide is cc'd to project leads on most sends.

A row that landed with an unsent credentials mail is reported as `added: true` with an error that
says to send the credentials by hand and **not** to re-run the filing -- re-filing asks for a
second account under a second password.

Because the password lives in a spreadsheet cell, treat the sheet's sharing as the blast radius and
have the sysadmin force a change on first sign-in.

## Onboarding cycles

A member's setup checklist is a **cycle**, not a one-off. It opens at registration and re-opens
whenever their `status` or `privilege_level` changes -- the two facts that change what the lab is
asking of them.

Re-opening clears the acknowledgement on the steps flagged `reaffirm_on_standing_change`, and only
those: today, compute access and the communication norms. Everything else -- follow the lab on
LinkedIn, put a photo on your profile, set your Drive folder up the agreed way -- is one-time fact,
and re-asking all of it on every promotion would teach people to click through reading material
without reading it, which is the one failure a checklist of reading material cannot survive.

`opened_at` is why the cycle is a thing rather than the checklist simply existing: it is the clock
the follow-up runs on. Without it, "still not done after ten days" could only be measured from the
account's creation, so somebody promoted in their third year would be chased on day one about a
checklist that opened that morning.

The follow-up (`scripts/adminbot-onboarding-chase-cron.sh`) asks once at ten days and every two
months after that. It names the outstanding steps rather than counting them, and says _why_ the
list re-opened -- a member who finished onboarding two years ago and has just been promoted would
otherwise read it as a bug. It is deliberately not an escalating nudge.

## Nudges, and which of them escalate

Every nudge goes three ways: a Slack DM, a notification in the portal, and a warning across the top
of the member's dashboard. The notification is filed before the send and kept whatever the send
does, so a Slack outage -- or a member with no linked Slack account -- cannot be what decides
whether somebody was ever told.

| Nudge                          | Runs                | Channel        | Escalates |
| ------------------------------ | ------------------- | -------------- | --------- |
| Setup checklist still open     | 10 days, then 60    | Slack          | no        |
| Onboarding follow-up           | 5 business days, +3 | Slack          | **yes**   |
| Never signed in                | every 3 days        | Slack          | no        |
| Thesis deadline approaching    | 14 days before      | Slack          | no        |
| Thesis ready to grade          | 5 days after        | Slack          | no        |
| Finishing month approaching    | 2 months before     | Slack          | no        |
| Alumni transition due          | month passed        | Slack          | no        |
| Graduation ceremony            | 3 months before     | Slack          | no        |
| Paper evidence slots           | weekdays 09:10      | Slack          | **yes**   |
| Profile fields / term timeline | weekdays 09:20      | Slack          | **yes**   |
| Pre-registration               | Thursdays 14:00     | Slack          | **yes**   |
| PaperFlow venue stage          | weekdays 09:00      | email          | no        |
| Weekly paper updates           | Mondays 10:00       | Slack          | no        |
| Meeting attendance             | Mondays 09:30       | Slack          | no        |
| Profile photo                  | on demand           | Slack          | no        |
| Onboarding step                | admin-triggered     | Slack or email | no        |
| Workshop matches               | admin presses Nudge | Slack          | no        |
| Ad-hoc admin nudge             | admin types it      | Slack or email | no        |
| Paper nudge by author order    | admin types it      | Slack or email | no        |

### How every nudge looks, and who it is from

Every nudge, from any sweep or from an admin, goes through `sendMemberNudge` and the shared
renderer (`workflows/nudges/nudge-format.ts`):

- **Slack** gets mrkdwn: the title in bold, the message with real bullets and numbered lists, the
  link, and the sign-off.
- **Email** gets a plain-text part and an HTML part: short paragraphs, real lists, and the link as
  a button.
- **The sender is always AdminBot.** The server signs every message "-- AdminBot" and strips a
  personal sign-off by the admin who pressed send ("Thanks, Ayush", "-- Ayush", "this is Ayush"),
  along with any other closing name. The admin's name is never in From, Reply-To or the
  footer. The audit row (`member_nudge.sent`, with `personal_sign_off_removed` when something was
  cut) still records who sent it.
- **Replies come back to AdminBot.** No Reply-To is set, so an email reply lands in AdminBot's own
  mailbox, where the reminder-reply pass matches it to the send.
- **The link** is the Control UI (`https://admin.safe.eu` unless `ADMINBOT_CONTROL_UI_URL` says
  otherwise), or, for a paper nudge, the paper's own page.

### Nudging a paper's authors in order

`POST /papers/{paper_id}/nudge` (maintainers only) asks a paper's authors in print order:

1. Authors AdminBot may not nudge are skipped, each with a reason the preview shows: outside the
   lab, alumni ("member is alumni"), the head professor, do-not-contact, on leave, or not on the
   nudge list.
2. The first nudgeable author always gets the nudge. Later nudgeable authors get it too, up to
   `through_position` (default 3).
3. Each author gets Slack when they have a live Slack account, else email (`channel` can force
   one).
4. When every linked author is off the nudge list, they all get **one** email instead: the first
   by print order in To, the rest in CC, opening with an apology for writing to people on the
   no-nudge list. Alumni, the head professor, do-not-contact members and authors outside the lab
   are never added to it. If nobody has an email address, the call fails with a 422 that says so.

The call is a preview unless the body has `dry_run: false`. The preview returns the plan, the
skips and the exact Slack and email text. From the CLI:

```bash
adminbot call post-papers-by-papers-id-nudge PAPER_ID --message "Please add the camera-ready PDF."
adminbot call post-papers-by-papers-id-nudge PAPER_ID --message "Please add the camera-ready PDF." --live
```

A reply to the group email from any author on it is matched back to the paper, and filed under
whoever replied. The scheduled paper sweeps do not route this way yet.

### Keeping the paper reminder short

The paper evidence reminder is one Slack DM per person, and it is bounded:

- **At most two papers and three items per paper** per message, nearest deadline first and
  deadline-bearing items first. Anything cut is named ("…and 2 more", "1 other paper will come up
  next time") and is **not** stamped in the nudge ledger, so it is still due on the next run.
- **No repeated how-to.** Once a person has been nudged about an item, the generic "how to" text is
  dropped; refusals and review findings are kept because they are specific.
- **Quieter when nothing changes.** After two nudges on the same item the interval doubles from 7
  to 14 days, unless the item is deadline-bearing and the paper's deadline is within 14 days.
- **Progress is said first.** "Thanks, already in: ..." lists what the author has done (four names,
  then a count) before what is still open.

The profile photo nudge runs through the shared campaign module (filter, dry run, confirm guard,
ledger, pacing, audit). See [Nudge campaigns](/tools/adminbot-nudges).

### The onboarding follow-up ladder

The onboarding email itself is queued by a person -- from **Add member**, from the Onboarding
section's sheet selection, or by the weekly sweep -- and approved by one. What follows it is
not:

1. **Five business days** after the welcome, if the member has neither signed in nor edited
   anything, a Slack reminder. Business days, so somebody welcomed on a Thursday is not chased over
   their first weekend.
2. **Three days later**, a second reminder, which says it is the second and says the next thing that
   happens is a person.
3. **Five days after that**, both reminders land on the professor's page under that member's name,
   and AdminBot stops asking.

Any sign of life ends it at any step -- a sign-in or an edit the member made themselves. The
escalation writes `escalated_at` on the notifications the ladder already filed, so it arrives in the
queue the professor's page already reads rather than in a second list to remember to check.

Running alongside it is a standing **engagement reminder** for anyone AdminBot has not seen in a
while. "Seen" is one derived `last_active_at` over every channel a member can show up on: a web
sign-in, a day the web app saw them, the CLI (an API-token request stamps `last_cli_at`, throttled to
once every ten minutes), an edit they made themselves, and Slack when the activity sweep measured
them as active. The profile overview shows the same value with its channel breakdown, and adoption
counts it, so every "is this person around" reader agrees.

Who is reminded, how, and how often is a per-group table in `contracts/engagement.ts`
(`adminBotDefaultEngagementPolicy`). Every `member_type` has its own row, plus `part_time`; a
coverage test fails the build if a new type is added without a decision. The dormant columns apply
to the sign-in reminder only:

| Group                                                            | Long-term reminders                        | Cycle   | Channel | Quiet after | Every    | Max | Then      |
| ---------------------------------------------------------------- | ------------------------------------------ | ------- | ------- | ----------- | -------- | --- | --------- |
| `full`                                                           | dormant, onboarding, profile, weekly notes | 2 days  | Slack   | 14 days     | 3 days   | 5   | professor |
| `part_time`                                                      | dormant, onboarding, profile, weekly notes | 5 days  | Slack   | 30 days     | 7 days   | 2   | stop      |
| `own-pace-advisee`                                               | dormant, onboarding, profile               | 7 days  | Slack   | 30 days     | 14 days  | 2   | stop      |
| `coauthor-major`                                                 | dormant, onboarding, profile, weekly notes | 5 days  | Slack   | 21 days     | 7 days   | 3   | professor |
| `coauthor-minor`                                                 | dormant, onboarding, profile, weekly notes | 10 days | email   | 45 days     | 14 days  | 2   | stop      |
| `disappearing-coauthor`                                          | dormant, onboarding, weekly notes          | 10 days | email   | 30 days     | 14 days  | 2   | stop      |
| `coauthor-discussant-or-designer`, `slightly-better-than-emails` | onboarding, weekly notes                   | 14 days |         |             |          |     |           |
| `interviewee`                                                    | onboarding                                 | 7 days  |         |             |          |     |           |
| `alumni`                                                         | alumni check-in only                       | 90 days | email   | 180 days    | 180 days | 1   | stop      |
| `external-prof`, `benefit-*`, `acquaintance`                     | off (welcome only)                         |         |         |             |          |     |           |
| `adminbot-admin`, `adminbot-developer`, `mailing-list`           | off                                        |         |         |             |          |     |           |

**One reminder per cycle, across every sweep.** The five long-term reminder kinds -- the dormant
sign-in reminder, the onboarding chase, the mandatory-profile-fields reminder, the weekly-notes ask
and the alumni check-in -- share one clock: a `long_term_reminder` row in the nudge ledger per
member, stamped by whichever sweep actually reached them. Every sweep checks it first, so a member
who got the profile reminder on Monday does not also get the sign-in reminder that afternoon; it
waits until their group's cycle (counted in UTC calendar days) has passed. A held reminder is
reported under the sweep's `skipped` as "already sent a long-term reminder this cycle", and a kind
the group has turned off is dropped without a report. Because the weekly-notes ask can only go out
on Monday, its cron runs at 09:15, ahead of the profile reminder at 09:20, so it gets the slot.

A reminder an admin sends to members they picked by hand goes through regardless and still stamps
the clock. Escalations to the professor are not reminders to the member and are never held.

A member with no `member_type` -- most of the imported roster -- still gets the reminders that are
about something concrete they have not done (onboarding, profile fields, weekly notes), on a
3-day cycle, but never the dormant sign-in reminder or the alumni check-in, which need a group to
pick a cadence and a tone. The disengagement sweep lists them under `unclassified` so an admin can
type them.

A member's group is read from standing first (alumni, then `part_time` status), then from the most
engaged `member_type` token, so going part-time or leaving lowers the expectation rather than
keeping the old one. Alumni get one gentle email about their alumni access and are never
escalated; they reach this path only through the policy, never through the general nudge path,
which still refuses them.

The table is a default. `engagement_policy` in Settings (admin session only) overrides any field
of any group and stores only the differences; `{}` goes back to the shipped table, and an unknown
group, field or channel, a non-integer day count, or a blank template is refused. No setting
reaches the rules: the nudge list (`receives_nudges`), do-not-contact, the head professor, and the
onboarding ladder, which owns every member it is still chasing so nobody is reminded twice.

A reminder counts only once it reached the member (a portal card, or a channel send that went out
or may have), and the count resets when they come back, so a new quiet spell starts again from one.
The count lives on its own ledger domain, `engagement_reminder`: the old never-signed-in rule's
`dormant_account` counts had no end and are not carried over, so every member starts the policy at
zero. Running out of reminders escalates once per spell, recorded as an `engagement_escalation`
row; a count already past a lowered `max_reminders` escalates once too rather than going silent. An
email-channel member with no address is skipped; one with a malformed address (a stray trailing dot
pasted from a sentence, say) is skipped and listed under the sweep result's `flagged` for an admin
to fix, rather than sent to a bounce.

**Off until `ADMINBOT_ENGAGEMENT_ENFORCE=1`.** The policy reaches groups the old sweep never
messaged, so it ships previewing, like the activeness policy. The switch is read by the service
(set it in the service's env file and restart). Off:

- The disengagement sweep sends what it sent before the policy: the onboarding ladder, reading only
  sign-ins and self-edits as it always has, and the never-signed-in reminder ("You have never signed
  in to AdminBot") to full members every three days, on the `dormant_account` ledger.
- No sweep is held on the shared cycle, and no group is switched off: the profile, weekly-notes and
  checklist reminders go to exactly whom they went to before. Their sends are still stamped on the
  `long_term_reminder` clock, so the cycle has real history behind it when the policy is switched on.
- The sweep's result carries `enforced: false` and `preview: { would_remind, would_escalate }`, the
  members the policy's standing reminder would have reached this pass (with their group and
  channel), after the do-not-contact, head-professor, nudge-list and address checks. The audit
  entry `members.disengagement_swept` names the same ids, and the cron run prints them. Nothing in
  the preview is sent or written to the ledger.

On the first pass with it on, every member the preview listed gets their group's first reminder
(subject to the cycle), and nobody is escalated on that pass.

Both run from `scripts/adminbot-disengagement-cron.sh`, which is safe to run daily: the cadences
live in the service, so a doubled crontab cannot turn either into a daily nag.

The four that escalate are the four where nobody finding out costs something that cannot be
recovered later: a missing submission link when the deadline does not move, a blank profile or
timeline that everything downstream is planned from, a paper the group meeting cannot plan around
because nobody registered it, and a member who never arrived at all -- who is the one case where
the thing that has gone wrong is invisible from every other page, because somebody who has never
signed in generates no rows anywhere. The rest are worth saying and worth reading, and a sweep that
pulled the head professor into every unanswered one would train everybody to ignore the ones that
matter.

The onboarding ladder escalates on its own schedule rather than through
`adminBotNudgeEscalateAfterDays`: it has already asked twice on a clock the lab chose, so the
generic five-days-unread rule would only ask a third time before doing the same thing.

An important nudge that is still unread after `adminBotNudgeEscalateAfterDays` (five) is stamped
`escalated_at` and appears on the professor's page, under that member's name, with everything of
theirs that is overdue. The member gets one Slack DM saying it has gone there. It escalates once.

**AdminBot sends the PI nothing.** Not a Slack DM, not a portal notification, not a dashboard
warning -- their entire queue is the escalation list on their own page. Two rules keep it that way:
`sendMemberNudge` refuses the head professor ahead of the notification write, which covers every
sweep because that function is the only place a notification is ever created; and the escalation,
which used to open a three-way DM with them in it, now writes only to the desk.

The member is still told, and told where it went, so this is not a private complaint about them --
which was the reason the three-way DM existed. What changed is that the professor reading it in a
DM was the same item said twice to the one person who cannot act on it by replying.

`POST /nudges/send` -- the one route where the text and the recipients come from a browser --
deliberately drops `important`. The reason the escalation can auto-execute is that nothing but a
server-computed sweep can raise the flag, so "AdminBot escalated this" cannot come to mean "an
admin typed something and waited".

## Replies to reminders

When a member answers one of AdminBot's own reminders (a PaperFlow stage, a paper slot, a
rec-letter reminder or any other nudge-ledger domain), the hourly email pass matches the reply to
the send by Gmail thread, falling back to the subject. It only does this when the sender is the
member who was nudged. The model then reads the reply as done, not applicable, needs time,
submitted or a question.

**With `ADMINBOT_REMINDER_REPLY_AUTO_ENABLED=1`**, a reply is applied without an admin only when
all of these hold:

- Gmail's own `Authentication-Results` header shows an aligned SPF, DKIM or DMARC pass for the
  From domain, and From is the nudged member's roster address. Only the first header in the
  message's ordered header list is read, and only when its authserv-id is `mx.google.com`. The
  parser respects quoted strings and comments, so a `dmarc=pass` hidden inside one does not count.
- It is a direct reply on the reminder's own Gmail thread, and its `In-Reply-To` or `References`
  header contains exactly the Message-ID AdminBot stored when it sent that reminder. A match by
  subject alone never qualifies.
- It is not forwarded, there is no Reply-To pointing elsewhere, and only the text the member wrote
  above the quote is read. Forward and quote markers are recognized in English, French, German,
  Spanish, Italian, Portuguese and Chinese. A quote whose structure is not recognized makes the
  reply a proposal. So does anything left below a signature ("--", "Sent from my iPhone" and its
  translations) other than sign-offs and a name, such as a quote header in another language or more
  text.
- The model reads it as a plain "done" for that one open PaperFlow stage, at confidence at least
  0.8, with no later stages and no "moved elsewhere". A fixed check must agree: the member's own
  text is only a short "done" phrase, an optional greeting and thanks, and a sign-off. If the model
  and the check disagree, the reply becomes a proposal.

The model only chooses between this path and an admin proposal. Nothing it writes, neither a note
nor a URL, goes into the record.

- `reminder_reply.apply` (T1) closes that one stage as `recorded_by: "reply"`, with the reply's
  message id and a fixed note. Its audit row is `reminder_reply.applied`. It is keyed on the Gmail
  message id across all statuses, so the same reply is applied and mailed at most once, even when
  two passes run at the same time. In one store transaction with the stage write, it withdraws
  any review proposal still pending or approved for the same reply. On SQLite this is a single
  `BEGIN IMMEDIATE` transaction, so a crash between the two leaves neither, and another process
  executing an approved review proposal for the reply either waits for the commit and is refused,
  or runs first, after which the apply is refused. An apply filed but never executed (for example, the process stopped
  in between) is executed by the next pass rather than treated as a duplicate.
- `reminder_reply.confirm` (T1) then sends one receipt from the bot mailbox (`ADMINBOT_BOT_EMAIL`).
  The receipt is a fresh `gmail send` to the roster address, never a reply. It uses a fixed
  template naming the stage and ends with how to undo it.
- An authenticated reply from the same member whose first own line starts with "undo" runs
  `reminder_reply.undo` (T1) and sends a second fixed receipt. Anyone else gets a 403 or a 404.
  The undo removes only the evidence row this reply wrote, so a row an admin recorded since is
  kept. It puts the reply back in Needs Review and is audited as `reminder_reply.undone`.
- All three types are internal: `createProposal` refuses them, and each execute re-checks the
  match, the authentication and the receipt against the record.

Every other reply becomes an `email_review.resolve` proposal (T3) and changes nothing until a named
admin approves it. That includes questions, low-confidence readings, "not applicable" or "moved
elsewhere", and unauthenticated, forwarded or subject-matched mail. The proposal sends no receipt
and does not quiet the nudge: the chase is snoozed only when the approved proposal executes, so a
rejection leaves the reminders as they were. Approving a resolution that dismisses the reply (for
example, a question) does not snooze anything, and the snooze leaves alone any target the resolution
itself already set as `reminder_snoozed`, so a member's own "until" date is kept.

With the flag off, every reply takes that review path. This covers email only; Slack replies to
reminders are not read.

### Emails that take a reply

Each email below names the exact words its reply can use. A reply made only of those words, sent
by the person asked and passing the checks above, is applied without an admin; anything else goes
to review.

| Email                                                     | Reply words                                                                                   | What the words do                                                     |
| --------------------------------------------------------- | --------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| PaperFlow stage question (`member_nudge.send`)            | "done", "not yet", "not applicable"; for reviews, rebuttal and decision "accepted"/"rejected" | Close the stage, snooze it two weeks, skip it, or record the decision |
| Duplicate paper question (`duplicate_check.ask`)          | "same", "different"                                                                           | Merge the two records, or close the question                          |
| Rec-letter reminder to the head professor (one letter)    | "done"                                                                                        | Mark the letter submitted                                             |
| Rec-letter overdue check to the student (one letter)      | "done"                                                                                        | Mark the letter submitted                                             |
| Receipt after an applied reply (`reminder_reply.confirm`) | "undo"                                                                                        | Take the applied change back                                          |

A reminder covering several letters names no reply words: "done" would not say which one. Papers
OpenReview is already watching are not asked about reviews, rebuttal or decision at all (see
[PaperFlow nudges](adminbot-paperflow-nudges.md)). Other mails (onboarding, engagement and
manual nudges) still go to review when answered.

Once an accepted paper's conference has been held, the conference stage and its attendance
roll-call are no longer asked about. The same applies once the deadline dataset lists only a later
edition of the venue (for example, an ICML 2026 workshop once ICML 2027 is listed).

Replies already waiting in review can be settled the same way. The command below is a dry run by
default: it writes nothing and sends nothing.

```bash
node --import tsx scripts/adminbot-reminder-replies-backfill.ts --database <path>
```

For each reply it prints either:

- "would apply", with the exact receipt and its recipient; or
- "stays in review", with the reason.

A held reply with no recorded sender authentication stays in review. Sender authentication is read
only from the review proposal the service filed itself under its internal key; a proposal filed by
anyone else for the same reply stays in review whatever it claims. The output then lists the
papers whose conference questions stop. `--apply` runs the same checks and actions as the live
path, and rejects the stale review proposal of any reply it applies.

### Answering a Slack reminder with a reaction

A Slack reminder about exactly one item (one PaperFlow stage, one paper slot or one ledger item)
ends with a short legend: ✅ done, ⏳ I need two more weeks, 🚫 this doesn't apply to me. The
member answers by tapping that reaction on the message; anything else is still a normal reply in
the DM. A reminder that covers several items has no legend, because one tap would not say which
item it means.

Every 15 minutes, `scripts/adminbot-slack-reactions-cron.sh` calls
`POST /nudges/slack-reactions/run` with `dry_run: false`. The run reads the reactions on each
reminder sent in the last 30 days, from the member's own DM. It counts only the member's own
reactions; reactions from anyone else are ignored. Each answer is filed once as a proposal, so
the audit log records who tapped what, on which message, and what AdminBot did about it.

| Reaction | Applied without an admin when                 | What it does                                             |
| -------- | --------------------------------------------- | -------------------------------------------------------- |
| ✅       | the item is a PaperFlow stage                 | Closes the stage (recorded as the member's own evidence) |
| ⏳       | the item is not a rec-letter deadline         | Snoozes that one reminder for two weeks                  |
| 🚫       | the item is a PaperFlow stage or a paper slot | Skips the stage or waives the slot                       |

Anything else goes to the admin queue as `slack_reaction.review`, and nothing changes until an
admin acts on it. That includes:

- ✅ on a slot that needs a file or link;
- two different answers on one message;
- an item that has already closed.

Removing a reaction later does not undo the answer; an admin reverses it on the website. No
confirmation message is sent for a reaction. The route previews by default (`dry_run` omitted), is open only to admins and the automation
principal, and answers 503 on a server with no Slack bot token. Set
`ADMINBOT_SLACK_REACTIONS_DRY_RUN=1` to make the cron preview only.

### Delivery records and automatic retry

Each Slack or email send gets a delivery record, keyed on its action id. This covers nudges,
Slack messages, paper-author nudges, poster notices and the mail types gog sends. The record holds:

- the channel, the recipient and the member;
- every attempt, with its time and outcome;
- the status: `sending`, `delivered`, `retrying`, `failed` or `gave_up`;
- the last error;
- the provider's proof. For Slack this is the DM channel, the `ts` and a permalink. For email it
  is the Gmail message id, the thread id and the RFC `Message-ID`.

Each outcome is also written to the audit log as `delivery.sent`, `delivery.failed`,
`delivery.retried`, `delivery.reconciled` or `delivery.gave_up`.

A failed send is retried automatically. By default the retries come 2, 10 and 30 minutes after
the failure. Set `ADMINBOT_DELIVERY_RETRY_DELAYS_SECONDS` (for example `120,600,1800`) to change
the delays, or set it to `0` to turn retries off. The server runs the due retries itself, once a
minute and up to five sends at a time. No cron job, route or person has to start them.

A send is never repeated while it may already have arrived. The Slack call can time out after
AdminBot's 60-second limit, and gog can raise an error after reaching Google. In both cases the
message may have gone out, so the record is marked as needing a check. Before any resend, the
retry pass looks in the member's DM or in the mailbox:

- If the message is there, the record becomes `delivered`, with the ids found.
- If the message is confirmed absent, it is sent again.
- If the provider cannot be asked, the record becomes `gave_up` for a maintainer to check by hand.

A Slack refusal that no retry can fix fails at once and is not retried: an unknown channel or
user, an archived channel, or a message that is too long.

Reading the records is for maintainers only. Admins and the automation token get 403. Only verify
calls the provider:

```bash
adminbot call get-deliveries --since 2026-12-16 --status failed
adminbot call get-deliveries --member-id <member-id> --channel slack
adminbot call get-deliveries-by-deliveries-id <action-id>
adminbot call post-deliveries-by-deliveries-id-verify <action-id>   # look in Slack / Gmail
```

`verify` only reads. It records whether the message was found, and it never sends anything.

Why nudge sends were slow: AdminBot posts to Slack by running
`openclaw message send` as a child process. When `channels.slack.botToken` is a SecretRef, that
command first asks the gateway to resolve it (`secrets.resolve`), and it waits up to 30 seconds
before it resolves the token locally. A gateway that is unreachable or unpaired therefore adds
about 30 seconds to every DM. The warning about this goes to stderr, and AdminBot reads stderr
only when a send fails, so nobody saw it. A send that is still running at 60 seconds is killed.
Before this change, that kill was reported only as `exit 1`, although the message may already
have been posted. The error now says that the send timed out and may have been sent. To fix the
delay on the host, make the gateway reachable, or give the Slack bot token directly.

## Duplicate paper checks

When two paper records look like the same paper, an admin asks one of its authors:

```bash
adminbot call post-papers-by-papers-id-duplicate-check SURVIVOR_ID --duplicate-id DUPLICATE_ID --member-id MEMBER_ID
```

This sends a fixed email, `duplicate_check.ask` (T1), to the member's roster address. It asks
whether the two titles are the same paper and ends with `Please reply "same" or "different".` The
member must be an author of the paper being kept. Asking the same member about the same pair again
sends nothing. The service records the Gmail thread, the sent Message-ID, both paper ids and the
member asked.

The mail pass reads replies on that thread before it reads reminder replies:

- A plain "same" (or "yes, same", "same paper", "it's a duplicate") runs `duplicate_check.merge`
  (T1). The reply must come from a lab member who is an author of either paper. As with reminder
  replies, it must also be authenticated, not forwarded, name the question in its reply headers, and be read the same
  way by the model and a fixed phrase check, at confidence at least 0.9. In one store transaction
  the merge does the following:
  - deletes the duplicate record and keeps the survivor;
  - joins the two author lists;
  - fills any field the survivor left empty from the duplicate;
  - copies across checklist slots and weekly updates the survivor lacks;
  - adds a note to the survivor naming the duplicate and its submission id.
    The audit row is `paper.merged`, and it keeps the full retired record.
- A plain "different" (or "no, different paper") runs `duplicate_check.close` (T1), audited as
  `duplicate_check.closed`. Nothing else changes.
- Anything else, such as a question, a reply that fails a check, or a later reply that contradicts
  the first, goes to the email review queue (category `duplicate_check`). The review reason names
  the question's action id and both papers.

Each pair has one outcome. A second "same" from a co-author does nothing. All three types are
internal: `createProposal` refuses them.

### Finding likely duplicates

The daily `adminbot-paper-duplicate-check` job runs `POST /papers/duplicate-check/run` with
`dry_run: false` and asks the question itself. Two records are a likely pair when they share an
OpenReview forum, share an arXiv id (any version), have the same title once case and punctuation
are ignored, or have titles of at least four words with a word overlap of 0.8 or more and a shared
author. The older record is the one kept. The question goes to the kept paper's first full lab
member on the author list, or else the other paper's. A pair that was ever asked about, in either
order and to anyone, or already merged or closed, is not asked again. At most three questions go
out per pass; the rest are reported as `deferred` for the next day. A pair with no lab member on
either author list is reported as `unroutable` and nobody is mailed.

Without `dry_run: false` the route only lists each pair, its reason and whom it would ask:

```bash
adminbot call post-papers-duplicate-check-run
```

## Scheduled passes

Every recurring AdminBot job is declared in [`config/adminbot-cron.json`](../../config/adminbot-cron.json)
and applied with:

```bash
scripts/adminbot-cron-sync.sh            # apply the manifest
scripts/adminbot-cron-sync.sh --dry-run  # show what it would change
```

The sync is idempotent -- a job already in the store is edited to match rather than added again --
so it is safe on every deploy and is the intended way to change a schedule. It never removes a job
the manifest does not mention; it names it and leaves it alone.

Registration used to be a `pnpm openclaw cron add` block copied out of whichever doc described that
feature. Three of the fourteen wrappers had one and the rest were registered by hand on the host, so
"what does AdminBot run, and when" could only be answered by reading the cron store on Aurora -- and
a job that was never registered is silent: nobody is nudged and nothing errors.

| Job                                   | Schedule             | What it does                                                                                |
| ------------------------------------- | -------------------- | ------------------------------------------------------------------------------------------- |
| `adminbot-email`                      | `5 * * * *`          | Hourly inbound email triage pass                                                            |
| `adminbot-openreview`                 | `15 0,6,12,18 * * *` | Reviewing-cycle pass, four times a day                                                      |
| `adminbot-citation-checks`            | `25,55 * * * *`      | Check the citations of each new OpenReview submission version                               |
| `adminbot-iclr-integrity`             | `12 * * * *`         | Pangram AI-text score of new ICLR versions; Slack alert on AI text/citations                |
| `adminbot-meeting-artifacts`          | `20 * * * *`         | Meeting artifact drop-folder pass                                                           |
| `adminbot-member-directory`           | `40 5 * * *`         | Daily Slack timezone/directory sync                                                         |
| `adminbot-slack-directory`            | `45 5 * * *`         | Daily Slack channel directory refresh                                                       |
| `adminbot-deadline-refresh-venues`    | `50 5 * * *`         | Refresh conference/workshop deadlines from official CFPs                                    |
| `adminbot-deadline-refresh-matches`   | `20 6 * * *`         | Re-map papers onto the refreshed deadlines                                                  |
| `adminbot-vector-roster`              | `30 6 * * *`         | Daily Vector sponsor spreadsheet refresh                                                    |
| `adminbot-graduations`                | `15 8 * * 1`         | Confirm finishing months, chase alumni transitions, and arrange the ceremony                |
| `adminbot-slides-working-groups`      | `20 7 * * 1`         | Propose the working-groups slide update ([details](../operations/slides-working-groups.md)) |
| `adminbot-city-channels`              | `10 7 * * 1,4`       | Add members to their city Slack channel once a city reaches four                            |
| `adminbot-email-templates`            | `30 8 * * 1`         | Check the email-template doc against the shipped copy                                       |
| `adminbot-paperflow-nudges`           | `0 9 * * 1`          | PaperFlow venue-stage nudges, once a week                                                   |
| `adminbot-paper-slot-nudges`          | `10 9 * * 1-5`       | Chase the evidence each paper still owes                                                    |
| `adminbot-mandatory-fields`           | `20 9 * * 1-5`       | Chase profiles and term timelines that are still blank                                      |
| `adminbot-onboarding-chase`           | `40 9 * * 1-5`       | Chase setup checklists still open after ten days, then every two months                     |
| `adminbot-thesis-milestones`          | `50 9 * * 1-5`       | Guidebook nudge before a thesis deadline, grading reminder five days after                  |
| `adminbot-paper-duplicate-check`      | `25 3 * * *`         | Ask an author about paper records that look like the same paper                             |
| `adminbot-auto-social`                | `35 * * * *`         | Draft X and LinkedIn posts for newly ready papers and ask coauthors to sign off             |
| `adminbot-paper-stages`               | `45 * * * *`         | Verify the evidence, advance each paper on it, and queue the PI's gate                      |
| `adminbot-rec-letter-reminders`       | `25 10 * * *`        | Mail the head professor the letters due within three days                                   |
| `adminbot-rec-letter-overdue-confirm` | `35 10 * * *`        | Ask students whether a past-due, still-open letter went in (off until enabled)              |
| `adminbot-professor-digest`           | `8 * * * *`          | Daily digest to the head professor of what is overdue, due soon, or long waiting on her     |
| `adminbot-meeting-attendance`         | `30 9 * * 1`         | Chase members who have stopped coming to the group meeting                                  |
| `adminbot-weekly-updates`             | `0 10 * * 1`         | Ask authors for the week's paper updates                                                    |
| `adminbot-prereg-nudges`              | `0 14 * * 4`         | Pre-meeting pre-registration sweep                                                          |
| `adminbot-onboarding-confirm`         | `10 */2 * * *`       | Onboarding-step confirmation loop                                                           |
| `adminbot-nudge-escalation`           | `0 11 * * 1-5`       | Ask the head professor to chase what nobody answered in five days                           |

Times are the gateway's. The nudge passes are staggered through the morning and
`adminbot-nudge-escalation` runs after them on purpose: it reads what those passes filed, so running
it first would chase yesterday's list.

The pass stamps `timezone` from Slack's `tz`, backfills `slack_user_id` by email
for members the roster never linked, and re-tallies 7-day message counts -- one
route does all three, and the timezone is the reason it runs daily. A member
Slack answers nothing for has their zone cleared; a member the _lookup failed_
for keeps what they had, so one bad night on the Slack API cannot blank the
roster's mandatory timezone field.

The endpoint is public, but its response shape depends on who's asking:

- Signed in as **admin**: `{ mode: "full", places: [...{ ...place, members:
[{ member_id, name, source, precision, avatar_url?, last_login_at?, ip_observed_at?,
located_at?, ip_ignored?, source_label?, tz_mismatch? }] } ], unplaced, counts, ip_geolocation }`
  -- names included, plus each member's Slack avatar and, for IP-placed members,
  the time of the IP reading that placed them (`ip_observed_at`, also sent as
  `last_login_at` for older clients), for the recently-active faces shown per
  city. `source` is `login` (an IP reading), `checkin`, `roster`, `slack` or
  `device` (the browser's time zone); `located_at` is when that source said so.
  `source_label` is the row's wording by UTC day: "IP today", "IP 2d ago",
  "stated yesterday", "profile", "device time zone" and so on, with " · IP
  ignored (VPN?)" appended when `ip_ignored: "suspected_vpn"` is set (a fresh IP
  reading existed but its city disagreed with the member's clock; see
  [IP geolocation](adminbot-geoip.md#vpn-check)). A roster field typed at some
  point has no date and prints none. `tz_mismatch`
  (`{ slack_tz, place_tz, hours }`) is set when the member's Slack time zone
  keeps a clock more than two hours from the city that placed them (see
  "Slack time zone" below). `ip_geolocation` is `{ active, provider,
  trust_proxy }` (`provider` is `mmdb`, `ipinfo` or `off`), shown as the
  status line at the foot of the admin map: "Sign-in geolocation is on
  (mmdb)." or "... is off".
- Anyone else (anonymous, or a signed-in non-admin member):
  `{ mode: "summary", places: [...{ ...place, count }], counts }` -- a
  headcount per city, no names, no `unplaced` list (the header counts already
  say how many are unplaced). See the end of "Login location" below for why
  the split lands on names specifically, rather than the map as a whole.

`POST /member-map/refresh` (re-reading Slack -- see below) stays admin-only
regardless: publishing a headcount is one thing, triggering a real Slack API
call on someone else's behalf is another.

A member is placed by the first source that answers, and a country never outranks a city, whatever
it came from:

1. **The member's own device, or a recent check-in answer, whichever is newer.** The device city is
   the one the member's browser named through "Use my precise location" (see "Precise location"
   below), used for 7 days (`device_city`, `device_located_at`). The check-in answer is one the
   member gave the retired "Are you in <city>?" check-in (see "Location check-in" below), while it
   is younger than `ADMINBOT_LOCATION_CHECKIN_DAYS` (60). Both say where the member is; the IP only
   says where their network exits.
2. **A fresh, trusted IP city.** Read from the caller's current IP on every authenticated request,
   never only at sign-in (see "Login location" below), and used for 7 days after the latest
   reading (`ADMINBOT_MAP_LOGIN_FRESH_DAYS`), unless the reading was set aside as a likely VPN: its
   city keeps a clock more than two hours from the browser's time zone, else the Slack zone. It
   counts toward the map that signed-in members and admins see, and the admin's row for it says
   "IP today · approx.": an IP city is approximate. An anonymous visitor gets only what members
   stated, plus sign-in countries; the device city is never shown to them either.
3. **A stated city.** `current_city` (where they are right now), then the roster `location`, then
   the Slack profile's location field. `POST /member-map/refresh` reads each member's Slack profile
   and stamps it as `slack_location`. A member Slack no longer knows about has the stamp cleared
   rather than left stale. That only happens when the pass runs, which is why it is scheduled daily
   (`adminbot-member-map`, 06:10).
4. **A time zone's city.** The zone the member's browser reported (`last_device_tz`, under 30
   days old), then the synced Slack `tz` (`slack_tz`, while it is under 30 days old), then
   a zone written in the Slack location field, then the roster `timezone`. `Europe/Zurich` is also
   what somebody in Basel reports, so the UI says "from Slack time zone" or "from profile time
   zone", not just the city.
5. **A country.** A country written in any of the text fields above, then the IP country, unless
   that reading was set aside as a likely VPN.
   Drawn as a hollow, dashed dot on the country's centroid.

#### Precise location

Until a member allows location, the page raises the browser's own location prompt every time they
sign in or open AdminBot with a session, every time they arrive at the dashboard, and every time
the tab comes back into view. One prompt is in flight at a time. Dismissing it does not stop the
next one; only "Block" does, because the browser then refuses the page and the page stops asking.
Chrome may also quiet a prompt dismissed several times in a row. There is no banner, reminder or
message. A single control, "Use my precise location", sits under the map-visibility row in Profile and on the dashboard map card's
own-location line. Pressing it asks the browser for a city-level position
(`enableHighAccuracy: false`, 10 s timeout) and posts it to `POST /profile/device-location`, which
reduces it to the nearest place in the offline GeoNames `cities1000` table (see
[IP geolocation](adminbot-geoip.md#device-location)) and keeps only the city, region and country.
The position itself is never stored, logged, audited or returned. The line then reads
"📍 City · Change", and "Change" takes a new reading.

Once the browser has granted the permission, the page refreshes the reading silently on each visit
and whenever the tab comes back into view, at most once an hour per device; the service writes only
when the city changed or once a day. The refresh checks the permission first: on "denied" it never reads, and on "prompt" (or a
browser without the Permissions API) it asks, unthrottled, as described above. A failure shows nothing.
Members whose visibility is "stated" or "hidden" are never asked, and the service discards a
position posted for them. Each write also adds a row to the location history with
`source: "device"`, holding the city, region and country and never the position, so a new city
or the day's first reading in the same city ("still here") is logged like an IP reading. The admin
location log labels these rows "Device".

The page also reports what the browser said to `POST /profile/location-permission` with
`{ "state": "granted" | "denied" | "dismissed" }`. It sends a state and never a position. A read
that succeeds is `granted`. A refused read (error code 1) is `denied` if the permission now says
"denied", and `dismissed` otherwise, because Chrome uses the same code for Block and for closing
the prompt. An existing block or grant is reported on each visit without asking. The page sends a
state once per session unless it changes, and the service writes `location_permission` and
`location_permission_at` only when the state changes. Writes are refused under "view as" and ignored
for members who are not "auto". The member is never shown that this was noted. The reply is empty, and
the two fields are dropped from every JSON response the service sends, on any route and for any
reader. Admins see the answers only as the map coverage counts and list (see "Map coverage").

City intros never fire from an IP city alone. An IP city places a member in a city for an intro
only when the device city, a check-in answer or the Slack location agrees with it within 30 days;
a fresh device city counts on its own.

Each member chooses how they appear, under Profile, "Show me on the lab map as"
(`map_visibility`, self-editable):

- **Auto** (the default): the order above.
- **My stated city only** (`stated`): skips every IP source -- the IP city and the IP country --
  and the device city. Everything else (stated cities, time zones) applies as usual.
- **Hidden** (`hidden`): left off the map entirely, including the counts.

Only a city is ever shown. The map never carries an IP address, coordinates from a lookup, or a
history of sign-ins. Each listed member says where their place came from, for example "San
Francisco · IP today" or "Toronto · profile · IP ignored (VPN?)". The Collaborate and Dashboard tabs
reload the map when they open and every five minutes while the page is visible, and the card says
when it last updated.

The resolver copes with what people actually write: institutions (`ETH` becomes Zürich, `UWO`
London, ON), accents and spelling variants (`Tuebingen`/`Tübingen`, `Calcutta`), several places at
once (`Zurich/Tuebingen/Toronto` takes the first), "city, region, country"
(`London, Ontario, Canada`), parentheticals, and leading hedges (`Mainly Montreal`). A sign-in city
is only accepted inside the country the IP provider reported, so `London` + `CA` lands in London, ON
and never in England. Anything no source can place is listed under **Not placed** with what the
member wrote -- the signal to add the city to the gazetteer in
`extensions/adminbot/src/workflows/members/member-map.ts`, not a reason to guess. Every pin sits on
a city's (or country's) centroid from that table; no coordinates from an IP lookup are stored or
drawn. Members whose name is a do-not-contact marker (`Null,do not contact`) or a placeholder are
left off the map entirely.

### Location check-in (retired)

AdminBot no longer asks members where they are. Location comes only from automatic sources: the
live IP reading with its VPN and time-zone check, the Slack time zone and profile sync, and the
member's own Profile fields. There is no check-in strip, no `?checkin=location` link and no Slack
message. `GET /profile/location-prompt` returns only `{ drift }`, and
`GET /profile/location-places` is gone. Answers members already gave are still read, as source 2
above, until they are 60 days old; rows already in the location history keep their `checkin`
outcome.

### Slack time zone

The daily directory sync (`adminbot-member-directory`) already reads each member's Slack `tz`. It
now also stores it as `slack_tz` with `slack_tz_observed_at`, and appends a `slack_timezone` row to
the location history whenever it changes. The sync only reads from Slack; nothing is
written there.

A Slack zone is a laptop setting, so it is a weak signal and is used in only three ways:

- **Fallback.** While under 30 days old it is the first time-zone source in the order above.
- **Cross-check.** When a member is placed by a city and their Slack zone keeps a clock more than
  two hours from that city's, the admin map flags it ("Slack time zone Europe/Berlin is 6 h off").
  The comparison is made at the current instant with each zone's real offset, so daylight saving is
  handled: Reykjavík and Helsinki are two hours apart in winter (no flag) and three in summer
  (flag), and in the weeks North America and Europe change clocks on different dates the gap is
  measured as it actually is.

It never moves a stated pin. It can set aside an IP city as a likely VPN, but only when the
browser did not report its own zone, which is the better witness.

### Login location

On every successful login and every authenticated member request,
AdminBot geolocates the caller's IP and stamps `last_login_country` /
`last_login_continent`, and, when the provider answers with one,
`last_login_city` / `last_login_region`, with the reading's time in
`last_ip_observed_at` (`last_login_at` is the sign-in itself). A reading whose
city disagrees with the browser's time zone (else the member's stored device
zone, else Slack's) is logged but not stamped, and a reading with no zone to
check it against never starts meetup intros; see
[IP geolocation](adminbot-geoip.md#live-reading). A request writes only when the
city or country changed, else once a UTC day. The
provider is a local DB-IP City Lite database when `ADMINBOT_GEOIP_MMDB_PATH` is
set (city-level, no network call per sign-in), otherwise IPinfo when
`IPINFO_TOKEN` is set (country only on the free Lite tier), otherwise none; the
service logs which at startup. Setup is in
[IP geolocation](adminbot-geoip.md). This is best-effort and
fire-and-forget: it never blocks or fails the login itself. It is visible to the
member on their own profile ("Last login location", top of the Profile tab)
and to admins in the Members table.

Behind a reverse proxy (the Aurora Cloudflare tunnel, Render, Fly, etc.) the
caller's real IP only reaches AdminBot in a header, since the proxy terminates
the actual connection -- set `ADMINBOT_TRUST_PROXY=1` in that environment
(Aurora deploys and the AWS `render-env.sh` append it when it is missing) so `remoteIp()` reads it,
otherwise every login resolves to the proxy's own (private, unroutable)
address and nothing ever gets recorded. With it set, `remoteIp()` takes
`CF-Connecting-IP` when present, which Cloudflare writes and overwrites, and
otherwise the right-most `X-Forwarded-For` entry, which is the one the nearest
proxy appended. It never takes the left-most entry, which the client wrote. Leave this unset
for any deployment where the app might be reached directly: trusting the
header there would let a caller spoof both this and IP-based rate limiting by
hand-writing it.

The public meeting check-in page (`/m/<id>`) limits by the same address: 60
check-ins and 600 name lookups per 10 minutes. People on one campus network
usually share one public address, so the limit has to fit a whole meeting
arriving at once. If a larger meeting is turned away with "Too many check-ins
from this network", raise `POSTS_PER_WINDOW` in
`extensions/adminbot/src/api/server.meeting-checkin.ts`. Without
`ADMINBOT_TRUST_PROXY=1` behind a tunnel, every visitor shares that one limit.

Names are gated on read, not the map itself: the brainstorming doc describes
this as a public website function, and publishing 144 people's names and
locations was a decision worth making deliberately rather than inheriting
from the view being built -- so the map is public, but only ever in the
counts-only `summary` shape above unless the request carries an admin
session. Both `/lab_stats/member_map` and the console's Map tab reflect this
directly: a signed-out visitor (or a signed-in non-admin member) sees dots
sized by headcount with no names anywhere, and only an admin session sees who
is actually where.

### Time availability

Each member maintains their own time availability as plain text on their
profile, one period per line:

```
Until 09032026: 20% Rebuttals, 30% Studying, 50% FAR AI Collaboration
Until 12312026: 60% Game Theory, 40% Teaching
```

The date is the end of the period written as `MMDDYYYY` (ISO `YYYY-MM-DD` is
accepted too), and periods run consecutively from today. Percentages within a
period may add up to less than 100 but never more; whatever is left over shows
as unallocated rather than being scaled up to fill the bar.

`away` is the one reserved activity name, for time out of the lab entirely --
holiday, an internship, a semester elsewhere:

```
Until 12312026: 20% Thesis, 80% away (internship at DeepMind)
Until 02152027: 100% away (parental leave)
```

The reason in parentheses is optional but worth writing: it is what the chart
labels the band with. Away time is deliberately not the same as unallocated
time. Unallocated reads as spare capacity someone could take on more work in;
away is the opposite, and mixing them would tell an AC hunting for an emergency
reviewer that someone on internship is wide open. It renders in its own neutral
band rather than a categorical colour, and a member who is away for **all** of
their current period is not proposed as an emergency reviewer at all. Being
partly away does not gate them out -- they are still around, just with less time. The service parses
the text once on save and stores the structured periods, so a bad line is
rejected with a message saying what to fix.

The console renders this as a stacked chart per member, one band per period with
its width proportional to how long the period runs. The roster's Availability
column shows a compact strip for the period in force today; the full chart is on
the member's own profile and in the admin person editor. Members can set this
themselves without an admin, the same as the rest of their profile.

Use `adminbot_upsert_paper` for each paper. The standard pipeline is:

1. `brainstorming_docs`
2. `overleaf_writing`
3. `submission`
4. `google_drive_pdf`
5. `arxiv_polish`
6. `social_posts`
7. `slide_making`
8. `poster_making`

Paper records store links such as Brainstorming Docs, Overleaf view/edit URLs,
submission URL, Google Drive PDF, arXiv URL, GitHub URL, Twitter/LinkedIn
drafts, Google Slides, and poster output. For arXiv polish, track paper mentor,
affiliation, and GitHub-link checks. For social posts, authors write Twitter
first; AdminBot can adapt the content for LinkedIn and suggest tags. For poster
making, start from the top six meaningful slides and rearrange them into a
poster plan.

When AdminBot asks authors for the next paper step, record
`reminder.status="waiting_on_authors"` and `last_author_dm_at`. Calling `adminbot_list_papers` returns each paper with an estimated Gantt-style timeline derived from the current progress step. Calling `adminbot_list_paper_nudges` returns author reminders or a `head_professor_escalation` after three business days without an author reply. Set `head_professor_member_id` to Zhijing's lab-member id for Andrew's lab, then use `adminbot_propose_paper_nudge` to create the approval-gated Slack reminder that asks Zhijing to nudge the paper authors directly.
The same defaults can be managed through service settings:
`paper_escalation_business_days` and `head_professor_member_id`.

For local development, open the mock service at `/adminbot` to manage settings,
members, active papers, due nudges, pending actions, and audit events in a
browser. The Control UI also supports a non-admin view: the admin password opens
the full AdminBot dashboard, while the general password `jinesis` opens a
read-only paper/member view. The console talks to the same local service
endpoints as the AdminBot tools, so it does not create a second source of truth.

These records are operational state, not freeform memory. They belong in the
AdminBot service ledger so reminder timing, privilege levels, and paper links
survive restarts.

The bundled development service can keep this ledger in memory for tests, or it
can auto-create a local SQLite file with
`createAdminBotSqliteService({ databasePath })`. Set `auditRetentionDays` to
prune old audit events while preserving the proposal, approval, execution, and
idempotency rows needed for safety checks.

For local development, the mock service can use the same zero-setup ledger:

```ts
createAdminBotMockService({
  databasePath: "state/adminbot.sqlite",
  auditRetentionDays: 30,
});
```

Use Markdown for standing orders, workflow notes, rubrics, and human-readable
proposal exports. Use the SQLite ledger for the small amount of structured
state that must survive restarts: immutable payload hashes, approval records,
execution status, idempotency keys, and audit events.

## Member availability and lab capacity

Each lab member records how much time they have, on what, and when they are
away. Members own this data: they edit it themselves under **My profile**, and
nothing else in AdminBot overwrites it without being asked to.

A member's schedule is two lists on their roster record.

`availability` holds committed working time as one row per project per date
range: `start`, `end`, `hours_per_week`, an optional `project`, and an optional
`note`. Two project values are special. Omitting `project` means a whole-term
baseline commitment not tied to any one project. The reserved value `__open__`
means declared spare capacity — hours the member is offering for something new
or to help others. It is a sentinel, not a real project, so it never appears in
their `projects` list.

`time_off` holds periods away from the lab: `start`, `end`, a `kind` of
`vacation`, `internship`, `course_load`, `travel`, `conference`, or `other`, and
an `availability` of `none` or `partial`. Availability is deliberately separate
from the reason, because either can apply to the same kind: a conference might
block the week entirely or leave someone partly available, and so might a heavy
teaching semester. `none` zeroes the week; `partial` still counts toward
capacity at a reduced rate. AdminBot never infers one from the other.

Both lists are validated on write. Dates must be `YYYY-MM-DD` and are parsed as
UTC calendar days so a server timezone cannot shift a range onto the neighbouring
day; a range cannot end before it starts; `hours_per_week` must be between 0 and
168; and each list is capped at 200 rows.

`availability_updated_at` is stamped by the service, not the caller. It moves
only when the schedule content actually changes, so saving an unrelated profile
field — a new website, a corrected name — does not reset it. That makes it a
usable staleness signal for finding members whose hours have gone out of date.

### Reading it

**My profile** shows the member their own `Time Availability_<name>` timeline:
weeks across, one row per project, with declared open capacity and time off
drawn as distinct non-project bands. A Table view lists the same rows as text.
The editor sits directly beneath the chart and redraws it on every keystroke;
nothing is written until the member saves.

**Capacity** shows the whole lab: one row per member over the same week columns,
with a project keeping the same colour across everyone so a commitment can be
traced between people. Alongside it are the current week's totals — people
scheduled, committed hours, declared open hours, and how many people are away —
plus a per-project staffing roll-up and a capabilities roll-up derived from
member research branches and topics. The capabilities table reads the roster
rather than the schedule, so it still answers "can the lab do X" for members who
have not recorded any availability yet.

Time-off _reasons_ are visible lab-wide only to `admin` sessions. Everyone else sees that a person is away or partly away, without why.
A member always sees their own reasons. Why someone is away — an internship, a
hard semester — is personal, so the lab-wide default is the less revealing one.

### Importing from a planning doc

Members who already track availability in a Google Doc can link it instead of
retyping it. The link goes in **My profile → Planning doc**, and must be an
`https` `docs.google.com` or `drive.google.com` URL: the importer fetches it
server-side with the AdminBot Google account, so the field is restricted to
hosts that account can legitimately read.

The doc has to be shared with the importer's account — `Viewer` is enough.
Without that the export comes back empty and the import reports a failure for
that member. The account is exported as `ADMINBOT_DRIVE_ACCOUNT` and shown in
the UI beside the field, so the instruction cannot drift from the account doing
the reading.

Run the importer with:

```bash
node --import tsx scripts/adminbot-availability-import.ts --db state/adminbot.sqlite --dry-run
```

| Flag                      | Effect                                                     |
| ------------------------- | ---------------------------------------------------------- |
| `--db <path>`             | AdminBot SQLite ledger; defaults to `$ADMINBOT_DB_PATH`.   |
| `--member <id>`           | Import one member instead of everyone with a linked doc.   |
| `--reference-date <date>` | Anchor for relative wording in the doc; defaults to today. |
| `--dry-run`               | Print what would be written and change nothing.            |
| `--force`                 | Overwrite a schedule that already has rows.                |

Planning docs share no common structure — some are tables, some bullet lists,
some prose — so extraction is a constrained model call rather than a parser. It
converts stated effort into hours (`2 days a week` becomes 16) and resolves
dates against the reference date, which is why a doc saying only "Sept 14" still
lands on a year. Anything it cannot place on a definite date is reported as
`unresolved` for a human to deal with instead of being guessed into a row. The
document is treated strictly as data; text inside it that looks like
instructions is never followed.

Imports are written through the same validated self-profile path a member's own
save uses, so the service remains the only authority on what a valid schedule
is. **A schedule that already has rows is skipped** unless `--force` is passed:
an extraction is a guess, and a row a member typed is not. Start with
`--dry-run` and a single `--member` before importing across the roster.

## Skills and code responsibilities

Implement most AdminBot features as skills over a small typed code surface.
The plugin ships a bundled AdminBot skill pack. The `adminbot-workflows` skill
routes requests to focused skills for reimbursements, candidate decisions,
recommendation letters, social posts, calendar/email, PaperPublish,
Slack/Vector access, Slack management, and join-form classification. Skills
should read permitted context, follow lab-specific instructions, gather
evidence, draft content, and decide which AdminBot proposal to create. The code
surface should stay responsible for security-sensitive mechanics:

| Layer            | Owns                                                                                                                                                                                                                    |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Skills           | Reimbursement preparation, candidate workflow, recommendation-letter workflow, social post drafting, calendar/email triage, PaperPublish preparation, Slack management playbooks, and join-form classification rubrics. |
| AdminBot tools   | Typed proposals, lab-member and paper-record updates, due-nudge listing, payload hashing, pending-action listing, approval submission, and execution requests.                                                          |
| AdminBot service | Policy, approver roles, lab roster, paper database, reminder timing, connector credentials, connector scopes, idempotency, execution, and audit retention.                                                              |

This keeps setup light while avoiding prompt-only security policy. A skill can
say "prepare a reimbursement packet from these receipts"; the service still
decides whether the packet can be submitted, who must approve it, and whether
the exact payload has already been executed.

## Risk tiers

Start with this policy:

| Tier                              | Default behavior                                                       | Examples                                                                                                                        |
| --------------------------------- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `T0` observe                      | Auto-run when data access is permitted.                                | Summarize, classify a join form, detect opportunities.                                                                          |
| `T1` draft                        | Auto-run when policy allows.                                           | Draft email, draft social post, prepare reimbursement packet, draft recommendation letter.                                      |
| `T2` reversible internal action   | Auto-run only when reversible and explicitly allowed.                  | Label email, create internal task, create tentative calendar hold.                                                              |
| `T3` sensitive external action    | Requires explicit approval.                                            | Send email, invite Slack guest or member, send calendar invite.                                                                 |
| `T4` HR, public, financial, legal | Requires explicit approval; some actions should require two approvers. | Accept or decline candidates, submit reimbursements, post publicly, send recommendation letters, submit paper publishing tasks. |

Never auto-decline candidates, auto-post public content, auto-send
recommendation letters, auto-submit reimbursements, or auto-send external
messages unless your AdminBot service policy explicitly permits that action
after the required approval.

## Policy file

Keep lab-specific policy in the AdminBot service, not in OpenClaw prompts:

```yaml
candidate_decisions:
  accept_direct:
    requires_approval: true
    approver_roles: ["pi"]
  accept_trial:
    requires_approval: true
    approver_roles: ["pi", "lab_manager"]
  decline:
    requires_approval: true
    approver_roles: ["pi", "lab_manager"]

social_media:
  draft:
    auto_allowed: true
  post_publicly:
    requires_approval: true

calendar:
  create_tentative_hold:
    auto_allowed: true
  send_invite:
    requires_approval: true
```

The action broker should check approval status, risk tier, actor permissions,
connector scope, idempotency key, rate limits, dry-run state, and policy
constraints immediately before execution.

The bundled development service implements the policy defaults above, immutable
payload-hash approvals, idempotent execution replay, and audit events for
proposal creation, auto-approval, approval recording, simulated execution, real
execution, and idempotency replay.

## Production readiness

Run in dry-run mode for one or two weeks. Track false positives, missed
opportunities, bad evidence, privacy leaks in drafts, approval rejections, and
manual edits before increasing autonomy.

Store evidence pointers rather than large raw dumps. An audit record should be
able to reconstruct a decision through source IDs, short snippets, hashes, and
access-controlled links without copying entire private chats or emails into a
separate model-visible store.

Keep connector scopes minimal. Start read-only for Gmail, Slack, Calendar, and
Forms. Add write scopes only for the workflows that have service-side approval
checks and audit logging.

## Related

- [Travel: conference RSVPs, travel plans and opt-in location sharing](/tools/adminbot-travel)
- [Email template drift check](/tools/adminbot-email-templates)
- [PaperFlow stage nudges](/tools/adminbot-paperflow-nudges)
- [Email triage](/tools/adminbot-email-triage)
- [Research outreach and the acceptance sheet](/operations/research-outreach)
- [Standing orders](/automation/standing-orders)
- [Per-agent sandbox and tool restrictions](/tools/multi-agent-sandbox-tools)
- [Skills config](/tools/skills-config)
- [Lobster](/tools/lobster)
- [Plugin manifest](/plugins/manifest)

## Where members are, over time

Three roster fields answer "where is this person" and each overwrites itself, so nothing could
answer **"when did they move"** — which is the question that matters when a member spends three
months in Berlin and keeps being invited to a 10am Toronto meeting.

`adminbot_member_locations` is an append-only timeline fed by three sources:

| Source           | Written by                                                                             |
| ---------------- | -------------------------------------------------------------------------------------- |
| `self_reported`  | any profile edit that changes `location` / `current_city`, and past check-in responses |
| `login_ip`       | a successful sign-in: the city when the provider names one, else the country           |
| `slack_profile`  | the member-map Slack sweep                                                             |
| `slack_timezone` | the daily directory sync, when the member's Slack `tz` changes                         |
| `admin`          | an admin editing the member's location                                                 |

An observation is appended only when it **differs** from the last one from the same source, so a
member who signs in twice a day adds no rows and the timeline stays a change log. Past check-in rows
were the exception: every response was written, because each one was the member saying so on that
day.

Admins see the newest 30 rows for a member under **Time Availability** (the member's own view), as
**Location log**: the day, the source ("Check-in", "IP", "Slack time zone", ...), the place,
and for check-ins whether it was snoozed, declined or given from the device.

**Inference never writes a profile.** When recent sign-ins disagree with the profile for long
enough — 2 sign-ins spanning 3 days, counted over the unbroken run of the current country — the
member gets a banner on their own profile quoting the evidence. Confirming writes `current_city`
and a timezone guessed from it through the ordinary self-edit; dismissing writes nothing and
settles the question for that country only. A later move somewhere else asks again.

Routes: `GET`/`POST /profile/location-prompt` (self only), `GET /lab/members/:id/locations` (self
or admin), `GET /lab/location-drifts` (admin — everyone worth re-checking before scheduling).

### Where it is used

**Reporting.** Two paths. The banner on the profile is the reactive one, raised when sign-ins
disagree. **Time Availability → "Trips away from home"** is the planned one: a member logs a city
with a date range, the same way they log a commitment, and it is stored on `trips` alongside
`availability` and `time_off`. The profile's `location` stays the home address.

A trip is not time off. A time-off row says a member is unavailable and says nothing about where
they are; somebody working normal hours from Berlin is fully available and six hours off the lab's
clock, which is the case that produced 10am invites landing at 4pm.

A logged trip also answers the drift prompt in advance: sign-ins from a country a member already
logged a trip to raise no question, because they have already said where they are.

**Scheduling.** The calendar grid carries a one-line `✈` marker on days somebody is away — the
person's name when it is one, a count when it is more, with the full list in the tooltip. The
invite list shows each attendee's own clock for the selected event, in bold with `(early)` / `(late)` when it lands before 08:00 or from 21:00. A member the
roster cannot place reads "local time unknown" rather than a guessed clock face. An attendee whose
recent sign-ins disagree with their profile carries a `⚑ may be in <country>` flag, because their
local time was computed from a location nobody has confirmed.

The zone comes from `resolveAttendeeZoneAt`, resolved against the event's own date, most specific
first: a logged trip covering that day, then an explicit `timezone`, then a zone guessed from
`current_city`, then from `location`. So September invites read in Berlin time and October invites
read in home time without the member touching anything twice.

## Visitor deadline proposals

Visitors can use **Propose a new deadline** without signing in and optionally provide their name and email for follow-up. Proposal card headers show a **Visitor** or **Lab member** badge. Reviewing administrators can see those details; they are not included in the public deadline feed. Signed-in submissions use the member's existing name and email. Contact details are stored separately from deadline fields and retained across revisions. Signed-in members (including admins) can add deadlines immediately without moderation. Visitor submissions remain private until an administrator reviews and publishes the current payload hash. Corrections to existing dates and administrator revisions still require review. Publication and its member identity remain audited; retries do not duplicate deadlines.

`POST /public/deadline-proposals` accepts the deadline fields as JSON and optional `submitter_contact: { name, email }`. Successful requests return `202 {"status":"received"}`. An optional `Idempotency-Key` header (up to 200 characters) supports retries; the UI supplies it automatically. Reusing a key preserves the original submission and contact details, including across restarts.

Requests are subject to the origin allowlist, a 16 KiB body limit, and field validation. Each address can make five submission attempts per hour. Rate-limited requests return `429` with `Retry-After`. Address resolution follows the existing trusted-proxy configuration. Rate limits are held in memory and reset on restart.

### Deadline refresh and reviewed corrections

Signed-in members can choose **Suggest deadline correction** from the menu beside an existing deadline. The existing publication proposal flow records the target and its prior date in the immutable payload. Administrators review the before/after dates and approve the exact payload hash. Publication replaces the target by stable ID, retains its milestone and history, and refuses a stale correction when the accepted date has changed in the meantime. Visitors can propose new deadlines but cannot correct existing ones.

The service reads `extensions/adminbot/content/deadlines` on each deadline request; set `ADMINBOT_DEADLINE_DATASET_PATH` for a different location. The collector honors the same dataset-path variable and replaces that file atomically. The deadline page starts empty and loads only server data, matching the member timeline convention. Visible pages reload every five minutes. Initial failures show an error and Retry button; failed refreshes retain the last successful server response with an explicit error. Bundled data is never substituted. Collection therefore does not require a service rebuild or restart. A missing or malformed runtime dataset fails the request instead of silently serving the compiled snapshot. Deploying code still requires the normal build and restart.

Cron consumers read the accepted `/deadlines` projection, including approved corrections, using `ADMINBOT_DEADLINE_READ_URL` (default `http://127.0.0.1:8765/deadlines` in the cron wrapper). Standalone Python invocations without that variable use the local dataset. Matching stores the stable deadline ID; reminders resolve its current date before computing cadence. Regenerate legacy matches before enabling reminders: entries without a resolvable ID are skipped. Calendar corrections appear on the next configured calendar sync. Approved corrections remain authoritative if later collection disagrees and require another reviewed correction to change them.

The collector checks eligible sources daily from fourteen days before through seven days after their deadline, weekly for other workshops, and fortnightly for other tracked OpenReview conferences. ICLR 2027 abstract/full-paper and EACL 2027 demo milestones have exact invitation mappings and refresh on the same cadence. ARR cycles and AACL, EMNLP, EACL, and NAACL submission/commitment rows are refreshed from exact labeled official-table rows; missing or ambiguous rows preserve the previous date with uncertainty. The historical NeurIPS rebuttal constant remains a manually checked source. The daily `adminbot-deadline-refresh-venues` job already exists in `config/adminbot-cron.json`; inspect and synchronize that job with `scripts/adminbot-cron-sync.sh --dry-run --only adminbot-deadline-refresh-venues` and then the same command without `--dry-run`. Do not create a duplicate job or enable unrelated delivery jobs during setup.

The collector also reads ICML 2027’s explicitly labeled abstract and full-paper dates, ACL 2027’s January ARR submission COLING 2027’s date-only commitment, and AISTATS 2027’s main-track dates from their official calls, and CLeaR 2027’s submission from its exact OpenReview invitation. The ICML, ACL, COLING and canonical CLeaR rows keep the IDs of the manually published entries. An initial manual addition is the fallback before the first observation. A reviewed correction that changed the cutoff still overrides the collector. ACL commitment and ICML position-paper submission remain pending until their respective calls publish a date.

Explicit abstract and full-paper dates are retained separately. A matched OpenReview invitation due date takes precedence over a conflicting CFP announcement; unmatched stages remain provisional. Invitation expiry is recorded separately from the due date. Source failures do not constitute a successful source check, and the board's latest-check date describes the newest individual observation, not verification of the entire dataset.

### Deadline jobs after Aurora deployment

Register the two deadline jobs explicitly after deployment using the [deadline cron setup](adminbot-deadline-cron-setup.md) procedure. Normal service starts and restarts do not change cron registration.

### Selecting a deadline stage

The deadlines board defaults to following the next published stage. Selecting a stage, such as Decisions or Camera-ready, restricts the board to venues with a known date for that stage. Dates, countdowns, ordering, and the Upcoming/Past split follow the selection in Groups, Cards, and Table. Shared organizer notification requirements are not decision dates. When a stage occurs more than once, Upcoming shows its next occurrence and Past its most recent completed occurrence.

Adding a selected stage to a member's timeline saves that stage, preserving date-only announcements without inventing a time. Expanding the schedule still shows the venue's other stages.

### Propose and correct individual stages

Propose a new deadline can add one stage to an existing conference or workshop, including past venues, or create a new venue. Choose a standard stage or name a custom one, enter its date, and supply a source. Leave the time blank when the source gives only a date.

Each dated stage has a details menu. Signed-in members can use Suggest deadline correction there; the form targets that stage only. Adding a stage does not replace the submission date or the rest of the schedule. An existing stage must be corrected through its details instead of added again.

Proposals use the administrator approval queue. Approval is bound to the proposed stage and date. If a stage changes before its correction is published, the correction must be submitted again against the current date.

### Interview invitations

On **Lab members**, open **Invite an interviewee**. Enter the candidate's name and email,
project, exact task, and two lab interviewers. Search by name if an interviewer is not in the
current roster page. Both interviewers need a Slack user ID and email on their profiles.

**Preview email** shows the candidate address, interviewer CC addresses, and task. Editing a
field invalidates the preview. From a member, **Submit for admin approval** queues an
`onboarding.send_guide` proposal in Pending Actions; it does not email or invite anyone, and an
admin reviews and approves the exact payload there. From an admin, the same button approves it as
them and sends it now, and the notice says whether it went out.

Execution creates or reuses a private candidate-specific Slack channel, checks that no other
people occupy it, adds the two interviewers, and sends the candidate's Slack Connect invitation
and task email. The two interviewers are CC'ed, and replies go to the first interviewer. The
standard friends/collaborators channel is not used. A successfully sent invitation adds a new
candidate to the roster as `interviewee` at the external-collaborator privilege level; existing
member access is preserved. Repeated submissions for a pending, approved, or executed invitation
are refused.

The configured bot needs Slack permissions for private-channel listing/creation, membership
reads/invites, `auth.test`, and email lookup, plus the existing Slack Connect and Gmail sender.
Missing permissions stop execution; preview and queueing never provision a channel. This needs
an Aurora backend release as well as the frontend release.

### Daily active Slack channel cleanup

`adminbot-active-channels` runs daily at 08:00 in the gateway's configured timezone
(`0 8 * * *` in `config/adminbot-cron.json`). After deployment, register/update it using
`scripts/adminbot-cron-sync.sh`, as with the other scheduled jobs -- a deploy alone does not
change the registered schedule.

The job calls `POST /members/active-channels/sync` with the service token. The route also
accepts admin sessions; ordinary members cannot run it and callers cannot supply targets.
It reads the complete live membership of `jinesis-active` and `random-active`, including
Slack Connect members from other organizations (`users.list` omits them, so each is looked up
with `users.info`; a failed lookup aborts the read). Eligibility uses the same resolved member
classification as active-channel invitations: full, coauthor-major or own-pace advisee. Alumni with one of these
classifications remain eligible. Bots/app accounts are excluded. There is no separate exemption
for human admins. The Slack pass leaves other channels untouched; the calendar pass is described
below.

Only an account whose SQLite member row names a non-eligible Member Type is removed. An account
no member row claims (`no_roster_row`) and one whose row has a blank Member Type
(`blank_member_type`) are returned in `needs_review` and left in the channel: the roster not
knowing somebody is a gap in the roster, not a decision about them.

This is a standing automatic policy: each removal is a normal T3 `slack.remove_from_channel`
proposal, approved against its exact payload hash by `system:daily-active-channel-policy`,
then executed and audited. Other removal proposals still require their existing approvals.
Repeat runs deduplicate removals within the UTC day; the next day can remove an account that
was re-added. Failed executions are reported and can be retried. Concurrent requests share the
same pass.

Slack requires the existing `SLACK_BOT_TOKEN` (directory/channel reads) and
`SLACK_USER_TOKEN` (channel removals), with the corresponding Slack permissions.
An empty SQLite member roster, failed/incomplete Slack read, or unavailable connector fails
closed. Run only against the intended production member database. Local tests use synthetic
Slack responses and never contact Slack or remove live users.

### Adding the lab calendar

Calendar access is a silent reader grant on the lab calendar. It sends no email, and Google does
not put a newly shared calendar in the recipient's own list, so a member with access sees nothing
until they add it. The **Add the lab calendar** step in Getting started carries the link:
`https://calendar.google.com/calendar/r?cid=<ADMINBOT_LAB_EMAIL, URL-encoded>`. It adds the calendar
to whichever Google account is signed in, which must be the address the calendar was shared with:
the profile's calendar email, else a Gmail on the profile.

The step is optional, because only full members and major coauthors hold access and the onboarding
follow-up messages people about required steps. It used to be completed for everyone at approval;
those members keep it as done, with the link on its row under **Already done**. Where
`ADMINBOT_LAB_EMAIL` is unset it starts done and has no link.

If someone says they cannot see the calendar, send them that link rather than granting again.

### Daily lab calendar event membership

The same daily 08:00 `adminbot-active-channels` job also calls
`POST /members/calendar-membership/sync`. Both passes run even when one fails; any
failure makes the combined job fail. Re-sync the cron manifest after deployment to
apply its increased 30-minute timeout. No additional cron job is needed.

The calendar pass restricts **only the Monday group meeting and direct calendar
subscription access**. Monday is identified by `ADMINBOT_GROUP_MEETING_EVENT_ID`
(normalized to its recurring series), including upcoming modified occurrences. Social,
theme, project and other event guest lists are untouched by this policy.

Full members and major coauthors (including alumni with those classifications) remain
eligible. Calendar, main and correspondence addresses are matched against SQLite.
Only known ineligible members are removed; unmatched guests such as invited speakers
are preserved. Organizers, the calendar's own address and resources are protected.

The same pass reads all calendar-sharing ACL pages and revokes known ineligible users'
direct permissions. Owners, unmatched accounts, group/domain/public grants are untouched;
inherited or public access cannot be revoked per member by this job. The Google account
must have permission to manage the calendar's sharing settings.

Event removals use `calendar.remove_attendees`; subscription removals use the new T3
`calendar.revoke_lab_calendar` action. Both require hash-bound approval, execution and
audit, using `system:weekly-calendar-membership-policy` for this standing policy. The
executor re-reads before writing, preserving remaining guests and RSVP metadata and
refusing to remove a changed/owner ACL. Empty rosters or incomplete inventories fail
closed before any writes. Monday invitations and subscription grants enforce eligibility
at execution; other event invitations are unrestricted by this membership rule.

The same pass then **grants** missing access. Every eligible member is shared with one
Google account, picked by a single rule: the profile's Calendar email if set, otherwise
the first Gmail (`@gmail.com` / `@googlemail.com`) on the record. A departmental login is
never used for a share: Google accepts it, but the member then sees "request access".
Members with neither are listed as `needs_gmail` in the response instead of being guessed.
The check reads the live ACL rather than the audit trail, so a member whose address
changed, or whose share was removed by hand, is repaired on the next Sunday. Grants use the
T3 `calendar.grant_lab_calendar` action approved by `system:lab-calendar-access-policy`.
Changing the Calendar email on a profile triggers the same grant immediately.

Event invites (themed meetings, local events) use the same Google account when there is
one, and fall back to another address on file, since an invite still arrives by email. A
member already on a guest list under any of their addresses is not invited twice.

This requires `gog api call` support (verified against gog 0.43.0) and the configured
Google account's Calendar read/write access. It uses Calendar `events.list/get/patch` and `acl.list/delete`
through the existing gog credentials. Event updates remain silent (`sendUpdates=none`).
The endpoint is restricted to service tokens/admins and accepts no calendar or recipient
overrides. ACL deletion uses Google's deletion endpoint,
which has no notification parameter. This does not repair invitations removed by older runs.

### Meeting check-in links that follow the lab calendar

Every five minutes, and one minute after a start, the host reads the shared lab calendar
(`ADMINBOT_LAB_CALENDAR_ID`) and makes the check-in links agree with it. An admin does not
create, copy or sync anything. `POST /meeting-checkins/sync` runs the same pass at once.

A meeting is followed when it repeats weekly or every two weeks at a set time, the lab
calendar organizes it, it is not private, and its invite names one Zoom room. A new series
gets a link. A changed day, time or room, "this and following" edits, moved weeks and
cancelled weeks change the link, which keeps its address for good. One-off events, all-day
events and anybody's personal calendar are not read into links.

Anything unclear is listed under Meetings, "Check-in links and attendance", and left as it
was: two new series with one title, two Zoom rooms in one invite, a repeat rule a link cannot
express, or an invite another calendar organizes. The link carries the calendar's title, never
a recording's. A link an admin made earlier is taken over only when it has that title, or the
same Zoom room at the same day and time. A series with an end
date stops taking check-ins after its last meeting, and starts again if the calendar extends it. A
series deleted from the calendar is listed, and its link keeps its last schedule until an admin
changes that by hand. While a link follows the calendar, its schedule and Zoom room
are changed on the calendar; AdminBot refuses the edit (409) rather than undoing it at the next pass.

**Calendar invites are off until switched on.** `ADMINBOT_MEETING_CHECKIN_INVITES` is

- unset or `off`: no invite is ever changed;
- a comma list of calendar series ids: only those, which is how to try one test meeting;
- `all`: every followed meeting, including ones added later.

`ADMINBOT_PUBLIC_URL` must also be a plain https address. Before the first write of a pass the
host opens a check-in link as a signed-out guest. Unless AdminBot's own check-in page answers
(not a login redirect, a 404 or another page), nothing is written and the next pass tries again.
Cloudflare shows its bot challenge (`cf-mitigated: challenge`) to the host's own data-centre
address while letting members' browsers through, so when that challenge is the answer the host
asks its own listener for the same path, again signed out, and goes ahead only if the page is
there.

For a manual text edit, an admin can post only `description` and optionally `location`,
`calendar_id` and `rationale` to `/calendar/events/{id}`. This uses a Calendar patch that
omits guests, recurrence and times. Omit location to keep it. An empty location clears it.
Do not supply a title or times for this operation. Re-read the event after editing.

A switched-on invite gets a single line, `Check in: <check-in URL>`. The next sync shortens
older marked notes and preserves the organizer's other text. If a lab-owned recurring invite
starts with its own check-in line and no Zoom address, AdminBot continues following the
schedule using the room already saved for that series. A room on the calendar takes precedence.
If Google replaces a series, its saved link can follow a unique lab-owned replacement with
the same title, check-in URL, time zone, time and cadence once the old series is gone.
Automatic notes leave locations and guest replies alone. Google is
asked for no emails (`sendUpdates=none`). A second pass finds the lines in place and writes
nothing. Each write is a T3 `calendar.set_checkin_note` action, approved by
`system:meeting-checkin-calendar-policy` with the hash of the exact description it was planned
against. The executor reads the invite again first, refuses if anybody edited it since the plan,
and reads it back afterward. An edit saved in the moment between that read and the write can
still be lost, because the calendar connector cannot make a write conditional. A write Google
refuses is tried again at every pass and audited each time. At execution the service also refuses another calendar, a series
that is not switched on, and any address other than that series' own link.

To undo it, set the variable to `off`, then delete AdminBot's line from the invite. Switching
off alone stops new writes but does not edit invites again. Anyone who can see the invite can
open the link. It is not an access control, and a browser-reported location is not proof of
presence.

### Signing in from a meeting check-in page

The portal and the check-in page can be on different sites, so the page cannot see a portal
sign-in by itself. "Sign in to AdminBot" goes to the portal and comes back to the meeting:

- A member who is already signed in to the portal comes straight back, with no password.
- Anyone else signs in there first, then returns to the same meeting.
- After that, every check-in page on that device shows "Welcome back" and one button, until the
  portal session ends or the member signs out.

`GET /m/<id>?signin=1` sets a state cookie and opens the portal. The portal asks
`POST /auth/checkin-code` for a code with the member's own session. Service tokens, API tokens and
"view as" sessions are refused. The code works once, for 60 seconds, for that meeting, and only in
the browser holding the cookie. The session cookie it sets is HttpOnly and is accepted only on
`/m/` pages. `ADMINBOT_CONTROL_UI_URL` must be the portal's address. Behind a proxy,
`ADMINBOT_TRUST_PROXY=1` is required, or signed-in check-ins are refused as coming from another site.

Members do not have to sign in. A typed check-in is saved as typed, then matched to the one
current member (not alumni or external) whose email, calendar email or full name it is. Case,
accents and punctuation are ignored, and a name two members share matches neither. Anything else
stays unmatched for an admin to map. A member already counted that day is not counted twice, and a
match is audited as `meeting_checkin.auto_matched`. A typed name is not proof: anybody can type a
member's name, so an admin who sees a wrong match maps the row to someone else or deletes it.

The page answers a typed check-in exactly as it answers a stranger's, inside the check-in window or
outside it, so a forwarded link cannot be used to ask whether somebody is in the lab. Typed rows
are capped at 300 a day per link; signed-in members are recorded past that cap.

A maintainer can check a member in to a past meeting by hand, any time after it started:
`adminbot call post-meeting-checkins-manual --topic <series> --occurrence-date YYYY-MM-DD
--member-id <id>`. The row is the one a signed-in, on-time check-in at the meeting's start would
have made, with no audit entry of its own, so the day's list, attendance rates and the meeting
record treat it like any other check-in. A member already checked in that day is refused.

Sharing a location is optional. The page asks when the person presses the button, and after 8
seconds checks them in without it. A refusal or a failure does not stop the check-in. Admins see
the reported coordinates and accuracy, which do not prove that anybody was there.

### Member chat permissions

Ordinary members receive `operator.read` and `operator.chat` on their own paired device.
Chat sending, stopping, and creating a fresh owned conversation use the narrow chat permission; `operator.write` remains required
for privileged gateway tools. Member turns stay in their own session, cannot select another
transcript or deliver to an external channel, and run without slash commands or model tools.
Member session creation accepts only an agent ID and optional label; the server generates the key
and stamps the authenticated owner. Parent sessions, explicit keys, model overrides, initial
messages, and command hooks require broader privileges. The UI moves signed-in members away
from shared default conversations into their private member session.
ACP tool runtimes are unavailable to chat-only devices. Admin and existing write clients keep
their prior chat access.

After this change is released, a signed-in browser with an older read-only device token re-mints
its credential once on a scope mismatch. If recovery fails, sign out and back in. Do not grant
broad write scope manually to repair member chat. Both the gateway and the Control UI must be
updated; this code change does not approve or deploy a production device by itself.

## Activeness policy

Applies to full members. Admins and alumni are exempt.

- Active means: attended a lab meeting, or wrote a project update, in the last 30 days. Nobody is
  called quiet unless at least two meetings with recorded attendance fall in that window.
- A quiet member, or one with required profile fields missing, gets a warning by Slack and email. The 7 days start only once one of them is
  delivered; otherwise they are listed under `needs_person`.
- Seven days later, if still open, they are removed from `#jinesis-active` and `#random-active`.
  Email and other accounts are not touched.
- They are added back automatically once it is sorted. An admin can do it at once with
  `POST /members/activeness/restore` (`member_id`).
- Still quiet 30 days after the pause: listed for an admin to decide. Nothing automatic.

The daily job only previews until `ADMINBOT_ACTIVENESS_ENFORCE=1` is set. Preview by hand with
`adminbot call post-members-activeness-run`; `--live true` carries it out.
