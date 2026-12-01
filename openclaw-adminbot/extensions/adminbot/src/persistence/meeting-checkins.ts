import type { DatabaseSync } from "node:sqlite";
import type {
  AdminBotMeetingCheckin,
  AdminBotMeetingCheckinLink,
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
}

export function saveMeetingCheckinLink(db: DatabaseSync, link: AdminBotMeetingCheckinLink): void {
  db.prepare(
    `INSERT INTO adminbot_meeting_checkin_links
      (id, series_key, topic, zoom_join_url, weekday, time, timezone, window_before_min,
       window_after_min, created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       series_key = excluded.series_key,
       topic = excluded.topic,
       zoom_join_url = excluded.zoom_join_url,
       weekday = excluded.weekday,
       time = excluded.time,
       timezone = excluded.timezone,
       window_before_min = excluded.window_before_min,
       window_after_min = excluded.window_after_min,
       updated_at = excluded.updated_at`,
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
  );
}

function linkFromRow(row: Record<string, unknown>): AdminBotMeetingCheckinLink {
  return {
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
  };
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
           checked_in_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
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
      ).changes > 0
  );
}

function checkinFromRow(row: Record<string, unknown>): AdminBotMeetingCheckin {
  return {
    id: String(row.id),
    link_id: String(row.link_id),
    occurrence_date: String(row.occurrence_date),
    display_name: String(row.display_name),
    ...(typeof row.member_id === "string" && row.member_id ? { member_id: row.member_id } : {}),
    status: row.status === "late" ? "late" : "on_time",
    checked_in_at: String(row.checked_in_at),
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
