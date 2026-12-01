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
  /** 0 Sunday .. 6 Saturday, in `timezone`. */
  weekday: number;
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
};

export type AdminBotMeetingCheckinStatus = "on_time" | "late";

/** One person checking in to one day's meeting. */
export type AdminBotMeetingCheckin = {
  id: string;
  link_id: string;
  /** The meeting's local day, "YYYY-MM-DD" in the link's timezone. */
  occurrence_date: string;
  /** What they typed, trimmed. */
  display_name: string;
  /** Set when the name resolved to one member, by name match or by an admin mapping it. */
  member_id?: string;
  status: AdminBotMeetingCheckinStatus;
  checked_in_at: string;
};

export const ADMINBOT_CHECKIN_WINDOW_BEFORE_MIN = 10;
export const ADMINBOT_CHECKIN_WINDOW_AFTER_MIN = 5;
/** What a typed name may be. Longer than any real name, short enough to keep junk bounded. */
export const ADMINBOT_CHECKIN_NAME_MAX = 80;
/** One day's check-ins per link. Far above any lab meeting; a ceiling on a public write. */
export const ADMINBOT_CHECKIN_DAILY_CAP = 300;
