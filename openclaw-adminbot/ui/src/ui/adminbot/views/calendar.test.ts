import { render } from "lit";
import { describe, expect, it, vi } from "vitest";
import type { AppViewState } from "../../app-view-state.ts";
import type { AdminBotLabMember, AdminBotPaperRecord } from "../controllers/admin.ts";
import { calendarInviteSelection, renderAdminBotCalendar } from "./calendar.ts";

function member(overrides: Partial<AdminBotLabMember> = {}): AdminBotLabMember {
  return {
    id: "m1",
    name: "Ada Lovelace",
    email: "ada@cs.toronto.edu",
    privilege_level: "member",
    access: [],
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
    ...overrides,
  } as AdminBotLabMember;
}

function paper(overrides: Partial<AdminBotPaperRecord> = {}): AdminBotPaperRecord {
  return {
    id: "p1",
    title: "On analytical engines",
    authors: ["Ada Lovelace"],
    current_step: "drafting",
    artifacts: { conference: "NeurIPS 2026" },
    ...overrides,
  } as AdminBotPaperRecord;
}

function state(overrides: Partial<AppViewState> = {}): AppViewState {
  return {
    adminBotRosterLoadedAt: Date.now(),
    adminBotData: {
      members: [member()],
      papers: [paper()],
      proposals: [],
      executions: [],
      nudges: [],
      settings: null,
      sensitiveInfo: null,
      loadedAt: Date.now(),
    },
    calendarEvents: [
      {
        id: "evt-1",
        summary: "Lab retreat",
        start: "2026-09-01T13:00:00-04:00",
        end: "2026-09-01T17:00:00-04:00",
        location: "DCS lounge",
      },
    ],
    ...overrides,
  } as unknown as AppViewState;
}

function renderToDiv(view: AppViewState): HTMLElement {
  const container = document.createElement("div");
  render(renderAdminBotCalendar(view), container);
  return container;
}

describe("the draft panel", () => {
  it("will not draft an empty prompt", () => {
    const container = renderToDiv(state({ calendarPrompt: "  " } as Partial<AppViewState>));
    const submit = container.querySelector<HTMLButtonElement>(
      '[data-testid="calendar-draft-submit"]',
    );
    expect(submit?.disabled).toBe(true);
  });

  it("asks the controller for a draft on submit", () => {
    const requestCalendarDraft = vi.fn().mockResolvedValue(undefined);
    const container = renderToDiv(
      state({
        calendarPrompt: "lunch tuesday at 1",
        requestCalendarDraft,
      } as Partial<AppViewState>),
    );
    container
      .querySelector<HTMLFormElement>('[data-testid="calendar-draft-panel"] form')
      ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    expect(requestCalendarDraft).toHaveBeenCalledTimes(1);
  });

  // The model's answer is a draft, not a decision: every field is editable before it is filed.
  it("shows the returned draft in editable fields", () => {
    const container = renderToDiv(
      state({
        calendarDraft: {
          summary: "Reading group lunch",
          start: "2026-08-18T13:00",
          end: "2026-08-18T14:00",
          location: "DCS lounge",
          timezone: "America/Toronto",
        },
      } as Partial<AppViewState>),
    );
    expect(
      container.querySelector<HTMLInputElement>('[data-testid="calendar-draft-summary"]')?.value,
    ).toBe("Reading group lunch");
    expect(
      container.querySelector<HTMLInputElement>('[data-testid="calendar-draft-start"]')?.value,
    ).toBe("2026-08-18T13:00");
    expect(container.textContent).toContain("America/Toronto");
  });

  it("surfaces the reason a draft was refused", () => {
    const container = renderToDiv(
      state({
        calendarDraftError: "the draft ends before it starts",
      } as Partial<AppViewState>),
    );
    expect(container.textContent).toContain("the draft ends before it starts");
  });
});

it("shows the calendar while the roster loads, then enables audience planning", () => {
  const pending = renderToDiv(state({ adminBotRosterLoadedAt: null }));
  expect(pending.querySelector('[data-testid="calendar-grid"]')).toBeTruthy();
  expect(pending.querySelector('[data-testid="calendar-invite-panel"]')).toBeNull();

  const ready = renderToDiv(state());
  expect(ready.querySelector('[data-testid="calendar-invite-panel"]')).toBeTruthy();
});

describe("the invite panel", () => {
  // Nobody is invited by default: an empty filter set is a forgotten filter, not "everyone".
  it("selects nobody until a filter is set", () => {
    const container = renderToDiv(state());
    expect(container.querySelector('[data-testid="calendar-matches"]')).toBeNull();
    expect(container.querySelector('[data-testid="calendar-no-matches"]')?.textContent).toContain(
      "Pick at least one filter",
    );
  });

  it("lists who matches and why", () => {
    const container = renderToDiv(
      state({
        calendarAudience: { conference: "NeurIPS 2026" },
      } as Partial<AppViewState>),
    );
    const matches = container.querySelector('[data-testid="calendar-matches"]');
    expect(matches?.textContent).toContain("Ada Lovelace");
    expect(matches?.textContent).toContain("ada@cs.toronto.edu");
    expect(matches?.textContent).toContain("writing for NeurIPS 2026");
  });

  it("points back at the calendar when no event is selected", () => {
    const container = renderToDiv(state());
    expect(container.querySelector('[data-testid="calendar-no-event"]')?.textContent).toContain(
      "Pick an event on the calendar above",
    );
    expect(container.querySelector('[data-testid="calendar-selected-event"]')).toBeNull();
  });

  it("names the selected event, and what it already has", () => {
    const container = renderToDiv(
      state({
        calendarSelectedEventId: "evt-1",
        calendarEvents: [
          {
            id: "evt-1",
            summary: "Lab retreat",
            start: "2026-09-01T13:00:00-04:00",
            location: "DCS lounge",
            attendees: ["ada@cs.toronto.edu"],
          },
        ],
      } as Partial<AppViewState>),
    );
    const selected = container.querySelector('[data-testid="calendar-selected-event"]');
    expect(selected?.textContent).toContain("Lab retreat");
    expect(selected?.textContent).toContain("1 already invited");
  });

  it("cannot send until an event is picked", () => {
    const container = renderToDiv(
      state({
        calendarAudience: { conference: "NeurIPS 2026" },
      } as Partial<AppViewState>),
    );
    const button = container.querySelector<HTMLButtonElement>(
      '[data-testid="calendar-send-invite"]',
    );
    expect(button?.disabled).toBe(true);
    expect(button?.textContent).toContain("Pick an event");
  });

  it("counts the people on the button once an event is picked", () => {
    const container = renderToDiv(
      state({
        calendarAudience: { conference: "NeurIPS 2026" },
        calendarSelectedEventId: "evt-1",
      } as Partial<AppViewState>),
    );
    const button = container.querySelector<HTMLButtonElement>(
      '[data-testid="calendar-send-invite"]',
    );
    expect(button?.disabled).toBe(false);
    expect(button?.textContent).toContain("+1");
  });

  // The filters are the guest list, so the panel has to show what leaves as plainly as what joins
  // -- before the confirm click, not in the notice afterwards.
  it("names the roster members the filters take off the event", () => {
    const container = renderToDiv(
      state({
        calendarInviteMode: "limit",
        calendarAudience: { homeCity: "Toronto" },
        calendarSelectedEventId: "evt-1",
        adminBotData: {
          members: [
            member({
              id: "here",
              name: "Here",
              email: "here@cs.toronto.edu",
              location: "Toronto",
            }),
            member({
              id: "away",
              name: "Away",
              email: "away@cs.toronto.edu",
              location: "Berlin",
            }),
          ],
          papers: [],
          proposals: [],
          executions: [],
          nudges: [],
          settings: null,
          sensitiveInfo: null,
          loadedAt: Date.now(),
        },
        calendarEvents: [
          {
            id: "evt-1",
            summary: "Lab retreat",
            start: "2026-09-01T13:00:00-04:00",
            attendees: ["away@cs.toronto.edu", "speaker@elsewhere.org"],
          },
        ],
      } as unknown as Partial<AppViewState>),
    );

    const removals = container.querySelector('[data-testid="calendar-removals"]');
    expect(removals?.textContent).toContain("Away");
    expect(removals?.textContent).toContain("does not match the filters");
    // The guest is reported as kept, never offered as a removal.
    expect(removals?.textContent).not.toContain("speaker@elsewhere.org");
    expect(container.querySelector('[data-testid="calendar-kept-guests"]')?.textContent).toContain(
      "speaker@elsewhere.org",
    );
    expect(
      container.querySelector<HTMLButtonElement>('[data-testid="calendar-send-invite"]')
        ?.textContent,
    ).toContain("−1");
  });

  describe("add invitees versus limit to this list", () => {
    const view = (extra: Partial<AppViewState> = {}) =>
      state({
        calendarAudience: { homeCity: "Toronto" },
        calendarSelectedEventId: "evt-1",
        adminBotData: {
          members: [
            member({ id: "here", name: "Here", email: "here@cs.toronto.edu", location: "Toronto" }),
            member({ id: "away", name: "Away", email: "away@cs.toronto.edu", location: "Berlin" }),
          ],
          papers: [],
          proposals: [],
          executions: [],
          nudges: [],
          settings: null,
          sensitiveInfo: null,
          loadedAt: Date.now(),
        },
        calendarEvents: [
          {
            id: "evt-1",
            summary: "Lab retreat",
            start: "2026-09-01T13:00:00-04:00",
            attendees: ["away@cs.toronto.edu", "speaker@elsewhere.org"],
          },
        ],
        ...extra,
      } as unknown as Partial<AppViewState>);

    // Uninviting somebody has to be a choice the operator made, so an unset mode only adds.
    it("only adds by default", () => {
      const container = renderToDiv(view());
      expect(
        container.querySelector<HTMLInputElement>('[data-testid="calendar-invite-mode-add"]')
          ?.checked,
      ).toBe(true);
      expect(container.querySelector('[data-testid="calendar-removals"]')).toBeNull();
      expect(container.querySelector('[data-testid="calendar-kept-guests"]')).toBeNull();
      const button = container.querySelector('[data-testid="calendar-send-invite"]');
      expect(button?.textContent).toContain("Add invitees (+1)");
      expect(button?.textContent).not.toContain("−");

      const selection = calendarInviteSelection(view());
      expect(selection.emails).toEqual(["here@cs.toronto.edu"]);
      expect(selection.remove).toEqual([]);
      expect(selection.reason).not.toContain("removed");
    });

    it("switches to limiting the guest list and disarms a pending confirm", () => {
      const current = view({ calendarConfirming: "invite" } as Partial<AppViewState>);
      const container = renderToDiv(current);
      const limit = container.querySelector<HTMLInputElement>(
        '[data-testid="calendar-invite-mode-limit"]',
      );
      limit!.checked = true;
      limit!.dispatchEvent(new Event("change", { bubbles: true }));
      expect(current.calendarInviteMode).toBe("limit");
      expect(current.calendarConfirming).toBeNull();

      const after = renderToDiv(current);
      expect(after.querySelector('[data-testid="calendar-removals"]')?.textContent).toContain(
        "Away",
      );
      expect(after.querySelector('[data-testid="calendar-send-invite"]')?.textContent).toContain(
        "Sync guest list (+1 −1)",
      );
    });
  });

  // Removing people is a real send even when nobody is joining, so the button cannot stay disabled
  // on an invite count of zero.
  it("enables the button for a send that only removes", () => {
    const container = renderToDiv(
      state({
        calendarInviteMode: "limit",
        calendarAudience: { homeCity: "Toronto" },
        calendarSelectedEventId: "evt-1",
        adminBotData: {
          members: [
            member({
              id: "away",
              name: "Away",
              email: "away@cs.toronto.edu",
              location: "Berlin",
            }),
          ],
          papers: [],
          proposals: [],
          executions: [],
          nudges: [],
          settings: null,
          sensitiveInfo: null,
          loadedAt: Date.now(),
        },
        calendarEvents: [
          {
            id: "evt-1",
            summary: "Lab retreat",
            start: "2026-09-01T13:00:00-04:00",
            attendees: ["away@cs.toronto.edu", "stays@elsewhere.org"],
          },
        ],
      } as unknown as Partial<AppViewState>),
    );
    const button = container.querySelector<HTMLButtonElement>(
      '[data-testid="calendar-send-invite"]',
    );
    expect(button?.disabled).toBe(false);
    expect(button?.textContent).toContain("−1");
  });

  // Someone with no address would otherwise be counted on screen and then quietly missing from the
  // invite that goes out.
  it("names a matching member who has no address", () => {
    const container = renderToDiv(
      state({
        adminBotData: {
          members: [
            member({
              id: "m2",
              name: "Mei Chen",
              email: undefined,
              location: "Toronto",
            }),
          ],
          papers: [],
          proposals: [],
          executions: [],
          nudges: [],
          settings: null,
          sensitiveInfo: null,
          loadedAt: Date.now(),
        },
        calendarAudience: { homeCity: "Toronto" },
      } as unknown as Partial<AppViewState>),
    );
    expect(container.querySelector('[data-testid="calendar-unreachable"]')?.textContent).toContain(
      "Mei Chen",
    );
  });

  it("reports an unreadable calendar rather than an empty one", () => {
    const container = renderToDiv(
      state({
        calendarEvents: [],
        calendarEventsError: "could not read the calendar: gog: no token",
      } as Partial<AppViewState>),
    );
    expect(container.textContent).toContain("could not read the calendar");
    expect(container.querySelector('[data-testid="calendar-events-empty"]')).toBeNull();
  });
});

// These buttons really send, so the second click is the safety. A first click only arms it.
describe("the two-step send", () => {
  const armed = {
    calendarAudience: { conference: "NeurIPS 2026" },
    calendarSelectedEventId: "evt-1",
  } as Partial<AppViewState>;

  it("arms on the first click and sends on the second", () => {
    const sendCalendarInvites = vi.fn().mockResolvedValue(undefined);
    const view = state({
      ...armed,
      sendCalendarInvites,
    } as Partial<AppViewState>);
    let container = renderToDiv(view);
    container
      .querySelector<HTMLButtonElement>('[data-testid="calendar-send-invite"]')
      ?.dispatchEvent(new Event("click", { bubbles: true }));
    expect(sendCalendarInvites).not.toHaveBeenCalled();
    expect(view.calendarConfirming).toBe("invite");

    container = renderToDiv(view);
    expect(
      container.querySelector('[data-testid="calendar-invite-confirm"]')?.textContent,
    ).toContain("Lab retreat");
    container
      .querySelector<HTMLButtonElement>('[data-testid="calendar-send-invite"]')
      ?.dispatchEvent(new Event("click", { bubbles: true }));
    expect(sendCalendarInvites).toHaveBeenCalledTimes(1);
  });

  // Consent to mail one set of people is not consent to mail a different one.
  it("disarms when the filter changes", () => {
    const view = state({
      ...armed,
      calendarConfirming: "invite",
    } as Partial<AppViewState>);
    const container = renderToDiv(view);
    const select = container.querySelector<HTMLSelectElement>(
      '[data-testid="calendar-filter-home-city"]',
    );
    select!.value = "";
    select!.dispatchEvent(new Event("change", { bubbles: true }));
    expect(view.calendarConfirming).toBeNull();
  });
});

describe("canceling a calendar event", () => {
  it("names the event before cancellation and requires a distinct confirm click", () => {
    const cancelCalendarEvent = vi.fn().mockResolvedValue(undefined);
    const view = state({ calendarOpenEventId: "evt-1", cancelCalendarEvent });
    renderToDiv(view)
      .querySelector<HTMLButtonElement>('[data-testid="calendar-event-cancel"]')
      ?.click();
    expect(cancelCalendarEvent).not.toHaveBeenCalled();

    const armed = renderToDiv(view);
    expect(armed.querySelector("[role=status]")?.textContent).toContain("Lab retreat");
    expect(armed.querySelector("[role=status]")?.textContent).toContain("without sending");
    const confirm = armed.querySelector<HTMLButtonElement>(
      '[data-testid="calendar-confirm-cancel"]',
    );
    confirm?.click();
    confirm?.click();
    expect(cancelCalendarEvent).toHaveBeenCalledExactlyOnceWith(view.calendarEvents?.[0]);
  });

  it("allows keeping the event and disarms on a calendar change", () => {
    const cancelCalendarEvent = vi.fn().mockResolvedValue(undefined);
    const view = state({ calendarOpenEventId: "evt-1", cancelCalendarEvent });
    const arm = () =>
      renderToDiv(view)
        .querySelector<HTMLButtonElement>('[data-testid="calendar-event-cancel"]')
        ?.click();
    arm();
    renderToDiv(view)
      .querySelector<HTMLButtonElement>('[data-testid="calendar-keep-event"]')
      ?.click();
    expect(renderToDiv(view).querySelector('[data-testid="calendar-cancel-confirm"]')).toBeNull();

    arm();
    view.calendarEvents = view.calendarEvents?.map((event) => ({
      ...event,
      summary: "Changed retreat",
    }));
    expect(renderToDiv(view).querySelector('[data-testid="calendar-cancel-confirm"]')).toBeNull();
    expect(cancelCalendarEvent).not.toHaveBeenCalled();
  });

  it("disables cancellation during another calendar write and shows scoped errors", () => {
    const view = state({
      calendarOpenEventId: "evt-1",
      cancelCalendarEvent: vi.fn().mockResolvedValue(undefined),
      calendarBusy: true,
      calendarCancelError: "Choose one occurrence rather than the series.",
    });
    const container = renderToDiv(view);
    expect(
      container.querySelector<HTMLButtonElement>('[data-testid="calendar-event-cancel"]')?.disabled,
    ).toBe(true);
    expect(container.querySelector('[data-testid="calendar-cancel-error"]')?.textContent).toContain(
      "Choose one occurrence",
    );
  });
});

describe("editing an event with a prompt", () => {
  // Clicking the event on the calendar is how you aim the assistant at it — there is one picker,
  // and picking is what starts an edit.
  // Starting an edit clears a draft that was about something else.
  it("clears the previous draft when an edit starts from the card", () => {
    const view = state({
      calendarMonth: "2026-09-01",
      calendarOpenEventId: "evt-1",
      calendarEvents: [
        {
          id: "evt-1",
          summary: "Lab retreat",
          start: "2026-09-15T13:00:00-04:00",
        },
      ],
      calendarDraft: {
        summary: "Old draft",
        start: "2026-08-18T13:00",
        end: "2026-08-18T14:00",
      },
    } as Partial<AppViewState>);
    const container = renderToDiv(view);
    container
      .querySelector<HTMLButtonElement>('[data-testid="calendar-event-change"]')
      ?.dispatchEvent(new Event("click", { bubbles: true }));
    expect(view.calendarEditingEventId).toBe("evt-1");
    expect(view.calendarDraft).toBeNull();
  });

  it("says which event it is changing, and offers a way out", () => {
    const view = state({
      calendarEditingEventId: "evt-1",
    } as Partial<AppViewState>);
    const container = renderToDiv(view);
    expect(container.querySelector('[data-testid="calendar-editing"]')?.textContent).toContain(
      "Lab retreat",
    );
    container
      .querySelector<HTMLButtonElement>('[data-testid="calendar-editing-clear"]')
      ?.dispatchEvent(new Event("click", { bubbles: true }));
    expect(view.calendarEditingEventId).toBeNull();
  });

  it("labels the save as an update while an event is being edited", () => {
    const container = renderToDiv(
      state({
        calendarEditingEventId: "evt-1",
        calendarDraft: {
          summary: "Lab retreat",
          start: "2026-09-01T15:00",
          end: "2026-09-01T17:00",
        },
      } as Partial<AppViewState>),
    );
    expect(container.querySelector('[data-testid="calendar-save-event"]')?.textContent).toContain(
      "Update this event",
    );
  });
});

describe("the month grid", () => {
  const september = {
    calendarMonth: "2026-09-01",
    calendarEvents: [
      {
        id: "evt-1",
        summary: "Lab retreat",
        start: "2026-09-15T13:00:00-04:00",
        end: "2026-09-15T17:00:00-04:00",
      },
      {
        id: "evt-2",
        summary: "Reading week",
        start: "2026-09-21",
        all_day: true,
      },
    ],
    calendarSource: {
      id: "jinesis.lab@gmail.com",
      timezone: "America/Toronto",
      embed_url:
        "https://calendar.google.com/calendar/embed?src=jinesis.lab%40gmail.com&ctz=America%2FToronto",
    },
  } as Partial<AppViewState>;

  it("draws the month with a cell per day and the events on their own days", () => {
    const container = renderToDiv(state(september));
    expect(container.querySelector('[data-testid="calendar-grid"]')).not.toBeNull();
    expect(
      container.querySelector('[data-testid="calendar-day-2026-09-15"]')?.textContent,
    ).toContain("Lab retreat");
    expect(
      container.querySelector('[data-testid="calendar-day-2026-09-21"]')?.textContent,
    ).toContain("Reading week");
    // Not on a day it does not belong to.
    expect(
      container.querySelector('[data-testid="calendar-day-2026-09-16"]')?.textContent,
    ).not.toContain("Lab retreat");
  });

  it("names the month and offers the calendar it is drawing", () => {
    const container = renderToDiv(state(september));
    expect(container.querySelector('[data-testid="calendar-month"]')?.textContent).toContain(
      "September 2026",
    );
    expect(
      container.querySelector('[data-testid="calendar-embed-link"]')?.getAttribute("href"),
    ).toContain("jinesis.lab%40gmail.com");
  });

  // Moving months has to fetch that month, or the grid is empty past whatever the first load
  // happened to cover.
  it("reloads when the month changes", () => {
    const loadCalendarEvents = vi.fn().mockResolvedValue(undefined);
    const view = state({
      ...september,
      loadCalendarEvents,
    } as Partial<AppViewState>);
    const container = renderToDiv(view);
    container
      .querySelector<HTMLButtonElement>('[data-testid="calendar-month-next"]')
      ?.dispatchEvent(new Event("click", { bubbles: true }));
    expect(view.calendarMonth).toBe("2026-10-01");
    expect(loadCalendarEvents).toHaveBeenCalledTimes(1);
  });

  // Clicking an event opens it and selects it; the invite panel below follows that selection.
  it("opens and selects an event when its chip is clicked", () => {
    const view = state(september);
    const container = renderToDiv(view);
    container
      .querySelector<HTMLButtonElement>('[data-testid="calendar-chip-evt-1"]')
      ?.dispatchEvent(new Event("click", { bubbles: true }));
    expect(view.calendarOpenEventId).toBe("evt-1");
    expect(view.calendarSelectedEventId).toBe("evt-1");
  });

  // An empty grid looks identical whether the month is genuinely free or nothing was ever read,
  // which is exactly the confusion that cost a debugging session.
  it("says which calendar and month were empty rather than just drawing nothing", () => {
    const container = renderToDiv(
      state({ ...september, calendarEvents: [] } as Partial<AppViewState>),
    );
    const note = container.querySelector('[data-testid="calendar-empty-month"]')?.textContent;
    expect(note).toContain("jinesis.lab@gmail.com");
    expect(note).toContain("September 2026");
  });

  it("does not claim the month is empty when the read failed", () => {
    const container = renderToDiv(
      state({
        ...september,
        calendarEvents: [],
        calendarEventsError: "could not read the calendar",
      } as Partial<AppViewState>),
    );
    expect(container.querySelector('[data-testid="calendar-empty-month"]')).toBeNull();
  });

  it("reports an unreadable calendar on the grid itself", () => {
    const container = renderToDiv(
      state({
        ...september,
        calendarEvents: [],
        calendarEventsError: "could not read the calendar: gog: no token",
      } as Partial<AppViewState>),
    );
    expect(container.querySelector('[data-testid="calendar-month"]')?.textContent).toContain(
      "could not read the calendar",
    );
  });
});

describe("a busy day", () => {
  const busy = (count: number) =>
    ({
      calendarMonth: "2026-09-01",
      calendarSource: {
        id: "jinesis.lab@gmail.com",
        timezone: "America/Toronto",
        embed_url: "u",
      },
      calendarEvents: Array.from({ length: count }, (_, index) => ({
        id: `evt-${index}`,
        summary: `Event ${index}`,
        start: `2026-09-15T${String(9 + index).padStart(2, "0")}:00:00-04:00`,
      })),
    }) as Partial<AppViewState>;

  // A cell that grows to fit its busiest day makes every other row of the month unreadable.
  it("shows only the first few and collapses the rest into a count", () => {
    const container = renderToDiv(state(busy(7)));
    const day = container.querySelector('[data-testid="calendar-day-2026-09-15"]');
    expect(day?.querySelectorAll(".adminbot-calendar__chip")).toHaveLength(4);
    expect(day?.querySelector('[data-testid="calendar-more-2026-09-15"]')?.textContent).toContain(
      "3 more",
    );
  });

  it("adds no count when the day fits", () => {
    const container = renderToDiv(state(busy(3)));
    expect(container.querySelector('[data-testid="calendar-more-2026-09-15"]')).toBeNull();
  });

  it("opens the whole day when the count is clicked", () => {
    const view = state(busy(7));
    let container = renderToDiv(view);
    container
      .querySelector<HTMLButtonElement>('[data-testid="calendar-more-2026-09-15"]')
      ?.dispatchEvent(new Event("click", { bubbles: true }));
    expect(view.calendarOpenDay).toBe("2026-09-15");

    container = renderToDiv(view);
    const card = container.querySelector('[data-testid="calendar-day-card"]');
    expect(card?.textContent).toContain("7 events");
    // Every event, not just the ones that fit on the square.
    expect(card?.querySelectorAll(".adminbot-calendar__chip")).toHaveLength(7);
  });
});

describe("the event card", () => {
  const withGuests = {
    calendarMonth: "2026-09-01",
    calendarOpenEventId: "evt-1",
    calendarSource: {
      id: "jinesis.lab@gmail.com",
      timezone: "America/Toronto",
      embed_url: "u",
    },
    calendarEvents: [
      {
        id: "evt-1",
        summary: "NeurIPS dry runs",
        start: "2026-09-15T13:00:00-04:00",
        end: "2026-09-15T15:00:00-04:00",
        location: "BA 5256",
        description: "Five minutes each.",
        html_link: "https://calendar.google.com/event?eid=evt-1",
        attendees: ["ada@cs.toronto.edu", "outsider@example.com"],
      },
    ],
  } as Partial<AppViewState>;

  it("shows when it runs, where, and what it says", () => {
    const container = renderToDiv(state(withGuests));
    const card = container.querySelector('[data-testid="calendar-event-card"]');
    expect(card?.textContent).toContain("NeurIPS dry runs");
    expect(card?.textContent).toContain("1:00 PM");
    expect(card?.textContent).toContain("3:00 PM");
    expect(card?.textContent).toContain("BA 5256");
    expect(card?.textContent).toContain("Five minutes each.");
  });

  // Google sends the description as HTML. Rendered as text it put raw tags on screen.
  it("renders a Google HTML description as links, not as markup", () => {
    const container = renderToDiv(
      state({
        ...withGuests,
        calendarEvents: [
          {
            id: "evt-1",
            summary: "Causality",
            start: "2026-09-15T13:00:00-04:00",
            description:
              '<p>Zoom: <a href="https://utoronto.zoom.us/j/869">join</a></p>Docs: <a href="https://docs.google.com/document/d/1W/edit">doc</a>',
          },
        ],
      } as Partial<AppViewState>),
    );
    const card = container.querySelector('[data-testid="calendar-event-card"]');
    expect(card?.textContent).not.toContain("<a href");
    const links = card?.querySelectorAll(".adminbot-calendar__card-description a");
    expect(links).toHaveLength(2);
    expect(links?.[0]?.getAttribute("href")).toBe("https://utoronto.zoom.us/j/869");
    expect(links?.[0]?.getAttribute("rel")).toBe("noreferrer noopener");
  });

  it("does not execute markup someone put in a description", () => {
    const container = renderToDiv(
      state({
        ...withGuests,
        calendarEvents: [
          {
            id: "evt-1",
            summary: "Hostile",
            start: "2026-09-15T13:00:00-04:00",
            description: '<img src=x onerror="alert(1)"><script>alert(2)</script>text',
          },
        ],
      } as Partial<AppViewState>),
    );
    const card = container.querySelector('[data-testid="calendar-event-card"]');
    expect(card?.querySelector("script")).toBeNull();
    expect(card?.querySelector("img")).toBeNull();
    expect(card?.textContent).toContain("text");
  });

  // "Who is on this meeting" is a question about people, so the roster answers it where it can.
  it("names the guests it recognises and keeps the address for the ones it does not", () => {
    const container = renderToDiv(state(withGuests));
    const guests = container.querySelector('[data-testid="calendar-event-guests"]');
    expect(guests?.textContent).toContain("Ada Lovelace");
    expect(guests?.textContent).toContain("ada@cs.toronto.edu");
    expect(guests?.textContent).toContain("outsider@example.com");
    expect(guests?.querySelectorAll("li")).toHaveLength(2);
  });

  it("says so when nobody is invited", () => {
    const container = renderToDiv(
      state({
        ...withGuests,
        calendarEvents: [
          {
            id: "evt-1",
            summary: "Solo hold",
            start: "2026-09-15T13:00:00-04:00",
          },
        ],
      } as Partial<AppViewState>),
    );
    expect(container.querySelector('[data-testid="calendar-event-card"]')?.textContent).toContain(
      "No guests",
    );
    expect(container.querySelector('[data-testid="calendar-event-guests"]')).toBeNull();
  });

  it("closes on the close button and on the backdrop, but not on a click inside", () => {
    const view = state(withGuests);
    let container = renderToDiv(view);
    container
      .querySelector<HTMLElement>('[data-testid="calendar-event-card"]')
      ?.dispatchEvent(new Event("click", { bubbles: true }));
    expect(view.calendarOpenEventId).toBe("evt-1");

    container
      .querySelector<HTMLButtonElement>('[data-testid="calendar-card-close"]')
      ?.dispatchEvent(new Event("click", { bubbles: true }));
    expect(view.calendarOpenEventId).toBeNull();

    view.calendarOpenEventId = "evt-1";
    container = renderToDiv(view);
    container
      .querySelector<HTMLElement>('[data-testid="calendar-overlay"]')
      ?.dispatchEvent(new Event("click", { bubbles: true }));
    expect(view.calendarOpenEventId).toBeNull();
  });

  // The close button takes focus when the card opens, so Escape from inside it bubbles to the
  // handler — a listener on a container nothing focuses would never see the key.
  it("closes on Escape from inside the card", () => {
    const view = state(withGuests);
    const container = renderToDiv(view);
    const close = container.querySelector<HTMLButtonElement>('[data-testid="calendar-card-close"]');
    expect(close?.hasAttribute("autofocus")).toBe(true);
    close?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(view.calendarOpenEventId).toBeNull();
  });

  it("shows no overlay when nothing is open", () => {
    expect(renderToDiv(state()).querySelector('[data-testid="calendar-overlay"]')).toBeNull();
  });
});

// The controller had been setting adminBotNotice all along and nothing on this tab displayed it,
// so a failed "Add to calendar" was indistinguishable from a click that did nothing.
describe("the result of a write", () => {
  it("shows a failure where the operator is looking", () => {
    const container = renderToDiv(
      state({
        adminBotNotice: {
          kind: "error",
          text: "gog calendar create failed: token expired",
        },
      } as Partial<AppViewState>),
    );
    const notice = container.querySelector('[data-testid="calendar-notice"]');
    expect(notice?.textContent).toContain("token expired");
    expect(notice?.getAttribute("role")).toBe("alert");
  });

  it("shows a success too, and can be dismissed", () => {
    const view = state({
      adminBotNotice: { kind: "success", text: "Event added to the calendar." },
    } as Partial<AppViewState>);
    const container = renderToDiv(view);
    expect(container.querySelector('[data-testid="calendar-notice"]')?.getAttribute("role")).toBe(
      "status",
    );
    container
      .querySelector<HTMLButtonElement>('[data-testid="calendar-notice-dismiss"]')
      ?.dispatchEvent(new Event("click", { bubbles: true }));
    expect(view.adminBotNotice).toBeNull();
  });

  it("shows nothing when there is nothing to report", () => {
    expect(renderToDiv(state()).querySelector('[data-testid="calendar-notice"]')).toBeNull();
  });
});

describe("the assistant", () => {
  it("greets with an example instead of an empty box", () => {
    const container = renderToDiv(state());
    expect(
      container.querySelector('[data-testid="calendar-chat-greeting"]')?.textContent,
    ).toContain("reading group");
  });

  it("shows the exchange as a conversation", () => {
    const container = renderToDiv(
      state({
        calendarMessages: [
          { role: "user", content: "lunch tuesday at 1" },
          { role: "assistant", content: 'Drafted "Reading group lunch".' },
        ],
      } as Partial<AppViewState>),
    );
    const log = container.querySelector('[role="log"]');
    expect(log?.textContent).toContain("lunch tuesday at 1");
    expect(log?.textContent).toContain("Reading group lunch");
    expect(log?.querySelectorAll(".adminbot-calendar__message--user")).toHaveLength(1);
    expect(log?.querySelectorAll(".adminbot-calendar__message--assistant")).toHaveLength(1);
  });

  it("says it is working while a draft is in flight", () => {
    const container = renderToDiv(state({ calendarDraftBusy: true } as Partial<AppViewState>));
    expect(container.querySelector('[data-testid="calendar-chat-thinking"]')).not.toBeNull();
  });

  it("clears the conversation on Start over", () => {
    const view = state({
      calendarMessages: [{ role: "user", content: "x" }],
      calendarDraft: {
        summary: "x",
        start: "2026-08-18T13:00",
        end: "2026-08-18T14:00",
      },
      calendarEditingEventId: "evt-1",
    } as Partial<AppViewState>);
    const container = renderToDiv(view);
    container
      .querySelector<HTMLButtonElement>('[data-testid="calendar-chat-reset"]')
      ?.dispatchEvent(new Event("click", { bubbles: true }));
    expect(view.calendarMessages).toEqual([]);
    expect(view.calendarDraft).toBeNull();
    expect(view.calendarEditingEventId).toBeNull();
  });

  it("says the draft card is empty rather than showing blank fields", () => {
    const container = renderToDiv(state());
    expect(container.querySelector('[data-testid="calendar-draft-empty"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="calendar-draft"]')).toBeNull();
  });
});

describe("calendarInviteSelection", () => {
  it("carries the addresses and states the filter that chose them", () => {
    const selection = calendarInviteSelection(
      state({
        calendarAudience: { conference: "NeurIPS 2026", homeCity: "Toronto" },
        calendarSelectedEventId: "evt-1",
        adminBotData: {
          members: [member({ location: "Toronto, ON" })],
          papers: [paper()],
          proposals: [],
          executions: [],
          nudges: [],
          settings: null,
          sensitiveInfo: null,
          loadedAt: Date.now(),
        },
      } as unknown as Partial<AppViewState>),
    );
    expect(selection.event?.id).toBe("evt-1");
    expect(selection.emails).toEqual(["ada@cs.toronto.edu"]);
    expect(selection.reason).toContain("writing for NeurIPS 2026");
    expect(selection.reason).toContain("based in Toronto");
  });

  // An operator who unticks one person must not have to abandon a filter that is right for the
  // rest.
  it("drops the people the operator unticked", () => {
    const selection = calendarInviteSelection(
      state({
        calendarAudience: { conference: "NeurIPS 2026" },
        calendarSelectedEventId: "evt-1",
        calendarExcludedMemberIds: ["m1"],
      } as Partial<AppViewState>),
    );
    expect(selection.emails).toEqual([]);
  });

  it("carries the removals and the exact list the event is left with", () => {
    const selection = calendarInviteSelection(
      state({
        calendarInviteMode: "limit",
        calendarAudience: { homeCity: "Toronto" },
        calendarSelectedEventId: "evt-1",
        adminBotData: {
          members: [
            member({
              id: "here",
              name: "Here",
              email: "here@cs.toronto.edu",
              location: "Toronto",
            }),
            member({
              id: "away",
              name: "Away",
              email: "away@cs.toronto.edu",
              location: "Berlin",
            }),
          ],
          papers: [],
          proposals: [],
          executions: [],
          nudges: [],
          settings: null,
          sensitiveInfo: null,
          loadedAt: Date.now(),
        },
        calendarEvents: [
          {
            id: "evt-1",
            summary: "Lab retreat",
            start: "2026-09-01T13:00:00-04:00",
            attendees: ["away@cs.toronto.edu", "speaker@elsewhere.org"],
          },
        ],
      } as unknown as Partial<AppViewState>),
    );

    expect(selection.emails).toEqual(["here@cs.toronto.edu"]);
    expect(selection.remove).toEqual(["away@cs.toronto.edu"]);
    // The write replaces rather than subtracts, so everyone being invited has to be in here.
    expect(selection.remaining.toSorted()).toEqual([
      "here@cs.toronto.edu",
      "speaker@elsewhere.org",
    ]);
    // The half a reader will question later is the half the ledger has to explain.
    expect(selection.reason).toContain("removed");
  });

  // The refusal that matters most: no filter means no audience has been chosen, which must never
  // read as "the audience is nobody, so take everybody off".
  it("removes nobody when no filter is set", () => {
    const selection = calendarInviteSelection(
      state({
        calendarSelectedEventId: "evt-1",
        calendarEvents: [
          {
            id: "evt-1",
            summary: "Lab retreat",
            start: "2026-09-01T13:00:00-04:00",
            attendees: ["ada@cs.toronto.edu", "someone@elsewhere.org"],
          },
        ],
      } as unknown as Partial<AppViewState>),
    );
    expect(selection.emails).toEqual([]);
    expect(selection.remove).toEqual([]);
  });
});

describe("attendee local times on the invite list", () => {
  const EVENT = {
    id: "evt-1",
    summary: "Lab meeting",
    // 10:00 in Toronto, which is 16:00 in Berlin and 23:00 in Tokyo.
    start: "2026-09-01T10:00:00-04:00",
    attendees: [],
  };

  function withMembers(members: AdminBotLabMember[], extra: Partial<AppViewState> = {}) {
    return renderToDiv(
      state({
        calendarAudience: { conference: "NeurIPS 2026" },
        calendarSelectedEventId: "evt-1",
        calendarEvents: [EVENT],
        adminBotData: {
          ...state().adminBotData,
          members,
        },
        ...extra,
      } as Partial<AppViewState>),
    );
  }

  // The failure this exists for: pick a time that suits the room, send it, and find out from the
  // person who took it at 5am.
  it("shows each attendee's own clock", () => {
    const container = withMembers([member({ timezone: "Europe/Berlin" })]);
    const matches = container.querySelector('[data-testid="calendar-matches"]');
    expect(matches?.textContent).toMatch(/(?:16|4):00/u);
  });

  it("flags a time that lands outside the attendee's day", () => {
    const container = withMembers([member({ timezone: "Asia/Tokyo" })]);
    const odd = container.querySelector(".adminbot-calendar__match-local--odd");
    expect(odd?.textContent).toContain("late");
  });

  it("does not flag a civil hour", () => {
    const container = withMembers([member({ timezone: "America/Toronto" })]);
    expect(container.querySelector(".adminbot-calendar__match-local--odd")).toBeNull();
  });

  // An invented local time is indistinguishable from a real one once it is on screen.
  it("says the time is unknown rather than guessing one", () => {
    const container = withMembers([member({ location: "a boat" })]);
    expect(container.querySelector('[data-testid="calendar-matches"]')?.textContent).toContain(
      "local time unknown",
    );
  });

  it("falls back to the location when no timezone is stated", () => {
    const container = withMembers([member({ location: "Berlin" })]);
    expect(container.querySelector('[data-testid="calendar-matches"]')?.textContent).toMatch(
      /(?:16|4):00/u,
    );
  });

  // A member whose sign-ins disagree with their profile has a local time computed from a location
  // nobody has confirmed, so the row says so rather than presenting it as fact.
  it("flags an attendee whose recent sign-ins disagree with their profile", () => {
    const container = withMembers([member({ timezone: "America/Toronto" })], {
      adminBotLocationDrifts: [
        {
          member_id: "m1",
          observed_country: "Germany",
          since: "2026-08-10T09:00:00.000Z",
          observation_count: 4,
        },
      ],
    } as Partial<AppViewState>);
    expect(container.querySelector(".adminbot-calendar__match-drift")?.textContent).toContain(
      "Germany",
    );
  });

  it("shows no flag for a roster nobody has drifted on", () => {
    const container = withMembers([member({ timezone: "America/Toronto" })]);
    expect(container.querySelector(".adminbot-calendar__match-drift")).toBeNull();
  });
});

describe("trips on the calendar", () => {
  const berlin = {
    start: "2026-09-01",
    end: "2026-09-30",
    city: "Berlin",
    timezone: "Europe/Berlin",
  };

  it("waits for the full roster before showing travel markers", () => {
    const partial = renderToDiv(
      state({
        calendarMonth: "2026-09-01",
        adminBotRosterLoadedAt: null,
        adminBotData: {
          ...state().adminBotData,
          members: [member({ trips: [berlin] })],
        },
      } as Partial<AppViewState>),
    );
    expect(partial.querySelector('[data-testid="calendar-trips-2026-09-15"]')).toBeNull();

    const ready = renderToDiv(
      state({
        calendarMonth: "2026-09-01",
        adminBotData: {
          ...state().adminBotData,
          members: [
            member({ trips: [berlin] }),
            member({ id: "m2", name: "Mei Chen", trips: [berlin] }),
          ],
        },
      } as Partial<AppViewState>),
    );
    expect(ready.querySelector('[data-testid="calendar-trips-2026-09-15"]')?.textContent).toContain(
      "2 away",
    );
  });

  it("marks the days a member is away, naming them when it is only one", () => {
    const container = renderToDiv(
      state({
        calendarMonth: "2026-09-01",
        adminBotData: {
          ...state().adminBotData,
          members: [member({ trips: [berlin] })],
        },
      } as Partial<AppViewState>),
    );
    const marker = container.querySelector('[data-testid="calendar-trips-2026-09-15"]');
    expect(marker?.textContent).toContain("Ada Lovelace in Berlin");
    // The names live in the tooltip so a busy month does not turn the grid into a roster.
    expect(marker?.getAttribute("title")).toContain("Ada Lovelace — Berlin");
  });

  it("counts instead of naming once more than one person is away", () => {
    const container = renderToDiv(
      state({
        calendarMonth: "2026-09-01",
        adminBotData: {
          ...state().adminBotData,
          members: [
            member({ trips: [berlin] }),
            member({
              id: "m2",
              name: "Mei Chen",
              trips: [{ ...berlin, city: "Tokyo" }],
            }),
          ],
        },
      } as Partial<AppViewState>),
    );
    expect(
      container.querySelector('[data-testid="calendar-trips-2026-09-15"]')?.textContent,
    ).toContain("2 away");
  });

  it("marks nothing on a day nobody is travelling", () => {
    const container = renderToDiv(
      state({
        calendarMonth: "2026-10-01",
        adminBotData: {
          ...state().adminBotData,
          members: [member({ trips: [berlin] })],
        },
      } as Partial<AppViewState>),
    );
    expect(container.querySelector('[data-testid="calendar-trips-2026-10-15"]')).toBeNull();
  });

  it("reads an attendee's local time from the trip they are on that week", () => {
    const container = renderToDiv(
      state({
        calendarAudience: { conference: "NeurIPS 2026" },
        calendarSelectedEventId: "evt-1",
        calendarEvents: [
          {
            id: "evt-1",
            summary: "Lab meeting",
            start: "2026-09-15T14:00:00Z",
            attendees: [],
          },
        ],
        adminBotData: {
          ...state().adminBotData,
          members: [member({ location: "Toronto", trips: [berlin] })],
        },
      } as Partial<AppViewState>),
    );
    const matches = container.querySelector('[data-testid="calendar-matches"]');
    expect(matches?.textContent).toContain("in Berlin");
    expect(matches?.textContent).toMatch(/(?:16|4):00/u);
  });
});

describe("the member-type filter on the invite panel", () => {
  const roster = [
    member({
      id: "full",
      name: "Full Person",
      email: "full@lab.org",
      member_type: "full",
    }),
    member({
      id: "alum",
      name: "Old Hand",
      email: "alum@lab.org",
      member_type: "alumni",
    }),
    member({ id: "blank", name: "Never Filled In", email: "blank@lab.org" }),
  ];

  function panel(overrides: Partial<AppViewState> = {}): AppViewState {
    return state({
      calendarSelectedEventId: "evt-1",
      adminBotData: {
        members: roster,
        papers: [],
        proposals: [],
        executions: [],
        nudges: [],
        settings: null,
        sensitiveInfo: null,
        loadedAt: Date.now(),
      },
      calendarEvents: [
        {
          id: "evt-1",
          summary: "Monday group meeting",
          start: "2026-09-14T09:30:00-04:00",
          attendees: ["full@lab.org", "alum@lab.org", "blank@lab.org"],
        },
      ],
      ...overrides,
    } as unknown as Partial<AppViewState>);
  }

  it("ticks a type onto the filter", () => {
    const view = panel();
    const container = renderToDiv(view);
    const box = container.querySelector<HTMLInputElement>('[data-testid="calendar-type-full"]');
    box!.checked = true;
    box!.dispatchEvent(new Event("change", { bubbles: true }));
    expect(view.calendarAudience?.memberTypes).toEqual(["full"]);
  });

  // Clearing the last box has to read as "no member-type filter", not as a filter matching nobody
  // -- the second would offer a plan that takes the whole roster off the event.
  it("drops the filter entirely when the last type is unticked", () => {
    const view = panel({
      calendarAudience: { memberTypes: ["full"] },
    } as Partial<AppViewState>);
    const container = renderToDiv(view);
    const box = container.querySelector<HTMLInputElement>('[data-testid="calendar-type-full"]');
    box!.checked = false;
    box!.dispatchEvent(new Event("change", { bubbles: true }));
    expect(view.calendarAudience?.memberTypes).toBeUndefined();
    expect(
      renderToDiv(view).querySelector('[data-testid="calendar-no-matches"]')?.textContent,
    ).toContain("Pick at least one filter");
  });

  it("takes the excluded types off the event and holds back the undecided", () => {
    const container = renderToDiv(
      panel({
        calendarInviteMode: "limit",
        calendarAudience: { memberTypes: ["full"] },
      } as Partial<AppViewState>),
    );
    const removals = container.querySelector('[data-testid="calendar-removals"]');
    expect(removals?.textContent).toContain("Old Hand");
    expect(removals?.textContent).not.toContain("Never Filled In");
    expect(container.querySelector('[data-testid="calendar-undecided"]')?.textContent).toContain(
      "Never Filled In",
    );
    expect(
      container.querySelector<HTMLButtonElement>('[data-testid="calendar-send-invite"]')
        ?.textContent,
    ).toContain("−1");
  });

  it("says the audience was chosen on member type in the reason it records", () => {
    const selection = calendarInviteSelection(
      panel({
        calendarInviteMode: "limit",
        calendarAudience: { memberTypes: ["full", "coauthor-major"] },
      } as Partial<AppViewState>),
    );
    expect(selection.reason).toContain("member type full/coauthor-major");
    expect(selection.remaining).toContain("blank@lab.org");
    expect(selection.remove).toEqual(["alum@lab.org"]);
  });
});
