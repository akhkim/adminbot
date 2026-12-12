import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import {
  ensureMeetingCheckinSchema,
  getMeetingCheckinLink,
  insertMeetingCheckin,
  listMeetingCheckins,
  saveMeetingCheckinLink,
} from "./meeting-checkins.js";

describe("meeting check-in location storage", () => {
  it("adds the location column to an existing table and reads consented coordinates", () => {
    const db = new DatabaseSync(":memory:");
    try {
      db.exec(`CREATE TABLE adminbot_meeting_checkins (
        id TEXT PRIMARY KEY, link_id TEXT NOT NULL, occurrence_date TEXT NOT NULL,
        person_key TEXT NOT NULL, display_name TEXT NOT NULL, member_id TEXT,
        status TEXT NOT NULL, checked_in_at TEXT NOT NULL,
        UNIQUE (link_id, occurrence_date, person_key)
      )`);
      ensureMeetingCheckinSchema(db);
      expect(
        insertMeetingCheckin(
          db,
          {
            id: "chk_1",
            link_id: "link",
            occurrence_date: "2026-12-09",
            display_name: "Ada Lovelace",
            member_id: "ada",
            status: "on_time",
            checked_in_at: "2026-12-09T19:00:00Z",
            via: "account",
            location: { latitude: 43.6629, longitude: -79.3957, accuracy_m: 25 },
          },
          "ada",
        ),
      ).toBe(true);
      expect(listMeetingCheckins(db, "link", "2026-12-09")[0]?.location).toEqual({
        latitude: 43.6629,
        longitude: -79.3957,
        accuracy_m: 25,
      });
    } finally {
      db.close();
    }
  });
});

describe("the calendar series a link follows", () => {
  const link = {
    id: "k3Xy9QaBcd",
    series_key: "monday lab meeting",
    topic: "Monday Lab Meeting",
    zoom_join_url: "https://example.zoom.us/j/1111111111",
    weekday: 1,
    weekdays: [1],
    every_weeks: 1 as const,
    time: "09:30",
    timezone: "America/Toronto",
    window_before_min: 10,
    window_after_min: 10,
    created_by: "ada",
    created_at: "2026-12-01T00:00:00.000Z",
    updated_at: "2026-12-01T00:00:00.000Z",
  };
  const calendar = {
    series_id: "monmeet",
    title: "Monday Lab Meeting",
    following: true,
    invite: "current" as const,
  };

  it("is kept, changed and dropped with the link", () => {
    const db = new DatabaseSync(":memory:");
    try {
      ensureMeetingCheckinSchema(db);
      saveMeetingCheckinLink(db, { ...link, calendar });
      expect(getMeetingCheckinLink(db, link.id)?.calendar).toEqual(calendar);
      saveMeetingCheckinLink(db, { ...link, calendar: { ...calendar, following: false } });
      expect(getMeetingCheckinLink(db, link.id)?.calendar?.following).toBe(false);
      saveMeetingCheckinLink(db, link);
      expect(getMeetingCheckinLink(db, link.id)).not.toHaveProperty("calendar");
    } finally {
      db.close();
    }
  });

  it("leaves links from before the column as ones kept by hand", () => {
    const db = new DatabaseSync(":memory:");
    try {
      ensureMeetingCheckinSchema(db);
      saveMeetingCheckinLink(db, link);
      db.exec("ALTER TABLE adminbot_meeting_checkin_links DROP COLUMN calendar");
      ensureMeetingCheckinSchema(db);
      expect(getMeetingCheckinLink(db, link.id)).toEqual(link);
    } finally {
      db.close();
    }
  });
});
