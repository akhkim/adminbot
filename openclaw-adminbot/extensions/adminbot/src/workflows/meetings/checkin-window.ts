// When a check-in counts, and what a day's check-ins add to a meeting's roster.
//
// Pure: the clock and the roster are passed in, so the route, the service and the tests all agree
// about whether 09:36 on a Monday is late.
import type { AdminBotLabMember, AdminBotMeetingAttendee } from "../../contracts/actions.js";
import type {
  AdminBotMeetingCheckin,
  AdminBotMeetingCheckinException,
  AdminBotMeetingCheckinLink,
  AdminBotMeetingCheckinNext,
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

export function startMinutes(time: string): number {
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
  | "exceptions"
  | "history"
  | "calendar"
>;

type ScheduleFields = Pick<
  CheckinSchedule,
  "weekday" | "weekdays" | "every_weeks" | "anchor_date" | "time" | "timezone"
>;

/** The weekdays a link meets on; a link stored before `weekdays` existed has only `weekday`. */
export function linkWeekdays(link: Pick<CheckinSchedule, "weekday" | "weekdays">): number[] {
  return link.weekdays?.length ? link.weekdays : [link.weekday];
}

/** 0 Sunday .. 6 Saturday for "YYYY-MM-DD" (1970-01-01, epoch day 0, was a Thursday). */
export function weekdayOf(date: string): number {
  return (((epochDay(date) + 4) % 7) + 7) % 7;
}

/** "YYYY-MM-DD" `days` after (or before) `date`. */
export function addDays(date: string, days: number): string {
  return dateFromEpochDay(epochDay(date) + days);
}

/**
 * The schedule that applied on `date`: the earliest earlier schedule still in force then (its
 * `until` is after the day), else the link's own. A permanent change moves the old schedule into
 * `history`, so the days before the change keep the weekday and time they actually had.
 */
export function scheduleFor(date: string, link: CheckinSchedule): ScheduleFields {
  const era = (link.history ?? [])
    .filter((entry) => date < entry.until)
    .toSorted((left, right) => left.until.localeCompare(right.until))[0];
  return era ?? link;
}

/**
 * Whether `date` (its weekday given) is one the series was scheduled to meet on under the schedule
 * then in force, off weeks included. One-off moves and cancellations are not applied here.
 */
export function isMeetingDay(date: string, weekday: number, link: CheckinSchedule): boolean {
  if (link.calendar?.last_date && date > link.calendar.last_date) {
    return false;
  }
  const schedule = scheduleFor(date, link);
  if (!linkWeekdays(schedule).includes(weekday)) {
    return false;
  }
  if ((schedule.every_weeks ?? 1) < 2 || !schedule.anchor_date) {
    return true;
  }
  const weeks = weekIndex(date) - weekIndex(schedule.anchor_date);
  return ((weeks % schedule.every_weeks) + schedule.every_weeks) % schedule.every_weeks === 0;
}

/** The one-off change to the meeting scheduled for `occurrenceDate`, if it is still a meeting day. */
export function exceptionFor(
  occurrenceDate: string,
  link: CheckinSchedule,
): AdminBotMeetingCheckinException | undefined {
  const exception = link.exceptions?.find((entry) => entry.occurrence_date === occurrenceDate);
  return exception && isMeetingDay(occurrenceDate, weekdayOf(occurrenceDate), link)
    ? exception
    : undefined;
}

/**
 * One meeting as it actually happens: the day it was scheduled for (`occurrence_date`, which names
 * it in attendance), the day and start it has after any move, and the Zoom room set for it alone.
 */
export type CheckinOccurrence = {
  occurrence_date: string;
  date: string;
  /** "HH:MM" on the series' clock. */
  time: string;
  timezone: string;
  zoom_join_url?: string;
  /** Set when it was moved (to another day, another time, or both). */
  moved: boolean;
};

/** Every meeting that happens on local day `date`, earliest start first. Cancelled ones are not. */
export function occurrencesOn(date: string, link: CheckinSchedule): CheckinOccurrence[] {
  const found: CheckinOccurrence[] = [];
  if (isMeetingDay(date, weekdayOf(date), link) && !exceptionFor(date, link)) {
    const schedule = scheduleFor(date, link);
    found.push({
      occurrence_date: date,
      date,
      time: schedule.time,
      timezone: link.timezone,
      moved: false,
    });
  }
  for (const exception of link.exceptions ?? []) {
    if (
      exception.kind === "moved" &&
      (exception.date ?? exception.occurrence_date) === date &&
      exceptionFor(exception.occurrence_date, link)
    ) {
      found.push({
        occurrence_date: exception.occurrence_date,
        date,
        time: exception.time ?? scheduleFor(exception.occurrence_date, link).time,
        timezone: link.timezone,
        ...(exception.zoom_join_url ? { zoom_join_url: exception.zoom_join_url } : {}),
        moved: true,
      });
    }
  }
  return found.toSorted((left, right) => startMinutes(left.time) - startMinutes(right.time));
}

/**
 * The instant local `date` at `minutes` past midnight is in `timezone`. Wall-clock, so a 10:00
 * meeting stays at 10:00 across a daylight-saving change: 15:00Z before Toronto springs forward,
 * 14:00Z after. A time skipped by the change lands an hour later, as clocks do.
 */
export function zonedInstant(date: string, minutes: number, timezone: string): Date {
  const wall = epochDay(date) * 86_400_000 + minutes * 60_000;
  let guess = wall;
  for (let pass = 0; pass < 3; pass++) {
    const clock = zonedClock(new Date(guess), timezone);
    const shown = epochDay(clock.date) * 86_400_000 + clock.minutes * 60_000;
    if (shown === wall) {
      break;
    }
    guess += wall - shown;
  }
  return new Date(guess);
}

function nextFor(occurrence: CheckinOccurrence, link: CheckinSchedule): AdminBotMeetingCheckinNext {
  const start = startMinutes(occurrence.time);
  return {
    date: occurrence.date,
    weekday: weekdayOf(occurrence.date),
    opens_at: clockLabel(start - link.window_before_min),
    time: occurrence.time,
    starts_at: zonedInstant(occurrence.date, start, link.timezone).toISOString(),
    ...(occurrence.moved ? { moved_from: occurrence.occurrence_date } : {}),
  };
}

/** The first meeting after local day `date`, within eight weeks. */
export function nextMeetingAfter(
  date: string,
  link: CheckinSchedule,
): AdminBotMeetingCheckinNext | null {
  for (let step = 1; step <= 56; step++) {
    const occurrence = occurrencesOn(addDays(date, step), link)[0];
    if (occurrence) {
      return nextFor(occurrence, link);
    }
  }
  return null;
}

/** The first scheduled meeting day after `date`, within eight weeks. */
export function nextMeetingDay(
  date: string,
  link: CheckinSchedule,
): { date: string; weekday: number } | null {
  const next = nextMeetingAfter(date, link);
  return next ? { date: next.date, weekday: next.weekday } : null;
}

/**
 * Where a link stands at `now`, which is what the public page shows.
 *
 * On a day with a meeting (as scheduled, or moved there), from `window_before_min` before the
 * start to `window_after_min` after it is on time, so checking in five minutes early counts the
 * same as at the start; the rest of that day is late. With two meetings in one day, the latest one
 * whose window has opened counts. The window does not wrap midnight; a meeting starting in the
 * first ten minutes of a day opens its window at midnight.
 *
 * On a day whose meeting was moved away or cancelled, the state says so (`moved`, `cancelled`) and
 * nothing is recorded; otherwise it is `off`, with the next meeting.
 */
export function checkinWindow(now: Date, link: CheckinSchedule): AdminBotMeetingCheckinWindow {
  const clock = zonedClock(now, link.timezone);
  const today = occurrencesOn(clock.date, link);
  if (today.length) {
    const opened = today.filter(
      (entry) => clock.minutes >= startMinutes(entry.time) - link.window_before_min,
    );
    const occurrence = opened.at(-1) ?? today[0];
    const start = startMinutes(occurrence.time);
    const detail = {
      time: occurrence.time,
      starts_at: zonedInstant(occurrence.date, start, link.timezone).toISOString(),
      ...(occurrence.moved ? { moved_from: occurrence.occurrence_date } : {}),
      ...(occurrence.zoom_join_url ? { zoom_join_url: occurrence.zoom_join_url } : {}),
    };
    const opensAt = clockLabel(start - link.window_before_min);
    const onTimeUntil = clockLabel(start + link.window_after_min);
    const offset = clock.minutes - start;
    if (offset < -link.window_before_min) {
      return {
        state: "early",
        occurrence_date: occurrence.occurrence_date,
        opens_at: opensAt,
        on_time_until: onTimeUntil,
        ...detail,
      };
    }
    return {
      state: "open",
      occurrence_date: occurrence.occurrence_date,
      status: offset <= link.window_after_min ? "on_time" : "late",
      opens_at: opensAt,
      on_time_until: onTimeUntil,
      ...detail,
    };
  }
  const exception = exceptionFor(clock.date, link);
  if (exception?.kind === "moved") {
    const target = exception.date ?? exception.occurrence_date;
    const moved = occurrencesOn(target, link).find((entry) => entry.occurrence_date === clock.date);
    if (moved) {
      return { state: "moved", occurrence_date: clock.date, to: nextFor(moved, link) };
    }
  }
  const next = nextMeetingAfter(clock.date, link);
  if (exception?.kind === "cancelled") {
    return { state: "cancelled", occurrence_date: clock.date, next };
  }
  return { state: "off", next };
}

/**
 * What a check-in at `now` is, or null when it is not one at all: before the window opens, and on
 * any day without a meeting, nothing is recorded -- a Thursday click on a Monday link is somebody
 * fetching the address, not somebody arriving.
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

/**
 * The meetings held from `from` to `to` inclusive (by the day they actually happened), oldest
 * first. Cancelled meetings are left out.
 */
export function occurrencesBetween(
  from: string,
  to: string,
  link: CheckinSchedule,
): CheckinOccurrence[] {
  const found: CheckinOccurrence[] = [];
  for (let day = epochDay(from); day <= epochDay(to); day++) {
    found.push(...occurrencesOn(dateFromEpochDay(day), link));
  }
  return found;
}

/** The meetings from `from` to `to`, named by the day each was scheduled for, oldest first. */
export function meetingDaysBetween(from: string, to: string, link: CheckinSchedule): string[] {
  return occurrencesBetween(from, to, link).map((entry) => entry.occurrence_date);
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
