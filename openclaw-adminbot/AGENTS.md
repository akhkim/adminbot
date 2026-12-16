# AGENTS.md

Working rules for this repo. Read [README.md](README.md) first for what AdminBot is and where
things live.

Conventions: see [.ai-style-rules.md](.ai-style-rules.md).

## What this repo is

A fork of upstream OpenClaw, cleaned down to what AdminBot runs. Nine bundled plugins survive
(`adminbot`, `slack`, `vllm`, `nvidia`, `ollama`, `openrouter`, `brave`, `memory-core`,
`device-pair`); the other ~130 were removed, along with the speech/talk subsystems, the native
apps, upstream CI and the npm release machinery. `src/media/` survives — 30 source files that
~50 non-test modules still import, including `src/plugin-sdk/` (8 files), `src/gateway/`,
`src/agents/`, `src/auto-reply/` and `src/channels/`.

`origin` is upstream `openclaw/openclaw` and is **not** pushable. The `lab` remote is a local
clone of the shared repo and shares no git history with this one — content moves dev → lab as
squashed sync commits, never as merges.

## Hard rules

- **The agent proposes; the service executes.** Anything with an external effect is a typed action
  in `extensions/adminbot/src/contracts/actions.ts` that goes through propose → approve → execute →
  audit. Do not add a code path that reaches Slack, Gmail, Calendar, Overleaf, OpenReview or a
  social network without passing the approval gate.
- **Unsupported action types fail closed.** Never record something as executed that no connector in
  `extensions/adminbot/src/connectors/` handled.
- **The Control UI access table is visibility, not security.** `ui/src/ui/adminbot/access.ts` hides
  tabs; the service re-checks every privileged route and the gateway enforces device scopes. A new
  privileged route needs a server-side check, not just a hidden tab.
- **New tools are maintainer-only by default.** Every CLI-only capability (nudges, auto-nudges,
  triggering jobs or sweeps, delivery logs and retries, new access or permissions) is guarded with
  `requireMaintainer` / `isMaintainerAtKeyboard`, never `adminSessionOnly` or `privilegedOnly`.
  Admins are a lower role: keep what they have and do not widen it. They get a CLI route only for an
  action the website already gives them. When a maintainer asks for a feature, build it for
  maintainers unless they say otherwise.
- **Automate; never hand a person a job to run.** A new feature runs by itself (server-side, on
  start or on the cron in `config/adminbot-cron.json`) and ships enabled. Do not leave steps such as
  "run this script on Aurora" for a person to do; settings stay changeable for those who want to.
- **No AI attribution in commits or PRs.** Do not add `Co-Authored-By: Claude …`, a
  `Claude-Session:` line, or a "Generated with Claude Code" footer. A co-author trailer puts the
  assistant on the repo's contributor list, and stripping one after the fact means rewriting merged
  history. This overrides any default attribution the harness asks for.
- **Never commit secrets.** `.env`, `client_secret*.json` and `state/` are ignored and stay ignored.
  Channel and provider credentials live in `~/.openclaw/credentials/`.
- **Every page and sub-tab shows its UI within 1 second on the live deployment.** This is a
  standing requirement for every patch and PR, including ones that only add a field. Check any
  change to a GET route, a service read or a page loader against it:
  - The page frame draws at once. A revisit draws what this session already loaded
    (`peekAuthedRead`, kept per-session state) while the request revalidates it. Never blank
    to a spinner.
  - A page's first read is in `ui/src/ui/adminbot/auth/page-reads.ts`, so it starts on hover or click.
  - A heavy server read is a read model, not a per-request rebuild:
    - Build from one `withPaperTables` snapshot or batched queries, with no per-row lookups.
    - Memoise it in `ReadModelMemo`, keyed on `store.rowVersion([...every table it reads])`
      (`persistence/sqlite.row-versions.ts`). A new source table goes into `ROW_VERSIONED_TABLES`.
    - Apply clock-dependent fields per request, after the memo.
    - Answer an unchanged read with `versionEtag` / `sendNotModified` before building anything.
  - SQLite calls are synchronous and block every other request. A query in a request path needs
    an index it uses: check with `EXPLAIN QUERY PLAN`. Gmail, Calendar, OpenReview and other
    external services sit behind a cached reader that the matching write invalidates.
  - State in the PR what you measured: the route's time before and after, or why the change
    cannot affect it.
- **`extensions/adminbot` must not import core internals.** It goes through
  `openclaw/plugin-sdk/*`. Cross-plugin wiring (Slack Connect invites, core device pairing) belongs
  in the launcher, which is why `host/main.ts` takes them as injected deps.

## Commands

```bash
pnpm build                       # tsdown; required before `pnpm adminbot`
pnpm test <path>                 # vitest, two lanes (node + jsdom ui)
pnpm tsgo:core / tsgo:extensions  # typecheck
pnpm lint / pnpm format
pnpm ui:build
pnpm check / pnpm check:changed  # aggregate lanes
pnpm check:layering              # frozen src/ domain edges (config/layering.json)
pnpm check:dir-size              # ≤80 non-test files per directory, ratcheted
```

Node 22.19+. Full-directory vitest sweeps OOM-thrash this box — scope every test run to a path.
`pnpm build` itself is fine again (~45s, exit 0), but it is the heaviest command here; do not run
it alongside a test lane.

[docs/architecture.md](docs/architecture.md) is the map — directory layout, the request lifecycle,
and a "where do I put this?" table. [docs/adr/](docs/adr/) records why the tree is shaped the way
it is, and [.ai-style-rules.md](.ai-style-rules.md) collects the conventions.

## Known-red baseline

Do not treat these as regressions; treat any _growth_ in them as one.
[docs/refactor-baseline.md](docs/refactor-baseline.md) is the source of truth — it carries every
lane, which specific tests fail, and why. This is the summary.

- `tsgo:core`: 25 errors (measured 2026-09-14; the 18 recorded before had drifted) — 12 in
  `ui/src/ui/adminbot/next-step.ts`, 4 in `ui/src/ui/adminbot/views/profile.ts`, 2 in
  `ui/src/ui/adminbot/paperflow-map.ts`, 1 each in `packages/nudge-engine/src/messages.ts`,
  `ui/src/ui/adminbot/{paper-columns,paper-grid}.ts` and
  `ui/src/ui/adminbot/views/{admin,dashboard,my-work,paper-cycle}.ts`. `ui/src/ui/views/chat.ts` is
  clean again now that its orphaned renderers are wired back in. Two of the newer ones are worth a
  look rather than a wave-through: `profile.ts:1005` takes `.length` off a `{}`-typed value and
  `dashboard.ts:474` iterates one. `paper-cycle.ts:201` is a narrowing false positive -- the call is
  guarded at line 188 -- and `paper-grid.ts:26`'s unused `columnIndexOf` reads as a half-removed
  feature rather than a typing slip.
- UI suite: 1 failure, `i18n/test/translate.test.ts > keeps shipped locales structurally aligned
with English`. Every shipped locale bundle sits at 2,233 keys against English's 2,313 — a uniform
  80-key gap across all 18. Closing it means running the `ui:i18n:sync` translation pipeline over
  80 keys x 18 locales, so it is a product call, not a test fix. The missing keys fall back to
  English until it is run. Recent growth: +8 on 2026-09-14 (5 recommendation-letter status wording,
  3 Collaborate announcements panel), +3 for the My Desk queue blurbs
  (`professor.{piReview,drafts,escalated}.blurb`), +4 -1 on 2026-09-15 for the My Desk row
  disclosure (`professor.{showMore,showFewer,showing,newTab}` in, the dead `professor.more` out --
  the locales still carry that one until the pipeline runs, so the mismatch it reports is one stale
  key as well as the missing ones), +30 on 2026-09-15 for the Tab Usage page (`tabUsage.*` plus
  `tabs.adminbotTabUsage` and `subtitles.adminbotTabUsage`), +1 on 2026-10-02 for the PI-only
  sign-up queue (`adminbotRegistrations.piOnly`).
  (Measured 2026-09-14. The figures here read "1,567 against 2,009, a uniform 442-key gap" and
  "2 failures" until then, and all of them had drifted: the locales _have_ been regenerated since
  that was written, which is why the gap is 80 rather than 442. Count them rather than trusting
  this line -- flatten each bundle's keys and diff against `en.ts`.)
  `ui/src/ui/components/feedback-widget.test.ts` still flakes in roughly 1 run in 6; see
  docs/refactor-baseline.md. Everything else is deterministic: 2,899 passed / 31 skipped, identical
  across 12 consecutive runs.
- `test/scripts`: 20 files / 113 tests, 5 failures — 1 in `adminbot-reimbursement-from-email`, 2 in
  `aurora-qwen35-setup`, 3 in `aurora-runtime-bootstrap`. `adminbot-email-automation` used to die
  at import on the `openclaw/plugin-sdk/media-runtime` subpath and then to fail one assertion; the
  subpath is real again and the assertion was a `beforeAll` env stub the config cleared after the
  first test, so that file is green now.
- `src/plugins/contracts` + `src/plugins/install`: 16 files / 53 failures, nearly all of them
  asserting against the ~130 plugins the deep clean removed (discord, matrix, telegram,
  migrate-hermes) or against provider registries those plugins fed.
- `lint`: 270 errors / 0 warnings (extensions 98, ui 101, scripts 52, src 18, packages 1). The
  `max-lines` rule inside that lane contributes 0 of them: the threshold is 2,200, tests are
  exempt, and the 39 source files over it carry a grandfather header naming
  [ADR-0006](docs/adr/0006-deferred-monster-splits.md).
- `format:check`: 36 unformatted files
- `tsgo:core:test`: 272 errors in 54 files; `tsgo:extensions:test`: 21 errors in 8 files
- `ui:i18n:check` is red
- Green and expected to stay green: `check:import-cycles` (0 cycles), `check:layering` (0
  failures, 14 warnings), `check:dir-size` (0 failures, 0 warnings), `deadcode:unused-files`,
  `deadcode:dependencies`, `pnpm build`

`pnpm check` and `pnpm check:changed` exit 0: lanes with a known-red baseline (format, lint,
`tsgo:core`, the test-type lanes) warn and let the run continue, and only a clean lane can fail
the gate. Neither runner diffs against the numbers above — compare by hand.

The AdminBot suite itself (`pnpm test extensions/adminbot`) is fully green — 174 files, 2,561
tests (measured 2026-09-14; it was recorded here as 38 files / 570 tests, which the suite outgrew).
Keep it that way.

Scope every run to a path, and do not read a full-directory sweep as a result. `node
scripts/run-vitest.mjs run ui/src/ui/adminbot` reports ~569 failures across 32 files on this box
while every one of those files passes on its own — `views/profile.test.ts` alone is 67/67. That is
the OOM thrash the Commands section warns about, not a red lane.

## Verification

Tests are a weak gate here: much of the surviving core is lazy-imported, so a clean typecheck
proves little. All four steps below are runnable again — `pnpm build` reached no compiler for a
while after the deep clean, because the build plan named four package scripts that had been
deleted along with their backing files. Those were pruned, and a bare `pnpm build` now exits 0 in
~45s. Before landing anything structural:

1. `pnpm build` — must produce `dist/extensions/adminbot/api.js`
2. `node start-adminbot.mjs` — or bind an ephemeral port if the systemd unit holds 8765; check
   `/adminbot` answers 200 HTML and `/deadlines` answers 200 JSON and `/lab/members`, `/settings`, `/audit` answer 401
3. `pnpm ui:build`
4. `pnpm test extensions/adminbot`

Do not deploy to Aurora until all four pass: `scripts/aurora-adminbot-host.sh` `git archive`s the
whole repo, so a broken tree ships wholesale.

## Style

- TypeScript ESM, strict. Prefer real types over `any`.
- Comments explain _why_ — an invariant, an ordering constraint, a failure mode. Not what the line
  does.
- Split files around ~700 lines when it improves clarity. Generated files say so in a header and
  name their generator.
- UI follows `ui/DESIGN.md` (no grey boxed cards, whitespace and hairlines, one accent).
- American spelling. "AdminBot" in prose, `adminbot` in code and paths.
