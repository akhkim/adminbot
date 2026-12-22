# AdminBot CLI and generated SDK

The CLI discovers operations, parameters, flags, and validation schemas from the
packaged OpenAPI document. There is no handwritten endpoint or input-schema table.
A small alias file provides readable work/task commands; aliases contain only
operation IDs and alternate flag names.

## Member access

Easiest: copy the prompt on the [CLI page](https://admin.safe.eu/cli) into Claude Code, Codex or
another coding agent. By hand, with Node 22.19 or newer:

```sh
npm install --global https://github.com/akhkim/adminbot/releases/latest/download/adminbot-cli.tgz
adminbot skill install
adminbot login
adminbot permissions
adminbot my projects
```

The permissions response gives your website role, token expiry, request limit and commands.

## Updates

Every deploy that changes the CLI publishes a new release (`.github/workflows/adminbot-cli-release.yaml`),
so the CLI on GitHub always matches the live server. After a successful command, an installed CLI
checks the release feed at most once a day; while a newer release exists it prints, once a day:

```text
AdminBot CLI 0.2.120 is available (you have 0.2.107). Changes: https://github.com/...
Update: adminbot update   (or: npm install --global https://github.com/...)
```

- `adminbot update` installs the newest release with npm. It only installs a package from this
  repository's releases, and only when you run it.
- `adminbot update check` checks now without installing.
- `ADMINBOT_NO_UPDATE_CHECK=1` turns the automatic notice off.
- Release-feed errors never block a command.
- A CLI run from a source checkout (`npm link`, a symlink) is updated with `git pull`, not
  release notices. Install the release package to get them.

Maintainers: do not cut releases by hand. The patch number counts the commits that changed the
CLI's shipped files; change MAJOR.MINOR in `package.json` only for a breaking change.

Any member can sign in; there is no enrolment step. Members can create projects and edit those
they own or coauthor, and cannot message others, run paid or model features, file reimbursements or
change access (those stay on the website). Admins keep their admin permissions minus the
browser-only routes. The API still checks the target record, fields, approver and workflow state.

| Task                                     | Command                                                             |
| ---------------------------------------- | ------------------------------------------------------------------- |
| Find the project ID                      | `adminbot my projects`                                              |
| Review credits and draft status           | `adminbot papers authors PAPER_ID`                                  |
| List conferences (admin or maintainer)   | `adminbot papers follow-ups`                                        |
| Inspect conference outreach readiness    | `adminbot papers follow-ups --venue "Example 2027"`                 |
| Inspect its checklist                    | `adminbot tasks list PAPER_ID`                                      |
| Write your weekly note                   | `adminbot work update PAPER_ID --note "Finished the ablation runs"` |
| Mark a checklist item complete           | `adminbot tasks update PAPER_ID fixes_merged --done`                |
| Change the stage                         | `adminbot papers progress PAPER_ID --step overleaf_writing`         |
| Read a project’s poster-print options    | `adminbot call get-papers-by-papers-id-poster-print PAPER_ID`       |
| List your logistics requests             | `adminbot call get-logistics-requests`                              |
| Inspect your profile                     | `adminbot call get-lab-members-self`                                |
| Look up any permitted operation's inputs | `adminbot call OPERATION_ID --help`                                 |

The same login works for member-visible collaboration, meetings, travel, deadlines,
opportunities and PaperMentor. Use `adminbot permissions` for the live list and
`adminbot schema OPERATION_ID` for its API contract. Tokens are scoped by your website role; pilot-format tokens expire within 30 days.
Use My Profile to manage tokens, or `adminbot logout` to revoke this machine's credential.

The packaged `skill/SKILL.md` works as plain Markdown for other clients.

## Install and use

Requires Node 22.19+. From `openclaw-adminbot/`:

```bash
pnpm install --frozen-lockfile
npm install --global ./extensions/adminbot/cli
adminbot --help
adminbot operations
adminbot papers list
```

Or use `pnpm adminbot:cli --help` without installation. The package is private and
unpublished. `npm pack ./extensions/adminbot/cli` creates an internal distribution
containing the runtime, spec, and generated SDK declarations.

The default API origin is `https://admin.safe.eu`. Use `--url ORIGIN` or
`ADMINBOT_URL` for another deployment; the flag wins. Local services can use
`http://127.0.0.1:8765`. Remote services require HTTPS. Redirects are refused.
The deployed server must match the packaged contract: the new paper-progress PATCH
and `/openapi.json` require deploying the backend changes in this repository.

## Agent skill (Claude Code and Codex)

```bash
adminbot skill install
```

Copies `skill/SKILL.md` and `skill/pages.md` into `~/.claude/skills/adminbot-cli` and
`~/.codex/skills/adminbot-cli`, for whichever of the two exists. The skill tells an agent which
operation each website page uses, which calls it may run freely (reads), which need the user's
yes (every other write, and anything that messages people) and the workflow facts the routes
don't show. It replaces only an earlier copy of itself. Run it again after updating the CLI.

`skill/pages.md` is generated with the contract (`pnpm adminbot:api:generate`), and
`adminbot:api:check` fails when it is stale or a route has no page in `skill/pages.mjs`.
The pilot section of the skill uses the allowed operations returned by the service.

## Authenticate

```bash
adminbot login                    # opens AdminBot in the browser; click Approve
adminbot whoami
adminbot auth token               # prints the saved token, for scripts (pilot tokens: --reveal, terminal only)
adminbot auth tokens list
adminbot auth tokens revoke TOKEN_ID
adminbot logout                   # revokes this machine's token
```

`login`, `whoami` and `logout` are shortcuts for `auth login`, `auth whoami` and
`auth logout`.

`adminbot login` signs this machine in with a personal API token, following the OAuth device
flow (RFC 8628) that `gh`, `modal` and `gcloud` use. The CLI prints a URL and a code. You open
the URL in a browser where you are already signed in to AdminBot, check that the code matches,
and click **Approve**. No password is asked for. The token lasts until you revoke it or it goes
unused for 90 days. It is scoped by your website role either way.

Options:

- `--name NAME`: defaults to "adminbot CLI on HOST".
- `--days 1-365`: gives the token a fixed expiry. By default it has none.
- `--no-browser`: prints the link without opening it. `ADMINBOT_NO_BROWSER=1` does the same.
- `--insecure-storage`: skips the Keychain.
- `--url ORIGIN`

Any member can approve a personal token for themselves. Tokens use your current website role.

On macOS the token is stored in the login Keychain, under service `adminbot` with the service
origin as the account. `~/.config/adminbot/credentials.json` then holds only the origin, token
id and expiry. In the following cases the token goes in that file instead, written atomically
with mode `0600`:

- on another platform,
- with `--insecure-storage` or `ADMINBOT_KEYCHAIN=0`,
- when the Keychain refuses the write, as it does in some agent sandboxes.

`ADMINBOT_CREDENTIALS_FILE` moves the file. A saved credential is bound to the exact service
origin and port.

A wildcard token acts as you. It may create more tokens and approve a CLI sign-in. It cannot change your
password or email, or impersonate anyone. It is revoked when it goes 90 days unused, when your
password changes, or on the date set by `--days`. Every action it takes is recorded in the audit
log with the token's name. See `docs/adminbot/api-tokens.md`.

Codex, Claude Code and other agents use the saved login as is. For a CI job, create a token
under **My Profile → API tokens** and put it in that process's environment as `ADMINBOT_TOKEN`.
That variable overrides the saved credential. Do not paste it into prompts, files in a
repository, or process arguments. Errors in JSON output carry a `hint` with the command that
fixes them, for example `adminbot login`.

The older password login still works for scripts that need a browser-equivalent session:

```bash
# Pipe the password from your password manager; never put it in process arguments.
password-manager-command | adminbot auth login --email member@example.test --password-stdin
```

`password-manager-command` is a placeholder for your own password retrieval tool. Login
output never includes the password or a token, and error messages redact anything shaped
like a token. Service tokens retain the service principal's existing restrictions,
including the inability to approve or execute.

## Work and paper progress

```bash
adminbot work list
adminbot tasks list PAPER_ID
adminbot work update PAPER_ID --note "Finished experiments"
adminbot work history PAPER_ID
adminbot tasks update PAPER_ID fixes_merged --done
adminbot tasks update PAPER_ID fixes_merged --pending
adminbot tasks update PAPER_ID slides --link https://example.test/slides
adminbot tasks update PAPER_ID submission_id --value submission-123
adminbot papers progress PAPER_ID --step overleaf_writing
```

Work uses the existing project/paper checklist and weekly-note model. Notes replace
your entry for that paper and week; `--week YYYY-MM-DD` selects a week explicitly.
Task IDs and their expected values come from the checklist read. Boolean tasks use
`--done`/`--pending`; artifact tasks need links or values. Checklist evidence lets the
service recompute the stage. Explicit stage edits use a narrow PATCH on the server,
so the CLI never fetches and resends author identities or titles.

Progress writes save immediately. They use existing server ownership and permission
checks; they do not send messages or modify vendor documents.

### Checking paper credits and conference follow-ups

For admins and maintainers, `adminbot papers plan --venue "Example 2027"` combines live accepted papers, required evidence counts, review status, author contact gaps and unsent follow-up drafts. Add `--contacts` only for a private address check. Each page uses three reads plus one per paper, up to 15 papers. Continue with `--offset N` when `next_offset` is present. A permission error stops the plan. After updating the CLI, run `adminbot skill install` to refresh instructions for Codex and Claude Code.

Run `adminbot papers authors PAPER_ID` with the same access as `tasks list`. Credits follow the paper’s author order. A null `paper_x_handle` means this paper has no uniquely matched handle for that name. A linked member may have one on their profile. The view shows current social draft statuses and missing acceptance details separately.

Admins and maintainers can run `adminbot papers follow-ups` to find a venue, then `adminbot papers follow-ups --venue "Example 2027"` to see which summaries and outreach drafts need attention. Use each paper ID with `papers authors` for a closer look. A sendable draft still needs review. Neither command sends messages or changes records.

## All API operations, without writing wrappers

```bash
adminbot operations
adminbot call get-badges
adminbot call get-proposals-pending --limit 10
adminbot schema patch-papers-by-papers-id-progress
adminbot tasks update --help
```

`operations` lists every documented operation ID and its generated command name.
Generated names come from the HTTP method and path; `call OPERATION_ID` is always
available even if two routes have ambiguous readable names. `--help` is generated
from each operation's path/query/header parameters and JSON request properties.

Properties become kebab-case flags. Arrays accept repeated flags. Booleans support
`--field` and `--no-field`. Nested or dynamic input uses `--set FIELD.PATH=VALUE`;
values are parsed as JSON when possible, otherwise as strings. Dynamic query filters
can use `--query NAME=VALUE` when an existing handler forwards them to its service. JSON files remain
optional: `--file PATH` or `--file -`. Do not mix files and body flags. Password/token
fields are supplied through stdin/files rather than process arguments.

```bash
adminbot proposals create --type email.send --summary "Draft reminder" \
  --set proposed_payload.to=recipient@example.test \
  --set proposed_payload.subject=Reminder \
  --set 'proposed_payload.body=Our meeting starts at 10:00.'
adminbot proposals approve ACTION_ID --hash REVIEWED_PAYLOAD_HASH
adminbot proposals execute ACTION_ID
adminbot proposals execute ACTION_ID --live --idempotency-key UNIQUE_EXECUTION_KEY
```

For operations exposing `dry_run`, the CLI forces it true unless `--live` is explicit,
even when a file requests false. Creation and execution have independent flags.
Approval identities, exact-hash checks, quorum, policy, execution, connector failure,
and idempotency stay in the service. No retries occur automatically; inspect state
after a timeout before repeating a mutation. The CLI never chains approval/execution.

JSON responses go to stdout; structured errors go to stderr. `--json` is accepted
for agent consistency. Text responses remain text. Binary responses require
`--output PATH`, which writes with private permissions when creating a file.
`--timeout MS` accepts 1–300000 milliseconds (default 30000).

| Exit | Meaning                                     |
| ---- | ------------------------------------------- |
| 0    | Success                                     |
| 1    | Service, policy, network, or response error |
| 2    | Invalid input or local CLI error            |
| 3    | Authentication or permission failure        |
| 4    | HTTP conflict                               |

Every failure writes exactly one JSON line to stderr and nothing to stdout:

```json
{
  "error": {
    "code": "SERVICE_ERROR",
    "message": "AdminBot rejected the request: …",
    "exit_code": 3,
    "retryable": false,
    "hint": "adminbot whoami",
    "operation": "get-papers",
    "status": 403,
    "details": { "request": "GET /papers", "meaning": "…", "server_code": "FORBIDDEN" }
  }
}
```

- `message` says what went wrong and why; `hint` is the next command to run.
- `retryable: true` means repeating the same command is safe (reads, 429, timeouts on
  reads). `details.retry_after_seconds` says how long to wait.
- `details.may_have_applied: true` marks a write whose outcome is unknown (timeout, 5xx,
  dropped connection): re-read state before repeating it.
- Input errors list `details.suggestions` (closest commands, operations or flags),
  `details.valid_flags`, and `details.problems` (field, problem, allowed values).
- `details.reason` classifies network failures: `TIMEOUT`, `DNS_ERROR`,
  `CONNECTION_REFUSED`, `TLS_ERROR`, `REDIRECTED`, `CONNECTION_ERROR`.
- Anything shaped like a token is redacted from the whole envelope.

## Contract and generation

```text
Route table (src/api/routes) + remaining dispatchers + TypeScript contracts
  → tooling/generate-openapi.ts
  → cli/openapi.generated.json          (the one contract file)
      → GET /openapi.json (authenticated)
      → generic CLI (openapi-fetch + Ajv)
      → openapi-typescript → openapi.generated.d.ts → typed SDK
```

From the workspace root:

```bash
pnpm adminbot:api:generate
pnpm adminbot:api:check
pnpm adminbot:api:test
pnpm --filter @adminbot/cli test
pnpm --filter @adminbot/cli check:types
pnpm test extensions/adminbot/src/api/server.openapi.test.ts
```

`adminbot:api:check` fails when the committed contract or SDK types are stale. It runs in
the **AdminBot API** workflow (`.github/workflows/adminbot-api.yaml`), only for changes under
`src/api`, `src/contracts`, `cli` or `tooling` -- never in `pnpm build`, so a stale contract
cannot stop a deploy. Regenerate after changing a route or a contract type, and commit the
result; do not edit generated files.

The output depends on the API alone: no source line numbers and no hash of the source tree,
so a comment or an unrelated refactor leaves it byte-identical. The generator reads route-table
entries directly (seeing through guard decorators to the handler) and walks the remaining
if-chains -- the public and auth dispatchers, and the sub-routers a `"*"`, `under()` or
`startingWith()` entry delegates to. A selector it does not understand fails generation.

Legacy handlers accepting dynamic records are marked with `x-schema-coverage`;
their semantic validators remain authoritative. A downstream cast or normalized
parser result is not treated as proof of required input fields. The service does not
validate requests against the contract -- its handlers validate their own input and say
what was wrong; the CLI validates against the contract before sending. OpenAPI documents
the current implementation; it does not replace approval or privacy policy with client checks.

SDK consumers use the same document and generated types:

```ts
import { createAdminBotClient } from "@adminbot/cli/client";
const api = createAdminBotClient({
  baseUrl: "https://admin.safe.eu",
  headers: { Authorization: `Bearer ${process.env.ADMINBOT_TOKEN}` },
});
await api.GET("/papers");
```

Tests cover automatic route/type discovery, input serialization, auth storage,
redirect refusal, error propagation, and real local-service login/progress updates.
No live external mutation is performed by the test suite.

## Preview a project information request for all eligible coauthors

Maintainers can preview recipients in paper order, including authors past position ten.

```sh
adminbot papers nudge create PAPER_ID --all-eligible --message "Please fill in any missing project details."
```

Review recipients and skipped reasons before adding `--live`. This mode respects exclusions,
deduplicates member IDs and never falls back to emailing off-list authors. Omit
`--through-position` when using it. Ordinary paper nudges keep their existing defaults.

### Scheduled website and terminal announcements

Only a maintainer using their own account can manage the shared notice. Run
`adminbot announcements show` to inspect it and get its revision. Preview a notice with
the command below, using your own dates and an explicit UTC offset. Repeat with
`--live` to schedule it. To replace an existing notice add `--expected-revision REVISION`.

```sh
adminbot announcements publish --phase planned \
  --message "Compute maintenance on March 12 at 9 am Toronto time. Save your work." \
  --show-at 2030-03-08T09:00:00-05:00 --starts-at 2030-03-12T09:00:00-04:00 \
  --expires-at 2030-03-13T09:00:00-04:00
adminbot announcements publish --clear --expected-revision REVISION
```

Omit the phase for general lab news. For planned maintenance omit `--starts-at` until
the time is known. A confirmed start changes the heading 24 hours beforehand and
again when the scheduled window opens. Publish `ongoing` or `restored` explicitly
after verification, omitting `--starts-at`. Expiry hides the notice. Clearing also
previews unless you add `--live`.

Members see an inline notice on signed-in pages and one line per change on their next
successful authenticated terminal command. Updated CLI required. The CLI writes to
interactive stderr, leaves stdout unchanged and supports `ADMINBOT_NO_ANNOUNCEMENTS=1`.
The response includes text for a separate manual Slack post in `#jinesis-active`.
Neither preview nor publication sends or schedules a Slack message.

## Reuse an external coauthor’s public profiles

Add the author to a paper you can edit. Supply known profiles on first use.

```sh
adminbot papers add-external paper-1 --name "Alex Example" --email alex@example.test --twitter @alex_example --github-url https://github.com/alex-example
adminbot papers add-external paper-2 --name "Alex Example" --email alex@example.test
```

The response includes the saved byline in `author_links`. The website uses the same lookup when it saves a new coauthor. AdminBot looks up prior paper credits by the full printed name and address, ignoring case and trailing contribution marks. It fills missing X, LinkedIn, GitHub and Bluesky fields independently. Explicit values take precedence. Conflicting fields stay blank until a human supplies the right profile. No account, invitation or post is created.

Use `--linkedin-url`, `--github-url` and `--bluesky-url` for public profile URLs. A first-time author with no known profiles stays untagged. AdminBot does not send addresses to search engines. Repeating the command with the same address and name updates supplied fields in place. Use the member picker for existing members.
