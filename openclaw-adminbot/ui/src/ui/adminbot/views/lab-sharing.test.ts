/* @vitest-environment jsdom */

import { render } from "lit";
import { describe, expect, it, vi } from "vitest";
import type { AppViewState } from "../../app-view-state.ts";
import { clearStoredMemberSession, saveStoredMemberSession } from "../auth/session.ts";
import type { LabSharingSnapshot } from "../data/lab-sharing.ts";
import { askProjectChoices, renderLabSharing, resetLabSharingSessionState } from "./lab-sharing.ts";

// jsdom omits the browser scrolling API used when the compose dialog opens.
HTMLElement.prototype.scrollIntoView ??= () => undefined;

// The rows the service would have answered with. Seeded on the state rather than faked at the
// network, because what these tests are about is the panels: given this snapshot, what is on the
// page. The fetch layer has nothing to do here -- with no stored session the controller never
// reaches it.
function snapshot(overrides: Partial<LabSharingSnapshot> = {}): LabSharingSnapshot {
  return {
    projects: [
      { id: "paper-adminbot", title: "AdminBot" },
      { id: "paper-scm", title: "Causal Tutor" },
    ],
    mine: [
      {
        paper_id: "paper-scm",
        title: "Causal Tutor",
        owner_name: "Ada Lovelace",
        description: "A second pair of eyes on the SCM playground.",
        tags: ["causality", "visualization"],
        members_needed: 1,
        hours_per_week: 2,
        timeline: "before the demo",
        status: "open",
        can_manage: true,
      },
    ],
    open: [
      {
        paper_id: "paper-traces",
        title: "Trace labelling",
        owner_name: "Mei Lin",
        description: "Label ~400 traces by error type.",
        tags: ["annotation"],
        members_needed: 2,
        hours_per_week: 3,
        timeline: "this month",
        status: "open",
        can_manage: false,
      },
      {
        paper_id: "paper-tutor",
        title: "Tutor UX",
        owner_name: "Sirui Lu",
        description: "Click through the playground and file bugs.",
        tags: ["UI/UX feedback"],
        members_needed: 1,
        hours_per_week: 1,
        timeline: "no rush",
        status: "open",
        can_manage: false,
      },
    ],
    invites: [
      {
        id: "inv1",
        status: "pending",
        kind: "collaboration",
        project_title: "AdminBot",
        recipient_name: "Ada Lovelace",
      },
    ],
    status: {
      availability: "busy",
      message: "Heads down on the ARR rebuttal until Friday.",
      updated_at: "2026-09-10T10:00:00.000Z",
      expires_at: "2026-09-20T10:00:00.000Z",
    },
    ...overrides,
  };
}

function createState(overrides: Partial<AppViewState> = {}): AppViewState {
  return {
    tab: "labSharing",
    labSharing: snapshot(),
    ...overrides,
  } as unknown as AppViewState;
}

// The page shows one of its views at a time; a test names the one its panel lives in.
type View = "get-help" | "help-others" | "my-asks" | "email-group" | "lab";

function renderView(overrides: Partial<AppViewState> = {}, view?: View) {
  // Each render starts on the landing view, not on whichever one the last test left open.
  resetLabSharingSessionState();
  history.replaceState(null, "", "/lab-sharing");
  const state = createState(overrides);
  const container = document.createElement("div");
  document.body.append(container);
  const draw = () => render(renderLabSharing(state), container);
  (state as AppViewState & { requestUpdate?: () => void }).requestUpdate = draw;
  draw();
  if (view) {
    click(container, `.page-views [data-view="${view}"]`);
  }
  return { state, container, draw };
}

function click(container: HTMLElement, selector: string): void {
  container.querySelector<HTMLElement>(selector)?.click();
}

function text(container: HTMLElement, testId: string): string {
  return container.querySelector<HTMLElement>(`[data-testid="${testId}"]`)?.textContent ?? "";
}

function input(container: HTMLElement, selector: string, value: string): void {
  const node = container.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector);
  if (!node) {
    throw new Error(`no input for ${selector}`);
  }
  node.value = value;
  node.dispatchEvent(new Event("input", { bubbles: true }));
}

describe("renderLabSharing", () => {
  it("shows the Dashboard's member map card once the map has loaded, and nothing before", async () => {
    const { container } = renderView({ adminBotMemberMap: undefined }, "lab");
    expect(container.querySelector("adminbot-member-map")).toBeNull();

    const loaded = renderView(
      {
        adminBotMemberMap: {
          mode: "summary",
          places: [
            {
              key: "toronto",
              label: "Toronto",
              country: "Canada",
              lat: 43.65,
              lon: -79.38,
              count: 3,
            },
          ],
          unplaced: 0,
          counts: { placed: 3, unplaced: 0, unknown: 0 },
        },
      },
      "lab",
    );
    const card = loaded.container.querySelector("adminbot-member-map") as
      | (HTMLElement & { updateComplete?: Promise<unknown> })
      | null;
    await card?.updateComplete;
    expect(loaded.container.querySelector('[data-testid="dashboard-member-map"]')).not.toBeNull();
    expect(loaded.container.querySelectorAll(".member-map__dot")).toHaveLength(1);
  });

  it("drops a previous member's unsent announcement on account switch", () => {
    const { container, draw } = renderView({}, "lab");
    click(container, '[data-testid="lab-sharing-announcement-add"]');
    input(container, '[data-testid="lab-sharing-announcement-compose"] textarea', "Private draft");

    resetLabSharingSessionState();
    draw();
    click(container, '.page-views [data-view="lab"]');

    expect(container.querySelector('[data-testid="lab-sharing-announcement-compose"]')).toBeNull();
    click(container, '[data-testid="lab-sharing-announcement-add"]');
    expect(
      container.querySelector<HTMLTextAreaElement>(
        '[data-testid="lab-sharing-announcement-compose"] textarea',
      )?.value,
    ).toBe("");
  });
  // The chats panel is the only part drawn from the session's own base URL, and nothing else on
  // the page reaches that branch: a missing import there used to throw for every admin.
  it("draws the collaborator chats panel for a signed-in admin", () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(() => new Promise<Response>(() => {}));
    saveStoredMemberSession({ sessionToken: "admin-token", expiresAt: "later" });
    try {
      const { container } = renderView(
        {
          memberPrivilegeLevel: "admin",
          settings: { adminBotUrl: "http://127.0.0.1:8765" },
        } as Partial<AppViewState>,
        "lab",
      );
      const chats = container.querySelector("adminbot-collaborator-chats") as
        | (HTMLElement & { baseUrl?: string; sessionToken?: string })
        | null;
      expect(chats).not.toBeNull();
      expect(chats?.sessionToken).toBe("admin-token");
      expect(chats?.baseUrl).toBe("http://127.0.0.1:8765");
    } finally {
      clearStoredMemberSession();
      vi.restoreAllMocks();
    }
  });
  it("shows one view at a time, and every panel sits in one of them", () => {
    // Email a group needs a signed-in member, so it is checked with one in contacts-export.test.ts.
    const panels: Record<Exclude<View, "email-group">, string[]> = {
      "get-help": ["lab-sharing-seek-help"],
      "help-others": ["lab-sharing-open-projects"],
      "my-asks": ["lab-sharing-invites", "lab-sharing-requests"],
      lab: ["lab-sharing-director", "lab-sharing-announcements"],
    };
    const all = Object.values(panels).flat();
    for (const [view, own] of Object.entries(panels) as [View, string[]][]) {
      const { container } = renderView({}, view);
      for (const testId of all) {
        const shown = container.querySelector(`[data-testid="${testId}"]`) !== null;
        expect(shown, `${testId} on ${view}`).toBe(own.includes(testId));
      }
      container.remove();
    }
  });

  it("opens on Get help with the request details folded, and remembers the view in the address", () => {
    const { container } = renderView();
    expect(container.querySelector('[data-testid="lab-sharing-seek-help"]')).not.toBeNull();
    expect(
      container.querySelector<HTMLDetailsElement>('[data-testid="lab-sharing-ask-details"]')?.open,
    ).toBe(false);
    click(container, '.page-views [data-view="my-asks"]');
    expect(location.hash).toBe("#my-asks");
    expect(container.querySelector('[data-view="my-asks"]')?.getAttribute("aria-selected")).toBe(
      "true",
    );
  });

  it("opens the view a shared link names, even with a stray '=' on the end", () => {
    resetLabSharingSessionState();
    history.replaceState(null, "", "/lab-sharing#lab=");
    const state = createState({});
    const container = document.createElement("div");
    render(renderLabSharing(state), container);
    expect(container.querySelector('[data-testid="lab-sharing-director"]')).not.toBeNull();
    history.replaceState(null, "", "/lab-sharing");
  });

  it("hides Email a group from a visitor who is not signed in", () => {
    const { container } = renderView();
    expect(container.querySelector('[data-view="email-group"]')).toBeNull();
    expect(container.querySelector('[data-view="get-help"]')).not.toBeNull();
  });

  it("counts what is waiting on the tabs that hold it", () => {
    const { container } = renderView();
    // One invitation and one post of the member's own; two open projects from others.
    expect(container.querySelector('[data-view="my-asks"]')?.textContent).toContain("2");
    expect(container.querySelector('[data-view="help-others"]')?.textContent).toContain("2");
  });

  it("points an empty My asks back at Get help", () => {
    const { container } = renderView(
      { labSharing: snapshot({ invites: [], mine: [] }) },
      "my-asks",
    );
    expect(container.querySelector('[data-testid="lab-sharing-my-asks-empty"]')).not.toBeNull();
    click(container, '[data-testid="lab-sharing-my-asks-empty"] button');
    expect(container.querySelector('[data-testid="lab-sharing-seek-help"]')).not.toBeNull();
  });

  // It was a preview; five of its six panels now read the service, so the blanket warning went.
  it("no longer calls the whole tab a preview", () => {
    const { container } = renderView();
    expect(container.querySelector('[data-testid="lab-sharing-coming-soon"]')).toBeNull();
  });

  it("shows the standing broadcast and its availability", () => {
    const { container } = renderView({}, "lab");
    expect(text(container, "lab-sharing-director")).toContain("ARR rebuttal");
    expect(text(container, "lab-sharing-director")).toContain("Busy");
  });

  // Nothing standing is nothing to say. An empty status card reads as a broadcast that failed to
  // load, which is worse than no card.
  it("leaves the broadcast strip out when there is none", () => {
    const { container } = renderView({ labSharing: snapshot({ status: null }) }, "lab");
    expect(container.querySelector('[data-testid="lab-sharing-director"]')).toBeNull();
  });

  // The panel was drawn for invitations arriving. The service only has outgoing ones, so the card
  // names who it went to and where it has got to.
  it("lists an invitation the member sent, with its approval state", () => {
    const { container } = renderView({}, "my-asks");
    const card = container.querySelector('[data-testid="lab-sharing-invite-inv1"]');
    expect(card?.textContent).toContain("To Ada Lovelace");
    expect(card?.textContent).toContain("AdminBot");
    expect(card?.textContent).toContain("Waiting for an admin");
  });

  it("opens an invitation's details and closes them again", () => {
    const { container } = renderView({}, "my-asks");
    click(container, `[data-testid="lab-sharing-invite-inv1"] .lab-sharing-invite__view`);
    expect(container.querySelector('[data-testid="lab-sharing-invite-dialog"]')).not.toBeNull();
    click(container, ".lab-sharing-invite-dialog__close");
    expect(container.querySelector('[data-testid="lab-sharing-invite-dialog"]')).toBeNull();
  });

  it("lists the member's own posts", () => {
    const { container } = renderView({}, "my-asks");
    const requests = text(container, "lab-sharing-requests");
    expect(requests).toContain("Causal Tutor");
    expect(requests).toContain("A second pair of eyes");
  });

  it("lists the first ten posts and the rest behind Show more", () => {
    const mine = Array.from({ length: 14 }, (_, index) => ({
      paper_id: `paper-${index}`,
      title: `Project ${index}`,
      owner_name: "Ayush",
      description: "Need a reviewer.",
      tags: [],
      members_needed: 1,
      hours_per_week: 2,
      timeline: "this week",
      status: "open",
      can_manage: true,
    }));
    const { container } = renderView({ labSharing: snapshot({ mine }) }, "my-asks");
    const rows = () => container.querySelectorAll(".lab-sharing-request").length;
    expect(rows()).toBe(10);
    expect(text(container, "lab-sharing-requests-more").trim()).toBe("Show 4 more");
    click(container, '[data-testid="lab-sharing-requests-more"]');
    expect(rows()).toBe(14);
    expect(container.querySelector('[data-testid="lab-sharing-requests-more"]')).toBeNull();
  });

  // The search is the service's now, so an empty box shows the prompt and a query shows whatever
  // the last search put on the state.
  it("shows members only once a search has returned some", () => {
    const { state, container } = renderView({ labSharingSearchQuery: "" });
    expect(container.querySelector(".lab-sharing-seek__hint")).not.toBeNull();
    expect(container.querySelector(".lab-sharing-member")).toBeNull();

    state.labSharingSearchQuery = "ada";
    state.labSharingMembers = [
      {
        id: "m1",
        name: "Ada Lovelace",
        research_branch: "External Collaborator",
        research_topics: ["reasoning"],
        matched_fields: ["name"],
        projects: [{ id: "paper-adminbot", title: "AdminBot" }],
      },
    ];
    (state as AppViewState & { requestUpdate?: () => void }).requestUpdate?.();
    expect(text(container, "lab-sharing-member-m1")).toContain("Ada Lovelace");
    expect(text(container, "lab-sharing-member-m1")).toContain("External Collaborator");
  });

  it("offers the member's own papers as the project to ask about", () => {
    const { container } = renderView();
    expect(text(container, "lab-sharing-seek-help")).toContain("AdminBot");
    expect(text(container, "lab-sharing-seek-help")).toContain("Causal Tutor");
  });

  it("confirms a general call against the form contents before posting", () => {
    const { container } = renderView({
      labSharingAskProjectId: "paper-adminbot",
      labSharingAskComment: "Looking for reviewers.",
      labSharingAskMembers: 2,
      labSharingAskHours: 3,
      labSharingAskTags: ["QA", "causality"],
    });
    click(container, `[data-testid="lab-sharing-general-call"]`);
    const dialog = container.querySelector('[data-testid="lab-sharing-general-call-dialog"]');
    expect(dialog?.textContent).toContain("AdminBot");
    expect(dialog?.textContent).toContain("Looking for reviewers.");
    expect(dialog?.textContent).toContain("QA");
  });

  // The board is the service's answer, not a local list: a posted call shows up because the reload
  // brought it back, so the click must not invent a row of its own.
  it("closes the dialog on send without inventing a row", () => {
    const { container } = renderView({
      labSharingAskProjectId: "paper-adminbot",
      labSharingAskComment: "Fresh request.",
    });
    const before = [...container.querySelectorAll(".lab-sharing-request")].length;
    click(container, `[data-testid="lab-sharing-general-call"]`);
    click(container, `[data-testid="lab-sharing-general-call-send"]`);
    expect(container.querySelector('[data-testid="lab-sharing-general-call-dialog"]')).toBeNull();
    expect([...container.querySelectorAll(".lab-sharing-request")].length).toBe(before);
  });

  it("asks for a second click before taking a post down, and cancels instead", () => {
    const { container } = renderView({}, "my-asks");
    const row = `[data-testid="lab-sharing-request-paper-scm"]`;
    click(container, `${row} .lab-sharing-request__delete`);
    expect(container.querySelector(".lab-sharing-request__delete--confirm")).not.toBeNull();
    click(container, `${row} .lab-sharing-request__cancel`);
    expect(container.querySelector(".lab-sharing-request__delete--confirm")).toBeNull();
  });

  it("navigates the open-projects deck with the prev/next arrows", () => {
    const { container } = renderView({}, "help-others");
    const firstTitle = container.querySelector(".lab-sharing-project__title")?.textContent ?? "";
    expect(text(container, "lab-sharing-open-projects")).toContain("1 / 2");

    click(container, ".lab-sharing-projects__nav--next");
    expect(container.querySelector(".lab-sharing-project__title")?.textContent).not.toBe(
      firstTitle,
    );
    expect(text(container, "lab-sharing-open-projects")).toContain("2 / 2");

    click(container, ".lab-sharing-projects__nav--prev");
    expect(container.querySelector(".lab-sharing-project__title")?.textContent).toBe(firstTitle);
  });

  // Discover answers with everybody's open posts; the member's own already have a panel.
  it("keeps the member's own posts out of the open-projects deck", () => {
    const { container } = renderView({}, "help-others");
    expect(text(container, "lab-sharing-open-projects")).not.toContain("Causal Tutor");
  });

  it("reports a read that failed without hiding the rest of the tab", () => {
    const { container } = renderView({ labSharingErrors: ["Could not load projects."] });
    expect(text(container, "lab-sharing-notice")).toContain("Could not load projects.");
    expect(container.querySelector('[data-testid="lab-sharing-seek-help"]')).not.toBeNull();
  });

  // The one panel with nothing behind it. It keeps its design and says so on its face.
  it("composes and posts an announcement, and marks the panel as not live", () => {
    const { container } = renderView({ memberName: "Ada Lovelace" }, "lab");
    expect(text(container, "lab-sharing-announcements")).toContain("Sample data");
    click(container, `[data-testid="lab-sharing-announcement-add"]`);
    input(container, '[data-testid="lab-sharing-announcement-compose"] textarea', "Heads up.");
    click(container, `[data-testid="lab-sharing-announcement-send"]`);
    expect(text(container, "lab-sharing-announcements")).toContain("Heads up.");
  });

  // The feed used to open on two fabricated posts signed by real people -- the head professor and
  // a member -- and a post the viewer wrote was signed "You". Nothing is stored, so the only
  // honest feed is the viewer's own, under the viewer's own name.
  it("signs a posted announcement with the signed-in member, and seeds nobody else's", () => {
    const { container } = renderView({ memberName: "Grace Hopper" }, "lab");
    const before = text(container, "lab-sharing-announcements");
    expect(before).not.toContain("Zhijing");
    // Per-state now, so each render starts from nothing rather than inheriting the last test's post.
    expect(before).toContain("No announcements yet.");

    click(container, `[data-testid="lab-sharing-announcement-add"]`);
    input(container, '[data-testid="lab-sharing-announcement-compose"] textarea', "Cluster is up.");
    click(container, `[data-testid="lab-sharing-announcement-send"]`);

    const after = text(container, "lab-sharing-announcements");
    expect(after).toContain("Grace Hopper");
    expect(after).not.toContain("Zhijing");
  });
});

it("shows only the published time zone and omits it on legacy broadcasts", () => {
  const status = snapshot().status!;
  const shown = renderView(
    {
      labSharing: snapshot({
        status: {
          ...status,
          timezone: "America/Toronto",
          current_city: "Private city",
        } as typeof status,
      }),
    },
    "lab",
  );
  expect(
    shown.container.querySelector('[data-testid="lab-sharing-director"]')?.textContent,
  ).toContain("Time zone: America/Toronto");
  expect(shown.container.textContent).not.toContain("Private city");
  const legacy = renderView({}, "lab");
  expect(
    legacy.container.querySelector('[data-testid="lab-sharing-director"]')?.textContent,
  ).not.toContain("Time zone:");
});

describe("renderLabSharing states", () => {
  // Until the first read lands, "nothing posted yet" would be a claim about data that is not here.
  it("shows a loading line instead of empty panels before the first read", () => {
    const { container } = renderView({ labSharing: undefined, labSharingLoading: true });
    const placeholder = container.querySelector('.lab-sharing__loading .skeleton[role="status"]');
    expect(placeholder?.getAttribute("aria-busy")).toBe("true");
    expect(placeholder?.getAttribute("aria-label")).toContain("Loading");
    expect(container.querySelector('[data-testid="lab-sharing-requests"]')).toBeNull();
    expect(container.querySelector('[data-testid="lab-sharing-open-projects"]')).toBeNull();
  });

  it("tells a success from a failure, and lets either be dismissed", () => {
    const ok = renderView({ labSharingNotice: "Taken down.", labSharingNoticeTone: "success" });
    expect(ok.container.querySelector(".callout.success")?.textContent).toContain("Taken down.");
    expect(ok.container.querySelector(".callout.danger")).toBeNull();

    const failed = renderView({
      labSharingNotice: "That did not go through.",
      labSharingNoticeTone: "error",
    });
    const callout = failed.container.querySelector(".callout.danger");
    expect(callout?.getAttribute("role")).toBe("alert");
    click(failed.container, ".callout__dismiss");
    expect(failed.container.querySelector('[data-testid="lab-sharing-notice"]')).toBeNull();
  });

  it("offers a retry for a read that failed", () => {
    const { container } = renderView({ labSharingErrors: ["The service answered 503."] });
    const retry = container.querySelector<HTMLButtonElement>(".lab-sharing__load-error .btn");
    expect(retry?.textContent).toContain("Try again");
  });

  // An empty card is clutter: the page leads with "Need help?", and the invitation and request
  // cards appear once there is something in them.
  it("leaves out the invitation and request cards while they are empty, behind asking for help", () => {
    const { container } = renderView({
      labSharing: snapshot({ invites: [], mine: [] }),
    });
    expect(container.querySelector('[data-testid="lab-sharing-invites"]')).toBeNull();
    expect(container.querySelector(".lab-sharing-requests")).toBeNull();
    expect(container.querySelector('[data-testid="lab-sharing-seek-help"]')).not.toBeNull();
  });

  // Both routes file against a paper; with none to pick they would send an empty id.
  it("holds back the general call when the member has no project to ask about", () => {
    const { container } = renderView({ labSharing: snapshot({ projects: [] }) });
    const call = container.querySelector<HTMLButtonElement>(
      '[data-testid="lab-sharing-general-call"]',
    );
    expect(call?.disabled).toBe(true);
    expect(text(container, "lab-sharing-seek-help")).toContain("You have no projects to ask about");
  });

  it("disables the writes while one is in flight", () => {
    const { container } = renderView({ labSharingBusy: true });
    const disabled = (selector: string) =>
      container.querySelector<HTMLButtonElement>(selector)?.disabled;
    expect(disabled('[data-testid="lab-sharing-general-call"]')).toBe(true);
    click(container, '.page-views [data-view="help-others"]');
    expect(disabled('[data-testid="lab-sharing-offer-paper-traces"]')).toBe(true);
    click(container, '.page-views [data-view="my-asks"]');
    expect(disabled('[data-testid="lab-sharing-request-delete-paper-scm"]')).toBe(true);
  });

  it("gives each invitation state a toned label", () => {
    const { container } = renderView(
      {
        labSharing: snapshot({
          invites: [
            {
              id: "inv2",
              status: "rejected",
              kind: "collaboration",
              project_title: "AdminBot",
              recipient_name: "Sam Sample",
            },
          ],
        }),
      },
      "my-asks",
    );
    const pill = container.querySelector('[data-testid="lab-sharing-invite-inv2"] .pill');
    expect(pill?.textContent).toContain("Rejected");
    expect(pill?.classList.contains("danger")).toBe(true);
  });
});

describe("askProjectChoices", () => {
  const many = Array.from({ length: 1500 }, (_, i) => ({
    id: `p${i}`,
    title: `Paper ${i}`,
    tags: [],
  }));

  it("offers a short list rather than every project", () => {
    expect(askProjectChoices(many, "p0", "")).toHaveLength(50);
  });

  it("narrows to the search and keeps the chosen project selectable", () => {
    const choices = askProjectChoices(many, "p3", "Paper 149");
    expect(choices[0]?.id).toBe("p3");
    expect(choices.slice(1).map((project) => project.id)).toEqual([
      "p149",
      ...Array.from({ length: 10 }, (_, i) => `p149${i}`),
    ]);
  });
});
