import type { DatabaseSync } from "node:sqlite";
import type {
  AdminBotMeetingCheckin,
  AdminBotMeetingCheckinCalendar,
  AdminBotMeetingCheckinException,
  AdminBotMeetingCheckinLink,
  AdminBotMeetingCheckinScheduleEra,
} from "../contracts/meeting-checkins.js";

/**
 * Meeting check-in links and the check-ins made through them (contracts/meeting-checkins.ts).
 *
 * One link per series, so `series_key` is unique and saving a link for a series replaces it in
 * place -- the token stays, which is what keeps a link already pasted into a calendar invite
 * working when an admin changes the Zoom address behind it.
 *
 * A check-in is unique per link, day and person (`person_key`: the member id, or the normalized
 * name for someone unmatched), so a double click or a reload is one row, not two.
 */
export function ensureMeetingCheckinSchema(db: DatabaseSync): void {
  db.exec(`CREATE TABLE IF NOT EXISTS adminbot_meeting_checkin_links (
    id TEXT PRIMARY KEY,
    series_key TEXT NOT NULL UNIQUE,
    topic TEXT NOT NULL,
    zoom_join_url TEXT NOT NULL,
    weekday INTEGER NOT NULL,
    time TEXT NOT NULL,
    timezone TEXT NOT NULL,
    window_before_min INTEGER NOT NULL,
    window_after_min INTEGER NOT NULL,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS adminbot_meeting_checkins (
    id TEXT PRIMARY KEY,
    link_id TEXT NOT NULL,
    occurrence_date TEXT NOT NULL,
    person_key TEXT NOT NULL,
    display_name TEXT NOT NULL,
    member_id TEXT,
    status TEXT NOT NULL,
    checked_in_at TEXT NOT NULL,
    UNIQUE (link_id, occurrence_date, person_key)
  )`);
  // Columns added after the first release: several weekdays, every-other-week series, and how
  // somebody checked in. Older rows read back as weekly on their single weekday.
  addMissingColumns(db, "adminbot_meeting_checkin_links", {
    weekdays: "TEXT",
    every_weeks: "INTEGER NOT NULL DEFAULT 1",
    anchor_date: "TEXT",
    // One-off moves and cancellations, and the schedules before a permanent change (JSON).
    exceptions: "TEXT",
    history: "TEXT",
    // The lab calendar series the link follows (JSON), absent for a link kept by hand.
    calendar: "TEXT",
  });
  addMissingColumns(db, "adminbot_meeting_checkins", {
    via: "TEXT",
    location: "TEXT",
    email: "TEXT",
  });
}

function addMissingColumns(db: DatabaseSync, table: string, columns: Record<string, string>): void {
  const present = new Set(
    (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((row) => row.name),
  );
  for (const [name, type] of Object.entries(columns)) {
    if (!present.has(name)) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);
    }
  }
}

export function saveMeetingCheckinLink(db: DatabaseSync, link: AdminBotMeetingCheckinLink): void {
  db.prepare(
    `INSERT INTO adminbot_meeting_checkin_links
      (id, series_key, topic, zoom_join_url, weekday, time, timezone, window_before_min,
       window_after_min, created_by, created_at, updated_at, weekdays, every_weeks, anchor_date,
       exceptions, history, calendar)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       series_key = excluded.series_key,
       topic = excluded.topic,
       zoom_join_url = excluded.zoom_join_url,
       weekday = excluded.weekday,
       time = excluded.time,
       timezone = excluded.timezone,
       window_before_min = excluded.window_before_min,
       window_after_min = excluded.window_after_min,
       updated_at = excluded.updated_at,
       weekdays = excluded.weekdays,
       every_weeks = excluded.every_weeks,
       anchor_date = excluded.anchor_date,
       exceptions = excluded.exceptions,
       history = excluded.history,
       calendar = excluded.calendar`,
  ).run(
    link.id,
    link.series_key,
    link.topic,
    link.zoom_join_url,
    link.weekday,
    link.time,
    link.timezone,
    link.window_before_min,
    link.window_after_min,
    link.created_by,
    link.created_at,
    link.updated_at,
    JSON.stringify(link.weekdays),
    link.every_weeks,
    link.anchor_date ?? null,
    link.exceptions?.length ? JSON.stringify(link.exceptions) : null,
    link.history?.length ? JSON.stringify(link.history) : null,
    link.calendar ? JSON.stringify(link.calendar) : null,
  );
}

function calendarFromRow(value: unknown): AdminBotMeetingCheckinCalendar | undefined {
  if (typeof value !== "string" || !value) {
    return undefined;
  }
  try {
    const parsed = JSON.parse(value) as AdminBotMeetingCheckinCalendar | null;
    return typeof parsed?.series_id === "string" ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/** A JSON array column, or undefined when it is empty or unreadable. */
function arrayFromRow(value: unknown): unknown[] | undefined {
  if (typeof value !== "string" || !value) {
    return undefined;
  }
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) && parsed.length ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function weekdaysFromRow(value: unknown, fallback: number): number[] {
  if (typeof value === "string" && value) {
    try {
      const parsed: unknown = JSON.parse(value);
      if (Array.isArray(parsed) && parsed.length && parsed.every(Number.isInteger)) {
        return parsed as number[];
      }
    } catch {
      // A malformed column falls back to the single weekday it was saved with.
    }
  }
  return [fallback];
}

function linkFromRow(row: Record<string, unknown>): AdminBotMeetingCheckinLink {
  const link: AdminBotMeetingCheckinLink = {
    id: String(row.id),
    series_key: String(row.series_key),
    topic: String(row.topic),
    zoom_join_url: String(row.zoom_join_url),
    weekday: Number(row.weekday),
    time: String(row.time),
    timezone: String(row.timezone),
    window_before_min: Number(row.window_before_min),
    window_after_min: Number(row.window_after_min),
    created_by: String(row.created_by),
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
    weekdays: weekdaysFromRow(row.weekdays, Number(row.weekday)),
    every_weeks: Number(row.every_weeks) === 2 ? 2 : 1,
    ...(typeof row.anchor_date === "string" && row.anchor_date
      ? { anchor_date: row.anchor_date }
      : {}),
  };
  const exceptions = arrayFromRow(row.exceptions) as AdminBotMeetingCheckinException[] | undefined;
  const calendar = calendarFromRow(row.calendar);
  const history = arrayFromRow(row.history) as AdminBotMeetingCheckinScheduleEra[] | undefined;
  return {
    ...link,
    ...(exceptions ? { exceptions } : {}),
    ...(history ? { history } : {}),
    ...(calendar ? { calendar } : {}),
  };
}

export function listMeetingCheckinLinks(db: DatabaseSync): AdminBotMeetingCheckinLink[] {
  return (
    db.prepare("SELECT * FROM adminbot_meeting_checkin_links ORDER BY topic, id").all() as Record<
      string,
      unknown
    >[]
  ).map(linkFromRow);
}

export function getMeetingCheckinLink(
  db: DatabaseSync,
  id: string,
): AdminBotMeetingCheckinLink | undefined {
  const row = db.prepare("SELECT * FROM adminbot_meeting_checkin_links WHERE id = ?").get(id);
  return row ? linkFromRow(row as Record<string, unknown>) : undefined;
}

export function getMeetingCheckinLinkBySeries(
  db: DatabaseSync,
  seriesKey: string,
): AdminBotMeetingCheckinLink | undefined {
  const row = db
    .prepare("SELECT * FROM adminbot_meeting_checkin_links WHERE series_key = ?")
    .get(seriesKey);
  return row ? linkFromRow(row as Record<string, unknown>) : undefined;
}

/** False when this person already checked in that day; the first row stands. */
export function insertMeetingCheckin(
  db: DatabaseSync,
  checkin: AdminBotMeetingCheckin,
  personKey: string,
): boolean {
  return (
    db
      .prepare(
        `INSERT INTO adminbot_meeting_checkins
          (id, link_id, occurrence_date, person_key, display_name, member_id, status,
           checked_in_at, via, location, email)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(link_id, occurrence_date, person_key) DO NOTHING`,
      )
      .run(
        checkin.id,
        checkin.link_id,
        checkin.occurrence_date,
        personKey,
        checkin.display_name,
        checkin.member_id ?? null,
        checkin.status,
        checkin.checked_in_at,
        checkin.via ?? null,
        checkin.location ? JSON.stringify(checkin.location) : null,
        checkin.email ?? null,
      ).changes > 0
  );
}

function checkinFromRow(row: Record<string, unknown>): AdminBotMeetingCheckin {
  return {
    id: String(row.id),
    link_id: String(row.link_id),
    occurrence_date: String(row.occurrence_date),
    display_name: String(row.display_name),
    ...(typeof row.email === "string" && row.email ? { email: row.email } : {}),
    ...(typeof row.member_id === "string" && row.member_id ? { member_id: row.member_id } : {}),
    status: row.status === "late" ? "late" : "on_time",
    checked_in_at: String(row.checked_in_at),
    ...(row.via === "account" || row.via === "email" || row.via === "name" ? { via: row.via } : {}),
    ...(typeof row.location === "string" && row.location
      ? { location: JSON.parse(row.location) as AdminBotMeetingCheckin["location"] }
      : {}),
  };
}

/** One day's check-ins, earliest first. */
export function listMeetingCheckins(
  db: DatabaseSync,
  linkId: string,
  occurrenceDate: string,
): AdminBotMeetingCheckin[] {
  return (
    db
      .prepare(
        `SELECT * FROM adminbot_meeting_checkins
         WHERE link_id = ? AND occurrence_date = ?
         ORDER BY checked_in_at, id`,
      )
      .all(linkId, occurrenceDate) as Record<string, unknown>[]
  ).map(checkinFromRow);
}

/** Every check-in on a link from `fromDate` on, oldest first. */
export function listMeetingCheckinsSince(
  db: DatabaseSync,
  linkId: string,
  fromDate: string,
): AdminBotMeetingCheckin[] {
  return (
    db
      .prepare(
        `SELECT * FROM adminbot_meeting_checkins
         WHERE link_id = ? AND occurrence_date >= ?
         ORDER BY occurrence_date, checked_in_at, id`,
      )
      .all(linkId, fromDate) as Record<string, unknown>[]
  ).map(checkinFromRow);
}

export function getMeetingCheckin(
  db: DatabaseSync,
  id: string,
): AdminBotMeetingCheckin | undefined {
  const row = db.prepare("SELECT * FROM adminbot_meeting_checkins WHERE id = ?").get(id);
  return row ? checkinFromRow(row as Record<string, unknown>) : undefined;
}

/**
 * An admin saying who an unmatched name is. If that member already has a row for the day, the
 * unmatched one is the duplicate and is dropped; otherwise it takes the member's key.
 */
export function mapMeetingCheckin(db: DatabaseSync, id: string, memberId: string): boolean {
  const row = getMeetingCheckin(db, id);
  if (!row) {
    return false;
  }
  const taken = db
    .prepare(
      `SELECT 1 FROM adminbot_meeting_checkins
       WHERE link_id = ? AND occurrence_date = ? AND person_key = ? AND id <> ?`,
    )
    .get(row.link_id, row.occurrence_date, memberId, id);
  if (taken) {
    db.prepare("DELETE FROM adminbot_meeting_checkins WHERE id = ?").run(id);
    return true;
  }
  db.prepare("UPDATE adminbot_meeting_checkins SET member_id = ?, person_key = ? WHERE id = ?").run(
    memberId,
    memberId,
    id,
  );
  return true;
}

export function deleteMeetingCheckin(db: DatabaseSync, id: string): boolean {
  return db.prepare("DELETE FROM adminbot_meeting_checkins WHERE id = ?").run(id).changes > 0;
}
