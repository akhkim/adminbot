// Control UI tests cover navigation behavior.
import { describe, expect, it } from "vitest";
import {
  TAB_GROUPS,
  TAB_PAGES,
  SETTINGS_TABS,
  iconForTab,
  inferBasePathFromPathname,
  isSettingsTab,
  normalizeBasePath,
  normalizePath,
  pathForTab,
  subtitleForTab,
  pathIsRoot,
  tabFromPath,
  titleForTab,
  type Tab,
} from "./navigation.ts";

// Chat is routed but in no sidebar group: it renders in the pinned sidebar footer, in the slot
// the external docs link used to occupy.
const UNGROUPED_TABS: Tab[] = ["chat"];

/**
 * All valid tab identifiers derived from visible groups plus routed settings slices.
 *
 * Sub-tabs of a multi-tab page are included explicitly: the sidebar lists only their page's landing
 * tab, but each is still a routed surface with an icon, a title and a subtitle of its own.
 */
const ALL_TABS: Tab[] = Array.from(
  new Set<Tab>([
    ...(TAB_GROUPS.flatMap((group) => group.tabs) as Tab[]),
    ...(TAB_PAGES.flatMap((page) => page.tabs) as Tab[]),
    ...UNGROUPED_TABS,
    ...SETTINGS_TABS,
    // Off the sidebar now (a filter inside Lab Members), but its old path still routes and
    // redirects, so it keeps an icon, title and subtitle.
    "adminbotArrReviewers",
  ]),
);

const leadingSlashNormalizerCases = [
  {
    name: "normalizeBasePath",
    normalize: normalizeBasePath,
    input: "ui",
    expected: "/ui",
  },
  {
    name: "normalizePath",
    normalize: normalizePath,
    input: "chat",
    expected: "/chat",
  },
];

describe("iconForTab", () => {
  it("returns stable icons for every tab", () => {
    expect(Object.fromEntries(ALL_TABS.map((tab) => [tab, iconForTab(tab)]))).toEqual({
      dashboard: "barChart",
      profile: "user",
      gettingStarted: "check",
      myWork: "book",
      labSharing: "link",
      events: "users",
      adminbotOpportunities: "zap",
      chat: "messageSquare",
      overview: "barChart",
      adminbot: "brain",
      adminbotRegistrations: "user",
      adminbotBadges: "spark",
      adminbotOnboarding: "send",
      adminbotReimbursements: "fileText",
      adminbotSettings: "settings",
      adminbotMembers: "users",
      adminbotLabProjects: "book",
      adminbotProfileOverview: "check",
      adminbotArrReviewers: "check",
      adminbotTalkLeaderboard: "mic",
      adminbotTabUsage: "barChart",
      adminbotErrorLog: "bug",
      adminbotApiUsage: "barChart",
      adminbotCli: "terminal",
      adminbotGrantReport: "scrollText",
      adminbotMailingList: "send",
      adminbotProfessor: "lobster",
      adminbotMeetings: "play",
      adminbotTimeAvailability: "clock",
      adminbotSignatures: "penLine",
      adminbotRecLetters: "fileText",
      adminbotMeetingRequests: "clock",
      adminbotPapers: "barChart",
      adminbotWorkshopNudges: "send",
      adminbotConferencePapers: "fileText",
      adminbotPaperMentor: "fileText",
      adminbotAnnouncements: "send",
      adminbotCalendar: "clock",
      adminbotDeadlines: "loader",
      activity: "activity",
      channels: "link",
      sessions: "fileText",
      usage: "barChart",
      cron: "loader",
      agents: "folder",
      skills: "zap",
      nodes: "monitor",
      config: "settings",
      communications: "send",
      appearance: "spark",
      automation: "terminal",
      mcp: "wrench",
      infrastructure: "globe",
      aiAgents: "brain",
      debug: "bug",
      logs: "scrollText",
    });
  });

  it("returns a fallback icon for unknown tab", () => {
    // TypeScript won't allow this normally, but runtime could receive unexpected values
    const unknownTab = "unknown" as Tab;
    expect(iconForTab(unknownTab)).toBe("folder");
  });
});

describe("titleForTab", () => {
  it("returns expected titles for every tab", () => {
    expect(Object.fromEntries(ALL_TABS.map((tab) => [tab, titleForTab(tab)]))).toEqual({
      dashboard: "Dashboard",
      profile: "My Profile",
      gettingStarted: "Getting Started",
      myWork: "My Projects & Papers",
      labSharing: "Ask or Offer Help",
      events: "Events",
      adminbotOpportunities: "Opportunities",
      chat: "Chat",
      overview: "Overview",
      adminbot: "Pending Actions",
      adminbotRegistrations: "Requests",
      adminbotBadges: "Badges",
      adminbotOnboarding: "Onboarding",
      adminbotSettings: "Settings",
      adminbotMembers: "Lab Members",
      adminbotLabProjects: "All Projects",
      adminbotProfileOverview: "Profile Completeness",
      adminbotArrReviewers: "ARR Eligible Reviewers",
      adminbotTalkLeaderboard: "Talk Leaderboard",
      adminbotTabUsage: "Tab Usage",
      adminbotErrorLog: "Error Log",
      adminbotApiUsage: "API Usage",
      adminbotCli: "AdminBot CLI",
      adminbotGrantReport: "Grant Report",
      adminbotMailingList: "Mailing List",
      adminbotProfessor: "My Desk",
      adminbotMeetings: "Meeting Recordings",
      adminbotTimeAvailability: "Time Availability",
      adminbotSignatures: "Signatures for You",
      adminbotRecLetters: "Rec Letter Request",
      adminbotMeetingRequests: "Meeting Request",
      adminbotReimbursements: "Reimbursement Form Prep",
      adminbotPapers: "Active Papers",
      adminbotWorkshopNudges: "Workshop Matches",
      adminbotConferencePapers: "Find Interesting Papers",
      adminbotPaperMentor: "PaperMentor",
      adminbotAnnouncements: "Announcements",
      adminbotCalendar: "Calendar",
      adminbotDeadlines: "Deadlines",
      activity: "Activity",
      channels: "Channels",
      sessions: "Sessions",
      usage: "Usage",
      cron: "Tasks & Tools",
      agents: "Agents",
      skills: "Skills",
      nodes: "Nodes",
      config: "Settings",
      communications: "Communications",
      appearance: "Appearance",
      automation: "Automation",
      mcp: "MCP",
      infrastructure: "Infrastructure",
      aiAgents: "AI & Agents",
      debug: "Debug",
      logs: "Logs",
    });
  });
});

describe("subtitleForTab", () => {
  it("returns expected subtitles for every tab", () => {
    expect(Object.fromEntries(ALL_TABS.map((tab) => [tab, subtitleForTab(tab)]))).toEqual({
      dashboard: "What needs you, and where the lab stands.",
      profile: "Your details, and anything still blank.",
      gettingStarted: "Your setup checklist — what is left, and what you have already done.",
      myWork: "What you are working on, and anything holding it up.",
      // Corrected to the shipped string: the tab has said "Coming soon" for a while and this
      // expectation had not followed, leaving the suite red for a reason unrelated to it.
      labSharing: "Ask for help on your projects, offer yours, and see who is around.",
      events: "Upcoming events, who from the lab is going, and who is nearby.",
      adminbotOpportunities: "PhD programs, internships, grants, awards, and Rising Stars.",
      chat: "Gateway chat for quick interventions.",
      overview: "Status, entry points, health.",
      adminbot: "Approval queue and execution controls.",
      adminbotRegistrations: "Approve or reject pending member signups and roster claims.",
      adminbotBadges: "Manage badge definitions, assignments, and nominations.",
      adminbotOnboarding: "Send a member or collaborator their onboarding guide.",
      adminbotSettings: "Lab defaults and escalation policy.",
      adminbotMembers: "Who is in the lab, what they work on, and their access.",
      adminbotLabProjects:
        "Every project in the lab: who is on it, where it stands, and its links.",
      adminbotProfileOverview: "Who has filled in their profile and planned their term.",
      adminbotArrReviewers: "Self-reported ARR reviewer qualification and capacity.",
      adminbotTalkLeaderboard: "This year's talks and orals, counted from members' CVs.",
      adminbotTabUsage: "Which parts of AdminBot the lab actually opens.",
      adminbotErrorLog: "What broke for the people using AdminBot.",
      adminbotApiUsage: "Who uses the API and CLI, how, and what the automation runs did.",
      adminbotCli: "Use AdminBot from a terminal or an AI assistant.",
      adminbotGrantReport:
        "Every paper mapped to a safety area, and the track record behind each ask.",
      adminbotMailingList: "Mail our publications for a date range to one address.",
      adminbotProfessor: "What is waiting on you, across every queue.",
      adminbotMeetings: "Recordings, attendance and summaries of lab meetings.",
      adminbotTimeAvailability: "Who is committed to what, and when.",
      adminbotSignatures: "Send a document over for signing, and follow where it got to.",
      adminbotRecLetters:
        "Ask for a recommendation letter, school by school and deadline by deadline.",
      adminbotMeetingRequests: "Ask for a slot, and say what the call is for.",
      adminbotReimbursements: "Upload receipts, answer questions, and generate expense forms.",
      adminbotPapers: "PaperPublish records and current steps.",
      adminbotWorkshopNudges: "Review paper–workshop matches and send workshop nudges.",
      adminbotPaperMentor:
        "Review a paper's Overleaf zip and check its references, or check a PDF's references.",
      adminbotConferencePapers:
        "Search a conference's accepted papers, ranked against what you work on.",
      adminbotAnnouncements: "Nudge members or send a general announcement.",
      adminbotCalendar: "Draft an event, and invite the people the roster can describe.",
      adminbotDeadlines: "Past and upcoming conference & workshop deadlines.",
      activity: "Browser-local tool activity summaries.",
      channels: "Channels and settings.",
      sessions: "Active sessions and defaults.",
      usage: "API usage and costs.",
      cron: "Recurring runs, and tools you run on command.",
      agents: "Workspaces, tools, identities.",
      skills: "Skills and API keys.",
      nodes: "Paired devices and commands.",
      config: "Edit openclaw.json.",
      communications: "Channels, messages, and audio settings.",
      appearance: "Theme, UI, and setup wizard settings.",
      automation: "Commands, hooks, cron, and plugins.",
      mcp: "MCP servers, auth, tools, and diagnostics.",
      infrastructure: "Gateway, web, browser, and media settings.",
      aiAgents: "Agents, models, skills, tools, memory, session.",
      debug: "Snapshots, events, RPC.",
      logs: "Live gateway logs.",
    });
  });
});

describe("leading slash path normalizers", () => {
  it.each(leadingSlashNormalizerCases)(
    "$name adds leading slash if missing",
    ({ expected, input, normalize }) => {
      expect(normalize(input)).toBe(expected);
    },
  );
});

describe("normalizeBasePath", () => {
  it("returns empty string for falsy input", () => {
    expect(normalizeBasePath("")).toBe("");
  });

  it("removes trailing slash", () => {
    expect(normalizeBasePath("/ui/")).toBe("/ui");
  });

  it("returns empty string for root path", () => {
    expect(normalizeBasePath("/")).toBe("");
  });

  it("handles nested paths", () => {
    expect(normalizeBasePath("/apps/openclaw")).toBe("/apps/openclaw");
  });
});

describe("normalizePath", () => {
  it("returns / for falsy input", () => {
    expect(normalizePath("")).toBe("/");
  });

  it("removes trailing slash except for root", () => {
    expect(normalizePath("/chat/")).toBe("/chat");
    expect(normalizePath("/")).toBe("/");
  });
});

describe("pathForTab", () => {
  it("returns correct path without base", () => {
    expect(pathForTab("chat")).toBe("/chat");
    expect(pathForTab("overview")).toBe("/overview");
  });

  it("prepends base path", () => {
    expect(pathForTab("chat", "/ui")).toBe("/ui/chat");
    expect(pathForTab("sessions", "/apps/openclaw")).toBe("/apps/openclaw/sessions");
  });
});

// `tabFromPath` answers the root with a tab, which is the right thing to show and the wrong answer
// to "did this visitor ask for a surface". Anything that lands a viewer somewhere of their own has
// to be able to tell the two apart.
describe("pathIsRoot", () => {
  it("separates the root from a path that names a tab", () => {
    expect(pathIsRoot("/")).toBe(true);
    expect(pathIsRoot("")).toBe(true);
    expect(pathIsRoot("/index.html")).toBe(true);
    expect(pathIsRoot("/dashboard")).toBe(false);
    expect(pathIsRoot("/my-desk")).toBe(false);
    // The root still resolves to a tab; that is the case this exists to distinguish.
    expect(tabFromPath("/")).toBe("dashboard");
  });

  it("reads the root through a base path", () => {
    expect(pathIsRoot("/control", "/control")).toBe(true);
    expect(pathIsRoot("/control/", "/control")).toBe(true);
    expect(pathIsRoot("/control/index.html", "/control")).toBe(true);
    expect(pathIsRoot("/control/dashboard", "/control")).toBe(false);
  });
});

describe("tabFromPath", () => {
  it("returns tab for valid path", () => {
    expect(tabFromPath("/chat")).toBe("chat");
    expect(tabFromPath("/overview")).toBe("overview");
    expect(tabFromPath("/pending-actions")).toBe("adminbot");
    expect(tabFromPath("/registrations")).toBe("adminbotRegistrations");
    expect(tabFromPath("/badges")).toBe("adminbotBadges");
    expect(tabFromPath("/settings")).toBe("adminbotSettings");
    expect(tabFromPath("/members")).toBe("adminbotMembers");
    expect(tabFromPath("/papers")).toBe("adminbotPapers");
    expect(tabFromPath("/announcements")).toBe("adminbotAnnouncements");
    expect(tabFromPath("/deadlines")).toBe("adminbotDeadlines");
    expect(tabFromPath("/workshop-nudges")).toBe("adminbotWorkshopNudges");
    expect(tabFromPath("/activity")).toBe("activity");
    expect(tabFromPath("/sessions")).toBe("sessions");
  });

  // Every URL these pages used to have is in somebody's bookmarks, in Slack threads and in mail
  // that has already been sent. Dropping the prefix must not 404 any of them, so the whole set is
  // asserted rather than a sample: a path added to TAB_PATHS without its alias fails here.
  it("still resolves every pre-rename /adminbot path", () => {
    const renamed: Record<string, string> = {
      "/adminbot": "adminbot",
      "/adminbot/registrations": "adminbotRegistrations",
      "/adminbot/badges": "adminbotBadges",
      "/adminbot/onboarding": "adminbotOnboarding",
      "/adminbot/reimbursements": "adminbotReimbursements",
      "/adminbot/settings": "adminbotSettings",
      "/adminbot/members": "adminbotMembers",
      "/adminbot/opportunities": "adminbotOpportunities",
      "/adminbot/profile-overview": "adminbotProfileOverview",
      "/device": "profile",
      "/adminbot/tab-usage": "adminbotTabUsage",
      "/adminbot/professor": "adminbotProfessor",
      "/adminbot/time-availability": "adminbotTimeAvailability",
      "/adminbot/meetings": "adminbotMeetings",
      "/adminbot/signatures": "adminbotSignatures",
      "/adminbot/rec-letters": "adminbotRecLetters",
      "/adminbot/meeting-requests": "adminbotMeetingRequests",
      "/adminbot/papers": "adminbotPapers",
      "/adminbot/workshop-nudges": "adminbotWorkshopNudges",
      "/adminbot/announcements": "adminbotAnnouncements",
      "/adminbot/conference-papers": "adminbotConferencePapers",
      "/adminbot/calendar": "adminbotCalendar",
      "/adminbot/deadlines": "adminbotDeadlines",
      // The tab that became three, aliased long before the prefix was dropped.
      "/adminbot/logistics": "adminbotSignatures",
    };
    for (const [path, tab] of Object.entries(renamed)) {
      expect(tabFromPath(path), path).toBe(tab);
    }
  });

  // The canonical path is the short one: an old link resolves, but nothing generates it.
  it("generates only unprefixed paths", () => {
    for (const tab of ALL_TABS) {
      expect(pathForTab(tab).startsWith("/adminbot"), tab).toBe(false);
    }
  });

  // Root is the dashboard for a signed-in viewer; app-render still coerces a visitor's root to
  // the landing page.
  it("returns the dashboard for root path", () => {
    expect(tabFromPath("/")).toBe("dashboard");
  });

  it("routes the Lab Sharing placeholder", () => {
    expect(tabFromPath("/lab-sharing")).toBe("labSharing");
    // The member Travel tab became part of Events; its old links, in paper cards and Slack, land
    // there.
    expect(tabFromPath("/lab-travel")).toBe("events");
    expect(tabFromPath("/events")).toBe("events");
  });

  // The head professor's Travel History was My Desk's second tab. It is gone, and its old links
  // land on My Desk rather than a 404.
  it("sends the old Travel History paths to My Desk", () => {
    expect(tabFromPath("/travel")).toBe("adminbotProfessor");
    expect(tabFromPath("/adminbot/travel")).toBe("adminbotProfessor");
    expect(pathForTab("adminbotProfessor")).toBe("/professor");
  });

  it("handles base paths", () => {
    expect(tabFromPath("/ui/chat", "/ui")).toBe("chat");
    expect(tabFromPath("/apps/openclaw/sessions", "/apps/openclaw")).toBe("sessions");
  });

  it("returns null for unknown path", () => {
    expect(tabFromPath("/unknown")).toBeNull();
  });

  it("is case-insensitive", () => {
    expect(tabFromPath("/CHAT")).toBe("chat");
    expect(tabFromPath("/Overview")).toBe("overview");
  });
});

describe("inferBasePathFromPathname", () => {
  it("returns empty string for root", () => {
    expect(inferBasePathFromPathname("/")).toBe("");
  });

  it("returns empty string for direct tab path", () => {
    expect(inferBasePathFromPathname("/chat")).toBe("");
    expect(inferBasePathFromPathname("/overview")).toBe("");
  });

  it("infers base path from nested paths", () => {
    expect(inferBasePathFromPathname("/ui/chat")).toBe("/ui");
    expect(inferBasePathFromPathname("/apps/openclaw/sessions")).toBe("/apps/openclaw");
  });

  it("handles index.html suffix", () => {
    expect(inferBasePathFromPathname("/index.html")).toBe("");
    expect(inferBasePathFromPathname("/ui/index.html")).toBe("/ui");
  });
});

describe("TAB_GROUPS", () => {
  it("contains all expected groups, member surfaces first and privileged ones last", () => {
    expect(TAB_GROUPS.map((g) => g.label)).toEqual([
      "home",
      "myInfo",
      "labSharing",
      "requestsToZhijing",
      "generalTools",
      "admin",
      "openclaw",
    ]);
  });

  it("all tabs are unique", () => {
    const allTabs = TAB_GROUPS.flatMap((g) => g.tabs);
    const uniqueTabs = new Set(allTabs);
    expect(uniqueTabs.size).toBe(allTabs.length);
  });

  it("keeps detailed settings slices routed but out of the root sidebar", () => {
    const openclaw = TAB_GROUPS.find((group) => group.label === "openclaw");
    // `config` is the only settings tab in the sidebar; the rest are slices of that page.
    expect(openclaw?.tabs).toContain("config");
    expect(openclaw?.tabs).not.toContain("channels");
    expect(SETTINGS_TABS).toEqual([
      "config",
      "channels",
      "communications",
      "appearance",
      "automation",
      "mcp",
      "infrastructure",
      "aiAgents",
      "debug",
      "logs",
    ]);
    expect(SETTINGS_TABS.every((tab) => isSettingsTab(tab))).toBe(true);
  });
});
