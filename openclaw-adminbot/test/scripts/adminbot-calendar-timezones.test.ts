import { describe, expect, it } from "vitest";
import { AIRPORT_TIME_ZONES, airportTimeZone } from "../../scripts/adminbot-airport-time-zones.js";
import {
  localTimesLines,
  parseWallClock,
  placeWallClock,
  resolveCalendarEvent,
  validTimeZone,
  zoneDisplayName,
  type ExtractedCalendarEvent,
} from "../../scripts/adminbot-calendar-timezones.js";

// Each fixture is what the email model returns for a forwarded itinerary or meeting note,
// including the mistakes it actually makes: a winter offset in late March, the departure city's
// offset on the arrival, a dropped "+1", a layover airport labelled with the destination's zone.
// Before this change those strings went to Google as written, and Google places an event by the
// offset, so each mistake was a flight at the wrong time behind a right-looking zone name.

const TORONTO = "America/Toronto";

function extracted(overrides: Partial<ExtractedCalendarEvent>): ExtractedCalendarEvent {
  return {
    summary: "Event",
    start: "",
    end: "",
    allDay: false,
    description: null,
    location: null,
    startTimeZone: null,
    endTimeZone: null,
    startAirport: null,
    endAirport: null,
    statedTimeZone: null,
    ...overrides,
  };
}

function instant(rfc3339: string): number {
  return Date.parse(rfc3339);
}

describe("flights", () => {
  it("Toronto → Zurich overnight: each end in its airport's zone, arrival the next local day", () => {
    const { event, confirmations } = resolveCalendarEvent(
      extracted({
        summary: "Flight YYZ → ZRH (Air Canada AC878)",
        start: "2027-01-15T18:15:00",
        end: "2027-01-16T08:00:00",
        startAirport: "YYZ",
        endAirport: "ZRH",
        startTimeZone: TORONTO,
        endTimeZone: "Europe/Zurich",
      }),
      TORONTO,
    );
    expect(event.start).toBe("2027-01-15T18:15:00-05:00");
    expect(event.end).toBe("2027-01-16T08:00:00+01:00");
    expect(event.startTimeZone).toBe("America/Toronto");
    expect(event.endTimeZone).toBe("Europe/Zurich");
    // 23:15Z to 07:00Z: the real 7h45 block time.
    expect(instant(event.end) - instant(event.start)).toBe((7 * 60 + 45) * 60_000);
    expect(confirmations).toEqual([
      "Overnight flight: arrives 2027-01-16 at 08:00 Europe/Zurich time, the day after departure.",
    ]);
    expect(event.description).toBe(
      [
        "Departs YYZ 18:15 Toronto time · Arrives ZRH 08:00+1 Zurich time",
        "On the calendar (Toronto time): 18:15 – 02:00+1",
        "",
        "⚠ Please confirm the times:",
        "- Overnight flight: arrives 2027-01-16 at 08:00 Europe/Zurich time, the day after departure.",
      ].join("\n"),
    );
  });

  it("Toronto → Zurich with the +1 dropped and Toronto's zone on both ends", () => {
    // The old pass-through sent 18:15 → 08:00 on one day, both in Toronto: an event ending before
    // it starts, which Google refuses, and a 14-hour error had it been accepted.
    const { event, confirmations, corrections } = resolveCalendarEvent(
      extracted({
        summary: "Flight YYZ → ZRH (Air Canada)",
        start: "2027-01-15T18:15:00-05:00",
        end: "2027-01-15T08:00:00-05:00",
        startTimeZone: TORONTO,
        endTimeZone: TORONTO,
      }),
      TORONTO,
    );
    expect(event.start).toBe("2027-01-15T18:15:00-05:00");
    expect(event.end).toBe("2027-01-16T08:00:00+01:00");
    expect(event.endTimeZone).toBe("Europe/Zurich");
    expect(corrections).toContain("arrival: ZRH is Europe/Zurich, not America/Toronto");
    expect(confirmations).toEqual([
      "The end time as written (08:00) is before the start, so it was moved to the next day (2027-01-16).",
    ]);
  });

  it("Zurich → Toronto: a summer offset in January is replaced by the tz database's", () => {
    const { event, confirmations, corrections } = resolveCalendarEvent(
      extracted({
        summary: "Flight ZRH → YYZ (Swiss LX24)",
        start: "2027-01-20T13:00:00+02:00",
        end: "2027-01-20T16:20:00-04:00",
        startAirport: "ZRH",
        endAirport: "YYZ",
        startTimeZone: "Europe/Zurich",
        endTimeZone: TORONTO,
      }),
      TORONTO,
    );
    expect(event.start).toBe("2027-01-20T13:00:00+01:00");
    expect(event.end).toBe("2027-01-20T16:20:00-05:00");
    expect(instant(event.end) - instant(event.start)).toBe((9 * 60 + 20) * 60_000);
    expect(corrections).toEqual([
      "start: model wrote UTC+02:00, Europe/Zurich is UTC+01:00 then",
      "end: model wrote UTC-04:00, America/Toronto is UTC-05:00 then",
    ]);
    expect(confirmations).toEqual([]);
    // Both local clocks, then the arrival as the Toronto calendar shows it (start is already 07:00 there).
    expect(event.description).toBe(
      [
        "Departs ZRH 13:00 Zurich time · Arrives YYZ 16:20 Toronto time",
        "On the calendar (Toronto time): 07:00 – 16:20",
      ].join("\n"),
    );
  });

  it("a connection through London keeps the layover airport in London's zone", () => {
    const legs = [
      extracted({
        summary: "Flight YYZ → LHR (Air Canada AC856)",
        start: "2027-02-10T21:30:00",
        end: "2027-02-11T09:30:00",
        startAirport: "YYZ",
        endAirport: "LHR",
        startTimeZone: TORONTO,
        endTimeZone: "Europe/London",
      }),
      // The model labels the connection with the trip's destination rather than where it leaves.
      extracted({
        summary: "Flight LHR → ZRH (Swiss LX317)",
        start: "2027-02-11T11:05:00",
        end: "2027-02-11T13:55:00",
        startAirport: "LHR",
        endAirport: "ZRH",
        startTimeZone: "Europe/Zurich",
        endTimeZone: "Europe/Zurich",
      }),
    ].map((leg) => resolveCalendarEvent(leg, TORONTO));

    expect(legs[0].event.start).toBe("2027-02-10T21:30:00-05:00");
    expect(legs[0].event.end).toBe("2027-02-11T09:30:00+00:00");
    expect(legs[0].confirmations).toEqual([
      "Overnight flight: arrives 2027-02-11 at 09:30 Europe/London time, the day after departure.",
    ]);
    expect(legs[1].event.start).toBe("2027-02-11T11:05:00+00:00");
    expect(legs[1].event.startTimeZone).toBe("Europe/London");
    expect(legs[1].event.end).toBe("2027-02-11T13:55:00+01:00");
    expect(legs[1].corrections).toEqual(["departure: LHR is Europe/London, not Europe/Zurich"]);
    expect(legs[1].confirmations).toEqual([]);
    // A 1h35 connection, not the 35 minutes the Zurich label would have made it.
    expect(instant(legs[1].event.start) - instant(legs[0].event.end)).toBe(95 * 60_000);
  });

  it("reads the airports from a 'Flight FRA → SFO' title when the model leaves the codes empty", () => {
    const { event } = resolveCalendarEvent(
      extracted({
        summary: "Flight FRA → SFO (Lufthansa)",
        start: "2026-10-09T10:25:00",
        end: "2026-10-09T12:40:00",
      }),
      TORONTO,
    );
    expect(event.start).toBe("2026-10-09T10:25:00+02:00");
    expect(event.end).toBe("2026-10-09T12:40:00-07:00");
    expect(event.startTimeZone).toBe("Europe/Berlin");
    expect(event.endTimeZone).toBe("America/Los_Angeles");
  });

  it("uses the model's zone for an airport the table lacks, and says so", () => {
    const { event, confirmations } = resolveCalendarEvent(
      extracted({
        summary: "Flight ZRH → TRD (SAS)",
        start: "2027-06-01T09:00:00",
        end: "2027-06-01T11:40:00",
        startAirport: "ZRH",
        endAirport: "TRD",
        endTimeZone: "Europe/Oslo",
      }),
      TORONTO,
    );
    expect(event.end).toBe("2027-06-01T11:40:00+02:00");
    expect(confirmations).toEqual([
      "Arrival airport TRD is not in AdminBot's airport table; its zone (Europe/Oslo) came from the email reader.",
    ]);
  });
});

describe("clock changes", () => {
  // Europe moves its clocks on 2027-03-28; North America already did on 2027-03-14. Between the
  // two, Zurich is five hours ahead of Toronto rather than six, which is the gap the model's
  // remembered offsets get wrong.
  it("Zurich → Toronto on the European change weekend", () => {
    const { event, confirmations, corrections } = resolveCalendarEvent(
      extracted({
        summary: "Flight ZRH → YYZ (Swiss LX24)",
        start: "2027-03-28T10:05:00+01:00",
        end: "2027-03-28T13:15:00-05:00",
        startAirport: "ZRH",
        endAirport: "YYZ",
        startTimeZone: "Europe/Zurich",
        endTimeZone: TORONTO,
      }),
      TORONTO,
    );
    expect(event.start).toBe("2027-03-28T10:05:00+02:00");
    expect(event.end).toBe("2027-03-28T13:15:00-04:00");
    expect(instant(event.end) - instant(event.start)).toBe((9 * 60 + 10) * 60_000);
    expect(corrections).toHaveLength(2);
    expect(confirmations).toEqual([
      "Clocks change in Europe/Zurich on 2027-03-28 (UTC+01:00 → UTC+02:00); check the booking's local times against the change.",
    ]);
  });

  it("Toronto → Zurich in the two weeks the continents are out of step", () => {
    const { event } = resolveCalendarEvent(
      extracted({
        summary: "Flight YYZ → ZRH",
        start: "2027-03-20T18:15:00",
        end: "2027-03-21T07:00:00",
        startAirport: "YYZ",
        endAirport: "ZRH",
      }),
      TORONTO,
    );
    expect(event.start).toBe("2027-03-20T18:15:00-04:00");
    expect(event.end).toBe("2027-03-21T07:00:00+01:00");
    expect(instant(event.end) - instant(event.start)).toBe((7 * 60 + 45) * 60_000);
  });

  it("a time the spring-forward skips is placed after the change and flagged", () => {
    const { event, confirmations } = resolveCalendarEvent(
      extracted({
        summary: "Train to Geneva",
        start: "2027-03-28T02:30:00",
        end: "2027-03-28T05:30:00",
        startTimeZone: "Europe/Zurich",
        location: "Zürich HB",
      }),
      TORONTO,
    );
    expect(event.start).toBe("2027-03-28T03:30:00+02:00");
    expect(event.end).toBe("2027-03-28T05:30:00+02:00");
    expect(confirmations).toContain(
      "The start time falls in the hour skipped when Europe/Zurich clocks spring forward; it was placed at 03:30.",
    );
  });

  it("a time the fall-back repeats takes the first occurrence and is flagged", () => {
    const placed = placeWallClock(parseWallClock("2027-11-07T01:30:00")!.wallMs, TORONTO);
    expect(placed.dst).toBe("overlap");
    expect(new Date(placed.utcMs).toISOString()).toBe("2027-11-07T05:30:00.000Z");
  });
});

describe("meetings", () => {
  it('"3pm CET" in winter is Central European time, not Toronto', () => {
    // The old prompt read a null zone as Toronto, and a model that put the stated "CET" nowhere
    // structured left 15:00 in Toronto: six hours late.
    const { event, confirmations } = resolveCalendarEvent(
      extracted({
        summary: "Call with ETH group",
        start: "2027-02-10T15:00:00",
        end: "2027-02-10T16:00:00",
        statedTimeZone: "CET",
      }),
      TORONTO,
    );
    expect(event.start).toBe("2027-02-10T15:00:00+01:00");
    expect(event.end).toBe("2027-02-10T16:00:00+01:00");
    expect(event.startTimeZone).toBe("Europe/Berlin");
    expect(event.endTimeZone).toBe("Europe/Berlin");
    expect(confirmations).toEqual([]);
  });

  it('"3pm CET" in summer is read as local Central European time and flagged', () => {
    const { event, confirmations } = resolveCalendarEvent(
      extracted({
        summary: "Call with ETH group",
        start: "2027-07-08T15:00:00",
        end: "2027-07-08T16:00:00",
        statedTimeZone: "CET",
      }),
      TORONTO,
    );
    expect(event.start).toBe("2027-07-08T15:00:00+02:00");
    expect(confirmations).toEqual([
      "The email says CET, but on this date Europe/Berlin is on daylight time; the time was read as local time there (UTC+02:00).",
    ]);
  });

  it('"3pm" with no zone and no place uses the calendar\'s zone and asks for confirmation', () => {
    const { event, confirmations } = resolveCalendarEvent(
      extracted({
        summary: "Advising meeting",
        start: "2027-02-10T15:00:00",
        end: "2027-02-10T16:00:00",
      }),
      TORONTO,
    );
    // Never UTC: 15:00 in the calendar's own zone, with the offset written out.
    expect(event.start).toBe("2027-02-10T15:00:00-05:00");
    expect(event.startTimeZone).toBe(TORONTO);
    expect(confirmations).toEqual([
      "No time zone or place was given for this event; the times were read as America/Toronto (the calendar's zone).",
    ]);
    expect(event.description).toBe(
      "⚠ Please confirm the times:\n- No time zone or place was given for this event; the times were read as America/Toronto (the calendar's zone).",
    );
  });

  it('"3pm" at a named place uses that place\'s zone without asking', () => {
    const { event, confirmations } = resolveCalendarEvent(
      extracted({
        summary: "Lunch with collaborators",
        start: "2027-02-10T15:00:00",
        end: "2027-02-10T16:00:00",
        location: "ETH Zürich, CAB building",
        startTimeZone: "Europe/Zurich",
        description: "Bring the slides.",
      }),
      TORONTO,
    );
    expect(event.start).toBe("2027-02-10T15:00:00+01:00");
    expect(confirmations).toEqual([]);
    expect(event.description).toBe(
      [
        "Starts 15:00 Zurich time · Ends 16:00 Zurich time",
        "On the calendar (Toronto time): 09:00 – 10:00",
        "",
        "Bring the slides.",
      ].join("\n"),
    );
  });

  it("an offset the email states is used as written", () => {
    const { event } = resolveCalendarEvent(
      extracted({
        summary: "Reviewer call",
        start: "2027-02-10T15:00:00",
        end: "2027-02-10T16:00:00",
        statedTimeZone: "UTC+2",
      }),
      TORONTO,
    );
    expect(event.start).toBe("2027-02-10T15:00:00+02:00");
    expect(event.startTimeZone).toBe("Etc/GMT-2");
  });

  it("all-day events pass through with no zone", () => {
    const { event, confirmations } = resolveCalendarEvent(
      extracted({ summary: "Retreat", start: "2027-06-28", end: "2027-06-30", allDay: true }),
      TORONTO,
    );
    expect(event).toMatchObject({ start: "2027-06-28", end: "2027-06-30", allDay: true });
    expect(event.startTimeZone).toBeUndefined();
    expect(confirmations).toEqual([]);
  });

  it("an unreadable time is refused rather than guessed", () => {
    expect(() =>
      resolveCalendarEvent(
        extracted({ summary: "Call", start: "next Tuesday 3pm", end: "next Tuesday 4pm" }),
        TORONTO,
      ),
    ).toThrow(/unreadable time/u);
  });
});

describe("airport table", () => {
  it("names only zones the runtime knows", () => {
    for (const [code, zone] of Object.entries(AIRPORT_TIME_ZONES)) {
      expect(validTimeZone(zone), code).toBe(zone);
    }
    expect(airportTimeZone("zrh")).toBe("Europe/Zurich");
    expect(airportTimeZone("XXX")).toBeUndefined();
  });
});

describe("times shown in the description", () => {
  it("names zones the way a reader says them", () => {
    expect(zoneDisplayName("America/Mexico_City")).toBe("Mexico City time");
    expect(zoneDisplayName("America/Argentina/Buenos_Aires")).toBe("Buenos Aires time");
    expect(zoneDisplayName("UTC")).toBe("UTC");
  });

  it("marks an arrival on a later or earlier local day", () => {
    const depart = Date.parse("2027-01-15T07:40:00Z"); // 23:40 Vancouver on the 14th
    const arrive = Date.parse("2027-01-15T22:30:00Z"); // 09:30 Sydney on the 16th
    expect(
      localTimesLines(
        { utcMs: depart, zone: "America/Vancouver", airport: "YVR" },
        { utcMs: arrive, zone: "Australia/Sydney", airport: "SYD" },
        TORONTO,
        true,
      ),
    ).toEqual([
      "Departs YVR 23:40 Vancouver time · Arrives SYD 09:30+2 Sydney time",
      "On the calendar (Toronto time): 02:40 – 17:30",
    ]);
  });

  it("adds nothing for an ordinary event in the calendar's own zone", () => {
    const start = Date.parse("2027-02-10T20:00:00Z");
    expect(
      localTimesLines(
        { utcMs: start, zone: TORONTO },
        { utcMs: start + 3_600_000, zone: TORONTO },
        TORONTO,
        false,
      ),
    ).toEqual([]);
  });
});
