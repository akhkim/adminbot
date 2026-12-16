// Meeting records, attendance, and the standing group meeting.
//
// Cut from server.ts's handleAuthenticatedRoute. Each route states its audience with a guard
// decorator from guards.ts; the order below is the order the old if-chain tried them in.
import type {
  AdminBotMeetingAttendee,
  AdminBotMeetingRecordInput,
} from "../../contracts/actions.js";
import { adminBotIsAdminOrAbove } from "../../contracts/actions.js";
import {
  type GroupMeetingSchedule,
  groupMeetingSeriesId,
  resolveGroupMeetingEventId,
} from "../../contracts/group-meeting.js";
import { type CachedRead, createCachedRead } from "../../kernel/cached-read.js";
import type {
  AdminBotCalendarEvent,
  CalendarEventsReader,
} from "../../workflows/calendar/events.js";
import {
  type AdminBotStandingMeeting,
  standingMeetings,
} from "../../workflows/calendar/standing-meetings.js";
import type { AdminBotMemberPrincipal } from "../../workflows/identity/auth.js";
import { groupMeetingInviteEmails } from "../../workflows/meetings/attendance-nudge.js";
import {
  meetingListRow,
  meetingListRowWithoutRoster,
} from "../../workflows/meetings/meeting-list-row.js";
import {
  asString,
  readJson,
  readJsonOrEmpty,
  readRecord,
  sendJson,
  sendServiceResult,
} from "../server.http.js";
import type { AdminBotRouteContext } from "./context.js";
import {
  adminSessionOnly,
  memberOnly,
  principalActor,
  privilegedOnly,
  requireMaintainer,
  requirePrivileged,
} from "./guards.js";
import { del, get, post, put, route, type Route } from "./router.js";
import { principalRole, sendNotModified, versionEtag } from "./version-etag.js";

/**
 * The version tag for GET /meetings, or undefined to fall back to the body hash.
 *
 * The body is the stored meetings filtered by the duration floor (a setting), redacted to the
 * viewer's own line unless they are an admin, and paged by the query. A member the store does not
 * know gets a 404 from the service, so no tag is made for them.
 */
function meetingsEtag(
  ctx: AdminBotRouteContext,
  principal: AdminBotMemberPrincipal,
  url: URL,
): string | undefined {
  const version = ctx.store.meetingVersion?.();
  const isAdmin = adminBotIsAdminOrAbove(principal.member.privilege_level);
  if (version === undefined || (!isAdmin && !ctx.store.getLabMember(principal.member.id))) {
    return undefined;
  }
  const settings = ctx.store.getSettings();
  return versionEtag("meetings", [
    version,
    principalRole(principal),
    isAdmin ? null : principal.member.id,
    settings ? (settings.meeting_minimum_minutes ?? "unset") : "default",
    url.searchParams.get("limit") ?? String(MEETINGS_PAGE_DEFAULT),
    url.searchParams.get("before_started_at"),
    url.searchParams.get("before_id"),
    url.searchParams.get("series"),
  ]);
}

/** The longest `series` key GET /meetings accepts; a meeting title is a line, not a document. */
const MEETING_SERIES_KEY_MAX = 300;

/** GET /meetings without `limit`: the first page the Meetings tab paints. */
export const MEETINGS_PAGE_DEFAULT = 10;
/** The most one GET /meetings page may hold, whatever `limit` asks for. */
export const MEETINGS_PAGE_MAX = 50;

export const meetingsRoutes: readonly Route[] = [
  get("/lab/meetings", async ({ res, ctx, principal }) => {
    // The Lab Members form's Meetings checkboxes. Guest lists name real people's addresses, so
    // this is for an admin session only, like the form that uses it.
    if (principal.kind !== "member" || !adminBotIsAdminOrAbove(principal.member.privilege_level)) {
      sendJson(res, 403, { error: { message: "the meeting list needs an admin session" } });
      return;
    }
    const standing = await readStandingMeetings(ctx);
    if ("error" in standing) {
      sendJson(res, standing.error.status, { error: { message: standing.error.message } });
      return;
    }
    // The form ticks a box per meeting and reads who is on it; how a meeting was classified and
    // which calendar events it was folded from are the calendar sync's business.
    sendJson(res, 200, {
      meetings: standing.meetings.map(({ id, title, attendees }) => ({ id, title, attendees })),
    });
  }),
  get(
    "/meetings",
    memberOnly(({ res, url, principal, ctx }) => {
      const { service } = ctx;
      const isAdmin = adminBotIsAdminOrAbove(principal.member.privilege_level);
      // An admin's rows leave the roster for GET /meetings/:id; a member's row already carries
      // only their own line, which their closed card does render.
      const row = isAdmin ? meetingListRowWithoutRoster : meetingListRow;
      // Always a page. Without `limit` it is the most recent MEETINGS_PAGE_DEFAULT -- what the tab
      // paints first -- and no request can ask for more than MEETINGS_PAGE_MAX, so a lab with
      // years of meetings is never one response; `next_cursor` walks the rest.
      const limitText = url.searchParams.get("limit") ?? String(MEETINGS_PAGE_DEFAULT);
      const beforeStartedAt = url.searchParams.get("before_started_at");
      const beforeId = url.searchParams.get("before_id");
      // One recurring meeting's recordings, for its dropdown on the tab. The key is the series
      // index's own, so it is matched exactly rather than re-normalized here.
      const seriesKey = url.searchParams.get("series");
      const limit = Number(limitText);
      if (
        !/^[1-9]\d*$/u.test(limitText) ||
        limit > MEETINGS_PAGE_MAX ||
        (seriesKey !== null && (!seriesKey.trim() || seriesKey.length > MEETING_SERIES_KEY_MAX)) ||
        (beforeStartedAt === null) !== (beforeId === null) ||
        (beforeStartedAt !== null &&
          (beforeStartedAt.length > 100 || !beforeId?.trim() || beforeId.length > 512))
      ) {
        sendJson(res, 400, { error: { message: "invalid meetings page" } });
        return;
      }
      const page = {
        limit,
        ...(beforeStartedAt !== null && beforeId !== null
          ? { before: { started_at: beforeStartedAt, id: beforeId } }
          : {}),
        ...(seriesKey !== null ? { seriesKey } : {}),
      };
      const etag = meetingsEtag(ctx, principal, url);
      if (etag && sendNotModified(res, etag)) {
        return;
      }
      const listed = isAdmin
        ? service.listMeetingsPage(page)
        : service.listMeetingsPageForMember(principal.member.id, page);
      sendServiceResult(
        res,
        listed.ok
          ? {
              ...listed,
              payload: { ...listed.payload, meetings: listed.payload.meetings.map(row) },
            }
          : listed,
        { etag },
      );
    }),
  ),
  get(
    "/meetings/series",
    memberOnly(({ res, principal, ctx }) => {
      // The tab's index: one row per recurring meeting with its count and latest date. Titles and
      // counts name nobody, so a member gets the same rows an admin does; the per-viewer part of
      // the tab (own attendance, the roster) stays on GET /meetings and GET /meetings/:id.
      const isAdmin = adminBotIsAdminOrAbove(principal.member.privilege_level);
      const version = ctx.store.meetingVersion?.();
      const settings = ctx.store.getSettings();
      const etag =
        version === undefined
          ? undefined
          : versionEtag("meeting-series", [
              version,
              settings ? (settings.meeting_minimum_minutes ?? "unset") : "default",
            ]);
      if (etag && sendNotModified(res, etag)) {
        return;
      }
      sendServiceResult(
        res,
        ctx.service.listMeetingSeries(isAdmin ? undefined : principal.member.id),
        { etag },
      );
    }),
  ),
  post(
    "/meetings",
    adminSessionOnly(async ({ req, res, ctx }) => {
      const { service } = ctx;
      const body = (await readJson(req)) as AdminBotMeetingRecordInput;
      sendServiceResult(res, service.upsertMeeting({ ...body, source: body.source ?? "manual" }));
    }),
  ),
  put(
    /^\/meetings\/([^/]+)\/attendance$/u,
    adminSessionOnly(async ({ req, res, principal, ctx, params }) => {
      const { service } = ctx;
      const body = readRecord(await readJson(req));
      const attendees = Array.isArray(body.attendees)
        ? (body.attendees as AdminBotMeetingAttendee[])
        : [];
      const saved = service.setMeetingAttendance(
        decodeURIComponent(params[1]),
        attendees,
        principal.kind === "member" ? principal.member.id : "service",
      );
      // The reply replaces the row on the tab, so it has the list's shape.
      sendServiceResult(
        res,
        saved.ok ? { ...saved, payload: meetingListRow(saved.payload) } : saved,
      );
    }),
  ),
  route("*", "/meetings/attendance-nudges", async ({ req, res, ctx, principal }) => {
    const { service } = ctx;
    // Reading who has stopped coming names people, so both verbs are governance surfaces. The GET
    // is the preview an admin reads before the lab hears anything; the POST is what actually sends,
    // and takes requirePrivileged (which the service principal satisfies) rather than
    // requireMemberPrivileged for the same reason the other cron-driven sweeps do: the message is
    // computed entirely from attendance records, so there is no caller-composed text to protect.
    if (req.method !== "GET" && req.method !== "POST") {
      sendJson(res, 405, { error: { message: "method not allowed" } });
      return;
    }
    if (!requirePrivileged(res, principal)) {
      return;
    }
    const inviteEmails = await readGroupMeetingInvite(ctx, service.groupMeetingSchedule());
    if (req.method === "GET") {
      const preview = service.collectMeetingAttendanceNudges({ inviteEmails });
      // Each row's missed meetings are the streak itself -- a row exists only when every one of
      // `meetings` was missed -- so the preview names them once instead of once per person.
      sendServiceResult(
        res,
        preview.ok
          ? {
              ...preview,
              payload: {
                ...preview.payload,
                absent: preview.payload.absent.map(
                  ({ missed_meeting_ids: _ids, missed_topics: _topics, ...row }) => row,
                ),
              },
            }
          : preview,
      );
      return;
    }
    sendServiceResult(
      res,
      await service.sendMeetingAttendanceNudges(principalActor(principal), { inviteEmails }),
    );
  }),
  get(
    // After /meetings/attendance-nudges, which this pattern would otherwise swallow.
    /^\/meetings\/([^/]+)$/u,
    memberOnly(({ res, principal, ctx, params }) => {
      // One meeting with its roster: what an admin's card reads when its attendance is opened.
      // The service applies the list's own projection -- the whole roster for an admin, a member's
      // own line and a headcount for anyone else -- so this read cannot show more than the list.
      const meetingId = decodeURIComponent(params[1]);
      const read = adminBotIsAdminOrAbove(principal.member.privilege_level)
        ? ctx.service.getListedMeeting(meetingId)
        : ctx.service.getListedMeeting(meetingId, principal.member.id);
      sendServiceResult(res, read.ok ? { ...read, payload: meetingListRow(read.payload) } : read);
    }),
  ),
  del(
    /^\/meetings\/([^/]+)$/u,
    adminSessionOnly(({ res, principal, params, ctx }) => {
      const { service } = ctx;
      sendServiceResult(
        res,
        service.deleteMeeting(
          decodeURIComponent(params[1]),
          principal.kind === "member" ? principal.member.id : "service",
        ),
      );
    }),
  ),
  post(
    "/meetings/invite-membership/run",
    privilegedOnly(async ({ req, res, ctx, principal }) => {
      const { service } = ctx;
      const body = readRecord(await readJsonOrEmpty(req));
      const surface = asString(body.surface) === "lab_calendar" ? "lab_calendar" : "group_meeting";
      const meeting = await readGroupMeetingSeries(
        ctx,
        asString(body.calendar_id) || ctx.labCalendar.id,
        asString(body.event_id) || undefined,
      );
      if ("error" in meeting) {
        sendJson(res, meeting.error.status, { error: { message: meeting.error.message } });
        return;
      }
      const { calendarId, seriesId, targets, attendees } = meeting;

      sendServiceResult(
        res,
        service.planInviteMembership({
          surface,
          eventId: seriesId,
          eventIds: targets,
          calendarId,
          attendees,
          actor: principalActor(principal),
        }),
      );
    }),
  ),
  // The meeting check-in link (kernel/service.meeting-checkins.ts). Admin only: who checked in is
  // a roster, and the link's Zoom address is what the public page withholds until a check-in.
  get(
    "/meeting-checkins",
    adminSessionOnly(({ res, ctx, url }) => {
      const date = url.searchParams.get("date") ?? undefined;
      sendServiceResult(
        res,
        ctx.service.meetingCheckins().overview(url.searchParams.get("series") ?? "", date),
      );
    }),
  ),
  post(
    "/meeting-checkins/links",
    adminSessionOnly(async ({ req, res, ctx, principal }) => {
      const body = readRecord(await readJson(req, 16 * 1024));
      sendServiceResult(
        res,
        ctx.service
          .meetingCheckins()
          .saveLink(body, principal.kind === "member" ? principal.member.id : "service"),
      );
    }),
  ),
  // Every meeting series with its link, or a draft link inferred from its recordings (weekdays,
  // time, cadence, Zoom room), so an admin can set them all up at once.
  get(
    "/meeting-checkins/series",
    adminSessionOnly(({ res, ctx }) => {
      const setup = ctx.service.meetingCheckins().setup();
      const calendar = ctx.service.meetingCheckinCalendarReport();
      sendServiceResult(
        res,
        setup.ok && calendar ? { ...setup, payload: { ...setup.payload, calendar } } : setup,
      );
    }),
  ),
  post(
    "/meeting-checkins/links/all",
    adminSessionOnly(({ res, ctx, principal }) => {
      sendServiceResult(
        res,
        ctx.service
          .meetingCheckins()
          .createAll(principal.kind === "member" ? principal.member.id : "service"),
      );
    }),
  ),
  // Attendance across every series with a link, and per member, over the last `weeks` weeks.
  get(
    "/meeting-checkins/attendance",
    adminSessionOnly(({ res, ctx, url }) => {
      sendServiceResult(
        res,
        ctx.service.meetingCheckins().attendance(url.searchParams.get("weeks") ?? undefined),
      );
    }),
  ),
  // Move one meeting (another day, time or Zoom room) or cancel it; DELETE puts it back.
  put(
    "/meeting-checkins/exceptions",
    adminSessionOnly(async ({ req, res, ctx, principal }) => {
      const body = readRecord(await readJson(req, 16 * 1024));
      sendServiceResult(
        res,
        ctx.service
          .meetingCheckins()
          .setException(body, principal.kind === "member" ? principal.member.id : "service"),
      );
    }),
  ),
  del(
    "/meeting-checkins/exceptions",
    adminSessionOnly(({ res, ctx, url, principal }) => {
      sendServiceResult(
        res,
        ctx.service
          .meetingCheckins()
          .clearException(
            url.searchParams.get("series") ?? "",
            url.searchParams.get("date") ?? "",
            principal.kind === "member" ? principal.member.id : "service",
          ),
      );
    }),
  ),
  // Reads the lab calendar for the next four weeks: applies the moves it can trust, flags the rest.
  post(
    "/meeting-checkins/sync",
    adminSessionOnly(async ({ res, ctx, principal }) => {
      let events: Awaited<ReturnType<NonNullable<typeof ctx.readCalendarEvents>>> = [];
      let calendar: "read" | "unavailable" = "read";
      if (ctx.readCalendarEvents) {
        try {
          const from = new Date();
          events = await ctx.readCalendarEvents({
            calendarId: ctx.labCalendar.id,
            from: from.toISOString(),
            to: new Date(from.getTime() + 29 * 86_400_000).toISOString(),
            max: 250,
          });
        } catch {
          // Recordings are still checked; the page says the calendar could not be read.
          calendar = "unavailable";
        }
      } else {
        calendar = "unavailable";
      }
      // First, so the links below are already what the calendar says. Its own report says when the
      // calendar could not be read.
      const followed = ctx.readCheckinCalendar
        ? await ctx.service.syncMeetingCheckinCalendar(
            ctx.readCheckinCalendar,
            ctx.probeCheckinPage ?? (async () => false),
          )
        : undefined;
      const result = ctx.service
        .meetingCheckins()
        .syncFromCalendar(events, principal.kind === "member" ? principal.member.id : "service");
      sendServiceResult(
        res,
        result.ok
          ? {
              ...result,
              payload: { ...result.payload, calendar, ...(followed ? { followed } : {}) },
            }
          : result,
      );
    }),
  ),
  // Maintainers only: check a member in to a past meeting, as an on-time check-in like any other.
  post(
    "/meeting-checkins/manual",
    adminSessionOnly(async ({ req, res, ctx, principal }) => {
      if (!requireMaintainer(res, principal)) {
        return;
      }
      const body = readRecord(await readJson(req, 16 * 1024));
      sendServiceResult(res, ctx.service.meetingCheckins().addCheckin(body));
    }),
  ),
  put(
    /^\/meeting-checkins\/([^/]+)\/member$/u,
    adminSessionOnly(async ({ req, res, ctx, principal, params }) => {
      const body = readRecord(await readJson(req, 16 * 1024));
      sendServiceResult(
        res,
        ctx.service
          .meetingCheckins()
          .mapCheckin(
            decodeURIComponent(params[1]),
            asString(body.member_id),
            principal.kind === "member" ? principal.member.id : "service",
          ),
      );
    }),
  ),
  del(
    /^\/meeting-checkins\/([^/]+)$/u,
    adminSessionOnly(({ res, ctx, principal, params }) => {
      sendServiceResult(
        res,
        ctx.service
          .meetingCheckins()
          .deleteCheckin(
            decodeURIComponent(params[1]),
            principal.kind === "member" ? principal.member.id : "service",
          ),
      );
    }),
  ),
];

/**
 * Files a calendar action, records the caller as its approver, and executes it.
 *
 * The approval is recorded against the member id and role of the person who clicked, not against a
 * generic "system" actor — that is what keeps the ledger answerable. Execution is the same path
 * every other action takes, so a missing `gog`, a locked keyring or a Google refusal comes back as
 * the same execution failure it would anywhere else, and the proposal stays in the queue rather
 * than being reported as done.
 */
/**
 * The addresses on the lab's group-meeting invite, or an empty list when the calendar cannot say.
 *
 * Deliberately swallows every failure. The calendar read shells out to gog, which is missing on
 * some boxes, unauthenticated on others and occasionally just slow -- and the attendance nudge has
 * a working audience without it (the roster's own full members). Turning a locked keyring into a
 * 502 would mean nobody is ever reminded to come to the meeting.
 */
export async function readGroupMeetingInvite(
  ctx: AdminBotRouteContext,
  schedule: GroupMeetingSchedule,
): Promise<string[]> {
  if (!ctx.readCalendarEvents) {
    return [];
  }
  try {
    const events = await groupMeetingInviteEvents(ctx.readCalendarEvents, ctx.labCalendar.id);
    return groupMeetingInviteEmails(events, schedule);
  } catch {
    return [];
  }
}

// The invite list behind the attendance nudge, kept per calendar reader so each server (and each
// test's mock reader) has its own. The guest list of a weekly meeting changes a few times a term,
// so an answer up to a day old is served at once while a fresh read runs behind it: before this,
// every preview waited on gog for about 1.5 s because the window below started at "now" and so
// was a new cache key on every call.
const INVITE_FRESH_MS = 60_000;
const INVITE_STALE_MS = 24 * 3_600_000;
const inviteReads = new WeakMap<
  CalendarEventsReader,
  Map<string, CachedRead<AdminBotCalendarEvent[]>>
>();

function groupMeetingInviteEvents(
  readCalendarEvents: CalendarEventsReader,
  calendarId: string,
): Promise<AdminBotCalendarEvent[]> {
  let byCalendar = inviteReads.get(readCalendarEvents);
  if (!byCalendar) {
    byCalendar = new Map();
    inviteReads.set(readCalendarEvents, byCalendar);
  }
  let cached = byCalendar.get(calendarId);
  if (!cached) {
    cached = createCachedRead(
      () => {
        // A fortnight forward: long enough to catch the next occurrence of a weekly series even
        // when one week is cancelled, short enough that a recurring event does not expand into
        // hundreds. The window starts at midnight UTC so the shared calendar reader below sees
        // the same parameters all day; the extra hours before now only repeat the same series.
        const from = new Date(Math.floor(Date.now() / 86_400_000) * 86_400_000);
        const to = new Date(from.getTime() + 15 * 86_400_000);
        return readCalendarEvents({
          calendarId,
          from: from.toISOString(),
          to: to.toISOString(),
          max: 50,
        });
      },
      { freshMs: INVITE_FRESH_MS, staleMs: INVITE_STALE_MS },
    );
    byCalendar.set(calendarId, cached);
  }
  return cached.read();
}

// An approval must name a real person, so the shared service principal (which every agent tool
// call authenticates as) cannot supply one.
/**
 * The Monday group meeting as it stands: every live series id and the union of their guests.
 *
 * Shared by the membership sweep and a Lab Members type change, so both write to the same series.
 * A recurring meeting comes back as dated occurrences (`<series>_<instant>`). Every one ahead is
 * kept, not just the first: once somebody edits the meeting "this and following" in Google, the
 * later Mondays belong to a new `<series>_R<instant>` series and the configured id names a series
 * that has already ended. Writing to that id is what used to happen -- it re-sent the dead series
 * to everyone on it and left the live meeting untouched, so the same removals were proposed again
 * the next morning.
 */
export async function readGroupMeetingSeries(
  ctx: AdminBotRouteContext,
  calendarId: string,
  eventId?: string,
): Promise<
  | { calendarId: string; seriesId: string; targets: string[]; attendees: string[] }
  | { error: { status: number; message: string } }
> {
  if (!ctx.readCalendarEvents) {
    return { error: { status: 503, message: "calendar reading is not configured" } };
  }
  const seriesId = groupMeetingSeriesId(eventId || resolveGroupMeetingEventId());
  let events: Awaited<ReturnType<NonNullable<typeof ctx.readCalendarEvents>>>;
  try {
    events = await ctx.readCalendarEvents({ calendarId, max: 250 });
  } catch (error) {
    // Plans are computed from this read. A failed read must not become "the meeting has no
    // attendees", which is a proposal to empty it.
    return {
      error: {
        status: 502,
        message: `could not read the calendar: ${
          error instanceof Error ? error.message : String(error)
        }`,
      },
    };
  }
  const occurrences = events.filter((candidate) => groupMeetingSeriesId(candidate.id) === seriesId);
  if (occurrences.length === 0) {
    return {
      error: {
        status: 404,
        message: `no event ${seriesId} on calendar ${calendarId} in the read window`,
      },
    };
  }
  const targets = [
    ...new Set(occurrences.map((occurrence) => occurrence.recurring_event_id ?? occurrence.id)),
  ];
  // The union, so somebody who is only on a later split still gets reconciled.
  const attendees = [
    ...new Map(
      occurrences
        .flatMap((occurrence) => occurrence.attendees ?? [])
        .map((email) => [email.trim().toLowerCase(), email.trim()] as const),
    ).values(),
  ];
  return { calendarId, seriesId, targets, attendees };
}

/**
 * The lab calendar's standing meetings (Monday, `Theme:`, `Proj:`) with who is on each.
 *
 * What the Lab Members form's Meetings checkboxes offer. A failed read is an error, never an empty
 * list: an empty list would read as "on no meetings" and a save would then remove them from all.
 */
export async function readStandingMeetings(
  ctx: AdminBotRouteContext,
): Promise<
  | { calendarId: string; meetings: AdminBotStandingMeeting[] }
  | { error: { status: number; message: string } }
> {
  if (!ctx.readCalendarEvents) {
    return { error: { status: 503, message: "calendar reading is not configured" } };
  }
  const calendarId = ctx.labCalendar.id;
  try {
    const events = await ctx.readCalendarEvents({ calendarId, max: 250 });
    return { calendarId, meetings: standingMeetings(events, resolveGroupMeetingEventId()) };
  } catch (error) {
    return {
      error: {
        status: 502,
        message: `could not read the calendar: ${
          error instanceof Error ? error.message : String(error)
        }`,
      },
    };
  }
}
