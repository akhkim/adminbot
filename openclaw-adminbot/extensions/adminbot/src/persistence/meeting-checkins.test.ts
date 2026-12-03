import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import {
  ensureMeetingCheckinSchema,
  insertMeetingCheckin,
  listMeetingCheckins,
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
