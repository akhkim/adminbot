import { randomBytes, randomUUID } from "node:crypto";
import type {
  AdminBotAuditEvent,
  AdminBotLabMember,
  AdminBotMeetingRecord,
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
  type AdminBotMeetingCheckinLink,
  type AdminBotMeetingCheckinMemberSummary,
  type AdminBotMeetingCheckinSetupRow,
  type AdminBotMeetingCheckinStatus,
  type AdminBotMeetingCheckinVia,
  type AdminBotMeetingCheckinWindow,
} from "../contracts/meeting-checkins.js";
import { normalizeName } from "../workflows/meetings/attendance.js";
import {
  checkinNameSuggestions,
  checkinWindow,
  foldCheckins,
  inferCheckinSchedule,
  meetingDaysBetween,
  memberForCheckinName,
  zonedClock,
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
const ZOOM_HOST = /(^|\.)(zoom\.us|zoom\.com|zoomgov\.com)$/iu;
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
function newToken(): string {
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

/** The member an email belongs to: their AdminBot, calendar or correspondence address. */
function memberForEmail(
  email: string,
  members: readonly AdminBotLabMember[],
): AdminBotLabMember | undefined {
  const wanted = email.toLowerCase();
  return members.find((member) =>
    [member.email, member.calendar_email, member.correspondence_email].some(
      (address) => address?.trim().toLowerCase() === wanted,
    ),
  );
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
};

export type AdminBotMeetingCheckinOverview = {
  link: AdminBotMeetingCheckinLink | null;
  /** The day shown: the requested one, else the series' most recent meeting day up to today. */
  occurrence_date: string | null;
  checkins: AdminBotMeetingCheckin[];
  /** The day's check-ins no member was matched to, for an admin to map. */
  unmatched: AdminBotMeetingCheckin[];
};

/**
 * What a check-in answers. `recorded` is false outside the meeting day (or past the day's cap):
 * the visitor is only forwarded. Otherwise it says how the check-in counted -- for a repeat, the
 * first check-in of the day -- and whether the name matched a lab member.
 */
export type MeetingCheckinResult =
  | { zoom_join_url: string; recorded: false }
  | {
      zoom_join_url: string;
      recorded: true;
      duplicate: boolean;
      matched: boolean;
      display_name: string;
      status: AdminBotMeetingCheckinStatus;
      checked_in_at: string;
      via: AdminBotMeetingCheckinVia;
    };

/** Who is checking in: a signed-in member, or what they typed (a name or an email). */
export type MeetingCheckinIdentity = { member: AdminBotLabMember } | { typed: unknown };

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
   * The member a remembered "name or email" stands for, for the page's welcome-back line. Null
   * when it no longer matches anybody (a renamed member types it again).
   */
  memberForTyped(typed: string): AdminBotLabMember | undefined {
    const value = cleanName(typed);
    const members = this.store.listLabMembers();
    return value.includes("@")
      ? memberForEmail(value, members)
      : memberForCheckinName(value, members);
  }

  /**
   * Somebody checking in. Always hands back the Zoom address for a known link -- the point of the
   * page is to get people into the meeting -- and says whether a check-in was recorded: before the
   * window opens, on a day that is not a meeting day, or past the day's cap, nothing is.
   *
   * Three ways to say who you are. Signed in to AdminBot, the session is the member (the route
   * resolves it; nothing here reads a cookie). An email matches a member's AdminBot, calendar or
   * correspondence address. A name matches as on the Meetings roster. An email or name nobody
   * has is still recorded, as unmatched, for an admin to map.
   */
  checkIn(
    token: string,
    identity: MeetingCheckinIdentity,
  ): AdminBotServiceResponse<MeetingCheckinResult> {
    const link = this.linkForToken(token);
    if (!link) {
      return fail(404, "This check-in link does not exist.");
    }
    let member: AdminBotLabMember | undefined;
    let typed: string;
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
      const members = this.store.listLabMembers();
      if (typed.includes("@")) {
        if (!EMAIL_PATTERN.test(typed)) {
          return fail(400, "That email does not look complete.");
        }
        typed = typed.toLowerCase();
        via = "email";
        member = memberForEmail(typed, members);
      } else {
        via = "name";
        member = memberForCheckinName(typed, members);
      }
    }
    const now = this.now();
    const window = checkinWindow(now, link);
    if (window.state !== "open") {
      return ok({ zoom_join_url: link.zoom_join_url, recorded: false });
    }
    const day = this.store.listMeetingCheckins(link.id, window.occurrence_date);
    if (day.length >= ADMINBOT_CHECKIN_DAILY_CAP) {
      return ok({ zoom_join_url: link.zoom_join_url, recorded: false });
    }
    const personKey = member?.id ?? `${via === "email" ? "email" : "name"}:${normalizeName(typed)}`;
    const checkin: AdminBotMeetingCheckin = {
      id: `chk_${randomUUID()}`,
      link_id: link.id,
      occurrence_date: window.occurrence_date,
      display_name: typed,
      ...(member ? { member_id: member.id } : {}),
      status: window.status,
      checked_in_at: now.toISOString(),
      via,
    };
    if (this.store.insertMeetingCheckin(checkin, personKey)) {
      this.foldIntoDay(link, window.occurrence_date);
      return ok({
        zoom_join_url: link.zoom_join_url,
        recorded: true,
        duplicate: false,
        matched: Boolean(member),
        display_name: member?.name ?? typed,
        status: checkin.status,
        checked_in_at: checkin.checked_in_at,
        via,
      });
    }
    // Already checked in today: answer with the first check-in, which is the one that counts.
    const key = normalizeName(typed);
    const earlier = day.find((row) =>
      member
        ? row.member_id === member.id
        : !row.member_id && normalizeName(row.display_name) === key,
    );
    return ok({
      zoom_join_url: link.zoom_join_url,
      recorded: true,
      duplicate: true,
      matched: Boolean(member ?? earlier?.member_id),
      display_name: member?.name ?? earlier?.display_name ?? typed,
      status: earlier?.status ?? checkin.status,
      checked_in_at: earlier?.checked_in_at ?? checkin.checked_in_at,
      via: earlier?.via ?? via,
    });
  }

  /** Lab members' names matching a partial one. Names only; nothing for an unknown link. */
  nameSuggestions(token: string, query: string): AdminBotServiceResponse<{ names: string[] }> {
    if (!this.linkForToken(token)) {
      return fail(404, "This check-in link does not exist.");
    }
    return ok({ names: checkinNameSuggestions(query, this.store.listLabMembers()) });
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
      return ok({ link: null, occurrence_date: null, checkins: [], unmatched: [] });
    }
    const today = zonedClock(this.now(), link.timezone);
    // The latest meeting day up to today, off weeks of an every-other-week series skipped.
    const day =
      date ?? meetingDaysBetween(shiftDate(today.date, -56), today.date, link).at(-1) ?? today.date;
    const checkins = this.store.listMeetingCheckins(link.id, day);
    return ok({
      link,
      occurrence_date: day,
      checkins,
      unmatched: checkins.filter((checkin) => !checkin.member_id),
    });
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
    let zoom: URL;
    try {
      zoom = new URL(textField(input.zoom_join_url));
    } catch {
      return fail(400, "Paste the meeting's Zoom join link.");
    }
    // Only Zoom: a public link that forwards anywhere an admin typed is an open redirect in waiting.
    if (zoom.protocol !== "https:" || !ZOOM_HOST.test(zoom.hostname)) {
      return fail(400, "The join link must be an https Zoom address.");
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
    const stamp = this.now().toISOString();
    const link: AdminBotMeetingCheckinLink = {
      id: existing?.id ?? newToken(),
      series_key: seriesKey,
      topic,
      zoom_join_url: zoom.toString(),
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
    return ok({
      series: series.map((row) => {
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
      const checkins = this.store.listMeetingCheckinsSince(link.id, since);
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
    const checkins = this.store.listMeetingCheckins(
      link.id,
      zonedClock(started, link.timezone).date,
    );
    const roster = meeting.attendees ?? [];
    if (!checkins.length && !roster.some((attendee) => attendee.source === "checkin")) {
      return meeting;
    }
    return { ...meeting, attendees: foldCheckins(roster, checkins) };
  }

  /** Re-fold a day's check-ins into whichever of the series' records fell on that day. */
  private foldIntoDay(link: AdminBotMeetingCheckinLink, date: string): void {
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
