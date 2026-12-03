// What the lab calendar's recurring meetings say about a check-in link.
//
// Pure: the events and the clock are passed in. A calendar series is read into segments ("this and
// following" splits one series into several), expanded over the next eight weeks, and turned into
// the link's own schedule, history and one-off changes. Anything the link cannot express exactly
// is refused with a reason an admin can act on; nothing here guesses.
import type {
  AdminBotMeetingCheckinException,
  AdminBotMeetingCheckinLink,
  AdminBotMeetingCheckinScheduleEra,
} from "../../contracts/meeting-checkins.js";
import { zoomRoomKey, zoomRoomsIn } from "./checkin-note.js";
import {
  addDays,
  clockLabel,
  isMeetingDay,
  linkWeekdays,
  scheduleFor,
  weekdayOf,
  zonedClock,
  zonedInstant,
} from "./checkin-window.js";

/** One raw calendar event: a recurring parent, or one changed or cancelled instance of it. */
export type CheckinCalendarEvent = {
  id: string;
  status?: string;
  summary?: string;
  description?: string;
  location?: string;
  /** Whether the calendar being read owns the event; only the owner's copy reaches the guests. */
  organized_here: boolean;
  visibility?: string;
  event_type?: string;
  recurrence?: string[];
  recurring_event_id?: string;
  original_start?: string;
  start?: string;
  timezone?: string;
  /** Video addresses attached through the calendar's conferencing, not typed into the text. */
  conference_urls: string[];
};

/** How far ahead a series is compared with its link: as far as the page looks for a next meeting. */
export const CHECKIN_CALENDAR_DAYS = 56;
/** The furthest one meeting may move and still be that week's meeting (as in setException). */
const MOVE_DAYS = 7;

export type CheckinCalendarSegment = {
  event: CheckinCalendarEvent;
  first_date: string;
  weekdays: number[];
  every_weeks: 1 | 2;
  time: string;
  timezone: string;
  until?: Date;
  count?: number;
  excluded: string[];
  zoom_join_url: string;
};

export type CheckinCalendarSeries = {
  /** The series' id without the suffixes Google adds when it splits one. */
  id: string;
  title: string;
  /** Live segments, earliest first: the one running now, and at most one that replaces it. */
  segments: CheckinCalendarSegment[];
  /** Changed and cancelled meetings of any segment. */
  instances: CheckinCalendarEvent[];
};

/** A series that looks like a Zoom meeting but cannot be followed, and why. */
export type CheckinCalendarProblem = { id: string; title: string; reason: string };

const DAYS = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];

/**
 * The id a recurring meeting keeps for life. An instance is `<id>_20261207T143000Z`, and a "this
 * and following" edit starts a new parent called `<id>_R20261207T143000`.
 */
export function checkinSeriesId(eventId: string): string {
  return eventId
    .trim()
    .replace(/_\d{8}(?:T\d{6}Z?)?$/u, "")
    .replace(/(?:_R\d{8}(?:T\d{6}Z?)?)+$/u, "");
}

/** `20261207T143000Z`, `20261207T093000` (in `timezone`) or `20261207` as an instant. */
function icalInstant(value: string, timezone: string): Date | undefined {
  const match = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/u.exec(value.trim());
  if (!match) {
    return undefined;
  }
  const [, year, month, day, hour, minute, second, utc] = match;
  if (Number.isNaN(Date.parse(`${year}-${month}-${day}`))) {
    return undefined;
  }
  if (utc) {
    return new Date(`${year}-${month}-${day}T${hour}:${minute}:${second}Z`);
  }
  // A bare date covers that whole day.
  const minutes = hour === undefined ? 24 * 60 - 1 : Number(hour) * 60 + Number(minute);
  return zonedInstant(`${year}-${month}-${day}`, minutes, timezone);
}

type Recurrence = Pick<
  CheckinCalendarSegment,
  "weekdays" | "every_weeks" | "until" | "count" | "excluded"
>;

function readRecurrence(
  lines: readonly string[],
  firstDate: string,
  timezone: string,
): Recurrence | string {
  const unsupported =
    "repeats in a way a check-in link cannot follow (only weekly or every 2 weeks)";
  let rule: Map<string, string> | undefined;
  const excluded: string[] = [];
  for (const line of lines) {
    const colon = line.indexOf(":");
    const [name = "", ...params] = line.slice(0, colon).toUpperCase().split(";");
    const value = line.slice(colon + 1);
    if (colon < 0) {
      return unsupported;
    }
    if (name === "RRULE" && !rule) {
      rule = new Map(
        value.split(";").map((part) => {
          const [key = "", text = ""] = part.split("=");
          return [key.trim().toUpperCase(), text.trim().toUpperCase()] as const;
        }),
      );
      continue;
    }
    if (name !== "EXDATE") {
      // A second rule, or RDATE: extra meetings the link has no way to know.
      return unsupported;
    }
    const zone = params.find((param) => param.startsWith("TZID="));
    const from = zone
      ? line
          .slice(0, colon)
          .split(/;TZID=/iu)[1]
          ?.split(";")[0]
      : undefined;
    // Imported events can name a zone only their own program knows ("Eastern Standard Time").
    if (from && !isTimeZone(from)) {
      return unsupported;
    }
    for (const entry of value.split(",")) {
      const instant = icalInstant(entry, from || timezone);
      if (!instant || Number.isNaN(instant.getTime())) {
        return unsupported;
      }
      excluded.push(zonedClock(instant, timezone).date);
    }
  }
  const known = new Set(["FREQ", "INTERVAL", "BYDAY", "WKST", "UNTIL", "COUNT"]);
  if (!rule || rule.get("FREQ") !== "WEEKLY" || [...rule.keys()].some((key) => !known.has(key))) {
    return unsupported;
  }
  const interval = Number(rule.get("INTERVAL") ?? 1);
  if (interval !== 1 && interval !== 2) {
    return unsupported;
  }
  const days = rule.get("BYDAY")?.split(",") ?? [DAYS[weekdayOf(firstDate)] ?? ""];
  const weekdays = [...new Set(days.map((day) => DAYS.indexOf(day)))].toSorted((a, b) => a - b);
  if (!weekdays.length || weekdays.includes(-1)) {
    return unsupported;
  }
  // The link counts weeks from Monday. A Sunday-first fortnight with a Sunday in it pairs that
  // Sunday with the other week, so the two would disagree about which weeks are on.
  if (
    interval === 2 &&
    weekdays.length > 1 &&
    weekdays.includes(0) &&
    (rule.get("WKST") ?? "MO") !== "MO"
  ) {
    return unsupported;
  }
  const rawUntil = rule.get("UNTIL");
  const until = rawUntil ? icalInstant(rawUntil, timezone) : undefined;
  const count = rule.has("COUNT") ? Number(rule.get("COUNT")) : undefined;
  if (
    (rawUntil && (!until || Number.isNaN(until.getTime()))) ||
    (count !== undefined && (!Number.isInteger(count) || count < 1))
  ) {
    return unsupported;
  }
  return {
    weekdays,
    every_weeks: interval,
    ...(until ? { until } : {}),
    ...(count !== undefined ? { count } : {}),
    excluded,
  };
}

function minutesOf(time: string): number {
  const [hour = 0, minute = 0] = time.split(":").map(Number);
  return hour * 60 + minute;
}

function era(segment: CheckinCalendarSegment): Omit<AdminBotMeetingCheckinScheduleEra, "until"> {
  return {
    weekday: segment.weekdays[0] ?? 1,
    weekdays: segment.weekdays,
    every_weeks: segment.every_weeks,
    ...(segment.every_weeks === 2 ? { anchor_date: segment.first_date } : {}),
    time: segment.time,
    timezone: segment.timezone,
  };
}

/** The days from `from` to `to` a segment has a slot on, removed and moved ones included. */
function slotDays(segment: CheckinCalendarSegment, from: string, to: string): string[] {
  const schedule = { ...era(segment), window_before_min: 0, window_after_min: 0 };
  const found: string[] = [];
  let seen = 0;
  // Only a COUNT needs the whole run from the first meeting; otherwise start where asked.
  let day = segment.count !== undefined || segment.first_date > from ? segment.first_date : from;
  for (; day <= to; day = addDays(day, 1)) {
    if (!isMeetingDay(day, weekdayOf(day), schedule)) {
      continue;
    }
    seen += 1;
    if (
      (segment.count !== undefined && seen > segment.count) ||
      (segment.until &&
        zonedInstant(day, minutesOf(segment.time), segment.timezone) > segment.until)
    ) {
      break;
    }
    if (day >= from) {
      found.push(day);
    }
  }
  return found;
}

/**
 * The recurring Zoom meetings among a calendar's events, and the ones that look like it but cannot
 * be followed. Left out without a word: events without a Zoom address, all-day ones, private ones,
 * and anything that is not a meeting (out of office, focus time). Those are nobody's check-in.
 */
export function checkinCalendarSeries(
  events: readonly CheckinCalendarEvent[],
  now: Date,
): { series: CheckinCalendarSeries[]; problems: CheckinCalendarProblem[] } {
  const groups = new Map<
    string,
    { parents: CheckinCalendarEvent[]; instances: CheckinCalendarEvent[] }
  >();
  for (const event of events) {
    const id = checkinSeriesId(event.recurring_event_id ?? event.id);
    const group = groups.get(id) ?? { parents: [], instances: [] };
    if (event.recurring_event_id) {
      group.instances.push(event);
    } else if (event.recurrence?.length && event.status !== "cancelled") {
      group.parents.push(event);
    }
    groups.set(id, group);
  }
  const series: CheckinCalendarSeries[] = [];
  const problems: CheckinCalendarProblem[] = [];
  for (const [id, { parents, instances }] of groups) {
    const meetings = parents.filter(
      (event) =>
        event.start?.includes("T") &&
        (event.event_type ?? "default") === "default" &&
        !["private", "confidential"].includes(event.visibility ?? "default") &&
        zoomRoomsIn(event).length,
    );
    if (!meetings.length) {
      continue;
    }
    // Only from what is followed: a split can make the later part private and give it a new name.
    const title = meetings.at(-1)?.summary?.replace(/\s+/gu, " ").trim() ?? "";
    const segments: CheckinCalendarSegment[] = [];
    let reason: string | undefined = title ? undefined : "has no title";
    // Somebody outside could otherwise invite the calendar to a meeting named like one of the lab's
    // and have its check-in link send everyone to their room.
    if (meetings.some((event) => !event.organized_here)) {
      reason ??= "is organized from another calendar";
    }
    for (const event of meetings) {
      const timezone = event.timezone ?? "";
      const start = new Date(event.start ?? "");
      if (!isTimeZone(timezone) || Number.isNaN(start.getTime())) {
        reason ??= "has no usable start time or time zone";
        continue;
      }
      const clock = zonedClock(start, timezone);
      const recurrence = readRecurrence(event.recurrence ?? [], clock.date, timezone);
      const rooms = zoomRoomsIn(event);
      if (typeof recurrence === "string") {
        reason ??= recurrence;
        continue;
      }
      const segment: CheckinCalendarSegment = {
        event,
        first_date: clock.date,
        time: clockLabel(clock.minutes),
        timezone,
        ...recurrence,
        zoom_join_url: rooms[0] ?? "",
      };
      const today = zonedClock(now, timezone).date;
      const ends = segment.until !== undefined || segment.count !== undefined;
      // A run that is over says nothing about the meetings to come, whatever it looked like.
      if (ends && !slotDays(segment, today, addDays(today, 3660)).length) {
        const late = instances.some(
          (instance) =>
            instance.recurring_event_id === event.id &&
            instance.status !== "cancelled" &&
            new Date(instance.start ?? "") > now,
        );
        if (!late) {
          continue;
        }
      }
      if (rooms.length > 1) {
        reason ??= "has more than one Zoom link, so the right one is unclear";
        continue;
      }
      segments.push(segment);
    }
    segments.sort((left, right) => left.first_date.localeCompare(right.first_date));
    if (segments.length > 2) {
      reason ??= "was split into more than two upcoming schedules";
    }
    if (new Set(segments.map((segment) => segment.timezone)).size > 1) {
      reason ??= "changes time zone part-way through";
    }
    if (reason) {
      problems.push({ id, title: title || "An untitled meeting", reason });
    } else if (segments.length) {
      series.push({ id, title, segments, instances });
    }
  }
  return { series, problems };
}

function isTimeZone(timezone: string): boolean {
  try {
    return Boolean(timezone) && Boolean(new Intl.DateTimeFormat("en-US", { timeZone: timezone }));
  } catch {
    return false;
  }
}

/** One meeting as the calendar has it: its slot, and where it really is (absent = cancelled). */
type Held = {
  slot: string;
  date?: string;
  time?: string;
  zoom_join_url?: string;
  /** The room of the series itself on that day. */
  series_zoom: string;
};

function heldMeetings(
  series: CheckinCalendarSeries,
  from: string,
  to: string,
): { held: Map<string, Held>; unclear: string[] } {
  const held = new Map<string, Held>();
  const unclear: string[] = [];
  for (const segment of series.segments) {
    for (const slot of slotDays(segment, from, to)) {
      held.set(slot, {
        slot,
        ...(segment.excluded.includes(slot) ? {} : { date: slot, time: segment.time }),
        series_zoom: segment.zoom_join_url,
      });
    }
  }
  for (const instance of series.instances) {
    const segment =
      series.segments.find((entry) => entry.event.id === instance.recurring_event_id) ??
      series.segments[0];
    const original = new Date(instance.original_start ?? "");
    if (!segment || Number.isNaN(original.getTime())) {
      continue;
    }
    const slot = zonedClock(original, segment.timezone).date;
    const entry = held.get(slot);
    if (!entry) {
      continue;
    }
    if (instance.status === "cancelled") {
      held.set(slot, { slot, series_zoom: entry.series_zoom });
      continue;
    }
    const start = new Date(instance.start ?? "");
    if (!instance.start?.includes("T") || Number.isNaN(start.getTime())) {
      unclear.push(slot);
      continue;
    }
    const clock = zonedClock(start, segment.timezone);
    const rooms = zoomRoomsIn(instance);
    const days = Math.abs(Date.parse(clock.date) - Date.parse(slot)) / 86_400_000;
    if (days > MOVE_DAYS || rooms.length > 1) {
      unclear.push(slot);
      continue;
    }
    const other = rooms[0] && zoomRoomKey(rooms[0]) !== zoomRoomKey(entry.series_zoom);
    held.set(slot, {
      slot,
      date: clock.date,
      time: clockLabel(clock.minutes),
      ...(other ? { zoom_join_url: rooms[0] } : {}),
      series_zoom: entry.series_zoom,
    });
  }
  return { held, unclear };
}

type Schedule = Omit<AdminBotMeetingCheckinScheduleEra, "until">;

function sameSchedule(left: Schedule, right: Schedule): boolean {
  if (
    linkWeekdays(left).join(",") !== linkWeekdays(right).join(",") ||
    (left.every_weeks ?? 1) !== (right.every_weeks ?? 1) ||
    left.time !== right.time ||
    left.timezone !== right.timezone
  ) {
    return false;
  }
  // Two anchors an even number of weeks apart describe the same fortnights.
  return (
    right.every_weeks !== 2 ||
    !right.anchor_date ||
    isMeetingDay(right.anchor_date, weekdayOf(right.anchor_date), {
      ...left,
      window_before_min: 0,
      window_after_min: 0,
    })
  );
}

/** The day of the last meeting of a series that ends, or undefined while it goes on. */
export function checkinLastDate(series: CheckinCalendarSeries, now: Date): string | undefined {
  const last = series.segments.at(-1);
  if (!last || (last.until === undefined && last.count === undefined)) {
    return undefined;
  }
  const today = zonedClock(now, last.timezone).date;
  // From its first day: the last meeting may have been moved past its own slot.
  return slotDays(last, last.first_date, addDays(today, 3660)).at(-1);
}

/** Whether a link made by hand is for the same slot as a calendar segment. */
export function checkinSameSchedule(link: Schedule, segment: CheckinCalendarSegment): boolean {
  return sameSchedule(link, era(segment));
}

export type CheckinCalendarFields = Pick<
  AdminBotMeetingCheckinLink,
  | "zoom_join_url"
  | "weekday"
  | "weekdays"
  | "every_weeks"
  | "anchor_date"
  | "time"
  | "timezone"
  | "exceptions"
  | "history"
>;

/**
 * The schedule, room, history and one-off changes `link` should have for `series`, as of `now`.
 *
 * Days before `cut` are settled: they keep the schedule and changes they had, so past attendance
 * never moves. From `cut` on the calendar decides, except where an admin set something for one
 * meeting. A day the pattern names but the calendar does not hold (not started yet, skipped,
 * ended, deleted) is a calendar cancellation, so nobody is expected or recorded then.
 *
 * Running it twice on the same calendar gives the same answer, which is what lets an hourly pass
 * write only when something changed.
 */
export function checkinLinkFromCalendar(params: {
  link?: AdminBotMeetingCheckinLink;
  series: CheckinCalendarSeries;
  now: Date;
  /** True once somebody has checked in today: today is then settled too. */
  todaySettled: boolean;
  actor: string;
}): { fields: CheckinCalendarFields; unclear: string[] } {
  const { link, series, now, actor } = params;
  const last = series.segments.at(-1) as CheckinCalendarSegment;
  const earlier = series.segments.length > 1 ? series.segments[0] : undefined;
  const today = zonedClock(now, last.timezone).date;
  const cut = params.todaySettled ? addDays(today, 1) : today;
  const horizon = addDays(today, CHECKIN_CALENDAR_DAYS);
  const { held, unclear } = heldMeetings(series, addDays(today, -MOVE_DAYS), horizon);

  let history: AdminBotMeetingCheckinScheduleEra[] = (link?.history ?? []).filter(
    (entry) => entry.until < cut,
  );
  const current = earlier && last.first_date > cut ? earlier : last;
  if (link) {
    const { weekday, weekdays, every_weeks, anchor_date, time, timezone } = scheduleFor(
      addDays(cut, -1),
      link,
    );
    const previous: Schedule = {
      weekday,
      weekdays: linkWeekdays({ weekday, weekdays }),
      every_weeks: every_weeks ?? 1,
      ...(anchor_date ? { anchor_date } : {}),
      time,
      timezone,
    };
    if (!sameSchedule(previous, era(current))) {
      history.push({ until: cut, ...previous });
    }
  }
  if (current !== last && !sameSchedule(era(current), era(last))) {
    history.push({ until: last.first_date, ...era(current) });
  }
  // A link whose pattern has not changed keeps its own anchor, so nothing is rewritten.
  const own = link && sameSchedule(link, era(last)) ? link : undefined;
  const anchor = last.every_weeks === 2 ? (own?.anchor_date ?? last.first_date) : undefined;
  history = history.toSorted((left, right) => left.until.localeCompare(right.until));
  const schedule = {
    ...era(last),
    ...(anchor ? { anchor_date: anchor } : {}),
    window_before_min: 0,
    window_after_min: 0,
    history,
  };

  const stamp = now.toISOString();
  const kept = (link?.exceptions ?? []).filter(
    (entry) =>
      entry.source === "admin" ||
      // Settled: both its slot and the day it happened are over.
      (entry.occurrence_date < cut && (entry.date ?? entry.occurrence_date) < cut) ||
      // Not clear from the calendar: leave what is there and let the flag say so.
      unclear.includes(entry.occurrence_date),
  );
  const taken = new Set([...kept.map((entry) => entry.occurrence_date), ...unclear]);
  const declared: AdminBotMeetingCheckinException[] = [];
  for (let slot = addDays(today, -MOVE_DAYS); slot <= horizon; slot = addDays(slot, 1)) {
    if (taken.has(slot) || !isMeetingDay(slot, weekdayOf(slot), schedule)) {
      continue;
    }
    const meeting = held.get(slot);
    if (slot < cut && !(meeting?.date && meeting.date >= cut)) {
      continue;
    }
    const base = { occurrence_date: slot, source: "calendar" as const };
    let wanted: Omit<AdminBotMeetingCheckinException, "created_by" | "created_at"> | undefined;
    if (!meeting?.date) {
      wanted = { ...base, kind: "cancelled" };
    } else if (
      meeting.date !== slot ||
      meeting.time !== scheduleFor(slot, schedule).time ||
      meeting.zoom_join_url
    ) {
      wanted = {
        ...base,
        kind: "moved",
        date: meeting.date,
        time: meeting.time,
        ...(meeting.zoom_join_url ? { zoom_join_url: meeting.zoom_join_url } : {}),
      };
    }
    if (wanted) {
      const before = link?.exceptions?.find((entry) => entry.occurrence_date === slot);
      const same =
        before?.kind === wanted.kind &&
        before.date === wanted.date &&
        before.time === wanted.time &&
        before.zoom_join_url === wanted.zoom_join_url;
      declared.push(same ? before : { ...wanted, created_by: actor, created_at: stamp });
    }
  }
  const exceptions = [...kept, ...declared].toSorted((left, right) =>
    left.occurrence_date.localeCompare(right.occurrence_date),
  );
  // The room people are sent to is the one for the next meeting, today's included even once it has
  // started: a series that changes rooms from next week on must not send today's latecomers there.
  const next = [...held.values()]
    .filter((meeting) => meeting.date && meeting.date >= today)
    .toSorted((left, right) => (left.date ?? "").localeCompare(right.date ?? ""))[0];
  return {
    fields: {
      zoom_join_url: next?.series_zoom ?? last.zoom_join_url,
      ...era(last),
      ...(anchor ? { anchor_date: anchor } : {}),
      ...(exceptions.length ? { exceptions } : {}),
      ...(history.length ? { history } : {}),
    },
    unclear,
  };
}

/** The series' calendar entries people still open: live parents, and changed meetings to come. */
export function checkinCalendarInvites(
  series: CheckinCalendarSeries,
  now: Date,
): { event: CheckinCalendarEvent; zoom_join_url: string }[] {
  const instances = series.instances
    .filter(
      (event) =>
        event.status !== "cancelled" && new Date(event.start ?? "").getTime() > now.getTime(),
    )
    .flatMap((event) => {
      const rooms = zoomRoomsIn(event);
      // Without a room of its own there is no fallback to write beside the link.
      return rooms.length === 1 && rooms[0] ? [{ event, zoom_join_url: rooms[0] }] : [];
    });
  return [
    ...series.segments.map(({ event, zoom_join_url }) => ({ event, zoom_join_url })),
    ...instances,
  ];
}
