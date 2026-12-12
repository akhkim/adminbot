/* @vitest-environment jsdom */

import { render } from "lit";
import { describe, expect, it, vi } from "vitest";
import { adminBotAdminOwnedProfileFields } from "../../../../../extensions/adminbot/src/contracts/actions.js";
import type { AppViewState } from "../../app-view-state.ts";
import type { AccessRole } from "../access.ts";
import { createEmptyAdminBotDashboardData } from "../controllers/admin.ts";
import * as deadlineTime from "../data/deadline-time.ts";
import { DEADLINE_VENUES } from "../data/deadlines.ts";
import { renderDashboard } from "./dashboard.ts";
import { findOwnMember } from "./profile-fields.ts";

function createState(overrides: Partial<AppViewState> = {}): AppViewState {
  return {
    tab: "dashboard",
    adminBotOnboarding: null,
    adminBotOnboardingAcknowledged: true,
    adminBotData: { proposals: [] },
    registrations: [],
    setTab: () => {},
    ...overrides,
  } as unknown as AppViewState;
}

function renderPage(state: AppViewState, role: AccessRole = "admin"): HTMLElement {
  const container = document.createElement("div");
  render(renderDashboard(state, role), container);
  return container;
}

function attentionIds(container: HTMLElement): string[] {
  return [...container.querySelectorAll<HTMLElement>('[data-testid^="dashboard-attention-"]')].map(
    (node) => node.dataset.testid?.replace("dashboard-attention-", "") ?? "",
  );
}

describe("renderDashboard", () => {
  it("mounts the CLI notice for every signed-in member, not only enrolled ones", () => {
    const state = createState({
      memberId: "pilot",
      settings: {},
      adminBotData: {
        ...createEmptyAdminBotDashboardData(),
        members: [{ id: "pilot", cli_role: "power_user" }, { id: "other" }],
      },
    } as unknown as Partial<AppViewState>);
    expect(renderPage(state, "member").querySelector("adminbot-cli-pilot")).not.toBeNull();
    // No enrolment step: a member without cli_role gets it too (it hides itself once they hold a token).
    expect(
      renderPage({ ...state, memberId: "other" }, "member").querySelector("adminbot-cli-pilot"),
    ).not.toBeNull();
    expect(renderPage(state, "anonymous").querySelector("adminbot-cli-pilot")).toBeNull();
  });

  it("shows loading instead of empty work while the first read is pending", () => {
    const container = renderPage(
      createState({ adminBotData: createEmptyAdminBotDashboardData(), adminBotLoading: true }),
    );
    expect(container.querySelector('[data-testid="dashboard-loading"]')).not.toBeNull();
    expect(container.querySelector(".dashboard__empty")).toBeNull();
    expect(container.querySelector('[data-testid="dashboard-summary-myWork"]')).toBeNull();
  });

  it("shows the member's profile action while papers are still loading", () => {
    const container = renderPage(
      createState({
        memberId: "m1",
        adminBotData: {
          ...createEmptyAdminBotDashboardData(),
          members: [{ id: "m1", name: "Ada" }],
        },
        adminBotLoading: true,
      } as unknown as Partial<AppViewState>),
      "member",
    );
    expect(
      container.querySelector('[data-testid="dashboard-attention-mandatoryFields"]'),
    ).not.toBeNull();
    expect(
      container.querySelector('[data-testid="dashboard-loading"]')?.getAttribute("aria-label"),
    ).toContain("Loading your papers");
    expect(container.querySelector('[data-testid="dashboard-summary-myWork"]')).toBeNull();
  });

  it("shows a retryable failure instead of zero work after the first read fails", () => {
    const onRetry = vi.fn();
    const container = document.createElement("div");
    render(
      renderDashboard(
        createState({
          adminBotData: createEmptyAdminBotDashboardData(),
          adminBotError: "Service unavailable",
        }),
        "admin",
        onRetry,
      ),
      container,
    );
    expect(container.querySelector('[data-testid="dashboard-load-error"]')).not.toBeNull();
    expect(container.querySelector(".dashboard__empty")).toBeNull();
    container.querySelector<HTMLButtonElement>("button")?.click();
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it("says nothing is waiting when nothing is", () => {
    const container = renderPage(createState());
    expect(attentionIds(container)).toEqual([]);
    expect(container.querySelector(".dashboard__empty")).not.toBeNull();
  });

  // The onboarding checklist is no longer part of this band at all: it moved to the bottom of the
  // profile page, composed in app-render.ts, and is covered by onboarding-checklist.test.ts.
  it("leaves the onboarding checklist to the bottom of the page", () => {
    const container = renderPage(
      createState({
        adminBotOnboarding: {
          steps: [
            {
              id: "slack",
              label: "Join the lab Slack",
              status: "current",
              category: "Getting started",
              required: true,
            },
          ],
        },
        adminBotOnboardingAcknowledged: false,
      } as unknown as Partial<AppViewState>),
    );
    expect(container.querySelector('[data-testid="dashboard-onboarding-warning"]')).toBeNull();
  });

  it("counts only pending queue rows", () => {
    const container = renderPage(
      createState({
        adminBotData: {
          proposals: [
            { id: "a", status: "pending" },
            { id: "b", status: "executed" },
          ],
          members: [],
          papers: [],
        },
        registrations: [
          { id: "r1", status: "pending" },
          { id: "r2", status: "approved" },
        ],
      } as unknown as Partial<AppViewState>),
    );
    expect(attentionIds(container)).toEqual(["proposals", "registrations"]);
    expect(container.textContent).toContain("1");
  });

  it("surfaces held email only to an administrator", () => {
    const setTab = vi.fn();
    const state = createState({
      setTab,
      adminBotData: {
        proposals: [],
        emailReviews: [
          {
            message_id: "m1",
            thread_id: "t1",
            sender: "venue@example.org",
            category: "paperflow_bcc",
            updated_at: "2026-09-03T21:05:00.000Z",
          },
        ],
      },
    });
    const admin = renderPage(state, "admin");
    expect(attentionIds(admin)).toContain("email-reviews");
    admin
      .querySelector<HTMLButtonElement>('[data-testid="dashboard-attention-email-reviews"] button')
      ?.click();
    expect(setTab).toHaveBeenCalledWith("adminbot");

    expect(attentionIds(renderPage(state, "member"))).not.toContain("email-reviews");
  });

  it("counts the admin queues from the dashboard's own count read", () => {
    const container = renderPage(
      createState({
        adminBotData: {
          proposals: [],
          emailReviews: [],
          queueCounts: { pendingProposals: 3, emailReviews: 2 },
        },
      }),
      "admin",
    );
    expect(attentionIds(container)).toEqual(expect.arrayContaining(["proposals", "email-reviews"]));
    expect(container.textContent).toContain("2 messages were held");
  });

  it("keeps the admin queues out of a member's view", () => {
    const container = renderPage(
      createState({
        adminBotData: { proposals: [{ id: "a", status: "pending" }] },
        registrations: [{ id: "r1", status: "pending" }],
      } as unknown as Partial<AppViewState>),
      "member",
    );
    expect(attentionIds(container)).toEqual([]);
  });

  // The profile summary card that used to sit beside this one is gone: it summarised the page it
  // was printed on. The work summary stands for a page the viewer would actually navigate to.
  it("summarises the work page and no longer summarises the profile it sits on", () => {
    const container = renderPage(
      createState({
        memberId: "m1",
        adminBotData: {
          proposals: [],
          members: [
            {
              id: "m1",
              name: "Ada",
              role: "PhD Student",
              projects: ["Alignment"],
            },
          ],
          papers: [
            {
              id: "p1",
              title: "A paper",
              authors: ["Ada"],
              current_step: "submission",
              // Blockers are read off the paper's own log, the same record Active Papers reads.
              artifacts: {
                blocker_log: JSON.stringify([
                  { stage: "submission", title: "Stuck", note: "", by: "m1", at: "2026-10-01" },
                ]),
              },
            },
          ],
        },
      } as unknown as Partial<AppViewState>),
      "member",
    );
    expect(container.querySelector('[data-testid="dashboard-summary-profile"]')).toBeNull();

    const work = container.querySelector('[data-testid="dashboard-summary-myWork"]');
    expect(work?.textContent).toContain("1 project or paper");
    // The summary shows the same step name the work page and Active Papers use.
    expect(work?.textContent).toContain("Submission");
    expect(work?.textContent).toContain("1 blocker awaiting review.");
  });

  it("says so when no work is blocked", () => {
    const container = renderPage(
      createState({
        memberId: "m1",
        adminBotData: {
          proposals: [],
          members: [{ id: "m1", name: "Ada" }],
          papers: [],
        },
      } as unknown as Partial<AppViewState>),
      "member",
    );
    expect(
      container.querySelector('[data-testid="dashboard-summary-myWork"]')?.textContent,
    ).toContain("Nothing is blocked.");
  });

  // The whole board used to render here, which made the dashboard mostly a second copy of the
  // Deadlines tab. It is a two-row glance now, and the board is a click away.
  it("shows a two-row deadline glance rather than the whole board", () => {
    // A fixed day: the glance reads the bundled deadline dataset, which on the real clock can run
    // down to fewer than two upcoming deadlines.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-08-24T12:00:00Z"));
    try {
      const container = renderPage(createState(), "member");
      expect(container.querySelector("adminbot-deadlines-view")).toBeNull();
      const widget = container.querySelector('[data-testid="dashboard-next-deadlines"]');
      expect(widget).not.toBeNull();
      expect(widget?.querySelectorAll(".dashboard__next-deadline")).toHaveLength(2);
      expect(
        container.querySelector('[data-testid="dashboard-next-deadlines-open"]'),
      ).not.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  // The member's own dated milestones are the ones they plan around, so a glance that showed only
  // the public board could say "nothing for weeks" to somebody with a submission on Friday.
  it("merges the member's own milestones into the glance, soonest first", () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-08-24T12:00:00Z"));
    // Control both inputs to the merge: real dates and refreshed venue data must not change
    // which row leads. The public row also proves the merge keeps conference deadlines.
    const deadlines = vi.spyOn(deadlineTime, "upcomingMajorDeadlines").mockReturnValue([
      {
        venue: { ...DEADLINE_VENUES[0]!, name: "Example conference" },
        instant: Date.parse("2026-08-26T12:00:00Z"),
      },
    ]);
    try {
      const state = createState({
        memberId: "ada",
        adminBotData: {
          proposals: [],
          members: [
            {
              id: "ada",
              name: "Ada Lovelace",
              milestones: [{ date: "2026-08-25", label: "Thesis draft" }],
            },
          ],
        },
      } as unknown as Partial<AppViewState>);
      expect(findOwnMember(state)?.milestones).toHaveLength(1);
      const container = renderPage(state, "member");
      const rows = [...container.querySelectorAll<HTMLElement>(".dashboard__next-deadline")];
      expect(rows).toHaveLength(2);
      expect(rows[0]?.textContent).toContain("Thesis draft");
      expect(rows[0]?.textContent).toContain("yours");
      expect(rows[0]?.querySelector(".deadline-date")?.textContent).toBe("Aug 25, 2026");
      expect(rows[0]?.querySelector(".deadline-time")).toBeNull();
      expect(rows[1]?.textContent).toContain("Example conference");
    } finally {
      deadlines.mockRestore();
      clock.mockRestore();
    }
  });

  // The glance borrows the board's row vocabulary rather than inventing a second one: the urgency
  // attribute is what resolves the countdown's color, so without it every row reads as plain text
  // and a deadline tomorrow looks like one in March.
  it("carries the board's urgency and countdown on each row", () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-10-12T20:00:00Z"));
    const deadlines = vi.spyOn(deadlineTime, "upcomingMajorDeadlines").mockReturnValue([]);
    try {
      const soon = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
      const container = renderPage(
        createState({
          memberId: "ada",
          adminBotData: {
            proposals: [],
            members: [
              {
                id: "ada",
                name: "Ada",
                milestones: [{ date: soon, label: "Thesis" }],
              },
            ],
          },
        } as unknown as Partial<AppViewState>),
        "member",
      );
      const row = [...container.querySelectorAll<HTMLElement>(".dashboard__next-deadline")].find(
        (candidate) => candidate.textContent?.includes("Thesis"),
      );
      expect(row).toBeDefined();
      expect(row?.dataset.urgency).toBe("critical");
      expect(row?.querySelector(".dashboard__next-deadline-countdown")?.textContent).toMatch(
        /day|today/u,
      );
      // The date splits the same way the board splits it, so the time reads as secondary.
      expect(row?.querySelector(".deadline-date")).not.toBeNull();
      expect(row?.querySelector(".deadline-time")).toBeNull();
    } finally {
      deadlines.mockRestore();
      clock.mockRestore();
    }
  });

  it("keeps the public cutoff in AoE instead of relabeling its UTC instant", () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-10-06T12:00:00Z"));
    const deadlines = vi.spyOn(deadlineTime, "upcomingMajorDeadlines").mockReturnValue([
      {
        venue: {
          ...DEADLINE_VENUES[0]!,
          name: "Example conference",
          deadline_at: "2026-10-12T11:59:00Z",
          deadline_aoe: "2026-10-11 23:59:00",
          deadline_time_precision: "minute",
        },
        instant: Date.parse("2026-10-12T11:59:00Z"),
      },
    ]);
    try {
      const row = renderPage(createState()).querySelector(".dashboard__next-deadline");
      expect(row?.querySelector(".deadline-date")?.textContent).toBe("Oct 11, 2026");
      expect(row?.querySelector(".deadline-time")?.textContent).toBe("23:59 AoE");
    } finally {
      deadlines.mockRestore();
      clock.mockRestore();
    }
  });

  // A blank mandatory field never blocks saving or leaving the profile editor (see profile.ts),
  // so this card is how the gap gets surfaced. It navigates to the editor, which is its own tab
  // again.
  it("warns about blank required fields", () => {
    const container = renderPage(
      createState({
        memberId: "m1",
        adminBotData: {
          proposals: [],
          members: [{ id: "m1", name: "Ada" }], // every required field but name is blank
        },
      } as unknown as Partial<AppViewState>),
      "member",
    );

    expect(attentionIds(container)).toContain("mandatoryFields");
    expect(container.textContent).toContain("required fields are still blank");
  });

  // Naming a blank field is only half the help: the name is the shortest route to the box that
  // answers it.
  it("lists each blank field as a button that opens the profile", () => {
    const state = createState({
      memberId: "m1",
      setTab: vi.fn(),
      adminBotData: {
        proposals: [],
        members: [{ id: "m1", name: "Ada" }],
      },
    } as unknown as Partial<AppViewState>);
    const container = renderPage(state, "member");

    const chips = [
      ...container.querySelectorAll<HTMLButtonElement>('[data-testid^="dashboard-blank-"]'),
    ];
    expect(chips.length).toBeGreaterThan(0);
    expect(chips.every((chip) => chip.tagName === "BUTTON")).toBe(true);
    chips[0]?.click();
    expect(state.setTab).toHaveBeenCalledWith("profile");
  });

  // A new member has a dozen blanks. Naming them all wrapped the card to four rows and pushed
  // everything under it off the screen, so the card names the first few and counts the rest.
  it("caps the named blanks and counts the remainder", () => {
    const container = renderPage(
      createState({
        memberId: "m1",
        adminBotData: {
          proposals: [],
          members: [{ id: "m1", name: "Ada" }], // every required field but name is blank
        },
      } as unknown as Partial<AppViewState>),
      "member",
    );

    const card = container.querySelector('[data-testid="dashboard-attention-mandatoryFields"]')!;
    const chips = card.querySelectorAll('[data-testid^="dashboard-blank-"]');
    expect(chips.length).toBe(5);
    expect(card.querySelector(".dashboard-card__step--more")?.textContent?.trim()).toMatch(
      /^\+\d+ more$/u,
    );
  });

  // Chasing a member for a field their own profile page will not let them answer names a blank they
  // cannot close. adminBotAdminOwnedProfileFields is empty at present -- `linkedin_urn` came off it
  // and is now an ordinary blank like the rest -- so this asserts the rule rather than a roster.
  it("never lists an admin-filled field among the blanks", () => {
    const container = renderPage(
      createState({
        memberId: "m1",
        adminBotData: {
          proposals: [],
          members: [{ id: "m1", name: "Ada" }],
        },
      } as unknown as Partial<AppViewState>),
      "member",
    );

    for (const key of adminBotAdminOwnedProfileFields) {
      expect(container.querySelector(`[data-testid="dashboard-blank-${key}"]`)).toBeNull();
    }
  });

  it("drops the mandatory-fields item once every required field is filled in", () => {
    const container = renderPage(
      createState({
        memberId: "m1",
        adminBotData: {
          proposals: [],
          members: [
            {
              // All required profile questions have answers.
              arr_reviewer_qualified: false,
              id: "m1",
              name: "Ada",
              location: "Toronto",
              research_topics: ["alignment"],
              joined_month: "2026-03",
              affiliation: "University of Toronto",
              hours_per_week: 20,
              graduated_month: "2027-06",
              next_position: "Considering research positions",
              correspondence_email: "ada@cs.toronto.edu",
              calendar_email: "ada@gmail.com",
              whatsapp: "(+1) 555 0100",
              openreview_id: "~Ada_Lovelace1",
              github_url: "https://github.com/ada",
              linkedin_url: "https://www.linkedin.com/in/ada",
              twitter_url: "https://x.com/ada",
              personal_website: "https://ada.dev",
              cv_url: "https://ada.dev/cv.pdf",
              one_on_one_folder_url: "https://drive.google.com/drive/folders/ada",
              intake_form_url: "https://docs.google.com/forms/d/e/ada/viewform",
              linkedin_urn: "ACoAAB1234567",
            },
          ],
        },
      } as unknown as Partial<AppViewState>),
      "member",
    );
    expect(attentionIds(container)).not.toContain("mandatoryFields");
  });
});

describe("notifications on the dashboard", () => {
  const NOTIFICATION = {
    id: "notif-1",
    member_id: "ada",
    kind: "meeting_attendance" as const,
    title: "Please join the next Monday meeting",
    body: "You have missed the last 2 Monday meetings.",
    tab: "adminbotMeetings",
    created_at: "2026-08-25T09:00:00.000Z",
  };

  it("puts what the lab has told this member above their own housekeeping", () => {
    const container = renderPage(
      createState({
        adminBotNotifications: [NOTIFICATION],
        adminBotData: { proposals: [{ status: "pending" }] },
      } as never),
      "admin",
    );
    // A notification is the lab having decided to say something to this person, which outranks a
    // queue that is merely waiting.
    expect(attentionIds(container)[0]).toBe(`notification-${NOTIFICATION.id}`);
    expect(container.textContent).toContain("missed the last 2 Monday meetings");
  });

  it("warns across the top, in the way, about what is still unanswered", () => {
    // The cards below already list every notification. The banner exists for the ones that were
    // already missed on Slack and in that list, so it must not be scrollable past.
    const container = renderPage(createState({ adminBotNotifications: [NOTIFICATION] } as never));
    const warning = container.querySelector<HTMLElement>('[data-testid="dashboard-nudge-warning"]');
    expect(warning?.dataset.tone).toBe("info");
    expect(warning?.textContent).toContain("Please join the next Monday meeting");
  });

  it("says louder that something important is outstanding, and louder still once escalated", () => {
    const important = renderPage(
      createState({
        adminBotNotifications: [{ ...NOTIFICATION, important: true }],
      } as never),
    );
    expect(
      important.querySelector<HTMLElement>('[data-testid="dashboard-nudge-warning"]')?.dataset.tone,
    ).toBe("warn");

    const escalated = renderPage(
      createState({
        adminBotNotifications: [
          { ...NOTIFICATION, important: true },
          {
            ...NOTIFICATION,
            id: "notif-2",
            title: "Submission ID missing",
            important: true,
            escalated_at: "2026-08-25T09:00:00.000Z",
          },
        ],
      } as never),
    );
    const warning = escalated.querySelector<HTMLElement>('[data-testid="dashboard-nudge-warning"]');
    expect(warning?.dataset.tone).toBe("danger");
    // Once the professor is in a group DM about something, "you have unread reminders" is no
    // longer the news, so the escalated item is what the banner lists.
    expect(warning?.textContent).toContain("Submission ID missing");
    expect(warning?.textContent).not.toContain("Please join the next Monday meeting");
  });

  it("does not warn about what has already been acknowledged", () => {
    const container = renderPage(
      createState({
        adminBotNotifications: [{ ...NOTIFICATION, read_at: "2026-08-25T09:05:00.000Z" }],
      } as never),
    );
    expect(container.querySelector('[data-testid="dashboard-nudge-warning"]')).toBeNull();
  });

  // Two shapes of duplicate had built up on this page, and they are different problems.
  describe("duplicates", () => {
    const workshop = (id: string, at: string) => ({
      ...NOTIFICATION,
      id,
      kind: "workshop",
      title: "Workshops that may fit your papers",
      created_at: at,
    });

    // The matcher runs on a schedule, so this nudge arrived once per pass. Only the latest is
    // news; the older ones list papers that have since moved.
    it("keeps only the latest of a nudge that is sent again", () => {
      const container = renderPage(
        createState({
          adminBotNotifications: [
            workshop("old", "2026-08-01T09:00:00.000Z"),
            workshop("new", "2026-09-01T09:00:00.000Z"),
            NOTIFICATION,
          ],
        } as never),
      );
      const ids = attentionIds(container);
      expect(ids).toContain("notification-new");
      expect(ids).not.toContain("notification-old");
      expect(ids).toContain("notification-notif-1");
    });

    // Acknowledging what is on screen has to acknowledge what it stands for, or the collapsed row
    // stays unread in the service and the nudge escalation keeps counting it.
    it("marks the ones it collapsed read along with the one it shows", () => {
      const read: unknown[] = [];
      const container = renderPage(
        createState({
          adminBotNotifications: [
            workshop("old", "2026-08-01T09:00:00.000Z"),
            workshop("new", "2026-09-01T09:00:00.000Z"),
          ],
          markNotificationsRead: async (ids: string[]) => {
            read.push(ids);
          },
        } as never),
      );
      container
        .querySelector<HTMLButtonElement>(
          '[data-testid="dashboard-attention-notification-new"] button',
        )
        ?.click();
      expect(read).toEqual([["new", "old"]]);
    });

    // A member back from a week away can have dozens of nudges. The stack shows what to do first;
    // the rest wait behind one fold, and only the top card asks to be pressed.
    it("shows five cards, folds the rest, and makes only the first action primary", () => {
      const container = renderPage(
        createState({
          adminBotNotifications: Array.from({ length: 8 }, (_, index) => ({
            ...NOTIFICATION,
            id: `n${index}`,
            kind: `kind-${index}`,
            created_at: `2026-08-${String(10 + index).padStart(2, "0")}T09:00:00.000Z`,
          })),
        } as never),
      );
      const stack = container.querySelector(".dashboard__stack")!;
      expect(stack.querySelectorAll(".dashboard-card")).toHaveLength(5);
      const more = container.querySelector<HTMLDetailsElement>(
        '[data-testid="dashboard-more-attention"]',
      );
      expect(more?.open).toBe(false);
      expect(more?.querySelector("summary")?.textContent).toContain("Show 3 more");
      expect(container.querySelectorAll(".dashboard-card__action.primary")).toHaveLength(1);
      expect(stack.querySelector(".dashboard-card__action")?.classList.contains("primary")).toBe(
        true,
      );
    });

    // The card below it names the actual blank fields and buttons through to each one. The nudge
    // is the same sentence, worse, and it was sitting directly above it.
    it("drops a nudge about something the page already computes", () => {
      const container = renderPage(
        createState({
          memberId: "m1",
          adminBotData: {
            proposals: [],
            members: [{ id: "m1", name: "Ada" }],
          },
          adminBotNotifications: [
            {
              ...NOTIFICATION,
              id: "profile-nudge",
              kind: "profile",
              title: "Your profile is missing required fields",
            },
          ],
        } as never),
        "member",
      );
      const ids = attentionIds(container);
      expect(ids).toContain("mandatoryFields");
      expect(ids).not.toContain("notification-profile-nudge");
    });

    // With nothing computed to replace it -- a member whose profile is complete -- the nudge is
    // the only thing that would say so, and dropping it would lose the message.
    it("keeps the profile nudge when there is no card to replace it", () => {
      const container = renderPage(
        createState({
          adminBotNotifications: [{ ...NOTIFICATION, id: "profile-nudge", kind: "profile" }],
        } as never),
      );
      expect(attentionIds(container)).toContain("notification-profile-nudge");
    });

    // Escalation is the loudest state this page has. Collapsing purely by date would let a fresh
    // send bury the one the head professor has already been brought into.
    it("keeps an escalated nudge over a newer one of the same kind", () => {
      const container = renderPage(
        createState({
          adminBotNotifications: [
            {
              ...workshop("escalated", "2026-08-01T09:00:00.000Z"),
              important: true,
              escalated_at: "2026-08-20T09:00:00.000Z",
            },
            workshop("new", "2026-09-01T09:00:00.000Z"),
          ],
        } as never),
      );
      expect(attentionIds(container)).toContain("notification-escalated");
      expect(
        container.querySelector<HTMLElement>('[data-testid="dashboard-nudge-warning"]')?.dataset
          .tone,
      ).toBe("danger");
    });
  });

  it("acknowledges every unread one at once from the banner", () => {
    const read: unknown[] = [];
    const container = renderPage(
      createState({
        adminBotNotifications: [NOTIFICATION, { ...NOTIFICATION, id: "notif-2" }],
        markNotificationsRead: async (ids: string[]) => {
          read.push(ids);
        },
      } as never),
    );
    container
      .querySelector<HTMLButtonElement>('[data-testid="dashboard-nudge-warning-ack"]')
      ?.click();
    expect(read).toEqual([["notif-1", "notif-2"]]);
  });

  it("moves one that has been read out of the stack, into the closed Earlier fold", () => {
    // Read is delivered: the card goes, and stays gone, because read_at is the service's.
    const container = renderPage(
      createState({
        adminBotNotifications: [{ ...NOTIFICATION, read_at: "2026-08-25T09:05:00.000Z" }],
      } as never),
    );
    expect(attentionIds(container)).not.toContain(`notification-${NOTIFICATION.id}`);
    const fold = container.querySelector<HTMLDetailsElement>(
      '[data-testid="dashboard-notification-history"]',
    );
    expect(fold?.open).toBe(false);
    expect(fold?.querySelector("summary")?.textContent).toContain("Earlier notifications (1)");
    expect(fold?.textContent).toContain(NOTIFICATION.title);
  });

  it("says in the fold which earlier notifications are no longer open", () => {
    const read = { ...NOTIFICATION, read_at: "2026-08-25T09:05:00.000Z" };
    const rows = (notification: object) =>
      renderPage(createState({ adminBotNotifications: [notification] } as never)).querySelector(
        '[data-testid="dashboard-notification-history-row"]',
      )?.textContent;
    expect(rows({ ...read, resolved_at: "2026-08-26T09:05:00.000Z" })).toContain("No longer open");
    expect(rows(read)).not.toContain("No longer open");
  });

  it("opens a read notification's tab from the fold without marking anything", () => {
    const tabs: string[] = [];
    const read: unknown[] = [];
    const container = renderPage(
      createState({
        adminBotNotifications: [{ ...NOTIFICATION, read_at: "2026-08-25T09:05:00.000Z" }],
        setTab: (tab: string) => tabs.push(tab),
        markNotificationsRead: async (ids: string[]) => {
          read.push(ids);
        },
      } as never),
    );
    container
      .querySelector<HTMLButtonElement>('[data-testid="dashboard-notification-history-row"] button')
      ?.click();
    expect(tabs).toEqual([NOTIFICATION.tab]);
    expect(read).toEqual([]);
  });

  it("does not let a read copy stand for an unread nudge of the same kind", () => {
    const container = renderPage(
      createState({
        adminBotNotifications: [
          {
            ...NOTIFICATION,
            id: "newer-read",
            created_at: "2026-09-01T09:00:00.000Z",
            read_at: "2026-09-01T10:00:00.000Z",
          },
          { ...NOTIFICATION, id: "older-unread", created_at: "2026-08-01T09:00:00.000Z" },
        ],
      } as never),
    );
    expect(attentionIds(container)).toContain("notification-older-unread");
    expect(attentionIds(container)).not.toContain("notification-newer-read");
    expect(container.querySelector('[data-testid="dashboard-nudge-warning"]')).not.toBeNull();
  });

  it("draws no Earlier fold when nothing has been read", () => {
    const container = renderPage(createState({ adminBotNotifications: [NOTIFICATION] } as never));
    expect(container.querySelector('[data-testid="dashboard-notification-history"]')).toBeNull();
  });

  it("marks it read and opens the tab it names", () => {
    const tabs: string[] = [];
    const read: unknown[] = [];
    const container = renderPage(
      createState({
        adminBotNotifications: [NOTIFICATION],
        setTab: (tab: string) => tabs.push(tab),
        markNotificationsRead: async (ids: string[]) => {
          read.push(ids);
        },
      } as never),
    );
    container
      .querySelector<HTMLButtonElement>(
        `[data-testid="dashboard-attention-notification-${NOTIFICATION.id}"] button`,
      )
      ?.click();
    expect(read).toEqual([[NOTIFICATION.id]]);
    expect(tabs).toEqual(["adminbotMeetings"]);
  });

  it("explains cached reads and queued writes when the service is offline", () => {
    const container = renderPage(
      createState({
        adminBotUsingCachedReads: true,
        adminBotOfflinePendingWrites: 2,
      }),
    );
    const banner = container.querySelector('[data-testid="dashboard-offline"]');
    expect(banner?.textContent).toContain("Working offline");
    expect(banner?.textContent).toContain("2 edits retained from the old queue");
  });
});

// The one channel the lab has for telling everybody something at once. Top of the page, above the
// attention stack, because this page is the first thing a member lands on after signing in.
describe("the lab-wide broadcast", () => {
  const live = {
    id: "bcast_1",
    availability: "away" as const,
    message: "Sep 11-17: Zürich. Sep 18-20: Toronto.",
    updated_at: "2026-09-10T18:00:00.000Z",
    expires_at: "2099-01-01T00:00:00.000Z",
    updated_by: "zhijing",
  };

  it("shows the current broadcast above everything else", () => {
    const container = renderPage(
      createState({
        adminBotBroadcast: { ...live, timezone: "America/Toronto" },
      } as Partial<AppViewState>),
      "member",
    );
    const banner = container.querySelector('[data-testid="dashboard-broadcast"]');
    expect(banner).not.toBeNull();
    expect(banner?.textContent).toContain("Zürich");
    expect(banner?.textContent).toContain("Time zone: America/Toronto");
    expect(banner?.textContent).toContain("Broadcast from Zhijing");
    // Above the attention stack, not tucked in beside it.
    const attention = container.querySelector('[data-testid="dashboard-attention"]');
    expect(banner!.compareDocumentPosition(attention!) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
  });

  it("shows nothing when there is no broadcast", () => {
    expect(
      renderPage(
        createState({ adminBotBroadcast: null } as Partial<AppViewState>),
        "member",
      ).querySelector('[data-testid="dashboard-broadcast"]'),
    ).toBeNull();
  });

  // The page can hold a loaded broadcast across its own expiry, so the boundary is re-checked at
  // render rather than trusted from load time.
  it("stops showing one that has expired since it was loaded", () => {
    const container = renderPage(
      createState({
        adminBotBroadcast: { ...live, expires_at: "2020-01-01T00:00:00.000Z" },
      } as Partial<AppViewState>),
      "member",
    );
    expect(container.querySelector('[data-testid="dashboard-broadcast"]')).toBeNull();
  });

  it("stops showing one that was withdrawn", () => {
    const container = renderPage(
      createState({
        adminBotBroadcast: { ...live, retracted_at: "2026-09-11T00:00:00.000Z" },
      } as Partial<AppViewState>),
      "member",
    );
    expect(container.querySelector('[data-testid="dashboard-broadcast"]')).toBeNull();
  });
});
