// Keeps every recurring Zoom meeting on the lab calendar ready for check-in, without an admin.
//
// One pass reads the calendar and makes the links say what it says: a new series gets a link, a
// changed day, time or room changes the link, a cancelled week is cancelled. When invites are
// switched on, the same pass puts each link at the top of its invite through a typed action that
// goes propose -> approve -> execute -> audit like any other calendar write.
//
// Anything unclear is reported and left alone. The calendar is the lab's own; nobody's personal
// calendar is read.
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { checkinNoteHash, type CheckinCalendarReader } from "../connectors/calendar-checkin.js";
import type { AdminBotAuditEvent, AdminBotStoredProposal } from "../contracts/actions.js";
import {
  resolveGroupMeetingEventId,
  resolveGroupMeetingTopic,
} from "../contracts/group-meeting.js";
import {
  ADMINBOT_CHECKIN_WINDOW_AFTER_MIN,
  ADMINBOT_CHECKIN_WINDOW_BEFORE_MIN,
  type AdminBotMeetingCheckinCalendar,
  type AdminBotMeetingCheckinCalendarReport,
  type AdminBotMeetingCheckinLink,
} from "../contracts/meeting-checkins.js";
import {
  checkinCalendarInvites,
  checkinCalendarSeries,
  checkinLastDate,
  checkinLinkFromCalendar,
  checkinSameSchedule,
  checkinSeriesId,
  type CheckinCalendarEvent,
  type CheckinCalendarSeries,
} from "../workflows/meetings/checkin-calendar.js";
import {
  planCheckinNote,
  zoomRoomKey,
  zoomRoomsIn,
  zoomUrl,
} from "../workflows/meetings/checkin-note.js";
import { zonedClock } from "../workflows/meetings/checkin-window.js";
import { meetingSeriesKey } from "../workflows/meetings/records.js";
import type { AdminBotService, AdminBotServiceStore } from "./service.js";
import { newCheckinToken } from "./service.meeting-checkins.js";

const POLICY = "system:meeting-checkin-calendar-policy";

export type CheckinCalendarDeps = {
  service: AdminBotService;
  store: AdminBotServiceStore;
  audit: (event: Omit<AdminBotAuditEvent, "id" | "timestamp">) => void;
  now: () => Date;
  calendarId: string;
  read: CheckinCalendarReader;
  /** Whether an address answers with the check-in page to somebody who is not signed in. */
  probe: (url: string) => Promise<boolean>;
  previous?: AdminBotMeetingCheckinCalendarReport;
  env?: NodeJS.ProcessEnv;
};

/**
 * Which invites may be written, and the public address they point at.
 *
 * `ADMINBOT_MEETING_CHECKIN_INVITES` is unset for none, a comma list of calendar series ids to try
 * it on those alone, or `all`. Without a usable `ADMINBOT_PUBLIC_URL` nothing is written either.
 */
export function resolveCheckinInvites(env: NodeJS.ProcessEnv = process.env): {
  publicUrl?: string;
  allows: (seriesId: string) => boolean;
  enabled: boolean;
} {
  const raw = env.ADMINBOT_PUBLIC_URL?.trim() ?? "";
  const url = URL.canParse(raw) ? new URL(raw) : undefined;
  const usable =
    url?.protocol === "https:" && !url.username && !url.password && !url.search && !url.hash;
  const entries = (env.ADMINBOT_MEETING_CHECKIN_INVITES ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry && entry.toLowerCase() !== "off");
  const all = entries.some((entry) => entry.toLowerCase() === "all");
  const ids = new Set(entries.map(checkinSeriesId));
  return {
    ...(usable && url ? { publicUrl: url.toString().replace(/\/+$/u, "") } : {}),
    allows: (seriesId) => all || ids.has(seriesId),
    enabled: entries.length > 0,
  };
}

function checkinUrl(publicUrl: string, link: Pick<AdminBotMeetingCheckinLink, "id">): string {
  return `${publicUrl}/m/${link.id}`;
}

/**
 * Why a check-in note may not be written now, checked again at execution: the proposal may have
 * been filed by anybody, or approved before the link or the switch changed.
 */
export function checkinNoteWriteError(
  proposal: AdminBotStoredProposal,
  store: Pick<AdminBotServiceStore, "listMeetingCheckinLinks">,
  calendarId: string,
  env: NodeJS.ProcessEnv = process.env,
): { status: number; message: string } | undefined {
  if (proposal.type !== "calendar.set_checkin_note") {
    return undefined;
  }
  const payload = (proposal.proposed_payload ?? {}) as Record<string, unknown>;
  const { publicUrl, allows } = resolveCheckinInvites(env);
  const seriesId = typeof payload.event_id === "string" ? checkinSeriesId(payload.event_id) : "";
  if (payload.calendar_id !== calendarId || !seriesId || !publicUrl || !allows(seriesId)) {
    return { status: 403, message: "Check-in links are not switched on for this calendar event" };
  }
  const link = store
    .listMeetingCheckinLinks()
    .find((entry) => entry.calendar?.following && entry.calendar.series_id === seriesId);
  if (
    !link ||
    payload.checkin_url !== checkinUrl(publicUrl, link) ||
    typeof payload.zoom_join_url !== "string" ||
    // Only the normalised form: it cannot carry markup into the invite.
    zoomUrl(payload.zoom_join_url) !== payload.zoom_join_url
  ) {
    return { status: 409, message: "The check-in link changed; the next check files a new update" };
  }
  return undefined;
}

type Linked = { link: AdminBotMeetingCheckinLink; series: CheckinCalendarSeries };
type Problem = AdminBotMeetingCheckinCalendarReport["problems"][number];

// An organizer can move the Zoom backup to the meeting notes. Only reuse the saved room
// when the lab owns this series and the first line identifies its own stored link.
function readSeries(deps: CheckinCalendarDeps, events: readonly CheckinCalendarEvent[]) {
  const { publicUrl } = resolveCheckinInvites(deps.env);
  const links = deps.store.listMeetingCheckinLinks();
  const resolved = events.map((event) => {
    if (
      !publicUrl ||
      !event.organized_here ||
      !event.recurrence?.length ||
      zoomRoomsIn(event).length
    ) {
      return event;
    }
    const id = checkinSeriesId(event.id);
    const owner = links.find((entry) => entry.calendar?.series_id === id);
    const key = meetingSeriesKey(event.summary ?? "");
    const link = owner ?? links.find((entry) => entry.series_key === key);
    if (
      !link?.calendar ||
      planCheckinNote(event.description ?? "", {
        checkin_url: checkinUrl(publicUrl, link),
      }).state !== "current"
    ) {
      return event;
    }
    const withRoom = { ...event, conference_urls: [link.zoom_join_url] };
    if (owner) {
      return withRoom;
    }
    // Google can replace a series. Only recover an orphan with an identical title, slot
    // and check-in URL, after the previous series has disappeared. Never guess between copies.
    if (
      link.calendar.following ||
      event.summary !== link.calendar.title ||
      events.some(
        (other) =>
          other.recurrence?.length &&
          other.status !== "cancelled" &&
          (checkinSeriesId(other.id) === link.calendar?.series_id ||
            (checkinSeriesId(other.id) !== id && meetingSeriesKey(other.summary ?? "") === key)),
      )
    ) {
      return event;
    }
    const slot = checkinCalendarSeries([withRoom], deps.now()).series[0]?.segments[0];
    return slot && checkinSameSchedule(link, slot) ? withRoom : event;
  });
  return checkinCalendarSeries(resolved, deps.now());
}

/** Makes the stored links agree with the calendar. Synchronous, so nothing can change under it. */
function reconcileLinks(
  deps: CheckinCalendarDeps,
  events: readonly CheckinCalendarEvent[],
): { linked: Linked[]; problems: Problem[]; created: number; updated: number } {
  const { store } = deps;
  const now = deps.now();
  const parsed = readSeries(deps, events);
  const problems: Problem[] = parsed.problems.map((entry) => ({
    topic: entry.title,
    message: `${entry.title} ${entry.reason}. Its check-in is not kept up to date from the calendar.`,
  }));
  const present = new Set([...parsed.series, ...parsed.problems].map((entry) => entry.id));
  const groupSeries = checkinSeriesId(resolveGroupMeetingEventId());

  const recordedKeys = new Set<string>();
  for (const head of store.listMeetingHeads()) {
    recordedKeys.add(meetingSeriesKey(head.topic));
  }
  const roomOf = (series: CheckinCalendarSeries) =>
    zoomRoomKey(series.segments[0]?.zoom_join_url ?? "");
  const sharedRoom = (room: string) =>
    parsed.series.filter((entry) => roomOf(entry) === room).length > 1;
  // The topic is on a public page, so it is the calendar's own title. A recording made in the same
  // Zoom room may be of another meeting, a private one included, and never names it.
  const topicFor = (series: CheckinCalendarSeries): string =>
    series.id === groupSeries ? resolveGroupMeetingTopic() : series.title;

  const own = (seriesId: string) =>
    store.listMeetingCheckinLinks().find((link) => link.calendar?.series_id === seriesId);
  const free = (link: AdminBotMeetingCheckinLink) =>
    !link.calendar || !present.has(link.calendar.series_id);
  // Links already following a series are settled first, so a new one cannot take their name.
  const managed = parsed.series.filter((series) => own(series.id));
  const fresh = parsed.series.filter((series) => !own(series.id));
  const freshKeys = fresh.map((series) => meetingSeriesKey(topicFor(series)));
  const linked: Linked[] = [];
  let created = 0;
  let updated = 0;
  for (const series of [...managed, ...fresh]) {
    const topic = topicFor(series);
    const key = meetingSeriesKey(topic);
    const byKey = key ? store.getMeetingCheckinLinkBySeries(key) : undefined;
    let link = own(series.id);
    if (!link) {
      if (
        !key ||
        (byKey && !free(byKey)) ||
        freshKeys.filter((entry) => entry === key).length > 1
      ) {
        problems.push({
          topic: series.title,
          message: `Another meeting is also called ${topic}. Give one of them its own title on the calendar, then it gets a check-in link.`,
        });
        continue;
      }
      const room = roomOf(series);
      const sameRoom = store.listMeetingCheckinLinks().filter(
        (entry) =>
          free(entry) &&
          zoomRoomKey(entry.zoom_join_url) === room &&
          // One room can host several meetings; only the same slot makes it the same meeting.
          series.segments.some((segment) => checkinSameSchedule(entry, segment)),
      );
      link = byKey ?? (sameRoom.length === 1 && !sharedRoom(room) ? sameRoom[0] : undefined);
    }
    const keepsTopic =
      link && (recordedKeys.has(link.series_key) || !key || (byKey && byKey.id !== link.id));
    const today = zonedClock(now, series.segments[0]?.timezone ?? "UTC").date;
    const { fields, unclear } = checkinLinkFromCalendar({
      link,
      series,
      now,
      todaySettled: Boolean(link && store.listMeetingCheckinsSince(link.id, today).length),
      actor: POLICY,
    });
    if (unclear.length) {
      problems.push({
        topic: series.title,
        message: `The calendar changed ${series.title} on ${unclear.join(", ")} in a way AdminBot cannot follow. Set that meeting here by hand.`,
      });
    }
    const stamp = now.toISOString();
    const lastDate = checkinLastDate(series, now);
    const next: AdminBotMeetingCheckinLink = {
      id: link?.id ?? newCheckinToken(),
      series_key: link && keepsTopic ? link.series_key : key,
      topic: link && keepsTopic ? link.topic : topic,
      window_before_min: link?.window_before_min ?? ADMINBOT_CHECKIN_WINDOW_BEFORE_MIN,
      window_after_min: link?.window_after_min ?? ADMINBOT_CHECKIN_WINDOW_AFTER_MIN,
      created_by: link?.created_by ?? POLICY,
      created_at: link?.created_at ?? stamp,
      updated_at: link?.updated_at ?? stamp,
      ...fields,
      calendar: {
        series_id: series.id,
        title: series.title,
        following: true,
        ...(lastDate ? { last_date: lastDate } : {}),
        invite: link?.calendar?.invite ?? "off",
      },
    };
    const changed = (
      Object.keys({ ...link, ...next }) as (keyof AdminBotMeetingCheckinLink)[]
    ).filter((field) => !isDeepStrictEqual(link?.[field], next[field]));
    if (changed.length) {
      next.updated_at = stamp;
      store.saveMeetingCheckinLink(next);
      deps.audit({
        type: "meeting_checkin.calendar_synced",
        actor: POLICY,
        details: {
          link_id: next.id,
          series_key: next.series_key,
          created: !link,
          ...(link ? { changed } : {}),
        },
      });
      if (link) {
        updated += 1;
      } else {
        created += 1;
      }
    }
    linked.push({ link: next, series });
  }

  for (const link of store.listMeetingCheckinLinks()) {
    if (!link.calendar || linked.some((entry) => entry.link.id === link.id)) {
      continue;
    }
    // Ending on its own last day is what the calendar said would happen, so nobody needs telling.
    const { last_date: lastDate } = link.calendar;
    const ended = lastDate !== undefined && zonedClock(now, link.timezone).date > lastDate;
    if (!ended && !present.has(link.calendar.series_id)) {
      problems.push({
        topic: link.topic,
        message: `${link.topic} is no longer a weekly Zoom meeting on the lab calendar. Its check-in link still works and keeps its last schedule.`,
      });
    }
    if (link.calendar.following) {
      saveCalendar(deps, link, { ...link.calendar, following: false });
    }
  }
  return { linked, problems, created, updated };
}

function saveCalendar(
  deps: CheckinCalendarDeps,
  link: AdminBotMeetingCheckinLink,
  calendar: AdminBotMeetingCheckinCalendar,
): void {
  deps.store.saveMeetingCheckinLink({ ...link, calendar, updated_at: deps.now().toISOString() });
  deps.audit({
    type: "meeting_checkin.calendar_synced",
    actor: POLICY,
    details: {
      link_id: link.id,
      series_key: link.series_key,
      created: false,
      following: calendar.following,
      invite: calendar.invite,
    },
  });
}

/** Files, approves and runs one note; an identical one that did not go through is run again. */
async function writeNote(
  deps: CheckinCalendarDeps,
  topic: string,
  payload: Record<string, string>,
): Promise<string | undefined> {
  const { service, store } = deps;
  const type = "calendar.set_checkin_note" as const;
  const keyPrefix = `meeting-checkin-note:${payload.event_id}:`;
  let proposal = store
    .listProposalsByType(type)
    .find(
      (entry) =>
        (entry.status === "pending" || entry.status === "approved") &&
        entry.idempotency_key?.startsWith(keyPrefix) &&
        isDeepStrictEqual(entry.proposed_payload, payload),
    );
  if (!proposal) {
    const proposed = service.createProposal({
      type,
      summary: `Put the check-in link in the ${topic} calendar invite`,
      target: { service: "calendar", target: payload.event_id },
      proposed_payload: payload,
      idempotency_key: `${keyPrefix}${randomUUID()}`,
      undo_plan: "Delete AdminBot's line from the top of the invite's description.",
    });
    if (!proposed.ok) {
      return proposed.error.message;
    }
    proposal = proposed.payload;
  }
  if (proposal.status !== "approved") {
    const approved = service.approve(proposal.id, {
      payload_hash: proposal.payload_hash,
      approver_role: "admin",
      approver_id: POLICY,
      note: "Standing policy: lab meeting invites carry their AdminBot check-in link.",
    });
    if (!approved.ok) {
      return approved.error.message;
    }
  }
  const result = await service.execute(proposal.id, {
    dry_run: false,
    idempotency_key: proposal.idempotency_key,
  });
  if (!result.ok) {
    return result.error.message;
  }
  // A reused key replays somebody else's result, which changed nothing here.
  return result.payload.status === "executed" && result.payload.action_id === proposal.id
    ? undefined
    : "The calendar was not changed.";
}

export async function syncCheckinCalendar(
  deps: CheckinCalendarDeps,
): Promise<AdminBotMeetingCheckinCalendarReport> {
  const checkedAt = deps.now().toISOString();
  const invites = resolveCheckinInvites(deps.env);
  let events: CheckinCalendarEvent[];
  try {
    events = await deps.read(deps.calendarId);
  } catch {
    // Logged once per outage, not every hour of it. The links keep what they last had.
    if (deps.previous?.calendar !== "unavailable") {
      deps.audit({ type: "meeting_checkin.calendar_unavailable", actor: POLICY, details: {} });
    }
    return {
      checked_at: checkedAt,
      calendar: "unavailable",
      created: 0,
      updated: 0,
      invites: { state: invites.enabled ? "waiting" : "off", written: 0, failed: 0 },
      problems: [],
    };
  }
  const { linked, problems, created, updated } = reconcileLinks(deps, events);
  const report: AdminBotMeetingCheckinCalendarReport = {
    checked_at: checkedAt,
    calendar: "read",
    created,
    updated,
    invites: { state: invites.enabled ? "on" : "off", written: 0, failed: 0 },
    problems,
  };
  const allowed = linked.filter(({ series }) => invites.allows(series.id));
  const { publicUrl } = invites;
  if (invites.enabled && !publicUrl) {
    report.invites.state = "waiting";
    problems.push({
      topic: "Calendar invites",
      message: "ADMINBOT_PUBLIC_URL is not set to an https address, so no invite was changed.",
    });
  }

  const unwritten = (entry: Linked, url: string) =>
    checkinCalendarInvites(entry.series, deps.now()).map(({ event, zoom_join_url }) => {
      const note = { checkin_url: checkinUrl(url, entry.link), zoom_join_url };
      return { event, note, plan: planCheckinNote(event.description ?? "", note) };
    });
  const refresh = async () => {
    const latest = readSeries(deps, await deps.read(deps.calendarId)).series;
    for (const entry of allowed) {
      const found = latest.find((series) => series.id === entry.series.id);
      // Gone between two reads: nothing left to write, and the next pass reports it.
      entry.series = found ?? { ...entry.series, segments: [], instances: [] };
    }
  };
  if (publicUrl && allowed.length) {
    let probed = false;
    // Series first: a change there usually reaches its changed weeks too, so those are looked at
    // only after reading the calendar again.
    for (const instances of [false, true]) {
      const work = allowed.flatMap((entry) =>
        unwritten(entry, publicUrl)
          .filter(({ event }) => Boolean(event.recurring_event_id) === instances)
          .map((item) => Object.assign(item, { entry })),
      );
      let wrote = false;
      for (const { entry, event, note, plan } of work) {
        if (plan.state === "current" || report.invites.state === "waiting") {
          continue;
        }
        const refusal =
          plan.state === "refused"
            ? plan.reason
            : event.organized_here
              ? undefined
              : "The meeting belongs to another calendar, so its invite cannot be changed from here.";
        if (refusal) {
          problems.push({ topic: entry.link.topic, message: `${entry.link.topic}: ${refusal}` });
          continue;
        }
        if (!probed) {
          probed = true;
          if (!(await deps.probe(note.checkin_url))) {
            report.invites.state = "waiting";
            problems.push({
              topic: "Calendar invites",
              message:
                "The public check-in page did not answer, so no invite was changed. It is tried again in five minutes.",
            });
            continue;
          }
        }
        const error = await writeNote(deps, entry.link.topic, {
          calendar_id: deps.calendarId,
          event_id: event.id,
          ...note,
          description_sha256: checkinNoteHash(event.description),
        });
        wrote = true;
        if (error) {
          report.invites.failed += 1;
          problems.push({
            topic: entry.link.topic,
            message: `The ${entry.link.topic} invite could not be updated: ${error}`,
          });
        } else {
          report.invites.written += 1;
        }
      }
      if (wrote) {
        try {
          await refresh();
        } catch {
          report.invites.state = "waiting";
          problems.push({
            topic: "Calendar invites",
            message: "The calendar could not be read again after a change. The next check does it.",
          });
          break;
        }
      }
    }
  }
  for (const entry of linked) {
    const items = publicUrl && allowed.includes(entry) ? unwritten(entry, publicUrl) : undefined;
    const invite = !items
      ? invites.allows(entry.series.id)
        ? "waiting"
        : "off"
      : items.length && items.every(({ plan }) => plan.state === "current")
        ? "current"
        : "waiting";
    // Read again: an admin may have edited the link while the calendar was being written.
    const link = deps.store.getMeetingCheckinLink(entry.link.id);
    if (link?.calendar && link.calendar.invite !== invite) {
      saveCalendar(deps, link, { ...link.calendar, invite });
    }
  }
  return report;
}
