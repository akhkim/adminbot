import { beforeEach, describe, expect, it, vi } from "vitest";

const fetchCalendarEvents = vi.fn();
const draftCalendarEvent = vi.fn();
const createCalendarEvent = vi.fn();
const updateCalendarEvent = vi.fn();
const inviteToCalendarEvent = vi.fn();
const cancelCalendarEvent = vi.fn();
let currentToken = "token";

vi.mock("../auth/session.ts", () => ({
  loadStoredMemberSession: () => ({ sessionToken: currentToken }),
  resolveAdminBotBaseUrl: () => "http://localhost",
}));
vi.mock("../api/calendar.ts", () => ({
  fetchCalendarEvents: (...args: unknown[]) => fetchCalendarEvents(...args),
  draftCalendarEvent: (...args: unknown[]) => draftCalendarEvent(...args),
  createCalendarEvent: (...args: unknown[]) => createCalendarEvent(...args),
  updateCalendarEvent: (...args: unknown[]) => updateCalendarEvent(...args),
  inviteToCalendarEvent: (...args: unknown[]) => inviteToCalendarEvent(...args),
  cancelCalendarEvent: (...args: unknown[]) => cancelCalendarEvent(...args),
}));

const {
  cancelAdminBotCalendarEvent,
  inviteAdminBotCalendarAudience,
  loadAdminBotCalendar,
  requestAdminBotCalendarDraft,
  saveAdminBotCalendarEvent,
} = await import("./calendar.ts");

type Host = Parameters<typeof loadAdminBotCalendar>[0];

function host(overrides: Partial<Host> = {}): Host {
  return { settings: {}, ...overrides } as Host;
}

beforeEach(() => {
  vi.clearAllMocks();
  currentToken = "token";
  fetchCalendarEvents.mockResolvedValue({ ok: true, value: { events: [], calendar: null } });
  createCalendarEvent.mockResolvedValue({
    ok: true,
    value: { action_id: "a", status: "executed" },
  });
  updateCalendarEvent.mockResolvedValue({
    ok: true,
    value: { action_id: "a", status: "executed" },
  });
  cancelCalendarEvent.mockResolvedValue({
    ok: true,
    value: { action_id: "a", status: "executed" },
  });
  inviteToCalendarEvent.mockResolvedValue({
    ok: true,
    value: { action_id: "a", status: "executed" },
  });
});

describe("inviteAdminBotCalendarAudience", () => {
  const event = { id: "evt-1", summary: "Lab retreat", start: "2026-09-01T13:00:00-04:00" };

  it("sends the removals and the list the event is left with", async () => {
    const app = host();
    await inviteAdminBotCalendarAudience(app, {
      event,
      emails: ["new@cs.toronto.edu"],
      remove: ["gone@cs.toronto.edu"],
      remaining: ["stays@elsewhere.org", "new@cs.toronto.edu"],
      reason: "Selected on the Calendar tab: based in Toronto.",
    });

    const [eventId, request] = inviteToCalendarEvent.mock.calls[0] as [
      string,
      Record<string, unknown>,
    ];
    expect(eventId).toBe("evt-1");
    expect(request).toMatchObject({
      attendees: ["new@cs.toronto.edu"],
      remove: ["gone@cs.toronto.edu"],
      remaining_attendees: ["stays@elsewhere.org", "new@cs.toronto.edu"],
    });
    expect(app.adminBotNotice?.text).toContain("Invited 1 person");
    expect(app.adminBotNotice?.text).toContain("removed 1 person");
  });

  // An additive send must not start carrying a removal key it never meant, since an empty
  // `remaining_attendees` alongside one is exactly what the route refuses.
  it("says nothing about removals when there are none", async () => {
    await inviteAdminBotCalendarAudience(host(), {
      event,
      emails: ["new@cs.toronto.edu"],
      remove: [],
      remaining: ["new@cs.toronto.edu"],
      reason: "why",
    });
    const [, request] = inviteToCalendarEvent.mock.calls[0] as [string, Record<string, unknown>];
    expect(request.remove).toBeUndefined();
    expect(request.remaining_attendees).toBeUndefined();
  });

  // Syncing a guest list down to the filters is a real send with nobody joining.
  it("still sends when the call only removes people", async () => {
    const app = host();
    await inviteAdminBotCalendarAudience(app, {
      event,
      emails: [],
      remove: ["gone@cs.toronto.edu"],
      remaining: ["stays@elsewhere.org"],
      reason: "why",
    });
    expect(inviteToCalendarEvent).toHaveBeenCalledTimes(1);
    expect(app.adminBotNotice?.text).toContain("removed 1 person");
  });

  it("does nothing when neither half names anybody", async () => {
    await inviteAdminBotCalendarAudience(host(), {
      event,
      emails: [],
      remove: [],
      remaining: [],
      reason: "why",
    });
    expect(inviteToCalendarEvent).not.toHaveBeenCalled();
  });
});

describe("loadAdminBotCalendar", () => {
  it("does not restore A's events when an old fetch finishes after B signs in", async () => {
    let finish: ((value: unknown) => void) | undefined;
    fetchCalendarEvents.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    const app = host({ calendarEvents: [{ id: "b-event" }] as never });
    const pending = loadAdminBotCalendar(app);
    currentToken = "token-b";
    app.calendarEvents = [];
    app.calendarEventsLoading = false;
    finish?.({ ok: true, value: { events: [{ id: "a-event" }], calendar: null } });
    await pending;
    expect(app.calendarEvents).toEqual([]);
    expect(app.calendarEventsLoading).toBe(false);
  });

  // The grid draws a whole month. Asking the service for "now onwards" would leave the days
  // earlier this month drawn as empty when they are not — the reader has no way to tell the
  // difference between "nothing booked" and "not fetched".
  it("asks for the whole month it is about to draw, including days already past", async () => {
    vi.setSystemTime(new Date("2026-09-15T12:00:00Z"));
    const app = host();
    await loadAdminBotCalendar(app);

    const [params] = fetchCalendarEvents.mock.calls[0] as [{ from: string; to: string }];
    expect(params.from).toBe("2026-09-01T00:00:00.000Z");
    expect(params.to).toBe("2026-10-01T00:00:00.000Z");
    // Pinned, so every later load agrees with what is on screen.
    expect(app.calendarMonth).toBe("2026-09-01");
  });

  it("asks for the month the operator navigated to", async () => {
    const app = host({ calendarMonth: "2026-12-01" });
    await loadAdminBotCalendar(app);

    const [params] = fetchCalendarEvents.mock.calls[0] as [{ from: string; to: string }];
    expect(params.from).toBe("2026-12-01T00:00:00.000Z");
    expect(params.to).toBe("2027-01-01T00:00:00.000Z");
  });

  it("keeps whatever the calendar already holds, not only what this tab created", async () => {
    fetchCalendarEvents.mockResolvedValue({
      ok: true,
      value: {
        events: [{ id: "external-1", summary: "Someone else's meeting", start: "2026-09-02" }],
        calendar: { id: "jinesis.lab@gmail.com", timezone: "America/Toronto", embed_url: "u" },
      },
    });
    const app = host();
    await loadAdminBotCalendar(app);

    expect(app.calendarEvents).toHaveLength(1);
    expect(app.calendarSource?.id).toBe("jinesis.lab@gmail.com");
  });

  // "Empty" and "could not read" look identical on a grid, so a failure has to say so.
  it("reports a read failure instead of drawing an empty month", async () => {
    fetchCalendarEvents.mockResolvedValue({
      ok: false,
      kind: "auth-failed",
      message: "could not read the calendar: gog: no token",
    });
    const app = host();
    await loadAdminBotCalendar(app);

    expect(app.calendarEventsError).toContain("gog: no token");
    expect(app.calendarEvents).toEqual([]);
  });
});

describe("requestAdminBotCalendarDraft", () => {
  it("puts the instruction in the transcript and clears the box", async () => {
    draftCalendarEvent.mockResolvedValue({
      ok: true,
      value: { summary: "Lunch", start: "2026-09-15T13:00", end: "2026-09-15T14:00" },
    });
    const app = host({ calendarPrompt: "lunch tuesday at 1" });
    await requestAdminBotCalendarDraft(app);

    expect(app.calendarMessages?.[0]).toEqual({ role: "user", content: "lunch tuesday at 1" });
    expect(app.calendarMessages?.[1]?.role).toBe("assistant");
    expect(app.calendarMessages?.[1]?.content).toContain("Lunch");
    expect(app.calendarPrompt).toBe("");
  });

  it("says a refusal in the conversation, where the reader is looking", async () => {
    draftCalendarEvent.mockResolvedValue({
      ok: false,
      kind: "auth-failed",
      message: "the draft ends before it starts",
    });
    const app = host({ calendarPrompt: "move it to yesterday" });
    await requestAdminBotCalendarDraft(app);

    expect(app.calendarMessages?.at(-1)).toEqual({
      role: "assistant",
      content: "the draft ends before it starts",
    });
    expect(app.calendarDraftError).toBe("the draft ends before it starts");
  });

  it("tells the model what the event says when one is being changed", async () => {
    draftCalendarEvent.mockResolvedValue({
      ok: true,
      value: { summary: "Retreat", start: "2026-09-15T13:00", end: "2026-09-15T14:00" },
    });
    const app = host({
      calendarPrompt: "move it to Thursday",
      calendarEditingEventId: "evt-1",
      calendarEvents: [
        { id: "evt-1", summary: "Retreat", start: "2026-09-01T13:00:00-04:00", location: "Lounge" },
      ],
    });
    await requestAdminBotCalendarDraft(app);

    const [request] = draftCalendarEvent.mock.calls[0] as [{ editing?: { summary: string } }];
    expect(request.editing).toMatchObject({ summary: "Retreat", location: "Lounge" });
  });
});

// "AdminBot tools are not available in this Gateway. Enable the adminbot plugin…" is about the
// agent's plugin configuration and has nothing to do with an HTTP call failing. Reusing it here
// sent the operator to look in entirely the wrong place.
describe("an unreachable service", () => {
  it("names the address it could not reach, not the Gateway plugin", async () => {
    fetchCalendarEvents.mockResolvedValue({ ok: false, kind: "unreachable" });
    const app = host();
    await loadAdminBotCalendar(app);

    expect(app.calendarEventsError).toContain("http://localhost");
    expect(app.calendarEventsError).toContain("ADMINBOT_ALLOWED_ORIGINS");
    expect(app.calendarEventsError).not.toContain("Gateway");
  });

  it("says the same on a failed write", async () => {
    createCalendarEvent.mockResolvedValue({ ok: false, kind: "unreachable" });
    const app = host({
      calendarDraft: { summary: "x", start: "2026-09-18T13:00", end: "2026-09-18T14:00" },
    });
    await saveAdminBotCalendarEvent(app);

    expect(app.adminBotNotice?.text).toContain("Could not reach the AdminBot service");
    expect(app.adminBotNotice?.text).not.toContain("plugin");
  });
});

describe("saveAdminBotCalendarEvent", () => {
  const draft = {
    summary: "Reading group lunch",
    start: "2026-09-18T13:00",
    end: "2026-09-18T14:00",
  };

  // Drafting "next Tuesday" while looking at August can land the event in September. Reloading the
  // month on screen would then show nothing, which looks exactly like the save having failed.
  it("moves the grid to the month the event landed in", async () => {
    const app = host({ calendarMonth: "2026-08-01", calendarDraft: draft });
    await saveAdminBotCalendarEvent(app);

    expect(createCalendarEvent).toHaveBeenCalledTimes(1);
    expect(app.calendarMonth).toBe("2026-09-01");
    // And reloads, so the new event is actually on the grid.
    const [params] = fetchCalendarEvents.mock.calls[0] as [{ from: string }];
    expect(params.from).toBe("2026-09-01T00:00:00.000Z");
  });

  // The failure the operator was hitting: the write failed and nothing on screen said so.
  it("reports a failure with the service's own words", async () => {
    createCalendarEvent.mockResolvedValue({
      ok: false,
      kind: "auth-failed",
      message: "gog calendar create failed: token expired",
    });
    const app = host({ calendarDraft: draft });
    await saveAdminBotCalendarEvent(app);

    expect(app.adminBotNotice).toEqual({
      kind: "error",
      text: "gog calendar create failed: token expired",
    });
    // The draft survives a failure, so the operator can retry rather than retype it.
    expect(app.calendarDraft).toEqual(draft);
  });

  it.each([null, "evt-1"])("preserves an unexecuted draft (editing %s)", async (editingId) => {
    const mock = editingId ? updateCalendarEvent : createCalendarEvent;
    mock.mockResolvedValue({ ok: true, value: { action_id: "a-42", status: "simulated" } });
    const app = host({ calendarDraft: draft, calendarEditingEventId: editingId });
    await saveAdminBotCalendarEvent(app);

    expect(app.adminBotNotice).toEqual({
      kind: "error",
      text: "The calendar change did not run (simulated). The event was not saved. See action a-42 on the Actions tab.",
    });
    expect(app.calendarDraft).toBe(draft);
    expect(app.calendarEditingEventId).toBe(editingId);
    expect(fetchCalendarEvents).not.toHaveBeenCalled();
  });

  it("updates instead of creating when an event is being edited", async () => {
    const app = host({
      calendarDraft: draft,
      calendarEditingEventId: "evt-1",
      calendarEvents: [{ id: "evt-1", summary: "Old", start: "2026-09-18T13:00:00-04:00" }],
    });
    await saveAdminBotCalendarEvent(app);

    expect(updateCalendarEvent).toHaveBeenCalledTimes(1);
    expect(createCalendarEvent).not.toHaveBeenCalled();
    expect(updateCalendarEvent.mock.calls[0][0]).toBe("evt-1");
    expect(app.calendarEditingEventId).toBeNull();
  });
});

describe("cancelAdminBotCalendarEvent", () => {
  const event = { id: "evt-1", summary: "Lab retreat", start: "2026-09-01T13:00:00-04:00" };

  it("refreshes, clears stale selections, and prevents a duplicate write while pending", async () => {
    const app = host({
      calendarOpenEventId: event.id,
      calendarSelectedEventId: event.id,
      calendarEditingEventId: event.id,
      calendarDraft: { summary: "Old draft", start: event.start, end: event.start },
      calendarEvents: [event],
    });
    const pending = cancelAdminBotCalendarEvent(app, event);
    await cancelAdminBotCalendarEvent(app, event);
    await pending;

    expect(cancelCalendarEvent).toHaveBeenCalledExactlyOnceWith(
      event.id,
      "token",
      "http://localhost",
    );
    expect(fetchCalendarEvents).toHaveBeenCalledTimes(1);
    expect(app.calendarBusy).toBe(false);
    expect(app.calendarOpenEventId).toBeNull();
    expect(app.calendarSelectedEventId).toBeNull();
    expect(app.calendarEditingEventId).toBeNull();
    expect(app.calendarDraft).toBeNull();
    expect(app.calendarEvents).toEqual([]);
    expect(app.adminBotNotice?.kind).toBe("success");
  });

  it("does not act if a different event is open", async () => {
    await cancelAdminBotCalendarEvent(host({ calendarOpenEventId: "evt-2" }), event);
    expect(cancelCalendarEvent).not.toHaveBeenCalled();
  });

  it("shows the server's recurring-series refusal without closing or dropping the event", async () => {
    const message = "Choose one occurrence instead of canceling the recurring series.";
    cancelCalendarEvent.mockResolvedValue({ ok: false, kind: "auth-failed", message });
    const app = host({ calendarOpenEventId: event.id, calendarEvents: [event] });
    await cancelAdminBotCalendarEvent(app, event);

    expect(app.calendarCancelError).toBe(message);
    expect(app.adminBotNotice).toEqual({ kind: "error", text: message });
    expect(app.calendarOpenEventId).toBe(event.id);
    expect(app.calendarEvents).toEqual([event]);
    expect(fetchCalendarEvents).not.toHaveBeenCalled();
  });

  it("does not clear an event or report success for a simulated cancellation", async () => {
    cancelCalendarEvent.mockResolvedValue({
      ok: true,
      value: { action_id: "a-42", status: "simulated" },
    });
    const app = host({ calendarOpenEventId: event.id, calendarEvents: [event] });
    await cancelAdminBotCalendarEvent(app, event);

    expect(app.adminBotNotice?.kind).toBe("error");
    expect(app.calendarCancelError).toContain("The event was not canceled");
    expect(app.calendarOpenEventId).toBe(event.id);
    expect(app.calendarEvents).toEqual([event]);
    expect(fetchCalendarEvents).not.toHaveBeenCalled();
  });
});

// A 200 is not proof the calendar changed: a dry run, or a connector that declined to deliver,
// both answer ok with status "simulated". Reporting that as a success is how a removal that never
// happened reads as one that did.
describe("an action the service did not execute", () => {
  it("says so rather than claiming the people were removed", async () => {
    inviteToCalendarEvent.mockResolvedValue({
      ok: true,
      value: { action_id: "a-42", status: "simulated" },
    });
    const app = host();
    await inviteAdminBotCalendarAudience(app, {
      event: { id: "evt-1", summary: "Monday group meeting", start: "2026-09-14T09:30:00-04:00" },
      emails: [],
      remove: ["gone@cs.toronto.edu"],
      remaining: ["stays@cs.toronto.edu"],
      reason: "Selected on the Calendar tab: member type full.",
    });
    expect(app.adminBotNotice?.kind).toBe("error");
    expect(app.adminBotNotice?.text).toContain("simulated");
    expect(app.adminBotNotice?.text).toContain("a-42");
    expect(app.adminBotNotice?.text).not.toContain("removed 1 person");
  });
});
