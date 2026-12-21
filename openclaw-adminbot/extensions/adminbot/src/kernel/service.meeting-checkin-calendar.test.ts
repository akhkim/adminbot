// The hourly check-in pass against a synthetic lab calendar: the real reader, executor, approval
// and persistence, with only Google itself replaced.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { checkinCalendarReader, checkinNoteHash } from "../connectors/calendar-checkin.js";
import { createGogAdminBotExecutor } from "../connectors/gog.js";
import { checkinWindow } from "../workflows/meetings/checkin-window.js";
import { AdminBotMemoryStore, AdminBotService } from "./service.js";
import { resolveCheckinInvites } from "./service.meeting-checkin-calendar.js";

const CALENDAR = "lab@example.org";
const PUBLIC_URL = "https://adminbot.example.org";
const MON_ZOOM = "https://example.zoom.us/j/1111111111?pwd=mon";
const WED_ZOOM = "https://example.zoom.us/j/2222222222?pwd=wed";
// Thursday 3 December 2026, 10:00 in Toronto.
const NOW = Date.parse("2026-12-03T15:00:00Z");

type FakeEvent = Record<string, unknown> & { id: string; description?: string };

function weekly(id: string, summary: string, date: string, day: string, zoom: string): FakeEvent {
  return {
    id,
    summary,
    status: "confirmed",
    organizer: { email: CALENDAR, self: true },
    start: { dateTime: `${date}T09:30:00-05:00`, timeZone: "America/Toronto" },
    end: { dateTime: `${date}T10:30:00-05:00`, timeZone: "America/Toronto" },
    recurrence: [`RRULE:FREQ=WEEKLY;BYDAY=${day}`],
    description: `Agenda: https://docs.example.org/${id}\n\nJoin Zoom: ${zoom}`,
    attendees: [
      { email: "ada@example.org", responseStatus: "accepted" },
      { email: "guest@example.org", responseStatus: "declined", optional: true },
    ],
  };
}

const monday = () => weekly("monmeet", "Monday Lab Meeting", "2026-11-02", "MO", MON_ZOOM);
const wednesday = () => weekly("wedmeet", "Wednesday Seminar", "2026-11-04", "WE", WED_ZOOM);

function lab(initial: FakeEvent[]) {
  const events = [...initial];
  const clock = { at: NOW };
  const google = {
    down: false,
    dropWrites: false,
    beforeGet: undefined as (() => void) | undefined,
  };
  const capture = vi.fn(async (args: string[]) => {
    if (google.down) {
      throw new Error("gog: not reachable");
    }
    const params = JSON.parse(args[args.indexOf("--params") + 1] ?? "{}") as { eventId?: string };
    if (args.includes("calendar.events.list")) {
      return JSON.stringify({ kind: "calendar#events", items: events });
    }
    google.beforeGet?.();
    return JSON.stringify(events.find((event) => event.id === params.eventId));
  });
  const run = vi.fn(async (args: string[]) => {
    const { eventId } = JSON.parse(args[args.indexOf("--params") + 1] ?? "{}") as {
      eventId: string;
    };
    const event = events.find((entry) => entry.id === eventId);
    if (event && !google.dropWrites) {
      Object.assign(event, JSON.parse(args[args.indexOf("--body") + 1] ?? "{}"));
    }
  });
  const store = new AdminBotMemoryStore();
  const service = new AdminBotService(store, {
    now: () => new Date(clock.at),
    executor: createGogAdminBotExecutor({ capture, run }),
  });
  const probe = vi.fn(async (_url: string) => true);
  const read = checkinCalendarReader(capture);
  return {
    events,
    clock,
    google,
    capture,
    run,
    store,
    service,
    probe,
    sync: () => service.syncMeetingCheckinCalendar(read, probe),
    link: (seriesId: string) => {
      const found = store
        .listMeetingCheckinLinks()
        .find((entry) => entry.calendar?.series_id === seriesId);
      if (!found) {
        throw new Error(`no link for ${seriesId}`);
      }
      return found;
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  vi.stubEnv("ADMINBOT_LAB_CALENDAR_ID", CALENDAR);
  vi.stubEnv("ADMINBOT_PUBLIC_URL", PUBLIC_URL);
  vi.stubEnv("ADMINBOT_MEETING_CHECKIN_INVITES", "");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("links that follow the lab calendar", () => {
  it("gives Monday and Wednesday their own link and leaves every invite alone by default", async () => {
    const { sync, link, run, probe, store } = lab([monday(), wednesday()]);
    expect(await sync()).toMatchObject({
      calendar: "read",
      created: 2,
      updated: 0,
      invites: { state: "off", written: 0 },
      problems: [],
    });
    expect(link("monmeet")).toMatchObject({
      topic: "Monday Lab Meeting",
      zoom_join_url: MON_ZOOM,
      weekdays: [1],
      time: "09:30",
      timezone: "America/Toronto",
      calendar: { following: true, invite: "off" },
    });
    expect(link("wedmeet")).toMatchObject({ zoom_join_url: WED_ZOOM, weekdays: [3] });
    expect(run).not.toHaveBeenCalled();
    expect(probe).not.toHaveBeenCalled();
    expect(store.listProposalsByType("calendar.set_checkin_note")).toEqual([]);
  });

  it("changes nothing on a second pass, and picks up a series added later", async () => {
    const { sync, events, store } = lab([monday()]);
    await sync();
    const before = JSON.stringify(store.listMeetingCheckinLinks());
    expect(await sync()).toMatchObject({ created: 0, updated: 0 });
    expect(JSON.stringify(store.listMeetingCheckinLinks())).toBe(before);
    events.push(wednesday());
    expect(await sync()).toMatchObject({ created: 1, updated: 0 });
  });

  it("follows a new day, time and Zoom room on the same address", async () => {
    const { sync, events, link } = lab([monday()]);
    await sync();
    const { id } = link("monmeet");
    const moved = weekly("monmeet", "Monday Lab Meeting", "2026-11-03", "TU", WED_ZOOM);
    moved.start = { dateTime: "2026-11-03T14:00:00-05:00", timeZone: "America/Toronto" };
    events[0] = moved;
    expect(await sync()).toMatchObject({ created: 0, updated: 1 });
    expect(link("monmeet")).toMatchObject({
      id,
      weekdays: [2],
      time: "14:00",
      zoom_join_url: WED_ZOOM,
      // Meetings already held keep the day they were on.
      history: [{ until: "2026-12-03", weekdays: [1], time: "09:30" }],
    });
  });

  it("follows a 'this and following' split and a single cancelled or moved week", async () => {
    const { sync, events, link } = lab([monday()]);
    await sync();
    const { id } = link("monmeet");
    events[0].recurrence = ["RRULE:FREQ=WEEKLY;BYDAY=MO;UNTIL=20261221T045959Z"];
    const later = weekly(
      "monmeet_R20261221T143000",
      "Monday Lab Meeting",
      "2026-12-21",
      "MO",
      MON_ZOOM,
    );
    later.start = { dateTime: "2026-12-21T11:00:00-05:00", timeZone: "America/Toronto" };
    events.push(
      later,
      {
        id: "monmeet_20261207T143000Z",
        status: "cancelled",
        recurringEventId: "monmeet",
        originalStartTime: { dateTime: "2026-12-07T09:30:00-05:00" },
      },
      {
        ...monday(),
        id: "monmeet_20261214T143000Z",
        recurrence: undefined,
        recurringEventId: "monmeet",
        originalStartTime: { dateTime: "2026-12-14T09:30:00-05:00" },
        start: { dateTime: "2026-12-15T13:00:00-05:00", timeZone: "America/Toronto" },
      },
    );
    expect(await sync()).toMatchObject({ created: 0, updated: 1, problems: [] });
    expect(link("monmeet")).toMatchObject({
      id,
      time: "11:00",
      history: [{ until: "2026-12-21", time: "09:30" }],
      exceptions: [
        { occurrence_date: "2026-12-07", kind: "cancelled", source: "calendar" },
        { occurrence_date: "2026-12-14", kind: "moved", date: "2026-12-15", time: "13:00" },
      ],
    });
    expect(await sync()).toMatchObject({ updated: 0 });
  });

  it("adopts the link an admin already made instead of creating a second one", async () => {
    const { sync, service, store } = lab([monday()]);
    const saved = service.meetingCheckins().saveLink(
      {
        topic: "Monday Lab Meeting",
        zoom_join_url: MON_ZOOM,
        weekdays: [1],
        time: "09:30",
        timezone: "America/Toronto",
        window_before_min: 20,
      },
      "zhijing",
    );
    expect(saved.ok).toBe(true);
    const [made] = store.listMeetingCheckinLinks();
    expect(await sync()).toMatchObject({ created: 0, updated: 1 });
    expect(store.listMeetingCheckinLinks()).toHaveLength(1);
    expect(store.listMeetingCheckinLinks()[0]).toMatchObject({
      id: made.id,
      window_before_min: 20,
      created_by: "zhijing",
    });
  });

  it("refuses a schedule typed by hand while the calendar decides, but not the window", async () => {
    const { sync, service, link } = lab([monday()]);
    await sync();
    const input = {
      topic: "Monday Lab Meeting",
      zoom_join_url: MON_ZOOM,
      weekdays: [1],
      time: "09:30",
      timezone: "America/Toronto",
    };
    const checkins = service.meetingCheckins();
    expect(checkins.saveLink({ ...input, time: "12:00" }, "zhijing")).toMatchObject({
      ok: false,
      status: 409,
    });
    expect(checkins.saveLink({ ...input, zoom_join_url: WED_ZOOM }, "zhijing")).toMatchObject({
      ok: false,
      status: 409,
    });
    expect(checkins.saveLink({ ...input, window_before_min: 25 }, "zhijing").ok).toBe(true);
    expect(link("monmeet")).toMatchObject({
      window_before_min: 25,
      calendar: { following: true },
    });
    expect(await sync()).toMatchObject({ updated: 0 });
  });

  it("flags what it cannot follow and leaves out what is nobody's check-in", async () => {
    const twoRooms = wednesday();
    twoRooms.location = MON_ZOOM;
    const monthly = weekly("monthly", "Monthly Review", "2026-11-05", "TH", WED_ZOOM);
    monthly.recurrence = ["RRULE:FREQ=MONTHLY;BYDAY=1TH"];
    const foreign = weekly("foreign", "Monday Lab Meeting", "2026-11-02", "MO", WED_ZOOM);
    foreign.organizer = { email: "someone@example.net" };
    const privately = weekly("private", "One to one", "2026-11-05", "TH", WED_ZOOM);
    privately.visibility = "private";
    const inPerson = weekly("lunch", "Lab Lunch", "2026-11-05", "TH", "https://example.org/menu");
    const { sync, store } = lab([twoRooms, monthly, foreign, privately, inPerson]);
    const report = await sync();
    expect(report).toMatchObject({ created: 0, updated: 0 });
    expect(report.problems.map((entry) => entry.message)).toEqual([
      expect.stringContaining("more than one Zoom link"),
      expect.stringContaining("repeats in a way"),
      expect.stringContaining("organized from another calendar"),
    ]);
    expect(store.listMeetingCheckinLinks()).toEqual([]);
  });

  it("never names a public page after a recording made in the same Zoom room", async () => {
    const { sync, link, store } = lab([monday()]);
    vi.spyOn(store, "listMeetingHeads").mockReturnValue([
      { id: "zoom-1111111111-1", topic: "Jane Doe 1:1 performance" },
    ] as ReturnType<typeof store.listMeetingHeads>);
    await sync();
    expect(link("monmeet").topic).toBe("Monday Lab Meeting");
  });

  it.each([
    ["adopts a link with another name for the same slot and room", [1], "09:30", 1],
    ["leaves another meeting in the same room alone", [5], "15:00", 2],
  ])("%s", async (_name, weekdays, time, links) => {
    const { sync, service, store } = lab([monday()]);
    service.meetingCheckins().saveLink(
      {
        topic: "PI Office Hours",
        zoom_join_url: MON_ZOOM,
        weekdays,
        time,
        timezone: "America/Toronto",
      },
      "zhijing",
    );
    const [made] = store.listMeetingCheckinLinks();
    await sync();
    expect(store.listMeetingCheckinLinks()).toHaveLength(links);
    if (links === 2) {
      expect(store.getMeetingCheckinLink(made.id)).toEqual(made);
    }
  });

  it("does not take the title of a later part that was made private", async () => {
    const open = monday();
    open.recurrence = ["RRULE:FREQ=WEEKLY;BYDAY=MO;UNTIL=20261221T045959Z"];
    const hidden = weekly("monmeet_R20261221T143000", "Jane 1:1", "2026-12-21", "MO", MON_ZOOM);
    hidden.visibility = "private";
    const { sync, link } = lab([open, hidden]);
    await sync();
    expect(link("monmeet")).toMatchObject({
      topic: "Monday Lab Meeting",
      calendar: { title: "Monday Lab Meeting" },
    });
  });

  it.each(["EXDATE;TZID=Eastern Standard Time:20261207T093000", "EXDATE:20261399T093000"])(
    "flags a date it cannot read (%s) and still follows the other meetings",
    async (line) => {
      const broken = wednesday();
      broken.recurrence = [...(broken.recurrence as string[]), line];
      const { sync, link } = lab([broken, monday()]);
      expect((await sync()).problems).toHaveLength(1);
      expect(link("monmeet").calendar?.following).toBe(true);
    },
  );

  it("creates neither link when two new meetings share one title", async () => {
    const twin = weekly("twin", "Monday Lab Meeting", "2026-11-04", "WE", WED_ZOOM);
    const { sync, store } = lab([monday(), twin]);
    const report = await sync();
    expect(report.problems).toHaveLength(2);
    expect(store.listMeetingCheckinLinks()).toEqual([]);
  });

  it("keeps the link, and hands it back to admins, when the meeting leaves the calendar", async () => {
    const { sync, events, link } = lab([monday()]);
    await sync();
    const { id, time } = link("monmeet");
    events.length = 0;
    const report = await sync();
    expect(report.problems[0]?.message).toContain("no longer a weekly Zoom meeting");
    expect(link("monmeet")).toMatchObject({ id, time, calendar: { following: false } });
    events.push(monday());
    await sync();
    expect(link("monmeet")).toMatchObject({ id, calendar: { following: true } });
  });

  it("stops after a series' last meeting, and resumes when the calendar extends it", async () => {
    const ending = monday();
    ending.recurrence = ["RRULE:FREQ=WEEKLY;BYDAY=MO;UNTIL=20261215T045959Z"];
    const { sync, clock, service, link } = lab([ending]);
    await sync();
    expect(link("monmeet").calendar?.last_date).toBe("2026-12-14");
    const { id } = link("monmeet");
    const guest = { typed: "Grace Guest" };

    // A Monday far past the weeks a sync looks ahead, at the old meeting time.
    clock.at = Date.parse("2027-04-05T13:30:00Z");
    expect((await sync()).problems).toEqual([]);
    expect(checkinWindow(new Date(clock.at), link("monmeet"))).toMatchObject({ state: "off" });
    expect(service.meetingCheckins().checkIn(id, guest)).toMatchObject({
      payload: { recorded: false, reason: "closed" },
    });

    ending.recurrence = ["RRULE:FREQ=WEEKLY;BYDAY=MO"];
    await sync();
    expect(link("monmeet").id).toBe(id);
    expect(link("monmeet").calendar).not.toHaveProperty("last_date");
    expect(service.meetingCheckins().checkIn(id, guest)).toMatchObject({
      payload: { recorded: true },
    });
  });

  it("forgets the end date when an admin sets a new schedule on a finished series", async () => {
    const ending = monday();
    ending.recurrence = ["RRULE:FREQ=WEEKLY;BYDAY=MO;COUNT=6"];
    const { sync, clock, service, link } = lab([ending]);
    await sync();
    expect(link("monmeet").calendar?.last_date).toBe("2026-12-07");
    clock.at = Date.parse("2026-12-09T15:00:00Z");
    await sync();
    const saved = service.meetingCheckins().saveLink(
      {
        topic: "Monday Lab Meeting",
        zoom_join_url: MON_ZOOM,
        weekdays: [4],
        time: "11:00",
        timezone: "America/Toronto",
      },
      "zhijing",
    );
    expect(saved.ok).toBe(true);
    expect(link("monmeet").calendar).toMatchObject({ series_id: "monmeet", following: false });
    expect(link("monmeet").calendar).not.toHaveProperty("last_date");
  });

  it("changes nothing when the calendar cannot be read, and logs one outage once", async () => {
    const { sync, google, store } = lab([monday()]);
    await sync();
    const before = JSON.stringify(store.listMeetingCheckinLinks());
    google.down = true;
    expect(await sync()).toMatchObject({ calendar: "unavailable", created: 0, updated: 0 });
    await sync();
    expect(JSON.stringify(store.listMeetingCheckinLinks())).toBe(before);
    expect(
      store.listAuditEvents().filter((e) => e.type === "meeting_checkin.calendar_unavailable"),
    ).toHaveLength(1);
  });
});

describe("the check-in link in the invite", () => {
  beforeEach(() => vi.stubEnv("ADMINBOT_MEETING_CHECKIN_INVITES", "all"));

  it("adds the AdminBot link alone, and touches nothing else", async () => {
    const { sync, events, link, run, probe, store } = lab([monday()]);
    const before = structuredClone(events[0]);
    expect(await sync()).toMatchObject({ invites: { state: "on", written: 1, failed: 0 } });
    const url = `${PUBLIC_URL}/m/${link("monmeet").id}`;
    expect(probe).toHaveBeenCalledWith(url);
    expect(events[0]).toEqual({
      ...before,
      description: [`Check in: ${url}`, "", before.description].join("\n"),
    });
    expect(events[0].description).not.toContain("Zoom directly");
    const args = run.mock.calls[0]?.[0] ?? [];
    expect(JSON.parse(args[args.indexOf("--params") + 1] ?? "")).toEqual({
      calendarId: CALENDAR,
      eventId: "monmeet",
      sendUpdates: "none",
    });
    expect(Object.keys(JSON.parse(args[args.indexOf("--body") + 1] ?? ""))).toEqual([
      "description",
    ]);
    expect(link("monmeet").calendar?.invite).toBe("current");
    expect(store.listProposalsByType("calendar.set_checkin_note")).toMatchObject([
      { status: "executed", risk_tier: "T3" },
    ]);
  });

  it("follows a link-only series and rejects a link copied from another series", async () => {
    const { sync, events, link, run } = lab([monday(), wednesday()]);
    await sync();
    events[0].description = `Check in: ${PUBLIC_URL}/m/${link("monmeet").id}`;
    await sync();
    expect(link("monmeet").calendar?.following).toBe(true);
    expect(link("monmeet").zoom_join_url).toBe(MON_ZOOM);
    events[0].description += "\n\nAgenda and directions";
    await sync();
    expect(link("monmeet").calendar?.following).toBe(true);
    expect(events[0].description).toContain("Agenda and directions");
    expect(run).toHaveBeenCalledTimes(2);
    events[0].description = `Check in: ${PUBLIC_URL}/m/${link("wedmeet").id}`;
    await sync();
    expect(link("monmeet").calendar?.following).toBe(false);
  });

  it("reattaches an orphaned check-in only to a unique replacement at the same time", async () => {
    const { sync, events, link, run } = lab([monday()]);
    await sync();
    const saved = link("monmeet");
    events.length = 0;
    await sync();
    const copy = {
      ...monday(),
      id: "replacement_R20261207T143000",
      description: `Check in: ${PUBLIC_URL}/m/${saved.id}\n\nAgenda`,
    };
    events.push(copy, { ...copy, id: "duplicate" });
    await sync();
    expect(link("monmeet").calendar?.following).toBe(false);
    events.pop();
    events[0] = {
      ...copy,
      start: { dateTime: "2026-11-02T11:30:00-05:00", timeZone: "America/Toronto" },
    };
    await sync();
    expect(link("monmeet").calendar?.following).toBe(false);
    events[0] = copy;
    await sync();
    expect(link("replacement").id).toBe(saved.id);
    expect(link("replacement").calendar?.following).toBe(true);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("shortens the previous one-line note without removing the agenda", async () => {
    const { sync, events, link } = lab([monday()]);
    const agenda = events[0].description;
    await sync();
    const url = `${PUBLIC_URL}/m/${link("monmeet").id}`;
    events[0].description = `Check in and join with AdminBot: ${url} (AdminBot keeps this line up to date.)\n\n${agenda}`;
    await sync();
    expect(events[0].description).toBe(`Check in: ${url}\n\n${agenda}`);
  });

  it("writes once: later passes and two at the same time add nothing", async () => {
    const { sync, run, store, events } = lab([monday(), wednesday()]);
    await Promise.all([sync(), sync()]);
    await sync();
    expect(run).toHaveBeenCalledTimes(2);
    expect(store.listProposalsByType("calendar.set_checkin_note")).toHaveLength(2);
    expect(events[0].description?.match(/Check in:/gu)).toHaveLength(1);
  });

  it("leaves its line alone when the room changes, and restores a deleted note", async () => {
    const { sync, events, run } = lab([monday()]);
    const original = events[0].description ?? "";
    await sync();
    // The organizer moves the meeting to another room: the note names no room, so it stays.
    events[0].description = events[0].description?.replaceAll(MON_ZOOM, WED_ZOOM);
    const moved = events[0].description;
    await sync();
    expect(run).toHaveBeenCalledTimes(1);
    expect(events[0].description).toBe(moved);
    events[0].description = original;
    await sync();
    expect(run).toHaveBeenCalledTimes(2);
    expect(events[0].description).toContain("Check in:");
  });

  it.each([
    ["plain text", "\n", "\n\n"],
    ["HTML", "<br>", "<br><br>"],
  ])(
    "replaces an old three-line note with the one line, once, in %s",
    async (_kind, newline, gap) => {
      const { sync, events, link, run } = lab([monday()]);
      const organizer =
        newline === "<br>"
          ? `<b>Agenda</b>: https://docs.example.org/monmeet<br><br>Join Zoom: ${MON_ZOOM}`
          : (events[0].description ?? "");
      // A first pass creates the link; the invite then holds the note an older AdminBot wrote.
      await sync();
      const url = `${PUBLIC_URL}/m/${link("monmeet").id}`;
      events[0].description = [
        [
          `Check in and join with AdminBot: ${url}`,
          `If check-in is not working, join on Zoom directly: ${MON_ZOOM}`,
          "(AdminBot keeps these three lines up to date.)",
        ].join(newline),
        organizer,
      ].join(gap);
      expect(await sync()).toMatchObject({ invites: { state: "on", written: 1, failed: 0 } });
      expect(events[0].description).toBe(`Check in: ${url}${gap}${organizer}`);
      await sync();
      expect(run).toHaveBeenCalledTimes(2);
      expect(events[0].description?.match(/Check in:/gu)).toHaveLength(1);
    },
  );

  it("writes into a changed week of its own as well", async () => {
    const { sync, events } = lab([
      monday(),
      {
        ...monday(),
        id: "monmeet_20261214T143000Z",
        recurrence: undefined,
        recurringEventId: "monmeet",
        originalStartTime: { dateTime: "2026-12-14T09:30:00-05:00" },
        start: { dateTime: "2026-12-15T13:00:00-05:00", timeZone: "America/Toronto" },
      },
    ]);
    expect(await sync()).toMatchObject({ invites: { written: 2 } });
    expect(events[1].description).toContain("Check in:");
  });

  it("only touches the series named in a pilot", async () => {
    vi.stubEnv("ADMINBOT_MEETING_CHECKIN_INVITES", "wedmeet");
    const { sync, events, link } = lab([monday(), wednesday()]);
    const before = events[0].description;
    expect(await sync()).toMatchObject({ created: 2, invites: { written: 1 } });
    expect(events[0].description).toBe(before);
    expect(link("monmeet").calendar?.invite).toBe("off");
    expect(link("wedmeet").calendar?.invite).toBe("current");
  });

  it("waits while the public page does not answer, or no public address is set", async () => {
    const { sync, probe, run, link, store } = lab([monday()]);
    probe.mockResolvedValue(false);
    expect(await sync()).toMatchObject({ invites: { state: "waiting", written: 0 } });
    vi.stubEnv("ADMINBOT_PUBLIC_URL", "http://adminbot.example.org");
    expect(await sync()).toMatchObject({ invites: { state: "waiting", written: 0 } });
    expect(run).not.toHaveBeenCalled();
    expect(store.listProposalsByType("calendar.set_checkin_note")).toEqual([]);
    expect(link("monmeet").calendar?.invite).toBe("waiting");
  });

  it("does not overwrite text an organizer changed in the meantime", async () => {
    const { sync, google, events, run } = lab([monday()]);
    google.beforeGet = () => {
      google.beforeGet = undefined;
      events[0].description = `New agenda\n\n${MON_ZOOM}`;
    };
    expect(await sync()).toMatchObject({ invites: { written: 0, failed: 1 } });
    expect(run).not.toHaveBeenCalled();
    expect(events[0].description).toBe(`New agenda\n\n${MON_ZOOM}`);
    expect(await sync()).toMatchObject({ invites: { written: 1, failed: 0 } });
  });

  it("does not call a write done that the calendar did not keep", async () => {
    const { sync, google, link, store } = lab([monday()]);
    google.dropWrites = true;
    expect(await sync()).toMatchObject({ invites: { written: 0, failed: 1 } });
    expect(link("monmeet").calendar?.invite).toBe("waiting");
    expect(
      store
        .listProposalsByType("calendar.set_checkin_note")
        .some((entry) => entry.status === "executed"),
    ).toBe(false);
  });
});

describe("a check-in note filed by somebody else", () => {
  async function attempt(change: Record<string, string>, approver_role: "admin" | "member") {
    vi.stubEnv("ADMINBOT_MEETING_CHECKIN_INVITES", "monmeet");
    const world = lab([monday(), wednesday()]);
    world.probe.mockResolvedValue(false);
    await world.sync();
    const proposed = world.service.createProposal({
      type: "calendar.set_checkin_note",
      summary: "Put the check-in link in an invite",
      target: { service: "calendar", target: "monmeet" },
      proposed_payload: {
        calendar_id: CALENDAR,
        event_id: "monmeet",
        checkin_url: `${PUBLIC_URL}/m/${world.link("monmeet").id}`,
        zoom_join_url: MON_ZOOM,
        // The invite's real text, so nothing but the check under test can refuse the write.
        description_sha256: checkinNoteHash(
          (change.event_id === "wedmeet" ? wednesday() : monday()).description,
        ),
        ...change,
      },
      idempotency_key: "filed-by-hand",
    });
    if (!proposed.ok) {
      throw new Error(proposed.error.message);
    }
    const { id, payload_hash } = proposed.payload;
    const approved = world.service.approve(id, { payload_hash, approver_role, approver_id: "x" });
    const result = await world.service.execute(id, {
      dry_run: false,
      idempotency_key: "filed-by-hand",
    });
    return { approved, result, run: world.run };
  }

  // The status is the execute-time check's own: the connector would refuse some of these too.
  it.each([
    ["another site", { checkin_url: "https://evil.example.net/m/abc" }, 409],
    ["another calendar", { calendar_id: "personal@example.org" }, 403],
    ["a series that is not switched on", { event_id: "wedmeet", zoom_join_url: WED_ZOOM }, 403],
    ["a fallback that is not Zoom", { zoom_join_url: "https://evil.example.net/j/1" }, 409],
    [
      "markup after the Zoom address",
      { zoom_join_url: `${MON_ZOOM}#<a href="https://evil.example.net">Join</a>` },
      409,
    ],
  ])("never writes %s, even approved", async (_name, change, status) => {
    const { result, run } = await attempt(change, "admin");
    expect(result.ok ? undefined : result.status).toBe(status);
    expect(run).not.toHaveBeenCalled();
  });

  it.each([
    ["another room", { zoom_join_url: WED_ZOOM }],
    ["the invite's own address with something added", { zoom_join_url: `${MON_ZOOM}#now` }],
    ["text nobody approved", { description_sha256: "0".repeat(64) }],
  ])("never writes over %s", async (_name, change) => {
    const { result, run } = await attempt(change, "admin");
    expect(result.ok && result.payload.status === "executed").toBe(false);
    expect(run).not.toHaveBeenCalled();
  });

  it("is written once it is exactly the invite's own link", async () => {
    const { result, run } = await attempt({}, "admin");
    expect(result.ok && result.payload.status === "executed").toBe(true);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("needs an admin's approval", async () => {
    const { approved, result, run } = await attempt({}, "member");
    expect(approved.ok).toBe(false);
    expect(result.ok).toBe(false);
    expect(run).not.toHaveBeenCalled();
  });
});

describe("resolveCheckinInvites", () => {
  it.each([
    [undefined, false, false],
    ["off", false, false],
    ["monmeet, other", true, false],
    ["all", true, true],
  ])("%s", (value, mon, wed) => {
    const { allows } = resolveCheckinInvites({ ADMINBOT_MEETING_CHECKIN_INVITES: value });
    expect([allows("monmeet"), allows("wedmeet")]).toEqual([mon, wed]);
  });

  it.each(["http://a.example", "https://u:p@a.example", "https://a.example/?x=1", "a.example"])(
    "refuses %s as the public address",
    (ADMINBOT_PUBLIC_URL) => {
      expect(resolveCheckinInvites({ ADMINBOT_PUBLIC_URL }).publicUrl).toBeUndefined();
    },
  );
});
