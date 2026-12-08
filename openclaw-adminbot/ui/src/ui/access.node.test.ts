// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  HIDDEN_TABS,
  canAccessTab,
  defaultTabForRole,
  defaultTabForViewer,
  isHeadProfessorViewer,
  minimumRoleForTab,
  resolveAccessRole,
  resolveAccessibleTab,
  isOnboardingComplete,
  visibleTabsForMember,
  visibleTabsForRole,
} from "./adminbot/access.ts";
import { TAB_GROUPS, type Tab } from "./navigation.ts";

const ALL_TABS = TAB_GROUPS.flatMap((group) => group.tabs) as readonly Tab[];

// The shared tools are the lab's public face: none of the four is about the lab's own people, and
// nothing on them is filtered by who is looking. A visitor gets all four, and the service opens the
// two routes the conference search needs (ANONYMOUS_ROUTES) rather than the tab merely appearing
// and then failing.
describe("General Tools", () => {
  const generalTools = TAB_GROUPS.find((group) => group.label === "generalTools")
    ?.tabs as readonly Tab[];

  it("opens public tools to visitors while protecting account-only tools", () => {
    expect(generalTools.length).toBeGreaterThan(0);
    expect(visibleTabsForRole(generalTools, "anonymous")).toEqual([
      "adminbotReimbursements",
      "adminbotDeadlines",
      "adminbotOpportunities",
      "adminbotConferencePapers",
    ]);
    expect(canAccessTab("adminbotPaperMentor", "anonymous")).toBe(false);
    expect(canAccessTab("events", "anonymous")).toBe(false);
  });

  // Events names who is going where; the service refuses everyone below a full member on every
  // /events and /travel route, and the sidebar matches it rather than offering a tab that only
  // says no.
  it("offers Events to full members and admins only", () => {
    expect(canAccessTab("events", "member", "member")).toBe(true);
    expect(canAccessTab("events", "admin", "admin")).toBe(true);
    expect(canAccessTab("events", "member", "trial")).toBe(false);
    expect(canAccessTab("events", "member", "external_collaborator")).toBe(false);
    expect(canAccessTab("events", "anonymous")).toBe(false);
  });
});

describe("resolveAccessRole", () => {
  it("treats a missing session as anonymous however privileged the stale level looks", () => {
    expect(resolveAccessRole({ signedIn: false, privilegeLevel: null })).toBe("anonymous");
    expect(resolveAccessRole({ signedIn: false, privilegeLevel: "admin" })).toBe("anonymous");
  });

  // Regression: the app state carries these fields as undefined before any session is loaded, so
  // a nullish check that only compares against null read "signed in" and demoted a connected
  // operator to a member — which then rewrote their tab out from under them.
  it("treats absent session fields as no session at all", () => {
    expect(
      resolveAccessRole({
        signedIn: Boolean(undefined),
        privilegeLevel: null,
        gatewayConnected: true,
      }),
    ).toBe("admin");
    expect(
      resolveAccessRole({
        signedIn: Boolean(undefined),
        privilegeLevel: null,
        gatewayConnected: false,
      }),
    ).toBe("anonymous");
  });

  it("keeps the break-glass gateway operator on the admin view", () => {
    // Holding a gateway credential already grants full RPC access; hiding tabs would be theatre.
    expect(
      resolveAccessRole({
        signedIn: false,
        privilegeLevel: null,
        gatewayConnected: true,
      }),
    ).toBe("admin");
    expect(
      resolveAccessRole({
        signedIn: false,
        privilegeLevel: null,
        gatewayConnected: false,
      }),
    ).toBe("anonymous");
  });

  it("gives governance levels admin and everything else member", () => {
    expect(resolveAccessRole({ signedIn: true, privilegeLevel: "admin" })).toBe("admin");
    expect(resolveAccessRole({ signedIn: true, privilegeLevel: "member" })).toBe("member");
    expect(resolveAccessRole({ signedIn: true, privilegeLevel: "trial" })).toBe("member");
    expect(
      resolveAccessRole({
        signedIn: true,
        privilegeLevel: "external_collaborator",
      }),
    ).toBe("member");
    // Privilege still loading: a signed-in session is a member until the level says otherwise, so
    // admin controls never flash before the answer arrives.
    expect(resolveAccessRole({ signedIn: true, privilegeLevel: null })).toBe("member");
  });
});

describe("visibleTabsForRole", () => {
  it("shows a visitor the shared tools, and nothing else", () => {
    // Only the anonymous-level tools of the General Tools group: the group also holds member- and
    // admin-level tools, and the access table, not the group, decides who sees them.
    expect(visibleTabsForRole(ALL_TABS, "anonymous")).toEqual([
      "adminbotReimbursements",
      "adminbotDeadlines",
      "adminbotOpportunities",
      "adminbotConferencePapers",
    ]);
  });

  it("adds the roster and the shared tools for a member", () => {
    // Sidebar order: the dashboard, then My Info, then the people group led by the roster, then
    // the two requests, then the shared tools. `chat` is absent: it is retired, and no group
    // lists it.
    expect(visibleTabsForRole(ALL_TABS, "member")).toEqual([
      "dashboard",
      // The viewer's own checklist, marked done against their own record.
      "gettingStarted",
      "profile",
      // Your own schedule, next to your own record.
      "adminbotTimeAvailability",
      "myWork",
      // Lab Members leads the people group; the talk leaderboard is a tab inside its page, not a
      // sidebar entry. Recordings follow, and Collaborate, the least active, sits last.
      "adminbotMembers",
      "adminbotMeetings",
      "labSharing",
      "adminbotSignatures",
      "adminbotRecLetters",
      // Meeting Request is hidden (HIDDEN_TABS): the Guidebook says where to ask instead.
      "adminbotReimbursements",
      "adminbotDeadlines",
      // Conference RSVPs, who is nearby and opt-in location sharing. Beside Deadlines: both are
      // dated lists.
      "events",
      // Lab-internal curation, so signed-in only -- but every member sees the same rows, and
      // nothing on it is filtered by who is looking.
      "adminbotOpportunities",
      // Reads a public conference programme against the viewer's own interests, and writes
      // nothing.
      "adminbotConferencePapers",
      // A review of a zip the member uploads, handed back as files, and the PDF reference check
      // that used to be a tab of its own; full members only.
      "adminbotPaperMentor",
      // ARR Eligible Reviewers is a filter inside Lab Members now, not a sidebar entry.
    ]);
  });

  it("keeps governance and operator surfaces out of a member's sidebar", () => {
    const member = visibleTabsForRole(ALL_TABS, "member");
    for (const tab of [
      "adminbot",
      "adminbotSettings",
      "adminbotBadges",
      "adminbotAnnouncements",
      // Writes to the shared calendar and mails people, with no approval queue behind it.
      "adminbotCalendar",
      "cron",
      "config",
    ]) {
      expect(member).not.toContain(tab);
    }
  });

  it("shows an admin everything that is not hidden", () => {
    expect(visibleTabsForRole(ALL_TABS, "admin")).toEqual(
      ALL_TABS.filter((tab) => !HIDDEN_TABS.has(tab)),
    );
  });
});

// Meeting Request is switched off: the lab Guidebook says where to ask for a meeting instead. The
// view, routes and data stay, and the admin queue still lives on the tab, so admins keep the path.
describe("the hidden Meeting Request tab", () => {
  it("is hidden, and still in its sidebar group so it can be switched back on", () => {
    expect(HIDDEN_TABS.has("adminbotMeetingRequests")).toBe(true);
    expect(ALL_TABS).toContain("adminbotMeetingRequests");
  });

  it("is in nobody's sidebar", () => {
    for (const role of ["anonymous", "member", "admin"] as const) {
      expect(visibleTabsForRole(ALL_TABS, role)).not.toContain("adminbotMeetingRequests");
      expect(visibleTabsForMember(ALL_TABS, role, [])).not.toContain("adminbotMeetingRequests");
    }
  });

  it("still opens for an admin who follows a link to it", () => {
    expect(canAccessTab("adminbotMeetingRequests", "admin")).toBe(true);
    expect(resolveAccessibleTab("adminbotMeetingRequests", "admin")).toBe(
      "adminbotMeetingRequests",
    );
  });

  it("sends a member or a visitor with an old link to their default tab", () => {
    expect(resolveAccessibleTab("adminbotMeetingRequests", "member")).toBe("dashboard");
    expect(resolveAccessibleTab("adminbotMeetingRequests", "member", "trial")).toBe("dashboard");
    expect(resolveAccessibleTab("adminbotMeetingRequests", "anonymous")).toBe("adminbotDeadlines");
  });
});

// The Calendar tab sends for real — a member or a visitor reaching it, even by typing the path,
// would be looking at controls that mail the lab.
describe("the Calendar tab", () => {
  it("is admin-only in the table", () => {
    expect(minimumRoleForTab("adminbotCalendar")).toBe("admin");
  });

  it("sends a visitor and a plain member somewhere else when they deep-link to it", () => {
    expect(resolveAccessibleTab("adminbotCalendar", "anonymous")).not.toBe("adminbotCalendar");
    expect(resolveAccessibleTab("adminbotCalendar", "member")).not.toBe("adminbotCalendar");
    expect(resolveAccessibleTab("adminbotCalendar", "admin")).toBe("adminbotCalendar");
  });

  it("is not in a visitor's or a member's sidebar", () => {
    expect(visibleTabsForRole(ALL_TABS, "anonymous")).not.toContain("adminbotCalendar");
    expect(visibleTabsForRole(ALL_TABS, "member")).not.toContain("adminbotCalendar");
  });
});

describe("the access table", () => {
  // A new tab with no entry is a type error, but an entry that defaults to "anonymous" by accident
  // would silently publish a surface. Pin the open set so widening it has to be deliberate.
  it("opens exactly the shared tools to visitors", () => {
    const open = ALL_TABS.filter((tab) => minimumRoleForTab(tab) === "anonymous");
    expect(open).toEqual([
      "adminbotReimbursements",
      "adminbotDeadlines",
      "adminbotOpportunities",
      "adminbotConferencePapers",
    ]);
  });

  it("is monotonic: anything a lesser role sees, a greater role sees too", () => {
    const anonymous = visibleTabsForRole(ALL_TABS, "anonymous");
    const member = visibleTabsForRole(ALL_TABS, "member");
    const admin = visibleTabsForRole(ALL_TABS, "admin");
    expect(member).toEqual(expect.arrayContaining(anonymous));
    expect(admin).toEqual(expect.arrayContaining(member));
  });
});

describe("resolveAccessibleTab", () => {
  it("keeps a tab the role may see", () => {
    expect(resolveAccessibleTab("adminbotDeadlines", "anonymous")).toBe("adminbotDeadlines");
    expect(resolveAccessibleTab("adminbotMembers", "member")).toBe("adminbotMembers");
    expect(resolveAccessibleTab("config", "admin")).toBe("config");
  });

  // Signing out of an admin tab, or deep-linking into one, must land somewhere real rather than
  // rendering a privileged panel with no data behind it.
  it("falls back to the role's default when the tab is out of reach", () => {
    expect(resolveAccessibleTab("config", "anonymous")).toBe("adminbotDeadlines");
    expect(resolveAccessibleTab("adminbotSettings", "member")).toBe("dashboard");
    expect(canAccessTab(defaultTabForRole("anonymous"), "anonymous")).toBe(true);
    expect(canAccessTab(defaultTabForRole("member"), "member")).toBe(true);
  });
});

describe("isHeadProfessorViewer", () => {
  it("matches only the member the settings name", () => {
    expect(isHeadProfessorViewer({ memberId: "zhijing", headProfessorMemberId: "zhijing" })).toBe(
      true,
    );
    expect(isHeadProfessorViewer({ memberId: "ada", headProfessorMemberId: "zhijing" })).toBe(
      false,
    );
    expect(
      isHeadProfessorViewer({ memberId: " zhijing ", headProfessorMemberId: "zhijing\n" }),
    ).toBe(true);
  });

  // The two ways this could wrongly answer everybody: an unset setting, and a viewer with no
  // member id at all -- the break-glass gateway operator, who is an admin without being a person.
  it("is false when either side is missing", () => {
    expect(isHeadProfessorViewer({ memberId: "zhijing", headProfessorMemberId: "" })).toBe(false);
    expect(isHeadProfessorViewer({ memberId: "zhijing" })).toBe(false);
    expect(isHeadProfessorViewer({ headProfessorMemberId: "zhijing" })).toBe(false);
    expect(isHeadProfessorViewer({ memberId: null, headProfessorMemberId: null })).toBe(false);
  });
});

describe("defaultTabForViewer", () => {
  it("sends the head professor to My Desk and nobody else", () => {
    expect(defaultTabForViewer({ role: "admin", isHeadProfessor: true })).toBe("adminbotProfessor");
    expect(defaultTabForViewer({ role: "admin" })).toBe(defaultTabForRole("admin"));
    expect(defaultTabForViewer({ role: "member" })).toBe(defaultTabForRole("member"));
    expect(defaultTabForViewer({ role: "anonymous" })).toBe(defaultTabForRole("anonymous"));
  });

  // The role still decides what may be seen. A flag saying "this is the PI" cannot open a tab the
  // viewer's role does not reach -- it would land them on an empty privileged panel.
  it("never lands a viewer on a tab their role cannot reach", () => {
    expect(defaultTabForViewer({ role: "member", isHeadProfessor: true })).toBe("dashboard");
    expect(defaultTabForViewer({ role: "anonymous", isHeadProfessor: true })).toBe(
      "adminbotDeadlines",
    );
  });
});

// A checklist with an end. Once every step is ticked there is nothing on that page to come back
// for -- the completed list is still readable on Lab Members -- so it stops taking a permanent
// seat in the sidebar beside the tabs that do still want something.
describe("Getting Started, once it is finished", () => {
  const tabs = ["gettingStarted", "profile", "myWork"] as readonly Tab[];
  const step = (status: string) => ({ status });

  it("leaves the sidebar when every step is complete", () => {
    const finished = [step("complete"), step("complete"), step("complete")];
    expect(visibleTabsForMember(tabs, "member", finished)).toEqual(["profile", "myWork"]);
  });

  it("stays while anything is outstanding", () => {
    const partway = [step("complete"), step("current"), step("remaining")];
    expect(visibleTabsForMember(tabs, "member", partway)).toContain("gettingStarted");
  });

  // The checklist is generated when a registration is approved, so a seeded or admin-created
  // member has none and never will. Reading that as "finished" would hide a tab from somebody who
  // was never shown a checklist at all.
  it("stays for a member who has no checklist", () => {
    expect(visibleTabsForMember(tabs, "member", [])).toContain("gettingStarted");
    expect(visibleTabsForMember(tabs, "member", undefined)).toContain("gettingStarted");
    expect(isOnboardingComplete([])).toBe(false);
    expect(isOnboardingComplete(undefined)).toBe(false);
  });

  it("takes nothing else off the list it is given", () => {
    const finished = [step("complete")];
    expect(
      visibleTabsForMember(["profile", "myWork"] as readonly Tab[], "member", finished),
    ).toEqual(["profile", "myWork"]);
  });

  // Hidden from navigation, not revoked: the page is still a record of what was done, and a
  // bookmark or a link from another page must not land on a permission error.
  it("does not change who may reach the page", () => {
    expect(canAccessTab("gettingStarted", "member")).toBe(true);
    expect(resolveAccessibleTab("gettingStarted", "member")).toBe("gettingStarted");
  });
});

describe("retired chat", () => {
  // Retired for everyone: no member reaches it, and an old /chat link sends them home. Admins keep
  // the route only so Sessions and Cron can open a run's transcript; it is in nobody's sidebar.
  it("is closed to members and kept for admins' transcript links", () => {
    expect(canAccessTab("chat", "member")).toBe(false);
    expect(resolveAccessibleTab("chat", "member")).toBe("dashboard");
    expect(canAccessTab("chat", "admin")).toBe(true);
  });
});
