// When a check-in counts, and what a day's check-ins add to a meeting's roster.
//
// Pure: the clock and the roster are passed in, so the route, the service and the tests all agree
// about whether 09:36 on a Monday is late.
import type { AdminBotLabMember, AdminBotMeetingAttendee } from "../../contracts/actions.js";
import type {
  AdminBotMeetingCheckin,
  AdminBotMeetingCheckinLink,
  AdminBotMeetingCheckinStatus,
} from "../../contracts/meeting-checkins.js";
import { matchMember, mergeAttendance, normalizeName } from "./attendance.js";

/** A wall clock in `timezone`: the local day, its weekday and minutes past midnight. */
export function zonedClock(
  instant: Date,
  timezone: string,
): { date: string; weekday: number; minutes: number } {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      weekday: "short",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    })
      .formatToParts(instant)
      .map((part) => [part.type, part.value]),
  );
  const weekday = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(parts.weekday ?? "");
  // "24" appears at midnight in some ICU versions with hour12:false.
  const hour = Number(parts.hour) % 24;
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    weekday: Math.max(0, weekday),
    minutes: hour * 60 + Number(parts.minute),
  };
}

function startMinutes(time: string): number {
  const match = /^(\d{1,2}):(\d{2})$/u.exec(time.trim());
  if (!match) {
    return 9 * 60 + 30;
  }
  return Math.min(23, Number(match[1])) * 60 + Math.min(59, Number(match[2]));
}

/**
 * What a check-in at `now` is, or null when it is not one at all.
 *
 * On the meeting's weekday: from `window_before_min` before the start to `window_after_min` after
 * it is on time, and the rest of that day is late. Before the window opens, and on any other day,
 * the link only forwards to Zoom -- a Thursday click on a Monday link is somebody fetching the
 * address, not somebody arriving. The window does not wrap midnight; a meeting starting in the
 * first ten minutes of a day opens its window at midnight.
 */
export function checkinMoment(
  now: Date,
  link: Pick<
    AdminBotMeetingCheckinLink,
    "weekday" | "time" | "timezone" | "window_before_min" | "window_after_min"
  >,
): { occurrence_date: string; status: AdminBotMeetingCheckinStatus } | null {
  const clock = zonedClock(now, link.timezone);
  if (clock.weekday !== link.weekday) {
    return null;
  }
  const offset = clock.minutes - startMinutes(link.time);
  if (offset < -link.window_before_min) {
    return null;
  }
  return {
    occurrence_date: clock.date,
    status: offset <= link.window_after_min ? "on_time" : "late",
  };
}

/** The member a typed name is, when it is exactly one. */
export function memberForCheckinName(
  name: string,
  members: readonly AdminBotLabMember[],
): AdminBotLabMember | undefined {
  return matchMember({ name }, members);
}

/**
 * Lab members whose name matches what is being typed, for the check-in page's suggestions.
 *
 * Names only, and only once two characters are in: the page is public, and an empty query that
 * returned the whole lab would make it a directory. A match is any word of the name starting with
 * the query, so "kim" finds "Andrew Kim".
 */
export function checkinNameSuggestions(
  query: string,
  members: readonly AdminBotLabMember[],
  limit = 8,
): string[] {
  const needle = normalizeName(query);
  if (needle.length < 2) {
    return [];
  }
  const names = new Set<string>();
  for (const member of members) {
    const name = member.name?.trim();
    if (!name) {
      continue;
    }
    const normalized = normalizeName(name);
    if (
      normalized.startsWith(needle) ||
      normalized.split(" ").some((word) => word.startsWith(needle))
    ) {
      names.add(name);
    }
  }
  return [...names].toSorted((a, b) => a.localeCompare(b)).slice(0, limit);
}

/** A day's check-ins as roster lines. */
export function attendanceFromCheckins(
  checkins: readonly AdminBotMeetingCheckin[],
): AdminBotMeetingAttendee[] {
  return checkins.map((checkin) => ({
    ...(checkin.member_id ? { member_id: checkin.member_id } : {}),
    display_name: checkin.display_name,
    joined_at: checkin.checked_in_at,
    source: "checkin" as const,
    present: true,
  }));
}

function lineKey(attendee: AdminBotMeetingAttendee): string {
  return attendee.member_id ?? attendee.email ?? normalizeName(attendee.display_name);
}

/**
 * A roster with a day's check-ins folded in.
 *
 * Re-runnable: it is called whenever the record or the check-ins change, so a check-in line that
 * no longer stands for anyone -- an unmatched name an admin has since mapped to a member -- is
 * dropped before the fresh lines are merged. Everything else goes through `mergeAttendance`, so a
 * participant report or an admin's tick still outranks a check-in, and a check-in outranks what
 * the vision model or the transcript guessed.
 */
export function foldCheckins(
  roster: readonly AdminBotMeetingAttendee[],
  checkins: readonly AdminBotMeetingCheckin[],
): AdminBotMeetingAttendee[] {
  const lines = attendanceFromCheckins(checkins);
  const current = new Set(lines.map(lineKey));
  const kept = roster.filter(
    (attendee) => attendee.source !== "checkin" || current.has(lineKey(attendee)),
  );
  return mergeAttendance(kept, lines);
}
