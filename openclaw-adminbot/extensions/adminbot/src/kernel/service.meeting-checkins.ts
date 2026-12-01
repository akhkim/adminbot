import { randomBytes, randomUUID } from "node:crypto";
import type { AdminBotAuditEvent, AdminBotMeetingRecord } from "../contracts/actions.js";
import { adminBotDefaultGroupMeeting } from "../contracts/group-meeting.js";
import {
  ADMINBOT_CHECKIN_DAILY_CAP,
  ADMINBOT_CHECKIN_NAME_MAX,
  ADMINBOT_CHECKIN_WINDOW_AFTER_MIN,
  ADMINBOT_CHECKIN_WINDOW_BEFORE_MIN,
  type AdminBotMeetingCheckin,
  type AdminBotMeetingCheckinLink,
  type AdminBotMeetingCheckinStatus,
} from "../contracts/meeting-checkins.js";
import { normalizeName } from "../workflows/meetings/attendance.js";
import {
  checkinMoment,
  checkinNameSuggestions,
  foldCheckins,
  memberForCheckinName,
  zonedClock,
} from "../workflows/meetings/checkin-window.js";
import { meetingSeriesKey } from "../workflows/meetings/records.js";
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

export type AdminBotMeetingCheckinLinkInput = {
  topic?: unknown;
  zoom_join_url?: unknown;
  weekday?: unknown;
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
    };

export class MeetingCheckinService {
  constructor(
    private store: AdminBotServiceStore,
    private audit: (event: Omit<AdminBotAuditEvent, "id" | "timestamp">) => void,
    private now: () => Date = () => new Date(),
  ) {}

  /** The link behind a public token. Anything not shaped like a token is simply not found. */
  linkForToken(token: string): AdminBotMeetingCheckinLink | undefined {
    return TOKEN_PATTERN.test(token) ? this.store.getMeetingCheckinLink(token) : undefined;
  }

  /** Whether a check-in at this moment would count, and as what; null outside the meeting day. */
  momentNow(link: AdminBotMeetingCheckinLink) {
    return checkinMoment(this.now(), link);
  }

  /**
   * Somebody checking in. Always hands back the Zoom address for a known link -- the point of the
   * page is to get people into the meeting -- and says whether a check-in was recorded: outside
   * the meeting day, or past the day's cap, the visitor is only forwarded.
   */
  checkIn(token: string, rawName: unknown): AdminBotServiceResponse<MeetingCheckinResult> {
    const link = this.linkForToken(token);
    if (!link) {
      return fail(404, "This check-in link does not exist.");
    }
    const name = cleanName(rawName);
    if (!name || !normalizeName(name)) {
      return fail(400, "Enter your name to check in.");
    }
    if (name.length > ADMINBOT_CHECKIN_NAME_MAX) {
      return fail(400, `Keep your name under ${ADMINBOT_CHECKIN_NAME_MAX} characters.`);
    }
    const now = this.now();
    const moment = checkinMoment(now, link);
    if (!moment) {
      return ok({ zoom_join_url: link.zoom_join_url, recorded: false });
    }
    const day = this.store.listMeetingCheckins(link.id, moment.occurrence_date);
    if (day.length >= ADMINBOT_CHECKIN_DAILY_CAP) {
      return ok({ zoom_join_url: link.zoom_join_url, recorded: false });
    }
    const member = memberForCheckinName(name, this.store.listLabMembers());
    const checkin: AdminBotMeetingCheckin = {
      id: `chk_${randomUUID()}`,
      link_id: link.id,
      occurrence_date: moment.occurrence_date,
      display_name: name,
      ...(member ? { member_id: member.id } : {}),
      status: moment.status,
      checked_in_at: now.toISOString(),
    };
    const inserted = this.store.insertMeetingCheckin(
      checkin,
      member?.id ?? `name:${normalizeName(name)}`,
    );
    if (inserted) {
      this.foldIntoDay(link, moment.occurrence_date);
      return ok({
        zoom_join_url: link.zoom_join_url,
        recorded: true,
        duplicate: false,
        matched: Boolean(member),
        display_name: member?.name ?? name,
        status: checkin.status,
        checked_in_at: checkin.checked_in_at,
      });
    }
    // Already checked in today: answer with the first check-in, which is the one that counts.
    const key = normalizeName(name);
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
      display_name: member?.name ?? earlier?.display_name ?? name,
      status: earlier?.status ?? checkin.status,
      checked_in_at: earlier?.checked_in_at ?? checkin.checked_in_at,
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
    if (date !== undefined && !/^\d{4}-\d{2}-\d{2}$/u.test(date)) {
      return fail(400, "Give the day as YYYY-MM-DD.");
    }
    const link = this.store.getMeetingCheckinLinkBySeries(seriesKey);
    if (!link) {
      return ok({ link: null, occurrence_date: null, checkins: [], unmatched: [] });
    }
    const today = zonedClock(this.now(), link.timezone);
    const day = date ?? shiftDate(today.date, -((today.weekday - link.weekday + 7) % 7));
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
    const weekday = input.weekday === undefined ? base.weekday : Number(input.weekday);
    if (!Number.isInteger(weekday) || weekday < 0 || weekday > 6) {
      return fail(400, "The weekday must be 0 (Sunday) to 6 (Saturday).");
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
    const stamp = this.now().toISOString();
    const link: AdminBotMeetingCheckinLink = {
      id: existing?.id ?? newToken(),
      series_key: seriesKey,
      topic,
      zoom_join_url: zoom.toString(),
      weekday,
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
