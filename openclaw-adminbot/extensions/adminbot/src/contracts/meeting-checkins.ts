// The meeting check-in link: a short AdminBot address that stands in front of a Zoom link.
//
// Someone opens it, types their name, is recorded as there, and is sent on to Zoom. It counts who
// arrived around the start -- it says nothing about how long anyone stayed, which is what the
// participant report and the recording are for.
//
// A link belongs to a series (the meeting's topic), not to one meeting record: records are filed
// after a meeting ends, from the Zoom notice, so there is nothing to attach a check-in to while
// people are actually joining. Check-ins are kept per local meeting day and folded into whichever
// record of that series lands on that day.

/** A series' check-in link. `id` is the short token in `/m/<id>`. */
export type AdminBotMeetingCheckinLink = {
  id: string;
  /** `meetingSeriesKey(topic)`: what ties the link to the series' records. */
  series_key: string;
  topic: string;
  /** Where a visitor is sent. Never sent to anyone before they have checked in. */
  zoom_join_url: string;
  /** The first of `weekdays`; kept for callers written before a link could meet on several days. */
  weekday: number;
  /** Every weekday the series meets, 0 Sunday .. 6 Saturday, in `timezone`. Sorted, at least one. */
  weekdays: number[];
  /** 1 every week, 2 every other week. */
  every_weeks: AdminBotMeetingCheckinCadence;
  /**
   * For `every_weeks: 2`, "YYYY-MM-DD" of any day in a week the series meets. Weeks run Monday to
   * Sunday in `timezone`; a week an even number of weeks from this one is a meeting week.
   */
  anchor_date?: string;
  /** "HH:MM", 24-hour, in `timezone`. */
  time: string;
  timezone: string;
  /** Minutes before the start a check-in counts as on time. */
  window_before_min: number;
  /** Minutes after the start a check-in still counts as on time. */
  window_after_min: number;
  created_by: string;
  created_at: string;
  updated_at: string;
  /**
   * One-off changes to single meetings, keyed by the day the meeting was scheduled for: moved to
   * another day or time (and possibly another Zoom room), or cancelled. Absent when there are none.
   */
  exceptions?: AdminBotMeetingCheckinException[];
  /**
   * Schedules the series had before a permanent change, oldest first. Each applies to days before
   * its `until`; the link's own fields apply from the last `until` on. Absent when it never changed.
   */
  history?: AdminBotMeetingCheckinScheduleEra[];
  /** The lab calendar series this link follows. Absent on a link an admin keeps by hand. */
  calendar?: AdminBotMeetingCheckinCalendar;
};

/** How a link is tied to a recurring meeting on the lab calendar. */
export type AdminBotMeetingCheckinCalendar = {
  /** The series' id without the suffixes Google adds to its instances and splits. */
  series_id: string;
  /** The meeting's title on the calendar, which may differ from its recordings' topic. */
  title: string;
  /**
   * False while the calendar cannot decide the schedule: the series is gone, or repeats in a way a
   * link cannot follow. The link then keeps what it had and an admin may edit it by hand.
   */
  following: boolean;
  /** The last meeting's day ("YYYY-MM-DD") when the calendar series ends; nothing happens after. */
  last_date?: string;
  /** Whether every upcoming invite was last seen carrying the check-in link. */
  invite: "off" | "current" | "waiting";
};

/** What one automatic pass over the lab calendar found, for the admin's Meetings page. */
export type AdminBotMeetingCheckinCalendarReport = {
  checked_at: string;
  calendar: "read" | "unavailable";
  /** Links made and links changed in this pass. */
  created: number;
  updated: number;
  invites: {
    /** `waiting`: switched on, but the public address is not serving the check-in page. */
    state: "off" | "on" | "waiting";
    written: number;
    failed: number;
  };
  /** What an admin should look at. Nothing is guessed or written for these. */
  problems: { topic: string; message: string }[];
};

export type AdminBotMeetingCheckinCadence = 1 | 2;

/** The schedule fields of a link, as they were before a permanent change. */
export type AdminBotMeetingCheckinScheduleEra = {
  /** "YYYY-MM-DD", exclusive: the first day the next schedule applied. */
  until: string;
  weekday: number;
  weekdays: number[];
  every_weeks: AdminBotMeetingCheckinCadence;
  anchor_date?: string;
  time: string;
  timezone: string;
};

/**
 * One meeting of a series that does not happen as scheduled.
 *
 * `occurrence_date` is the day it was scheduled for and stays the meeting's name: check-ins at the
 * new day and time are recorded against it, so "this week's meeting" is one row in attendance
 * wherever it ended up. `moved` gives the new local day and/or time (either may be unchanged) and
 * optionally another Zoom address; `cancelled` means nobody is expected that week.
 */
export type AdminBotMeetingCheckinException = {
  occurrence_date: string;
  kind: "moved" | "cancelled";
  /** For `moved`: the new local day, "YYYY-MM-DD". */
  date?: string;
  /** For `moved`: the new start, "HH:MM" in the link's timezone. */
  time?: string;
  /** For `moved`: a different Zoom room for that one meeting. */
  zoom_join_url?: string;
  /** An admin set it, or it was read from the lab calendar (and may be replaced by a later read). */
  source: "admin" | "calendar";
  created_by: string;
  created_at: string;
};

export type AdminBotMeetingCheckinStatus = "on_time" | "late";

/**
 * How the person said who they are: signed in to AdminBot (the session cookie), by email, or by
 * typing a name. Only the first is proof; the other two are what they say.
 */
export type AdminBotMeetingCheckinVia = "account" | "email" | "name";

/** Coordinates voluntarily shared by the browser; useful context, not identity proof. */
export type AdminBotMeetingCheckinLocation = {
  latitude: number;
  longitude: number;
  accuracy_m: number;
};

/** One person checking in to one day's meeting. */
export type AdminBotMeetingCheckin = {
  id: string;
  link_id: string;
  /** The meeting's local day, "YYYY-MM-DD" in the link's timezone. */
  occurrence_date: string;
  /** What they typed, trimmed. */
  display_name: string;
  /** The email a guest typed with their name, lowercased. */
  email?: string;
  /** Set when the name resolved to one member, by name match or by an admin mapping it. */
  member_id?: string;
  status: AdminBotMeetingCheckinStatus;
  checked_in_at: string;
  /** Absent on check-ins made before the page offered more than a name. */
  via?: AdminBotMeetingCheckinVia;
  location?: AdminBotMeetingCheckinLocation;
};

/**
 * Where a link stands at a moment, which is what the public page shows.
 *
 * `open`: a check-in now is recorded, as `status`. `early`: today is a meeting day but the window
 * has not opened -- nothing is recorded yet. `off`: not a meeting day (another weekday, or the off
 * week of an every-other-week series). Every state carries the next opening, when there is one.
 */
export type AdminBotMeetingCheckinWindow =
  | ({
      state: "open";
      occurrence_date: string;
      status: AdminBotMeetingCheckinStatus;
      /** "HH:MM" the window opened and on-time ends, on the meeting's clock. */
      opens_at: string;
      on_time_until: string;
    } & AdminBotMeetingCheckinWindowDetail)
  | ({
      state: "early";
      occurrence_date: string;
      opens_at: string;
      on_time_until: string;
    } & AdminBotMeetingCheckinWindowDetail)
  | {
      state: "off";
      /** The next meeting day, or null when none falls in the next eight weeks. */
      next: AdminBotMeetingCheckinNext | null;
    }
  | {
      /** Today's meeting was cancelled. */
      state: "cancelled";
      occurrence_date: string;
      next: AdminBotMeetingCheckinNext | null;
    }
  | {
      /** Today's meeting was moved to another day; nothing is recorded at the old slot. */
      state: "moved";
      occurrence_date: string;
      to: AdminBotMeetingCheckinNext;
    };

/**
 * The next meeting: its local day, start and window opening on the series' clock, and the instant
 * it starts (so a page can show it on the viewer's own clock).
 */
export type AdminBotMeetingCheckinNext = {
  date: string;
  weekday: number;
  opens_at: string;
  /** "HH:MM" on the series' clock. Absent on links written before meetings could move. */
  time?: string;
  /** ISO instant of the start. */
  starts_at?: string;
  /** Set when this meeting was moved: the day it was scheduled for. */
  moved_from?: string;
};

/**
 * Extra detail on an `open` or `early` window: the meeting's start on the series' clock and as an
 * instant, and, when this meeting was moved, the day it was scheduled for and any Zoom room set
 * for it alone.
 */
export type AdminBotMeetingCheckinWindowDetail = {
  time?: string;
  starts_at?: string;
  moved_from?: string;
  zoom_join_url?: string;
};

/** One series' check-ins over a stretch of meeting days, for the admin attendance summary. */
export type AdminBotMeetingCheckinSeriesSummary = {
  link_id: string;
  topic: string;
  /** Meeting days in the stretch on which anybody checked in, oldest first. */
  meeting_dates: string[];
  checkins: number;
  on_time: number;
  late: number;
  /** Check-ins no member was matched to yet. */
  unmatched: number;
};

/** One lab member across every series they are counted for. */
export type AdminBotMeetingCheckinMemberSummary = {
  member_id: string;
  name: string;
  /** Meetings they were counted for: the group meeting always, other series once they came. */
  expected: number;
  attended: number;
  late: number;
  /** attended / expected, 0..1; null when nothing was expected. */
  rate: number | null;
  /** Their last meetings, oldest first, for a dot row. */
  recent: { date: string; topic: string; status: AdminBotMeetingCheckinStatus | "missed" }[];
};

export type AdminBotMeetingCheckinAttendance = {
  /** First day counted, "YYYY-MM-DD". */
  since: string;
  weeks: number;
  series: AdminBotMeetingCheckinSeriesSummary[];
  members: AdminBotMeetingCheckinMemberSummary[];
};

/**
 * Every recorded series with its check-in link, or a draft of one worked out from its recordings
 * for an admin to confirm: the weekdays and start it usually has, and a Zoom address read from the
 * recordings' meeting id when there is one (without the passcode, which a Zoom notice does not
 * carry -- so `zoom_from_recording` says to check it).
 */
export type AdminBotMeetingCheckinSetupRow = {
  series_key: string;
  topic: string;
  count: number;
  link: AdminBotMeetingCheckinLink | null;
  draft: {
    weekdays: number[];
    time: string;
    timezone: string;
    every_weeks: AdminBotMeetingCheckinCadence;
    anchor_date?: string;
    zoom_join_url?: string;
    zoom_from_recording: boolean;
    /** Whether the schedule came from the lab's group meeting settings rather than recordings. */
    from_group_meeting: boolean;
  };
};

/** In every check-in page, so AdminBot can tell its own page from a login or an error page. */
export const ADMINBOT_CHECKIN_PAGE_MARK =
  '<meta name="generator" content="AdminBot meeting check-in">';

export const ADMINBOT_CHECKIN_WINDOW_BEFORE_MIN = 10;
export const ADMINBOT_CHECKIN_WINDOW_AFTER_MIN = 5;
/** What a typed name may be. Longer than any real name, short enough to keep junk bounded. */
export const ADMINBOT_CHECKIN_NAME_MAX = 80;
/**
 * One day's guest (typed) check-ins per link. Far above any lab meeting; a ceiling on a public
 * write. Signed-in members are never held back by it, so visitors cannot fill it to block them.
 */
export const ADMINBOT_CHECKIN_DAILY_CAP = 300;
