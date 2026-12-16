import { randomBytes, randomUUID } from "node:crypto";
import {
  adminBotHasPortalAccess,
  adminBotIsAlumniMember,
  adminBotIsFullMemberType,
  type AdminBotAuditEvent,
  type AdminBotLabMember,
  type AdminBotMeetingRecord,
} from "../contracts/actions.js";
import {
  adminBotDefaultGroupMeeting,
  resolveGroupMeetingTopic,
} from "../contracts/group-meeting.js";
import {
  ADMINBOT_CHECKIN_DAILY_CAP,
  ADMINBOT_CHECKIN_NAME_MAX,
  ADMINBOT_CHECKIN_WINDOW_AFTER_MIN,
  ADMINBOT_CHECKIN_WINDOW_BEFORE_MIN,
  type AdminBotMeetingCheckin,
  type AdminBotMeetingCheckinAttendance,
  type AdminBotMeetingCheckinException,
  type AdminBotMeetingCheckinLink,
  type AdminBotMeetingCheckinLocation,
  type AdminBotMeetingCheckinMemberSummary,
  type AdminBotMeetingCheckinSetupRow,
  type AdminBotMeetingCheckinStatus,
  type AdminBotMeetingCheckinVia,
  type AdminBotMeetingCheckinWindow,
} from "../contracts/meeting-checkins.js";
import type { AdminBotCalendarEvent } from "../workflows/calendar/events.js";
import { matchMember, normalizeName } from "../workflows/meetings/attendance.js";
import { zoomRoomKey, zoomUrl } from "../workflows/meetings/checkin-note.js";
import {
  addDays,
  checkinNameSuggestions,
  clockLabel,
  checkinWindow,
  exceptionFor,
  foldCheckins,
  inferCheckinSchedule,
  isMeetingDay,
  linkWeekdays,
  meetingDaysBetween,
  occurrencesBetween,
  occurrencesOn,
  scheduleFor,
  weekdayOf,
  zonedClock,
  zonedInstant,
  startMinutes,
} from "../workflows/meetings/checkin-window.js";
import { meetingSeriesKey, summarizeMeetingSeries } from "../workflows/meetings/records.js";
import type { AdminBotServiceResponse, AdminBotServiceStore } from "./service.js";

// The meeting check-in link's server half (contracts/meeting-checkins.ts).
//
// Two audiences. The public one -- anybody holding the link -- can check in and ask for name
// suggestions, and learns the Zoom address only by checking in. The admin one creates the link,
// reads who checked in, and says who an unmatched name was. The routes decide which caller is
// which; nothing here reads a session.

const TOKEN_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
const TOKEN_PATTERN = /^[A-Za-z0-9]{6,16}$/u;
const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/u;
// Saving it here would only be undone by the next hourly check.
const CALENDAR_DECIDES =
  "This meeting follows the lab calendar. Change its day, time or Zoom link there and AdminBot picks it up.";
const WINDOW_MAX_MIN = 120;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/u;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;
const ATTENDANCE_WEEKS_MAX = 26;
const RECENT_DOTS = 10;

function fail<T>(status: number, message: string): AdminBotServiceResponse<T> {
  return { ok: false, status, error: { message } };
}

function ok<T>(payload: T): AdminBotServiceResponse<T> {
  return { ok: true, status: 200, payload };
}

/** Ten characters from an alphabet without look-alikes: short enough to read aloud. */
export function newCheckinToken(): string {
  const bytes = randomBytes(10);
  return [...bytes].map((byte) => TOKEN_ALPHABET[byte % TOKEN_ALPHABET.length]).join("");
}

/** A form field that should be text; anything else reads as empty and fails validation. */
function textField(raw: unknown): string {
  return typeof raw === "string" ? raw.trim() : "";
}

function isTimeZone(timezone: string): boolean {
  try {
    return Boolean(new Intl.DateTimeFormat("en-US", { timeZone: timezone }).resolvedOptions());
  } catch {
    return false;
  }
}

function cleanName(raw: unknown): string {
  return typeof raw === "string" ? raw.replace(/\s+/gu, " ").trim() : "";
}

/** "YYYY-MM-DD" moved by whole days, on the calendar rather than the clock. */
function shiftDate(date: string, days: number): string {
  const [year = 0, month = 1, day = 1] = date.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

export type AdminBotMeetingCheckinLinkInput = {
  topic?: unknown;
  zoom_join_url?: unknown;
  weekday?: unknown;
  /** Several weekdays, 0 Sunday .. 6 Saturday; wins over `weekday`. */
  weekdays?: unknown;
  every_weeks?: unknown;
  anchor_date?: unknown;
  time?: unknown;
  timezone?: unknown;
  window_before_min?: unknown;
  window_after_min?: unknown;
  /**
   * "YYYY-MM-DD": when the weekday, cadence, time or zone changes, the day the new schedule
   * starts. Days before it keep the old one, so past meetings and their attendance stay where they
   * were. Defaults to today.
   */
  effective_from?: unknown;
};

/** An admin moving or cancelling one meeting. */
export type AdminBotMeetingCheckinExceptionInput = {
  topic?: unknown;
  /** The day the meeting was scheduled for. */
  occurrence_date?: unknown;
  kind?: unknown;
  /** For a move: the new day; defaults to the scheduled one (a time change only). */
  date?: unknown;
  /** For a move: the new start; defaults to the scheduled one (a day change only). */
  time?: unknown;
  /** For a move: another Zoom room for that one meeting. */
  zoom_join_url?: unknown;
};

/** One upcoming meeting of a series as it stands: as scheduled, moved, or cancelled. */
export type AdminBotMeetingCheckinUpcoming = {
  occurrence_date: string;
  /** The day it happens on (the scheduled day unless moved). */
  date: string;
  weekday: number;
  time: string;
  /** ISO instant of the start. */
  starts_at: string;
  state: "scheduled" | "moved" | "cancelled";
  zoom_join_url?: string;
  source?: AdminBotMeetingCheckinException["source"];
};

export type AdminBotMeetingCheckinOverview = {
  link: AdminBotMeetingCheckinLink | null;
  /** The day shown: the requested one, else the series' most recent meeting up to today. */
  occurrence_date: string | null;
  /** The shown day's move or cancellation, if it had one. */
  exception?: AdminBotMeetingCheckinException;
  checkins: AdminBotMeetingCheckin[];
  /** The day's check-ins no member was matched to, for an admin to map. */
  unmatched: AdminBotMeetingCheckin[];
  /** The next scheduled meetings from today, with any moves and cancellations. */
  upcoming: AdminBotMeetingCheckinUpcoming[];
};

const UPCOMING_COUNT = 6;

/** How far ahead a calendar sync looks, and how far back it checks recordings. */
const SYNC_DAYS = 28;

const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTH_NAMES = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

/** "2026-12-29" as "Tue 29 Dec", the way the admin page names days in its calendar notes. */
function syncDay(date: string): string {
  const day = new Date(`${date}T12:00:00.000Z`);
  return `${DAY_NAMES[day.getUTCDay()]} ${day.getUTCDate()} ${MONTH_NAMES[day.getUTCMonth()]}`;
}

/** Something the calendar or the recordings say that a sync would not act on by itself. */
export type AdminBotMeetingCheckinSyncFlag = {
  link_id: string;
  topic: string;
  kind: "unscheduled_event" | "missing_event" | "schedule_mismatch" | "unscheduled_recording";
  /** The scheduled meeting it is about, when there is one. */
  occurrence_date?: string;
  /** The day and start the calendar or recording shows. */
  date: string;
  time?: string;
  source: "calendar" | "recording";
  message: string;
};

export type AdminBotMeetingCheckinSyncResult = {
  /** Moves applied (or undone) from the calendar: one per meeting. */
  applied: Array<{
    link_id: string;
    topic: string;
    occurrence_date: string;
    action: "moved" | "restored";
    date: string;
    time: string;
  }>;
  flags: AdminBotMeetingCheckinSyncFlag[];
  /** Whether the lab calendar could be read; recordings are checked either way. */
  calendar?: "read" | "unavailable";
};

/**
 * What a check-in answers. `recorded` is false outside the meeting's window ("closed") or past the
 * day's cap ("full"). Otherwise it says how the check-in counted and whether it matched a lab
 * member. A repeat carries the first check-in's time and status only for the signed-in member
 * whose it is; anybody else typing that name learns just that it is already in.
 */
export type MeetingCheckinResult =
  | { zoom_join_url: string; recorded: false; reason: "closed" | "full" }
  | {
      zoom_join_url: string;
      recorded: true;
      duplicate: false;
      matched: boolean;
      /** What was typed, or the signed-in member's name. */
      display_name: string;
      status: AdminBotMeetingCheckinStatus;
      checked_in_at: string;
      via: AdminBotMeetingCheckinVia;
    }
  | {
      zoom_join_url: string;
      recorded: true;
      duplicate: true;
      matched: boolean;
      display_name: string;
      status?: AdminBotMeetingCheckinStatus;
      checked_in_at?: string;
      via: AdminBotMeetingCheckinVia;
    };

/** Who is checking in: a signed-in member, or what they typed (a name or an email). */
export type MeetingCheckinIdentity =
  | { member: AdminBotLabMember; location?: AdminBotMeetingCheckinLocation }
  | { typed: unknown; email?: unknown; location?: AdminBotMeetingCheckinLocation };

export type MeetingCheckinCreateAll = {
  created: AdminBotMeetingCheckinLink[];
  skipped: { topic: string; reason: string }[];
};

export class MeetingCheckinService {
  constructor(
    private store: AdminBotServiceStore,
    private audit: (event: Omit<AdminBotAuditEvent, "id" | "timestamp">) => void,
    private now: () => Date = () => new Date(),
    /** The Meetings tab's duration floor, so the set-up list matches its series list. */
    private minimumMinutes: () => number = () => 0,
  ) {}

  /** The link behind a public token. Anything not shaped like a token is simply not found. */
  linkForToken(token: string): AdminBotMeetingCheckinLink | undefined {
    return TOKEN_PATTERN.test(token) ? this.store.getMeetingCheckinLink(token) : undefined;
  }

  /** The service clock, for the page's "opens in" countdown. */
  clock(): Date {
    return this.now();
  }

  /** Where the link stands now: open (on time or late), early, or not a meeting day. */
  windowNow(link: AdminBotMeetingCheckinLink): AdminBotMeetingCheckinWindow {
    return checkinWindow(this.now(), link);
  }

  /**
   * Somebody checking in. Always hands back the Zoom address for a known link -- the point of the
   * page is to get people into the meeting -- and says whether a check-in was recorded: before the
   * window opens, on a day that is not a meeting day, or past the day's cap, nothing is.
   *
   * A typed identity proves nothing, so the answer repeats what was typed and never what the lab
   * knows: no roster name for an email, and no time or status of an earlier check-in. Only the
   * signed-in member gets those about themselves.
   *
   * A signed-in member is identified by their AdminBot session (resolved by the route). A typed
   * name or email is recorded as typed, and only then matched to the roster (matchTypedCheckin):
   * nothing a typed check-in answers (status, body, or whether the window is checked first)
   * depends on the roster, so a forwarded link cannot be used to ask whether a name or address
   * belongs to a member.
   *
   * Only typed rows count toward the day's cap, so visitors cannot fill the list and keep signed-in
   * members from being recorded.
   */
  checkIn(
    token: string,
    identity: MeetingCheckinIdentity,
  ): AdminBotServiceResponse<MeetingCheckinResult> {
    const link = this.linkForToken(token);
    if (!link) {
      return fail(404, "This check-in link does not exist.");
    }
    const now = this.now();
    const window = checkinWindow(now, link);
    if (window.state !== "open") {
      return ok({ zoom_join_url: zoomForWindow(window, link), recorded: false, reason: "closed" });
    }
    let member: AdminBotLabMember | undefined;
    let typed: string;
    let email: string | undefined;
    let via: AdminBotMeetingCheckinVia;
    if ("member" in identity) {
      member = identity.member;
      typed = member.name;
      via = "account";
    } else {
      typed = cleanName(identity.typed);
      if (!typed || !normalizeName(typed)) {
        return fail(400, "Enter your name or email to check in.");
      }
      if (typed.length > ADMINBOT_CHECKIN_NAME_MAX) {
        return fail(400, `Keep it under ${ADMINBOT_CHECKIN_NAME_MAX} characters.`);
      }
      if (typed.includes("@")) {
        if (!EMAIL_PATTERN.test(typed)) {
          return fail(400, "That email does not look complete.");
        }
        typed = typed.toLowerCase();
        via = "email";
      } else {
        via = "name";
      }
      if (typeof identity.email === "string" && identity.email.trim()) {
        email = identity.email.trim().toLowerCase();
        if (email.length > ADMINBOT_CHECKIN_NAME_MAX || !EMAIL_PATTERN.test(email)) {
          return fail(400, "That email does not look complete.");
        }
      }
    }
    // A meeting moved to another Zoom room for that one day forwards there.
    const zoomJoinUrl = window.zoom_join_url ?? link.zoom_join_url;
    const day = this.store.listMeetingCheckins(link.id, window.occurrence_date);
    const key = normalizeName(typed);
    const earlier = day.find((row) =>
      member
        ? row.member_id === member.id
        : isTypedCheckin(row) &&
          (email ? row.email === email : normalizeName(row.display_name) === key),
    );
    if (!member && !earlier && day.filter(isTypedCheckin).length >= ADMINBOT_CHECKIN_DAILY_CAP) {
      return ok({ zoom_join_url: zoomJoinUrl, recorded: false, reason: "full" });
    }
    const personKey =
      member?.id ?? (email ? `email:${email}` : `${via === "email" ? "email" : "name"}:${key}`);
    const checkin: AdminBotMeetingCheckin = {
      id: `chk_${randomUUID()}`,
      link_id: link.id,
      occurrence_date: window.occurrence_date,
      display_name: typed,
      ...(email ? { email } : {}),
      ...(member ? { member_id: member.id } : {}),
      status: window.status,
      checked_in_at: now.toISOString(),
      via,
      ...(identity.location ? { location: identity.location } : {}),
    };
    // The first check-in of the day counts, whether it was made signed in or typed and matched.
    if (!earlier && this.store.insertMeetingCheckin(checkin, personKey)) {
      if (!member) {
        this.matchTypedCheckin(checkin, day);
      }
      this.foldIntoDay(link, window.occurrence_date);
      return ok({
        zoom_join_url: zoomJoinUrl,
        recorded: true,
        duplicate: false,
        matched: Boolean(member),
        display_name: typed,
        status: checkin.status,
        checked_in_at: checkin.checked_in_at,
        via,
      });
    }
    // Already checked in today; the first check-in is the one that counts.
    return ok({
      zoom_join_url: zoomJoinUrl,
      recorded: true,
      duplicate: true,
      matched: Boolean(member),
      display_name: typed,
      ...(via === "account" && earlier
        ? { status: earlier.status, checked_in_at: earlier.checked_in_at }
        : {}),
      via,
    });
  }

  /**
   * Credit a typed check-in to the one current lab member it names: the email or calendar address
   * on their record, or their full name (matchMember: punctuation, case and accents ignored, and
   * two members with one name match neither). Anything else stays unmatched for an admin.
   *
   * Runs after the row is written and changes nothing the visitor is told. A typed name is not
   * proof, so the row keeps its `via` and the audit log says it was matched automatically; an
   * admin can map it to someone else or delete it. A member already counted that day is not
   * counted twice.
   */
  private matchTypedCheckin(checkin: AdminBotMeetingCheckin, day: AdminBotMeetingCheckin[]): void {
    const typed =
      checkin.via === "email"
        ? { name: "", email: checkin.display_name }
        : { name: checkin.display_name };
    const members = this.store
      .listLabMembers()
      .filter((member) => member.status !== "external" && !adminBotIsAlumniMember(member));
    const member = matchMember(typed, members);
    if (!member || day.some((row) => row.member_id === member.id)) {
      return;
    }
    this.store.mapMeetingCheckin(checkin.id, member.id);
    this.audit({
      type: "meeting_checkin.auto_matched",
      actor: "adminbot",
      details: { checkin_id: checkin.id, member_id: member.id, link_id: checkin.link_id },
    });
  }

  /** Names expected at this meeting, exposed only while check-in is open. */
  nameSuggestions(token: string, query: string): AdminBotServiceResponse<{ names: string[] }> {
    const link = this.linkForToken(token);
    if (!link) {
      return fail(404, "This check-in link does not exist.");
    }
    if (this.windowNow(link).state !== "open") {
      return ok({ names: [] });
    }
    return ok({ names: checkinNameSuggestions(query, this.expectedMembers(link)) });
  }

  /** Only current full members and portal accounts already checked in to this series appear. */
  private expectedMembers(link: AdminBotMeetingCheckinLink): AdminBotLabMember[] {
    const since = shiftDate(zonedClock(this.now(), link.timezone).date, -7 * ATTENDANCE_WEEKS_MAX);
    const came = new Set(
      this.store.listMeetingCheckinsSince(link.id, since).map((row) => row.member_id),
    );
    return this.store
      .listLabMembers()
      .filter(
        (member) =>
          member.status !== "external" &&
          !adminBotIsAlumniMember(member) &&
          (adminBotIsFullMemberType(member.member_type) ||
            (came.has(member.id) && mayBeSuggestedAfterComing(member))),
      );
  }

  /** Admin: a series' link and one day's check-ins. */
  overview(
    seriesTopic: string,
    date?: string,
  ): AdminBotServiceResponse<AdminBotMeetingCheckinOverview> {
    const seriesKey = meetingSeriesKey(seriesTopic);
    if (!seriesKey) {
      return fail(400, "Name the meeting series.");
    }
    if (date !== undefined && !DATE_PATTERN.test(date)) {
      return fail(400, "Give the day as YYYY-MM-DD.");
    }
    const link = this.store.getMeetingCheckinLinkBySeries(seriesKey);
    if (!link) {
      return ok({ link: null, occurrence_date: null, checkins: [], unmatched: [], upcoming: [] });
    }
    const today = zonedClock(this.now(), link.timezone);
    // The latest meeting held up to today (by the day it actually happened), off weeks of an
    // every-other-week series and cancelled weeks skipped; named by the day it was scheduled for.
    const day =
      date ??
      occurrencesBetween(shiftDate(today.date, -56), today.date, link).at(-1)?.occurrence_date ??
      today.date;
    const checkins = this.store.listMeetingCheckins(link.id, day);
    const exception = exceptionFor(day, link);
    return ok({
      link,
      occurrence_date: day,
      ...(exception ? { exception } : {}),
      checkins,
      unmatched: checkins.filter((checkin) => !checkin.member_id),
      upcoming: upcomingMeetings(link, today.date),
    });
  }

  /**
   * Admin: move one meeting to another day or time (or another Zoom room), or cancel it. The
   * meeting keeps its scheduled day as its name, so the link records check-ins at the new day and
   * time against it, and records nothing at the old slot. Setting it again replaces it.
   */
  setException(
    input: AdminBotMeetingCheckinExceptionInput,
    actor: string,
    source: AdminBotMeetingCheckinException["source"] = "admin",
  ): AdminBotServiceResponse<AdminBotMeetingCheckinOverview> {
    const link = this.store.getMeetingCheckinLinkBySeries(meetingSeriesKey(cleanName(input.topic)));
    if (!link) {
      return fail(404, "This series has no check-in link yet.");
    }
    const occurrenceDate = textField(input.occurrence_date);
    if (!DATE_PATTERN.test(occurrenceDate)) {
      return fail(400, "Give the meeting's scheduled day as YYYY-MM-DD.");
    }
    if (!isMeetingDay(occurrenceDate, weekdayOf(occurrenceDate), link)) {
      return fail(400, `${link.topic} is not scheduled on ${occurrenceDate}.`);
    }
    const kind = textField(input.kind);
    if (kind !== "moved" && kind !== "cancelled") {
      return fail(400, "Say whether the meeting moved or is cancelled.");
    }
    const exception: AdminBotMeetingCheckinException = {
      occurrence_date: occurrenceDate,
      kind,
      source,
      created_by: actor,
      created_at: this.now().toISOString(),
    };
    if (kind === "moved") {
      const date = textField(input.date) || occurrenceDate;
      if (!DATE_PATTERN.test(date) || Number.isNaN(Date.parse(date))) {
        return fail(400, "Give the new day as YYYY-MM-DD.");
      }
      // A week either way: a move further than that is a different meeting, not this one.
      if (Math.abs(Date.parse(date) - Date.parse(occurrenceDate)) > 7 * 86_400_000) {
        return fail(400, "Move a meeting by at most a week; cancel it instead.");
      }
      const time = textField(input.time) || scheduleFor(occurrenceDate, link).time;
      if (!TIME_PATTERN.test(time)) {
        return fail(400, "The new start time must be HH:MM, 24-hour.");
      }
      const rawZoom = textField(input.zoom_join_url);
      if (rawZoom) {
        const zoom = zoomUrl(rawZoom);
        if (!zoom) {
          return fail(400, "The join link must be an https Zoom address.");
        }
        exception.zoom_join_url = zoom;
      }
      if (date === occurrenceDate && time === scheduleFor(occurrenceDate, link).time && !rawZoom) {
        return this.clearException(link.topic, occurrenceDate, actor);
      }
      exception.date = date;
      exception.time = time;
    }
    this.store.saveMeetingCheckinLink({
      ...link,
      exceptions: [
        ...(link.exceptions ?? []).filter((entry) => entry.occurrence_date !== occurrenceDate),
        exception,
      ].toSorted((left, right) => left.occurrence_date.localeCompare(right.occurrence_date)),
      updated_at: exception.created_at,
    });
    this.audit({
      type: "meeting_checkin.exception_set",
      actor,
      details: { link_id: link.id, occurrence_date: occurrenceDate, kind, source },
    });
    return this.overview(link.topic, occurrenceDate);
  }

  /** Admin: put one meeting back to its schedule. */
  clearException(
    topic: unknown,
    rawDate: unknown,
    actor: string,
  ): AdminBotServiceResponse<AdminBotMeetingCheckinOverview> {
    const link = this.store.getMeetingCheckinLinkBySeries(meetingSeriesKey(cleanName(topic)));
    if (!link) {
      return fail(404, "This series has no check-in link yet.");
    }
    const occurrenceDate = textField(rawDate);
    if (!DATE_PATTERN.test(occurrenceDate)) {
      return fail(400, "Give the meeting's scheduled day as YYYY-MM-DD.");
    }
    const kept = (link.exceptions ?? []).filter(
      (entry) => entry.occurrence_date !== occurrenceDate,
    );
    if (kept.length !== (link.exceptions ?? []).length) {
      const { exceptions: _dropped, ...rest } = link;
      this.store.saveMeetingCheckinLink({
        ...rest,
        ...(kept.length ? { exceptions: kept } : {}),
        updated_at: this.now().toISOString(),
      });
      this.audit({
        type: "meeting_checkin.exception_cleared",
        actor,
        details: { link_id: link.id, occurrence_date: occurrenceDate },
      });
    }
    return this.overview(link.topic, occurrenceDate);
  }

  /**
   * Admin: create a series' link, or change the one it has. The token survives an edit, so a link
   * already pasted into an invite keeps working.
   */
  saveLink(
    input: AdminBotMeetingCheckinLinkInput,
    actor: string,
  ): AdminBotServiceResponse<AdminBotMeetingCheckinLink> {
    const topic = cleanName(input.topic);
    const seriesKey = meetingSeriesKey(topic);
    if (!seriesKey) {
      return fail(400, "Name the meeting series.");
    }
    const rawZoom = textField(input.zoom_join_url);
    const zoom = zoomUrl(rawZoom);
    if (!zoom) {
      return fail(
        400,
        URL.canParse(rawZoom)
          ? "The join link must be an https Zoom address."
          : "Paste the meeting's Zoom join link.",
      );
    }
    const existing = this.store.getMeetingCheckinLinkBySeries(seriesKey);
    const base = existing ?? adminBotDefaultGroupMeeting;
    const rawDays =
      input.weekdays !== undefined
        ? input.weekdays
        : input.weekday !== undefined
          ? [input.weekday]
          : existing
            ? existing.weekdays
            : [base.weekday];
    const weekdays = Array.isArray(rawDays) ? [...new Set(rawDays.map(Number))] : [];
    if (!weekdays.length || weekdays.some((day) => !Number.isInteger(day) || day < 0 || day > 6)) {
      return fail(400, "Pick at least one weekday, 0 (Sunday) to 6 (Saturday).");
    }
    weekdays.sort((left, right) => left - right);
    const everyWeeks = Number(input.every_weeks ?? existing?.every_weeks ?? 1);
    if (everyWeeks !== 1 && everyWeeks !== 2) {
      return fail(400, "A series meets every week or every 2 weeks.");
    }
    const time = input.time === undefined ? base.time : textField(input.time);
    if (!TIME_PATTERN.test(time)) {
      return fail(400, "The start time must be HH:MM, 24-hour.");
    }
    const timezone = input.timezone === undefined ? base.timezone : textField(input.timezone);
    if (!isTimeZone(timezone)) {
      return fail(400, `Unknown time zone ${timezone}.`);
    }
    const windowMinutes = (value: unknown, fallback: number): number | undefined => {
      const minutes = value === undefined ? fallback : Number(value);
      return Number.isInteger(minutes) && minutes >= 0 && minutes <= WINDOW_MAX_MIN
        ? minutes
        : undefined;
    };
    const before = windowMinutes(
      input.window_before_min,
      existing?.window_before_min ?? ADMINBOT_CHECKIN_WINDOW_BEFORE_MIN,
    );
    const after = windowMinutes(
      input.window_after_min,
      existing?.window_after_min ?? ADMINBOT_CHECKIN_WINDOW_AFTER_MIN,
    );
    if (before === undefined || after === undefined) {
      return fail(400, `The check-in window must be 0 to ${WINDOW_MAX_MIN} minutes.`);
    }
    let anchorDate: string | undefined;
    if (everyWeeks === 2) {
      anchorDate =
        input.anchor_date === undefined
          ? (existing?.anchor_date ?? zonedClock(this.now(), timezone).date)
          : textField(input.anchor_date);
      if (!DATE_PATTERN.test(anchorDate) || Number.isNaN(Date.parse(anchorDate))) {
        return fail(400, "For every 2 weeks, give the date of one meeting as YYYY-MM-DD.");
      }
    }
    const followsCalendar = existing?.calendar?.following === true;
    if (followsCalendar && zoomRoomKey(zoom) !== zoomRoomKey(existing.zoom_join_url)) {
      return fail(409, CALENDAR_DECIDES);
    }
    const stamp = this.now().toISOString();
    // A permanent change: the schedule up to `effective_from` is kept, so meetings before it (and
    // the check-ins recorded against them) keep the weekday and time they had.
    let history = existing?.history;
    let calendar = existing?.calendar;
    if (
      existing &&
      scheduleChanged(existing, { weekdays, everyWeeks, anchorDate, time, timezone })
    ) {
      if (followsCalendar) {
        return fail(409, CALENDAR_DECIDES);
      }
      if (calendar) {
        // The end date belonged to the calendar's schedule, which this one replaces.
        const { last_date: _ended, ...rest } = calendar;
        calendar = rest;
      }
      const today = zonedClock(this.now(), timezone).date;
      const from = input.effective_from === undefined ? today : textField(input.effective_from);
      if (!DATE_PATTERN.test(from) || Number.isNaN(Date.parse(from))) {
        return fail(400, "Give the day the new schedule starts as YYYY-MM-DD.");
      }
      const latest = existing.history?.at(-1)?.until;
      if (latest && from <= latest) {
        return fail(400, `The schedule already changed on ${latest}; pick a later day.`);
      }
      history = [
        ...(existing.history ?? []),
        {
          until: from,
          weekday: existing.weekday,
          weekdays: linkWeekdays(existing),
          every_weeks: existing.every_weeks,
          ...(existing.anchor_date ? { anchor_date: existing.anchor_date } : {}),
          time: existing.time,
          timezone: existing.timezone,
        },
      ];
    }
    const link: AdminBotMeetingCheckinLink = {
      id: existing?.id ?? newCheckinToken(),
      series_key: seriesKey,
      topic,
      zoom_join_url: followsCalendar ? existing.zoom_join_url : zoom,
      weekday: weekdays[0],
      weekdays,
      every_weeks: everyWeeks,
      ...(anchorDate ? { anchor_date: anchorDate } : {}),
      time,
      timezone,
      window_before_min: before,
      window_after_min: after,
      created_by: existing?.created_by ?? actor,
      created_at: existing?.created_at ?? stamp,
      updated_at: stamp,
      ...(existing?.exceptions?.length ? { exceptions: existing.exceptions } : {}),
      ...(history?.length ? { history } : {}),
      ...(calendar ? { calendar } : {}),
    };
    this.store.saveMeetingCheckinLink(link);
    this.audit({
      type: "meeting_checkin.link_saved",
      actor,
      details: { link_id: link.id, series_key: seriesKey, created: !existing },
    });
    return ok(link);
  }

  /**
   * Admin: every recorded series with its link, or a draft of one. The group meeting's draft is
   * the lab's group meeting schedule; any other series' is read off its recordings. A Zoom address
   * is only drafted when the recordings carry a meeting id, and is flagged for checking.
   */
  setup(): AdminBotServiceResponse<{ series: AdminBotMeetingCheckinSetupRow[] }> {
    const heads = this.store.listMeetingHeads();
    const groupKey = meetingSeriesKey(resolveGroupMeetingTopic());
    const series = summarizeMeetingSeries(heads, this.minimumMinutes(), resolveGroupMeetingTopic());
    const recorded = new Set(series.map((row) => row.key));
    // A meeting on the calendar has its link before it is ever recorded.
    const unrecorded = this.store
      .listMeetingCheckinLinks()
      .filter((link) => !recorded.has(link.series_key))
      .map((link) => ({
        series_key: link.series_key,
        topic: link.topic,
        count: 0,
        link,
        draft: {
          weekdays: linkWeekdays(link),
          time: link.time,
          timezone: link.timezone,
          every_weeks: link.every_weeks,
          ...(link.anchor_date ? { anchor_date: link.anchor_date } : {}),
          zoom_join_url: link.zoom_join_url,
          zoom_from_recording: false,
          from_group_meeting: link.series_key === groupKey,
        },
      }));
    return ok({
      series: [
        ...series.map((row) => {
          const link = this.store.getMeetingCheckinLinkBySeries(row.key) ?? null;
          const timezone = adminBotDefaultGroupMeeting.timezone;
          const inferred = inferCheckinSchedule(
            heads.filter((head) => meetingSeriesKey(head.topic) === row.key),
            timezone,
          );
          const isGroup = row.key === groupKey;
          const zoom = inferred?.zoom_meeting_id
            ? `https://zoom.us/j/${inferred.zoom_meeting_id}`
            : undefined;
          return {
            series_key: row.key,
            topic: row.topic,
            count: row.count,
            link,
            draft: {
              weekdays: isGroup
                ? [adminBotDefaultGroupMeeting.weekday]
                : (inferred?.weekdays ?? [adminBotDefaultGroupMeeting.weekday]),
              time: isGroup
                ? adminBotDefaultGroupMeeting.time
                : (inferred?.time ?? adminBotDefaultGroupMeeting.time),
              timezone,
              every_weeks: isGroup ? 1 : (inferred?.every_weeks ?? 1),
              ...(!isGroup && inferred?.anchor_date ? { anchor_date: inferred.anchor_date } : {}),
              ...(zoom ? { zoom_join_url: zoom } : {}),
              zoom_from_recording: Boolean(zoom),
              from_group_meeting: isGroup,
            },
          };
        }),
        ...unrecorded,
      ],
    });
  }

  /**
   * Admin: a link for every series without one, from its draft. A series whose recordings give no
   * Zoom meeting id is skipped and said so -- a link that forwards nowhere is worse than none.
   */
  createAll(actor: string): AdminBotServiceResponse<MeetingCheckinCreateAll> {
    const setup = this.setup();
    if (!setup.ok) {
      return setup;
    }
    const created: AdminBotMeetingCheckinLink[] = [];
    const skipped: MeetingCheckinCreateAll["skipped"] = [];
    for (const row of setup.payload.series) {
      if (row.link) {
        continue;
      }
      if (!row.draft.zoom_join_url) {
        skipped.push({
          topic: row.topic,
          reason: "No Zoom address in its recordings; add it by hand.",
        });
        continue;
      }
      const saved = this.saveLink({ topic: row.topic, ...row.draft }, actor);
      if (saved.ok) {
        created.push(saved.payload);
      } else {
        skipped.push({ topic: row.topic, reason: saved.error.message });
      }
    }
    return ok({ created, skipped });
  }

  /**
   * Admin: attendance over the last `weeks` weeks, by series and by member.
   *
   * A meeting day counts as held when anybody checked in -- a cancelled Monday is not a Monday
   * everyone missed. Every member is expected at the group meeting; at any other series, only once
   * they have come to it in the stretch, since most series are a subset of the lab.
   */
  attendance(rawWeeks?: unknown): AdminBotServiceResponse<AdminBotMeetingCheckinAttendance> {
    const weeks = rawWeeks === undefined || rawWeeks === "" ? 8 : Number(rawWeeks);
    if (!Number.isInteger(weeks) || weeks < 1 || weeks > ATTENDANCE_WEEKS_MAX) {
      return fail(400, `Weeks must be 1 to ${ATTENDANCE_WEEKS_MAX}.`);
    }
    const today = zonedClock(this.now(), adminBotDefaultGroupMeeting.timezone).date;
    const since = shiftDate(today, -(weeks * 7 - 1));
    const groupKey = meetingSeriesKey(resolveGroupMeetingTopic());
    const members = this.store.listLabMembers();
    const tallies = new Map(
      members.map((member) => [
        member.id,
        {
          member,
          expected: 0,
          attended: 0,
          late: 0,
          dots: [] as AdminBotMeetingCheckinMemberSummary["recent"],
        },
      ]),
    );
    const series = this.store.listMeetingCheckinLinks().map((link) => {
      // A week an admin cancelled after people had checked in is not one anybody missed.
      const checkins = this.store
        .listMeetingCheckinsSince(link.id, since)
        .filter((row) => exceptionFor(row.occurrence_date, link)?.kind !== "cancelled");
      const dates = [...new Set(checkins.map((row) => row.occurrence_date))].toSorted();
      for (const tally of tallies.values()) {
        const mine = new Map(
          checkins
            .filter((row) => row.member_id === tally.member.id)
            .map((row) => [row.occurrence_date, row.status]),
        );
        if (link.series_key !== groupKey && !mine.size) {
          continue;
        }
        for (const date of dates) {
          const status = mine.get(date);
          tally.expected += 1;
          tally.attended += status ? 1 : 0;
          tally.late += status === "late" ? 1 : 0;
          tally.dots.push({ date, topic: link.topic, status: status ?? "missed" });
        }
      }
      return {
        link_id: link.id,
        topic: link.topic,
        meeting_dates: dates,
        checkins: checkins.length,
        on_time: checkins.filter((row) => row.status === "on_time").length,
        late: checkins.filter((row) => row.status === "late").length,
        unmatched: checkins.filter((row) => !row.member_id).length,
      };
    });
    return ok({
      since,
      weeks,
      series,
      members: [...tallies.values()]
        .map((tally) => ({
          member_id: tally.member.id,
          name: tally.member.name,
          expected: tally.expected,
          attended: tally.attended,
          late: tally.late,
          rate: tally.expected ? tally.attended / tally.expected : null,
          recent: tally.dots
            .toSorted((left, right) => left.date.localeCompare(right.date))
            .slice(-RECENT_DOTS),
        }))
        .toSorted(
          (left, right) =>
            (left.rate ?? 2) - (right.rate ?? 2) || left.name.localeCompare(right.name),
        ),
    });
  }

  /** Admin: say which member an unmatched check-in was. */
  mapCheckin(
    checkinId: string,
    memberId: string,
    actor: string,
  ): AdminBotServiceResponse<AdminBotMeetingCheckinOverview> {
    const checkin = this.store.getMeetingCheckin(checkinId);
    if (!checkin) {
      return fail(404, "Unknown check-in.");
    }
    const member = this.store.getLabMember(memberId);
    if (!member) {
      return fail(400, "Pick a lab member.");
    }
    const link = this.store.getMeetingCheckinLink(checkin.link_id);
    if (!link) {
      return fail(404, "Unknown check-in link.");
    }
    this.store.mapMeetingCheckin(checkinId, member.id);
    this.foldIntoDay(link, checkin.occurrence_date);
    this.audit({
      type: "meeting_checkin.mapped",
      actor,
      details: { checkin_id: checkinId, member_id: member.id, link_id: link.id },
    });
    return this.overview(link.topic, checkin.occurrence_date);
  }

  /**
   * Admin: record a member as present at one meeting they did not check in to. The row is the one
   * a signed-in, on-time check-in at the meeting's start would have made, so nothing anywhere
   * (the day's list, attendance rates, the meeting record) tells the two apart.
   */
  addCheckin(input: {
    topic?: unknown;
    occurrence_date?: unknown;
    member_id?: unknown;
  }): AdminBotServiceResponse<AdminBotMeetingCheckinOverview> {
    const link = this.store.getMeetingCheckinLinkBySeries(meetingSeriesKey(cleanName(input.topic)));
    if (!link) {
      return fail(404, "This series has no check-in link yet.");
    }
    const occurrenceDate = textField(input.occurrence_date);
    if (!DATE_PATTERN.test(occurrenceDate)) {
      return fail(400, "Give the meeting's day as YYYY-MM-DD.");
    }
    if (!isMeetingDay(occurrenceDate, weekdayOf(occurrenceDate), link)) {
      return fail(400, `${link.topic} is not scheduled on ${occurrenceDate}.`);
    }
    const exception = exceptionFor(occurrenceDate, link);
    if (exception?.kind === "cancelled") {
      return fail(400, "That meeting was cancelled.");
    }
    const day = exception?.date ?? occurrenceDate;
    const time = exception?.time ?? scheduleFor(occurrenceDate, link).time;
    const start = zonedInstant(day, startMinutes(time), link.timezone);
    if (start.getTime() > this.now().getTime()) {
      return fail(400, "That meeting has not started yet.");
    }
    const member = this.store.getLabMember(textField(input.member_id));
    if (!member) {
      return fail(400, "Pick a lab member.");
    }
    const checkin: AdminBotMeetingCheckin = {
      id: `chk_${randomUUID()}`,
      link_id: link.id,
      occurrence_date: occurrenceDate,
      display_name: member.name,
      member_id: member.id,
      status: "on_time",
      checked_in_at: start.toISOString(),
      via: "account",
    };
    const already = this.store
      .listMeetingCheckins(link.id, occurrenceDate)
      .some((row) => row.member_id === member.id);
    if (already || !this.store.insertMeetingCheckin(checkin, member.id)) {
      return fail(409, `${member.name} is already checked in for that meeting.`);
    }
    // No audit entry of its own: the row is meant to be indistinguishable from a real check-in.
    this.foldIntoDay(link, occurrenceDate);
    return this.overview(link.topic, occurrenceDate);
  }

  /** An admin removing a row that should not be there: a typo, a joke, a script. */
  deleteCheckin(
    checkinId: string,
    actor: string,
  ): AdminBotServiceResponse<AdminBotMeetingCheckinOverview> {
    const checkin = this.store.getMeetingCheckin(checkinId);
    if (!checkin) {
      return fail(404, "Unknown check-in.");
    }
    const link = this.store.getMeetingCheckinLink(checkin.link_id);
    if (!link) {
      return fail(404, "Unknown check-in link.");
    }
    this.store.deleteMeetingCheckin(checkin.id);
    this.foldIntoDay(link, checkin.occurrence_date);
    this.audit({
      type: "meeting_checkin.deleted",
      actor,
      details: {
        checkin_id: checkin.id,
        link_id: link.id,
        occurrence_date: checkin.occurrence_date,
        display_name: checkin.display_name,
        ...(checkin.member_id ? { member_id: checkin.member_id } : {}),
      },
    });
    return this.overview(link.topic, checkin.occurrence_date);
  }

  /**
   * A meeting record with its day's check-ins folded in, before it is saved. Called by the
   * service's upsertMeeting, which is how check-ins made before the record existed reach it.
   */
  foldIntoRecord(meeting: AdminBotMeetingRecord): AdminBotMeetingRecord {
    const link = this.store.getMeetingCheckinLinkBySeries(meetingSeriesKey(meeting.topic ?? ""));
    if (!link) {
      return meeting;
    }
    const started = new Date(meeting.started_at);
    if (Number.isNaN(started.getTime())) {
      return meeting;
    }
    // The meetings held that day, by the day each was scheduled for: a Monday meeting moved to
    // Tuesday is filed on Tuesday and its check-ins are under Monday.
    const day = zonedClock(started, link.timezone).date;
    const held = occurrencesOn(day, link).map((entry) => entry.occurrence_date);
    const checkins = (held.length ? held : [day]).flatMap((date) =>
      this.store.listMeetingCheckins(link.id, date),
    );
    const roster = meeting.attendees ?? [];
    if (!checkins.length && !roster.some((attendee) => attendee.source === "checkin")) {
      return meeting;
    }
    return { ...meeting, attendees: foldCheckins(roster, checkins) };
  }

  /**
   * Reads the lab calendar's events (and the series' recent recordings) against every link.
   *
   * Applied by itself only when it is unambiguous: one occurrence of the series' own recurring
   * event (its id names the slot it was scheduled for, `<series>_20261207T143000Z`), whose slot is
   * the link's scheduled day and time, now starting at another time within a week. An admin's own
   * move or cancellation always wins. Everything else -- a one-off event on another day, a
   * scheduled week with no event (cancelled? or just not on this calendar), a recurring series at
   * a different time from the link, a recording on a day nobody scheduled -- is returned as a flag
   * for an admin, who can move or cancel the week with one click.
   */
  syncFromCalendar(
    events: AdminBotCalendarEvent[],
    actor: string,
  ): AdminBotServiceResponse<AdminBotMeetingCheckinSyncResult> {
    const result: AdminBotMeetingCheckinSyncResult = { applied: [], flags: [] };
    for (const original of this.store.listMeetingCheckinLinks()) {
      let link = original;
      const today = zonedClock(this.now(), link.timezone).date;
      const horizon = addDays(today, SYNC_DAYS);
      const flag = (entry: Omit<AdminBotMeetingCheckinSyncFlag, "link_id" | "topic">) =>
        result.flags.push({ link_id: link.id, topic: link.topic, ...entry });
      const zoomId = /\/j\/(\d{9,12})/u.exec(link.zoom_join_url)?.[1];
      const mine = events.filter(
        (event) =>
          // Read whole and kept up to date by service.meeting-checkin-calendar.ts.
          !link.calendar?.following &&
          !event.all_day &&
          ((zoomId && `${event.location ?? ""} ${event.description ?? ""}`.includes(zoomId)) ||
            meetingSeriesKey(event.summary) === link.series_key),
      );
      const covered = new Set<string>();
      for (const event of mine) {
        const startedAt = new Date(event.start);
        if (Number.isNaN(startedAt.getTime())) {
          continue;
        }
        const actual = zonedClock(startedAt, link.timezone);
        const actualTime = clockLabel(actual.minutes);
        if (actual.date < today || actual.date > horizon) {
          continue;
        }
        const slot = /_(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/u.exec(event.id);
        if (slot) {
          const [, year, month, day, hour, minute, second] = slot;
          const scheduled = zonedClock(
            new Date(`${year}-${month}-${day}T${hour}:${minute}:${second}Z`),
            link.timezone,
          );
          const occurrenceDate = scheduled.date;
          if (!isMeetingDay(occurrenceDate, weekdayOf(occurrenceDate), link)) {
            flag({
              kind: "schedule_mismatch",
              date: actual.date,
              time: actualTime,
              source: "calendar",
              message: `The calendar's ${link.topic} series meets on ${syncDay(occurrenceDate)}, which is not on this link's schedule. Check the link's weekday.`,
            });
            continue;
          }
          covered.add(occurrenceDate);
          const scheduledTime = scheduleFor(occurrenceDate, link).time;
          if (clockLabel(scheduled.minutes) !== scheduledTime) {
            flag({
              kind: "schedule_mismatch",
              occurrence_date: occurrenceDate,
              date: actual.date,
              time: actualTime,
              source: "calendar",
              message: `The calendar has ${link.topic} at ${clockLabel(scheduled.minutes)}; the link says ${scheduledTime}. Change the link's time if the calendar is right.`,
            });
            continue;
          }
          const existing = exceptionFor(occurrenceDate, link);
          if (existing?.source === "admin") {
            continue;
          }
          const unmoved = actual.date === occurrenceDate && actualTime === scheduledTime;
          if (unmoved) {
            if (existing) {
              const cleared = this.clearException(link.topic, occurrenceDate, actor);
              if (cleared.ok && cleared.payload.link) {
                link = cleared.payload.link;
              }
              result.applied.push({
                link_id: link.id,
                topic: link.topic,
                occurrence_date: occurrenceDate,
                action: "restored",
                date: occurrenceDate,
                time: scheduledTime,
              });
            }
            continue;
          }
          if (
            existing?.kind === "moved" &&
            existing.date === actual.date &&
            existing.time === actualTime
          ) {
            continue;
          }
          const saved = this.setException(
            {
              topic: link.topic,
              occurrence_date: occurrenceDate,
              kind: "moved",
              date: actual.date,
              time: actualTime,
            },
            actor,
            "calendar",
          );
          if (!saved.ok) {
            flag({
              kind: "unscheduled_event",
              occurrence_date: occurrenceDate,
              date: actual.date,
              time: actualTime,
              source: "calendar",
              message: `The calendar moved ${link.topic} from ${syncDay(occurrenceDate)} to ${syncDay(actual.date)} ${actualTime}: ${saved.error.message}`,
            });
            continue;
          }
          if (saved.payload.link) {
            link = saved.payload.link;
          }
          result.applied.push({
            link_id: link.id,
            topic: link.topic,
            occurrence_date: occurrenceDate,
            action: "moved",
            date: actual.date,
            time: actualTime,
          });
          continue;
        }
        // A single event: fine when it is a meeting the link already expects there.
        const expected = occurrencesOn(actual.date, link).find(
          (entry) => entry.time === actualTime,
        );
        if (expected) {
          covered.add(expected.occurrence_date);
          continue;
        }
        const nearest = nearestUnchangedMeeting(link, actual.date, covered);
        flag({
          kind: "unscheduled_event",
          ...(nearest ? { occurrence_date: nearest } : {}),
          date: actual.date,
          time: actualTime,
          source: "calendar",
          message: `The calendar has ${link.topic} on ${syncDay(actual.date)} at ${actualTime}, which the link does not expect. If a week moved, move it here.`,
        });
      }
      // Scheduled weeks with no event, when the calendar does carry this series at all.
      if (mine.length) {
        for (const entry of upcomingMeetings(link, today, 99)) {
          if (entry.occurrence_date > horizon) {
            break;
          }
          if (entry.state === "scheduled" && !covered.has(entry.occurrence_date)) {
            flag({
              kind: "missing_event",
              occurrence_date: entry.occurrence_date,
              date: entry.date,
              time: entry.time,
              source: "calendar",
              message: `No calendar event for ${link.topic} on ${syncDay(entry.occurrence_date)}. Cancelled? If so, cancel it here so nobody is counted missing.`,
            });
          }
        }
      }
      // Recordings from the last four weeks on a day no meeting of the series was held.
      const since = addDays(today, -SYNC_DAYS);
      for (const record of this.store.listMeetingsPage({
        limit: 20,
        minimumMinutes: 0,
        seriesKey: link.series_key,
      })) {
        const started = new Date(record.started_at);
        if (Number.isNaN(started.getTime())) {
          continue;
        }
        const held = zonedClock(started, link.timezone);
        if (held.date < since || held.date > today || occurrencesOn(held.date, link).length) {
          continue;
        }
        const nearest = nearestUnchangedMeeting(link, held.date, new Set());
        flag({
          kind: "unscheduled_recording",
          ...(nearest ? { occurrence_date: nearest } : {}),
          date: held.date,
          time: clockLabel(held.minutes),
          source: "recording",
          message: `${link.topic} was recorded on ${syncDay(held.date)} at ${clockLabel(held.minutes)}, which was not a scheduled day. If that week moved, move it here so check-ins count.`,
        });
      }
    }
    return ok(result);
  }

  /** Re-fold a meeting's check-ins into whichever of the series' records fell on its day. */
  private foldIntoDay(link: AdminBotMeetingCheckinLink, occurrenceDate: string): void {
    const exception = exceptionFor(occurrenceDate, link);
    const date = exception?.kind === "moved" ? (exception.date ?? occurrenceDate) : occurrenceDate;
    const records = this.store.listMeetingsPage({
      limit: 20,
      minimumMinutes: 0,
      seriesKey: link.series_key,
    });
    for (const record of records) {
      const started = new Date(record.started_at);
      if (Number.isNaN(started.getTime()) || zonedClock(started, link.timezone).date !== date) {
        continue;
      }
      const folded = this.foldIntoRecord(record);
      if (JSON.stringify(folded.attendees) !== JSON.stringify(record.attendees)) {
        this.store.saveMeeting({ ...folded, updated_at: this.now().toISOString() });
      }
    }
  }
}

/** A check-in somebody typed rather than made signed in; older rows without `via` were guests. */
function isTypedCheckin(row: AdminBotMeetingCheckin): boolean {
  return row.via ? row.via !== "account" : !row.member_id;
}

/** The Zoom room a window's page offers: the moved meeting's own, else the series'. */
export function zoomForWindow(
  window: AdminBotMeetingCheckinWindow,
  link: AdminBotMeetingCheckinLink,
): string {
  if (window.state === "early" || window.state === "open") {
    return window.zoom_join_url ?? link.zoom_join_url;
  }
  if (window.state === "moved") {
    return exceptionFor(window.occurrence_date, link)?.zoom_join_url ?? link.zoom_join_url;
  }
  return link.zoom_join_url;
}

function scheduleChanged(
  existing: AdminBotMeetingCheckinLink,
  next: {
    weekdays: number[];
    everyWeeks: number;
    anchorDate?: string;
    time: string;
    timezone: string;
  },
): boolean {
  return (
    linkWeekdays(existing).join(",") !== next.weekdays.join(",") ||
    existing.every_weeks !== next.everyWeeks ||
    (next.everyWeeks === 2 && existing.anchor_date !== next.anchorDate) ||
    existing.time !== next.time ||
    existing.timezone !== next.timezone
  );
}

/**
 * The scheduled meeting a stray event or recording on `date` most likely stands in for: the
 * nearest one within six days that has no move or cancellation yet and no calendar event of its
 * own. Offered to the admin as the week to move; never applied by itself.
 */
function nearestUnchangedMeeting(
  link: AdminBotMeetingCheckinLink,
  date: string,
  covered: ReadonlySet<string>,
): string | undefined {
  const distance = (day: string) =>
    Math.abs(Date.parse(`${day}T00:00:00Z`) - Date.parse(`${date}T00:00:00Z`));
  return meetingDaysBetween(addDays(date, -6), addDays(date, 6), link)
    .filter((day) => !covered.has(day) && !exceptionFor(day, link))
    .toSorted((a, b) => distance(a) - distance(b))[0];
}

/**
 * The series' next meetings from `today` on, as scheduled, with each one's move or cancellation:
 * what the admin board lists to move or cancel a week.
 */
export function upcomingMeetings(
  link: AdminBotMeetingCheckinLink,
  today: string,
  count = UPCOMING_COUNT,
): AdminBotMeetingCheckinUpcoming[] {
  const found: AdminBotMeetingCheckinUpcoming[] = [];
  for (let step = 0; step <= 56 && found.length < count; step++) {
    const scheduled = addDays(today, step);
    if (!isMeetingDay(scheduled, weekdayOf(scheduled), link)) {
      continue;
    }
    const exception = exceptionFor(scheduled, link);
    const date = exception?.kind === "moved" ? (exception.date ?? scheduled) : scheduled;
    const time =
      exception?.kind === "moved"
        ? (exception.time ?? scheduleFor(scheduled, link).time)
        : scheduleFor(scheduled, link).time;
    found.push({
      occurrence_date: scheduled,
      date,
      weekday: weekdayOf(date),
      time,
      starts_at: zonedInstant(date, startMinutes(time), link.timezone).toISOString(),
      state: exception ? exception.kind : "scheduled",
      ...(exception?.zoom_join_url ? { zoom_join_url: exception.zoom_join_url } : {}),
      ...(exception ? { source: exception.source } : {}),
    });
  }
  return found;
}

function mayBeSuggestedAfterComing(member: AdminBotLabMember): boolean {
  return member.member_type?.trim()
    ? adminBotHasPortalAccess(member.member_type) === true
    : member.privilege_level !== "external_collaborator";
}
