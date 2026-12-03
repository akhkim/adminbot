/* @vitest-environment jsdom */

import { render } from "lit";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MeetingCheckinBoard, MeetingRecord, MeetingSeries } from "../api/meetings.ts";
import { renderAdminBotMeetings, type AdminBotMeetingsProps } from "./meetings.ts";

afterEach(() => {
  document.body.innerHTML = "";
});

const MEETING: MeetingRecord = {
  id: "zoom-812-2026-08-12",
  topic: "Weekly Lab Meeting",
  started_at: "2026-08-12T14:00:00.000Z",
  duration_minutes: 58,
  recording: { share_url: "https://us02web.zoom.us/rec/share/tok", passcode: "k7$Rm2pQ" },
  summary: {
    overview: "The group reviewed the EMNLP timeline.",
    decisions: ["Submit to EMNLP rather than ARR"],
    action_items: [{ text: "Rerun the ablations", owner_name: "Priya Raman" }],
    generated_at: "2026-08-12T18:00:00.000Z",
    model: "nvidia/Qwen3.5-122B-A10B-NVFP4",
  },
  source: "zoom_email",
};

const WEEKLY: MeetingSeries = {
  key: "weekly lab meeting",
  topic: "Weekly Lab Meeting",
  count: 1,
  latest_started_at: MEETING.started_at,
};

/**
 * Renders the tab. `meetings`, when given, is shorthand for one series holding exactly those
 * recordings, already read -- what most per-recording tests need.
 */
function renderView(
  overrides: Partial<AdminBotMeetingsProps> & { meetings?: MeetingRecord[] } = {},
): HTMLElement {
  const { meetings = [MEETING], ...props } = overrides;
  const container = document.createElement("div");
  document.body.append(container);
  render(
    renderAdminBotMeetings({
      series: meetings.length ? [{ ...WEEKLY, count: meetings.length }] : [],
      seriesPages: meetings.length
        ? { [WEEKLY.key]: { meetings, next_cursor: null, loading: false, error: null } }
        : {},
      onOpenSeries: vi.fn(),
      onShowOlder: vi.fn(),
      loading: false,
      saving: false,
      error: null,
      viewerIsAdmin: false,
      viewerMemberId: "m-ada",
      members: [],
      onToggleAttendance: vi.fn(),
      onFileMeeting: vi.fn(),
      ...props,
    }),
    container,
  );
  return container;
}

describe("renderAdminBotMeetings", () => {
  it("leads with the recording and the summary", () => {
    const view = renderView();
    const link = view.querySelector<HTMLAnchorElement>('a[href^="https://us02web.zoom.us"]');
    expect(link?.href).toBe("https://us02web.zoom.us/rec/share/tok");
    // Opening a recording must not navigate the Control UI away from itself.
    expect(link?.target).toBe("_blank");
    expect(link?.rel).toContain("noopener");
    expect(view.textContent).toContain("The group reviewed the EMNLP timeline.");
    expect(view.textContent).toContain("Submit to EMNLP rather than ARR");
    expect(view.textContent).toContain("k7$Rm2pQ");
  });

  // A reader who does not know the summary is machine-written will read a transcription error as
  // something a colleague said.
  it("says which model wrote the summary", () => {
    expect(renderView().textContent).toContain("nvidia/Qwen3.5-122B-A10B-NVFP4");
  });

  it("shows a member their own attendance and a headcount, with no roster editor", () => {
    const view = renderView({
      meetings: [
        {
          ...MEETING,
          attendees: [
            {
              member_id: "m-ada",
              display_name: "Ada",
              source: "participant_report",
              present: true,
            },
          ],
          attendee_count: 7,
        },
      ],
    });
    expect(view.textContent).toContain("You attended.");
    expect(view.textContent).toContain("7 present");
    expect(view.querySelector(".meetings__attendees")).toBeNull();
    expect(view.querySelector(".meetings__add-attendee")).toBeNull();
    // The recovery form is an admin affordance and must not render for a member.
    expect(view.querySelector(".meetings__file")).toBeNull();
  });

  const attendeeNames = (view: HTMLElement) =>
    [...view.querySelectorAll(".meetings__attendee > span:first-child")].map(
      (el) => el.textContent,
    );
  const searchOptions = (view: HTMLElement) =>
    [...view.querySelectorAll<HTMLOptionElement>(".meetings__add-attendee datalist option")].map(
      (option) => option.value,
    );

  // A checklist of the whole lab made a forty-person meeting a scroll to find the one person an
  // import missed. The editor lists who was there; everyone else is one search away.
  it("lists only the attendees, and offers everyone else in the search", () => {
    const view = renderView({
      viewerIsAdmin: true,
      members: [
        { id: "m-ada", name: "Ada Attendee" },
        { id: "m-bo", name: "Bo Quiet" },
        { id: "m-cy", name: "Cy Absent" },
      ],
      meetings: [
        {
          ...MEETING,
          attendees: [
            {
              member_id: "m-ada",
              display_name: "Ada Attendee",
              source: "transcript",
              present: true,
            },
            // Marked absent by an admin: not an attendee, and addable again.
            { member_id: "m-cy", display_name: "Cy Absent", source: "manual", present: false },
          ],
        },
      ],
    });
    expect(view.querySelector("input[type=checkbox]")).toBeNull();
    expect(attendeeNames(view)).toEqual(["Ada Attendee"]);
    expect(view.textContent).toContain("spoke on the transcript");
    expect(searchOptions(view)).toEqual(["Bo Quiet", "Cy Absent"]);
  });

  it("says so when nobody is recorded yet, and still offers the search", () => {
    const view = renderView({
      viewerIsAdmin: true,
      members: [{ id: "m-bo", name: "Bo Quiet" }],
      rosters: { "zoom-812-2026-08-12": { attendees: [] } },
    });
    expect(view.textContent).toContain("Nobody is recorded as attending yet.");
    expect(searchOptions(view)).toEqual(["Bo Quiet"]);
  });

  it("tells same-named members apart in the search", () => {
    const view = renderView({
      viewerIsAdmin: true,
      members: [
        { id: "m-yara", name: "Yara Allam" },
        { id: "m-yara-2", name: "Yara Allam" },
        { id: "m-bo", name: "Bo Quiet" },
      ],
      rosters: { "zoom-812-2026-08-12": { attendees: [] } },
    });
    expect(searchOptions(view)).toEqual([
      "Yara Allam (m-yara)",
      "Yara Allam (m-yara-2)",
      "Bo Quiet",
    ]);
  });

  it("says which names came off the gallery recording, and which model read them", () => {
    const view = renderView({
      viewerIsAdmin: true,
      members: [{ id: "m-bo", name: "Bo Quiet" }],
      meetings: [
        {
          ...MEETING,
          attendees: [
            {
              member_id: "m-bo",
              display_name: "Bo Quiet",
              source: "video_snapshot",
              present: true,
            },
          ],
          snapshots: {
            processed_at: "2026-10-19T16:20:00.000Z",
            checkpoints_seconds: [1800, 3600, 5400],
            gallery_frames: 2,
            model: "Qwen/Qwen3.5-27B",
          },
        },
      ],
    });
    expect(attendeeNames(view)).toEqual(["Bo Quiet"]);
    expect(view.textContent).toContain("seen on the gallery recording");
    expect(view.textContent).toContain(
      "Attendance read from the gallery recording by Qwen/Qwen3.5-27B: 2 of 3 sampled frames showed participant tiles.",
    );
  });

  function searchAndAdd(view: HTMLElement, typed: string) {
    const form = view.querySelector<HTMLFormElement>(".meetings__add-attendee");
    const input = form?.querySelector<HTMLInputElement>("input[name=member]");
    input!.value = typed;
    form!.dispatchEvent(new SubmitEvent("submit", { bubbles: true, cancelable: true }));
    return input!;
  }

  it("adds the member the search names, whatever its case, and clears the box", () => {
    const onToggleAttendance = vi.fn();
    const view = renderView({
      viewerIsAdmin: true,
      members: [{ id: "m-bo", name: "Bo Quiet" }],
      rosters: { "zoom-812-2026-08-12": { attendees: [] } },
      onToggleAttendance,
    });
    const input = searchAndAdd(view, "  bo quiet ");
    expect(onToggleAttendance).toHaveBeenCalledWith("zoom-812-2026-08-12", {
      member_id: "m-bo",
      display_name: "Bo Quiet",
      source: "manual",
      present: true,
    });
    expect(input.value).toBe("");
  });

  it("adds nobody for a name that is no member, and says to pick one from the list", () => {
    const onToggleAttendance = vi.fn();
    const view = renderView({
      viewerIsAdmin: true,
      members: [{ id: "m-bo", name: "Bo Quiet" }],
      rosters: { "zoom-812-2026-08-12": { attendees: [] } },
      onToggleAttendance,
    });
    const input = searchAndAdd(view, "Bo");
    expect(onToggleAttendance).not.toHaveBeenCalled();
    expect(input.validationMessage).toBe("Choose a member from the list.");
  });

  it("removes an attendee as an absent manual correction", () => {
    const onToggleAttendance = vi.fn();
    const view = renderView({
      viewerIsAdmin: true,
      members: [{ id: "m-ada", name: "Ada Attendee" }],
      rosters: {
        "zoom-812-2026-08-12": {
          attendees: [
            {
              member_id: "m-ada",
              display_name: "Ada A.",
              source: "participant_report",
              present: true,
            },
          ],
        },
      },
      onToggleAttendance,
    });
    const remove = view.querySelector<HTMLButtonElement>(".meetings__attendee button");
    expect(remove?.getAttribute("aria-label")).toBe("Remove Ada Attendee from this meeting");
    remove?.click();
    expect(onToggleAttendance).toHaveBeenCalledWith("zoom-812-2026-08-12", {
      member_id: "m-ada",
      display_name: "Ada A.",
      source: "manual",
      present: false,
    });
  });

  // An admin's rows arrive without a roster. Saying "nobody is recorded" until it lands would read
  // as "nobody came", and an add on that would save a roster built from nothing.
  it("draws the admin editor from the roster read for that meeting, and nothing before it", () => {
    const members = [
      { id: "m-ada", name: "Ada Attendee" },
      { id: "m-bo", name: "Bo Quiet" },
    ];
    const before = renderView({ viewerIsAdmin: true, members, rosters: {} });
    expect(before.querySelector(".meetings__add-attendee")).toBeNull();
    expect(before.textContent).not.toContain("Nobody is recorded");
    document.body.innerHTML = "";
    const after = renderView({
      viewerIsAdmin: true,
      members,
      rosters: {
        "zoom-812-2026-08-12": {
          attendees: [{ member_id: "m-ada", display_name: "Ada", source: "manual", present: true }],
        },
      },
    });
    expect(attendeeNames(after)).toEqual(["Ada Attendee"]);
    expect(searchOptions(after)).toEqual(["Bo Quiet"]);
  });

  it("asks for an admin's roster on hover, focus and open", () => {
    const onRosterIntent = vi.fn();
    const view = renderView({ viewerIsAdmin: true, rosters: {}, onRosterIntent });
    const fold = view.querySelector<HTMLDetailsElement>("details.meetings__attendance");
    fold?.dispatchEvent(new Event("pointerenter"));
    fold?.querySelector("summary")?.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    if (fold) {
      fold.open = true;
    }
    fold?.dispatchEvent(new Event("toggle"));
    expect(onRosterIntent.mock.calls).toEqual([
      ["zoom-812-2026-08-12", false],
      ["zoom-812-2026-08-12", false],
      ["zoom-812-2026-08-12", true],
    ]);
  });

  it("asks for nothing on a member's fold", () => {
    const onRosterIntent = vi.fn();
    const view = renderView({ onRosterIntent });
    const fold = view.querySelector<HTMLDetailsElement>("details.meetings__attendance");
    fold?.dispatchEvent(new Event("pointerenter"));
    if (fold) {
      fold.open = true;
    }
    fold?.dispatchEvent(new Event("toggle"));
    expect(onRosterIntent).not.toHaveBeenCalled();
  });

  it("distinguishes an empty lab from one that is still loading", () => {
    expect(
      renderView({ meetings: [], loading: true })
        .querySelector('.skeleton[role="status"]')
        ?.getAttribute("aria-label"),
    ).toContain("Loading meetings");
    expect(renderView({ meetings: [], loading: false }).textContent).toContain(
      "No meeting recordings yet",
    );
  });

  it("groups recordings into one dropdown per recurring meeting, the newest open", () => {
    const reading: MeetingSeries = {
      key: "reading group",
      topic: "Reading Group",
      count: 1,
      latest_started_at: "2026-08-05T15:00:00.000Z",
    };
    const older = { ...MEETING, id: "weekly-older", started_at: "2026-08-05T14:00:00.000Z" };
    const view = renderView({
      series: [{ ...WEEKLY, count: 2 }, reading],
      seriesPages: {
        [WEEKLY.key]: {
          meetings: [MEETING, older],
          next_cursor: null,
          loading: false,
          error: null,
        },
      },
    });
    const dropdowns = view.querySelectorAll<HTMLDetailsElement>("[data-testid='meetings-series']");
    expect(dropdowns).toHaveLength(2);
    // The newest series opens on arrival; every other one waits for its reader.
    expect([...dropdowns].map((dropdown) => dropdown.open)).toEqual([true, false]);
    expect(dropdowns[0]?.querySelector("summary")?.textContent).toContain("Weekly Lab Meeting");
    expect(dropdowns[0]?.querySelector("summary")?.textContent).toContain("2 recordings");
    expect(dropdowns[1]?.querySelector("summary")?.textContent).toContain("1 recording");
    // Every recording of the series, newest first, with only the newest one unfolded.
    const recordings = dropdowns[0]?.querySelectorAll("[data-testid='meetings-recording']");
    expect(recordings).toHaveLength(2);
    const folds = [...(recordings ?? [])].map(
      (recording) =>
        recording.querySelector<HTMLDetailsElement>(".meetings__recording-details")?.open,
    );
    expect(folds).toEqual([true, false]);
    // A closed, unread series says it is loading rather than claiming to be empty.
    expect(
      dropdowns[1]
        ?.querySelector('[data-testid="meetings-series-loading"]')
        ?.getAttribute("aria-label"),
    ).toContain("Loading recordings");
  });

  it("reads a series when its dropdown is opened", () => {
    const onOpenSeries = vi.fn();
    const view = renderView({
      series: [WEEKLY, { ...WEEKLY, key: "reading group", topic: "Reading Group" }],
      seriesPages: {},
      onOpenSeries,
    });
    const closed = view.querySelectorAll<HTMLDetailsElement>("[data-testid='meetings-series']")[1];
    if (closed) {
      closed.open = true;
    }
    closed?.dispatchEvent(new Event("toggle"));
    expect(onOpenSeries).toHaveBeenLastCalledWith("reading group");
  });

  it("offers a series' older recordings and disables the button while they load", () => {
    const onShowOlder = vi.fn();
    const page = {
      meetings: [MEETING],
      next_cursor: { started_at: MEETING.started_at, id: MEETING.id },
      loading: false,
      error: null,
    };
    const view = renderView({
      series: [{ ...WEEKLY, count: 14 }],
      seriesPages: { [WEEKLY.key]: page },
      onShowOlder,
    });
    const button = view.querySelector<HTMLButtonElement>("[data-testid='meetings-show-older']");
    expect(button?.textContent).toContain("13 more");
    button?.click();
    expect(onShowOlder).toHaveBeenCalledWith(WEEKLY.key);
    const loading = renderView({
      series: [{ ...WEEKLY, count: 14 }],
      seriesPages: { [WEEKLY.key]: { ...page, loading: true } },
    });
    expect(
      loading.querySelector<HTMLButtonElement>("[data-testid='meetings-show-older']")?.disabled,
    ).toBe(true);
    const complete = renderView({ meetings: [MEETING] });
    expect(complete.querySelector("[data-testid='meetings-show-older']")).toBeNull();
  });

  it("shows a series that failed to load inside its own dropdown", () => {
    const view = renderView({
      series: [WEEKLY],
      seriesPages: {
        [WEEKLY.key]: {
          meetings: [],
          next_cursor: null,
          loading: false,
          error: "Synthetic outage",
        },
      },
    });
    const dropdown = view.querySelector("[data-testid='meetings-series']");
    expect(dropdown?.querySelector(".callout.danger")?.textContent).toContain("Synthetic outage");
  });

  it("shows the request error instead of claiming that no recordings exist", () => {
    const view = renderView({ meetings: [], error: "Service unavailable" });
    expect(view.textContent).toContain("Service unavailable");
    expect(view.textContent).not.toContain("No meeting recordings yet");
  });

  it("explains a meeting with no transcript rather than showing an empty summary", () => {
    const view = renderView({
      meetings: [{ ...MEETING, summary: undefined, transcript: undefined }],
    });
    expect(view.textContent).toContain("No transcript has been attached");
  });

  it("files a meeting from the admin recovery form", () => {
    const onFileMeeting = vi.fn();
    const view = renderView({ viewerIsAdmin: true, onFileMeeting });
    const form = view.querySelector("form");
    const field = (name: string) => form?.querySelector<HTMLInputElement>(`[name=${name}]`);
    field("topic")!.value = "Reading Group";
    field("started_at")!.value = "2026-08-14T11:00";
    field("share_url")!.value = "https://us02web.zoom.us/rec/share/other";
    form?.dispatchEvent(new Event("submit", { cancelable: true, bubbles: true }));
    expect(onFileMeeting).toHaveBeenCalledWith(
      expect.objectContaining({
        topic: "Reading Group",
        share_url: "https://us02web.zoom.us/rec/share/other",
        // The field is wall-clock in the reader's zone; the record stores an instant.
        started_at: new Date("2026-08-14T11:00").toISOString(),
      }),
    );
  });

  it("does not file an incomplete form", () => {
    const onFileMeeting = vi.fn();
    const view = renderView({ viewerIsAdmin: true, onFileMeeting });
    view
      .querySelector("form")
      ?.dispatchEvent(new Event("submit", { cancelable: true, bubbles: true }));
    expect(onFileMeeting).not.toHaveBeenCalled();
  });
});

// The card's subtitle is what identifies a recording when the topic does not -- every notice from
// the older template filed as "Untitled Zoom meeting", so the length beside the date is doing real
// work rather than decorating.
describe("how long the recording runs", () => {
  it("reports the length Zoom stated, to the second", () => {
    const view = renderView({
      meetings: [{ ...MEETING, duration_seconds: 98, duration_minutes: undefined }],
    });
    expect(view.textContent).toContain("1m 38s");
  });

  // 98 seconds rounded to minutes reads "2 min", and anything under thirty seconds rounds away to
  // nothing and vanishes from the card entirely.
  it("does not round a short clip into a minute count", () => {
    const view = renderView({ meetings: [{ ...MEETING, duration_seconds: 20 }] });
    expect(view.textContent).toContain("0m 20s");
    expect(view.textContent).not.toContain("58 min");
  });

  it("switches to hours and minutes once it runs past an hour", () => {
    const view = renderView({
      meetings: [{ ...MEETING, duration_seconds: 2 * 3600 + 5 * 60 + 9 }],
    });
    expect(view.textContent).toContain("2h 5m");
  });

  // The hand-filed meeting length is the last resort: it is the length of the *meeting*, which is
  // not the length of the recording.
  it("falls back to a hand-filed meeting length when no recording length is known", () => {
    const view = renderView({
      meetings: [{ ...MEETING, duration_seconds: undefined, duration_minutes: 58 }],
    });
    expect(view.textContent).toContain("58 min");
  });
});

describe("attendance nudge panel", () => {
  const NUDGE_PREVIEW = {
    streak: 2,
    meeting_label: "Monday meeting",
    meetings: [
      { id: "m2", topic: "Group meeting 2", started_at: "2026-08-17T13:30:00.000Z" },
      { id: "m1", topic: "Group meeting 1", started_at: "2026-08-10T13:30:00.000Z" },
    ],
    absent: [
      {
        member_id: "mei",
        name: "Mei Chen",
        missed_meeting_ids: ["m2", "m1"],
        missed_topics: ["Group meeting 2", "Group meeting 1"],
        reason: "full_member" as const,
      },
    ],
    invite_resolved: true,
    audience_size: 12,
  };

  function nudgeProps(overrides: Partial<NonNullable<AdminBotMeetingsProps["nudge"]>> = {}) {
    return {
      nudge: {
        preview: NUDGE_PREVIEW,
        result: null,
        busy: false,
        error: null,
        onPreview: vi.fn(),
        onSend: vi.fn(),
        ...overrides,
      },
    };
  }

  it("is not offered to a member", () => {
    const container = renderView({ viewerIsAdmin: false, ...nudgeProps() });
    expect(container.querySelector("[data-testid='meetings-nudge']")).toBeNull();
  });

  it("names who has been missing, and how many the button is about", () => {
    const container = renderView({ viewerIsAdmin: true, ...nudgeProps() });
    const list = container.querySelector<HTMLElement>("[data-testid='meetings-nudge-list']");
    expect(list?.textContent).toContain("Mei Chen");
    expect(list?.textContent).toContain("full member");
    // The count is on the button because what it sends names people on Slack: "Send" alone does
    // not say how many.
    expect(
      container.querySelector<HTMLElement>("[data-testid='meetings-nudge-send']")?.textContent,
    ).toContain("1");
  });

  it("loads on first open, and not again on the next toggle", () => {
    const onPreview = vi.fn();
    const container = renderView({
      viewerIsAdmin: true,
      nudge: {
        preview: null,
        result: null,
        busy: false,
        error: null,
        onPreview,
        onSend: vi.fn(),
      },
    });
    const panel = container.querySelector<HTMLDetailsElement>("[data-testid='meetings-nudge']");
    panel!.open = true;
    panel!.dispatchEvent(new Event("toggle"));
    expect(onPreview).toHaveBeenCalledTimes(1);
    panel!.open = false;
    panel!.dispatchEvent(new Event("toggle"));
    expect(onPreview).toHaveBeenCalledTimes(1);
  });

  it("warns when the calendar could not be read, so the list may be short", () => {
    const container = renderView({
      viewerIsAdmin: true,
      ...nudgeProps({ preview: { ...NUDGE_PREVIEW, invite_resolved: false } }),
    });
    expect(container.querySelector("[data-testid='meetings-nudge-no-invite']")).not.toBeNull();
  });

  it("says nothing can qualify yet when fewer than two meetings have a roster", () => {
    const container = renderView({
      viewerIsAdmin: true,
      ...nudgeProps({
        preview: { ...NUDGE_PREVIEW, meetings: [NUDGE_PREVIEW.meetings[0]!], absent: [] },
      }),
    });
    expect(container.textContent).toContain("Fewer than 2 meetings");
    expect(container.querySelector("[data-testid='meetings-nudge-send']")).toBeNull();
  });
});

describe("the recordings archive panel", () => {
  // This tab only lists meetings AdminBot has a summary for. Somebody looking for one it has no row
  // for was given no indication the videos existed anywhere.
  it("points at the share channel even when nothing is listed", () => {
    const container = renderView({ meetings: [] });
    const panel = container.querySelector('[data-testid="meetings-archive"]');
    expect(panel?.textContent).toContain("#jinesis-share");
  });

  it("links out to the unlisted playlist, in a new tab", () => {
    const container = renderView({ meetings: [] });
    const link = container.querySelector<HTMLAnchorElement>(
      '[data-testid="meetings-playlist-link"]',
    );
    expect(link?.getAttribute("href")).toBe(
      "https://www.youtube.com/playlist?list=PLtVBX_ld338VkH1UzdXs03LTKZp8-FBDL",
    );
    // It leaves the app, so it opens in a new tab and does not hand the opener over with it.
    expect(link?.getAttribute("rel")).toContain("noopener");
  });
});

describe("meeting check-in link (admin)", () => {
  const LINK = {
    id: "k3Xy9Qa",
    topic: "Weekly Lab Meeting",
    zoom_join_url: "https://utoronto.zoom.us/j/1234567890?pwd=abc",
    weekday: 1,
    weekdays: [1, 4],
    every_weeks: 1 as const,
    time: "09:30",
    timezone: "America/Toronto",
    window_before_min: 10,
    window_after_min: 5,
  };
  const checkins = (onMap = vi.fn()) => ({
    entries: {
      [WEEKLY.topic]: {
        overview: {
          link: LINK,
          occurrence_date: "2026-11-30",
          checkins: [
            {
              id: "c1",
              occurrence_date: "2026-11-30",
              // Typed as an email; the row shows the roster name it matched.
              display_name: "ada@example.org",
              member_id: "m-ada",
              status: "on_time" as const,
              checked_in_at: "2026-11-30T14:27:00.000Z",
              location: { latitude: 43.6596, longitude: -79.3977, accuracy_m: 20 },
            },
            {
              id: "c2",
              occurrence_date: "2026-11-30",
              display_name: "AL (iPad)",
              status: "late" as const,
              checked_in_at: "2026-11-30T14:52:00.000Z",
            },
          ],
          unmatched: [],
        },
      },
    },
    baseUrl: "https://adminbot.example.org/",
    onLoad: vi.fn(),
    onSaveLink: vi.fn(),
    onException: vi.fn(),
    onMap,
    onDelete: vi.fn(),
  });

  it("removes a check-in only after the admin confirms", () => {
    const entry = checkins();
    const view = renderView({
      viewerIsAdmin: true,
      members: [{ id: "m-ada", name: "Ada Lovelace" }],
      checkins: entry,
    });
    const remove = view.querySelectorAll<HTMLButtonElement>(
      '[data-testid="meetings-checkin-remove"]',
    )[1];
    expect(remove?.getAttribute("aria-label")).toBe("Remove AL (iPad)'s check-in");
    const confirm = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true);
    vi.stubGlobal("confirm", confirm);
    try {
      remove?.click();
      expect(entry.onDelete).not.toHaveBeenCalled();
      remove?.click();
      expect(entry.onDelete).toHaveBeenCalledWith(WEEKLY.topic, "c2");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("shows the link with a copy button, who checked in, and a match control for strangers", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const onMap = vi.fn();
    const view = renderView({
      viewerIsAdmin: true,
      members: [
        { id: "m-ada", name: "Ada Lovelace" },
        { id: "m-grace", name: "Grace Hopper" },
      ],
      checkins: checkins(onMap),
    });

    const url = "https://adminbot.example.org/m/k3Xy9Qa";
    expect(view.querySelector('[data-testid="meetings-checkin-url"]')?.textContent).toBe(url);
    // The Zoom address is the admin's to see, but it is only in the edit form, never the link row.
    expect(view.querySelector(".meetings__checkin-link")?.textContent).not.toContain("zoom.us");
    view.querySelector<HTMLButtonElement>('[data-testid="meetings-checkin-copy"]')?.click();
    expect(writeText).toHaveBeenCalledWith(url);
    const windowLine = view
      .querySelector(".meetings__checkin-window")
      ?.textContent?.replace(/\s+/gu, " ")
      .trim();
    expect(windowLine).toContain("Mondays and Thursdays at 09:30");
    expect(windowLine).toContain("check-in opens 09:20 · on time until 09:35");

    const rows = [...view.querySelectorAll('[data-testid="meetings-checkin-row"]')];
    expect(rows.map((row) => row.textContent?.replace(/\s+/gu, " ").trim())).toEqual([
      expect.stringContaining("Ada Lovelace"),
      expect.stringContaining("AL (iPad)"),
    ]);
    expect(rows[0]?.textContent).not.toContain("ada@example.org");
    expect(rows[0]?.textContent).toContain("09:27 · on time");
    expect(rows[1]?.textContent).toContain("09:52 · late");
    expect(rows[0]?.textContent).toContain("43.6596, -79.3977");
    expect(rows[1]?.textContent).toContain("Location not shared");
    expect(
      view.querySelector('[data-testid="meetings-checkin-location-note"]')?.textContent,
    ).toContain("do not prove who was there");
    // The checklist: on time, late, and the roster members nobody has seen yet.
    const text = (id: string) =>
      view.querySelector(`[data-testid="${id}"]`)?.textContent?.replace(/\s+/gu, " ").trim();
    expect(text("meetings-checkin-onTime")).toContain("On time (1)");
    expect(text("meetings-checkin-onTime")).toContain("Ada Lovelace");
    expect(text("meetings-checkin-late")).toContain("Late (1)");
    expect(text("meetings-checkin-late")).toContain("AL (iPad)");
    expect(text("meetings-checkin-missing")).toBe("Not checked in (1) Grace Hopper");
    // Only the unmatched name carries a match control.
    expect(rows[0]?.querySelector("select")).toBeNull();
    const form = rows[1]?.querySelector<HTMLFormElement>("form");
    const select = form?.querySelector("select");
    expect(select).not.toBeNull();
    select!.value = "m-ada";
    form!.dispatchEvent(new Event("submit", { cancelable: true }));
    expect(onMap).toHaveBeenCalledWith(WEEKLY.topic, "c2", "m-ada");
  });

  it("offers to create a link when the series has none", () => {
    const view = renderView({
      viewerIsAdmin: true,
      checkins: {
        ...checkins(),
        entries: {
          [WEEKLY.topic]: {
            overview: { link: null, occurrence_date: null, checkins: [], unmatched: [] },
          },
        },
      },
    });
    expect(view.querySelector('[data-testid="meetings-checkin-url"]')).toBeNull();
    expect(view.querySelector('[data-testid="meetings-checkin-form"]')).not.toBeNull();
    expect(view.textContent).toContain("Create a check-in link");
  });

  it("renders nothing of it for a member", () => {
    const view = renderView();
    expect(view.querySelector('[data-testid="meetings-checkin"]')).toBeNull();
  });

  it("saves every ticked day, and a meeting date for every other week", () => {
    const base = checkins();
    const view = renderView({ viewerIsAdmin: true, checkins: base });
    const form = view.querySelector<HTMLFormElement>('[data-testid="meetings-checkin-form"]')!;
    const day = (value: string) =>
      form.querySelector<HTMLInputElement>(`input[name="weekdays"][value="${value}"]`)!;
    expect(day("1").checked).toBe(true);
    expect(day("4").checked).toBe(true);
    expect(form.querySelector<HTMLElement>(".meetings__checkin-anchor")?.hidden).toBe(true);
    day("4").checked = false;
    day("3").checked = true;
    const repeats = form.querySelector<HTMLSelectElement>('select[name="every_weeks"]')!;
    repeats.value = "2";
    repeats.dispatchEvent(new Event("change"));
    expect(form.querySelector<HTMLElement>(".meetings__checkin-anchor")?.hidden).toBe(false);
    form.querySelector<HTMLInputElement>('input[name="anchor_date"]')!.value = "2026-11-30";
    form.dispatchEvent(new Event("submit", { cancelable: true }));
    expect(base.onSaveLink).toHaveBeenCalledWith(
      expect.objectContaining({
        weekday: 1,
        weekdays: [1, 3],
        every_weeks: 2,
        anchor_date: "2026-11-30",
        window_before_min: 10,
        window_after_min: 5,
      }),
    );

    // No day ticked: nothing is sent.
    base.onSaveLink.mockClear();
    for (const box of form.querySelectorAll<HTMLInputElement>('input[name="weekdays"]')) {
      box.checked = false;
    }
    form.dispatchEvent(new Event("submit", { cancelable: true }));
    expect(base.onSaveLink).not.toHaveBeenCalled();
  });

  it("lists every series' link, drafts the rest, and shows attendance", () => {
    const onCreateAll = vi.fn();
    const onOpen = vi.fn();
    const board = (state?: MeetingCheckinBoard) => ({
      board: state,
      baseUrl: "https://adminbot.example.org",
      onOpen,
      onCreateAll,
      onSync: vi.fn(),
      onResolve: vi.fn(),
    });
    const closed = renderView({ viewerIsAdmin: true, checkinBoard: board() });
    const fold = closed.querySelector<HTMLDetailsElement>('[data-testid="meetings-board"]')!;
    fold.open = true;
    fold.dispatchEvent(new Event("toggle"));
    expect(onOpen).toHaveBeenCalledTimes(1);

    const view = renderView({
      viewerIsAdmin: true,
      checkinBoard: board({
        series: [
          {
            series_key: "weekly lab meeting",
            topic: "Weekly Lab Meeting",
            count: 4,
            link: LINK,
            draft: {
              weekdays: [1],
              time: "09:30",
              timezone: "America/Toronto",
              every_weeks: 1,
              zoom_from_recording: false,
              from_group_meeting: true,
            },
          },
          {
            series_key: "reading group",
            topic: "Reading Group",
            count: 3,
            link: null,
            draft: {
              weekdays: [3],
              time: "14:00",
              timezone: "America/Toronto",
              every_weeks: 2,
              anchor_date: "2026-11-25",
              zoom_join_url: "https://zoom.us/j/99887766554",
              zoom_from_recording: true,
              from_group_meeting: false,
            },
          },
          {
            series_key: "office hours",
            topic: "Office Hours",
            count: 1,
            link: null,
            draft: {
              weekdays: [5],
              time: "11:00",
              timezone: "America/Toronto",
              every_weeks: 1,
              zoom_from_recording: false,
              from_group_meeting: false,
            },
          },
        ],
        attendance: {
          since: "2026-10-05",
          weeks: 8,
          series: [
            {
              link_id: "k3Xy9Qa",
              topic: "Weekly Lab Meeting",
              meeting_dates: ["2026-11-23", "2026-11-30"],
              checkins: 5,
              on_time: 4,
              late: 1,
              unmatched: 1,
            },
          ],
          members: [
            {
              member_id: "m-ada",
              name: "Ada Lovelace",
              expected: 2,
              attended: 2,
              late: 0,
              rate: 1,
              recent: [
                { date: "2026-11-23", topic: "Weekly Lab Meeting", status: "on_time" },
                { date: "2026-11-30", topic: "Weekly Lab Meeting", status: "on_time" },
              ],
            },
            {
              member_id: "m-grace",
              name: "Grace Hopper",
              expected: 2,
              attended: 1,
              late: 1,
              rate: 0.5,
              recent: [
                { date: "2026-11-23", topic: "Weekly Lab Meeting", status: "missed" },
                { date: "2026-11-30", topic: "Weekly Lab Meeting", status: "late" },
              ],
            },
          ],
        },
      }),
    });
    const flat = (node: Element | null | undefined) =>
      node?.textContent?.replace(/\s+/gu, " ").trim() ?? "";
    const linked = view.querySelectorAll('[data-testid="meetings-board-linked"]');
    expect(linked).toHaveLength(1);
    expect(flat(linked[0])).toContain("Mondays and Thursdays · 09:30");
    const drafts = [...view.querySelectorAll('[data-testid="meetings-board-draft"]')].map(flat);
    expect(drafts[0]).toContain("would be Every other Wednesday at 14:00");
    expect(drafts[0]).toContain("Zoom address read from a recording");
    expect(drafts[1]).toContain("No Zoom address");
    // Only the series with a Zoom address can be created in one go.
    const create = view.querySelector<HTMLButtonElement>(
      '[data-testid="meetings-board-create-all"]',
    );
    expect(flat(create)).toBe("Create check-in links for all series (1)");
    create!.click();
    expect(onCreateAll).toHaveBeenCalledTimes(1);

    expect(flat(view.querySelector('[data-testid="meetings-board-series"]'))).toContain(
      "2 meetings · 5 check-ins · 1 late · 1 to match",
    );
    const rows = [...view.querySelectorAll('[data-testid="meetings-board-members"] tbody tr')];
    // Lowest rate first: who an admin is looking for.
    expect(rows.map(flat)).toEqual([
      expect.stringMatching(/^Grace Hopper 50% 1\/2 1/u),
      expect.stringMatching(/^Ada Lovelace 100% 2\/2 0/u),
    ]);
    expect(
      [...rows[0].querySelectorAll(".meetings__dot")].map((dot) => dot.className.split("--")[1]),
    ).toEqual(["missed", "late"]);
  });

  const flat = (node: Element | null | undefined) =>
    node?.textContent?.replace(/\s+/gu, " ").trim() ?? "";

  it("lists the next weeks with Move and Cancel, and Undo on a week already changed", () => {
    const base = checkins();
    const entry = base.entries[WEEKLY.topic];
    const view = renderView({
      viewerIsAdmin: true,
      checkins: {
        ...base,
        entries: {
          [WEEKLY.topic]: {
            overview: {
              ...entry.overview,
              link: {
                ...LINK,
                weekdays: [1],
                history: [
                  {
                    until: "2026-11-25",
                    weekday: 3,
                    weekdays: [3],
                    every_weeks: 1,
                    time: "14:00",
                    timezone: "America/Toronto",
                  },
                ],
              },
              upcoming: [
                {
                  occurrence_date: "2026-12-07",
                  date: "2026-12-08",
                  weekday: 2,
                  time: "11:00",
                  starts_at: "2026-12-08T16:00:00.000Z",
                  state: "moved",
                  zoom_join_url: "https://zoom.us/j/9999999999",
                  source: "admin",
                },
                {
                  occurrence_date: "2026-12-14",
                  date: "2026-12-14",
                  weekday: 1,
                  time: "09:30",
                  starts_at: "2026-12-14T14:30:00.000Z",
                  state: "scheduled",
                },
                {
                  occurrence_date: "2026-12-21",
                  date: "2026-12-21",
                  weekday: 1,
                  time: "09:30",
                  starts_at: "2026-12-21T14:30:00.000Z",
                  state: "cancelled",
                  source: "calendar",
                },
              ],
            },
          },
        },
      },
    });
    // Why older weeks look different: the schedule before the last permanent change.
    expect(flat(view.querySelector('[data-testid="meetings-checkin-was"]'))).toBe(
      "Before Wed 25 Nov: Wednesdays at 14:00",
    );
    const rows = [...view.querySelectorAll('[data-testid="meetings-upcoming-row"]')];
    expect(rows.map((row) => row.getAttribute("data-state"))).toEqual([
      "moved",
      "scheduled",
      "cancelled",
    ]);
    expect(flat(rows[0])).toContain("Mon 7 Dec Moved to Tue 8 Dec, 11:00");
    expect(flat(rows[0])).toContain("different Zoom");
    expect(flat(rows[2])).toContain("from the calendar");

    // Undo clears a change; Cancel week sends a cancellation.
    rows[0].querySelector<HTMLButtonElement>('[data-testid="meetings-upcoming-undo"]')!.click();
    expect(base.onException).toHaveBeenLastCalledWith(WEEKLY.topic, "2026-12-07");
    rows[1].querySelector<HTMLButtonElement>('[data-testid="meetings-upcoming-cancel"]')!.click();
    expect(base.onException).toHaveBeenLastCalledWith(WEEKLY.topic, "2026-12-14", {
      kind: "cancelled",
    });
    // Move: a new day and time, and a different Zoom room for that week only.
    const form = rows[1].querySelector<HTMLFormElement>(".meetings__upcoming-move form")!;
    form.querySelector<HTMLInputElement>('input[name="date"]')!.value = "2026-12-15";
    form.querySelector<HTMLInputElement>('input[name="time"]')!.value = "11:00";
    form.querySelector<HTMLInputElement>('input[name="zoom_join_url"]')!.value =
      "https://zoom.us/j/5555555555";
    form.dispatchEvent(new Event("submit", { cancelable: true }));
    expect(base.onException).toHaveBeenLastCalledWith(WEEKLY.topic, "2026-12-14", {
      kind: "moved",
      date: "2026-12-15",
      time: "11:00",
      zoom_join_url: "https://zoom.us/j/5555555555",
    });
  });

  it("shows a cancelled week with no missing list, and a moved week where it was held", () => {
    const base = checkins();
    const at = (exception: NonNullable<AdminBotMeetingsProps["checkins"]>["entries"][string]) =>
      renderView({
        viewerIsAdmin: true,
        members: [{ id: "m-grace", name: "Grace Hopper" }],
        checkins: { ...base, entries: { [WEEKLY.topic]: exception } },
      });
    const overview = base.entries[WEEKLY.topic].overview;
    const cancelled = at({
      overview: {
        ...overview,
        checkins: [],
        exception: {
          occurrence_date: "2026-11-30",
          kind: "cancelled",
          source: "admin",
          created_by: "zhijing",
          created_at: "2026-11-20T00:00:00.000Z",
        },
      },
    });
    expect(flat(cancelled.querySelector('[data-testid="meetings-checkin-cancelled"]'))).toBe(
      "Cancelled that week. Nobody is counted missing.",
    );
    expect(cancelled.querySelector('[data-testid="meetings-checkin-missing"]')).toBeNull();
    document.body.innerHTML = "";
    const moved = at({
      overview: {
        ...overview,
        exception: {
          occurrence_date: "2026-11-30",
          kind: "moved",
          date: "2026-12-01",
          time: "11:00",
          source: "admin",
          created_by: "zhijing",
          created_at: "2026-11-20T00:00:00.000Z",
        },
      },
    });
    expect(flat(moved.querySelector('[data-testid="meetings-checkin-moved"]'))).toBe(
      "Held on Tue 1 Dec at 11:00.",
    );
    expect(moved.querySelector('[data-testid="meetings-checkin-missing"]')).not.toBeNull();
  });

  it("sends the date a permanent change applies from", () => {
    const base = checkins();
    const view = renderView({ viewerIsAdmin: true, checkins: base });
    const form = view.querySelector<HTMLFormElement>('[data-testid="meetings-checkin-form"]')!;
    form.querySelector<HTMLInputElement>('input[name="effective_from"]')!.value = "2026-12-09";
    form.dispatchEvent(new Event("submit", { cancelable: true }));
    expect(base.onSaveLink).toHaveBeenCalledWith(
      expect.objectContaining({ effective_from: "2026-12-09" }),
    );
    // Left blank, the change is the series' schedule from now on, with no date sent.
    base.onSaveLink.mockClear();
    form.querySelector<HTMLInputElement>('input[name="effective_from"]')!.value = "";
    form.dispatchEvent(new Event("submit", { cancelable: true }));
    expect(base.onSaveLink.mock.calls[0]?.[0]).not.toHaveProperty("effective_from");
  });

  it("says which links follow the calendar, which invites carry them, and what needs a look", () => {
    const row = (
      topic: string,
      calendar?: { following: boolean; invite: "off" | "current" | "waiting" },
    ) => ({
      series_key: topic.toLowerCase(),
      topic,
      count: 0,
      link: {
        id: "k3Xy9Qa",
        topic,
        zoom_join_url: "https://example.zoom.us/j/1111111111",
        weekday: 1,
        weekdays: [1],
        every_weeks: 1 as const,
        time: "09:30",
        timezone: "America/Toronto",
        window_before_min: 10,
        window_after_min: 10,
        ...(calendar ? { calendar: { series_id: topic, title: topic, ...calendar } } : {}),
      },
      draft: {
        weekdays: [1],
        time: "09:30",
        timezone: "America/Toronto",
        every_weeks: 1 as const,
        zoom_from_recording: false,
        from_group_meeting: false,
      },
    });
    const board = (calendar: "read" | "unavailable") => ({
      baseUrl: "https://adminbot.example.org",
      onOpen: vi.fn(),
      onCreateAll: vi.fn(),
      onSync: vi.fn(),
      onResolve: vi.fn(),
      board: {
        series: [
          row("Monday Lab Meeting", { following: true, invite: "current" }),
          row("Wednesday Seminar", { following: true, invite: "waiting" }),
          row("Reading Group", { following: true, invite: "off" }),
          row("Old Series", { following: false, invite: "off" }),
          row("Kept By Hand"),
        ],
        calendar: {
          checked_at: "2026-12-03T15:00:00.000Z",
          calendar,
          created: 0,
          updated: 0,
          invites: { state: "on" as const, written: 0, failed: 0 },
          problems:
            calendar === "read"
              ? [{ topic: "Twins", message: "Another meeting is also called Twins." }]
              : [],
        },
      },
    });
    const view = renderView({ viewerIsAdmin: true, checkinBoard: board("read") });
    const rows = [...view.querySelectorAll('[data-testid="meetings-board-linked"]')];
    expect(
      rows.map((entry) => flat(entry.querySelector('[data-testid="meetings-board-calendar"]'))),
    ).toEqual([
      "In the calendar invite",
      "Not in the invite yet",
      "Follows the calendar",
      "No longer follows the calendar",
      "",
    ]);
    expect(flat(view.querySelector('[data-testid="meetings-sync-followed"]'))).toContain(
      "Links follow the lab calendar by themselves. Last checked",
    );
    expect(flat(view.querySelector('[data-testid="meetings-sync-problems"]'))).toBe(
      "Another meeting is also called Twins.",
    );
    const down = renderView({ viewerIsAdmin: true, checkinBoard: board("unavailable") });
    expect(flat(down.querySelector('[data-testid="meetings-sync-followed"]'))).toContain(
      "could not be read",
    );
    expect(down.querySelector('[data-testid="meetings-sync-problems"]')).toBeNull();
  });

  it("checks the lab calendar and offers one-click answers to what it flags", () => {
    const onSync = vi.fn();
    const onResolve = vi.fn();
    const view = renderView({
      viewerIsAdmin: true,
      checkinBoard: {
        baseUrl: "https://adminbot.example.org",
        onOpen: vi.fn(),
        onCreateAll: vi.fn(),
        onSync,
        onResolve,
        board: {
          series: [],
          sync: {
            calendar: "read",
            applied: [
              {
                link_id: "k3Xy9Qa",
                topic: "Weekly Lab Meeting",
                occurrence_date: "2026-12-07",
                action: "moved",
                date: "2026-12-08",
                time: "11:00",
              },
            ],
            flags: [
              {
                link_id: "k3Xy9Qa",
                topic: "Weekly Lab Meeting",
                kind: "missing_event",
                occurrence_date: "2026-12-21",
                date: "2026-12-21",
                source: "calendar",
                message: "No calendar event on Mon 21 Dec.",
              },
              {
                link_id: "k3Xy9Qa",
                topic: "Weekly Lab Meeting",
                kind: "unscheduled_event",
                occurrence_date: "2026-12-14",
                date: "2026-12-17",
                time: "15:00",
                source: "calendar",
                message: "A calendar event on Thu 17 Dec at 15:00.",
              },
              {
                link_id: "k3Xy9Qa",
                topic: "Weekly Lab Meeting",
                kind: "schedule_mismatch",
                date: "2026-12-28",
                source: "calendar",
                message: "The calendar series is at 10:00.",
              },
            ],
          },
        },
      },
    });
    view.querySelector<HTMLButtonElement>('[data-testid="meetings-sync-run"]')!.click();
    expect(onSync).toHaveBeenCalledTimes(1);
    expect(flat(view.querySelector('[data-testid="meetings-sync-applied"]'))).toBe(
      "Weekly Lab Meeting: Mon 7 Dec moved to Tue 8 Dec, 11:00 (from the calendar)",
    );
    const flags = [...view.querySelectorAll('[data-testid="meetings-sync-flags"] li')];
    expect(flags).toHaveLength(3);
    // A mismatch has no one-click answer; it is for an admin to read.
    expect(flags[2].querySelector("button")).toBeNull();
    view.querySelector<HTMLButtonElement>('[data-testid="meetings-sync-cancel"]')!.click();
    expect(onResolve).toHaveBeenLastCalledWith("Weekly Lab Meeting", "2026-12-21", {
      kind: "cancelled",
    });
    const move = view.querySelector<HTMLButtonElement>('[data-testid="meetings-sync-move"]')!;
    expect(flat(move)).toBe("Move Mon 14 Dec here");
    move.click();
    expect(onResolve).toHaveBeenLastCalledWith("Weekly Lab Meeting", "2026-12-14", {
      kind: "moved",
      date: "2026-12-17",
      time: "15:00",
    });
  });

  it("shows no board to a member", () => {
    const view = renderView();
    expect(view.querySelector('[data-testid="meetings-board"]')).toBeNull();
  });
});
