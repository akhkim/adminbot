# API tokens and CLI sign-in

Owner: AdminBot maintainers.

## Why

Scripts and coding agents need to call AdminBot without a browser. Before this change, the CLI
(`extensions/adminbot/cli`, PR #521) signed in with an email and password. It then kept the
resulting 7-day browser session in a plaintext file. That has four problems:

- The password has to be typed into a terminal, or an agent has to be given it.
- The credential cannot be named, listed or revoked on its own.
- Nothing shows when or where it was last used.
- A copied credentials file, or one pasted into a log or commit, works for anybody.

This design follows what Modal, GitHub and Stripe do for their CLIs: a browser approves the
sign-in after the member types the code from their terminal, and the server issues a named, revocable personal access token.

## What a member gets

```
$ adminbot login --name claude-laptop
To sign in, open https://adminbot.example/profile
and type this code there: WDJB-MJHT
Never type a code someone else sent you. Waiting…
{"authenticated": true, "member": {...}, "api_token": {"id": "tok_…", "name": "claude-laptop", ...}}

$ adminbot get-papers --limit 5        # every API operation, as before
$ adminbot auth tokens list
$ adminbot auth tokens revoke tok_…    # or: adminbot auth tokens revoke-all
$ adminbot logout                      # revokes this token and removes it from the Keychain
```

Options:

- `--name`: defaults to "adminbot CLI on <host>".
- `--days 1..365`: gives the token a fixed expiry. By default it has none.
- `--no-browser`: prints the link only.
- `--insecure-storage`: uses the private file, not the Keychain.
- `--url`, `--timeout`

`login`, `whoami` and `logout` are top-level shortcuts for the `auth` commands, as in `gh`.
`adminbot auth token` prints the saved token for a script. A CLI pilot token (`abt_p1_…`) is
printed only with `--reveal` and only to a terminal, never to a pipe, so an agent's transcript
cannot capture it. `adminbot auth login --email …
--password-stdin` still signs in with a password and a browser session, for older setups.

The **API tokens** section of **My Profile** lists every token with:

- the device it was created on,
- when and where it was last used (time, city and IP),
- when it expires,
- a **Revoke** button, and a **Revoke all** button.

The same section can also create a token directly, for a CI job. The token is shown once.

## Token format

`abt_<43 base64url chars: 32 random bytes>_<8 hex chars: CRC32 of the part before it>`

- The `abt_` prefix makes a leaked token easy to grep for and impossible to mistake for a session.
- The checksum lets the secret scanner tell a real token from a random string without a network
  call. GitHub does the same.
- The server stores only `sha256(token)`, the same as for sessions. The token carries 256 random
  bits, so a peppered or slow hash adds nothing.
- Each token row has a separate public id, `tok_…`, used for listing and revoking. The secret is
  never shown again after it is created. The UI shows its last four characters as a hint.

## Who may have tokens

`apiTokensAllowed(member)` decides who may have a token. It is checked when a token is created
and again on every request, so demoting a member stops their tokens at once.

- The default is `privilege_level` of `member`, `admin` or `maintainer`.
- `ADMINBOT_API_TOKEN_LEVELS` (comma-separated privilege levels) changes it. For example,
  `admin` limits tokens to admins and maintainers. No schema or code change is needed.
- Maintainers can always hold tokens, whatever that setting says.

## Admins and maintainers

Both levels run the lab with the same day-to-day rights, on the website and the CLI. A
maintainer can also do the few things that could take an account or the roster over:

- grant or remove `admin` or `maintainer`, by hand or through a Member Type that implies it,
- change another member's `email`, `correspondence_email` or `access_overrides`, and move
  their sign-in email (`POST /lab/members/{id}/email`),
- rename, merge, purge or delete a member,
- view the website as another member.

A plain admin is refused these with 403, and nothing is changed. Only a maintainer can make
someone a maintainer, so the first maintainers are set directly in the database.

## What a token can do: its owner's website rights

The CLI is how a member's agent works for them, so a token does what its owner's browser session
does, with the same checks for their level, and no more. There is no enrolment step: any member
the deployment allows tokens for (`ADMINBOT_API_TOKEN_LEVELS`, default admin and member) can run
`adminbot login` and approve it. Alumni, trial members and external collaborators cannot hold
tokens, whatever that setting says, and a token held from before is refused once they become one.

- A member's token reaches what a member reaches on the website, and is refused what the website
  refuses them (admin pages, someone else's project, other members' records).
- An admin's token has admin rights. The maintainer-only actions above stay refused for an admin,
  as on the website.
- A maintainer's token can do everything the maintainer can do in the browser.
- The rights are judged per request from the owner's current level, so a promotion or demotion
  applies to tokens already issued.

Account security stays behind a browser sign-in for everyone except a maintainer. An admin's
or member's token cannot:

- change the owner's password or sign-in email (`/auth/password`, `/auth/email`),
- change anyone's sign-in email (`POST /lab/members/{id}/email`),
- start or stop view-as (`/auth/impersonate`),
- mint a token, approve another CLI sign-in or pair a device.

So a leaked token of theirs cannot lock them out, act as somebody else or mint more tokens.
Changing the password revokes every token. A token can still list and revoke its owner's tokens,
including "revoke all". A maintainer's token can do all of the above: it is as powerful as their
browser session, so keep it on a trusted machine and revoke it if it may have leaked.

`adminbot permissions` returns the owner's level, the token's expiry, a one-line scope and every
operation the token may call (`allOperations` in `src/api/routes/pilot-access.ts`: the whole
contract less the sign-in steps, and less the credential routes unless the owner is a maintainer).
Each route still applies its own checks for the owner's level.

## Token formats

The format sets lifetime and rate limit only, not scope.

- `abt_p1_` (pilot format): at most 30 days, and 30 requests a minute shared across the member's
  pilot tokens. A member with `cli_role=power_user` gets this format; clearing it does not end a
  token. An older server refuses the format after rollback instead of reading it as a wildcard.
- `abt_` (wildcard format): see the lifetime table below.

The pilot route allowlist in `src/api/routes/pilot-access.ts` (`memberPaths`, `pilotOperation`)
now applies only to a token stored with an explicit scope; the server no longer issues one.

## Read-only tokens

For a script or a developer's tool that only needs data, tick **Read-only** when creating a token
on My Profile. The same request without the website: `POST /auth/api-tokens` with
`{"name": "...", "read_only": true}`. It is stored with the scope `read_only`, always in the
wildcard format, and listed with `read_only: true`.

- It reads whatever its owner can read on the website, through the same routes and role checks
  as an ordinary token. An admin's read-only token sees every member's full record, as the admin
  does.
- It sends GET and HEAD only. Any other method is refused with 403 and changes nothing. The check
  is in `findPrincipal` (`src/api/routes/session.ts`), which resolves the bearer for every
  authenticated route, so a new write route is covered without doing anything.
- Read-only means by method, not by route. The few POSTs that only read, such as the guidebook
  question and the `*-preview` dry runs, are refused as well. Keeping a list of "safe" POSTs would
  be one more thing that can drift.
- Even a maintainer's read-only token is restricted: it cannot mint tokens, revoke them, change
  passwords or emails, or view as someone. Revoke it from My Profile.
- Lifetime, rate limit, idle revocation, new-IP flags and audit lines are those of an ordinary
  wildcard token.

## Wildcard token lifetime

| Rule           | Value                                                                                         |
| -------------- | --------------------------------------------------------------------------------------------- |
| Default expiry | none                                                                                          |
| Maximum expiry | 365 days, when one is asked for with `--days`                                                 |
| Revoked when   | unused for 90 days                                                                            |
| Revoked when   | the password is changed or reset, the member is deleted or merged, or "Revoke all" is pressed |
| Rate limit     | 600 requests a minute per token (429 above it)                                                |

Every place that revokes a member's sessions also revokes their tokens, inside the same store
call. Paths added later cannot forget this.

## Browser sign-in (device flow, after RFC 8628)

1. `POST /auth/device/start {name, expires_in_days}` (anonymous, rate-limited by IP). It returns
   a `device_code` (32 random bytes, kept by the CLI only), a `user_code` such as `WDJB-MJHT`, the
   approval URL and a 10-minute expiry.
2. The CLI prints and opens `/device` (both `verification_uri` and `verification_uri_complete`),
   like github.com/login/device. It is a page of its own, outside the app shell, and carries no
   code. Signed out, it shows the sign-in form first and then the page, still at `/device`; it
   names who is signed in, with **Sign out** for the wrong account. **Enter a terminal code**
   under API tokens on My Profile opens the same page, and older links to `/profile?cliLogin`
   open the code box on My Profile (any value on `cliLogin` is ignored and the parameter is
   dropped). The page asks for the code from the terminal. Only once it is typed does
   `POST /auth/device/lookup {user_code}` return the token name, role, expiry and requesting IP,
   with **Approve** and **Deny**. Wrong codes are limited per member.
3. `POST /auth/device/approve {user_code}` writes `auth.api_token.cli_login_approved` (approver
   and requesting IP) first, and only then marks the request approved, so no token is issued
   without its audit record. The token is held for the CLI.
   `POST /auth/device/deny {user_code}` cancels the request.
4. The CLI polls `POST /auth/device/poll {device_code}`. It gets the token exactly once, after
   which the request is deleted.

**Why typing the code, and not one click.** The `device_code` never leaves the CLI, so only the
process that started the sign-in can collect the token. The risk every device flow has is an
attacker who starts a sign-in on their own machine and sends a member the link. With a one-click
card, a member who opens that link sees a code and an Approve button and has nothing to compare
it against. So the link only finds the request; the member must type the code their own terminal
printed. Someone who never ran `adminbot login` has no code to type, and a forwarded link opens
an empty code box. The card also shows the
token name and the requesting IP, and every approval is audited and revocable. There is still no
password prompt. User codes avoid ambiguous letters and expire after 10 minutes.

Pending sign-ins are kept in memory. The service runs as one process, and a restart just asks
the CLI user to try again. `DeviceLoginStore` is an interface, so a shared table can replace it if
the service is ever scaled out.

## Seeing use

- **Last use.** `last_used_at`, IP and city are written at most once every 5 minutes per token,
  and immediately on a new IP.
- **New IP.** The first use from an IP not seen before writes an `auth.api_token.new_ip` audit
  line, and the token list marks it. An injectable `onApiTokenNewIp` hook can send an email
  alert. It is not wired by default, because a new outbound email needs the owner's sign-off.
- **Attribution.** Every audit event written during a token request gets
  `details.via_api_token = {id, name}` through an `AsyncLocalStorage` request context. So the
  trail reads "member-a via claude-laptop". `actor` stays the member id, so "my edits" views
  are unaffected.
- **Lifecycle audits.** Creation and revocation are audited as `auth.api_token.created`,
  `auth.api_token.revoked` and `auth.api_token.revoked_all`.

## Keeping tokens from leaking

**CLI**

- On macOS the token is stored in the login Keychain:
  - service `adminbot`, account = server origin;
  - it is written through `security -i` on stdin, so it never appears in `ps`;
  - the credentials file then holds only metadata (id, name, expiry), no secret.
- The token goes in the existing 0600 file in three cases: on another platform, with
  `--insecure-storage` or `ADMINBOT_KEYCHAIN=0`, and when the Keychain refuses the write. The
  CLI reads the item back to check the write, because `security -i` exits 0 even when the
  command inside it fails.
- The token is never printed.
- The CLI refuses plain `http://` except for localhost, and only opens an `https:` (or loopback)
  approval link in the browser.
- Error output has any `abt_…` string replaced with `abt_[REDACTED]`.
- `ADMINBOT_TOKEN` still overrides, for CI.

**Agents.** An agent runs `adminbot …` and never has to read or handle the token.

This keeps the token out of prompts, transcripts, files and commits. It does not stop a hostile
process running as the same macOS user: such a process can ask the Keychain too. The 90-day
idle revocation, revocation, new-IP flags and the audit trail cover that case.

**Repository.** `scripts/check-secrets.mjs` (`pnpm check:secrets`) finds `abt_` tokens whose
checksum matches, so test fixtures and doc examples with a made-up checksum never trip it. It
reports `file:line`, never the token. It runs:

- in the pre-commit hook, on lines added in the index;
- in CI (the Structure job of `ci.yaml`), on every tracked file of the checkout.

The repository is public, so this is the line that matters most. A token that reaches a pushed
commit stays in history: revoke it, which is what makes it harmless.

**Server**

- Tokens are accepted only as `Authorization: Bearer`, never in a cookie or the query string.
- Responses that carry a secret (token creation, the approved poll) are `Cache-Control: no-store`.
- `POST /auth/logout` with a token revokes that token.
- A token is refused (403) on changing the password or email, on any change of a member's
  sign-in email, on impersonation, and on creating tokens or pairing devices.

## Code map

| Concern                                                  | Where                                                                                                                                                         |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ | ------------ |
| Format, checksum, eligibility, rate limit                | `workflows/identity/api-token-format.ts`                                                                                                                      |
| Token service (mint, list, revoke, resolve, device flow) | `workflows/identity/api-tokens.ts`                                                                                                                            |
| Request attribution context                              | `workflows/identity/api-token-context.ts`                                                                                                                     |
| Store: `adminbot_api_tokens`                             | `persistence/sqlite.ts`, `persistence/postgres-auth.ts`                                                                                                       |
| Principal resolution                                     | `api/routes/session.ts` (`abt_` bearer, before sessions)                                                                                                      |
| Routes                                                   | `api/routes/api-tokens.ts` (`/auth/api-tokens*`, `/auth/device/*`)                                                                                            |
| UI                                                       | `ui/src/ui/adminbot/views/api-tokens.ts` (token list and CLI approval card), `views/cli-device-page.ts` (`/device`), `surfaces/profile.ts`, `app-settings.ts` |
| OpenAPI and CLI aliases                                  | `tooling/openapi-routes.ts`, `cli/aliases.mjs` (`auth tokens list                                                                                             | revoke | revoke-all`) |
| CLI                                                      | `cli/adminbot.mjs`, `cli/keychain.mjs`, `cli/login.mjs`                                                                                                       |
| Secret scan                                              | `scripts/check-secrets.mjs`, `git-hooks/pre-commit`, `.github/workflows/ci.yaml`, `test/scripts/check-secrets.test.ts`                                        |

## Not in scope

- **Admin revocation of somebody else's tokens.** Resetting their password does it today.
- **OAuth for third-party apps.**
