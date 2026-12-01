// The check-in window for meetings that shift: one week moved or cancelled, a permanent change of
// weekday or time, and a wall-clock start that holds across the Toronto DST changes.
import { describe, expect, it } from "vitest";
import type {
  AdminBotMeetingCheckinException,
  AdminBotMeetingCheckinLink,
} from "../../contracts/meeting-checkins.js";
import {
  checkinMoment,
  checkinWindow,
  isMeetingDay,
  meetingDaysBetween,
  occurrencesBetween,
  zonedInstant,
} from "./checkin-window.js";

const BASE: AdminBotMeetingCheckinLink = {
  id: "abcdefghij",
  series_key: "weekly lab meeting",
  topic: "Weekly Lab Meeting",
  zoom_join_url: "https://zoom.us/j/1234567890",
  weekday: 1,
  weekdays: [1],
  every_weeks: 1,
  time: "10:00",
  timezone: "America/Toronto",
  window_before_min: 10,
  window_after_min: 5,
  created_by: "zhijing",
  created_at: "2026-11-01T00:00:00.000Z",
  updated_at: "2026-11-01T00:00:00.000Z",
};

function withExceptions(
  ...exceptions: Array<Partial<AdminBotMeetingCheckinException> & { occurrence_date: string }>
): AdminBotMeetingCheckinLink {
  return {
    ...BASE,
    exceptions: exceptions.map(
      (entry): AdminBotMeetingCheckinException =>
        Object.assign(
          {
            kind: "moved" as const,
            source: "admin" as const,
            created_by: "zhijing",
            created_at: "2026-11-01T00:00:00.000Z",
          },
          entry,
        ),
    ),
  };
}

describe("check-in window for meetings that shift", () => {
  it("moves one Monday to Tuesday 11:00: the old slot says where, the new one records", () => {
    const link = withExceptions({
      occurrence_date: "2026-12-07",
      date: "2026-12-08",
      time: "11:00",
      zoom_join_url: "https://zoom.us/j/9999999999",
    });
    // Monday 7 Dec 10:00 Toronto (EST) = 15:00Z: nothing to record, and the page says where it went.
    const monday = new Date("2026-12-07T15:00:00.000Z");
    expect(checkinWindow(monday, link)).toMatchObject({
      state: "moved",
      occurrence_date: "2026-12-07",
      to: { date: "2026-12-08", weekday: 2, time: "11:00", starts_at: "2026-12-08T16:00:00.000Z" },
    });
    expect(checkinMoment(monday, link)).toBeNull();
    // Tuesday 11:00 records against Monday's meeting, in the moved room.
    const tuesday = new Date("2026-12-08T16:02:00.000Z");
    expect(checkinWindow(tuesday, link)).toMatchObject({
      state: "open",
      occurrence_date: "2026-12-07",
      status: "on_time",
      time: "11:00",
      moved_from: "2026-12-07",
      zoom_join_url: "https://zoom.us/j/9999999999",
    });
    expect(checkinMoment(tuesday, link)?.occurrence_date).toBe("2026-12-07");
    // Attendance still counts one meeting that week, by its scheduled day.
    expect(meetingDaysBetween("2026-12-01", "2026-12-13", link)).toEqual(["2026-12-07"]);
    expect(occurrencesBetween("2026-12-01", "2026-12-13", link)[0]).toMatchObject({
      date: "2026-12-08",
      time: "11:00",
      moved: true,
    });
  });

  it("moves one meeting from 10:00 to 11:00 the same day", () => {
    const link = withExceptions({ occurrence_date: "2026-12-07", time: "11:00" });
    // 10:00 is now early: check-in opens 10:50, and the slot is marked as moved.
    expect(checkinWindow(new Date("2026-12-07T15:00:00.000Z"), link)).toMatchObject({
      state: "early",
      opens_at: "10:50",
      time: "11:00",
      moved_from: "2026-12-07",
    });
    expect(checkinMoment(new Date("2026-12-07T15:00:00.000Z"), link)).toBeNull();
    expect(checkinWindow(new Date("2026-12-07T16:04:00.000Z"), link)).toMatchObject({
      state: "open",
      status: "on_time",
    });
  });

  it("cancels one week: nothing recorded, and the week drops out of attendance", () => {
    const link = withExceptions({ occurrence_date: "2026-12-07", kind: "cancelled" });
    const monday = new Date("2026-12-07T15:00:00.000Z");
    expect(checkinWindow(monday, link)).toMatchObject({
      state: "cancelled",
      occurrence_date: "2026-12-07",
      next: { date: "2026-12-14", time: "10:00" },
    });
    expect(checkinMoment(monday, link)).toBeNull();
    expect(meetingDaysBetween("2026-11-30", "2026-12-14", link)).toEqual([
      "2026-11-30",
      "2026-12-14",
    ]);
  });

  it("keeps past meetings on the old schedule after a permanent change", () => {
    const link: AdminBotMeetingCheckinLink = {
      ...BASE,
      weekday: 3,
      weekdays: [3],
      time: "14:00",
      history: [
        {
          until: "2026-12-09",
          weekday: 1,
          weekdays: [1],
          every_weeks: 1,
          time: "10:00",
          timezone: "America/Toronto",
        },
      ],
    };
    expect(isMeetingDay("2026-11-30", 1, link)).toBe(true);
    expect(isMeetingDay("2026-12-07", 1, link)).toBe(true);
    expect(isMeetingDay("2026-12-14", 1, link)).toBe(false);
    expect(isMeetingDay("2026-12-09", 3, link)).toBe(true);
    expect(meetingDaysBetween("2026-11-30", "2026-12-16", link)).toEqual([
      "2026-11-30",
      "2026-12-07",
      "2026-12-09",
      "2026-12-16",
    ]);
    // The old Monday slot is now just a day off; Wednesday 14:00 records.
    expect(checkinWindow(new Date("2026-12-14T15:00:00.000Z"), link).state).toBe("off");
    expect(checkinWindow(new Date("2026-12-16T19:00:00.000Z"), link)).toMatchObject({
      state: "open",
      occurrence_date: "2026-12-16",
    });
  });

  it("holds 10:00 Toronto across both DST changes", () => {
    // Daylight time starts Sunday 14 March 2027 (UTC-5 to UTC-4) and ends Sunday 7 November.
    expect(zonedInstant("2027-03-08", 600, "America/Toronto").toISOString()).toBe(
      "2027-03-08T15:00:00.000Z",
    );
    expect(zonedInstant("2027-03-15", 600, "America/Toronto").toISOString()).toBe(
      "2027-03-15T14:00:00.000Z",
    );
    expect(zonedInstant("2027-11-01", 600, "America/Toronto").toISOString()).toBe(
      "2027-11-01T14:00:00.000Z",
    );
    expect(zonedInstant("2027-11-08", 600, "America/Toronto").toISOString()).toBe(
      "2027-11-08T15:00:00.000Z",
    );
    // A check-in at 10:02 on the first Monday of daylight time is on time, not an hour off.
    expect(checkinWindow(new Date("2027-03-15T14:02:00.000Z"), BASE)).toMatchObject({
      state: "open",
      status: "on_time",
      occurrence_date: "2027-03-15",
      starts_at: "2027-03-15T14:00:00.000Z",
    });
    // 15:02Z that day is 11:02 local: late, as it should be.
    expect(checkinWindow(new Date("2027-03-15T15:02:00.000Z"), BASE)).toMatchObject({
      status: "late",
    });
    // The Friday before, the page's next meeting carries the shifted instant for other zones.
    expect(checkinWindow(new Date("2027-03-12T15:00:00.000Z"), BASE)).toMatchObject({
      state: "off",
      next: { date: "2027-03-15", starts_at: "2027-03-15T14:00:00.000Z" },
    });
    // And back again in November.
    expect(checkinWindow(new Date("2027-11-08T15:01:00.000Z"), BASE)).toMatchObject({
      state: "open",
      status: "on_time",
    });
  });
});
