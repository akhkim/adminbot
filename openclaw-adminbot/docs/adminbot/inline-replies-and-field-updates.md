# Reply in place and plain-language field updates

Status: implemented on `feat/inline-replies-and-agentic-updates`. Not deployed.

Answering a member's mail from a separate section adds friction, and so does editing a record field
by field when the admin can say what changed in one sentence. This change does three things:

1. **Reply to email in place.** The member page and the Email Review rows show the mail AdminBot
   exchanged with that person, and the admin can answer from the same view.
2. **Plain-language field updates.** The admin writes "Vincent is now coauthor-major and his Drive
   folder is X". AdminBot works out which member or paper fields that means, shows the diff, and
   applies it after the admin confirms.
3. **The same for Slack.** The member page shows the AdminBot DM with that person, and the admin can
   reply there. An admin can also DM AdminBot a field update, get the diff back, and answer `yes`
   to apply it.

## Invariants kept

- **Every send is confirmed and gated.** The UI asks for an explicit confirmation naming the
  recipient and showing the text. The route then files a typed proposal (`email.reply` or
  `slack.send_message`, both T3 / admin) and approves it with the admin's own identity, which is the
  same `approveAndExecute` path the interview invitation and onboarding guide already use. The
  proposal, approval and execution are all in the audit log.
- **The recipient is chosen by the server.** The client names a thread and a message, never an
  address. The server reads the thread, picks the counterparty (the original `To` when the last
  message was ours, otherwise the `From`, never a sender-controlled `Reply-To`), and refuses a
  member thread whose counterparty is not one of that member's addresses. Slack replies go to the
  member's own `slack_user_id`.
- **No new write path.** A field update is a plan and a diff. Applying it calls the existing
  `PUT /lab/members/:id` and `PUT /papers/:id` handlers' own functions (`saveLabMemberAsAdmin`,
  `service.upsertPaper`), so validation, side effects (a member-type change) and the
  `lab_member.upserted` / `paper.upserted` audit events are exactly what a form save produces.
- **Confirm before apply.** In the UI the diff is shown and nothing is written until Apply. In
  Slack, the plan is stored as pending and is applied only on an exact `yes` from the same admin
  within 30 minutes. The before-values are re-checked at apply time; if the record moved, the
  update is refused and a fresh diff is needed.
- **Private data stays local.** The plain-language parser runs on the local model
  (`completeLocally`), the same route `server.deadline-extraction.ts` uses. The roster never goes to
  a remote model. The model only proposes; field names are checked against a fixed catalog and every
  value goes through the server's validators before a diff is shown.
- **Confidential fields stay masked.** A diff never prints a confidential value it would not show
  on the member page.

## Email

| Piece                                                                            | Where                                       |
| -------------------------------------------------------------------------------- | ------------------------------------------- |
| Action type `email.reply` (T3, admin)                                            | `contracts/actions.ts`, `kernel/service.ts` |
| gog builder: `gmail send --to … --subject … --body … --reply-to-message-id <id>` | `connectors/gog.ts`                         |
| Thread reader: `gog gmail messages search` with `--readonly --wrap-untrusted`    | `connectors/gmail-threads.ts`               |
| `GET /email/threads?member=<id>`                                                 | `api/routes/mail-threads.ts`                |
| `POST /email/threads/reply {member_id, thread_id, message_id, body}`             | same                                        |
| Reply to a held Email Review item: same route with `email_review_id`             | same                                        |

`gmail send --reply-to-message-id` sets `In-Reply-To`, `References` and the thread. It stays on the
already-allowed `gmail.send` command path. `gmail reply` is not used, because it follows the
sender-controlled `Reply-To` and, on a message AdminBot sent, would reply to itself.

Reads are cached per member for 60 seconds in the server, so reopening a fold within a minute
renders from cache. Nothing is prefetched: a fold reads only when it is opened.

## Field updates

| Piece                                                                    | Where                                |
| ------------------------------------------------------------------------ | ------------------------------------ |
| Field catalog: allowed member and paper fields, labels, aliases, kinds   | `workflows/field-updates/catalog.ts` |
| Parser: local model, JSON schema, untrusted-data prompt; injectable      | `workflows/field-updates/parse.ts`   |
| Resolver: unique name match or a list of candidates, never a guess       | `workflows/field-updates/resolve.ts` |
| Planner: diff from a dry-run merge (`upsertLabMember(..., prepareOnly)`) | `workflows/field-updates/plan.ts`    |
| `POST /field-updates/plan {text, subject_kind?, subject_id?}`            | `api/routes/field-updates.ts`        |
| `POST /field-updates/apply {plan_id}`, `POST /field-updates/cancel`      | same                                 |

Plans are kept in memory for 30 minutes, keyed by id and bound to the admin who asked. Apply
re-reads the record, compares the before-values, and then runs the existing write function.

## Slack

| Piece                                                                                  | Where                                          |
| -------------------------------------------------------------------------------------- | ---------------------------------------------- |
| DM history reader (bot token: `conversations.open` + `conversations.history`)          | `connectors/slack-conversations.ts`            |
| `GET /slack/conversations?member=<id>`                                                 | `api/routes/slack-conversations.ts`            |
| `POST /slack/conversations/reply {member_id, text, thread_ts?}` → `slack.send_message` | same                                           |
| Inbound DM: `before_dispatch` hook → `POST /field-updates/slack`                       | `adapters/openclaw/slack-field-update-hook.ts` |

The hook only looks at direct messages, only from a sender whose `slack_user_id` belongs to an admin,
and only when the text looks like an update (`is now`, `now a/at/in`, `set`, `change`, `update`,
`move`, `mark`) or is an exact `yes`/`no` while a plan is pending. Everything else falls through to
the agent unchanged. It runs in the same `before_dispatch` handler as the existing Slack stop hook,
after it: a stop request is always handled first, and the field-update hook sees only what the stop
hook left. A plan made on the web cannot be confirmed from Slack, or the other way round.

## Page budget

The member page and Email Review keep their existing first paint. The mail and Slack folds are
closed by default and read only when opened (then from the 60-second server cache on a reopen).
The "Describe a change" fold is also closed by default and makes no request until Review is
pressed. So opening a member page issues the same requests as before.

## Not in this change

- Paper threads by title search, and paper project-channel Slack threads (follow-up).
- Storing sent-mail Gmail ids (PR #707 does that; this change does not depend on it).
