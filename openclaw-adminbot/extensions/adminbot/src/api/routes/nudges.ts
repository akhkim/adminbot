// Escalated and snoozed nudges, and the nudge sends.
//
// Cut from server.ts's handleAuthenticatedRoute. Each route states its audience with a guard
// decorator from guards.ts; the order below is the order the old if-chain tried them in.
import type { AdminBotAdminNudgeSendRequest } from "../../contracts/actions.js";
import { resolvePendingUpdateConfig } from "../../workflows/nudges/pending-update.js";
import { resolveProfessorDigestConfig } from "../../workflows/nudges/professor-digest.js";
import {
  readJson,
  readJsonOrEmpty,
  readRecord,
  sendJson,
  sendServiceResult,
} from "../server.http.js";
import { pageOf, readPageQuery } from "../server.paging.js";
import { mapPayload } from "../server.paper-lists.wire.js";
import { adminSessionOnly, memberOnly, principalActor, privilegedOnly } from "./guards.js";
import { get, post, type Route } from "./router.js";

export const nudgesRoutes: readonly Route[] = [
  // The nudge campaigns (workflows/nudges/campaign.ts), with how many members each has reached.
  get(
    "/nudges/campaigns",
    privilegedOnly(({ res, ctx }) => sendServiceResult(res, ctx.service.listNudgeCampaigns())),
  ),
  get(
    "/nudges/escalated",
    privilegedOnly(({ res, url, ctx }) => {
      const { service } = ctx;
      // The professor page opens this list to 20 people at most and links to Announcements for the
      // rest, so 20 is the page and `total` is the count on its header. Each person's line shows
      // one title or "N items", so a notification goes out as its title and stamps; the body,
      // read state and routing flags are the member's own page's business.
      const page = readPageQuery(url, { defaultLimit: 20, maxLimit: 100 });
      sendServiceResult(
        res,
        mapPayload(service.listEscalatedNudges(), ({ members }) => {
          const { items, ...paging } = pageOf(members, page);
          return {
            members: items.map((member) => ({
              ...member,
              notifications: member.notifications.map((entry) => ({
                id: entry.id,
                title: entry.title,
                created_at: entry.created_at,
                ...(entry.tab ? { tab: entry.tab } : {}),
              })),
            })),
            ...paging,
          };
        }),
      );
    }),
  ),
  // "stop"/"start" DMed to the bot. The plugin matches the DM and calls this with the service
  // token; the sender's Slack ID is what the gateway saw, never a value the message typed.
  post(
    "/nudges/slack-stop",
    privilegedOnly(async ({ req, res, ctx }) => {
      const body = readRecord(await readJson(req));
      const command = body.command === "start" ? "start" : body.command === "stop" ? "stop" : null;
      if (!command) {
        sendServiceResult(res, {
          ok: false,
          status: 400,
          error: { message: "command must be stop or start" },
        });
        return;
      }
      sendServiceResult(
        res,
        ctx.service.applySlackStop({ slackUserId: String(body.slack_user_id ?? ""), command }),
      );
    }),
  ),
  post(
    "/nudges/snooze",
    memberOnly(async ({ req, res, principal, ctx }) => {
      const { service } = ctx;
      const body = readRecord(await readJson(req));
      sendServiceResult(
        res,
        service.snoozeNudge({
          domain: String(body.domain ?? ""),
          subjectId: String(body.subject_id ?? ""),
          memberId: principal.member.id,
          until: String(body.until ?? ""),
        }),
      );
    }),
  ),
  post(
    "/nudges/send",
    adminSessionOnly(async ({ req, res, principal, ctx }) => {
      const { service } = ctx;
      const body = (await readJson(req)) as AdminBotAdminNudgeSendRequest;
      // `important` is dropped rather than honored. It is the flag that puts the head professor in a
      // group DM five days later, and the reason that escalation can auto-execute is that nothing
      // but a server-computed sweep can raise it -- see escalateStaleNudges. This is the one nudge
      // route whose text and recipients come from a browser, so letting it set the flag would make
      // "AdminBot escalated this" mean "an admin typed something and waited".
      //
      // `admin_override` is the opposite case: it is honored *because* only this route can set it.
      // An admin naming an alumnus (or somebody off the nudge list) and pressing send is a
      // deliberate act, which is what those skips exist to tell apart from a sweep.
      const { important: _ignored, admin_override: adminOverride, ...request } = body;
      sendServiceResult(
        res,
        await service.sendMemberNudge(
          request,
          principalActor(principal),
          adminOverride === true ? { allowAlumni: true, ignoreNudgeList: true } : {},
        ),
      );
    }),
  ),
  post(
    "/nudges/escalate/run",
    privilegedOnly(async ({ res, principal, ctx }) => {
      const { service } = ctx;
      sendServiceResult(res, await service.escalateStaleNudges(principalActor(principal)));
    }),
  ),
  // The head professor's daily escalation digest (scripts/adminbot-professor-digest-cron.sh, run
  // hourly). Configuration is host env read per call, so a changed threshold applies on the next
  // run without a restart. `?dry_run=1` returns the mail it would send without sending or
  // stamping, and works while the digest is still switched off.
  post(
    "/nudges/professor-digest/run",
    privilegedOnly(async ({ res, url, principal, ctx }) => {
      sendServiceResult(
        res,
        await ctx.service.sweepProfessorDigest(
          principalActor(principal),
          resolveProfessorDigestConfig(process.env),
          { dryRun: url.searchParams.get("dry_run") === "1" },
        ),
      );
    }),
  ),
  // The lab manager's weekly update on unanswered reminders (scripts/adminbot-pending-update-cron.sh,
  // run hourly). `?dry_run=1` returns the update without sending or stamping it.
  post(
    "/nudges/pending-update/run",
    privilegedOnly(async ({ res, url, principal, ctx }) => {
      sendServiceResult(
        res,
        await ctx.service.sweepPendingUpdate(
          principalActor(principal),
          resolvePendingUpdateConfig(process.env),
          { dryRun: url.searchParams.get("dry_run") === "1" },
        ),
      );
    }),
  ),
  // One-tap answers on Slack nudges (kernel/service.slack-reactions.ts): reads the ✅ / ⏳ / 🚫
  // each member left on a nudge that asked for one, and records every answer as a proposal. Dry
  // run unless the body says `dry_run: false`; the cron (scripts/adminbot-slack-reactions-cron.sh)
  // passes false.
  post(
    "/nudges/slack-reactions/run",
    privilegedOnly(async ({ req, res, ctx }) => {
      const reader = ctx.readSlackReactions;
      if (!reader) {
        sendJson(res, 503, {
          error: { message: "Slack reading is not configured on this server." },
        });
        return;
      }
      const body = readRecord(await readJsonOrEmpty(req));
      sendServiceResult(
        res,
        await ctx.service.runSlackReactions({
          dryRun: body.dry_run !== false,
          reader,
          ...(typeof body.limit === "number" ? { limit: body.limit } : {}),
        }),
      );
    }),
  ),
];
