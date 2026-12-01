// When a check-in counts, and what a day's check-ins add to a meeting's roster.
//
// Pure: the clock and the roster are passed in, so the route, the service and the tests all agree
// about whether 09:36 on a Monday is late.
import type { AdminBotLabMember, AdminBotMeetingAttendee } from "../../contracts/actions.js";
import type {
  AdminBotMeetingCheckin,
  AdminBotMeetingCheckinLink,
  AdminBotMeetingCheckinStatus,
  AdminBotMeetingCheckinWindow,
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

/** "HH:MM" for minutes past midnight, clamped to the day. */
export function clockLabel(minutes: number): string {
  const total = Math.min(24 * 60 - 1, Math.max(0, Math.round(minutes)));
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
}

function epochDay(date: string): number {
  const [year = 1970, month = 1, day = 1] = date.split("-").map(Number);
  return Math.floor(Date.UTC(year, month - 1, day) / 86_400_000);
}

function dateFromEpochDay(day: number): string {
  return new Date(day * 86_400_000).toISOString().slice(0, 10);
}

/** Weeks since the epoch, each running Monday to Sunday (1970-01-01 was a Thursday). */
function weekIndex(date: string): number {
  return Math.floor((epochDay(date) + 3) / 7);
}

export type CheckinSchedule = Pick<
  AdminBotMeetingCheckinLink,
  | "weekday"
  | "time"
  | "timezone"
  | "window_before_min"
  | "window_after_min"
  | "weekdays"
  | "every_weeks"
  | "anchor_date"
>;

/** The weekdays a link meets on; a link stored before `weekdays` existed has only `weekday`. */
export function linkWeekdays(link: Pick<CheckinSchedule, "weekday" | "weekdays">): number[] {
  return link.weekdays?.length ? link.weekdays : [link.weekday];
}

/** Whether `date` (its weekday given) is one the series meets on, off weeks included. */
export function isMeetingDay(date: string, weekday: number, link: CheckinSchedule): boolean {
  if (!linkWeekdays(link).includes(weekday)) {
    return false;
  }
  if ((link.every_weeks ?? 1) < 2 || !link.anchor_date) {
    return true;
  }
  const weeks = weekIndex(date) - weekIndex(link.anchor_date);
  return ((weeks % link.every_weeks) + link.every_weeks) % link.every_weeks === 0;
}

/** The first meeting day after `date`, within eight weeks. */
export function nextMeetingDay(
  date: string,
  link: CheckinSchedule,
): { date: string; weekday: number } | null {
  const start = epochDay(date);
  for (let step = 1; step <= 56; step++) {
    const day = dateFromEpochDay(start + step);
    // 1970-01-01 (epoch day 0) was a Thursday, weekday 4.
    const weekday = (((start + step + 4) % 7) + 7) % 7;
    if (isMeetingDay(day, weekday, link)) {
      return { date: day, weekday };
    }
  }
  return null;
}

/**
 * Where a link stands at `now`: open (and whether a check-in now is on time or late), early (a
 * meeting day before the window opens), or off (not a meeting day: another weekday, or the off
 * week of an every-other-week series).
 *
 * On a meeting day, from `window_before_min` before the start to `window_after_min` after it is on
 * time, so checking in five minutes early counts the same as at the start; the rest of that day is
 * late. The window does not wrap midnight; a meeting starting in the first ten minutes of a day
 * opens its window at midnight.
 */
export function checkinWindow(now: Date, link: CheckinSchedule): AdminBotMeetingCheckinWindow {
  const clock = zonedClock(now, link.timezone);
  const start = startMinutes(link.time);
  const opensAt = clockLabel(start - link.window_before_min);
  const onTimeUntil = clockLabel(start + link.window_after_min);
  if (!isMeetingDay(clock.date, clock.weekday, link)) {
    const next = nextMeetingDay(clock.date, link);
    return { state: "off", next: next ? { ...next, opens_at: opensAt } : null };
  }
  const offset = clock.minutes - start;
  if (offset < -link.window_before_min) {
    return {
      state: "early",
      occurrence_date: clock.date,
      opens_at: opensAt,
      on_time_until: onTimeUntil,
    };
  }
  return {
    state: "open",
    occurrence_date: clock.date,
    status: offset <= link.window_after_min ? "on_time" : "late",
    opens_at: opensAt,
    on_time_until: onTimeUntil,
  };
}

/**
 * What a check-in at `now` is, or null when it is not one at all: before the window opens, and on
 * any day that is not a meeting day, nothing is recorded -- a Thursday click on a Monday link is
 * somebody fetching the address, not somebody arriving.
 */
export function checkinMoment(
  now: Date,
  link: CheckinSchedule,
): { occurrence_date: string; status: AdminBotMeetingCheckinStatus } | null {
  const window = checkinWindow(now, link);
  return window.state === "open"
    ? { occurrence_date: window.occurrence_date, status: window.status }
    : null;
}

/** The meeting days from `from` to `to` inclusive, oldest first. */
export function meetingDaysBetween(from: string, to: string, link: CheckinSchedule): string[] {
  const days: string[] = [];
  for (let day = epochDay(from); day <= epochDay(to); day++) {
    const date = dateFromEpochDay(day);
    if (isMeetingDay(date, (((day + 4) % 7) + 7) % 7, link)) {
      days.push(date);
    }
  }
  return days;
}

/** The Zoom meeting id in a record id filed from a Zoom notice: `zoom-<id>-<YYYY-MM-DD>`. */
export function zoomMeetingIdFromRecordId(id: string): string | undefined {
  return /^zoom-(\d{9,12})-\d{4}-\d{2}-\d{2}$/u.exec(id)?.[1];
}

/**
 * The schedule a series' recordings suggest, on the lab's clock: the weekdays it meets (any that
 * holds at least a quarter of the recordings, and always the commonest), the commonest start
 * rounded to the quarter hour (hosts open the room a few minutes either side), and every other
 * week when same-weekday recordings are mostly two weeks apart. A guess for an admin to confirm,
 * never applied without one.
 */
export function inferCheckinSchedule(
  heads: readonly { id: string; started_at: string }[],
  timezone: string,
): {
  weekdays: number[];
  time: string;
  every_weeks: 1 | 2;
  anchor_date?: string;
  zoom_meeting_id?: string;
} | null {
  const clocks = heads
    .map((head) => ({ head, at: new Date(head.started_at) }))
    .filter(({ at }) => !Number.isNaN(at.getTime()))
    .toSorted((left, right) => right.at.getTime() - left.at.getTime())
    .map(({ head, at }) => Object.assign({ id: head.id }, zonedClock(at, timezone)));
  if (!clocks.length) {
    return null;
  }
  const byWeekday = new Map<number, string[]>();
  const byTime = new Map<number, number>();
  for (const clock of clocks) {
    byWeekday.set(clock.weekday, [...(byWeekday.get(clock.weekday) ?? []), clock.date]);
    const quarter = Math.round(clock.minutes / 15) * 15;
    byTime.set(quarter, (byTime.get(quarter) ?? 0) + 1);
  }
  const ranked = [...byWeekday.entries()].toSorted((a, b) => b[1].length - a[1].length);
  const weekdays = ranked
    .filter(([, dates], index) => index === 0 || dates.length >= clocks.length / 4)
    .map(([weekday]) => weekday)
    .toSorted((a, b) => a - b);
  const time = [...byTime.entries()].toSorted((a, b) => b[1] - a[1] || a[0] - b[0])[0]?.[0] ?? 0;
  // Gaps between consecutive recordings on the same weekday, in weeks.
  const gaps = ranked.flatMap(([, dates]) =>
    dates.slice(1).map((date, index) => (epochDay(dates[index]) - epochDay(date)) / 7),
  );
  const fortnightly = gaps.filter((gap) => gap === 2).length;
  const weekly = gaps.filter((gap) => gap === 1).length;
  const everyOther = gaps.length >= 2 && fortnightly > weekly;
  const zoomId = clocks.map((clock) => zoomMeetingIdFromRecordId(clock.id)).find(Boolean);
  return {
    weekdays,
    time: clockLabel(time),
    every_weeks: everyOther ? 2 : 1,
    ...(everyOther ? { anchor_date: clocks[0].date } : {}),
    ...(zoomId ? { zoom_meeting_id: zoomId } : {}),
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
