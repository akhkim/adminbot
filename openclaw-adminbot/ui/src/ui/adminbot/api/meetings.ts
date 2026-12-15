// AdminBot client: Meeting records, attendance, and the standing meetings.
//
// Mirrors the service's api/routes/meetings.ts. Cut from auth/session.ts, which keeps the session
// lifecycle and the request plumbing every zone shares.
import { authedJson, type AuthResult, calendarFailure, mapErrorResponse } from "../auth/session.ts";

// Lab member record returned by the AdminBot service. Extra fields beyond these
// are preserved but not consumed by the UI.
/**
 * One of the lab calendar's standing meetings (Monday, `Theme:`, `Proj:`) and who is on it.
 * Mirrors `AdminBotStandingMeeting` (extensions/adminbot/src/workflows/calendar/standing-meetings.ts).
 */
export type StandingMeeting = {
  id: string;
  title: string;
  /** Not sent: the Meetings checkboxes need only the id, the title and who is on it. */
  kind?: "group" | "theme" | "project";
  /** Not sent, for the same reason. */
  event_ids?: string[];
  /** Lowercased addresses. */
  attendees: string[];
};

/** The Meetings checkboxes' options. Admin session only; a failed read is an error, not []. */
export async function fetchStandingMeetings(
  sessionToken: string,
  baseUrl: string,
): Promise<AuthResult<StandingMeeting[]>> {
  const result = await authedJson(baseUrl, "/lab/meetings", "GET", sessionToken);
  if ("unreachable" in result) {
    return { ok: false, kind: "unreachable" };
  }
  if (!result.response.ok) {
    if (result.response.status === 403) {
      return { ok: false, kind: "forbidden" };
    }
    return { ok: false, ...mapErrorResponse(result.response, result.body, { weakOn400: false }) };
  }
  const meetings = (result.body as { meetings?: unknown }).meetings;
  return { ok: true, value: Array.isArray(meetings) ? (meetings as StandingMeeting[]) : [] };
}

// ---------------------------------------------------------------------------
// Meeting recordings
//
// The tab reads an index of recurring meetings, then one series' recordings when its dropdown
// opens, plus two admin writes. The service decides what a member is allowed to see
// (their own attendance and a headcount, never the roster), so there is nothing to redact here --
// this is only the wire.
// ---------------------------------------------------------------------------

export type MeetingAttendee = {
  member_id?: string;
  display_name: string;
  minutes?: number;
  source: "participant_report" | "video_snapshot" | "transcript" | "checkin" | "manual";
  present: boolean;
};

export type MeetingActionItem = {
  text: string;
  owner_name?: string;
};

export type MeetingRecord = {
  id: string;
  topic: string;
  started_at: string;
  duration_minutes?: number;
  /** Recording length to the second, as the Zoom notice stated it. Exact where minutes round. */
  duration_seconds?: number;
  recording: { share_url?: string; passcode?: string; drive_url?: string };
  /** Whether a transcript was processed and how long it ran; who spoke stays on the server. */
  transcript?: { processed_at: string; duration_seconds?: number };
  summary?: {
    overview: string;
    decisions: string[];
    action_items: MeetingActionItem[];
    generated_at: string;
    model: string;
  };
  /** That the gallery-view recording was sampled for attendance: when, at which offsets, by what. */
  snapshots?: {
    processed_at: string;
    checkpoints_seconds: number[];
    gallery_frames: number;
    model: string;
  };
  /**
   * A member's row: their own line. An admin's list row leaves the roster out -- it is read per
   * meeting with `fetchMeeting` when its attendance is opened -- and the PUT reply and
   * `fetchMeeting` carry the whole of it.
   */
  attendees?: MeetingAttendee[];
  /** Who was present, counted: on a member's row and an admin's list row, not the roster read. */
  attendee_count?: number;
  source: "zoom_email" | "manual" | "participant_report";
  notes?: string;
};

/**
 * The rosters an admin has opened this session, by meeting id. An entry with no `attendees` is a
 * read in flight; a meeting with no entry has not been asked for (or its read failed, so the next
 * intent asks again).
 */
export type MeetingRosters = Record<
  string,
  {
    attendees?: MeetingAttendee[];
    loading?: boolean;
    /** Say so if this read fails. */ report?: boolean;
  }
>;

export type MeetingCursor = Pick<MeetingRecord, "started_at" | "id">;

/**
 * How many meetings the tab reads at a time: the first page it paints and every "show more".
 * Small on purpose -- the tab is opened to catch up on the last few meetings, and anything older
 * is one click away. The service pages GET /meetings by the same default when no `limit` is sent.
 */
export const MEETINGS_PAGE_SIZE = 10;

export type MeetingPage = { meetings: MeetingRecord[]; next_cursor?: MeetingCursor };

/**
 * One recurring meeting on the tab: every recording sharing a title, counted. Mirrors
 * `AdminBotMeetingSeries` (extensions/adminbot/src/contracts/actions.ts).
 */
export type MeetingSeries = {
  /** What GET /meetings?series= takes back. Opaque here: the service owns the folding rule. */
  key: string;
  topic: string;
  count: number;
  latest_started_at: string;
};

/**
 * The recordings read so far for each series, by key. No entry means the dropdown has never been
 * opened; an entry with `loading` and no meetings is its first read in flight.
 */
export type MeetingSeriesPages = Record<
  string,
  {
    meetings: MeetingRecord[];
    next_cursor: MeetingCursor | null;
    loading: boolean;
    error: string | null;
  }
>;

/** The tab's index (GET /meetings/series): one row per recurring meeting, newest first. */
export async function fetchMeetingSeries(
  sessionToken: string,
  baseUrl: string,
): Promise<AuthResult<MeetingSeries[]>> {
  const result = await authedJson(baseUrl, "/meetings/series", "GET", sessionToken);
  if ("unreachable" in result) {
    return { ok: false, kind: "unreachable" };
  }
  if (!result.response.ok) {
    return { ok: false, ...calendarFailure(result.response, result.body) };
  }
  const series = (result.body as { series?: unknown } | null)?.series;
  return { ok: true, value: Array.isArray(series) ? (series as MeetingSeries[]) : [] };
}

export async function fetchMeetings(
  sessionToken: string,
  baseUrl: string,
  page?: { limit: number; before?: MeetingCursor; series?: string },
): Promise<AuthResult<MeetingPage>> {
  const params = new URLSearchParams();
  if (page) {
    params.set("limit", String(page.limit));
    if (page.series !== undefined) {
      params.set("series", page.series);
    }
    if (page.before) {
      params.set("before_started_at", page.before.started_at);
      params.set("before_id", page.before.id);
    }
  }
  const result = await authedJson(
    baseUrl,
    `/meetings${page ? `?${params}` : ""}`,
    "GET",
    sessionToken,
  );
  if ("unreachable" in result) {
    return { ok: false, kind: "unreachable" };
  }
  if (!result.response.ok) {
    return { ok: false, ...calendarFailure(result.response, result.body) };
  }
  const body = result.body as MeetingPage | null;
  return {
    ok: true,
    value: {
      meetings: body?.meetings ?? [],
      ...(body?.next_cursor ? { next_cursor: body.next_cursor } : {}),
    },
  };
}

/**
 * One meeting with its roster (GET /meetings/:id): what an admin's card reads when its attendance
 * is opened. A plain GET through authedJson, so two cards' worth of intent for the same meeting
 * share one request and a re-read revalidates by ETag.
 */
export async function fetchMeeting(
  meetingId: string,
  sessionToken: string,
  baseUrl: string,
): Promise<AuthResult<MeetingRecord>> {
  const result = await authedJson(
    baseUrl,
    `/meetings/${encodeURIComponent(meetingId)}`,
    "GET",
    sessionToken,
  );
  if ("unreachable" in result) {
    return { ok: false, kind: "unreachable" };
  }
  if (!result.response.ok) {
    return { ok: false, ...calendarFailure(result.response, result.body) };
  }
  return { ok: true, value: result.body as MeetingRecord };
}

export async function saveMeetingAttendance(
  meetingId: string,
  attendees: MeetingAttendee[],
  sessionToken: string,
  baseUrl: string,
): Promise<AuthResult<MeetingRecord>> {
  const result = await authedJson(
    baseUrl,
    `/meetings/${encodeURIComponent(meetingId)}/attendance`,
    "PUT",
    sessionToken,
    { attendees },
  );
  if ("unreachable" in result) {
    return { ok: false, kind: "unreachable" };
  }
  if (!result.response.ok) {
    return { ok: false, ...calendarFailure(result.response, result.body) };
  }
  return { ok: true, value: result.body as MeetingRecord };
}

export async function createMeeting(
  meeting: {
    id: string;
    topic: string;
    started_at: string;
    recording: { share_url?: string; passcode?: string; drive_url?: string };
  },
  sessionToken: string,
  baseUrl: string,
): Promise<AuthResult<MeetingRecord>> {
  const result = await authedJson(baseUrl, "/meetings", "POST", sessionToken, meeting);
  if ("unreachable" in result) {
    return { ok: false, kind: "unreachable" };
  }
  if (!result.response.ok) {
    return { ok: false, ...calendarFailure(result.response, result.body) };
  }
  return { ok: true, value: result.body as MeetingRecord };
}

// ---------------------------------------------------------------------------
// Meeting check-in links (`/m/<id>`)
//
// Mirrors extensions/adminbot/src/contracts/meeting-checkins.ts. Admin session only; the public
// page itself is served by the service, not by this UI.
// ---------------------------------------------------------------------------

export type MeetingCheckinLink = {
  id: string;
  topic: string;
  zoom_join_url: string;
  /** 0 Sunday .. 6 Saturday: the first of `weekdays`. */
  weekday: number;
  /** Every weekday the series meets, ascending. */
  weekdays: number[];
  /** 1 every week, 2 every other week (counted from the week of `anchor_date`). */
  every_weeks: 1 | 2;
  anchor_date?: string;
  time: string;
  timezone: string;
  window_before_min: number;
  window_after_min: number;
  /** One-week moves and cancellations, by the day each meeting was scheduled for. */
  exceptions?: MeetingCheckinException[];
  /** Schedules before a permanent change, oldest first; each applies to days before `until`. */
  history?: Array<{
    until: string;
    weekday: number;
    weekdays?: number[];
    every_weeks?: 1 | 2;
    time: string;
    timezone: string;
  }>;
  /** The lab calendar series this link follows; absent on a link kept by hand. */
  calendar?: {
    series_id: string;
    title: string;
    /** False when the calendar cannot decide the schedule any more. */
    following: boolean;
    invite: "off" | "current" | "waiting";
  };
};

/** The last automatic check of the lab calendar. */
export type MeetingCheckinCalendarReport = {
  checked_at: string;
  calendar: "read" | "unavailable";
  created: number;
  updated: number;
  invites: { state: "off" | "on" | "waiting"; written: number; failed: number };
  problems: { topic: string; message: string }[];
};

export type MeetingCheckinException = {
  occurrence_date: string;
  kind: "moved" | "cancelled";
  date?: string;
  time?: string;
  zoom_join_url?: string;
  /** An admin set it, or the lab calendar did (a later calendar read may replace it). */
  source: "admin" | "calendar";
  created_by: string;
  created_at: string;
};

/** One of the next meetings: where and when it happens, after any move or cancellation. */
export type MeetingCheckinUpcoming = {
  occurrence_date: string;
  date: string;
  weekday: number;
  time: string;
  starts_at: string;
  state: "scheduled" | "moved" | "cancelled";
  zoom_join_url?: string;
  source?: MeetingCheckinException["source"];
};

export type MeetingCheckinExceptionInput = {
  topic: string;
  occurrence_date: string;
  kind: "moved" | "cancelled";
  date?: string;
  time?: string;
  zoom_join_url?: string;
};

export type MeetingCheckinSyncFlag = {
  link_id: string;
  topic: string;
  kind: "unscheduled_event" | "missing_event" | "schedule_mismatch" | "unscheduled_recording";
  /** The scheduled meeting it is about, or the one it most likely stands in for. */
  occurrence_date?: string;
  date: string;
  time?: string;
  source: "calendar" | "recording";
  message: string;
};

export type MeetingCheckinSyncResult = {
  applied: Array<{
    link_id: string;
    topic: string;
    occurrence_date: string;
    action: "moved" | "restored";
    date: string;
    time: string;
  }>;
  flags: MeetingCheckinSyncFlag[];
  calendar?: "read" | "unavailable";
  followed?: MeetingCheckinCalendarReport;
};

export type MeetingCheckin = {
  id: string;
  occurrence_date: string;
  display_name: string;
  member_id?: string;
  status: "on_time" | "late";
  checked_in_at: string;
  /** How they said who they were: AdminBot sign-in, an email, or a typed name. */
  via?: "account" | "email" | "name";
  /** Optional browser-reported coordinates; not proof of physical presence. */
  location?: { latitude: number; longitude: number; accuracy_m: number };
};

export type MeetingCheckinOverview = {
  link: MeetingCheckinLink | null;
  occurrence_date: string | null;
  /** The shown day's move or cancellation, if it had one. */
  exception?: MeetingCheckinException;
  checkins: MeetingCheckin[];
  unmatched: MeetingCheckin[];
  /** The next meetings from today, with moves and cancellations applied. */
  upcoming?: MeetingCheckinUpcoming[];
};

export type MeetingCheckinLinkInput = {
  topic: string;
  zoom_join_url: string;
  weekday?: number;
  weekdays?: number[];
  every_weeks?: 1 | 2;
  anchor_date?: string;
  time?: string;
  timezone?: string;
  window_before_min?: number;
  window_after_min?: number;
  /** A schedule change applies from this day; earlier meetings keep the old one. */
  effective_from?: string;
};

/** A recorded series, with its link or a draft of one read off its recordings. */
export type MeetingCheckinSetupRow = {
  series_key: string;
  topic: string;
  count: number;
  link: MeetingCheckinLink | null;
  draft: {
    weekdays: number[];
    time: string;
    timezone: string;
    every_weeks: 1 | 2;
    anchor_date?: string;
    zoom_join_url?: string;
    /** The Zoom address came from a recording's meeting id: worth a glance before sharing. */
    zoom_from_recording: boolean;
    /** The draft is the lab's group meeting schedule rather than an inference. */
    from_group_meeting: boolean;
  };
};

export type MeetingCheckinAttendance = {
  since: string;
  weeks: number;
  series: {
    link_id: string;
    topic: string;
    meeting_dates: string[];
    checkins: number;
    on_time: number;
    late: number;
    unmatched: number;
  }[];
  members: {
    member_id: string;
    name: string;
    expected: number;
    attended: number;
    late: number;
    rate: number | null;
    recent: { date: string; topic: string; status: "on_time" | "late" | "missed" }[];
  }[];
};

export type MeetingCheckinCreateAll = {
  created: MeetingCheckinLink[];
  skipped: { topic: string; reason: string }[];
};

/** Admin: every series' link state and the attendance summary, read when the panel opens. */
export type MeetingCheckinBoard = {
  loading?: boolean;
  busy?: boolean;
  series?: MeetingCheckinSetupRow[];
  /** The last automatic calendar check; absent until the server has run one. */
  calendar?: MeetingCheckinCalendarReport;
  attendance?: MeetingCheckinAttendance;
  lastCreate?: MeetingCheckinCreateAll;
  /** The last calendar check, and whether one is running. */
  sync?: MeetingCheckinSyncResult;
  syncing?: boolean;
  error?: string;
};

/** Per series topic: the admin's view of its check-in link, read when the series opens. */
export type MeetingCheckinEntries = Record<
  string,
  { loading?: boolean; busy?: boolean; overview?: MeetingCheckinOverview; error?: string }
>;

async function checkinCall<T>(
  baseUrl: string,
  path: string,
  method: "GET" | "POST" | "PUT" | "DELETE",
  sessionToken: string,
  body?: unknown,
): Promise<AuthResult<T>> {
  const result = await authedJson(baseUrl, path, method, sessionToken, body);
  if ("unreachable" in result) {
    return { ok: false, kind: "unreachable" };
  }
  if (!result.response.ok) {
    return { ok: false, ...calendarFailure(result.response, result.body) };
  }
  return { ok: true, value: result.body as T };
}

/** A series' check-in link and its latest meeting day's check-ins. */
export function fetchMeetingCheckins(
  seriesTopic: string,
  sessionToken: string,
  baseUrl: string,
): Promise<AuthResult<MeetingCheckinOverview>> {
  return checkinCall(
    baseUrl,
    `/meeting-checkins?series=${encodeURIComponent(seriesTopic)}`,
    "GET",
    sessionToken,
  );
}

/** Create a series' link, or change the one it has (the token stays). */
export function saveMeetingCheckinLink(
  input: MeetingCheckinLinkInput,
  sessionToken: string,
  baseUrl: string,
): Promise<AuthResult<MeetingCheckinLink>> {
  return checkinCall(baseUrl, "/meeting-checkins/links", "POST", sessionToken, input);
}

/** Every series with its link or a draft of one. */
export function fetchMeetingCheckinSeries(
  sessionToken: string,
  baseUrl: string,
): Promise<
  AuthResult<{ series: MeetingCheckinSetupRow[]; calendar?: MeetingCheckinCalendarReport }>
> {
  return checkinCall(baseUrl, "/meeting-checkins/series", "GET", sessionToken);
}

/** A link for every series that has none, from its draft. */
export function createAllMeetingCheckinLinks(
  sessionToken: string,
  baseUrl: string,
): Promise<AuthResult<MeetingCheckinCreateAll>> {
  return checkinCall(baseUrl, "/meeting-checkins/links/all", "POST", sessionToken, {});
}

/** Attendance by series and by member over the last `weeks` weeks. */
export function fetchMeetingCheckinAttendance(
  weeks: number,
  sessionToken: string,
  baseUrl: string,
): Promise<AuthResult<MeetingCheckinAttendance>> {
  return checkinCall(
    baseUrl,
    `/meeting-checkins/attendance?weeks=${encodeURIComponent(String(weeks))}`,
    "GET",
    sessionToken,
  );
}

/** Say which member an unmatched check-in was; answers the day's refreshed overview. */
export function mapMeetingCheckin(
  checkinId: string,
  memberId: string,
  sessionToken: string,
  baseUrl: string,
): Promise<AuthResult<MeetingCheckinOverview>> {
  return checkinCall(
    baseUrl,
    `/meeting-checkins/${encodeURIComponent(checkinId)}/member`,
    "PUT",
    sessionToken,
    { member_id: memberId },
  );
}

/** Remove a check-in that should not be there; answers the day's refreshed overview. */
export function deleteMeetingCheckin(
  checkinId: string,
  sessionToken: string,
  baseUrl: string,
): Promise<AuthResult<MeetingCheckinOverview>> {
  return checkinCall(
    baseUrl,
    `/meeting-checkins/${encodeURIComponent(checkinId)}`,
    "DELETE",
    sessionToken,
  );
}

/** Move one meeting (day, time, Zoom room) or cancel it; answers the series' refreshed overview. */
export function setMeetingCheckinException(
  input: MeetingCheckinExceptionInput,
  sessionToken: string,
  baseUrl: string,
): Promise<AuthResult<MeetingCheckinOverview>> {
  return checkinCall(baseUrl, "/meeting-checkins/exceptions", "PUT", sessionToken, input);
}

/** Put one meeting back on its usual day and time. */
export function clearMeetingCheckinException(
  topic: string,
  occurrenceDate: string,
  sessionToken: string,
  baseUrl: string,
): Promise<AuthResult<MeetingCheckinOverview>> {
  return checkinCall(
    baseUrl,
    `/meeting-checkins/exceptions?series=${encodeURIComponent(topic)}&date=${encodeURIComponent(occurrenceDate)}`,
    "DELETE",
    sessionToken,
  );
}

/** Read the lab calendar against every link: apply clear moves, flag the rest. */
export function syncMeetingCheckins(
  sessionToken: string,
  baseUrl: string,
): Promise<AuthResult<MeetingCheckinSyncResult>> {
  return checkinCall(baseUrl, "/meeting-checkins/sync", "POST", sessionToken, {});
}

// ---------------------------------------------------------------------------
// Attendance nudges, and the notifications they leave behind
//
// Two audiences, two calls each. An admin previews who has missed the last two group meetings and
// then sends; a member reads what the lab has told them and marks it read. The member's half is
// strictly own-scope -- the service takes the member id from the session, so there is no parameter
// here that could ask for somebody else's.
// ---------------------------------------------------------------------------

export type MeetingAbsence = {
  member_id: string;
  name: string;
  /** The streak's meetings. The preview sends them once, on `meetings`; filled in from there. */
  missed_meeting_ids?: string[];
  missed_topics: string[];
  reason: "invite" | "full_member";
};

export type MeetingAttendanceNudgePreview = {
  streak: number;
  meeting_label: string;
  meetings: Array<{ id: string; topic: string; started_at: string }>;
  absent: MeetingAbsence[];
  /** False when the calendar could not be read, so the audience is the roster's full members alone. */
  invite_resolved: boolean;
  audience_size: number;
};

export type MeetingAttendanceNudgeResult = {
  notified: string[];
  already_told: string[];
  slack_skipped: Array<{ member_id: string; reason: string }>;
  invite_resolved: boolean;
};

export async function fetchMeetingAttendanceNudges(
  sessionToken: string,
  baseUrl: string,
): Promise<AuthResult<MeetingAttendanceNudgePreview>> {
  const result = await authedJson(baseUrl, "/meetings/attendance-nudges", "GET", sessionToken);
  if ("unreachable" in result) {
    return { ok: false, kind: "unreachable" };
  }
  if (!result.response.ok) {
    return { ok: false, ...calendarFailure(result.response, result.body) };
  }
  if (!result.body) {
    return { ok: true, value: result.body as MeetingAttendanceNudgePreview };
  }
  const preview = result.body as Omit<MeetingAttendanceNudgePreview, "absent"> & {
    absent: Array<Omit<MeetingAbsence, "missed_topics"> & { missed_topics?: string[] }>;
  };
  // A row is only ever a member who missed every meeting in the streak, so its missed topics are
  // the streak's own. An older service still sends them per row, and those are kept.
  const streakTopics = (preview.meetings ?? []).map((meeting) => meeting.topic);
  return {
    ok: true,
    value: {
      ...preview,
      absent: (preview.absent ?? []).map((row) => ({
        ...row,
        missed_topics: row.missed_topics ?? streakTopics,
      })),
    },
  };
}

export async function sendMeetingAttendanceNudges(
  sessionToken: string,
  baseUrl: string,
): Promise<AuthResult<MeetingAttendanceNudgeResult>> {
  const result = await authedJson(baseUrl, "/meetings/attendance-nudges", "POST", sessionToken, {});
  if ("unreachable" in result) {
    return { ok: false, kind: "unreachable" };
  }
  if (!result.response.ok) {
    return { ok: false, ...calendarFailure(result.response, result.body) };
  }
  return { ok: true, value: result.body as MeetingAttendanceNudgeResult };
}
